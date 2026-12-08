// Context coverage in the real Worker: what a session-start injection records (engine, repository, start source,
// traffic, size), a resumed session that already has its memory getting nothing again, session starts kept out of the
// gardener's queue, and the counts mirror_metrics reports (engines with no hook, eval traffic apart, misses "not
// measured" while nothing reads captured turns). Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { startWorker } from "../support/worker-harness.ts";
import { required } from "../support/json.ts";
import type { Json } from "../../worker/src/repositories/idempotency.ts";
import { listEvents, metrics, recall, recordEvents, remember } from "../../worker/src/services/mirror.ts";
import { listMemoryLog } from "../../worker/src/services/memory-log.ts";
import { origin, schema } from "../support/worker-harness.ts";
import { MIRROR_LIMITS } from "../../worker/src/models/mirror.ts";

async function office(t: { after: (fn: () => Promise<void>) => void }) {
  const w = await startWorker();
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const kit = (await w.kitToken()).accessToken;
  const call = async (method: string, path: string, body?: Json, auth: "kit" | "session" = "kit") => {
    const headers: Record<string, string> =
      auth === "session"
        ? { cookie, origin, "content-type": "application/json" }
        : { authorization: `Bearer ${kit}`, "content-type": "application/json" };
    const response = await w.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  const start = async (query: Record<string, string>) => {
    const response = await call(
      "GET",
      `/v1/mirror/context?${new URLSearchParams({ namespaces: "global,self,repo:sample-app", includePersona: "false", as: "employee-0", inject: "true", ...query })}`,
    );
    assert.equal(response.status, 200);
    return recall.output.parse(response.body);
  };
  const injections = async () =>
    listMemoryLog.output
      .parse((await call("GET", "/v1/mirror/memory-log?op=inject&limit=50")).body)
      .entries.filter((entry) => entry.op === "inject");
  const health = async () => metrics.output.parse((await call("GET", "/v1/mirror/metrics")).body);
  return { w, call, start, injections, health };
}

test("an injection records its engine, repository, start source, traffic and size", async (t) => {
  const o = await office(t);
  required(
    remember.output.parse(
      (
        await o.call(
          "POST",
          "/v1/mirror/memories",
          { namespace: "global", type: "rule", body: "Synthetic pinned rule.", pinned: true },
          "session",
        )
      ).body,
    ).memory,
  );

  const first = await o.start({ sessionId: "s-1", harness: "claude-code", source: "startup" });
  assert.match(first.markdown, /Synthetic pinned rule/);
  const [logged] = await o.injections();
  assert.equal(logged?.harness, "claude-code");
  assert.equal(logged?.repo, "sample-app");
  assert.equal(logged?.source, "startup");
  assert.equal(logged?.traffic, "");
  assert.equal(logged?.contextChars, first.markdown.length);

  // Whether a resume needs memory is the kit's call (it knows what it printed); one that asks gets it, logged as a resume.
  const resumed = await o.start({ sessionId: "s-1", harness: "claude-code", source: "resume" });
  assert.match(resumed.markdown, /Synthetic pinned rule/);
  assert.equal((await o.injections()).find((entry) => entry.source === "resume")?.sessionId, "s-1");

  // A compaction lost it, and a resume whose first start never got memory still needs it.
  assert.match((await o.start({ sessionId: "s-1", harness: "claude-code", source: "compact" })).markdown, /Synthetic pinned rule/);
  assert.match(
    (await o.start({ sessionId: "s-2", harness: "codex", source: "resume", traffic: "eval" })).markdown,
    /Synthetic pinned rule/,
  );
  const all = await o.injections();
  assert.equal(all.length, 4);
  assert.equal(all.find((entry) => entry.sessionId === "s-2")?.traffic, "eval");

  // An old kit names no source: it is loaded and logged as before.
  await o.start({ sessionId: "s-1" });
  assert.equal((await o.injections()).length, 5);
  // An unknown source or traffic is refused rather than stored.
  assert.equal((await o.call("GET", "/v1/mirror/context?inject=true&sessionId=s-3&source=reboot")).status, 400);
  assert.equal((await o.call("GET", "/v1/mirror/context?inject=true&sessionId=s-3&traffic=prod")).status, 400);
});

test("mirror_metrics reports coverage by engine, keeps eval traffic apart, and says misses aren't measured", async (t) => {
  const o = await office(t);
  const events = [
    {
      id: "e1",
      harness: "claude-code",
      sessionId: "real-1",
      kind: "session_start",
      text: "startup",
      cwd: "/w/sample-app",
      repo: "sample-app",
    },
    {
      id: "e2",
      harness: "claude-code",
      sessionId: "real-2",
      kind: "session_start",
      text: "startup",
      cwd: "/w/quiet-app",
      repo: "quiet-app",
    },
    { id: "e3", harness: "claude-code", sessionId: "eval-1", kind: "session_start", text: "startup", traffic: "eval" },
    // Only resumed this week, and the kit left memory out: it carries it from an earlier start.
    { id: "e4", harness: "claude-code", sessionId: "back-1", kind: "session_start", text: "resume", repo: "sample-app" },
    { id: "t1", harness: "claude-code", sessionId: "real-1", kind: "user", text: "synthetic turn" },
  ];
  assert.equal(recordEvents.output.parse((await o.call("POST", "/v1/mirror/events", { events })).body).accepted, 5);
  // Session starts are kept for coverage, never queued for the gardener.
  const queued = listEvents.output.parse((await o.call("GET", "/v1/mirror/events")).body);
  assert.deepEqual(
    queued.events.map((e) => e.id),
    ["t1"],
  );

  await o.start({ sessionId: "real-1", harness: "claude-code", source: "startup" });
  await o.start({ sessionId: "real-1", harness: "claude-code", source: "compact" });
  await o.start({ sessionId: "eval-1", harness: "claude-code", source: "startup", traffic: "eval" });
  // A Codex session the kit read from Codex's own logs, with no hook ever reporting.
  const now = new Date().toISOString();
  const usage = await o.call("POST", "/v1/mirror/usage", {
    sessions: [
      {
        harness: "codex",
        sessionId: "codex-1",
        model: "gpt-5.5",
        project: "sample-app",
        startedAt: now,
        endedAt: now,
        inputTokens: 10,
        outputTokens: 1,
        billing: "plan",
      },
    ],
  });
  assert.equal(usage.status, 200);

  const coverage = required((await o.health()).coverage);
  assert.equal(coverage.sessions, 4);
  assert.equal(coverage.resumedOnly, 1);
  assert.equal(coverage.hookRan, 2);
  assert.equal(coverage.injected, 1);
  assert.equal(coverage.notInjected, 1);
  assert.equal(coverage.noHook, 1);
  assert.equal(coverage.injections, 2);
  assert.equal(coverage.repeats, 1);
  assert.deepEqual(coverage.bySource, { startup: 1, resume: 0, clear: 0, compact: 1, unrecorded: 0 });
  assert.equal(coverage.repos, 2);
  assert.equal(coverage.reposNeverInjected, 1);
  assert.deepEqual(coverage.tests, { sessions: 1, eval: 1, test: 0, injections: 1 });
  const codex = coverage.byHarness.find((h) => h.harness === "codex");
  assert.equal(codex?.state, "no-hook");
  assert.equal(coverage.byHarness.find((h) => h.harness === "claude-code")?.state, "partial");
  assert.equal(coverage.byHarness.find((h) => h.harness === "opencode")?.state, "idle");
  assert.deepEqual(coverage.misses, { measured: false, count: 0, lastProcessedAt: null });
  assert.equal(coverage.backlog.turns, 1);
  assert.equal(coverage.partial, false);
  assert.ok(!JSON.stringify(coverage).includes("sample-app"), "repositories are counted, never named");

  const health = await o.health();
  assert.equal(health.memoryLog.missesMeasured, false);
  // Once the gardener reads a turn, misses are measured.
  assert.equal((await o.call("POST", "/v1/mirror/events/processed", { ids: ["t1"] })).status, 200);
  const after = await o.health();
  assert.equal(after.memoryLog.missesMeasured, true);
  assert.equal(required(after.coverage).misses.measured, true);
  assert.equal(required(after.coverage).backlog.turns, 0);
  // The approval page leaves coverage out to save queries; misses still know whether they are measured.
  const lean = metrics.output.parse((await o.call("GET", "/v1/mirror/metrics?coverage=false")).body);
  assert.equal(lean.coverage, null);
  assert.equal(lean.memoryLog.missesMeasured, true);
});

test("session starts age out after the retention window even when no gardener ever marks anything", async (t) => {
  const o = await office(t);
  const old = new Date(Date.now() - (MIRROR_LIMITS.eventRetentionDays + 2) * 86400 * 1000).toISOString();
  await o.w.db.insert(schema.mirrorEvents).values({
    ownerId: "owner",
    id: "old-start",
    harness: "claude-code",
    sessionId: "old",
    kind: "session_start",
    text: "startup",
    at: old,
    receivedAt: old,
    processedAt: old,
  });
  const fresh = [{ id: "new-start", harness: "claude-code", sessionId: "new", kind: "session_start", text: "startup" }];
  assert.equal((await o.call("POST", "/v1/mirror/events", { events: fresh })).status, 200);
  const kept = await o.w.db.select({ id: schema.mirrorEvents.id }).from(schema.mirrorEvents);
  assert.deepEqual(
    kept.map((row) => row.id),
    ["new-start"],
  );
});

test("an unread turn is kept until it is unreadEventDays old, a processed one until eventRetentionDays", async (t) => {
  const o = await office(t);
  const daysAgo = (days: number) => new Date(Date.now() - days * 86400 * 1000).toISOString();
  const row = (id: string, receivedDays: number, processedDays: number | null) => ({
    ownerId: "owner",
    id,
    harness: "claude-code",
    sessionId: "aged",
    kind: "user" as const,
    text: "synthetic turn",
    at: daysAgo(receivedDays),
    receivedAt: daysAgo(receivedDays),
    processedAt: processedDays === null ? null : daysAgo(processedDays),
  });
  const seed = () =>
    o.w.db
      .insert(schema.mirrorEvents)
      .values([
        row("unread-past", MIRROR_LIMITS.unreadEventDays + 1, null),
        row("unread-within", MIRROR_LIMITS.unreadEventDays - 1, null),
        row("processed-past", MIRROR_LIMITS.eventRetentionDays + 1, MIRROR_LIMITS.eventRetentionDays + 1),
        row("processed-within", MIRROR_LIMITS.eventRetentionDays + 5, MIRROR_LIMITS.eventRetentionDays - 1),
      ]);
  const ids = async () => (await o.w.db.select({ id: schema.mirrorEvents.id }).from(schema.mirrorEvents)).map((r) => r.id).sort();

  // A session start runs the age-out.
  await seed();
  const start = [{ id: "start", harness: "claude-code", sessionId: "new", kind: "session_start", text: "startup" }];
  assert.equal((await o.call("POST", "/v1/mirror/events", { events: start })).status, 200);
  assert.deepEqual(await ids(), ["processed-within", "start", "unread-within"]);

  // So does marking turns processed.
  await o.w.db.delete(schema.mirrorEvents);
  await seed();
  assert.equal((await o.call("POST", "/v1/mirror/events/processed", { ids: ["unread-within"] })).status, 200);
  assert.deepEqual(await ids(), ["processed-within", "unread-within"]);

  // And so does any upload, session start or not, so a client that never sends one still keeps the table bounded.
  await o.w.db.delete(schema.mirrorEvents);
  await seed();
  const turn = [{ id: "turn", harness: "claude-code", sessionId: "new", kind: "user", text: "synthetic turn" }];
  assert.equal((await o.call("POST", "/v1/mirror/events", { events: turn })).status, 200);
  assert.deepEqual(await ids(), ["processed-within", "turn", "unread-within"]);
});
