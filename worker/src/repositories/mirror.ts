// Owner-scoped storage for the Mirror: memories, the approval inbox, agent
// runs, captured conversation events, signals, department definitions, the
// memory audit log and the exchanges between departments.
// Drizzle only; every query is filtered by the verified owner.
import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  max,
  ne,
  notExists,
  notInArray,
  notLike,
  or,
  sum,
  type Column,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { Database } from "../db/client.ts";
import { contains } from "../db/operators.ts";
import {
  mirrorAgents,
  mirrorBriefs,
  mirrorDefinitionChanges,
  mirrorEvents,
  mirrorExchanges,
  mirrorInbox,
  mirrorMemories,
  mirrorMemoryChanges,
  mirrorMemoryLog,
  mirrorReactions,
  mirrorRefusals,
  mirrorRuns,
  mirrorSignals,
  owners,
} from "../db/schema.ts";
import { readBlocks } from "../models/brief-blocks.ts";
import { APPROVAL_MODES, DEPARTMENT_EFFORTS, DEPARTMENT_MODES, routinesOf, type Routine } from "../models/departments.ts";
import {
  DEFAULT_MEMORY_MODE,
  DefinitionStateSchema,
  MEMORY_MODES,
  MemoryStateSchema,
  type ChangeInRun,
  type DefinitionChange,
  type MemoryChange,
  type MemoryMode,
  type RefusalState,
} from "../models/memory-changes.ts";
import {
  addUsage,
  keywordsOf,
  MIRROR_LIMITS,
  NO_MATCHES,
  type AgentDefinition,
  BRIEF_SOURCE_TYPES,
  QUEUE_NEEDS,
  QUEUE_TIERS,
  type Brief,
  type BriefItem,
  type BriefKind,
  type BriefSource,
  type DepartmentUsage,
  type EventKind,
  type Exchange,
  type ExchangeStatus,
  type InboxItem,
  type InboxStatus,
  type Memory,
  type MemoryLogEntry,
  type MemoryLogOp,
  type MemoryLogStats,
  type MemoryType,
  type ReactionRecord,
  type Run,
  type RunStatus,
  type RunUpdate,
  FINISHED_RUN_STATUSES,
} from "../models/mirror.ts";

/** Which of a department's runs the heartbeat reads: the latest of each listed job, or (null) its latest of any job. */
export interface LatestRunsFor {
  agent: string;
  jobs: readonly string[] | null;
}
export interface LatestRun {
  agent: string;
  job: string;
  startedAt: string;
  status: RunStatus;
}

/** An inbox row as stored; the same shape the model reads. */
export type InboxRecord = InboxItem;

export interface EventRecord {
  id: string;
  harness: string;
  sessionId: string;
  kind: EventKind;
  agent: string;
  cwd: string;
  /** Session starts: the repository and the traffic (eval, test or "" for real use), when the kit said. */
  repo: string;
  traffic: string;
  text: string;
  at: string;
  receivedAt: string;
  processedAt: string | null;
}

export interface SignalRecord {
  id: string;
  source: string;
  metric: string;
  value: number | null;
  note: string;
  at: string;
}

export interface MemoryQuery {
  namespaces?: string[];
  type?: MemoryType;
  types?: readonly MemoryType[];
  pinned?: boolean;
  q?: string;
  deleted?: "exclude" | "only";
  limit: number;
  offset: number;
}

/** The owner's answer to what these (hashed) keys assert, stored in the same batch as the write that gives it. */
export interface Answer {
  keys: readonly string[];
  state: RefusalState;
}

