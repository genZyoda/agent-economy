// Markdown an agent wrote (a brief's body, a proposal, a run's summary, a chat
// reply), as a small tree of text. It is the one Markdown reader: the approval
// page draws the tree with React elements, the server-rendered pages and the
// desktop app with escaped strings (views/markdown-html.ts). `marked` only
// lexes; its tokens are checked with Zod and turned into this tree, so nothing
// from the text, the parser or anywhere else reaches a page as HTML. Raw HTML
// in the text stays text. Links keep only their label, and carry an address
// only when the caller's check accepts it; bare web addresses become links the
// same way. Text the owner is asked to approve is read `faithful`: nothing in
// it is hidden, so a link shows its address too. Pure, tested.
import { Lexer } from "marked";
import { z } from "zod";

import { MdBlockSchema, MdInlineSchema, type MdBlock, type MdInline, type MdItem } from "./markdown-blocks.ts";

export { MdBlockSchema, MdInlineSchema, type MdBlock, type MdInline, type MdItem };

// ---------------------------------------------------------------------------
// marked's tokens: only the parts used here, checked with Zod one level at a
// time as the tree is walked, so a deeply nested text can't overflow the
// stack. Anything else is a token with its text at most.

const Children = z.array(z.unknown());
const TokenSchema = z.object({
  type: z.string(),
  raw: z.string().optional(),
  text: z.string().optional(),
  href: z.string().optional(),
  title: z.string().nullable().optional(),
  lang: z.string().optional(),
  depth: z.number().optional(),
  ordered: z.boolean().optional(),
  start: z.union([z.number(), z.literal("")]).optional(),
  tokens: Children.optional(),
  items: z.array(z.object({ task: z.boolean(), checked: z.boolean().optional(), tokens: Children })).optional(),
  header: z.array(z.object({ tokens: Children })).optional(),
  rows: z.array(z.array(z.object({ tokens: Children }))).optional(),
});
type Token = z.infer<typeof TokenSchema>;

/** The tokens of one level, each checked; anything that isn't a token is left out. */
const tokensOf = (list: readonly unknown[] | undefined): Token[] =>
  (list ?? []).flatMap((t) => {
    const parsed = TokenSchema.safeParse(t);
    return parsed.success ? [parsed.data] : [];
  });

/**
 * How deep quotes, lists and inline emphasis may nest before the rest is
 * shown as plain text: deeper than anyone writes, shallow enough that no
 * text can exhaust the stack here or on the page.
 */
export const MAX_DEPTH = 8;

/** marked keeps a few entities as written; show them as the characters they stand for. */
const ENTITY: Readonly<Record<string, string>> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
const decode = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTITY[e] ?? e);

/** Whether a link's address may be opened from the page: the address to use, or null to show only its label. */
export type LinkCheck = (url: string) => string | null;

/** How much of a text is read as Markdown before the rest shows as plain paragraphs. */
export interface MarkdownLimits {
  chars: number;
  lines: number;
  /** The most inline syntax characters read across the whole text. */
  syntax: number;
}

export interface MarkdownOptions {
  limits?: MarkdownLimits;
  /**
   * For text the owner approves (a proposed memory, a department's prompt):
   * only formatting marks go. A link shows its address (and title) after its
   * label, an image shows as its words and address, and a link definition
   * stays as written, so nothing an agent would read is out of sight.
   */
  faithful?: boolean;
}

/** What the walk carries down: the link check and whether nothing may be hidden. */
interface Reading {
  link: LinkCheck;
  faithful: boolean;
}

/** Adjacent plain text joined, so the tree stays small. */
function joinText(nodes: readonly MdInline[]): MdInline[] {
  const out: MdInline[] = [];
  for (const node of nodes) {
    const last = out.at(-1);
    if (node.kind === "text" && last?.kind === "text") out[out.length - 1] = { kind: "text", text: last.text + node.text };
    else if (node.kind !== "text" || node.text) out.push(node);
  }
  return out;
}

/** A token's own words, for one nested past MAX_DEPTH. */
const flat = (t: Token) => decode(t.text ?? t.raw ?? "");

function inlines(tokens: readonly unknown[] | undefined, r: Reading, depth: number): MdInline[] {
  return joinText(tokensOf(tokens).flatMap((t) => inline(t, r, depth)));
}

