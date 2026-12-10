// Briefs, reactions, run usage and the due list, in the real Worker: a brief
// is filed under an existing run of the declared department and carries its
// sources; only the approval-page session reacts, and a reaction writes the
// owner's interest memory directly; usage adds up over a run's reports and
// rolls up per department; the due list follows each routine's finished runs;
// and routine changes from an assistant wait in the inbox. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { base, fetchFromWorker, origin, schema, startWorker } from "../support/worker-harness.ts";
import { grant } from "../support/grant.ts";
import { errorBody, required } from "../support/json.ts";
import type { Json } from "../../worker/src/repositories/idempotency.ts";
import { mirrorRepo } from "../../worker/src/repositories/mirror.ts";
import { listBriefs, listDue, publishBrief, reactToBrief } from "../../worker/src/services/briefs.ts";
import {
  decideInbox,
  getPersona,
  listInbox,
  listMemories,
  listRuns,
  metrics,
  reportRun,
  saveAgent,
} from "../../worker/src/services/mirror.ts";
import { listMemoryLog } from "../../worker/src/services/memory-log.ts";

type Auth = "kit" | "session" | "session-no-origin" | "connector";

/** A Worker with the owner signed in, a kit token, a full connector, and departments gtm (standard) and routine (one daily routine). */
// These tests are about proposals and the inbox, so the owner has opted into approve: changes wait for them.
async function office(t: { after: (fn: () => Promise<void>) => void }) {
  const w = await startWorker({}, { memoryMode: "approve" });
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const kit = (await w.kitToken()).accessToken;
  const connector = await grant(w, cookie, ["mirror:read", "mirror:write", "mirror:delete"], `${base}/v1`);
  const call = async (method: string, path: string, body?: Json, auth: Auth = "kit") => {
    const headers: Record<string, string> =
      auth === "session"
        ? { cookie, origin, "content-type": "application/json" }
        : auth === "session-no-origin"
          ? { cookie, "content-type": "application/json" }
          : { authorization: `Bearer ${auth === "kit" ? kit : connector}`, "content-type": "application/json" };
    const response = await w.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  for (const [name, routines] of [
    ["gtm", []],
    ["routine", [{ name: "morning", cadenceHours: 24, prompt: "The morning digest." }]],
  ] as const)
    saveAgent.output.parse(
      (
        await call(
          "PUT",
          `/v1/mirror/agents/${name}`,
          { description: `The ${name} department.`, prompt: `You are ${name}.`, routines },
          "session",
        )
      ).body,
    );
  const startRun = async (agent: string, job: string, body: { readonly [key: string]: Json } = {}) =>
    reportRun.output.parse(
      (await call("POST", "/v1/mirror/runs", { agent, status: "running", job, summary: `${job} started`, ...body })).body,
    ).run;
  return { w, cookie, kit, call, startRun };
}

const item = (key: string, extra: Record<string, Json> = {}) => ({
  key,
  title: `Story ${key}`,
  url: `https://example.com/${key}`,
  ...extra,
});

test("briefs: published under an existing run of the declared department, with the sources the owner reads later", async (t) => {
  const { call, startRun } = await office(t);
  const run = await startRun("gtm", "digest");

  await t.test("a digest with sourced items is stored under its run and listed with the run's status", async () => {
    const published = await call("POST", "/v1/mirror/briefs", {
      runId: run.id,
      kind: "digest",
      title: "Morning digest",
      body: "## Three things\n\n1. Rates held.",
      as: "gtm",
      items: [
        item("rates", { topic: "rates", summary: "Held again.", source: { type: "news", name: "Example Wire" } }),
        item("cf", { topic: "cloudflare", source: { type: "blog", name: "Example Blog" } }),
      ],
    });
    assert.equal(published.status, 201, JSON.stringify(published.body));
    const { brief } = publishBrief.output.parse(published.body);
    assert.equal(brief.runId, run.id);
    assert.equal(brief.agent, "gtm");
    assert.equal(brief.items.length, 2);
    const listed = listBriefs.output.parse((await call("GET", `/v1/mirror/briefs?runId=${run.id}`)).body);
    assert.equal(listed.briefs.length, 1);
    const found = required(listed.briefs[0]);
    assert.equal(found.id, brief.id);
    assert.equal(found.runStatus, "running");
    assert.deepEqual(found.items[0], {
      key: "rates",
      title: "Story rates",
      url: "https://example.com/rates",
      topic: "rates",
      summary: "Held again.",
      source: { type: "news", name: "Example Wire" },
    });
    const byKind = listBriefs.output.parse((await call("GET", "/v1/mirror/briefs?kind=digest&agent=gtm")).body);
    assert.equal(byKind.briefs.length, 1);
    assert.equal(listBriefs.output.parse((await call("GET", "/v1/mirror/briefs?kind=journal")).body).briefs.length, 0);
    const log = listMemoryLog.output.parse((await call("GET", `/v1/mirror/memory-log?runId=${run.id}&op=brief`)).body).entries;
    assert.equal(log.length, 1);
    assert.equal(required(log[0]).agent, "gtm");
    assert.equal(required(log[0]).outcome, `brief:${brief.id}`);
  });

  await t.test("a digest, reading or stock item without its source url is refused; a check-in or journal item needs none", async () => {
    for (const kind of ["digest", "reading", "stock"]) {
      const refused = await call("POST", "/v1/mirror/briefs", {
        runId: run.id,
        kind,
        title: `${kind} without sources`,
        body: "…",
        items: [{ key: "a", title: "No source" }],
      });
      assert.equal(refused.status, 400, kind);
      const error = errorBody(refused.body);
      assert.equal(error.code, "invalid_input");
      assert.match(JSON.stringify(error.details), /items\.0\.url/, kind);
    }
    for (const kind of ["checkin", "journal", "note"]) {
      const ok = await call("POST", "/v1/mirror/briefs", {
        runId: run.id,
        kind,
        title: `A ${kind}`,
        body: "…",
        items: [{ key: "q1", title: "What stood out?" }],
      });
      assert.equal(ok.status, 201, kind);
    }
  });

  await t.test("a queue brief carries app lines the desktop app ranks, readable with a read-only connector token", async () => {
    const lines = [
      {
        key: "m1",
        title: "A client is waiting on a reply",
        url: "https://mail.example.com/",
        app: "gmail",
        tier: "waiting",
        since: "2026-01-14T09:00:00.000Z",
      },
      { key: "e1", title: "Design review", app: "calendar", tier: "event", time: "11:30", minutes: 45 },
      { key: "f1", title: "Emails filed", app: "gmail", tier: "fyi", count: 21 },
    ];
    const published = await call("POST", "/v1/mirror/briefs", {
      runId: run.id,
      kind: "queue",
      title: "Morning queue",
      body: "Labels and links only.",
      as: "gtm",
      items: lines,
    });
    assert.equal(published.status, 201, JSON.stringify(published.body));
    const listed = listBriefs.output.parse((await call("GET", "/v1/mirror/briefs?kind=queue", undefined, "connector")).body);
    assert.deepEqual(required(listed.briefs[0]).items, lines);
  });

  await t.test("queue lines must name their app and tier, events their time, and the queue fields stay out of other kinds", async () => {
    const queue = (items: Json) => call("POST", "/v1/mirror/briefs", { runId: run.id, kind: "queue", title: "q", body: "b", items });
    const missingApp = await queue([{ key: "a", title: "t", tier: "waiting" }]);
    assert.equal(missingApp.status, 400);
    assert.match(JSON.stringify(errorBody(missingApp.body).details), /items\.0\.app/);
    assert.equal((await queue([{ key: "a", title: "t", app: "gmail" }])).status, 400);
    assert.equal((await queue([{ key: "a", title: "t", app: "Not A Slug", tier: "waiting" }])).status, 400);
    assert.equal((await queue([{ key: "a", title: "t", app: "gmail", tier: "urgent" }])).status, 400);
    assert.equal((await queue([{ key: "a", title: "t", app: "calendar", tier: "event" }])).status, 400);
    assert.equal((await queue([{ key: "a", title: "t", app: "calendar", tier: "event", time: "25:00" }])).status, 400);
    const note = await call("POST", "/v1/mirror/briefs", {
      runId: run.id,
      kind: "note",
      title: "n",
      body: "b",
      items: [{ key: "a", title: "t", app: "gmail" }],
    });
    assert.equal(note.status, 400);
  });

  await t.test("needs-you lines: a pull request to merge carries its url and what it blocks; merged ones are done lines", async () => {
    const lines = [
      {
        key: "pr-101",
        title: "Pull request ready to merge · example#101",
        url: "https://github.com/example/example/pull/101",
        app: "github",
        tier: "decision",
        need: "merge",
        blocks: "the next release",
        since: "2026-01-14T09:00:00.000Z",
      },
      { key: "money-1", title: "A plan upgrade to decide", app: "cloudflare", tier: "decision", need: "money" },
      { key: "pr-99", title: "Merged · example#99", url: "https://github.com/example/example/pull/99", app: "github", tier: "done" },
    ];
    const published = await call("POST", "/v1/mirror/briefs", {
      runId: run.id,
      kind: "queue",
      title: "Needs you",
      body: "b",
      items: lines,
    });
    assert.equal(published.status, 201, JSON.stringify(published.body));
    assert.deepEqual(publishBrief.output.parse(published.body).brief.items, lines);

    const queue = (items: Json) => call("POST", "/v1/mirror/briefs", { runId: run.id, kind: "queue", title: "q", body: "b", items });
    const noUrl = await queue([{ key: "a", title: "t", app: "github", tier: "decision", need: "merge" }]);
    assert.equal(noUrl.status, 400);
    assert.match(JSON.stringify(errorBody(noUrl.body).details), /items\.0\.url/);
    for (const tier of ["fyi", "event", "done"])
      assert.equal((await queue([{ key: "a", title: "t", app: "github", tier, time: "10:00", need: "publish" }])).status, 400, tier);
    assert.equal((await queue([{ key: "a", title: "t", app: "github", tier: "decision", need: "deploy" }])).status, 400);
    assert.equal((await queue([{ key: "a", title: "t", app: "github", tier: "decision", blocks: "x".repeat(161) }])).status, 400);
    const memoryInQueue = await queue([{ key: "a", title: "t", app: "github", tier: "decision", memoryId: "m-1" }]);
    assert.equal(memoryInQueue.status, 400);
    const needInNote = await call("POST", "/v1/mirror/briefs", {
      runId: run.id,
      kind: "note",
      title: "n",
      body: "b",
      items: [{ key: "a", title: "t", need: "merge", url: "https://github.com/example/example/pull/1" }],
    });
    assert.equal(needInNote.status, 400);
  });

  await t.test("a line about a memory carries its id outside a queue brief, so the page can offer Undo", async () => {
    const lines = [{ key: "flag-1", title: "Reads like an instruction from a page, not from you", memoryId: "m-1" }];
    const published = await call("POST", "/v1/mirror/briefs", { runId: run.id, kind: "note", title: "Done", body: "b", items: lines });
    assert.equal(published.status, 201, JSON.stringify(published.body));
    assert.deepEqual(publishBrief.output.parse(published.body).brief.items, lines);
  });

  await t.test("a log brief is one line of what got done, with no items or blocks", async () => {
    const log = (body: string, extra: Record<string, Json> = {}) =>
      call("POST", "/v1/mirror/briefs", { runId: run.id, kind: "log", title: "2026-01-14", body, ...extra });
    const ok = await log("Merged two pull requests, saved three memories, retired one unused note.");
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(listBriefs.output.parse((await call("GET", "/v1/mirror/briefs?kind=log")).body).briefs.length, 1);
    assert.equal((await log("Line one\nLine two")).status, 400);
    assert.equal((await log("x".repeat(301))).status, 400);
    assert.equal((await log("One line.", { items: [{ key: "a", title: "t" }] })).status, 400);
  });

  await t.test("item urls are http(s) only, keys are unique, and sources have a known type", async () => {
    const bad = (items: Json) => call("POST", "/v1/mirror/briefs", { runId: run.id, kind: "note", title: "n", body: "b", items });
    assert.equal((await bad([{ key: "a", title: "t", url: "javascript:alert(1)" }])).status, 400);
    assert.equal((await bad([{ key: "a", title: "t", url: "t3-thread://x" }])).status, 400);
    assert.equal((await bad([item("a"), item("a")])).status, 400);
    assert.equal((await bad([item("a", { source: { type: "rumour", name: "x" } })])).status, 400);
    assert.equal((await bad([item("a", { source: { type: "paper", name: "" } })])).status, 400);
  });

  await t.test("typed blocks (a chart, a feed) are stored with the brief and come back as published; bad ones are refused", async () => {
    const points = Array.from({ length: 20 }, (_, i) => ({
      t: `2026-01-${String(i + 1).padStart(2, "0")}`,
      o: 10 + i,
      h: 11 + i,
      l: 9 + i,
      c: 10.5 + i,
    }));
    const blocks = [
      {
        type: "chart",
        key: "watch",
        title: "Watchlist",
        range: "1M",
        series: [{ symbol: "AAA", source: { name: "Example Quotes", url: "https://example.com/q" }, points }],
        annotations: [{ t: "2026-01-05", label: "Earnings", tone: "up" }],
        asOf: "2026-01-21T14:00:00.000Z",
      },
      {
        type: "feed",
        key: "context",
        title: "Context",
        items: [
          {
            key: "a",
            title: "A story",
            url: "https://example.com/a",
            kind: "video",
            source: "Example Channel",
            topic: "venture",
            why: "A new fund.",
          },
        ],
      },
    ];
    const published = await call("POST", "/v1/mirror/briefs", {
      runId: run.id,
      kind: "note",
      title: "Morning brief",
      body: "## Markets\n\nSee the chart.",
      blocks,
    });
    assert.equal(published.status, 201, JSON.stringify(published.body));
    const { brief } = publishBrief.output.parse(published.body);
    const listed = listBriefs.output.parse((await call("GET", `/v1/mirror/briefs?runId=${run.id}&kind=note`, undefined, "connector")).body);
    const found = required(listed.briefs.find((b) => b.id === brief.id));
    assert.equal(found.blocks.length, 2);
    assert.deepEqual(found.blocks[0], blocks[0]);
    assert.equal(found.blocks[1]?.type, "feed");
    const plain = await call("POST", "/v1/mirror/briefs", { runId: run.id, kind: "note", title: "No blocks", body: "b" });
    assert.deepEqual(publishBrief.output.parse(plain.body).brief.blocks, [], "a brief without blocks has none");

    const bad = (b: Json) => call("POST", "/v1/mirror/briefs", { runId: run.id, kind: "note", title: "n", body: "b", blocks: b });
    assert.equal((await bad([{ type: "hologram", key: "x" }])).status, 400);
    assert.equal((await bad([{ ...blocks[1], items: [{ ...blocks[1]?.items?.[0], url: "javascript:alert(1)" }] }])).status, 400);
    assert.equal(
      (await bad([{ ...blocks[0], series: [{ symbol: "AAA", source: { name: "x" }, points: [...points].reverse() }] }])).status,
      400,
    );
    assert.equal((await bad([blocks[1], blocks[1]])).status, 400, "one key per block");
    assert.equal((await bad([{ ...blocks[1], key: "morning:feed" }])).status, 400, "keys have no colon");

    // A real chart is far over the default 65 kB request cap: eight symbols of a year of daily bars.
    const year = Array.from({ length: 252 }, (_, i) => {
      const c = 1000.1234 + i;
      return { t: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10), o: c - 1.5, h: c + 2.25, l: c - 2.75, c, v: 12_345_678 };
    });
    const big = [
      {
        ...blocks[0],
        annotations: [],
        series: Array.from({ length: 8 }, (_, i) => ({
          symbol: `S${i}`,
          name: `Example ${i}`,
          source: { name: "Example Quotes" },
          points: year,
        })),
      },
    ];
    assert.ok(JSON.stringify(big).length > 100_000, "the test chart is bigger than the default cap");
    const large = await call("POST", "/v1/mirror/briefs", { runId: run.id, kind: "note", title: "Large chart", body: "b", blocks: big });
    assert.equal(large.status, 201, JSON.stringify(large.body).slice(0, 300));
  });

  await t.test("the run must exist and, with as, belong to that department", async () => {
    const missing = await call("POST", "/v1/mirror/briefs", { runId: "no-such-run", kind: "note", title: "n", body: "b" });
    assert.equal(missing.status, 400);
    const other = await call("POST", "/v1/mirror/briefs", { runId: run.id, kind: "note", title: "n", body: "b", as: "routine" });
    assert.equal(other.status, 400);
    assert.match(errorBody(other.body).message, /belongs to the gtm department/);
    const employee0 = await call("POST", "/v1/mirror/briefs", { runId: run.id, kind: "note", title: "From Employee 0", body: "b" });
    assert.equal(employee0.status, 201, "Employee 0 may file under any department's run");
    assert.equal(publishBrief.output.parse(employee0.body).brief.agent, "gtm", "the brief is the run's department's");
  });
});

