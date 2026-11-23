// Connector OAuth and MCP (claude.ai, ChatGPT), end to end in the Worker
// runtime: discovery, registration, consent with the owner's session (signed
// in with the owner key), PKCE token exchange, scoped MCP tools, resource
// binding, no refresh tokens, revocation and expiry. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  base,
  fetchFromWorker,
  newOwnerKey,
  origin,
  pkce,
  schema,
  setCookies,
  startWorker,
  type TestWorker,
} from "../support/worker-harness.ts";
import {
  AuthorizationServer,
  listConnections,
  ProtectedResource,
  readJson,
  RegisteredClient,
  required,
  TokenResult,
} from "../support/json.ts";
import { listMemories } from "../../worker/src/services/mirror.ts";

const redirectUri = "http://127.0.0.1:9999/callback";

async function register(w: TestWorker, extra: Record<string, string | string[]> = {}) {
  const response = await w.request("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Synthetic Assistant",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      ...extra,
    }),
  });
  assert.equal(response.status, 201);
  return (await readJson(response, RegisteredClient)).client_id;
}

function authorizeUrl(
  clientId: string,
  challenge: string,
  { scope = "mirror:read mirror:write offline_access", resource = base + "/mcp", state = "synthetic-state" } = {},
) {
  const url = new URL("/authorize", base);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource,
  }).toString();
  return url.pathname + url.search;
}

// Opens the consent page as the signed-in owner and submits a decision.
async function consent(w: TestWorker, ownerCookie: string, path: string, form: { fields: Record<string, string>; scopes?: string[] }) {
  const page = await w.request(path, { headers: { cookie: ownerCookie } });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  // Browsers apply form-action to the redirect after Allow/Deny, so the policy
  // must allow the client's redirect URI's origin (and only that).
  const csp = page.headers.get("content-security-policy");
  assert.match(required(csp), /form-action 'self' http:\/\/127\.0\.0\.1:9999;/);
  const html = await page.text();
  const handle = required(/name="handle" value="([^"]+)"/.exec(html))[1];
  const consentCookies = setCookies(page);
  const body = new URLSearchParams({ handle, ...form.fields });
  for (const scope of form.scopes ?? []) body.append("scope", scope);
  return {
    html,
    response: await w.request("/authorize", {
      method: "POST",
      headers: { cookie: [ownerCookie, ...consentCookies].join("; "), origin: base, "Content-Type": "application/x-www-form-urlencoded" },
      body,
    }),
  };
}

async function token(w: TestWorker, params: Record<string, string>) {
  const response = await w.request("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  return { status: response.status, body: await response.json() };
}

async function connect(
  w: TestWorker,
  accessToken: null,
  { scopes = ["mirror:read"], resource = base + "/mcp", ownerCookie }: { scopes?: string[]; resource?: string; ownerCookie: string },
) {
  const clientId = await register(w);
  const { verifier, challenge } = await pkce();
  const { response } = await consent(w, ownerCookie, authorizeUrl(clientId, challenge, { resource }), {
    fields: { decision: "approve" },
    scopes: [...scopes, "offline_access"],
  });
  assert.equal(response.status, 302);
  const code = new URL(required(response.headers.get("location"))).searchParams.get("code");
  assert.ok(code);
  const tokens = await token(w, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
    resource,
  });
  assert.equal(tokens.status, 200, JSON.stringify(tokens.body));
  return { clientId, ...TokenResult.parse(tokens.body) };
}