/** Whether a link or image was written with its address beside it, `[label](address)`. */
const written = (t: Token) => (t.raw ?? "").includes("](");
/** Whether it names a definition elsewhere instead, `[label][ref]` or `[label]`. */
const referenced = (t: Token) => /^!?\[/.test(t.raw ?? "") && !written(t);

/** A link's address as faithful text shows it after the label: `(address "title")`. */
const addressWords = (t: Token) => ` (${t.href ?? ""}${t.title ? ` "${t.title}"` : ""})`;

function inline(t: Token, r: Reading, depth: number): MdInline[] {
  if (depth > MAX_DEPTH) return [{ kind: "text", text: r.faithful ? (t.raw ?? flat(t)) : flat(t) }];
  switch (t.type) {
    case "strong":
    case "em":
    case "del":
      return [{ kind: t.type, children: inlines(t.tokens, r, depth + 1) }];
    case "codespan":
      return [{ kind: "code", text: decode(t.text ?? "") }];
    case "br":
      return [{ kind: "break" }];
    case "link": {
      // A reference-style link ("[label][ref]") points at a definition shown on its own: it stays as written.
      if (r.faithful && referenced(t)) return [{ kind: "text", text: t.raw ?? "" }];
      const children = t.tokens?.length ? inlines(t.tokens, r, depth + 1) : [{ kind: "text" as const, text: decode(t.text ?? "") }];
      const href = r.link(t.href ?? "");
      const shown: MdInline[] = href ? [{ kind: "link", href, children }] : children;
      // A bare address already shows itself; a written link ("[label](address)") also shows where it goes.
      return r.faithful && written(t) ? [...shown, { kind: "text", text: addressWords(t) }] : shown;
    }
    case "image":
      if (r.faithful && referenced(t)) return [{ kind: "text", text: t.raw ?? "" }];
      // No image loads: its alt text stands in, with its address when nothing may be hidden.
      return [{ kind: "text", text: decode(t.text ?? "") + (r.faithful ? addressWords(t) : "") }];
    case "text":
      return t.tokens?.length ? inlines(t.tokens, r, depth) : [{ kind: "text", text: decode(t.text ?? "") }];
    default:
      // Escapes, raw HTML and anything new: their text, as text.
      return [{ kind: "text", text: decode(t.text ?? "") }];
  }
}

const plainParagraph = (text: string): MdBlock[] =>
  text.trim() ? [{ kind: "paragraph", children: [{ kind: "text", text: text.trim() }] }] : [];

function blocks(tokens: readonly unknown[] | undefined, r: Reading, depth: number): MdBlock[] {
  return tokensOf(tokens).flatMap((t) => block(t, r, depth));
}

/** A block's own source, without the blank lines after it. */
const asWritten = (t: Token) => (t.raw ?? t.text ?? "").replace(/\s+$/, "");

/** How many cells a table row was written with: a pipe splits them unless an odd number of backslashes escapes it. */
function cellsWritten(line: string): number {
  const row = line.trim();
  let cells = 1;
  let escaped = false;
  let last = -1;
  for (let i = 0; i < row.length; i++) {
    const char = row[i];
    if (char === "|" && !escaped) {
      // The pipe that opens the row starts no cell.
      if (i > 0) cells++;
      last = i;
    }
    escaped = char === "\\" && !escaped;
  }
  // Nor does the one that closes it.
  return last === row.length - 1 && row.length > 1 ? cells - 1 : cells;
}

/** Whether a table row was written with more cells than the header has. */
function spillsOver(t: Token): boolean {
  const columns = t.header?.length ?? 0;
  return (t.raw ?? "")
    .split("\n")
    .slice(2)
    .some((line) => cellsWritten(line) > columns);
}

function block(t: Token, r: Reading, depth: number): MdBlock[] {
  if (depth > MAX_DEPTH) return plainParagraph(r.faithful ? (t.raw ?? flat(t)) : flat(t));
  switch (t.type) {
    case "space":
      return [];
    case "def":
      // A link definition draws nothing; where nothing may be hidden it stays as written.
      return r.faithful ? plainParagraph(t.raw ?? "") : [];
    case "heading":
      return [{ kind: "heading", level: (t.depth ?? 1) <= 2 ? "major" : "minor", children: inlines(t.tokens, r, 0) }];
    case "paragraph":
    case "text": {
      const children = t.tokens?.length ? inlines(t.tokens, r, 0) : [{ kind: "text" as const, text: decode(t.text ?? "") }];
      return children.length ? [{ kind: "paragraph", children }] : [];
    }
    case "list":
      return [
        {
          kind: "list",
          ordered: t.ordered ?? false,
          start: typeof t.start === "number" ? t.start : 1,
          items: (t.items ?? []).map((item) => ({
            checked: item.task ? (item.checked ?? false) : null,
            blocks: blocks(item.tokens, r, depth + 1),
          })),
        },
      ];
    case "code":
      // A fence may carry words after its marks ("```python and more"); where nothing may be hidden the block stays as written.
      return [{ kind: "code", text: r.faithful && t.lang?.trim() ? asWritten(t) : (t.text ?? "") }];
    case "blockquote":
      return [{ kind: "quote", blocks: blocks(t.tokens, r, depth + 1) }];
    case "hr":
      return [{ kind: "rule" }];
    case "table":
      // marked drops a row's cells past the header's; where nothing may be hidden such a table stays as written.
      if (r.faithful && spillsOver(t)) return [{ kind: "code", text: asWritten(t) }];
      return [
        {
          kind: "table",
          header: (t.header ?? []).map((cell) => inlines(cell.tokens, r, 0)),
          rows: (t.rows ?? []).map((row) => row.map((cell) => inlines(cell.tokens, r, 0))),
        },
      ];
    default:
      // Raw HTML blocks and anything new: their text, as text.
      return plainParagraph(decode(t.text ?? ""));
  }
}

/**
 * Markdown as blocks the page draws as text. `link` decides which addresses
 * may be opened.
 *
 * marked has paths whose time grows faster than the text (emphasis, nested
 * brackets, lazy list lines, URL endings), and a body is read on every load
 * of the front page, so the work is bounded, not the inputs guessed at: only
 * the first LEX_CHARS characters or LEX_LINES lines are read as Markdown (the
 * rest shows as plain paragraphs), and an inline run that is too long or too
 * thick with syntax keeps its text as written. If marked throws anyway, the
 * body is plain paragraphs rather than a failed page.
 */
export function markdownBlocks(src: string, link: LinkCheck, options: MarkdownOptions = {}): MdBlock[] {
  const limits = options.limits ?? PAGE_LIMITS;
  const text = src.replace(/\r\n?/g, "\n");
  const { head, rest } = splitHead(text, limits);
  const tail = plainParagraphs(rest);
  if (tangled(head)) return plainParagraphs(text);
  const faithful = options.faithful ?? false;
  try {
    const read = blocks(lex(head, limits.syntax), { link, faithful }, 0);
    // Where nothing may be hidden, that is checked, not assumed: a word the reading lost shows the text as written.
    if (faithful && !keepsWords(head, read)) return plainParagraphs(text);
    return [...read, ...tail];
  } catch {
    return plainParagraphs(text);
  }
}

/** A list's marks at the start of a line (bullets, numbers, a task box): syntax, not words. */
const LIST_MARKS = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$))+(?:\[[ xX]\][ \t]+)?/gm;
/** A character written by its number ("&#8212;"), which is shown as the character. */
const NUMBERED_CHAR = /&#(?:\d{1,7}|x[0-9a-f]{1,6});/gi;