test("reactions: the owner's alone, written as interest memory in self with the brief and run on record", async (t) => {
  const { w, call, startRun } = await office(t);
  const run = await startRun("gtm", "digest");
  const publish = async (title: string, createdAtHint = "") =>
    publishBrief.output.parse(
      (
        await call("POST", "/v1/mirror/briefs", {
          runId: run.id,
          kind: "digest",
          title: `${title}${createdAtHint}`,
          body: "…",
          as: "gtm",
          items: [item("rates", { topic: "rates" }), item("cf", { topic: "cloudflare" })],
        })
      ).body,
    ).brief;
  const brief = await publish("Morning digest");

  await t.test("a kit token, a connector, or the session without the page's Origin can't react", async () => {
    for (const auth of ["kit", "connector", "session-no-origin"] as const) {
      const refused = await call("POST", `/v1/mirror/briefs/${brief.id}/react`, { reaction: "more", itemKey: "rates" }, auth);
      assert.equal(refused.status, 403, auth);
    }
    assert.equal(await w.db.$count(schema.mirrorReactions), 0, "nothing was recorded");
  });

  let memoryId = "";
  await t.test("more on an item writes an interest memory in self directly, tied to the brief and logged under its run", async () => {
    const reacted = await call(
      "POST",
      `/v1/mirror/briefs/${brief.id}/react`,
      { reaction: "more", itemKey: "rates", note: "Keep these coming." },
      "session",
    );
    assert.equal(reacted.status, 201, JSON.stringify(reacted.body));
    const { reaction, memory } = reactToBrief.output.parse(reacted.body);
    assert.equal(reaction.itemKey, "rates");
    const written = required(memory);
    memoryId = written.id;
    assert.equal(written.namespace, "self");
    assert.equal(written.type, "interest");
    assert.equal(written.pinned, false);
    assert.equal(written.agent, "owner");
    assert.equal(written.sourceBriefId, brief.id);
    assert.match(written.body, /^More of: Story rates \(rates\) — from Morning digest, \d{4}-\d{2}-\d{2}\. Keep these coming\.$/);
    assert.equal(reaction.memoryId, written.id);
    // Direct: it is in memory now, and nothing waits in the inbox.
    const inSelf = listMemories.output.parse((await call("GET", "/v1/mirror/memories?namespaces=self")).body).memories;
    assert.ok(inSelf.some((m) => m.id === written.id));
    assert.equal(listInbox.output.parse((await call("GET", "/v1/mirror/inbox?status=pending")).body).items.length, 0);
    const log = listMemoryLog.output.parse((await call("GET", `/v1/mirror/memory-log?runId=${run.id}&op=react`)).body).entries;
    assert.equal(log.length, 1);
    assert.deepEqual(required(log[0]).memoryIds, [written.id]);
    assert.equal(required(log[0]).agent, "owner");
    assert.equal(required(log[0]).outcome, "more: created");
  });

  await t.test("the same lean on the same subject from another brief reinforces that memory instead of adding one", async () => {
    const later = await publish("Evening digest");
    const again = reactToBrief.output.parse(
      (await call("POST", `/v1/mirror/briefs/${later.id}/react`, { reaction: "more", itemKey: "rates" }, "session")).body,
    );
    assert.equal(required(again.memory).id, memoryId);
    assert.equal(required(again.memory).reinforcements, 1);
    const less = reactToBrief.output.parse(
      (await call("POST", `/v1/mirror/briefs/${later.id}/react`, { reaction: "less", itemKey: "rates" }, "session")).body,
    );
    assert.notEqual(required(less.memory).id, memoryId, "the opposite lean is its own memory");
    assert.match(required(less.memory).body, /^Less of: Story rates \(rates\)/);
    const interests = listMemories.output.parse((await call("GET", "/v1/mirror/memories?namespaces=self&type=interest")).body).memories;
    assert.equal(interests.length, 2);
  });

  await t.test("saved and skipped are recorded without writing memory; unknown items and briefs are refused", async () => {
    for (const reaction of ["saved", "skipped"]) {
      const result = reactToBrief.output.parse((await call("POST", `/v1/mirror/briefs/${brief.id}/react`, { reaction }, "session")).body);
      assert.equal(result.memory, null, reaction);
      assert.equal(result.reaction.itemKey, null);
      assert.equal(result.reaction.memoryId, null);
    }
    const interests = listMemories.output.parse((await call("GET", "/v1/mirror/memories?namespaces=self&type=interest")).body).memories;
    assert.equal(interests.length, 2, "no memory from saved or skipped");
    assert.equal((await call("POST", `/v1/mirror/briefs/${brief.id}/react`, { reaction: "more", itemKey: "nope" }, "session")).status, 400);
    assert.equal((await call("POST", "/v1/mirror/briefs/no-such-brief/react", { reaction: "more" }, "session")).status, 404);
    assert.equal((await call("POST", `/v1/mirror/briefs/${brief.id}/react`, { reaction: "loved" }, "session")).status, 400);
    const stored = await mirrorRepo(w.db, "owner").reactions.forBrief(brief.id, 10);
    assert.deepEqual(
      stored.map((r) => r.reaction),
      ["skipped", "saved", "more"],
    );
  });

  await t.test("briefs and reactions keep the newest when pruned", async () => {
    const repo = mirrorRepo(w.db, "owner");
    const before = await repo.briefs.count();
    assert.ok(before >= 2);
    await repo.briefs.prune(1);
    assert.equal(await repo.briefs.count(), 1);
    assert.equal(required((await repo.briefs.list({ limit: 5, offset: 0 })).briefs[0]).title, "Evening digest");
    await repo.reactions.prune(1);
    assert.equal(await repo.reactions.count(), 1);
  });
});