function mcpClient(w: TestWorker, accessToken: string) {
  const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
    fetch: (url, init) =>
      fetchFromWorker(w)(url, {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${accessToken}` },
      }),
  });
  const client = new Client({ name: "oauth-test", version: "1.0.0" });
  return client.connect(transport).then(() => client);
}

test("assistant OAuth and MCP", async (t) => {
  const w = await startWorker();
  try {
    const ownerCookie = await w.ownerCookie();
    const session = { cookie: ownerCookie, origin, "Content-Type": "application/json" };
    assert.equal(
      (
        await w.request("/v1/mirror/memories", {
          method: "POST",
          headers: session,
          body: JSON.stringify({ namespace: "global", type: "fact", body: "A synthetic fact for connectors." }),
        })
      ).status,
      201,
    );

    await t.test("discovery: 401 challenge, resource and server metadata", async () => {
      const challenge = await w.request("/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      assert.equal(challenge.status, 401);
      assert.match(
        required(challenge.headers.get("www-authenticate")),
        /resource_metadata="http:\/\/localhost:8787\/.well-known\/oauth-protected-resource\/mcp"/,
      );
      const prm = await readJson(await w.request("/.well-known/oauth-protected-resource/mcp"), ProtectedResource);
      assert.equal(prm.resource, base + "/mcp");
      assert.deepEqual(prm.authorization_servers, [base]);
      const restPrm = await readJson(await w.request("/.well-known/oauth-protected-resource/v1"), ProtectedResource);
      assert.equal(restPrm.resource, base + "/v1");
      const as = await readJson(await w.request("/.well-known/oauth-authorization-server"), AuthorizationServer);
      assert.equal(as.issuer, base);
      assert.equal(as.authorization_endpoint, base + "/authorize");
      assert.equal(as.token_endpoint, base + "/oauth/token");
      assert.ok(as.scopes_supported.includes("mirror:write"));
      assert.ok(!as.scopes_supported.includes("connections:read"), "connection management is never grantable");
      assert.ok(!as.scopes_supported.includes("owner:manage"), "owner endpoints are never grantable");
      assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
    });

    await t.test("registration alone grants nothing; consent requires the owner's session", async () => {
      const clientId = await register(w);
      const { challenge } = await pkce();
      const anonymous = await w.request(authorizeUrl(clientId, challenge));
      assert.equal(anonymous.status, 303);
      const location = new URL(required(anonymous.headers.get("location")), base);
      assert.equal(location.pathname, "/login");
      const returnTo = required(location.searchParams.get("returnTo"));
      assert.ok(returnTo.startsWith("/authorize?"));
      // The login form carries the authorization request through.
      const form = await (await w.request(location.pathname + location.search)).text();
      assert.match(form, /name="returnTo" value="\/authorize\?/);
      // A wrong key stays on the form; the right one returns to the same authorization request.
      assert.equal((await w.login("wrong-key-0123456789abcdef", returnTo)).status, 401);
      const back = await w.login(w.ownerKey, returnTo);
      assert.equal(back.status, 303);
      assert.equal(back.headers.get("location"), returnTo);
      const consentPage = await w.request(returnTo, { headers: { cookie: w.cookie(back) } });
      assert.equal(consentPage.status, 200);
      assert.match(await consentPage.text(), /Allow Synthetic Assistant/);
      assert.equal(await w.db.$count(schema.oauthConsents), 0);
      // An open redirect through returnTo is refused.
      for (const evil of ["https://evil.example/authorize?x", "//evil.example/authorize?x", "/authorize/../evil", "/elsewhere"]) {
        const response = await w.login(w.ownerKey, evil);
        assert.equal(response.status, 303);
        assert.equal(response.headers.get("location"), "/", evil);
      }
    });

    await t.test("consent form cannot be forged from another browser or reused", async () => {
      const clientId = await register(w);
      const { challenge } = await pkce();
      const page = await w.request(authorizeUrl(clientId, challenge), { headers: { cookie: ownerCookie } });
      const handle = required(/name="handle" value="([^"]+)"/.exec(await page.text()))[1];
      const forged = await w.request("/authorize", {
        method: "POST",
        headers: { cookie: ownerCookie, origin: base, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ handle, decision: "approve", scope: "mirror:read" }),
      });
      assert.equal(forged.status, 400);
      const crossSite = await w.request("/authorize", {
        method: "POST",
        headers: { cookie: ownerCookie, origin: "https://evil.example", "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ handle, decision: "approve" }),
      });
      assert.equal(crossSite.status, 403);
      assert.equal(await w.db.$count(schema.oauthConsents), 0);
    });

    await t.test("deny returns access_denied to the client", async () => {
      const clientId = await register(w);
      const { challenge } = await pkce();
      const { html, response } = await consent(w, ownerCookie, authorizeUrl(clientId, challenge), { fields: { decision: "deny" } });
      assert.match(html, /Synthetic Assistant/);
      assert.match(html, /127\.0\.0\.1/);
      assert.match(html, /app on this computer/);
      assert.equal(response.status, 302);
      const location = new URL(required(response.headers.get("location")));
      assert.equal(location.searchParams.get("error"), "access_denied");
      assert.equal(location.searchParams.get("state"), "synthetic-state");
    });

    let granted: Awaited<ReturnType<typeof connect>>;
    await t.test("owner approves narrower scopes; token is bound and narrowed", async () => {
      granted = await connect(w, null, { scopes: ["mirror:read"], ownerCookie });
      assert.equal(granted.token_type.toLowerCase(), "bearer");
      // One 30-day access token and no refresh token, even though the
      // assistant asked for offline_access.
      assert.equal(granted.refresh_token, undefined);
      assert.equal(granted.expires_in, 30 * 86400);
      assert.deepEqual(granted.scope.split(" "), ["mirror:read"]);
      const [row] = await w.db.select().from(schema.oauthConsents).where(isNull(schema.oauthConsents.revokedAt));
      assert.equal(row.scopes, "mirror:read");
      assert.equal(row.resource, base + "/mcp");
    });

    await t.test("MCP lists permitted tools and returns the same D1 record as REST", async () => {
      const client = await mcpClient(w, granted.access_token);
      const tools = (await client.listTools()).tools.map((tool) => tool.name).sort();
      assert.ok(tools.includes("list_memories") && tools.includes("recall"));
      assert.ok(!tools.includes("remember"), "a read-only grant gets no write tools");
      const viaMcp = await client.callTool({ name: "list_memories", arguments: { namespaces: ["global"] } });
      const viaRest = await readJson(
        await w.request("/v1/mirror/memories?namespaces=global", { headers: { cookie: ownerCookie } }),
        listMemories.output,
      );
      assert.deepEqual(viaMcp.structuredContent, viaRest);
      await client.close();
    });

    await t.test("tokens only work for their own resource and never with cookies", async () => {
      assert.equal((await w.request("/v1/mirror/memories", { headers: { authorization: `Bearer ${granted.access_token}` } })).status, 401);
      assert.equal(
        (
          await w.request("/mcp", {
            method: "POST",
            headers: { authorization: "Bearer owner:forged:token", "Content-Type": "application/json" },
            body: "{}",
          })
        ).status,
        401,
      );
      assert.equal(
        (await w.request("/mcp", { method: "POST", headers: { cookie: ownerCookie, "Content-Type": "application/json" }, body: "{}" }))
          .status,
        401,
        "the approval-page session cannot call MCP",
      );
      const rest = await connect(w, null, { scopes: ["mirror:read"], resource: base + "/v1", ownerCookie });
      assert.equal((await w.request("/v1/mirror/memories", { headers: { authorization: `Bearer ${rest.access_token}` } })).status, 200);
      assert.equal(
        (await w.request("/v1/connections", { headers: { authorization: `Bearer ${rest.access_token}` } })).status,
        403,
        "connection management is session-only",
      );
      assert.equal(
        (
          await w.request("/mcp", {
            method: "POST",
            headers: { authorization: `Bearer ${rest.access_token}`, "Content-Type": "application/json" },
            body: "{}",
          })
        ).status,
        401,
      );
    });

    await t.test("refresh requests are refused, including tokens from before refresh was turned off", async () => {
      const refused = await token(w, { grant_type: "refresh_token", refresh_token: "owner:grant:old-secret", client_id: granted.clientId });
      assert.equal(refused.status, 400);
      assert.equal(z.object({ error: z.string() }).parse(refused.body).error, "invalid_grant");
      // The connection's access token keeps working.
      const client = await mcpClient(w, granted.access_token);
      assert.ok((await client.listTools()).tools.length > 0);
      await client.close();
    });

    await t.test("owner sees and revokes connections; access ends immediately", async () => {
      const list = await readJson(await w.request("/v1/connections", { headers: { cookie: ownerCookie } }), listConnections.output);
      const connection = list.connections.find((c) => c.resource === "mcp");
      assert.equal(required(connection).clientName, "Synthetic Assistant");
      assert.equal(required(connection).redirectHost, "127.0.0.1:9999");
      assert.equal(
        (await w.request(`/v1/connections/${required(connection).id}/revoke`, { method: "POST", headers: { cookie: ownerCookie } })).status,
        403,
        "CSRF: the Worker's own Origin is required",
      );
      assert.equal(
        (await w.request(`/v1/connections/${required(connection).id}/revoke`, { method: "POST", headers: { cookie: ownerCookie, origin } }))
          .status,
        200,
      );
      const after = await w.request("/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${granted.access_token}`,
          "Content-Type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      assert.equal(after.status, 401);
      assert.equal(
        (await w.request(`/v1/connections/${required(connection).id}/revoke`, { method: "POST", headers: { cookie: ownerCookie, origin } }))
          .status,
        404,
      );
    });

    await t.test("a second owner approval for the same client replaces the first", async () => {
      const first = await connect(w, null, { scopes: ["mirror:read"], ownerCookie });
      const { verifier, challenge } = await pkce();
      const { response } = await consent(w, ownerCookie, authorizeUrl(first.clientId, challenge), {
        fields: { decision: "approve" },
        scopes: ["mirror:read", "mirror:write"],
      });
      const code = new URL(required(response.headers.get("location"))).searchParams.get("code");
      assert.ok(code);
      const second = await token(w, {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: first.clientId,
        code_verifier: verifier,
        resource: base + "/mcp",
      });
      assert.equal(second.status, 200);
      assert.equal(
        (
          await w.request("/mcp", {
            method: "POST",
            headers: { authorization: `Bearer ${first.access_token}`, "Content-Type": "application/json" },
            body: "{}",
          })
        ).status,
        401,
      );
      const active = await w.db.$count(
        schema.oauthConsents,
        and(eq(schema.oauthConsents.clientId, first.clientId), isNull(schema.oauthConsents.revokedAt)),
      );
      assert.equal(active, 1);
    });

    await t.test("PKCE and redirect URI are enforced", async () => {
      const clientId = await register(w);
      const { challenge } = await pkce();
      const { response } = await consent(w, ownerCookie, authorizeUrl(clientId, challenge), {
        fields: { decision: "approve" },
        scopes: ["mirror:read"],
      });
      const code = new URL(required(response.headers.get("location"))).searchParams.get("code");
      assert.ok(code);
      assert.equal(
        (
          await token(w, {
            grant_type: "authorization_code",
            code,
            redirect_uri: redirectUri,
            client_id: clientId,
            code_verifier: "wrong".repeat(10),
            resource: base + "/mcp",
          })
        ).status,
        400,
      );
      const badRedirect = await w.request(
        authorizeUrl(clientId, challenge).replace(encodeURIComponent(redirectUri), encodeURIComponent("https://evil.example/cb")),
        { headers: { cookie: ownerCookie } },
      );
      assert.equal(badRedirect.status, 400);
      assert.equal(badRedirect.headers.get("location"), null);
    });
  } finally {
    await w.dispose();
  }
});

