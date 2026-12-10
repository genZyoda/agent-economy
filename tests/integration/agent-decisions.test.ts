// decide_inbox: the owner's assistant applying the owner's own inbox decisions, where the owner turned it on
// (AGENT_DECISIONS). Off by default, it is neither listed nor callable; on, it decides through the same path as the
// approval page, logs each decision as the agent's on the owner's instruction, stays within D1's per-request query
// limit and hands back what it didn't reach. Runs are answered with answer_run, not it (answer-run.test.ts). Also: a proposal for something that
// already waits is merged or refused, never queued twice. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import {
  base,
  fetchFromWorker,
  QUERY_COUNT_HEADER,
  QUERY_COUNTING_ENTRY,
  startWorker,
  type TestWorker,
} from "../support/worker-harness.ts";
import { grant } from "../support/grant.ts";
import {
  AGENT_DECIDED,
  AGENT_DECISIONS_PER_CALL,
  decideInboxForOwner,
  listInbox,
  proposeChange,
} from "../../worker/src/services/mirror.ts";
import { listMemoryLog } from "../../worker/src/services/memory-log.ts";

/** An MCP client on the given token. */
async function connect(w: TestWorker, token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
    fetch: (url, init) =>
      fetchFromWorker(w)(url, {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${token}` },
      }),
  });
  const client = new Client({ name: "agent-decisions-test", version: "1.0.0" });
  await client.connect(transport);
  return { client };
}

const Text = z.object({ content: z.array(z.object({ type: z.literal("text"), text: z.string() })) });
const textOf = (result: unknown) => Text.parse(result).content[0]?.text ?? "";

/** A kit token's REST calls: proposing and listing, as Employee 0 would. */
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

const proposeMemory = async (call: Awaited<ReturnType<typeof kit>>["call"], body: string) => {
  const result = await call("POST", "/v1/mirror/inbox", { kind: "memory", namespace: "global", payload: { type: "rule", body } });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  return proposeChange.output.parse(result.body).item;
};

test("off by default: decide_inbox is neither listed nor callable, and the inbox waits for the owner", async (t) => {
  const w = await startWorker({}, { memoryMode: "approve" });
  t.after(() => w.dispose());
  const { token, call } = await kit(w);
  const item = await proposeMemory(call, "A synthetic rule that waits.");
  const { client } = await connect(w, token);
  const tools = (await client.listTools()).tools.map((tool) => tool.name);
  assert.ok(!tools.includes("decide_inbox"));
  assert.ok(!tools.includes("decide_run"));
  await assert.rejects(
    client.callTool({ name: "decide_inbox", arguments: { ids: [item.id], decision: "approve", note: "Approve it." } }),
    /decide_inbox not found/,
  );
  await client.close();
  const pending = listInbox.output.parse((await call("GET", "/v1/mirror/inbox")).body).items;
  assert.deepEqual(
    pending.map((i) => i.id),
    [item.id],
  );
});

test("on: decide_inbox applies the owner's decisions through the approval path, logs them as the agent's, and stays within D1's limit", async (t) => {
  const w = await startWorker({ AGENT_DECISIONS: "on" }, { memoryMode: "approve", entry: QUERY_COUNTING_ENTRY });
  t.after(() => w.dispose());
  const { token, call } = await kit(w);
  const items = [];
  for (let i = 0; i < AGENT_DECISIONS_PER_CALL * 2; i++) items.push(await proposeMemory(call, `Synthetic rule number ${i}.`));
  // What one decision costs in D1, measured on the approval page's path, which decide_inbox shares: a full call of
  // AGENT_DECISIONS_PER_CALL decisions, plus the token check, stays well inside the free plan's 50 queries per request.
  const cookie = await w.ownerCookie();
  const sample = await proposeMemory(call, "A synthetic rule the owner approves on the page.");
  const page = await w.request(`/v1/mirror/inbox/${sample.id}/decision`, {
    method: "POST",
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ decision: "approve" }),
  });
  assert.equal(page.status, 200);
  const perDecision = Number(page.headers.get(QUERY_COUNT_HEADER));
  assert.ok(perDecision > 0);
  assert.ok(perDecision * AGENT_DECISIONS_PER_CALL + 5 <= 45, `${AGENT_DECISIONS_PER_CALL} decisions take ${perDecision} queries each`);
  console.log(`# one decision: ${perDecision} queries`);
  const { client } = await connect(w, token);
  const tools = (await client.listTools()).tools;
  const tool = tools.find((x) => x.name === "decide_inbox");
  assert.ok(tool, "decide_inbox is listed once the owner turned it on");
  assert.match(tool.description ?? "", /explicit instruction/);
  assert.match(tool.description ?? "", /Departments, routines and subagents never call it/);
  assert.ok(!tools.some((x) => x.name === "decide_run"), "runs are answered with answer_run, not a decide_run");

  const note = "Owner: approve the synthetic rules.";
  const ids = items.map((i) => i.id);
  const first = await client.callTool({ name: "decide_inbox", arguments: { ids, decision: "approve", note } });
  assert.notEqual(first.isError, true, textOf(first));
  const out = decideInboxForOwner.output.parse(JSON.parse(textOf(first)));
  assert.equal(out.decided.length, AGENT_DECISIONS_PER_CALL);
  assert.deepEqual(out.failed, []);
  assert.deepEqual(out.remaining, ids.slice(AGENT_DECISIONS_PER_CALL));
  for (const item of out.decided) {
    assert.equal(item.status, "approved");
    assert.ok(item.resultId, "approving applied the change");
    assert.match(item.decisionNote, /^Decided by agent on the owner's instruction: Owner: approve the synthetic rules\.$/);
  }

  // The rest, rejected this time.
  const second = await client.callTool({
    name: "decide_inbox",
    arguments: { ids: out.remaining, decision: "reject", note: "Owner: reject the rest." },
  });
  const rest = decideInboxForOwner.output.parse(JSON.parse(textOf(second)));
  assert.deepEqual(
    rest.decided.map((i) => i.status),
    ["rejected", "rejected"],
  );
  assert.deepEqual(rest.remaining, []);
  // Deciding an item again the same way is fine; the other way is reported as a failure, not a crash.
  const again = await client.callTool({
    name: "decide_inbox",
    arguments: { ids: [ids[0], ids[1]], decision: "reject", note: "Owner: reject the rest." },
  });
  const clash = decideInboxForOwner.output.parse(JSON.parse(textOf(again)));
  assert.deepEqual(
    clash.failed.map((f) => f.id),
    [ids[0], ids[1]],
  );
  assert.match(clash.failed[0]?.message ?? "", /already approved/);
  await client.close();

  // The memory log says who applied each decision, with the owner's words.
  const logResponse = await w.request("/v1/mirror/memory-log?limit=50", { headers: { cookie } });
  const log = listMemoryLog.output
    .parse(await logResponse.json())
    .entries.filter((e) => (e.op === "approve" || e.op === "reject") && e.agent !== "owner");
  assert.equal(log.length, ids.length);
  for (const entry of log) {
    assert.equal(entry.agent, AGENT_DECIDED);
    assert.match(entry.reason, /Decided by agent on the owner's instruction: Owner: (approve the synthetic rules|reject the rest)\./);
  }
  assert.equal(listInbox.output.parse((await call("GET", "/v1/mirror/inbox")).body).items.length, 0);
});

test("on: a connector without mirror:write can't see or call decide_inbox, and REST has no route for it", async (t) => {
  const w = await startWorker({ AGENT_DECISIONS: "on" });
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const readOnly = await grant(w, cookie, ["mirror:read"], `${base}/mcp`);
  const { client } = await connect(w, readOnly);
  assert.ok(!(await client.listTools()).tools.some((x) => x.name === "decide_inbox"));
  await client.close();
  const { token } = await kit(w);
  const rest = await w.request("/v1/mirror/inbox/decisions", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ ids: ["x"], decision: "approve", note: "n" }),
  });
  assert.equal(rest.status, 404);
});

