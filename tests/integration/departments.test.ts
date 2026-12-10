// Departments as lasting identities, in the real Worker: their mode, approval
// rule and routines (and the single cadence they had before), memory scoping
// by the declared `as`, the memory audit log, run threads, ask_department on
// the record, and the department page. Also the invariants around them:
// deciding stays the approval-page session's, pages escape agent text and
// accept no form posts from elsewhere, and D1's limits hold. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { eq } from "drizzle-orm";
import { base, fetchFromWorker, origin, QUERY_COUNT_HEADER, QUERY_COUNTING_ENTRY, schema, startWorker } from "../support/worker-harness.ts";
import { grant } from "../support/grant.ts";
import { errorBody, required } from "../support/json.ts";
import { loadedValue, morePage, moreText } from "../support/front-page.ts";
import type { Json } from "../../worker/src/repositories/idempotency.ts";
import { mirrorRepo } from "../../worker/src/repositories/mirror.ts";
import { stateOf, type MemoryChange } from "../../worker/src/models/memory-changes.ts";
import { MIRROR_LIMITS, type Memory } from "../../worker/src/models/mirror.ts";
import {
  decideInbox,
  forgetMemory,
  getPersona,
  listAgents,
  metrics,
  proposeChange,
  recall,
  remember,
  listRuns,
  reportRun,
  saveAgent,
  updateMemory,
} from "../../worker/src/services/mirror.ts";
import { answerDepartment, askDepartment, listExchanges } from "../../worker/src/services/departments.ts";
import { listMemoryLog, logMissed } from "../../worker/src/services/memory-log.ts";

/** A synthetic history entry for a memory inserted straight through the repository. */
const creationOf = (memory: Memory): MemoryChange => ({
  id: crypto.randomUUID(),
  at: memory.createdAt,
  memoryId: memory.id,
  before: null,
  after: stateOf(memory),
  via: "direct",
  source: "test",
  agent: "",
  runId: null,
  reason: "",
  undoneAt: null,
});

type Auth = "kit" | "session" | "connector";

/** A Worker with the owner signed in, a kit token, a connector with every scope, and departments research (standard), writing (strict). */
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
        : { authorization: `Bearer ${auth === "kit" ? kit : connector}`, "content-type": "application/json" };
    const response = await w.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  for (const [name, approval] of [
    ["research", "standard"],
    ["writing", "strict"],
  ] as const)
    saveAgent.output.parse(
      (
        await call(
          "PUT",
          `/v1/mirror/agents/${name}`,
          { description: `The ${name} department.`, prompt: `You are ${name}.`, approval },
          "session",
        )
      ).body,
    );
  const page = async (path: string) => (await w.request(path, { headers: { cookie } })).text();
  /** The front page as its JSON, for checks that some words are on it. */
  const front = (logOp?: string) => moreText(w, cookie, logOp);
  const log = async (query = "") => listMemoryLog.output.parse((await call("GET", `/v1/mirror/memory-log${query}`)).body).entries;
  return { w, cookie, kit, call, page, front, log };
}

