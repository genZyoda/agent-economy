// Owner-scoped storage for drafts, their versions and the owner's comments on
// them. Drizzle only; every query is filtered by the verified owner.
import { and, asc, count, desc, eq, inArray, isNull, lte, notInArray } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { mirrorDraftComments as C, mirrorDrafts as D, mirrorDraftVersions as V } from "../db/schema.ts";
import { DRAFT_LIMITS, type Draft, type DraftComment, type DraftVersion } from "../models/drafts.ts";

/** A draft as listed: everything but its text. */
export type DraftSummary = Omit<Draft, "body">;

/** A version as listed: who saved it, when, and what changed, without its text. */
export type VersionSummary = Pick<DraftVersion, "version" | "status" | "agent" | "runId" | "note" | "at">;

export interface DraftsRepo {
  get(id: string): Promise<Draft | null>;
  /** Every draft, changed most recently first, without their text: at most DRAFT_LIMITS.drafts. */
  list(): Promise<DraftSummary[]>;
  /** One saved version, with its text. */
  version(id: string, version: number): Promise<DraftVersion | null>;
  /** The versions kept of a draft, newest first, without their text. */
  versions(id: string): Promise<VersionSummary[]>;
  /** A new draft with its first version. */
  insert(draft: Draft, first: DraftVersion): Promise<void>;
  /**
   * Saves the next version if the draft is still at `expectedVersion`, marking the given comments addressed by it.
   * False when it changed meanwhile: nothing is written.
   */
  revise(draft: Draft, expectedVersion: number, next: DraftVersion, addressed: readonly string[]): Promise<boolean>;
  /** The owner's comments on a draft, oldest first. */
  comments(id: string): Promise<DraftComment[]>;
  /** Comments not yet addressed, per draft, for the given drafts. */
  openCounts(ids: readonly string[]): Promise<Map<string, number>>;
  addComment(comment: DraftComment): Promise<void>;
  /** Keeps the newest DRAFT_LIMITS.drafts drafts, and of one draft its newest versions and comments. */
  prune(id: string): Promise<void>;
}

const summaryColumns = {
  id: D.id,
  title: D.title,
  status: D.status,
  link: D.link,
  tags: D.tags,
  agent: D.agent,
  runId: D.runId,
  version: D.version,
  createdAt: D.createdAt,
  updatedAt: D.updatedAt,
};

const isUniqueFailure = (error: unknown) => error instanceof Error && /UNIQUE constraint failed/i.test(error.message);

// JSON columns hold whatever was stored; keep only tags.
const tagsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((t): t is string => typeof t === "string") : []);

// D1 binds at most 100 parameters per statement; the owner id takes one.
const IDS_PER_QUERY = 90;
const chunks = (ids: readonly string[]) =>
  Array.from({ length: Math.ceil(ids.length / IDS_PER_QUERY) }, (_, i) => ids.slice(i * IDS_PER_QUERY, (i + 1) * IDS_PER_QUERY));

