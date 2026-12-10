// `npm run test:system`: a new user's first session, end to end, in every
// harness this machine has: Claude Code, Codex and OpenCode (2 and 1).
//
//   1. Starts the back office with `wrangler dev` and a throwaway local D1.
//      Wrangler's own HOME, config and logs are in the temp directory too.
//   2. Seeds it and connects a throwaway HOME through setup's own join path
//      (`runSetup` with --join and --engines claude,codex,opencode), so the kit
//      installs exactly as it would for a user.
//   3. Checks what install wrote for each engine: the `mirror` entry carries the
//      kit token header, the file is owner-only, and that entry, as written,
//      reaches the MCP tools. The installed SessionStart hook loads memory.
//   4. Runs one real, non-interactive session per harness with HOME set to the
//      throwaway home and nothing of the test's own (no MCP config, header,
//      settings or instructions): `claude -p --setting-sources user`,
//      `codex exec`, `opencode run`. For each it checks that the mirror tools
//      connect, memory was loaded at session start, and the turn was captured.
//   5. Claude Code: a department job, filed first, then updated with the same id,
//      and what it wrote for the owner published as a brief under that run.
//   6. Claude Code: the routine schedule's own check (`mirror routines run`)
//      files a due routine's run, starts a headless session for it, and the
//      department recalls and closes that same run. Install writes the schedule
//      file in the throwaway home but never registers it with launchd or systemd
//      (a throwaway home never is; AGENT_ECONOMY_NO_SCHEDULER=1 keeps the hooks'
//      background sync from doing it either).
//
// What each harness needs (the throwaway home has no harness sign-in of its own):
//   Claude Code  `claude` on PATH, and a sign-in found without asking anyone, in this order
//                (scripts/claude-credential.ts): CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY in the
//                environment; the opt-in macOS Keychain item `agent-economy-system-test`; else the
//                Claude Code signed in on this machine (only its current access token, for this run).
//   The rest are read only from the environment of whoever runs this:
//   Codex        AE_TEST_CODEX_BIN, `codex` on PATH, the ChatGPT app's bundled CLI, or `npx -y @openai/codex`;
//                CODEX_API_KEY (or OPENAI_API_KEY, passed on as CODEX_API_KEY), or AE_TEST_CODEX_AUTH: the
//                path of a Codex auth.json, copied into the throwaway CODEX_HOME.
//   OpenCode     AE_TEST_OPENCODE_BIN or `opencode` on PATH, else `npx -y @opencode/cli` (OpenCode 2) and
//                `npx -y opencode-ai` (OpenCode 1). Its free `opencode/big-pickle` model needs no key; pick
//                another with AE_TEST_OPENCODE_MODEL and that provider's key (ANTHROPIC_API_KEY,
//                OPENAI_API_KEY, OPENROUTER_API_KEY or OPENCODE_API_KEY), which is passed through.
// A harness with no binary, or a model step with no credentials, is reported as
// NOT RUN with the reason, and the run exits 2: it never passes by accident.
// `--skip-claude`, `--skip-codex` and `--skip-opencode` leave one out on purpose.
//
// Codex runs hooks only once they are trusted (`/hooks` in Codex, a one-time
// step for every user). `codex exec` here passes `--dangerously-bypass-hook-trust`,
// Codex's documented one-off stand-in for that step; it changes no config.
//
// Options: --skip-claude, --skip-codex, --skip-opencode, --keep (leave the temp directory), --model NAME (Claude).
// Synthetic data only; nothing touches your real ~/.claude, ~/.codex, ~/.config/opencode or ~/.agent-economy.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readConfig } from "../kit/lib/config.ts";
import { routinePaths, schedulePlatform, writeRoutineSettings } from "../kit/lib/routines.ts";
import { findClaudeCredential, machineSources } from "./claude-credential.ts";
import { isArray, isRecord, parseJson } from "../kit/lib/json.ts";
import { seedPayload } from "../kit/lib/persona.ts";
import { seed, waitForHealth } from "./setup/owner-api.ts";
import { generateOwnerKey, hashOwnerKey, runSetup } from "./setup/run.ts";
import { spawnRunner } from "./setup/runner.ts";

const { values } = parseArgs({
  options: {
    "skip-claude": { type: "boolean", default: false },
    "skip-codex": { type: "boolean", default: false },
    "skip-opencode": { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
    model: { type: "string" },
  },
});

const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wranglerBin = join(repoDir, "node_modules", ".bin", "wrangler");
const config = join(repoDir, "worker", "wrangler.jsonc");
const CHATGPT_CODEX = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
const OPENCODE_FREE_MODEL = "opencode/big-pickle";

type Outcome = "pass" | "fail" | "not run" | "skipped";
const results: Array<{ harness: string; check: string; outcome: Outcome; detail: string }> = [];
let harness = "setup";
const record = (check: string, outcome: Outcome, detail = "") => {
  results.push({ harness, check, outcome, detail });
  const label = { pass: "PASS", fail: "FAIL", "not run": "NOT RUN", skipped: "SKIPPED" }[outcome];
  console.log(`  ${label}  ${check}${detail ? `: ${detail}` : ""}`);
};
const check = (name: string, ok: boolean, detail = "") => {
  record(name, ok ? "pass" : "fail", detail);
  return ok;
};
const section = (name: string) => {
  harness = name;
  console.log(`\n${name}`);
};

/** Follows object keys and array indexes; undefined when the path does not exist. */
function at(value: unknown, ...path: ReadonlyArray<string | number>): unknown {
  let current = value;
  for (const key of path)
    current = typeof key === "number" ? (isArray(current) ? current[key] : undefined) : isRecord(current) ? current[key] : undefined;
  return current;
}
const text = (value: unknown) => (typeof value === "string" ? value : "");
const short = (value: string, length = 160) => value.replace(/\s+/g, " ").trim().slice(0, length);

function freePort() {
  return new Promise<number>((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => done(port));
    });
  });
}

