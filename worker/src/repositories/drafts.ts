// Owner-scoped storage for drafts, their versions and the owner's comments on
// them. Drizzle only; every query is filtered by the verified owner.
import { and, asc, count, desc, eq, exists, inArray, isNull, lte, notExists, notInArray, or } from "drizzle-orm";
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
  /** The given drafts with their text, in no set order. */
  many(ids: readonly string[]): Promise<Draft[]>;
  /** The owner's comments on the given drafts, oldest first. */
  commentsFor(ids: readonly string[]): Promise<DraftComment[]>;
  /** The owner's comments on a draft, oldest first. */
  comments(id: string): Promise<DraftComment[]>;
  /** Comments not yet addressed, per draft, for the given drafts. */
  openCounts(ids: readonly string[]): Promise<Map<string, number>>;
  /** Saves a comment and marks its draft active. False when the draft was gone by then: nothing is kept. */
  addComment(comment: DraftComment): Promise<boolean>;
  /** Keeps the DRAFT_LIMITS.drafts drafts saved or commented on most recently, and of one draft its newest versions and comments. */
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

/** Whether a write failed on a key: Drizzle wraps D1's error, so its causes are read too. */
function isUniqueFailure(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if (/UNIQUE constraint failed/i.test(current.message)) return true;
    current = current.cause;
  }
  return false;
}

// JSON columns hold whatever was stored; keep only tags.
const tagsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((t): t is string => typeof t === "string") : []);

// D1 binds at most 100 parameters per statement; the owner id takes one.
const IDS_PER_QUERY = 90;
const chunks = <T>(items: readonly T[], size = IDS_PER_QUERY): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

export function draftsRepo(db: Database, ownerId: string): DraftsRepo {
  const draftRow = (draft: Draft) => ({ ownerId, ...draft, activeAt: draft.updatedAt, touch: crypto.randomUUID() });
  const draftFrom = ({ ownerId: _, activeAt: _active, touch: _touch, ...draft }: typeof D.$inferSelect): Draft => ({
    ...draft,
    tags: tagsOf(draft.tags),
  });
  const versionRow = (version: DraftVersion) => ({ ownerId, ...version });
  return {
    async get(id) {
      const [row] = await db
        .select()
        .from(D)
        .where(and(eq(D.ownerId, ownerId), eq(D.id, id)))
        .limit(1);
      return row ? draftFrom(row) : null;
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
          activeAt: draft.updatedAt,
          touch: crypto.randomUUID(),
        })
        .where(and(eq(D.ownerId, ownerId), eq(D.id, draft.id), eq(D.version, expectedVersion)));
      // Whether the save above landed, as seen later in the same batch: comments are marked only by a version that was saved.
      const landed = exists(
        db
          .select({ id: D.id })
          .from(D)
          .where(and(eq(D.ownerId, ownerId), eq(D.id, draft.id), eq(D.version, draft.version), eq(D.updatedAt, draft.updatedAt))),
      );
      const mark = addressed.length
        ? [
            db
              .update(C)
              .set({ addressedVersion: draft.version, addressedAt: draft.updatedAt })
              .where(
                and(eq(C.ownerId, ownerId), eq(C.draftId, draft.id), inArray(C.id, [...addressed]), isNull(C.addressedVersion), landed),
              ),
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
    async many(ids) {
      const out: Draft[] = [];
      for (const part of chunks(ids)) {
        const rows = await db
          .select()
          .from(D)
          .where(and(eq(D.ownerId, ownerId), inArray(D.id, part)))
          .limit(part.length);
        out.push(...rows.map(({ ownerId: _, ...draft }) => ({ ...draft, tags: tagsOf(draft.tags) })));
      }
      return out;
    },
    async commentsFor(ids) {
      const out: DraftComment[] = [];
      for (const part of chunks(ids)) {
        const rows = await db
          .select()
          .from(C)
          .where(and(eq(C.ownerId, ownerId), inArray(C.draftId, part)))
          .orderBy(asc(C.createdAt), asc(C.id))
          .limit(part.length * DRAFT_LIMITS.comments);
        out.push(...rows.map(({ ownerId: _, ...comment }) => comment));
      }
      return out;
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
      // Marking the draft active and saving the comment land together, so a prune
      // that runs after this batch sees the draft as just touched and keeps it.
      await db.batch([
        db
          .update(D)
          .set({ activeAt: comment.createdAt, touch: crypto.randomUUID() })
          .where(and(eq(D.ownerId, ownerId), eq(D.id, comment.draftId))),
        db.insert(C).values({ ownerId, ...comment }),
      ]);
      const [draft] = await db
        .select({ id: D.id })
        .from(D)
        .where(and(eq(D.ownerId, ownerId), eq(D.id, comment.draftId)))
        .limit(1);
      if (draft) return true;
      // A prune removed the draft just before: take the comment back out, so nothing is left without its draft.
      await db.delete(C).where(and(eq(C.ownerId, ownerId), eq(C.id, comment.id)));
      return false;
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
        .select({ id: D.id, touch: D.touch })
        .from(D)
        .where(eq(D.ownerId, ownerId))
        .orderBy(desc(D.activeAt), desc(D.id))
        .limit(DRAFT_LIMITS.drafts)
        .offset(DRAFT_LIMITS.drafts);
      const gone = await oldest;
      const trimComments = db.delete(C).where(and(eq(C.ownerId, ownerId), eq(C.draftId, id), notInArray(C.id, keptComments)));
      const draftGone = (draftId: typeof V.draftId | typeof C.draftId) =>
        notExists(
          db
            .select({ id: D.id })
            .from(D)
            .where(and(eq(D.ownerId, ownerId), eq(D.id, draftId))),
        );
      await db.batch([
        trimComments,
        ...(current
          ? [db.delete(V).where(and(eq(V.ownerId, ownerId), eq(V.draftId, id), lte(V.version, current.version - DRAFT_LIMITS.versions)))]
          : []),
        // A draft saved or commented on since it was read has a new touch, so the delete passes it by,
        // and its versions and comments stay with it. Two values bound per draft, so half as many per statement.
        ...chunks(gone, IDS_PER_QUERY / 2).map((part) =>
          db.delete(D).where(and(eq(D.ownerId, ownerId), or(...part.map((row) => and(eq(D.id, row.id), eq(D.touch, row.touch)))))),
        ),
        ...chunks(gone.map((row) => row.id)).flatMap((part) => [
          db.delete(V).where(and(eq(V.ownerId, ownerId), inArray(V.draftId, part), draftGone(V.draftId))),
          db.delete(C).where(and(eq(C.ownerId, ownerId), inArray(C.draftId, part), draftGone(C.draftId))),
        ]),
      ]);
    },
  };
}
