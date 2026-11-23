// Rejected requests cannot mutate records, fetch arbitrary addresses or
// authorize another account. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readJson, required, TokenResult } from "../support/json.ts";
import { isTable } from "drizzle-orm";
import { registry } from "../../worker/src/services/index.ts";
import { base, origin, ownerKeyHash, pkce, schema, setCookies, startWorker } from "../support/worker-harness.ts";

const redirectUri = "https://assistant.example/callback";
const clientId = "https://assistant.example/client.json";
const authorizationPath = (id: string, challenge: string) =>
  `/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: id,
    redirect_uri: redirectUri,
    scope: "mirror:read",
    state: "synthetic",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: base + "/mcp",
  })}`;

test("anonymous and forged credentials cannot execute any private HTTP capability", async () => {
  const outbound: string[] = [];
  const w = await startWorker(
    {},
    {
      outbound: (req) => {
        outbound.push(req.url);
        return new Response("unexpected", { status: 500 });
      },
    },
  );
  try {
    const snapshot = () =>
      Promise.all(
        Object.values(schema)
          .filter(isTable)
          .map((table) => w.db.select().from(table)),
      );
    const before = await snapshot();
    const routes = registry.operations
      .filter((op) => op.http)
      .map((op) => ({
        method: required(op.http).method,
        path: required(op.http).path.replace(/\{[^}]+\}/g, "synthetic"),
      }));
    routes.push({ method: "GET", path: "/v1/openapi.json" });
    assert.ok(routes.length > 20);
    const forgeries: Record<string, string>[] = [
      {},
      { cookie: `ae_session=${"0".repeat(64)}` },
      { authorization: `Owner ${"A".repeat(43)}` },
      { authorization: `Bearer aek_${"A".repeat(43)}` },
      { authorization: "Bearer owner:forged:token" },
    ];
    for (const forged of forgeries) {
      for (const route of routes) {
        const response = await w.request(route.path, {
          method: route.method,
          headers: { origin, "content-type": "application/json", ...forged },
          ...(["POST", "PATCH", "PUT"].includes(route.method) ? { body: "{}" } : {}),
        });
        assert.equal(response.status, 401, `${route.method} ${route.path}, ${JSON.stringify(forged)}`);
      }
      // The approval page's own forms need a real session too.
      for (const path of ["/inbox/synthetic/decision", "/runs/synthetic/decision"]) {
        const response = await w.request(path, {
          method: "POST",
          headers: { origin, "content-type": "application/x-www-form-urlencoded", ...forged },
          body: "decision=approve",
        });
        assert.equal(response.status, 303, path);
        assert.equal(response.headers.get("location"), "/login");
      }
    }
    for (const headers of [{}, { authorization: "Bearer forged" }, { cookie: `ae_session=${"0".repeat(64)}` }]) {
      const response = await w.request("/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "remember", arguments: { namespace: "global", type: "fact", body: "Unauthorized" } },
        }),
      });
      assert.equal(response.status, 401);
    }
    assert.deepEqual(await snapshot(), before, "rejected calls change no database table");
    assert.equal(outbound.length, 0, "no outbound requests");
  } finally {
    await w.dispose();
  }
});

test("only the deployment's owner may use a stored session", async () => {
  const w = await startWorker();
  try {
    const cookie = await w.ownerCookie();
    await w.db.insert(schema.owners).values({ id: "other", createdAt: Date.now() });
    const token = "e".repeat(64);
    await w.db
      .insert(schema.sessions)
      .values({ ownerId: "other", tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: Date.now() + 60_000 });
    const expired = "f".repeat(64);
    await w.db
      .insert(schema.sessions)
      .values({ ownerId: "owner", tokenHash: createHash("sha256").update(expired).digest("hex"), expiresAt: Date.now() - 1 });
    for (const forged of [`ae_session=${token}`, `ae_session=${expired}`]) {
      assert.equal((await w.request("/v1/mirror/inbox", { headers: { cookie: forged } })).status, 401, forged);
      assert.equal((await w.request("/", { headers: { cookie: forged } })).headers.get("location"), "/login");
    }
    assert.equal((await w.request("/v1/mirror/inbox", { headers: { cookie } })).status, 200);
  } finally {
    await w.dispose();
  }
});

