// How the approval page reads inbox proposals, runs and health numbers. The
// Worker stores each proposal's payload as loose JSON; this turns it into a
// typed proposal the page can render, or `unreadable` with the raw JSON.
// Pure: no I/O, no framework. What the front page shows is built from these in models/front-page.ts.
import { z } from "zod";
import { isThreadUrl } from "./departments.ts";
import { clipBlocks, markdownBlocks, markdownWords, type MdBlock, type MdInline } from "./markdown.ts";
import {
  isItemUrl,
  isWaitingOnOwner,
  MEMORY_LOG_OPS,
  NO_MATCHES,
  REACTIONS,
  type BriefKind,
  type InboxItem,
  type Memory,
  type MemoryLogEntry,
  type MemoryLogOp,
  type MemoryRef,
  type Reaction,
  type Run,
} from "./mirror.ts";

// Changes to an existing memory carry the version (and, for pin and forget, the
// text) the owner is shown; the Worker refuses the approval if the memory changed since.
const payloads = {
  memory: z.object({ type: z.string(), body: z.string(), pinned: z.boolean().optional() }),
  pin: z.object({ memoryId: z.string(), pinned: z.boolean(), expectedVersion: z.number().int().min(1), body: z.string().optional() }),
  update: z.object({
    memoryId: z.string(),
    expectedVersion: z.number().int().min(1),
    body: z.string().optional(),
    namespace: z.string().optional(),
    type: z.string().optional(),
    pinned: z.boolean().optional(),
  }),
  forget: z.object({ memoryId: z.string(), expectedVersion: z.number().int().min(1), body: z.string().optional() }),
  agent: z.object({
    name: z.string(),
    description: z.string().optional(),
    prompt: z.string().optional(),
    tools: z.array(z.string()).nullable().optional(),
    mode: z.string().optional(),
    approval: z.string().optional(),
    routines: z.array(z.object({ name: z.string(), cadenceHours: z.number().nullable(), prompt: z.string() })).optional(),
    model: z.string().optional(),
    effort: z.string().optional(),
    cadenceHours: z.number().nullable().optional(),
    remove: z.boolean().optional(),
  }),
  recommendation: z.object({ text: z.string() }),
} as const;

type Payloads = typeof payloads;
/** A proposal's change, by kind. `unreadable` keeps the raw JSON when a payload doesn't match its kind. */
export type Proposal = { [K in keyof Payloads]: { kind: K } & z.infer<Payloads[K]> }[keyof Payloads] | { kind: "unreadable"; raw: string };

/** The proposed change in an inbox item, typed by its kind. */
export function readProposal(item: Pick<InboxItem, "kind" | "payload">): Proposal {
  const unreadable = { kind: "unreadable", raw: JSON.stringify(item.payload, null, 2) } as const;
  switch (item.kind) {
    case "memory": {
      const p = payloads.memory.safeParse(item.payload);
      return p.success ? { kind: "memory", ...p.data } : unreadable;
    }
    case "pin": {
      const p = payloads.pin.safeParse(item.payload);
      return p.success ? { kind: "pin", ...p.data } : unreadable;
    }
    case "update": {
      const p = payloads.update.safeParse(item.payload);
      return p.success ? { kind: "update", ...p.data } : unreadable;
    }
    case "forget": {
      const p = payloads.forget.safeParse(item.payload);
      return p.success ? { kind: "forget", ...p.data } : unreadable;
    }
    case "agent": {
      const p = payloads.agent.safeParse(item.payload);
      return p.success ? { kind: "agent", ...p.data } : unreadable;
    }
    case "recommendation": {
      const p = payloads.recommendation.safeParse(item.payload);
      return p.success ? { kind: "recommendation", ...p.data } : unreadable;
    }
    default: {
      const _exhaustive: never = item.kind;
      return unreadable;
    }
  }
}

/** The memory a proposal changes, if it changes an existing one. */
export function memoryIdOf(proposal: Proposal): string | null {
  return proposal.kind === "pin" || proposal.kind === "update" || proposal.kind === "forget" ? proposal.memoryId : null;
}

/** Every existing memory the items change, each once, sorted, and the namespaces to look in. */
export function referencedMemories(items: readonly Pick<InboxItem, "kind" | "payload" | "namespace">[]) {
  const ids = new Set<string>();
  const namespaces = new Set<string>();
  for (const item of items) {
    const id = memoryIdOf(readProposal(item));
    if (!id) continue;
    ids.add(id);
    namespaces.add(item.namespace);
  }
  return { ids: [...ids].sort(), namespaces: [...namespaces].sort() };
}

/** Words compared as the owner reads them: case, spacing and trailing punctuation aside. */
const normalWords = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[\s.!?;:,]+$/, "")
    .trim();

/**
 * What a proposal is about, so a second one for the same thing is caught while the first waits: the memory a pin, update
 * or forget changes, the department an agent proposal defines, or the words a new memory or recommendation adds. Proposals
 * of different kinds never share a target.
 */
