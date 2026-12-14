// The owner's review of memory and department definitions: what changed and
// undoing it, and the choice of whether agents' changes apply at once (the
// default) or wait for approval. All of it is the page session's alone: no kit
// token, connector, MCP tool or owner key can read the history, undo a change
// or change the choice.
import { z } from "@hono/zod-openapi";
import { ownerOnly } from "../ops/core.ts";
import { AppError } from "../errors.ts";
import {
  CHANGE_VIAS,
  changeKeys,
  definitionKeys,
  definitionStateOf,
  definitionUndoProblem,
  DefinitionStateSchema,
  MEMORY_MODES,
  MemoryStateSchema,
  pastRefusals,
  stateBefore,
  stateOf,
  undoProblem,
} from "../models/memory-changes.ts";
import { MIRROR_LIMITS, type InboxItem, type InboxStatus } from "../models/mirror.ts";
import type { Repos } from "../repos.ts";
import { op } from "./kit.ts";
import { logMemory } from "./memory-log.ts";
import { answerTo, ensureMemoryRoom, ensurePinRoom, recordPastRejections, saveDefinition, saveMemory } from "./memory-store.ts";
import { Cursor, decodeCursor, encodeCursor, Limit, RecordId, Timestamp } from "./schemas.ts";

const see = ownerOnly({ permissions: ["mirror:read"], http: ["session"] });
const decide = ownerOnly({ permissions: ["mirror:write"], http: ["session"] });

const State = MemoryStateSchema.describe("The memory's words, where it applies, whether it is pinned and whether it is forgotten.");
export const MemoryChangeSchema = z.object({
  id: z.string(),
  at: Timestamp,
  memoryId: z.string(),
  before: State.nullable().describe("Null when the change created the memory."),
  after: State,
  via: z.enum(CHANGE_VIAS),
  source: z.string(),
  agent: z.string().describe("The department that declared it made the change, employee-0, owner, or empty."),
  runId: z.string().nullable(),
  reason: z.string(),
  undoneAt: z.string().nullable(),
});

export const listMemoryChanges = op.define({
  id: "mirror.listMemoryChanges",
  description: "What changed in memory, newest first, each with the memory before and after. From the approval page only.",
  input: z.object({
    since: Timestamp.describe("Only changes made at or after this time."),
    limit: Limit.optional(),
    cursor: Cursor.optional(),
  }),
  output: z.object({
    changes: z.array(
      MemoryChangeSchema.extend({
        run: z
          .object({ id: z.string(), agent: z.string(), job: z.string(), threadUrl: z.string() })
          .nullable()
          .describe("The run it happened in, when the call named one that is still kept."),
      }),
    ),
    nextCursor: z.string().nullable(),
  }),
  auth: see,
  http: { method: "GET", path: "/v1/mirror/memory-changes", query: ["since", "limit", "cursor"] },
  async execute({ input, repos }) {
    const limit = input.limit ?? 50,
      offset = decodeCursor(input.cursor);
    const { changes, hasMore } = await repos.mirror.changes.list({ since: input.since, limit, offset });
    return { changes, nextCursor: hasMore ? encodeCursor(offset + limit) : null };
  },
});

