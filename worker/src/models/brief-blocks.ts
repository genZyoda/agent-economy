// Brief blocks: typed, structured parts of a brief that a client draws with
// its own UI instead of reading prose. A run says what the owner asked to see
// (a chart of their symbols, a feed of what to read and watch) as data; each
// client chooses how to show it. The back office validates and stores them and
// never draws or fetches anything itself.
//
// The schema here is the one contract: the Worker checks blocks with it when a
// run publishes them, and the desktop app parses them with it again before it
// draws. Pure, with tests.
import { z } from "zod";

export const BLOCK_LIMITS = {
  /** Blocks one brief may carry. */
  blocks: 8,
  /** Symbols one chart may carry (compare mode lines them up). */
  series: 8,
  /** Bars per symbol: about four years of daily bars, or a week of 5-minute bars. */
  points: 1100,
  annotations: 24,
  feedItems: 60,
  /** The whole blocks array as JSON, so a brief stays a brief: about eight symbols of two years' daily bars. */
  bytes: 300_000,
  title: 160,
  caption: 600,
  why: 600,
} as const;

/** The ranges a chart offers as buttons, shortest first. The block names which one opens. */
export const CHART_RANGES = ["1D", "5D", "1M", "3M", "6M", "YTD", "1Y", "5Y", "ALL"] as const;
export type ChartRange = (typeof CHART_RANGES)[number];

export const CHART_STYLES = ["candles", "line", "area"] as const;

/** What each feed item is, which sets its icon and the filter it falls under. */
export const MEDIA_KINDS = ["article", "blog", "video", "post", "podcast", "paper", "filing", "newsletter", "other"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

/** A block's or feed item's key: letters, numbers, _ and -, so clients can use it in ids as it is. */
const Key = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,80}$/, "Use 1-80 letters, numbers, _ or -");