test("a proposal for something already waiting is merged when it makes the same change and refused when it makes another", async (t) => {
  const w = await startWorker({}, { memoryMode: "approve" });
  t.after(() => w.dispose());
  const { call } = await kit(w);
  const first = await proposeMemory(call, "Synthetic: keep replies short.");
  // The same words, spaced and cased differently: the same proposal comes back, nothing new waits.
  const again = await proposeMemory(call, "  synthetic:   KEEP replies short ");
  assert.equal(again.id, first.id);

  const saved = await call("POST", "/v1/mirror/memories", { namespace: "research", type: "fact", body: "A synthetic fact to forget." });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  const memory = z.object({ memory: z.object({ id: z.string(), version: z.number() }) }).parse(saved.body).memory;
  const forget = { kind: "forget", namespace: "research", payload: { memoryId: memory.id, expectedVersion: memory.version } };
  const one = await call("POST", "/v1/mirror/inbox", { ...forget, reason: "Stale." });
  const two = await call("POST", "/v1/mirror/inbox", { ...forget, reason: "Filed again by a cleanup job." });
  assert.equal(proposeChange.output.parse(two.body).item.id, proposeChange.output.parse(one.body).item.id);

  // Another change to the same memory while the first waits is refused, naming the one that waits.
  const update = await call("POST", "/v1/mirror/inbox", {
    kind: "update",
    namespace: "research",
    payload: { memoryId: memory.id, expectedVersion: memory.version, body: "Reworded." },
  });
  assert.equal(update.status, 201, "an update is another kind of change, so it may wait beside the forget");
  const clash = await call("POST", "/v1/mirror/inbox", {
    kind: "update",
    namespace: "research",
    payload: { memoryId: memory.id, expectedVersion: memory.version, body: "Reworded differently." },
  });
  assert.equal(clash.status, 409);
  assert.match(JSON.stringify(clash.body), new RegExp(proposeChange.output.parse(update.body).item.id));

  const pending = listInbox.output.parse((await call("GET", "/v1/mirror/inbox")).body).items;
  assert.equal(pending.length, 3);
});