export function proposalTarget(item: Pick<InboxItem, "kind" | "namespace" | "payload">): string {
  const proposal = readProposal(item);
  switch (proposal.kind) {
    case "pin":
    case "update":
    case "forget":
      return `${proposal.kind}:${proposal.memoryId}`;
    case "agent":
      return `agent:${proposal.name}`;
    case "memory":
      return `memory:${item.namespace}:${normalWords(proposal.body)}`;
    case "recommendation":
      return `recommendation:${item.namespace}:${normalWords(proposal.text)}`;
    case "unreadable":
      return `unreadable:${item.kind}:${item.namespace}:${proposal.raw}`;
  }
}

/**
 * A payload as a change, the version it was read at aside. The words a pin or forget quotes are what the owner reviews,
 * so they must match exactly; new words (a memory, an update, a recommendation) are compared as the owner reads them.
 */
function changeOf(item: Pick<InboxItem, "kind" | "namespace" | "payload">): string {
  const { expectedVersion: _version, ...rest } = item.payload;
  const change: Record<string, unknown> = { ...rest };
  const quotes = item.kind === "forget" || item.kind === "pin";
  for (const key of quotes ? [] : ["body", "text"]) {
    const value = change[key];
    if (typeof value === "string") change[key] = normalWords(value);
  }
  const sorted = Object.keys(change)
    .sort()
    .map((key) => [key, change[key]]);
  return JSON.stringify([item.kind, item.namespace, sorted]);
}

/**
 * How a new proposal relates to the ones already waiting: `same` when one for the same target makes the same change
 * (merge into it), `clash` when one for the same target makes a different change (refuse until the owner decides that
 * one), or null when nothing waiting is about the same thing.
 */
export function pendingMatch<I extends Pick<InboxItem, "kind" | "namespace" | "payload">>(
  pending: readonly I[],
  proposed: Pick<InboxItem, "kind" | "namespace" | "payload">,
): { kind: "same" | "clash"; item: I } | null {
  const target = proposalTarget(proposed);
  const sameTarget = pending.filter((item) => proposalTarget(item) === target);
  const change = changeOf(proposed);
  const same = sameTarget.find((item) => changeOf(item) === change);
  if (same) return { kind: "same", item: same };
  const clash = sameTarget[0];
  return clash ? { kind: "clash", item: clash } : null;
}

/** What approving does, in a few words: the card's title. */
export function proposalTitle(proposal: Proposal, agents?: readonly { name: string }[]): string {
  switch (proposal.kind) {
    case "memory":
      return proposal.pinned ? "Remember, and load in every session" : "Remember";
    case "pin":
      return proposal.pinned ? "Load in every session" : "Stop loading in every session";
    case "update":
      return "Change a memory";
    case "forget":
      return "Forget a memory";
    case "agent":
      if (proposal.remove) return `Remove the ${proposal.name} department`;
      if (agents && !agents.some((a) => a.name === proposal.name)) return `Add the ${proposal.name} department`;
      return `Change the ${proposal.name} department`;
    case "recommendation":
      return "Add a standing rule";
    case "unreadable":
      return "A proposal this page can't read";
  }
}

/** The badge word for a proposal's kind. Unpinning gets its own word so it isn't mistaken for a pin. */
export function kindLabel(proposal: Proposal): string {
  if (proposal.kind === "pin") return proposal.pinned ? "Pin" : "Unpin";
  const labels = {
    memory: "Memory",
    update: "Edit",
    forget: "Forget",
    agent: "Department",
    recommendation: "Rule",
    unreadable: "Unreadable",
  } as const;
  return labels[proposal.kind];
}

/** "Every day", "Every 3 days", "Every 6 hours", or null when the department has no schedule. */
export function cadenceLabel(hours: number | null | undefined) {
  if (!hours) return null;
  if (hours % 24 === 0) return hours === 24 ? "Every day" : `Every ${hours / 24} days`;
  return hours === 1 ? "Every hour" : `Every ${hours} hours`;
}

/** A rate from 0 to 1 as "12%", or "None yet" when nothing was counted. */
export const percent = (rate: number | null) => (rate === null ? "None yet" : `${Math.round(rate * 100)}%`);

/** A time zone the runtime knows, or UTC. */
export function timeZoneOrUtc(zone: string | undefined): string {
  if (!zone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return "UTC";
  }
}

/**
 * "Nov 19, 3:04 PM" in the given time zone (UTC by default), with the zone named when it is UTC.
 * `year` adds the year ("Dec 10, 2027, 2:08 AM"): `always`, or `{ nowIso }` to add it only when the
 * year differs from now's in that zone, so a date a year away never reads as one already past.
 */
export function whenLabel(iso: string, timeZone = "UTC", year?: { nowIso: string } | "always") {
  const yearOf = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(d);
  const date = new Date(iso);
  const withYear = year === "always" || (year !== undefined && yearOf(date) !== yearOf(new Date(year.nowIso)));
  const text = new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    ...(withYear ? { year: "numeric" } : {}),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
  return timeZone === "UTC" ? `${text} UTC` : text;
}

