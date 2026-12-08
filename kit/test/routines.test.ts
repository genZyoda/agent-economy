// Department routines fire on their own: install writes one OS schedule, and each check files a due routine's run
// before it starts a headless session with a brief carrying that run id. All synthetic; no real launchd or engine.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { install, uninstall, applySchedule } from "../lib/install.ts";
import {
  FAILED_BACKOFF_MS,
  SCHEDULE_LABEL,
  activateSchedule,
  claudeUsage,
  engineArgs,
  holdReason,
  pickEngine,
  rememberPath,
  routineBrief,
  routinePaths,
  runDueRoutines,
  runtimePath,
  scheduleFiles,
  schedulePlatform,
  writeRoutineSettings,
  type DueRoutine,
  type StartSession,
} from "../lib/routines.ts";
import { tempHome } from "./helpers.ts";

const API = "https://back-office.example.test";
const quiet = () => {};
const config = { api: API, accessToken: "test-token", expiresAt: Date.now() + 86_400_000 };

const routine = (over: Partial<DueRoutine> = {}): DueRoutine => ({
  agent: "routine",
  routine: "weekly-review",
  cadenceHours: 168,
  prompt: "Review the week and find one pattern.",
  lastRunAt: null,
  lastStatus: null,
  inFlight: false,
  due: true,
  ...over,
});

const HARNESS_NAMES = /\bT3\b|t3_|Claude Code|\bCodex\b|OpenCode|delegate_task|mirror-<name>/i;

test("the brief carries the filed run id and the job's invariants, and names no harness", () => {
  const brief = routineBrief(
    routine(),
    {
      name: "routine",
      description: "",
      prompt: "# Routine department\n\nFind one pattern.",
      namespace: "routine",
      tools: null,
      mode: "spawned",
      approval: "standard",
      routines: [],
      model: "sonnet",
      effort: "medium",
    },
    "run-123",
  );
  assert.match(brief, /Your run is already filed: id `run-123`/);
  assert.match(brief, /`recall` the `routine` and `global` namespaces with `as: "routine"` and `runId: "run-123"`/);
  assert.match(brief, /Never open a second run/);
  assert.match(brief, /publish_brief/);
  assert.match(brief, /Review the week and find one pattern\./);
  assert.match(brief, /# Routine department/);
  assert.doesNotMatch(brief, HARNESS_NAMES);
});

test("a routine is held while not due, in flight, or within the backoff after a failure", () => {
  const now = Date.parse("2026-01-10T12:00:00Z");
  assert.equal(holdReason(routine(), now), null);
  assert.equal(holdReason(routine({ due: false }), now), "not due");
  assert.match(holdReason(routine({ inFlight: true }), now) ?? "", /in flight/);
  const recentFail = new Date(now - FAILED_BACKOFF_MS / 2).toISOString();
  assert.match(holdReason(routine({ lastStatus: "failed", lastRunAt: recentFail }), now) ?? "", /failed/);
  const oldFail = new Date(now - FAILED_BACKOFF_MS - 1000).toISOString();
  assert.equal(holdReason(routine({ lastStatus: "failed", lastRunAt: oldFail }), now), null);
});

test("the engine is the owner's choice, else the first installed one on PATH", () => {
  const found = new Set(["codex", "opencode"]);
  const find = (engine: string) => (found.has(engine) ? `/bin/${engine}` : undefined);
  assert.deepEqual(pickEngine(["claude", "codex", "opencode"], null, find), { engine: "codex", bin: "/bin/codex" });
  assert.deepEqual(pickEngine(["claude", "codex", "opencode"], "opencode", find), { engine: "opencode", bin: "/bin/opencode" });
  assert.equal(pickEngine(["claude"], null, find), undefined);
  assert.equal(pickEngine(["claude", "codex"], "claude", find), undefined, "a chosen engine that is missing is not swapped for another");
});

test("each engine's headless command carries the brief; only Claude's takes the allow list and a Claude model", () => {
  const claude = engineArgs("claude", "BRIEF", { model: "sonnet", allowedTools: ["Bash(example-cli:*)"] });
  assert.deepEqual(claude.slice(0, 2), ["-p", "BRIEF"]);
  assert.ok(claude.includes("mcp__mirror") && claude.includes("Bash(example-cli:*)"));
  assert.deepEqual(claude.slice(-2), ["--model", "sonnet"]);
  assert.ok(!engineArgs("claude", "B", { model: "gpt-5", allowedTools: [] }).includes("--model"));
  assert.deepEqual(engineArgs("codex", "BRIEF", { model: "", allowedTools: [] }), ["exec", "--skip-git-repo-check", "BRIEF"]);
  assert.deepEqual(engineArgs("opencode", "BRIEF", { model: "", allowedTools: [] }), ["run", "BRIEF"]);
});

test("Claude's JSON result becomes the run's usage", () => {
  const usage = claudeUsage(
    JSON.stringify({
      type: "result",
      total_cost_usd: 0.42,
      usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 },
      modelUsage: { "claude-sonnet-5-5": {} },
    }),
  );
  assert.deepEqual(usage, {
    inputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: 30,
    cacheWriteTokens: 40,
    costUsd: 0.42,
    model: "claude-sonnet-5-5",
  });
  assert.equal(claudeUsage("not json"), undefined);
});

