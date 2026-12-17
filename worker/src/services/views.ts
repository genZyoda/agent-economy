// Views: the owner's own pages, stored as data (models/views.ts). Agents save
// and remove a view's definition over MCP; every change is kept with what the
// view was before, and the owner undoes one from the view's page (their
// session only). Reading a view gathers what its parts select, for the page
// to draw. The Worker never runs anything a view says: it reads records.
import { z } from "@hono/zod-openapi";
import { ownerOnly } from "../ops/core.ts";
import { AppError } from "../errors.ts";
import { EMPLOYEE_0 } from "../models/departments.ts";
import {
  draftsFor,
  sameDefinition,
  undoable,
  VIEW_LIMITS,
  VIEW_NAME,
  ViewDefinitionSchema,
  type View,
  type ViewChange,
  type ViewDefinition,
} from "../models/views.ts";
import type { Repos } from "../repos.ts";
import { op } from "./kit.ts";
import { DraftCommentSchema, DraftSchema } from "./drafts.ts";
import { agentLabel, resolveAs, resolveRun } from "./scope.ts";
import { As, RecordId, SessionId, Timestamp, Version } from "./schemas.ts";

const Name = z
  .string()
  .trim()
  .toLowerCase()
  .regex(VIEW_NAME, "Use a short lowercase name such as blog-drafts; it becomes the page's address, /views/<name>.");

export const ViewSchema = z.object({
  name: z.string(),
  definition: ViewDefinitionSchema,
  version: z.number().int(),
  agent: z.string().describe("Who saved it last."),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});

const ViewChangeSchema = z.object({
  id: z.string(),
  at: Timestamp,
  agent: z.string(),
  runId: z.string(),
  made: z.boolean().describe("The change made the view."),
  removed: z.boolean().describe("The change removed the view."),
  undoes: z.string().describe("The change this one undid, or empty."),
  undoneAt: z.string().nullable(),
  undoable: z.boolean().describe("The owner can undo it now: it is the newest change and the view is still as it left it."),
});

const read = ownerOnly({ permissions: ["mirror:read"], http: ["session", "oauth"], mcp: ["oauth"] });
const write = ownerOnly({ permissions: ["mirror:write"], http: ["session", "oauth"], mcp: ["oauth"] });
// Reading a view with what it shows is for the page that draws it (and clients over HTTP); agents read definitions with list_views.
const readPage = ownerOnly({ permissions: ["mirror:read"], http: ["session", "oauth"] });
// Undo is the owner's, like undoing a memory change: their page's session only.
const undo = ownerOnly({ permissions: ["mirror:write"], http: ["session"] });

const RunLink = {
  runId: RecordId.optional().describe("The run you are working in (your brief's run id); it must belong to the department you act as."),
  as: As.optional(),
  sessionId: SessionId.optional(),
};

/** A view's change as listed: whether it made or removed the view, and whether the owner can undo it now. */
const changeSummary = (change: ViewChange, newest: ViewChange | undefined, current: ViewDefinition | null) => ({
  id: change.id,
  at: change.at,
  agent: change.agent,
  runId: change.runId,
  made: change.before === null,
  removed: change.after === null,
  undoes: change.undoes,
  undoneAt: change.undoneAt,
  undoable: undoable(change, newest, current),
});

/** Writes a view (or removes it, with `next` null) with its change; a view that moved meanwhile is a conflict. */
async function writeView(
  repos: Repos,
  current: View | null,
  next: ViewDefinition | null,
  by: { name: string; agent: string; runId: string; undoes?: string },
): Promise<ViewChange> {
  const change: ViewChange = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    name: by.name,
    before: current?.definition ?? null,
    after: next,
    agent: by.agent,
    runId: by.runId,
    undoes: by.undoes ?? "",
    undoneAt: null,
  };
  const written = await repos.views.write({
    name: by.name,
    next: next ? { definition: next, agent: by.agent } : null,
    expectedVersion: current?.version ?? null,
    change,
  });
  if (!written) {
    const now = await repos.views.get(by.name);
    throw AppError.conflict(now?.version ?? 0, "The view changed meanwhile. Read it again with list_views.");
  }
  await repos.views.pruneChanges();
  return change;
}