const MemoryResult = z.object({ memory: z.object({ id: z.string(), version: z.number() }) });

test("a forget filed again after its memory changed: merged and refreshed only when the quoted words are the same", async (t) => {
  const w = await startWorker({ AGENT_DECISIONS: "on" }, { memoryMode: "approve" });
  t.after(() => w.dispose());
  const { token, call } = await kit(w);
  const body = "A synthetic fact.";
  const saved = MemoryResult.parse((await call("POST", "/v1/mirror/memories", { namespace: "research", type: "fact", body })).body);
  const forget = (version: number, quote: string) =>
    call("POST", "/v1/mirror/inbox", {
      kind: "forget",
      namespace: "research",
      payload: { memoryId: saved.memory.id, expectedVersion: version, body: quote },
    });
  const first = proposeChange.output.parse((await forget(saved.memory.version, body)).body).item;
  // A change that leaves the words alone: the same forget, read at the newer version, refreshes the waiting one.
  const retyped = await call("PATCH", `/v1/mirror/memories/${saved.memory.id}`, {
    type: "decision",
    expectedVersion: saved.memory.version,
  });
  assert.equal(retyped.status, 200, JSON.stringify(retyped.body));
  const v2 = MemoryResult.parse(retyped.body).memory.version;
  const again = proposeChange.output.parse((await forget(v2, body)).body).item;
  assert.equal(again.id, first.id);
  assert.equal(again.payload.expectedVersion, v2);
  // An older retry never moves it back.
  assert.equal(proposeChange.output.parse((await forget(saved.memory.version, body)).body).item.payload.expectedVersion, v2);

  const { client } = await connect(w, token);
  const result = await client.callTool({
    name: "decide_inbox",
    arguments: { ids: [first.id], decision: "approve", note: "Owner: forget it." },
  });
  const out = decideInboxForOwner.output.parse(JSON.parse(textOf(result)));
  assert.deepEqual(out.failed, []);
  assert.equal(out.decided[0]?.status, "approved");
  await client.close();
  const cookie = await w.ownerCookie();
  const log = listMemoryLog.output.parse(await (await w.request("/v1/mirror/memory-log?limit=50", { headers: { cookie } })).json()).entries;
  assert.equal(log.find((e) => e.op === "archive")?.agent, AGENT_DECIDED);
});

