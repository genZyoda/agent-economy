// The owner's own credentials: kit tokens for the machines the kit runs on,
// the desktop app's pass on each Mac, and single-use login links. Only hashes are stored, each with the
// fingerprint of the owner key that issued it. Drizzle only, scoped to the
// verified owner.
import { and, eq, isNull, lt } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { appPasses, kitTokens, loginLinks } from "../db/schema.ts";
import { ownerKeyFingerprint } from "../models/tokens.ts";

export interface KitTokenRecord {
  id: string;
  label: string;
  tokenHash: string;
  scopes: string;
  createdAt: number;
  expiresAt: number;
  /** Only for the /v1 REST API; MCP refuses it. */
  restOnly: boolean;
}

export interface AppPassRecord {
  id: string;
  label: string;
  tokenHash: string;
  createdAt: number;
}

export interface OwnerAccessRepo {
  /** Stores the desktop app's pass and revokes every earlier one with the same label, in one batch. */
  issueAppPass(pass: AppPassRecord): Promise<void>;
  /** Stores a kit token and revokes every earlier one with the same label, in one batch. Returns how many were revoked. */
  issueKitToken(token: KitTokenRecord): Promise<number>;
  /** Stores a login link's hash, clearing out expired links. */
  createLoginLink(tokenHash: string, expiresAt: number): Promise<void>;
}

/** `ownerKeyHash` is the deployment's OWNER_KEY_HASH: what it issues works only while that key is in force. */
export function ownerAccessRepo(db: Database, ownerId: string, ownerKeyHash: string | undefined): OwnerAccessRepo {
  return {
    async issueKitToken(token) {
      const keyFingerprint = await ownerKeyFingerprint(ownerKeyHash);
      const [revoked] = await db.batch([
        db
          .update(kitTokens)
          .set({ revokedAt: token.createdAt })
          .where(and(eq(kitTokens.ownerId, ownerId), eq(kitTokens.label, token.label), isNull(kitTokens.revokedAt))),
        db.insert(kitTokens).values({ ownerId, ...token, keyFingerprint }),
      ]);
      return revoked.meta.changes;
    },
    async issueAppPass(pass) {
      const keyFingerprint = await ownerKeyFingerprint(ownerKeyHash);
      await db.batch([
        db
          .update(appPasses)
          .set({ revokedAt: pass.createdAt })
          .where(and(eq(appPasses.ownerId, ownerId), eq(appPasses.label, pass.label), isNull(appPasses.revokedAt))),
        db.insert(appPasses).values({ ownerId, ...pass, keyFingerprint }),
      ]);
    },
    async createLoginLink(tokenHash, expiresAt) {
      const keyFingerprint = await ownerKeyFingerprint(ownerKeyHash);
      await db.batch([
        db.delete(loginLinks).where(and(eq(loginLinks.ownerId, ownerId), lt(loginLinks.expiresAt, Date.now()))),
        db.insert(loginLinks).values({ ownerId, tokenHash, expiresAt, keyFingerprint }),
      ]);
    },
  };
}
