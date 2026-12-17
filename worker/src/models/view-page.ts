// One of the owner's own views as the page draws it, at /views/<name>: the
// Worker builds it from the view's definition and the records its parts
// select, and the page (web/src/view-page.tsx) parses it with this schema and
// lays it out. Every word is decided here; everything an agent wrote is
// Markdown read into blocks, and every link has passed the same checks as a
// brief's.
import { z } from "zod";
import { briefBody, briefItemHref, whenLabel } from "./approval.ts";
import { DRAFT_STATUS_LABELS, DRAFT_STATUSES, openComments, type Draft, type DraftComment } from "./drafts.ts";
import { clipBlocks, MdBlockSchema } from "./markdown.ts";
import { LinkSchema } from "./front-page.ts";
import { draftsFor, viewChangeWords, type DraftsPart, type View, type ViewChange, type ViewDefinition } from "./views.ts";

const Md = z.array(MdBlockSchema);

/** How much of a draft's words a preview shows before "Read it all". */
export const DRAFT_PREVIEW = 600;

const CommentCardSchema = z.object({
  id: z.string(),
  md: Md,
  /** "Dec 16, 3:04 PM, on version 2". */
  when: z.string(),
  /** "Addressed in version 3", or "" while it waits. */
  addressed: z.string(),
});

export const DraftCardSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.string(),
  tags: z.array(z.string()),
  /** "Version 3 · saved Dec 16, 3:04 PM by writing". */
  saved: z.string(),
  /** The current version, which a new comment is on. */
  version: z.number().int(),
  link: LinkSchema.nullable(),
  /** The draft's words, or the start of them when the part shows a preview; null when it shows none. */
  text: Md.nullable(),
  /** All of the words, behind "Read it all", when `text` is only the start; null otherwise. */
  rest: Md.nullable(),
  /** The owner's comments, oldest first, with a box to add one; null when the part leaves them out. */
  comments: z.array(CommentCardSchema).nullable(),
  /** "2 comments wait for a new version", or "". */
  waiting: z.string(),
});
export type DraftCard = z.infer<typeof DraftCardSchema>;

const ViewPagePartSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("drafts"),
    key: z.string(),
    title: z.string(),
    groups: z.array(z.object({ key: z.string(), label: z.string(), drafts: z.array(DraftCardSchema) })),
    empty: z.string(),
  }),
  z.object({
    type: z.literal("links"),
    key: z.string(),
    title: z.string(),
    links: z.array(z.object({ href: z.string(), label: z.string(), note: z.string() })),
  }),
  z.object({ type: z.literal("note"), key: z.string(), title: z.string(), md: Md }),
]);
export type ViewPagePart = z.infer<typeof ViewPagePartSchema>;

const ViewChangeCardSchema = z.object({
  id: z.string(),
  /** "Changed this view · Dec 16, 3:04 PM · writing". */
  words: z.string(),
  undoable: z.boolean(),
});

export const ViewPageViewSchema = z.object({
  name: z.string(),
  title: z.string(),
  /** Empty while the view exists; once removed, what the page says about bringing it back. */
  removed: z.string(),
  description: Md,
  parts: z.array(ViewPagePartSchema),
  changes: z.array(ViewChangeCardSchema),
});
export type ViewPageView = z.infer<typeof ViewPageViewSchema>;

export interface ViewPageInput {
  /** The name the page was opened at. */
  name: string;
  /** Null once removed: the page then shows its changes, so the owner can undo the removal. */
  view: View | null;
  removed: { definition: ViewDefinition | null; at: string } | null;
  changes: readonly (Pick<ViewChange, "id" | "at" | "agent" | "undoes"> & { made: boolean; removed: boolean; undoable: boolean })[];
  /** The drafts the parts select, changed most recently first. */
  drafts: readonly Draft[];
  comments: readonly DraftComment[];
  timeZone: string;
  now: string;
}

/** Who saved something, in words: "you" for the owner. */
const byWords = (agent: string) => (agent === "owner" ? "you" : agent || "an agent");

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function draftCard(draft: Draft, part: DraftsPart, comments: readonly DraftComment[], input: ViewPageInput): DraftCard {
  const when = (iso: string) => whenLabel(iso, input.timeZone, { nowIso: input.now });
  const blocks = part.text === "none" ? null : briefBody(draft.body);
  const preview = blocks && part.text === "preview" ? clipBlocks(blocks, DRAFT_PREVIEW) : null;
  const href = briefItemHref(draft.link);
  const open = openComments(comments).length;
  return {
    id: draft.id,
    title: draft.title,
    // Grouped by status, the group's heading already says it.
    status: part.groupBy === "status" ? "" : DRAFT_STATUS_LABELS[draft.status],
    tags: draft.tags,
    saved: `Version ${draft.version} · saved ${when(draft.updatedAt)} by ${byWords(draft.agent)}`,
    version: draft.version,
    link: href ? { href, label: "Open the page" } : null,
    text: preview ?? blocks,
    rest: preview ? blocks : null,
    comments: part.comments
      ? comments.map((c) => ({
          id: c.id,
          md: briefBody(c.body),
          when: `${when(c.createdAt)}, on version ${c.version}`,
          addressed: c.addressedVersion === null ? "" : `Addressed in version ${c.addressedVersion}`,
        }))
      : null,
    waiting: part.comments && open ? `${plural(open, "comment waits", "comments wait")} for a new version` : "",
  };
}

