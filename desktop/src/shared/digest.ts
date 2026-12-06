// The morning and night briefs, as the owner's routines publish them to the
// back office (a note brief whose body is the Markdown they also post in their
// thread). This turns that Markdown into sections the window can draw: text,
// lists and links only, never HTML. Links are kept only when the app may open
// them (web pages and T3 threads); home-folder paths become "show in Finder"
// targets that main checks again. Pure functions, tested.
import type { BriefFile } from "./briefs.ts";
import { linkTitle, openableLink } from "./catchup.ts";

export type Slot = "morning" | "night";

export type Inline =
  | { t: "text"; s: string; b?: boolean; i?: boolean; code?: boolean }
  | { t: "link"; label: string; url: string }
  | { t: "path"; label: string; path: string };

export type Block =
  { type: "p"; inl: Inline[] } | { type: "sub"; inl: Inline[] } | { type: "li"; inl: Inline[]; depth: number; n?: number };

export interface Question {
  /** Stable within a brief, e.g. journal-2. */
  key: string;
  text: string;
  /** The question with its links, and which block of the section it is. */
  inl: Inline[];
  at: number;
}

export interface ReadingItem {
  n: number;
  key: string;
  title: string;
  url?: string;
  topic?: string;
}

export interface Section {
  key: string;
  heading: string;
  blocks: Block[];
  /** Journal or check-in questions the owner can answer in the app. */
  questions: Question[];
  /** "What do you want to get done today?" or "…plan for tomorrow?", when the section asks it. */
  planAsk?: string;
}

export interface Digest {
  id: string;
  runId: string;
  slot: Slot;
  title: string;
  /** The owner's calendar day the brief is for (YYYY-MM-DD, local). */
  day: string;
  createdAt: string;
  threadUrl?: string;
  sections: Section[];
  reading: ReadingItem[];
  /** Home-folder paths the brief mentions, before main checks them. */
  paths: string[];
  /** Those paths that exist inside the home folder, to show in Finder. */
  files?: BriefFile[];
}

/** Which brief a published note is: by its run's job, else by its title. */
export function slotOf(job: string, title: string): Slot | undefined {
  if (/morning-brief/.test(job) || /^morning brief\b/i.test(title)) return "morning";
  if (/night-brief/.test(job) || /^(night brief|evening check-in)\b/i.test(title)) return "night";
  return undefined;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "section";

const PATH = /^(?:~\/|\/Users\/)[^\s)\]]+$/;
const INLINE = /`([^`\n]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|(https?:\/\/[^\s)<>\]]+)/g;

/** Inline Markdown: code, links, bold, italics and bare web addresses. Anything else is text. */
export function inlines(text: string, paths?: string[]): Inline[] {
  const out: Inline[] = [];
  const push = (s: string, b?: boolean, i?: boolean) => {
    if (!s) return;
    const last = out[out.length - 1];
    if (last?.t === "text" && !last.b && !last.i && !last.code && !b && !i) last.s += s;
    else out.push({ t: "text", s, ...(b ? { b } : {}), ...(i ? { i } : {}) });
  };
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    push(text.slice(at, m.index));
    at = (m.index ?? 0) + m[0].length;
    const [, code, label, target, bold, em, bare] = m;
    if (code !== undefined) out.push({ t: "text", s: code, code: true });
    else if (label !== undefined && target !== undefined) {
      const url = openableLink(target);
      if (url) out.push({ t: "link", label, url });
      else if (PATH.test(target)) {
        out.push({ t: "path", label, path: target });
        paths?.push(target);
      } else push(label);
    } else if (bold !== undefined || em !== undefined) {
      // Emphasis can wrap a link, as in **[Title](url)**: parse inside it too.
      for (const part of inlines(bold ?? em ?? "", paths)) {
        if (part.t !== "text") out.push(part);
        else push(part.s, bold !== undefined || part.b, em !== undefined || part.i);
      }
    } else if (bare !== undefined) {
      const trimmed = bare.replace(/[.,;:]+$/, "");
      const url = openableLink(trimmed);
      if (url) {
        out.push({ t: "link", label: linkTitle(url), url });
        push(bare.slice(trimmed.length));
      } else push(bare);
    }
  }
  push(text.slice(at));
  return out;
}

export const plainText = (inl: readonly Inline[]) => inl.map((x) => (x.t === "text" ? x.s : x.label)).join("");

const JOURNAL = /^(journal|check-?in|one question)$/i;
const PLAN_ASK = /what do you want to (get done today|plan for tomorrow)\??/i;

