// A morning or evening brief as the owner page draws it: a short lead, its
// "## " sections, and its chart and feed blocks worked out into what a screen
// shows (lines already scaled, prices and moves already in words, links
// already checked). The page draws these as elements and SVG; it computes
// nothing itself. The splitting and the chart rules are the ones Life Journey
// uses (screens.ts, block-view.ts).
//
// Pure: no I/O, no framework.
import { z } from "zod";
import { briefItemHref, briefLinkHref } from "./approval.ts";
import {
  changeOver,
  fmtPrice,
  fmtSigned,
  hostOf,
  KIND_LABEL,
  lengthLabel,
  openingRange,
  percentFrom,
  rangesFor,
  rangeStart,
  timeLabel,
  topicTone,
  ago,
} from "./block-view.ts";
import { barTimeValue, type BriefBlock, type ChartBlock, type FeedBlock } from "./brief-blocks.ts";
import { markdownBlocks, markdownPlain } from "./markdown.ts";
import { MdBlockSchema, type MdBlock } from "./markdown-blocks.ts";
import { briefSections, readingMinutes, sectionKey } from "./screens.ts";

/** The chart's drawing area, in SVG units: the page scales it to its width. */
export const CHART_BOX = { width: 600, height: 180 } as const;

/** How many chart line colours the shared tokens have (--line-0 and up, worker/src/views/tokens.ts). */
export const CHART_LINES = 6;

/** At most this many points per line: enough for the eye, small enough to send. */
export const CHART_POINTS = 240;

const Md = z.array(MdBlockSchema);

export const ChartViewSchema = z.object({
  kind: z.literal("chart"),
  key: z.string(),
  title: z.string(),
  caption: z.string(),
  /** "3M · Sep 1, 2026 – Dec 1, 2026", and whether the lines are % change (several symbols) or prices. */
  range: z.string(),
  percent: z.boolean(),
  series: z.array(
    z.object({
      symbol: z.string(),
      name: z.string(),
      last: z.string(),
      change: z.string(),
      tone: z.enum(["up", "down", "flat"]),
      /** Which of the shared chart line colours it wears (--line-0 and up). */
      color: z.number().int(),
      /** The line as SVG polyline points in CHART_BOX units, "x,y x,y …". */
      points: z.string(),
    }),
  ),
  /** The top and bottom of the scale, in words, for the axis. */
  high: z.string(),
  low: z.string(),
  sources: z.string(),
});

export const FeedViewSchema = z.object({
  kind: z.literal("feed"),
  key: z.string(),
  title: z.string(),
  caption: z.string(),
  items: z.array(
    z.object({
      key: z.string(),
      kind: z.string(),
      title: z.string(),
      href: z.string().nullable(),
      source: z.string(),
      host: z.string(),
      topic: z.string(),
      /** Which of the shared topic colours it wears (--tone-0 and up). */
      tone: z.number().int(),
      why: z.string(),
      meta: z.string(),
    }),
  ),
});

export const VisualSchema = z.discriminatedUnion("kind", [ChartViewSchema, FeedViewSchema]);
export type Visual = z.infer<typeof VisualSchema>;

export const BriefSectionSchema = z.object({ key: z.string(), heading: z.string(), body: Md });

/** What a brief reads as: lead, sections, visuals, and how long it takes. */
export interface BriefReading {
  lead: MdBlock[];
  sections: z.infer<typeof BriefSectionSchema>[];
  visuals: Visual[];
  minutes: number;
}

const toneOf = (n: number | undefined): "up" | "down" | "flat" => (n === undefined || n === 0 ? "flat" : n > 0 ? "up" : "down");

/** Every nth point, so a line keeps its shape in at most `max` points; the last one always kept. */
function thin<T>(points: readonly T[], max: number): T[] {
  if (points.length <= max) return [...points];
  const step = points.length / max;
  const out: T[] = [];
  for (let i = 0; i < max - 1; i++) {
    const at = points[Math.floor(i * step)];
    if (at !== undefined) out.push(at);
  }
  const last = points.at(-1);
  if (last !== undefined) out.push(last);
  return out;
}

const round = (n: number) => Math.round(n * 10) / 10;

