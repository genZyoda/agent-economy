// A2UI surfaces, drawn as HTML strings with the app's own components. The
// surface is data the back office checked (worker/src/models/a2ui.ts) and the
// app parsed again; this file turns it into markup, every string escaped, no
// inline styles (the CSP has none) and no scripts. Interactions are data-*
// attributes the renderer (renderer/a2ui.ts) handles: open a link through
// main's own check, set a value in the view's local data model, switch a tab,
// sort a table, run a timer. Nothing writes, sends or decides.
//
// Pure: the renderer passes in what needs the DOM (charts and feeds, which
// are the brief blocks' own views, and timers' running state).
import {
  A2UI_LIMITS,
  childIds,
  isMediaUrl,
  readPath,
  resolve,
  resolveString,
  writePath,
  type A2uiChildList,
  type A2uiComponent,
  type A2uiOf,
  type CreateSurface,
  type MediaKindOf,
} from "../../../worker/src/models/a2ui.ts";
import { isOpenableUrl, MEDIA_KINDS, type MediaKind } from "../../../worker/src/models/brief-blocks.ts";
import { ago, fmtPrice, fmtSigned, hostOf, KIND_LABEL, topicTone } from "./block-view.ts";

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (ch) => ESC[ch] ?? ch);

/** A view's own state: its data model (bindings read it, inputs and setValue write it), open tabs and modals, table sorts. */
export interface A2uiState {
  data: Record<string, unknown>;
  tabs: Record<string, number>;
  open: Record<string, boolean>;
  sort: Record<string, { key: string; dir: 1 | -1 }>;
}

export interface TimerView {
  remaining: number;
  running: boolean;
}

/** What drawing needs from outside: the DOM-backed parts and the clock. */
export interface A2uiContext {
  now: Date;
  /** Where a picture or sound loads from: main's media path for https, data: addresses as they are. */
  mediaSrc: (url: string) => string;
  /** A Chart or Feed component, drawn by the brief blocks' own views. */
  embed: (comp: A2uiOf<"Chart"> | A2uiOf<"Feed">) => string;
  timer: (id: string, seconds: number) => TimerView;
  /** Symbols a chart in this brief carries, lower-cased: a Stat with one of them jumps to it. */
  chartSymbols: ReadonlySet<string>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isBinding = (v: unknown): v is { "@path": string } => isRecord(v) && typeof v["@path"] === "string";

/** Where an input keeps its value: the path it is bound to, else its own place in the local model. */
export function slotPath(comp: { id: string }, value: unknown): string {
  return isBinding(value) && value["@path"].startsWith("/") ? value["@path"] : `/$local/${comp.id}`;
}

/** A view's state before the owner touches it: the surface's data model, plus each unbound input's literal value in its own slot. */
export function initialState(s: CreateSurface): A2uiState {
  let data: Record<string, unknown> = structuredClone(s.dataModel ?? {});
  for (const comp of s.components) {
    if (
      comp.component === "TextField" ||
      comp.component === "CheckBox" ||
      comp.component === "ChoicePicker" ||
      comp.component === "Slider" ||
      comp.component === "DateTimeInput"
    ) {
      if (comp.value !== undefined && !isBinding(comp.value)) data = writePath(data, slotPath(comp, comp.value), comp.value);
    }
  }
  return { data, tabs: {}, open: {}, sort: {} };
}

/** The value an input shows now. */
export function inputValue(comp: { id: string; value?: unknown }, st: A2uiState): unknown {
  return readPath(st.data, slotPath(comp, comp.value));
}

// ---------------------------------------------------------------- templates and filters

/** A template's items: the array at its path, those whose field matches the (bound) value, at most the limit. */
export function templateItems(list: Exclude<A2uiChildList, string[]>, data: unknown, scope?: unknown): unknown[] {
  const items = readPath(data, list.path, scope);
  if (!Array.isArray(items)) return [];
  let out = items;
  if (list.match) {
    const raw = resolve(list.match.value, data, scope);
    const want = (Array.isArray(raw) ? raw[0] : raw) ?? "";
    const w = typeof want === "string" || typeof want === "number" ? String(want).toLowerCase() : "";
    if (w) {
      const field = list.match.field;
      out = items.filter((it) => {
        const v = isRecord(it) ? it[field] : undefined;
        if (Array.isArray(v)) return v.some((x) => String(x).toLowerCase() === w);
        return (typeof v === "string" || typeof v === "number") && String(v).toLowerCase() === w;
      });
    }
  }
  return out.slice(0, A2UI_LIMITS.templateItems);
}

// ---------------------------------------------------------------- tables

type Cell = string | number | boolean | null;
const cellOf = (row: unknown, key: string): Cell => {
  const v = isRecord(row) ? row[key] : null;
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : null;
};

/** Rows sorted by a column: numbers by value, text by locale, empty cells last either way. */
export function sortRows(rows: readonly unknown[], key: string, dir: 1 | -1): unknown[] {
  return [...rows].sort((a, b) => {
    const x = cellOf(a, key),
      y = cellOf(b, key);
    if (x === null || x === "") return y === null || y === "" ? 0 : 1;
    if (y === null || y === "") return -1;
    if (typeof x === "number" && typeof y === "number") return (x - y) * dir;
    return String(x).localeCompare(String(y), "en", { numeric: true }) * dir;
  });
}

/** A cell as its column's format reads it. */
export function formatCell(v: Cell, format: string | undefined): string {
  if (v === null || v === "") return "–";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") {
    switch (format) {
      case "price":
        return fmtPrice(v);
      case "percent":
        return `${v.toFixed(2)}%`;
      case "signedPercent":
        return `${fmtSigned(v)}%`;
      case "signed":
        return fmtSigned(v);
      default:
        return v.toLocaleString("en-US", { maximumFractionDigits: 4 });
    }
  }
  if (format === "date") {
    const t = Date.parse(v);
    return Number.isNaN(t) ? v : new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }
  return v;
}