test("the schedule runs `mirror routines run` hourly and at login, from the installed kit", (t) => {
  const home = tempHome(t);
  const input = { home, node: "/opt/node & co/bin/node", kitDir: join(home, ".agent-economy", "kit") };
  const launchd = scheduleFiles("launchd", input);
  const plist = launchd[routinePaths(home).plist] ?? "";
  assert.match(plist, new RegExp(`<string>${SCHEDULE_LABEL}</string>`));
  assert.match(plist, /<string>\/opt\/node &amp; co\/bin\/node<\/string>/, "XML-escaped");
  assert.match(plist, /<string>routines<\/string>\s*<string>run<\/string>/);
  assert.match(plist, /StartCalendarInterval[\s\S]*<key>Minute<\/key>/);
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  const systemd = scheduleFiles("systemd", input);
  assert.match(systemd[routinePaths(home).timer] ?? "", /OnCalendar=hourly[\s\S]*Persistent=true/);
  assert.match(systemd[routinePaths(home).service] ?? "", /ExecStart="\/opt\/node & co\/bin\/node" .*"routines" "run"/);
});

test("install writes the schedule, `off` removes it, uninstall removes it, and a foreign file is left alone", (t) => {
  const platform = schedulePlatform();
  if (!platform) return t.skip("this OS has no schedule the kit writes");
  const home = tempHome(t);
  const plist = platform === "launchd" ? routinePaths(home).plist : routinePaths(home).timer;
  install({ home, engines: ["claude"], api: API, log: quiet });
  assert.ok(existsSync(plist), "install writes the schedule");
  writeRoutineSettings(home, { enabled: false, engine: null, allowedTools: [] });
  install({ home, engines: ["claude"], api: API, log: quiet });
  assert.ok(!existsSync(plist), "routines off: the schedule is removed");
  writeRoutineSettings(home, { enabled: true, engine: null, allowedTools: [] });
  install({ home, engines: ["claude"], api: API, log: quiet });
  assert.ok(existsSync(plist));
  uninstall({ home, log: quiet });
  assert.ok(!existsSync(plist), "uninstall removes it");

  mkdirSync(dirname(plist), { recursive: true });
  writeFileSync(plist, "<plist>someone else's</plist>");
  const notes: string[] = [];
  install({ home, engines: ["claude"], api: API, log: (line) => notes.push(line) });
  assert.equal(readFileSync(plist, "utf8"), "<plist>someone else's</plist>");
  assert.ok(notes.some((n) => n.includes("not managed by the kit")));
});

test("a throwaway home's schedule is written but never registered with the OS", (t) => {
  const home = tempHome(t);
  const calls: string[] = [];
  const notes: string[] = [];
  applySchedule({
    home,
    applied: [{ path: routinePaths(home).plist, action: "create", content: "x", before: undefined }],
    platform: "launchd",
    exec: (bin, args) => {
      calls.push([bin, ...args].join(" "));
      return { code: 0, output: "" };
    },
    log: (line) => notes.push(line),
  });
  assert.deepEqual(calls, []);
  assert.match(notes.join("\n"), /not registered/);
});

test("activating reloads the launchd job and enables the systemd timer", (t) => {
  const home = tempHome(t);
  const calls: string[] = [];
  const exec = (bin: string, args: readonly string[]) => {
    calls.push([bin, ...args].join(" "));
    return { code: 0, output: "" };
  };
  assert.equal(activateSchedule("launchd", "load", home, exec).ok, true);
  assert.match(calls[0] ?? "", new RegExp(`^launchctl bootout gui/\\d+/${SCHEDULE_LABEL}$`));
  assert.match(calls[1] ?? "", /^launchctl bootstrap gui\/\d+ .*com\.agent-economy\.routines\.plist$/);
  calls.length = 0;
  activateSchedule("systemd", "load", home, exec);
  assert.deepEqual(calls, ["systemctl --user daemon-reload", "systemctl --user enable --now agent-economy-routines.timer"]);
});

