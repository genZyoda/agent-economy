// The standup: what the owner's departments did, are doing and need from
// them, as the desktop app's Agents view shows it (and a brief opens with it:
// a mission-control scene that settles into that board). Pure rules over runs
// the repository read: each department's status light, the four lanes, the
// counts and the
// last few days of runs done and questions asked, on the owner's own
// calendar days. Words here are fixed or the agents' own (one line of them);
// nothing is invented. Stats the back office doesn't record (tests run,
// spend) aren't here at all, so nothing shows a made-up number.
import { z } from "zod";
import { EMPLOYEE_0 } from "./departments.ts";
import { markdownWords } from "./markdown.ts";
import type { RunStatus } from "./mirror.ts";

export const STANDUP_LIMITS = { days: 7, maxDays: 14, laneItems: 8, title: 90 } as const;

/**
 * need: an agent is stopped until the owner answers; review: something it made is ready for the owner to look at;
 * run: work in flight; done: finished since yesterday began; idle: none of those. The first that holds wins.
 */
export const LIGHTS = ["need", "review", "run", "done", "idle"] as const;
export type Light = (typeof LIGHTS)[number];

/** The few fields of a run the standup reads. */
export interface StandupRun {
  id: string;
  agent: string;
  job: string;
  status: RunStatus;
  summary: string;
  needsDecision: string;
  decidedAt: string | null;
  threadUrl: string;
  reviewUrl: string;
  startedAt: string;
  finishedAt: string | null;
  updatedAt: string;
}

/** A run, or the pending proposals in the inbox as one item (id "inbox", agent "employee-0"). */
const LaneItemSchema = z.object({
  kind: z.enum(["run", "inbox"]),
  id: z.string(),
  agent: z.string(),
  title: z.string(),
  threadUrl: z.string(),
  reviewUrl: z.string(),
  at: z.string(),
});
const LaneSchema = z.object({ total: z.number().int().min(0), items: z.array(LaneItemSchema) });
const StationSchema = z.object({
  name: z.string(),
  light: z.enum(LIGHTS),
  waiting: z.number().int().min(0),
  review: z.number().int().min(0),
  running: z.number().int().min(0),
  done: z.number().int().min(0),
  line: z.string(),
});

export const StandupViewSchema = z.object({
  asOf: z.string(),
  timeZone: z.string(),
  today: z.string(),
  center: StationSchema,
  stations: z.array(StationSchema),
  counts: z.object({
    running: z.number().int().min(0),
    waiting: z.number().int().min(0),
    review: z.number().int().min(0),
    inboxPending: z.number().int().min(0),
    oldestWaitSince: z.string().nullable(),
    doneToday: z.number().int().min(0),
    doneYesterday: z.number().int().min(0),
  }),
  days: z.array(z.object({ day: z.string(), done: z.number().int().min(0), asked: z.number().int().min(0) })),
  lanes: z.object({ blocked: LaneSchema, review: LaneSchema, running: LaneSchema, done: LaneSchema }),
});
export type StandupView = z.infer<typeof StandupViewSchema>;
export type Station = z.infer<typeof StationSchema>;
export type LaneItem = z.infer<typeof LaneItemSchema>;

/** Whether this runtime knows the IANA time zone. */
export function knownTimeZone(timeZone: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(timeZone)) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** The calendar day (YYYY-MM-DD) an instant falls on in a time zone. */
export function localDay(iso: string | Date, timeZone: string): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** A calendar day moved by whole days, on the calendar alone (no time zone involved). */
export function shiftDay(day: string, by: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + by));
  return t.toISOString().slice(0, 10);
}

/**
 * The earliest start the standup reads runs from: two weeks, so every local day in the window is whole and a run
 * that started days before it finished or was given a review link is still seen. Open runs are read however old.
 */
export const standupSince = (now: Date) => new Date(now.getTime() - (STANDUP_LIMITS.maxDays + 1) * 86_400_000).toISOString();

const waitingOnOwner = (r: StandupRun) => r.status === "needs_decision" && r.decidedAt === null;

