// Departments as lasting identities: where a declared department may write
// memory, which thread links a run may carry, how routines read (including
// the single cadence departments had before), and how what a department
// already knows is handed to another one.
import test from "node:test";
import assert from "node:assert/strict";
import {
  isThreadUrl,
  renderDepartmentKnowledge,
  routinesOf,
  runCountsFor,
  stricterScope,
  threadTitle,
  writeScope,
} from "../worker/src/models/departments.ts";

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

test("a strict department's every write waits for the owner, even in its own namespace", () => {
  const strict = { ...research, approval: "strict" as const };
  assert.equal(writeScope({ namespace: "research", as: strict, departments }).kind, "propose");
  assert.equal(writeScope({ namespace: "writing", as: strict, departments }).kind, "refuse");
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
