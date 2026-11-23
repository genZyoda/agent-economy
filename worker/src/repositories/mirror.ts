// Owner-scoped storage for the Mirror: memories, the approval inbox, agent
// runs, captured conversation events, signals and department definitions.
// Drizzle only; every query is filtered by the verified owner.
import { and, asc, count, countDistinct, desc, eq, gte, inArray, isNotNull, isNull, lt, max, ne, notLike, or } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { contains } from "../db/operators.ts";
import { mirrorAgents, mirrorEvents, mirrorInbox, mirrorMemories, mirrorRuns, mirrorSignals, owners } from "../db/schema.ts";
import {
  keywordsOf,
  type AgentDefinition,
  type EventKind,
  type InboxItem,
  type InboxStatus,
  type Memory,
  type MemoryType,
  type Run,
  type RunStatus,
} from "../models/mirror.ts";

/** An inbox row as stored; the same shape the model reads. */
export type InboxRecord = InboxItem;

export interface EventRecord {
  id: string;
  harness: string;
  sessionId: string;
  kind: EventKind;
  agent: string;
  cwd: string;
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

export interface MirrorRepo {
  memories: {
    list(query: MemoryQuery): Promise<{ memories: Memory[]; hasMore: boolean }>;
    get(id: string): Promise<Memory | null>;
    /** Live memories; forgotten ones don't count toward the limit. */
    count(): Promise<number>;
    countPinned(namespace: string): Promise<number>;
    findExact(namespace: string, body: string): Promise<Memory | null>;
    purgeDeleted(before: string): Promise<void>;
    insert(memory: Memory): Promise<boolean>;
    replace(memory: Memory, expectedVersion: number): Promise<boolean>;
    markUsed(ids: string[], at: string): Promise<void>;
    stats(
      since: string,
    ): Promise<{ total: number; pinned: number; createdThisWeek: number; reinforcedThisWeek: number; usedThisWeek: number }>;
  };
  inbox: {
    list(status: InboxStatus | undefined, limit: number, offset: number): Promise<{ items: InboxRecord[]; hasMore: boolean }>;
    get(id: string): Promise<InboxRecord | null>;
    countPending(): Promise<number>;
    /** Mark a pending item as being decided; false when someone else got there first. */
    /** "fresh" for an unclaimed item, "reclaimed" when taking over a claim older than staleBefore, null otherwise. */
    claim(id: string, at: string, staleBefore: string): Promise<"fresh" | "reclaimed" | null>;
    /** Gives up this request's claim; a newer claim is left alone. */
    release(id: string, claim: string): Promise<void>;
    insert(item: InboxRecord): Promise<boolean>;
    /** Record the decision under this request's claim; false when the claim was lost or the item was already decided. */
    decide(id: string, status: "approved" | "rejected", note: string, resultId: string | null, claim: string): Promise<boolean>;
    stats(since: string): Promise<{ pending: number; approvedThisWeek: number; rejectedThisWeek: number }>;
  };
  runs: {
    list(query: {
      agent?: string;
      status?: RunStatus;
      openDecisions?: boolean;
      limit: number;
      offset: number;
    }): Promise<{ runs: Run[]; hasMore: boolean }>;
    get(id: string): Promise<Run | null>;
    /** Stores a run; `caller` is recorded only when the run is new. */
    upsert(run: Run, caller: string): Promise<void>;
    /** Records the owner's answer, only if the run is still as it was when the page showed it (same updatedAt). */
    answer(id: string, expectedUpdatedAt: string, decision: string, at: string): Promise<boolean>;
    recent(agents: string[] | undefined, limit: number): Promise<Run[]>;
    lastPerAgent(): Promise<{ agent: string; startedAt: string; status: RunStatus }[]>;
    /** Runs waiting on the owner, all of them or one caller's. */
    countOpenDecisions(caller?: string): Promise<number>;
    /** One caller's unfinished runs: still running, or a question the owner hasn't answered. */
    countUnfinished(caller: string): Promise<number>;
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
    prune(before: string): Promise<void>;
    trimUnprocessed(max: number): Promise<void>;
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
    save(agent: AgentDefinition, expectedVersion: number | null): Promise<boolean>;
    remove(name: string, at: string): Promise<boolean>;
  };
}

const memoryFrom = ({ ownerId: _, ...row }: typeof mirrorMemories.$inferSelect): Memory => row;
const inboxFrom = ({ ownerId: _, ...row }: typeof mirrorInbox.$inferSelect): InboxRecord => row;
const runFrom = ({ ownerId: _, caller: __, ...row }: typeof mirrorRuns.$inferSelect): Run => row;
const eventFrom = ({ ownerId: _, ...row }: typeof mirrorEvents.$inferSelect): EventRecord => row;
const signalFrom = ({ ownerId: _, ...row }: typeof mirrorSignals.$inferSelect): SignalRecord => row;
const agentFrom = ({ ownerId: _, deletedAt: __, ...row }: typeof mirrorAgents.$inferSelect): AgentDefinition => ({
  ...row,
  tools: Array.isArray(row.tools) ? row.tools.filter((t) => typeof t === "string") : null,
});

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
const EVENT_ROWS = 7;
const chunks = <T>(values: T[], size = CHUNK) =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, i) => values.slice(i * size, i * size + size));

