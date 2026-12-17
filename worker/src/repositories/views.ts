// Owner-scoped storage for the owner's views and the history of changes to
// them. Drizzle only; every query is filtered by the verified owner.
import { and, asc, count, desc, eq, isNull, lte, max } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { mirrorViewChanges as H, mirrorViews as W } from "../db/schema.ts";
import { readDefinition, VIEW_LIMITS, type View, type ViewChange, type ViewDefinition } from "../models/views.ts";

/** What a write leaves: the view's new definition and who saved it, or null to remove it. */
export interface ViewWrite {
  name: string;
  next: { definition: ViewDefinition; agent: string } | null;
  /** The version the writer read; null when it makes the view. */
  expectedVersion: number | null;
  change: ViewChange;
}

export interface ViewsRepo {
  /**
   * Every view whose definition still reads, by name. The cap is checked before a save, so two saves at once may pass it:
   * the list is bounded well above it, so no saved view drops out of sight.
   */
  list(): Promise<View[]>;
  get(name: string): Promise<View | null>;
  count(): Promise<number>;
  /** Writes the view if it is still at the version read, with its change (and the undo mark it carries). False when it moved meanwhile. */
  write(write: ViewWrite): Promise<boolean>;
  change(id: string): Promise<ViewChange | null>;
  /** A view's changes, newest first. */
  changes(name: string, limit: number): Promise<ViewChange[]>;
  /** Names whose newest removal isn't undone, removed most recently first: the views the owner may want back. */
  removedNames(limit: number): Promise<{ name: string; at: string }[]>;
  /** Keeps the newest VIEW_LIMITS.changes changes. */
  pruneChanges(): Promise<void>;
}

type ViewRow = typeof W.$inferSelect;
type ChangeRow = typeof H.$inferSelect;

const viewFrom = (row: ViewRow): View | null => {
  const definition = readDefinition(row.definition);
  return definition
    ? { name: row.name, definition, version: row.version, agent: row.agent, createdAt: row.createdAt, updatedAt: row.updatedAt }
    : null;
};

const changeFrom = (row: ChangeRow): ViewChange => ({
  id: row.id,
  at: row.at,
  name: row.name,
  before: row.before === null ? null : readDefinition(row.before),
  after: row.after === null ? null : readDefinition(row.after),
  agent: row.agent,
  runId: row.runId,
  undoes: row.undoes,
  undoneAt: row.undoneAt,
});

export function viewsRepo(db: Database, ownerId: string): ViewsRepo {
  const one = (name: string) => and(eq(W.ownerId, ownerId), eq(W.name, name));
  return {
    async list() {
      const rows = await db
        .select()
        .from(W)
        .where(eq(W.ownerId, ownerId))
        .orderBy(asc(W.name))
        .limit(VIEW_LIMITS.views * 5);
      return rows.flatMap((row) => viewFrom(row) ?? []);
    },
    async get(name) {
      const [row] = await db.select().from(W).where(one(name)).limit(1);
      return row ? viewFrom(row) : null;
    },
    async count() {
      const [row] = await db.select({ n: count() }).from(W).where(eq(W.ownerId, ownerId));
      return row?.n ?? 0;
    },
    async write({ name, next, expectedVersion, change }) {
      const at = change.at;
      const save =
        next === null
          ? db.delete(W).where(and(one(name), eq(W.version, expectedVersion ?? 0)))
          : expectedVersion === null
            ? db
                .insert(W)
                .values({ ownerId, name, definition: next.definition, version: 1, agent: next.agent, createdAt: at, updatedAt: at })
                .onConflictDoNothing()
            : db
                .update(W)
                .set({ definition: next.definition, version: expectedVersion + 1, agent: next.agent, updatedAt: at })
                .where(and(one(name), eq(W.version, expectedVersion)));
      const record = db.insert(H).values({ ownerId, ...change });
      const mark = change.undoes
        ? [
            db
              .update(H)
              .set({ undoneAt: at })
              .where(and(eq(H.ownerId, ownerId), eq(H.id, change.undoes), isNull(H.undoneAt))),
          ]
        : [];
      const [saved, , marked] = await db.batch([save, record, ...mark]);
      if (saved.meta.changes === 1) return true;
      // The view moved meanwhile: take the change (and its undo mark) back out.
      await db.batch([
        db.delete(H).where(and(eq(H.ownerId, ownerId), eq(H.id, change.id))),
        // Only this write's own mark comes back out: one another undo set stays.
        ...(change.undoes && marked?.meta.changes === 1
          ? [
              db
                .update(H)
                .set({ undoneAt: null })
                .where(and(eq(H.ownerId, ownerId), eq(H.id, change.undoes))),
            ]
          : []),
      ]);
      return false;
    },
    async change(id) {
      const [row] = await db
        .select()
        .from(H)
        .where(and(eq(H.ownerId, ownerId), eq(H.id, id)))
        .limit(1);
      return row ? changeFrom(row) : null;
    },
    async changes(name, limit) {
      const rows = await db
        .select()
        .from(H)
        .where(and(eq(H.ownerId, ownerId), eq(H.name, name)))
        .orderBy(desc(H.at), desc(H.id))
        .limit(limit);
      return rows.map(changeFrom);
    },
    async removedNames(limit) {
      const at = max(H.at);
      const rows = await db
        .select({ name: H.name, at })
        .from(H)
        .where(and(eq(H.ownerId, ownerId), isNull(H.after), isNull(H.undoneAt), eq(H.undoes, "")))
        .groupBy(H.name)
        .orderBy(desc(at))
        .limit(limit);
      return rows.flatMap((row) => (row.at === null ? [] : [{ name: row.name, at: row.at }]));
    },
    async pruneChanges() {
      const cutoff = db.select({ at: H.at }).from(H).where(eq(H.ownerId, ownerId)).orderBy(desc(H.at)).limit(1).offset(VIEW_LIMITS.changes);
      await db.delete(H).where(and(eq(H.ownerId, ownerId), lte(H.at, cutoff)));
    },
  };
}
