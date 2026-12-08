// A2UI views in a brief. A2UI is Google's open Agent-to-UI format (Apache-2.0,
// https://a2ui.org): the agent describes a UI as data, a flat list of
// components that name each other by id, plus a data model they can bind to,
// and the client draws it with its own components. No agent code ever runs.
//
// A brief carries one surface per `a2ui` block as a single v1.0
// `createSurface` message: a brief is a snapshot, so there are no later
// updates and no agent listening for events. The catalog is the A2UI basic
// catalog plus the components a brief needs (Chart, Feed, MediaCard, Table,
// Stat, Timer, Switch). Actions are only what the app can do safely on its
// own: open a link in the browser (`openUrl`) and change the view's own
// local state (`setValue`, which drives tabs, switches and filters). Nothing
// writes, sends or decides.
//
// The Worker checks a surface with this schema when a run publishes it and
// the desktop app parses it again before it draws. Pure, with tests.
import { z } from "zod";
import {
  AnnotationSchema,
  BLOCK_LIMITS,
  CHART_RANGES,
  CHART_STYLES,
  FeedItemSchema,
  IsoTime,
  isOpenableUrl,
  Key,
  lastMove,
  MEDIA_KINDS,
  mdText,
  mdUrl,
  priceText,
  SeriesSchema,
  signed,
  Text,
  Url,
} from "./brief-parts.ts";

export const A2UI_VERSION = "1.0";
/** The A2UI v1.0 basic catalog: a surface naming it may use only the basic components. */
export const A2UI_BASIC_CATALOG = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
/** This app's catalog: the basic components plus the brief's own. The default when a surface names none. */
export const A2UI_BRIEF_CATALOG = "urn:agent-economy:a2ui:brief-catalog:v1";

export const A2UI_LIMITS = {
  components: 300,
  /** How deep the tree may nest from the root. */
  depth: 24,
  text: 4000,
  label: 200,
  options: 40,
  tabs: 12,
  cases: 24,
  tableColumns: 12,
  tableRows: 200,
  /** Charts per surface: each is a live chart in the app. */
  charts: 4,
  /** Items a template list draws at most. */
  templateItems: 200,
  /** An embedded picture or sound (a data: address), in characters. */
  dataUri: 120_000,
  /** How deep the data model nests, and how many values it holds in all. */
  dataDepth: 8,
  dataValues: 10_000,
  /** Characters of text one view puts out when it is read as text, and drawn. */
  markdownChars: 20_000,
  drawnChars: 400_000,
} as const;

/** A component's id: letters, numbers, _ and -. The tree starts at the component whose id is "root". */
const Id = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, "Use 1-64 letters, numbers, _ or -")
  .meta({ id: "A2uiId" });
/** A JSON Pointer into the data model ("/topic"), or a path relative to a template's item ("title"). */
const Pointer = z
  .string()
  .max(200)
  .regex(
    /^(\/|\/?[A-Za-z0-9_~.-]+(\/[A-Za-z0-9_~.-]+)*)$/,
    "Use a JSON Pointer such as /topic, or a relative path such as title inside a template.",
  )
  .meta({ id: "A2uiPath" });
const Bind = z
  .object({ "@path": Pointer })
  .strict()
  .describe("A binding: the value at this path of the data model.")
  .meta({ id: "A2uiBinding" });
const dyn = <T extends z.ZodType>(t: T) => z.union([t, Bind]);

const IMAGE_DATA = /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
const AUDIO_DATA = /^data:audio\/(?:wav|x-wav|mpeg|mp4|ogg|webm|aac);base64,[A-Za-z0-9+/]+={0,2}$/;
const VIDEO_DATA = /^data:video\/(?:mp4|webm|ogg);base64,[A-Za-z0-9+/]+={0,2}$/;
export type MediaKindOf = "image" | "audio" | "video";
/** An address a picture, a sound or a video may load from: https, or a small embedded data: address of that kind. */
export function isMediaUrl(value: string, kind: MediaKindOf): boolean {
  if (value.startsWith("data:")) {
    if (value.length > A2UI_LIMITS.dataUri) return false;
    return (kind === "image" ? IMAGE_DATA : kind === "audio" ? AUDIO_DATA : VIDEO_DATA).test(value);
  }
  return isOpenableUrl(value) && value.startsWith("https:");
}
const mediaSchema = (kind: MediaKindOf) =>
  z
    .string()
    .trim()
    .max(A2UI_LIMITS.dataUri)
    .refine((v) => isMediaUrl(v, kind), `Use an https address, or a small data:${kind}/… address.`)
    .meta({ id: `A2ui${kind[0]?.toUpperCase()}${kind.slice(1)}Url` });
