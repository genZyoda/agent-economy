// What the daily usage report needs that the Mirror's own repository doesn't
// already count: this copy's random install id and the last day it reported
// (one small key-value record, no table), and the week's sessions per harness
// next to how many of them got memory at session start. Drizzle only, scoped
// to the owner.
import { and, countDistinct, eq, gte, ne } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client.ts";
import { mirrorEvents as E, mirrorMemoryLog as L } from "../db/schema.ts";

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
      const injected = db
        .selectDistinct({ sessionId: L.sessionId })
        .from(L)
        .where(and(eq(L.ownerId, ownerId), eq(L.op, "inject"), gte(L.at, since), ne(L.sessionId, "")))
        .as("injected");
      return db
        .select({ harness: E.harness, sessions: countDistinct(E.sessionId), injectedSessions: countDistinct(injected.sessionId) })
        .from(E)
        .leftJoin(injected, eq(injected.sessionId, E.sessionId))
        .where(and(eq(E.ownerId, ownerId), eq(E.kind, "session_start"), gte(E.receivedAt, since)))
        .groupBy(E.harness);
    },
    async injectedSessions(since) {
      const [row] = await db
        .select({ n: countDistinct(L.sessionId) })
        .from(L)
        .where(and(eq(L.ownerId, ownerId), eq(L.op, "inject"), gte(L.at, since), ne(L.sessionId, "")));
      return row?.n ?? 0;
    },
  };
}