export function draftsRepo(db: Database, ownerId: string): DraftsRepo {
  const draftRow = (draft: Draft) => ({ ownerId, ...draft });
  const versionRow = (version: DraftVersion) => ({ ownerId, ...version });
  return {
    async get(id) {
      const [row] = await db
        .select()
        .from(D)
        .where(and(eq(D.ownerId, ownerId), eq(D.id, id)))
        .limit(1);
      if (!row) return null;
      const { ownerId: _, ...draft } = row;
      return { ...draft, tags: tagsOf(draft.tags) };
    },
    async list() {
      const rows = await db
        .select(summaryColumns)
        .from(D)
        .where(eq(D.ownerId, ownerId))
        .orderBy(desc(D.updatedAt), desc(D.id))
        .limit(DRAFT_LIMITS.drafts);
      return rows.map((row) => ({ ...row, tags: tagsOf(row.tags) }));
    },
    async version(id, version) {
      const [row] = await db
        .select()
        .from(V)
        .where(and(eq(V.ownerId, ownerId), eq(V.draftId, id), eq(V.version, version)))
        .limit(1);
      if (!row) return null;
      const { ownerId: _, ...kept } = row;
      return { ...kept, tags: tagsOf(kept.tags) };
    },
    async versions(id) {
      return db
        .select({ version: V.version, status: V.status, agent: V.agent, runId: V.runId, note: V.note, at: V.at })
        .from(V)
        .where(and(eq(V.ownerId, ownerId), eq(V.draftId, id)))
        .orderBy(desc(V.version))
        .limit(DRAFT_LIMITS.versions);
    },
    async insert(draft, first) {
      await db.batch([db.insert(D).values(draftRow(draft)), db.insert(V).values(versionRow(first))]);
    },
    async revise(draft, expectedVersion, next, addressed) {
      const save = db
        .update(D)
        .set({
          title: draft.title,
          status: draft.status,
          body: draft.body,
          link: draft.link,
          tags: draft.tags,
          agent: draft.agent,
          runId: draft.runId,
          version: draft.version,
          updatedAt: draft.updatedAt,
        })
        .where(and(eq(D.ownerId, ownerId), eq(D.id, draft.id), eq(D.version, expectedVersion)));
      const mark = addressed.length
        ? [
            db
              .update(C)
              .set({ addressedVersion: draft.version, addressedAt: draft.updatedAt })
              .where(and(eq(C.ownerId, ownerId), eq(C.draftId, draft.id), inArray(C.id, [...addressed]), isNull(C.addressedVersion))),
          ]
        : [];
      // The version row's key is (draft, version): a second save from the same version fails on it, and the batch with it.
      let saved: Awaited<typeof save>;
      try {
        [saved] = await db.batch([save, db.insert(V).values(versionRow(next)), ...mark]);
      } catch (error) {
        if (isUniqueFailure(error)) return false;
        throw error;
      }
      if (saved.meta.changes === 1) return true;
      // The draft wasn't at that version and no newer version had that number kept: take the row back out.
      await db.delete(V).where(and(eq(V.ownerId, ownerId), eq(V.draftId, next.draftId), eq(V.version, next.version), eq(V.at, next.at)));
      return false;
    },
    async comments(id) {
      const rows = await db
        .select()
        .from(C)
        .where(and(eq(C.ownerId, ownerId), eq(C.draftId, id)))
        .orderBy(asc(C.createdAt), asc(C.id))
        .limit(DRAFT_LIMITS.comments);
      return rows.map(({ ownerId: _, ...comment }) => comment);
    },
    async openCounts(ids) {
      const counts = new Map<string, number>();
      for (const part of chunks(ids)) {
        const rows = await db
          .select({ draftId: C.draftId, n: count() })
          .from(C)
          .where(and(eq(C.ownerId, ownerId), inArray(C.draftId, part), isNull(C.addressedVersion)))
          .groupBy(C.draftId)
          .limit(part.length);
        for (const row of rows) counts.set(row.draftId, row.n);
      }
      return counts;
    },
    async addComment(comment) {
      await db.insert(C).values({ ownerId, ...comment });
    },
    async prune(id) {
      const [current] = await db
        .select({ version: D.version })
        .from(D)
        .where(and(eq(D.ownerId, ownerId), eq(D.id, id)))
        .limit(1);
      const keptComments = db
        .select({ id: C.id })
        .from(C)
        .where(and(eq(C.ownerId, ownerId), eq(C.draftId, id)))
        .orderBy(desc(C.createdAt), desc(C.id))
        .limit(DRAFT_LIMITS.comments);
      const oldest = db
        .select({ id: D.id })
        .from(D)
        .where(eq(D.ownerId, ownerId))
        .orderBy(desc(D.updatedAt), desc(D.id))
        .limit(DRAFT_LIMITS.drafts)
        .offset(DRAFT_LIMITS.drafts);
      const gone = (await oldest).map((row) => row.id);
      const trimComments = db.delete(C).where(and(eq(C.ownerId, ownerId), eq(C.draftId, id), notInArray(C.id, keptComments)));
      await db.batch([
        trimComments,
        ...(current
          ? [db.delete(V).where(and(eq(V.ownerId, ownerId), eq(V.draftId, id), lte(V.version, current.version - DRAFT_LIMITS.versions)))]
          : []),
        ...(gone.length
          ? [
              db.delete(V).where(and(eq(V.ownerId, ownerId), inArray(V.draftId, gone))),
              db.delete(C).where(and(eq(C.ownerId, ownerId), inArray(C.draftId, gone))),
              db.delete(D).where(and(eq(D.ownerId, ownerId), inArray(D.id, gone))),
            ]
          : []),
      ]);
    },
  };
}
