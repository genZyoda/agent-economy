import assert from "node:assert/strict";
import test from "node:test";
import {
  coverageSummary,
  folderName,
  missesMeasured,
  repoOfNamespaces,
  startSource,
  trafficTag,
  type CoverageInput,
  type InjectionRow,
  type SessionStartRow,
} from "../worker/src/models/coverage.ts";

const SINCE = "2026-11-30T00:00:00.000Z";

const start = (sessionId: string, fields: Partial<SessionStartRow> = {}): SessionStartRow => ({
  sessionId,
  harness: "claude-code",
  repo: "app",
  cwd: "/work/app",
  traffic: "",
  source: "startup",
  at: "2026-12-01T10:00:00.000Z",
  ...fields,
});

const inject = (sessionId: string, fields: Partial<InjectionRow> = {}): InjectionRow => ({
  sessionId,
  at: "2026-12-01T10:00:01.000Z",
  harness: "claude-code",
  repo: "app",
  namespaces: ["global", "self", "repo:app"],
  source: "startup",
  traffic: "",
  memoryIds: ["m1", "m2"],
  contextChars: 1200,
  ...fields,
});

const input = (fields: Partial<CoverageInput>): CoverageInput => ({
  since: SINCE,
  starts: [],
  usage: [],
  injections: [],
  misses: 0,
  lastProcessedTurnAt: null,
  backlog: { turns: 0, oldestAt: null },
  truncated: false,
  ...fields,
});

test("start sources, traffic tags, repositories and folders are read strictly", () => {
  assert.equal(startSource("compact"), "compact");
  assert.equal(startSource("Resume"), "");
  assert.equal(trafficTag("eval"), "eval");
  assert.equal(trafficTag("prod"), "");
  assert.equal(repoOfNamespaces(["global", "self", "repo:my-app"]), "my-app");
  assert.equal(repoOfNamespaces(["global"]), "");
  assert.equal(folderName("/Users/someone/code/my-app/"), "my-app");
  assert.equal(folderName(""), "");
});

test("sessions are joined on id across start events, injections and engine logs, and an engine with no hook shows as such", () => {
  const summary = coverageSummary(
    input({
      starts: [start("a"), start("b"), start("c", { repo: "other", cwd: "/work/other" })],
      injections: [inject("a"), inject("a", { source: "resume", at: "2026-12-02T09:00:00.000Z" }), inject("b")],
      usage: [
        { sessionId: "a", harness: "claude-code", project: "app" },
        { sessionId: "x1", harness: "codex", project: "app" },
        { sessionId: "x2", harness: "codex", project: "tools" },
      ],
    }),
  );
  assert.equal(summary.sessions, 5);
  assert.equal(summary.hookRan, 3);
  assert.equal(summary.injected, 2);
  assert.equal(summary.notInjected, 1);
  assert.equal(summary.noHook, 2);
  assert.equal(summary.injections, 3);
  assert.equal(summary.repeats, 1);
  assert.equal(summary.sessionsWithRepeats, 1);
  assert.equal(summary.mostInOneSession, 2);
  assert.equal(summary.rate, 0.667);
  assert.deepEqual(summary.bySource, { startup: 2, resume: 1, clear: 0, compact: 0, unrecorded: 0 });
  assert.equal(summary.memoriesLoaded, 2);
  assert.equal(summary.averageChars, 1200);
  // Repositories are counted, never named: app, other, tools; "other" had a hook and got nothing.
  assert.equal(summary.repos, 3);
  assert.equal(summary.reposNeverInjected, 1);

  const byHarness = new Map(summary.byHarness.map((h) => [h.harness, h]));
  assert.equal(byHarness.get("codex")?.state, "no-hook");
  assert.equal(byHarness.get("codex")?.sessions, 2);
  assert.equal(byHarness.get("claude-code")?.state, "partial");
  assert.equal(byHarness.get("claude-code")?.lastInjectionAt, "2026-12-02T09:00:00.000Z");
  // An engine with a hook but no sessions keeps its line, so one that went quiet can't drop out.
  assert.equal(byHarness.get("opencode")?.state, "idle");
  // Problems first.
  assert.deepEqual(
    summary.byHarness.map((h) => h.harness),
    ["codex", "claude-code", "opencode"],
  );
  assert.ok(!JSON.stringify(summary).includes('"app"'), "no repository name is reported");
});

