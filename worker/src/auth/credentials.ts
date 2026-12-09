// Turns request credentials into a trusted Actor. Exactly one credential type
// may be presented; an invalid bearer token or owner key never falls back to
// a cookie.
import { type Actor } from "../ops/core.ts";
import { AppError } from "../errors.ts";
import type { Env } from "../env.ts";
import { sessionActor, sessionOwner, sessionToken } from "./session.ts";
import { ownerKeyActor, ownerKeyFrom, verifyOwnerKey } from "./owner-key.ts";
import { actorForAppPass, isAppPass } from "./app-pass.ts";

// Verifies an access token for one resource and returns the actor it grants,
// or null when the token is missing, expired, revoked or for another resource.
export type BearerVerifier = (token: string, resource: string) => Promise<Actor | null>;

export type CredentialResult = { kind: "none" } | { kind: "actor"; actor: Actor } | { kind: "error"; error: AppError };

export function bearerToken(req: Request): string | null | undefined {
  const header = req.headers.get("authorization");
  if (header === null || !/^Bearer\s/i.test(header)) return undefined; // absent, or another scheme
  const match = /^Bearer ([A-Za-z0-9\-._~+/:]+=*)$/.exec(header.trim());
  return match ? match[1] : null; // null = present but malformed
}

export async function resolveHttpCredentials(
  req: Request,
  env: Env,
  resource: string,
  verifyBearer: BearerVerifier,
): Promise<CredentialResult> {
  const authorization = req.headers.get("authorization");
  const bearer = bearerToken(req);
  const ownerKey = ownerKeyFrom(req);
  const cookie = sessionToken(req, env);
  if (authorization !== null && bearer === undefined && ownerKey === undefined) {
    return { kind: "error", error: new AppError("invalid_token", "Use Authorization: Bearer <token> or Owner <key>.") };
  }
  if (authorization !== null && cookie) {
    return {
      kind: "error",
      error: new AppError("ambiguous_credentials", "Send either a session cookie or an Authorization header, not both."),
    };
  }
  if (ownerKey !== undefined) {
    try {
      return ownerKey && (await verifyOwnerKey(env, ownerKey))
        ? { kind: "actor", actor: ownerKeyActor() }
        : { kind: "error", error: new AppError("unauthenticated", "That owner key is not right.") };
    } catch (error) {
      return { kind: "error", error: AppError.from(error) };
    }
  }
  if (bearer !== undefined) {
    // The desktop app's pass is checked on its own, never as an OAuth or kit token.
    const actor = !bearer ? null : isAppPass(bearer) ? await actorForAppPass(env, bearer) : await verifyBearer(bearer, resource);
    return actor
      ? { kind: "actor", actor }
      : { kind: "error", error: new AppError("invalid_token", "The access token is invalid or has expired.") };
  }
  if (cookie) {
    const owner = await sessionOwner(req, env);
    return owner
      ? { kind: "actor", actor: sessionActor(owner) }
      : { kind: "error", error: new AppError("unauthenticated", "Your session has ended. Please sign in again.") };
  }
  return { kind: "none" };
}