/** What to tell the owner when a decision didn't save, and whether reloading the page is the fix. */
export function decisionError(error: { code: string; message: string }): { message: string; refresh: boolean } {
  if (error.code === "conflict") return { message: `${error.message} Reload to see it as it is now.`, refresh: true };
  if (error.code === "not_found") return { message: "This is no longer here. Reload to see what's left.", refresh: true };
  if (error.code === "unauthenticated") return { message: "Your session ended. Sign in again.", refresh: false };
  if (error.code === "invalid_input") return { message: `${error.message}`, refresh: false };
  return { message: "That didn't save. Try again.", refresh: false };
}

/**
 * Where the memory a proposal changes stands: not applicable, as proposed,
 * changed since (so approving will be refused), gone, or couldn't be loaded.
 */
export type MemoryLookup =
  { phase: "none" } | { phase: "found"; memory: Memory } | { phase: "changed"; memory: Memory } | { phase: "missing" } | { phase: "error" };

/** The memories the page looked up, and whether the lookup failed before it could find them all. */
export interface MemoryLookupResult {
  readonly found: ReadonlyMap<string, Memory>;
  readonly failed: boolean;
}

/** The memory this proposal changes, as the lookup found it. */
export function memoryLookup(proposal: Proposal, memories: MemoryLookupResult): MemoryLookup {
  const id = memoryIdOf(proposal);
  if (!id) return { phase: "none" };
  const memory = memories.found.get(id);
  if (memory) {
    const expected =
      proposal.kind === "pin" || proposal.kind === "update" || proposal.kind === "forget" ? proposal.expectedVersion : undefined;
    return expected !== undefined && memory.version !== expected ? { phase: "changed", memory } : { phase: "found", memory };
  }
  return memories.failed ? { phase: "error" } : { phase: "missing" };
}

/** How long a card's subject line runs before it is cut at a word. */
export const SUBJECT_MAX = 90;

/**
 * The memory a pin, unpin, change or forget is about, cut short for the card's headline, so two cards that
 * do the same thing ("Stop loading a memory in every session") to different memories never look alike.
 * New memories and rules show their own words right under the headline, so they need none. Empty when
 * there are no words to show.
 */
export function proposalSubject(proposal: Proposal, lookup: MemoryLookup, max = SUBJECT_MAX): string {
  if (proposal.kind !== "pin" && proposal.kind !== "update" && proposal.kind !== "forget") return "";
  const words = lookup.phase === "found" || lookup.phase === "changed" ? lookup.memory.body : (proposal.body ?? "");
  return gist(words, max);
}