export const saveView = op.define({
  id: "mirror.saveView",
  description:
    "Make or change one of the owner's own views: a page of theirs, at /views/<name> and linked from their owner page, drawn from a fixed " +
    "set of parts. A drafts part shows drafts (filtered by tags and statuses, grouped by status or tag, with their text as a preview or " +
    "whole, and the owner's comments with a box to add one); a links part lists pages outside the back office (artifacts, docs) the owner " +
    "opens, never embedded; a note part is Markdown text. A view is data the page draws, never code. Make one only when the owner asked " +
    "for it. Every change is kept with what the view was before, and the owner can undo it from the view's page. To change a view, pass " +
    `the version you last read (list_views). At most ${VIEW_LIMITS.views} views.`,
  input: z.object({
    name: Name,
    definition: ViewDefinitionSchema,
    expectedVersion: Version.optional().describe("To change a view: the version you last read. Leave out to make a new one."),
    ...RunLink,
  }),
  output: z.object({ view: ViewSchema, saved: z.boolean().describe("False when the definition was already this, so nothing changed.") }),
  auth: write,
  changes: ["settings"],
  http: {
    method: "PUT",
    path: "/v1/mirror/views/{name}",
    params: ["name"],
    body: ["definition", "expectedVersion", "runId", "as", "sessionId"],
    // Up to three bytes a character, and room for the rest of the body.
    maxBodyBytes: VIEW_LIMITS.definitionChars * 3 + 8_000,
  },
  mcp: { name: "save_view", title: "Save one of the owner's views", readOnly: false, destructive: false },
  async execute({ input, actor, repos }) {
    const department = await resolveAs(repos, input.as);
    const runId = (await resolveRun(repos, input.runId, input.as, input.sessionId)) ?? "";
    const agent = department?.name ?? (agentLabel(actor, undefined) || EMPLOYEE_0);
    const current = await repos.views.get(input.name);
    if (current && input.expectedVersion === undefined)
      throw AppError.conflict(current.version, `There is already a view named "${input.name}". Pass the version you read to change it.`);
    if (!current && input.expectedVersion !== undefined)
      throw new AppError("not_found", `There is no view named "${input.name}". Leave expectedVersion out to make it.`);
    if (current && input.expectedVersion !== current.version)
      throw AppError.conflict(current.version, `The view is at version ${current.version} now. Read it again with list_views.`);
    if (current && sameDefinition(current.definition, input.definition)) return { view: current, saved: false };
    if (!current && (await repos.views.count()) >= VIEW_LIMITS.views)
      throw new AppError("conflict", `The owner has ${VIEW_LIMITS.views} views already. Remove one first.`);
    const change = await writeView(repos, current, input.definition, { name: input.name, agent, runId });
    const view = await repos.views.get(input.name);
    if (!view) throw AppError.conflict(0, "The view changed meanwhile. Read it again with list_views.");
    return { view: { ...view, updatedAt: change.at }, saved: true };
  },
});

export const removeView = op.define({
  id: "mirror.removeView",
  description:
    "Remove one of the owner's views, on the owner's say. Its definition stays in the view's history, so the owner can bring it back with " +
    "Undo. Pass the version you last read (list_views).",
  input: z.object({ name: Name, expectedVersion: Version, ...RunLink }),
  output: z.object({ removed: z.boolean() }),
  auth: write,
  changes: ["settings"],
  http: { method: "DELETE", path: "/v1/mirror/views/{name}", params: ["name"], query: ["expectedVersion", "runId", "as", "sessionId"] },
  mcp: { name: "remove_view", title: "Remove one of the owner's views", readOnly: false, destructive: false },
  async execute({ input, actor, repos }) {
    const department = await resolveAs(repos, input.as);
    const runId = (await resolveRun(repos, input.runId, input.as, input.sessionId)) ?? "";
    const current = await repos.views.get(input.name);
    if (!current) throw new AppError("not_found", `There is no view named "${input.name}".`);
    if (input.expectedVersion !== current.version)
      throw AppError.conflict(current.version, `The view is at version ${current.version} now. Read it again with list_views.`);
    await writeView(repos, current, null, {
      name: input.name,
      agent: department?.name ?? (agentLabel(actor, undefined) || EMPLOYEE_0),
      runId,
    });
    return { removed: true };
  },
});

export const listViews = op.define({
  id: "mirror.listViews",
  description: "The owner's own views, by name, each with its definition and version. A fresh copy has none.",
  input: z.object({}),
  output: z.object({
    views: z.array(ViewSchema),
    removed: z
      .array(z.object({ name: z.string(), title: z.string(), at: Timestamp }))
      .describe("Views removed lately that the owner can still bring back from the view's page, newest first."),
  }),
  auth: read,
  http: { method: "GET", path: "/v1/mirror/views" },
  mcp: { name: "list_views", title: "List the owner's views", readOnly: true, destructive: false },
  async execute({ repos }) {
    const views = await repos.views.list();
    const names = new Set(views.map((v) => v.name));
    const removed = [];
    // Twice as many as kept, as some names were made again since; at most VIEW_LIMITS.views are listed.
    for (const { name, at } of await repos.views.removedNames(VIEW_LIMITS.views * 2)) {
      if (names.has(name) || removed.length >= VIEW_LIMITS.views) continue;
      const [newest] = await repos.views.changes(name, 1);
      // Only while the removal is still the view's newest change, so Undo on its page can bring it back.
      if (newest && newest.after === null && newest.undoneAt === null && !newest.undoes)
        removed.push({ name, title: newest.before?.title ?? name, at });
    }
    return { views, removed };
  },
});

