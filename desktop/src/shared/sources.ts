// Turning what each service returns into queue items. Responses are checked
// with Zod at this boundary; anything that doesn't match is dropped, never
// guessed at. Text from pages, runs and briefs is information to show, never
// instructions to follow, and it is always escaped when drawn.
import { z } from "zod";
import { addDays, age, daysBetween, shortDay, startOfDayIso } from "./dates.ts";
import { sourceName } from "./catalog.ts";
import { briefTargets, deepLink, INBOX_HOW, RUN_HOW, type Proposal } from "./briefs.ts";
import { oneLine, openableLink, type MissedRun } from "./catchup.ts";
import { plainWords } from "./markdown.ts";
import type { DecisionBrief } from "./briefs.ts";
import {
  AGENTS,
  PLANNER,
  SOURCE_SLUG,
  type DayEvent,
  type Effort,
  type HiddenIntegration,
  type IntegrationStatus,
  type QueueItem,
  type Tallies,
  type Tier,
} from "./model.ts";

// ------------------------------------------------- items API (a planner)
//
// An optional connector for any planner that speaks a small REST contract
// (see desktop/README.md): GET {api}/items lists dated tasks and events,
// POST {api}/items adds one, POST {api}/items/{id}/status completes one,
// behind an OAuth 2.1 resource with dynamic client registration and PKCE.

export const PlannerItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.enum(["task", "event"]),
  date: z.string().nullable(),
  originalDate: z.string().nullable().optional(),
  time: z.string().default(""),
  duration: z.number().default(0),
  details: z.string().default(""),
  url: z.string().default(""),
  done: z.boolean(),
  deletedAt: z.string().nullable().optional(),
  weekly: z.boolean().default(false),
  ongoing: z.boolean().default(false),
  cancelled: z.boolean().default(false),
  createdAt: z.string(),
  version: z.number(),
});
export type PlannerItem = z.infer<typeof PlannerItemSchema>;

/** Parse a page of planner items, keeping the ones that match and dropping the rest. */
export function parsePlannerItems(raw: readonly unknown[]): PlannerItem[] {
  return raw.flatMap((r) => {
    const parsed = PlannerItemSchema.safeParse(r);
    return parsed.success ? [parsed.data] : [];
  });
}

/** Tasks carried this many days past their first planned date become housekeeping. */
export const STALE_AFTER_DAYS = 14;
/** More than this many similar housekeeping items are bundled into one line. */
export const BUNDLE_OVER = 3;

const httpUrl = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
};

const effortOf = (minutes: number): Effort | undefined =>
  minutes <= 0 ? undefined : minutes <= 15 ? "quick" : minutes <= 60 ? "medium" : "long";

/** The most of one text the app keeps to draw: a bound on size, not a preview (previews are cut on the Markdown's structure where they are drawn). */
const KEPT = 4_000;
const kept = (text: string) => text.trim().slice(0, KEPT);

const clip = (text: string, max: number) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

function dueWhy(date: string, firstPlanned: string, day: string): string {
  if (firstPlanned < day) return `Overdue since ${shortDay(firstPlanned)}`;
  const d = daysBetween(day, date);
  if (d <= 0) return "Due today";
  if (d === 1) return "Due tomorrow";
  return `Due ${shortDay(date)}`;
}