export const undoMemoryChange = op.define({
  id: "mirror.undoMemoryChange",
  description:
    "Puts a memory back as it was before one change, from the approval page only. Refused, with the reason, when the memory changed again since. " +
    "Assistants can't undo, and can't make the same change again without the owner's approval.",
  input: z.object({ id: RecordId.describe("The change.") }),
  output: z.object({ change: MemoryChangeSchema }),
  auth: decide,
  changes: ["memory"],
  http: { method: "POST", path: "/v1/mirror/memory-changes/{id}/undo", params: ["id"] },
  async execute({ input, repos }) {
    const change = await repos.mirror.changes.get(input.id);
    if (!change) throw new AppError("not_found", "This change is no longer in the history.");
    if (change.undoneAt) return { change };
    const memory = await repos.mirror.memories.get(change.memoryId);
    const problem = undoProblem(change, memory && stateOf(memory));
    if (problem !== null || !memory) throw new AppError("conflict", problem ?? "This memory is gone.");
    const target = stateBefore(change);
    if (!target.deleted) {
      if (memory.deletedAt) await ensureMemoryRoom(repos);
      if (target.pinned && (memory.deletedAt || !memory.pinned || memory.namespace !== target.namespace))
        await ensurePinRoom(repos, target.namespace);
    }
    // A no to what the change did and a yes to what it puts back, landing with the restored memory or not at all.
    const answers = [
      await answerTo(changeKeys(memory.id, change.before, change.after), "undone"),
      await answerTo(changeKeys(memory.id, change.after, target), "lifted"),
    ];
    const at = new Date().toISOString();
    const { deleted, ...fields } = target;
    const next = { ...memory, ...fields, deletedAt: deleted ? at : null, updatedAt: at };
    const context = { via: "undo" as const, source: "owner", agent: "owner", runId: null, reason: "" };
    await saveMemory(repos, memory, next, context, { undoes: change.id, answers });
    await logMemory(repos, {
      op: "reject",
      agent: "owner",
      memoryIds: [memory.id],
      outcome: `undo:${change.id}`,
      reason: "The owner undid this change.",
    });
    return { change: { ...change, undoneAt: at } };
  },
});

const Definition = DefinitionStateSchema.describe("The department's definition: what it does, its prompt, how it runs and its routines.");
export const DefinitionChangeSchema = z.object({
  id: z.string(),
  at: Timestamp,
  name: z.string().describe("The department."),
  before: Definition.nullable().describe("Null when the change created the department."),
  after: Definition.nullable().describe("Null when the change retired the department."),
  via: z.enum(CHANGE_VIAS),
  source: z.string(),
  agent: z.string().describe("The department that declared it made the change, employee-0, owner, or empty."),
  runId: z.string().nullable(),
  reason: z.string(),
  undoneAt: z.string().nullable(),
});

export const listDefinitionChanges = op.define({
  id: "mirror.listDefinitionChanges",
  description:
    "What changed in the department definitions, newest first, each with the definition before and after. From the approval page only.",
  input: z.object({
    since: Timestamp.describe("Only changes made at or after this time."),
    limit: Limit.optional(),
    cursor: Cursor.optional(),
  }),
  output: z.object({ changes: z.array(DefinitionChangeSchema), nextCursor: z.string().nullable() }),
  auth: see,
  http: { method: "GET", path: "/v1/mirror/definition-changes", query: ["since", "limit", "cursor"] },
  async execute({ input, repos }) {
    const limit = input.limit ?? 50,
      offset = decodeCursor(input.cursor);
    const { changes, hasMore } = await repos.mirror.definitionChanges.list({ since: input.since, limit, offset });
    return { changes, nextCursor: hasMore ? encodeCursor(offset + limit) : null };
  },
});