/** A chart block as lines to draw: the range it opens on, every symbol's line on one scale. */
export function chartView(block: ChartBlock): z.infer<typeof ChartViewSchema> {
  const first = block.series[0];
  const offered = first ? rangesFor(first.points) : [];
  const range = openingRange(block, offered);
  const lastTime = Math.max(...block.series.map((s) => barTimeValue(s.points.at(-1)?.t ?? 0)));
  const from = rangeStart(range, lastTime);
  const percent = block.series.length > 1;
  const lines = block.series.map((s) =>
    percent
      ? percentFrom(s.points, from)
      : s.points.filter((p) => barTimeValue(p.t) >= from).map((p) => ({ t: barTimeValue(p.t), v: p.c })),
  );
  const all = lines.flat();
  const times = all.map((p) => p.t);
  const values = all.map((p) => p.v);
  const t0 = Math.min(...times),
    t1 = Math.max(...times);
  const lo = Math.min(...values),
    hi = Math.max(...values);
  const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.01 || 1;
  const bottom = lo - pad,
    top = hi + pad;
  const x = (t: number) => (t1 === t0 ? 0 : ((t - t0) / (t1 - t0)) * CHART_BOX.width);
  const y = (v: number) => CHART_BOX.height - ((v - bottom) / (top - bottom)) * CHART_BOX.height;
  const shown = first?.points.filter((p) => barTimeValue(p.t) >= from) ?? [];
  const span = shown.length ? `${timeLabel(shown[0]?.t ?? 0)} – ${timeLabel(shown.at(-1)?.t ?? 0)}` : "";
  const scale = (v: number) => (percent ? `${fmtSigned(v, 1)}%` : fmtPrice(v));
  return {
    kind: "chart",
    key: block.key,
    title: block.title,
    caption: block.caption ?? "",
    range: span ? `${range} · ${span}` : range,
    percent,
    series: block.series.map((s, i) => {
      const move = changeOver(s.points, from);
      const last = s.points.at(-1)?.c;
      return {
        symbol: s.symbol,
        name: s.name ?? "",
        last: last === undefined ? "" : `${fmtPrice(last)}${s.unit && s.unit !== "USD" ? ` ${s.unit}` : ""}`,
        change: move ? `${fmtSigned(move.pct)}% over ${range}` : "",
        tone: toneOf(move?.pct),
        color: i % CHART_LINES,
        points: thin(lines[i] ?? [], CHART_POINTS)
          .map((p) => `${round(x(p.t))},${round(y(p.v))}`)
          .join(" "),
      };
    }),
    high: values.length ? scale(hi) : "",
    low: values.length ? scale(lo) : "",
    sources: [...new Set(block.series.map((s) => s.source.name))].join(", "),
  };
}

/** A feed block as its rows: kind, title, link (only an address the page may open), source, topic and why. */
export function feedView(block: FeedBlock, nowIso: string): z.infer<typeof FeedViewSchema> {
  const now = new Date(nowIso);
  return {
    kind: "feed",
    key: block.key,
    title: block.title,
    caption: block.caption ?? "",
    items: block.items.map((it) => ({
      key: it.key,
      kind: KIND_LABEL[it.kind],
      title: it.title,
      href: briefItemHref(it.url),
      source: it.source,
      host: hostOf(it.url),
      topic: it.topic,
      tone: topicTone(it.topic),
      why: it.why,
      meta: [it.author ?? "", ago(it.publishedAt, now), lengthLabel(it.minutes)].filter(Boolean).join(" · "),
    })),
  };
}

export const visualOf = (block: BriefBlock, nowIso: string): Visual =>
  block.type === "chart" ? chartView(block) : feedView(block, nowIso);

/** A brief's body as a lead (what comes before the first "## ") and its sections, plus its blocks drawn. */
export function briefReading(body: string, blocks: readonly BriefBlock[], nowIso: string): BriefReading {
  const parts = briefSections(body);
  const lead = parts[0] && !parts[0].heading ? markdownBlocks(parts[0].text, briefLinkHref) : [];
  const sections = parts
    .filter((part) => part.heading)
    .map((part) => ({ key: sectionKey(part.heading), heading: part.heading, body: markdownBlocks(part.text, briefLinkHref) }));
  const words = [markdownPlain(lead), ...sections.map((s) => `${s.heading} ${markdownPlain(s.body)}`)].join(" ");
  return { lead, sections, visuals: blocks.map((block) => visualOf(block, nowIso)), minutes: readingMinutes(words) };
}
