// Reads from the owner's back office (built in) and the optional planner
// connector, and the app's few writes: quick-add (and completing a planner
// item) when the owner granted that planner write access; hiding or restoring
// an integration; and the tour's memory proposals, which wait for the owner's
// approval like any agent's. The back office token (mirror:read and
// mirror:write) can't decide inbox items (that takes the approval page's
// session or this Mac's pass) or answer runs, so it can never approve
// anything. Nothing here calls a model.
import { createHash } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { z } from "zod";
import { linkPulls, type BriefFile } from "../shared/briefs.ts";
import { emptyCatchUp, linkLabel, mentionedTargets, openableLink, type MissedRun, type Produced } from "../shared/catchup.ts";
import { ItemContextSchema, type ItemContext } from "../shared/context.ts";
import { digestsFrom } from "../shared/digest.ts";
import { addDays } from "../shared/dates.ts";
import { sourceOrder } from "../shared/catalog.ts";
import { AGENTS, PLANNER, type HiddenIntegration, type IntegrationStatus, type Snapshot, type SourceStatus } from "../shared/model.ts";
import {
  BriefSchema,
  DueRoutineSchema,
  InboxItemSchema,
  IntegrationSchema,
  hiddenIntegrations,
  mapIntegrations,
  mapBackOffice,
  mapPlanner,
  missedRuns,
  parseList,
  parsePlannerItems,
  RunSchema,
  type BackOfficeInput,
  type Run,
} from "../shared/sources.ts";
import { fetchGitHub, GhError, type GhRunner } from "./github.ts";
import type { Grant } from "./oauth.ts";
import type { UpdateFailureReport } from "../shared/update.ts";
import { FULL_PLAN, type BackOfficePart, type RefreshPlan } from "../shared/changes.ts";

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, path: string) {
    super(`${path} answered ${status}`);
    this.status = status;
  }
}

const TIMEOUT_MS = 15_000;

async function call(grant: Grant, path: string, init?: RequestInit): Promise<unknown> {
  const url = `${grant.resource.replace(/\/$/, "")}${path}`;
  const res = await fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Accept: "application/json", Authorization: `Bearer ${grant.accessToken}`, ...init?.headers },
  });
  if (!res.ok) throw new HttpError(res.status, path.split("?")[0] ?? path);
  return res.status === 204 ? null : res.json();
}

/** The thread of one run, read with the back office's read token; undefined when it has none or can't be read. */
export async function runThreadUrl(grant: Grant, runId: string): Promise<string | undefined> {
  try {
    const body = await call(grant, `/mirror/runs?ids=${encodeURIComponent(runId)}&limit=1`);
    const runs = parseList(RunSchema, z.object({ runs: z.array(z.unknown()) }).parse(body).runs);
    const url = runs.find((r) => r.id === runId)?.threadUrl;
    return url ? openableLink(url) : undefined;
  } catch {
    return undefined;
  }
}

const listOf = (key: string) => z.object({ [key]: z.array(z.unknown()) }).passthrough();

async function pages(grant: Grant, path: string, key: string, max = 5): Promise<unknown[]> {
  const out: unknown[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < max; i++) {
    const sep = path.includes("?") ? "&" : "?";
    const body = await call(grant, cursor ? `${path}${sep}cursor=${encodeURIComponent(cursor)}` : path);
    const parsed = listOf(key).safeParse(body);
    if (!parsed.success) throw new Error(`The back office sent a ${key} list this app can't read.`);
    out.push(...(parsed.data[key] ?? []));
    const next = z.object({ nextCursor: z.string().nullable().optional(), cursor: z.string().optional() }).safeParse(body);
    cursor = next.success ? (next.data.nextCursor ?? next.data.cursor ?? null) : null;
    if (!cursor) break;
  }
  return out;
}

export function describeError(e: unknown): SourceStatus {
  if (e instanceof HttpError && (e.status === 401 || e.status === 403)) return { state: "signed-out", message: "Sign in again" };
  if (e instanceof Error && e.name === "TimeoutError") return { state: "error", message: "Timed out" };
  return { state: "error", message: e instanceof HttpError ? `Answered ${e.status}` : "Can't reach it right now" };
}

export async function fetchPlanner(grant: Grant, day: string) {
  const dated = await pages(grant, `/items?from=${addDays(day, -60)}&to=${addDays(day, 2)}&status=open&limit=200`, "items");
  const inbox = await pages(grant, `/items?list=inbox&status=open&limit=200`, "items", 2);
  const seen = new Set<string>();
  return parsePlannerItems([...dated, ...inbox]).filter((it) => !seen.has(it.id) && seen.add(it.id));
}

