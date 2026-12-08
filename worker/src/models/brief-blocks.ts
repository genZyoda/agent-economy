// Brief blocks: typed, structured parts of a brief that a client draws with
// its own UI instead of reading prose. A run says what the owner asked to see
// (a chart of their symbols, a feed of what to read and watch, or a whole view
// composed in A2UI) as data; each
// client chooses how to show it. The back office validates and stores them and
// never draws or fetches anything itself.
//
// The schema here is the one contract: the Worker checks blocks with it when a
// run publishes them, and the desktop app parses them with it again before it
// draws. Pure, with tests.
import { z } from "zod";
import {
  AnnotationSchema,
  BLOCK_LIMITS,
  CHART_RANGES,
  CHART_STYLES,
  FeedItemSchema,
  IsoTime,
  Key,
  SeriesSchema,
  Text,
  type FeedItem,
  lastMove,
  mdText,
  mdUrl,
  priceText,
  signed,
} from "./brief-parts.ts";
import { A2uiBlockSchema, a2uiMarkdown } from "./a2ui.ts";

export {
  barTimeValue,
  lastMove,
  BLOCK_LIMITS,
  CHART_RANGES,
  CHART_STYLES,
  isImageUrl,
  isOpenableUrl,
  MAX_IMAGE_URL,
  MEDIA_KINDS,
  type ChartPoint,
  type ChartRange,
  type ChartSeries,
  type FeedItem,
  type MediaKind,
} from "./brief-parts.ts";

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

/**
 * Every block type. `a2ui` carries an A2UI surface (models/a2ui.ts): the
 * agent composes a whole view from the app's component catalog, for anything
 * the fixed chart and feed blocks don't fit.
 */
export const BriefBlockSchema = z.discriminatedUnion("type", [ChartBlockSchema, FeedBlockSchema, A2uiBlockSchema]);
export type BriefBlock = z.infer<typeof BriefBlockSchema>;
export const BLOCK_TYPES = ["chart", "feed", "a2ui"] as const;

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
        message: `Keep a brief's blocks under ${BLOCK_LIMITS.bytes / 1000} kB: fewer bars, symbols or embedded media.`,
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

/**
 * The links a brief's body repeats from its own blocks. When views carry something (the news behind a
 * move, what to read, watch or listen to), the body keeps only the short narrative around them; this
 * is how a client or a test tells that it did. Addresses are compared without a trailing slash or #part.
 */
export function bodyRepeats(body: string, blocks: readonly BriefBlock[]): string[] {
  const norm = (u: string) =>
    u
      .replace(/%(28|29|5B|5D)/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
      .replace(/#.*$/, "")
      .replace(/[/.,;:]+$/, "");
  // Every http(s) address, linked or bare: in the blocks' text, links are written with brackets escaped.
  const linksIn = (md: string) => [...md.matchAll(/https?:\/\/[^\s<>"'\])]+(?:\([^\s)]*\)[^\s<>"'\])]*)*/g)].map((m) => norm(m[0]));
  const carried = new Set(linksIn(blocksMarkdown(blocks)));
  return [...new Set(linksIn(body).filter((u) => carried.has(u)))];
}

/**
 * The blocks as Markdown, for places that show only text (the approval page):
 * each chart as its symbols' last close and move, each feed as its links, each
 * A2UI view as its text and links. The desktop app draws the blocks themselves.
 */
export function blocksMarkdown(blocks: readonly BriefBlock[]): string {
  return blocks
    .map((b) => {
      const head = `### ${mdText(b.title)}${b.caption ? `\n\n${mdText(b.caption)}` : ""}`;
      if (b.type === "a2ui") return `${head}\n\n${a2uiMarkdown(b.surface.createSurface)}`;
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