/** An address a client may open: http(s), no spaces or quotes. */
export function isOpenableUrl(value: string): boolean {
  if (value.length > 2000 || /[\s"'<>\\]/.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.hostname !== "";
  } catch {
    return false;
  }
}

const Url = z.string().trim().max(2000).refine(isOpenableUrl, "Use an http(s) address.");

/** A picture a client may fetch to show: https only, as clients load nothing over plain http. */
export function isImageUrl(value: string): boolean {
  return isOpenableUrl(value) && value.startsWith("https://");
}
/** The longest picture address a feed item may carry. Clients cap the picture's own size when they fetch it. */
export const MAX_IMAGE_URL = 1000;
const ImageUrl = z.string().trim().max(MAX_IMAGE_URL).refine(isImageUrl, "Use an https address of the picture itself.");
const Text = (max: number) => z.string().trim().min(1).max(max);
const IsoTime = z.string().refine((s) => /^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(Date.parse(s)), "Use an ISO time.");

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A bar's time: a calendar day ("2026-12-07") for daily bars, or Unix seconds for intraday ones. */
const BarTime = z.union([
  z
    .string()
    .regex(DAY, "Use YYYY-MM-DD, or Unix seconds for intraday bars.")
    .refine((d) => {
      const at = Date.parse(`${d}T00:00:00Z`);
      return !Number.isNaN(at) && new Date(at).toISOString().startsWith(d);
    }, "Use a real calendar day."),
  z.number().int().min(0).max(4_102_444_800),
]);
const Price = z.number().finite();

const PointSchema = z
  .object({
    t: BarTime,
    /** Close (or the value, for a rate or an index level). Always present. */
    c: Price,
    o: Price.optional(),
    h: Price.optional(),
    l: Price.optional(),
    v: z.number().finite().min(0).optional(),
  })
  .refine((p) => (p.o === undefined) === (p.h === undefined) && (p.h === undefined) === (p.l === undefined), {
    message: "Give o, h and l together (a candle), or none of them (a line).",
  });
export type ChartPoint = z.infer<typeof PointSchema>;

/** A bar's time as a number to compare: days and seconds never mix within one series. */
export const barTimeValue = (t: string | number): number => (typeof t === "number" ? t : Date.parse(`${t}T00:00:00Z`) / 1000);

const SeriesSchema = z
  .object({
    symbol: Text(24).describe("The ticker or id as the owner knows it, e.g. SPY, BTC, US10Y."),
    name: Text(80).optional().describe("A readable name, e.g. S&P 500 ETF."),
    unit: Text(12).optional().describe("What the values are in, e.g. USD or %."),
    source: z.object({ name: Text(80), url: Url.optional() }).describe("Where the numbers came from, so the owner can check them."),
    points: z.array(PointSchema).min(2).max(BLOCK_LIMITS.points).describe("Bars, oldest first."),
  })
  .superRefine((s, ctx) => {
    const daily = typeof s.points[0]?.t === "string";
    let last = -Infinity;
    s.points.forEach((p, i) => {
      if ((typeof p.t === "string") !== daily)
        ctx.addIssue({ code: "custom", path: ["points", i, "t"], message: "Use one kind of time per symbol: days or Unix seconds." });
      const at = barTimeValue(p.t);
      if (!(at > last)) ctx.addIssue({ code: "custom", path: ["points", i, "t"], message: "Bars go oldest first, one per time." });
      last = at;
    });
  });
export type ChartSeries = z.infer<typeof SeriesSchema>;

const AnnotationSchema = z.object({
  t: BarTime.describe("The bar it marks."),
  symbol: Text(24).optional().describe("Which symbol it sits on; the first one when left out."),
  label: Text(60),
  tone: z.enum(["up", "down", "info"]).default("info"),
});

export const ChartBlockSchema = z
  .object({
    type: z.literal("chart"),
    key: Key,
    title: Text(BLOCK_LIMITS.title),
    caption: Text(BLOCK_LIMITS.caption).optional().describe("One or two lines on why these symbols, today."),
    style: z.enum(CHART_STYLES).optional().describe("How the main symbol is drawn; candles when its bars have o, h and l."),
    range: z.enum(CHART_RANGES).default("3M").describe("The range the chart opens on; the owner can switch."),
    series: z.array(SeriesSchema).min(1).max(BLOCK_LIMITS.series),
    annotations: z.array(AnnotationSchema).max(BLOCK_LIMITS.annotations).default([]),
    asOf: IsoTime.describe("When the numbers were fetched."),
  })
  .superRefine((b, ctx) => {
    const daily = typeof b.series[0]?.points[0]?.t === "string";
    b.series.forEach((s, i) => {
      if ((typeof s.points[0]?.t === "string") !== daily)
        ctx.addIssue({ code: "custom", path: ["series", i, "points"], message: "Use one kind of time per chart: days or Unix seconds." });
    });
    const symbols = new Set<string>();
    b.series.forEach((s, i) => {
      if (symbols.has(s.symbol)) ctx.addIssue({ code: "custom", path: ["series", i, "symbol"], message: "Each symbol once per chart." });
      symbols.add(s.symbol);
    });
    b.annotations.forEach((a, i) => {
      if (a.symbol && !symbols.has(a.symbol))
        ctx.addIssue({ code: "custom", path: ["annotations", i, "symbol"], message: "An annotation names a symbol the chart carries." });
    });
  });
export type ChartBlock = z.infer<typeof ChartBlockSchema>;

const FeedItemSchema = z.object({
  key: Key,
  title: Text(300),
  url: Url.describe("Where it opens: the article, video or post itself."),
  kind: z.enum(MEDIA_KINDS).describe("article, blog, video, post (X and the like), podcast, paper, filing, newsletter or other."),
  source: Text(80).describe("The publisher, channel or account, e.g. a newspaper's or a channel's name."),
  topic: Text(40).describe("The topic it files under, in the owner's words, e.g. markets, venture, software."),
  why: Text(BLOCK_LIMITS.why).describe("Why it matters to the owner, in a line or two. Your words, not the source's."),
  author: Text(80).optional(),
  publishedAt: IsoTime.optional(),
  minutes: z.number().int().min(1).max(600).optional().describe("Length: reading time, or a video's or episode's running time."),
  symbols: z.array(Text(24)).max(8).optional().describe("Tickers it is about, so the chart can be one click away."),
  image: ImageUrl.optional().describe(
    "Its preview picture, the https address of the image itself: a YouTube video's thumbnail (https://i.ytimg.com/vi/<id>/hqdefault.jpg), an article's og:image or twitter:image, a podcast episode's artwork. Leave it out when there is none; clients draw a tile instead.",
  ),
});
export type FeedItem = z.infer<typeof FeedItemSchema>;

export const FeedBlockSchema = z
  .object({
    type: z.literal("feed"),
    key: Key,
    title: Text(BLOCK_LIMITS.title),
    caption: Text(BLOCK_LIMITS.caption).optional(),
    items: z.array(FeedItemSchema).min(1).max(BLOCK_LIMITS.feedItems),
  })
  .superRefine((b, ctx) => {
    const keys = new Set<string>();
    b.items.forEach((it, i) => {
      if (keys.has(it.key)) ctx.addIssue({ code: "custom", path: ["items", i, "key"], message: "Give each item its own key." });
      keys.add(it.key);
    });
  });
export type FeedBlock = z.infer<typeof FeedBlockSchema>;

export const BriefBlockSchema = z.discriminatedUnion("type", [ChartBlockSchema, FeedBlockSchema]);
export type BriefBlock = z.infer<typeof BriefBlockSchema>;
export const BLOCK_TYPES = ["chart", "feed"] as const;

export const BriefBlocksSchema = z
  .array(BriefBlockSchema)
  .max(BLOCK_LIMITS.blocks)
  .superRefine((blocks, ctx) => {
    const keys = new Set<string>();
    blocks.forEach((b, i) => {
      if (keys.has(b.key)) ctx.addIssue({ code: "custom", path: [i, "key"], message: "Give each block its own key." });
      keys.add(b.key);
    });
    if (new TextEncoder().encode(JSON.stringify(blocks)).length > BLOCK_LIMITS.bytes)
      ctx.addIssue({
        code: "custom",
        path: [],
        message: `Keep a brief's blocks under ${BLOCK_LIMITS.bytes / 1000} kB: fewer bars or symbols.`,
      });
  });

/**
 * Blocks read back from storage or the network: each one that still parses is
 * kept, one that doesn't (an older or newer shape) is dropped, never fatal.
 */
export function readBlocks(value: unknown): BriefBlock[] {
  if (!Array.isArray(value)) return [];
  const out: BriefBlock[] = [];
  for (const raw of value.slice(0, BLOCK_LIMITS.blocks)) {
    const parsed = BriefBlockSchema.safeParse(raw);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/** Each topic in a feed with how many items it has, most first, ties in the order they first appear. */
export function feedTopics(items: readonly Pick<FeedItem, "topic">[]): { topic: string; count: number }[] {
  const counts = new Map<string, { topic: string; count: number }>();
  for (const it of items) {
    const id = it.topic.toLowerCase();
    const cur = counts.get(id);
    if (cur) cur.count++;
    else counts.set(id, { topic: it.topic, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count);
}

/** The last close and its change from the bar before, for a one-line quote. */
export function lastMove(s: Pick<ChartSeries, "points">): { last: number; change: number; pct: number } | undefined {
  const last = s.points.at(-1)?.c,
    prev = s.points.at(-2)?.c;
  if (last === undefined || prev === undefined) return undefined;
  const change = last - prev;
  return { last, change, pct: prev === 0 ? 0 : (change / Math.abs(prev)) * 100 };
}

const mdText = (s: string) => s.replace(/[\\`*_[\]()<>#|!~]/g, (c) => `\\${c}`).replace(/\s+/g, " ");
/** A price with enough digits to read: two, more below 1. */
const priceText = (n: number) => n.toFixed(Math.abs(n) >= 1 || n === 0 ? 2 : Math.abs(n) >= 0.01 ? 4 : 8);
/** A link address Markdown reads whole: brackets and parentheses percent-encoded, so none can end the link early. */
const mdUrl = (url: string) => url.replace(/[()[\]]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const signed = (n: number, digits: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(digits)}`;

/**
 * The blocks as Markdown, for places that show only text (the approval page):
 * each chart as its symbols' last close and move, each feed as its links. The
 * desktop app draws the blocks themselves.
 */
export function blocksMarkdown(blocks: readonly BriefBlock[]): string {
  return blocks
    .map((b) => {
      const head = `### ${mdText(b.title)}${b.caption ? `\n\n${mdText(b.caption)}` : ""}`;
      if (b.type === "chart") {
        const lines = b.series.map((s) => {
          const m = lastMove(s);
          const name = s.name ? ` (${mdText(s.name)})` : "";
          return m ? `- **${mdText(s.symbol)}**${name} ${priceText(m.last)} · ${signed(m.pct, 2)}%` : `- **${mdText(s.symbol)}**${name}`;
        });
        return `${head}\n\n${lines.join("\n")}\n\n*Open the desktop app for the interactive chart.*`;
      }
      const lines = b.items.map(
        (it) => `- [${mdText(it.title)}](${mdUrl(it.url)}) · ${mdText(it.source)} · ${mdText(it.topic)}: ${mdText(it.why)}`,
      );
      return `${head}\n\n${lines.join("\n")}`;
    })
    .join("\n\n");
}
