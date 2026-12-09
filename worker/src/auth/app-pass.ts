// The desktop app's pass: `aep_` plus 32 random bytes, sent as a bearer token.
// D1 keeps only its hash, with the fingerprint of the owner key that issued it,
// so a new owner key ends it like every other credential. It gives an
// `app_pass` actor, which the registry lets through only to
// APP_PASS_OPERATIONS: the owner's Approve, Deny and run answers, and a check
// that the pass works. It never opens MCP (MCP takes only OAuth tokens).
import { and, eq, isNull } from "drizzle-orm";
import { database } from "../db/client.ts";
import { appPasses, owners } from "../db/schema.ts";
import { OWNER_ID, type Env } from "../env.ts";
import type { Actor } from "../ops/core.ts";
import { APP_PASS_PERMISSIONS } from "../ops/permissions.ts";
import { APP_PASS_PATTERN, ownerKeyFingerprint, sha256Hex } from "../models/tokens.ts";

const TOUCH_AFTER_MS = 5 * 60 * 1000;

/** Whether a bearer token is shaped like an app pass (and so is checked here, never as an OAuth or kit token). */
export const isAppPass = (token: string) => token.startsWith("aep_");

/** The actor an app pass grants; null when it is unknown, revoked or from an earlier owner key. */
export async function actorForAppPass(env: Pick<Env, "DB" | "OWNER_KEY_HASH">, token: string): Promise<Actor | null> {
  if (!APP_PASS_PATTERN.test(token)) return null;
  const db = database(env.DB);
  const [row] = await db
    .select({ id: appPasses.id, ownerId: appPasses.ownerId, label: appPasses.label, lastUsedAt: appPasses.lastUsedAt })
    .from(appPasses)
    .innerJoin(owners, eq(owners.id, appPasses.ownerId))
    .where(
      and(
        eq(appPasses.tokenHash, await sha256Hex(token)),
        isNull(appPasses.revokedAt),
        eq(appPasses.keyFingerprint, await ownerKeyFingerprint(env.OWNER_KEY_HASH)),
        eq(appPasses.ownerId, OWNER_ID),
      ),
    );
  if (!row) return null;
  const now = Date.now();
  if (now - (row.lastUsedAt ?? 0) > TOUCH_AFTER_MS) await db.update(appPasses).set({ lastUsedAt: now }).where(eq(appPasses.id, row.id));
  return Object.freeze({
    ownerId: row.ownerId,
    method: "app_pass" as const,
    permissions: new Set(APP_PASS_PERMISSIONS),
    clientId: `app:${row.label}`,
    consentId: row.id,
  });
}
