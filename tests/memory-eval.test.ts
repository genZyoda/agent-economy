// The memory-loading eval's rules, on a synthetic window: what counts as a department job recalling properly, a
// session start loading the right thing, a run traced to its session, and a private namespace leaking.
import test from "node:test";
import assert from "node:assert/strict";
import {
  hasFailures,
  renderReport,
  scoreWindow,
  type EvalData,
  type EvalEntry,
  type EvalRun,
  type Finding,
  type RunScore,
} from "../scripts/memory-eval-rules.ts";

const window = { since: "2026-11-19T00:00:00.000Z", until: "2026-11-20T00:00:00.000Z" };
const time = (minute: number) => `2026-11-19T10:${String(minute).padStart(2, "0")}:00.000Z`;

let next = 0;
const entry = (fields: Partial<EvalEntry> & Pick<EvalEntry, "op" | "at">): EvalEntry => ({
  id: `log-${++next}`,
  sessionId: "",
  agent: "",
  memoryIds: [],
  query: "",
  runId: null,
  namespaces: [],
  ...fields,
});
const run = (id: string, agent: string, minute: number, sessionId = ""): EvalRun => ({
  id,
  agent,
  job: "weekly",
  sessionId,
  startedAt: time(minute),
});

const base: Omit<EvalData, "entries" | "runs"> = {
  departments: [
    { name: "research", namespace: "research" },
    { name: "writing", namespace: "writing" },
    { name: "sales", namespace: "sales" },
  ],
  memories: [
    { id: "g-rule", namespace: "global", pinned: true },
    { id: "s-fact", namespace: "self", pinned: true },
    { id: "s-loose", namespace: "self", pinned: false },
    { id: "r-note", namespace: "research", pinned: false },
    { id: "w-note", namespace: "writing", pinned: false },
    { id: "soul-1", namespace: "soul", pinned: false },
    { id: "dream-1", namespace: "dream", pinned: true },
  ],
};

const verdictOf = (score: RunScore | undefined, check: Finding["check"]) => score?.findings.find((found) => found.check === check)?.verdict;
const verdicts = (score: RunScore | undefined) => Object.fromEntries((score?.findings ?? []).map((found) => [found.check, found.verdict]));

test("a department job that recalls first, as itself, with search text, and gets its own notes passes every run check", () => {
  const good = [
    entry({
      op: "inject",
      at: time(0),
      sessionId: "ses-1",
      agent: "employee-0",
      namespaces: ["global", "self"],
      memoryIds: ["g-rule", "s-fact"],
    }),
    entry({
      op: "recall",
      at: time(1),
      sessionId: "ses-1",
      agent: "research",
      runId: "run-good",
      query: "weekly plan",
      namespaces: ["research", "global"],
      memoryIds: ["g-rule", "r-note"],
    }),
    entry({ op: "remember", at: time(2), agent: "research", runId: "run-good", memoryIds: ["r-note"] }),
  ];
  const report = scoreWindow({ ...base, entries: good, runs: [run("run-good", "research", 1)] }, window);
  assert.deepEqual(verdicts(report.runs[0]), {
    "recall-first": "pass",
    "search-text": "pass",
    "own-notes": "pass",
    "asked-own-namespace": "pass",
    "session-traced": "pass",
  });
  assert.equal(report.runs[0]?.sessionId, "ses-1", "the run is tied to the session through its recall");
  // The run's own field may hold the session that filed it; the session that worked it is the one its calls name.
  const filedElsewhere = scoreWindow({ ...base, entries: good, runs: [run("run-good", "research", 1, "ses-filer")] }, window);
  assert.equal(filedElsewhere.runs[0]?.sessionId, "ses-1");
  // With no call naming a session, the run's own field is all there is.
  const silent = scoreWindow({ ...base, entries: [], runs: [run("run-good", "research", 1, "ses-filer")] }, window);
  assert.deepEqual(
    [silent.runs[0]?.sessionId, silent.runs[0]?.findings.find((found) => found.check === "session-traced")?.verdict],
    ["ses-filer", "pass"],
  );
  // The session started as Employee 0 and became research: that is how an injection is traced to a department.
  assert.deepEqual(report.sessions, [
    {
      sessionId: "ses-1",
      became: ["research"],
      findings: [{ check: "injection", verdict: "pass", reason: "Asked for global, self; loaded 2 pinned.", entryIds: ["log-1"] }],
    },
  ]);
  assert.deepEqual(report.leaks, []);
  assert.equal(hasFailures(report), false);
  assert.match(renderReport(report), /No failures\./);
  assert.match(renderReport(report), /Sessions that became a department: 1 of 1 \(research\)/);
});