export interface MirrorRepo {
  memories: {
    list(query: MemoryQuery): Promise<{ memories: Memory[]; hasMore: boolean }>;
    /** How many memories match the same filters, whatever the page. */
    countMatching(query: Omit<MemoryQuery, "limit" | "offset">): Promise<number>;
    get(id: string): Promise<Memory | null>;
    /** These memories, forgotten ones included, in a few queries however many ids there are. */
    byIds(ids: readonly string[]): Promise<Memory[]>;
    /** Live memories; forgotten ones don't count toward the limit. */
    count(): Promise<number>;
    countPinned(namespace: string): Promise<number>;
    findExact(namespace: string, body: string): Promise<Memory | null>;
    purgeDeleted(before: string): Promise<void>;
    /** Stores a new memory, its history entry and the answers it gives in one batch: all land, or (the id was taken) none. */
    insert(memory: Memory, change: MemoryChange, answers?: readonly Answer[]): Promise<boolean>;
    /**
     * Saves a memory if it is still at `expectedVersion`. A change's history entry and the answers it gives land in the
     * same batch, only when the memory did; `undoes` marks the entry it reverses. No change: only counters moved (a
     * reinforcement).
     */
    replace(
      memory: Memory,
      expectedVersion: number,
      change?: MemoryChange,
      also?: { undoes?: string; answers?: readonly Answer[] },
    ): Promise<boolean>;
    markUsed(ids: string[], at: string): Promise<void>;
    /**
     * Candidates for the newest `limit` live memories of one type in these namespaces, by the words' leading `YYYY-MM-DD`
     * (an episode's date, which sorts as text): every one dated on or after the date of the `limit`-th newest, so the
     * caller can break ties by when they were saved (models' byRecency) and slice. At most NEWEST_CANDIDATES.
     */
    newest(namespaces: readonly string[], type: MemoryType, limit: number): Promise<Memory[]>;
    stats(
      since: string,
    ): Promise<{ total: number; pinned: number; createdThisWeek: number; reinforcedThisWeek: number; usedThisWeek: number }>;
  };
  inbox: {
    list(status: InboxStatus | undefined, limit: number, offset: number): Promise<{ items: InboxRecord[]; hasMore: boolean }>;
    get(id: string): Promise<InboxRecord | null>;
    /** Items proposed in this run, newest first, pending and decided. */
    byRun(runId: string, limit: number): Promise<InboxRecord[]>;
    countPending(): Promise<number>;
    /** Mark a pending item as being decided; false when someone else got there first. */
    /** "fresh" for an unclaimed item, "reclaimed" when taking over a claim older than staleBefore, null otherwise. */
    claim(id: string, at: string, staleBefore: string): Promise<"fresh" | "reclaimed" | null>;
    /** Gives up this request's claim; a newer claim is left alone. */
    release(id: string, claim: string): Promise<void>;
    insert(item: InboxRecord): Promise<boolean>;
    /** Replaces a pending, unclaimed item's payload; false when it was decided or is being decided meanwhile. */
    refreshPayload(id: string, payload: Record<string, unknown>): Promise<boolean>;
    /**
     * Records the decision and the answer it gives, together, under this request's claim; false, with neither recorded,
     * when the claim was lost or the item was already decided.
     */
    decide(
      id: string,
      decision: { status: "approved" | "rejected"; note: string; resultId: string | null },
      claim: string,
      answer: Answer,
    ): Promise<boolean>;
    stats(since: string): Promise<{ pending: number; approvedThisWeek: number; rejectedThisWeek: number }>;
  };
  /** The history of memory changes the owner reviews. */
  changes: {
    get(id: string): Promise<MemoryChange | null>;
    /** Newest first, each with the run it happened in when that is still kept. */
    list(query: { since: string; limit: number; offset: number }): Promise<{ changes: ChangeInRun[]; hasMore: boolean }>;
    /**
     * Deletes changes made before `before`, and the oldest beyond the newest `keep`: of direct writes and of all others
     * separately, so many small edits can't push out a change that skipped approval.
     */
    prune(before: string, keep: number): Promise<void>;
  };
  /** What the owner turned down or undid, by hashed key. New answers are written with the memory write or decision that gives them. */
  refusals: {
    states(keys: readonly string[]): Promise<RefusalState[]>;
    /** Records rejections from before refusals were kept; a key with a newer answer is left alone. */
    addPast(keys: readonly string[], at: string): Promise<void>;
    /** Deletes the oldest beyond the newest `keep`. */
    prune(keep: number): Promise<void>;
  };
  /** The history of department definition changes the owner reviews. */
  definitionChanges: {
    get(id: string): Promise<DefinitionChange | null>;
    /** Newest first. */
    list(query: { since: string; limit: number; offset: number }): Promise<{ changes: DefinitionChange[]; hasMore: boolean }>;
    prune(before: string, keep: number): Promise<void>;
  };
  settings: {
    /**
     * The owner's choice. A copy made while `approve` was the default is moved to `auto` the first time it is read after
     * this version, once: from then on the stored choice is the owner's, and one who opts back into `approve` keeps it.
     */
    memoryMode(): Promise<MemoryMode>;
    /** Also records that the one-time move to auto has happened, so it never overrides the owner's own choice. */
    setMemoryMode(mode: MemoryMode): Promise<void>;
  };
  runs: {
    list(query: {
      agent?: string;
      status?: RunStatus;
      openDecisions?: boolean;
      /** Only these runs. */
      ids?: readonly string[];
      /** Only runs whose summary, question, answer or thread link contains this text (case-insensitive, literal). */
      mentions?: string;
      /** Only runs that started at or after this time. */
      startedSince?: string;
      /** Only runs that finished at or after this time, newest finished first. */
      finishedSince?: string;
      /** Only runs the owner answered at or after this time, newest answered first. */
      decidedSince?: string;
      limit: number;
      offset: number;
    }): Promise<{ runs: Run[]; hasMore: boolean }>;
    get(id: string): Promise<Run | null>;
    /** Records the session a run is working in, only while the run has none: the first session to name it keeps it. */
    attachSession(id: string, sessionId: string): Promise<void>;
    /** Stores a new run and the caller that started it; false when a run with that id already exists. */
    insert(run: Run, caller: string): Promise<boolean>;
    /**
     * Applies a later report to a run in one atomic batch, by the rules of `applyRunUpdate`: only the fields given
     * change, a finished run is never moved back to running or needs_decision, finishedAt is set once. Usage adds to the
     * totals in the same batch. Returns the run as stored, null when there is no such run, or "contended" when other
     * reports kept changing its usage and nothing of this one was applied.
     */
    update(id: string, update: RunUpdate, at: string): Promise<Run | null | "contended">;
    /**
     * Records the owner's answer, only if the run is still as it was when it was shown (same updatedAt). With `close`, the
     * answer also finishes the run (done or failed) in the same write.
     */
    answer(id: string, expectedUpdatedAt: string, decision: string, at: string, close?: "done" | "failed"): Promise<boolean>;
    recent(agents: string[] | undefined, limit: number): Promise<Run[]>;
    /**
     * The latest run the heartbeat needs for each department: per listed job (a job of "" included), or, with `jobs`
     * null, its latest run of any job. A few queries in all, however many job names its runs have used: a Worker
     * request may only run so many D1 queries.
     */
    latestRuns(wanted: readonly LatestRunsFor[], statuses?: readonly RunStatus[]): Promise<LatestRun[]>;
    /** What each department's runs started since `since` cost: counts, and the token and dollar totals of the runs that reported usage. */
    usageByAgent(since: string): Promise<DepartmentUsage[]>;
    /** Runs waiting on the owner, all of them or one caller's. */
    countOpenDecisions(caller?: string): Promise<number>;
    /** One caller's unfinished runs: still running, or a question the owner hasn't answered. */
    countUnfinished(caller: string): Promise<number>;
    /** How many runs of one job started since `since`, and when the newest of them started (null with none). */
    jobSince(job: string, since: string): Promise<{ count: number; latestStartedAt: string | null }>;
    count(): Promise<number>;
    /** Deletes up to `n` of the oldest settled runs: done, failed, or a question the owner has answered. */
    pruneSettled(n: number): Promise<void>;
    /** Deletes runs last updated before the cutoffs: running ones before `runningBefore`, unanswered questions before `unansweredBefore`. */
    pruneStale(runningBefore: string, unansweredBefore: string): Promise<void>;
  };
  events: {
    insertMany(events: EventRecord[]): Promise<number>;
    listUnprocessed(limit: number): Promise<EventRecord[]>;
    markProcessed(ids: string[], at: string): Promise<number>;
    /** Drops processed turns received before `before`, and unread ones received before `unreadBefore`. */
    prune(before: string, unreadBefore: string): Promise<void>;
    /** Turns waiting for the gardener: all of them, and those the owner said (kind user). */
    pending(): Promise<{ turns: number; ownerTurns: number }>;
    /** This week's captured turns, and how many wait for the gardener, counted no higher than `MIRROR_LIMITS.unprocessedCountCap`. */
    stats(since: string): Promise<{ thisWeek: number; unprocessed: number; sessionsThisWeek: number }>;
  };
  signals: {
    insert(signal: SignalRecord): Promise<void>;
    list(query: { metric?: string; source?: string; since?: string; limit: number }): Promise<SignalRecord[]>;
    count(): Promise<number>;
    countMetric(source: string, metric: string, since: string): Promise<number>;
    pruneMetric(source: string, metric: string, before: string): Promise<void>;
  };
  /** The starter persona and departments that setup seeds once into an empty Mirror. */
  starter: {
    /** When it was seeded (null if never), and whether the Mirror has any persona section or department, live or removed. */
    state(): Promise<{ seededAt: number | null; hasContent: boolean }>;
    /**
     * Creates the given persona memories and departments and records the seeding, in one batch. Never overwrites:
     * a memory id or department name that already exists is left as it is. Returns false if it was already recorded.
     */
    seed(memories: Memory[], agents: AgentDefinition[], at: number): Promise<boolean>;
  };
  agents: {
    list(): Promise<AgentDefinition[]>;
    get(name: string): Promise<AgentDefinition | null>;
    count(): Promise<number>;
    /**
     * Saves a definition read at `expectedVersion` (null: a new or retired name). With `change`, its history entry and
     * `answers` land with it in one batch, or not at all.
     */
    save(
      agent: AgentDefinition,
      expectedVersion: number | null,
      change?: DefinitionChange,
      options?: { undoes?: string | undefined; answers?: readonly Answer[] },
    ): Promise<boolean>;
    remove(
      name: string,
      at: string,
      change?: DefinitionChange,
      options?: { undoes?: string | undefined; answers?: readonly Answer[] },
    ): Promise<boolean>;
  };
  memoryLog: {
    insert(entry: MemoryLogEntry): Promise<void>;
    list(query: {
      op?: MemoryLogOp;
      agent?: string;
      runId?: string;
      /** Only entries at or after this time. */
      since?: string;
      /** Only entries before this time. */
      until?: string;
      limit: number;
      offset: number;
    }): Promise<{ entries: MemoryLogEntry[]; hasMore: boolean }>;
    /** The newest `limit` entries logged under each of these runs, read in one batch: one select per run. */
    forRuns(runIds: readonly string[], limit: number): Promise<Map<string, MemoryLogEntry[]>>;
    /** Deletes the oldest rows beyond the newest `keep`. */
    prune(keep: number): Promise<void>;
    stats(since: string): Promise<MemoryLogStats>;
  };
  exchanges: {
    insert(exchange: Exchange): Promise<void>;
    get(id: string): Promise<Exchange | null>;
    /** Exchanges answered or asked in this run, newest first. */
    byRun(runId: string, limit: number): Promise<Exchange[]>;
    /** Records the answer if the exchange is still open; false otherwise. */
    answer(id: string, fields: { answer: string; runId: string; threadUrl: string; at: string }): Promise<boolean>;
    /** Newest first; `department` matches either side. */
    list(query: {
      department?: string;
      status?: ExchangeStatus;
      limit: number;
      offset: number;
    }): Promise<{ exchanges: Exchange[]; hasMore: boolean }>;
    /** Deletes the oldest exchanges beyond the newest `keep`. */
    prune(keep: number): Promise<void>;
  };
  briefs: {
    insert(brief: Brief): Promise<void>;
    get(id: string): Promise<Brief | null>;
    /** Newest first, each with its run's status (null when the run was pruned). */
    list(query: {
      kind?: BriefKind;
      agent?: string;
      runId?: string;
      since?: string;
      limit: number;
      offset: number;
    }): Promise<{ briefs: (Brief & { runStatus: RunStatus | null })[]; hasMore: boolean }>;
    count(): Promise<number>;
    /** Deletes the oldest briefs beyond the newest `keep`. */
    prune(keep: number): Promise<void>;
  };
  reactions: {
    insert(reaction: ReactionRecord): Promise<void>;
    /** A brief's reactions, newest first. */
    forBrief(briefId: string, limit: number): Promise<ReactionRecord[]>;
    /** Reactions made at or after `since`, newest first. */
    since(since: string, limit: number): Promise<ReactionRecord[]>;
    count(): Promise<number>;
    /** Deletes the oldest reactions beyond the newest `keep`. */
    prune(keep: number): Promise<void>;
  };
}