/** One line of a memory's words: a leading "Name (date), on …:" attribution dropped, cut at a word with an ellipsis. */
export function gist(text: string, max = SUBJECT_MAX): string {
  const flat = markdownWords(text)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[A-Z][\w.'-]*\s*\([^)]{1,40}\)(?:,[^:]{0,80})?:\s*/, "")
    .replace(/^["“](.*)["”]$/, "$1");
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.–—-]+$/, "")}…`;
}

/** Departments with a schedule that missed it or haven't run yet: the health panel's list. */
export function flaggedDepartments<H extends { overdue: boolean; neverRun: boolean }>(heartbeat: readonly H[]): H[] {
  return heartbeat.filter((h) => h.overdue || h.neverRun);
}

/** A connection as the approval page lists it: a machine's kit token or an approved connector. */
export interface ConnectionSummary {
  id: string;
  clientName: string;
  redirectHost: string;
  resource: "mcp" | "rest" | "kit" | "app";
  scopes: readonly string[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

/**
 * The badge word, and the facts shown under a connection's name. Dates carry the year when it isn't
 * this year's, and an expiry always does: a token for next December must never read as expired.
 */
export function connectionFacts(connection: ConnectionSummary, nowIso: string, timeZone = "UTC") {
  const now = { nowIso };
  const kind = connection.resource === "kit" ? "Kit token" : connection.resource === "app" ? "Desktop app pass" : "Connector";
  const facts = [
    connection.scopes.length ? `May: ${connection.scopes.join(", ")}` : "May: nothing",
    connection.redirectHost ? `Returns to ${connection.redirectHost}` : "",
    `Added ${whenLabel(connection.createdAt, timeZone, now)}`,
    connection.lastUsedAt ? `Last used ${whenLabel(connection.lastUsedAt, timeZone, now)}` : "Not used yet",
    connection.expiresAt ? `Expires ${whenLabel(connection.expiresAt, timeZone, "always")}` : "",
  ].filter(Boolean);
  return { kind, facts };
}

/** What each memory log operation means, in a word or two. */
export const LOG_OP_LABELS: Readonly<Record<MemoryLogOp, string>> = {
  inject: "Loaded at session start",
  recall: "Recalled",
  remember: "Remembered",
  reinforce: "Reinforced",
  reject: "Rejected",
  propose: "Proposed",
  approve: "Approved",
  archive: "Archived",
  missed: "Missed",
  brief: "Published a brief",
  react: "Reacted",
  answer: "Answered a run",
};

/**
 * A memory log entry's outcome in words. Recalls say what the query matched and how much pinned memory loaded apart
 * ("no matches · 8 pinned loaded"); entries logged before that said only "hit" or "miss" about the query.
 */
export function logOutcomeLabel(entry: Pick<MemoryLogEntry, "op" | "outcome">): string {
  if (entry.op !== "recall" && entry.op !== "inject") return entry.outcome;
  if (entry.outcome === "miss") return NO_MATCHES;
  if (entry.outcome === "hit") return "matched";
  return entry.outcome;
}

/** How many of an entry's memories a log row opens; the rest are counted. */
export const LOG_ROW_MEMORIES = 12;

/** One memory named by a log entry, as the page shows it. */
export interface LogMemoryLine {
  /** A short form of the id, enough to find it. */
  id: string;
  /** The namespace it lives in; "" when the memory couldn't be looked up (removed since, or past the page's cap). */
  namespace: string;
  /** Type and pinned state in words; "private" for the owner's private namespaces; "" when it couldn't be looked up. */
  facts: string;
  /** Its first line; always "" for a private namespace. */
  text: string;
}

/**
 * What a log row shows for each memory an entry names: namespace, type, pinned state and first line. A memory in one
 * of the owner's private namespaces shows its namespace and id only, never its type, pinned state or text. Without
 * `refs` (a page that didn't look the memories up) there are no lines, and the row shows bare ids as before.
 */
export function logMemoryLines(
  entry: Pick<MemoryLogEntry, "memoryIds">,
  refs: ReadonlyMap<string, MemoryRef> | undefined,
): { lines: LogMemoryLine[]; more: number } {
  if (!refs) return { lines: [], more: 0 };
  const lines = entry.memoryIds.slice(0, LOG_ROW_MEMORIES).map((id): LogMemoryLine => {
    const ref = refs.get(id);
    const short = id.length > 13 ? `${id.slice(0, 13)}…` : id;
    if (!ref) return { id: short, namespace: "", facts: "", text: "" };
    if (ref.kind === "private") return { id: short, namespace: ref.namespace, facts: "private", text: "" };
    const facts = [ref.type, ref.pinned ? "pinned" : "not pinned", ref.forgotten ? "forgotten" : ""].filter(Boolean).join(" · ");
    return { id: short, namespace: ref.namespace, facts, text: markdownWords(ref.firstLine) };
  });
  return { lines, more: Math.max(0, entry.memoryIds.length - lines.length) };
}

/** The memory references a page loaded, by id. */
export const memoryRefMap = (refs: readonly MemoryRef[]): ReadonlyMap<string, MemoryRef> => new Map(refs.map((ref) => [ref.id, ref]));

/** How a run's memory activity is summed up on its card: what its calls recalled, saved, proposed, had refused and reported missing. */
const RUN_ACTIVITY: readonly (readonly [string, readonly MemoryLogOp[]])[] = [
  ["recalled", ["inject", "recall"]],
  ["saved", ["remember", "reinforce"]],
  ["proposed", ["propose"]],
  ["refused", ["reject"]],
  ["published", ["brief"]],
  ["reacted", ["react"]],
  ["answered", ["answer"]],
  ["missed", ["missed"]],
  ["archived", ["archive", "approve"]],
];

/** A run's memory activity in words, e.g. "2 recalled · 1 saved · 1 refused"; "" when its calls logged nothing. */
export function runActivitySummary(entries: readonly { op: MemoryLogOp }[]): string {
  return RUN_ACTIVITY.map(([label, ops]) => [label, entries.filter((entry) => ops.includes(entry.op)).length] as const)
    .filter(([, n]) => n > 0)
    .map(([label, n]) => `${n} ${label}`)
    .join(" · ");
}

/** The memory log filter from the page's query string, or undefined for every operation. */
export function logFilter(value: string | undefined): MemoryLogOp | undefined {
  return MEMORY_LOG_OPS.find((op) => op === value);
}

/** A path segment encoded the way T3 Code encodes its own thread links: encodeURIComponent, plus . ! ~ * ' ( ). */
const t3Segment = (value: string) =>
  encodeURIComponent(value).replace(/[.!~*'()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The desktop deep link for a T3 Code thread. `t3-thread://` links work only inside T3 Code's chat; browsers
 * have no handler for them. The app registers `t3code://`, and `t3code://threads/<environment>/<thread>`
 * opens that thread. A v2 link carries both ids (the thread id raw, as T3 Code reads it); other forms carry no
 * environment, so they have no deep link and this returns null.
 */
export function t3ThreadDeepLink(url: string): string | null {
  const v2 = /^t3-thread:\/\/v2\/([^/]+)\/(.+)$/.exec(url);
  const environmentId = v2?.[1];
  const threadId = v2?.[2];
  if (!environmentId || !threadId) return null;
  return `t3code://threads/${t3Segment(environmentId)}/${t3Segment(threadId)}`;
}

