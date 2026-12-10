// What the brief's blocks look like on screen, as pure rules both screens
// follow (the owner page through brief-view.ts, and the desktop app's
// renderer): which bars a range shows, how compare mode lines symbols up, how
// a price reads, how the feed filters. The blocks themselves are
// brief-blocks.ts's, parsed again before they are drawn. Pure functions,
// tested on synthetic data.
import {
  barTimeValue,
  CHART_RANGES,
  type ChartBlock,
  type ChartPoint,
  type ChartRange,
  type ChartSeries,
  type FeedItem,
  type MediaKind,
} from "./brief-blocks.ts";

const DAY = 86_400;
const RANGE_SECONDS: Record<Exclude<ChartRange, "YTD" | "ALL">, number> = {
  "1D": DAY,
  "5D": 5 * DAY,
  "1M": 31 * DAY,
  "3M": 92 * DAY,
  "6M": 183 * DAY,
  "1Y": 366 * DAY,
  "5Y": 5 * 366 * DAY,
};

/** Where a range starts, in the bars' own time (seconds), counted back from the last bar. */
export function rangeStart(range: ChartRange, last: number): number {
  if (range === "ALL") return -Infinity;
  if (range === "YTD") return Date.UTC(new Date(last * 1000).getUTCFullYear(), 0, 1) / 1000;
  return last - RANGE_SECONDS[range];
}

/** The ranges worth offering for these bars: those that show more than one bar and differ from a longer one. */
export function rangesFor(points: readonly ChartPoint[]): ChartRange[] {
  const times = points.map((p) => barTimeValue(p.t));
  const last = times.at(-1);
  if (last === undefined) return [];
  const out: ChartRange[] = [];
  let prevCount = -1;
  for (const r of [...CHART_RANGES].reverse()) {
    const from = rangeStart(r, last);
    const count = times.filter((t) => t >= from).length;
    if (count >= 2 && count !== prevCount) out.unshift(r);
    prevCount = count;
  }
  return out;
}

/** The range to open on: the block's choice when its bars cover it, else the nearest offered one. */
export function openingRange(block: Pick<ChartBlock, "range">, offered: readonly ChartRange[]): ChartRange {
  if (offered.includes(block.range)) return block.range;
  const want = CHART_RANGES.indexOf(block.range);
  return [...offered].sort((a, b) => Math.abs(CHART_RANGES.indexOf(a) - want) - Math.abs(CHART_RANGES.indexOf(b) - want))[0] ?? "ALL";
}

/** Candles when the bars have them and the block doesn't ask otherwise. */
export function styleOf(block: Pick<ChartBlock, "style">, s: Pick<ChartSeries, "points">): "candles" | "line" | "area" {
  const ohlc = s.points.every((p) => p.o !== undefined);
  if (block.style === "candles") return ohlc ? "candles" : "area";
  return block.style ?? (ohlc ? "candles" : "area");
}

/**
 * Compare mode: each symbol as its % change from its first bar at or after
 * `from`, so lines that trade at different prices start together at 0%.
 */
export function percentFrom(points: readonly ChartPoint[], from: number): { t: number; v: number }[] {
  const shown = points.filter((p) => barTimeValue(p.t) >= from);
  const base = shown[0]?.c;
  if (base === undefined || base === 0) return [];
  return shown.map((p) => ({ t: barTimeValue(p.t), v: ((p.c - base) / Math.abs(base)) * 100 }));
}

/** The change over a range: first shown close to last. */
export function changeOver(points: readonly ChartPoint[], from: number): { change: number; pct: number } | undefined {
  const shown = points.filter((p) => barTimeValue(p.t) >= from);
  const first = shown[0]?.c,
    last = shown.at(-1)?.c;
  if (first === undefined || last === undefined || shown.length < 2) return undefined;
  return { change: last - first, pct: first === 0 ? 0 : ((last - first) / Math.abs(first)) * 100 };
}

