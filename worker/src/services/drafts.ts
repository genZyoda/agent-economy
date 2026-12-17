// Drafts: documents agents publish for the owner to work on with them, each
// with its versions and the owner's comments (models/drafts.ts). Agents save
// and revise drafts and read the comments over MCP; only the owner comments,
// from their own page's session. The Worker stores what agents write and
// what the owner says; it never writes a draft itself.
import { z } from "@hono/zod-openapi";
import { ownerOnly } from "../ops/core.ts";
import { AppError } from "../errors.ts";
import { EMPLOYEE_0 } from "../models/departments.ts";
import {
  COMMENTS_NOTE,
  DRAFT_LIMITS,
  DRAFT_STATUSES,
  DRAFT_TAG,
  isDraftLink,
  newDraft,
  openComments,
  revisedDraft,
  unchanged,
  versionOf,
  type DraftComment,
} from "../models/drafts.ts";
import { op } from "./kit.ts";
import { resolveAs, resolveRun } from "./scope.ts";
import { As, Cursor, decodeCursor, encodeCursor, Limit, RecordId, SessionId, Timestamp, Version } from "./schemas.ts";

const Status = z
  .enum(DRAFT_STATUSES)
  .describe(
    "Where the draft is: research (what it draws on), notes (the owner's notes and the back-and-forth), rough (a rough draft) or final.",
  );
const Tag = z.string().trim().toLowerCase().regex(DRAFT_TAG, "Use a short lowercase tag such as blog or newsletter.");
const Link = z
  .string()
  .trim()
  .max(DRAFT_LIMITS.link)
  .refine(isDraftLink, "Use an http(s) address, or an empty string for none.")
  .describe(
    "A page outside the back office this draft lives on or points to (an artifact, a doc). Pages show it as a link, never embedded. " +
      "An empty string removes it.",
  );

export const DraftSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(DRAFT_STATUSES),
  body: z.string().describe("Markdown. It is shown as text, never rendered as HTML."),
  link: z.string(),
  tags: z.array(z.string()),
  agent: z.string().describe("The department that saved this version."),
  runId: z.string(),
  version: z.number().int(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});

const DraftSummarySchema = DraftSchema.omit({ body: true }).extend({
  openComments: z.number().int().describe("The owner's comments no version has addressed yet."),
});

const VersionSummarySchema = z.object({
  version: z.number().int(),
  status: z.enum(DRAFT_STATUSES),
  agent: z.string(),
  runId: z.string(),
  note: z.string().describe("What changed in this version."),
  at: Timestamp,
});

export const DraftCommentSchema = z.object({
  id: z.string(),
  draftId: z.string(),
  version: z.number().int().describe("The version the owner read when they wrote it."),
  body: z.string().describe("The owner's own words."),
  createdAt: Timestamp,
  addressedVersion: z.number().int().nullable().describe("The version an agent said answers it; null while it waits."),
  addressedAt: z.string().nullable(),
});

const read = ownerOnly({ permissions: ["mirror:read"], http: ["session", "oauth"], mcp: ["oauth"] });
const write = ownerOnly({ permissions: ["mirror:write"], http: ["session", "oauth"], mcp: ["oauth"] });
// Commenting is the owner's own words: their page's session only, never an assistant's token or the owner key.
const comment = ownerOnly({ permissions: ["mirror:write"], http: ["session"] });

