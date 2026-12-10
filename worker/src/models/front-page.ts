// The front page as data: everything the approval page at `/` shows, worked
// out on the server from the records it loads, as plain strings, numbers and
// links. The React app in web/ renders this and nothing else, as text: it
// never formats a record itself and never inserts HTML, so every rule about
// what the page shows lives here, with tests (tests/front-page.test.ts, tests/approval-model.test.ts).
// The schema is the contract between the Worker and the page: the page parses
// every response with it before rendering.
//
// Pure: no I/O, no framework.
import { z } from "zod";
import {
  askOf,
  BRIEF_KIND_LABELS,
  briefBody,
  briefItemHref,
  briefPreview,
  briefsCutWords,
  cadenceLabel,
  type Chosen,
  chosenReactions,
  connectionFacts,
  countLabel,
  departmentFacts,
  editionDate,
  flaggedDepartments,
  frontPageLead,
  harbour,
  hueOf,
  jobLabel,
  kindLabel,
  latestRunByDepartment,
  LOG_OP_LABELS,
  logMemoryLines,
  logOutcomeLabel,
  memoryLookup,
  noRunWords,
  percent,
  proposalHeadline,
  proposalSubject,
  prose,
  readProposal,
  reviewText,
  routineLabel,
  runStatusLabel,
  runsThisWeek,
  scopePhrase,
  skyOf,
  sourceLabel,
  threadLink,
  weekCut,
  weekList,
  whenLabel,
  type ConnectionSummary,
  type MemoryLookup,
  type MemoryLookupResult,
  type Proposal,
} from "./approval.ts";
import { MdBlockSchema, MdInlineSchema, type MdBlock } from "./markdown-blocks.ts";
import { blocksMarkdown } from "./brief-blocks.ts";
import { markdownWords } from "./markdown.ts";
import {
  changeHeadline,
  changeKind,
  definitionHeadline,
  definitionUndoEffect,
  loadsWhere,
  MEMORY_MODES,
  undoEffect,
  VIA_LABELS,
  type ChangeInRun,
  type DefinitionChange,
  type DefinitionState,
  type MemoryMode,
  type MemoryState,
} from "./memory-changes.ts";
import {
  MEMORY_LOG_OPS,
  REACTIONS,
  type AgentDefinition,
  type Brief,
  type computeMetrics,
  type Exchange,
  type InboxItem,
  type Memory,
  type MemoryLogEntry,
  type MemoryLogOp,
  type MemoryRef,
  type ReactionRecord,
  type Run,
} from "./mirror.ts";
import { monthLabel, monthOf, spendLead, usdLabel, type SpendSummary } from "./spend.ts";

export type Metrics = ReturnType<typeof computeMetrics>;

/** One part of a page: loaded, or the reason it couldn't be. */
export type Loaded<T> = { ok: true; value: T } | { ok: false; message: string };

/** What the front page shows about memory: the owner's choice, and what changed in the last day. */
export interface MemoryReview {
  /** Whether memory changes wait for the owner; null when it couldn't be read, so the page claims neither. */
  mode: MemoryMode | null;
  changes: Loaded<ChangeInRun[]>;
  /** True when more changed in the last day than is listed. */
  cut: boolean;
}

/** What the server loaded for the front page; `frontPageView` turns it into what the page shows. */
export interface FrontPageInput {
  /** Runs waiting on the owner. */
  runs: Loaded<Run[]>;
  /** The newest runs of every status (up to RECENT_RUNS), for the week's column and the harbour's windows. */
  recentRuns: Loaded<Run[]>;
  /** True when there were more runs than were read, so a department missing from them may just have older runs. */
  recentRunsCut?: boolean;
  /** When the page is rendered (ISO): its date, its sky and "this week". */
  now: string;
  /** Today's briefs: what runs published for the owner in the last day, newest first (up to TODAYS_BRIEFS). */
  briefs: Loaded<Brief[]>;
  /** True when more briefs came in today than were read. */
  briefsCut?: boolean;
  /** The owner's reactions since today's briefs came in, so each shows the button they chose. Left out, none is chosen. */
  reactions?: readonly ReactionRecord[];
  inbox: Loaded<InboxItem[]>;
  memories: MemoryLookupResult;
  /** The thread of the run each proposal came from, by run id, for proposals whose run has one. */
  proposalThreads?: ReadonlyMap<string, string>;
  agents: AgentDefinition[] | undefined;
  metrics: Loaded<Metrics>;
  /** Kit tokens and connectors that can reach the Mirror. */
  connections: Loaded<ConnectionSummary[]>;
  departments: Loaded<AgentDefinition[]>;
  exchanges: Loaded<Exchange[]>;
  memoryLog: Loaded<MemoryLogEntry[]>;
  /** The memory log's filter, when one is chosen. */
  logOp?: MemoryLogOp;
  /** What changed in memory in the last day, and whether changes wait for the owner. Left out, the page doesn't show it. */
  memory?: MemoryReview;
  /** What the agents cost this month, for the Spend panel. Left out, the page doesn't show it. */
  spend?: Loaded<SpendSummary>;
  timeZone: string;
}

// ---------------------------------------------------------------------------
// The schema: what the page receives.

const loaded = <T extends z.ZodType>(value: T) =>
  z.discriminatedUnion("ok", [z.object({ ok: z.literal(true), value }), z.object({ ok: z.literal(false), message: z.string() })]);

/** A link the page may follow: a path on this site, an http(s) address, or a thread link the Worker accepted. */
export const LinkSchema = z.object({ href: z.string(), label: z.string() });
export type Link = z.infer<typeof LinkSchema>;

