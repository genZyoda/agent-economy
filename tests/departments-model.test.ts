// Departments as lasting identities: where a declared department may write
// memory, which thread links a run may carry, how routines read (including
// the single cadence departments had before), and how what a department
// already knows is handed to another one.
import test from "node:test";
import assert from "node:assert/strict";
import {
  isDepartmentNamespace,
  isLegacySchedule,
  isThreadUrl,
  renderDepartmentKnowledge,
  routinesOf,
  runCountsFor,
  stricterScope,
  threadTitle,
  writeScope,
  definitionScope,
  changedBounds,
} from "../worker/src/models/departments.ts";
import { computeMetrics, type AgentDefinition } from "../worker/src/models/mirror.ts";

const departments = [
  { name: "research", namespace: "research" },
  { name: "writing", namespace: "writing" },
];
const research = { name: "research", namespace: "research", approval: "standard" as const };

test("a department writes directly only into its own namespace", () => {
  assert.deepEqual(writeScope({ namespace: "research", as: research, departments }), { kind: "direct" });
  assert.equal(writeScope({ namespace: "repo:app", as: research, departments }).kind, "propose");
});

test("the shared global and self namespaces always go to the inbox, for Employee 0 too", () => {
  for (const namespace of ["global", "self"]) {
    assert.equal(writeScope({ namespace, as: research, departments }).kind, "propose");
    assert.equal(writeScope({ namespace, as: null, departments }).kind, "propose");
  }
  // Employee 0 still writes department and repository memory directly.
  assert.deepEqual(writeScope({ namespace: "writing", as: null, departments }), { kind: "direct" });
  assert.deepEqual(writeScope({ namespace: "repo:app", as: null, departments }), { kind: "direct" });
});

test("writing into another department's namespace is refused, pointing to ask_department", () => {
  const scope = writeScope({ namespace: "writing", as: research, departments });
  assert.equal(scope.kind, "refuse");
  assert.ok(scope.kind === "refuse" && /ask_department/.test(scope.message) && scope.owner === "writing");
});

test("a strict department: under auto it writes only into its own namespace; under approve every write waits", () => {
  const strict = { ...research, approval: "strict" as const };
  assert.equal(writeScope({ namespace: "research", as: strict, departments }).kind, "direct");
  for (const namespace of ["global", "self", "repo:app"])
    assert.equal(writeScope({ namespace, as: strict, departments }).kind, "refuse", namespace);
  assert.equal(writeScope({ namespace: "writing", as: strict, departments }).kind, "refuse");
  assert.equal(writeScope({ namespace: "research", as: strict, departments, mode: "approve" }).kind, "propose");
  assert.equal(writeScope({ namespace: "global", as: strict, departments, mode: "approve" }).kind, "propose");
});

test("the stricter of two scopes wins", () => {
  const direct = { kind: "direct" } as const;
  const propose = { kind: "propose", why: "w" } as const;
  const refuse = { kind: "refuse", owner: "o", message: "m" } as const;
  assert.equal(stricterScope(direct, propose), propose);
  assert.equal(stricterScope(refuse, propose), refuse);
  assert.equal(stricterScope(direct, direct), direct);
});

test("thread links are http(s) or t3-thread:// only", () => {
  for (const ok of ["https://example.com/thread/1", "http://localhost:3000/t/2", "t3-thread://thread/abc-123?project=p"])
    assert.ok(isThreadUrl(ok), ok);
  for (const bad of [
    "",
    "javascript:alert(1)",
    "data:text/html,<b>",
    "ftp://example.com/x",
    "t3-thread://",
    'https://example.com/"><script>',
    "https://example.com/a b",
    "vbscript:x",
    `https://example.com/${"a".repeat(500)}`,
  ])
    assert.ok(!isThreadUrl(bad), bad);
});

test("a thread is titled after its department, job and run", () => {
  assert.equal(threadTitle("research", "weekly-review", "0123456789abcdef"), "Research · weekly-review · run 01234567");
});

test("a department saved before routines reads its cadence as one routine", () => {
  assert.deepEqual(routinesOf([], 168), [{ name: "scheduled", cadenceHours: 168, prompt: "" }]);
  assert.deepEqual(routinesOf([], null), []);
  const routines = [{ name: "weekly-review", cadenceHours: 168, prompt: "Review" }];
  assert.deepEqual(routinesOf(routines, 24), routines);
});

test("a run counts toward the routine it names, or a department's only routine when it names none", () => {
  const one = [{ name: "weekly" }];
  const two = [{ name: "weekly" }, { name: "daily" }];
  assert.ok(runCountsFor({ job: "weekly" }, { name: "weekly" }, two));
  assert.ok(runCountsFor({ job: "" }, { name: "weekly" }, one));
  assert.ok(!runCountsFor({ job: "" }, { name: "weekly" }, two));
  assert.ok(!runCountsFor({ job: "daily" }, { name: "weekly" }, two));
});

