// The Agents board and the mission-control scene a brief opens with, as pure
// data the renderer draws. What each lane holds, every light and every count
// comes from the back office's standup view (worker/src/models/standup.ts);
// this file only words it for the window, picks each item's button and where
// it goes, adds what GitHub says shipped (pull requests merged, when the
// owner reads GitHub here), and decides how much of the scene plays.
import { StandupViewSchema, type LaneItem, type Station, type StandupView } from "../../../worker/src/models/standup.ts";
import { openableLink } from "./catchup.ts";
import { departmentLabel, portraitOf } from "./characters.ts";
import { addDays, age, dayOf } from "./dates.ts";
import { AGENTS } from "./model.ts";

export { StandupViewSchema, type StandupView };

/** What the window asks main for: the back office's view, and pull requests merged on each of its days (null without GitHub). */
export interface StandupData {
  view: StandupView;
  shipped: number[] | null;
  /** The approval page, for a department's own page; absent when there's no back office. */
  approvalPageUrl?: string;
}

/** morning and night: a brief opened it; now: the Agents view, any time. */
export type BoardSlot = "morning" | "night" | "now";
export type LaneKey = "blocked" | "review" | "running" | "done";
export type Light = Station["light"];

export interface BoardAction {
  label: "Answer" | "Approve" | "Review" | "Open";
  /** A queue item to select (an answer box or the inbox lives there). */
  focus?: string;
  /** Else a link to open (checked: http(s) or a T3 Code thread). */
  url?: string;
}

export interface BoardItem {
  key: string;
  title: string;
  agent: string;
  who: string;
  portrait: string;
  action: BoardAction | null;
}

export interface BoardLane {
  key: LaneKey;
  title: string;
  /** What belongs here, for the empty lane and the tooltip. */
  hint: string;
  total: number;
  items: BoardItem[];
  more: number;
}

export interface StationView {
  name: string;
  who: string;
  light: Light;
  line: string;
  portrait: string;
  /** The department's own page on the approval page. */
  url?: string;
}

export interface BoardStat {
  key: string;
  label: string;
  value: string;
  tone: "gold" | "red" | "plain";
}

export interface ChartDay {
  day: string;
  label: string;
  done: number;
  shipped: number | null;
  asked: number;
  today: boolean;
}

export interface BoardModel {
  slot: BoardSlot;
  headline: string;
  sub: string;
  needYou: number;
  stats: BoardStat[];
  lanes: BoardLane[];
  chart: ChartDay[];
  chartMax: number;
  center: StationView;
  stations: StationView[];
}

export const LANES: readonly { key: LaneKey; title: string; hint: string; shown: number }[] = [
  { key: "blocked", title: "Blocked by you", hint: "An agent is stopped until you answer.", shown: 4 },
  { key: "review", title: "Needs review", hint: "Ready for you to look at. Nothing is stuck.", shown: 4 },
  { key: "running", title: "In progress", hint: "Agents working now.", shown: 4 },
  { key: "done", title: "Done", hint: "Finished since yesterday.", shown: 4 },
];

export const LIGHT_NAMES: Record<Light, string> = {
  need: "Needs you",
  review: "Ready to review",
  run: "Running",
  done: "Done",
  idle: "Idle",
};

/** A department's page on the approval page, when the owner has one. */
export function departmentPage(approvalPageUrl: string | undefined, name: string): string | undefined {
  if (!approvalPageUrl || !/^[a-z][a-z0-9-]{0,39}$/.test(name)) return undefined;
  try {
    return openableLink(new URL(`departments/${name}`, approvalPageUrl.endsWith("/") ? approvalPageUrl : `${approvalPageUrl}/`).toString());
  } catch {
    return undefined;
  }
}

/** Where an item's button goes: answer and approve in the queue, review at its link, the rest in its thread. */
export function actionFor(item: LaneItem, lane: LaneKey, approvalPageUrl?: string): BoardAction | null {
  if (item.kind === "inbox") return { label: "Approve", focus: `${AGENTS}:inbox` };
  const thread = openableLink(item.threadUrl);
  if (lane === "blocked") return { label: "Answer", focus: `${AGENTS}:run:${item.id}` };
  if (lane === "review") {
    const url = openableLink(item.reviewUrl) ?? thread;
    return url ? { label: "Review", url } : null;
  }
  const url = thread ?? departmentPage(approvalPageUrl, item.agent);
  return url ? { label: "Open", url } : null;
}

function stationView(s: Station, approvalPageUrl?: string): StationView {
  const url = departmentPage(approvalPageUrl, s.name);
  return {
    name: s.name,
    who: departmentLabel(s.name),
    light: s.light,
    line: s.line,
    portrait: portraitOf(s.name),
    ...(url ? { url } : {}),
  };
}