/** A name and value ("Type: rule"); with no name, a tag. */
const FactSchema = z.object({ name: z.string(), value: z.string() });

/** One piece of a card's body. Every field is text the page shows as text. */
const Md = z.array(MdBlockSchema);

/**
 * A card's body, block by block. `md` is what an agent wrote (a memory, a
 * prompt), read as Markdown into blocks the page draws as text; `text` is the
 * page's own words.
 */
export const BlockSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("quote"), md: Md }),
  z.object({ kind: z.literal("note"), text: z.string() }),
  z.object({ kind: z.literal("text"), label: z.string(), md: Md }),
  z.object({ kind: z.literal("facts"), facts: z.array(FactSchema) }),
  z.object({ kind: z.literal("notice"), tone: z.enum(["warn", "bad"]), text: z.string() }),
  z.object({ kind: z.literal("list"), label: z.string(), items: z.array(z.object({ title: z.string(), md: Md })) }),
  z.object({ kind: z.literal("more"), summary: z.string(), md: Md }),
]);
export type Block = z.infer<typeof BlockSchema>;

/** A row of a card's hidden details: its name, and its value as text with optional links. */
const RowSchema = z.object({ name: z.string(), parts: z.array(z.object({ text: z.string(), href: z.string().nullable() })) });
export type Row = z.infer<typeof RowSchema>;

const ToneSchema = z.enum(["done", "running", "attention"]);
const StatusSchema = z.object({ words: z.string(), tone: ToneSchema });

const HouseSchema = z.object({ name: z.string(), hue: z.number().int(), lit: z.number().int(), asks: z.boolean(), words: z.string() });

const ChosenSchema = z.object({ lean: z.enum(["more", "less"]).nullable(), keep: z.enum(["saved", "skipped"]).nullable() });

const BriefCardSchema = z.object({
  id: z.string(),
  kicker: z.string(),
  title: z.string(),
  when: z.string(),
  /** The start of a long body, shown above "Read it all"; null when it all fits. */
  preview: z.array(MdBlockSchema).nullable(),
  /** The body, Markdown read into blocks the page draws as text. */
  body: z.array(MdBlockSchema),
  /** What the owner chose on the whole brief, from the reactions stored. */
  chosen: ChosenSchema,
  items: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      href: z.string().nullable(),
      source: z.string(),
      summary: Md,
      chosen: ChosenSchema,
    }),
  ),
});

const RunCardSchema = z.object({
  id: z.string(),
  agent: z.string(),
  hue: z.number().int(),
  /** The question's opening words, the card's heading; empty when it opens with a list, code or a table. */
  ask: z.array(MdInlineSchema),
  /** The rest of the question, under the heading. */
  askMore: Md,
  /** A long question is set as text rather than as a headline. */
  long: z.boolean(),
  summary: Md,
  thread: LinkSchema.nullable(),
  /** The version the answer is sent against, so an answer to a question that changed since is refused. */
  updatedAt: z.string(),
  when: z.string(),
  details: z.array(RowSchema),
});

const InboxCardSchema = z.object({
  id: z.string(),
  kind: z.string(),
  when: z.string(),
  headline: z.string(),
  /** The memory a pin, change or forget is about, in a line, so cards that do the same thing to different memories differ. Empty when none. */
  subject: z.string(),
  blocks: z.array(BlockSchema),
  source: z.string(),
  /** The thread of the run the proposal came from, when it has one. */
  thread: LinkSchema.nullable(),
  reason: Md,
  details: z.array(RowSchema),
});

const ChangeCardSchema = z.object({
  id: z.string(),
  /** The department's colour, or null for the lighthouse: the owner, or an agent outside any department. */
  hue: z.number().int().nullable(),
  undone: z.string().nullable(),
  headline: z.string(),
  loads: z.string().nullable(),
  when: z.string(),
  who: z.string(),
  snippet: z.string(),
  blocks: z.array(BlockSchema),
  details: z.array(RowSchema),
  undoEffect: z.string(),
});
export type ChangeCard = z.infer<typeof ChangeCardSchema>;

const DepartmentRowSchema = z.object({
  name: z.string(),
  hue: z.number().int(),
  description: Md,
  status: StatusSchema.nullable(),
  /** "job · when" for its newest run; when there is none, why. */
  latest: z.string(),
  facts: z.array(z.string()),
});

const WeekRowSchema = z.object({
  id: z.string(),
  agent: z.string(),
  hue: z.number().int(),
  status: StatusSchema,
  job: z.string(),
  when: z.string(),
  thread: LinkSchema.nullable(),
});

const HealthSchema = z.object({
  flagged: z.array(z.object({ overdue: z.boolean(), name: z.string(), when: z.string() })),
  onSchedule: z.string(),
  stats: z.array(z.object({ name: z.string(), value: z.string(), hint: z.string() })),
});

export const LogRowSchema = z.object({
  id: z.string(),
  label: z.string(),
  attention: z.boolean(),
  when: z.string(),
  line: z.string(),
  /** The memories it names, opened up, when the page looked them up. */
  memories: z.array(z.object({ id: z.string(), namespace: z.string(), facts: z.string(), text: z.string() })),
  /** How many more it names than are listed. */
  more: z.number().int(),
  reason: Md,
});

const ExchangeCardSchema = z.object({
  id: z.string(),
  answered: z.boolean(),
  title: z.string(),
  when: z.string(),
  question: Md,
  answerLabel: z.string(),
  answer: Md,
  thread: LinkSchema.nullable(),
});