/** Runs a command to completion with the given environment (replacing, not extending, process.env). */
function run(
  command: string,
  args: readonly string[],
  { cwd, env, input, timeoutMs = 600_000 }: { cwd: string; env: NodeJS.ProcessEnv; input?: string; timeoutMs?: number },
) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
    const child = spawn(command, [...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      stderr += `\n(stopped after ${timeoutMs / 1000} s)`;
      child.kill("SIGTERM");
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ code: 127, stdout, stderr: stderr + error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code: code ?? 1, stdout, stderr });
    });
    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();
  });
}

/** An MCP JSON-RPC answer, sent as JSON or as one server-sent event. */
function rpcResult(body: string): unknown {
  const data = body
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("");
  try {
    return at(parseJson(data || body), "result");
  } catch {
    return undefined;
  }
}

/** The JSON objects of a JSON Lines stream (`--output-format stream-json`, `--json`, `--format json`). */
function jsonLines(stdout: string): unknown[] {
  return stdout.split("\n").flatMap((line) => {
    if (!line.trim().startsWith("{")) return [];
    try {
      return [parseJson(line)];
    } catch {
      return [];
    }
  });
}

interface ToolUse {
  id: string;
  name: string;
  input: Record<string, unknown>;
}
/** Every tool call in a Claude stream, in order, the subagents' included. */
function toolUses(events: readonly unknown[]): ToolUse[] {
  return events.flatMap((event) => {
    const content = at(event, "message", "content");
    if (at(event, "type") !== "assistant" || !isArray(content)) return [];
    return content.flatMap((block): ToolUse[] => {
      if (!isRecord(block) || block.type !== "tool_use" || !isRecord(block.input)) return [];
      return [{ id: text(block.id), name: text(block.name), input: block.input }];
    });
  });
}
/** The text of the tool result answering `toolUseId` in a Claude stream. */
function toolResult(events: readonly unknown[], toolUseId: string) {
  for (const event of events) {
    const content = at(event, "message", "content");
    if (at(event, "type") !== "user" || !isArray(content)) continue;
    for (const block of content) {
      if (!isRecord(block) || block.type !== "tool_result" || block.tool_use_id !== toolUseId) continue;
      const parts = isArray(block.content) ? block.content : [block.content];
      return parts.map((part) => (typeof part === "string" ? part : text(at(part, "text")))).join("");
    }
  }
  return "";
}

/** `command -v`, with the given PATH. */
async function onPath(name: string, env: NodeJS.ProcessEnv) {
  const found = await run("/bin/sh", ["-c", `command -v ${name}`], { cwd: repoDir, env, timeoutMs: 10_000 });
  return found.code === 0 ? found.stdout.trim() : "";
}

/**
 * Resolves an npm package's binary through npx, with the real environment (npx's
 * cache is npm's, not a harness's config), so the session itself can then run
 * the binary with the throwaway HOME.
 */
async function viaNpx(pkg: string, bin: string) {
  const found = await run("npx", ["-y", "-p", pkg, "which", bin], { cwd: repoDir, env: process.env, timeoutMs: 300_000 });
  const path = found.stdout.trim().split("\n").pop() ?? "";
  return found.code === 0 && path && existsSync(path) ? path : "";
}

async function versionOf(bin: string, env: NodeJS.ProcessEnv) {
  const result = await run(bin, ["--version"], { cwd: repoDir, env, timeoutMs: 60_000 });
  return short(result.stdout || result.stderr, 60);
}

/** The environment a harness session gets: the throwaway HOME and nothing else of the person running it but PATH, locale and temp dir. */
function sessionEnv(home: string, extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    USER: process.env.USER,
    TMPDIR: process.env.TMPDIR,
    LANG: "en_US.UTF-8",
    // The hooks' background `mirror sync` reinstalls with HOME as the home: never register a throwaway home's schedule with the OS.
    AGENT_ECONOMY_NO_SCHEDULER: "1",
  };
  for (const [name, value] of Object.entries(extra)) if (value) env[name] = value;
  return env;
}

/**
 * The one prompt every harness gets: a tool call, the memory it started with and
 * the persona its instructions file gave it, each visible in the reply.
 */
const SESSION_PROMPT =
  "Call the mirror MCP server's list_agents tool. Then reply with one line: the department names it returns, comma-separated, " +
  "then the system-test codeword from the memory you were given at session start, then the name your instructions give you. Do nothing else.";
/** The persona's name, which only the installed instructions file gives the model. */
const PERSONA = /Employee 0/i;

interface Context {
  api: string;
  home: string;
  work: string;
  temp: string;
  /** A word that appears only in the pinned memory: a model that repeats it saw the session-start memory. */
  codeword: string;
  kitCall: (method: string, path: string, body?: unknown) => Promise<unknown>;
}

/** Whether the back office logged a session-start injection with memories for `sessionId`. */
async function injectedFor(ctx: Context, sessionId: string) {
  const log = at(await ctx.kitCall("GET", "/memory-log?op=inject&limit=200"), "entries");
  return (
    isArray(log) &&
    log.some((row) => at(row, "sessionId") === sessionId && isArray(at(row, "memoryIds")) && JSON.stringify(at(row, "memoryIds")) !== "[]")
  );
}

/**
 * The kinds of the turns captured for `sessionId` (user, assistant, …). Waits a
 * few seconds, since a harness may still be posting when its process exits.
 */