/** Pull requests merged on each of the given days, on this Mac's calendar. */
export function shippedByDay(merges: readonly { mergedAt: string }[], days: readonly string[]): number[] {
  const counts = new Map<string, number>(days.map((d) => [d, 0]));
  for (const m of merges) {
    const t = new Date(m.mergedAt);
    if (Number.isNaN(t.getTime())) continue;
    const d = dayOf(t);
    const n = counts.get(d);
    if (n !== undefined) counts.set(d, n + 1);
  }
  return days.map((d) => counts.get(d) ?? 0);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayParts = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
};
/** "Dec 9" */
export const chartLabel = (day: string) => {
  const t = dayParts(day);
  return `${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}`;
};
/** "Wed Dec 9" */
export const headDate = (day: string) => `${WEEKDAYS[dayParts(day).getUTCDay()]} ${chartLabel(day)}`;

/** The board's greeting: the brief's own, or the time of day on the Agents view. */
export function greeting(slot: BoardSlot, now: Date): string {
  if (slot === "morning") return "Morning";
  if (slot === "night") return "Night";
  const h = now.getHours();
  return h < 12 ? "Morning" : h < 18 ? "Afternoon" : "Evening";
}

/** The board, from the back office's standup view and what GitHub said shipped. */
export function boardModel(data: StandupData, slot: BoardSlot, now: Date): BoardModel {
  const { view, approvalPageUrl } = data;
  const shipped = data.shipped && data.shipped.length === view.days.length ? data.shipped : null;
  const c = view.counts;
  const needYou = c.waiting + c.inboxPending;
  // Morning looks back at yesterday; night and the Agents view at today so far.
  const back = slot === "morning";
  const refDay = back ? addDays(view.today, -1) : view.today;
  const refIndex = view.days.findIndex((d) => d.day === refDay);
  const shippedThen = shipped && refIndex >= 0 ? (shipped[refIndex] ?? 0) : null;
  const doneThen = back ? c.doneYesterday : c.doneToday;
  const when = back ? "yesterday" : "today";

  const stats: BoardStat[] = [];
  if (shippedThen !== null) stats.push({ key: "shipped", label: `Shipped ${when}`, value: String(shippedThen), tone: "gold" });
  stats.push({ key: "done", label: `Runs done ${when}`, value: String(doneThen), tone: "plain" });
  stats.push({ key: "running", label: "Running", value: String(c.running), tone: "plain" });
  stats.push({ key: "review", label: "To review", value: String(c.review), tone: "plain" });
  stats.push({ key: "waiting", label: "Waiting on you", value: String(needYou), tone: needYou ? "red" : "plain" });
  if (c.oldestWaitSince) stats.push({ key: "oldest", label: "Oldest wait", value: age(c.oldestWaitSince, now), tone: "red" });

  const lanes: BoardLane[] = LANES.map((l) => {
    const lane = view.lanes[l.key];
    const items = lane.items.slice(0, l.shown).map((item) => ({
      key: `${item.kind}:${item.id}`,
      title: item.title,
      agent: item.agent,
      who: departmentLabel(item.agent),
      portrait: portraitOf(item.agent),
      action: actionFor(item, l.key, approvalPageUrl),
    }));
    return { key: l.key, title: l.title, hint: l.hint, total: lane.total, items, more: Math.max(0, lane.total - items.length) };
  });

  const chart = view.days.map((d, i) => ({
    day: d.day,
    label: chartLabel(d.day),
    done: d.done,
    shipped: shipped ? (shipped[i] ?? 0) : null,
    asked: d.asked,
    today: d.day === view.today,
  }));
  const shippedPhrase =
    shippedThen !== null ? `${shippedThen} shipped ${when}` : `${doneThen} ${doneThen === 1 ? "run" : "runs"} done ${when}`;
  return {
    slot,
    headline: `${greeting(slot, now)}. ${needYou ? `${needYou} need${needYou === 1 ? "s" : ""} you.` : "Nothing needs you."}`,
    sub: `${headDate(view.today)} · ${shippedPhrase}`,
    needYou,
    stats,
    lanes,
    chart,
    chartMax: Math.max(1, ...chart.map((d) => Math.max(d.done, d.shipped ?? 0))),
    center: stationView(view.center, approvalPageUrl),
    stations: view.stations.map((s) => stationView(s, approvalPageUrl)),
  };
}

/** Where each station sits around the centre, as percentages of the scene, starting at the top and going clockwise. */
export function ringPositions(n: number, radiusX = 38, radiusY = 36): { x: number; y: number }[] {
  return Array.from({ length: n }, (_, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(1, n);
    return { x: Math.round((50 + Math.cos(a) * radiusX) * 10) / 10, y: Math.round((50 + Math.sin(a) * radiusY) * 10) / 10 };
  });
}

/**
 * How much of the scene plays when a brief opens: none with reduced motion,
 * the full show the first time that brief is opened on a day, the quick
 * version after that.
 */
export function introMode(reducedMotion: boolean, seenToday: boolean): "full" | "quick" | "none" {
  if (reducedMotion) return "none";
  return seenToday ? "quick" : "full";
}

/** The key under which this Mac remembers a brief was opened today. */
export const introSeenKey = (day: string, briefId: string) => `standup-seen:${day}:${briefId}`;

/** The days GitHub's merges are counted on: the standup's own days. */
export const standupDays = (today: string, n: number) => Array.from({ length: n }, (_, i) => addDays(today, i - n + 1));