/** A run's thread link, only if it is one the Worker accepts (http(s), or a t3-thread:// that opens in the T3 Code app); null otherwise. */
export function threadLink(url: string): { href: string; label: string } | null {
  if (!isThreadUrl(url)) return null;
  if (!url.startsWith("t3-thread://")) return { href: url, label: "Open the thread" };
  const href = t3ThreadDeepLink(url);
  return href ? { href, label: "Open the T3 thread" } : null;
}

/** A department's routines in words, e.g. "weekly-review: every 7 days". */
export function routineLabel(routine: { name: string; cadenceHours: number | null }): string {
  return `${routine.name}: ${cadenceLabel(routine.cadenceHours)?.toLowerCase() ?? "on request"}`;
}

/** How a department runs and is approved, in words. */
export function departmentFacts(department: {
  mode: string;
  approval: string;
  namespace: string;
  model?: string;
  effort?: string;
}): string[] {
  return [
    department.mode === "inline" ? "Runs inline: Employee 0 takes the role on" : "Runs spawned: its own subagent or thread",
    department.approval === "strict" ? "Strict approval: every memory write waits for you" : "Standard approval",
    `Memory: ${department.namespace}`,
    `Model: ${department.model || "the session's"}${department.effort ? `, ${department.effort} effort` : ""}`,
  ];
}

const tokenCount = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n.toLocaleString("en-US");

/**
 * What a run reported it used, in one line: "1.2M tokens in, 96% from cache · 14k out · $0.84 · model-a".
 * Tokens in count cache reads and writes too; the cached share is of that. Empty when the run reported nothing.
 */
export function runUsageLabel(
  run: Pick<Run, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "costUsd" | "model">,
): string {
  const input = (run.inputTokens ?? 0) + (run.cacheReadTokens ?? 0) + (run.cacheWriteTokens ?? 0);
  const parts: string[] = [];
  if (input) {
    const cached = run.cacheReadTokens === null ? "" : `, ${Math.round(((run.cacheReadTokens ?? 0) / input) * 100)}% from cache`;
    parts.push(`${tokenCount(input)} tokens in${cached}`);
  }
  if (run.outputTokens !== null) parts.push(`${tokenCount(run.outputTokens)} out`);
  if (run.costUsd !== null) parts.push(`$${run.costUsd.toFixed(2)}`);
  if (parts.length && run.model) parts.push(run.model);
  return parts.join(" · ");
}

/** How a run's status reads on a page: its words, and whether it is settled ("done"), in progress ("running") or needs a look ("attention"). */
export function runStatusLabel(run: Pick<Run, "status" | "decidedAt">): { words: string; tone: "done" | "running" | "attention" } {
  switch (run.status) {
    case "done":
      return { words: "Done", tone: "done" };
    case "running":
      return { words: "Running", tone: "running" };
    case "failed":
      return { words: "Failed", tone: "attention" };
    case "needs_decision":
      // Waiting means unanswered since it was last asked (decidedAt), not whether an older answer's text is still there.
      return isWaitingOnOwner(run) ? { words: "Needs you", tone: "attention" } : { words: "Answered", tone: "attention" };
  }
}

// ---------------------------------------------------------------------------
// The front page: its words and its harbour, worked out from the data the page already loads.

/** Whose memory a namespace is, in words: "about you", "for every agent", "for the research department", "for the shop codebase". */
export function scopePhrase(namespace: string, agents?: readonly { name: string; namespace: string }[]): string {
  if (namespace === "self") return "about you";
  if (namespace === "global") return "for every agent";
  if (namespace.startsWith("repo:")) return `for the ${namespace.slice("repo:".length)} codebase`;
  const department = agents?.find((a) => a.namespace === namespace || a.name === namespace);
  return department ? `for the ${department.name} department` : `in ${namespace}`;
}

/** What approving does, said with whose memory it is: the inbox card's headline, e.g. "Remember about you". */
export function proposalHeadline(proposal: Proposal, namespace: string, agents?: readonly { name: string; namespace: string }[]): string {
  const scope = scopePhrase(namespace, agents);
  switch (proposal.kind) {
    case "memory":
      return proposal.pinned ? `Remember ${scope}, in every session` : `Remember ${scope}`;
    case "pin":
      return proposal.pinned ? `Load a memory ${scope} in every session` : `Stop loading a memory ${scope} in every session`;
    case "update":
      return `Change a memory ${scope}`;
    case "forget":
      return `Forget a memory ${scope}`;
    case "recommendation":
      return `Add a standing rule ${scope}`;
    case "agent":
    case "unreadable":
      return proposalTitle(proposal, agents);
  }
}

/**
 * Where a proposal came from, in human terms. The recorded caller is "owner", "owner (setup)",
 * "assistant:kit:<machine>" or "assistant:<client id>", optionally followed by what the caller said about
 * itself in quotes; only the recorded caller is trusted, so the self-description is left to the details.
 */