/** A price as a trader reads it: two decimals, more for small numbers, grouped thousands. */
export function fmtPrice(n: number): string {
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export const fmtSigned = (n: number, digits = 2): string => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(digits)}`;

/** Volume as 1.2K, 3.4M, 5.6B. */
export function fmtVolume(n: number): string {
  const units: [number, string][] = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  for (const [size, unit] of units) if (n >= size) return `${(n / size).toFixed(n / size >= 100 ? 0 : 1)}${unit}`;
  return String(Math.round(n));
}

/** The bar at a time, or the last one before it. */
export function barAt(points: readonly ChartPoint[], t: number): ChartPoint | undefined {
  let found: ChartPoint | undefined;
  for (const p of points) {
    if (barTimeValue(p.t) > t) break;
    found = p;
  }
  return found;
}

/** A bar's time as the legend says it: the day, plus the time for intraday bars. */
export function timeLabel(t: string | number): string {
  if (typeof t === "string") {
    const d = new Date(`${t}T12:00:00Z`);
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  }
  return new Date(t * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// ------------------------------------------------------------------ feed

/** The filters the feed offers by kind: what you do with it. */
export const KIND_GROUPS = [
  { id: "read", label: "Read", kinds: ["article", "blog", "newsletter", "paper", "filing", "other"] },
  { id: "watch", label: "Watch", kinds: ["video"] },
  { id: "posts", label: "Posts", kinds: ["post"] },
  { id: "listen", label: "Listen", kinds: ["podcast"] },
] as const satisfies readonly { id: string; label: string; kinds: readonly MediaKind[] }[];
export type KindGroup = (typeof KIND_GROUPS)[number]["id"];

export const groupOf = (kind: MediaKind): KindGroup => KIND_GROUPS.find((g) => g.kinds.some((k) => k === kind))?.id ?? "read";

export const KIND_LABEL: Record<MediaKind, string> = {
  article: "Article",
  blog: "Blog",
  video: "Video",
  post: "Post",
  podcast: "Podcast",
  paper: "Paper",
  filing: "Filing",
  newsletter: "Newsletter",
  other: "Link",
};

export interface FeedFilter {
  topic?: string;
  group?: KindGroup;
}

/** The items that pass the filter, in the order the brief gave them. */
export function filterFeed<T extends Pick<FeedItem, "topic" | "kind">>(items: readonly T[], f: FeedFilter): T[] {
  return items.filter((it) => (!f.topic || it.topic.toLowerCase() === f.topic.toLowerCase()) && (!f.group || groupOf(it.kind) === f.group));
}

/** Which kind groups a feed has, with counts, in the fixed order. */
export function groupsIn(items: readonly Pick<FeedItem, "kind">[]): { id: KindGroup; label: string; count: number }[] {
  return KIND_GROUPS.map((g) => ({ id: g.id, label: g.label, count: items.filter((it) => groupOf(it.kind) === g.id).length })).filter(
    (g) => g.count > 0,
  );
}

/** The site an item opens on, without www. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** "3h ago", "yesterday", "Dec 4": how long since it was published, against now. */
export function ago(iso: string | undefined, now: Date): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const mins = Math.round((now.getTime() - t) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  if (hours < 48) return "yesterday";
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** How many topic colours the stylesheet has (.tone-0 … .tone-7). */
export const TOPIC_TONES = 8;

/** A stable colour for a topic, so each topic keeps its colour across briefs. */
export function topicTone(topic: string): number {
  let h = 0;
  for (const ch of topic.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) % 997;
  return h % TOPIC_TONES;
}

/** A YouTube video's id from its watch, short, live, embed or youtu.be address. */
export function youtubeId(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const host = u.hostname.replace(/^(www|m|music)\./, "");
  let id: string | null | undefined;
  if (host === "youtu.be") id = u.pathname.split("/")[1];
  else if (host === "youtube.com" || host === "youtube-nocookie.com")
    id = u.pathname === "/watch" ? u.searchParams.get("v") : /^\/(?:shorts|live|embed)\/([^/]+)/.exec(u.pathname)?.[1];
  return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : undefined;
}

/**
 * The picture a feed card shows: the one the brief names, else a YouTube
 * link's standard thumbnail, else none (the card draws its own tile).
 */
export function previewImage(it: Pick<FeedItem, "url" | "image">): string | undefined {
  if (it.image) return it.image;
  const id = youtubeId(it.url);
  return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : undefined;
}

/** A running time for a card's corner: "8 min", "1:12 h". */
export function lengthLabel(minutes: number | undefined): string {
  if (!minutes) return "";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")} h`;
}

/** The letter a card without a picture shows: its source's first letter or digit. */
export function sourceInitial(source: string): string {
  return /[\p{L}\p{N}]/u.exec(source)?.[0]?.toUpperCase() ?? "•";
}