const ConnectionCardSchema = z.object({ id: z.string(), kind: z.string(), name: z.string(), facts: z.array(z.string()) });

export const FrontPageViewSchema = z.object({
  sky: z.enum(["dawn", "day", "dusk", "night"]),
  dateline: z.string(),
  lead: z.object({
    kicker: z.string(),
    quiet: z.boolean(),
    headline: z.string(),
    dek: z.string(),
    jumps: z.array(LinkSchema),
  }),
  houses: z.array(HouseSchema),
  index: z.array(z.object({ anchor: z.string(), label: z.string(), count: z.string() })),
  briefs: z.object({ shown: z.boolean(), note: z.string(), list: loaded(z.array(BriefCardSchema)) }),
  runs: loaded(z.array(RunCardSchema)),
  inbox: z.object({ description: z.string(), empty: z.string(), warning: z.string(), list: loaded(z.array(InboxCardSchema)) }),
  changes: z
    .object({
      mode: z.enum(MEMORY_MODES).nullable(),
      intro: z.string(),
      count: z.string(),
      more: z.string(),
      list: loaded(z.array(ChangeCardSchema)),
    })
    .nullable(),
  departments: loaded(z.array(DepartmentRowSchema)),
  week: z.object({ more: z.string(), list: loaded(z.array(WeekRowSchema)) }),
  health: loaded(HealthSchema),
  log: z.object({
    op: z.enum(MEMORY_LOG_OPS).nullable(),
    options: z.array(z.object({ value: z.string(), label: z.string() })),
    empty: z.string(),
    list: loaded(z.array(LogRowSchema)),
  }),
  exchanges: loaded(z.array(ExchangeCardSchema)),
  connections: loaded(z.array(ConnectionCardSchema)),
  /** The Spend panel: this month so far, out of pocket and covered by plans. Null when the page doesn't show it. */
  spend: loaded(
    z.object({
      month: z.string(),
      stats: z.array(z.object({ name: z.string(), value: z.string(), hint: z.string() })),
      cloudflare: z.string(),
      missing: z.string(),
      dek: z.string(),
    }),
  ).nullable(),
});
export type FrontPageView = z.infer<typeof FrontPageViewSchema>;

// ---------------------------------------------------------------------------
// What each action says on the item once it saved.

/** The words an inbox card shows once the owner's decision saved. */
export const DECIDED_WORDS = {
  approve: "Approved. The change is applied.",
  reject: "Rejected. Nothing changed.",
} as const;

/** The words a run card shows once the answer saved. */
export const ANSWERED_WORDS = "Answer sent. The agent reads it on its next run.";

/** The words a connection shows once it was revoked. */
export const REVOKED_WORDS = "Revoked. It can no longer reach the Mirror.";

/** The toggle under a long brief's preview: what it says while the rest is hidden, and while it shows. */
export const BRIEF_TOGGLE_WORDS = { closed: "Read it all", open: "Show less" } as const;

/** What the toggle under a long brief says. */
export const briefToggleWords = (open: boolean) => (open ? BRIEF_TOGGLE_WORDS.open : BRIEF_TOGGLE_WORDS.closed);

/** The words a memory change shows once it was undone. */
export const UNDONE_WORDS = "Undone. The memory is back as it was before that change.";

/** What a reaction button says once it saved, on the brief or item it was for. */
export const REACTED_WORDS = {
  more: "Noted: more like this. Your agents will lean that way.",
  less: "Noted: less like this. Your agents will lean away from it.",
  saved: "Saved.",
  skipped: "Skipped.",
} as const satisfies Record<(typeof REACTIONS)[number], string>;

/** What a button says while it saves and once it saved: the button the owner clicked carries the result. */
export interface ButtonWords {
  idle: string;
  pending: string;
  done: string;
}
export const BUTTON_WORDS = {
  approve: { idle: "Approve", pending: "Approving…", done: "Approved ✓" },
  reject: { idle: "Reject", pending: "Rejecting…", done: "Rejected" },
  answer: { idle: "Send answer", pending: "Sending…", done: "Answer sent ✓" },
  revoke: { idle: "Revoke", pending: "Revoking…", done: "Revoked" },
  undo: { idle: "Undo", pending: "Undoing…", done: "Undone ✓" },
} as const satisfies Record<string, ButtonWords>;

/** What a button that didn't save says: clicking it again sends the same thing. */
export const RETRY_WORDS = "Didn't save. Try again";

/**
 * Where an action button is: waiting for a click, saving, saved, failed (click to send it again), or off because
 * another button on the same item is saving or saved.
 */
export type ButtonState = "idle" | "pending" | "done" | "failed" | "off";

/** The words on a button in that state. */
export const buttonLabel = (words: ButtonWords, state: ButtonState) =>
  state === "pending" ? words.pending : state === "done" ? words.done : state === "failed" ? RETRY_WORDS : words.idle;

/**
 * The state of one of an item's buttons, from the item's one action: `mine` is whether that action was this button's
 * (the last click was on it).
 */
export function buttonState(action: { isPending: boolean; isSuccess: boolean; isError: boolean }, mine: boolean): ButtonState {
  if (action.isPending) return mine ? "pending" : "off";
  if (action.isSuccess) return mine ? "done" : "off";
  if (action.isError && mine) return "failed";
  return "idle";
}

// ---------------------------------------------------------------------------
// Building the view.