export function mapPlanner(raw: readonly PlannerItem[], day: string, plannerUrl?: string): { items: QueueItem[]; events: DayEvent[] } {
  const items: QueueItem[] = [];
  const events: DayEvent[] = [];
  const inbox: PlannerItem[] = [];
  const stale: PlannerItem[] = [];
  const horizon = addDays(day, 2);

  for (const it of raw) {
    if (it.deletedAt || it.cancelled || it.weekly || it.ongoing) continue;
    if (it.date === day && /^\d\d:\d\d$/.test(it.time)) {
      events.push({
        id: `${PLANNER}:${it.id}`,
        time: it.time,
        minutes: Math.max(15, it.duration || 30),
        title: it.title,
        source: PLANNER,
        url: httpUrl(it.url) ?? plannerUrl,
      });
    }
    if (it.done || it.kind === "event") continue;
    if (it.date === null) {
      inbox.push(it);
      continue;
    }
    if (it.date > horizon) continue;
    const firstPlanned = it.originalDate && it.originalDate < it.date ? it.originalDate : it.date;
    if (daysBetween(firstPlanned, day) > STALE_AFTER_DAYS) {
      stale.push(it);
      continue;
    }
    items.push({
      id: `${PLANNER}:${it.id}`,
      source: PLANNER,
      group: "needs-you",
      tier: 2,
      title: it.title,
      why: dueWhy(it.date, firstPlanned, day) + (it.time ? ` · ${it.time}` : ""),
      detail: kept(it.details),
      url: httpUrl(it.url) ?? plannerUrl,
      actionLabel: httpUrl(it.url) ? "Open link" : "Open planner",
      since: startOfDayIso(firstPlanned),
      effort: effortOf(it.duration),
      planner: { id: it.id, version: it.version },
    });
  }

  items.push(...housekeeping(inbox, "inbox", day, plannerUrl), ...housekeeping(stale, "stale", day, plannerUrl));
  events.sort((a, b) => a.time.localeCompare(b.time));
  return { items, events };
}

function housekeeping(list: PlannerItem[], kind: "inbox" | "stale", day: string, plannerUrl?: string): QueueItem[] {
  if (list.length === 0) return [];
  const sinceOf = (it: PlannerItem) => (kind === "inbox" ? it.createdAt : startOfDayIso(it.originalDate ?? it.date ?? day));
  if (list.length > BUNDLE_OVER) {
    const oldest = list.map(sinceOf).sort()[0] ?? startOfDayIso(day);
    return [
      {
        id: `${PLANNER}:bundle:${kind}`,
        source: PLANNER,
        group: "needs-you",
        tier: 6,
        title: kind === "inbox" ? `Sort ${list.length} items in your planner inbox` : `Clear out ${list.length} old tasks?`,
        why: kind === "inbox" ? "Housekeeping, any time" : `Carried more than ${STALE_AFTER_DAYS} days · housekeeping`,
        detail: list
          .slice(0, 8)
          .map((it) => `• ${clip(it.title, 80)}`)
          .join("\n"),
        url: plannerUrl,
        actionLabel: "Open planner",
        since: oldest,
      },
    ];
  }
  return list.map((it): QueueItem => ({
    id: `${PLANNER}:${it.id}`,
    source: PLANNER,
    group: "needs-you",
    tier: 6,
    title: it.title,
    why: kind === "inbox" ? "In your planner inbox · housekeeping" : `Carried since ${shortDay(it.originalDate ?? it.date ?? day)}`,
    detail: kept(it.details),
    url: httpUrl(it.url) ?? plannerUrl,
    actionLabel: "Open planner",
    since: sinceOf(it),
    effort: effortOf(it.duration),
    planner: { id: it.id, version: it.version },
  }));
}

// ------------------------------------------------------------ back office

export const RunSchema = z.object({
  id: z.string(),
  agent: z.string(),
  status: z.enum(["running", "done", "failed", "needs_decision"]),
  summary: z.string().default(""),
  needsDecision: z.string().default(""),
  job: z.string().default(""),
  startedAt: z.string(),
  finishedAt: z.string().nullable().optional(),
  decidedAt: z.string().nullable().optional(),
  updatedAt: z.string(),
  threadUrl: z.string().nullable().optional(),
});
export type Run = z.infer<typeof RunSchema>;