/** A drafts part's groups: by status in the drafts' own order of life, by tag in the order the part names them, or one. */
function groupsOf(part: DraftsPart, cards: readonly { draft: Draft; card: DraftCard }[]) {
  if (part.groupBy === "none") return cards.length ? [{ key: "all", label: "", drafts: cards.map((c) => c.card) }] : [];
  if (part.groupBy === "status")
    return DRAFT_STATUSES.flatMap((status) => {
      const drafts = cards.filter((c) => c.draft.status === status).map((c) => c.card);
      return drafts.length ? [{ key: status, label: DRAFT_STATUS_LABELS[status], drafts }] : [];
    });
  const tags = [...new Set([...(part.tags ?? []), ...cards.flatMap((c) => c.draft.tags)])];
  const tagged = tags.flatMap((tag) => {
    const drafts = cards.filter((c) => c.draft.tags.includes(tag)).map((c) => c.card);
    return drafts.length ? [{ key: `tag-${tag}`, label: tag, drafts }] : [];
  });
  const untagged = cards.filter((c) => !c.draft.tags.length).map((c) => c.card);
  return untagged.length ? [...tagged, { key: "untagged", label: "No tag", drafts: untagged }] : tagged;
}

/** The view's page, from its definition and what its parts select. */
export function viewPageView(input: ViewPageInput): ViewPageView {
  if (!input.view) return removedPageView(input);
  const { definition } = input.view;
  const commentsBy = new Map<string, DraftComment[]>();
  for (const c of input.comments) commentsBy.set(c.draftId, [...(commentsBy.get(c.draftId) ?? []), c]);
  const parts = definition.parts.map((part, i): ViewPagePart => {
    const key = `part-${i + 1}`;
    switch (part.type) {
      case "drafts": {
        const cards = draftsFor(part, input.drafts).map((draft) => ({
          draft,
          card: draftCard(draft, part, commentsBy.get(draft.id) ?? [], input),
        }));
        return {
          type: "drafts",
          key,
          title: part.title ?? "Drafts",
          groups: groupsOf(part, cards),
          empty: "No drafts here yet. When an agent saves one this view selects, it shows here.",
        };
      }
      case "links":
        return {
          type: "links",
          key,
          title: part.title ?? "Links",
          links: part.links.flatMap((link) => {
            const href = briefItemHref(link.url);
            return href ? [{ href, label: link.title, note: link.note ?? "" }] : [];
          }),
        };
      case "note":
        return { type: "note", key, title: part.title ?? "", md: briefBody(part.body) };
      default: {
        const _exhaustive: never = part;
        return _exhaustive;
      }
    }
  });
  return {
    name: input.view.name,
    title: definition.title,
    removed: "",
    description: definition.description ? briefBody(definition.description) : [],
    parts,
    changes: input.changes.map((change) => ({
      id: change.id,
      words: [
        viewChangeWords({ before: change.made ? null : definition, after: change.removed ? null : definition, undoes: change.undoes }),
        whenLabel(change.at, input.timeZone, { nowIso: input.now }),
        byWords(change.agent),
      ].join(" · "),
      undoable: change.undoable,
    })),
  };
}

/** A removed view's page: what it was called and its changes, with Undo on the removal while that is the newest. */
function removedPageView(input: ViewPageInput): ViewPageView {
  const before = input.removed?.definition ?? null;
  const when = input.removed ? whenLabel(input.removed.at, input.timeZone, { nowIso: input.now }) : "";
  const undoable = input.changes.some((change) => change.undoable);
  return {
    name: input.name,
    title: before?.title ?? input.name,
    removed: `This view was removed${when ? ` ${when}` : ""}.${undoable ? " Undo below brings it back as it was." : ""}`,
    description: [],
    parts: [],
    changes: input.changes.map((change) => ({
      id: change.id,
      words: [
        viewChangeWords({ before: change.made ? null : before, after: change.removed ? null : before, undoes: change.undoes }),
        whenLabel(change.at, input.timeZone, { nowIso: input.now }),
        byWords(change.agent),
      ].join(" · "),
      undoable: change.undoable,
    })),
  };
}

/** What the page says once an undo saved. */
export const VIEW_UNDONE_WORDS = "Undone. The view is back as it was before that change.";