const text = (part: string) => ({ text: part, href: null });
const row = (name: string, value: string): Row => ({ name, parts: [text(value)] });
/** Detail rows, leaving out the empty ones. */
const rows = (pairs: readonly (readonly [string, string])[]): Row[] => pairs.filter(([, value]) => value).map(([n, v]) => row(n, v));
const fact = (name: string, value: string) => ({ name, value });
const EVERY_SESSION = fact("", "Pinned: every session");

function memoryNow(memory: Memory): Block[] {
  return [
    { kind: "text", label: "Now", md: reviewText(memory.body) },
    {
      kind: "facts",
      facts: [fact("Type", memory.type), fact("Namespace", memory.namespace), ...(memory.pinned ? [EVERY_SESSION] : [])],
    },
  ];
}

/** The memory as it is now, or why it can't be shown. `proposed` is its text when the proposal was made. */
function currentMemory(current: MemoryLookup, proposed?: string): Block[] {
  const snapshot: Block[] = proposed !== undefined ? [{ kind: "text", label: "When proposed", md: reviewText(proposed) }] : [];
  switch (current.phase) {
    case "none":
      return [];
    case "error":
      return snapshot.length ? snapshot : [{ kind: "note", text: "The memory's current text couldn't be loaded." }];
    case "missing":
      return [
        { kind: "notice", tone: "warn", text: "This memory is no longer in the Mirror, so approving will fail. Reject it to clear it." },
        ...snapshot,
      ];
    case "changed":
      return [
        {
          kind: "notice",
          tone: "warn",
          text: "This memory changed after it was proposed, so approving will be refused. Reject it; the agent can propose again.",
        },
        ...(current.memory.body !== proposed ? snapshot : []),
        ...memoryNow(current.memory),
      ];
    case "found":
      return memoryNow(current.memory);
  }
}

/** The proposed change in readable form, next to the memory it changes as it is now. */
export function proposalBlocks(proposal: Proposal, namespace: string, current: MemoryLookup): Block[] {
  switch (proposal.kind) {
    case "memory":
      return [
        { kind: "quote", md: reviewText(proposal.body) },
        {
          kind: "note",
          text: proposal.pinned
            ? "Approving saves it and loads it at the start of every session."
            : "Approving saves it; agents find it when they search.",
        },
      ];
    case "pin":
      return [
        ...currentMemory(current, proposal.body),
        {
          kind: "note",
          text: proposal.pinned
            ? "Approving loads this at the start of every session."
            : "Approving stops loading this in every session; agents can still find it when they search.",
        },
      ];
    case "update": {
      const before = "memory" in current ? current.memory : undefined;
      const facts = [
        ...(proposal.type !== undefined ? [fact("Type", before ? `${before.type} → ${proposal.type}` : proposal.type)] : []),
        ...(proposal.namespace !== undefined
          ? [fact("Namespace", before ? `${before.namespace} → ${proposal.namespace}` : proposal.namespace)]
          : []),
      ];
      return [
        ...currentMemory(current),
        ...(proposal.pinned !== undefined
          ? [
              {
                kind: "note",
                text: proposal.pinned
                  ? "Approving also loads it at the start of every session."
                  : "Approving also stops loading it in every session.",
              } as const,
            ]
          : []),
        ...(proposal.body !== undefined ? [{ kind: "text", label: "Proposed", md: reviewText(proposal.body) } as const] : []),
        ...(facts.length ? [{ kind: "facts", facts } as const] : []),
      ];
    }
    case "forget":
      return [
        ...currentMemory(current, proposal.body),
        { kind: "note", text: "Approving forgets this memory; agents won't load or find it again." },
      ];
    case "agent": {
      const cadence = cadenceLabel(proposal.cadenceHours);
      const facts = [
        fact("Memory", namespace),
        ...(proposal.mode ? [fact("Runs", proposal.mode)] : []),
        ...(proposal.approval ? [fact("Approval", proposal.approval)] : []),
        ...(proposal.model !== undefined ? [fact("Model", proposal.model || "the session's")] : []),
        ...(proposal.effort !== undefined ? [fact("Effort", proposal.effort || "the session's")] : []),
        ...(cadence ? [fact("Scheduled", cadence)] : []),
        ...(proposal.tools ? [fact("Tools", proposal.tools.length ? proposal.tools.join(", ") : "None")] : []),
      ];
      const blocks: Block[] = [];
      if (proposal.description) blocks.push({ kind: "text", label: "What it does", md: reviewText(proposal.description) });
      blocks.push({ kind: "facts", facts });
      if (proposal.routines)
        blocks.push(
          proposal.routines.length
            ? {
                kind: "list",
                label: "Routines",
                items: proposal.routines.map((r) => ({ title: routineLabel(r), md: reviewText(r.prompt) })),
              }
            : { kind: "note", text: "Approving removes all its routines." },
        );
      if (proposal.prompt)
        blocks.push({
          kind: "more",
          summary: `Show the prompt (${proposal.prompt.length.toLocaleString("en-US")} characters)`,
          md: reviewText(proposal.prompt),
        });
      if (proposal.remove) blocks.push({ kind: "note", text: "Approving removes this department." });
      return blocks;
    }
    case "recommendation":
      return [
        { kind: "quote", md: reviewText(proposal.text) },
        { kind: "note", text: `Approving pins it as a rule in ${namespace}, so every session there loads it.` },
      ];
    case "unreadable":
      return [
        { kind: "notice", tone: "warn", text: "This proposal's details don't match its kind. Here is exactly what was sent." },
        // Exactly what was sent, character for character: never read as Markdown.
        { kind: "more", summary: "What was sent", md: asWritten(proposal.raw) },
      ];
  }
}

