// The daily usage report in the real Worker: after the first signed-in Mirror
// request of the day it sends one report, numbers only, to the collector,
// without holding up the response; it sends nothing for a stranger's request,
// nothing a second time that day, and nothing with TELEMETRY=off.
import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { schema, startWorker } from "../support/worker-harness.ts";
import { DailyReport, TELEMETRY_ENDPOINT } from "../../worker/src/models/telemetry.ts";

const DEPLOYED = "https://agents.example.com";

async function copy(t: { after: (fn: () => Promise<void>) => void }, bindings: Record<string, string> = {}) {
  const sent: { url: string; body: unknown }[] = [];
  const signal: { answered: () => void } = { answered: () => undefined };
  const arrived = new Promise<void>((resolve) => (signal.answered = resolve));
  const w = await startWorker(
    { ORIGIN: DEPLOYED, ...bindings },
    {
      outbound: async (req) => {
        sent.push({ url: req.url, body: await req.json() });
        signal.answered();
        return new Response(null, { status: 204 });
      },
    },
  );
  t.after(() => w.dispose());
  const minted = await w.request(`${DEPLOYED}/v1/owner/kit-token`, {
    method: "POST",
    headers: w.ownerHeaders(),
    body: JSON.stringify({ label: "synthetic-laptop" }),
  });
  assert.equal(minted.status, 200);
  const kit = z.object({ accessToken: z.string() }).parse(await minted.json()).accessToken;
  const get = (path: string, token = kit) => w.request(`${DEPLOYED}${path}`, { headers: { authorization: `Bearer ${token}` } });
  return { w, sent, arrived, get };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

test("the first signed-in Mirror request of the day sends one numbers-only report", async (t) => {
  const c = await copy(t);
  assert.equal((await c.get("/v1/health")).status, 200);
  assert.equal((await c.get("/v1/mirror/metrics", "not-a-token")).status, 401);
  await settle();
  assert.equal(c.sent.length, 0, "neither the health check nor a stranger's request counts as use");

  assert.equal((await c.get("/v1/mirror/metrics")).status, 200);
  await c.arrived;
  assert.equal(c.sent.length, 1);
  const [first] = c.sent;
  assert.equal(first?.url, TELEMETRY_ENDPOINT);
  const report = DailyReport.parse(first?.body);
  assert.equal(report.day, new Date().toISOString().slice(0, 10));
  assert.equal(report.kind, "daily");

  assert.equal((await c.get("/v1/mirror/metrics")).status, 200);
  await settle();
  assert.equal(c.sent.length, 1, "at most once a day");
});

test("TELEMETRY=off sends nothing, and TELEMETRY_URL points the report elsewhere", async (t) => {
  const off = await copy(t, { TELEMETRY: "off" });
  assert.equal((await off.get("/v1/mirror/metrics")).status, 200);
  await settle();
  assert.equal(off.sent.length, 0);

  const elsewhere = await copy(t, { TELEMETRY_URL: "https://collector.example.org/v1/report" });
  assert.equal((await elsewhere.get("/v1/mirror/metrics")).status, 200);
  await elsewhere.arrived;
  assert.equal(elsewhere.sent[0]?.url, "https://collector.example.org/v1/report");
});

/** Waits until the Worker's waitUntil work has written what the test expects. */
async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 40; i++) {
    const value = await read();
    if (done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return read();
}

test("every 5xx answer is counted by route class only, and nothing else is", async (t) => {
  // A deployment whose ORIGIN isn't exactly an origin answers every request 503, wherever it was sent.
  const broken = await startWorker({ ORIGIN: `${DEPLOYED}/` });
  t.after(() => broken.dispose());
  // One counted 20 days ago: a copy that never reports still forgets it, on its first failure of the day.
  await broken.db
    .insert(schema.telemetryFailures)
    .values({ id: "old", kind: "mcp", at: new Date(Date.now() - 20 * 86400_000).toISOString() });
  for (const path of [
    "/mcp",
    "/v1/mirror/metrics",
    "/login",
    "/history",
    "/v1/hooks/session-start",
    "/v1/owner/kit-token",
    "/somewhere?q=secret",
  ])
    assert.equal((await broken.request(`${DEPLOYED}${path}`)).status, 503, path);
  const rows = await eventually(
    () => broken.db.select().from(schema.telemetryFailures),
    (r) => r.length === 7 && !r.some((row) => row.id === "old"),
  );
  assert.deepEqual(rows.map((r) => r.kind).sort(), ["hooks", "mcp", "mirror", "oauth", "other", "other", "pages"]);
  assert.deepEqual(Object.keys(rows[0] ?? {}).sort(), ["at", "id", "kind"], "a time and a route class, nothing about the request");

  const c = await copy(t);
  assert.ok((await c.get("/v1/mirror/no-such-route")).status < 500);
  assert.equal((await c.get("/v1/mirror/metrics", "not-a-token")).status, 401);
  await settle();
  assert.deepEqual(await c.w.db.select().from(schema.telemetryFailures), [], "4xx answers aren't failures");

  const off = await startWorker({ ORIGIN: `${DEPLOYED}/`, TELEMETRY: "off" });
  t.after(() => off.dispose());
  assert.equal((await off.request(`${DEPLOYED}/mcp`)).status, 503);
  await settle();
  assert.deepEqual(await off.db.select().from(schema.telemetryFailures), [], "with usage numbers off nothing is recorded");
});

test("the daily report carries the week's failures per route class, and older ones are pruned", async (t) => {
  const c = await copy(t);
  const now = Date.now();
  const at = (daysAgo: number) => new Date(now - daysAgo * 86400_000).toISOString();
  await c.w.db.insert(schema.telemetryFailures).values([
    { id: "f1", kind: "mcp", at: at(1) },
    { id: "f2", kind: "mcp", at: at(2) },
    { id: "f3", kind: "hooks", at: at(6) },
    { id: "f4", kind: "pages", at: at(9) },
    { id: "f5", kind: "oauth", at: at(20) },
  ]);
  assert.equal((await c.get("/v1/mirror/metrics")).status, 200);
  await c.arrived;
  const report = DailyReport.parse(c.sent[0]?.body);
  assert.deepEqual(report.errors, { mirror: 0, mcp: 2, oauth: 0, pages: 0, hooks: 1, other: 0 });
  const kept = await eventually(
    () => c.w.db.select({ id: schema.telemetryFailures.id }).from(schema.telemetryFailures),
    (r) => r.length === 4,
  );
  assert.deepEqual(kept.map((r) => r.id).sort(), ["f1", "f2", "f3", "f4"], "only failures older than the 14 days kept are dropped");
});

test("the daily report counts the week's sessions per harness and which of them got memory", async (t) => {
  const c = await copy(t);
  const now = Date.now();
  const at = (daysAgo: number) => new Date(now - daysAgo * 86400_000).toISOString();
  const start = (id: string, harness: string, sessionId: string, daysAgo: number) => ({
    ownerId: "owner",
    id,
    harness,
    sessionId,
    kind: "session_start" as const,
    text: "startup",
    at: at(daysAgo),
    receivedAt: at(daysAgo),
    processedAt: at(daysAgo),
  });
  await c.w.db
    .insert(schema.mirrorEvents)
    .values([
      start("s1", "claude-code", "cc-1", 1),
      start("s2", "claude-code", "cc-1", 1),
      start("s3", "claude-code", "cc-2", 2),
      start("s4", "codex", "cx-1", 3),
      start("s5", "codex", "cx-old", 10),
    ]);
  const inject = (id: string, sessionId: string, daysAgo: number) => ({
    ownerId: "owner",
    id,
    at: at(daysAgo),
    op: "inject" as const,
    sessionId,
  });
  await c.w.db
    .insert(schema.mirrorMemoryLog)
    .values([inject("i1", "cc-1", 1), inject("i2", "cc-1", 1), inject("i3", "cx-old", 2), inject("i4", "", 1)]);
  assert.equal((await c.get("/v1/mirror/metrics")).status, 200);
  await c.arrived;
  const report = DailyReport.parse(c.sent[0]?.body);
  assert.deepEqual(report.sessions, { claudeCode: 2, codex: 1, opencode: 0, other: 0 });
  assert.deepEqual(report.injectedSessions, { claudeCode: 1, codex: 0, opencode: 0, other: 0 });
});