async function capturedFor(ctx: Context, sessionId: string, want: readonly string[]) {
  let kinds: string[] = [];
  for (let attempt = 0; attempt < 10; attempt++) {
    const events = at(await ctx.kitCall("GET", "/events?limit=200&maxChars=200"), "events");
    kinds = isArray(events) ? events.filter((e) => at(e, "sessionId") === sessionId).map((e) => text(at(e, "kind"))) : [];
    if (want.every((kind) => kinds.includes(kind))) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return kinds;
}
const capturedDetail = (kinds: readonly string[]) => (kinds.length ? [...new Set(kinds)].join(", ") : "nothing captured");

// ------------------------------------------------------------------ Claude Code

async function claudeSessions(ctx: Context) {
  section("Claude Code");
  if (values["skip-claude"]) return record("claude -p sessions", "skipped", "--skip-claude");
  const bin = await onPath("claude", process.env);
  if (!bin) return record("claude -p sessions", "not run", "no `claude` on PATH");
  console.log(`  using ${bin} (${await versionOf(bin, process.env)})`);
  const credential = findClaudeCredential(machineSources(bin));
  console.log(credential.found ? `  signed in with ${credential.source}` : `  no Claude sign-in: ${credential.reason}`);
  const env = sessionEnv(ctx.home, credential.found ? credential.env : {});
  const claude = (prompt: string) =>
    run(
      bin,
      [
        "-p",
        prompt,
        "--setting-sources",
        "user",
        "--output-format",
        "stream-json",
        "--verbose",
        // -p mode denies tools it would otherwise ask about; this allows the installed server's tools and subagents.
        "--allowedTools",
        "mcp__mirror",
        "Agent",
        "Task",
        ...(values.model ? ["--model", values.model] : []),
      ],
      { cwd: ctx.work, env },
    );

  const first = await claude(SESSION_PROMPT);
  const events = jsonLines(first.stdout);
  const init = events.find((event) => at(event, "type") === "system" && at(event, "subtype") === "init");
  const sessionId = text(at(init, "session_id"));
  const servers = at(init, "mcp_servers");
  const mirror = isArray(servers) ? servers.find((server) => at(server, "name") === "mirror") : undefined;
  check(
    "claude -p: the mirror server connects from the installed config",
    at(mirror, "status") === "connected",
    text(at(mirror, "status")) || "no init event",
  );
  const initTools = at(init, "tools");
  check(
    "claude -p: the mirror tools are in the session",
    isArray(initTools) && initTools.includes("mcp__mirror__list_agents") && initTools.includes("mcp__mirror__report_run"),
  );
  check(
    "claude -p: the session-start hook injected memory for this session",
    sessionId !== "" && (await injectedFor(ctx, sessionId)),
    sessionId,
  );
  const userCaptured = await capturedFor(ctx, sessionId, ["user"]);
  check("claude -p: the prompt was captured", userCaptured.includes("user"), capturedDetail(userCaptured));

  const resultEvent = events.find((event) => at(event, "type") === "result");
  const notLoggedIn = /not logged in|\/login/i.test(text(at(resultEvent, "result")));
  if (!credential.found && notLoggedIn) {
    const why = `claude -p is signed out in a throwaway HOME: ${credential.reason}`;
    record("claude -p: the model calls list_agents", "not run", why);
    record("claude -p: the model sees the session-start memory and the persona", "not run", why);
    record("claude -p: the reply was captured", "not run", why);
    record("department job: run filed first, then updated with the same id", "not run", why);
    record("scheduled routine: the schedule's check runs a due routine in its own run", "not run", why);
    return;
  }
  const listCall = toolUses(events).find((use) => use.name === "mcp__mirror__list_agents");
  check(
    "claude -p: the model calls list_agents and gets the departments",
    listCall !== undefined && /gtm/.test(toolResult(events, listCall.id)),
    short(text(at(resultEvent, "result")), 120),
  );
  const claudeReply = text(at(resultEvent, "result"));
  check(
    "claude -p: the model sees the session-start memory and the persona",
    claudeReply.includes(ctx.codeword) && PERSONA.test(claudeReply),
    short(claudeReply, 120),
  );
  const captured = await capturedFor(ctx, sessionId, ["user", "assistant"]);
  check("claude -p: the reply was captured", captured.includes("assistant"), capturedDetail(captured));

  // A department job.
  const job = `system-test-${randomBytes(3).toString("hex")}`;
  const second = await claude(
    `Run a gtm department job named ${job}, keeping to "Department jobs" in your instructions. ` +
      "The brief: write one sentence of positioning for a synthetic product called Example Widget, leave it for the owner to read " +
      "later, then finish the run as done. Do nothing else and don't ask questions.",
  );
  const jobEvents = jsonLines(second.stdout);
  const uses = toolUses(jobEvents);
  const reports = uses.filter((use) => use.name === "mcp__mirror__report_run");
  const opened = reports[0];
  const openedRun = opened ? parseJson(toolResult(jobEvents, opened.id) || "{}") : undefined;
  const runId = text(at(openedRun, "run", "id"));
  check(
    "department job: the first report_run files the run (running, no id)",
    opened !== undefined &&
      opened.input.status === "running" &&
      opened.input.id === undefined &&
      opened.input.agent === "gtm" &&
      runId !== "",
    runId,
  );
  // How the job runs is the model's choice (a subagent, or the role taken on inline), so this checks the outcome: the
  // department's work comes after the run is filed, and a subagent, if one was started, got the run id in its brief.
  const filedAt = opened === undefined ? -1 : uses.indexOf(opened);
  const startIndex = uses.findIndex((use) => use.name === "Agent" || use.name === "Task");
  const start = uses[startIndex];
  const firstDepartmentCall = uses.findIndex((use) => use.name.startsWith("mcp__mirror__") && use.input.as === "gtm");
  check(
    "department job: the job starts after the run is filed, and a subagent's brief carries the run id",
    filedAt >= 0 &&
      (start === undefined || (startIndex > filedAt && JSON.stringify(start.input).includes(runId.slice(0, 8)))) &&
      (firstDepartmentCall === -1 || firstDepartmentCall > filedAt),
    start === undefined ? "inline (no subagent)" : `subagent ${start.name}`,
  );
  const later = reports.slice(1);
  check(
    "department job: every later report_run updates the same id",
    later.length > 0 && later.every((use) => use.input.id === runId),
    `${later.length} later report(s): ${later.map((use) => `${text(use.input.id) === runId ? "same id" : `id ${text(use.input.id) || "none"}`} ${text(use.input.status)} job ${text(use.input.job) || "none"}`).join("; ")}`,
  );
  const runs = at(await ctx.kitCall("GET", "/runs?agent=gtm&limit=50"), "runs");
  const forJob = isArray(runs) ? runs.filter((r) => at(r, "job") === job) : [];
  check(
    "department job: one run in the queue, done, with that id",
    forJob.length === 1 && at(forJob[0], "id") === runId && at(forJob[0], "status") === "done",
    `${forJob.length} run(s), status ${text(at(forJob[0], "status"))}`,
  );
  // The department's memory calls carry the run id from its brief, and the memory log files them under that run.
  const RUN_TIED = [
    "recall",
    "remember",
    "update_memory",
    "forget_memory",
    "propose_change",
    "ask_department",
    "answer_department",
    "log_missed",
  ];
  const departmentCalls = uses.filter((use) => RUN_TIED.some((name) => use.name === `mcp__mirror__${name}`) && use.input.as === "gtm");
  check(
    "department job: the department's mirror calls pass the run id as runId",
    runId !== "" && departmentCalls.length > 0 && departmentCalls.every((use) => use.input.runId === runId),
    `${departmentCalls.length} call(s): ${departmentCalls.map((use) => `${use.name.replace("mcp__mirror__", "")} ${text(use.input.runId) === runId ? "same run" : `runId ${text(use.input.runId) || "none"}`}`).join("; ")}`,
  );
  const tied = runId ? at(await ctx.kitCall("GET", `/memory-log?runId=${encodeURIComponent(runId)}&limit=200`), "entries") : [];
  check(
    "department job: the memory log shows the department's activity under that run",
    isArray(tied) &&
      tied.length > 0 &&
      tied.every((entry) => at(entry, "runId") === runId) &&
      tied.some((entry) => at(entry, "agent") === "gtm"),
    `${isArray(tied) ? tied.length : 0} entr(ies): ${isArray(tied) ? tied.map((entry) => `${text(at(entry, "op"))} by ${text(at(entry, "agent")) || "?"}`).join(", ") : ""}`,
  );
  // What a job writes for the owner reaches them as a brief under the run: the outcome, however the model chose to get there.
  const briefs = runId ? at(await ctx.kitCall("GET", `/briefs?runId=${encodeURIComponent(runId)}&limit=10`), "briefs") : [];
  check(
    "department job: what it wrote for the owner is a brief under that run, listed with the run's status",
    isArray(briefs) &&
      briefs.length > 0 &&
      briefs.every((brief) => at(brief, "runId") === runId && at(brief, "agent") === "gtm") &&
      briefs.some((brief) => /widget/i.test(`${text(at(brief, "title"))} ${text(at(brief, "body"))}`)) &&
      briefs.every((brief) => at(brief, "runStatus") === "done"),
    `${isArray(briefs) ? briefs.length : 0} brief(s): ${isArray(briefs) ? briefs.map((brief) => `${text(at(brief, "kind"))} “${short(text(at(brief, "title")), 60)}”`).join("; ") : ""}`,
  );
  // A thread link is optional, and may land after the department has finished: adding it then must not reopen the run.
  const finishedAt = text(at(forJob[0], "finishedAt"));
  const lateLink = "https://example.com/system-test/late-link";
  const linked = at(await ctx.kitCall("POST", "/runs", { id: runId, agent: "gtm", threadUrl: lateLink }), "run");
  check(
    "department job: a link-only update after done keeps the run done, with the same finishedAt",
    runId !== "" &&
      finishedAt !== "" &&
      at(linked, "status") === "done" &&
      at(linked, "finishedAt") === finishedAt &&
      at(linked, "threadUrl") === lateLink &&
      at(linked, "summary") === at(forJob[0], "summary"),
    `status ${text(at(linked, "status"))}, finishedAt ${text(at(linked, "finishedAt")) || "none"} (was ${finishedAt || "none"})`,
  );

  await scheduledRoutine(ctx, env);
}

/** What the OS schedule runs every hour: `mirror routines run`, from the installed kit, starting a real headless session. */
async function scheduledRoutine(ctx: Context, env: NodeJS.ProcessEnv) {
  const target = "routine/weekly-review";
  writeRoutineSettings(ctx.home, { enabled: true, engine: "claude", allowedTools: [] });
  const cli = join(ctx.home, ".agent-economy", "kit", "bin", "mirror.ts");
  const due = await run(process.execPath, ["--experimental-strip-types", "--no-warnings", cli, "due"], { cwd: ctx.work, env });
  check("mirror due: the seeded weekly review is due", due.code === 0 && due.stdout.includes(target), short(due.stdout || due.stderr, 160));
  const check1 = await run(process.execPath, ["--experimental-strip-types", "--no-warnings", cli, "routines", "run", "--only", target], {
    cwd: ctx.work,
    env,
    timeoutMs: 900_000,
  });
  const runs = at(await ctx.kitCall("GET", "/runs?agent=routine&limit=20"), "runs");
  const forRoutine = isArray(runs) ? runs.filter((r) => at(r, "job") === "weekly-review") : [];
  const runId = text(at(forRoutine[0], "id"));
  check(
    "scheduled routine: the check filed one run and the session closed it (done or a question)",
    forRoutine.length === 1 && ["done", "needs_decision"].includes(text(at(forRoutine[0], "status"))),
    `${forRoutine.length} run(s), status ${text(at(forRoutine[0], "status"))}; ${short(check1.stdout || check1.stderr, 160)}`,
  );
  const tied = runId ? at(await ctx.kitCall("GET", `/memory-log?runId=${encodeURIComponent(runId)}&limit=200`), "entries") : [];
  check(
    "scheduled routine: the department recalled its namespace under that run",
    isArray(tied) && tied.some((entry) => at(entry, "op") === "recall" && at(entry, "agent") === "routine" && at(entry, "runId") === runId),
    `${isArray(tied) ? tied.length : 0} entr(ies)`,
  );
  const again = await run(process.execPath, ["--experimental-strip-types", "--no-warnings", cli, "routines", "run"], {
    cwd: ctx.work,
    env,
  });
  const after = at(await ctx.kitCall("GET", "/runs?agent=routine&limit=20"), "runs");
  check(
    "scheduled routine: the next hourly check starts nothing for a routine that just ran",
    isArray(after) && after.filter((r) => at(r, "job") === "weekly-review").length === forRoutine.length,
    short(again.stdout || again.stderr, 160),
  );
}

// ------------------------------------------------------------------------ Codex

async function codexBinary() {
  const fromEnv = process.env.AE_TEST_CODEX_BIN;
  if (fromEnv) return existsSync(fromEnv) ? fromEnv : "";
  return (
    (await onPath("codex", process.env)) || (existsSync(CHATGPT_CODEX) ? CHATGPT_CODEX : "") || (await viaNpx("@openai/codex", "codex"))
  );
}

async function codexSession(ctx: Context) {
  section("Codex");
  if (values["skip-codex"]) return record("codex exec session", "skipped", "--skip-codex");
  const bin = await codexBinary();
  if (!bin)
    return record(
      "codex exec session",
      "not run",
      "no Codex binary (AE_TEST_CODEX_BIN, `codex` on PATH, the ChatGPT app or npx @openai/codex)",
    );
  const codexHome = join(ctx.home, ".codex");
  const apiKey = process.env.CODEX_API_KEY || process.env.OPENAI_API_KEY;
  const authFile = process.env.AE_TEST_CODEX_AUTH;
  if (authFile) {
    if (!existsSync(authFile)) return record("codex exec session", "fail", `AE_TEST_CODEX_AUTH points at a missing file`);
    copyFileSync(authFile, join(codexHome, "auth.json"));
    chmodSync(join(codexHome, "auth.json"), 0o600);
  }
  const signedIn = Boolean(apiKey || authFile);
  const env = sessionEnv(ctx.home, { CODEX_HOME: codexHome, CODEX_API_KEY: apiKey });
  console.log(`  using ${bin} (${await versionOf(bin, env)})`);

  // Codex reads the installed entry: its URL and the kit token header.
  const listed = await run(bin, ["mcp", "list", "--json"], { cwd: ctx.work, env, timeoutMs: 60_000 });
  let servers: unknown;
  try {
    servers = parseJson(listed.stdout);
  } catch {
    servers = undefined;
  }
  const mirror = isArray(servers) ? servers.find((server) => at(server, "name") === "mirror") : undefined;
  check(
    "codex mcp list: Codex reads the installed mirror server with its kit token header",
    at(mirror, "transport", "url") === `${ctx.api}/mcp` && at(mirror, "auth_status") === "bearer_token" && at(mirror, "enabled") === true,
    `${text(at(mirror, "transport", "url")) || short(listed.stderr || listed.stdout, 120)}, auth ${text(at(mirror, "auth_status"))}`,
  );

  const exec = await run(
    bin,
    [
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--ephemeral",
      // Codex's documented one-off stand-in for trusting the hooks with /hooks; it changes no config.
      "--dangerously-bypass-hook-trust",
      SESSION_PROMPT,
    ],
    { cwd: ctx.work, env, timeoutMs: 300_000 },
  );
  const events = jsonLines(exec.stdout);
  const threadId = text(at(events.find((event) => at(event, "type") === "thread.started") ?? {}, "thread_id"));
  check(
    "codex exec: the session-start hook injected memory for this session",
    threadId !== "" && (await injectedFor(ctx, threadId)),
    threadId,
  );
  const userCaptured = await capturedFor(ctx, threadId, ["user"]);
  check("codex exec: the prompt was captured", userCaptured.includes("user"), capturedDetail(userCaptured));

  const failed = events.find((event) => at(event, "type") === "turn.failed");
  const unauthorized = /401|unauthori[sz]ed|not logged in|login/i.test(text(at(failed, "error", "message")));
  if (!signedIn && (unauthorized || failed)) {
    const why = "the throwaway CODEX_HOME is signed out; set CODEX_API_KEY (or OPENAI_API_KEY), or AE_TEST_CODEX_AUTH to an auth.json";
    record("codex exec: the model calls the mirror list_agents tool", "not run", why);
    record("codex exec: the model sees the session-start memory and the persona", "not run", why);
    record("codex exec: the reply was captured", "not run", why);
    return;
  }
  const items = events.filter((event) => at(event, "type") === "item.completed").map((event) => at(event, "item"));
  const call = items.find(
    (item) => at(item, "type") === "mcp_tool_call" && at(item, "server") === "mirror" && at(item, "tool") === "list_agents",
  );
  check(
    "codex exec: the model calls the mirror list_agents tool and gets the departments",
    call !== undefined && at(call, "status") === "completed" && /gtm/.test(JSON.stringify(at(call, "result") ?? "")),
    call
      ? `status ${text(at(call, "status"))}`
      : short(text(at(failed, "error", "message")) || exec.stderr, 160) || "no mcp_tool_call item",
  );
  const reply = items
    .filter((item) => at(item, "type") === "agent_message")
    .map((item) => text(at(item, "text")))
    .join(" ");
  check(
    "codex exec: the model sees the session-start memory and the persona",
    reply.includes(ctx.codeword) && PERSONA.test(reply),
    short(reply, 120),
  );
  const captured = await capturedFor(ctx, threadId, ["user", "assistant"]);
  check("codex exec: the reply was captured", captured.includes("assistant"), capturedDetail(captured));
}

// --------------------------------------------------------------------- OpenCode

interface OpenCodeBuild {
  label: string;
  bin: string;
  major: number;
}

async function opencodeBuilds(): Promise<OpenCodeBuild[] | string> {
  const fromEnv = process.env.AE_TEST_OPENCODE_BIN || (await onPath("opencode", process.env));
  const candidates = fromEnv
    ? [fromEnv]
    : [await viaNpx("@opencode/cli", "opencode"), await viaNpx("opencode-ai", "opencode")].filter((path) => path !== "");
  if (!candidates.length) return "no OpenCode binary (AE_TEST_OPENCODE_BIN, `opencode` on PATH, or npx @opencode/cli / opencode-ai)";
  const builds: OpenCodeBuild[] = [];
  for (const bin of candidates) {
    const version = await versionOf(bin, process.env);
    const major = Number(/(\d+)\.\d+\.\d+/.exec(version)?.[1] ?? "0");
    builds.push({ label: `OpenCode ${version.replace(/^opencode\s*/i, "") || "?"}`, bin, major });
  }
  return builds;
}

/** The calls to the mirror server's list_agents in an `opencode run --format json` stream, and their output. */
function opencodeListAgents(events: readonly unknown[]) {
  return events.flatMap((event) => {
    if (at(event, "type") !== "tool_use") return [];
    const part = at(event, "part");
    const tool = text(at(part, "tool"));
    const input = JSON.stringify(at(part, "state", "input") ?? "");
    // OpenCode 1 exposes MCP tools as `<server>_<tool>`; OpenCode 2's Code Mode calls them from code, as
    // `tools.<server>.<tool>(` or `tools["<server>"]["<tool>"](` (its quotes are escaped here: the input is JSON).
    const isList =
      tool === "mirror_list_agents" ||
      (tool === "execute" && /\bmirror(?:\\?["'`]\])?(?:\.|\[\\?["'`])list_agents(?:\\?["'`]\])?\s*\(/.test(input));
    return isList ? [{ status: text(at(part, "state", "status")), output: JSON.stringify(at(part, "state", "output") ?? "") }] : [];
  });
}

async function opencodeSession(ctx: Context, build: OpenCodeBuild) {
  section(build.label);
  const model = process.env.AE_TEST_OPENCODE_MODEL || OPENCODE_FREE_MODEL;
  // OpenCode 1 and 2 keep incompatible databases in the same data directory, so each gets its own (its data, not its config).
  const data = join(ctx.temp, `opencode-${build.major}`);
  const env = sessionEnv(ctx.home, {
    XDG_DATA_HOME: join(data, "data"),
    XDG_STATE_HOME: join(data, "state"),
    XDG_CACHE_HOME: join(data, "cache"),
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    OPENCODE_API_KEY: process.env.OPENCODE_API_KEY,
  });
  console.log(`  using ${build.bin} with model ${model}${model === OPENCODE_FREE_MODEL ? " (free, no key needed)" : ""}`);
  const prompt = SESSION_PROMPT;
  const args =
    build.major >= 2
      ? // --standalone: a private server for this run, not OpenCode 2's background service; --auto approves tool calls, as -p's --allowedTools does.
        ["run", "--standalone", "--auto", "--format", "json", "-m", model, prompt]
      : ["run", "--format", "json", "-m", model, prompt];
  const session = await run(build.bin, args, { cwd: ctx.work, env, timeoutMs: 300_000 });
  const events = jsonLines(session.stdout);
  const sessionId = text(at(events.find((event) => text(at(event, "sessionID"))) ?? {}, "sessionID"));
  if (!sessionId) {
    record("opencode run: a session ran", "fail", short(session.stderr || session.stdout, 240) || `exit ${session.code}`);
    return;
  }
  const calls = opencodeListAgents(events);
  check(
    "opencode run: the mirror tools connect and list_agents returns the departments",
    calls.some((call) => call.status === "completed" && /gtm/.test(call.output)),
    calls.length ? calls.map((call) => call.status).join(", ") : "no list_agents call",
  );
  check("opencode run: the plugin injected memory for this session", await injectedFor(ctx, sessionId), sessionId);
  const reply = events
    .filter((event) => at(event, "type") === "text")
    .map((event) => text(at(event, "part", "text")))
    .join(" ");
  check(
    "opencode run: the model sees the session-start memory and the persona",
    reply.includes(ctx.codeword) && PERSONA.test(reply),
    short(reply, 120),
  );
  const captured = await capturedFor(ctx, sessionId, ["user", "assistant"]);
  check(
    "opencode run: the prompt and the reply were captured",
    captured.includes("user") && captured.includes("assistant"),
    capturedDetail(captured),
  );
}

async function opencodeSessions(ctx: Context) {
  if (values["skip-opencode"]) {
    section("OpenCode");
    return record("opencode run session", "skipped", "--skip-opencode");
  }
  const builds = await opencodeBuilds();
  if (typeof builds === "string") {
    section("OpenCode");
    return record("opencode run session", "not run", builds);
  }
  for (const build of builds) await opencodeSession(ctx, build);
}

// ------------------------------------------------------------------------- main

async function main() {
  const temp = mkdtempSync(join(tmpdir(), "agent-economy-system-"));
  const home = join(temp, "home");
  const work = join(temp, "work");
  const state = join(temp, "wrangler-state");
  const wranglerHome = join(temp, "wrangler-home");
  for (const dir of [home, work, state, wranglerHome]) mkdirSync(dir, { recursive: true });
  let worker: ChildProcess | undefined;
  let workerLog = "";
  console.log(`agent-economy system test (temp directory ${temp})`);
  section("Back office and install");
  try {
    // ------------------------------------------------------------ 1. back office
    const ownerKey = generateOwnerKey();
    const envFile = join(temp, "dev.vars");
    writeFileSync(envFile, `OWNER_KEY_HASH=${hashOwnerKey(ownerKey)}\n`, { mode: 0o600 });
    // Wrangler keeps preferences and logs under HOME (~/Library/Preferences/.wrangler on macOS): give it the temp directory.
    const baseEnv = {
      ...process.env,
      CI: "1",
      WRANGLER_SEND_METRICS: "false",
      HOME: wranglerHome,
      XDG_CONFIG_HOME: join(wranglerHome, ".config"),
      WRANGLER_LOG_PATH: join(temp, "wrangler-logs"),
    };
    const migrated = await run(wranglerBin, ["d1", "migrations", "apply", "DB", "--local", "--persist-to", state, "--config", config], {
      cwd: repoDir,
      env: baseEnv,
    });
    if (!check("local D1 migrated", migrated.code === 0, migrated.code ? migrated.stderr.slice(-800) : "")) return;
    const port = await freePort();
    const api = `http://127.0.0.1:${port}`;
    worker = spawn(
      wranglerBin,
      ["dev", "--config", config, "--ip", "127.0.0.1", "--port", String(port), "--persist-to", state, "--env-file", envFile, "--local"],
      { cwd: repoDir, env: baseEnv, stdio: ["ignore", "pipe", "pipe"], detached: true },
    );
    worker.stdout?.on("data", (chunk: Buffer) => (workerLog += chunk.toString("utf8")));
    worker.stderr?.on("data", (chunk: Buffer) => (workerLog += chunk.toString("utf8")));
    if (!check("wrangler dev answers /v1/health", await waitForHealth(api, { attempts: 90, delayMs: 1000 }), api)) return;

    // ------------------------------------------------- 2. seed, then setup --join
    const seeded = await seed(api, ownerKey, seedPayload());
    check("starter persona and departments seeded", seeded.seeded, seeded.message);
    // A Claude Code that once failed to sign in to mirror remembers it here; install must clear it.
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(
      join(home, ".claude", "mcp-needs-auth-cache.json"),
      JSON.stringify({ mirror: { timestamp: Date.now() }, "synthetic-other": { timestamp: Date.now() } }),
    );
    const setupLog: string[] = [];
    const joined = await runSetup(
      { join: true, dryRun: false, resetOwnerKey: false, engines: ["claude", "codex", "opencode"], api },
      {
        run: spawnRunner,
        prompt: { ask: async () => api, askSecret: async () => ownerKey },
        log: (line) => setupLog.push(line),
        home,
        repoDir,
        nodeVersion: process.versions.node,
        hostname: "system-test",
        platform: process.platform,
        env: process.env,
        stdoutIsTTY: false,
      },
    );
    if (!check("setup --join connects the throwaway home", joined, joined ? "" : setupLog.slice(-8).join(" | "))) return;
    check(
      "setup tells the owner about Codex's one-time /hooks step",
      setupLog.some((line) => /Codex: .*\/hooks/.test(line)),
    );

    // --------------------------------------------------- 3. what install wrote
    const kit = readConfig(home);
    if (!kit) {
      record("kit token saved", "fail");
      return;
    }
    record("kit token saved", "pass");
    const header = `Bearer ${kit.accessToken}`;
    const ownerOnly = (path: string) => existsSync(path) && (statSync(path).mode & 0o777) === 0o600;

    const claudeJsonPath = join(home, ".claude.json");
    const entry = at(parseJson(readFileSync(claudeJsonPath, "utf8")), "mcpServers", "mirror");
    check("~/.claude.json mirror entry points at the back office", at(entry, "url") === `${api}/mcp`, text(at(entry, "url")));
    check("~/.claude.json mirror entry carries the kit token header", text(at(entry, "headers", "Authorization")) === header);
    check("~/.claude.json is owner-only (0600)", ownerOnly(claudeJsonPath));
    const cache = parseJson(readFileSync(join(home, ".claude", "mcp-needs-auth-cache.json"), "utf8"));
    check(
      "the cached needs-auth entry for mirror is cleared, others kept",
      isRecord(cache) && !("mirror" in cache) && "synthetic-other" in cache,
    );

    const codexToml = join(home, ".codex", "config.toml");
    const toml = existsSync(codexToml) ? readFileSync(codexToml, "utf8") : "";
    check(
      "~/.codex/config.toml [mcp_servers.mirror] has the url and the kit token in http_headers",
      toml.includes(`url = "${api}/mcp"`) && toml.includes(`http_headers = { Authorization = "${header}" }`),
    );
    check("~/.codex/config.toml is owner-only (0600)", ownerOnly(codexToml));

    const opencodeJson = join(home, ".config", "opencode", "opencode.json");
    const opencodeEntry = existsSync(opencodeJson) ? at(parseJson(readFileSync(opencodeJson, "utf8")), "mcp", "mirror") : undefined;
    check(
      "~/.config/opencode/opencode.json mirror entry: remote, kit token header, oauth off",
      at(opencodeEntry, "type") === "remote" &&
        at(opencodeEntry, "url") === `${api}/mcp` &&
        at(opencodeEntry, "headers", "Authorization") === header &&
        at(opencodeEntry, "oauth") === false,
    );
    check("~/.config/opencode/opencode.json is owner-only (0600)", ownerOnly(opencodeJson));
    check("the OpenCode plugin is installed", existsSync(join(home, ".config", "opencode", "plugins", "mirror.ts")));
    const platform = schedulePlatform();
    if (platform) {
      const file = platform === "launchd" ? routinePaths(home).plist : routinePaths(home).timer;
      check(
        `the routine schedule (${platform}) is written, running \`mirror routines run\` from the installed kit`,
        existsSync(file) &&
          readFileSync(platform === "launchd" ? file : routinePaths(home).service, "utf8").includes(
            join(home, ".agent-economy", "kit", "bin", "mirror.ts"),
          ),
      );
    }

    // The installed entry, exactly as written, reaches the tools (what any engine reading it would send).
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    const entryHeaders = at(entry, "headers");
    if (isRecord(entryHeaders))
      for (const [name, value] of Object.entries(entryHeaders)) if (typeof value === "string") headers[name] = value;
    const listed = await fetch(text(at(entry, "url")), {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const tools = at(rpcResult(await listed.text()), "tools");
    const toolNames = isArray(tools) ? tools.map((tool) => text(at(tool, "name"))) : [];
    check(
      "the installed entry lists the mirror tools",
      ["list_agents", "report_run", "recall"].every((name) => toolNames.includes(name)),
      `HTTP ${listed.status}, ${toolNames.length} tools`,
    );

    // A fresh Mirror pins nothing but the persona, which the hook leaves to the instructions file. So, as a new user would:
    // an agent saves a pinned preference, which applies at once (the default), and the owner sees it in their history on
    // the approval page (signed in with the key).
    const codeword = `SYNTH-${randomBytes(3).toString("hex").toUpperCase()}`;
    const marker = `Synthetic system-test preference: the system-test codeword is ${codeword}.`;
    const kitCall = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(`${api}/v1/mirror${path}`, {
        method,
        headers: { authorization: `Bearer ${kit.accessToken}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return parseJson(await response.text());
    };
    const proposed = await kitCall("POST", "/memories", {
      namespace: "self",
      type: "preference",
      body: marker,
      pinned: true,
      source: "system-test",
    });
    const savedId = text(at(proposed, "memory", "id"));
    const login = await fetch(`${api}/login`, {
      method: "POST",
      redirect: "manual",
      headers: { origin: api, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ key: ownerKey, returnTo: "/" }).toString(),
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const history = await fetch(`${api}/v1/mirror/memory-changes?since=${encodeURIComponent("2020-01-01T00:00:00.000Z")}`, {
      headers: { cookie, origin: api },
    });
    const inHistory = history.ok ? (await history.text()).includes(savedId) : false;
    check(
      "a pinned memory an agent saves applies at once and is in the owner's history",
      savedId !== "" && text(at(proposed, "outcome")) === "created" && inHistory,
      `outcome ${text(at(proposed, "outcome")) || "none"}, history HTTP ${history.status}`,
    );

    // The installed SessionStart hooks, run as the engines run them: the command line from their settings, through a shell.
    for (const [name, file] of [
      ["Claude Code", join(home, ".claude", "settings.json")],
      ["Codex", join(home, ".codex", "hooks.json")],
    ] as const) {
      const hookLine = text(at(parseJson(readFileSync(file, "utf8")), "hooks", "SessionStart", 0, "hooks", 0, "command"));
      const hooked = await run("/bin/sh", ["-c", hookLine], {
        cwd: work,
        env: { PATH: process.env.PATH, HOME: home },
        input: JSON.stringify({ session_id: `system-test-hook-${name}`, cwd: work, hook_event_name: "SessionStart", source: "startup" }),
      });
      const injected = text(at(parseJson(hooked.stdout || "{}"), "hookSpecificOutput", "additionalContext"));
      check(`the installed ${name} SessionStart hook loads pinned memory`, injected.includes(codeword), `${injected.length} characters`);
    }

    // ------------------------------------------------------- 4. the harnesses
    const ctx: Context = { api, home, work, temp, codeword, kitCall };
    await claudeSessions(ctx);
    await codexSession(ctx);
    await opencodeSessions(ctx);
  } finally {
    if (worker?.pid) {
      try {
        process.kill(-worker.pid, "SIGTERM");
      } catch {
        worker.kill("SIGTERM");
      }
    }
    if (results.some((r) => r.outcome === "fail") && workerLog)
      console.log(`\nwrangler dev output (last lines):\n${workerLog.split("\n").slice(-20).join("\n")}`);
    if (values.keep) console.log(`Kept ${temp}`);
    else rmSync(temp, { recursive: true, force: true });
  }
}

await main();
const count = (outcome: Outcome) => results.filter((r) => r.outcome === outcome).length;
console.log("\nSummary by harness:");
for (const name of [...new Set(results.map((r) => r.harness))]) {
  const rows = results.filter((r) => r.harness === name);
  const tally = (["pass", "fail", "not run", "skipped"] as const)
    .map((outcome) => [outcome, rows.filter((r) => r.outcome === outcome).length] as const)
    .filter(([, n]) => n > 0)
    .map(([outcome, n]) => `${n} ${outcome}`)
    .join(", ");
  console.log(`  ${name}: ${tally}`);
}
console.log(`\n${count("pass")} passed, ${count("fail")} failed, ${count("not run")} not run, ${count("skipped")} skipped.`);
if (count("fail")) process.exitCode = 1;
else if (count("not run")) {
  console.log("Not everything was covered; see NOT RUN above.");
  process.exitCode = 2;
}