// ---------------------------------------------------------------- media

/** A YouTube video's id from its watch, short or embed address. */
export function youtubeId(url: string): string | undefined {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www|m|music)\./, "");
    let id: string | null | undefined;
    if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0];
    else if (host === "youtube.com" || host === "youtube-nocookie.com") {
      id = u.pathname === "/watch" ? u.searchParams.get("v") : /^\/(?:embed|shorts|live)\/([^/]+)/.exec(u.pathname)?.[1];
    }
    return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

const VIDEO_FILE = /\.(?:mp4|m4v|webm|mov|ogv)(?:$|[?#])/i;
/** How a video shows: a file plays in place; a page (YouTube, Vimeo, anything else) is a poster that opens in the browser. */
export function videoMode(url: string): "play" | "open" {
  if (url.startsWith("data:video/")) return "play";
  try {
    const u = new URL(url);
    return u.protocol === "https:" && VIDEO_FILE.test(u.pathname) ? "play" : "open";
  } catch {
    return "open";
  }
}

const AUDIO_PAGE_HOSTS = [
  "spotify.com",
  "music.apple.com",
  "podcasts.apple.com",
  "soundcloud.com",
  "youtube.com",
  "youtu.be",
  "bandcamp.com",
];
/** Sound plays in place unless it is a listening page, which opens in the browser. */
export function audioMode(url: string): "play" | "open" {
  if (url.startsWith("data:audio/")) return "play";
  const host = hostOf(url);
  if (!host || !url.startsWith("https:")) return "open";
  return AUDIO_PAGE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)) ? "open" : "play";
}

/** A poster for a video: the one given, else YouTube's own thumbnail for a YouTube link. */
export function posterFor(url: string, poster: string | undefined): string | undefined {
  if (poster) return poster;
  const id = youtubeId(url);
  return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : undefined;
}

