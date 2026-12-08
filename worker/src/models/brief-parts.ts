// The pieces brief blocks are made of: limits, addresses, chart bars and
// series, annotations and feed items. Shared by the chart and feed blocks
// (models/brief-blocks.ts) and the A2UI components that carry the same data
// (models/a2ui.ts), so a chart reads the same wherever it sits. Pure.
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
export const Key = z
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

export const Url = z.string().trim().max(2000).refine(isOpenableUrl, "Use an http(s) address.").meta({ id: "HttpUrl" });
export const Text = (max: number) => z.string().trim().min(1).max(max);
export const IsoTime = z.string().refine((s) => /^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(Date.parse(s)), "Use an ISO time.");

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A bar's time: a calendar day ("2026-12-07") for daily bars, or Unix seconds for intraday ones. */
export const BarTime = z.union([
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

export const PointSchema = z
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

export const SeriesSchema = z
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
  })
  .meta({ id: "ChartSeries" });
export type ChartSeries = z.infer<typeof SeriesSchema>;

export const AnnotationSchema = z
  .object({
    t: BarTime.describe("The bar it marks."),
    symbol: Text(24).optional().describe("Which symbol it sits on; the first one when left out."),
    label: Text(60),
    tone: z.enum(["up", "down", "info"]).default("info"),
  })
  .meta({ id: "ChartAnnotation" });

/** A picture a client may fetch to show: https only, as clients load nothing over plain http. */
export function isImageUrl(value: string): boolean {
  return isOpenableUrl(value) && value.startsWith("https://");
}
/** The longest picture address a feed item may carry. Clients cap the picture's own size when they fetch it. */
export const MAX_IMAGE_URL = 1000;
const ImageUrl = z.string().trim().max(MAX_IMAGE_URL).refine(isImageUrl, "Use an https address of the picture itself.");

export const FeedItemSchema = z.object({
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

/** The last close and its change from the bar before, for a one-line quote. */
export function lastMove(s: Pick<ChartSeries, "points">): { last: number; change: number; pct: number } | undefined {
  const last = s.points.at(-1)?.c,
    prev = s.points.at(-2)?.c;
  if (last === undefined || prev === undefined) return undefined;
  const change = last - prev;
  return { last, change, pct: prev === 0 ? 0 : (change / Math.abs(prev)) * 100 };
}

export const mdText = (s: string) => s.replace(/[\\`*_[\]()<>#|!~]/g, (c) => `\\${c}`).replace(/\s+/g, " ");
/** A price with enough digits to read: two, more below 1. */
export const priceText = (n: number) => n.toFixed(Math.abs(n) >= 1 || n === 0 ? 2 : Math.abs(n) >= 0.01 ? 4 : 8);
/** A link address Markdown reads whole: brackets and parentheses percent-encoded, so none can end the link early. */
export const mdUrl = (url: string) => url.replace(/[()[\]]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
export const signed = (n: number, digits: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(digits)}`;