/** Each word (a run of letters or digits) and how often it occurs. */
function wordCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [word] of text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) counts.set(word, (counts.get(word) ?? 0) + 1);
  return counts;
}

/**
 * Whether every word written in a text is in what was read from it, as often
 * as it was written. The reader is meant to drop only marks; this is the
 * check that it did, whatever the lexer does with a text nobody thought of.
 */
function keepsWords(src: string, read: readonly MdBlock[]): boolean {
  // Each piece of text is counted on its own, as the source's marks set it apart: "`id`s" is "id" and "s".
  const shown = wordCounts(read.map((b) => blockWords(b, " ")).join(" "));
  const source = decode(src.replace(LIST_MARKS, "").replace(NUMBERED_CHAR, " "));
  for (const [word, count] of wordCounts(source)) if ((shown.get(word) ?? 0) < count) return false;
  return true;
}

/** A text's words on one line, with no Markdown marks and no link addresses: for a title or a one-line summary. */
export const markdownWords = (src: string, options: MarkdownOptions = {}): string =>
  markdownPlain(markdownBlocks(src, () => null, options));

const plainParagraphs = (src: string) => src.split(/\n[ \t]*\n/).flatMap(plainParagraph);

/** How much of a body is read as Markdown: more than a brief needs, little enough that the worst text stays quick. */
export const LEX_CHARS = 12_000;
export const LEX_LINES = 400;

