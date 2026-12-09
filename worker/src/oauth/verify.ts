// Access-token verification. A connector's token: the library checks the
// token, its expiry and its resource; D1 then confirms the owner's approval
// still exists and narrows permissions to what the owner approved. A kit
// token: D1 holds its hash, label, expiry and revocation. Both also carry
// the fingerprint of the owner key in force when they were approved or
// issued, and stop working when the owner key is replaced. Both give an
// `oauth` actor, so neither can decide inbox items or answer runs except
// through decide_inbox and answer_run where the owner turned on AGENT_DECISIONS.
import type { Actor } from "../ops/core.ts";
import { isOAuthScope, type Permission } from "../ops/permissions.ts";
import type { BearerVerifier } from "../auth/credentials.ts";
import { hash } from "../auth/session.ts";
import { and, eq, gt, isNull } from "drizzle-orm";
import { database } from "../db/client.ts";
import { kitTokens, oauthConsents as consents, owners } from "../db/schema.ts";
import { OWNER_ID, type Env } from "../env.ts";
import { authorizationServer, GrantPropsSchema } from "./server.ts";
import { ownerKeyFingerprint } from "../models/tokens.ts";

interface ValidatedToken {
  props: unknown;
  scope: string[];
  clientId: string;
  userId: string;
}

/** Kit tokens look like `aek_` plus 43 base64url characters (32 random bytes). */
export const KIT_TOKEN_PATTERN = /^aek_[A-Za-z0-9_-]{43}$/;
const TOUCH_AFTER_MS = 5 * 60 * 1000;

export async function actorForToken(env: Pick<Env, "DB" | "OWNER_KEY_HASH">, token: ValidatedToken): Promise<Actor | null> {
  const parsed = GrantPropsSchema.safeParse(token.props);
  if (!parsed.success || parsed.data.ownerId !== token.userId || parsed.data.ownerId !== OWNER_ID) return null;
  const props = parsed.data;
  const db = database(env.DB);
  // The approval must still exist, unrevoked, for an owner who still exists.
  const [consent] = await db
    .select({ ownerId: consents.ownerId, clientId: consents.clientId, scopes: consents.scopes, lastUsedAt: consents.lastUsedAt })
    .from(consents)
    .innerJoin(owners, eq(owners.id, consents.ownerId))
    .where(
      and(
        eq(consents.id, props.consentId),
        isNull(consents.revokedAt),
        eq(consents.keyFingerprint, await ownerKeyFingerprint(env.OWNER_KEY_HASH)),
      ),
    );
  if (!consent || consent.ownerId !== props.ownerId || consent.clientId !== token.clientId) return null;
  const approved = new Set(consent.scopes.split(" "));
  const permissions = new Set<Permission>(token.scope.filter((s): s is Permission => isOAuthScope(s) && approved.has(s)));
  const now = Date.now();
  if (now - (consent.lastUsedAt ?? 0) > TOUCH_AFTER_MS) {
    await db.update(consents).set({ lastUsedAt: now }).where(eq(consents.id, props.consentId));
  }
  return Object.freeze({
    ownerId: consent.ownerId,
    method: "oauth" as const,
    permissions,
    clientId: consent.clientId,
    consentId: props.consentId,
  });
}

/** The actor a kit token grants, and when it expires; null when unknown, revoked or expired. */
export async function actorForKitToken(
  env: Pick<Env, "DB" | "OWNER_KEY_HASH">,
  token: string,
): Promise<{ actor: Actor; expiresAt: number; restOnly: boolean } | null> {
  if (!KIT_TOKEN_PATTERN.test(token)) return null;
  const db = database(env.DB);
  const now = Date.now();
  const [row] = await db
    .select({
      id: kitTokens.id,
      ownerId: kitTokens.ownerId,
      label: kitTokens.label,
      scopes: kitTokens.scopes,
      expiresAt: kitTokens.expiresAt,
      lastUsedAt: kitTokens.lastUsedAt,
      restOnly: kitTokens.restOnly,
    })
    .from(kitTokens)
    .innerJoin(owners, eq(owners.id, kitTokens.ownerId))
    .where(
      and(
        eq(kitTokens.tokenHash, await hash(token)),
        isNull(kitTokens.revokedAt),
        gt(kitTokens.expiresAt, now),
        eq(kitTokens.keyFingerprint, await ownerKeyFingerprint(env.OWNER_KEY_HASH)),
        eq(kitTokens.ownerId, OWNER_ID),
      ),
    );
  if (!row) return null;
  if (now - (row.lastUsedAt ?? 0) > TOUCH_AFTER_MS) await db.update(kitTokens).set({ lastUsedAt: now }).where(eq(kitTokens.id, row.id));
  const permissions = new Set<Permission>(row.scopes.split(" ").filter(isOAuthScope));
  return {
    actor: Object.freeze({ ownerId: row.ownerId, method: "oauth" as const, permissions, clientId: `kit:${row.label}`, consentId: row.id }),
    expiresAt: row.expiresAt,
    restOnly: row.restOnly,
  };
}

export function accessTokenVerifier(env: Env): BearerVerifier {
  return async (token, resource) => {
    if (KIT_TOKEN_PATTERN.test(token)) return (await actorForKitToken(env, token))?.actor ?? null;
    const validated = await authorizationServer(env).validateToken(resource, token, env);
    return validated ? actorForToken(env, validated) : null;
  };
}