export function sourceLabel(source: string, department: string): string {
  const caller = source.split(" — ")[0]?.trim() ?? "";
  const as = department ? `the ${department} department` : "";
  if (caller === "owner") return "From you";
  if (caller === "owner (setup)") return "From setup";
  if (caller.startsWith("assistant:kit:")) {
    const machine = caller.slice("assistant:kit:".length);
    return `From ${as || "an agent"}${machine ? ` on ${machine}` : ""}`;
  }
  if (caller.startsWith("assistant:")) return `From ${as || "an agent"} through a connected app`;
  if (as) return `From ${as}`;
  return caller ? `From ${caller}` : "From an unnamed source";
}

/** The front page's dateline: "Monday, November 30, 2026" in the owner's time zone. */
export function editionDate(nowIso: string, timeZone = "UTC"): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(
    new Date(nowIso),
  );
}

/** The sky over the harbour, from the hour where the owner is. */
export type Sky = "dawn" | "day" | "dusk" | "night";
export function skyOf(nowIso: string, timeZone = "UTC"): Sky {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(new Date(nowIso)));
  if (hour >= 5 && hour < 9) return "dawn";
  if (hour >= 9 && hour < 17) return "day";
  return hour >= 17 && hour < 21 ? "dusk" : "night";
}

/** How many department colours the stylesheet has (.hue-0 and up). */
export const HUES = 8;

/** A department's colour, the same on every page. The multiplier keeps the starter departments all different. */
export function hueOf(name: string): number {
  let hash = 0;
  for (const char of name) hash = (hash * 496 + (char.codePointAt(0) ?? 0)) % 9973;
  return hash % HUES;
}

const WEEK_MS = 7 * 86_400_000;

/** How many of the newest runs the front page reads for its week column, the lead and each department's newest run. */
export const RECENT_RUNS = 50;

/** How many of the week's runs the column lists before "and N more". */
export const WEEK_ROWS = 8;

/** The week's runs as the column shows them: the first few, and how many more there are in words ("" when none). */
export function weekList<R>(week: readonly R[]): { shown: R[]; more: string } {
  const extra = week.length - WEEK_ROWS;
  return {
    shown: week.slice(0, WEEK_ROWS),
    more: extra > 0 ? `And ${extra} more; each department's page has them all.` : "",
  };
}

/** A run's job name, or a stand-in when it gave none. */
export const jobLabel = (job: string) => job || "a job";

/**
 * What a department's line says when none of its runs is among the newest ones read. When the list was cut off at
 * RECENT_RUNS, its runs may simply be older, so it says "No recent runs" rather than claiming there are none.
 */
export const noRunWords = (listCut: boolean, loaded = true) =>
  !loaded ? "Runs couldn't be loaded" : listCut ? "No recent runs" : "No runs yet";

/** Whether the week's runs were cut off: the list read was full and every run in it started this week. */
export const weekCut = (listCut: boolean, week: readonly unknown[], read: readonly unknown[]) => listCut && week.length === read.length;

