// How memory and department definitions are written: every change to a memory
// or a department goes through here, so each one lands with its history entry
// (what it was before and after, by whom, in which run and why) and the owner's
// own changes lift anything they refused earlier. Shared by the memory,
// department, brief and history operations.
import { AppError } from "../errors.ts";
import {
  changeKeys,
  definitionKeys,
  definitionStateOf,
  HISTORY_DAYS,
  sameDefinition,
  type DefinitionChange,
  refusalHolds,
  sameState,
  stateOf,
  type ChangeVia,
  type MemoryChange,
  type MemoryMode,
  type RefusalState,
} from "../models/memory-changes.ts";
import {
  clip,
  EPISODE_TYPE,
  episodeProblem,
  MIRROR_LIMITS,
  UNPINNABLE_TYPES,
  type AgentDefinition,
  type Memory,
} from "../models/mirror.ts";
import type { Answer } from "../repositories/mirror.ts";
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

/**
 * The owner's answer to what these keys assert: a no (`undone`, `rejected`) or a later yes (`lifted`). It is never written
 * on its own: it goes in with the memory write or the decision that gives it, so one can't land without the other.
 */
export const answerTo = async (keys: readonly string[], state: RefusalState): Promise<Answer> => ({ keys: await hashed(keys), state });

/** After an answer landed: now and then the oldest are pruned. */
export async function pruneAnswers(repos: Repos): Promise<void> {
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

/** The owner making or approving a change says yes to it, which lifts their earlier no. */
const yesIn = async (change: MemoryChange): Promise<Answer[]> =>
  change.via === "owner" || change.via === "approved"
    ? [await answerTo(changeKeys(change.memoryId, change.before, change.after), "lifted")]
    : [];

/** After a change landed: now and then the history, and the answers when it gave any, are pruned. */
async function tidy(repos: Repos, answers: readonly Answer[]) {
  if (answers.length) await pruneAnswers(repos);
  if (Math.random() < 1 / HISTORY_PRUNE_EVERY) await repos.mirror.changes.prune(keptSince(), MIRROR_LIMITS.memoryChanges);
}

/**
 * Refuses what no memory may become, whoever asks: a pinned episode (it would load into every session) or an episode
 * that isn't one dated sentence. Checked here because every write passes through this file.
 */
export function ensureValidShape(memory: Pick<Memory, "type" | "body" | "pinned">) {
  if (memory.pinned && UNPINNABLE_TYPES.includes(memory.type))
    throw AppError.invalid("Episodes are never pinned: they are recalled by recency, never loaded into every session.");
  if (memory.type === EPISODE_TYPE) {
    const problem = episodeProblem(memory.body);
    if (problem) throw AppError.invalid(problem);
  }
}

/**
 * Saves a change to the memory as it was read in `before`, refused if it changed since. Only an approval (or a change
 * applied in its place) passes `fromProposal`; every other change clears the mark. `undoes`: the history entry it
 * reverses. `answers`: what else it answers, recorded only if it lands.
 */
export async function saveMemory(
  repos: Repos,
  before: Memory,
  next: Memory,
  context: ChangeContext,
  options: { fromProposal?: string; undoes?: string; answers?: readonly Answer[] } = {},
): Promise<Memory> {
  const after = { ...next, appliedFrom: options.fromProposal ?? null };
  if (!next.deletedAt) ensureValidShape(after);
  const change = sameState(stateOf(before), stateOf(after)) ? undefined : changeOf(before, after, context);
  const answers = change ? [...(options.answers ?? []), ...(await yesIn(change))] : [];
  if (await repos.mirror.memories.replace(after, before.version, change, { undoes: options.undoes, answers })) {
    if (change) await tidy(repos, answers);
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
  ensureValidShape(fields);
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
  const answers = await yesIn(change);
  if (!(await repos.mirror.memories.insert(memory, change, answers)))
    throw new AppError("conflict", "A memory with this ID already exists.");
  await tidy(repos, answers);
  return memory;
}

/**
 * Saves a department's definition as it was read in `existing` (null: a new or retired name), or retires it (`next`
 * null), with its history entry, so the owner can review and undo it like a memory change. Refused if the department
 * changed since. `undoes`: the history entry it reverses. `answers`: what else it answers, recorded only if it lands.
 */
export async function saveDefinition(
  repos: Repos,
  name: string,
  existing: AgentDefinition | null,
  next: AgentDefinition | null,
  context: ChangeContext,
  options: { undoes?: string; answers?: readonly Answer[] } = {},
): Promise<boolean> {
  const before = existing && definitionStateOf(existing);
  const after = next && definitionStateOf(next);
  const at = nowIso();
  const change: DefinitionChange | undefined = sameDefinition(before, after)
    ? undefined
    : {
        id: crypto.randomUUID(),
        at,
        name,
        before,
        after,
        ...context,
        agent: clip(context.agent, 80),
        reason: clip(context.reason, 1000),
        undoneAt: null,
      };
  const yes =
    change && (context.via === "owner" || context.via === "approved") ? [await answerTo(definitionKeys(name, after), "lifted")] : [];
  const answers = change ? [...(options.answers ?? []), ...yes] : [];
  const saved = next
    ? await repos.mirror.agents.save(next, existing?.version ?? null, change, { undoes: options.undoes, answers })
    : await repos.mirror.agents.remove(name, at, change, { undoes: options.undoes, answers });
  if (saved && change) {
    if (answers.length) await pruneAnswers(repos);
    if (Math.random() < 1 / HISTORY_PRUNE_EVERY) await repos.mirror.definitionChanges.prune(keptSince(), MIRROR_LIMITS.memoryChanges);
  }
  return saved;
}
