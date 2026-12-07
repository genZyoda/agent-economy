// Agent messages as Markdown, for the Sessions chat and the floating
// companion. `marked` (maintained, no dependencies) only parses: its tokens
// are drawn here, every string escaped, so no HTML from a message, the parser
// or anywhere else reaches the page. Raw HTML in a message shows as text.
// Links keep only their label on screen and open only when the app may open
// them (web pages in the browser, T3 Code threads in T3 Code); anything else
// is plain text. Pure, tested.

import { Lexer } from "marked";
import { z } from "zod";
import { openableLink } from "./catchup.ts";

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c] ?? c);
/** marked keeps a few entities as written; show them as the characters they stand for. */
const ENTITY: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
const decode = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTITY[e] ?? e);
const text = (s: string) => esc(decode(s));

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

/** The parts of marked's tokens this draws, checked with Zod: anything else is a node with text at most. */
interface MdNode {
  type: string;
  text?: string;
  href?: string;
  depth?: number;
  ordered?: boolean;
  start?: number | "";
  loose?: boolean;
  tokens?: MdNode[];
  items?: MdItem[];
  header?: MdCell[];
  rows?: MdCell[][];
}
interface MdItem {
  task: boolean;
  checked?: boolean;
  tokens: MdNode[];
}
interface MdCell {
  tokens: MdNode[];
}
const NodeSchema: z.ZodType<MdNode> = z.lazy(() =>
  z.object({
    type: z.string(),
    text: z.string().optional(),
    href: z.string().optional(),
    depth: z.number().optional(),
    ordered: z.boolean().optional(),
    start: z.union([z.number(), z.literal("")]).optional(),
    loose: z.boolean().optional(),
    tokens: z.array(NodeSchema).optional(),
    items: z.array(ItemSchema).optional(),
    header: z.array(CellSchema).optional(),
    rows: z.array(z.array(CellSchema)).optional(),
  }),
);
const ItemSchema: z.ZodType<MdItem> = z.lazy(() =>
  z.object({ task: z.boolean(), checked: z.boolean().optional(), tokens: z.array(NodeSchema) }),
);
const CellSchema: z.ZodType<MdCell> = z.lazy(() => z.object({ tokens: z.array(NodeSchema) }));

const lex = (src: string, breaks: boolean): MdNode[] => z.array(NodeSchema).parse(Lexer.lex(src, { gfm: true, breaks }));

function inline(tokens: readonly MdNode[] | undefined): string {
  return (tokens ?? []).map(inlineOne).join("");
}

function inlineOne(t: MdNode): string {
  switch (t.type) {
    case "strong":
      return `<strong>${inline(t.tokens)}</strong>`;
    case "em":
      return `<em>${inline(t.tokens)}</em>`;
    case "del":
      return `<del>${inline(t.tokens)}</del>`;
    case "codespan":
      // Code is shown as written: entities in it stay as typed.
      return `<code>${esc(t.text ?? "")}</code>`;
    case "br":
      return "<br>";
    case "link": {
      const label = inline(t.tokens) || text(t.text ?? "");
      const url = openableLink(t.href ?? "");
      return url ? `<button type="button" class="md-a" data-open="${esc(url)}" title="${esc(url)}">${label}</button>` : label;
    }
    case "image":
      // No images load from a message; its alt text stands in.
      return text(t.text ?? "");
    case "text":
      return t.tokens?.length ? inline(t.tokens) : text(t.text ?? "");
    default:
      // Escapes, raw HTML and anything new: their text, as text.
      return text(t.text ?? "");
  }
}