/** A fence opening, as CommonMark (and marked) reads it: a backtick fence's info string has no backtick. */
export const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
/** A fence closing: one fence character only, then nothing but spaces. */
export const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/**
 * The start of a body that is read as Markdown, and the rest. It is cut at
 * the start of a line, never inside a fenced or indented code block:
 * preferably after a blank line in the second half of the limit, otherwise at
 * the last line that may start a block.
 */
function splitHead(text: string, limits: MarkdownLimits): { head: string; rest: string } {
  const { chars: LEX_CHARS, lines: LEX_LINES } = limits;
  if (text.length <= LEX_CHARS && text.split("\n").length <= LEX_LINES) return { head: text, rest: "" };
  let fence: string | null = null;
  let blankBefore = false;
  let para = 0;
  let line = 0;
  let at = 0;
  for (let n = 0; at < text.length && n < LEX_LINES; n++) {
    const next = text.indexOf("\n", at);
    const end = next === -1 ? text.length : next + 1;
    if (end > LEX_CHARS) break;
    const row = text.slice(at, end).replace(/\n$/, "");
    const blank = /^[ \t]*$/.test(row);
    // A block may start here: outside a fence, and not an indented code line.
    if (fence === null && at > 0 && !blank && !/^(?: {4}|\t)/.test(row)) {
      line = at;
      if (blankBefore) para = at;
    }
    if (fence === null) fence = FENCE.exec(row)?.[1] ?? null;
    else {
      const close = FENCE_CLOSE.exec(row)?.[1];
      if (close && close[0] === fence[0] && close.length >= fence.length) fence = null;
    }
    blankBefore = blank;
    at = end;
  }
  // Where the walk stopped (the next line would pass the limit) is itself a cut, unless it is inside code.
  // The same rule as above: the next line must be one that may start a block (not blank, not indented
  // code), as only such a line ends an indented code block.
  const nextBreak = text.indexOf("\n", at);
  const nextRow = text.slice(at, nextBreak === -1 ? text.length : nextBreak);
  if (fence === null && at > 0 && at < text.length && !/^[ \t]*$/.test(nextRow) && !/^(?: {4}|\t)/.test(nextRow)) {
    line = at;
    if (blankBefore) para = at;
  }
  // No line to cut at (code from the first line on, or one huge line): the whole body is plain text.
  const limit = Math.min(at, LEX_CHARS);
  const cut = para > limit / 2 ? para : line;
  return { head: text.slice(0, cut), rest: text.slice(cut) };
}

/** Container markers (quote, bullet, number) opening a line, deeper than MAX_DEPTH allows with room to spare. */
const DEEP_LINE = new RegExp(`^(?:[ \\t]*(?:>|(?:[-*+]|\\d{1,9}[.)])(?=[ \\t]))){${2 * MAX_DEPTH + 1}}`, "m");
/** A list item indented far past MAX_DEPTH levels. */
const DEEP_INDENT = /^[ \t]{64,}(?:[-*+]|\d{1,9}[.)])[ \t]/m;

/** The longest inline run (a paragraph, heading, list item or table cell) read as Markdown. */
export const MAX_RUN = 2000;
/**
 * The most inline syntax characters (emphasis, brackets, parentheses, angle
 * brackets, backticks) one run may hold; marked matches them against each
 * other across the run, so its time grows with their count times its length.
 */
export const MAX_SYNTAX = 150;
/** The most inline syntax characters read across a whole body, so many runs can't add up to the same cost. */
export const MAX_TOTAL_SYNTAX = 1500;
/** The most lines that are only `-` or `=` (setext underlines, which marked re-reads). */
export const MAX_UNDERLINES = 200;

/** The limits a page of the back office reads with: every body on it is read on every load. */
export const PAGE_LIMITS: MarkdownLimits = { chars: LEX_CHARS, lines: LEX_LINES, syntax: MAX_TOTAL_SYNTAX };

const syntaxCount = (text: string) => {
  let n = 0;
  for (const c of text) if ("*_~[]()<>`".includes(c)) n++;
  return n;
};

