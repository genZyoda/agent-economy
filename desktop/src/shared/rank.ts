// The ranking rule. Pure: the same snapshot and local state always give the
// same order, so it is tested against fixtures rather than by eye.
import { type Effort, type LocalState, type QueueItem, type QueueView, type Snapshot, type SourceId } from "./model.ts";

const EFFORT_ORDER: Record<Effort, number> = { quick: 0, medium: 1, long: 2 };

/**
 * Counted items first; within that, the tier (1 is most urgent), then the
 * one waiting longest, then the quickest, then by title so ties are stable.
 */
export function compareItems(a: QueueItem, b: QueueItem): number {
  if (a.group !== b.group) return a.group === "needs-you" ? -1 : 1;
  if (a.tier !== b.tier) return a.tier - b.tier;
  const since = Date.parse(a.since) - Date.parse(b.since);
  if (since !== 0 && Number.isFinite(since)) return since;
  const effort = EFFORT_ORDER[a.effort ?? "medium"] - EFFORT_ORDER[b.effort ?? "medium"];
  if (effort !== 0) return effort;
  return a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
}

export function rank(items: readonly QueueItem[]): QueueItem[] {
  return [...items].sort(compareItems);
}

/** Whether the owner has put this item away for now. */
export function isHidden(item: QueueItem, local: LocalState, day: string, now: Date): boolean {
  const doneOn = local.done[item.id];
  // Done lasts for the day it was marked. If the item is still there tomorrow
  // it is a new day's work and comes back, keeping its age.
  if (doneOn && doneOn >= day) return true;
  const until = local.later[item.id];
  return !!until && Date.parse(until) > now.getTime();
}

export function buildView(snapshot: Snapshot, local: LocalState, now: Date): QueueView {
  const open = snapshot.items.filter((item) => !isHidden(item, local, snapshot.day, now));
  const ranked = rank(open);
  const countBySource: Record<SourceId, number> = Object.fromEntries(snapshot.sources.map((s) => [s, 0]));
  let count = 0;
  for (const item of ranked) {
    if (item.group !== "needs-you") continue;
    count++;
    countBySource[item.source] = (countBySource[item.source] ?? 0) + 1;
  }
  const clearedToday = Object.values(local.done).filter((day) => day === snapshot.day).length;
  return { snapshot, ranked, count, clearedToday, countBySource };
}

/** Drop local marks for items that are gone and days that are over, so the file stays small. */
export function pruneLocal(local: LocalState, liveIds: ReadonlySet<string>, day: string, now: Date): LocalState {
  const done: Record<string, string> = {};
  for (const [id, on] of Object.entries(local.done)) if (on >= day && liveIds.has(id)) done[id] = on;
  const later: Record<string, string> = {};
  for (const [id, until] of Object.entries(local.later)) if (Date.parse(until) > now.getTime() && liveIds.has(id)) later[id] = until;
  return { done, later };
}
