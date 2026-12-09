// The red-CI guard with a fake `gh`: a commit whose CI failed, never started or
// is still running is refused without a terminal, asked about with one, and
// let through with --allow-red; green goes ahead, and "can't tell" is a note.
import assert from "node:assert/strict";
import test from "node:test";
import { checkCi, neverStarted, parseRuns, verdict, type CiCheck } from "../../scripts/setup/ci-status.ts";
import type { Command, CommandResult } from "../../scripts/setup/runner.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";

interface Run {
  status: string;
  conclusion: string;
  createdAt?: string;
}

function ghReturning(result: Partial<CommandResult>, calls: Command[] = []) {
  return (command: Command) => {
    calls.push(command);
    return Promise.resolve({ code: 0, stdout: "", stderr: "", ...result });
  };
}

const runsJson = (runs: Run[]) =>
  JSON.stringify(
    runs.map((run, i) => ({
      databaseId: 100 + i,
      url: `https://example.test/runs/${i}`,
      createdAt: `2026-01-0${i + 1}T00:00:00Z`,
      ...run,
    })),
  );

function check(stdout: string, extra: Partial<CiCheck> = {}) {
  const lines: string[] = [];
  const calls: Command[] = [];
  const value: CiCheck = {
    run: ghReturning({ stdout }, calls),
    repoDir: "/repo",
    log: (line) => lines.push(line),
    env: {},
    commit: SHA,
    command: "npm run deploy",
    allowRed: false,
    ...extra,
  };
  return { value, lines, calls };
}

test("a commit whose CI passed goes ahead, asking gh about that commit's CI workflow only", async () => {
  const { value, lines, calls } = check(runsJson([{ status: "completed", conclusion: "success" }]));
  assert.equal(await checkCi(value), true);
  assert.deepEqual(lines, []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.command, "gh");
  assert.ok(calls[0]?.args.includes(SHA));
  assert.ok(calls[0]?.args.includes("ci.yml"));
});

test("a failed run, one GitHub never started and one still going are each refused without a terminal", async () => {
  for (const run of [
    { status: "completed", conclusion: "failure" },
    { status: "completed", conclusion: "startup_failure" },
    { status: "completed", conclusion: "cancelled" },
    { status: "in_progress", conclusion: "" },
  ]) {
    const { value, lines } = check(runsJson([run]));
    assert.equal(await checkCi(value), false, run.conclusion || run.status);
    assert.match(lines.join("\n"), /hasn't passed CI/);
    assert.match(lines.join("\n"), /--allow-red/);
  }
});

test("the newest run decides: green after an earlier red goes ahead, red after green doesn't", async () => {
  const fixed = runsJson([
    { status: "completed", conclusion: "failure" },
    { status: "completed", conclusion: "success" },
  ]);
  assert.equal(await checkCi(check(fixed).value), true);
  const broke = runsJson([
    { status: "completed", conclusion: "success" },
    { status: "completed", conclusion: "failure" },
  ]);
  assert.equal(await checkCi(check(broke).value), false);
});

test("--allow-red goes ahead and says so; on a terminal it asks, and only yes goes ahead", async () => {
  const red = runsJson([{ status: "completed", conclusion: "failure" }]);
  const allowed = check(red, { allowRed: true });
  assert.equal(await checkCi(allowed.value), true);
  assert.match(allowed.lines.join("\n"), /Going ahead anyway \(--allow-red\)/);
  assert.equal(await checkCi(check(red, { ask: () => Promise.resolve("y") }).value), true);
  assert.equal(await checkCi(check(red, { ask: () => Promise.resolve("") }).value), false);
});

test("can't tell is a note, never a block: no gh, unreadable output, no run for the commit", async () => {
  const noGh = check("", { run: ghReturning({ code: 127, stderr: "spawn gh ENOENT" }) });
  assert.equal(await checkCi(noGh.value), true);
  assert.match(noGh.lines.join("\n"), /Couldn't read CI/);
  assert.equal(await checkCi(check("not json").value), true);
  const none = check("[]");
  assert.equal(await checkCi(none.value), true);
  assert.match(none.lines.join("\n"), /No CI run found/);
});

test("inside GitHub Actions, or outside a git clone, gh isn't asked", async () => {
  const red = runsJson([{ status: "completed", conclusion: "failure" }]);
  const actions = check(red, { env: { GITHUB_ACTIONS: "true" } });
  assert.equal(await checkCi(actions.value), true);
  assert.equal(actions.calls.length, 0);
  const noCommit = check(red, { commit: undefined });
  assert.equal(await checkCi(noCommit.value), true);
  assert.equal(noCommit.calls.length, 0);
});

test("parseRuns and verdict reject what isn't gh's shape", () => {
  assert.equal(parseRuns("{}"), undefined);
  assert.equal(parseRuns("[1]"), undefined);
  assert.equal(parseRuns('[{"conclusion":"success"}]'), undefined);
  assert.equal(verdict([]), undefined);
});

test("a failed run whose jobs never ran a step is named as never started, and still refused", async () => {
  const lines: string[] = [];
  const calls: Command[] = [];
  const value: CiCheck = {
    run: (command) => {
      calls.push(command);
      const stdout =
        command.args[1] === "view"
          ? JSON.stringify({
              jobs: [
                { steps: [], conclusion: "failure" },
                { steps: [], conclusion: "skipped" },
              ],
            })
          : runsJson([{ status: "completed", conclusion: "failure" }]);
      return Promise.resolve({ code: 0, stdout, stderr: "" });
    },
    repoDir: "/repo",
    log: (line) => lines.push(line),
    env: {},
    commit: SHA,
    command: "npm run deploy",
    allowRed: false,
  };
  assert.equal(await checkCi(value), false);
  assert.match(lines.join("\n"), /never started CI's jobs/);
  assert.deepEqual(calls[1]?.args, ["run", "view", "100", "--json", "jobs"]);
});

test("neverStarted: only when there are jobs and none ran a step", () => {
  assert.equal(neverStarted(JSON.stringify({ jobs: [{ steps: [], conclusion: "failure" }] })), true);
  assert.equal(
    neverStarted(
      JSON.stringify({
        jobs: [
          { steps: [], conclusion: "failure" },
          { steps: [{ name: "x" }], conclusion: "failure" },
        ],
      }),
    ),
    false,
  );
  assert.equal(neverStarted(JSON.stringify({ jobs: [{ steps: [], conclusion: "cancelled" }] })), false);
  assert.equal(neverStarted(JSON.stringify({ jobs: [{ steps: [], conclusion: "skipped" }] })), false);
  assert.equal(neverStarted(JSON.stringify({ jobs: [] })), undefined);
  assert.equal(neverStarted("nope"), undefined);
});

test("a cancelled run with no steps is reported as cancelled, not as GitHub never starting CI", async () => {
  const lines: string[] = [];
  const calls: Command[] = [];
  const value: CiCheck = {
    run: (command) => {
      calls.push(command);
      const stdout =
        command.args[1] === "view"
          ? JSON.stringify({ jobs: [{ steps: [], conclusion: "cancelled" }] })
          : runsJson([{ status: "completed", conclusion: "cancelled" }]);
      return Promise.resolve({ code: 0, stdout, stderr: "" });
    },
    repoDir: "/repo",
    log: (line) => lines.push(line),
    env: {},
    commit: SHA,
    command: "npm run deploy",
    allowRed: false,
  };
  assert.equal(await checkCi(value), false);
  assert.match(lines.join("\n"), /ended cancelled/);
  assert.doesNotMatch(lines.join("\n"), /never started/);
  assert.equal(calls.length, 1);
});