const MEDIA_URLS = { image: mediaSchema("image"), audio: mediaSchema("audio"), video: mediaSchema("video") };
const mediaUrl = (kind: MediaKindOf) => MEDIA_URLS[kind];

const Str = (max: number) => z.string().max(max);
const Label = dyn(Str(A2UI_LIMITS.label)).meta({ id: "A2uiLabel" });

/**
 * A container's children: a list of ids, or a template drawn once per item of
 * an array in the data model (bindings inside it are relative to the item).
 * `match` keeps only items whose field equals a value, e.g. the topic chosen
 * in a ChoicePicker; an empty value keeps every item.
 */
const ChildList = z
  .union([
    z.array(Id).max(A2UI_LIMITS.components),
    z
      .object({
        path: Pointer.describe("The array to repeat over, e.g. /news."),
        componentId: Id.describe("The template component drawn for each item."),
        match: z
          .object({ field: z.string().min(1).max(64), value: dyn(Str(200)) })
          .strict()
          .optional()
          .describe("Keep items whose field equals this value (case-insensitive; an empty value keeps all)."),
      })
      .strict(),
  ])
  .meta({ id: "A2uiChildList" });

const SetValue = z.union([Str(200), z.number().finite(), z.boolean()]);
/**
 * What a Button does. The app has no agent listening, so events aren't
 * offered: only local functions. openUrl opens a link in the owner's browser;
 * setValue sets a value in the view's own data model (switching a tab, a
 * Switch or a filter), never sent anywhere.
 */
const Action = z
  .union([
    z.object({ functionCall: z.object({ call: z.literal("openUrl"), args: z.object({ url: dyn(Url) }).strict() }).strict() }).strict(),
    z
      .object({
        functionCall: z.object({ call: z.literal("setValue"), args: z.object({ path: Pointer, value: SetValue }).strict() }).strict(),
      })
      .strict(),
  ])
  .meta({ id: "A2uiAction" });

const Weight = z.number().positive().max(12).describe("Share of a Row's or Column's space.").meta({ id: "A2uiWeight" });
const base = { id: Id, weight: Weight.optional() };
const c = <N extends string, S extends z.ZodRawShape>(name: N, shape: S) =>
  z.object({ ...base, component: z.literal(name), ...shape }).strict();

const JUSTIFY = ["start", "center", "end", "spaceBetween", "spaceAround", "spaceEvenly", "stretch"] as const;
const ALIGN = ["start", "center", "end", "stretch"] as const;
export const TEXT_VARIANTS = ["h1", "h2", "h3", "h4", "h5", "body", "caption"] as const;
const IMAGE_VARIANTS = ["icon", "avatar", "smallFeature", "mediumFeature", "largeFeature", "header"] as const;
const FITS = ["contain", "cover", "fill", "none", "scaleDown"] as const;
export const TABLE_FORMATS = ["text", "number", "price", "percent", "signedPercent", "signed", "date", "link"] as const;

// ---------------------------------------------------------------- basic catalog