function inboxCard(item: InboxItem, input: FrontPageInput) {
  const proposal = readProposal(item);
  const lookup = memoryLookup(proposal, input.memories);
  const thread = item.runId ? input.proposalThreads?.get(item.runId) : undefined;
  return {
    id: item.id,
    kind: kindLabel(proposal),
    when: whenLabel(item.createdAt, input.timeZone),
    headline: proposalHeadline(proposal, item.namespace, input.agents),
    subject: proposalSubject(proposal, lookup),
    blocks: proposalBlocks(proposal, item.namespace, lookup),
    source: sourceLabel(item.source, item.agent),
    thread: thread ? threadLink(thread) : null,
    reason: prose(item.reason),
    details: rows([
      ["Kind", kindLabel(proposal)],
      ["Memory", item.namespace],
      ["Type", proposal.kind === "memory" ? proposal.type : ""],
      ["Pinned", proposal.kind === "memory" && proposal.pinned ? "Loads in every session" : ""],
      ["Department", item.agent],
      ["Proposed by", item.source || "an unnamed source"],
      ["Item", item.id],
    ]),
  };
}

/** A question longer than this is set smaller, so it reads as text rather than a headline. */
export const LONG_ASK = 160;

function runCard(run: Run, timeZone: string) {
  const ask = askOf(run.needsDecision || "This run is waiting on you.");
  return {
    id: run.id,
    agent: run.agent,
    hue: hueOf(run.agent),
    ask: ask.title,
    askMore: ask.rest,
    long: markdownWords(run.needsDecision).length > LONG_ASK,
    summary: prose(run.summary),
    thread: threadLink(run.threadUrl),
    updatedAt: run.updatedAt,
    when: whenLabel(run.updatedAt, timeZone),
    details: rows([
      ["Department", run.agent],
      ["Job", run.job],
      ["Engine", run.harness],
      ["Started", whenLabel(run.startedAt, timeZone)],
      ["Run", run.id],
    ]),
  };
}

function briefBodies(markdown: string) {
  const body = briefBody(markdown);
  return { body, preview: briefPreview(body) };
}

function briefCard(brief: Brief, timeZone: string, chosen: (briefId: string, itemKey: string | null) => Chosen) {
  return {
    chosen: chosen(brief.id, null),
    id: brief.id,
    kicker: `${BRIEF_KIND_LABELS[brief.kind]} · ${brief.agent}`,
    title: brief.title,
    when: whenLabel(brief.createdAt, timeZone),
    // Blocks show here as their text (last closes, feed links); the desktop app draws them.
    ...briefBodies(brief.blocks.length ? `${brief.body}\n\n${blocksMarkdown(brief.blocks)}` : brief.body),
    items: brief.items.map((item) => ({
      key: item.key,
      title: item.title,
      href: briefItemHref(item.url),
      source: item.source?.name ?? "",
      summary: prose(item.summary ?? ""),
      chosen: chosen(brief.id, item.key),
    })),
  };
}

type Agents = readonly AgentDefinition[] | undefined;

const SNIPPET = 160;
/** A memory's words on one line (its Markdown marks left out), cut at a word to fit a card's summary. */
export const snippet = (body: string) => {
  const line = markdownWords(body);
  if (line.length <= SNIPPET) return line;
  const cut = line.slice(0, SNIPPET);
  const at = cut.lastIndexOf(" ");
  return `${(at > SNIPPET * 0.6 ? cut.slice(0, at) : cut).trimEnd()}…`;
};

/** Text shown exactly as written: one block of code, so no character of it is read as Markdown. */
const asWritten = (text: string): MdBlock[] => (text ? [{ kind: "code", text }] : []);

const scopeWords = (state: MemoryState, agents: Agents) => {
  const phrase = scopePhrase(state.namespace, agents);
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
};

/** Where it applies and whether it loads, with what it was when that changed. */
function stateRows(before: MemoryState | null, after: MemoryState, agents: Agents): Row[] {
  const where = (s: MemoryState) => `${scopeWords(s, agents)} (${s.namespace})`;
  const loads = (s: MemoryState) =>
    s.deleted ? "Forgotten: not loaded anywhere" : (loadsWhere(s, agents) ?? "Only when an agent looks it up");
  const line = (label: string, of: (s: MemoryState) => string) => {
    const was = before && !before.deleted ? of(before) : null;
    return row(label, was !== null && was !== of(after) ? `${of(after)}. Before: ${was}` : of(after));
  };
  return [line("Applies", where), line("Loads", loads), line("Kind", (s) => s.type)];
}

/** Whose colour and picture a change wears: its department's, or the lighthouse's when no department made it. */
export const changeDepartment = (change: Pick<ChangeInRun, "via" | "agent">) =>
  change.via === "owner" || change.via === "undo" || ["", "owner", "employee-0"].includes(change.agent) ? null : change.agent;

/** What the pictures on the change cards stand for. */
export const PICTURE_KEY = "A house is the department that made the change; the lighthouse is you, or an agent outside any department.";

