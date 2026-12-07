// Markdown in the app: agent messages in Sessions and the companion, the
// questions, summaries and proposals in the detail pane, and the morning and
// night briefs. There is one Markdown reader for the whole back office, the
// Worker's (worker/src/models/markdown.ts): `marked` only lexes, its tokens
// are checked with Zod and read into a small tree of text, with the work
// bounded. This file reads with it and draws the tree with the shared drawer
// (worker/src/views/markdown-html.ts), every string escaped, so no HTML from
// a message, the parser or anywhere else reaches a window. Raw HTML in a
// message shows as text. Links keep only their label on screen and open only
// when the app may open them (web pages in the browser, T3 Code threads in
// T3 Code), through main's allowlist; a home-folder path in a brief is shown
// in Finder; anything else is plain text. Pure, tested.

import {
  blockWords,
  clipBlocks,
  markdownBlocks,
  type LinkCheck,
  type MarkdownLimits,
  type MdBlock,
  type MdInline,
} from "../../../worker/src/models/markdown.ts";
import { blocksHtml, escapeText, inlinesHtml, type DrawLink } from "../../../worker/src/views/markdown-html.ts";
import { linkTitle, openableLink } from "./catchup.ts";

export type { MdBlock, MdInline };

const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Closes what a reply still streaming in has left open, so half a message
 * never flashes raw Markdown: an open code fence, inline code, bold, italics
 * or strikethrough is closed, and a link whose address hasn't arrived yet
 * shows as its label. Only for the tail of a message that is still arriving.
 */
