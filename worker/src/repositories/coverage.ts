// Owner-scoped reads for context coverage (mirror_metrics): session starts the hooks
// captured, the sessions the kit read from the engines' own logs, the memory
// log's injections and misses, and the captured-conversation backlog. Read
// only, Drizzle only, every query filtered by the verified owner and bounded.
import { and, count, desc, eq, gte, inArray, isNotNull, isNull, max, min } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { mirrorEvents as E, mirrorMemoryLog as L, spendUsage as U } from "../db/schema.ts";
import type { InjectionRow, SessionStartRow, UsageSessionRow } from "../models/coverage.ts";

/** A read and whether it stopped at its limit. */
export interface Bounded<T> {
  rows: T[];
  truncated: boolean;
}

export interface CoverageRepo {
  /** Session starts the hooks captured at or after `since`, newest first. */
  sessionStarts(since: string, limit: number): Promise<Bounded<SessionStartRow>>;
  /** Sessions the kit read from the engines' logs that started at or after `since`, one row per engine and session. */
  usageSessions(since: string, limit: number): Promise<Bounded<UsageSessionRow>>;
  /** Session-start injections at or after `since`, newest first. */
  injections(since: string, limit: number): Promise<Bounded<InjectionRow>>;
  /** `missed` rows at or after `since`. */
  misses(since: string): Promise<number>;
  /** When a captured turn (not a session start or end) was last marked processed, if one still kept was. */
  lastProcessedTurnAt(): Promise<string | null>;
  /** Captured turns waiting to be read, and when the oldest arrived. */
  backlog(): Promise<{ turns: number; oldestAt: string | null }>;
}

const stringsIn = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
const bounded = <T>(rows: T[], limit: number): Bounded<T> => ({ rows: rows.slice(0, limit), truncated: rows.length > limit });

export function coverageRepo(db: Database, ownerId: string): CoverageRepo {
  return {
    async sessionStarts(since, limit) {
      const rows = await db
        .select({ sessionId: E.sessionId, harness: E.harness, repo: E.repo, cwd: E.cwd, traffic: E.traffic, source: E.text, at: E.at })
        .from(E)
        .where(and(eq(E.ownerId, ownerId), eq(E.kind, "session_start"), gte(E.at, since)))
        .orderBy(desc(E.at))
        .limit(limit + 1);
      return bounded(rows, limit);
    },
    async usageSessions(since, limit) {
      const rows = await db
        .select({ sessionId: U.sessionId, harness: U.harness, project: max(U.project) })
        .from(U)
        .where(and(eq(U.ownerId, ownerId), gte(U.startedAt, since)))
        .groupBy(U.harness, U.sessionId)
        .limit(limit + 1);
      return bounded(
        rows.map((r) => ({ sessionId: r.sessionId, harness: r.harness, project: r.project ?? "" })),
        limit,
      );
    },
    async injections(since, limit) {
      const rows = await db
        .select({
          sessionId: L.sessionId,
          at: L.at,
          harness: L.harness,
          repo: L.repo,
          namespaces: L.namespaces,
          source: L.source,
          traffic: L.traffic,
          memoryIds: L.memoryIds,
          contextChars: L.contextChars,
        })
        .from(L)
        .where(and(eq(L.ownerId, ownerId), eq(L.op, "inject"), gte(L.at, since)))
        .orderBy(desc(L.at))
        .limit(limit + 1);
      return bounded(
        rows.map((r) => ({ ...r, namespaces: stringsIn(r.namespaces), memoryIds: stringsIn(r.memoryIds) })),
        limit,
      );
    },
    async misses(since) {
      const [row] = await db
        .select({ n: count() })
        .from(L)
        .where(and(eq(L.ownerId, ownerId), eq(L.op, "missed"), gte(L.at, since)));
      return row?.n ?? 0;
    },
    async lastProcessedTurnAt() {
      const [row] = await db
        .select({ at: max(E.processedAt) })
        .from(E)
        .where(and(eq(E.ownerId, ownerId), inArray(E.kind, ["user", "assistant", "subagent"]), isNotNull(E.processedAt)));
      return row?.at ?? null;
    },
    async backlog() {
      const [row] = await db
        .select({ n: count(), oldest: min(E.receivedAt) })
        .from(E)
        .where(and(eq(E.ownerId, ownerId), inArray(E.kind, ["user", "assistant", "subagent"]), isNull(E.processedAt)));
      return { turns: row?.n ?? 0, oldestAt: row?.oldest ?? null };
    },
  };
}
