// Views: pages of the owner's own, stored as data in their back office.
// Agents write a view's definition for one owner (for example "blog drafts
// grouped by status, each with its comment box"), and the owner page draws it
// from a fixed vocabulary of parts it already knows how to draw. A view is
// data, never code: it names parts and their settings, the Worker reads the
// records they select and builds the page from them, and the page draws text.
// A fresh copy has no views. Every change to one is kept with what it was
// before, so the owner can undo it. Pure rules, no I/O.
import { z } from "zod";
import { DRAFT_STATUSES, DRAFT_TAG, type DraftStatus } from "./drafts.ts";
import { isItemUrl } from "./mirror.ts";

export const VIEW_LIMITS = {
  /** Views one owner keeps. */
  views: 20,
  /** A whole definition, as JSON characters: what one request carries comfortably. */
  definitionChars: 40_000,
  /** Parts one view has. */
  parts: 8,
  title: 80,
  description: 1000,
  /** Links one links part has. */
  links: 20,
  linkTitle: 200,
  linkNote: 500,
  /** A note part's text. */
  note: 4000,
  /** Drafts one drafts part shows at most. */
  drafts: 50,
  /** Changes kept in a view's history, across all views. */
  changes: 500,
  /** The newest changes a view's page lists, each with Undo while it is the latest. */
  pageChanges: 5,
} as const;

/** A view's name: the last part of its address, /views/<name>. */
export const VIEW_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

const Title = z.string().trim().min(1).max(VIEW_LIMITS.title);
const Tag = z.string().trim().toLowerCase().regex(DRAFT_TAG, "Use a short lowercase tag such as blog or newsletter.");

/** How a drafts part groups what it shows. */
export const DRAFT_GROUPINGS = ["status", "tag", "none"] as const;
/** How much of each draft's text a drafts part shows. */
export const DRAFT_TEXT = ["none", "preview", "full"] as const;

const DraftsPartSchema = z.object({
  type: z.literal("drafts"),
  title: Title.optional(),
  tags: z.array(Tag).max(8).optional().describe("Only drafts with one of these tags; all drafts when left out."),
  statuses: z.array(z.enum(DRAFT_STATUSES)).max(DRAFT_STATUSES.length).optional().describe("Only drafts at these statuses."),
  groupBy: z.enum(DRAFT_GROUPINGS).default("status").describe("status (research, notes, rough, final), tag, or none."),
  text: z.enum(DRAFT_TEXT).default("preview").describe("How much of each draft's text shows: none, a preview, or all of it."),
  comments: z.boolean().default(true).describe("Show the owner's comments on each draft, with a box to add one."),
  limit: z.number().int().min(1).max(VIEW_LIMITS.drafts).default(20).describe("The most drafts it shows, changed most recently first."),
});

const ViewLinkSchema = z.object({
  title: z.string().trim().min(1).max(VIEW_LIMITS.linkTitle),
  url: z.string().trim().max(2000).refine(isItemUrl, "Use an http(s) address."),
  note: z.string().trim().max(VIEW_LIMITS.linkNote).optional(),
});

const LinksPartSchema = z.object({
  type: z.literal("links"),
  title: Title.optional(),
  links: z
    .array(ViewLinkSchema)
    .min(1)
    .max(VIEW_LIMITS.links)
    .describe("Pages outside the back office (artifacts, docs), each shown as a link the owner opens, never embedded."),
});

const NotePartSchema = z.object({
  type: z.literal("note"),
  title: Title.optional(),
  body: z.string().trim().min(1).max(VIEW_LIMITS.note).describe("Markdown, shown as text, never as HTML."),
});

/** Every part a view may have: the page knows how to draw each, and nothing else. */
export const ViewPartSchema = z.discriminatedUnion("type", [DraftsPartSchema, LinksPartSchema, NotePartSchema]);
export type ViewPart = z.infer<typeof ViewPartSchema>;
export type DraftsPart = z.infer<typeof DraftsPartSchema>;

export const ViewDefinitionSchema = z
  .object({
    title: Title,
    description: z.string().trim().max(VIEW_LIMITS.description).optional().describe("A line or two under the title, Markdown."),
    parts: z.array(ViewPartSchema).min(1).max(VIEW_LIMITS.parts),
  })
  .refine((definition) => JSON.stringify(definition).length <= VIEW_LIMITS.definitionChars, {
    message: `A view is at most ${VIEW_LIMITS.definitionChars} characters in all; keep long text in a draft.`,
  });
export type ViewDefinition = z.infer<typeof ViewDefinitionSchema>;

export interface View {
  name: string;
  definition: ViewDefinition;
  version: number;
  /** Who saved it last: a department, "employee-0", or "owner". */
  agent: string;
  createdAt: string;
  updatedAt: string;
}

/** One change to a view: what it was before (null when the change made it) and after (null when it removed it). */
export interface ViewChange {
  id: string;
  at: string;
  name: string;
  before: ViewDefinition | null;
  after: ViewDefinition | null;
  agent: string;
  runId: string;
  /** "undo" when the owner undid an earlier change; "" otherwise. */
  undoes: string;
  undoneAt: string | null;
}

/** A stored definition, read again: one that no longer parses (written by an older or newer copy) is left out. */
export function readDefinition(value: unknown): ViewDefinition | null {
  const parsed = ViewDefinitionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Whether two definitions say the same. */
export const sameDefinition = (a: ViewDefinition | null, b: ViewDefinition | null) => JSON.stringify(a) === JSON.stringify(b);

/** What a change did, in words. */
export function viewChangeWords(change: Pick<ViewChange, "before" | "after" | "undoes">): string {
  if (change.undoes) return change.after === null ? "Undid its creation" : change.before === null ? "Brought back" : "Undid a change";
  if (change.before === null) return "Made this view";
  if (change.after === null) return "Removed this view";
  return "Changed this view";
}

/**
 * Whether the owner can undo a change now: it is the newest change to its view, not undone, and the view is still as
 * that change left it.
 */
export function undoable(change: ViewChange, newest: ViewChange | undefined, current: ViewDefinition | null): boolean {
  return newest?.id === change.id && change.undoneAt === null && sameDefinition(current, change.after);
}

/** The drafts a drafts part shows, from drafts listed changed most recently first: those it selects, up to its limit. */
export function draftsFor<T extends { status: DraftStatus; tags: readonly string[] }>(part: DraftsPart, drafts: readonly T[]): T[] {
  return drafts
    .filter(
      (d) =>
        (!part.statuses?.length || part.statuses.includes(d.status)) && (!part.tags?.length || d.tags.some((t) => part.tags?.includes(t))),
    )
    .slice(0, part.limit);
}
