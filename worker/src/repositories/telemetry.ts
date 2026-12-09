// What the daily usage report needs that the Mirror's own repository doesn't
// already count: this copy's random install id and the last day it reported
// (one small key-value record, no table), and the week's sessions per harness
// next to how many of them got memory at session start; and the server
// failures this Worker answered, by route class. Drizzle only, scoped to the
// owner, except the failures, which belong to the deployment (one can come
// before anyone signs in).
import { and, count, countDistinct, eq, gte, lt, ne } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client.ts";
import { mirrorEvents as E, mirrorMemoryLog as L, telemetryFailures as F } from "../db/schema.ts";
import { SESSION_READ_CAP, sessionsPerHarness, type FailureKind } from "../models/telemetry.ts";

/** The key-value record holding the install id; nothing else is stored under it. */
const STATE_KEY = "telemetry:install";

const State = z.object({
  installId: z.uuid(),
  lastDay: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
});
export type TelemetryState = z.infer<typeof State>;

export interface HarnessSessions {
  harness: string;
  sessions: number;
  injectedSessions: number;
}

export interface TelemetryRepo {
  /** The install id and last reported day, made (with a fresh random id) the first time it's asked for. */
  state(): Promise<TelemetryState>;
  /** Records the day as reported. */
  markReported(state: TelemetryState, day: string): Promise<void>;
  /** Sessions started since `since` per harness, and of those, how many got memory at session start. */
  harnessSessions(since: string): Promise<HarnessSessions[]>;
  /** Distinct sessions that got memory at session start since `since`. */
  injectedSessions(since: string): Promise<number>;
  /** Records one server failure of this kind at this time. */
  recordFailure(kind: FailureKind, at: string): Promise<void>;
  /** Server failures recorded since `since`, per kind (kinds with none are left out). */
  failures(since: string): Promise<{ kind: FailureKind; count: number }[]>;
  /** Forgets failures recorded before `before`. */
  pruneFailures(before: string): Promise<void>;
}

export function telemetryRepo(db: Database, kv: KVNamespace, ownerId: string): TelemetryRepo {
  return {
    async state() {
      // A failed read throws (the report is skipped today); only a missing or malformed record gets a fresh id.
      const saved = State.safeParse(await kv.get(STATE_KEY, "json"));
      if (saved.success) return saved.data;
      const fresh: TelemetryState = { installId: crypto.randomUUID(), lastDay: null };
      await kv.put(STATE_KEY, JSON.stringify(fresh));
      return fresh;
    },
    async markReported(state, day) {
      await kv.put(STATE_KEY, JSON.stringify({ installId: state.installId, lastDay: day }));
    },
    async harnessSessions(since) {
      // Two reads that each seek an index and touch every row once, combined in the model (see sessionsPerHarness), each
      // capped so a copy with an unusual week reads a bounded amount; past the cap the counts are floors.
      const [starts, injected] = await db.batch([
        db
          .selectDistinct({ harness: E.harness, sessionId: E.sessionId })
          .from(E)
          .where(and(eq(E.ownerId, ownerId), eq(E.kind, "session_start"), gte(E.receivedAt, since)))
          .limit(SESSION_READ_CAP),
        db
          .selectDistinct({ sessionId: L.sessionId })
          .from(L)
          .where(and(eq(L.ownerId, ownerId), eq(L.op, "inject"), gte(L.at, since), ne(L.sessionId, "")))
          .limit(SESSION_READ_CAP),
      ]);
      return sessionsPerHarness(
        starts,
        injected.map((r) => r.sessionId),
      );
    },
    async injectedSessions(since) {
      const [row] = await db
        .select({ n: countDistinct(L.sessionId) })
        .from(L)
        .where(and(eq(L.ownerId, ownerId), eq(L.op, "inject"), gte(L.at, since), ne(L.sessionId, "")));
      return row?.n ?? 0;
    },
    async recordFailure(kind, at) {
      await db.insert(F).values({ id: crypto.randomUUID(), kind, at });
    },
    async failures(since) {
      return db.select({ kind: F.kind, count: count() }).from(F).where(gte(F.at, since)).groupBy(F.kind);
    },
    async pruneFailures(before) {
      await db.delete(F).where(lt(F.at, before));
    },
  };
}