/** Seconds as m:ss, or h:mm:ss past an hour. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    r = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
}

const ICONS: Record<string, string> = {
  play_arrow: "▶",
  pause: "❚❚",
  stop: "■",
  star: "★",
  favorite: "♥",
  schedule: "◷",
  timer: "◷",
  trending_up: "↗",
  trending_down: "↘",
  arrow_upward: "↑",
  arrow_downward: "↓",
  music_note: "♪",
  headphones: "♫",
  spa: "❀",
  self_improvement: "☯",
  nature: "❦",
  park: "❦",
  info: "ⓘ",
  check: "✓",
  close: "✕",
  bolt: "ϟ",
  article: "¶",
  newspaper: "¶",
  videocam: "▶",
  movie: "▶",
  mic: "◉",
  podcasts: "◉",
  public: "◍",
  calendar_today: "▦",
  event: "▦",
  attach_money: "$",
  show_chart: "∿",
  insights: "∿",
  lightbulb: "✦",
  bird: "⌁",
  link: "↗",
  open_in_new: "↗",
  search: "⌕",
  warning: "△",
  error: "⊘",
};
export const iconGlyph = (name: string): string => ICONS[name] ?? "•";

const weightClass = (w: number | undefined) => (w === undefined ? "" : ` a2-w${Math.min(12, Math.max(1, Math.round(w)))}`);

// ---------------------------------------------------------------- drawing

/** How far past the drawing limit the parents of a cut-off component may go to close their markup. */
const DRAW_SLACK = 20_000;

