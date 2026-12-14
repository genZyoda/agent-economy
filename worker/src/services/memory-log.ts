// The memory audit log: one row each time memory is injected at session
// start, recalled, remembered, reinforced, rejected or deduplicated, proposed,
// approved, archived, or reported missing by the gardener. It is how the owner
// (and the gardener) can see whether memory is working. Capped at
// MIRROR_LIMITS.memoryLog rows; the oldest are pruned.
import { z } from "@hono/zod-openapi";
import { ownerOnly } from "../ops/core.ts";
import {
  clip,
  MEMORY_LOG_OPS,
  MEMORY_TYPES,
  memoryIdsOf,
  memoryRef,
  MIRROR_LIMITS,
  type MemoryLogEntry,
  type MemoryRef,
} from "../models/mirror.ts";
import type { Repos } from "../repos.ts";
import { op } from "./kit.ts";
import { agentLabel, resolveAs, resolveRun, RunIdInput } from "./scope.ts";
import { As, Cursor, decodeCursor, encodeCursor, Flag, Limit, Namespace, RecordId, SessionId, Timestamp } from "./schemas.ts";

/**
 * Pruning finds the cap's cutoff by stepping through the newest rows, which D1 bills as rows read, so it runs on
 * about one write in this many rather than on every one. Between prunes the log can hold this many rows over the cap.
 */
export const LOG_PRUNE_EVERY = 50;

/** Writes one memory log row; now and then prunes the log back to its cap. */
export async function logMemory(
  repos: Repos,
  entry: Pick<MemoryLogEntry, "op"> & Partial<Omit<MemoryLogEntry, "id" | "at" | "op">>,
  prune = Math.random() < 1 / LOG_PRUNE_EVERY,
): Promise<void> {
  await repos.mirror.memoryLog.insert({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    op: entry.op,
    sessionId: clip(entry.sessionId ?? "", 200),
    agent: clip(entry.agent ?? "", 80),
    memoryIds: [...new Set(entry.memoryIds ?? [])].slice(0, 200),
    query: clip(entry.query ?? "", 2000),
    outcome: clip(entry.outcome ?? "", 200),
    reason: clip(entry.reason ?? "", 1000),
    runId: entry.runId ?? null,
    namespaces: [...new Set(entry.namespaces ?? [])].slice(0, 12),
    harness: clip(entry.harness ?? "", 40),
    repo: clip(entry.repo ?? "", 80),
    source: clip(entry.source ?? "", 20),
    traffic: clip(entry.traffic ?? "", 20),
    contextChars: entry.contextChars ?? null,
  });
  if (prune) await repos.mirror.memoryLog.prune(MIRROR_LIMITS.memoryLog);
}

export const MemoryLogEntrySchema = z.object({
  id: z.string(),
  at: Timestamp,
  op: z.enum(MEMORY_LOG_OPS),
  sessionId: z.string(),
  agent: z.string(),
  memoryIds: z.array(z.string()),
  query: z.string(),
  outcome: z.string(),
  reason: z.string(),
  runId: z.string().nullable().describe("The run this happened in, when the call passed one; null for session-start injection."),
  namespaces: z
    .array(z.string())
    .describe("The namespaces an inject or recall asked for, after defaults; empty for other operations and for older entries."),
  harness: z.string().describe("For an injection: the engine the session ran in; empty otherwise."),
  repo: z.string().describe("For an injection: the repository the session ran in; empty otherwise."),
  source: z.string().describe("For an injection: how the session started (startup, resume, clear, compact); empty otherwise."),
  traffic: z.string().describe("For an injection: eval or test when the engine was told so; empty for real use."),
  contextChars: z.number().int().nullable().describe("For an injection: the characters of context it added."),
});

/** What a log entry's memory ids stand for: namespace, type, pinned state and first line, or namespace and id alone when private. */
export const MemoryRefSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("shown"),
    id: z.string(),
    namespace: z.string(),
    type: z.enum(MEMORY_TYPES),
    pinned: z.boolean(),
    firstLine: z.string(),
    forgotten: z.boolean(),
  }),
  z.object({ kind: z.literal("private"), id: z.string(), namespace: z.string() }),
]);

/** The memories these entries name, each as a reference; ids that no longer exist, or past the cap, are left out. */
export async function memoryRefsFor(repos: Repos, entries: readonly Pick<MemoryLogEntry, "memoryIds">[]): Promise<MemoryRef[]> {
  return (await repos.mirror.memories.byIds(memoryIdsOf(entries))).map(memoryRef);
}

