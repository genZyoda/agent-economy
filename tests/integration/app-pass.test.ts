// The desktop app's pass: setup mints it with the owner key (or the app, from an
// approval-page session), and it can only Approve, Deny and answer runs through
// the approval page's own operations, so history and Undo work as they do on the
// page. Every other operation, MCP, the owner endpoints and the pages refuse it;
// revoking it, re-issuing it, or replacing the owner key ends it. Synthetic keys
// and data only.
import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { newOwnerKey, origin, schema, startWorker, type TestWorker } from "../support/worker-harness.ts";
import { errorBody, required } from "../support/json.ts";
import { registry } from "../../worker/src/services/index.ts";
import { opensWithAppPass } from "../../worker/src/ops/permissions.ts";
import { proposeChange, reportRun } from "../../worker/src/services/mirror.ts";

const json = { "content-type": "application/json" };
const Issued = z.object({ pass: z.string().regex(/^aep_[A-Za-z0-9_-]{43}$/), id: z.string(), label: z.string() });

async function mintWithKey(w: TestWorker, label = "synthetic-mac") {
  const response = await w.request("/v1/owner/app-pass", { method: "POST", headers: w.ownerHeaders(), body: JSON.stringify({ label }) });
  assert.equal(response.status, 200);
  return Issued.parse(await response.json());
}