/** The runs started in the seven days before now, newest first. */
export function runsThisWeek<R extends Pick<Run, "startedAt">>(runs: readonly R[], nowIso: string): R[] {
  const since = Date.parse(nowIso) - WEEK_MS;
  return runs.filter((run) => Date.parse(run.startedAt) >= since).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** How many windows a house has; more runs than this in a week light them all. */
export const HOUSE_WINDOWS = 9;

/** A department as a house on the harbour: one lit window per run this week, and a lantern when it waits on the owner. */
export interface House {
  name: string;
  hue: number;
  lit: number;
  asks: boolean;
  words: string;
}

/** The harbour's houses. A null list is one that couldn't be loaded; `cut` means the week's count is a floor. */
export function harbour(
  departments: readonly { name: string }[],
  week: readonly Pick<Run, "agent">[] | null,
  waiting: readonly Pick<Run, "agent">[] | null,
  cut = false,
): House[] {
  return departments.map(({ name }) => {
    const runs = week?.filter((run) => run.agent === name).length ?? 0;
    const asks = waiting?.some((run) => run.agent === name) ?? false;
    const ran = !week ? "" : runs || cut ? `${countLabel(runs, cut)} ${runs === 1 && !cut ? "run" : "runs"}` : "No runs";
    return { name, hue: hueOf(name), lit: Math.min(runs, HOUSE_WINDOWS), asks, words: asks ? "Asks you" : ran };
  });
}

/** Each department's newest run, by department name. */
export function latestRunByDepartment<R extends Pick<Run, "agent" | "startedAt">>(runs: readonly R[]): Map<string, R> {
  const latest = new Map<string, R>();
  for (const run of runs) {
    const seen = latest.get(run.agent);
    if (!seen || run.startedAt > seen.startedAt) latest.set(run.agent, run);
  }
  return latest;
}

const count = (n: number, one: string, many: string) => (n === 1 ? `One ${one}` : `${n} ${many}`);
const lower = (n: number, one: string, many: string) => (n === 1 ? `one ${one}` : `${n} ${many}`);

/** What the front page leads with. Counts that couldn't be loaded are null and left out rather than guessed. */
export interface FrontPageLead {
  kicker: string;
  headline: string;
  dek: string;
  /** Links down the page to what is waiting: the section's id and the words on the link. */
  jumps: { anchor: "needs-you" | "inbox"; label: string }[];
}

export function frontPageLead(input: {
  openDecisions: number | null;
  pendingProposals: number | null;
  weekRuns: readonly Pick<Run, "status" | "decidedAt">[] | null;
  /** True when the week's runs were cut off at the newest RECENT_RUNS, so the count is a floor. */
  weekCut?: boolean;
  /** Briefs published today; null when they couldn't be loaded. Optional so callers without briefs can leave it out. */
  briefsToday?: number | null;
  /** True when there were more of today's briefs than were read, so the count is a floor. */
  briefsCut?: boolean;
  offSchedule: readonly { agent: string; routine: string; overdue: boolean }[];
}): FrontPageLead {
  const asks = input.openDecisions ?? 0;
  const proposals = input.pendingProposals ?? 0;
  let headline: string;
  if (asks && proposals)
    headline = `${count(asks, "question", "questions")} and ${lower(proposals, "proposal", "proposals")} are waiting on you`;
  else if (asks) headline = asks === 1 ? "One question is waiting on your answer" : `${asks} questions are waiting on your answers`;
  else if (proposals) headline = `${count(proposals, "proposal waits", "proposals wait")} for your yes or no`;
  else if (input.openDecisions === null || input.pendingProposals === null) headline = "Part of this page couldn't be loaded";
  else headline = "Nothing needs you today";

  const sentences: string[] = [];
  if (input.weekRuns) {
    const runs = input.weekRuns;
    if (!runs.length) sentences.push("Your departments haven't filed a run this week.");
    else {
      const by = (status: Run["status"]) => runs.filter((r) => r.status === status).length;
      // A question stays needs_decision after the owner answers it, until the department closes the run; one asked
      // again is waiting again (decidedAt cleared) even though the old answer's text is still on the run.
      const waiting = runs.filter(isWaitingOnOwner).length;
      const answered = by("needs_decision") - waiting;
      const parts = [
        by("done") ? `${by("done")} done` : "",
        by("running") ? `${by("running")} still running` : "",
        by("failed") ? `${by("failed")} failed` : "",
        waiting ? `${waiting} waiting on your answer` : "",
        answered ? `${answered} answered by you` : "",
      ].filter(Boolean);
      sentences.push(
        input.weekCut
          ? `This week your departments ran more than ${runs.length} jobs; of the latest ${runs.length}, ${parts.join(", ")}.`
          : `This week your departments ran ${lower(runs.length, "job", "jobs")}: ${parts.join(", ")}.`,
      );
    }
  }
  if (input.briefsToday)
    sentences.push(
      input.briefsCut
        ? `More than ${input.briefsToday} briefs came in today; the newest ${input.briefsToday} are on this page.`
        : input.briefsToday === 1
          ? "One brief came in today."
          : `${input.briefsToday} briefs came in today.`,
    );
  const late = input.offSchedule.filter((h) => h.overdue);
  if (late.length === 1) sentences.push(`${late[0]?.agent} · ${late[0]?.routine} is overdue.`);
  else if (late.length > 1) sentences.push(`${late.length} scheduled routines are overdue.`);
  const jumps: FrontPageLead["jumps"] = [];
  if (asks) jumps.push({ anchor: "needs-you", label: asks === 1 ? "Answer the question" : `Answer ${asks} questions` });
  if (proposals) jumps.push({ anchor: "inbox", label: proposals === 1 ? "Decide the proposal" : `Decide ${proposals} proposals` });
  return { kicker: asks || proposals ? "Needs you" : "All quiet", headline, dek: sentences.join(" "), jumps };
}

// ---------------------------------------------------------------------------
// Today's briefs on the front page, and the owner's reactions to them.

/** How long a brief counts as today's: the front page shows those published in the last 24 hours. */
export const BRIEF_WINDOW_MS = 86_400_000;

/** How many of today's briefs the front page shows, newest first. */
export const TODAYS_BRIEFS = 10;

/** A count for the page's index: a floor ("10+") when the list was cut off. */
export const countLabel = (n: number, cut: boolean) => (cut ? `${n}+` : String(n));

/** The line under "Today's briefs" when there were more than the page shows; "" otherwise. */
export const briefsCutWords = (shown: number, cut: boolean) =>
  cut ? `The newest ${shown} of the last 24 hours; each department's page has the rest of its runs.` : "";

/** The kicker over a brief, by its kind. */
export const BRIEF_KIND_LABELS: Readonly<Record<BriefKind, string>> = {
  digest: "Digest",
  reading: "Reading",
  stock: "Markets",
  checkin: "Check-in",
  journal: "Your journal",
  note: "Note",
  queue: "Your queue",
  log: "Done today",
};

/** The words on each reaction button. More and less teach your agents what you want; save and skip are only noted. */
export const REACTION_LABELS: Readonly<Record<Reaction, string>> = {
  more: "More like this",
  less: "Less like this",
  saved: "Save",
  skipped: "Skip",
};

/** The reaction a form sent, or undefined when it isn't one. */
export function reactionOf(value: string): Reaction | undefined {
  return REACTIONS.find((r) => r === value);
}

/** What the page confirms after a reaction saved, keyed by the `done` value the redirect carries. */
export const REACTION_DONE: Readonly<Record<`reacted-${Reaction}`, string>> = {
  "reacted-more": "Noted: more like this. Your agents will lean that way.",
  "reacted-less": "Noted: less like this. Your agents will lean away from it.",
  "reacted-saved": "Saved.",
  "reacted-skipped": "Skipped.",
};

/** A brief item's link, only when it is an http(s) address the page may open; null otherwise. */
export function briefItemHref(url: string | undefined): string | null {
  return url && isItemUrl(url) ? url : null;
}

/** Briefs whose body has more words than this show the start and keep the rest behind a toggle. */
export const BRIEF_BODY_PREVIEW = 360;

/** Where a link in a brief's Markdown may go: an http(s) address, or a T3 Code thread that opens in the app; null shows only its label. */
export const briefLinkHref = (url: string): string | null => briefItemHref(url) ?? threadLink(url)?.href ?? null;

/** A brief's body (Markdown) as blocks the page draws as text. */
export const briefBody = (body: string): MdBlock[] => markdownBlocks(body, briefLinkHref);

/** What an agent wrote for the owner to read (a run's summary, an exchange, a reason), as blocks the page draws as text. */
export const prose = briefBody;

/**
 * Text the owner is asked to approve or look over because agents will load
 * it (a memory, a department's prompt): its Markdown drawn, and nothing in
 * it hidden, so a link shows its address beside its label.
 */
export const reviewText = (text: string): MdBlock[] => markdownBlocks(text, briefLinkHref, { faithful: true });

/**
 * An agent's question as a card's heading and what follows it: the first
 * paragraph or heading is the heading's words, the rest sits under it. A
 * question that opens with a list, code or a table has no heading of its own.
 */
export function askOf(text: string): { title: MdInline[]; rest: MdBlock[] } {
  const blocks = prose(text);
  const [first, ...rest] = blocks;
  if (first?.kind === "paragraph" || first?.kind === "heading") return { title: first.children, rest };
  return { title: [], rest: blocks };
}

/**
 * The start of a long brief's body, for the page to show above "Read it all":
 * cut on the Markdown's structure at a word, never inside a link or a `**`.
 * Null when it all fits.
 */
export const briefPreview = (blocks: readonly MdBlock[]): MdBlock[] | null => clipBlocks(blocks, BRIEF_BODY_PREVIEW);

// ---------------------------------------------------------------------------
// What the owner chose on each brief and item, from the reactions stored.

/** What the owner chose on one brief or item: which way they lean, and whether they kept or skipped it. Newest wins. */
export interface Chosen {
  lean: "more" | "less" | null;
  keep: "saved" | "skipped" | null;
}

const chosenKey = (briefId: string, itemKey: string | null) => `${briefId}\u0000${itemKey ?? ""}`;

/** The owner's current choices, by brief and item, from their reactions in any order. */
export function chosenReactions(
  reactions: readonly { briefId: string; itemKey: string | null; reaction: Reaction; createdAt: string }[],
): (briefId: string, itemKey: string | null) => Chosen {
  const latest = new Map<string, { lean?: { r: "more" | "less"; at: string }; keep?: { r: "saved" | "skipped"; at: string } }>();
  for (const { briefId, itemKey, reaction, createdAt } of reactions) {
    const key = chosenKey(briefId, itemKey);
    const now = latest.get(key) ?? {};
    if (reaction === "more" || reaction === "less") {
      if (!now.lean || createdAt > now.lean.at) now.lean = { r: reaction, at: createdAt };
    } else if (!now.keep || createdAt > now.keep.at) now.keep = { r: reaction, at: createdAt };
    latest.set(key, now);
  }
  return (briefId, itemKey) => {
    const found = latest.get(chosenKey(briefId, itemKey));
    return { lean: found?.lean?.r ?? null, keep: found?.keep?.r ?? null };
  };
}

/** Whether a reaction is the one chosen. */
export const isChosen = (chosen: Chosen, reaction: Reaction) => chosen.lean === reaction || chosen.keep === reaction;

/** What choosing a reaction makes the choice: it replaces the one of its pair (more/less, saved/skipped). */
export const choose = (chosen: Chosen, reaction: Reaction): Chosen =>
  reaction === "more" || reaction === "less" ? { ...chosen, lean: reaction } : { ...chosen, keep: reaction };

/** A reaction button's words: its label, with a tick when it is the one chosen. */
export const reactionButtonWords = (chosen: Chosen, reaction: Reaction) =>
  isChosen(chosen, reaction) ? `${REACTION_LABELS[reaction]} ✓` : REACTION_LABELS[reaction];