/** A surface as HTML. The root's markup carries no ids of its own; the renderer wraps it in its block. */
export function surfaceHtml(s: CreateSurface, st: A2uiState, ctx: A2uiContext): string {
  const byId = new Map(s.components.map((comp) => [comp.id, comp]));
  let budget = 4000; // components drawn, templates included: a runaway template can't hang the window.
  let drawn = 0; // characters drawn so far: once past the limit, the rest of the view is left out.
  let over = false;

  const media = (raw: unknown, kind: MediaKindOf): string | undefined =>
    typeof raw === "string" && isMediaUrl(raw, kind) ? ctx.mediaSrc(raw) : undefined;
  const openable = (raw: unknown): string | undefined => (typeof raw === "string" && isOpenableUrl(raw) ? raw : undefined);

  const draw = (id: string, scope: unknown, depth: number): string => {
    const comp = byId.get(id);
    if (!comp || over || depth > A2UI_LIMITS.depth || --budget < 0) return "";
    // Everything a component emits counts, its own markup and its children's, exactly once: the
    // children's characters are already in its output, so the total is reset to where it began plus that.
    // The component that would cross the limit is left out, with everything after it; what came
    // before stays, so a view that runs long is cut short rather than blank.
    const start = drawn;
    const out = one(comp, scope, depth);
    // Once something below crossed, a parent may still close what it opened (a little over the
    // limit), but never keep more: every kept output fits, so the whole view does too.
    if (start + out.length > A2UI_LIMITS.drawnChars + (over ? DRAW_SLACK : 0)) {
      over = true;
      drawn = start;
      return "";
    }
    drawn = start + out.length;
    return out;
  };
  const children = (list: A2uiChildList, scope: unknown, depth: number): string =>
    Array.isArray(list)
      ? list.map((cid) => draw(cid, scope, depth + 1)).join("")
      : templateItems(list, st.data, scope)
          .map((item) => draw(list.componentId, item, depth + 1))
          .join("");

  const one = (comp: A2uiComponent, scope: unknown, depth: number): string => {
    const str = (v: unknown) => (over ? "" : resolveString(v, st.data, scope));
    const w = weightClass(comp.weight);
    switch (comp.component) {
      case "Text": {
        const t = str(comp.text);
        if (!t) return "";
        const v = comp.variant ?? "body";
        const tag = v === "caption" || v === "body" ? "p" : v === "h1" ? "h2" : v === "h2" ? "h3" : "h4";
        return `<${tag} class="a2-text a2-${v}${w}">${esc(t)}</${tag}>`;
      }
      case "Image": {
        const src = media(resolve(comp.url, st.data, scope), "image");
        if (!src) return "";
        const alt = comp.description ?? "";
        return `<img class="a2-img a2-iv-${comp.variant ?? "mediumFeature"} a2-fit-${comp.fit ?? "cover"}${w}" src="${esc(src)}" alt="${esc(alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" draggable="false"/>`;
      }
      case "Icon":
        return `<span class="a2-icon${w}" aria-hidden="true">${esc(iconGlyph(comp.name))}</span>`;
      case "Video": {
        const raw = str(comp.url);
        const url = openable(raw) ?? (isMediaUrl(raw, "video") ? raw : undefined);
        if (!url) return "";
        const poster = posterFor(url, str(comp.posterUrl) || undefined);
        const posterSrc = poster ? media(poster, "image") : undefined;
        const title = str(comp.title) || str(comp.description);
        if (videoMode(url) === "play") {
          const src = media(url, "video");
          if (!src) return "";
          return `<figure class="a2-video${w}"><video controls preload="none" playsinline src="${esc(src)}"${posterSrc ? ` poster="${esc(posterSrc)}"` : ""}></video>${title ? `<figcaption>${esc(title)}</figcaption>` : ""}</figure>`;
        }
        return `<figure class="a2-video is-link${w}"><button class="a2-poster" data-open="${esc(url)}" aria-label="${esc(`Watch ${title || "the video"} in your browser`)}">${posterSrc ? `<img src="${esc(posterSrc)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" draggable="false"/>` : `<span class="a2-poster-blank"></span>`}<span class="a2-play" aria-hidden="true">▶</span><span class="a2-host">${esc(hostOf(url))} ↗</span></button>${title ? `<figcaption>${esc(title)}</figcaption>` : ""}</figure>`;
      }
      case "AudioPlayer": {
        const raw = str(comp.url);
        const url = openable(raw) ?? (isMediaUrl(raw, "audio") ? raw : undefined);
        if (!url) return "";
        const label = str(comp.description);
        const src = audioMode(url) === "play" ? media(url, "audio") : undefined;
        const open = url.startsWith("data:")
          ? ""
          : `<button class="lnk mini" data-open="${esc(url)}">${src ? "Source" : "Listen"} ↗</button>`;
        return `<div class="a2-audio${w}"><span class="a2-audio-ic" aria-hidden="true">♫</span><div class="a2-audio-b">${label ? `<p class="a2-audio-l">${esc(label)}</p>` : ""}${src ? `<audio controls preload="none" src="${esc(src)}"></audio>` : ""}</div>${open}</div>`;
      }
      case "Row":
      case "Column":
      case "List": {
        const dir = comp.component === "Row" || (comp.component === "List" && comp.direction === "horizontal") ? "row" : "col";
        const just = "justify" in comp && comp.justify ? ` a2-j-${comp.justify}` : "";
        const al = comp.align ? ` a2-a-${comp.align}` : "";
        const inner = children(comp.children, scope, depth);
        if (!inner) return "";
        const cls = comp.component === "List" ? `a2-list a2-${dir}` : `a2-${dir}`;
        return `<div class="${cls}${just}${al}${w}"${comp.component === "List" ? ' role="list"' : ""}>${inner}</div>`;
      }
      case "Card":
        return `<div class="a2-card${w}">${draw(comp.child, scope, depth + 1)}</div>`;
      case "Tabs": {
        const at = Math.min(st.tabs[comp.id] ?? 0, comp.tabs.length - 1);
        const bar = comp.tabs
          .map(
            (t, i) =>
              `<button class="a2-tab" role="tab" aria-selected="${i === at}" data-a2-tab="${esc(comp.id)}" data-a2-idx="${i}">${esc(str(t.title))}</button>`,
          )
          .join("");
        const shown = comp.tabs[at];
        return `<div class="a2-tabs${w}"><div class="a2-tabbar" role="tablist">${bar}</div><div class="a2-tabpane" role="tabpanel">${shown ? draw(shown.child, scope, depth + 1) : ""}</div></div>`;
      }
      case "Divider":
        return `<hr class="a2-div a2-div-${comp.axis ?? "horizontal"}"/>`;
      case "Modal": {
        const open = st.open[comp.id] === true;
        const trig = byId.get(comp.trigger);
        const trigInner = trig?.component === "Button" ? draw(trig.child, scope, depth + 1) : draw(comp.trigger, scope, depth + 1);
        return `<div class="a2-modal${open ? " is-open" : ""}${w}"><button class="a2-modal-t" data-a2-modal="${esc(comp.id)}" aria-expanded="${open}">${trigInner}</button>${open ? `<div class="a2-modal-c" role="dialog"><button class="a2-modal-x" data-a2-modal="${esc(comp.id)}" aria-label="Close">×</button>${draw(comp.content, scope, depth + 1)}</div>` : ""}</div>`;
      }
      case "Button": {
        const label = draw(comp.child, scope, depth + 1) || "Open";
        const cls = `a2-btn a2-bv-${comp.variant ?? "default"}${w}`;
        const fn = comp.action.functionCall;
        if (fn.call === "openUrl") {
          const url = openable(resolve(fn.args.url, st.data, scope));
          return url
            ? `<button class="${cls}" data-open="${esc(url)}">${label}<span class="a2-ext" aria-hidden="true">↗</span></button>`
            : "";
        }
        const on = readPath(st.data, fn.args.path) === fn.args.value;
        return `<button class="${cls}" data-a2-set="${esc(fn.args.path)}" data-a2-val="${esc(JSON.stringify(fn.args.value))}" aria-pressed="${on}">${label}</button>`;
      }
      case "TextField": {
        const v = inputValue(comp, st);
        const val = typeof v === "string" || typeof v === "number" ? String(v) : "";
        const kind = comp.variant ?? "shortText";
        const attrs = `class="a2-field" data-a2-input="${esc(comp.id)}" data-a2-path="${esc(slotPath(comp, comp.value))}"${comp.placeholder ? ` placeholder="${esc(comp.placeholder)}"` : ""}`;
        const ctl =
          kind === "longText"
            ? `<textarea ${attrs} rows="3">${esc(val)}</textarea>`
            : `<input ${attrs} type="${kind === "number" ? "number" : kind === "obscured" ? "password" : "text"}" value="${esc(val)}"/>`;
        return `<label class="a2-label${w}"><span>${esc(str(comp.label))}</span>${ctl}</label>`;
      }
      case "CheckBox": {
        const on = inputValue(comp, st) === true;
        return `<label class="a2-check${w}"><input type="checkbox" data-a2-input="${esc(comp.id)}" data-a2-path="${esc(slotPath(comp, comp.value))}"${on ? " checked" : ""}/><span>${esc(str(comp.label))}</span></label>`;
      }
      case "ChoicePicker": {
        const raw = inputValue(comp, st);
        const chosen = new Set(Array.isArray(raw) ? raw.map(String) : typeof raw === "string" && raw ? [raw] : []);
        const multi = comp.variant === "multipleSelection";
        const path = slotPath(comp, comp.value);
        const label = comp.label ? str(comp.label) : "";
        const opts = comp.options
          .map(
            (o) =>
              `<button class="${comp.displayStyle === "checkbox" ? "a2-opt" : "fd-chip"}" data-a2-choice="${esc(path)}" data-a2-multi="${multi}" data-a2-val="${esc(o.value)}" aria-pressed="${chosen.has(o.value)}">${esc(str(o.label))}</button>`,
          )
          .join("");
        return `<div class="a2-choice${w}" role="group"${label ? ` aria-label="${esc(label)}"` : ""}>${label ? `<span class="a2-choice-l">${esc(label)}</span>` : ""}<div class="a2-choice-o">${opts}</div></div>`;
      }
      case "Slider": {
        const v = inputValue(comp, st);
        const val = typeof v === "number" ? v : comp.min;
        return `<label class="a2-label a2-slider${w}"><span>${esc(comp.label ? str(comp.label) : "")} <b>${esc(String(val))}</b></span><input type="range" data-a2-input="${esc(comp.id)}" data-a2-path="${esc(slotPath(comp, comp.value))}" min="${comp.min}" max="${comp.max}" step="${comp.steps ? (comp.max - comp.min) / comp.steps : "any"}" value="${val}"/></label>`;
      }
      case "DateTimeInput": {
        const v = inputValue(comp, st);
        const type = comp.enableTime && comp.enableDate !== false ? "datetime-local" : comp.enableTime ? "time" : "date";
        return `<label class="a2-label${w}"><span>${esc(comp.label ? str(comp.label) : "")}</span><input class="a2-field" type="${type}" data-a2-input="${esc(comp.id)}" data-a2-path="${esc(slotPath(comp, comp.value))}" value="${esc(typeof v === "string" ? v : "")}"${comp.min ? ` min="${esc(comp.min)}"` : ""}${comp.max ? ` max="${esc(comp.max)}"` : ""}/></label>`;
      }
      case "Chart":
      case "Feed":
        return `<div class="a2-embed${w}">${ctx.embed(comp)}</div>`;
      case "MediaCard": {
        const url = openable(resolve(comp.url, st.data, scope));
        const title = str(comp.title);
        if (!url || !title) return "";
        const kindRaw = str(comp.kind);
        const kind: MediaKind = MEDIA_KINDS.find((k) => k === kindRaw) ?? "other";
        const img = media(resolve(comp.image, st.data, scope), "image");
        const source = str(comp.source),
          topic = str(comp.topic),
          why = str(comp.why),
          author = str(comp.author);
        const minutesRaw = resolve(comp.minutes, st.data, scope);
        const minutes = typeof minutesRaw === "number" ? minutesRaw : undefined;
        const meta = [
          author,
          ago(str(comp.publishedAt) || undefined, ctx.now),
          minutes ? `${minutes} min${kind === "video" || kind === "podcast" ? "" : " read"}` : "",
        ]
          .filter(Boolean)
          .map((m) => `<span>${esc(m)}</span>`)
          .join("");
        return `<article class="a2-media k-${kind}${img ? " has-img" : ""}${w}" role="listitem"><button class="a2-media-open" data-open="${esc(url)}" aria-label="${esc(`Open ${KIND_LABEL[kind].toLowerCase()}: ${title}`)}">${img ? `<span class="a2-media-img"><img src="${esc(img)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" draggable="false"/>${kind === "video" ? '<span class="a2-play" aria-hidden="true">▶</span>' : ""}</span>` : ""}<span class="a2-media-b"><span class="fd-src"><b>${esc(source || KIND_LABEL[kind])}</b><span>${esc(hostOf(url))}</span></span><span class="fd-title">${esc(title)}</span>${why ? `<span class="fd-why">${esc(why)}</span>` : ""}<span class="fd-meta">${topic ? `<span class="fd-topic tone-${topicTone(topic)}">${esc(topic)}</span>` : ""}<span>${esc(KIND_LABEL[kind])}</span>${meta}<span class="fd-go">Open ↗</span></span></span></button></article>`;
      }
      case "Table": {
        const rowsRaw = resolve(comp.rows, st.data, scope);
        const rows0 = Array.isArray(rowsRaw) ? rowsRaw.slice(0, A2UI_LIMITS.tableRows) : [];
        const sortable = comp.sortable !== false;
        const sort = st.sort[comp.id];
        const rows = sort ? sortRows(rows0, sort.key, sort.dir) : rows0;
        const head = comp.columns
          .map((col) => {
            const on = sort?.key === col.key;
            const aria = on ? (sort.dir === 1 ? "ascending" : "descending") : "none";
            const inner = `${esc(col.label)}${on ? `<i aria-hidden="true">${sort.dir === 1 ? "↑" : "↓"}</i>` : ""}`;
            return `<th class="a2-al-${col.align ?? (col.format && col.format !== "text" && col.format !== "link" && col.format !== "date" ? "end" : "start")}" aria-sort="${aria}" scope="col">${sortable ? `<button data-a2-sort="${esc(comp.id)}" data-a2-col="${esc(col.key)}">${inner}</button>` : inner}</th>`;
          })
          .join("");
        const body = rows
          .map(
            (row) =>
              `<tr>${comp.columns
                .map((col) => {
                  const v = cellOf(row, col.key);
                  const align =
                    col.align ?? (col.format && col.format !== "text" && col.format !== "link" && col.format !== "date" ? "end" : "start");
                  const tone =
                    typeof v === "number" && (col.format === "signed" || col.format === "signedPercent") ? (v >= 0 ? " up" : " down") : "";
                  if (col.format === "link") {
                    const url = openable(v);
                    return `<td class="a2-al-${align}">${url ? `<button class="lnk mini" data-open="${esc(url)}">${esc(hostOf(url))} ↗</button>` : "–"}</td>`;
                  }
                  return `<td class="a2-al-${align}${tone}">${esc(formatCell(v, col.format))}</td>`;
                })
                .join("")}</tr>`,
          )
          .join("");
        return `<div class="a2-table-w${w}"><table class="a2-table">${comp.caption ? `<caption>${esc(comp.caption)}</caption>` : ""}<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
      }
      case "Stat": {
        const valueRaw = resolve(comp.value, st.data, scope);
        const value = typeof valueRaw === "number" ? fmtPrice(valueRaw) : typeof valueRaw === "string" ? valueRaw : "";
        const deltaRaw = resolve(comp.delta, st.data, scope);
        const delta = typeof deltaRaw === "number" && Number.isFinite(deltaRaw) ? deltaRaw : undefined;
        const dir = delta === undefined ? "" : delta >= 0 ? " up" : " down";
        const d =
          delta === undefined
            ? ""
            : `<em class="a2-stat-d${dir}">${delta >= 0 ? "▲" : "▼"} ${esc(fmtSigned(delta))}${comp.deltaFormat === "number" ? "" : "%"}</em>`;
        const caption = str(comp.caption);
        const inner = `<span class="a2-stat-l">${esc(str(comp.label))}</span><span class="a2-stat-v">${esc(value)}</span>${d}${caption ? `<span class="a2-stat-c">${esc(caption)}</span>` : ""}`;
        const symbol = str(comp.symbol);
        return symbol && ctx.chartSymbols.has(symbol.toLowerCase())
          ? `<button class="a2-stat is-jump${dir}${w}" data-ct-jump="${esc(symbol)}" title="${esc(`Show ${symbol} on the chart`)}">${inner}</button>`
          : `<div class="a2-stat${dir}${w}">${inner}</div>`;
      }
      case "Timer": {
        const t = ctx.timer(comp.id, comp.seconds);
        const done = t.remaining <= 0;
        const pct = Math.round((1 - t.remaining / comp.seconds) * 100);
        return `<div class="a2-timer${t.running ? " is-running" : ""}${done ? " is-done" : ""}${w}" data-a2-timer="${esc(comp.id)}" data-a2-secs="${comp.seconds}"><div class="a2-timer-ring a2-p${Math.min(100, Math.max(0, Math.round(pct / 5) * 5))}" aria-hidden="true"></div><div class="a2-timer-b">${comp.label ? `<span class="a2-timer-l">${esc(comp.label)}</span>` : ""}<span class="a2-timer-t" role="timer" aria-live="off">${done ? "Done" : esc(clock(t.remaining))}</span><span class="a2-timer-ctl"><button class="a2-btn a2-bv-primary" data-a2-timer-act="${t.running ? "pause" : "start"}" data-a2-timer-id="${esc(comp.id)}" data-a2-secs="${comp.seconds}">${t.running ? "Pause" : done ? "Again" : "Start"}</button><button class="a2-btn a2-bv-borderless" data-a2-timer-act="reset" data-a2-timer-id="${esc(comp.id)}" data-a2-secs="${comp.seconds}">Reset</button></span></div></div>`;
      }
      case "Switch": {
        const v = str(comp.value);
        const hit = comp.cases.find((x) => x.when === v)?.child ?? comp.fallback;
        return hit ? `<div class="a2-switch${w}">${draw(hit, scope, depth + 1)}</div>` : "";
      }
    }
  };
  return draw("root", undefined, 0);
}

/** The Chart and Feed components on a surface, for the blocks' own views to find. */
export function embeddedOf(s: CreateSurface): (A2uiOf<"Chart"> | A2uiOf<"Feed">)[] {
  return s.components.filter((comp): comp is A2uiOf<"Chart"> | A2uiOf<"Feed"> => comp.component === "Chart" || comp.component === "Feed");
}

/** Every component id the tree reaches from the root, for tests and the reader's outline. */
export function reachable(s: CreateSurface): Set<string> {
  const byId = new Map(s.components.map((comp) => [comp.id, comp]));
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const comp = byId.get(id);
    if (comp) for (const cid of childIds(comp)) walk(cid);
  };
  walk("root");
  return seen;
}