const TextC = c("Text", { text: dyn(Str(A2UI_LIMITS.text)), variant: z.enum(TEXT_VARIANTS).optional() });
const ImageC = c("Image", {
  url: dyn(mediaUrl("image")),
  description: Str(300).optional().describe("What the picture shows, for anyone who can't see it."),
  fit: z.enum(FITS).optional(),
  variant: z.enum(IMAGE_VARIANTS).optional(),
});
const IconC = c("Icon", { name: Str(40).describe("A Material icon name, e.g. play_arrow, star, schedule, trending_up.") });
const VideoC = c("Video", {
  url: dyn(z.union([Url, mediaUrl("video")])).describe(
    "A video page (YouTube, Vimeo…) opens in the browser; a direct https video file plays in place.",
  ),
  posterUrl: dyn(mediaUrl("image")).optional(),
  title: dyn(Str(300)).optional(),
  description: dyn(Str(300)).optional(),
});
const AudioC = c("AudioPlayer", {
  url: dyn(z.union([Url, mediaUrl("audio")])).describe(
    "An https audio file (or a small data:audio/… clip) plays in place; a podcast or music page opens in the browser.",
  ),
  description: dyn(Str(300)).optional(),
});
const RowC = c("Row", { children: ChildList, justify: z.enum(JUSTIFY).optional(), align: z.enum(ALIGN).optional() });
const ColumnC = c("Column", { children: ChildList, justify: z.enum(JUSTIFY).optional(), align: z.enum(ALIGN).optional() });
const ListC = c("List", { children: ChildList, direction: z.enum(["vertical", "horizontal"]).optional(), align: z.enum(ALIGN).optional() });
const CardC = c("Card", { child: Id });
const TabsC = c("Tabs", {
  tabs: z
    .array(z.object({ title: Label, child: Id }).strict())
    .min(1)
    .max(A2UI_LIMITS.tabs),
});
const DividerC = c("Divider", { axis: z.enum(["horizontal", "vertical"]).optional() });
const ModalC = c("Modal", { trigger: Id.describe("Shown in place; a click opens the content."), content: Id });
const ButtonC = c("Button", { child: Id, variant: z.enum(["default", "primary", "borderless"]).optional(), action: Action });
const TextFieldC = c("TextField", {
  label: Label,
  value: dyn(Str(2000)).optional(),
  placeholder: Str(200).optional(),
  variant: z.enum(["shortText", "longText", "number", "obscured"]).optional(),
});
const CheckBoxC = c("CheckBox", { label: Label, value: dyn(z.boolean()) });
const ChoicePickerC = c("ChoicePicker", {
  label: Label.optional(),
  variant: z.enum(["mutuallyExclusive", "multipleSelection"]).optional(),
  options: z
    .array(z.object({ label: Label, value: Str(200) }).strict())
    .min(1)
    .max(A2UI_LIMITS.options),
  value: dyn(z.array(Str(200)).max(A2UI_LIMITS.options)).describe("The chosen values; bind it (e.g. /topic) so a list's match follows it."),
  displayStyle: z.enum(["checkbox", "chips"]).optional(),
  filterable: z.boolean().optional(),
});
const SliderC = c("Slider", {
  label: Label.optional(),
  min: z.number().finite(),
  max: z.number().finite(),
  value: dyn(z.number().finite()),
  steps: z.number().positive().finite().optional(),
});
const DateTimeC = c("DateTimeInput", {
  label: Label.optional(),
  value: dyn(Str(40)),
  enableDate: z.boolean().optional(),
  enableTime: z.boolean().optional(),
  min: Str(40).optional(),
  max: Str(40).optional(),
});

// ---------------------------------------------------------------- the brief's own components