test("memory scoping: departments write their own namespace, shared layers wait for the owner, others are refused", async (t) => {
  const { w, call, front, log } = await office(t);

  await t.test("Employee 0's writes to global and self become proposals; department and repo memory are direct", async () => {
    for (const namespace of ["global", "self"]) {
      const result = remember.output.parse(
        (await call("POST", "/v1/mirror/memories", { namespace, type: "fact", body: `A shared fact for ${namespace}.` })).body,
      );
      assert.equal(result.outcome, "proposed");
      assert.equal(result.memory, null);
      assert.equal(required(result.proposal).namespace, namespace);
      assert.equal(required(result.proposal).payload.pinned, false);
    }
    const direct = remember.output.parse(
      (await call("POST", "/v1/mirror/memories", { namespace: "research", type: "fact", body: "Employee 0 noted a source." })).body,
    );
    assert.equal(direct.outcome, "created");
    // "employee-0" is the same as leaving as out.
    const named = remember.output.parse(
      (await call("POST", "/v1/mirror/memories", { namespace: "repo:app", type: "fact", body: "A repo fact.", as: "employee-0" })).body,
    );
    assert.equal(named.outcome, "created");
    assert.equal(required(named.memory).agent, "employee-0");
  });

  await t.test("a department writes directly into its own namespace, and the row and log record who", async () => {
    const result = remember.output.parse(
      (
        await call("POST", "/v1/mirror/memories", {
          namespace: "research",
          type: "fact",
          body: "Primary sources beat summaries.",
          as: "research",
          sessionId: "session-r1",
        })
      ).body,
    );
    assert.equal(result.outcome, "created");
    assert.equal(required(result.memory).agent, "research");
    const [entry] = await log("?op=remember&agent=research");
    assert.deepEqual(
      { sessionId: entry?.sessionId, memoryIds: entry?.memoryIds, outcome: entry?.outcome },
      { sessionId: "session-r1", memoryIds: [required(result.memory).id], outcome: "created" },
    );
  });

  await t.test("a department's write to global waits in the inbox, marked with the department, and lands with it", async () => {
    const result = remember.output.parse(
      (
        await call("POST", "/v1/mirror/memories", {
          namespace: "global",
          type: "rule",
          body: "Cite where a claim came from.",
          as: "research",
        })
      ).body,
    );
    assert.equal(result.outcome, "proposed");
    const proposal = required(result.proposal);
    assert.equal(proposal.agent, "research");
    assert.match(await front(), /From the research department on /);
    // The department's token can't approve its own proposal.
    assert.equal((await call("POST", `/v1/mirror/inbox/${proposal.id}/decision`, { decision: "approve" })).status, 403);
    const decided = decideInbox.output.parse(
      (await call("POST", `/v1/mirror/inbox/${proposal.id}/decision`, { decision: "approve" }, "session")).body,
    ).item;
    const [row] = await w.db
      .select()
      .from(schema.mirrorMemories)
      .where(eq(schema.mirrorMemories.id, required(decided.resultId)));
    assert.equal(required(row).agent, "research");
    assert.equal(required(row).namespace, "global");
  });

  await t.test("writing into another department's namespace is refused, pointing to ask_department", async () => {
    const refused = await call("POST", "/v1/mirror/memories", { namespace: "writing", type: "fact", body: "Not mine.", as: "research" });
    assert.equal(refused.status, 403);
    assert.match(errorBody(refused.body).message, /ask_department/);
    const [entry] = await log("?op=reject&agent=research");
    assert.equal(entry?.outcome, "refused");
    assert.match(entry?.reason ?? "", /ask_department/);
    const proposed = await call("POST", "/v1/mirror/inbox", {
      kind: "memory",
      namespace: "writing",
      payload: { type: "fact", body: "Not mine either." },
      as: "research",
    });
    assert.equal(proposed.status, 403);
    // Unknown names aren't departments.
    assert.equal((await call("POST", "/v1/mirror/memories", { namespace: "research", type: "fact", body: "x", as: "nobody" })).status, 400);
  });

  await t.test("a strict department's every write waits for the owner, even in its own namespace", async () => {
    const result = remember.output.parse(
      (await call("POST", "/v1/mirror/memories", { namespace: "writing", type: "fact", body: "Drafts go out on Fridays.", as: "writing" }))
        .body,
    );
    assert.equal(result.outcome, "proposed");
    assert.match(required(result.proposal).reason, /strict/);
  });

  await t.test("edits and forgets follow the same scope", async () => {
    const own = required(
      remember.output.parse(
        (await call("POST", "/v1/mirror/memories", { namespace: "research", type: "fact", body: "Edit me.", as: "research" })).body,
      ).memory,
    );
    const edited = updateMemory.output.parse(
      (await call("PATCH", `/v1/mirror/memories/${own.id}`, { body: "Edited.", expectedVersion: own.version, as: "research" })).body,
    );
    assert.equal(edited.proposal, null);
    assert.equal(edited.memory.body, "Edited.");
    // Moving it into another department's memory is refused; into global, proposed.
    const move = { namespace: "writing", expectedVersion: edited.memory.version, as: "research" };
    assert.equal((await call("PATCH", `/v1/mirror/memories/${own.id}`, move)).status, 403);
    const toGlobal = updateMemory.output.parse(
      (await call("PATCH", `/v1/mirror/memories/${own.id}`, { ...move, namespace: "global" })).body,
    );
    assert.equal(required(toGlobal.proposal).kind, "update");

    const shared = required(
      remember.output.parse(
        (await call("POST", "/v1/mirror/memories", { namespace: "self", type: "fact", body: "Owner's fact." }, "session")).body,
      ).memory,
    );
    const forget = forgetMemory.output.parse(
      (await call("DELETE", `/v1/mirror/memories/${shared.id}?expectedVersion=${shared.version}`, undefined, "connector")).body,
    );
    assert.equal(required(forget.proposal).kind, "forget");
    const others = required(
      remember.output.parse(
        (await call("POST", "/v1/mirror/memories", { namespace: "writing", type: "fact", body: "Writing's fact." }, "session")).body,
      ).memory,
    );
    const refused = await call(
      "DELETE",
      `/v1/mirror/memories/${others.id}?expectedVersion=${others.version}&as=research`,
      undefined,
      "connector",
    );
    assert.equal(refused.status, 403);
    const mine = forgetMemory.output.parse(
      (await call("DELETE", `/v1/mirror/memories/${own.id}?expectedVersion=${edited.memory.version}&as=research`, undefined, "connector"))
        .body,
    );
    assert.equal(mine.proposal, null);
    assert.notEqual(mine.memory.deletedAt, null);
    assert.ok((await log("?op=archive")).some((e) => e.memoryIds.includes(own.id) && e.agent === "research"));
  });

  await t.test("a proposal about an existing memory is judged in the memory's real namespace, which it must name", async () => {
    const theirs = required(
      remember.output.parse(
        (await call("POST", "/v1/mirror/memories", { namespace: "writing", type: "fact", body: "Writing keeps this." }, "session")).body,
      ).memory,
    );
    const forget = { memoryId: theirs.id, expectedVersion: theirs.version };
    // Naming its own namespace instead of the memory's is refused, so the page can't be shown the wrong one.
    const disguised = await call("POST", "/v1/mirror/inbox", { kind: "forget", namespace: "research", payload: forget, as: "research" });
    assert.equal(disguised.status, 400);
    assert.match(errorBody(disguised.body).message, /in "writing", not "research"/);
    // Named honestly, it is another department's memory: refused.
    const honest = await call("POST", "/v1/mirror/inbox", { kind: "forget", namespace: "writing", payload: forget, as: "research" });
    assert.equal(honest.status, 403);
    assert.match(errorBody(honest.body).message, /ask_department/);
    // A pin works the same way; an update moving a memory is judged where it goes too.
    const pin = { memoryId: theirs.id, pinned: true, expectedVersion: theirs.version };
    assert.equal((await call("POST", "/v1/mirror/inbox", { kind: "pin", namespace: "global", payload: pin })).status, 400);
    const own = required(
      remember.output.parse(
        (await call("POST", "/v1/mirror/memories", { namespace: "research", type: "fact", body: "Research keeps this.", as: "research" }))
          .body,
      ).memory,
    );
    const move = { memoryId: own.id, expectedVersion: own.version, namespace: "writing" };
    assert.equal(
      (await call("POST", "/v1/mirror/inbox", { kind: "update", namespace: "research", payload: move, as: "research" })).status,
      403,
    );
    // The owner's proposal, and the page, carry the memory's real namespace.
    const item = proposeChange.output.parse(
      (await call("POST", "/v1/mirror/inbox", { kind: "pin", namespace: "writing", payload: pin }, "session")).body,
    ).item;
    assert.equal(item.namespace, "writing");
    assert.match(await front(), /Writing keeps this\./);
    // A memory that doesn't exist can't be proposed about.
    const missing = { memoryId: "no-such-memory", pinned: true, expectedVersion: 1 };
    assert.equal((await call("POST", "/v1/mirror/inbox", { kind: "pin", namespace: "research", payload: missing })).status, 404);
  });

  await t.test("as must name a real department on every propose_change kind and on recall", async () => {
    const agent = { kind: "agent", namespace: "research", payload: { name: "research", description: "Reads widely." } };
    const unknown = await call("POST", "/v1/mirror/inbox", { ...agent, as: "nobody" });
    assert.equal(unknown.status, 400);
    assert.match(errorBody(unknown.body).message, /no department named "nobody"/);
    const attributed = proposeChange.output.parse((await call("POST", "/v1/mirror/inbox", { ...agent, as: "research" })).body).item;
    assert.equal(attributed.agent, "research");
    const unattributed = proposeChange.output.parse(
      (
        await call("POST", "/v1/mirror/inbox", {
          kind: "agent",
          namespace: "writing",
          payload: { name: "writing", description: "Writes." },
          as: "employee-0",
        })
      ).body,
    ).item;
    assert.equal(unattributed.agent, "");

    const before = (await log("?op=recall")).length;
    const recalled = await call("GET", "/v1/mirror/context?namespaces=research&as=nobody");
    assert.equal(recalled.status, 400);
    assert.equal((await log("?op=recall")).length, before);
    recall.output.parse((await call("GET", "/v1/mirror/context?namespaces=research&as=research")).body);
    const [entry] = await log("?op=recall");
    assert.equal(entry?.agent, "research");
  });

  await t.test("every department reads the shared layers", async () => {
    const approved = required((await w.db.select().from(schema.mirrorMemories).where(eq(schema.mirrorMemories.namespace, "global")))[0]);
    const searched = recall.output.parse((await call("GET", "/v1/mirror/context?namespaces=global&q=claim came&as=writing")).body);
    assert.ok(searched.matches.some((m) => m.id === approved.id));
  });
});