/** An agent filing work with a kit token, as the kit does. */
async function asAgent(w: TestWorker) {
  const { accessToken } = await w.kitToken();
  return async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const response = await w.request(path, {
      method,
      headers: { ...json, authorization: `Bearer ${accessToken}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert.ok(response.ok, `${method} ${path}: ${response.status}`);
    return response.json();
  };
}

const withPass = (pass: string) => ({ ...json, authorization: `Bearer ${pass}` });

test("the app's pass approves, denies and answers runs through the approval page's own operations", async () => {
  const w = await startWorker({}, { memoryMode: "approve" });
  try {
    const { pass } = await mintWithKey(w);
    const call = await asAgent(w);
    const propose = async (body: string) =>
      proposeChange.output.parse(
        await call("POST", "/v1/mirror/inbox", {
          kind: "memory",
          namespace: "global",
          payload: { type: "rule", body },
          reason: "Synthetic.",
        }),
      ).item;
    const keep = await propose("Prefer synthetic short sentences.");
    const drop = await propose("A synthetic rule to turn down.");

    const approved = await w.request(`/v1/mirror/inbox/${keep.id}/decision`, {
      method: "POST",
      headers: withPass(pass),
      body: JSON.stringify({ decision: "approve", note: "Yes." }),
    });
    assert.equal(approved.status, 200);
    const denied = await w.request(`/v1/mirror/inbox/${drop.id}/decision`, {
      method: "POST",
      headers: withPass(pass),
      body: JSON.stringify({ decision: "reject" }),
    });
    assert.equal(denied.status, 200);
    const rows = await w.db.select().from(schema.mirrorInbox).where(eq(schema.mirrorInbox.ownerId, "owner"));
    assert.equal(required(rows.find((r) => r.id === keep.id)).status, "approved");
    assert.equal(required(rows.find((r) => r.id === drop.id)).status, "rejected");
    // The approval landed like the page's: a memory, with its history entry (so Undo works), decided by the owner.
    const memory = await w.db
      .select()
      .from(schema.mirrorMemories)
      .where(eq(schema.mirrorMemories.body, "Prefer synthetic short sentences."));
    assert.equal(memory.length, 1);
    const changes = await w.db
      .select()
      .from(schema.mirrorMemoryChanges)
      .where(eq(schema.mirrorMemoryChanges.memoryId, required(memory[0]).id));
    assert.equal(changes.length, 1);
    const logged = await w.db
      .select()
      .from(schema.mirrorMemoryLog)
      .where(and(eq(schema.mirrorMemoryLog.op, "approve"), eq(schema.mirrorMemoryLog.outcome, `inbox:${keep.id}`)));
    assert.equal(required(logged[0]).agent, "owner");

    // A run's answer carries the run as the owner saw it; a stale one is refused and nothing is sent.
    const run = reportRun.output.parse(
      await call("POST", "/v1/mirror/runs", { agent: "employee-0", status: "needs_decision", summary: "S.", needsDecision: "A or B?" }),
    ).run;
    const stale = await w.request(`/v1/mirror/runs/${run.id}/decision`, {
      method: "POST",
      headers: withPass(pass),
      body: JSON.stringify({ decision: "A", expectedUpdatedAt: "2000-01-01T00:00:00.000Z" }),
    });
    assert.equal(stale.status, 409);
    const answered = await w.request(`/v1/mirror/runs/${run.id}/decision`, {
      method: "POST",
      headers: withPass(pass),
      body: JSON.stringify({ decision: "Go with A.", expectedUpdatedAt: run.updatedAt }),
    });
    assert.equal(answered.status, 200);
    const [after] = await w.db.select().from(schema.mirrorRuns).where(eq(schema.mirrorRuns.id, run.id));
    assert.equal(required(after).decision, "Go with A.");
    // The pass needs no Origin: it is a header the browser never sends on its own.
    const status = await w.request("/v1/app-pass", { headers: withPass(pass) });
    assert.equal(status.status, 200);
    assert.deepEqual(await status.json(), { ok: true, label: "synthetic-mac" });
  } finally {
    await w.dispose();
  }
});

test("every other operation, MCP, the owner endpoints and the pages refuse the app's pass", async () => {
  const w = await startWorker();
  try {
    const { pass } = await mintWithKey(w);
    const others = registry.operations.filter((op) => op.http && !opensWithAppPass(op.id));
    assert.ok(others.length > 20);
    for (const op of others) {
      const http = required(op.http);
      const path = http.path.replace(/\{[^}]+\}/g, "x");
      const response = await w.request(path, {
        method: http.method,
        headers: withPass(pass),
        ...(http.method === "GET" || http.method === "DELETE" ? {} : { body: "{}" }),
      });
      assert.equal(response.status, 403, `${op.id} (${http.method} ${path})`);
      assert.equal(errorBody(await response.json()).code, "forbidden", op.id);
    }
    // No minting: neither the owner endpoints nor a new pass, kit token or login link.
    for (const path of ["/v1/owner/app-pass", "/v1/owner/kit-token", "/v1/owner/login-link", "/v1/connections/app-pass"])
      assert.equal(
        (await w.request(path, { method: "POST", headers: withPass(pass), body: JSON.stringify({ label: "x" }) })).status,
        403,
        path,
      );
    // Nor does it follow the change feed, as a socket or as versions.
    assert.equal((await w.request("/v1/changes", { headers: withPass(pass) })).status, 403);
    assert.equal((await w.request("/v1/changes", { headers: { ...withPass(pass), upgrade: "websocket" } })).status, 403);
    // MCP takes only OAuth and kit tokens.
    const mcp = await w.request("/mcp", {
      method: "POST",
      headers: { ...withPass(pass), accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(mcp.status, 401);
    assert.equal((await w.request("/v1/openapi.json", { headers: withPass(pass) })).status, 401);
    // The approval page is a session's: a bearer is not a sign-in.
    assert.equal((await w.request("/", { headers: withPass(pass) })).headers.get("location"), "/login");
    // A pass is never also a cookie's partner.
    const cookie = await w.ownerCookie();
    assert.equal((await w.request("/v1/app-pass", { headers: { ...withPass(pass), cookie } })).status, 400);
  } finally {
    await w.dispose();
  }
});

test("only the owner key, or the approval page's session, issues a pass; other credentials can't check one", async () => {
  const w = await startWorker();
  try {
    const cookie = await w.ownerCookie();
    const { accessToken } = await w.kitToken();
    const body = JSON.stringify({ label: "synthetic-mac" });
    const post = (path: string, headers: Record<string, string>) =>
      w.request(path, { method: "POST", headers: { ...json, ...headers }, body });
    assert.equal((await post("/v1/owner/app-pass", {})).status, 401);
    assert.equal((await post("/v1/owner/app-pass", { authorization: `Bearer ${accessToken}` })).status, 403);
    assert.equal((await post("/v1/owner/app-pass", { cookie, origin })).status, 403);
    // From the session: with this site's Origin only, as every session write.
    assert.equal((await post("/v1/connections/app-pass", { cookie })).status, 403);
    assert.equal((await post("/v1/connections/app-pass", { authorization: `Bearer ${accessToken}` })).status, 403);
    assert.equal((await post("/v1/connections/app-pass", { authorization: `Owner ${w.ownerKey}` })).status, 403);
    const fromSession = await post("/v1/connections/app-pass", { cookie, origin });
    assert.equal(fromSession.status, 200);
    const { pass } = Issued.parse(await fromSession.json());
    assert.equal((await w.request("/v1/app-pass", { headers: withPass(pass) })).status, 200);
    // Only the pass answers its own check.
    assert.equal((await w.request("/v1/app-pass", { headers: { authorization: `Bearer ${accessToken}` } })).status, 403);
    assert.equal((await w.request("/v1/app-pass", { headers: { cookie } })).status, 403);
    // Only its hash is stored.
    const rows = await w.db.select().from(schema.appPasses);
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows).includes(pass));
  } finally {
    await w.dispose();
  }
});

test("a pass is listed in Connections and ends when revoked, re-issued for its Mac, or the owner key is replaced", async () => {
  const w = await startWorker();
  try {
    const cookie = await w.ownerCookie();
    const first = await mintWithKey(w);
    const works = async (pass: string) => (await w.request("/v1/app-pass", { headers: withPass(pass) })).status;
    assert.equal(await works(first.pass), 200);
    // Re-issuing for the same Mac ends the earlier pass; another Mac's is untouched.
    const second = await mintWithKey(w);
    const other = await mintWithKey(w, "synthetic-other-mac");
    assert.equal(await works(first.pass), 401);
    assert.equal(await works(second.pass), 200);

    const list = await w.request("/v1/connections", { headers: { cookie } });
    const connections = z
      .object({ connections: z.array(z.object({ id: z.string(), clientName: z.string(), resource: z.string() })) })
      .parse(await list.json()).connections;
    const listed = connections.filter((c) => c.resource === "app");
    assert.deepEqual(listed.map((c) => c.clientName).sort(), ["Desktop app on synthetic-mac", "Desktop app on synthetic-other-mac"]);

    const revoked = await w.request(`/v1/connections/${second.id}/revoke`, { method: "POST", headers: { cookie, origin } });
    assert.equal(revoked.status, 200);
    assert.equal(await works(second.pass), 401);
    assert.equal(await works(other.pass), 200);

    // A new owner key ends every pass issued under the old one.
    await w.rekey(newOwnerKey());
    assert.equal(await works(other.pass), 401);
  } finally {
    await w.dispose();
  }
});

test("the read token setup gives the app is REST only: it reads /v1, MCP refuses it, and an engine's kit token still opens MCP", async () => {
  const w = await startWorker();
  try {
    const mint = async (body: Record<string, unknown>) => {
      const response = await w.request("/v1/owner/kit-token", { method: "POST", headers: w.ownerHeaders(), body: JSON.stringify(body) });
      assert.equal(response.status, 200);
      return z.object({ accessToken: z.string() }).parse(await response.json()).accessToken;
    };
    const tools = (token: string) =>
      w.request("/mcp", {
        method: "POST",
        headers: { ...json, authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
    const app = await mint({ label: "Life Journey on synthetic-mac", restOnly: true });
    const engine = await mint({ label: "synthetic-mac" });
    assert.equal((await w.request("/v1/mirror/runs", { headers: { authorization: `Bearer ${app}` } })).status, 200);
    assert.equal((await tools(app)).status, 401);
    assert.equal((await tools(engine)).status, 200);
  } finally {
    await w.dispose();
  }
});