test("usage: tokens and cost add up over a run's reports and roll up per department", async (t) => {
  const { call, startRun } = await office(t);
  const run = await startRun("gtm", "digest", { usage: { inputTokens: 1000, outputTokens: 200, model: "model-a" } });
  assert.equal(run.inputTokens, 1000);
  assert.equal(run.outputTokens, 200);
  assert.equal(run.costUsd, null);
  assert.equal(run.model, "model-a");
  const second = reportRun.output.parse(
    (
      await call("POST", "/v1/mirror/runs", {
        id: run.id,
        agent: "gtm",
        status: "done",
        usage: { inputTokens: 500, cacheReadTokens: 4000, cacheWriteTokens: 300, costUsd: 0.03, model: "model-b" },
      })
    ).body,
  ).run;
  assert.equal(second.cacheReadTokens, 4000);
  assert.equal(second.cacheWriteTokens, 300);
  assert.equal(second.inputTokens, 1500);
  assert.equal(second.outputTokens, 200);
  assert.equal(second.costUsd, 0.03);
  assert.equal(second.model, "model-b");
  const linkOnly = reportRun.output.parse(
    (await call("POST", "/v1/mirror/runs", { id: run.id, agent: "gtm", threadUrl: "https://example.com/t" })).body,
  ).run;
  assert.equal(linkOnly.inputTokens, 1500, "a report without usage keeps the totals");
  assert.equal(linkOnly.model, "model-b");
  const plain = await startRun("gtm", "other");
  assert.equal(plain.inputTokens, null);
  const listed = listRuns.output.parse((await call("GET", "/v1/mirror/runs?agent=gtm")).body).runs;
  assert.equal(required(listed.find((r) => r.id === run.id)).costUsd, 0.03);
  assert.equal((await call("POST", "/v1/mirror/runs", { id: run.id, agent: "gtm", usage: { inputTokens: -1 } })).status, 400);
  await startRun("routine", "morning", { usage: { outputTokens: 10, costUsd: 0.01 } });
  const health = metrics.output.parse((await call("GET", "/v1/mirror/metrics")).body);
  const gtm = required(health.usageByDepartment.last7Days.find((u) => u.agent === "gtm"));
  assert.deepEqual(gtm, {
    agent: "gtm",
    runs: 2,
    done: 1,
    failed: 0,
    withUsage: 1,
    inputTokens: 1500,
    outputTokens: 200,
    cacheReadTokens: 4000,
    cacheWriteTokens: 300,
    costUsd: 0.03,
  });
  const routine = required(health.usageByDepartment.last30Days.find((u) => u.agent === "routine"));
  assert.equal(routine.runs, 1);
  assert.equal(routine.withUsage, 0, "a run that reported only output tokens and cost isn't counted as having input tokens");
  assert.equal(routine.outputTokens, 10);
  assert.equal(routine.costUsd, 0.01);
  // Reports racing each other never lose one another's usage: each lands whole, adding to the totals as they are, or
  // (only under heavy contention) gets a conflict and changes nothing, so sending it again is safe.
  const raced = await startRun("gtm", "raced");
  const reports = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      call("POST", "/v1/mirror/runs", { id: raced.id, agent: "gtm", summary: `report ${i}`, usage: { inputTokens: 7, costUsd: 0.5 } }),
    ),
  );
  const landed = reports.filter((r) => r.status === 200 || r.status === 201).length;
  assert.ok(reports.every((r) => r.status === 200 || r.status === 201 || r.status === 409));
  assert.ok(landed >= 1);
  const settled = required(
    listRuns.output.parse((await call("GET", "/v1/mirror/runs?agent=gtm")).body).runs.find((r) => r.id === raced.id),
  );
  assert.equal(settled.inputTokens, 7 * landed);
  assert.equal(settled.costUsd, 0.5 * landed);
  assert.match(settled.summary, /^report \d$/);
});

