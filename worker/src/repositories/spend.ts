// Owner-scoped storage for spend: each engine session's usage per model, as
// the kit sends it, and the costs the owner entered. Drizzle only; every
// query is filtered by the verified owner.
import { and, asc, count, countDistinct, desc, eq, gte, inArray, lt, min, ne, sum } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { mirrorRuns as R, spendCosts as C, spendUsage as U } from "../db/schema.ts";
import { SPEND_LIMITS, type FixedCost, type SessionCounts, type SessionUsage, type UsageGroup } from "../models/spend.ts";

export interface SpendRepo {
  /** Replaces each session's totals for its model; returns how many rows were written. */
  upsertUsage(rows: readonly SessionUsage[], receivedAt: string): Promise<number>;
  /** Usage on days in [start, end), grouped (never by session, so a busy month stays far under the row cap). */
  usageGroups(start: string, end: string): Promise<UsageGroup[]>;
  /** Distinct sessions on days in [start, end), per engine, and per model, project and day unless `lines` is false. */
  sessionCounts(start: string, end: string, lines?: boolean): Promise<SessionCounts>;
  /** Usage on days in [start, end) of sessions a department's run named, per session, labelled with that department. */
  departmentGroups(start: string, end: string): Promise<(UsageGroup & { agent: string; sessionId: string })[]>;
  pruneUsage(keep: number): Promise<void>;
  costs(): Promise<FixedCost[]>;
  countCosts(): Promise<number>;
  insertCost(cost: FixedCost): Promise<void>;
  /** Ends a cost on a day, or deletes it outright; returns whether it existed. */
  endCost(id: string, endedOn: string): Promise<boolean>;
  deleteCost(id: string): Promise<boolean>;
}

// D1 binds at most 100 parameters per statement.
const ID_CHUNK = 90;
const chunks = <T>(values: readonly T[], size = ID_CHUNK) =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, i) => values.slice(i * size, i * size + size));

/** How far before the month a run may have started and still name a session whose usage falls in it. */
const RUN_LOOKBACK_DAYS = 31;
/** Sessions named by runs that are looked up, 90 per query: at most 17 queries, well inside D1's 50 per request. */
const MAX_RUN_SESSIONS = 1500;

const group = {
  harness: U.harness,
  model: U.model,
  billing: U.billing,
  plan: U.plan,
  project: U.project,
  day: U.day,
  costReported: U.costReported,
};
const totals = {
  inputTokens: sum(U.inputTokens),
  outputTokens: sum(U.outputTokens),
  cacheReadTokens: sum(U.cacheReadTokens),
  cacheWriteTokens: sum(U.cacheWriteTokens),
  reasoningTokens: sum(U.reasoningTokens),
  costUsd: sum(U.costUsd),
};

type GroupRow = { [K in keyof typeof group]: (typeof U.$inferSelect)[K] } & {
  inputTokens: string | null;
  outputTokens: string | null;
  cacheReadTokens: string | null;
  cacheWriteTokens: string | null;
  reasoningTokens: string | null;
  costUsd: string | null;
};

const toGroup = (row: GroupRow): UsageGroup => ({
  harness: row.harness,
  model: row.model,
  billing: row.billing,
  plan: row.plan,
  project: row.project,
  day: row.day,
  costReported: row.costReported,
  inputTokens: Number(row.inputTokens ?? 0),
  outputTokens: Number(row.outputTokens ?? 0),
  cacheReadTokens: Number(row.cacheReadTokens ?? 0),
  cacheWriteTokens: Number(row.cacheWriteTokens ?? 0),
  reasoningTokens: Number(row.reasoningTokens ?? 0),
  costUsd: Number(row.costUsd ?? 0),
});

const toCost = (row: typeof C.$inferSelect): FixedCost => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  amountUsd: row.amountUsd,
  cadence: row.cadence,
  startedOn: row.startedOn,
  endedOn: row.endedOn,
  note: row.note,
  createdAt: row.createdAt,
});

