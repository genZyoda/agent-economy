// OAuth 2.1 authorization server for connectors (claude.ai, ChatGPT and other
// MCP clients). The owner signs in to the approval page with the owner key;
// this Worker then issues its own resource-bound access tokens after the
// owner approves a client on the consent page.
import { OAuthAuthorizationServer } from "@cloudflare/workers-oauth-provider";
import { z } from "zod";
import { OAUTH_SCOPES } from "../ops/permissions.ts";
import type { Env } from "../env.ts";
import { mcpResource, restResource } from "./resources.ts";
import { reportOAuthError } from "../observability.ts";

// One access token per connection, valid for 30 days, and no refresh tokens.
// Rotating refresh tokens break when an assistant refreshes twice at once, and
// the MCP spec lets a server issue none: when the token expires the assistant
// asks the owner to approve it again. Disconnecting still works at once,
// because every request rechecks the owner's approval in D1.
export const DEFAULT_ACCESS_TOKEN_TTL = 30 * 86400;
const MAX_ACCESS_TOKEN_TTL = 90 * 86400;

// Stored with each grant (encrypted by the library). The authoritative
// permissions and revocation state live in D1 under consentId. Props read back
// from the token store are checked against this schema before use.
export const GrantPropsSchema = z.object({ ownerId: z.string(), consentId: z.string() });
export type GrantProps = z.infer<typeof GrantPropsSchema>;

const servers = new Map<string, OAuthAuthorizationServer<Env>>();

export function authorizationServer(env: Env, { clientMetadata = true }: { clientMetadata?: boolean } = {}): OAuthAuthorizationServer<Env> {
  const ttl = Math.max(60, Math.min(MAX_ACCESS_TOKEN_TTL, Number(env.OAUTH_ACCESS_TOKEN_TTL) || DEFAULT_ACCESS_TOKEN_TTL));
  const key = `${env.ORIGIN}|${ttl}|${clientMetadata}`;
  let server = servers.get(key);
  if (!server) {
    server = new OAuthAuthorizationServer<Env>({
      issuer: env.ORIGIN,
      resources: [mcpResource(env), restResource(env)],
      defaultResource: mcpResource(env),
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      // Dynamic registration is kept for clients without metadata-document
      // support. Registering grants nothing: the owner must still consent.
      clientRegistrationEndpoint: "/oauth/register",
      clientIdMetadataDocumentEnabled: clientMetadata,
      scopesSupported: [...OAUTH_SCOPES],
      accessTokenTTL: ttl,
      // 0: no refresh tokens; each grant ends with its access token.
      refreshTokenTTL: 0,
      onError: ({ code, status, internal }) => {
        reportOAuthError({ code, status, category: internal?.category ?? "unknown", reason: internal?.reason ?? "unknown" });
      },
    });
    servers.set(key, server);
  }
  return server;
}
