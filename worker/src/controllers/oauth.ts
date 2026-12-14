// OAuth adapter: protocol endpoints served by the library, protected-resource
// metadata, and the owner's consent page at /authorize. Connectors such as
// claude.ai and ChatGPT come through here; the owner signs in with the owner
// key on /login (a session cookie) and approves them on the consent page.
import { changeAnnouncer } from "./change-feed.ts";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { decodeJwt } from "jose";
import { AuthorizationError, CimdFetchError, OAuthResourceServer } from "@cloudflare/workers-oauth-provider";
import { sessionOwner } from "../auth/session.ts";
import { isOAuthScope } from "../ops/permissions.ts";
import { authorizationServer, type GrantProps } from "../oauth/server.ts";
import { consentPage } from "../oauth/consent-page.ts";
import { messagePage, PAGE_CSP } from "../views/html.ts";
import { mcpResource, REST_RESOURCE_PATH, restResource } from "../oauth/resources.ts";
import { and, eq, isNull, ne } from "drizzle-orm";
import { database } from "../db/client.ts";
import { oauthConsents as consents } from "../db/schema.ts";
import { OWNER_ID, type Env } from "../env.ts";
import type { AppEnv } from "./http.ts";
import { AppError } from "../errors.ts";
import { ownerKeyFingerprint } from "../models/tokens.ts";

/**
 * Security headers for the consent page. Browsers apply form-action to the
 * redirect that follows a form submission too, so it must allow the
 * assistant's redirect URI (already checked against the client's registration
 * by the OAuth library) or Allow and Deny are silently blocked.
 */
export function consentPageSecurity(redirectUri: string) {
  const target = new URL(redirectUri);
  // App schemes (e.g. cursor://) have no web origin; CSP names them by scheme.
  const source = target.protocol === "http:" || target.protocol === "https:" ? target.origin : target.protocol;
  return {
    "Content-Security-Policy": PAGE_CSP.replace("form-action 'self'", `form-action 'self' ${source}`),
    "Referrer-Policy": "same-origin",
  };
}

// The REST resource only needs its RFC 9728 metadata document from the
// library; /v1 requests themselves are handled by the HTTP adapter. It never
// accepts a token, so its grant props type is never.
const restMetadata = new Map<string, OAuthResourceServer<Env, never>>();
function restMetadataServer(env: Env) {
  let server = restMetadata.get(env.ORIGIN);
  if (!server) {
    server = new OAuthResourceServer<Env, never>({
      resourceMetadata: {
        resource: restResource(env),
        authorization_servers: [env.ORIGIN],
        bearer_methods_supported: ["header"],
        resource_name: "agent-economy REST API",
      },
      requiredScopes: ["mirror:read"],
      validateToken: () => async () => null,
      handler: { fetch: () => new Response(null, { status: 404 }) },
    });
    restMetadata.set(env.ORIGIN, server);
  }
  return server;
}

function renderAuthorizationError(error: unknown): Response {
  if (error instanceof AuthorizationError) {
    if (error.redirectTo) return Response.redirect(error.redirectTo, 302);
    return messagePage("This connection request cannot continue", error.description || "Start connecting again from your assistant.");
  }
  if (error instanceof CimdFetchError)
    return messagePage("This app could not be verified", "Its published details could not be loaded. Try again later.");
  throw error;
}

async function authorizeGet(c: Context<AppEnv>) {
  const env = c.env,
    req = c.req.raw;
  try {
    if (!(await sessionOwner(req, env))) {
      const url = new URL(req.url);
      return Response.redirect(`${env.ORIGIN}/login?returnTo=${encodeURIComponent(url.pathname + url.search)}`, 303);
    }
    // Client IDs may be URLs. Do not resolve their metadata until the owner
    // has signed in: otherwise this is an anonymous outbound-fetch endpoint.
    const oauth = authorizationServer(env).getOAuthApi(env);
    const request = await oauth.parseAuthRequest(req);
    const details = await oauth.describeConsent(request);
    const consent = await oauth.beginConsent(request);
    consent.headers.set("Content-Type", "text/html; charset=utf-8");
    for (const [name, value] of Object.entries(consentPageSecurity(request.redirectUri))) consent.headers.set(name, value);
    return new Response(consentPage(details, consent.handle), { headers: consent.headers });
  } catch (error) {
    return renderAuthorizationError(error);
  }
}

