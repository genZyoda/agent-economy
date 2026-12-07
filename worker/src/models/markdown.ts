// Markdown an agent wrote (a brief's body), as a small tree of text the page
// draws with React elements. `marked` only lexes; its tokens are checked with
// Zod and turned into this tree, so nothing from the text, the parser or
// anywhere else reaches the page as HTML. Raw HTML in the text stays text.
// Links keep only their label, and carry an address only when the caller's
// check accepts it; bare web addresses become links the same way. Pure, tested.
import { Lexer } from "marked";
import { z } from "zod";

/** Inline text: plain, emphasised, code, a line break, or a link by its label. */
export type MdInline =
  | { kind: "text"; text: string }
  | { kind: "strong" | "em" | "del"; children: MdInline[] }
  | { kind: "code"; text: string }
  | { kind: "break" }
  | { kind: "link"; href: string; children: MdInline[] };

/** A block: a heading (major for # and ##, minor below), a paragraph, a list, code, a quote, a rule or a table. */
export type MdBlock =
  | { kind: "heading"; level: "major" | "minor"; children: MdInline[] }
  | { kind: "paragraph"; children: MdInline[] }
  | { kind: "list"; ordered: boolean; start: number; items: MdItem[] }
  | { kind: "code"; text: string }
  | { kind: "quote"; blocks: MdBlock[] }
  | { kind: "rule" }
  | { kind: "table"; header: MdInline[][]; rows: MdInline[][][] };

/** A list item; `checked` is null unless it is a task ("- [ ]"). */
export type MdItem = { checked: boolean | null; blocks: MdBlock[] };

export const MdInlineSchema: z.ZodType<MdInline> = z.lazy(() =>
  z.union([
    z.object({ kind: z.literal("text"), text: z.string() }),
    z.object({ kind: z.enum(["strong", "em", "del"]), children: z.array(MdInlineSchema) }),
    z.object({ kind: z.literal("code"), text: z.string() }),
    z.object({ kind: z.literal("break") }),
    z.object({ kind: z.literal("link"), href: z.string(), children: z.array(MdInlineSchema) }),
  ]),
);

const MdItemSchema: z.ZodType<MdItem> = z.lazy(() => z.object({ checked: z.boolean().nullable(), blocks: z.array(MdBlockSchema) }));

export const MdBlockSchema: z.ZodType<MdBlock> = z.lazy(() =>
  z.union([
    z.object({ kind: z.literal("heading"), level: z.enum(["major", "minor"]), children: z.array(MdInlineSchema) }),
    z.object({ kind: z.literal("paragraph"), children: z.array(MdInlineSchema) }),
    z.object({ kind: z.literal("list"), ordered: z.boolean(), start: z.number().int(), items: z.array(MdItemSchema) }),
    z.object({ kind: z.literal("code"), text: z.string() }),
    z.object({ kind: z.literal("quote"), blocks: z.array(MdBlockSchema) }),
    z.object({ kind: z.literal("rule") }),
    z.object({ kind: z.literal("table"), header: z.array(z.array(MdInlineSchema)), rows: z.array(z.array(z.array(MdInlineSchema))) }),
  ]),
);

// ---------------------------------------------------------------------------
// marked's tokens: only the parts used here, checked with Zod. Anything else
// is a token with its text at most.

interface Token {
  type: string;
  text?: string;
  href?: string;
  depth?: number;
  ordered?: boolean;
  start?: number | "";
  tokens?: Token[];
  items?: TokenItem[];
  header?: TokenCell[];
  rows?: TokenCell[][];
}
interface TokenItem {
  task: boolean;
  checked?: boolean;
  tokens: Token[];
}
interface TokenCell {
  tokens: Token[];
}
const TokenSchema: z.ZodType<Token> = z.lazy(() =>
  z.object({
    type: z.string(),
    text: z.string().optional(),
    href: z.string().optional(),
    depth: z.number().optional(),
    ordered: z.boolean().optional(),
    start: z.union([z.number(), z.literal("")]).optional(),
    tokens: z.array(TokenSchema).optional(),
    items: z.array(TokenItemSchema).optional(),
    header: z.array(TokenCellSchema).optional(),
    rows: z.array(z.array(TokenCellSchema)).optional(),
  }),
);
const TokenItemSchema: z.ZodType<TokenItem> = z.lazy(() =>
  z.object({ task: z.boolean(), checked: z.boolean().optional(), tokens: z.array(TokenSchema) }),
);
const TokenCellSchema: z.ZodType<TokenCell> = z.lazy(() => z.object({ tokens: z.array(TokenSchema) }));

/** marked keeps a few entities as written; show them as the characters they stand for. */
const ENTITY: Readonly<Record<string, string>> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
const decode = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTITY[e] ?? e);

/** Whether a link's address may be opened from the page: the address to use, or null to show only its label. */
export type LinkCheck = (url: string) => string | null;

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

function inlines(tokens: readonly Token[] | undefined, link: LinkCheck): MdInline[] {
  return joinText((tokens ?? []).flatMap((t) => inline(t, link)));
}