/** An interactive chart: symbol tiles, ranges, compare, candles or line, crosshair, zoom. The same data as a chart block. */
const ChartC = c("Chart", {
  title: Text(BLOCK_LIMITS.title).optional(),
  caption: Text(BLOCK_LIMITS.caption).optional(),
  style: z.enum(CHART_STYLES).optional(),
  range: z.enum(CHART_RANGES).optional().describe("The range it opens on (3M when left out); the owner can switch."),
  series: z.array(SeriesSchema).min(1).max(BLOCK_LIMITS.series),
  annotations: z.array(AnnotationSchema).max(BLOCK_LIMITS.annotations).optional(),
  asOf: IsoTime,
});
const MediaItemSchema = FeedItemSchema.extend({ imageUrl: mediaUrl("image").optional().describe("A thumbnail.") }).meta({
  id: "A2uiMediaItem",
});
/** A feed the owner filters by topic and by read, watch, posts and listen. The same items as a feed block, with optional thumbnails. */
const FeedC = c("Feed", {
  title: Text(BLOCK_LIMITS.title).optional(),
  caption: Text(BLOCK_LIMITS.caption).optional(),
  items: z.array(MediaItemSchema).min(1).max(BLOCK_LIMITS.feedItems),
});
/** One article, video, post, podcast or link as a card that opens in the browser. Every field can be bound, for templates. */
const MediaCardC = c("MediaCard", {
  kind: dyn(z.enum(MEDIA_KINDS)),
  title: dyn(Str(300)),
  url: dyn(Url),
  source: dyn(Str(80)).optional(),
  topic: dyn(Str(40)).optional(),
  why: dyn(Str(BLOCK_LIMITS.why)).optional().describe("Why it matters to the owner, in your words."),
  imageUrl: dyn(mediaUrl("image")).optional(),
  author: dyn(Str(80)).optional(),
  publishedAt: dyn(Str(40)).optional(),
  minutes: dyn(z.number().int().min(1).max(600)).optional(),
});
const CellSchema = z.union([Str(500), z.number().finite(), z.boolean(), z.null()]);
const TableC = c("Table", {
  caption: Str(BLOCK_LIMITS.caption).optional(),
  columns: z
    .array(
      z
        .object({
          key: z.string().min(1).max(64),
          label: Str(80),
          format: z.enum(TABLE_FORMATS).optional().describe("How the cell reads; link cells hold an http(s) address."),
          align: z.enum(["start", "end", "center"]).optional(),
        })
        .strict(),
    )
    .min(1)
    .max(A2UI_LIMITS.tableColumns),
  rows: dyn(z.array(z.record(z.string(), CellSchema)).max(A2UI_LIMITS.tableRows)).describe("One object per row, keyed by column key."),
  sortable: z.boolean().optional().describe("Click a header to sort (default true)."),
});
/** A number with its move: a quote, a mover, a count. A symbol on a Stat jumps to the chart that carries it. */
const StatC = c("Stat", {
  label: dyn(Str(80)),
  value: dyn(z.union([Str(40), z.number().finite()])),
  delta: dyn(z.number().finite()).optional(),
  deltaFormat: z.enum(["percent", "number"]).optional(),
  caption: dyn(Str(200)).optional(),
  symbol: dyn(Str(24)).optional().describe("A ticker a Chart in the brief carries: clicking the Stat shows it there."),
});
/** A countdown the owner starts, pauses and resets: a meditation, a break, a focus block. */
const TimerC = c("Timer", {
  seconds: z.number().int().min(1).max(86_400),
  label: Str(80).optional(),
});
/** Shows the child whose `when` equals the value (usually bound), else the fallback: switching views without tabs. */
const SwitchC = c("Switch", {
  value: dyn(Str(200)),
  cases: z
    .array(z.object({ when: Str(200), child: Id }).strict())
    .min(1)
    .max(A2UI_LIMITS.cases),
  fallback: Id.optional(),
});

export const ComponentSchema = z.discriminatedUnion("component", [
  TextC,
  ImageC,
  IconC,
  VideoC,
  AudioC,
  RowC,
  ColumnC,
  ListC,
  CardC,
  TabsC,
  DividerC,
  ModalC,
  ButtonC,
  TextFieldC,
  CheckBoxC,
  ChoicePickerC,
  SliderC,
  DateTimeC,
  ChartC,
  FeedC,
  MediaCardC,
  TableC,
  StatC,
  TimerC,
  SwitchC,
]);
export type A2uiComponent = z.infer<typeof ComponentSchema>;
export type A2uiType = A2uiComponent["component"];
export type A2uiOf<T extends A2uiType> = Extract<A2uiComponent, { component: T }>;
export type Dyn<T> = T | { "@path": string };
export type A2uiAction = A2uiOf<"Button">["action"];
export type A2uiChildList = z.infer<typeof ChildList>;

export const BASIC_COMPONENTS = [
  "Text",
  "Image",
  "Icon",
  "Video",
  "AudioPlayer",
  "Row",
  "Column",
  "List",
  "Card",
  "Tabs",
  "Divider",
  "Modal",
  "Button",
  "TextField",
  "CheckBox",
  "ChoicePicker",
  "Slider",
  "DateTimeInput",
] as const satisfies readonly A2uiType[];
export const BRIEF_COMPONENTS = ["Chart", "Feed", "MediaCard", "Table", "Stat", "Timer", "Switch"] as const satisfies readonly A2uiType[];
const isBasic = (t: A2uiType) => BASIC_COMPONENTS.some((b) => b === t);

/** The ids a component draws inside it, in order: what the tree is made of. */
export function childIds(comp: A2uiComponent): string[] {
  const list = (l: A2uiChildList) => (Array.isArray(l) ? l : [l.componentId]);
  switch (comp.component) {
    case "Row":
    case "Column":
    case "List":
      return list(comp.children);
    case "Card":
    case "Button":
      return [comp.child];
    case "Tabs":
      return comp.tabs.map((t) => t.child);
    case "Modal":
      return [comp.trigger, comp.content];
    case "Switch":
      return [...comp.cases.map((x) => x.child), ...(comp.fallback ? [comp.fallback] : [])];
    default:
      return [];
  }
}

/**
 * Why a data model is refused, if it is: too deep, too many values, or a string too long. Long
 * strings are allowed only as an embedded picture or sound, so one value can't swell every
 * place it is repeated.
 */