/**
 * marked's own two steps (blocks, then each inline run), with a budget on the
 * inline step: a run that is too long, too thick with syntax, or past what the
 * body has left keeps its text as written instead of being matched. Code
 * blocks have no inline run, so they never count.
 */
function lex(src: string, syntax: number): unknown[] {
  const lexer = new Lexer({ gfm: true, breaks: true });
  lexer.blockTokens(src, lexer.tokens);
  let left = syntax;
  for (const run of lexer.inlineQueue) {
    const syntax = syntaxCount(run.src);
    if (run.src.length > MAX_RUN || syntax > MAX_SYNTAX || syntax > left) {
      run.tokens.push({ type: "text", raw: run.src, text: run.src });
      continue;
    }
    left -= syntax;
    lexer.state.inRawBlock = false;
    lexer.inlineTokens(run.src, run.tokens);
  }
  lexer.inlineQueue = [];
  return lexer.tokens;
}

/**
 * Block structure that would recurse past any sense or make marked re-read
 * lines: containers nested far past MAX_DEPTH, or hundreds of underline rows.
 * The body is plain text instead. Linear; expects `\n` line ends.
 */
export function tangled(src: string): boolean {
  if (DEEP_LINE.test(src) || DEEP_INDENT.test(src)) return true;
  let underlines = 0;
  for (const line of src.split("\n")) if (/^[ \t]*(?:-+|=+)[ \t]*$/.test(line) && ++underlines > MAX_UNDERLINES) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Plain words and short previews.

/** Inline nodes' words; `gap` goes between nodes, for telling `code`s apart from one word. */
const inlineWords = (nodes: readonly MdInline[], gap = ""): string =>
  nodes
    .map((n) => {
      switch (n.kind) {
        case "text":
        case "code":
          return n.text;
        case "break":
          return " ";
        default:
          return inlineWords(n.children, gap);
      }
    })
    .join(gap);

/** How many characters of words a block shows: what a preview's budget counts. */
export function blockWords(b: MdBlock, gap = ""): string {
  switch (b.kind) {
    case "heading":
    case "paragraph":
      return inlineWords(b.children, gap);
    case "list":
      return b.items.map((item) => item.blocks.map((x) => blockWords(x, gap)).join(" ")).join(" ");
    case "code":
      return b.text;
    case "quote":
      return b.blocks.map((x) => blockWords(x, gap)).join(" ");
    case "rule":
      return "";
    case "table":
      return [b.header, ...b.rows].map((row) => row.map((cell) => inlineWords(cell, gap)).join(" ")).join(" ");
    default: {
      const _exhaustive: never = b;
      return _exhaustive;
    }
  }
}

/** The words of some blocks on one line. */
export const markdownPlain = (blocks: readonly MdBlock[]) =>
  blocks
    .map((b) => blockWords(b))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

/** Inline text cut to `room` characters of words, at a word, never inside a link or code: what fits, and whether it was cut. */
function clipInlines(nodes: readonly MdInline[], room: number): { nodes: MdInline[]; used: number; cut: boolean } {
  const out: MdInline[] = [];
  let used = 0;
  for (const node of nodes) {
    const left = room - used;
    const size = inlineWords([node]).length;
    if (size <= left) {
      out.push(node);
      used += size;
      continue;
    }
    if (node.kind === "text") {
      const head = node.text.slice(0, left + 1);
      const at = head.search(/\s\S*$/);
      // A first word longer than the room (a long address, say) is cut inside rather than dropped.
      const word = at > 0 ? head.slice(0, at) : out.length === 0 ? node.text.slice(0, left) : "";
      const kept = word.replace(/[\s,;:.–—-]+$/, "");
      if (kept) out.push({ kind: "text", text: kept });
    } else if (node.kind === "strong" || node.kind === "em" || node.kind === "del") {
      const inner = clipInlines(node.children, left);
      if (inner.nodes.length) out.push({ kind: node.kind, children: inner.nodes });
    }
    // A link, code or break that doesn't fit is left out whole.
    return { nodes: out, used: room, cut: true };
  }
  return { nodes: out, used, cut: false };
}

const ELLIPSIS: MdInline = { kind: "text", text: "…" };

/** Inline text without the stop or comma it ended on, so an ellipsis after it doesn't read ".…". */
function trimEnd(nodes: readonly MdInline[]): MdInline[] {
  const last = nodes.at(-1);
  const head = nodes.slice(0, -1);
  if (last?.kind === "text") {
    const text = last.text.replace(/[\s,;:.–—-]+$/, "");
    return text ? [...head, { kind: "text", text }] : trimEnd(head);
  }
  if (last?.kind === "strong" || last?.kind === "em" || last?.kind === "del") {
    const children = trimEnd(last.children);
    return children.length ? [...head, { kind: last.kind, children }] : head;
  }
  return [...nodes];
}

/**
 * The start of some blocks, about `budget` characters of words: whole blocks
 * while they fit, then the next paragraph, heading or list cut at a word and
 * ended with an ellipsis. It is cut on the Markdown's structure, so it never
 * stops inside a link, code or a `**`. Null when everything fits.
 */
export function clipBlocks(blocks: readonly MdBlock[], budget: number): MdBlock[] | null {
  if (markdownPlain(blocks).length <= budget) return null;
  const out: MdBlock[] = [];
  let used = 0;
  for (const b of blocks) {
    const size = wordCount(blockWords(b));
    if (used + size <= budget) {
      out.push(b);
      used += size + 1;
      continue;
    }
    const clipped = clipBlock(b, budget - used);
    if (clipped) out.push(clipped);
    // Nothing fit, not even the start of the first block (a long table, say): its words, cut at a word.
    if (!out.length)
      return [{ kind: "paragraph", children: [...clipInlines([{ kind: "text", text: markdownPlain(blocks) }], budget).nodes, ELLIPSIS] }];
    return endBlocks(out);
  }
  return out;
}

const wordCount = (words: string) => words.replace(/\s+/g, " ").trim().length;

/** A block cut to `room` characters of words (its end is marked by the caller), or null when nothing of it fits. */
function clipBlock(b: MdBlock, room: number): MdBlock | null {
  if (room < 24) return null;
  switch (b.kind) {
    case "heading":
    case "paragraph": {
      const { nodes } = clipInlines(b.children, room);
      const kept = trimEnd(nodes);
      return kept.length ? { ...b, children: [...kept, ELLIPSIS] } : null;
    }
    case "quote": {
      const inner = clipBlocks(b.blocks, room) ?? b.blocks;
      return inner.length ? { ...b, blocks: inner } : null;
    }
    case "code": {
      // Whole lines while they fit.
      const lines: string[] = [];
      let used = 0;
      for (const line of b.text.split("\n")) {
        if (used + line.length > room) break;
        lines.push(line);
        used += line.length + 1;
      }
      return lines.length ? { kind: "code", text: lines.join("\n") } : null;
    }
    case "list": {
      const items: MdItem[] = [];
      let used = 0;
      for (const item of b.items) {
        const size = wordCount(item.blocks.map((x) => blockWords(x)).join(" "));
        if (used + size <= room) {
          items.push(item);
          used += size + 1;
          continue;
        }
        const first = item.blocks[0];
        const cut = first ? clipBlock(first, room - used) : null;
        if (cut) items.push({ checked: item.checked, blocks: [cut] });
        break;
      }
      return items.length ? { ...b, items } : null;
    }
    case "rule":
    case "table":
      return null;
    default: {
      const _exhaustive: never = b;
      return _exhaustive;
    }
  }
}

/**
 * Blocks ending with an ellipsis, unless they already do: on the last
 * paragraph or heading, inside the last quote or list item, or on a line of
 * its own after code, a rule or a table.
 */
function endBlocks(blocks: readonly MdBlock[]): MdBlock[] {
  const last = blocks.at(-1);
  const head = blocks.slice(0, -1);
  if (!last) return [{ kind: "paragraph", children: [ELLIPSIS] }];
  if (blockWords(last).trimEnd().endsWith("…")) return [...blocks];
  switch (last.kind) {
    case "paragraph":
    case "heading":
      return [...head, { ...last, children: [...trimEnd(last.children), ELLIPSIS] }];
    case "quote":
      return [...head, { ...last, blocks: endBlocks(last.blocks) }];
    case "list": {
      const item = last.items.at(-1);
      if (!item) return [...blocks, { kind: "paragraph", children: [ELLIPSIS] }];
      return [...head, { ...last, items: [...last.items.slice(0, -1), { ...item, blocks: endBlocks(item.blocks) }] }];
    }
    default:
      return [...blocks, { kind: "paragraph", children: [ELLIPSIS] }];
  }
}