/** One memory change as its card shows it: headline and words, opening to everything about it. */
export function changeCardView(change: ChangeInRun, agents: Agents, timeZone: string): ChangeCard {
  const { before, after, run } = change;
  const who =
    change.via === "owner" || change.via === "undo"
      ? "From you"
      : sourceLabel(change.source, change.agent === "employee-0" ? "" : change.agent);
  const reworded = before !== null && !before.deleted && before.body !== after.body;
  const department = changeDepartment(change);
  const thread = run ? threadLink(run.threadUrl) : null;
  const runRow: Row = {
    name: "Run",
    parts: run
      ? [
          { text: `${run.agent} · ${jobLabel(run.job)}`, href: `/departments/${encodeURIComponent(run.agent)}` },
          ...(thread ? [text(" · "), { text: thread.label, href: thread.href }] : []),
        ]
      : [text(change.runId ? `${change.runId} (no longer kept)` : "Not part of a run")],
  };
  return {
    id: change.id,
    hue: department === null ? null : hueOf(department),
    undone: change.undoneAt ? `You undid this ${whenLabel(change.undoneAt, timeZone)}.` : null,
    headline: changeHeadline(change, agents),
    loads: loadsWhere(after, agents),
    when: whenLabel(change.at, timeZone),
    who,
    snippet: snippet(after.body),
    blocks:
      reworded && before
        ? [
            { kind: "text", label: "Before", md: reviewText(before.body) },
            { kind: "text", label: "After", md: reviewText(after.body) },
          ]
        : [{ kind: "text", label: changeKind(change) === "saved" ? "What was saved" : "The memory", md: reviewText(after.body) }],
    details: [
      ...stateRows(before, after, agents),
      row("Who", who),
      row("How", VIA_LABELS[change.via]),
      runRow,
      row("When", whenLabel(change.at, timeZone)),
      row("Why", change.reason || "No reason given"),
      row("Recorded as", change.source || "unknown"),
    ],
    undoEffect: undoEffect(change),
  };
}

/** A department definition's fields as the owner reads them, in order: the ones an agent wrote, then how it runs. */
const DEFINITION_TEXT = [
  ["description", "What it does"],
  ["prompt", "Its prompt"],
] as const;
const definitionFacts = (state: DefinitionState): (readonly [string, string])[] => [
  ["Memory namespace", state.namespace],
  ["How it runs", state.mode],
  ["Approval", state.approval],
  ["Routines", state.routines.length ? state.routines.map(routineLabel).join("; ") : "None"],
  ["Model", state.model || "The session's"],
  ["Effort", state.effort || "The session's"],
  ["Tools", state.tools === null ? "All" : state.tools.join(", ") || "None"],
];

/**
 * A change to a department definition as the history shows it, in the same card as a memory change: what it said before
 * and after (only what changed, for an edit), who made it, how and why, and what Undo will do.
 */
export function definitionCardView(change: DefinitionChange, timeZone: string): ChangeCard {
  const { before, after } = change;
  const who =
    change.via === "owner" || change.via === "undo"
      ? "From you"
      : sourceLabel(change.source, change.agent === "employee-0" ? "" : change.agent);
  const blocks: Block[] =
    before && after
      ? DEFINITION_TEXT.flatMap(([key, label]) =>
          before[key] === after[key]
            ? []
            : [
                { kind: "text", label: `${label}, before`, md: reviewText(before[key]) },
                { kind: "text", label: `${label}, after`, md: reviewText(after[key]) },
              ],
        )
      : DEFINITION_TEXT.map(([key, label]) => ({
          kind: "text",
          label: after ? label : `${label} (as it was)`,
          md: reviewText((after ?? before)?.[key] ?? ""),
        }));
  const facts =
    before && after
      ? definitionFacts(before).flatMap(([name, was], i) => {
          const now = definitionFacts(after)[i]?.[1] ?? "";
          return was === now ? [] : [row(name, `${was} → ${now}`)];
        })
      : rows(definitionFacts(after ?? before ?? emptyDefinition));
  return {
    id: change.id,
    hue: hueOf(change.name),
    undone: change.undoneAt ? `You undid this ${whenLabel(change.undoneAt, timeZone)}.` : null,
    headline: definitionHeadline(change),
    loads: `Shapes every run of ${change.name}`,
    when: whenLabel(change.at, timeZone),
    who,
    snippet: snippet((after ?? before)?.description ?? ""),
    blocks,
    details: [
      ...facts,
      row("Who", who),
      row("How", VIA_LABELS[change.via]),
      row("Run", change.runId ?? "Not part of a run"),
      row("When", whenLabel(change.at, timeZone)),
      row("Why", change.reason || "No reason given"),
      row("Recorded as", change.source || "unknown"),
    ],
    undoEffect: definitionUndoEffect(change),
  };
}

const emptyDefinition: DefinitionState = {
  description: "",
  prompt: "",
  namespace: "",
  tools: null,
  mode: "spawned",
  approval: "standard",
  routines: [],
  model: "",
  effort: "",
};

function departmentRow(department: AgentDefinition, latest: Run | undefined, listCut: boolean, loaded: boolean, timeZone: string) {
  const routines = department.routines.map(routineLabel);
  return {
    name: department.name,
    hue: hueOf(department.name),
    description: reviewText(department.description),
    status: latest ? runStatusLabel(latest) : null,
    latest: latest ? `${jobLabel(latest.job)} · ${whenLabel(latest.startedAt, timeZone)}` : noRunWords(listCut, loaded),
    facts: [...departmentFacts(department), routines.length ? `Routines: ${routines.join("; ")}` : "No routines"],
  };
}

function weekRow(run: Run, timeZone: string) {
  return {
    id: run.id,
    agent: run.agent,
    hue: hueOf(run.agent),
    status: runStatusLabel(run),
    job: jobLabel(run.job),
    when: whenLabel(run.startedAt, timeZone),
    thread: threadLink(run.threadUrl),
  };
}

