// Owner-scoped storage for the integrations the kit reports. Drizzle only;
// every query is filtered by the verified owner.
import { and, asc, count, eq, gte, inArray, lt } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { hiddenIntegrations as H, integrations as I } from "../db/schema.ts";
import { INTEGRATION_LIMITS, type IntegrationRow, type IntegrationSource } from "../models/integrations.ts";

export interface IntegrationsRepo {
  /** Replaces the machine's rows for each listed source with the given ones; returns how many rows were written. */
  replace(machine: string, sources: readonly IntegrationSource[], rows: readonly IntegrationRow[]): Promise<number>;
  /** Drops reports not refreshed since the cutoff. */
  pruneBefore(cutoff: string): Promise<void>;
  /** Rows reported at or after `since`, so a machine that stopped reporting drops out even before a prune. */
  list(since: string): Promise<IntegrationRow[]>;
  /** The apps the owner hid. */
  hiddenApps(): Promise<Set<string>>;
  /** Hides an app (again: keeps the first time) or restores it. */
  setHidden(app: string, hidden: boolean, at: string): Promise<"ok" | "full">;
}

// D1 binds at most 100 parameters per statement; a row binds 9.
const ROWS_PER_INSERT = 9;

export function integrationsRepo(db: Database, ownerId: string): IntegrationsRepo {
  return {
    async replace(machine, sources, rows) {
      if (!sources.length) return 0;
      const clear = db.delete(I).where(and(eq(I.ownerId, ownerId), eq(I.machine, machine), inArray(I.source, [...sources])));
      const inserts = Array.from({ length: Math.ceil(rows.length / ROWS_PER_INSERT) }, (_, i) =>
        db.insert(I).values(rows.slice(i * ROWS_PER_INSERT, (i + 1) * ROWS_PER_INSERT).map((row) => ({ ...row, ownerId }))),
      );
      await db.batch([clear, ...inserts]);
      return rows.length;
    },
    async pruneBefore(cutoff) {
      await db.delete(I).where(and(eq(I.ownerId, ownerId), lt(I.reportedAt, cutoff)));
    },
    async list(since) {
      const rows = await db
        .select()
        .from(I)
        .where(and(eq(I.ownerId, ownerId), gte(I.reportedAt, since)))
        .orderBy(asc(I.app), asc(I.machine), asc(I.source))
        .limit(INTEGRATION_LIMITS.listRows);
      return rows.map((row) => ({
        machine: row.machine,
        source: row.source,
        app: row.app,
        name: row.name,
        kind: row.kind,
        status: row.status,
        lastUsedAt: row.lastUsedAt,
        reportedAt: row.reportedAt,
      }));
    },
    async hiddenApps() {
      const rows = await db
        .select({ app: H.app })
        .from(H)
        .where(eq(H.ownerId, ownerId))
        .orderBy(asc(H.app))
        .limit(INTEGRATION_LIMITS.hidden);
      return new Set(rows.map((r) => r.app));
    },
    async setHidden(app, hidden, at) {
      if (!hidden) {
        await db.delete(H).where(and(eq(H.ownerId, ownerId), eq(H.app, app)));
        return "ok";
      }
      const [already] = await db
        .select({ app: H.app })
        .from(H)
        .where(and(eq(H.ownerId, ownerId), eq(H.app, app)))
        .limit(1);
      if (already) return "ok";
      const [row] = await db.select({ n: count() }).from(H).where(eq(H.ownerId, ownerId));
      if ((row?.n ?? 0) >= INTEGRATION_LIMITS.hidden) return "full";
      await db.insert(H).values({ ownerId, app, hiddenAt: at }).onConflictDoNothing();
      return "ok";
    },
  };
}