async function authorizePost(c: Context<AppEnv>) {
  const env = c.env,
    req = c.req.raw;
  const oauth = authorizationServer(env).getOAuthApi(env);
  try {
    if (req.headers.get("origin") !== env.ORIGIN) return AppError.forbidden("Requests must come from the authorization page.").toResponse();
    const owner = await sessionOwner(req, env);
    if (!owner) return messagePage("Please sign in again", "Your session ended. Start connecting again from your assistant.", 401);
    const form = await req.formData();
    const handle = String(form.get("handle") ?? "");
    const chosen = [...new Set(form.getAll("scope").map(String))];
    const permissions = chosen.filter(isOAuthScope);
    if (form.get("decision") !== "approve" || permissions.length === 0) {
      const denied = await oauth.denyConsent(req, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const approved = await oauth.approveConsent(req, handle, { scope: permissions });
    const request = approved.request;
    const client = await oauth.lookupClient(request.clientId);
    const resource = request.resource ?? mcpResource(env);
    const consentId = crypto.randomUUID();
    const granted = request.scope.filter(isOAuthScope);
    const db = database(env.DB);
    await db.insert(consents).values({
      id: consentId,
      ownerId: owner.id,
      clientId: request.clientId,
      clientName: (client?.clientName || request.clientId).slice(0, 200),
      redirectUri: request.redirectUri,
      resource,
      scopes: granted.join(" "),
      createdAt: Date.now(),
      keyFingerprint: await ownerKeyFingerprint(env.OWNER_KEY_HASH),
    });
    const props: GrantProps = { ownerId: owner.id, consentId };
    const { redirectTo } = await oauth.completeAuthorization({
      request,
      userId: owner.id,
      metadata: { consentId },
      scope: request.scope,
      props,
    });
    // The library replaces this client's earlier grant for the same resource
    // (per redirect URI for metadata-document clients); mirror that in D1.
    const cimd = request.clientId.startsWith("https://");
    await db
      .update(consents)
      .set({ revokedAt: Date.now() })
      .where(
        and(
          eq(consents.ownerId, owner.id),
          eq(consents.clientId, request.clientId),
          eq(consents.resource, resource),
          ne(consents.id, consentId),
          isNull(consents.revokedAt),
          cimd ? eq(consents.redirectUri, request.redirectUri) : undefined,
        ),
      );
    // A new assistant is connected (and any earlier grant of its replaced): clients listing connections reload.
    changeAnnouncer(env, env.ctx)(["connections"]);
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    return renderAuthorizationError(error);
  }
}

// No refresh tokens are issued. Refreshes are refused outright, so a client
// that holds one from elsewhere asks the owner to approve it again.
function refreshRefused(): Response {
  const body = { error: "invalid_grant", error_description: "Refresh tokens are not issued. Connect again." };
  return Response.json(body, { status: 400, headers: { "Cache-Control": "no-store" } });
}

/** The untrusted client ID only chooses whether metadata lookup is allowed;
 * the OAuth library still verifies the assertion, PKCE, code and resource. */
function metadataClient(form: FormData | null): string | null {
  const client = form?.get("client_id");
  if (typeof client === "string" && client) return client.startsWith("https://") ? client : null;
  const assertion = form?.get("client_assertion");
  if (typeof assertion !== "string") return null;
  try {
    const { iss } = decodeJwt(assertion);
    return typeof iss === "string" && iss.startsWith("https://") ? iss : null;
  } catch {
    return null;
  }
}

async function approvedMetadataClient(env: Env, clientId: string | null): Promise<boolean> {
  if (!clientId) return false;
  const [approved] = await database(env.DB)
    .select({ id: consents.id })
    .from(consents)
    .where(
      and(
        eq(consents.ownerId, OWNER_ID),
        eq(consents.clientId, clientId),
        isNull(consents.revokedAt),
        eq(consents.keyFingerprint, await ownerKeyFingerprint(env.OWNER_KEY_HASH)),
      ),
    )
    .limit(1);
  return !!approved;
}

// The token endpoint. Failures reach the library's onError hook.
async function tokenEndpoint(c: Context<AppEnv>) {
  if (c.req.method !== "POST") return authorizationServer(c.env).fetch(c.req.raw, c.env, c.env.ctx);
  const form = await c.req.raw
    .clone()
    .formData()
    .catch(() => null);
  const grantType = String(form?.get("grant_type") ?? "unknown").slice(0, 60);
  // A token exchange has no website cookie, but the owner must already have
  // approved its client. Unknown metadata URLs must never trigger a fetch,
  // including client IDs supplied through Basic or JWT authentication.
  const clientMetadata = grantType !== "refresh_token" && (await approvedMetadataClient(c.env, metadataClient(form)));
  return grantType === "refresh_token"
    ? refreshRefused()
    : authorizationServer(c.env, { clientMetadata }).fetch(c.req.raw, c.env, c.env.ctx);
}

export function mountOAuth(app: OpenAPIHono<AppEnv>) {
  const protocol = (c: Context<AppEnv>) => authorizationServer(c.env).fetch(c.req.raw, c.env, c.env.ctx);
  app.on(["GET", "OPTIONS"], "/.well-known/oauth-authorization-server", protocol);
  app.on(["POST", "OPTIONS"], "/oauth/token", tokenEndpoint);
  app.on(["POST", "OPTIONS"], "/oauth/register", protocol);
  app.on(["GET", "OPTIONS"], `/.well-known/oauth-protected-resource${REST_RESOURCE_PATH}`, (c) =>
    restMetadataServer(c.env).fetch(c.req.raw, c.env, c.env.ctx),
  );
  app.get("/authorize", authorizeGet);
  app.post("/authorize", authorizePost);
}
