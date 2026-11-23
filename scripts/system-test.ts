// `npm run test:system`: a new user's first session, end to end, on this machine.
//
//   1. Starts the back office with `wrangler dev` and a throwaway local D1.
//   2. Seeds it and connects a throwaway HOME through setup's own join path
//      (`runSetup` with --join), so the kit installs exactly as it would for a user.
//   3. Checks what install wrote: the `mirror` entry in ~/.claude.json carries the
//      kit token header, the file is owner-only, and that entry, as written,
//      reaches the MCP tools. The installed SessionStart hook loads memory.
//   4. Runs real `claude -p` sessions with HOME set to the throwaway home and
//      `--setting-sources user`: no `--mcp-config`, no `--settings`, no header
//      of the test's own. Everything they get comes from what the kit installed.
//   5. Runs a department job and checks its run was filed first, then updated
//      with the same id, and that no second run was opened.
//
// Claude Code keeps its sign-in in the macOS keychain, tied to the real home,
// so a throwaway HOME is signed out. Set CLAUDE_CODE_OAUTH_TOKEN (from
// `claude setup-token`) or ANTHROPIC_API_KEY to run the model steps. Without
// one, the session still starts (so the MCP connection and the hook are
// checked from its init event and the memory log), and the model steps are
// reported as not run, and the script exits 2. `--skip-claude` skips every
// claude step on purpose and exits 0 after the rest pass.
//
// Options: --skip-claude, --keep (leave the temp directory), --model NAME.
// Synthetic data only; nothing touches your real ~/.claude, ~/.codex or ~/.agent-economy.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readConfig } from "../kit/lib/config.ts";
import { isArray, isRecord, parseJson } from "../kit/lib/json.ts";
import { seedPayload } from "../kit/lib/persona.ts";
import { seed, waitForHealth } from "./setup/owner-api.ts";
import { generateOwnerKey, hashOwnerKey, runSetup } from "./setup/run.ts";
import { spawnRunner } from "./setup/runner.ts";