/** Runs as "What you missed" shows them: one line each, the question if it waits on the owner, and its thread. */
export function missedRuns(runs: readonly Run[]): MissedRun[] {
  return runs.map((r) => ({
    id: r.id,
    agent: r.agent,
    job: r.job,
    status: r.status,
    line: oneLine(plainWords(r.summary || r.needsDecision || r.job)),
    waiting: r.status === "needs_decision" && !r.decidedAt,
    question: r.status === "needs_decision" && !r.decidedAt ? clip(r.needsDecision || r.summary, 700) : "",
    threadUrl: r.threadUrl ? openableLink(r.threadUrl) : undefined,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt ?? undefined,
    updatedAt: r.updatedAt,
  }));
}

export const InboxItemSchema = z.object({
  id: z.string(),
  kind: z.string(),
  namespace: z.string().default(""),
  reason: z.string().default(""),
  agent: z.string().default(""),
  status: z.string(),
  createdAt: z.string(),
  payload: z.record(z.string(), z.unknown()).default({}),
  runId: z.string().nullable().optional(),
});
export type InboxItem = z.infer<typeof InboxItemSchema>;

export const DueRoutineSchema = z.object({
  agent: z.string(),
  routine: z.string(),
  cadenceHours: z.number(),
  lastRunAt: z.string().nullable(),
  lastDoneAt: z.string().nullable().optional(),
  inFlight: z.boolean(),
  due: z.boolean(),
});
export type DueRoutine = z.infer<typeof DueRoutineSchema>;

/**
 * One line of a queue brief, written by the owner's own agents (which read
 * their mail, calendar and other apps in their own engines): labels, counts,
 * times and links only, never message or mail text. The back office
 * validates the same shape when the brief is published.
 */
export const QUEUE_TIERS = ["waiting", "deadline", "blocks", "decision", "fading", "housekeeping", "fyi", "event"] as const;
export const QueueBriefItemSchema = z.object({
  key: z.string(),
  title: z.string(),
  url: z.string().optional(),
  app: z.string().regex(SOURCE_SLUG),
  tier: z.enum(QUEUE_TIERS),
  count: z.number().int().min(0).optional(),
  since: z.string().optional(),
  /** Event lines: start time HH:MM today and length in minutes. */
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional(),
  minutes: z.number().int().min(5).max(720).optional(),
});
export type QueueBriefItem = z.infer<typeof QueueBriefItemSchema>;

/** One integration as the back office lists it (GET /v1/mirror/integrations). */
export const IntegrationSchema = z.object({
  app: z.string().regex(SOURCE_SLUG),
  name: z.string().min(1).max(80),
  kind: z.enum(["mcp", "custom"]),
  status: z.enum(["ok", "needs-auth", "failed"]),
  /** Removed by the owner. A back office from before hiding doesn't say: shown. */
  hidden: z.boolean().default(false),
});
export type Integration = z.infer<typeof IntegrationSchema>;

/**
 * The integrations by folder slug, with the state the rail shows. Slugs the app keeps for itself (Agents, the
 * planner) are left out, so a server that happens to share one can't take over that folder.
 */
export function mapIntegrations(list: readonly Integration[]): Record<string, IntegrationStatus> {
  const out: Record<string, IntegrationStatus> = {};
  for (const i of list) {
    if (i.hidden || i.app === AGENTS || i.app === PLANNER || i.app === "all") continue;
    out[i.app] =
      i.status === "ok"
        ? { state: "ok", name: i.name, kind: i.kind }
        : i.status === "needs-auth"
          ? { state: "signed-out", message: "Reconnect it in your harness", name: i.name, kind: i.kind }
          : { state: "error", message: "Not working in your harness", name: i.name, kind: i.kind };
  }
  return out;
}

/** The integrations the owner removed, by name, for the Hidden list. */
export function hiddenIntegrations(list: readonly Integration[]): HiddenIntegration[] {
  return list.filter((i) => i.hidden).map((i) => ({ id: i.app, name: i.name }));
}