function health(metrics: Metrics, timeZone: string) {
  const flagged = flaggedDepartments(metrics.heartbeat);
  return {
    flagged: flagged.map((h) => ({
      overdue: h.overdue,
      name: `${h.agent} · ${h.routine}`,
      when: `${cadenceLabel(h.cadenceHours) ?? ""} · ${h.lastRunAt ? `last ran ${whenLabel(h.lastRunAt, timeZone)}` : "hasn't run yet"}`,
    })),
    onSchedule: metrics.heartbeat.length ? "Every scheduled routine ran on time." : "No department has a scheduled routine yet.",
    stats: [
      { name: "Repeat corrections", value: percent(metrics.repeatCorrectionRate), hint: "Told twice" },
      { name: "Approval rate", value: percent(metrics.approvalRate), hint: "Of decided proposals" },
      { name: "Waiting in inbox", value: String(metrics.inbox.pending), hint: "Proposals" },
      { name: "Open decisions", value: String(metrics.openDecisions), hint: "Runs asking you" },
      { name: "Memory loaded", value: String(metrics.memoryLog.injectionsThisWeek), hint: "Session starts" },
      {
        name: "Recall hit rate",
        value: percent(metrics.memoryLog.recallHitRate),
        hint: "Searches whose query matched; pinned memory not counted",
      },
      metrics.memoryLog.missesMeasured
        ? { name: "Misses", value: String(metrics.memoryLog.missesThisWeek), hint: "Should have been saved" }
        : { name: "Misses", value: "Not measured", hint: "Nothing read captured turns this week" },
    ],
  };
}

/**
 * One memory log entry as a line. With `refs` (the memories the page looked up) each memory is opened to its
 * namespace, type, pinned state and first line in `memories`; without them the line lists bare ids.
 */
export function logRowView(entry: MemoryLogEntry, timeZone: string, refs?: ReadonlyMap<string, MemoryRef>) {
  const count = `${entry.memoryIds.length} ${entry.memoryIds.length === 1 ? "memory" : "memories"}`;
  const parts = [
    entry.agent ? `by ${entry.agent}` : "",
    entry.query ? `“${entry.query}”` : "",
    logOutcomeLabel(entry),
    entry.namespaces.length ? `asked for ${entry.namespaces.join(", ")}` : "",
    entry.memoryIds.length
      ? refs
        ? count
        : `${count}: ${entry.memoryIds.slice(0, 5).join(", ")}${entry.memoryIds.length > 5 ? "…" : ""}`
      : "",
    entry.sessionId ? `session ${entry.sessionId.slice(0, 12)}` : "",
  ].filter(Boolean);
  const { lines, more } = logMemoryLines(entry, refs);
  return {
    id: entry.id,
    label: LOG_OP_LABELS[entry.op],
    attention: entry.op === "missed" || entry.op === "reject",
    when: whenLabel(entry.at, timeZone),
    line: parts.join(" · "),
    memories: lines,
    more,
    reason: prose(entry.reason),
  };
}

/** The Spend panel's words, from the month's summary. */
export function spendPanelView(summary: SpendSummary, current: string) {
  const lead = spendLead(summary, current);
  const unpriced = summary.unpricedPlans;
  return {
    month: `${monthLabel(summary.month)} so far.`,
    stats: [
      {
        name: "Out of pocket",
        value: usdLabel(summary.outOfPocket.totalUsd),
        hint: summary.daysElapsed < summary.days ? `On pace for ${usdLabel(summary.outOfPocket.projectedUsd)}` : "The whole month",
      },
      { name: "Covered by plans", value: usdLabel(summary.coveredByPlansUsd), hint: "At API prices" },
    ],
    cloudflare:
      summary.cloudflare.kind === "failed" && summary.cloudflare.onPaidPlan
        ? "Cloudflare's usage didn't load, so any charge beyond your plan isn't in this total."
        : "",
    missing: unpriced.length
      ? `${unpriced.map((p) => p.label).join(", ")}: add what ${unpriced.length === 1 ? "it costs" : "they cost"} on the spend page.`
      : "",
    dek: lead.dek && !unpriced.length ? lead.dek : "",
  };
}

/** What the memory log says when it is empty, with or without a filter. */
export const emptyLogWords = (chosen: MemoryLogOp | undefined) =>
  chosen
    ? `Nothing logged as “${LOG_OP_LABELS[chosen]}” yet.`
    : "Nothing logged yet. Entries appear as sessions start and agents recall and remember.";

function exchangeCard(exchange: Exchange, timeZone: string) {
  const answered = exchange.status === "answered";
  return {
    id: exchange.id,
    answered,
    title: `${exchange.from} asked ${exchange.to}`,
    when: whenLabel(exchange.createdAt, timeZone),
    question: prose(exchange.question),
    answerLabel: answered ? `${exchange.to} answered${exchange.answeredAt ? `, ${whenLabel(exchange.answeredAt, timeZone)}` : ""}` : "",
    answer: answered ? prose(exchange.answer) : [],
    thread: threadLink(exchange.threadUrl),
  };
}

const map = <T, U>(part: Loaded<T[]>, each: (value: T) => U): Loaded<U[]> =>
  part.ok ? { ok: true, value: part.value.map(each) } : { ok: false, message: part.message };