const { values } = parseArgs({
  options: {
    "skip-claude": { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
    model: { type: "string" },
  },
});

const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wranglerBin = join(repoDir, "node_modules", ".bin", "wrangler");
const config = join(repoDir, "worker", "wrangler.jsonc");

type Outcome = "pass" | "fail" | "not run";
const results: Array<{ check: string; outcome: Outcome; detail: string }> = [];
const record = (check: string, outcome: Outcome, detail = "") => {
  results.push({ check, outcome, detail });
  console.log(`  ${outcome === "pass" ? "PASS" : outcome === "fail" ? "FAIL" : "NOT RUN"}  ${check}${detail ? `: ${detail}` : ""}`);
};
const check = (name: string, ok: boolean, detail = "") => {
  record(name, ok ? "pass" : "fail", detail);
  return ok;
};

/** Follows object keys and array indexes; undefined when the path does not exist. */
function at(value: unknown, ...path: ReadonlyArray<string | number>): unknown {
  let current = value;
  for (const key of path)
    current = typeof key === "number" ? (isArray(current) ? current[key] : undefined) : isRecord(current) ? current[key] : undefined;
  return current;
}
const text = (value: unknown) => (typeof value === "string" ? value : "");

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
function run(command: string, args: readonly string[], { cwd, env, input }: { cwd: string; env: NodeJS.ProcessEnv; input?: string }) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
    const child = spawn(command, [...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("error", (error) => done({ code: 127, stdout, stderr: stderr + error.message }));
    child.on("close", (code) => done({ code: code ?? 1, stdout, stderr }));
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

/** The events of a `claude -p --output-format stream-json` run. */
function streamEvents(stdout: string): unknown[] {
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
/** Every tool call in a stream, in order, the subagents' included. */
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
/** The text of the tool result answering `toolUseId`. */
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

async function main() {
  const temp = mkdtempSync(join(tmpdir(), "agent-economy-system-"));
  const home = join(temp, "home");
  const work = join(temp, "work");
  const state = join(temp, "wrangler-state");
  for (const dir of [home, work, state]) mkdirSync(dir, { recursive: true });
  let worker: ChildProcess | undefined;
  let workerLog = "";
  console.log(`agent-economy system test (temp directory ${temp})`);
  try {
    // ------------------------------------------------------------ 1. back office
    const ownerKey = generateOwnerKey();
    const envFile = join(temp, "dev.vars");
    writeFileSync(envFile, `OWNER_KEY_HASH=${hashOwnerKey(ownerKey)}\n`, { mode: 0o600 });
    const baseEnv = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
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
      { join: true, dryRun: false, resetOwnerKey: false, engines: ["claude"], api },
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

    // --------------------------------------------------- 3. what install wrote
    const kit = readConfig(home);
    if (!kit) {
      record("kit token saved", "fail");
      return;
    }
    record("kit token saved", "pass");
    const claudeJsonPath = join(home, ".claude.json");
    const claudeJson = parseJson(readFileSync(claudeJsonPath, "utf8"));
    const entry = at(claudeJson, "mcpServers", "mirror");
    const authorization = text(at(entry, "headers", "Authorization"));
    check("~/.claude.json mirror entry points at the back office", at(entry, "url") === `${api}/mcp`, text(at(entry, "url")));
    check("~/.claude.json mirror entry carries the kit token header", authorization === `Bearer ${kit.accessToken}`);
    check("~/.claude.json is owner-only (0600)", (statSync(claudeJsonPath).mode & 0o777) === 0o600);
    const cache = parseJson(readFileSync(join(home, ".claude", "mcp-needs-auth-cache.json"), "utf8"));
    check(
      "the cached needs-auth entry for mirror is cleared, others kept",
      isRecord(cache) && !("mirror" in cache) && "synthetic-other" in cache,
    );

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

    // A fresh Mirror pins nothing but the persona, which the hook leaves to CLAUDE.md. So, as a new user would:
    // an agent proposes a pinned preference, and the owner approves it on the approval page (signed in with the key).
    const marker = `Synthetic system-test preference ${randomBytes(4).toString("hex")}`;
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
    const proposalId = text(at(proposed, "proposal", "id"));
    const login = await fetch(`${api}/login`, {
      method: "POST",
      redirect: "manual",
      headers: { origin: api, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ key: ownerKey, returnTo: "/" }).toString(),
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const decided = await fetch(`${api}/v1/mirror/inbox/${proposalId}/decision`, {
      method: "POST",
      headers: { cookie, origin: api, "content-type": "application/json" },
      body: JSON.stringify({ decision: "approve" }),
    });
    check("the owner approves a pinned memory an agent proposed", proposalId !== "" && decided.status === 200, `HTTP ${decided.status}`);

    // The installed SessionStart hook, run as Claude Code runs it: the command line from settings.json, through a shell.
    const settings = parseJson(readFileSync(join(home, ".claude", "settings.json"), "utf8"));
    const hookLine = text(at(settings, "hooks", "SessionStart", 0, "hooks", 0, "command"));
    const hooked = await run("/bin/sh", ["-c", hookLine], {
      cwd: work,
      env: { PATH: process.env.PATH, HOME: home },
      input: JSON.stringify({ session_id: "system-test-hook", cwd: work, hook_event_name: "SessionStart", source: "startup" }),
    });
    const injected = text(at(parseJson(hooked.stdout || "{}"), "hookSpecificOutput", "additionalContext"));
    check("the installed SessionStart hook loads pinned memory", injected.includes(marker), `${injected.length} characters`);

    // ------------------------------------------------------- 4. claude -p
    const injectedFor = async (sessionId: string) => {
      const log = at(await kitCall("GET", "/memory-log?op=inject&limit=50"), "entries");
      return (
        isArray(log) &&
        log.some(
          (row) => at(row, "sessionId") === sessionId && isArray(at(row, "memoryIds")) && JSON.stringify(at(row, "memoryIds")) !== "[]",
        )
      );
    };
    if (values["skip-claude"]) {
      record("claude -p sessions", "not run", "--skip-claude");
      return;
    }
    const claudeEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: home,
      USER: process.env.USER,
      TMPDIR: process.env.TMPDIR,
      LANG: "en_US.UTF-8",
    };
    for (const name of ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"]) if (process.env[name]) claudeEnv[name] = process.env[name];
    const signedIn = Boolean(claudeEnv.CLAUDE_CODE_OAUTH_TOKEN || claudeEnv.ANTHROPIC_API_KEY);
    const claude = (prompt: string) =>
      run(
        "claude",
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
        { cwd: work, env: claudeEnv },
      );

    const first = await claude(
      "Call the mirror MCP server's list_agents tool and reply with the department names it returns, comma-separated. Do nothing else.",
    );
    const events = streamEvents(first.stdout);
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
      sessionId !== "" && (await injectedFor(sessionId)),
      sessionId,
    );

    const resultEvent = events.find((event) => at(event, "type") === "result");
    const notLoggedIn = /not logged in|\/login/i.test(text(at(resultEvent, "result")));
    if (!signedIn && notLoggedIn) {
      const why =
        "claude -p is signed out in a throwaway HOME (its sign-in is in the macOS keychain); set CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY";
      record("claude -p: the model calls list_agents", "not run", why);
      record("department job: run filed first, then updated with the same id", "not run", why);
      return;
    }
    const listCall = toolUses(events).find((use) => use.name === "mcp__mirror__list_agents");
    check(
      "claude -p: the model calls list_agents and gets the departments",
      listCall !== undefined && /gtm/.test(toolResult(events, listCall.id)),
      text(at(resultEvent, "result")).slice(0, 120),
    );

    // ---------------------------------------------------- 5. a department job
    const job = `system-test-${randomBytes(3).toString("hex")}`;
    const second = await claude(
      `Start a gtm department job named ${job}, following "Starting a department job" in your instructions exactly. ` +
        "The brief: write one sentence of positioning for a synthetic product called Example Widget, then finish the run as done. " +
        "Do nothing else and don't ask questions.",
    );
    const jobEvents = streamEvents(second.stdout);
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
    const startIndex = uses.findIndex((use) => use.name === "Agent" || use.name === "Task");
    const start = uses[startIndex];
    check(
      "department job: the job starts after the run is filed, with the run id in its brief",
      opened !== undefined &&
        start !== undefined &&
        startIndex > uses.indexOf(opened) &&
        JSON.stringify(start.input).includes(runId.slice(0, 8)),
    );
    const later = reports.slice(1);
    check(
      "department job: every later report_run updates the same id",
      later.length > 0 && later.every((use) => use.input.id === runId),
      `${later.length} later report(s)`,
    );
    const runs = at(await kitCall("GET", "/runs?agent=gtm&limit=50"), "runs");
    const forJob = isArray(runs) ? runs.filter((r) => at(r, "job") === job) : [];
    check(
      "department job: one run in the queue, done, with that id",
      forJob.length === 1 && at(forJob[0], "id") === runId && at(forJob[0], "status") === "done",
      `${forJob.length} run(s), status ${text(at(forJob[0], "status"))}`,
    );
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
const failed = results.filter((r) => r.outcome === "fail");
const notRun = results.filter((r) => r.outcome === "not run");
console.log(`\n${results.length - failed.length - notRun.length} passed, ${failed.length} failed, ${notRun.length} not run.`);
if (failed.length) process.exitCode = 1;
else if (notRun.length && !values["skip-claude"]) {
  console.log("Not everything was covered; see NOT RUN above.");
  process.exitCode = 2;
}