export const saveDraft = op.define({
  id: "mirror.saveDraft",
  description:
    "Publish a draft for the owner to work on with you, or save its next version: a research page, the owner's notes and the " +
    "back-and-forth, a rough draft, the final text. Leave id out to start one (title, status and body needed); pass id and the version you " +
    "last read to revise it, with only the fields that change. Every version is kept, so the owner can see what changed. Read the owner's " +
    "comments with get_draft, work them into the next version and pass their ids as addressed. A link points to a page outside the back " +
    "office (an artifact, a doc), shown as a link. Tags file a draft under something (blog, newsletter). " +
    `At most ${DRAFT_LIMITS.drafts} drafts are kept; past it the ones saved or commented on longest ago go.`,
  input: z
    .object({
      id: RecordId.optional().describe("The draft to revise; leave out to start a new one."),
      expectedVersion: Version.optional().describe("With id: the version you last read. Refused if the draft changed since."),
      title: z.string().trim().min(1).max(DRAFT_LIMITS.title).optional(),
      status: Status.optional(),
      body: z.string().trim().min(1).max(DRAFT_LIMITS.body).optional().describe("Markdown. It is shown as text, never rendered as HTML."),
      link: Link.optional(),
      tags: z.array(Tag).max(DRAFT_LIMITS.tags).optional().describe("Replaces the draft's tags."),
      note: z.string().trim().max(DRAFT_LIMITS.note).optional().describe("What changed in this version, in a line."),
      addressed: z
        .array(RecordId)
        .max(DRAFT_LIMITS.addressed)
        .optional()
        .describe("Ids of the owner's comments this version answers; they are marked addressed by it."),
      runId: RecordId.optional().describe("The run you are working in (your brief's run id); it must belong to the department you act as."),
      as: As.optional(),
      sessionId: SessionId.optional(),
    })
    .superRefine((input, ctx) => {
      if (input.id === undefined) {
        for (const field of ["title", "status", "body"] as const)
          if (input[field] === undefined) ctx.addIssue({ code: "custom", path: [field], message: `A new draft needs its ${field}.` });
        if (input.expectedVersion !== undefined)
          ctx.addIssue({ code: "custom", path: ["expectedVersion"], message: "A new draft has no version yet; leave it out." });
        if (input.addressed?.length)
          ctx.addIssue({ code: "custom", path: ["addressed"], message: "A new draft has no comments to address yet." });
      } else if (input.expectedVersion === undefined)
        ctx.addIssue({ code: "custom", path: ["expectedVersion"], message: "Pass the version you last read (get_draft gives it)." });
    }),
  output: z.object({
    draft: DraftSchema,
    saved: z.boolean().describe("False when nothing changed, so no version was added."),
  }),
  auth: write,
  // Drafts show beside the briefs on the owner's page; they move under the same topic.
  changes: ["briefs"],
  http: {
    method: "POST",
    path: "/v1/mirror/drafts",
    body: ["id", "expectedVersion", "title", "status", "body", "link", "tags", "note", "addressed", "runId", "as", "sessionId"],
    // Room for a draft's text (DRAFT_LIMITS.body characters, up to four bytes each) and the rest.
    maxBodyBytes: DRAFT_LIMITS.body * 4 + 20_000,
  },
  mcp: { name: "save_draft", title: "Save a draft for the owner", readOnly: false, destructive: false },
  async execute({ input, repos }) {
    const department = await resolveAs(repos, input.as);
    const runId = (await resolveRun(repos, input.runId, input.as, input.sessionId)) ?? "";
    const by = { agent: department?.name ?? EMPLOYEE_0, runId, at: new Date().toISOString() };
    const note = input.note ?? "";
    if (input.id === undefined) {
      if (input.title === undefined || input.status === undefined || input.body === undefined)
        throw AppError.invalid("A new draft needs its title, status and body.");
      const draft = newDraft(
        { id: crypto.randomUUID(), title: input.title, status: input.status, body: input.body, link: input.link, tags: input.tags },
        by,
      );
      await repos.drafts.insert(draft, versionOf(draft, note));
      await repos.drafts.prune(draft.id);
      return { draft, saved: true };
    }
    const current = await repos.drafts.get(input.id);
    if (!current) throw new AppError("not_found", "There is no draft with that id. list_drafts shows them.");
    if (input.expectedVersion !== current.version)
      throw AppError.conflict(current.version, `The draft is at version ${current.version} now. Read it again with get_draft.`);
    const next = revisedDraft(current, input, by);
    // Only the owner's comments on this draft that still wait count: an unknown or answered id changes nothing.
    const waiting = input.addressed?.length ? new Set(openComments(await repos.drafts.comments(current.id)).map((c) => c.id)) : null;
    const addressed = [...new Set(input.addressed ?? [])].filter((id) => waiting?.has(id));
    if (unchanged(current, next) && !addressed.length) return { draft: current, saved: false };
    if (!(await repos.drafts.revise(next, current.version, versionOf(next, note), addressed))) {
      const now = await repos.drafts.get(current.id);
      throw AppError.conflict(now?.version ?? current.version, "The draft changed meanwhile. Read it again with get_draft.");
    }
    await repos.drafts.prune(next.id);
    return { draft: next, saved: true };
  },
});