/** Pages of runs, newest started first, until they start before `since`; at most `maxPages` pages. */
export async function recentRuns(grant: Grant, since: string, maxPages = 3): Promise<{ runs: unknown[]; truncated: boolean }> {
  const out: unknown[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    // startedSince lets the back office read only this window (one older than it ignores the filter, and the loop still stops).
    const body = await call(
      grant,
      `/mirror/runs?limit=200&startedSince=${encodeURIComponent(since)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    const parsed = z.object({ runs: z.array(z.unknown()), nextCursor: z.string().nullable().optional() }).safeParse(body);
    // A page that can't be read is an error, never "nothing new": "seen" must not move past it.
    if (!parsed.success) throw new Error("The back office sent a list of runs this app can't read.");
    out.push(...parsed.data.runs);
    const oldest = parseList(RunSchema, parsed.data.runs).at(-1)?.startedAt;
    cursor = parsed.data.nextCursor ?? null;
    if (!cursor || (oldest !== undefined && oldest < since)) return { runs: out, truncated: false };
  }
  return { runs: out, truncated: cursor !== null };
}

/** What each back office read last answered, so a refresh reloads only the parts whose topic moved. */
interface BackOfficeAnswers {
  decisions: unknown[];
  done: unknown[];
  recent: { runs: unknown[]; truncated: boolean };
  inbox: unknown[];
  due: unknown[];
  briefs: unknown[];
  integrations: z.infer<typeof IntegrationSchema>[];
}

/**
 * The last answers of every source, kept between refreshes. Each is tied to the credential (and, for the planner, the
 * day) it was read with, so signing in again or a new day reads afresh.
 */
export interface SourceCache {
  backOffice: { key: string; answers: Partial<BackOfficeAnswers> } | undefined;
  planner: { key: string; items: Awaited<ReturnType<typeof fetchPlanner>>; readAt: string } | undefined;
  github: { key: string; value: Awaited<ReturnType<typeof fetchGitHub>>; readAt: string } | undefined;
}

export const emptySourceCache = (): SourceCache => ({ backOffice: undefined, planner: undefined, github: undefined });

const grantKey = (grant: Grant) => `${grant.resource}\n${createHash("sha256").update(grant.accessToken).digest("hex")}`;

export async function fetchBackOffice(
  grant: Grant,
  now: Date,
  catchUpSince: string,
  parts: ReadonlySet<BackOfficePart> = FULL_PLAN.backOffice,
  cache: SourceCache = emptySourceCache(),
): Promise<{
  input: BackOfficeInput;
  queueBrief: SourceStatus;
  truncated: boolean;
  integrations: Record<string, IntegrationStatus>;
  hidden: HiddenIntegration[];
}> {
  // Briefs from the last two and a half days: today's and yesterday's morning and night briefs, and the newest queue brief.
  const since = new Date(now.getTime() - 60 * 3_600_000).toISOString();
  const key = grantKey(grant);
  if (cache.backOffice?.key !== key) cache.backOffice = { key, answers: {} };
  const answers = cache.backOffice.answers;
  /** A part's last answer, unless its topic moved (or it was never read); a fresh answer is kept only once it arrived. */
  const part = async <K extends BackOfficePart>(name: K, load: () => Promise<BackOfficeAnswers[K]>): Promise<BackOfficeAnswers[K]> => {
    const kept = answers[name];
    if (kept !== undefined && !parts.has(name)) return kept;
    const fresh = await load();
    answers[name] = fresh;
    return fresh;
  };
  const [decisions, done, recent, inbox, due, briefs, integrations] = await Promise.all([
    part("decisions", () => pages(grant, "/mirror/runs?openDecisions=true&limit=50", "runs", 2)),
    // Finished runs on their own, so newer running or waiting runs can't push today's out of the count; only those that
    // finished since the catch-up start (at least 36 hours, so all of today's), so each refresh reads a window, not the table.
    part("done", () => pages(grant, `/mirror/runs?status=done&finishedSince=${encodeURIComponent(catchUpSince)}&limit=100`, "runs", 2)),
    // Runs of every status, newest started first, back to the catch-up start (bounded).
    part("recent", () => recentRuns(grant, catchUpSince)),
    part("inbox", () => pages(grant, "/mirror/inbox?status=pending&limit=100", "items", 2)),
    part("due", () => call(grant, "/mirror/due").then((b) => z.object({ routines: z.array(z.unknown()) }).parse(b).routines)),
    part("briefs", () => pages(grant, `/mirror/briefs?since=${encodeURIComponent(since)}&limit=100`, "briefs", 2)),
    // What the owner's harnesses are connected to. A back office from before integrations has no such route (404): none
    // then. Any other failure fails the read, so a blip isn't kept as "no integrations".
    part("integrations", () =>
      call(grant, "/mirror/integrations?hidden=include")
        .then((b) => parseList(IntegrationSchema, z.object({ integrations: z.array(z.unknown()) }).parse(b).integrations))
        .catch((e: unknown) => {
          if (e instanceof HttpError && e.status === 404) return [];
          throw e;
        }),
    ),
  ]);
  const byId = new Map<string, Run>();
  for (const r of [...parseList(RunSchema, done), ...parseList(RunSchema, recent.runs)]) byId.set(r.id, r);
  return {
    truncated: recent.truncated,
    input: {
      decisions: parseList(RunSchema, decisions),
      finished: [...byId.values()],
      inbox: parseList(InboxItemSchema, inbox),
      due: parseList(DueRoutineSchema, due),
      briefs: parseList(BriefSchema, briefs),
    },
    queueBrief: { state: "ok" },
    integrations: mapIntegrations(integrations),
    hidden: hiddenIntegrations(integrations),
  };
}

/**
 * The real location of a path a run mentioned, if it exists and, with every
 * symlink followed, is inside the home folder. Otherwise undefined.
 */
export function insideHome(raw: string, home = homedir()): string | undefined {
  const abs = resolve(raw.startsWith("~/") ? join(home, raw.slice(2)) : raw);
  if (!existsSync(abs)) return undefined;
  try {
    const real = realpathSync(abs);
    const realHome = realpathSync(home);
    return real.startsWith(realHome + sep) ? real : undefined;
  } catch {
    // Gone between the check and the lookup: not there to show.
    return undefined;
  }
}

/** Folder or file, for a path `insideHome` returned; undefined if it vanished since. */
function kindOf(abs: string): "folder" | "file" | undefined {
  try {
    return statSync(abs).isDirectory() && !/\.[A-Za-z0-9]+$/.test(abs) ? "folder" : "file";
  } catch {
    return undefined;
  }
}

/**
 * Files, folders and links the runs mention, for "What you missed". Paths
 * count only inside the owner's home folder (symlinks followed) and only if
 * they exist now; links only if they are web addresses. The window only ever
 * reveals a path in Finder, so an app bundle (a folder to the file system)
 * is shown, never launched.
 */
export function producedBy(runs: readonly { job: string; at: string; text: string }[], home = homedir()): Produced[] {
  const out: Produced[] = [];
  for (const r of runs) {
    const { urls, paths } = mentionedTargets(r.text);
    for (const raw of paths) {
      const abs = insideHome(raw, home);
      const kind = abs && kindOf(abs);
      if (!abs || !kind) continue;
      out.push({ kind, label: basename(abs), target: abs, at: r.at, job: r.job });
    }
    for (const url of urls) out.push({ kind: "link", label: linkLabel(url), target: url, at: r.at, job: r.job });
  }
  return out;
}

export interface Sources {
  backOffice?: Grant;
  backOfficeOrigin?: string;
  /** The optional planner connector: its REST resource and the page to open. */
  planner?: Grant;
  plannerApi?: string;
  plannerPage?: string;
  /** The GitHub CLI, when the owner keeps GitHub on; undefined when off or not installed. */
  gh?: GhRunner;
  githubOff?: boolean;
  /** How far back GitHub is read: the earlier of the last look and the start of yesterday. */
  catchUpSince: string;
}

/**
 * The snapshot the window shows. `plan` says which reads to make again; the rest come from `cache`, the last answers
 * (a part never read yet is always read).
 */
export async function buildSnapshot(
  src: Sources,
  day: string,
  now: Date,
  plan: RefreshPlan = FULL_PLAN,
  cache: SourceCache = emptySourceCache(),
): Promise<Snapshot> {
  const approvalPageUrl = src.backOfficeOrigin ? `${src.backOfficeOrigin.replace(/\/$/, "")}/` : undefined;
  const plannerOn = !!src.plannerApi;
  const snap: Snapshot = {
    day,
    asOf: now.toISOString(),
    items: [],
    events: [],
    tallies: { jobsDone: 0, toRead: 0, fyi: [] },
    status: {
      backOffice: src.backOfficeOrigin
        ? { state: "signed-out", message: "Not signed in" }
        : { state: "unavailable", message: "Not set up" },
      queueBrief: { state: "unavailable", message: "No queue brief from your agents yet" },
      connectors: plannerOn ? { [PLANNER]: { state: "signed-out", message: "Not signed in" } } : {},
      integrations: {},
    },
    sources: [AGENTS, ...(plannerOn ? [PLANNER] : [])],
    approvalPageUrl,
    plannerUrl: src.plannerPage || undefined,
    catchUp: emptyCatchUp(),
    digests: [],
  };
  /** When the answers served from the cache were read. The back office's count as now: they are kept only while its feed
   * is live, which would have said they changed. */
  const readAt: string[] = [];
  snap.catchUp.github = src.githubOff
    ? { state: "unavailable", message: "Off" }
    : { state: "unavailable", message: "Install the GitHub CLI (gh) to see pull requests" };
  await Promise.all([
    (async () => {
      if (!src.planner || !plannerOn) return;
      try {
        const planner = src.planner;
        const key = `${grantKey(planner)}\n${day}`;
        const kept = cache.planner?.key === key && !plan.planner ? cache.planner : undefined;
        const items = kept ? kept.items : await fetchPlanner(planner, day);
        cache.planner = kept ?? { key, items, readAt: snap.asOf };
        if (kept) readAt.push(kept.readAt);
        const mapped = mapPlanner(items, day, src.plannerPage || undefined);
        snap.items.push(...mapped.items);
        snap.events.push(...mapped.events);
        snap.status.connectors[PLANNER] = { state: "ok" };
      } catch (e) {
        snap.status.connectors[PLANNER] = describeError(e);
        // Read afresh next time, whatever that refresh's plan: a failed read is never served later as fine.
        cache.planner = undefined;
      }
    })(),
    (async () => {
      if (!src.backOffice) return;
      try {
        const { input, truncated, integrations, hidden } = await fetchBackOffice(
          src.backOffice,
          now,
          src.catchUpSince,
          plan.backOffice,
          cache,
        );
        snap.status.integrations = integrations;
        snap.status.hiddenIntegrations = hidden;
        // Every working integration gets a folder, even before a brief has put anything in it.
        for (const [id, s] of Object.entries(integrations)) if (s.state === "ok") snap.sources.push(id);
        const mapped = mapBackOffice(input, day, now, approvalPageUrl);
        const byId = new Map<string, MissedRun>();
        for (const r of missedRuns([...input.finished, ...input.decisions])) byId.set(r.id, r);
        snap.catchUp.runs = [...byId.values()];
        snap.catchUp.truncated = truncated;
        const runInfo = new Map<string, { job: string; threadUrl?: string }>();
        for (const r of [...input.finished, ...input.decisions]) {
          const thread = r.threadUrl ? openableLink(r.threadUrl) : undefined;
          runInfo.set(r.id, { job: r.job, ...(thread ? { threadUrl: thread } : {}) });
        }
        snap.digests = digestsFrom(
          input.briefs.filter((b) => b.kind === "note" || b.kind === "checkin" || b.kind === "digest"),
          runInfo,
        ).map((d) => ({ ...d, files: filesFor(d.paths) }));
        snap.catchUp.inboxPending = input.inbox.filter((i) => i.status === "pending").length;
        snap.catchUp.produced = producedBy(
          [...input.finished].map((r) => ({
            job: r.job || r.agent,
            at: r.finishedAt ?? r.updatedAt,
            text: `${r.summary}\n${r.needsDecision}`,
          })),
        );
        // A removed integration stays out of the app, even in a queue brief written before it was removed.
        const gone = new Set(hidden.map((h) => h.id));
        snap.items.push(...mapped.items.filter((i) => !gone.has(i.source)));
        snap.events.push(...mapped.events.filter((e) => !gone.has(e.source)));
        snap.tallies = { ...mapped.tallies, fyi: mapped.tallies.fyi.filter((f) => !gone.has(f.source)) };
        snap.status.backOffice = { state: "ok" };
        if (mapped.queueBriefFound) snap.status.queueBrief = { state: "ok" };
      } catch (e) {
        snap.status.backOffice = describeError(e);
        cache.backOffice = undefined;
      }
    })(),
    (async () => {
      if (!src.gh) return;
      try {
        const kept = cache.github && !plan.github ? cache.github : undefined;
        const gh = kept ? kept.value : await fetchGitHub(src.gh, src.catchUpSince);
        cache.github = kept ?? { key: "gh", value: gh, readAt: snap.asOf };
        if (kept) readAt.push(kept.readAt);
        snap.catchUp.pulls = gh.pulls;
        snap.catchUp.merges = gh.merges;
        snap.catchUp.deploys = gh.deploys;
        snap.catchUp.deployTargets = gh.deployTargets;
        snap.catchUp.github = { state: "ok" };
      } catch (e) {
        cache.github = undefined;
        snap.catchUp.github = {
          state: e instanceof GhError && e.signedOut ? "signed-out" : "error",
          message: e instanceof GhError ? e.message : "Couldn't read GitHub",
        };
      }
    })(),
  ]);
  snap.items = linkPulls(snap.items, snap.catchUp.pulls, snap.catchUp.deployTargets ?? {}, now);
  const oldest = readAt.sort()[0];
  if (oldest && oldest < snap.asOf) snap.readAsOf = oldest;
  for (const item of snap.items) if (item.brief) item.brief.files = filesFor(item.brief.paths);
  return finishSnapshot(snap);
}

/** The paths a brief mentions that exist inside the home folder, symlinks followed, to show in Finder. */
export function filesFor(paths: readonly string[], home = homedir()): BriefFile[] {
  const out: BriefFile[] = [];
  const seen = new Set<string>();
  for (const raw of paths) {
    const abs = insideHome(raw, home);
    if (!abs || seen.has(abs)) continue;
    const kind = kindOf(abs);
    if (!kind) continue;
    seen.add(abs);
    out.push({ kind, label: basename(abs), target: abs, raw });
  }
  return out;
}

/** Sorts the day and lists every source with something to show, for the rail. */
export function finishSnapshot(snap: Snapshot): Snapshot {
  snap.events.sort((a, b) => a.time.localeCompare(b.time));
  const seen = new Set(snap.sources);
  for (const s of [...snap.items.map((i) => i.source), ...snap.events.map((e) => e.source), ...snap.tallies.fyi.map((f) => f.source)])
    seen.add(s);
  snap.sources = [...seen].sort(sourceOrder);
  return snap;
}

/** Whether the back office token can make the app's own small writes (hiding an integration); it never decides. */
export function canWriteBackOffice(grant: Grant | undefined): boolean {
  return !!grant?.scopes.includes("mirror:write");
}

/** Removes an integration from the app and the briefs, or restores it: one call with the app's own token. */
export async function setIntegrationHidden(grant: Grant, app: string, hidden: boolean): Promise<void> {
  await call(grant, `/mirror/integrations/${encodeURIComponent(app)}/hidden`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hidden }),
  });
}

/**
 * One memory proposal from the tour's "A little about you" (shared/onboarding.ts), filed with the app's own token as
 * any agent's proposal is: it waits in the owner's inbox, or applies at once where the owner chose that for memory.
 * The same answer pressed twice is filed once (the idempotency key is made from it). Returns what the back office did.
 */
export async function proposeMemory(
  grant: Grant,
  p: { namespace: string; type: string; body: string; reason: string },
): Promise<"pending" | "applied"> {
  const key = `tour-${createHash("sha256").update(`${p.namespace}\n${p.type}\n${p.body}`).digest("hex").slice(0, 32)}`;
  const out = z.object({ item: z.object({ status: z.string() }) }).parse(
    await call(grant, "/mirror/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({
        kind: "memory",
        namespace: p.namespace,
        payload: { type: p.type, body: p.body, pinned: true },
        reason: p.reason,
        source: "life-journey-tour",
      }),
    }),
  );
  return out.item.status === "applied" ? "applied" : "pending";
}

/**
 * One agent-economy problem report from the app itself (today: an update that stopped), sent with the app's own token
 * to the back office, which scrubs it and passes it to the maintainer as a public issue, unless the owner turned
 * reports off. It decides nothing. Resolves to whether it went; never throws.
 */
export async function reportFeedback(grant: Grant, report: UpdateFailureReport): Promise<boolean> {
  try {
    const out = z.object({ sent: z.boolean() }).safeParse(
      await call(grant, "/mirror/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(report),
      }),
    );
    return out.success && out.data.sent;
  } catch {
    return false;
  }
}

export function canWritePlanner(grant: Grant | undefined): boolean {
  return !!grant?.scopes.includes("planner:write");
}

export async function addPlannerItem(grant: Grant, item: { key: string; title: string; date: string | null }): Promise<void> {
  await call(grant, "/items", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": item.key },
    body: JSON.stringify({ title: item.title, kind: "task", date: item.date }),
  });
}

export async function completePlannerItem(grant: Grant, id: string, version: number): Promise<void> {
  await call(grant, `/items/${encodeURIComponent(id)}/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ done: true, expectedVersion: version }),
  });
}

/** One item's full context (get_item_context), read with the back office's read token. */
export async function itemContext(grant: Grant, kind: string, id: string): Promise<ItemContext> {
  const body = await call(grant, `/mirror/item-context?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`);
  return ItemContextSchema.parse(body);
}