/** A point in time from a caller, as the log stores it (UTC): anything that isn't one is refused, never quietly matched against nothing. */
const Instant = z.iso
  .datetime({ offset: true })
  .max(40)
  .transform((value) => new Date(value).toISOString());

const read = ownerOnly({ permissions: ["mirror:read"], http: ["session", "oauth"], mcp: ["oauth"] });
const write = ownerOnly({ permissions: ["mirror:write"], http: ["session", "oauth"], mcp: ["oauth"] });

export const listMemoryLog = op.define({
  id: "mirror.listMemoryLog",
  description:
    "The memory audit log, newest first: every injection at session start, recall (with its query and the ids returned), remember, reinforce, " +
    "reject or dedupe (with the reason), proposal, approval or rejection, archive, and reported miss. Filter by op, agent, runId " +
    "(the activity a run's calls logged when they passed its id) or a time window (since, until). An inject or recall also says which " +
    "namespaces it asked for. memories=true adds what the ids on this page stand for (namespace, type, pinned state and first line; " +
    "private namespaces give the namespace and id alone).",
  input: z.object({
    op: z.enum(MEMORY_LOG_OPS).optional(),
    agent: z.string().trim().max(80).optional().describe("The declared department, employee-0 or owner."),
    runId: RecordId.optional().describe("Only the activity logged under this run."),
    since: Instant.optional().describe("Only entries at or after this time (ISO 8601, with Z or an offset)."),
    until: Instant.optional().describe("Only entries before this time (ISO 8601, with Z or an offset)."),
    memories: Flag.optional().describe("Also return what the memory ids on this page stand for."),
    limit: Limit.optional(),
    cursor: Cursor.optional(),
  }),
  output: z.object({
    entries: z.array(MemoryLogEntrySchema),
    nextCursor: z.string().nullable(),
    memories: z.array(MemoryRefSchema).optional().describe("Only with memories=true."),
  }),
  auth: read,
  http: {
    method: "GET",
    path: "/v1/mirror/memory-log",
    query: ["op", "agent", "runId", "since", "until", "memories", "limit", "cursor"],
  },
  mcp: { name: "list_memory_log", title: "Read the memory log", readOnly: true, destructive: false },
  async execute({ input, repos }) {
    const limit = input.limit ?? 50,
      offset = decodeCursor(input.cursor);
    const { entries, hasMore } = await repos.mirror.memoryLog.list({
      op: input.op,
      agent: input.agent || undefined,
      runId: input.runId,
      since: input.since,
      until: input.until,
      limit,
      offset,
    });
    const nextCursor = hasMore ? encodeCursor(offset + limit) : null;
    if (!input.memories) return { entries, nextCursor };
    return { entries, nextCursor, memories: await memoryRefsFor(repos, entries) };
  },
});

export const logMissed = op.define({
  id: "mirror.logMissed",
  description:
    "For the gardener: record something that should have been saved to memory and wasn't (or was saved but not found when it was needed), " +
    "with why it was missed. It counts toward the week's misses in mirror_metrics. It stores nothing in memory: propose the memory too.",
  input: z.object({
    what: z.string().trim().min(1).max(2000).describe("What should have been remembered, in one statement."),
    reason: z.string().trim().min(1).max(1000).describe("Why it was missed: never saved, saved in the wrong namespace, not recalled, …"),
    namespace: Namespace.optional().describe("Where it belongs."),
    memoryIds: z.array(RecordId).max(20).optional().describe("Related memories, e.g. one that existed but wasn't recalled."),
    sessionId: SessionId.optional(),
    as: As.optional(),
    runId: RunIdInput,
  }),
  output: z.object({ logged: z.boolean() }),
  auth: write,
  changes: [],
  http: {
    method: "POST",
    path: "/v1/mirror/memory-log/missed",
    body: ["what", "reason", "namespace", "memoryIds", "sessionId", "as", "runId"],
    successStatus: 201,
  },
  mcp: { name: "log_missed", title: "Log a memory miss", readOnly: false, destructive: false },
  async execute({ input, actor, repos }) {
    await resolveAs(repos, input.as);
    const runId = await resolveRun(repos, input.runId, input.as, input.sessionId);
    await logMemory(repos, {
      op: "missed",
      runId,
      sessionId: input.sessionId,
      agent: agentLabel(actor, input.as),
      memoryIds: input.memoryIds,
      query: input.what,
      outcome: input.namespace ?? "",
      reason: input.reason,
    });
    return { logged: true };
  },
});

export const memoryLogOperations = [listMemoryLog, logMissed];