/** Everything the front page shows, from what the server loaded. */
export function frontPageView(input: FrontPageInput): FrontPageView {
  const { timeZone } = input;
  const week = input.recentRuns.ok ? runsThisWeek(input.recentRuns.value, input.now) : null;
  const read = input.recentRuns.ok ? input.recentRuns.value : [];
  const cut = weekCut(input.recentRunsCut ?? false, week ?? [], read);
  const lead = frontPageLead({
    openDecisions: input.runs.ok ? input.runs.value.length : null,
    pendingProposals: input.inbox.ok ? input.inbox.value.length : null,
    weekRuns: week,
    weekCut: cut,
    briefsToday: input.briefs.ok ? input.briefs.value.length : null,
    briefsCut: input.briefsCut ?? false,
    offSchedule: input.metrics.ok ? flaggedDepartments(input.metrics.value.heartbeat) : [],
  });
  const n = (part: Loaded<unknown[]>, partCut = false) => (part.ok ? countLabel(part.value.length, partCut) : "–");
  const briefsShown = !input.briefs.ok || input.briefs.value.length > 0;
  const memory = input.memory;
  const auto = memory?.mode === "auto";
  const modeUnknown = memory?.mode === null;
  const latest = latestRunByDepartment(read);
  const { shown, more } = weekList(week ?? []);
  const chosen = chosenReactions(input.reactions ?? []);
  return {
    sky: skyOf(input.now, timeZone),
    dateline: editionDate(input.now, timeZone),
    lead: { ...lead, quiet: lead.jumps.length === 0, jumps: lead.jumps.map((j) => ({ href: `#${j.anchor}`, label: j.label })) },
    houses: harbour(input.departments.ok ? input.departments.value : [], week, input.runs.ok ? input.runs.value : null, cut),
    index: [
      ...(briefsShown ? [{ anchor: "briefs", label: "Today's briefs", count: n(input.briefs, input.briefsCut ?? false) }] : []),
      { anchor: "needs-you", label: "Needs you", count: n(input.runs) },
      { anchor: "inbox", label: "Inbox", count: n(input.inbox) },
      ...(memory ? [{ anchor: "memory-changes", label: "What changed in memory", count: n(memory.changes, memory.cut) }] : []),
      { anchor: "departments", label: "Departments", count: n(input.departments) },
      ...(input.spend ? [{ anchor: "spend", label: "Spend", count: "" }] : []),
      { anchor: "memory-log", label: "Memory log", count: "" },
      { anchor: "exchanges", label: "Exchanges", count: n(input.exchanges) },
      { anchor: "connections", label: "Connections", count: n(input.connections) },
    ],
    briefs: {
      shown: briefsShown,
      note: input.briefs.ok ? briefsCutWords(input.briefs.value.length, input.briefsCut ?? false) : "",
      list: map(input.briefs, (brief) => briefCard(brief, timeZone, chosen)),
    },
    runs: map(input.runs, (run) => runCard(run, timeZone)),
    inbox: {
      description: modeUnknown
        ? "Proposals that wait for your yes or no. Approving applies the change."
        : auto
          ? "What still waits for you: proposals from before memory changes applied at once. New changes, department and persona ones too, apply straight away; your history page lists them, with Undo."
          : "Changes your agents proposed to what every session loads. Approving applies the change.",
      empty: modeUnknown
        ? "Nothing to decide right now."
        : auto
          ? "Nothing to decide. Memory, persona and department changes apply at once; you can undo any of them."
          : "No proposals to decide. When an agent proposes a memory, a pin or a department change, it waits here for you.",
      warning: modeUnknown
        ? "Couldn't read whether memory changes wait for you or apply at once. Reload to try again."
        : input.memories.failed && input.inbox.ok && input.inbox.value.length
          ? "Couldn't load all the memories these proposals change."
          : "",
      list: map(input.inbox, (item) => inboxCard(item, input)),
    },
    changes: memory
      ? {
          mode: memory.mode,
          intro: modeUnknown
            ? "What changed in the last day. Open one to see all of it, or undo it. (Couldn't read whether changes wait for you.)"
            : auto
              ? "What changed in the last day. Agents' changes apply without waiting for you. Open one to see all of it, or undo it."
              : "What changed in the last day. Open one to see all of it, or undo it.",
          count: memory.changes.ok ? countLabel(memory.changes.value.length, memory.cut) : "",
          more: memory.cut ? "See the rest, and look further back" : "Look further back",
          list: map(memory.changes, (change) => changeCardView(change, input.agents, timeZone)),
        }
      : null,
    departments: map(input.departments, (d) =>
      departmentRow(d, latest.get(d.name), input.recentRunsCut ?? false, input.recentRuns.ok, timeZone),
    ),
    week: {
      more,
      list: input.recentRuns.ok ? { ok: true, value: shown.map((run) => weekRow(run, timeZone)) } : input.recentRuns,
    },
    health: input.metrics.ok ? { ok: true, value: health(input.metrics.value, timeZone) } : input.metrics,
    log: {
      op: input.logOp ?? null,
      options: [{ value: "", label: "Everything" }, ...MEMORY_LOG_OPS.map((op) => ({ value: op, label: LOG_OP_LABELS[op] }))],
      empty: emptyLogWords(input.logOp),
      list: map(input.memoryLog, (entry) => logRowView(entry, timeZone)),
    },
    exchanges: map(input.exchanges, (x) => exchangeCard(x, timeZone)),
    connections: map(input.connections, (c) => ({ id: c.id, name: c.clientName, ...connectionFacts(c, input.now, timeZone) })),
    spend: input.spend
      ? input.spend.ok
        ? { ok: true, value: spendPanelView(input.spend.value, monthOf(input.now)) }
        : { ok: false, message: `Couldn't load what your agents cost. ${input.spend.message}` }
      : null,
  };
}