test("the schedule searches its own PATH, then the directories install saw, then the usual places", (t) => {
  const home = tempHome(t);
  rememberPath(home, "/seen/one:/seen/two:relative");
  rememberPath(home, "/seen/two:/seen/three");
  const path = runtimePath(home, "/usr/bin:/bin").split(":");
  assert.deepEqual(path.slice(0, 5), ["/usr/bin", "/bin", "/seen/one", "/seen/two", "/seen/three"]);
  assert.ok(path.includes(join(home, ".local", "bin")));
});

/** A synthetic back office for one check: the due list, the runs it files and their status. */
function fakeOffice(due: DueRoutine[]) {
  const runs = new Map<string, { agent: string; job?: string; status: string; usage?: unknown }>();
  const calls: { method: string; path: string; body: unknown }[] = [];
  let next = 0;
  const request = async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    if (method === "GET" && path === "/due") return { routines: due, due: [], instructions: "" };
    if (method === "GET" && path === "/persona") return { markdown: "", agents: [], version: "v" };
    if (method === "GET" && path.startsWith("/runs?ids=")) {
      const id = decodeURIComponent(path.slice("/runs?ids=".length));
      const run = runs.get(id);
      return { runs: run ? [{ id, ...run }] : [] };
    }
    if (method === "POST" && path === "/runs" && body && typeof body === "object") {
      const fields = Object.fromEntries(Object.entries(body));
      const id = typeof fields.id === "string" ? fields.id : `run-${++next}`;
      const prior = runs.get(id);
      runs.set(id, {
        agent: String(fields.agent),
        ...(prior ?? {}),
        ...(typeof fields.job === "string" ? { job: fields.job } : {}),
        status: typeof fields.status === "string" ? fields.status : (prior?.status ?? "running"),
        ...(fields.usage ? { usage: fields.usage } : {}),
      });
      return { run: { id } };
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { runs, calls, request };
}

function engineDir(home: string, names: string[]) {
  const dir = join(home, "engines");
  mkdirSync(dir, { recursive: true });
  for (const name of names) writeFileSync(join(dir, name), "#!/bin/sh\n", { mode: 0o755 });
  return dir;
}

test("a check files each due routine's run before its session starts, and the session closes it", async (t) => {
  const home = tempHome(t);
  const office = fakeOffice([
    routine(),
    routine({ agent: "x", routine: "weekly-posts", due: false }),
    routine({ agent: "writing", routine: "weekly-draft" }),
  ]);
  const briefs: string[] = [];
  const start: StartSession = async (bin, args, { onStart }) => {
    onStart(999_999);
    const brief = String(args[1]);
    briefs.push(brief);
    const id = /id `([^`]+)`/.exec(brief)?.[1] ?? "";
    // The run was filed before the session started.
    assert.equal(office.runs.get(id)?.status, "running");
    await office.request("POST", "/runs", { id, agent: "any", status: "done" });
    return { code: 0, stdout: "", timedOut: false };
  };
  const result = await runDueRoutines({
    home,
    config,
    installed: ["claude"],
    path: engineDir(home, ["claude"]),
    request: office.request,
    start,
    alive: () => true,
  });
  assert.deepEqual(result.started.map((s) => `${s.agent}/${s.routine}:${s.status}`).sort(), [
    "routine/weekly-review:done",
    "writing/weekly-draft:done",
  ]);
  assert.equal(briefs.length, 2, "the routine that isn't due starts nothing");
  const filed = office.calls.filter((c) => c.method === "POST" && c.body && typeof c.body === "object" && "job" in c.body);
  assert.deepEqual(filed.map((c) => (c.body && typeof c.body === "object" && "job" in c.body ? c.body.job : "")).sort(), [
    "weekly-draft",
    "weekly-review",
  ]);
});

test("a session that ends without closing its run gets it closed as failed, and a dead one is closed on the next check", async (t) => {
  const home = tempHome(t);
  const office = fakeOffice([routine()]);
  const start: StartSession = async (_bin, _args, { onStart }) => {
    onStart(4242);
    return { code: 1, stdout: "", timedOut: false };
  };
  const first = await runDueRoutines({
    home,
    config,
    installed: ["codex"],
    path: engineDir(home, ["codex"]),
    request: office.request,
    start,
    alive: () => true,
  });
  assert.equal(first.started[0]?.status, "failed");
  assert.equal([...office.runs.values()][0]?.status, "failed");

  // A run whose session died with this machine (a reboot) is closed on the next check.
  writeFileSync(
    routinePaths(home).state,
    JSON.stringify({ runs: [{ id: "orphan", agent: "routine", routine: "weekly-review", pid: 4243, startedAt: "2026-01-01T00:00:00Z" }] }),
  );
  office.runs.set("orphan", { agent: "routine", status: "running" });
  const quietOffice = { ...office, request: office.request };
  const second = await runDueRoutines({
    home,
    config,
    installed: ["codex"],
    path: engineDir(home, ["codex"]),
    request: quietOffice.request,
    start: async () => ({ code: 0, stdout: "", timedOut: false }),
    alive: (pid) => pid !== 4243,
    now: () => Date.now(),
  });
  assert.deepEqual(second.closedOrphans, ["orphan"]);
  assert.equal(office.runs.get("orphan")?.status, "failed");
});

test("nothing starts when routines are off or no engine is on PATH, and --only runs one routine even when not due", async (t) => {
  const home = tempHome(t);
  const office = fakeOffice([routine({ due: false })]);
  let started = 0;
  const start: StartSession = async (_bin, args) => {
    started++;
    const id = /id `([^`]+)`/.exec(String(args.at(-1)))?.[1] ?? "";
    await office.request("POST", "/runs", { id, agent: "routine", status: "done" });
    return { code: 0, stdout: "", timedOut: false };
  };
  const none = await runDueRoutines({
    home,
    config,
    installed: ["codex"],
    path: join(home, "empty"),
    request: office.request,
    start,
    only: "routine/weekly-review",
  });
  assert.match(none.skipped ?? "", /no engine/);
  const forced = await runDueRoutines({
    home,
    config,
    installed: ["codex"],
    path: engineDir(home, ["codex"]),
    request: office.request,
    start,
    only: "routine/weekly-review",
  });
  assert.equal(forced.started[0]?.status, "done");
  assert.equal(started, 1);
  writeRoutineSettings(home, { enabled: false, engine: null, allowedTools: [] });
  const off = await runDueRoutines({
    home,
    config,
    installed: ["codex"],
    path: engineDir(home, ["codex"]),
    request: office.request,
    start,
  });
  assert.match(off.skipped ?? "", /off/);
  assert.equal(started, 1);
});

test("while a check runs, the schedule is never reloaded (it would stop that check's sessions), except by uninstall", (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, ".agent-economy"), { recursive: true });
  // This test process stands in for a running check.
  writeFileSync(routinePaths(home).lock, String(process.pid));
  const calls: string[] = [];
  const notes: string[] = [];
  const exec = (bin: string, args: readonly string[]) => {
    calls.push([bin, ...args].join(" "));
    return { code: 0, output: "" };
  };
  const plist = routinePaths(home).plist;
  applySchedule({ home, applied: [], force: true, platform: "launchd", exec, log: (line) => notes.push(line) });
  assert.deepEqual(calls, []);
  assert.match(notes.join("\n"), /a routine check is running/);
  install({ home, engines: ["claude"], api: API, log: quiet });
  if (schedulePlatform() === "launchd") assert.ok(!existsSync(plist), "install leaves the schedule files alone during a check");
});

