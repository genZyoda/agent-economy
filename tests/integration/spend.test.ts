// Spend in the real Worker: the kit's session totals replace (never add to)
// earlier ones, the summary puts entered costs and per-token money first,
// costs are entered and ended from the spend page's forms (and by an
// assistant with the right scope), and Cloudflare's analytics are read only
// through the gateway, answered here by the test. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { addDepartments, origin, startWorker } from "../support/worker-harness.ts";
import { grant } from "../support/grant.ts";
import { errorBody } from "../support/json.ts";
import type { Json } from "../../worker/src/repositories/idempotency.ts";
import { recordUsage, saveCost, spendSummary } from "../../worker/src/services/spend.ts";
import { spendRepo } from "../../worker/src/repositories/spend.ts";
import { base } from "../support/worker-harness.ts";
import { moreText } from "../support/front-page.ts";

const month = new Date().toISOString().slice(0, 7);
const today = new Date().toISOString().slice(0, 10);
const at = `${today}T09:00:00.000Z`;

const session = (over: Record<string, Json> = {}) => ({
  harness: "codex",
  sessionId: "session-1",
  model: "gpt-5.5",
  project: "example-app",
  startedAt: at,
  endedAt: at,
  inputTokens: 1_000_000,
  outputTokens: 100_000,
  billing: "metered",
  ...over,
});

async function office(
  t: { after: (fn: () => Promise<void>) => void },
  bindings: Record<string, string> = {},
  outbound?: NonNullable<Parameters<typeof startWorker>[1]>["outbound"],
) {
  const w = await startWorker(bindings, outbound ? { outbound } : {});
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const kit = (await w.kitToken()).accessToken;
  const call = async (method: string, path: string, body?: Json, auth: "kit" | "session" | string = "kit") => {
    const headers: Record<string, string> =
      auth === "session"
        ? { cookie, origin, "content-type": "application/json" }
        : { authorization: `Bearer ${auth === "kit" ? kit : auth}`, "content-type": "application/json" };
    const response = await w.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  const form = (path: string, fields: Record<string, string>) =>
    w.request(path, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    });
  return { w, cookie, kit, call, form };
}

test("usage: the kit's session totals replace earlier ones, and the summary leads with money out of pocket", async (t) => {
  const { call, w, cookie } = await office(t);

  const first = await call("POST", "/v1/mirror/usage", {
    sessions: [session(), session({ harness: "claude-code", sessionId: "s2", model: "claude-opus-5-5", billing: "plan", plan: "Max" })],
  });
  assert.equal(first.status, 200);
  assert.equal(recordUsage.output.parse(first.body).recorded, 2);
  // The same session sent again with bigger totals replaces the row.
  await call("POST", "/v1/mirror/usage", { sessions: [session({ inputTokens: 2_000_000, outputTokens: 200_000 })] });

  const summary = spendSummary.output.parse((await call("GET", `/v1/mirror/spend?month=${month}`)).body);
  // gpt-5.5 at $5 in / $30 out per million: 2M in + 0.2M out = $16.
  assert.equal(Math.round(summary.outOfPocket.meteredUsd * 100) / 100, 16);
  assert.equal(summary.sessions, 2);
  assert.ok(summary.coveredByPlansUsd > 0);
  assert.deepEqual(
    summary.unpricedPlans.map((p) => p.label),
    ["Claude Max"],
  );
  assert.equal(summary.cloudflare.kind, "off");

  await t.test("a run that named its session attributes it to its department", async () => {
    // A new run is filed only under a department on the roster.
    await addDepartments(w.db, "cto");
    await call("POST", "/v1/mirror/runs", { agent: "cto", status: "running", job: "build", sessionId: "session-1" });
    const again = spendSummary.output.parse((await call("GET", "/v1/mirror/spend")).body);
    assert.equal(again.byDepartment[0]?.key, "cto");
  });

  await t.test("conversation text has no place to go, and a bad batch is refused whole", async () => {
    const refused = await call("POST", "/v1/mirror/usage", { sessions: [session({ inputTokens: -1 })] });
    assert.equal(refused.status, 400);
    assert.equal(errorBody(refused.body).code, "invalid_input");
  });

  await t.test("the More page shows the Spend panel and the spend page the month", async () => {
    const front = await moreText(w, cookie);
    assert.match(front, /"spend":\{"ok":true/);
    assert.match(front, /Claude Max/);
    const page = await w.request("/spend", { headers: { cookie } });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /out of pocket this month/);
    assert.match(html, /By model/);
    assert.doesNotMatch(html, /<script/i);
    assert.equal((await w.request("/spend")).status, 303, "signed out, it sends you to sign in");
  });
});

