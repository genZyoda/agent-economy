// What the app reloads when the back office says something changed. The back
// office keeps a version per topic (worker/src/models/changes.ts) and pushes
// them over one socket after every write; the app reloads only the parts of
// its snapshot that read a topic that moved, instead of everything on a timer.
import { CHANGE_TOPICS, movedTopics, type ChangeTopic, type ChangeVersions } from "../../../worker/src/models/changes.ts";
import type { SourceState } from "./model.ts";

export { ChangeMessageSchema, movedTopics, type ChangeTopic, type ChangeVersions } from "../../../worker/src/models/changes.ts";

/** The back office reads a snapshot is built from, each reloaded on its own. */
export const BACK_OFFICE_PARTS = ["decisions", "done", "recent", "inbox", "due", "briefs", "integrations"] as const;
export type BackOfficePart = (typeof BACK_OFFICE_PARTS)[number];

/** What one refresh reloads; everything else comes from the last answers. */
export interface RefreshPlan {
  readonly backOffice: ReadonlySet<BackOfficePart>;
  readonly planner: boolean;
  readonly github: boolean;
}

/** Everything: at launch, after signing in or changing a source, at midnight, and when the owner asks. */
export const FULL_PLAN: RefreshPlan = { backOffice: new Set(BACK_OFFICE_PARTS), planner: true, github: true };

/**
 * What moves without a write the feed would push: the planner and GitHub, which can't push, and the routines that came
 * due as time passed. On focus, wake and a reconnect.
 */
export const OUTSIDE_PLAN: RefreshPlan = { backOffice: new Set(["due"]), planner: true, github: true };

/** Only the routines that came due: what time alone moves in the back office, read every half hour while it pushes. */
export const DUE_PLAN: RefreshPlan = { backOffice: new Set(["due"]), planner: false, github: false };

/** How often, while the feed is live, the routines that came due are read again. */
export const DUE_EVERY_MS = 30 * 60_000;

/**
 * What the minute's tick does with the back office, given the feed and the last read. Live and answering: the routines
 * that came due every half hour. Live but refused (a revoked or expired token: the open socket isn't checked again):
 * reconnect once, so the feed learns it's signed out and the app falls back to one full read and the old timer. Live
 * but failing: nothing, the old timer retries it. Not live: nothing, the old timer reads everything.
 */
export function tickAction(
  now: number,
  dueReadAt: number,
  live: boolean,
  backOffice: SourceState | undefined,
): "due" | "reconnect" | "none" {
  if (!live) return "none";
  if (backOffice === "signed-out") return "reconnect";
  if (backOffice !== "ok") return "none";
  return dueReadNeeded(now, dueReadAt, live) ? "due" : "none";
}

/** Whether the minute's tick reads the routines that came due: only while the feed is live (otherwise the old timer reads everything) and half an hour after the last read. */
export function dueReadNeeded(now: number, lastRead: number, live: boolean): boolean {
  return live && now - lastRead >= DUE_EVERY_MS;
}

/** Which reads each topic feeds. Runs also bring the planner and GitHub: agents report a run when they open or merge a PR. */
const READS: Partial<Record<ChangeTopic, readonly BackOfficePart[]>> = {
  runs: ["decisions", "done", "recent", "due"],
  agents: ["due"],
  inbox: ["inbox"],
  briefs: ["briefs"],
  integrations: ["integrations"],
};

/** The refresh a set of moved topics calls for; nothing at all when none of them is something the app shows. */
export function planFor(topics: readonly ChangeTopic[]): RefreshPlan | null {
  const parts = new Set(topics.flatMap((t) => READS[t] ?? []));
  const outside = topics.includes("runs");
  if (!parts.size && !outside) return null;
  return { backOffice: parts, planner: outside, github: outside };
}

/** Two plans as one: what either reloads. */
export function mergePlans(a: RefreshPlan | null, b: RefreshPlan | null): RefreshPlan | null {
  if (!a) return b;
  if (!b) return a;
  return { backOffice: new Set([...a.backOffice, ...b.backOffice]), planner: a.planner || b.planner, github: a.github || b.github };
}

export const isFullPlan = (plan: RefreshPlan): boolean =>
  plan.planner && plan.github && BACK_OFFICE_PARTS.every((p) => plan.backOffice.has(p));

/** The topics a client reloads after (re)connecting: those that moved since it last looked, or none on its first look. */
export function catchUp(seen: ChangeVersions | undefined, now: ChangeVersions): ChangeTopic[] {
  return seen ? movedTopics(seen, now) : [];
}

/** How long to wait before reconnecting after `failures` failed tries in a row: 1 s doubling to 5 minutes. */
export function reconnectDelay(failures: number): number {
  return Math.min(300_000, 1000 * 2 ** Math.max(0, Math.min(failures, 9)));
}

/** Every topic, for tests and for a client that wants to know them all. */
export const TOPICS: readonly ChangeTopic[] = CHANGE_TOPICS;