test("anonymous OAuth requests cannot make outbound metadata requests", async () => {
  const outbound: string[] = [];
  const w = await startWorker(
    {},
    {
      outbound: (req) => {
        outbound.push(req.url);
        return Response.json({
          client_id: req.url,
          client_name: "Synthetic assistant",
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "none",
        });
      },
    },
  );
  try {
    const { challenge } = await pkce();
    const page = await w.request(authorizationPath(clientId, challenge));
    assert.equal(page.status, 303);
    assert.equal(outbound.length, 0, "login precedes metadata resolution");
    for (const credentials of [
      { client_id: clientId },
      {
        client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        client_assertion: `e30.${Buffer.from(JSON.stringify({ iss: clientId })).toString("base64url")}.c2ln`,
      },
    ] satisfies Record<string, string>[]) {
      const response = await w.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(
          Object.entries({ grant_type: "authorization_code", code: "forged", redirect_uri: redirectUri, ...credentials }).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        ),
      });
      assert.equal(response.status, 401);
      assert.equal(outbound.length, 0, "token lookup cannot fetch an unapproved metadata URL");
    }
    const basic = await w.request("/oauth/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:forged`).toString("base64")}`,
      },
      body: "grant_type=authorization_code&code=forged",
    });
    assert.equal(basic.status, 401);
    assert.equal(outbound.length, 0);

    const cookie = await w.ownerCookie();
    const consent = await w.request(authorizationPath(clientId, challenge), { headers: { cookie } });
    assert.equal(consent.status, 200);
    assert.ok(outbound.includes(clientId), "the owner can still connect a metadata-document client");

    await w.db.insert(schema.oauthConsents).values({
      id: "synthetic-approval",
      ownerId: "owner",
      clientId,
      clientName: "Synthetic assistant",
      redirectUri,
      resource: base + "/mcp",
      scopes: "mirror:read",
      createdAt: Date.now(),
    });
    outbound.length = 0;
    const unapprovedId = "https://unapproved.example/client.json";
    const mixed = await w.request("/oauth/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${Buffer.from(`${encodeURIComponent(unapprovedId)}:forged`).toString("base64")}`,
      },
      body: new URLSearchParams({ grant_type: "authorization_code", code: "forged", client_id: clientId }),
    });
    assert.equal(mixed.status, 400, "mixed authentication is rejected before client lookup");
    assert.equal(outbound.length, 0, "an approved form ID cannot enable a different Basic metadata lookup");
  } finally {
    await w.dispose();
  }
});

test("an owner-approved metadata client still completes its PKCE exchange", async () => {
  const w = await startWorker(
    {},
    {
      outbound: (req) =>
        req.url === clientId
          ? Response.json({
              client_id: clientId,
              client_name: "Synthetic assistant",
              redirect_uris: [redirectUri],
              token_endpoint_auth_method: "none",
            })
          : undefined,
    },
  );
  try {
    const cookie = await w.ownerCookie();
    const { challenge, verifier } = await pkce();
    const page = await w.request(authorizationPath(clientId, challenge), { headers: { cookie } });
    const handle = required(/name="handle" value="([^"]+)"/.exec(await page.text()))[1];
    const approved = await w.request("/authorize", {
      method: "POST",
      headers: { cookie: [cookie, ...setCookies(page)].join("; "), origin: base, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ handle, decision: "approve", scope: "mirror:read" }),
    });
    assert.equal(approved.status, 302);
    const code = new URL(required(approved.headers.get("location"))).searchParams.get("code");
    assert.ok(code);
    const response = await w.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        client_id: clientId,
        redirect_uri: redirectUri,
        resource: base + "/mcp",
      }),
    });
    assert.equal(response.status, 200);
    const token = (await readJson(response, TokenResult)).access_token;
    assert.equal((await w.request("/mcp", { headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" } })).status, 405);
  } finally {
    await w.dispose();
  }
});

test("a verified token for another stored owner is still refused", async () => {
  // Match the unit suite loader for the provider's workerd-only imports.
  // Consent records and queries still use this test's real Miniflare D1.
  await import("../support/register.ts");
  const { actorForToken } = await import("../../worker/src/oauth/verify.ts");
  const { ownerKeyFingerprint } = await import("../../worker/src/models/tokens.ts");
  const w = await startWorker();
  try {
    await w.ownerCookie();
    const OWNER_KEY_HASH = ownerKeyHash(w.ownerKey);
    const keyFingerprint = await ownerKeyFingerprint(OWNER_KEY_HASH);
    await w.db.insert(schema.owners).values({ id: "other", createdAt: Date.now() });
    for (const ownerId of ["owner", "other"]) {
      await w.db.insert(schema.oauthConsents).values({
        id: `consent-${ownerId}`,
        ownerId,
        clientId: "synthetic-client",
        clientName: "Synthetic",
        redirectUri,
        resource: base + "/mcp",
        scopes: "mirror:write",
        createdAt: Date.now(),
        keyFingerprint,
      });
    }
    const env = { DB: await w.mf.getD1Database("DB"), OWNER_KEY_HASH };
    const validated = (ownerId: string) => ({
      props: { ownerId, consentId: `consent-${ownerId}` },
      userId: ownerId,
      clientId: "synthetic-client",
      scope: ["mirror:write"],
    });
    assert.equal(await actorForToken(env, validated("other")), null);
    assert.equal(required(await actorForToken(env, validated("owner"))).ownerId, "owner");
  } finally {
    await w.dispose();
  }
});

test("OAuth bodies are bounded before parsing, including streams and escaped paths", async () => {
  const w = await startWorker();
  try {
    for (const path of ["/oauth/register", "/oauth/token", "/authorize", "/%6fauth/token", "/login"]) {
      const body = new ReadableStream({
        start(controller) {
          for (let i = 0; i < 14; i++) controller.enqueue(new TextEncoder().encode("x".repeat(5000)));
          controller.close();
        },
      });
      const response = await w.request(path, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
        duplex: "half",
      });
      assert.equal(response.status, 413, path);
    }
    assert.equal(await w.db.$count(schema.oauthConsents), 0);
  } finally {
    await w.dispose();
  }
});

test("consent cannot be submitted without the authorization page origin", async () => {
  const w = await startWorker();
  try {
    const cookie = await w.ownerCookie();
    const response = await w.request("/authorize", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "handle=forged&decision=approve&scope=mirror:write",
    });
    assert.equal(response.status, 403);
    assert.equal(await w.db.$count(schema.oauthConsents), 0);
  } finally {
    await w.dispose();
  }
});