const memoryFrom = ({ ownerId: _, lastChangeId: __, ...row }: typeof mirrorMemories.$inferSelect): Memory => row;
// JSON columns hold whatever was stored; an entry without a readable "after" can't be shown or undone.
const changeFrom = ({ ownerId: _, before, after, ...row }: typeof mirrorMemoryChanges.$inferSelect): MemoryChange[] => {
  const was = MemoryStateSchema.nullable().safeParse(before);
  const is = MemoryStateSchema.safeParse(after);
  return was.success && is.success ? [{ ...row, before: was.data, after: is.data }] : [];
};
const definitionChangeFrom = ({ ownerId: _, before, after, ...row }: typeof mirrorDefinitionChanges.$inferSelect): DefinitionChange[] => {
  const was = DefinitionStateSchema.nullable().safeParse(before);
  const is = DefinitionStateSchema.nullable().safeParse(after);
  return was.success && is.success ? [{ ...row, before: was.data, after: is.data }] : [];
};
const inboxFrom = ({ ownerId: _, ...row }: typeof mirrorInbox.$inferSelect): InboxRecord => row;
const runFrom = ({ ownerId: _, caller: __, ...row }: typeof mirrorRuns.$inferSelect): Run => row;
const eventFrom = ({ ownerId: _, ...row }: typeof mirrorEvents.$inferSelect): EventRecord => row;
const signalFrom = ({ ownerId: _, ...row }: typeof mirrorSignals.$inferSelect): SignalRecord => row;
// JSON columns hold whatever was stored; keep only well-formed routines.
const isRoutine = (value: unknown): value is Routine =>
  typeof value === "object" &&
  value !== null &&
  "name" in value &&
  typeof value.name === "string" &&
  "prompt" in value &&
  typeof value.prompt === "string" &&
  "cadenceHours" in value &&
  (value.cadenceHours === null || (typeof value.cadenceHours === "number" && Number.isInteger(value.cadenceHours)));
const agentFrom = ({
  ownerId: _,
  deletedAt: __,
  lastChangeId: ___,
  cadenceHours,
  routines,
  mode,
  approval,
  effort,
  ...row
}: typeof mirrorAgents.$inferSelect): AgentDefinition => ({
  ...row,
  effort: DEPARTMENT_EFFORTS.find((level) => level === effort) ?? "",
  tools: Array.isArray(row.tools) ? row.tools.filter((t) => typeof t === "string") : null,
  mode: DEPARTMENT_MODES.find((m) => m === mode) ?? "spawned",
  approval: APPROVAL_MODES.find((a) => a === approval) ?? "standard",
  routines: routinesOf(Array.isArray(routines) ? routines.filter(isRoutine) : [], cadenceHours),
});
const stringsIn = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
const logFrom = ({ ownerId: _, memoryIds, namespaces, ...row }: typeof mirrorMemoryLog.$inferSelect): MemoryLogEntry => ({
  ...row,
  memoryIds: stringsIn(memoryIds),
  namespaces: stringsIn(namespaces),
});
const exchangeFrom = ({ ownerId: _, ...row }: typeof mirrorExchanges.$inferSelect): Exchange => row;
// JSON columns hold whatever was stored; keep only well-formed items.
const isBriefSource = (value: unknown): value is BriefSource =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string" &&
  BRIEF_SOURCE_TYPES.some((t) => t === value.type) &&
  "name" in value &&
  typeof value.name === "string";
const isBriefItem = (value: unknown): value is BriefItem =>
  typeof value === "object" &&
  value !== null &&
  "key" in value &&
  typeof value.key === "string" &&
  "title" in value &&
  typeof value.title === "string" &&
  (!("source" in value) || value.source === undefined || isBriefSource(value.source)) &&
  (!("tier" in value) || value.tier === undefined || QUEUE_TIERS.some((t) => t === value.tier)) &&
  (!("need" in value) || value.need === undefined || QUEUE_NEEDS.some((n) => n === value.need));
const briefFrom = ({ ownerId: _, items, blocks, ...row }: typeof mirrorBriefs.$inferSelect): Brief => ({
  ...row,
  items: Array.isArray(items) ? items.filter(isBriefItem) : [],
  blocks: readBlocks(blocks),
});
const reactionFrom = ({ ownerId: _, ...row }: typeof mirrorReactions.$inferSelect): ReactionRecord => row;

// D1 rejects LIKE patterns over 50 bytes. contains() escapes % _ and \ (doubling them) and wraps the text in %,
// so search on the longest prefix whose escaped form stays within 46 bytes.
const LIKE_BUDGET = 46;
const escapedBytes = (text: string) => new TextEncoder().encode(text.replace(/[\\%_]/g, (c) => `\\${c}`)).length;
const searchable = (q: string) => {
  const chars = Array.from(q);
  while (chars.length && escapedBytes(chars.join("")) > LIKE_BUDGET) chars.pop();
  return chars.join("");
};

// Any of the query's keywords, or the whole query when it has none (a short word or an id).
const matchAny = (q: string) => {
  const words = keywordsOf(q);
  const terms = words.length ? words : [q];
  return or(...terms.flatMap((t) => [contains(mirrorMemories.body, searchable(t)), contains(mirrorMemories.namespace, searchable(t))]));
};

// D1 allows 100 bound parameters per statement: IN lists stay under that with
// the owner filter, and multi-row inserts send 7 rows of 12 columns at a time.
const CHUNK = 50;
/** Most rows newest() reads to rank the latest episodes: far more than one day of sessions writes. */
const NEWEST_CANDIDATES = 200;
const EVENT_ROWS = 7;
// Refusals bind four columns a row.
const REFUSAL_ROWS = 22;
const chunks = <T>(values: readonly T[], size = CHUNK) =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, i) => values.slice(i * size, i * size + size));
// D1 binds at most 100 parameters per statement; a query built from many values packs them within this budget.
const PARAMETER_BUDGET = 90;
/** How many times a usage report re-reads a run's totals when other reports keep landing in between. */
const USAGE_ATTEMPTS = 20;

/** A short random pause between usage attempts, so racing reports stop colliding in lockstep. */
const backoff = (attempt: number) => new Promise((resolve) => setTimeout(resolve, Math.random() * 5 * Math.min(attempt, 6)));