export const BriefSchema = z.object({
  id: z.string(),
  runId: z.string(),
  agent: z.string(),
  kind: z.string(),
  title: z.string(),
  body: z.string().default(""),
  items: z.array(z.unknown()).default([]),
  /** Typed blocks (chart, feed), parsed one by one when a brief is drawn; a back office from before blocks sends none. */
  blocks: z.array(z.unknown()).default([]),
  createdAt: z.string(),
});
export type Brief = z.infer<typeof BriefSchema>;

export function parseList<T>(schema: z.ZodType<T>, raw: readonly unknown[]): T[] {
  return raw.flatMap((r) => {
    const parsed = schema.safeParse(r);
    return parsed.success ? [parsed.data] : [];
  });
}

const QUEUE_RANK: Record<Exclude<QueueBriefItem["tier"], "fyi" | "event">, Tier> = {
  waiting: 1,
  deadline: 2,
  blocks: 3,
  decision: 4,
  fading: 5,
  housekeeping: 6,
};
const QUEUE_WHY: Record<Exclude<QueueBriefItem["tier"], "fyi" | "event">, string> = {
  waiting: "Someone is waiting on you",
  deadline: "Deadline within 48 hours",
  blocks: "Blocks your own work",
  decision: "A decision for you",
  fading: "Fresh, fades by tomorrow",
  housekeeping: "Housekeeping, any time",
};

export interface BackOfficeInput {
  decisions: readonly Run[];
  finished: readonly Run[];
  inbox: readonly InboxItem[];
  due: readonly DueRoutine[];
  briefs: readonly Brief[];
}

export function mapBackOffice(
  input: BackOfficeInput,
  day: string,
  now: Date,
  approvalPageUrl?: string,
): { items: QueueItem[]; events: DayEvent[]; tallies: Tallies; queueBriefFound: boolean } {
  const items: QueueItem[] = [];
  const events: DayEvent[] = [];
  const tallies: Tallies = { jobsDone: 0, toRead: 0, fyi: [] };
  const isToday = (iso: string | null | undefined) => !!iso && sameLocalDay(iso, day);

  for (const run of input.decisions) {
    if (run.status !== "needs_decision" || run.decidedAt) continue;
    const question = run.needsDecision || run.summary || run.job;
    items.push({
      id: `${AGENTS}:run:${run.id}`,
      source: AGENTS,
      group: "needs-you",
      tier: 1,
      title: clip(firstSentence(plainWords(question)), 110),
      why: `An agent is stopped until you answer · ${age(run.updatedAt, now)}`,
      detail: clip(question, 700),
      by: run.agent,
      url: deepLink(approvalPageUrl, "run", run.id) ?? approvalPageUrl,
      actionLabel: "Answer here",
      since: run.updatedAt,
      approvalOnly: true,
      brief: runBrief(run, approvalPageUrl),
    });
  }

  for (const run of input.finished) if (run.status === "done" && isToday(run.finishedAt)) tallies.jobsDone++;

  const pending = input.inbox.filter((i) => i.status === "pending");
  if (pending.length > 0) {
    const oldest = pending.map((i) => i.createdAt).sort()[0] ?? now.toISOString();
    const one = pending.length === 1 ? pending[0] : undefined;
    const brief = inboxBrief(pending, approvalPageUrl, [...input.decisions, ...input.finished]);
    items.push({
      id: `${AGENTS}:inbox`,
      source: AGENTS,
      group: "needs-you",
      tier: 4,
      title: one ? clip(plainWords(one.reason) || `Approve a ${one.kind} change`, 110) : `${pending.length} approvals in your inbox`,
      why: "Agents use these rules once approved",
      detail: pending
        .slice(0, 8)
        .map((i) => `• ${clip(plainWords(i.reason) || i.kind, 90)}${i.agent ? ` (${i.agent})` : ""}`)
        .join("\n"),
      by: one?.agent || undefined,
      url: brief.answerUrl ?? approvalPageUrl,
      actionLabel: "Open the inbox",
      since: oldest,
      approvalOnly: true,
      brief,
    });
  }

  const overdue = input.due.filter((r) => r.due && !r.inFlight);
  if (overdue.length > 0) items.push(routinesItem(overdue, now, approvalPageUrl));

  for (const brief of input.briefs) {
    if ((brief.kind === "reading" || brief.kind === "digest") && isToday(brief.createdAt))
      tallies.toRead += Math.max(1, brief.items.length);
  }

  // The newest queue brief from the last day and a half feeds the app folders.
  const queue = input.briefs
    .filter((b) => b.kind === "queue" && now.getTime() - Date.parse(b.createdAt) < 36 * 3_600_000)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (queue) {
    for (const it of parseList(QueueBriefItemSchema, queue.items)) {
      const url = httpUrl(it.url);
      if (it.tier === "fyi") {
        tallies.fyi.push({ source: it.app, title: clip(it.title, 60), count: it.count ?? 1 });
        continue;
      }
      if (it.tier === "event") {
        if (it.time)
          events.push({
            id: `${it.app}:${queue.id}:${it.key}`,
            time: it.time,
            minutes: it.minutes ?? 30,
            title: clip(it.title, 80),
            source: it.app,
            url,
          });
        continue;
      }
      items.push({
        id: `${it.app}:${queue.id}:${it.key}`,
        source: it.app,
        group: "needs-you",
        tier: QUEUE_RANK[it.tier],
        title: clip(it.title, 110),
        why: QUEUE_WHY[it.tier] + (it.since ? ` · ${age(it.since, now)}` : ""),
        detail: `From your agents' morning triage${queue.agent ? ` (${queue.agent})` : ""}. Labels and links only: open it in ${sourceName(it.app)} to read it.`,
        by: queue.agent,
        url,
        actionLabel: `Open in ${sourceName(it.app)}`,
        since: it.since ?? queue.createdAt,
      });
    }
  }

  events.sort((a, b) => a.time.localeCompare(b.time));
  return { items, events, tallies, queueBriefFound: !!queue };
}

