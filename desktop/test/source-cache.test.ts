// The snapshot's source cache: a push reloads only the reads its topic feeds,
// and a read that failed is read again next time, whatever that refresh asks
// for, so stale answers never show as fine. Synthetic back office answers only.
import test from "node:test";
import assert from "node:assert/strict";
import { buildSnapshot, emptySourceCache } from "../src/main/api.ts";
import { FULL_PLAN, OUTSIDE_PLAN, planFor } from "../src/shared/changes.ts";

const grant = { accessToken: "aek_synthetic", expiresAt: null, scopes: ["mirror:read"], resource: "https://office.example.com/v1" };
const src = { backOffice: grant, backOfficeOrigin: "https://office.example.com", catchUpSince: "2026-12-13T00:00:00.000Z" };
const now = new Date("2026-12-14T12:00:00.000Z");

/** A back office stand-in that counts each read by its path, and fails the paths in `failing`. */
function office(t: test.TestContext) {
  const reads: string[] = [];
  const failing = new Set<string>();
  const missing = new Set<string>();
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const path = url.pathname.replace(/^\/v1/, "");
    reads.push(path);
    if (failing.has(path)) return new Response("{}", { status: 500 });
    if (missing.has(path)) return new Response("{}", { status: 404 });
    const key =
      path === "/mirror/runs"
        ? "runs"
        : path === "/mirror/inbox"
          ? "items"
          : path === "/mirror/due"
            ? "routines"
            : (path.split("/").pop() ?? "");
    return Response.json({ [key]: [], nextCursor: null });
  });
  return { reads, failing, missing, count: (path: string) => reads.filter((r) => r === path).length };
}

test("a narrow refresh reads only what its plan names; the rest comes from the last answers", async (t) => {
  const o = office(t);
  const cache = emptySourceCache();
  const first = await buildSnapshot(src, "2026-12-14", now, FULL_PLAN, cache);
  assert.equal(first.status.backOffice.state, "ok");
  assert.equal(o.count("/mirror/inbox"), 1);
  assert.equal(o.count("/mirror/runs"), 3);
  const inboxPlan = planFor(["inbox"]);
  assert.ok(inboxPlan);
  o.reads.length = 0;
  const second = await buildSnapshot(src, "2026-12-14", now, inboxPlan, cache);
  assert.equal(second.status.backOffice.state, "ok");
  assert.deepEqual(o.reads, ["/mirror/inbox"]);
});

test("a read that failed is read again on the next refresh, even one that didn't ask for it", async (t) => {
  const o = office(t);
  const cache = emptySourceCache();
  await buildSnapshot(src, "2026-12-14", now, FULL_PLAN, cache);
  const inboxPlan = planFor(["inbox"]);
  const briefsPlan = planFor(["briefs"]);
  assert.ok(inboxPlan && briefsPlan);
  o.failing.add("/mirror/inbox");
  const failed = await buildSnapshot(src, "2026-12-14", now, inboxPlan, cache);
  assert.equal(failed.status.backOffice.state, "error");
  o.failing.clear();
  o.reads.length = 0;
  const next = await buildSnapshot(src, "2026-12-14", now, briefsPlan, cache);
  assert.equal(next.status.backOffice.state, "ok");
  assert.ok(o.count("/mirror/inbox") >= 1, "the inbox is read again, not served from before the failure");
});

test("a new sign-in never reuses answers read with the old one", async (t) => {
  const o = office(t);
  const cache = emptySourceCache();
  await buildSnapshot(src, "2026-12-14", now, FULL_PLAN, cache);
  const briefsPlan = planFor(["briefs"]);
  assert.ok(briefsPlan);
  o.reads.length = 0;
  await buildSnapshot({ ...src, backOffice: { ...grant, accessToken: "aek_other" } }, "2026-12-14", now, briefsPlan, cache);
  assert.equal(o.count("/mirror/inbox"), 1);
});

test('integrations failing is a failed read, not "none"; only a back office without the route (404) means none', async (t) => {
  const o = office(t);
  const cache = emptySourceCache();
  await buildSnapshot(src, "2026-12-14", now, FULL_PLAN, cache);
  o.failing.add("/mirror/integrations");
  const failed = await buildSnapshot(src, "2026-12-14", now, FULL_PLAN, cache);
  assert.equal(failed.status.backOffice.state, "error");
  o.failing.clear();
  const inboxPlan = planFor(["inbox"]);
  assert.ok(inboxPlan);
  o.reads.length = 0;
  await buildSnapshot(src, "2026-12-14", now, inboxPlan, cache);
  assert.equal(o.count("/mirror/integrations"), 1, "read again, not kept as an empty list");
  o.missing.add("/mirror/integrations");
  const older = await buildSnapshot(src, "2026-12-14", now, FULL_PLAN, cache);
  assert.equal(older.status.backOffice.state, "ok");
});

test("a source served from the last answers dates the snapshot from its read, so seen never passes what was looked at", async (t) => {
  office(t);
  const cache = emptySourceCache();
  const withPlanner = {
    ...src,
    planner: { ...grant, resource: "https://planner.example.com/v1" },
    plannerApi: "https://planner.example.com/v1",
  };
  const t0 = new Date("2026-12-14T12:00:00.000Z");
  const first = await buildSnapshot(withPlanner, "2026-12-14", t0, FULL_PLAN, cache);
  assert.equal(first.readAsOf, undefined, "everything read now");
  const inboxPlan = planFor(["inbox"]);
  assert.ok(inboxPlan);
  const t1 = new Date("2026-12-14T12:05:00.000Z");
  const pushed = await buildSnapshot(withPlanner, "2026-12-14", t1, inboxPlan, cache);
  assert.equal(pushed.asOf, t1.toISOString());
  assert.equal(pushed.readAsOf, t0.toISOString(), "the planner was last read at t0");
  const t2 = new Date("2026-12-14T12:10:00.000Z");
  const outside = await buildSnapshot(withPlanner, "2026-12-14", t2, OUTSIDE_PLAN, cache);
  assert.equal(outside.readAsOf, undefined);
});