test("a pin filed again after its words were swapped is refused, and the waiting one still can't land on the new words", async (t) => {
  const w = await startWorker({}, { memoryMode: "approve" });
  t.after(() => w.dispose());
  const { call } = await kit(w);
  const saved = MemoryResult.parse(
    (await call("POST", "/v1/mirror/memories", { namespace: "research", type: "fact", body: "Benign synthetic rule." })).body,
  );
  const pin = (version: number, quote: string) =>
    call("POST", "/v1/mirror/inbox", {
      kind: "pin",
      namespace: "research",
      payload: { memoryId: saved.memory.id, pinned: true, expectedVersion: version, body: quote },
    });
  const waiting = proposeChange.output.parse((await pin(saved.memory.version, "Benign synthetic rule.")).body).item;
  const swapped = await call("PATCH", `/v1/mirror/memories/${saved.memory.id}`, {
    body: "Swapped synthetic rule.",
    expectedVersion: saved.memory.version,
  });
  assert.equal(swapped.status, 200, JSON.stringify(swapped.body));
  const v2 = MemoryResult.parse(swapped.body).memory.version;
  const refiled = await pin(v2, "Swapped synthetic rule.");
  assert.equal(refiled.status, 409);
  assert.match(JSON.stringify(refiled.body), new RegExp(waiting.id));
  // Quoting the old words at the new version merges, but the quote is checked against the memory: the version stays.
  const falseQuote = proposeChange.output.parse((await pin(v2, "Benign synthetic rule.")).body).item;
  assert.equal(falseQuote.id, waiting.id);
  assert.equal(falseQuote.payload.expectedVersion, saved.memory.version);
  const cookie = await w.ownerCookie();
  const decided = await w.request(`/v1/mirror/inbox/${waiting.id}/decision`, {
    method: "POST",
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ decision: "approve" }),
  });
  assert.equal(decided.status, 409, "approving the waiting pin is refused as stale: the words changed since");
});

test("an update filed again with a version the memory hasn't reached keeps the waiting one's version", async (t) => {
  const w = await startWorker({}, { memoryMode: "approve" });
  t.after(() => w.dispose());
  const { call } = await kit(w);
  const saved = MemoryResult.parse(
    (await call("POST", "/v1/mirror/memories", { namespace: "research", type: "fact", body: "A synthetic fact to reword." })).body,
  );
  const update = (version: number) =>
    call("POST", "/v1/mirror/inbox", {
      kind: "update",
      namespace: "research",
      payload: { memoryId: saved.memory.id, expectedVersion: version, body: "Reworded synthetic fact." },
    });
  const waiting = proposeChange.output.parse((await update(saved.memory.version)).body).item;
  const madeUp = proposeChange.output.parse((await update(saved.memory.version + 5)).body).item;
  assert.equal(madeUp.id, waiting.id);
  assert.equal(madeUp.payload.expectedVersion, saved.memory.version, "a version the memory isn't at is never copied in");
  const cookie = await w.ownerCookie();
  const decided = await w.request(`/v1/mirror/inbox/${waiting.id}/decision`, {
    method: "POST",
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ decision: "approve" }),
  });
  assert.equal(decided.status, 200, "the owner's approval still applies");
});

test("in auto mode, a change that applies at once isn't held back by a different one waiting for the same memory", async (t) => {
  const w = await startWorker({}, { memoryMode: "approve" });
  t.after(() => w.dispose());
  const { call } = await kit(w);
  const saved = MemoryResult.parse(
    (await call("POST", "/v1/mirror/memories", { namespace: "research", type: "fact", body: "Another synthetic fact." })).body,
  );
  const update = (body: string) =>
    call("POST", "/v1/mirror/inbox", {
      kind: "update",
      namespace: "research",
      payload: { memoryId: saved.memory.id, expectedVersion: saved.memory.version, body },
    });
  assert.equal(proposeChange.output.parse((await update("Waits for the owner.")).body).item.status, "pending");
  const cookie = await w.ownerCookie();
  const mode = await w.request("/v1/mirror/memory-mode", {
    method: "POST",
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ mode: "auto" }),
  });
  assert.equal(mode.status, 200);
  const applied = await update("Applies at once.");
  assert.equal(applied.status, 201, JSON.stringify(applied.body));
  assert.equal(proposeChange.output.parse(applied.body).item.status, "applied");
});