/** Splits a brief's Markdown body into its "## " sections. */
export function parseSections(body: string): { sections: Section[]; paths: string[] } {
  const sections: Section[] = [];
  const paths: string[] = [];
  let cur: Section | undefined;
  let para: string[] = [];
  const flush = () => {
    if (cur && para.length) cur.blocks.push({ type: "p", inl: inlines(para.join(" "), paths) });
    para = [];
  };
  for (const raw of body.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.replace(/\s+$/, "");
    const h2 = /^##\s+(.+)$/.exec(line);
    if (h2?.[1]) {
      flush();
      const heading = h2[1].replace(/\*\*/g, "").trim();
      cur = { key: slug(heading), heading, blocks: [], questions: [] };
      sections.push(cur);
      continue;
    }
    if (/^#\s/.test(line)) continue; // the brief's own title
    if (!cur) {
      if (line.trim() && !/^\*[^*].*\*$/.test(line.trim())) {
        cur = { key: "intro", heading: "", blocks: [], questions: [] };
        sections.push(cur);
      } else continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const li = /^(\s*)(?:([-*•])|(\d+)[.)])\s+(.*)$/.exec(line);
    const sub = /^(?:###\s+(.+)|\*\*([^*]+)\*\*:?)$/.exec(line.trim());
    if (li) {
      flush();
      const depth = Math.min(3, Math.floor((li[1] ?? "").replace(/\t/g, "  ").length / 2));
      const n = li[3] ? Number(li[3]) : undefined;
      cur.blocks.push({ type: "li", inl: inlines(li[4] ?? "", paths), depth, ...(n !== undefined ? { n } : {}) });
    } else if (sub) {
      flush();
      cur.blocks.push({ type: "sub", inl: inlines((sub[1] ?? sub[2] ?? "").trim(), paths) });
    } else para.push(line.trim());
  }
  flush();
  for (const s of sections) {
    if (JOURNAL.test(s.heading)) {
      const indexed = s.blocks.map((b, at) => ({ b, at }));
      const numbered = indexed.filter(({ b }) => b.type === "li" && b.depth === 0);
      const asks = numbered.length ? numbered : indexed.filter(({ b }) => plainText(b.inl).includes("?"));
      s.questions = asks.map(({ b, at }, i) => ({ key: `${s.key}-${i + 1}`, text: plainText(b.inl), inl: b.inl, at }));
    }
    const ask = s.blocks.map((b) => plainText(b.inl)).find((t) => PLAN_ASK.test(t));
    const m = ask ? PLAN_ASK.exec(ask) : null;
    if (m) s.planAsk = m[0].endsWith("?") ? m[0] : `${m[0]}?`;
  }
  return { sections, paths };
}

/** The reading items a brief offers for more or less: its published items, else its numbered Reading list. */
export function readingOf(
  sections: readonly Section[],
  items: readonly { key?: unknown; title?: unknown; url?: unknown; topic?: unknown }[],
): ReadingItem[] {
  const out: ReadingItem[] = [];
  items.forEach((it, i) => {
    if (typeof it.key !== "string" || typeof it.title !== "string") return;
    const n = Number(/^r(\d+)$/.exec(it.key)?.[1] ?? i + 1);
    const url = typeof it.url === "string" ? openableLink(it.url) : undefined;
    out.push({ n, key: it.key, title: it.title, ...(url ? { url } : {}), ...(typeof it.topic === "string" ? { topic: it.topic } : {}) });
  });
  if (out.length) return out;
  const reading = sections.find((s) => /^reading$/i.test(s.heading));
  for (const b of reading?.blocks ?? []) {
    if (b.type !== "li" || b.depth !== 0 || b.n === undefined) continue;
    const link = b.inl.find((x): x is Extract<Inline, { t: "link" }> => x.t === "link");
    out.push({ n: b.n, key: `r${b.n}`, title: link?.label ?? plainText(b.inl).slice(0, 120), ...(link ? { url: link.url } : {}) });
  }
  return out;
}

export interface PublishedBrief {
  id: string;
  runId: string;
  title: string;
  body: string;
  items: readonly unknown[];
  createdAt: string;
}

const localDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const itemShape = (x: unknown): { key?: unknown; title?: unknown; url?: unknown; topic?: unknown } =>
  typeof x === "object" && x !== null ? Object.fromEntries(Object.entries(x)) : {};

/** The morning and night briefs among everything published, newest first, at most one per slot and day. */
export function digestsFrom(briefs: readonly PublishedBrief[], runs: ReadonlyMap<string, { job: string; threadUrl?: string }>): Digest[] {
  const out: Digest[] = [];
  const seen = new Set<string>();
  for (const b of [...briefs].sort((x, y) => y.createdAt.localeCompare(x.createdAt))) {
    const run = runs.get(b.runId);
    const slot = slotOf(run?.job ?? "", b.title);
    if (!slot || !b.body.trim()) continue;
    const day = localDay(b.createdAt);
    if (seen.has(`${slot}:${day}`)) continue;
    seen.add(`${slot}:${day}`);
    const { sections, paths } = parseSections(b.body);
    out.push({
      id: b.id,
      runId: b.runId,
      slot,
      title: b.title,
      day,
      createdAt: b.createdAt,
      ...(run?.threadUrl ? { threadUrl: run.threadUrl } : {}),
      sections,
      reading: readingOf(sections, b.items.map(itemShape)),
      paths,
    });
  }
  return out;
}

/** About how long the brief takes to read, at 230 words a minute. */
export function readingMinutes(d: Digest): number {
  const words = d.sections
    .flatMap((s) => [s.heading, ...s.blocks.map((b) => plainText(b.inl))])
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, Math.round(words / 230));
}