/** A job's name as words: "brief-mission-control" reads "Brief mission control". */
export function jobWords(job: string): string {
  const words = job.replace(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

/** One line from an agent's Markdown: its words, the first sentence, clipped. */
export function oneLine(text: string, max: number = STANDUP_LIMITS.title): string {
  const words = markdownWords(text.slice(0, 2_000)).replace(/\s+/g, " ").trim();
  const first = words.split(/(?<=[.!?])\s/)[0] ?? "";
  const line = first.replace(/[.]$/, "");
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

type LaneKey = "blocked" | "review" | "running" | "done";

const titleOf = (r: StandupRun, lane: LaneKey) => {
  const own = lane === "blocked" ? oneLine(r.needsDecision) : oneLine(r.summary);
  return own || jobWords(r.job) || (lane === "blocked" ? "A question for you" : "A run");
};

/**
 * Which lane a run is in, if any, the first that holds: blocked by you (an agent is stopped until the owner answers),
 * needs review (it gave a review link: something is ready for the owner to look at and nothing is stuck), in
 * progress, or done since `fromDay` began. A review link stays in the lane while the run was updated on or after
 * `reviewFrom`, until the run clears it. A failed run, an answered question and older finished work are in none.
 */
export function laneOf(r: StandupRun, fromDay: string, reviewFrom: string, timeZone: string): LaneKey | null {
  if (waitingOnOwner(r)) return "blocked";
  if (r.reviewUrl && r.status !== "failed" && localDay(r.updatedAt, timeZone) >= reviewFrom) return "review";
  if (r.status === "running") return "running";
  if (r.status === "done" && r.finishedAt && localDay(r.finishedAt, timeZone) >= fromDay) return "done";
  return null;
}

function stationLine(s: { waiting: number; review: number; running: number; done: number }): string {
  const parts: string[] = [];
  if (s.waiting) parts.push(`${s.waiting} ${s.waiting === 1 ? "question" : "questions"} for you`);
  if (s.review) parts.push(`${s.review} to review`);
  if (s.running) parts.push(`${s.running} running`);
  if (s.done) parts.push(`${s.done} done since yesterday`);
  return parts.length ? parts.join(" · ") : "Nothing in flight";
}

function station(name: string, lanes: ReadonlyMap<StandupRun, LaneKey>): Station {
  const counts = { blocked: 0, review: 0, running: 0, done: 0 };
  for (const [r, key] of lanes) if (r.agent === name) counts[key]++;
  const s = { waiting: counts.blocked, review: counts.review, running: counts.running, done: counts.done };
  const light: Light = s.waiting ? "need" : s.review ? "review" : s.running ? "run" : s.done ? "done" : "idle";
  return { name, light, ...s, line: stationLine(s) };
}

const itemAt = (r: StandupRun, key: LaneKey) =>
  key === "blocked" || key === "review" ? r.updatedAt : key === "running" ? r.startedAt : (r.finishedAt ?? r.updatedAt);

const ORDER: Record<LaneKey, (a: StandupRun, b: StandupRun) => number> = {
  // The longest wait first; everything else newest first.
  blocked: (a, b) => a.updatedAt.localeCompare(b.updatedAt),
  review: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  running: (a, b) => b.startedAt.localeCompare(a.startedAt),
  done: (a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""),
};

function lane(runs: StandupRun[], key: LaneKey, inbox?: { pending: number; at: string }) {
  const sorted = [...runs].sort((a, b) => ORDER[key](a, b) || a.id.localeCompare(b.id));
  const items: LaneItem[] = sorted.map((r) => ({
    kind: "run",
    id: r.id,
    agent: r.agent,
    title: titleOf(r, key),
    threadUrl: r.threadUrl,
    reviewUrl: r.reviewUrl,
    at: itemAt(r, key),
  }));
  // Proposals an agent waits on are one item, after the questions: approving them is one stop in the inbox.
  if (inbox && inbox.pending > 0)
    items.push({
      kind: "inbox",
      id: "inbox",
      agent: EMPLOYEE_0,
      title: `${inbox.pending} ${inbox.pending === 1 ? "proposal" : "proposals"} to approve`,
      threadUrl: "",
      reviewUrl: "",
      at: inbox.at,
    });
  return { total: items.length, items: items.slice(0, STANDUP_LIMITS.laneItems) };
}

/**
 * The standup view. `departments` is the roster, in its order (Employee 0 is
 * the centre, never a station); runs of a department that's no longer on it
 * still count in the totals and lanes.
 */
export function standupView(input: {
  runs: readonly StandupRun[];
  departments: readonly string[];
  inboxPending: number;
  now: Date;
  timeZone: string;
  days: number;
}): StandupView {
  const { runs, timeZone, now } = input;
  const today = localDay(now, timeZone);
  const yesterday = shiftDay(today, -1);
  const days = Math.min(Math.max(1, Math.trunc(input.days)), STANDUP_LIMITS.maxDays);
  const dayList = Array.from({ length: days }, (_, i) => shiftDay(today, i - days + 1));
  const reviewFrom = shiftDay(today, -(STANDUP_LIMITS.days - 1));
  const finishedOn = (r: StandupRun) => (r.status === "done" && r.finishedAt ? localDay(r.finishedAt, timeZone) : "");

  const lanes = new Map<StandupRun, LaneKey>();
  for (const r of runs) {
    const key = laneOf(r, yesterday, reviewFrom, timeZone);
    if (key) lanes.set(r, key);
  }
  const inLane = (key: LaneKey) => runs.filter((r) => lanes.get(r) === key);
  const blocked = inLane("blocked");
  const inboxPending = Math.max(0, Math.trunc(input.inboxPending));
  const roster = input.departments.filter((name, i, all) => name !== EMPLOYEE_0 && all.indexOf(name) === i);
  const oldestWait = [...blocked].sort(ORDER.blocked)[0]?.updatedAt ?? null;
  return {
    asOf: now.toISOString(),
    timeZone,
    today,
    center: station(EMPLOYEE_0, lanes),
    stations: roster.map((name) => station(name, lanes)),
    counts: {
      running: inLane("running").length,
      waiting: blocked.length,
      review: inLane("review").length,
      inboxPending,
      oldestWaitSince: oldestWait,
      doneToday: runs.filter((r) => finishedOn(r) === today).length,
      doneYesterday: runs.filter((r) => finishedOn(r) === yesterday).length,
    },
    days: dayList.map((day) => ({
      day,
      done: runs.filter((r) => finishedOn(r) === day).length,
      asked: runs.filter((r) => r.needsDecision.trim() !== "" && localDay(r.startedAt, timeZone) === day).length,
    })),
    lanes: {
      blocked: lane(blocked, "blocked", { pending: inboxPending, at: now.toISOString() }),
      review: lane(inLane("review"), "review"),
      running: lane(inLane("running"), "running"),
      done: lane(inLane("done"), "done"),
    },
  };
}