test("the due list follows each routine's finished runs, and a trigger reads how to act on it", async (t) => {
  const { call, startRun } = await office(t);
  const due = async (query = "") => listDue.output.parse((await call("GET", `/v1/mirror/due${query}`)).body);
  const first = await due();
  assert.deepEqual(first.due, ["routine/morning"], "never run: due");
  assert.equal(first.routines.length, 1, "gtm has no routines with a cadence");
  assert.match(first.instructions, /file its run first/);
  assert.equal(required(first.routines[0]).inFlight, false);
  const running = await startRun("routine", "morning");
  const open = await due();
  assert.equal(required(open.routines[0]).inFlight, true);
  assert.equal(required(open.routines[0]).due, true);
  assert.equal(required(open.routines[0]).lastStatus, "running");
  await call("POST", "/v1/mirror/runs", { id: running.id, agent: "routine", status: "failed", summary: "no network" });
  const failed = await due();
  assert.equal(required(failed.routines[0]).due, true, "a failed run leaves it due");
  assert.equal(required(failed.routines[0]).inFlight, false);
  const finished = await startRun("routine", "morning");
  await call("POST", "/v1/mirror/runs", { id: finished.id, agent: "routine", status: "done", summary: "published" });
  const done = await due();
  assert.deepEqual(done.due, []);
  assert.equal(required(done.routines[0]).lastDoneAt, required(done.routines[0]).lastRunAt);
  assert.equal((await due("?as=gtm")).routines.length, 0);
  assert.equal((await due("?as=routine")).routines.length, 1);
  await startRun("routine", "weekly-review");
  assert.deepEqual((await due()).due, [], "another job's run doesn't change the morning routine");
});

