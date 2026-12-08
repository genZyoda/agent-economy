// Owner-scoped view of what can reach the Mirror: connectors the owner
// approved over OAuth, kit tokens issued with the owner key, and the desktop
// app's pass on each Mac. Only those
// issued under the current owner key are listed; the rest no longer work.
import { and, desc, eq, isNull } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { appPasses, kitTokens, oauthConsents as consents } from "../db/schema.ts";
import type { Env } from "../env.ts";
import { authorizationServer } from "../oauth/server.ts";
import { mcpResource } from "../oauth/resources.ts";
import { ownerKeyFingerprint } from "../models/tokens.ts";

export interface Connection {
  id: string;
  clientName: string;
  clientId: string;
  redirectHost: string;
  resource: "mcp" | "rest" | "kit" | "app";
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface ConnectionsRepo {
  list(): Promise<Connection[]>;
  revoke(id: string): Promise<boolean>;
}

const host = (uri: string) => {
  try {
    return new URL(uri).host || uri;
  } catch {
    return uri;
  }
};

const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : null);

export function connectionsRepo(env: Env, db: Database, ownerId: string): ConnectionsRepo {
  return {
    async list() {
      const keyFingerprint = await ownerKeyFingerprint(env.OWNER_KEY_HASH);
      const rows = await db
        .select()
        .from(consents)
        .where(and(eq(consents.ownerId, ownerId), isNull(consents.revokedAt), eq(consents.keyFingerprint, keyFingerprint)))
        .orderBy(desc(consents.createdAt))
        .limit(100);
      const kits = await db
        .select()
        .from(kitTokens)
        .where(and(eq(kitTokens.ownerId, ownerId), isNull(kitTokens.revokedAt), eq(kitTokens.keyFingerprint, keyFingerprint)))
        .orderBy(desc(kitTokens.createdAt))
        .limit(100);
      const passes = await db
        .select()
        .from(appPasses)
        .where(and(eq(appPasses.ownerId, ownerId), isNull(appPasses.revokedAt), eq(appPasses.keyFingerprint, keyFingerprint)))
        .orderBy(desc(appPasses.createdAt))
        .limit(100);
      return [
        ...passes.map((row) => ({
          id: row.id,
          clientName: `Desktop app on ${row.label}`,
          clientId: `app:${row.label}`,
          redirectHost: "",
          resource: "app" as const,
          // What it may do, in words: no scope string can name it, since nothing else can do it.
          scopes: ["approve, deny and answer runs"],
          createdAt: new Date(row.createdAt).toISOString(),
          lastUsedAt: iso(row.lastUsedAt),
          expiresAt: null,
        })),
        ...kits.map((row) => ({
          id: row.id,
          clientName: `Kit on ${row.label}`,
          clientId: `kit:${row.label}`,
          redirectHost: "",
          resource: "kit" as const,
          scopes: row.scopes.split(" ").filter(Boolean),
          createdAt: new Date(row.createdAt).toISOString(),
          lastUsedAt: iso(row.lastUsedAt),
          expiresAt: iso(row.expiresAt),
        })),
        ...rows.map((row) => ({
          id: row.id,
          clientName: row.clientName,
          clientId: row.clientId,
          redirectHost: host(row.redirectUri),
          resource: row.resource === mcpResource(env) ? ("mcp" as const) : ("rest" as const),
          scopes: row.scopes.split(" ").filter(Boolean),
          createdAt: new Date(row.createdAt).toISOString(),
          lastUsedAt: iso(row.lastUsedAt),
          expiresAt: null,
        })),
      ];
    },
    async revoke(id) {
      const now = Date.now();
      const kit = await db
        .update(kitTokens)
        .set({ revokedAt: now })
        .where(and(eq(kitTokens.id, id), eq(kitTokens.ownerId, ownerId), isNull(kitTokens.revokedAt)));
      if (kit.meta.changes === 1) return true;
      const pass = await db
        .update(appPasses)
        .set({ revokedAt: now })
        .where(and(eq(appPasses.id, id), eq(appPasses.ownerId, ownerId), isNull(appPasses.revokedAt)));
      if (pass.meta.changes === 1) return true;
      // D1 is authoritative and immediately consistent: every bearer request
      // checks it, so access ends here even before KV catches up.
      const result = await db
        .update(consents)
        .set({ revokedAt: now })
        .where(and(eq(consents.id, id), eq(consents.ownerId, ownerId), isNull(consents.revokedAt)));
      if (result.meta.changes !== 1) return false;
      try {
        const oauth = authorizationServer(env).getOAuthApi(env);
        let cursor: string | undefined;
        do {
          const page = await oauth.listUserGrants(ownerId, { cursor });
          for (const grant of page.items) if (grant.metadata?.consentId === id) await oauth.revokeGrant(grant.id, ownerId);
          cursor = page.cursor;
        } while (cursor);
      } catch (error) {
        console.warn("grant cleanup deferred", error instanceof Error ? error.name : "unknown");
      }
      return true;
    },
  };
}