test("costs: entered and ended from the spend page, counted in the month, and kept from kit tokens' deletes", async (t) => {
  const { call, form, w, cookie } = await office(t);

  const added = await form("/spend/costs", {
    name: "Example Pro",
    amountUsd: "$20",
    cadence: "monthly",
    kind: "subscription",
    startedOn: today,
  });
  assert.equal(added.status, 303);
  assert.match(added.headers.get("location") ?? "", /done=cost-added/);
  const summary = spendSummary.output.parse((await call("GET", "/v1/mirror/spend")).body);
  assert.equal(summary.outOfPocket.fixedUsd, 20);
  const id = summary.fixed[0]?.cost.id ?? "";

  await t.test("a cost that won't parse is shown again with the reason", async () => {
    const bad = await form("/spend/costs", { name: "Example", amountUsd: "twenty" });
    assert.equal(bad.status, 400);
    assert.match(await bad.text(), /US dollars/);
  });

  await t.test("a form from another site is refused", async () => {
    const response = await w.request("/spend/costs", {
      method: "POST",
      headers: { cookie, origin: "https://elsewhere.example", "content-type": "application/x-www-form-urlencoded" },
      body: "name=x&amountUsd=1",
    });
    assert.equal(response.status, 403);
  });

  await t.test("a kit token may record costs it is told, but not end or remove them", async () => {
    const saved = await call("POST", "/v1/mirror/spend/costs", { name: "Example API credit", kind: "api", amountUsd: 10, cadence: "once" });
    assert.equal(saved.status, 201);
    assert.equal(saveCost.output.parse(saved.body).cost.kind, "api");
    const ended = await call("POST", `/v1/mirror/spend/costs/${id}/end`, {});
    assert.equal(ended.status, 403);
  });

  await t.test("a cost that would never show on the page is refused: nothing to pay, or a start after this month", async () => {
    const free = await call("POST", "/v1/mirror/spend/costs", { name: "Example free plan", amountUsd: 0 });
    assert.equal(free.status, 400);
    const nextYear = `${Number(new Date().toISOString().slice(0, 4)) + 1}-01-01`;
    const later = await call("POST", "/v1/mirror/spend/costs", { name: "Example later plan", amountUsd: 5, startedOn: nextYear });
    assert.equal(later.status, 400);
  });

  await t.test("ending keeps it in this month; removing takes it out of every month", async () => {
    assert.equal((await form(`/spend/costs/${id}/end`, { how: "end" })).status, 303);
    const ended = spendSummary.output.parse((await call("GET", "/v1/mirror/spend")).body);
    assert.equal(ended.fixed.find((f) => f.cost.id === id)?.cost.endedOn, today);
    assert.equal((await form(`/spend/costs/${id}/end`, { how: "remove" })).status, 303);
    const removed = spendSummary.output.parse((await call("GET", "/v1/mirror/spend")).body);
    assert.equal(
      removed.fixed.some((f) => f.cost.id === id),
      false,
    );
  });

  await t.test("a cost ended before it starts is removed, so it never lingers unlisted", async () => {
    const connector = await grant(w, cookie, ["mirror:read", "mirror:write", "mirror:delete"], `${base}/v1`);
    const saved = await call("POST", "/v1/mirror/spend/costs", {
      name: "Example short plan",
      amountUsd: 7,
      startedOn: `${today.slice(0, 7)}-01`,
    });
    const early = saveCost.output.parse(saved.body).cost.id;
    assert.equal((await call("POST", `/v1/mirror/spend/costs/${early}/end`, { endedOn: "2000-01-01" }, connector)).status, 200);
    assert.equal((await call("POST", `/v1/mirror/spend/costs/${early}/end`, { remove: true }, connector)).status, 404, "already gone");
  });

  await t.test("a connector with delete scope may end a cost", async () => {
    const connector = await grant(w, cookie, ["mirror:read", "mirror:write", "mirror:delete"], `${base}/v1`);
    const other = spendSummary.output.parse((await call("GET", "/v1/mirror/spend")).body).fixed[0]?.cost.id ?? "";
    assert.equal((await call("POST", `/v1/mirror/spend/costs/${other}/end`, { remove: true }, connector)).status, 200);
  });
});

