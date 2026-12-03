// How memory is written: every change to a memory goes through here, so each
// one lands with its history entry (what it was before and after, by whom, in
// which run and why) and the owner's own changes lift anything they refused
// earlier. Shared by the memory, brief and history operations.
import { AppError } from "../errors.ts";
import {
  changeKeys,
  HISTORY_DAYS,
  refusalHolds,
  sameState,
  stateOf,
  type ChangeVia,
  type MemoryChange,
  type MemoryMode,
  type RefusalState,
} from "../models/memory-changes.ts";
import { clip, MIRROR_LIMITS, type Memory } from "../models/mirror.ts";
import type { Repos } from "../repos.ts";

/** Who is changing a memory and why, for its history entry. */
export interface ChangeContext {
  via: ChangeVia;
  source: string;
  agent: string;
  runId: string | null;
  reason: string;
}

const nowIso = () => new Date().toISOString();

/** Like the memory log, the history is pruned on about one write in this many. */
const HISTORY_PRUNE_EVERY = 50;

/** Forgotten memories older than the Trash keeps them, and history entries of the same age, are deleted for good. */
export const keptSince = () => new Date(Date.now() - HISTORY_DAYS * 86_400_000).toISOString();

async function hashed(keys: readonly string[]): Promise<string[]> {
  const digests = [...new Set(keys)].map(async (key) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  });
  return Promise.all(digests);
}

/** Records the owner's answer to what these keys assert: a no (`undone`, `rejected`) or a later yes (`lifted`). */
export async function recordAnswer(repos: Repos, keys: readonly string[], state: RefusalState): Promise<void> {
  if (!keys.length) return;
  await repos.mirror.refusals.set(await hashed(keys), state, nowIso());
  if (Math.random() < 1 / HISTORY_PRUNE_EVERY) await repos.mirror.refusals.prune(MIRROR_LIMITS.refusals);
}

/** Records rejections made before answers were kept, leaving any answer already recorded alone. */
export const recordPastRejections = async (repos: Repos, keys: readonly string[]) =>
  repos.mirror.refusals.addPast(await hashed(keys), nowIso());

/** Whether the owner's last word on any of these keys was no. */
export async function wasRefused(repos: Repos, mode: MemoryMode, keys: readonly string[]): Promise<boolean> {
  if (!keys.length) return false;
  return (await repos.mirror.refusals.states(await hashed(keys))).some((state) => refusalHolds(state, mode));
}

function changeOf(before: Memory | null, after: Memory, context: ChangeContext): MemoryChange {
  return {
    id: crypto.randomUUID(),
    at: nowIso(),
    memoryId: after.id,
    before: before && stateOf(before),
    after: stateOf(after),
    ...context,
    agent: clip(context.agent, 80),
    reason: clip(context.reason, 1000),
    undoneAt: null,
  };
}

/** After a change landed: the owner saying yes lifts their earlier no, and now and then the history is pruned. */
async function settle(repos: Repos, change: MemoryChange) {
  if (change.via === "owner" || change.via === "approved")
    await recordAnswer(repos, changeKeys(change.memoryId, change.before, change.after), "lifted");
  if (Math.random() < 1 / HISTORY_PRUNE_EVERY) await repos.mirror.changes.prune(keptSince(), MIRROR_LIMITS.memoryChanges);
}

/**
 * Saves a change to the memory as it was read in `before`, refused if it changed since. Only an approval (or a change
 * applied in its place) passes `fromProposal`; every other change clears the mark. `undoes`: the history entry it reverses.
 */
export async function saveMemory(
  repos: Repos,
  before: Memory,
  next: Memory,
  context: ChangeContext,
  options: { fromProposal?: string; undoes?: string } = {},
): Promise<Memory> {
  const after = { ...next, appliedFrom: options.fromProposal ?? null };
  const change = sameState(stateOf(before), stateOf(after)) ? undefined : changeOf(before, after, context);
  if (await repos.mirror.memories.replace(after, before.version, change, options.undoes)) {
    if (change) await settle(repos, change);
    return { ...after, version: before.version + 1 };
  }
  const current = await repos.mirror.memories.get(after.id);
  if (!current) throw new AppError("not_found", "Memory not found.");
  throw AppError.conflict(current.version, "This memory changed since you last read it. Read it again and retry.");
}

/** Counts the owner saying something memory already holds. Nothing it says changes, so it isn't in the history. */
export async function reinforce(repos: Repos, memory: Memory): Promise<Memory> {
  const at = nowIso();
  const next = { ...memory, reinforcements: memory.reinforcements + 1, lastReinforcedAt: at, updatedAt: at };
  return saveMemory(repos, memory, next, { via: "direct", source: "", agent: "", runId: null, reason: "" });
}

export async function ensurePinRoom(repos: Repos, namespace: string) {
  if ((await repos.mirror.memories.countPinned(namespace)) >= MIRROR_LIMITS.pinnedPerNamespace)
    throw new AppError("conflict", `"${namespace}" already has ${MIRROR_LIMITS.pinnedPerNamespace} pinned memories. Unpin one first.`);
}

export async function ensureMemoryRoom(repos: Repos) {
  if ((await repos.mirror.memories.count()) >= MIRROR_LIMITS.memories)
    throw new AppError("conflict", "The Mirror has reached its memory limit.");
}

/** Stores a new memory. Its source and agent are the context's. */
export async function createMemory(
  repos: Repos,
  fields: { namespace: string; type: Memory["type"]; body: string; pinned: boolean; sourceBriefId?: string | null },
  context: ChangeContext,
  id?: string,
  fromProposal: string | null = null,
): Promise<Memory> {
  await Promise.all([ensureMemoryRoom(repos), fields.pinned ? ensurePinRoom(repos, fields.namespace) : undefined]);
  const at = nowIso();
  const memory: Memory = {
    id: id ?? crypto.randomUUID(),
    ...fields,
    source: context.source,
    agent: context.agent,
    sourceBriefId: fields.sourceBriefId ?? null,
    reinforcements: 0,
    lastReinforcedAt: null,
    lastUsedAt: null,
    appliedFrom: fromProposal,
    createdAt: at,
    updatedAt: at,
    deletedAt: null,
    version: 1,
  };
  const change = changeOf(null, memory, context);
  if (!(await repos.mirror.memories.insert(memory, change))) throw new AppError("conflict", "A memory with this ID already exists.");
  await settle(repos, change);
  return memory;
}