export const undoDefinitionChange = op.define({
  id: "mirror.undoDefinitionChange",
  description:
    "Puts a department back as it was before one change (or retires one a change created, or brings back one a change retired), from the " +
    "approval page only. Refused, with the reason, when the department changed again since. Assistants can't undo, and the same change from " +
    "an assistant is dropped afterwards.",
  input: z.object({ id: RecordId.describe("The change.") }),
  output: z.object({ change: DefinitionChangeSchema }),
  auth: decide,
  changes: ["agents"],
  http: { method: "POST", path: "/v1/mirror/definition-changes/{id}/undo", params: ["id"] },
  async execute({ input, repos }) {
    const change = await repos.mirror.definitionChanges.get(input.id);
    if (!change) throw new AppError("not_found", "This change is no longer in the history.");
    if (change.undoneAt) return { change };
    const current = await repos.mirror.agents.get(change.name);
    const problem = definitionUndoProblem(change, current && definitionStateOf(current));
    if (problem !== null) throw new AppError("conflict", problem);
    const target = change.before;
    if (target && !current && (await repos.mirror.agents.count()) >= MIRROR_LIMITS.agents)
      throw new AppError("conflict", "The Mirror has reached its department limit. Retire one first.");
    // A no to what the change did and a yes to what it puts back, landing with the restored definition or not at all.
    const answers = [
      await answerTo(definitionKeys(change.name, change.after), "undone"),
      await answerTo(definitionKeys(change.name, target), "lifted"),
    ];
    const at = new Date().toISOString();
    const context = { via: "undo" as const, source: "owner", agent: "owner", runId: null, reason: "" };
    const next = target && { name: change.name, ...target, updatedAt: at, version: (current?.version ?? 0) + 1 };
    if (!(await saveDefinition(repos, change.name, current, next, context, { undoes: change.id, answers })))
      throw new AppError("conflict", "This department changed while it was being put back. Look again and retry.");
    await logMemory(repos, {
      op: "reject",
      agent: "owner",
      outcome: `undo:${change.id}`,
      reason: `The owner undid a change to the ${change.name} department.`,
    });
    return { change: { ...change, undoneAt: at } };
  },
});

const ModeOutput = z.object({
  mode: z
    .enum(MEMORY_MODES)
    .describe("auto (the default): agents' changes apply at once and the owner can undo them. approve: they wait in the inbox."),
});

export const getMemoryMode = op.define({
  id: "mirror.getMemoryMode",
  description: "Whether agents' memory changes apply at once (the default) or wait for the owner's approval. From the approval page only.",
  input: z.object({}),
  output: ModeOutput,
  auth: see,
  http: { method: "GET", path: "/v1/mirror/memory-mode" },
  async execute({ repos }) {
    return { mode: await repos.mirror.settings.memoryMode() };
  },
});

// Rejections made before answers were kept are read back when the owner turns auto on: the newest of each, within one
// request's D1 query limit.
const PAST_PAGES = 4;
const PAST_PAGE_SIZE = 200;
const PAST_KEYS = 600;

async function decided(repos: Repos, status: InboxStatus) {
  const items: InboxItem[] = [];
  for (let page = 0; page < PAST_PAGES; page++) {
    const found = await repos.mirror.inbox.list(status, PAST_PAGE_SIZE, page * PAST_PAGE_SIZE);
    items.push(...found.items);
    if (!found.hasMore) break;
  }
  return items;
}

export const setMemoryMode = op.define({
  id: "mirror.setMemoryMode",
  description:
    "The owner's choice of whether agents' memory changes apply at once (the default) or wait for approval, from the approval page only. " +
    "It applies from now on: proposals already waiting stay in the inbox for the owner to decide.",
  input: z.object({ mode: z.enum(MEMORY_MODES) }),
  output: ModeOutput,
  auth: decide,
  changes: ["settings"],
  http: { method: "POST", path: "/v1/mirror/memory-mode", body: ["mode"] },
  async execute({ input, repos }) {
    if ((await repos.mirror.settings.memoryMode()) === input.mode) return { mode: input.mode };
    if (input.mode === "auto") {
      const rejected = await decided(repos, "rejected");
      if (rejected.length) {
        const keys = pastRefusals([...rejected, ...(await decided(repos, "approved"))], PAST_KEYS);
        if (keys.length) await recordPastRejections(repos, keys);
      }
    }
    await repos.mirror.settings.setMemoryMode(input.mode);
    await logMemory(repos, {
      op: "approve",
      agent: "owner",
      outcome: `memory-mode:${input.mode}`,
      reason: input.mode === "auto" ? "Memory changes now apply at once." : "Memory changes now wait for approval.",
    });
    return { mode: input.mode };
  },
});

export const memoryChangeOperations = [
  listMemoryChanges,
  undoMemoryChange,
  listDefinitionChanges,
  undoDefinitionChange,
  getMemoryMode,
  setMemoryMode,
];
