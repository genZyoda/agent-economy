// The owner's own credentials: kit tokens for the machines the kit runs on,
// and single-use login links. Only hashes are stored. Drizzle only, scoped
// to the verified owner.
import { and, eq, isNull, lt } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { kitTokens, loginLinks } from "../db/schema.ts";

export interface KitTokenRecord {
  id: string;
  label: string;
  tokenHash: string;
  scopes: string;
  createdAt: number;
  expiresAt: number;
}

export interface OwnerAccessRepo {
  /** Stores a kit token and revokes every earlier one with the same label, in one batch. Returns how many were revoked. */
  issueKitToken(token: KitTokenRecord): Promise<number>;
  /** Stores a login link's hash, clearing out expired links. */
  createLoginLink(tokenHash: string, expiresAt: number): Promise<void>;
}

export function ownerAccessRepo(db: Database, ownerId: string): OwnerAccessRepo {
  return {
    async issueKitToken(token) {
      const [revoked] = await db.batch([
        db
          .update(kitTokens)
          .set({ revokedAt: token.createdAt })
          .where(and(eq(kitTokens.ownerId, ownerId), eq(kitTokens.label, token.label), isNull(kitTokens.revokedAt))),
        db.insert(kitTokens).values({ ownerId, ...token }),
      ]);
      return revoked.meta.changes;
    },
    async createLoginLink(tokenHash, expiresAt) {
      await db.batch([
        db.delete(loginLinks).where(and(eq(loginLinks.ownerId, ownerId), lt(loginLinks.expiresAt, Date.now()))),
        db.insert(loginLinks).values({ ownerId, tokenHash, expiresAt }),
      ]);
    },
  };
}