export function healPartial(src: string): string {
  const lines = src.split("\n");
  let fence: string | undefined;
  for (const l of lines) {
    const m = CODE_FENCE.exec(l);
    if (!m?.[1]) continue;
    if (!fence) fence = m[1];
    else if (m[1].startsWith(fence.slice(0, 3)) && m[1].length >= fence.length) fence = undefined;
  }
  if (fence) return `${src}\n${fence}`;
  // Work on the last paragraph only; earlier ones are complete.
  const cut = src.lastIndexOf("\n\n") + 1;
  const head = src.slice(0, cut);
  let tail = src.slice(cut);
  // A link still arriving: "[label" or "[label](addr" shows as the label.
  tail = tail.replace(/!?\[([^\]\n]*)\]\([^)\s]*$/, "$1").replace(/!?\[([^\]\n]*)$/, "$1");
  // Inline code first: markers inside it don't count.
  const ticks = (tail.match(/`/g) ?? []).length;
  if (ticks % 2) tail += "`";
  const outside = tail.replace(/`[^`]*`/g, "");
  const closers: string[] = [];
  if ((outside.match(/~~/g) ?? []).length % 2) closers.push("~~");
  const bold = (outside.match(/\*\*/g) ?? []).length;
  if (bold % 2) closers.push("**");
  // Single stars that open emphasis (not list bullets, not part of **).
  const single = (
    outside
      .replace(/\*\*/g, "")
      .replace(/^\s*\* /gm, "")
      .match(/\*/g) ?? []
  ).length;
  if (single % 2) closers.unshift("*");
  const underscores = (outside.replace(/__/g, "").match(/(^|[^\w])_|_(?=[^\w]|$)/g) ?? []).length;
  if (underscores % 2) closers.unshift("_");
  // A dangling marker with nothing after it yet ("**", "- **") is dropped, not closed.
  const trimmed = tail.replace(/(\*\*|\*|_|~~)\s*$/, (m, mk: string) => (closers.includes(mk) ? "" : m));
  if (trimmed !== tail) return head + trimmed.trimEnd();
  // A closing marker must follow a word, not a space ("**Got **" stays raw).
  return head + (closers.length ? tail.trimEnd() : tail) + closers.join("");
}

/**
 * How much of a text the app reads as Markdown: a long reply or a whole
 * brief, where the back office's pages read less because they read every
 * body on every load. Past it the rest shows as plain paragraphs; each
 * inline run keeps the reader's own bound, so the worst text stays quick.
 */
export const APP_LIMITS: MarkdownLimits = { chars: 60_000, lines: 2_000, syntax: 8_000 };

/** A path in the home folder, as a brief links to a file it made. */
export const HOME_PATH = /^(?:~\/|\/Users\/)[^\s)\]]+$/;

/** Links the app may open; nothing else keeps an address. */
const openable: LinkCheck = (url) => openableLink(url) ?? null;

export interface ReadOptions {
  /** For a proposal the owner approves: nothing in it hidden, so a link shows its address too. */
  faithful?: boolean;
  /** Collects the home-folder paths the text links to; they stay links, for main to check and show in Finder. */
  paths?: string[];
}

/** Text an agent wrote, read as Markdown into blocks. */
export function readMarkdown(src: string, options: ReadOptions = {}): MdBlock[] {
  const { paths } = options;
  const link: LinkCheck = paths
    ? (url) => {
        const open = openable(url);
        if (open) return open;
        if (!HOME_PATH.test(url)) return null;
        paths.push(url);
        return url;
      }
    : openable;
  return markdownBlocks(src, link, { limits: APP_LIMITS, faithful: options.faithful ?? false });
}

/** A file a brief links to, once main found it inside the home folder. */
export interface LinkedFile {
  /** The path as the text wrote it. */
  raw: string;
  /** The absolute path main checked. */
  target: string;
}

const homeTilde = (p: string) => p.replace(/^\/Users\/[^/]+/, "~");

/**
 * How a link is drawn in the app's windows: a button main opens through its
 * allowlist (never an anchor: navigation is blocked), or, for a home-folder
 * path, a button that shows the file in Finder when main found it. A bare
 * address reads as words ("back-office #18"), not as the address, unless
 * `whole` is set: a proposal the owner approves shows every address in full.
 */
export function drawLinks(files: readonly LinkedFile[] = [], whole = false): DrawLink {
  return (href, label) => {
    if (HOME_PATH.test(href)) {
      const f = files.find((x) => x.raw === href);
      return f
        ? `<button type="button" class="md-a file" data-reveal="${escapeText(f.target)}" title="Show in Finder: ${escapeText(homeTilde(f.target))}">${label}</button>`
        : `<span class="md-gone" title="${escapeText(href)}">${label}</span>`;
    }
    // A label that is the address itself (a bare link) reads as words instead.
    const bare = !whole && openableLink(label.replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))) === href;
    const words = bare ? escapeText(linkTitle(href)) : label;
    return `<button type="button" class="md-a" data-open="${escapeText(href)}" title="${escapeText(href)}">${words}</button>`;
  };
}

/** Blocks as safe HTML. */
export const blocksToHtml = (blocks: readonly MdBlock[], files?: readonly LinkedFile[], whole = false): string =>
  blocksHtml(blocks, drawLinks(files, whole));

/** Inline text as safe HTML. */
export const inlinesToHtml = (nodes: readonly MdInline[], files?: readonly LinkedFile[]): string => inlinesHtml(nodes, drawLinks(files));

/** A message as safe HTML. `streaming` closes what a message still arriving has left open. */
export function markdownHtml(src: string, streaming = false): string {
  return blocksToHtml(readMarkdown(streaming ? healPartial(src) : src));
}

/** A proposal's text as safe HTML, with nothing in it hidden. */
export const faithfulHtml = (src: string): string => blocksToHtml(readMarkdown(src, { faithful: true }), [], true);

/** Blocks as words on one line; a list's items are set apart. */
export function plainOf(blocks: readonly MdBlock[]): string {
  return blocks
    .map((b) => {
      if (b.kind === "list") return b.items.map((item) => plainOf(item.blocks)).join(" · ");
      if (b.kind === "quote") return plainOf(b.blocks);
      return blockWords(b);
    })
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A message as one clean line or two for a preview or a title: the Markdown
 * read as words (no `**`, no link addresses), cut at a word with an ellipsis.
 */
export function markdownPlain(src: string, max = 220): string {
  const words = plainOf(readMarkdown(src));
  if (words.length <= max) return words;
  const cut = words.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.–—-]+$/, "")}…`;
}

/** Characters that can be Markdown marks: text without any is already its own words. */
const MARKS = /[*_`#[\]<>~|\\&]|^\s*(?:[-+]|\d+[.)])\s/m;

/**
 * The words of the start of a text, for a title or a one-line summary drawn
 * as plain text: an agent's `**bold**` or `# heading` never shows its marks.
 * Only the start is read, and text with no marks in it isn't read at all.
 */
export function plainWords(src: string, chars = 2_000): string {
  const head = src.length > chars ? src.slice(0, chars) : src;
  return MARKS.test(head) ? plainOf(readMarkdown(head)) : head.replace(/\s+/g, " ").trim();
}

/**
 * The start of some text as blocks, about `max` characters of words: whole
 * blocks while they fit, then the next one cut at a word with an ellipsis.
 * It is cut on the Markdown's structure (the reader's own preview cut), so
 * bold stays bold and nothing stops mid-word, inside a link or on a raw marker.
 */
export function previewBlocks(src: string, max: number, options: ReadOptions = {}): MdBlock[] {
  const blocks = readMarkdown(src.trim(), options);
  return clipBlocks(blocks, max) ?? blocks;
}

/** The start of a message as safe HTML for a small preview. */
export const markdownPreview = (src: string, max = 180): string => blocksToHtml(previewBlocks(src, max));