export function dataModelIssue(model: unknown): string | undefined {
  let values = 0;
  const walk = (v: unknown, depth: number): string | undefined => {
    if (++values > A2UI_LIMITS.dataValues) return `The data model holds more than ${A2UI_LIMITS.dataValues} values.`;
    if (depth > A2UI_LIMITS.dataDepth) return `The data model nests deeper than ${A2UI_LIMITS.dataDepth} levels.`;
    if (typeof v === "string") {
      if (v.length <= A2UI_LIMITS.text) return undefined;
      const media = v.length <= A2UI_LIMITS.dataUri && (isMediaUrl(v, "image") || isMediaUrl(v, "audio") || isMediaUrl(v, "video"));
      return media
        ? undefined
        : `A string in the data model is longer than ${A2UI_LIMITS.text} characters (only an embedded picture or sound may be longer).`;
    }
    const kids = Array.isArray(v) ? v : typeof v === "object" && v !== null ? Object.values(v) : [];
    for (const k of kids) {
      const issue = walk(k, depth + 1);
      if (issue) return issue;
    }
    return undefined;
  };
  return walk(model, 0);
}

export const CreateSurfaceSchema = z.object({
  surfaceId: Id,
  catalogId: z
    .enum([A2UI_BRIEF_CATALOG, A2UI_BASIC_CATALOG])
    .optional()
    .describe(
      `${A2UI_BRIEF_CATALOG} (the default: basic components plus Chart, Feed, MediaCard, Table, Stat, Timer, Switch) or the basic catalog.`,
    ),
  components: z
    .array(ComponentSchema)
    .min(1)
    .max(A2UI_LIMITS.components)
    .describe('A flat list; each names its children by id. The tree starts at id "root".'),
  dataModel: z
    .record(z.string(), z.unknown())
    .superRefine((model, ctx) => {
      const issue = dataModelIssue(model);
      if (issue) ctx.addIssue({ code: "custom", message: issue });
    })
    .optional()
    .describe('Values components bind to with {"@path": "/…"}, and arrays templates repeat over.'),
});
export type CreateSurface = z.infer<typeof CreateSurfaceSchema>;

export const SurfaceMessageSchema = z.object({
  version: z.literal(A2UI_VERSION),
  createSurface: CreateSurfaceSchema,
});

type Issue = { path: (string | number)[]; message: string };

/**
 * What is wrong with a surface's tree, if anything: ids used twice, no root,
 * a child that doesn't exist, a component inside itself, too deep, too many
 * charts, or a brief component on a surface that named the basic catalog.
 */
export function surfaceIssues(s: CreateSurface): Issue[] {
  const issues: Issue[] = [];
  const byId = new Map<string, A2uiComponent>();
  s.components.forEach((comp, i) => {
    if (byId.has(comp.id)) issues.push({ path: ["components", i, "id"], message: `The id "${comp.id}" is used twice.` });
    byId.set(comp.id, comp);
  });
  s.components.forEach((comp, i) => {
    if (
      (comp.component === "TextField" ||
        comp.component === "CheckBox" ||
        comp.component === "ChoicePicker" ||
        comp.component === "Slider" ||
        comp.component === "DateTimeInput") &&
      isObject(comp.value) &&
      typeof comp.value["@path"] === "string" &&
      !comp.value["@path"].startsWith("/")
    )
      issues.push({
        path: ["components", i, "value"],
        message: `${comp.id} binds its value to a relative path: an input binds to an absolute one, e.g. /topic.`,
      });
    if (s.catalogId === A2UI_BASIC_CATALOG && !isBasic(comp.component))
      issues.push({
        path: ["components", i, "component"],
        message: `${comp.component} is in this app's catalog, not the basic one: leave catalogId out or name ${A2UI_BRIEF_CATALOG}.`,
      });
    const kids = childIds(comp);
    const list = comp.component === "Row" || comp.component === "Column" || comp.component === "List" ? comp.children : undefined;
    if (Array.isArray(list) && new Set(list).size < list.length)
      issues.push({ path: ["components", i], message: `${comp.id} names the same child twice.` });
    for (const child of kids)
      if (!byId.has(child))
        issues.push({ path: ["components", i], message: `${comp.id} names a child "${child}" that isn't in the components.` });
  });
  if (!byId.has("root")) issues.push({ path: ["components"], message: 'One component must have the id "root": the tree starts there.' });
  const charts = s.components.filter((x) => x.component === "Chart").length;
  if (charts > A2UI_LIMITS.charts) issues.push({ path: ["components"], message: `At most ${A2UI_LIMITS.charts} charts in one view.` });
  // A component inside itself never ends, and a very deep tree doesn't read. Each component is
  // walked once (its height remembered), so a tree that shares children can't make this slow.
  const height = new Map<string, number>();
  const open = new Set<string>();
  const walk = (id: string, trail: readonly string[]): number => {
    const known = height.get(id);
    if (known !== undefined) return known;
    if (open.has(id)) {
      issues.push({ path: ["components"], message: `${id} is inside itself (${[...trail, id].join(" → ")}).` });
      return Infinity;
    }
    const comp = byId.get(id);
    open.add(id);
    let h = 1;
    if (comp) for (const child of childIds(comp)) h = Math.max(h, 1 + walk(child, [...trail, id]));
    open.delete(id);
    height.set(id, h);
    return h;
  };
  if (!issues.length) {
    const h = walk("root", []);
    if (Number.isFinite(h) && h > A2UI_LIMITS.depth)
      issues.push({ path: ["components"], message: `The tree nests deeper than ${A2UI_LIMITS.depth} levels.` });
  }
  return issues.slice(0, 20);
}