const routineName = (r: DueRoutine) => r.routine.replace(/-/g, " ");
const dept = (r: DueRoutine) => capitalise(r.agent);
const days = (hours: number) => (hours % 24 === 0 ? `${hours / 24} day${hours === 24 ? "" : "s"}` : `${hours} hours`);

/** What to paste into any agent session to run a routine now, as a department job. */
export function routineStartPrompt(agent: string, routine: string): string {
  return `Run the ${agent} department's ${routine} routine now, as a department job: file the run first, then do what the routine's prompt says (list_due has it).`;
}

/**
 * Routines that missed their turn, in plain words: what a routine is, which
 * department's job missed, and what the button does. Waiting is counted from
 * when each one fell due (last finish plus its cadence); one that has never
 * run has no such date, so it never makes up an age.
 */
export function routinesItem(overdue: readonly DueRoutine[], now: Date, approvalPageUrl?: string): QueueItem {
  const first = overdue[0];
  const one = overdue.length === 1 && first;
  const line = (r: DueRoutine) =>
    `• ${dept(r)}: ${routineName(r)} (every ${days(r.cadenceHours)}). ${
      r.lastDoneAt
        ? `Last finished ${shortDay(r.lastDoneAt.slice(0, 10))}.`
        : r.lastRunAt
          ? "Started before, never finished."
          : "Has never run."
    }`;
  const fellDue = overdue
    .flatMap((r) => (r.lastDoneAt ? [new Date(Date.parse(r.lastDoneAt) + r.cadenceHours * 3_600_000).toISOString()] : []))
    .sort()[0];
  return {
    id: `${AGENTS}:due`,
    source: AGENTS,
    group: "needs-you",
    tier: 6,
    title: one ? `${dept(first)}'s ${routineName(first)} didn't run on schedule` : `${overdue.length} scheduled agent jobs didn't run`,
    why: "A department's scheduled job missed its turn · housekeeping",
    detail: [
      "A routine is a job a department runs on a schedule, like a weekly review or a weekly draft. " +
        (one ? "This one missed its turn:" : "These missed their turn:"),
      ...overdue.map(line),
      "",
      "Nothing runs them by itself: the back office only keeps the schedule, and a scheduled session of yours starts them. " +
        '"Copy start prompt" copies a one-line request; paste it into any agent session and it runs the job now.',
    ].join("\n"),
    by: "routine",
    url: approvalPageUrl,
    actionLabel: "Open the approval page",
    since: fellDue ?? now.toISOString(),
    routines: overdue.map((r) => ({ agent: r.agent, routine: r.routine, label: `${dept(r)}: ${routineName(r)}` })),
  };
}

