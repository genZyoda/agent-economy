// The owner key: 32 random bytes (base64url) that `npm run setup` shows once
// for your password manager. The Worker keeps only its SHA-256 (hex) in the
// OWNER_KEY_HASH secret and compares in constant time. The key signs the
// browser in to the approval page and opens the owner endpoints
// (`Authorization: Owner <key>`); it is never written to disk, so an agent
// with shell access on your machine can't use it to approve its own proposals.
import { and, eq, gt } from "drizzle-orm";
import { database } from "../db/client.ts";
import { loginLinks } from "../db/schema.ts";
import { OWNER_ID, type Env } from "../env.ts";
import type { Actor } from "../ops/core.ts";
import { PERMISSIONS } from "../ops/permissions.ts";
import { AppError } from "../errors.ts";
import { ensureOwner, hash, type SessionOwner } from "./session.ts";
import { ownerKeyFingerprint } from "../models/tokens.ts";

const KEY_PATTERN = /^[A-Za-z0-9_-]{16,200}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;

/** Equal-length strings compared without returning early. */
export function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/** The key in an `Authorization: Owner <key>` header: undefined when absent, null when malformed. */
export function ownerKeyFrom(req: Request): string | null | undefined {
  const header = req.headers.get("authorization");
  if (header === null || !/^Owner\s/i.test(header)) return undefined;
  const key = header.trim().slice(6).trim();
  return KEY_PATTERN.test(key) ? key : null;
}

/**
 * Whether `key` is the owner key. A Worker without a valid OWNER_KEY_HASH
 * refuses every key with `unavailable`, so a half-finished setup can't be
 * signed in to with anything.
 */
export async function verifyOwnerKey(env: Env, key: string): Promise<boolean> {
  const ok = await matchesOwnerKey(env, key);
  if (ok) await ensureOwner(env);
  return ok;
}

/** The comparison alone: the key's SHA-256 against OWNER_KEY_HASH, in constant time. */
export async function matchesOwnerKey(env: Pick<Env, "OWNER_KEY_HASH">, key: string): Promise<boolean> {
  const expected = env.OWNER_KEY_HASH?.trim().toLowerCase() ?? "";
  if (!HASH_PATTERN.test(expected)) throw new AppError("unavailable", "The owner key is not set up yet. Run npm run setup.");
  if (!KEY_PATTERN.test(key)) return false;
  return constantTimeEqual(await hash(key), expected);
}

/** The owner, as the owner key proves them: every permission, but only owner-key operations accept this method. */
export function ownerKeyActor(): Actor {
  return Object.freeze({ ownerId: OWNER_ID, method: "owner_key" as const, permissions: new Set(PERMISSIONS) });
}

/** Uses a login link: valid once, before it expires, and only under the owner key that issued it. Reading it also deletes it. */
export async function consumeLoginLink(env: Env, token: string): Promise<SessionOwner | null> {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const [link] = await database(env.DB)
    .delete(loginLinks)
    .where(
      and(
        eq(loginLinks.tokenHash, await hash(token)),
        gt(loginLinks.expiresAt, Date.now()),
        eq(loginLinks.keyFingerprint, await ownerKeyFingerprint(env.OWNER_KEY_HASH)),
        eq(loginLinks.ownerId, OWNER_ID),
      ),
    )
    .returning({ ownerId: loginLinks.ownerId });
  return link ? { id: link.ownerId } : null;
}