test("expired access tokens are rejected", async () => {
  const w = await startWorker();
  try {
    const ownerCookie = await w.ownerCookie();
    const granted = await connect(w, null, { scopes: ["mirror:read"], ownerCookie });
    const call = () =>
      w.request("/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${granted.access_token}`, "Content-Type": "application/json" },
        body: "{}",
      });
    assert.notEqual((await call()).status, 401);
    // Back-date the stored token record instead of waiting out the TTL.
    const kv = await w.mf.getKVNamespace("OAUTH_KV");
    const keys = (await kv.list({ prefix: "token:" })).keys;
    assert.equal(keys.length, 1);
    const record = z
      .object({ expiresAt: z.number() })
      .passthrough()
      .parse(JSON.parse(required(await kv.get(keys[0].name))));
    await kv.put(keys[0].name, JSON.stringify({ ...record, expiresAt: Math.floor(Date.now() / 1000) - 5 }));
    assert.equal((await call()).status, 401);
  } finally {
    await w.dispose();
  }
});

test("a new owner key ends every session, login link, kit token and connector approved under the old one", async () => {
  const w = await startWorker();
  try {
    const cookie = await w.ownerCookie();
    const kit = (await w.kitToken("laptop")).accessToken;
    const connector = await connect(w, null, { ownerCookie: cookie });
    const link = z
      .object({ url: z.string() })
      .parse(await (await w.request("/v1/owner/login-link", { method: "POST", headers: w.ownerHeaders() })).json());
    const linkPath = new URL(link.url).pathname + new URL(link.url).search;
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
    // All of it works under the key that issued it.
    assert.equal((await w.request("/", { headers: { cookie } })).status, 200);
    assert.equal((await w.request("/v1/mirror/context", { headers: bearer(kit) })).status, 200);
    const listTools = () =>
      w.request("/mcp", {
        method: "POST",
        headers: { ...bearer(connector.access_token), "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
    assert.notEqual((await listTools()).status, 401);

    const newKey = newOwnerKey();
    await w.rekey(newKey);
    assert.equal((await w.request("/", { headers: { cookie } })).headers.get("location"), "/login", "the old session ended");
    assert.equal((await w.request(linkPath)).status, 400, "the old login link no longer signs in");
    assert.equal((await w.request("/v1/mirror/context", { headers: bearer(kit) })).status, 401, "the old kit token stopped");
    assert.equal((await listTools()).status, 401, "the connector must be approved again");
    assert.equal((await w.login()).status, 401, "the old key itself is refused");

    // The new key signs in and issues working credentials; the old ones aren't listed as connections.
    const fresh = await w.login(newKey);
    assert.equal(fresh.status, 303);
    const newCookie = w.cookie(fresh);
    const minted = z.object({ accessToken: z.string() }).parse(
      await (
        await w.request("/v1/owner/kit-token", {
          method: "POST",
          headers: w.ownerHeaders(newKey),
          body: JSON.stringify({ label: "laptop" }),
        })
      ).json(),
    );
    assert.equal((await w.request("/v1/mirror/context", { headers: bearer(minted.accessToken) })).status, 200);
    const listed = await readJson(await w.request("/v1/connections", { headers: { cookie: newCookie } }), listConnections.output);
    assert.deepEqual(
      listed.connections.map((c) => c.clientName),
      ["Kit on laptop"],
    );
  } finally {
    await w.dispose();
  }
});
