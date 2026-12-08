// The morning and night briefs, as the owner's routines publish them to the
// back office (a note brief whose body is the Markdown they also post in their
// thread). This splits that Markdown into its "## " sections and reads each
// one with the app's Markdown reader (markdown.ts, the back office's one
// reader), so everything Markdown can say shows: lists, tables, code, quotes.
// Text only, never HTML. Links are kept only when the app may open them (web
// pages and T3 threads); home-folder paths become "show in Finder" targets
// that main checks again. Pure functions, tested.
import type { BriefFile } from "./briefs.ts";
import { openableLink } from "./catchup.ts";
import { FENCE, FENCE_CLOSE } from "../../../worker/src/models/markdown.ts";
import { readBlocks, type BriefBlock } from "../../../worker/src/models/brief-blocks.ts";
import { plainOf, readMarkdown, type MdBlock, type MdInline } from "./markdown.ts";

export type Slot = "morning" | "night";

export interface Question {
  /** Stable within a brief, e.g. journal-2. */
  key: string;
  text: string;
  /** The question's own line, with its links. */
  inl: MdInline[];
  /** Which block of the section it is, and which item of that block when the block is a list. */
  at: number;
  item?: number;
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
  /** The section's text as Markdown blocks. A line that is only bold reads as a small heading. */
  blocks: MdBlock[];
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
  /** Charts and feeds the brief published as data, drawn with the app's own UI. */
  blocks: BriefBlock[];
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

const JOURNAL = /^(journal|check-?in|one question)$/i;
const PLAN_ASK = /what do you want to (get done today|plan for tomorrow)\??/i;

/** The body cut into its "## " sections, as source text; the brief's own "# " title and its byline are left out. */
function splitSections(body: string): { heading: string; text: string }[] {
  const out: { heading: string; lines: string[] }[] = [];
  let cur: { heading: string; lines: string[] } | undefined;
  let fence: string | undefined;
  for (const raw of body.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.replace(/\s+$/, "");
    // A "## " inside fenced code is not a section: fences open and close as the reader's do.
    if (fence) {
      const close = line.match(FENCE_CLOSE)?.[1];
      if (close && close[0] === fence[0] && close.length >= fence.length) fence = undefined;
    } else if (FENCE.test(line)) {
      fence = line.match(FENCE)?.[1];
    } else {
      const h2 = /^##\s+(.+)$/.exec(line);
      if (h2?.[1]) {
        cur = { heading: h2[1].replace(/\*\*/g, "").trim(), lines: [] };
        out.push(cur);
        continue;
      }
      if (/^#\s/.test(line)) continue; // the brief's own title
      // Before the first section: a byline in italics isn't a section; anything else opens an untitled one.
      if (!cur && (!line.trim() || /^\*[^*].*\*$/.test(line.trim()))) continue;
    }
    if (!cur) {
      cur = { heading: "", lines: [] };
      out.push(cur);
    }
    cur.lines.push(raw);
  }
  return out.map((s) => ({ heading: s.heading, text: s.lines.join("\n") }));
}

/** A run of inline text that is only bold, with at most a colon after it: a label on its own line. */
function labelOf(nodes: readonly MdInline[]): MdInline[] | undefined {
  const [first, ...rest] = nodes;
  if (first?.kind !== "strong") return undefined;
  if (rest.length > 1 || (rest[0] && !(rest[0].kind === "text" && rest[0].text.trim() === ":"))) return undefined;
  return first.children;
}

/**
 * A line that is only bold ("**Questions**") is a small heading in a brief,
 * as its writers mean it: such a line is lifted out of its paragraph.
 */
function liftLabels(blocks: readonly MdBlock[]): MdBlock[] {
  return blocks.flatMap((b): MdBlock[] => {
    if (b.kind !== "paragraph") return [b];
    const lines: MdInline[][] = [[]];
    for (const node of b.children) {
      if (node.kind === "break") lines.push([]);
      else lines.at(-1)?.push(node);
    }
    if (!lines.some((line) => labelOf(line))) return [b];
    const out: MdBlock[] = [];
    for (const line of lines) {
      const label = labelOf(line);
      const last = out.at(-1);
      if (label) out.push({ kind: "heading", level: "minor", children: label });
      else if (last?.kind === "paragraph") last.children.push({ kind: "break" }, ...line);
      else if (line.length) out.push({ kind: "paragraph", children: line });
    }
    return out;
  });
}

/** An item's own line: its first paragraph's text, else its words. */
const lineOf = (blocks: readonly MdBlock[]): MdInline[] => {
  const first = blocks[0];
  return first?.kind === "paragraph" || first?.kind === "heading" ? first.children : [{ kind: "text", text: plainOf(blocks) }];
};

/**
 * A journal list item as a question: its first block is the question's line
 * (a paragraph or heading as it is, anything else as its plain words) and the
 * rest sits under it, so nothing is drawn twice.
 */
export function questionParts(blocks: readonly MdBlock[]): { line: MdInline[]; under: readonly MdBlock[] } {
  const [first, ...under] = blocks;
  if (!first) return { line: [], under };
  const line: MdInline[] =
    first.kind === "paragraph" || first.kind === "heading" ? first.children : [{ kind: "text", text: plainOf([first]) }];
  return { line, under };
}

/** The questions of a journal section: the items of its lists, else its lines that ask something. */
function questionsOf(key: string, blocks: readonly MdBlock[]): Question[] {
  const asks: Omit<Question, "key">[] = [];
  blocks.forEach((b, at) => {
    if (b.kind === "list")
      b.items.forEach((it, item) => asks.push({ text: plainOf(it.blocks), inl: questionParts(it.blocks).line, at, item }));
  });
  if (!asks.length)
    blocks.forEach((b, at) => {
      if ((b.kind === "paragraph" || b.kind === "heading") && plainOf([b]).includes("?"))
        asks.push({ text: plainOf([b]), inl: b.children, at });
    });
  return asks.map((q, i) => ({ key: `${key}-${i + 1}`, ...q }));
}

/** Splits a brief's Markdown body into its "## " sections. */
export function parseSections(body: string): { sections: Section[]; paths: string[] } {
  const paths: string[] = [];
  const sections: Section[] = [];
  for (const { heading, text } of splitSections(body)) {
    const blocks = liftLabels(readMarkdown(text, { paths }));
    if (!heading && !blocks.length) continue;
    const key = heading ? slug(heading) : "intro";
    const section: Section = { key, heading, blocks, questions: JOURNAL.test(heading) ? questionsOf(key, blocks) : [] };
    const lines = blocks.flatMap((b) => (b.kind === "list" ? b.items.map((it) => plainOf(it.blocks)) : [plainOf([b])]));
    const m = lines.map((line) => PLAN_ASK.exec(line)).find(Boolean);
    if (m) section.planAsk = m[0].endsWith("?") ? m[0] : `${m[0]}?`;
    sections.push(section);
  }
  return { sections, paths: [...new Set(paths)] };
}

/** The first link in some inline text that the app may open, with its label. */
function firstLink(nodes: readonly MdInline[]): { url: string; label: string } | undefined {
  for (const n of nodes) {
    if (n.kind === "link") {
      const url = openableLink(n.href);
      if (url) return { url, label: plainOf([{ kind: "paragraph", children: n.children }]) };
    }
    if (n.kind === "strong" || n.kind === "em" || n.kind === "del") {
      const inner = firstLink(n.children);
      if (inner) return inner;
    }
  }
  return undefined;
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
    if (b.kind !== "list" || !b.ordered) continue;
    b.items.forEach((item, i) => {
      const n = b.start + i;
      const link = firstLink(lineOf(item.blocks));
      out.push({ n, key: `r${n}`, title: link?.label || plainOf(item.blocks).slice(0, 120), ...(link ? { url: link.url } : {}) });
    });
  }
  return out;
}

export interface PublishedBrief {
  id: string;
  runId: string;
  title: string;
  body: string;
  items: readonly unknown[];
  blocks?: readonly unknown[];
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
    if (!slot || (!b.body.trim() && !b.blocks?.length)) continue;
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
      blocks: readBlocks(b.blocks ?? []),
      paths,
    });
  }
  return out;
}

/** About how long the brief takes to read, at 230 words a minute. */
export function readingMinutes(d: Digest): number {
  const words = d.sections
    .flatMap((s) => [s.heading, plainOf(s.blocks)])
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, Math.round(words / 230));
}