export const listDrafts = op.define({
  id: "mirror.listDrafts",
  description:
    "The drafts published for the owner, changed most recently first, without their text: each with its status, tags, link, version, " +
    "who saved it last and how many of the owner's comments wait to be addressed. Filter by status or tag; get_draft reads one.",
  input: z.object({
    status: z.enum(DRAFT_STATUSES).optional(),
    tag: Tag.optional(),
    limit: Limit.optional(),
    cursor: Cursor.optional(),
  }),
  output: z.object({ drafts: z.array(DraftSummarySchema), nextCursor: z.string().nullable() }),
  auth: read,
  http: { method: "GET", path: "/v1/mirror/drafts", query: ["status", "tag", "limit", "cursor"] },
  mcp: { name: "list_drafts", title: "List drafts", readOnly: true, destructive: false },
  async execute({ input, repos }) {
    const limit = input.limit ?? 50,
      offset = decodeCursor(input.cursor);
    const matching = (await repos.drafts.list()).filter(
      (d) => (!input.status || d.status === input.status) && (!input.tag || d.tags.includes(input.tag)),
    );
    const page = matching.slice(offset, offset + limit);
    const open = await repos.drafts.openCounts(page.map((d) => d.id));
    return {
      drafts: page.map((d) => ({ ...d, openComments: open.get(d.id) ?? 0 })),
      nextCursor: matching.length > offset + limit ? encodeCursor(offset + limit) : null,
    };
  },
});

export const getDraft = op.define({
  id: "mirror.getDraft",
  description:
    "One draft with its text, the versions kept (newest first, with what changed in each) and the owner's comments on it, oldest first. " +
    "Pass version to read an older version's text. The comments are the owner's own words: work them into the next version with " +
    "save_draft and pass their ids as addressed.",
  input: z.object({
    id: RecordId,
    version: z.coerce.number().int().min(1).optional().describe("An older version to read; leave out for the current one."),
  }),
  output: z.object({
    draft: DraftSchema.describe("The draft as it is, or at the version asked for."),
    currentVersion: z.number().int(),
    versions: z.array(VersionSummarySchema),
    comments: z.array(DraftCommentSchema),
    note: z.string().describe("How to read the comments."),
  }),
  auth: read,
  http: { method: "GET", path: "/v1/mirror/drafts/{id}", params: ["id"], query: ["version"] },
  mcp: { name: "get_draft", title: "Read a draft", readOnly: true, destructive: false },
  async execute({ input, repos }) {
    const current = await repos.drafts.get(input.id);
    if (!current) throw new AppError("not_found", "There is no draft with that id. list_drafts shows them.");
    let draft = current;
    if (input.version !== undefined && input.version !== current.version) {
      const kept = await repos.drafts.version(current.id, input.version);
      if (!kept) throw new AppError("not_found", `Version ${input.version} of that draft isn't kept. versions lists the ones that are.`);
      draft = { ...current, ...kept, id: current.id, updatedAt: kept.at };
    }
    const [versions, comments] = await Promise.all([repos.drafts.versions(current.id), repos.drafts.comments(current.id)]);
    return {
      draft: {
        id: draft.id,
        title: draft.title,
        status: draft.status,
        body: draft.body,
        link: draft.link,
        tags: draft.tags,
        agent: draft.agent,
        runId: draft.runId,
        version: draft.version,
        createdAt: draft.createdAt,
        updatedAt: draft.updatedAt,
      },
      currentVersion: current.version,
      versions,
      comments,
      note: COMMENTS_NOTE,
    };
  },
});

export const commentOnDraft = op.define({
  id: "mirror.commentOnDraft",
  description:
    "The owner's comment on a draft, from their own page only: on the version they read (the current one when left out). Agents read " +
    "it with get_draft. Assistants can't comment for the owner.",
  input: z.object({
    id: RecordId.describe("The draft."),
    body: z.string().trim().min(1).max(DRAFT_LIMITS.comment),
    version: z.coerce.number().int().min(1).optional().describe("The version the owner read."),
  }),
  output: z.object({ comment: DraftCommentSchema }),
  auth: comment,
  changes: ["briefs"],
  http: { method: "POST", path: "/v1/mirror/drafts/{id}/comments", params: ["id"], body: ["body", "version"], successStatus: 201 },
  async execute({ input, repos }) {
    const draft = await repos.drafts.get(input.id);
    if (!draft) throw new AppError("not_found", "That draft is gone.");
    const version = input.version ?? draft.version;
    if (version > draft.version) throw AppError.invalid("That draft has no such version yet.");
    const saved: DraftComment = {
      id: crypto.randomUUID(),
      draftId: draft.id,
      version,
      body: input.body,
      createdAt: new Date().toISOString(),
      addressedVersion: null,
      addressedAt: null,
    };
    if (!(await repos.drafts.addComment(saved))) throw new AppError("not_found", "That draft is gone.");
    await repos.drafts.prune(draft.id);
    return { comment: saved };
  },
});

export const draftOperations = [saveDraft, listDrafts, getDraft, commentOnDraft];