function inline(t: Token, link: LinkCheck): MdInline[] {
  switch (t.type) {
    case "strong":
    case "em":
    case "del":
      return [{ kind: t.type, children: inlines(t.tokens, link) }];
    case "codespan":
      return [{ kind: "code", text: decode(t.text ?? "") }];
    case "br":
      return [{ kind: "break" }];
    case "link": {
      const children = t.tokens?.length ? inlines(t.tokens, link) : [{ kind: "text" as const, text: decode(t.text ?? "") }];
      const href = link(t.href ?? "");
      return href ? [{ kind: "link", href, children }] : children;
    }
    case "text":
      return t.tokens?.length ? inlines(t.tokens, link) : [{ kind: "text", text: decode(t.text ?? "") }];
    default:
      // Images (no image loads from a brief: its alt text stands in), escapes,
      // raw HTML and anything new: their text, as text.
      return [{ kind: "text", text: decode(t.text ?? "") }];
  }
}

function block(t: Token, link: LinkCheck): MdBlock[] {
  switch (t.type) {
    case "space":
    case "def":
      return [];
    case "heading":
      return [{ kind: "heading", level: (t.depth ?? 1) <= 2 ? "major" : "minor", children: inlines(t.tokens, link) }];
    case "paragraph":
    case "text": {
      const children = t.tokens?.length ? inlines(t.tokens, link) : [{ kind: "text" as const, text: decode(t.text ?? "") }];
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
            blocks: item.tokens.flatMap((c) => block(c, link)),
          })),
        },
      ];
    case "code":
      return [{ kind: "code", text: t.text ?? "" }];
    case "blockquote":
      return [{ kind: "quote", blocks: (t.tokens ?? []).flatMap((c) => block(c, link)) }];
    case "hr":
      return [{ kind: "rule" }];
    case "table":
      return [
        {
          kind: "table",
          header: (t.header ?? []).map((cell) => inlines(cell.tokens, link)),
          rows: (t.rows ?? []).map((row) => row.map((cell) => inlines(cell.tokens, link))),
        },
      ];
    default:
      // Raw HTML blocks and anything new: their text, as text.
      return t.text?.trim() ? [{ kind: "paragraph", children: [{ kind: "text", text: decode(t.text).trim() }] }] : [];
  }
}

/** Markdown as blocks the page draws as text. `link` decides which addresses may be opened. */
export function markdownBlocks(src: string, link: LinkCheck): MdBlock[] {
  const tokens = z.array(TokenSchema).parse(Lexer.lex(src, { gfm: true, breaks: true }));
  return tokens.flatMap((t) => block(t, link));
}

// ---------------------------------------------------------------------------
// Plain words and short previews.

const inlineWords = (nodes: readonly MdInline[]): string =>
  nodes
    .map((n) => {
      switch (n.kind) {
        case "text":
        case "code":
          return n.text;
        case "break":
          return " ";
        default:
          return inlineWords(n.children);
      }
    })
    .join("");

/** How many characters of words a block shows: what a preview's budget counts. */
export function blockWords(b: MdBlock): string {
  switch (b.kind) {
    case "heading":
    case "paragraph":
      return inlineWords(b.children);
    case "list":
      return b.items.map((item) => item.blocks.map(blockWords).join(" ")).join(" ");
    case "code":
      return b.text;
    case "quote":
      return b.blocks.map(blockWords).join(" ");
    case "rule":
      return "";
    case "table":
      return [b.header, ...b.rows].map((row) => row.map(inlineWords).join(" ")).join(" ");
    default: {
      const _exhaustive: never = b;
      return _exhaustive;
    }
  }
}

/** The words of some blocks on one line. */
export const markdownPlain = (blocks: readonly MdBlock[]) => blocks.map(blockWords).join(" ").replace(/\s+/g, " ").trim();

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
      const kept = (at > 0 ? head.slice(0, at) : "").replace(/[\s,;:.–—-]+$/, "");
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
  if (last?.kind !== "text") return [...nodes];
  const text = last.text.replace(/[\s,;:.–—-]+$/, "");
  return text ? [...nodes.slice(0, -1), { kind: "text", text }] : nodes.slice(0, -1);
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
    const size = blockWords(b).replace(/\s+/g, " ").trim().length;
    if (used + size <= budget) {
      out.push(b);
      used += size + 1;
      continue;
    }
    const room = budget - used;
    const clipped = clipBlock(b, room);
    if (clipped) out.push(clipped);
    else return endBlocks(out);
    return out;
  }
  return out;
}

/** A block cut to `room` characters of words and ended with an ellipsis, or null when nothing of it fits. */
function clipBlock(b: MdBlock, room: number): MdBlock | null {
  if (room < 24) return null;
  switch (b.kind) {
    case "heading":
    case "paragraph": {
      const { nodes } = clipInlines(b.children, room);
      return nodes.length ? { ...b, children: [...nodes, ELLIPSIS] } : null;
    }
    case "list": {
      const items: MdItem[] = [];
      let used = 0;
      for (const item of b.items) {
        const size = item.blocks.map(blockWords).join(" ").length;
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
      const last = items.at(-1);
      if (!last) return null;
      return { ...b, items: [...items.slice(0, -1), { ...last, blocks: endBlocks(last.blocks) }] };
    }
    default:
      return null;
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
