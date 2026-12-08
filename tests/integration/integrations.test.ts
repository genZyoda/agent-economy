// Integrations in the real Worker: the kit's report replaces that machine's
// list for each source it sends, the merged list keeps the best status per app
// across machines, and only names and statuses are accepted. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { base, origin, startWorker } from "../support/worker-harness.ts";
import { grant } from "../support/grant.ts";
import type { Json } from "../../worker/src/repositories/idempotency.ts";
import { listIntegrations, reportIntegrations } from "../../worker/src/services/integrations.ts";
import { integrationsRepo } from "../../worker/src/repositories/integrations.ts";
import { INTEGRATION_LIMITS } from "../../worker/src/models/integrations.ts";

async function office(t: { after: (fn: () => Promise<void>) => void }) {
  const w = await startWorker();
  t.after(() => w.dispose());
  const kit = (await w.kitToken()).accessToken;
  const call = async (method: string, path: string, body?: Json) => {
    const response = await w.request(path, {
      method,
      headers: { authorization: `Bearer ${kit}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  return { call, w };
}

const mcp = (app: string, name: string, status = "ok") => ({ app, name, kind: "mcp", status });

test("integrations: each report replaces the machine's list for its sources, merged across machines", async (t) => {
  const { call } = await office(t);
  const first = await call("POST", "/v1/mirror/integrations", {
    machine: "laptop",
    sources: [
      { source: "claude-code", integrations: [mcp("gmail", "Gmail"), mcp("example-notes", "Example Notes", "needs-auth")] },
      { source: "t3code", integrations: [{ app: "x", name: "X", kind: "custom", status: "ok" }] },
    ],
  });
  assert.equal(first.status, 200);
  assert.equal(reportIntegrations.output.parse(first.body).recorded, 3);
  await call("POST", "/v1/mirror/integrations", {
    machine: "desktop",
    sources: [{ source: "claude-code", integrations: [mcp("example-notes", "Example Notes")] }],
  });
  // The laptop's next report drops Gmail; its t3code list is untouched because it wasn't sent.
  await call("POST", "/v1/mirror/integrations", {
    machine: "laptop",
    sources: [{ source: "claude-code", integrations: [mcp("example-notes", "Example Notes", "needs-auth")] }],
  });
  const listed = listIntegrations.output.parse((await call("GET", "/v1/mirror/integrations")).body).integrations;
  assert.deepEqual(
    listed.map((i) => [i.app, i.status, i.machines.slice().sort(), i.sources]),
    [
      ["example-notes", "ok", ["desktop", "laptop"], ["claude-code"]],
      ["x", "ok", ["laptop"], ["t3code"]],
    ],
  );
});

test("integrations: only slugs, known kinds and statuses, and each app once per source", async (t) => {
  const { call } = await office(t);
  for (const sources of [
    [{ source: "claude-code", integrations: [mcp("Not A Slug", "Bad")] }],
    [{ source: "claude-code", integrations: [{ ...mcp("gmail", "Gmail"), status: "connected" }] }],
    [{ source: "claude-code", integrations: [mcp("gmail", "Gmail"), mcp("gmail", "Gmail")] }],
    [
      { source: "claude-code", integrations: [] },
      { source: "claude-code", integrations: [] },
    ],
    [{ source: "somewhere", integrations: [] }],
  ]) {
    const response = await call("POST", "/v1/mirror/integrations", { machine: "laptop", sources });
    assert.equal(response.status, 400, JSON.stringify(sources));
  }
});

test("integrations: a machine that stopped reporting drops out of the list, even before anything prunes it", async (t) => {
  const { call, w } = await office(t);
  await call("POST", "/v1/mirror/integrations", {
    machine: "desktop",
    sources: [{ source: "claude-code", integrations: [mcp("gmail", "Gmail")] }],
  });
  // An old report, written straight through the repository so no report call prunes it.
  const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
  await integrationsRepo(w.db, "owner").replace(
    "old-laptop",
    ["claude-code"],
    [
      {
        machine: "old-laptop",
        source: "claude-code",
        app: "example-notes",
        name: "Example Notes",
        kind: "mcp",
        status: "ok",
        lastUsedAt: null,
        reportedAt: old,
      },
    ],
  );
  const listed = listIntegrations.output.parse((await call("GET", "/v1/mirror/integrations")).body).integrations;
  assert.deepEqual(
    listed.map((i) => i.app),
    ["gmail"],
  );
});

test("integrations: the owner's session hides an app from agents and restores it; it stays hidden when reported again", async (t) => {
  const { call, w } = await office(t);
  const cookie = await w.ownerCookie();
  const session = async (path: string, body: Json, withOrigin = true) => {
    const response = await w.request(path, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", ...(withOrigin ? { origin } : {}) },
      body: JSON.stringify(body),
    });
    return response.status;
  };
  const report = () =>
    call("POST", "/v1/mirror/integrations", {
      machine: "laptop",
      sources: [{ source: "claude-code", integrations: [mcp("gmail", "Gmail"), mcp("example-notes", "Example Notes")] }],
    });
  const apps = async (query = "") =>
    listIntegrations.output
      .parse((await call("GET", `/v1/mirror/integrations${query}`)).body)
      .integrations.map((i) => `${i.app}${i.hidden ? " (hidden)" : ""}`);

  await report();
  // A token (the kit's, an assistant's) can't hide anything, and neither can the session without the page's Origin.
  assert.notEqual((await call("POST", "/v1/mirror/integrations/gmail/hidden", { hidden: true })).status, 200);
  assert.notEqual(await session("/v1/mirror/integrations/gmail/hidden", { hidden: true }, false), 200);
  assert.deepEqual(await apps(), ["example-notes", "gmail"]);

  assert.equal(await session("/v1/mirror/integrations/gmail/hidden", { hidden: true }), 200);
  await report();
  assert.deepEqual(await apps(), ["example-notes"], "agents never see a hidden app, even after detection reports it again");
  assert.deepEqual(await apps("?hidden=include"), ["example-notes", "gmail (hidden)"]);

  assert.equal(await session("/v1/mirror/integrations/gmail/hidden", { hidden: false }), 200);
  assert.deepEqual(await apps(), ["example-notes", "gmail"]);
  assert.equal(await session("/v1/mirror/integrations/Not%20A%20Slug/hidden", { hidden: true }), 400);

  // Hidden apps are capped: past the cap, hiding one more is refused until one is restored.
  for (let n = 0; n < INTEGRATION_LIMITS.hidden; n++)
    assert.equal(await session(`/v1/mirror/integrations/example-${n}/hidden`, { hidden: true }), 200);
  assert.equal(await session("/v1/mirror/integrations/example-one-more/hidden", { hidden: true }), 409);
  assert.equal(await session("/v1/mirror/integrations/example-0/hidden", { hidden: true }), 200, "hiding one already hidden is fine");
  assert.equal(await session("/v1/mirror/integrations/example-0/hidden", { hidden: false }), 200);
  assert.equal(await session("/v1/mirror/integrations/example-one-more/hidden", { hidden: true }), 200);
});

test("integrations: a token granted integrations:write (the desktop app's) hides and restores with no session; other tokens can't", async (t) => {
  const { call, w } = await office(t);
  const cookie = await w.ownerCookie();
  const desktop = await grant(w, cookie, ["mirror:read", "integrations:write"], `${base}/v1`);
  const connector = await grant(w, cookie, ["mirror:read", "mirror:write", "mirror:delete"], `${base}/v1`);
  const hide = async (token: string, app: string, hidden: boolean) =>
    (
      await w.request(`/v1/mirror/integrations/${app}/hidden`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ hidden }),
      })
    ).status;
  const apps = async (query = "") =>
    listIntegrations.output
      .parse((await call("GET", `/v1/mirror/integrations${query}`)).body)
      .integrations.map((i) => `${i.app}${i.hidden ? " (hidden)" : ""}`);
  await call("POST", "/v1/mirror/integrations", {
    machine: "laptop",
    sources: [{ source: "claude-code", integrations: [mcp("gmail", "Gmail"), mcp("example-notes", "Example Notes")] }],
  });

  assert.equal(await hide(connector, "gmail", true), 403, "mirror:write alone can't hide");
  assert.equal(await hide(desktop, "gmail", true), 200);
  assert.deepEqual(await apps(), ["example-notes"]);
  assert.deepEqual(await apps("?hidden=include"), ["example-notes", "gmail (hidden)"]);
  assert.equal(await hide(desktop, "gmail", false), 200);
  assert.deepEqual(await apps(), ["example-notes", "gmail"]);
});