function block(t: MdNode): string {
  switch (t.type) {
    case "space":
      return "";
    case "heading": {
      // Headings inside a chat bubble stay small: h4 for # and ##, h5 below.
      const tag = (t.depth ?? 1) <= 2 ? "h4" : "h5";
      return `<${tag}>${inline(t.tokens)}</${tag}>`;
    }
    case "paragraph":
    case "text":
      return `<p>${t.tokens?.length ? inline(t.tokens) : text(t.text ?? "")}</p>`;
    case "list": {
      const start = t.ordered && typeof t.start === "number" && t.start !== 1 ? ` start="${t.start}"` : "";
      const items = (t.items ?? [])
        .map((it) => {
          const box = it.task ? `<span class="md-task">${it.checked ? "☑" : "☐"}</span> ` : "";
          // A tight list's items are bare text; a loose one's are paragraphs.
          const body = it.tokens.map((c) => (c.type === "text" && !t.loose ? inlineOne(c) : block(c))).join("");
          return `<li>${box}${body}</li>`;
        })
        .join("");
      return t.ordered ? `<ol${start}>${items}</ol>` : `<ul>${items}</ul>`;
    }
    case "code":
      return `<pre><code>${esc(t.text ?? "")}</code></pre>`;
    case "blockquote":
      return `<blockquote>${(t.tokens ?? []).map(block).join("")}</blockquote>`;
    case "hr":
      return "<hr>";
    case "table": {
      const row = (cells: readonly MdCell[], tag: "th" | "td") =>
        `<tr>${cells.map((c) => `<${tag}>${inline(c.tokens)}</${tag}>`).join("")}</tr>`;
      return `<div class="md-table"><table><thead>${row(t.header ?? [], "th")}</thead><tbody>${(t.rows ?? []).map((r) => row(r, "td")).join("")}</tbody></table></div>`;
    }
    default:
      // Raw HTML blocks and anything new: their text, as text.
      return t.text?.trim() ? `<p>${text(t.text)}</p>` : "";
  }
}

/** A message as safe HTML. `streaming` closes what a message still arriving has left open. */
export function markdownHtml(src: string, streaming = false): string {
  const md = streaming ? healPartial(src) : src;
  return lex(md, true).map(block).join("");
}

/**
 * A message as one clean line or two for a preview: the Markdown read as
 * words (no `**`, no link addresses), cut at a word with an ellipsis.
 */
export function markdownPlain(src: string, max = 220): string {
  const words = lex(src, false).map(plainBlock).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  if (words.length <= max) return words;
  const cut = words.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.–—-]+$/, "")}…`;
}

function plainBlock(t: MdNode): string {
  if (t.type === "list") return (t.items ?? []).map((it) => it.tokens.map(plainBlock).join(" ")).join(" · ");
  if (t.type === "space" || t.type === "hr") return "";
  if (t.type === "code" || t.type === "codespan" || !t.tokens?.length) return decode(t.text ?? "");
  return t.tokens.map(plainBlock).join("");
}

/**
 * The start of a message as safe HTML for a small preview: whole lines while
 * they fit, then the next line cut at a word with an ellipsis, so Markdown is
 * drawn (bold stays bold) and nothing stops mid-word or shows a raw marker.
 */
export function markdownPreview(src: string, max = 180): string {
  const lines = src.trim().split("\n");
  let out = "";
  let used = 0;
  for (const line of lines) {
    if (/^\s*$/.test(line)) {
      if (out) out += "\n";
      continue;
    }
    const plain = markdownPlain(line, 10_000);
    if (used + plain.length <= max) {
      out += `${line}\n`;
      used += plain.length + 1;
      continue;
    }
    // Cut this line at a word so the shown words come to about what's left.
    const room = Math.max(0, max - used);
    const words = line.split(/(?<=\s)/);
    // Each word measured once, by its own shown length (markers and addresses count as nothing).
    let cut = "";
    let len = 0;
    for (const w of words) {
      const shown = w.replace(/\]\([^)\s]*\)?/g, "").replace(/[*_`~[\]]/g, "").length;
      if (len + shown > room) break;
      cut += w;
      len += shown;
    }
    cut = cut.replace(/[\s,;:.–—-]+$/, "");
    if (markdownPlain(cut, 10_000).trim()) out += `${healPartial(cut)}…`;
    else if (!out) out = `${healPartial(words[0] ?? "")}…`;
    else out = `${out.trimEnd()}…`;
    return markdownHtml(out.trimEnd(), true);
  }
  return markdownHtml(out.trimEnd());
}