export function spendRepo(db: Database, ownerId: string): SpendRepo {
  return {
    async upsertUsage(rows, receivedAt) {
      if (!rows.length) return 0;
      const statements = rows.map((row) => {
        const values = {
          project: row.project,
          day: row.endedAt.slice(0, 10),
          startedAt: row.startedAt,
          endedAt: row.endedAt,
          inputTokens: row.inputTokens,
          outputTokens: row.outputTokens,
          cacheReadTokens: row.cacheReadTokens,
          cacheWriteTokens: row.cacheWriteTokens,
          reasoningTokens: row.reasoningTokens,
          costUsd: row.costUsd ?? 0,
          costReported: row.costUsd !== null,
          billing: row.billing,
          plan: row.plan,
          receivedAt,
        };
        return db
          .insert(U)
          .values({ ownerId, harness: row.harness, sessionId: row.sessionId, model: row.model, ...values })
          .onConflictDoUpdate({ target: [U.ownerId, U.harness, U.sessionId, U.model], set: values });
      });
      const [first, ...rest] = statements;
      if (!first) return 0;
      await db.batch([first, ...rest]);
      return rows.length;
    },
    async usageGroups(start, end) {
      const rows = await db
        .select({ ...group, ...totals })
        .from(U)
        .where(and(eq(U.ownerId, ownerId), gte(U.day, start), lt(U.day, end)))
        .groupBy(U.harness, U.model, U.billing, U.plan, U.project, U.day, U.costReported)
        .limit(SPEND_LIMITS.summaryRows);
      return rows.map(toGroup);
    },
    async sessionCounts(start, end, lines = true) {
      const inMonth = and(eq(U.ownerId, ownerId), gte(U.day, start), lt(U.day, end));
      const n = countDistinct(U.sessionId);
      const counts = (rows: readonly { key: string; n: number }[]) => Object.fromEntries(rows.map((row) => [row.key, row.n]));
      if (!lines) {
        const harness = await db.select({ key: U.harness, n }).from(U).where(inMonth).groupBy(U.harness);
        return { harness: counts(harness), model: {}, project: {}, day: {} };
      }
      // A session that used two models, or ran over two days, counts once in each line it belongs to.
      const [harness, model, project, day] = await db.batch([
        db.select({ key: U.harness, n }).from(U).where(inMonth).groupBy(U.harness),
        db.select({ key: U.model, n }).from(U).where(inMonth).groupBy(U.model),
        db.select({ key: U.project, n }).from(U).where(inMonth).groupBy(U.project),
        db.select({ key: U.day, n }).from(U).where(inMonth).groupBy(U.day),
      ]);
      return { harness: counts(harness), model: counts(model), project: counts(project), day: counts(day) };
    },
    async departmentGroups(start, end) {
      const since = new Date(Date.parse(`${start}T00:00:00Z`) - RUN_LOOKBACK_DAYS * 86_400_000).toISOString();
      // Each session goes to the department whose run named it first.
      const named = await db
        .select({ sessionId: R.sessionId, agent: R.agent, first: min(R.startedAt) })
        .from(R)
        .where(and(eq(R.ownerId, ownerId), ne(R.sessionId, ""), gte(R.startedAt, since), lt(R.startedAt, `${end}T00:00:00Z`)))
        .groupBy(R.sessionId, R.agent)
        .orderBy(desc(min(R.startedAt)))
        .limit(MAX_RUN_SESSIONS);
      const agentOf = new Map<string, string>();
      // Newest first, so a cap keeps the month's sessions; a later write is an earlier run, which wins.
      for (const row of named) agentOf.set(row.sessionId, row.agent);
      const result: (UsageGroup & { agent: string; sessionId: string })[] = [];
      for (const ids of chunks([...agentOf.keys()])) {
        const rows = await db
          .select({ sessionId: U.sessionId, ...group, ...totals })
          .from(U)
          .where(and(eq(U.ownerId, ownerId), inArray(U.sessionId, ids), gte(U.day, start), lt(U.day, end)))
          .groupBy(U.sessionId, U.harness, U.model, U.billing, U.plan, U.project, U.day, U.costReported)
          .limit(SPEND_LIMITS.summaryRows);
        for (const row of rows) result.push({ ...toGroup(row), sessionId: row.sessionId, agent: agentOf.get(row.sessionId) ?? "" });
      }
      return result;
    },
    async pruneUsage(keep) {
      const mine = eq(U.ownerId, ownerId);
      const cutoff = db.select({ day: U.day }).from(U).where(mine).orderBy(desc(U.day)).limit(1).offset(keep);
      // Strictly before the cutoff day: the cap is soft, and no row inside the kept window is ever deleted.
      await db.delete(U).where(and(mine, lt(U.day, cutoff)));
    },
    async costs() {
      const rows = await db.select().from(C).where(eq(C.ownerId, ownerId)).orderBy(asc(C.createdAt)).limit(SPEND_LIMITS.fixedCosts);
      return rows.map(toCost);
    },
    async countCosts() {
      const [row] = await db.select({ n: count() }).from(C).where(eq(C.ownerId, ownerId));
      return row?.n ?? 0;
    },
    async insertCost(cost) {
      await db.insert(C).values({ ownerId, ...cost });
    },
    async endCost(id, endedOn) {
      const rows = await db
        .update(C)
        .set({ endedOn })
        .where(and(eq(C.ownerId, ownerId), eq(C.id, id)))
        .returning({ id: C.id });
      return rows.length > 0;
    },
    async deleteCost(id) {
      const rows = await db
        .delete(C)
        .where(and(eq(C.ownerId, ownerId), eq(C.id, id)))
        .returning({ id: C.id });
      return rows.length > 0;
    },
  };
}