export function mirrorRepo(db: Database, ownerId: string): MirrorRepo {
  const M = mirrorMemories,
    I = mirrorInbox,
    R = mirrorRuns,
    E = mirrorEvents,
    S = mirrorSignals,
    A = mirrorAgents;
  return {
    memories: {
      async list(query) {
        const rows = await db
          .select()
          .from(M)
          .where(
            and(
              eq(M.ownerId, ownerId),
              query.deleted === "only" ? isNotNull(M.deletedAt) : isNull(M.deletedAt),
              query.namespaces?.length ? inArray(M.namespace, query.namespaces) : undefined,
              query.type ? eq(M.type, query.type) : undefined,
              query.types?.length ? inArray(M.type, [...query.types]) : undefined,
              query.pinned === undefined ? undefined : eq(M.pinned, query.pinned),
              query.q ? matchAny(query.q) : undefined,
            ),
          )
          .orderBy(desc(M.pinned), desc(M.updatedAt), asc(M.id))
          .limit(query.limit + 1)
          .offset(query.offset);
        return { memories: rows.slice(0, query.limit).map(memoryFrom), hasMore: rows.length > query.limit };
      },
      async get(id) {
        const [row] = await db
          .select()
          .from(M)
          .where(and(eq(M.ownerId, ownerId), eq(M.id, id)));
        return row ? memoryFrom(row) : null;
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
      async insert(m) {
        const result = await db
          .insert(M)
          .values({ ownerId, ...m, version: 1 })
          .onConflictDoNothing();
        return result.meta.changes === 1;
      },
      async replace(m, expectedVersion) {
        const result = await db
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
            version: expectedVersion + 1,
          })
          .where(and(eq(M.ownerId, ownerId), eq(M.id, m.id), eq(M.version, expectedVersion)));
        return result.meta.changes === 1;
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
        const [total] = await db.select({ n: count() }).from(M).where(live);
        const [pinned] = await db
          .select({ n: count() })
          .from(M)
          .where(and(live, eq(M.pinned, true)));
        // What the owner taught this week: not the persona, and nothing the kit seeded.
        const [created] = await db
          .select({ n: count() })
          .from(M)
          .where(and(live, gte(M.createdAt, since), ne(M.type, "persona"), notLike(M.source, "%mirror-seed%")));
        const [reinforced] = await db
          .select({ n: count() })
          .from(M)
          .where(and(live, gte(M.lastReinforcedAt, since)));
        const [used] = await db
          .select({ n: count() })
          .from(M)
          .where(and(live, gte(M.lastUsedAt, since)));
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
      async decide(id, status, note, resultId, claim) {
        const result = await db
          .update(I)
          .set({ status, decisionNote: note, resultId, decidedAt: claim })
          .where(and(eq(I.ownerId, ownerId), eq(I.id, id), eq(I.status, "pending"), eq(I.decidedAt, claim)));
        return result.meta.changes === 1;
      },
      async stats(since) {
        const mine = eq(I.ownerId, ownerId);
        const [pending] = await db
          .select({ n: count() })
          .from(I)
          .where(and(mine, eq(I.status, "pending")));
        const [approved] = await db
          .select({ n: count() })
          .from(I)
          .where(and(mine, eq(I.status, "approved"), gte(I.decidedAt, since), notLike(I.source, "%mirror-seed%")));
        const [rejected] = await db
          .select({ n: count() })
          .from(I)
          .where(and(mine, eq(I.status, "rejected"), gte(I.decidedAt, since), notLike(I.source, "%mirror-seed%")));
        return { pending: pending?.n ?? 0, approvedThisWeek: approved?.n ?? 0, rejectedThisWeek: rejected?.n ?? 0 };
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
            ),
          )
          .orderBy(desc(R.startedAt), asc(R.id))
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
      async upsert(run, caller) {
        const { id: _, ...fields } = run;
        await db
          .insert(R)
          .values({ ownerId, ...run, caller })
          .onConflictDoUpdate({ target: [R.ownerId, R.id], set: fields });
      },
      async answer(id, expectedUpdatedAt, decision, at) {
        const result = await db
          .update(R)
          .set({ decision, decidedAt: at, updatedAt: at })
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
      async lastPerAgent() {
        const latest = await db
          .select({ agent: R.agent, startedAt: max(R.startedAt) })
          .from(R)
          .where(eq(R.ownerId, ownerId))
          .groupBy(R.agent);
        const result: { agent: string; startedAt: string; status: RunStatus }[] = [];
        for (const row of latest) {
          if (!row.startedAt) continue;
          const [run] = await db
            .select({ status: R.status })
            .from(R)
            .where(and(eq(R.ownerId, ownerId), eq(R.agent, row.agent), eq(R.startedAt, row.startedAt)))
            .limit(1);
          if (run) result.push({ agent: row.agent, startedAt: row.startedAt, status: run.status });
        }
        return result;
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
      async prune(before) {
        await db.delete(E).where(and(eq(E.ownerId, ownerId), isNotNull(E.processedAt), lt(E.receivedAt, before)));
      },
      async trimUnprocessed(max) {
        const [row] = await db
          .select({ n: count() })
          .from(E)
          .where(and(eq(E.ownerId, ownerId), isNull(E.processedAt)));
        const excess = (row?.n ?? 0) - max;
        if (excess <= 0) return;
        const oldest = await db
          .select({ id: E.id })
          .from(E)
          .where(and(eq(E.ownerId, ownerId), isNull(E.processedAt)))
          .orderBy(asc(E.receivedAt), asc(E.id))
          .limit(Math.min(excess, 200));
        for (const part of chunks(oldest.map((r) => r.id))) await db.delete(E).where(and(eq(E.ownerId, ownerId), inArray(E.id, part)));
      },
      async stats(since) {
        const mine = eq(E.ownerId, ownerId);
        const [week] = await db
          .select({ n: count(), sessions: countDistinct(E.sessionId) })
          .from(E)
          .where(and(mine, gte(E.receivedAt, since)));
        const [pending] = await db
          .select({ n: count() })
          .from(E)
          .where(and(mine, isNull(E.processedAt)));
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
      async save(agent, expectedVersion) {
        const fields = {
          description: agent.description,
          prompt: agent.prompt,
          namespace: agent.namespace,
          tools: agent.tools,
          cadenceHours: agent.cadenceHours,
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
            const result = await db
              .insert(A)
              .values({ ownerId, name: agent.name, ...fields, version: 1 })
              .onConflictDoNothing();
            return result.meta.changes === 1;
          }
          if (!existing.deletedAt) return false;
          const result = await db
            .update(A)
            .set({ ...fields, version: existing.version + 1 })
            .where(and(eq(A.ownerId, ownerId), eq(A.name, agent.name), eq(A.version, existing.version)));
          return result.meta.changes === 1;
        }
        const result = await db
          .update(A)
          .set({ ...fields, version: expectedVersion + 1 })
          .where(and(eq(A.ownerId, ownerId), eq(A.name, agent.name), eq(A.version, expectedVersion), isNull(A.deletedAt)));
        return result.meta.changes === 1;
      },
      async remove(name, at) {
        const result = await db
          .update(A)
          .set({ deletedAt: at, updatedAt: at })
          .where(and(eq(A.ownerId, ownerId), eq(A.name, name), isNull(A.deletedAt)));
        return result.meta.changes === 1;
      },
    },
  };
}