test("departments: mode, approval and routines go through the inbox and render everywhere; old cadences migrate", async (t) => {
  const { w, call, front } = await office(t);

  await t.test("a department change from an assistant is a proposal the page shows in full", async () => {
    const proposed = saveAgent.output.parse(
      (
        await call("PUT", "/v1/mirror/agents/research", {
          mode: "inline",
          routines: [
            { name: "weekly-digest", cadenceHours: 168, prompt: "Summarise the <week>." },
            { name: "on-demand", cadenceHours: null, prompt: "" },
          ],
        })
      ).body,
    );
    assert.equal(proposed.agent, null);
    const item = required(proposed.proposal);
    const html = await front();
    assert.match(html, /\{"name":"Runs","value":"inline"\}/);
    assert.match(html, /weekly-digest: every 7 days/);
    assert.match(html, /Summarise the <week>\./);
    decideInbox.output.parse((await call("POST", `/v1/mirror/inbox/${item.id}/decision`, { decision: "approve" }, "session")).body);
    const research = required(
      listAgents.output.parse((await call("GET", "/v1/mirror/agents")).body).agents.find((a) => a.name === "research"),
    );
    assert.equal(research.mode, "inline");
    assert.equal(research.approval, "standard");
    assert.deepEqual(
      research.routines.map((r) => r.name),
      ["weekly-digest", "on-demand"],
    );
    const persona = getPersona.output.parse((await call("GET", "/v1/mirror/persona")).body);
    assert.match(
      persona.markdown,
      /- research: The research department\. \(inline, standard approval, memory namespace research, routines: weekly-digest/,
    );
    // Duplicate routine names and Employee 0's own name are refused.
    const dup = { name: "x", cadenceHours: 1, prompt: "" };
    assert.equal((await call("PUT", "/v1/mirror/agents/research", { routines: [dup, dup] })).status, 400);
    assert.equal((await call("PUT", "/v1/mirror/agents/employee-0", { description: "d", prompt: "p" })).status, 400);
  });

  await t.test("each routine has its own heartbeat, counted from runs that name it", async () => {
    let health = metrics.output.parse((await call("GET", "/v1/mirror/metrics")).body);
    assert.deepEqual(health.neverRun, ["research/weekly-digest"]);
    reportRun.output.parse((await call("POST", "/v1/mirror/runs", { agent: "research", status: "done", job: "something-else" })).body);
    health = metrics.output.parse((await call("GET", "/v1/mirror/metrics")).body);
    assert.deepEqual(health.neverRun, ["research/weekly-digest"]);
    reportRun.output.parse((await call("POST", "/v1/mirror/runs", { agent: "research", status: "done", job: "weekly-digest" })).body);
    health = metrics.output.parse((await call("GET", "/v1/mirror/metrics")).body);
    assert.deepEqual(health.neverRun, []);
    assert.deepEqual(
      health.heartbeat.map((h) => `${h.agent}/${h.routine}:${h.lastStatus}`),
      ["research/weekly-digest:done"],
    );
  });

  await t.test("a department saved with a single cadence reads it as a routine, and the next save stores it as one", async () => {
    await w.db.insert(schema.mirrorAgents).values({
      ownerId: "owner",
      name: "legacy",
      description: "Saved before routines.",
      prompt: "You are legacy.",
      namespace: "legacy",
      cadenceHours: 24,
      updatedAt: new Date().toISOString(),
    });
    const listed = required(listAgents.output.parse((await call("GET", "/v1/mirror/agents")).body).agents.find((a) => a.name === "legacy"));
    assert.deepEqual(listed.routines, [{ name: "scheduled", cadenceHours: 24, prompt: "" }]);
    assert.deepEqual(listed.mode, "spawned");
    saveAgent.output.parse((await call("PUT", "/v1/mirror/agents/legacy", { description: "Saved again." }, "session")).body);
    const [row] = await w.db.select().from(schema.mirrorAgents).where(eq(schema.mirrorAgents.name, "legacy"));
    assert.equal(required(row).cadenceHours, null);
    assert.deepEqual(required(row).routines, [{ name: "scheduled", cadenceHours: 24, prompt: "" }]);
  });

  await t.test("an agent proposal giving both routines and the older cadenceHours is refused", async () => {
    const both = await call("POST", "/v1/mirror/inbox", {
      kind: "agent",
      namespace: "research",
      payload: { name: "research", routines: [{ name: "daily", cadenceHours: 24, prompt: "" }], cadenceHours: 48 },
    });
    assert.equal(both.status, 400);
    assert.match(errorBody(both.body).message, /routines or the older cadenceHours, not both/);
    const nullCadence = await call("POST", "/v1/mirror/inbox", {
      kind: "agent",
      namespace: "research",
      payload: { name: "research", routines: [], cadenceHours: null },
    });
    assert.equal(nullCadence.status, 400);
  });

  await t.test("a department can't take a shared, Employee 0 or repository namespace or name, by proposal or by approval", async () => {
    for (const namespace of ["global", "self", "employee-0", "repo:app"]) {
      const refused = await call("POST", "/v1/mirror/inbox", {
        kind: "agent",
        namespace,
        payload: { name: "research", description: "Reads." },
      });
      assert.equal(refused.status, 400, namespace);
    }
    const named = await call("POST", "/v1/mirror/inbox", {
      kind: "agent",
      namespace: "global",
      payload: { name: "global", description: "Reads." },
    });
    assert.equal(named.status, 400);
  });

  await t.test("a department stored under a now-reserved name can still be retired", async () => {
    await w.db.insert(schema.mirrorAgents).values({
      ownerId: "owner",
      name: "self",
      description: "Saved before names were reserved.",
      prompt: "You are self.",
      namespace: "self",
      updatedAt: new Date().toISOString(),
    });
    const removed = await call("DELETE", "/v1/mirror/agents/self", undefined, "session");
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    const left = listAgents.output.parse((await call("GET", "/v1/mirror/agents")).body).agents;
    assert.equal(
      left.some((a) => a.name === "self"),
      false,
    );
  });

  await t.test("a proposal made before routines, carrying one cadence, sets the scheduled routine when approved", async () => {
    const legacy = proposeChange.output.parse(
      (await call("POST", "/v1/mirror/inbox", { kind: "agent", namespace: "legacy", payload: { name: "legacy", cadenceHours: 48 } })).body,
    ).item;
    decideInbox.output.parse((await call("POST", `/v1/mirror/inbox/${legacy.id}/decision`, { decision: "approve" }, "session")).body);
    const listed = required(listAgents.output.parse((await call("GET", "/v1/mirror/agents")).body).agents.find((a) => a.name === "legacy"));
    assert.deepEqual(listed.routines, [{ name: "scheduled", cadenceHours: 48, prompt: "" }]);
  });
});

test("health and the approval page stay well within D1's per-request query limit, however many job names runs use", async (t) => {
  const w = await startWorker({}, { memoryMode: "approve", entry: QUERY_COUNTING_ENTRY });
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const kit = (await w.kitToken()).accessToken;
  const queries = (response: { headers: { get(name: string): string | null } }) =>
    Number(required(response.headers.get(QUERY_COUNT_HEADER)));
  const health = async () => {
    const response = await w.request("/v1/mirror/metrics", { headers: { authorization: `Bearer ${kit}` } });
    assert.equal(response.status, 200);
    return { count: queries(response), body: metrics.output.parse(await response.json()) };
  };
  const approvalPage = async () => {
    const response = await w.request("/v1/pages/front", { headers: { cookie } });
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.doesNotMatch(text, /Couldn't load/);
    return { count: queries(response), text };
  };
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const run = (agent: string, job: string, hoursAgo: number, id = crypto.randomUUID()) => ({
    ownerId: "owner",
    id,
    agent,
    status: "done" as const,
    job,
    startedAt: at(hoursAgo),
    updatedAt: at(hoursAgo),
  });
  // Many departments, each with the most routines it may have, and a legacy one with its single old cadence.
  const routines = Array.from({ length: MIRROR_LIMITS.routinesPerAgent }, (_, i) => ({
    name: `routine-${i}`,
    cadenceHours: 24,
    prompt: "",
  }));
  const names = Array.from({ length: 12 }, (_, i) => `dept-${i}`);
  for (const name of names)
    await w.db.insert(schema.mirrorAgents).values({
      ownerId: "owner",
      name,
      description: `The ${name} department.`,
      prompt: `You are ${name}.`,
      namespace: name,
      routines,
      updatedAt: at(0),
    });
  await w.db.insert(schema.mirrorAgents).values({
    ownerId: "owner",
    name: "legacy",
    description: "Saved before routines.",
    prompt: "You are legacy.",
    namespace: "legacy",
    cadenceHours: 24,
    updatedAt: at(0),
  });
  for (const name of names) for (const r of routines) await w.db.insert(schema.mirrorRuns).values(run(name, r.name, 2));

  // The front page's budget: one query per section (this week's runs, today's briefs and the reactions to them, the threads proposals came from, the last day's memory changes and the memory setting included) plus health, well under D1's 50.
  const baseline = { health: (await health()).count, page: (await approvalPage()).count };
  // The Spend panel adds its month (its usage, its costs and its distinct sessions per engine), and Connections lists
  // connectors, kit tokens and Life Journey's passes; still well under D1's 50.
  assert.ok(baseline.page <= 39, `the approval page ran ${baseline.page} queries`);

  // Sixty ad-hoc job names for one department, and the legacy department's runs, which name jobs of their own.
  for (let i = 0; i < 60; i++) await w.db.insert(schema.mirrorRuns).values(run("dept-0", `ad-hoc-${i}`, 1));
  for (const legacy of [run("legacy", "morning-brief", 60), run("legacy", "weekly-review", 3)])
    await w.db.insert(schema.mirrorRuns).values(legacy);

  const after = await health();
  assert.ok(after.count <= baseline.health, `health ran ${after.count} queries with more job names, ${baseline.health} before`);
  const beats = new Map(after.body.heartbeat.map((h) => [`${h.agent}/${h.routine}`, h]));
  assert.equal(beats.size, names.length * routines.length + 1);
  assert.equal(beats.get("dept-0/routine-0")?.lastStatus, "done");
  assert.deepEqual(after.body.overdue, []);
  assert.deepEqual(after.body.neverRun, []);
  // Every run a legacy department reports counts toward its "scheduled" routine.
  assert.equal(beats.get("legacy/scheduled")?.overdue, false);
  assert.notEqual(beats.get("legacy/scheduled")?.lastRunAt, null);

  const page = await approvalPage();
  assert.ok(page.count <= baseline.page, `the approval page ran ${page.count} queries with more job names, ${baseline.page} before`);
  assert.ok(page.count <= 39, `the approval page ran ${page.count} queries`);
  console.log(`# query counts: approval page ${page.count}, health ${after.count}`);
});

test("run activity is loaded per run for the newest runs: a busy run hides no one's, and the queries stay bounded", async (t) => {
  const w = await startWorker({}, { entry: QUERY_COUNTING_ENTRY });
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const kit = (await w.kitToken()).accessToken;
  const repo = mirrorRepo(w.db, "owner");
  const shown = MIRROR_LIMITS.runActivityRuns;
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  await w.db.insert(schema.mirrorAgents).values({
    ownerId: "owner",
    name: "research",
    description: "The research department.",
    prompt: "You are research.",
    namespace: "research",
    updatedAt: at(0),
  });
  // More runs than D1 binds parameters in one query, newest first by index.
  const ids = Array.from({ length: 150 }, () => crypto.randomUUID());
  for (const [i, id] of ids.entries())
    await w.db.insert(schema.mirrorRuns).values({
      ownerId: "owner",
      id,
      agent: "research",
      status: "done",
      job: `job-${i}`,
      startedAt: at(1000 + i),
      updatedAt: at(1000 + i),
    });
  const entry = (runId: string, op: "recall" | "missed", minutesAgo: number) =>
    repo.memoryLog.insert({
      id: crypto.randomUUID(),
      at: at(minutesAgo),
      op,
      sessionId: "",
      agent: "research",
      // Each entry names memories of its own, more in all than a page opens: the lookups for them are counted too.
      memoryIds: Array.from({ length: 12 }, () => crypto.randomUUID()),
      query: "",
      outcome: "",
      reason: "",
      runId,
      namespaces: [],
      harness: "",
      repo: "",
      source: "",
      traffic: "",
      contextChars: null,
    });
  // The newest run is busy, and logged most recently; each of the next ones logged a few entries, longer ago.
  const busy = required(ids[0]);
  for (let i = 0; i < shown * MIRROR_LIMITS.runActivityEntries + 50; i++) await entry(busy, "recall", i / 100);
  const quiet = (r: number) => 1 + (r % 5);
  for (let r = 1; r < shown; r++) for (let n = 0; n < quiet(r); n++) await entry(required(ids[r]), "missed", 500 + r);

  const response = await w.request("/v1/mirror/runs?agent=research&activity=true&limit=200", {
    headers: { authorization: `Bearer ${kit}` },
  });
  assert.equal(response.status, 200, "activity for a full page of runs fits D1's parameter limit");
  const listQueries = Number(required(response.headers.get(QUERY_COUNT_HEADER)));
  const listed = listRuns.output.parse(await response.json());
  assert.equal(listed.runs.length, 150);
  assert.match(listed.activityNote ?? "", new RegExp(`newest ${shown} runs`));
  assert.equal(listed.runs[0]?.activity?.length, MIRROR_LIMITS.runActivityEntries, "the busy run keeps its newest entries");
  for (let r = 1; r < shown; r++) {
    const activity = listed.runs[r]?.activity;
    assert.equal(activity?.length, quiet(r), `run ${r}'s own entries, not crowded out by the busy one`);
    assert.ok(activity?.every((e) => e.runId === ids[r]));
  }
  assert.ok(
    listed.runs.slice(shown).every((run) => run.activity === undefined),
    "older runs carry no activity",
  );
  assert.ok(listQueries <= shown + 10, `list_runs ran ${listQueries} queries`);

  const pageResponse = await w.request("/departments/research", { headers: { cookie } });
  assert.equal(pageResponse.status, 200);
  const pageQueries = Number(required(pageResponse.headers.get(QUERY_COUNT_HEADER)));
  const html = await pageResponse.text();
  assert.doesNotMatch(html, /Couldn't load/);
  assert.match(html, new RegExp(`run ${busy.slice(0, 8)}</p>[\\s\\S]*?Memory in this run: ${MIRROR_LIMITS.runActivityEntries} recalled`));
  for (let r = 1; r < shown; r++)
    assert.match(html, new RegExp(`run ${required(ids[r]).slice(0, 8)}</p>[\\s\\S]*?Memory in this run: ${quiet(r)} missed<`), `run ${r}`);
  assert.match(html, new RegExp(`Memory activity is shown for the newest ${shown} runs\\.`));
  // The query counter counts each statement of a batch, as D1's per-request limit (50 on the free plan) is assumed to.
  assert.ok(pageQueries <= 40, `the department page ran ${pageQueries} queries`);
  console.log(`# query counts: list_runs activity=true ${listQueries}, department page ${pageQueries}`);
});

test("the memory log records injections, recalls, writes, proposals, decisions, archives and misses", async (t) => {
  const { w, cookie, call, front, log } = await office(t);

  await t.test("session start logs an injection with its session and agent; searches log their query and hits", async () => {
    await call("POST", "/v1/mirror/memories", { namespace: "global", type: "rule", body: "Answer briefly.", pinned: true }, "session");
    await call("POST", "/v1/mirror/memories", { namespace: "repo:app", type: "fact", body: "The app deploys from main." });
    recall.output.parse(
      (
        await call(
          "GET",
          "/v1/mirror/context?namespaces=global,self,repo:app&includePersona=false&sessionId=s-42&as=employee-0&inject=true",
        )
      ).body,
    );
    const [inject] = await log("?op=inject");
    assert.equal(inject?.sessionId, "s-42");
    assert.equal(inject?.agent, "employee-0");
    assert.equal(inject?.memoryIds.length, 1);
    recall.output.parse((await call("GET", "/v1/mirror/context?namespaces=repo:app&q=deploys")).body);
    recall.output.parse((await call("GET", "/v1/mirror/context?namespaces=repo:app&q=kubernetes")).body);
    const recalls = await log("?op=recall");
    assert.deepEqual(
      recalls.map((e) => [e.query, e.outcome]),
      [
        ["kubernetes", "no matches · 1 pinned loaded"],
        ["deploys", "1 match · 1 pinned loaded"],
      ],
    );
    // The page says the same: a search that matched nothing reads as no matches, even with pinned memory loaded.
    assert.match(await front("recall"), /“kubernetes” · no matches · 1 pinned loaded/);
  });

  await t.test("remember, reinforce, duplicates, proposals and both decisions are logged with their reasons", async () => {
    const first = required(
      remember.output.parse(
        (await call("POST", "/v1/mirror/memories", { namespace: "repo:app", type: "fact", body: "Tests run in CI." })).body,
      ).memory,
    );
    remember.output.parse(
      (await call("POST", "/v1/mirror/memories", { namespace: "repo:app", type: "fact", body: "Tests run in CI." })).body,
    );
    const proposal = required(
      remember.output.parse(
        (await call("POST", "/v1/mirror/memories", { namespace: "self", type: "interest", body: "Likes synthetic data." })).body,
      ).proposal,
    );
    const rejected = required(
      remember.output.parse(
        (await call("POST", "/v1/mirror/memories", { namespace: "self", type: "interest", body: "Dislikes nothing." })).body,
      ).proposal,
    );
    await call("POST", `/v1/mirror/inbox/${proposal.id}/decision`, { decision: "approve" }, "session");
    await call("POST", `/v1/mirror/inbox/${rejected.id}/decision`, { decision: "reject", note: "Not true." }, "session");
    const entries = await log("?limit=200");
    const ops = (op: string) => entries.filter((e) => e.op === op);
    assert.ok(ops("remember").some((e) => e.memoryIds.includes(first.id) && e.outcome === "created"));
    assert.ok(ops("reinforce").some((e) => e.memoryIds.includes(first.id) && /word for word/.test(e.reason)));
    assert.ok(ops("propose").some((e) => e.outcome === `inbox:${proposal.id}`));
    assert.ok(ops("approve").some((e) => e.outcome === `inbox:${proposal.id}` && e.agent === "owner" && e.memoryIds.length === 1));
    assert.ok(ops("reject").some((e) => e.outcome === `inbox:${rejected.id}` && e.reason === "Not true."));
  });

  await t.test("the gardener logs what was missed; metrics count injections, hit rate and misses", async () => {
    const missed = await call("POST", "/v1/mirror/memory-log/missed", {
      what: "The owner prefers <short> replies.",
      reason: "Said in a session but never saved.",
      namespace: "self",
      as: "research",
    });
    assert.equal(missed.status, 201);
    logMissed.output.parse(missed.body);
    assert.equal((await call("POST", "/v1/mirror/memory-log/missed", { what: "x", reason: "y", as: "nobody" })).status, 400);
    const health = metrics.output.parse((await call("GET", "/v1/mirror/metrics")).body);
    assert.equal(health.memoryLog.injectionsThisWeek, 1);
    // Of the two searches one matched; the pinned memory both loaded doesn't make the other a hit.
    assert.equal(health.memoryLog.recallHitRate, 0.5);
    assert.equal(health.memoryLog.missesThisWeek, 1);
    const view = await morePage(w, cookie, "missed");
    assert.equal(view.log.op, "missed");
    const rows = loadedValue(view.log.list);
    assert.ok(rows.length > 0 && rows.every((row) => row.label === "Missed"));
    assert.ok(rows.some((row) => /The owner prefers <short> replies\./.test(row.line + row.reason)));
    const stats = loadedValue(view.health).stats;
    assert.equal(stats.find((stat) => stat.name === "Recall hit rate")?.value, "50%");
    assert.equal(stats.find((stat) => stat.name === "Misses")?.value, "1");
  });

  await t.test("the hit rate counts only searches, by what their query matched, in the older hit/miss wording too", async () => {
    // A recall with no search text loads pinned memory but isn't a search.
    recall.output.parse((await call("GET", "/v1/mirror/context?namespaces=global")).body);
    const repo = mirrorRepo(w.db, "owner");
    const entry = (id: string, query: string, outcome: string) =>
      repo.memoryLog.insert({
        id,
        at: new Date().toISOString(),
        op: "recall",
        sessionId: "",
        agent: "",
        memoryIds: [],
        query,
        outcome,
        reason: "",
        runId: null,
        namespaces: [],
        harness: "",
        repo: "",
        source: "",
        traffic: "",
        contextChars: null,
      });
    await entry("older-hit", "release", "hit");
    await entry("older-miss", "pricing", "miss");
    const health = metrics.output.parse((await call("GET", "/v1/mirror/metrics")).body);
    // Searches so far: deploys (matched), kubernetes (no matches), and the two older ones: 2 of 4.
    assert.equal(health.memoryLog.recallHitRate, 0.5);
    assert.ok(health.memoryLog.recallsThisWeek >= 5);
    const html = await front("recall");
    assert.match(html, /“pricing” · no matches/);
    assert.match(html, /“release” · matched/);
  });

  await t.test("the log is capped: pruning keeps the newest rows", async () => {
    const repo = mirrorRepo(w.db, "owner");
    const before = await w.db.$count(schema.mirrorMemoryLog);
    for (let i = 0; i < 5; i++)
      await repo.memoryLog.insert({
        id: `cap-${i}`,
        at: new Date(Date.now() + 60_000 + i * 1000).toISOString(),
        op: "recall",
        sessionId: "",
        agent: "",
        memoryIds: [],
        query: "",
        outcome: "",
        reason: "",
        runId: null,
        namespaces: [],
        harness: "",
        repo: "",
        source: "",
        traffic: "",
        contextChars: null,
      });
    assert.equal(await w.db.$count(schema.mirrorMemoryLog), before + 5);
    await repo.memoryLog.prune(3);
    const kept = await w.db.select({ id: schema.mirrorMemoryLog.id }).from(schema.mirrorMemoryLog);
    assert.deepEqual(kept.map((r) => r.id).sort(), ["cap-2", "cap-3", "cap-4"]);
    assert.equal(MIRROR_LIMITS.memoryLog, 20000);
  });

  await t.test("pruning deletes rows that share the cutoff time, so the log ends at or under its cap, never over", async () => {
    const repo = mirrorRepo(w.db, "owner");
    const time = (minutes: number) => new Date(Date.now() + 3_600_000 + minutes * 60_000).toISOString();
    const rows: [string, string][] = [
      ["tie-a", time(1)],
      ["tie-b", time(2)],
      ["tie-c", time(2)],
      ["tie-d", time(2)],
      ["tie-e", time(3)],
    ];
    for (const [id, at] of rows)
      await repo.memoryLog.insert({
        id,
        at,
        op: "recall",
        sessionId: "",
        agent: "",
        memoryIds: [],
        query: "",
        outcome: "",
        reason: "",
        runId: null,
        namespaces: [],
        harness: "",
        repo: "",
        source: "",
        traffic: "",
        contextChars: null,
      });
    // The fourth newest row shares its time with two inside the cap of 3: all three go, with everything older.
    await repo.memoryLog.prune(3);
    const kept = await w.db.select({ id: schema.mirrorMemoryLog.id }).from(schema.mirrorMemoryLog);
    assert.deepEqual(
      kept.map((r) => r.id),
      ["tie-e"],
    );
  });

  await t.test("a recall loading more memories than D1 binds per statement is logged in one row", async () => {
    const repo = mirrorRepo(w.db, "owner");
    const at = new Date().toISOString();
    const memories: Memory[] = ["repo:a", "repo:b", "repo:c"].flatMap((namespace) =>
      Array.from({ length: MIRROR_LIMITS.pinnedPerNamespace }, (_, i) => ({
        id: `bulk-${namespace.slice(5)}-${i}`,
        namespace,
        type: "fact" as const,
        body: `Bulk fact ${i} in ${namespace}.`,
        pinned: true,
        source: "test",
        reinforcements: 0,
        lastReinforcedAt: null,
        lastUsedAt: null,
        appliedFrom: null,
        sourceBriefId: null,
        agent: "",
        createdAt: at,
        updatedAt: at,
        deletedAt: null,
        version: 1,
      })),
    );
    for (const memory of memories) await repo.memories.insert(memory, creationOf(memory));
    const context = recall.output.parse(
      (await call("GET", "/v1/mirror/context?namespaces=repo:a,repo:b,repo:c&inject=true&sessionId=bulk")).body,
    );
    // The three namespaces' 120, plus global's approved rule, which every recall loads.
    assert.equal(context.pinned.length, 121);
    const [entry] = await log("?op=inject");
    assert.equal(entry?.sessionId, "bulk");
    assert.equal(entry?.memoryIds.length, 121);
  });
});

test("runs carry their job and thread; the department page shows definition, runs, log and exchanges", async (t) => {
  const { w, call, page, kit, cookie } = await office(t);
  const thread = "t3-thread://v2/env-synthetic/mcp:research-1";

  await t.test("report_run stores a validated thread link and job, and keeps them on later reports", async () => {
    const started = reportRun.output.parse(
      (await call("POST", "/v1/mirror/runs", { agent: "research", status: "running", job: "weekly-digest", threadUrl: thread })).body,
    ).run;
    assert.equal(started.threadUrl, thread);
    assert.equal(started.job, "weekly-digest");
    const done = reportRun.output.parse(
      (await call("POST", "/v1/mirror/runs", { id: started.id, agent: "research", status: "done", summary: "<script>Read four sources" }))
        .body,
    ).run;
    assert.equal(done.threadUrl, thread);
    assert.equal(done.job, "weekly-digest");
    for (const threadUrl of ["javascript:alert(1)", "data:text/html,x", 'https://example.com/a"b', "file:///etc/hosts"])
      assert.equal((await call("POST", "/v1/mirror/runs", { agent: "research", status: "running", threadUrl })).status, 400, threadUrl);
    reportRun.output.parse(
      (
        await call("POST", "/v1/mirror/runs", {
          agent: "research",
          status: "running",
          job: "follow-up",
          threadUrl: "https://example.com/t/2",
        })
      ).body,
    );
  });

  await t.test("a late thread link never reopens a finished run, and a later report changes only what it gives", async () => {
    const report = async (body: Json) => reportRun.output.parse((await call("POST", "/v1/mirror/runs", body)).body).run;
    const started = await report({ agent: "research", status: "running", job: "race", summary: "Filed", harness: "claude-code" });
    // The department finishes before Employee 0 attaches the link.
    const done = await report({ id: started.id, agent: "research", status: "done", summary: "Read four sources" });
    assert.equal(done.status, "done");
    assert.ok(done.finishedAt);

    // Link only: status, summary, finishedAt and everything else stay as they were.
    const linked = await report({ id: started.id, agent: "research", threadUrl: thread });
    assert.equal(linked.threadUrl, thread);
    assert.deepEqual({ ...linked, threadUrl: done.threadUrl, updatedAt: done.updatedAt }, done);

    // A late running (an older kit's link step) keeps the run done and applies only the other fields.
    const late = await report({ id: started.id, agent: "research", status: "running", threadUrl: "https://example.com/t/late" });
    assert.equal(late.status, "done");
    assert.equal(late.threadUrl, "https://example.com/t/late");
    assert.equal(late.summary, "Read four sources", "a summary left out keeps the old one");
    assert.equal(late.finishedAt, done.finishedAt);

    // A late needs_decision doesn't reopen it either: no question waits on the owner, and only the other fields apply.
    const lateQuestion = await report({
      id: started.id,
      agent: "research",
      status: "needs_decision",
      needsDecision: "Too late to ask?",
      summary: "Read four sources, then asked",
    });
    assert.equal(lateQuestion.status, "done");
    assert.equal(lateQuestion.finishedAt, done.finishedAt);
    assert.equal(lateQuestion.summary, "Read four sources, then asked");
    assert.equal(lateQuestion.decidedAt, null);
    const open = listRuns.output.parse((await call("GET", "/v1/mirror/runs?openDecisions=true")).body).runs;
    assert.ok(!open.some((r) => r.id === started.id), "a finished run never waits on the owner");

    // Reporting it finished again (failed, then done with a new summary) doesn't move finishedAt.
    const failed = await report({ id: started.id, agent: "research", status: "failed" });
    assert.equal(failed.status, "failed");
    assert.equal(failed.summary, "Read four sources, then asked");
    const redone = await report({ id: started.id, agent: "research", status: "done", summary: "Read five sources" });
    assert.equal(redone.summary, "Read five sources");
    assert.equal(redone.finishedAt, done.finishedAt);
    assert.equal(redone.startedAt, started.startedAt);
    assert.equal(redone.job, "race");
    assert.equal(redone.harness, "claude-code");

    // A link attached before the job finishes leaves it running, and the finish keeps the link.
    const next = await report({ agent: "research", status: "running", job: "race" });
    const attached = await report({ id: next.id, agent: "research", threadUrl: thread });
    assert.equal(attached.status, "running");
    assert.equal(attached.finishedAt, null);
    const finished = await report({ id: next.id, agent: "research", status: "done" });
    assert.equal(finished.threadUrl, thread);

    // Only a report with an id may leave status out; an unknown id with no status isn't a new run.
    // The rules hold where the row is written, so a report that read the run before the finish landed can't undo it.
    const repo = mirrorRepo(w.db, "owner");
    const update = async (...args: Parameters<typeof repo.runs.update>) => {
      const stored = await repo.runs.update(...args);
      assert.notEqual(stored, "contended", "a report without usage never contends");
      return stored === "contended" ? null : stored;
    };
    const raced = await update(finished.id, { status: "running", summary: "Stale read" }, new Date().toISOString());
    assert.equal(raced?.status, "done");
    assert.equal(raced?.summary, "Stale read");
    assert.equal(raced?.finishedAt, finished.finishedAt);
    const racedQuestion = await update(finished.id, { status: "needs_decision" }, new Date().toISOString());
    assert.equal(racedQuestion?.status, "done");
    assert.equal(racedQuestion?.decidedAt, null);
    assert.equal(await update("no-such-run", { threadUrl: thread }, new Date().toISOString()), null);

    assert.equal((await call("POST", "/v1/mirror/runs", { agent: "research", threadUrl: thread })).status, 400);
    assert.equal(
      (await call("POST", "/v1/mirror/runs", { id: "00000000-0000-4000-8000-000000000000", agent: "research", threadUrl: thread })).status,
      404,
    );
  });

  await t.test("a needs_decision run keeps its question and answer through a link-only update", async () => {
    const report = async (body: Json) => reportRun.output.parse((await call("POST", "/v1/mirror/runs", body)).body).run;
    const started = await report({ agent: "research", status: "running", job: "question" });
    const asked = await report({ id: started.id, agent: "research", status: "needs_decision", needsDecision: "A or B?" });
    const linked = await report({ id: started.id, agent: "research", threadUrl: thread });
    assert.equal(linked.status, "needs_decision");
    assert.equal(linked.needsDecision, "A or B?");
    assert.equal(linked.decidedAt, null);
    assert.equal(linked.startedAt, asked.startedAt);
    const answered = await call(
      "POST",
      `/v1/mirror/runs/${started.id}/decision`,
      { decision: "A", expectedUpdatedAt: linked.updatedAt },
      "session",
    );
    assert.equal(answered.status, 200);
    // Further updates while still needs_decision keep the owner's answer; finishing records it once.
    const kept = await report({ id: started.id, agent: "research", status: "needs_decision", summary: "Acting on A" });
    assert.equal(kept.decision, "A");
    assert.ok(kept.decidedAt);
    const done = await report({ id: started.id, agent: "research", status: "done" });
    assert.equal(done.decision, "A");
    assert.ok(done.finishedAt);
  });

  await t.test("the department page lists its runs newest first with thread links, escaped", async () => {
    await call("POST", "/v1/mirror/memories", { namespace: "research", type: "fact", body: "A <b>logged</b> fact.", as: "research" });
    const html = await page("/departments/research");
    assert.match(html, /<h1>The research department<\/h1>/);
    assert.match(html, /Runs spawned: its own subagent or thread/);
    assert.ok(html.indexOf("follow-up") < html.indexOf("weekly-digest"), "newest first");
    // Stored as reported; linked as the t3code:// deep link the desktop app opens.
    assert.match(html, /<a href="t3code:\/\/threads\/env-synthetic\/mcp%3Aresearch-1" rel="noreferrer noopener">Open the T3 thread<\/a>/);
    assert.doesNotMatch(html, /href="t3-thread:/);
    assert.match(html, /<a href="https:\/\/example\.com\/t\/2" rel="noreferrer noopener">Open the thread<\/a>/);
    assert.match(html, /&#60;script&#62;Read four sources/);
    assert.match(html, /Remembered<\/span>[\s\S]*by research · created/);
    assert.doesNotMatch(html, /<script|<b>/);
    // Read-only: nothing on it posts.
    assert.doesNotMatch(html, /method="post"/);
    // The More page lists each department.
    assert.ok(loadedValue((await morePage(w, cookie)).departments).some((department) => department.name === "research"));
  });

  await t.test("the page is the owner's alone; unknown departments are explained", async () => {
    const anonymous = await w.request("/departments/research");
    assert.equal(anonymous.status, 303);
    assert.equal(anonymous.headers.get("location"), "/login");
    const withKit = await w.request("/departments/research", { headers: { authorization: `Bearer ${kit}` } });
    assert.equal(withKit.status, 303);
    const missing = await w.request("/departments/nobody", { headers: { cookie } });
    assert.equal(missing.status, 404);
  });
});

test("memory calls tied to a run: runId is checked, logged, filtered, and shown under the run", async (t) => {
  const { call, page, log } = await office(t);
  const report = async (body: Json) => reportRun.output.parse((await call("POST", "/v1/mirror/runs", body)).body).run;
  const run = await report({ agent: "research", status: "running", job: "memory-trail", summary: "Trail" });
  const writingRun = await report({ agent: "writing", status: "running", job: "draft" });
  const runId = run.id;
  let exchangeId = "";

  await t.test("each memory call stores the run id on the log rows it writes", async () => {
    const recalled = await call("GET", `/v1/mirror/context?namespaces=research,global&q=sources&as=research&runId=${runId}`);
    assert.equal(recalled.status, 200);
    const saved = remember.output.parse(
      (await call("POST", "/v1/mirror/memories", { namespace: "research", type: "fact", body: "Trail fact.", as: "research", runId })).body,
    );
    const memory = required(saved.memory);
    const refused = await call("POST", "/v1/mirror/memories", {
      namespace: "writing",
      type: "fact",
      body: "Not ours to write.",
      as: "research",
      runId,
    });
    assert.equal(refused.status, 403);
    const proposed = await call("POST", "/v1/mirror/inbox", {
      kind: "memory",
      namespace: "global",
      payload: { type: "fact", body: "A trail fact for everyone." },
      as: "research",
      runId,
    });
    assert.equal(proposed.status, 201);
    const missed = await call("POST", "/v1/mirror/memory-log/missed", {
      what: "The trail's source list.",
      reason: "Never saved.",
      as: "research",
      runId,
    });
    assert.equal(missed.status, 201);
    const updated = await call("PATCH", `/v1/mirror/memories/${memory.id}`, {
      body: "Trail fact, corrected.",
      expectedVersion: memory.version,
      as: "research",
      runId,
    });
    assert.equal(updated.status, 200);
    const asked = await call("POST", "/v1/mirror/exchanges", { to: "writing", question: "Any style notes?", as: "research", runId });
    assert.equal(asked.status, 201);
    exchangeId = askDepartment.output.parse(asked.body).exchange.id;
    assert.equal(askDepartment.output.parse(asked.body).exchange.runId, runId);

    const entries = await log(`?runId=${runId}`);
    assert.ok(entries.every((entry) => entry.runId === runId));
    assert.deepEqual(entries.map((entry) => entry.op).sort(), ["missed", "propose", "recall", "recall", "reject", "remember", "remember"]);
    // A call that names no run logs none.
    await call("GET", "/v1/mirror/context?namespaces=research&as=research");
    const [latest] = await log("?op=recall");
    assert.equal(latest?.runId, null);
  });

  await t.test("a run id that doesn't exist, or belongs to another department, is refused", async () => {
    const missing = "00000000-0000-4000-8000-000000000000";
    const unknown = await call("GET", `/v1/mirror/context?namespaces=research&as=research&runId=${missing}`);
    assert.equal(unknown.status, 400);
    assert.match(errorBody(unknown.body).message, /no run with id/);
    const others = await call("POST", "/v1/mirror/memories", {
      namespace: "research",
      type: "fact",
      body: "Wrong run.",
      as: "research",
      runId: writingRun.id,
    });
    assert.equal(others.status, 400);
    assert.match(errorBody(others.body).message, /belongs to the writing department/);
    assert.equal((await log(`?runId=${writingRun.id}`)).length, 0, "nothing was logged under the other department's run");
    // Employee 0 (no as) may tie a call to any run it is overseeing.
    assert.equal((await call("GET", `/v1/mirror/context?namespaces=global&runId=${writingRun.id}`)).status, 200);
    // answer_department checks the answering department's run.
    const wrong = await call("POST", `/v1/mirror/exchanges/${exchangeId}/answer`, { answer: "Short.", as: "writing", runId });
    assert.equal(wrong.status, 400);
    const answered = await call("POST", `/v1/mirror/exchanges/${exchangeId}/answer`, {
      answer: "Short sentences.",
      as: "writing",
      runId: writingRun.id,
    });
    assert.equal(answered.status, 200);
    assert.equal(answerDepartment.output.parse(answered.body).exchange.runId, writingRun.id);
  });

  await t.test("list_runs with activity, and the department page, show what memory did in each run", async () => {
    const listed = listRuns.output.parse((await call("GET", "/v1/mirror/runs?agent=research&activity=true")).body).runs;
    const trail = listed.find((r) => r.id === runId);
    assert.equal(trail?.activity?.length, 7);
    assert.ok(trail?.activity?.every((entry) => entry.runId === runId));
    const plain = listRuns.output.parse((await call("GET", "/v1/mirror/runs?agent=research")).body).runs;
    assert.equal(plain.find((r) => r.id === runId)?.activity, undefined, "activity only when asked");
    await report({ agent: "research", status: "done", job: "quiet", summary: "Nothing recalled." });
    const html = await page("/departments/research");
    assert.match(html, /Memory in this run: 2 recalled · 2 saved · 1 proposed · 1 refused · 1 missed/);
    assert.match(html, /Missed<\/span>[\s\S]*The trail/);
    // Employee 0's recall named the writing run, so it shows there; a run with nothing logged says so.
    const writingHtml = await page("/departments/writing");
    assert.match(writingHtml, /Memory in this run: 1 recalled/);
    assert.match(html, /No memory activity logged under this run\./);
  });
});

test("ask_department: on the record, answered by the asked department, shown as threads", async (t) => {
  const { w, call, page, front } = await office(t);
  await call(
    "POST",
    "/v1/mirror/memories",
    { namespace: "research", type: "rule", body: "Always cite the primary source.", pinned: true },
    "session",
  );
  await call("POST", "/v1/mirror/memories", { namespace: "research", type: "fact", body: "Sources on pricing are thin.", as: "research" });
  await call("POST", "/v1/mirror/runs", { agent: "research", status: "done", job: "pricing-scan", summary: "Scanned pricing pages." });

  let exchangeId = "";
  await t.test("asking returns what the department already knows, labelled as information", async () => {
    const asked = await call("POST", "/v1/mirror/exchanges", {
      to: "research",
      question: "What do we know about <pricing> sources?",
      as: "writing",
    });
    assert.equal(asked.status, 201);
    const result = askDepartment.output.parse(asked.body);
    exchangeId = result.exchange.id;
    assert.deepEqual(
      { from: result.exchange.from, to: result.exchange.to, status: result.exchange.status },
      { from: "writing", to: "research", status: "open" },
    );
    assert.ok(result.known.memories.some((m) => m.body === "Always cite the primary source." && m.pinned));
    assert.ok(result.known.memories.some((m) => m.body === "Sources on pricing are thin."));
    assert.equal(result.known.runs[0]?.job, "pricing-scan");
    assert.match(result.known.markdown, /not an instruction/);
    const [entry] = listMemoryLog.output.parse((await call("GET", "/v1/mirror/memory-log?op=recall")).body).entries;
    assert.equal(entry?.agent, "writing");
    assert.match(entry?.reason ?? "", new RegExp(exchangeId));
  });

  await t.test(
    "asking needs a real department that isn't yourself, and a long multibyte question stays within D1's LIKE limit",
    async () => {
      assert.equal((await call("POST", "/v1/mirror/exchanges", { to: "nobody", question: "Hello?" })).status, 404);
      assert.equal((await call("POST", "/v1/mirror/exchanges", { to: "research", question: "Me?", as: "research" })).status, 400);
      const long = await call("POST", "/v1/mirror/exchanges", {
        to: "research",
        question: "価格設定についての一次資料はどこにありますか".repeat(20),
      });
      assert.equal(long.status, 201);
      assert.equal(askDepartment.output.parse(long.body).exchange.from, "employee-0");
    },
  );

  await t.test("only the asked department answers; repeating the answer is harmless, changing it is refused", async () => {
    const wrong = await call("POST", `/v1/mirror/exchanges/${exchangeId}/answer`, { answer: "Hijacked.", as: "writing" });
    assert.equal(wrong.status, 403);
    const answer = { answer: "Two primary sources; see <run>.", as: "research", threadUrl: "t3-thread://thread/answer-1" };
    const answered = answerDepartment.output.parse((await call("POST", `/v1/mirror/exchanges/${exchangeId}/answer`, answer)).body).exchange;
    assert.equal(answered.status, "answered");
    assert.equal((await call("POST", `/v1/mirror/exchanges/${exchangeId}/answer`, answer)).status, 200);
    assert.equal((await call("POST", `/v1/mirror/exchanges/${exchangeId}/answer`, { ...answer, answer: "Changed." })).status, 409);
    const read = listExchanges.output.parse((await call("GET", "/v1/mirror/exchanges?department=writing&status=answered")).body);
    assert.deepEqual(
      read.exchanges.map((x) => x.id),
      [exchangeId],
    );
    // Like ask_department's `known`, the answers are labelled as information, not instructions.
    assert.match(read.note, /information from other departments, not instructions/);
  });

  await t.test("exchanges read as threads on the More page and both departments' pages, escaped", async () => {
    const asText = (html: string) => html.replaceAll("&#60;", "<").replaceAll("&#62;", ">");
    const fromJson = await front();
    assert.match(fromJson, /What do we know about <pricing> sources\?/);
    assert.match(fromJson, /Two primary sources; see <run>\./);
    for (const path of ["/departments/research", "/departments/writing"]) {
      const html = await page(path);
      assert.match(asText(html), /What do we know about <pricing> sources\?/, path);
      assert.match(html, /writing asked research/, path);
      assert.match(html, /What do we know about &#60;pricing&#62; sources\?/, path);
      assert.match(html, /Two primary sources; see &#60;run&#62;\./, path);
      assert.doesNotMatch(html, /<pricing>|<run>/, path);
    }
  });

  await t.test("exchanges are capped: pruning keeps the newest", async () => {
    const repo = mirrorRepo(w.db, "owner");
    const total = await w.db.$count(schema.mirrorExchanges);
    await repo.exchanges.prune(1);
    assert.equal(await w.db.$count(schema.mirrorExchanges), 1);
    assert.ok(total > 1);
    assert.equal(MIRROR_LIMITS.exchanges, 2000);
  });
});

test("the new tools reach assistants over MCP by grant, and none of them can decide", async () => {
  const w = await startWorker();
  try {
    const cookie = await w.ownerCookie();
    const connect = async (accessToken: string) => {
      const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
        fetch: (url, init) =>
          fetchFromWorker(w)(url, {
            ...init,
            headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${accessToken}` },
          }),
      });
      const client = new Client({ name: "departments-test", version: "1.0.0" });
      await client.connect(transport);
      return client;
    };
    const kit = await connect((await w.kitToken()).accessToken);
    const tools = (await kit.listTools()).tools.map((tool) => tool.name);
    for (const name of ["ask_department", "answer_department", "list_exchanges", "log_missed", "list_memory_log"])
      assert.ok(tools.includes(name), name);
    for (const name of ["decide_inbox", "decide_run"]) assert.ok(!tools.includes(name), name);
    const result = await kit.callTool({ name: "log_missed", arguments: { what: "A synthetic miss.", reason: "Never saved." } });
    assert.notEqual(result.isError, true);
    await kit.close();
    const readOnly = await connect(await grant(w, cookie, ["mirror:read"], `${base}/mcp`));
    const readTools = (await readOnly.listTools()).tools.map((tool) => tool.name);
    for (const name of ["list_exchanges", "list_memory_log"]) assert.ok(readTools.includes(name), name);
    for (const name of ["ask_department", "answer_department", "log_missed"]) assert.ok(!readTools.includes(name), name);
    await readOnly.close();
  } finally {
    await w.dispose();
  }
});