test("Cloudflare: read through the gateway when a token is stored, and a refusal shows on the page instead of failing it", async (t) => {
  const answered: string[] = [];
  const { call } = await office(t, { CF_ANALYTICS_TOKEN: "synthetic-token", CF_ACCOUNT_ID: "synthetic-account" }, async (request) => {
    answered.push(new URL(request.url).href);
    const body = JSON.parse(await request.text());
    assert.equal(body.variables.account, "synthetic-account");
    assert.equal(request.headers.get("authorization"), "Bearer synthetic-token");
    return new Response(
      JSON.stringify({
        data: {
          viewer: {
            accounts: [
              {
                workers: [{ sum: { requests: 1200 }, dimensions: { date: today } }],
                d1: [{ sum: { rowsRead: 50_000, rowsWritten: 300 }, dimensions: { date: today } }],
              },
            ],
          },
        },
      }),
      { headers: { "content-type": "application/json" } },
    );
  });
  const summary = spendSummary.output.parse((await call("GET", "/v1/mirror/spend")).body);
  assert.deepEqual(answered, ["https://api.cloudflare.com/client/v4/graphql"]);
  assert.equal(summary.cloudflare.kind, "ok");
  if (summary.cloudflare.kind === "ok") {
    assert.deepEqual(summary.cloudflare.totals, { requests: 1200, d1RowsRead: 50_000, d1RowsWritten: 300 });
    assert.equal(summary.cloudflare.overUsd, 0);
  }

  await t.test("a refused token is reported in words, and the rest of the summary still loads", async (tt) => {
    const refused = await office(
      tt,
      { CF_ANALYTICS_TOKEN: "bad", CF_ACCOUNT_ID: "synthetic-account" },
      () => new Response("{}", { status: 403 }),
    );
    const result = spendSummary.output.parse((await refused.call("GET", "/v1/mirror/spend")).body);
    assert.equal(result.cloudflare.kind, "failed");
    if (result.cloudflare.kind === "failed") assert.match(result.cloudflare.message, /Account Analytics/);
  });
});

test("the front page's light summary waits at most a moment for Cloudflare, so a slow answer never holds up the page", async (t) => {
  const { call } = await office(
    t,
    { CF_ANALYTICS_TOKEN: "synthetic-token", CF_ACCOUNT_ID: "synthetic-account" },
    () => new Promise<Response>((resolve) => setTimeout(() => resolve(new Response("{}", { status: 200 })), 4000)),
  );
  const started = Date.now();
  const light = spendSummary.output.parse((await call("GET", "/v1/mirror/spend?departments=false")).body);
  assert.ok(Date.now() - started < 3500, "the light summary should not wait for Cloudflare's full timeout");
  assert.equal(light.cloudflare.kind, "failed");
  if (light.cloudflare.kind === "failed") assert.match(light.cloudflare.message, /in time/);
});

test("pruning usage past the cap never deletes a row inside the kept window", async (t) => {
  const { call, w } = await office(t);
  const on = (sessionId: string, day: string) => session({ sessionId, startedAt: `${day}T09:00:00.000Z`, endedAt: `${day}T09:30:00.000Z` });
  await call("POST", "/v1/mirror/usage", {
    sessions: [on("a", "2026-01-01"), on("b", "2026-01-02"), on("c", "2026-01-02"), on("d", "2026-01-03")],
  });
  const repo = spendRepo(w.db, "owner");
  const days = async () => (await repo.sessionCounts("2026-01-01", "2026-02-01")).day;
  // Keep two: the newest two rows are d and one of the two on the 2nd. Both rows on the 2nd stay; only the 1st goes.
  await repo.pruneUsage(2);
  assert.deepEqual(await days(), { "2026-01-02": 2, "2026-01-03": 1 });
});

test("a session that used two models counts once, in the month and in each line", async (t) => {
  const { call } = await office(t);
  const on = (model: string, day: string) =>
    session({ sessionId: "multi", model, startedAt: `${day}T09:00:00.000Z`, endedAt: `${day}T09:30:00.000Z` });
  await call("POST", "/v1/mirror/usage", { sessions: [on("gpt-5.5", "2026-01-05"), on("gpt-5.4", "2026-01-05")] });
  const summary = spendSummary.output.parse((await call("GET", "/v1/mirror/spend?month=2026-01")).body);
  assert.equal(summary.sessions, 1);
  assert.equal(summary.byHarness[0]?.sessions, 1);
  assert.equal(summary.byDay[0]?.sessions, 1);
  assert.deepEqual(
    summary.byModel.map((line) => line.sessions),
    [1, 1],
  );
});
