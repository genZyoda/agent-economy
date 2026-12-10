// get_item_context in the real Worker: one read gathers an inbox proposal, a run or an exchange with the run around it,
// and a pull request link finds the runs that name it. It writes nothing. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { addDepartments, base, fetchFromWorker, startWorker } from "../support/worker-harness.ts";
import type { Json } from "../../worker/src/repositories/idempotency.ts";
import { getItemContext } from "../../worker/src/services/item-context.ts";
import { listMemoryLog } from "../../worker/src/services/memory-log.ts";
import { proposeChange, remember, reportRun } from "../../worker/src/services/mirror.ts";
import { answerDepartment, askDepartment } from "../../worker/src/services/departments.ts";

test("get_item_context: an item with its run, proposals, exchanges, activity and pull requests", async (t) => {
  const w = await startWorker({}, { memoryMode: "approve" });
  t.after(() => w.dispose());
  const kit = (await w.kitToken()).accessToken;
  await addDepartments(w.db, "research");
  const call = async (method: string, path: string, body?: Json) => {
    const response = await w.request(path, {
      method,
      headers: { authorization: `Bearer ${kit}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  const context = async (kind: string, id: string) => {
    const response = await call("GET", `/v1/mirror/item-context?kind=${kind}&id=${encodeURIComponent(id)}`);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return getItemContext.output.parse(response.body);
  };

  const run = reportRun.output.parse(
    (
      await call("POST", "/v1/mirror/runs", {
        agent: "research",
        status: "needs_decision",
        job: "sources",
        summary: "Opened https://github.com/acme/app/pull/12 for the source list.",
        needsDecision: "Merge it, or wait for https://github.com/acme/app/pull/13?",
        threadUrl: "https://example.com/threads/1",
      })
    ).body,
  ).run;
  const memory = remember.output.parse(
    (await call("POST", "/v1/mirror/memories", { namespace: "research", type: "fact", body: "Primary sources first.", as: "research" }))
      .body,
  );
  const memoryId = memory.memory?.id ?? "";
  const update = proposeChange.output.parse(
    (
      await call("POST", "/v1/mirror/inbox", {
        kind: "update",
        namespace: "research",
        payload: { memoryId, expectedVersion: 1, body: "Primary sources first, then reviews." },
        reason: "Seen in https://github.com/acme/app/pull/12",
        as: "research",
        runId: run.id,
      })
    ).body,
  ).item;
  const other = proposeChange.output.parse(
    (
      await call("POST", "/v1/mirror/inbox", {
        kind: "recommendation",
        namespace: "research",
        payload: { text: "Read the changelog weekly." },
        as: "research",
        runId: run.id,
      })
    ).body,
  ).item;
  const asked = askDepartment.output.parse(
    (await call("POST", "/v1/mirror/exchanges", { to: "research", question: "Which sources?" })).body,
  );
  const exchange = answerDepartment.output.parse(
    (
      await call("POST", `/v1/mirror/exchanges/${asked.exchange.id}/answer`, {
        answer: "Primary ones.",
        as: "research",
        runId: run.id,
      })
    ).body,
  ).exchange;
  const logBefore = listMemoryLog.output.parse((await call("GET", "/v1/mirror/memory-log?limit=200")).body).entries.length;

  await t.test("an inbox proposal comes with what approving changes and the run around it", async () => {
    const c = await context("inbox", update.id);
    assert.equal(c.item?.id, update.id);
    assert.deepEqual(c.change, {
      memoryId,
      before: "Primary sources first.",
      after: "Primary sources first, then reviews.",
      removes: false,
      hidden: false,
      stale: false,
    });
    assert.equal(c.run?.id, run.id);
    assert.equal(c.threadUrl, "https://example.com/threads/1");
    assert.deepEqual(
      c.proposals.map((p) => p.id),
      [other.id],
    );
    assert.deepEqual(
      c.exchanges.map((x) => x.id),
      [exchange.id],
    );
    assert.deepEqual(c.pullRequests, ["https://github.com/acme/app/pull/12", "https://github.com/acme/app/pull/13"]);
    assert.ok(c.activity.length > 0, "the run's memory activity comes along");
  });

  await t.test("a run lists its own proposals and exchanges", async () => {
    const c = await context("run", run.id);
    assert.equal(c.run?.needsDecision, "Merge it, or wait for https://github.com/acme/app/pull/13?");
    assert.deepEqual(new Set(c.proposals.map((p) => p.id)), new Set([update.id, other.id]));
    assert.equal(c.item, null);
  });

  await t.test("an exchange comes with its run", async () => {
    const c = await context("exchange", exchange.id);
    assert.equal(c.exchange?.question, "Which sources?");
    assert.equal(c.run?.id, run.id);
    assert.deepEqual(c.exchanges, []);
  });

  await t.test("a pull request link finds exactly the runs that name it", async () => {
    const c = await context("pr", "https://github.com/acme/app/pull/12/files");
    assert.equal(c.id, "https://github.com/acme/app/pull/12");
    assert.deepEqual(
      c.runs.map((r) => r.id),
      [run.id],
    );
    assert.equal(c.pullRequests[0], "https://github.com/acme/app/pull/12");
    const caseless = await context("pr", "https://github.com/ACME/App/pull/12");
    assert.deepEqual(
      caseless.runs.map((r) => r.id),
      [run.id],
      "owner and repository compare ignoring case",
    );
    const none = await context("pr", "https://github.com/acme/app/pull/1");
    assert.deepEqual(none.runs, [], "…/pull/1 is not …/pull/12");
  });

  await t.test("unknown items, bad ids and reading writes nothing", async () => {
    assert.equal((await call("GET", "/v1/mirror/item-context?kind=run&id=nope")).status, 404);
    assert.equal((await call("GET", "/v1/mirror/item-context?kind=pr&id=nope")).status, 400);
    assert.equal((await call("GET", "/v1/mirror/item-context?kind=inbox&id=a%20b")).status, 400);
    const logAfter = listMemoryLog.output.parse((await call("GET", "/v1/mirror/memory-log?limit=200")).body).entries.length;
    assert.equal(logAfter, logBefore);
  });

  await t.test("the MCP tool is listed as read-only and answers the same", async () => {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        fetch: (url, init) =>
          fetchFromWorker(w)(url, {
            ...init,
            headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${kit}` },
          }),
      }),
    );
    t.after(() => client.close());
    const { tools } = await client.listTools();
    const tool = tools.find((x) => x.name === "get_item_context");
    assert.equal(tool?.annotations?.readOnlyHint, true);
    const result = await client.callTool({ name: "get_item_context", arguments: { kind: "run", id: run.id } });
    assert.equal(getItemContext.output.parse(result.structuredContent).run?.id, run.id);
  });
});