test("a second check waits out a running one; a lock left by a dead check is taken over", async (t) => {
  const home = tempHome(t);
  const office = fakeOffice([]);
  mkdirSync(join(home, ".agent-economy"), { recursive: true });
  writeFileSync(routinePaths(home).lock, String(process.pid));
  const held = await runDueRoutines({ home, config, installed: ["codex"], path: engineDir(home, ["codex"]), request: office.request });
  assert.match(held.skipped ?? "", /another check/);
  writeFileSync(routinePaths(home).lock, "999999999");
  const taken = await runDueRoutines({ home, config, installed: ["codex"], path: engineDir(home, ["codex"]), request: office.request });
  assert.equal(taken.skipped, undefined);
  assert.ok(!existsSync(routinePaths(home).lock), "released after the check");
});

test("when the back office can't be read after a session ends, the run is handed to the next check, which closes it", async (t) => {
  const home = tempHome(t);
  const office = fakeOffice([routine()]);
  let offline = false;
  const request = async (method: string, path: string, body?: unknown) => {
    if (offline) throw new Error("offline");
    return office.request(method, path, body);
  };
  const start: StartSession = async (_bin, _args, { onStart }) => {
    onStart(5151);
    offline = true; // the same network drop that broke the session breaks the check's read
    return { code: 1, stdout: "", timedOut: false };
  };
  const first = await runDueRoutines({
    home,
    config,
    installed: ["codex"],
    path: engineDir(home, ["codex"]),
    request,
    start,
    alive: () => true,
  });
  assert.equal(first.started[0]?.status, "unknown");
  const id = first.started[0]?.runId ?? "";
  assert.equal(office.runs.get(id)?.status, "running");
  offline = false;
  const second = await runDueRoutines({
    home,
    config,
    installed: ["codex"],
    path: engineDir(home, ["codex"]),
    request,
    start: async () => ({ code: 0, stdout: "", timedOut: false }),
    alive: (pid) => pid !== 5151,
  });
  assert.deepEqual(second.closedOrphans, [id]);
  assert.equal(office.runs.get(id)?.status, "failed");
});