function sameLocalDay(iso: string, day: string): boolean {
  const d = new Date(iso);
  const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return local === day;
}

function firstSentence(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  const m = /^(.{20,}?[.?!])\s/.exec(t);
  return m?.[1] ?? t;
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const newestFirst = (list: readonly InboxItem[]) => [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

/** What an agent asked, in full, with what its run did and everything it pointed to. */
export function runBrief(run: Run, approvalPageUrl?: string): DecisionBrief {
  const question = (run.needsDecision || run.summary || run.job).trim();
  const context = run.needsDecision && run.summary && run.summary.trim() !== question ? run.summary.trim() : "";
  const { links, paths } = briefTargets(`${question}\n${context}`);
  return {
    kind: "run",
    question,
    context,
    agent: run.agent,
    job: run.job,
    askedAt: run.updatedAt,
    runId: run.id,
    runUpdatedAt: run.updatedAt,
    ...(run.threadUrl && openableLink(run.threadUrl) ? { threadUrl: openableLink(run.threadUrl) } : {}),
    ...(deepLink(approvalPageUrl, "run", run.id) ? { answerUrl: deepLink(approvalPageUrl, "run", run.id) } : {}),
    howToAnswer: RUN_HOW,
    pulls: [],
    deployTargets: {},
    links,
    files: [],
    paths,
  };
}

/** What a proposal would change: its body, rule or name as the proposer wrote it, Markdown and all. */
function proposalText(i: InboxItem): string {
  const p = i.payload;
  for (const k of ["body", "content", "prompt", "description", "name"]) {
    const v = p[k];
    if (typeof v === "string" && v.trim()) return kept(v);
  }
  return kept(i.reason || i.kind);
}

/** Every pending proposal, newest first, each linked to its card on the approval page. */
export function inboxBrief(pending: readonly InboxItem[], approvalPageUrl?: string, runs: readonly Run[] = []): DecisionBrief {
  const threads = new Map(runs.map((r) => [r.id, r.threadUrl ? openableLink(r.threadUrl) : undefined]));
  const proposals: Proposal[] = newestFirst(pending).map((i) => ({
    id: i.id,
    text: proposalText(i),
    reason: i.reason && i.reason.trim() !== proposalText(i) ? kept(i.reason) : "",
    agent: [i.agent || "your assistant", i.namespace ? `for ${i.namespace}` : "", i.kind].filter(Boolean).join(" · "),
    ...(i.namespace ? { namespace: i.namespace } : {}),
    at: i.createdAt,
    ...(deepLink(approvalPageUrl, "inbox", i.id) ? { answerUrl: deepLink(approvalPageUrl, "inbox", i.id) } : {}),
    ...(i.runId ? { runId: i.runId } : {}),
    ...(i.runId && threads.get(i.runId) ? { threadUrl: threads.get(i.runId) } : {}),
  }));
  return {
    kind: "inbox",
    question: pending.length === 1 ? "Approve this proposal?" : `Approve or reject these ${pending.length} proposals?`,
    context: "Approved rules and memories load into every agent session from then on. Rejected ones are kept, marked rejected.",
    ...(proposals[0]?.answerUrl ? { answerUrl: proposals[0].answerUrl } : {}),
    howToAnswer: INBOX_HOW,
    pulls: [],
    deployTargets: {},
    links: [],
    files: [],
    paths: [],
    proposals,
  };
}