/** A brief block that carries one A2UI surface. */
export const A2uiBlockSchema = z
  .object({
    type: z.literal("a2ui"),
    key: Key,
    title: Text(BLOCK_LIMITS.title),
    caption: Text(BLOCK_LIMITS.caption).optional(),
    surface: SurfaceMessageSchema.describe(
      'One A2UI v1.0 message: {"version":"1.0","createSurface":{surfaceId, catalogId?, components, dataModel?}}.',
    ),
  })
  .superRefine((b, ctx) => {
    for (const issue of surfaceIssues(b.surface.createSurface))
      ctx.addIssue({ code: "custom", path: ["surface", "createSurface", ...issue.path], message: issue.message });
  });
export type A2uiBlock = z.infer<typeof A2uiBlockSchema>;

// ---------------------------------------------------------------- data model

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const unescape = (seg: string) => seg.replace(/~1/g, "/").replace(/~0/g, "~");

/**
 * The value at a path: an absolute pointer from the data model's root, or a
 * relative one from `scope` (the item a template is drawing). Undefined when
 * nothing is there.
 */
export function readPath(data: unknown, path: string, scope?: unknown): unknown {
  const absolute = path.startsWith("/");
  let cur: unknown = absolute || scope === undefined ? data : scope;
  if (path === "/") return cur;
  for (const seg of (absolute ? path.slice(1) : path).split("/").map(unescape)) {
    if (Array.isArray(cur) && /^\d+$/.test(seg)) cur = cur[Number(seg)];
    else if (isObject(cur) && Object.hasOwn(cur, seg)) cur = cur[seg];
    else return undefined;
  }
  return cur;
}

/** The data model with one value set at an absolute pointer, as a new object; the old one is untouched. Paths through arrays or non-objects are refused. */
export function writePath(data: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  if (!path.startsWith("/") || path === "/") return data;
  const segs = path.slice(1).split("/").map(unescape);
  if (segs.some((key) => key === "__proto__" || key === "constructor" || key === "prototype")) return data;
  const set = (obj: Record<string, unknown>, i: number): Record<string, unknown> | undefined => {
    const key = segs[i];
    if (key === undefined) return undefined;
    if (i === segs.length - 1) return { ...obj, [key]: value };
    const next = obj[key];
    // A step through an array or a plain value is refused rather than replacing it.
    if (next !== undefined && !isObject(next)) return undefined;
    const inner = set(next ?? {}, i + 1);
    return inner && { ...obj, [key]: inner };
  };
  return set(data, 0) ?? data;
}

/** A literal as it is, or a binding's value from the data model. */
export function resolve(v: unknown, data: unknown, scope?: unknown): unknown {
  return isObject(v) && typeof v["@path"] === "string" ? readPath(data, v["@path"], scope) : v;
}
export function resolveString(v: unknown, data: unknown, scope?: unknown): string {
  const r = resolve(v, data, scope);
  return typeof r === "string" ? r : typeof r === "number" && Number.isFinite(r) ? String(r) : "";
}

// ---------------------------------------------------------------- as text

