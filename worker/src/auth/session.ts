// Approval-page sessions: an opaque random token in an HttpOnly cookie; D1
// stores only its SHA-256 hash with an expiry and the fingerprint of the owner
// key it was signed in with, so replacing the owner key ends every session.
import { PERMISSIONS } from "../ops/permissions.ts";
import type { Actor } from "../ops/core.ts";
import { and, eq, gt, lt } from "drizzle-orm";
import { database } from "../db/client.ts";
import { owners, sessions } from "../db/schema.ts";
import { OWNER_ID, type Env } from "../env.ts";

import { ownerKeyFingerprint, randomHexToken, sha256Hex } from "../models/tokens.ts";

/** SHA-256 of a string, as lowercase hex. */
export const hash = sha256Hex;
export const randomToken = randomHexToken;

/** Sessions last 30 days. */
export const SESSION_SECONDS = 30 * 86400;

const secure = (env: Pick<Env, "ORIGIN">) => env.ORIGIN.startsWith("https:");

export function cookieName(env: Pick<Env, "ORIGIN">) {
  return `${secure(env) ? "__Host-" : ""}ae_session`;
}

export function setCookie(env: Pick<Env, "ORIGIN">, token: string, seconds: number) {
  return `${cookieName(env)}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure(env) ? "; Secure" : ""}`;
}

export function readCookie(req: Request, name: string) {
  return (
    req.headers
      .get("cookie")
      ?.split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith(name + "="))
      ?.slice(name.length + 1) || ""
  );
}

export function sessionToken(req: Request, env: Env) {
  return readCookie(req, cookieName(env));
}

export interface SessionOwner {
  id: string;
}

export async function sessionOwner(req: Request, env: Env): Promise<SessionOwner | null> {
  const token = sessionToken(req, env);
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const [owner] = await database(env.DB)
    .select({ id: owners.id })
    .from(sessions)
    .innerJoin(owners, eq(owners.id, sessions.ownerId))
    .where(
      and(
        eq(sessions.tokenHash, await hash(token)),
        gt(sessions.expiresAt, Date.now()),
        eq(sessions.keyFingerprint, await ownerKeyFingerprint(env.OWNER_KEY_HASH)),
        eq(owners.id, OWNER_ID),
      ),
    );
  return owner ?? null;
}

// The signed-in owner on the approval page holds every permission. Which
// operations a session may call is still limited by each operation's
// accepted credentials (the owner endpoints take only the owner key).
export function sessionActor(owner: SessionOwner): Actor {
  return Object.freeze({ ownerId: owner.id, method: "session" as const, permissions: new Set(PERMISSIONS) });
}

/** Records the owner, once. Every owner-scoped row references it. */
export async function ensureOwner(env: Env) {
  await database(env.DB).insert(owners).values({ id: OWNER_ID, createdAt: Date.now() }).onConflictDoNothing();
}

export async function createSession(env: Env, ownerId: string) {
  const token = randomToken();
  const db = database(env.DB);
  const now = Date.now();
  // Clear out expired sessions while recording this one.
  await db.batch([
    db.delete(sessions).where(lt(sessions.expiresAt, now)),
    db.insert(sessions).values({
      tokenHash: await hash(token),
      ownerId,
      expiresAt: now + SESSION_SECONDS * 1000,
      keyFingerprint: await ownerKeyFingerprint(env.OWNER_KEY_HASH),
    }),
  ]);
  return token;
}

export async function deleteSession(req: Request, env: Env) {
  const token = sessionToken(req, env);
  if (token)
    await database(env.DB)
      .delete(sessions)
      .where(eq(sessions.tokenHash, await hash(token)));
}