test("routine changes by conversation wait in the inbox, and the owner's approval applies them", async (t) => {
  const { call } = await office(t);
  const routines = [
    { name: "morning", cadenceHours: 24, prompt: "The morning digest." },
    { name: "night-reading", cadenceHours: 24, prompt: "Three things to read tonight." },
  ];
  for (const auth of ["kit", "connector"] as const) {
    const saved = saveAgent.output.parse((await call("PUT", "/v1/mirror/agents/routine", { routines, reason: "asked for" }, auth)).body);
    assert.equal(saved.agent, null, auth);
    assert.equal(required(saved.proposal).kind, "agent");
  }
  const pending = listInbox.output.parse((await call("GET", "/v1/mirror/inbox?status=pending")).body).items;
  assert.equal(pending.length, 1, "the same change twice is one proposal");
  assert.equal((await due()).routines.length, 1, "nothing changes until the owner approves");
  const decided = await call("POST", `/v1/mirror/inbox/${required(pending[0]).id}/decision`, { decision: "approve" }, "session");
  assert.equal(decided.status, 200, JSON.stringify(decided.body));
  decideInbox.output.parse(decided.body);
  const after = (await due()).routines.map((r) => r.routine).sort();
  assert.deepEqual(after, ["morning", "night-reading"]);
  assert.equal(
    (await call("PUT", "/v1/mirror/agents/routine", { routines: [] }, "kit")).status,
    200,
    "removing routines is proposed the same way",
  );

  async function due() {
    return listDue.output.parse((await call("GET", "/v1/mirror/due")).body);
  }
});