/**
 * A surface as Markdown, for places that show only text (the approval page):
 * its headings and text, its links (cards, feeds, buttons that open one,
 * videos and sound), each chart's symbols with their last move and each stat
 * as label and value, in tree order.
 */
export function a2uiMarkdown(s: CreateSurface): string {
  const byId = new Map(s.components.map((x) => [x.id, x]));
  const data = s.dataModel ?? {};
  const lines: string[] = [];
  const link = (title: string, url: string, tail = "") => (isOpenableUrl(url) ? `- [${mdText(title || url)}](${mdUrl(url)})${tail}` : "");
  const seen = new Set<string>();
  // One budget for the whole view, template items included, so nested templates can't multiply.
  let budget = 4000;
  let chars = 0;
  const add = (line: string) => {
    chars += line.length;
    if (chars <= A2UI_LIMITS.markdownChars) lines.push(line);
  };
  const visit = (id: string, scope?: unknown): void => {
    const comp = byId.get(id);
    if (!comp || lines.length > 200 || chars > A2UI_LIMITS.markdownChars) return;
    if (scope === undefined) {
      if (seen.has(id)) return;
      seen.add(id);
    }
    if (--budget < 0) return;
    const str = (v: unknown) => resolveString(v, data, scope).trim();
    switch (comp.component) {
      case "Text": {
        const t = str(comp.text);
        if (t) add(comp.variant?.startsWith("h") ? `**${mdText(t)}**` : mdText(t));
        return;
      }
      case "MediaCard": {
        const why = str(comp.why);
        add(
          link(
            str(comp.title),
            str(comp.url),
            `${str(comp.source) ? ` · ${mdText(str(comp.source))}` : ""}${why ? `: ${mdText(why)}` : ""}`,
          ),
        );
        return;
      }
      case "Feed":
        for (const it of comp.items) add(link(it.title, it.url, ` · ${mdText(it.source)}: ${mdText(it.why)}`));
        return;
      case "Video":
        add(link(str(comp.title) || str(comp.description) || "Video", str(comp.url)));
        return;
      case "AudioPlayer":
        add(
          link(str(comp.description) || "Listen", str(comp.url), "") ||
            (str(comp.description) ? `- ${mdText(str(comp.description))} (sound)` : ""),
        );
        return;
      case "Chart":
        if (comp.title) add(`**${mdText(comp.title)}**`);
        for (const series of comp.series) {
          const m = lastMove(series);
          add(m ? `- **${mdText(series.symbol)}** ${priceText(m.last)} · ${signed(m.pct, 2)}%` : `- **${mdText(series.symbol)}**`);
        }
        return;
      case "Stat": {
        const delta = resolve(comp.delta, data, scope);
        const d = typeof delta === "number" ? ` (${signed(delta, 2)}${comp.deltaFormat === "number" ? "" : "%"})` : "";
        add(`- ${mdText(str(comp.label))}: ${mdText(str(comp.value))}${d}`);
        return;
      }
      case "Table": {
        const rows = resolve(comp.rows, data, scope);
        add(`*A table of ${Array.isArray(rows) ? rows.length : 0} rows.*`);
        return;
      }
      case "Button": {
        const a = comp.action.functionCall;
        if (a.call === "openUrl") {
          const label = byId.get(comp.child);
          add(link(label?.component === "Text" ? str(label.text) : "Open", str(a.args.url)));
        }
        return;
      }
      case "Timer":
        add(`- ${mdText(comp.label ?? "Timer")}: ${Math.round(comp.seconds / 60)} min`);
        return;
      default:
        break;
    }
    if ((comp.component === "Row" || comp.component === "Column" || comp.component === "List") && !Array.isArray(comp.children)) {
      const items = readPath(data, comp.children.path, scope);
      if (Array.isArray(items)) for (const item of items.slice(0, A2UI_LIMITS.templateItems)) visit(comp.children.componentId, item);
      return;
    }
    if (comp.component === "Tabs")
      for (const t of comp.tabs) {
        const title = str(t.title);
        if (title) add(`**${mdText(title)}**`);
        visit(t.child, scope);
      }
    else for (const child of childIds(comp)) visit(child, scope);
  };
  visit("root");
  const body = lines.filter(Boolean).join("\n");
  return `${body ? `${body}\n\n` : ""}*Open the desktop app for the interactive view.*`;
}

export { MediaItemSchema };
export type MediaItem = z.infer<typeof MediaItemSchema>;