export const readView = op.define({
  id: "mirror.readView",
  description:
    "One view with what its parts show: the drafts its drafts parts select, with their text and the owner's comments, and the view's " +
    "newest changes, each saying whether the owner can undo it now.",
  input: z.object({ name: Name }),
  output: z.object({
    view: ViewSchema.nullable().describe("Null once the view is removed; its changes still show, so the owner can undo the removal."),
    removed: z
      .object({ definition: ViewDefinitionSchema.nullable(), at: Timestamp })
      .nullable()
      .describe("For a removed view: the definition it had, and when it was removed."),
    changes: z.array(ViewChangeSchema),
    drafts: z.array(DraftSchema).describe("Every draft a part shows, changed most recently first."),
    comments: z.array(DraftCommentSchema),
  }),
  auth: readPage,
  http: { method: "GET", path: "/v1/mirror/views/{name}", params: ["name"] },
  async execute({ input, repos }) {
    const view = await repos.views.get(input.name);
    if (!view) {
      const changes = await repos.views.changes(input.name, VIEW_LIMITS.pageChanges);
      const newest = changes[0];
      if (!newest || newest.after !== null) throw new AppError("not_found", "There is no view by that name.");
      return {
        view: null,
        removed: { definition: newest.before, at: newest.at },
        changes: changes.map((change) => changeSummary(change, newest, null)),
        drafts: [],
        comments: [],
      };
    }
    const changes = await repos.views.changes(view.name, VIEW_LIMITS.pageChanges);
    const draftParts = view.definition.parts.flatMap((part) => (part.type === "drafts" ? [part] : []));
    const listed = draftParts.length ? await repos.drafts.list() : [];
    const ids = new Set(draftParts.flatMap((part) => draftsFor(part, listed).map((d) => d.id)));
    const order = new Map(listed.map((d, i) => [d.id, i]));
    const drafts = (ids.size ? await repos.drafts.many([...ids]) : []).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const wantComments = draftParts.some((part) => part.comments);
    const comments = wantComments && drafts.length ? await repos.drafts.commentsFor(drafts.map((d) => d.id)) : [];
    return {
      view,
      removed: null,
      changes: changes.map((change) => changeSummary(change, changes[0], view.definition)),
      drafts,
      comments,
    };
  },
});

export const undoViewChange = op.define({
  id: "mirror.undoViewChange",
  description:
    "Undo a change to one of the owner's views, from their page only: the view goes back to what it was before (made again if the change " +
    "removed it, removed if the change made it). Only the newest change to a view can be undone, while the view is still as it left it.",
  input: z.object({ id: RecordId }),
  output: z.object({ undone: z.boolean(), name: z.string(), exists: z.boolean().describe("Whether the view exists after the undo.") }),
  auth: undo,
  changes: ["settings"],
  http: { method: "POST", path: "/v1/mirror/view-changes/{id}/undo", params: ["id"] },
  async execute({ input, repos }) {
    const change = await repos.views.change(input.id);
    if (!change) throw new AppError("not_found", "That change isn't kept any more.");
    if (change.undoneAt) throw new AppError("conflict", "That change was already undone.");
    const current = await repos.views.get(change.name);
    const [newest] = await repos.views.changes(change.name, 1);
    if (!undoable(change, newest, current?.definition ?? null))
      throw new AppError("conflict", "The view changed after that. Undo its newest change first, or reload the page.");
    if (current === null && change.before === null) throw new AppError("conflict", "There is nothing to undo.");
    if (current === null && (await repos.views.count()) >= VIEW_LIMITS.views)
      throw new AppError("conflict", `You have ${VIEW_LIMITS.views} views already. Remove one before bringing this one back.`);
    await writeView(repos, current, change.before, { name: change.name, agent: "owner", runId: "", undoes: change.id });
    return { undone: true, name: change.name, exists: change.before !== null };
  },
});

export const viewOperations = [saveView, removeView, listViews, readView, undoViewChange];
