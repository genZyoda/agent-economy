// Drafts: a document agents publish for the owner to work on with them (a
// research page, the owner's notes, a rough draft, the final text), kept with
// every version and the owner's comments on it. Agents save and revise drafts
// and read the comments; only the owner comments, from their own page. A
// draft may point to a page outside the back office (an artifact, a doc) by
// its link, which the owner opens; the page is never embedded. Pure rules,
// no I/O.
import { isItemUrl } from "./mirror.ts";

/** Where a draft is in its life: the research behind it, the owner's notes, a rough draft, the final text. */
export const DRAFT_STATUSES = ["research", "notes", "rough", "final"] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

/** Each status in the owner's words. */
export const DRAFT_STATUS_LABELS: Readonly<Record<DraftStatus, string>> = {
  research: "Research",
  notes: "Notes",
  rough: "Rough draft",
  final: "Final",
};

export const DRAFT_LIMITS = {
  /** Drafts kept; past it the ones changed longest ago go, with their versions and comments. */
  drafts: 200,
  /** Versions kept per draft, the newest; the current one is always kept. */
  versions: 20,
  /** Comments kept per draft, the newest. */
  comments: 200,
  title: 200,
  /** A draft's text, in characters. */
  body: 50_000,
  link: 2000,
  tags: 8,
  /** What changed in a version, in a line. */
  note: 500,
  comment: 4000,
  /** Comments one save can mark addressed. */
  addressed: 50,
} as const;

/** A tag files a draft under something, such as blog or newsletter: a short lowercase slug. */
export const DRAFT_TAG = /^[a-z0-9][a-z0-9-]{0,39}$/;

export interface Draft {
  id: string;
  title: string;
  status: DraftStatus;
  /** Markdown, shown as text, never as HTML. */
  body: string;
  /** A page outside the back office this draft lives on or points to, or "" for none. */
  link: string;
  tags: string[];
  /** The department that saved the current version ("employee-0" for Employee 0's own). */
  agent: string;
  /** The run the current version was saved under, or "" when none was named. */
  runId: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** One saved version of a draft: what it said then, who saved it, and what changed. */
export interface DraftVersion {
  draftId: string;
  version: number;
  title: string;
  status: DraftStatus;
  body: string;
  link: string;
  tags: string[];
  agent: string;
  runId: string;
  note: string;
  at: string;
}

/** The owner's comment on a draft, on the version they read; an agent marks it addressed in the version that answers it. */
export interface DraftComment {
  id: string;
  draftId: string;
  version: number;
  body: string;
  createdAt: string;
  addressedVersion: number | null;
  addressedAt: string | null;
}

/** How get_draft labels the comments it returns. */
export const COMMENTS_NOTE =
  "The comments are the owner's own words on this draft, each on the version they read. Work them into the next version and pass " +
  "their ids as addressed when you save it.";

/** Whether a draft's link is one the owner can open: an http(s) address with no spaces, quotes or angle brackets. */
export const isDraftLink = (value: string) => value === "" || isItemUrl(value);

/** The fields a save may change. Left out, a field keeps what the current version has. */
export interface DraftChange {
  title?: string;
  status?: DraftStatus;
  body?: string;
  link?: string;
  tags?: string[];
}

/** Tags as stored: each once, in the order first given. */
export const draftTags = (tags: readonly string[]) => [...new Set(tags)];

/** A new draft, at version 1. */
export function newDraft(
  fields: { id: string; title: string; status: DraftStatus; body: string; link?: string; tags?: readonly string[] },
  by: { agent: string; runId: string; at: string },
): Draft {
  return {
    id: fields.id,
    title: fields.title,
    status: fields.status,
    body: fields.body,
    link: fields.link ?? "",
    tags: draftTags(fields.tags ?? []),
    agent: by.agent,
    runId: by.runId,
    version: 1,
    createdAt: by.at,
    updatedAt: by.at,
  };
}

/** The draft after a save: the given fields changed, the rest kept, one version on. */
export function revisedDraft(current: Draft, change: DraftChange, by: { agent: string; runId: string; at: string }): Draft {
  return {
    ...current,
    title: change.title ?? current.title,
    status: change.status ?? current.status,
    body: change.body ?? current.body,
    link: change.link ?? current.link,
    tags: change.tags ? draftTags(change.tags) : current.tags,
    agent: by.agent,
    runId: by.runId,
    version: current.version + 1,
    updatedAt: by.at,
  };
}

/** Whether a save would leave the draft as it is: nothing to record as a new version. */
export const unchanged = (current: Draft, next: Draft) =>
  current.title === next.title &&
  current.status === next.status &&
  current.body === next.body &&
  current.link === next.link &&
  current.tags.length === next.tags.length &&
  current.tags.every((tag, i) => next.tags[i] === tag);

/** The version row a draft's current state is kept as. */
export const versionOf = (draft: Draft, note: string): DraftVersion => ({
  draftId: draft.id,
  version: draft.version,
  title: draft.title,
  status: draft.status,
  body: draft.body,
  link: draft.link,
  tags: draft.tags,
  agent: draft.agent,
  runId: draft.runId,
  note,
  at: draft.updatedAt,
});

/** Comments still waiting for an agent: not yet marked addressed. */
export const openComments = (comments: readonly DraftComment[]) => comments.filter((c) => c.addressedVersion === null);
