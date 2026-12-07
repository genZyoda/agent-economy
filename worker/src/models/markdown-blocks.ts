// The shape of a brief's Markdown once the Worker has read it
// (models/markdown.ts): a small tree of text, with its Zod schema for the page
// to parse. Kept apart from the reader so the page's bundle doesn't carry
// `marked`. Pure.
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