test("each way a department job goes wrong fails its own check, with the log entries behind it", () => {
  const entries = [
    // Never recalled under its run at all.
    // Recalled without search text and got only pinned memory: the common miss.
    entry({ op: "recall", at: time(10), agent: "writing", runId: "run-plain", namespaces: ["writing", "global"], memoryIds: ["g-rule"] }),
    // Saved before recalling, and recalled without saying who it is.
    entry({ op: "remember", at: time(20), agent: "research", runId: "run-late" }),
    entry({ op: "recall", at: time(21), runId: "run-late", query: "plan", namespaces: ["global", "self"], memoryIds: ["g-rule"] }),
    // Recalled as the wrong department.
    entry({
      op: "recall",
      at: time(30),
      agent: "writing",
      runId: "run-wrong-as",
      query: "plan",
      namespaces: ["research"],
      memoryIds: ["r-note"],
    }),
    // A department with nothing stored yet can't get its own notes back: that is not a failure.
    entry({
      op: "recall",
      at: time(40),
      agent: "sales",
      runId: "run-empty",
      query: "pipeline",
      namespaces: ["sales", "global"],
      memoryIds: ["g-rule"],
    }),
    // Logged before the log recorded namespaces.
    entry({ op: "recall", at: time(50), agent: "research", runId: "run-old", query: "plan", memoryIds: ["r-note"] }),
  ];
  const runs = [
    run("run-silent", "research", 5),
    run("run-plain", "writing", 10),
    run("run-late", "research", 20),
    run("run-wrong-as", "research", 30),
    run("run-empty", "sales", 40),
    run("run-old", "research", 50, "ses-9"),
    // Not department runs: counted, not scored.
    run("run-e0", "employee-0", 55),
    run("run-made-up", "mirror", 56),
    // Outside the window.
    { ...run("run-yesterday", "research", 0), startedAt: "2026-11-18T10:00:00.000Z" },
  ];
  const report = scoreWindow({ ...base, entries, runs }, window);
  const score = (id: string) => report.runs.find((r) => r.runId === id);
  assert.deepEqual(report.counts, { entries: 6, runs: 8, departmentRuns: 6, otherRuns: 2, sessions: 0 });
  assert.deepEqual(report.unknownAgents, { mirror: 1 });

  assert.deepEqual(verdicts(score("run-silent")), {
    "recall-first": "fail",
    "search-text": "unknown",
    "own-notes": "unknown",
    "asked-own-namespace": "unknown",
    "session-traced": "fail",
  });
  assert.deepEqual(verdicts(score("run-plain")), {
    "recall-first": "pass",
    "search-text": "fail",
    "own-notes": "fail",
    "asked-own-namespace": "pass",
    "session-traced": "fail",
  });
  assert.equal(verdictOf(score("run-late"), "recall-first"), "fail");
  assert.match(score("run-late")?.findings[0]?.reason ?? "", /first memory call was "remember"/);
  assert.equal(verdictOf(score("run-late"), "asked-own-namespace"), "fail");
  assert.equal(verdictOf(score("run-late"), "own-notes"), "fail");
  assert.equal(verdictOf(score("run-wrong-as"), "recall-first"), "fail");
  assert.match(score("run-wrong-as")?.findings[0]?.reason ?? "", /made as "writing", not as research/);
  assert.equal(verdictOf(score("run-empty"), "own-notes"), "unknown");
  assert.equal(verdictOf(score("run-old"), "asked-own-namespace"), "unknown");
  assert.equal(verdictOf(score("run-old"), "own-notes"), "pass");
  assert.equal(verdictOf(score("run-old"), "session-traced"), "pass", "the run was filed with its session");

  assert.deepEqual(report.summary["own-notes"], { pass: 2, fail: 2, unknown: 2 });
  assert.deepEqual(report.summary["session-traced"], { pass: 1, fail: 5, unknown: 0 });
  assert.equal(hasFailures(report), true);
  const text = renderReport(report);
  assert.match(text, /own-notes\s+2 of 6\s+pass · 2 fail · 2 can't tell/);
  assert.match(text, /Runs filed under names that aren't departments: mirror \(1\)/);
  assert.match(text, /- run run-plai · writing · weekly · own-notes: No recall returned anything from "writing"\. \[log log-/);
});

test("session start is checked for what it asked for and loaded, and private namespaces for leaks", () => {
  const entries = [
    entry({
      op: "inject",
      at: time(1),
      sessionId: "ses-ok",
      agent: "employee-0",
      namespaces: ["global", "self", "repo:app"],
      memoryIds: ["g-rule"],
    }),
    entry({ op: "inject", at: time(2), sessionId: "ses-no-self", agent: "employee-0", namespaces: ["global"], memoryIds: ["g-rule"] }),
    entry({
      op: "inject",
      at: time(3),
      sessionId: "ses-unpinned",
      agent: "employee-0",
      namespaces: ["global", "self"],
      memoryIds: ["s-loose"],
    }),
    entry({
      op: "inject",
      at: time(4),
      sessionId: "ses-outside",
      agent: "employee-0",
      namespaces: ["global", "self"],
      memoryIds: ["dream-1"],
    }),
    entry({ op: "inject", at: time(5), sessionId: "ses-old", agent: "employee-0", memoryIds: ["g-rule"] }),
    // A recall that names soul may read it; one that doesn't, or a department's that predates recorded namespaces, may not.
    entry({ op: "recall", at: time(6), agent: "employee-0", query: "reflection", namespaces: ["soul"], memoryIds: ["soul-1"] }),
    entry({ op: "recall", at: time(7), agent: "research", query: "reflection", namespaces: ["research", "global"], memoryIds: ["soul-1"] }),
    entry({ op: "recall", at: time(8), agent: "research", query: "reflection", memoryIds: ["soul-1"] }),
    // self is private on the page but part of the default recall: not a leak.
    entry({ op: "recall", at: time(9), namespaces: ["global", "self"], memoryIds: ["s-fact"] }),
  ];
  const report = scoreWindow({ ...base, entries, runs: [] }, window);
  const session = (id: string) => report.sessions.find((s) => s.sessionId === id)?.findings[0];
  assert.equal(session("ses-ok")?.verdict, "pass");
  assert.deepEqual([session("ses-no-self")?.verdict, session("ses-no-self")?.reason], ["fail", "Session start didn't ask for self."]);
  assert.equal(session("ses-unpinned")?.verdict, "fail");
  assert.match(session("ses-outside")?.reason ?? "", /Loaded memory from dream, which it didn't ask for/);
  assert.equal(session("ses-old")?.verdict, "unknown");
  assert.deepEqual(report.summary.injection, { pass: 1, fail: 3, unknown: 1 });

  assert.deepEqual(
    report.leaks.map((found) => [found.verdict, found.reason]),
    [
      ["fail", "Session start loaded memory from dream."],
      ["fail", "A recall returned memory from soul without asking for it."],
      ["unknown", "A recall returned memory from soul; the entry predates recorded namespaces."],
    ],
  );
  assert.deepEqual(report.summary["no-private-leak"], { pass: 6, fail: 2, unknown: 1 });
  // Which namespaces count is the caller's choice.
  assert.deepEqual(scoreWindow({ ...base, entries, runs: [] }, window, []).leaks, []);
  // The report names ids and namespaces, never text: there is none in its input to print.
  assert.doesNotMatch(JSON.stringify(report), /body|firstLine/);
});