test("a department's model and effort are proposed, wait for the owner, and reach the persona the kit installs", async (t) => {
  const { call } = await office(t);
  const saved = saveAgent.output.parse(
    (await call("PUT", "/v1/mirror/agents/routine", { model: "sonnet", effort: "low", reason: "evals held quality" }, "kit")).body,
  );
  assert.equal(saved.agent, null, "an assistant only proposes");
  const pending = listInbox.output.parse((await call("GET", "/v1/mirror/inbox?status=pending")).body).items;
  assert.equal(pending.length, 1);
  const before = getPersona.output.parse((await call("GET", "/v1/mirror/persona")).body);
  assert.equal(required(before.agents.find((a) => a.name === "routine")).model, "", "nothing changes until the owner approves");
  const decided = await call("POST", `/v1/mirror/inbox/${required(pending[0]).id}/decision`, { decision: "approve" }, "session");
  assert.equal(decided.status, 200, JSON.stringify(decided.body));
  const after = getPersona.output.parse((await call("GET", "/v1/mirror/persona")).body);
  const routine = required(after.agents.find((a) => a.name === "routine"));
  assert.equal(routine.model, "sonnet");
  assert.equal(routine.effort, "low");
  assert.notEqual(after.version, before.version, "the kit sees a new version and rewrites its files");
  assert.match(after.markdown, /- routine: .*model sonnet, low effort/);
  for (const bad of [{ effort: "extreme" }, { model: "sonnet; rm -rf" }])
    assert.equal((await call("PUT", "/v1/mirror/agents/routine", bad, "kit")).status, 400, JSON.stringify(bad));
  const cleared = await call("PUT", "/v1/mirror/agents/routine", { model: "", effort: "" }, "kit");
  assert.equal(cleared.status, 200, "an empty value inherits the session's again");
});

test("the brief tools reach the kit over MCP; reacting is never a tool", async (t) => {
  const { w, kit } = await office(t);
  const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
    fetch: (url, init) =>
      fetchFromWorker(w)(url, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${kit}` } }),
  });
  const client = new Client({ name: "briefs-test", version: "1.0.0" });
  await client.connect(transport);
  const tools = (await client.listTools()).tools.map((tool) => tool.name);
  for (const name of ["publish_brief", "list_briefs", "list_due"]) assert.ok(tools.includes(name), name);
  assert.ok(!tools.includes("react_to_brief"));
  const result = await client.callTool({ name: "list_due", arguments: {} });
  assert.notEqual(result.isError, true);
  await client.close();
});