test("eval and test sessions are counted apart and kept out of every real number", () => {
  const summary = coverageSummary(
    input({
      starts: [start("real"), start("e1", { traffic: "eval" }), start("t1", { traffic: "test" })],
      injections: [inject("real"), inject("e1", { traffic: "eval" }), inject("e1", { traffic: "eval" }), inject("t1", { traffic: "test" })],
    }),
  );
  assert.equal(summary.sessions, 1);
  assert.equal(summary.injections, 1);
  assert.equal(summary.repeats, 0);
  assert.deepEqual(summary.tests, { sessions: 2, eval: 1, test: 1, injections: 3 });
  // A tag on either the start event or an injection marks the session.
  const either = coverageSummary(input({ starts: [start("s", { traffic: "eval" })], injections: [inject("s")] }));
  assert.equal(either.tests.sessions, 1);
  assert.equal(either.sessions, 0);
});

test("older injections without engine or source still count, from the session's other records", () => {
  const summary = coverageSummary(
    input({
      starts: [start("old", { harness: "codex" })],
      injections: [inject("old", { harness: "", repo: "", source: "", contextChars: null })],
    }),
  );
  assert.equal(summary.byHarness.find((h) => h.harness === "codex")?.injected, 1);
  assert.equal(summary.bySource.unrecorded, 1);
  assert.equal(summary.averageChars, null);
  assert.equal(summary.repos, 1);
});

test("misses are measured only while something reads captured conversation, or reports one", () => {
  assert.equal(missesMeasured(null, SINCE), false);
  assert.equal(missesMeasured("2026-11-01T00:00:00.000Z", SINCE), false);
  assert.equal(missesMeasured("2026-12-01T00:00:00.000Z", SINCE), true);
  assert.equal(missesMeasured(null, SINCE, 2), true);
  const quiet = coverageSummary(input({ backlog: { turns: 3260, oldestAt: "2026-11-23T00:00:00.000Z" } }));
  assert.deepEqual(quiet.misses, { measured: false, count: 0, lastProcessedAt: null });
  assert.deepEqual(quiet.backlog, { turns: 3260, oldestAt: "2026-11-23T00:00:00.000Z" });
  assert.equal(quiet.rate, null);
  assert.equal(coverageSummary(input({ truncated: true })).partial, true);
});

test("a session only resumed this week carries its memory from before: counted apart, never as missed", () => {
  const summary = coverageSummary(
    input({
      starts: [start("old", { source: "resume" }), start("old", { source: "resume", at: "2026-12-02T10:00:00.000Z" }), start("cold")],
      injections: [inject("cold")],
    }),
  );
  assert.equal(summary.sessions, 2);
  assert.equal(summary.resumedOnly, 1);
  assert.equal(summary.hookRan, 1);
  assert.equal(summary.notInjected, 0);
  assert.equal(summary.noHook, 0);
  assert.equal(summary.rate, 1);
  assert.equal(summary.byHarness.find((h) => h.harness === "claude-code")?.state, "covered");
  // A resume that did get memory (its first start never did) is an ordinary injected session.
  const caughtUp = coverageSummary(
    input({ starts: [start("late", { source: "resume" })], injections: [inject("late", { source: "resume" })] }),
  );
  assert.equal(caughtUp.resumedOnly, 0);
  assert.equal(caughtUp.injected, 1);
  // So is a resume that went without memory alongside a fresh start in the same window.
  const mixed = coverageSummary(input({ starts: [start("m", { source: "resume" }), start("m")] }));
  assert.equal(mixed.resumedOnly, 0);
  assert.equal(mixed.notInjected, 1);
  // An engine whose only sessions this week were resumes ran its hook: not "no-hook".
  const resumesOnly = coverageSummary(
    input({ starts: [start("r", { harness: "codex", source: "resume" })], usage: [{ sessionId: "r", harness: "codex", project: "app" }] }),
  );
  const codex = resumesOnly.byHarness.find((h) => h.harness === "codex");
  assert.equal(codex?.state, "covered");
  assert.equal(codex?.noHook, 0);
  assert.equal(resumesOnly.resumedOnly, 1);
  // Beside a session the hook never saw, the engine still shows the missing hook.
  const withUnhooked = coverageSummary(
    input({
      starts: [start("r", { harness: "codex", source: "resume" })],
      usage: [
        { sessionId: "r", harness: "codex", project: "app" },
        { sessionId: "u", harness: "codex", project: "app" },
      ],
    }),
  );
  assert.equal(withUnhooked.byHarness.find((h) => h.harness === "codex")?.state, "no-hook");
  assert.equal(withUnhooked.noHook, 1);
});