export function mirrorRepo(db: Database, ownerId: string): MirrorRepo {
  const M = mirrorMemories,
    I = mirrorInbox,
    R = mirrorRuns,
    E = mirrorEvents,
    S = mirrorSignals,
    A = mirrorAgents,
    L = mirrorMemoryLog,
    H = mirrorMemoryChanges,
    D = mirrorDefinitionChanges,
    F = mirrorRefusals,
    X = mirrorExchanges,
    B = mirrorBriefs,
    RX = mirrorReactions;

  /** A usage total equals what was read: the condition every statement of a usage report carries. */
  const same = (
    column: typeof R.inputTokens | typeof R.outputTokens | typeof R.cacheReadTokens | typeof R.cacheWriteTokens | typeof R.costUsd,
    value: number | null,
  ) => (value === null ? isNull(column) : eq(column, value));
  /** The memory row this change was the last to write: whether the change landed, as seen inside its own batch. */
  const landed = (change: MemoryChange) =>
    db
      .select({ id: M.id })
      .from(M)
      .where(and(eq(M.ownerId, ownerId), eq(M.id, change.memoryId), eq(M.lastChangeId, change.id)));
  /** Adds a change's history entry after its memory write, and takes it out again if that write didn't land. */
  const record = (change: MemoryChange) =>
    [
      db.insert(H).values({ ownerId, ...change }),
      db.delete(H).where(and(eq(H.ownerId, ownerId), eq(H.id, change.id), notExists(landed(change)))),
    ] as const;
  /** The department row this change was the last to write: whether the change landed, as seen inside its own batch. */
  const definitionLanded = (change: DefinitionChange) =>
    db
      .select({ name: A.name })
      .from(A)
      .where(and(eq(A.ownerId, ownerId), eq(A.name, change.name), eq(A.lastChangeId, change.id)));
  /** A definition change's history entry, its undo mark and its answers, kept only if its write landed. */
  const recordDefinition = (
    change: DefinitionChange | undefined,
    options: { undoes?: string | undefined; answers?: readonly Answer[] } = {},
  ) =>
    change
      ? [
          db.insert(D).values({ ownerId, ...change }),
          db.delete(D).where(and(eq(D.ownerId, ownerId), eq(D.id, change.id), notExists(definitionLanded(change)))),
          ...(options.undoes === undefined
            ? []
            : [
                db
                  .update(D)
                  .set({ undoneAt: change.at })
                  .where(and(eq(D.ownerId, ownerId), eq(D.id, options.undoes), exists(definitionLanded(change)))),
              ]),
          ...answered(options.answers ?? [], change.at, exists(definitionLanded(change))),
        ]
      : [];
  /**
   * Records the owner's answers, only if the write they came with (earlier in the same batch) landed. New keys go in under
   * a mark no stored answer can have; what `landed` doesn't settle is taken out again, so a failed write changes no answer.
   * `rejected` never weakens an `undone`.
   */
  const answered = (answers: readonly Answer[], at: string, landed: ReturnType<typeof exists>) => {
    const mark = `unsettled:${crypto.randomUUID()}`;
    return answers.flatMap(({ keys, state }) =>
      chunks(keys, REFUSAL_ROWS).flatMap((part) => [
        db
          .insert(F)
          .values(part.map((key) => ({ ownerId, key, state, at: mark })))
          .onConflictDoNothing(),
        db
          .update(F)
          .set({ state, at })
          .where(and(eq(F.ownerId, ownerId), inArray(F.key, part), state === "rejected" ? ne(F.state, "undone") : undefined, landed)),
        db.delete(F).where(and(eq(F.ownerId, ownerId), eq(F.at, mark))),
      ]),
    );
  };
  /** The filters list_memories and its count share, so a page and its total can never disagree. */
  const memoriesMatching = (query: Omit<MemoryQuery, "limit" | "offset">) =>
    and(
      eq(M.ownerId, ownerId),
      query.deleted === "only" ? isNotNull(M.deletedAt) : isNull(M.deletedAt),
      query.namespaces?.length ? inArray(M.namespace, query.namespaces) : undefined,
      query.type ? eq(M.type, query.type) : undefined,
      query.types?.length ? inArray(M.type, [...query.types]) : undefined,
      query.pinned === undefined ? undefined : eq(M.pinned, query.pinned),
      query.q ? matchAny(query.q) : undefined,
    );
  return {
    memories: {
      async list(query) {
        const rows = await db
          .select()
          .from(M)
          .where(memoriesMatching(query))
          .orderBy(desc(M.pinned), desc(M.updatedAt), asc(M.id))
          .limit(query.limit + 1)
          .offset(query.offset);
        return { memories: rows.slice(0, query.limit).map(memoryFrom), hasMore: rows.length > query.limit };
      },
      async countMatching(query) {
        const [row] = await db.select({ n: count() }).from(M).where(memoriesMatching(query));
        return row?.n ?? 0;
      },
      async get(id) {
        const [row] = await db
          .select()
          .from(M)
          .where(and(eq(M.ownerId, ownerId), eq(M.id, id)));
        return row ? memoryFrom(row) : null;
      },
      async byIds(ids) {
        // The owner id takes one of each statement's bound parameters.
        const [first, ...rest] = chunks([...new Set(ids)], PARAMETER_BUDGET - 1);
        if (first === undefined) return [];
        const select = (part: string[]) =>
          db
            .select()
            .from(M)
            .where(and(eq(M.ownerId, ownerId), inArray(M.id, part)));
        // One batch, a single round trip to D1, each statement within the bound-parameter budget.
        const results = await db.batch([select(first), ...rest.map(select)]);
        return results.flat().map(memoryFrom);
      },
      async count() {
        const [row] = await db
          .select({ n: count() })
          .from(M)
          .where(and(eq(M.ownerId, ownerId), isNull(M.deletedAt)));
        return row?.n ?? 0;
      },
      async findExact(namespace, body) {
        const [row] = await db
          .select()
          .from(M)
          .where(and(eq(M.ownerId, ownerId), eq(M.namespace, namespace), eq(M.body, body), isNull(M.deletedAt)))
          .limit(1);
        return row ? memoryFrom(row) : null;
      },
      async purgeDeleted(before) {
        await db.delete(M).where(and(eq(M.ownerId, ownerId), isNotNull(M.deletedAt), lt(M.deletedAt, before)));
      },
      async countPinned(namespace) {
        const [row] = await db
          .select({ n: count() })
          .from(M)
          .where(and(eq(M.ownerId, ownerId), eq(M.namespace, namespace), eq(M.pinned, true), isNull(M.deletedAt)));
        return row?.n ?? 0;
      },
      async insert(m, change, answers = []) {
        const [result] = await db.batch([
          db
            .insert(M)
            .values({ ownerId, ...m, lastChangeId: change.id, version: 1 })
            .onConflictDoNothing(),
          ...record(change),
          ...answered(answers, change.at, exists(landed(change))),
        ]);
        return result.meta.changes === 1;
      },
      async replace(m, expectedVersion, change, { undoes, answers = [] } = {}) {
        const save = db
          .update(M)
          .set({
            namespace: m.namespace,
            type: m.type,
            body: m.body,
            pinned: m.pinned,
            source: m.source,
            reinforcements: m.reinforcements,
            lastReinforcedAt: m.lastReinforcedAt,
            appliedFrom: m.appliedFrom,
            updatedAt: m.updatedAt,
            deletedAt: m.deletedAt,
            ...(change ? { lastChangeId: change.id } : {}),
            version: expectedVersion + 1,
          })
          .where(and(eq(M.ownerId, ownerId), eq(M.id, m.id), eq(M.version, expectedVersion)));
        if (!change) return (await save).meta.changes === 1;
        const [result] = await db.batch([
          save,
          ...record(change),
          ...(undoes === undefined
            ? []
            : [
                db
                  .update(H)
                  .set({ undoneAt: change.at })
                  .where(and(eq(H.ownerId, ownerId), eq(H.id, undoes), exists(landed(change)))),
              ]),
          ...answered(answers, change.at, exists(landed(change))),
        ]);
        return result.meta.changes === 1;
      },
      async newest(namespaces, type, limit) {
        if (!namespaces.length) return [];
        const live = and(eq(M.ownerId, ownerId), isNull(M.deletedAt), inArray(M.namespace, [...namespaces]), eq(M.type, type));
        const top = await db.select({ body: M.body }).from(M).where(live).orderBy(desc(M.body)).limit(limit);
        const last = top.at(-1);
        if (!last) return [];
        // Everything on or after the cut-off date, so same-day entries are ranked by when they were saved, not by their words.
        const rows = await db
          .select()
          .from(M)
          .where(and(live, gte(M.body, last.body.slice(0, 10))))
          .orderBy(desc(M.createdAt), asc(M.id))
          .limit(NEWEST_CANDIDATES);
        return rows.map(memoryFrom);
      },
      async markUsed(ids, at) {
        for (const part of chunks(ids))
          await db
            .update(M)
            .set({ lastUsedAt: at })
            .where(and(eq(M.ownerId, ownerId), inArray(M.id, part)));
      },
      async stats(since) {
        const live = and(eq(M.ownerId, ownerId), isNull(M.deletedAt));
        const [[total], [pinned], [created], [reinforced], [used]] = await db.batch([
          db.select({ n: count() }).from(M).where(live),
          db
            .select({ n: count() })
            .from(M)
            .where(and(live, eq(M.pinned, true))),
          // What the owner taught this week: not the persona, and nothing the kit seeded.
          db
            .select({ n: count() })
            .from(M)
            .where(and(live, gte(M.createdAt, since), ne(M.type, "persona"), notLike(M.source, "%mirror-seed%"))),
          db
            .select({ n: count() })
            .from(M)
            .where(and(live, gte(M.lastReinforcedAt, since))),
          db
            .select({ n: count() })
            .from(M)
            .where(and(live, gte(M.lastUsedAt, since))),
        ]);
        return {
          total: total?.n ?? 0,
          pinned: pinned?.n ?? 0,
          createdThisWeek: created?.n ?? 0,
          reinforcedThisWeek: reinforced?.n ?? 0,
          usedThisWeek: used?.n ?? 0,
        };
      },
    },
    inbox: {
      async list(status, limit, offset) {
        const rows = await db
          .select()
          .from(I)
          .where(and(eq(I.ownerId, ownerId), status ? eq(I.status, status) : undefined))
          .orderBy(desc(I.createdAt), asc(I.id))
          .limit(limit + 1)
          .offset(offset);
        return { items: rows.slice(0, limit).map(inboxFrom), hasMore: rows.length > limit };
      },
      async get(id) {
        const [row] = await db
          .select()
          .from(I)
          .where(and(eq(I.ownerId, ownerId), eq(I.id, id)));
        return row ? inboxFrom(row) : null;
      },
      async byRun(runId, limit) {
        const rows = await db
          .select()
          .from(I)
          .where(and(eq(I.ownerId, ownerId), eq(I.runId, runId)))
          .orderBy(desc(I.createdAt), asc(I.id))
          .limit(limit);
        return rows.map(inboxFrom);
      },
      async countPending() {
        const [row] = await db
          .select({ n: count() })
          .from(I)
          .where(and(eq(I.ownerId, ownerId), eq(I.status, "pending")));
        return row?.n ?? 0;
      },
      async insert(item) {
        const result = await db
          .insert(I)
          .values({ ownerId, ...item })
          .onConflictDoNothing();
        return result.meta.changes === 1;
      },
      async refreshPayload(id, payload) {
        const result = await db
          .update(I)
          .set({ payload })
          .where(and(eq(I.ownerId, ownerId), eq(I.id, id), eq(I.status, "pending"), isNull(I.decidedAt)));
        return result.meta.changes === 1;
      },
      async claim(id, at, staleBefore) {
        const mine = and(eq(I.ownerId, ownerId), eq(I.id, id), eq(I.status, "pending"));
        const fresh = await db
          .update(I)
          .set({ decidedAt: at })
          .where(and(mine, isNull(I.decidedAt)));
        if (fresh.meta.changes === 1) return "fresh";
        const stale = await db
          .update(I)
          .set({ decidedAt: at })
          .where(and(mine, lt(I.decidedAt, staleBefore)));
        return stale.meta.changes === 1 ? "reclaimed" : null;
      },
      async release(id, claim) {
        await db
          .update(I)
          .set({ decidedAt: null })
          .where(and(eq(I.ownerId, ownerId), eq(I.id, id), eq(I.status, "pending"), eq(I.decidedAt, claim)));
      },
      async decide(id, { status, note, resultId }, claim, answer) {
        const decided = db
          .select({ id: I.id })
          .from(I)
          .where(and(eq(I.ownerId, ownerId), eq(I.id, id), eq(I.status, status), eq(I.decidedAt, claim)));
        const [result] = await db.batch([
          db
            .update(I)
            .set({ status, decisionNote: note, resultId, decidedAt: claim })
            .where(and(eq(I.ownerId, ownerId), eq(I.id, id), eq(I.status, "pending"), eq(I.decidedAt, claim))),
          ...answered([answer], claim, exists(decided)),
        ]);
        return result.meta.changes === 1;
      },
      async stats(since) {
        const mine = eq(I.ownerId, ownerId);
        const [[pending], [approved], [rejected]] = await db.batch([
          db
            .select({ n: count() })
            .from(I)
            .where(and(mine, eq(I.status, "pending"))),
          db
            .select({ n: count() })
            .from(I)
            .where(and(mine, eq(I.status, "approved"), gte(I.decidedAt, since), notLike(I.source, "%mirror-seed%"))),
          db
            .select({ n: count() })
            .from(I)
            .where(and(mine, eq(I.status, "rejected"), gte(I.decidedAt, since), notLike(I.source, "%mirror-seed%"))),
        ]);
        return { pending: pending?.n ?? 0, approvedThisWeek: approved?.n ?? 0, rejectedThisWeek: rejected?.n ?? 0 };
      },
    },
    changes: {
      async get(id) {
        const rows = await db
          .select()
          .from(H)
          .where(and(eq(H.ownerId, ownerId), eq(H.id, id)));
        return rows.flatMap(changeFrom)[0] ?? null;
      },
      async list(query) {
        const rows = await db
          .select({ change: H, run: { id: R.id, agent: R.agent, job: R.job, threadUrl: R.threadUrl } })
          .from(H)
          .leftJoin(R, and(eq(R.ownerId, H.ownerId), eq(R.id, H.runId)))
          .where(and(eq(H.ownerId, ownerId), gte(H.at, query.since)))
          .orderBy(desc(H.at), desc(H.id))
          .limit(query.limit + 1)
          .offset(query.offset);
        const changes = rows.slice(0, query.limit).flatMap(({ change, run }) => changeFrom(change).map((c) => ({ ...c, run })));
        return { changes, hasMore: rows.length > query.limit };
      },
      async prune(before, keep) {
        const pruned = (group: SQL) => {
          const mine = and(eq(H.ownerId, ownerId), group);
          const cutoff = db.select({ at: H.at }).from(H).where(mine).orderBy(desc(H.at)).limit(1).offset(keep);
          return db.delete(H).where(and(mine, or(lt(H.at, before), lte(H.at, cutoff))));
        };
        await db.batch([pruned(eq(H.via, "direct")), pruned(ne(H.via, "direct"))]);
      },
    },
    definitionChanges: {
      async get(id) {
        const rows = await db
          .select()
          .from(D)
          .where(and(eq(D.ownerId, ownerId), eq(D.id, id)));
        return rows.flatMap(definitionChangeFrom)[0] ?? null;
      },
      async list(query) {
        const rows = await db
          .select()
          .from(D)
          .where(and(eq(D.ownerId, ownerId), gte(D.at, query.since)))
          .orderBy(desc(D.at), desc(D.id))
          .limit(query.limit + 1)
          .offset(query.offset);
        return { changes: rows.slice(0, query.limit).flatMap(definitionChangeFrom), hasMore: rows.length > query.limit };
      },
      async prune(before, keep) {
        const mine = eq(D.ownerId, ownerId);
        const cutoff = db.select({ at: D.at }).from(D).where(mine).orderBy(desc(D.at)).limit(1).offset(keep);
        await db.delete(D).where(and(mine, or(lt(D.at, before), lte(D.at, cutoff))));
      },
    },
    refusals: {
      async states(keys) {
        const found: RefusalState[] = [];
        for (const part of chunks(keys)) {
          const rows = await db
            .select({ state: F.state })
            .from(F)
            .where(and(eq(F.ownerId, ownerId), inArray(F.key, part)));
          found.push(...rows.map((row) => row.state));
        }
        return found;
      },
      async addPast(keys, at) {
        for (const part of chunks(keys, REFUSAL_ROWS))
          await db
            .insert(F)
            .values(part.map((key) => ({ ownerId, key, state: "rejected" as const, at })))
            .onConflictDoNothing();
      },
      async prune(keep) {
        const cutoff = db.select({ at: F.at }).from(F).where(eq(F.ownerId, ownerId)).orderBy(desc(F.at)).limit(1).offset(keep);
        await db.delete(F).where(and(eq(F.ownerId, ownerId), lte(F.at, cutoff)));
      },
    },
    settings: {
      async memoryMode() {
        const [owner] = await db
          .select({ mode: owners.memoryMode, switchedAt: owners.memoryModeSwitchedAt })
          .from(owners)
          .where(eq(owners.id, ownerId));
        if (owner && owner.switchedAt === null) {
          // The one-time move to auto, for a copy made while approve was the default. Idempotent: only a row not yet
          // moved is touched, so a choice the owner made since (setMemoryMode marks the row) always stands. An owner who
          // chose approve on their page before this existed said so in the memory log: that choice stands too.
          const [chosen] = await db
            .select({ outcome: L.outcome })
            .from(L)
            .where(
              and(
                eq(L.ownerId, ownerId),
                eq(L.agent, "owner"),
                inArray(
                  L.outcome,
                  MEMORY_MODES.map((mode) => `memory-mode:${mode}`),
                ),
              ),
            )
            .orderBy(desc(L.at), desc(L.id))
            .limit(1);
          const mode = chosen?.outcome === "memory-mode:approve" ? "approve" : DEFAULT_MEMORY_MODE;
          await db
            .update(owners)
            .set({ memoryMode: mode, memoryModeSwitchedAt: Date.now() })
            .where(and(eq(owners.id, ownerId), isNull(owners.memoryModeSwitchedAt)));
          const [now] = await db.select({ mode: owners.memoryMode }).from(owners).where(eq(owners.id, ownerId));
          return MEMORY_MODES.find((mode) => mode === now?.mode) ?? DEFAULT_MEMORY_MODE;
        }
        return MEMORY_MODES.find((mode) => mode === owner?.mode) ?? DEFAULT_MEMORY_MODE;
      },
      async setMemoryMode(mode) {
        const [owner] = await db.select({ switchedAt: owners.memoryModeSwitchedAt }).from(owners).where(eq(owners.id, ownerId));
        await db
          .update(owners)
          .set({ memoryMode: mode, memoryModeSwitchedAt: owner?.switchedAt ?? Date.now() })
          .where(eq(owners.id, ownerId));
      },
    },
    runs: {
      async list(query) {
        const rows = await db
          .select()
          .from(R)
          .where(
            and(
              eq(R.ownerId, ownerId),
              query.agent ? eq(R.agent, query.agent) : undefined,
              query.status ? eq(R.status, query.status) : undefined,
              query.openDecisions ? and(eq(R.status, "needs_decision"), isNull(R.decidedAt)) : undefined,
              query.ids ? inArray(R.id, [...query.ids]) : undefined,
              query.startedSince ? gte(R.startedAt, query.startedSince) : undefined,
              query.finishedSince ? gte(R.finishedAt, query.finishedSince) : undefined,
              query.decidedSince ? gte(R.decidedAt, query.decidedSince) : undefined,
              query.mentions
                ? or(
                    contains(R.summary, query.mentions),
                    contains(R.needsDecision, query.mentions),
                    contains(R.decision, query.mentions),
                    contains(R.threadUrl, query.mentions),
                  )
                : undefined,
            ),
          )
          // Asked what finished since, newest finished first, so a page that is cut leaves out the oldest finishes.
          .orderBy(
            ...(query.finishedSince
              ? [desc(R.finishedAt), asc(R.id)]
              : query.decidedSince
                ? [desc(R.decidedAt), asc(R.id)]
                : [desc(R.startedAt), asc(R.id)]),
          )
          .limit(query.limit + 1)
          .offset(query.offset);
        return { runs: rows.slice(0, query.limit).map(runFrom), hasMore: rows.length > query.limit };
      },
      async get(id) {
        const [row] = await db
          .select()
          .from(R)
          .where(and(eq(R.ownerId, ownerId), eq(R.id, id)));
        return row ? runFrom(row) : null;
      },
      async attachSession(id, sessionId) {
        await db
          .update(R)
          .set({ sessionId })
          .where(and(eq(R.ownerId, ownerId), eq(R.id, id), eq(R.sessionId, "")));
      },
      async insert(run, caller) {
        const result = await db
          .insert(R)
          .values({ ownerId, ...run, caller })
          .onConflictDoNothing();
        return result.meta.changes === 1;
      },
      async update(id, { status, usage, ...fields }, at) {
        // One batch, so a report racing another (a department finishing while its thread link is attached) can't
        // write back a status or summary it read before the other landed. Each status rule is a condition on the row
        // as it is now, mirroring applyRunUpdate. A report with usage reads the run's totals first, every statement
        // also requires them unchanged, and the new totals are written last: D1 runs a batch as one transaction, so
        // either the whole report lands or none of it does, and a report that lost a race is safely sent again.
        const run = and(eq(R.ownerId, ownerId), eq(R.id, id));
        for (let attempt = 0; attempt < USAGE_ATTEMPTS; attempt++) {
          let guard = run;
          let totals: ReturnType<typeof addUsage> | undefined;
          if (usage) {
            const [seen] = await db
              .select({
                inputTokens: R.inputTokens,
                outputTokens: R.outputTokens,
                cacheReadTokens: R.cacheReadTokens,
                cacheWriteTokens: R.cacheWriteTokens,
                costUsd: R.costUsd,
                model: R.model,
              })
              .from(R)
              .where(run);
            if (!seen) return null;
            totals = addUsage(seen, usage);
            guard = and(
              run,
              same(R.inputTokens, seen.inputTokens),
              same(R.outputTokens, seen.outputTokens),
              same(R.cacheReadTokens, seen.cacheReadTokens),
              same(R.cacheWriteTokens, seen.cacheWriteTokens),
              same(R.costUsd, seen.costUsd),
            );
          }
          const settle =
            status === undefined
              ? []
              : status === "running"
                ? [
                    db
                      .update(R)
                      .set({ status })
                      .where(and(guard, notInArray(R.status, [...FINISHED_RUN_STATUSES]))),
                  ]
                : status === "needs_decision"
                  ? [
                      db
                        .update(R)
                        .set({ status, decidedAt: null })
                        .where(and(guard, notInArray(R.status, ["needs_decision", ...FINISHED_RUN_STATUSES]))),
                    ]
                  : [
                      db.update(R).set({ status }).where(guard),
                      db
                        .update(R)
                        .set({ finishedAt: at })
                        .where(and(guard, isNull(R.finishedAt))),
                    ];
          const counted = totals
            ? [
                db
                  .update(R)
                  .set({
                    inputTokens: totals.inputTokens,
                    outputTokens: totals.outputTokens,
                    cacheReadTokens: totals.cacheReadTokens,
                    cacheWriteTokens: totals.cacheWriteTokens,
                    costUsd: totals.costUsd,
                    model: totals.model,
                  })
                  .where(guard),
              ]
            : [];
          const results = await db.batch([
            db
              .update(R)
              .set({ ...fields, updatedAt: at })
              .where(guard),
            ...settle,
            ...counted,
          ]);
          const last = results[results.length - 1];
          if (!totals || (last && last.meta.changes === 1)) {
            const [row] = await db.select().from(R).where(run);
            return row ? runFrom(row) : null;
          }
          await backoff(attempt + 1);
        }
        return "contended";
      },
      async answer(id, expectedUpdatedAt, decision, at, close) {
        const result = await db
          .update(R)
          .set({ decision, decidedAt: at, updatedAt: at, ...(close ? { status: close, finishedAt: at } : {}) })
          .where(and(eq(R.ownerId, ownerId), eq(R.id, id), eq(R.updatedAt, expectedUpdatedAt)));
        return result.meta.changes === 1;
      },
      async count() {
        const [row] = await db.select({ n: count() }).from(R).where(eq(R.ownerId, ownerId));
        return row?.n ?? 0;
      },
      async countUnfinished(caller) {
        const [row] = await db
          .select({ n: count() })
          .from(R)
          .where(
            and(
              eq(R.ownerId, ownerId),
              eq(R.caller, caller),
              or(eq(R.status, "running"), and(eq(R.status, "needs_decision"), isNull(R.decidedAt))),
            ),
          );
        return row?.n ?? 0;
      },
      async jobSince(job, since) {
        const [row] = await db
          .select({ n: count(), latest: max(R.startedAt) })
          .from(R)
          .where(and(eq(R.ownerId, ownerId), eq(R.job, job), gte(R.startedAt, since)));
        return { count: row?.n ?? 0, latestStartedAt: row?.latest ?? null };
      },
      async pruneSettled(n) {
        const oldest = await db
          .select({ id: R.id })
          .from(R)
          .where(
            and(
              eq(R.ownerId, ownerId),
              or(inArray(R.status, ["done", "failed"]), and(eq(R.status, "needs_decision"), isNotNull(R.decidedAt))),
            ),
          )
          .orderBy(asc(R.updatedAt), asc(R.id))
          .limit(Math.min(n, 200));
        for (const part of chunks(oldest.map((r) => r.id))) await db.delete(R).where(and(eq(R.ownerId, ownerId), inArray(R.id, part)));
      },
      async pruneStale(runningBefore, unansweredBefore) {
        await db
          .delete(R)
          .where(
            and(
              eq(R.ownerId, ownerId),
              or(
                and(eq(R.status, "running"), lt(R.updatedAt, runningBefore)),
                and(eq(R.status, "needs_decision"), isNull(R.decidedAt), lt(R.updatedAt, unansweredBefore)),
              ),
            ),
          );
      },
      async recent(agents, limit) {
        const rows = await db
          .select()
          .from(R)
          .where(and(eq(R.ownerId, ownerId), agents?.length ? inArray(R.agent, agents) : undefined))
          .orderBy(desc(R.startedAt))
          .limit(limit);
        return rows.map(runFrom);
      },
      async latestRuns(wanted, statuses) {
        const result: LatestRun[] = [];
        const kept = (status: Column) => (statuses?.length ? inArray(status, [...statuses]) : undefined);
        // A run is the latest of its group when no newer run of that group (with a kept status) exists. Each group is
        // its own branch, owner included, so SQLite seeks it on an index (mirror_runs_job, mirror_runs_agent) and reads
        // that group's runs alone, never the whole table; and the groups of a chunk share one query, so a Worker request
        // still runs only a few queries however many jobs the heartbeat watches.
        const newer = alias(R, "newer");
        const statusParams = 2 * (statuses?.length ?? 0);
        const anyJob = wanted.filter((w) => w.jobs === null).map((w) => w.agent);
        for (const part of chunks(anyJob, PARAMETER_BUDGET - 1 - statusParams))
          result.push(
            ...(await db
              .select({ agent: R.agent, job: R.job, startedAt: R.startedAt, status: R.status })
              .from(R)
              .where(
                and(
                  eq(R.ownerId, ownerId),
                  inArray(R.agent, part),
                  kept(R.status),
                  notExists(
                    db
                      .select({ one: newer.id })
                      .from(newer)
                      .where(
                        and(eq(newer.ownerId, R.ownerId), eq(newer.agent, R.agent), gt(newer.startedAt, R.startedAt), kept(newer.status)),
                      ),
                  ),
                ),
              )),
          );
        const pairs = wanted.flatMap((w) => [...new Set(w.jobs ?? [])].map((job) => ({ agent: w.agent, job })));
        for (const part of chunks(pairs, Math.floor((PARAMETER_BUDGET - statusParams) / 3)))
          result.push(
            ...(await db
              .select({ agent: R.agent, job: R.job, startedAt: R.startedAt, status: R.status })
              .from(R)
              .where(
                and(
                  or(...part.map((p) => and(eq(R.ownerId, ownerId), eq(R.agent, p.agent), eq(R.job, p.job)))),
                  kept(R.status),
                  notExists(
                    db
                      .select({ one: newer.id })
                      .from(newer)
                      .where(
                        and(
                          eq(newer.ownerId, R.ownerId),
                          eq(newer.agent, R.agent),
                          eq(newer.job, R.job),
                          gt(newer.startedAt, R.startedAt),
                          kept(newer.status),
                        ),
                      ),
                  ),
                ),
              )),
          );
        return result;
      },
      async usageByAgent(since) {
        // One grouped query: counts by status, and the totals of the runs that reported any usage.
        const rows = await db
          .select({
            agent: R.agent,
            status: R.status,
            runs: count(),
            withUsage: count(R.inputTokens),
            inputTokens: sum(R.inputTokens),
            outputTokens: sum(R.outputTokens),
            cacheReadTokens: sum(R.cacheReadTokens),
            cacheWriteTokens: sum(R.cacheWriteTokens),
            costUsd: sum(R.costUsd),
          })
          .from(R)
          .where(and(eq(R.ownerId, ownerId), gte(R.startedAt, since)))
          .groupBy(R.agent, R.status);
        const byAgent = new Map<string, DepartmentUsage>();
        for (const row of rows) {
          const usage = byAgent.get(row.agent) ?? {
            agent: row.agent,
            runs: 0,
            done: 0,
            failed: 0,
            withUsage: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: 0,
          };
          usage.runs += row.runs;
          if (row.status === "done") usage.done += row.runs;
          if (row.status === "failed") usage.failed += row.runs;
          usage.withUsage += row.withUsage;
          usage.inputTokens += Number(row.inputTokens ?? 0);
          usage.outputTokens += Number(row.outputTokens ?? 0);
          usage.cacheReadTokens += Number(row.cacheReadTokens ?? 0);
          usage.cacheWriteTokens += Number(row.cacheWriteTokens ?? 0);
          usage.costUsd += Number(row.costUsd ?? 0);
          byAgent.set(row.agent, usage);
        }
        return [...byAgent.values()].sort((a, b) => a.agent.localeCompare(b.agent));
      },
      async countOpenDecisions(caller) {
        const [row] = await db
          .select({ n: count() })
          .from(R)
          .where(
            and(
              eq(R.ownerId, ownerId),
              eq(R.status, "needs_decision"),
              isNull(R.decidedAt),
              caller === undefined ? undefined : eq(R.caller, caller),
            ),
          );
        return row?.n ?? 0;
      },
    },
    events: {
      async insertMany(events) {
        let inserted = 0;
        for (const part of chunks(events, EVENT_ROWS)) {
          const result = await db
            .insert(E)
            .values(part.map((e) => ({ ownerId, ...e })))
            .onConflictDoNothing();
          inserted += result.meta.changes;
        }
        return inserted;
      },
      async listUnprocessed(limit) {
        const rows = await db
          .select()
          .from(E)
          .where(and(eq(E.ownerId, ownerId), isNull(E.processedAt)))
          .orderBy(asc(E.receivedAt), asc(E.at), asc(E.id))
          .limit(limit);
        return rows.map(eventFrom);
      },
      async markProcessed(ids, at) {
        let changed = 0;
        for (const part of chunks(ids)) {
          const result = await db
            .update(E)
            .set({ processedAt: at })
            .where(and(eq(E.ownerId, ownerId), inArray(E.id, part), isNull(E.processedAt)));
          changed += result.meta.changes;
        }
        return changed;
      },
      async prune(before, unreadBefore) {
        // Both deletes seek mirror_events_pending (owner, processed_at, received_at) and read only the rows they drop. A
        // turn is processed after it is received, so cutting processed ones on processed_at keeps each at least as long.
        await db.batch([
          db.delete(E).where(and(eq(E.ownerId, ownerId), lt(E.processedAt, before))),
          db.delete(E).where(and(eq(E.ownerId, ownerId), isNull(E.processedAt), lt(E.receivedAt, unreadBefore))),
        ]);
      },
      async pending() {
        const waiting = and(eq(E.ownerId, ownerId), isNull(E.processedAt));
        const [[all], [owner]] = await db.batch([
          db.select({ n: count() }).from(E).where(waiting),
          db
            .select({ n: count() })
            .from(E)
            .where(and(waiting, eq(E.kind, "user"))),
        ]);
        return { turns: all?.n ?? 0, ownerTurns: owner?.n ?? 0 };
      },
      async stats(since) {
        const mine = eq(E.ownerId, ownerId);
        const [[week], [pending]] = await db.batch([
          db
            .select({ n: count(), sessions: countDistinct(E.sessionId) })
            .from(E)
            .where(and(mine, gte(E.receivedAt, since))),
          // Counted over a capped subquery, so metrics read at most the cap's worth of a backlog however long it grows.
          db.select({ n: count() }).from(
            db
              .select({ id: E.id })
              .from(E)
              .where(and(mine, isNull(E.processedAt)))
              .limit(MIRROR_LIMITS.unprocessedCountCap)
              .as("waiting"),
          ),
        ]);
        return { thisWeek: week?.n ?? 0, unprocessed: pending?.n ?? 0, sessionsThisWeek: week?.sessions ?? 0 };
      },
    },
    signals: {
      async insert(signal) {
        await db
          .insert(S)
          .values({ ownerId, ...signal })
          .onConflictDoNothing();
      },
      async list(query) {
        const rows = await db
          .select()
          .from(S)
          .where(
            and(
              eq(S.ownerId, ownerId),
              query.metric ? eq(S.metric, query.metric) : undefined,
              query.source ? eq(S.source, query.source) : undefined,
              query.since ? gte(S.at, query.since) : undefined,
            ),
          )
          .orderBy(desc(S.at), asc(S.id))
          .limit(query.limit);
        return rows.map(signalFrom);
      },
      async count() {
        const [row] = await db.select({ n: count() }).from(S).where(eq(S.ownerId, ownerId));
        return row?.n ?? 0;
      },
      async pruneMetric(source, metric, before) {
        await db.delete(S).where(and(eq(S.ownerId, ownerId), eq(S.metric, metric), eq(S.source, source), lt(S.at, before)));
      },
      async countMetric(source, metric, since) {
        const [row] = await db
          .select({ n: count() })
          .from(S)
          .where(and(eq(S.ownerId, ownerId), eq(S.source, source), eq(S.metric, metric), gte(S.at, since)));
        return row?.n ?? 0;
      },
    },
    starter: {
      async state() {
        const [owner] = await db.select({ seededAt: owners.seededAt }).from(owners).where(eq(owners.id, ownerId));
        const [persona] = await db
          .select({ id: M.id })
          .from(M)
          .where(and(eq(M.ownerId, ownerId), eq(M.type, "persona")))
          .limit(1);
        const [agent] = await db.select({ name: A.name }).from(A).where(eq(A.ownerId, ownerId)).limit(1);
        return { seededAt: owner?.seededAt ?? null, hasContent: Boolean(persona || agent) };
      },
      async seed(memories, agents, at) {
        const [marked] = await db.batch([
          db
            .update(owners)
            .set({ seededAt: at })
            .where(and(eq(owners.id, ownerId), isNull(owners.seededAt))),
          ...memories.map((memory) =>
            db
              .insert(M)
              .values({ ownerId, ...memory })
              .onConflictDoNothing(),
          ),
          ...agents.map((agent) =>
            db
              .insert(A)
              .values({ ownerId, ...agent, deletedAt: null })
              .onConflictDoNothing(),
          ),
        ]);
        return marked.meta.changes === 1;
      },
    },
    agents: {
      async list() {
        const rows = await db
          .select()
          .from(A)
          .where(and(eq(A.ownerId, ownerId), isNull(A.deletedAt)))
          .orderBy(asc(A.name));
        return rows.map(agentFrom);
      },
      async get(name) {
        const [row] = await db
          .select()
          .from(A)
          .where(and(eq(A.ownerId, ownerId), eq(A.name, name), isNull(A.deletedAt)));
        return row ? agentFrom(row) : null;
      },
      async count() {
        const [row] = await db
          .select({ n: count() })
          .from(A)
          .where(and(eq(A.ownerId, ownerId), isNull(A.deletedAt)));
        return row?.n ?? 0;
      },
      async save(agent, expectedVersion, change, options = {}) {
        const history = recordDefinition(change, options);
        const fields = {
          description: agent.description,
          prompt: agent.prompt,
          namespace: agent.namespace,
          tools: agent.tools,
          mode: agent.mode,
          approval: agent.approval,
          routines: agent.routines,
          model: agent.model,
          effort: agent.effort,
          // Superseded by routines: a saved department keeps its schedule there.
          cadenceHours: null,
          lastChangeId: change?.id ?? null,
          updatedAt: agent.updatedAt,
          deletedAt: null,
        };
        if (expectedVersion === null) {
          // A new name, or one that was removed: removed rows are revived.
          const [existing] = await db
            .select({ version: A.version, deletedAt: A.deletedAt })
            .from(A)
            .where(and(eq(A.ownerId, ownerId), eq(A.name, agent.name)));
          if (!existing) {
            const [result] = await db.batch([
              db
                .insert(A)
                .values({ ownerId, name: agent.name, ...fields, version: 1 })
                .onConflictDoNothing(),
              ...history,
            ]);
            return result.meta.changes === 1;
          }
          if (!existing.deletedAt) return false;
          const [result] = await db.batch([
            db
              .update(A)
              .set({ ...fields, version: existing.version + 1 })
              .where(and(eq(A.ownerId, ownerId), eq(A.name, agent.name), eq(A.version, existing.version))),
            ...history,
          ]);
          return result.meta.changes === 1;
        }
        const [result] = await db.batch([
          db
            .update(A)
            .set({ ...fields, version: expectedVersion + 1 })
            .where(and(eq(A.ownerId, ownerId), eq(A.name, agent.name), eq(A.version, expectedVersion), isNull(A.deletedAt))),
          ...history,
        ]);
        return result.meta.changes === 1;
      },
      async remove(name, at, change, options = {}) {
        const [result] = await db.batch([
          db
            .update(A)
            .set({ deletedAt: at, updatedAt: at, lastChangeId: change?.id ?? null })
            .where(and(eq(A.ownerId, ownerId), eq(A.name, name), isNull(A.deletedAt))),
          ...recordDefinition(change, options),
        ]);
        return result.meta.changes === 1;
      },
    },
    memoryLog: {
      async insert(entry) {
        await db
          .insert(L)
          .values({ ownerId, ...entry })
          .onConflictDoNothing();
      },
      async list(query) {
        const rows = await db
          .select()
          .from(L)
          .where(
            and(
              eq(L.ownerId, ownerId),
              query.op ? eq(L.op, query.op) : undefined,
              query.agent ? eq(L.agent, query.agent) : undefined,
              query.runId ? eq(L.runId, query.runId) : undefined,
              query.since ? gte(L.at, query.since) : undefined,
              query.until ? lt(L.at, query.until) : undefined,
            ),
          )
          .orderBy(desc(L.at), desc(L.id))
          .limit(query.limit + 1)
          .offset(query.offset);
        return { entries: rows.slice(0, query.limit).map(logFrom), hasMore: rows.length > query.limit };
      },
      async forRuns(runIds, limit) {
        // One select per run, so a busy run can't crowd out another's entries and each binds only three parameters;
        // all of them in one batch, a single round trip to D1.
        const select = (runId: string) =>
          db
            .select()
            .from(L)
            .where(and(eq(L.ownerId, ownerId), eq(L.runId, runId)))
            .orderBy(desc(L.at), desc(L.id))
            .limit(limit);
        const [first, ...rest] = runIds;
        const found = new Map<string, MemoryLogEntry[]>();
        if (first === undefined) return found;
        const results = await db.batch([select(first), ...rest.map(select)]);
        results.forEach((rows, i) => {
          const runId = runIds[i];
          if (runId !== undefined) found.set(runId, rows.map(logFrom));
        });
        return found;
      },
      async prune(keep) {
        // The time of the newest row past the cap; that row and everything at or before its time go. Rows sharing that
        // time with rows inside the cap go too, so the log can end a little under the cap, never over it.
        const cutoff = db.select({ at: L.at }).from(L).where(eq(L.ownerId, ownerId)).orderBy(desc(L.at)).limit(1).offset(keep);
        await db.delete(L).where(and(eq(L.ownerId, ownerId), lte(L.at, cutoff)));
      },
      async stats(since) {
        const recent = and(eq(L.ownerId, ownerId), gte(L.at, since));
        // A search is a recall with search text. It misses when its query matched nothing, whatever pinned memory loaded.
        const searches = and(recent, eq(L.op, "recall"), ne(L.query, ""));
        const [byOp, [searched], [unmatched]] = await db.batch([
          db
            .select({ op: L.op, n: count() })
            .from(L)
            .where(and(recent, inArray(L.op, ["inject", "recall", "missed"])))
            .groupBy(L.op),
          db.select({ n: count() }).from(L).where(searches),
          db
            .select({ n: count() })
            .from(L)
            .where(and(searches, or(eq(L.outcome, "miss"), like(L.outcome, `${NO_MATCHES}%`)))),
        ]);
        const sum = (op: MemoryLogOp) => byOp.find((r) => r.op === op)?.n ?? 0;
        const recallMisses = unmatched?.n ?? 0;
        return {
          injections: sum("inject"),
          recalls: sum("recall"),
          recallHits: (searched?.n ?? 0) - recallMisses,
          recallMisses,
          misses: sum("missed"),
        };
      },
    },
    exchanges: {
      async insert(exchange) {
        await db
          .insert(X)
          .values({ ownerId, ...exchange })
          .onConflictDoNothing();
      },
      async get(id) {
        const [row] = await db
          .select()
          .from(X)
          .where(and(eq(X.ownerId, ownerId), eq(X.id, id)));
        return row ? exchangeFrom(row) : null;
      },
      async byRun(runId, limit) {
        const rows = await db
          .select()
          .from(X)
          .where(and(eq(X.ownerId, ownerId), eq(X.runId, runId)))
          .orderBy(desc(X.createdAt), desc(X.id))
          .limit(limit);
        return rows.map(exchangeFrom);
      },
      async answer(id, fields) {
        const result = await db
          .update(X)
          .set({
            answer: fields.answer,
            runId: fields.runId,
            threadUrl: fields.threadUrl,
            status: "answered",
            answeredAt: fields.at,
            updatedAt: fields.at,
          })
          .where(and(eq(X.ownerId, ownerId), eq(X.id, id), eq(X.status, "open")));
        return result.meta.changes === 1;
      },
      async list(query) {
        const rows = await db
          .select()
          .from(X)
          .where(
            and(
              eq(X.ownerId, ownerId),
              query.department ? or(eq(X.from, query.department), eq(X.to, query.department)) : undefined,
              query.status ? eq(X.status, query.status) : undefined,
            ),
          )
          .orderBy(desc(X.createdAt), desc(X.id))
          .limit(query.limit + 1)
          .offset(query.offset);
        return { exchanges: rows.slice(0, query.limit).map(exchangeFrom), hasMore: rows.length > query.limit };
      },
      async prune(keep) {
        const cutoff = db
          .select({ at: X.createdAt })
          .from(X)
          .where(eq(X.ownerId, ownerId))
          .orderBy(desc(X.createdAt))
          .limit(1)
          .offset(keep);
        await db.delete(X).where(and(eq(X.ownerId, ownerId), lte(X.createdAt, cutoff)));
      },
    },
    briefs: {
      async insert(brief) {
        await db
          .insert(B)
          .values({ ownerId, ...brief })
          .onConflictDoNothing();
      },
      async get(id) {
        const [row] = await db
          .select()
          .from(B)
          .where(and(eq(B.ownerId, ownerId), eq(B.id, id)));
        return row ? briefFrom(row) : null;
      },
      async list(query) {
        const rows = await db
          .select({ brief: B, runStatus: R.status })
          .from(B)
          .leftJoin(R, and(eq(R.ownerId, B.ownerId), eq(R.id, B.runId)))
          .where(
            and(
              eq(B.ownerId, ownerId),
              query.kind ? eq(B.kind, query.kind) : undefined,
              query.agent ? eq(B.agent, query.agent) : undefined,
              query.runId ? eq(B.runId, query.runId) : undefined,
              query.since ? gte(B.createdAt, query.since) : undefined,
            ),
          )
          .orderBy(desc(B.createdAt), desc(B.id))
          .limit(query.limit + 1)
          .offset(query.offset);
        return {
          briefs: rows.slice(0, query.limit).map((row) => ({ ...briefFrom(row.brief), runStatus: row.runStatus ?? null })),
          hasMore: rows.length > query.limit,
        };
      },
      async count() {
        const [row] = await db.select({ n: count() }).from(B).where(eq(B.ownerId, ownerId));
        return row?.n ?? 0;
      },
      async prune(keep) {
        const cutoff = db
          .select({ at: B.createdAt })
          .from(B)
          .where(eq(B.ownerId, ownerId))
          .orderBy(desc(B.createdAt))
          .limit(1)
          .offset(keep);
        await db.delete(B).where(and(eq(B.ownerId, ownerId), lte(B.createdAt, cutoff)));
      },
    },
    reactions: {
      async insert(reaction) {
        await db
          .insert(RX)
          .values({ ownerId, ...reaction })
          .onConflictDoNothing();
      },
      async forBrief(briefId, limit) {
        const rows = await db
          .select()
          .from(RX)
          .where(and(eq(RX.ownerId, ownerId), eq(RX.briefId, briefId)))
          .orderBy(desc(RX.createdAt), desc(RX.id))
          .limit(limit);
        return rows.map(reactionFrom);
      },
      async since(since, limit) {
        const rows = await db
          .select()
          .from(RX)
          .where(and(eq(RX.ownerId, ownerId), gte(RX.createdAt, since)))
          .orderBy(desc(RX.createdAt), desc(RX.id))
          .limit(limit);
        return rows.map(reactionFrom);
      },
      async count() {
        const [row] = await db.select({ n: count() }).from(RX).where(eq(RX.ownerId, ownerId));
        return row?.n ?? 0;
      },
      async prune(keep) {
        const cutoff = db
          .select({ at: RX.createdAt })
          .from(RX)
          .where(eq(RX.ownerId, ownerId))
          .orderBy(desc(RX.createdAt))
          .limit(1)
          .offset(keep);
        await db.delete(RX).where(and(eq(RX.ownerId, ownerId), lte(RX.createdAt, cutoff)));
      },
    },
  };
}
