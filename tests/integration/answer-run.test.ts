// answer_run: the owner's assistant sending the owner's own answer to a run, where the owner turned it on
// (AGENT_DECISIONS). Off by default, it is neither listed nor callable; on, it answers through the same path as the
// approval page, refuses a run that changed since it was read or isn't waiting, takes no `as` (no department answers
// through it, its own run included), closes the run only when asked, and logs each answer as the agent's on the
// owner's instruction. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { addDepartments, base, fetchFromWorker, startWorker, type TestWorker } from "../support/worker-harness.ts";
import { AGENT_DECIDED, answerRunForOwner, reportRun } from "../../worker/src/services/mirror.ts";
import { listMemoryLog } from "../../worker/src/services/memory-log.ts";

async function connect(w: TestWorker, token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
    fetch: (url, init) =>
      fetchFromWorker(w)(url, {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${token}` },
      }),
  });
  const client = new Client({ name: "answer-run-test", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

const Text = z.object({ content: z.array(z.object({ type: z.literal("text"), text: z.string() })) });
const textOf = (result: unknown) => Text.parse(result).content[0]?.text ?? "";

async function kit(w: TestWorker) {
  const token = (await w.kitToken()).accessToken;
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await w.request(path, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  return { token, call };
}

const waitingRun = async (call: Awaited<ReturnType<typeof kit>>["call"], question: string) => {
  const result = await call("POST", "/v1/mirror/runs", {
    agent: "research",
    status: "needs_decision",
    job: "sources",
    summary: "Synthetic.",
    needsDecision: question,
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return reportRun.output.parse(result.body).run;
};

test("off by default: answer_run is neither listed nor callable, and the run waits for the owner", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const { token, call } = await kit(w);
  await addDepartments(w.db, "research");
  const run = await waitingRun(call, "Option A or B?");
  const client = await connect(w, token);
  assert.ok(!(await client.listTools()).tools.some((tool) => tool.name === "answer_run"));
  await assert.rejects(
    client.callTool({ name: "answer_run", arguments: { id: run.id, answer: "B.", note: "Owner: go with B." } }),
    /answer_run not found/,
  );
  await client.close();
  const rest = await call("POST", `/v1/mirror/runs/${run.id}/decision`, { decision: "B.", expectedUpdatedAt: run.updatedAt });
  assert.notEqual(rest.status, 200, "a kit token can't answer over REST either");
});

test("on: answer_run answers through the approval path, refuses stale or settled runs and any `as`, and logs the agent", async (t) => {
  const w = await startWorker({ AGENT_DECISIONS: "on" });
  t.after(() => w.dispose());
  const { token, call } = await kit(w);
  await addDepartments(w.db, "research");
  const client = await connect(w, token);
  const tool = (await client.listTools()).tools.find((x) => x.name === "answer_run");
  assert.ok(tool, "answer_run is listed once the owner turned it on");
  assert.match(tool.description ?? "", /explicit instruction/);
  assert.match(tool.description ?? "", /Departments, routines and subagents never call it, not even a department answering its own run/);

  await t.test("answers a waiting run and logs it as the agent's, with the owner's words", async () => {
    const run = await waitingRun(call, "Option A or B?");
    const note = "Owner: tell research to go with B.";
    const result = await client.callTool({
      name: "answer_run",
      arguments: { id: run.id, answer: "Go with B.", note, expectedUpdatedAt: run.updatedAt },
    });
    assert.notEqual(result.isError, true, textOf(result));
    const answered = answerRunForOwner.output.parse(JSON.parse(textOf(result))).run;
    assert.equal(answered.decision, "Go with B.");
    assert.equal(answered.status, "needs_decision", "the department closes its run once it has acted on the answer");
    const log = listMemoryLog.output.parse((await call("GET", `/v1/mirror/memory-log?runId=${run.id}&limit=50`)).body).entries;
    const entry = log.find((e) => e.op === "answer");
    assert.ok(entry, JSON.stringify(log));
    assert.equal(entry.agent, AGENT_DECIDED);
    assert.equal(entry.runId, run.id);
    assert.match(entry.reason, /on the owner's instruction: Owner: tell research to go with B\./);
  });

  await t.test("a run that changed since it was read, or isn't waiting, is refused", async () => {
    const run = await waitingRun(call, "Merge now?");
    const stale = await client.callTool({
      name: "answer_run",
      arguments: { id: run.id, answer: "Yes.", note: "Owner: yes.", expectedUpdatedAt: "2000-01-01T00:00:00.000Z" },
    });
    assert.equal(stale.isError, true);
    assert.match(textOf(stale), /changed after you read it/);
    const done = reportRun.output.parse(
      (await call("POST", "/v1/mirror/runs", { agent: "research", status: "done", job: "sources", summary: "Nothing to decide." })).body,
    ).run;
    const settled = await client.callTool({ name: "answer_run", arguments: { id: done.id, answer: "Yes.", note: "Owner: yes." } });
    assert.equal(settled.isError, true);
    assert.match(textOf(settled), /isn't waiting on a decision/);
    // Leftover question text on a finished or running run, or a run answered already, isn't waiting on the owner either.
    for (const status of ["done", "running"] as const) {
      const leftover = reportRun.output.parse(
        (
          await call("POST", "/v1/mirror/runs", {
            agent: "research",
            status,
            job: "sources",
            summary: "Moved on.",
            needsDecision: "Old question?",
          })
        ).body,
      ).run;
      const r = await client.callTool({ name: "answer_run", arguments: { id: leftover.id, answer: "Yes.", note: "Owner: yes." } });
      assert.equal(r.isError, true, status);
      assert.match(textOf(r), /isn't waiting on a decision/);
    }
    const once = await waitingRun(call, "Ship it?");
    const first = await client.callTool({ name: "answer_run", arguments: { id: once.id, answer: "Yes.", note: "Owner: yes." } });
    assert.notEqual(first.isError, true, textOf(first));
    const again = await client.callTool({ name: "answer_run", arguments: { id: once.id, answer: "No.", note: "Owner: no." } });
    assert.equal(again.isError, true);
    assert.match(textOf(again), /answered already/);
    const kept = reportRun.output.parse((await call("POST", "/v1/mirror/runs", { id: once.id, agent: "research" })).body).run;
    assert.equal(kept.decision, "Yes.");
  });

  await t.test("takes no `as`: no department answers through it, its own run included", async () => {
    const run = await waitingRun(call, "Which source?");
    const result = await client
      .callTool({ name: "answer_run", arguments: { id: run.id, answer: "The first.", note: "Owner: the first.", as: "research" } })
      .catch((error: unknown) => ({ isError: true, content: [{ type: "text", text: String(error) }] }));
    assert.equal(result.isError, true);
    const after = reportRun.output.parse((await call("POST", "/v1/mirror/runs", { id: run.id, agent: "research" })).body).run;
    assert.equal(after.decision, "");
  });

  await t.test("status closes the run only when given", async () => {
    const run = await waitingRun(call, "Drop it?");
    const result = await client.callTool({
      name: "answer_run",
      arguments: { id: run.id, answer: "Drop it.", note: "Owner: drop it and close it.", status: "done" },
    });
    assert.notEqual(result.isError, true, textOf(result));
    const closed = answerRunForOwner.output.parse(JSON.parse(textOf(result))).run;
    assert.equal(closed.status, "done");
    assert.ok(closed.finishedAt);
  });
  await client.close();
});