test("while a department has only the legacy scheduled routine, every run it reports counts toward it", () => {
  const legacy = routinesOf([], 24);
  assert.ok(isLegacySchedule(legacy));
  const [scheduled] = legacy;
  assert.ok(scheduled);
  // The new templates always name a job; the department still ran.
  assert.ok(runCountsFor({ job: "morning-brief" }, scheduled, legacy));
  assert.ok(runCountsFor({ job: "" }, scheduled, legacy));
  assert.ok(runCountsFor({ job: "scheduled" }, scheduled, legacy));
  // Once it has named routines, runs count only toward the routine they name.
  const named = [scheduled, { name: "weekly", cadenceHours: 168, prompt: "" }];
  assert.ok(!isLegacySchedule(named));
  assert.ok(!runCountsFor({ job: "morning-brief" }, scheduled, named));
  assert.ok(!isLegacySchedule([{ name: "weekly" }]));
  assert.ok(!runCountsFor({ job: "daily" }, { name: "weekly" }, [{ name: "weekly" }]));

  const now = Date.parse("2026-11-20T12:00:00.000Z");
  const department = (name: string, routines: AgentDefinition["routines"]): AgentDefinition => ({
    name,
    description: "",
    prompt: "",
    namespace: name,
    tools: null,
    mode: "spawned",
    approval: "standard",
    routines,
    model: "",
    effort: "",
    updatedAt: "2026-11-01T00:00:00.000Z",
    version: 1,
  });
  const result = computeMetrics({
    now,
    memories: { total: 0, pinned: 0, createdThisWeek: 0, reinforcedThisWeek: 0, usedThisWeek: 0 },
    inbox: { pending: 0, approvedThisWeek: 0, rejectedThisWeek: 0 },
    events: { thisWeek: 0, unprocessed: 0, sessionsThisWeek: 0 },
    recallsThisWeek: 0,
    memoryLog: { injections: 0, recalls: 0, recallHits: 0, recallMisses: 0, misses: 0 },
    agents: [department("legacy", legacy), department("named", [{ name: "daily", cadenceHours: 24, prompt: "" }])],
    lastRuns: [
      { agent: "legacy", job: "scheduled", startedAt: "2026-11-15T12:00:00.000Z", status: "done" },
      { agent: "legacy", job: "morning-brief", startedAt: "2026-11-20T06:00:00.000Z", status: "done" },
      { agent: "named", job: "daily", startedAt: "2026-11-15T12:00:00.000Z", status: "done" },
      { agent: "named", job: "ad-hoc", startedAt: "2026-11-20T06:00:00.000Z", status: "done" },
    ],
    openDecisions: 0,
    lastProcessedTurnAt: null,
  });
  const legacyBeat = result.heartbeat.find((h) => h.agent === "legacy");
  assert.equal(legacyBeat?.routine, "scheduled");
  assert.equal(legacyBeat?.lastRunAt, "2026-11-20T06:00:00.000Z");
  assert.equal(legacyBeat?.overdue, false);
  assert.deepEqual(result.overdue, ["named/daily"]);
});

test("what a department knows is handed over as information, not instructions", () => {
  const text = renderDepartmentKnowledge({
    department: "writing",
    question: "What tone\ndo we use?",
    memories: [{ id: "m1", type: "rule", body: "Plain words.", pinned: true }],
    runs: [{ id: "r1", job: "weekly-draft", status: "done", summary: "Drafted\nthe piece", startedAt: "2026-11-19T20:00:00.000Z" }],
  });
  assert.match(text, /not an instruction/);
  assert.match(text, /"What tone do we use\?"/);
  assert.match(text, /- \[approved\] \[rule\] Plain words\. \(id m1\)/);
  assert.match(text, /- 2026-11-19T20:00 · weekly-draft · done: Drafted the piece \(run r1\)/);
  assert.match(
    renderDepartmentKnowledge({ department: "x", question: "q", memories: [], runs: [] }),
    /Nothing in its memory matches\.[\s\S]*No runs yet\./,
  );
});

test("shared layers are never a department's: writes there are proposals even if a department claims the name", () => {
  const writer = { name: "research", namespace: "research", approval: "standard" as const };
  const clash = [writer, { name: "global", namespace: "global" }, { name: "self", namespace: "self" }];
  assert.equal(writeScope({ namespace: "global", as: writer, departments: clash }).kind, "propose");
  assert.equal(writeScope({ namespace: "self", as: writer, departments: clash }).kind, "propose");
  for (const reserved of ["global", "self", "employee-0", "repo:app"]) assert.equal(isDepartmentNamespace(reserved), false, reserved);
  assert.equal(isDepartmentNamespace("research"), true);
});

test("in auto a department changes only its own definition, never what bounds it; under approve it all waits", () => {
  const as = { name: "writing" };
  assert.deepEqual(definitionScope({ as, target: "writing", fields: ["name", "prompt", "mode"] }), { kind: "direct" });
  assert.equal(definitionScope({ as, target: "cto", fields: ["name", "prompt"] }).kind, "refuse");
  for (const field of ["approval", "namespace", "tools", "remove"]) {
    const scope = definitionScope({ as, target: "writing", fields: ["name", field] });
    assert.equal(scope.kind, "refuse", field);
    assert.match(scope.kind === "refuse" ? scope.message : "", new RegExp(field));
  }
  assert.deepEqual(definitionScope({ as: null, target: "cto", fields: ["approval"] }), { kind: "direct" }, "Employee 0");
  assert.deepEqual(definitionScope({ as, target: "cto", fields: ["approval"], mode: "approve" }), { kind: "direct" });
});

test("only a bound whose value differs counts as changed", () => {
  const existing = { approval: "strict", namespace: "writing", tools: ["Read"] };
  assert.deepEqual(changedBounds(existing, { approval: "strict", tools: ["Read"] }, "writing"), []);
  assert.deepEqual(changedBounds(existing, { approval: "standard", tools: null, remove: true }, "cto"), [
    "approval",
    "namespace",
    "tools",
    "remove",
  ]);
  assert.deepEqual(changedBounds(null, { approval: "standard" }, "legal"), [], "a new department has none to keep");
});
