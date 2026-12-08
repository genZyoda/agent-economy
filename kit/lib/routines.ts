// Department routines that fire on their own. The back office says which
// routines are due (GET /v1/mirror/due) and never runs anything; this is the
// trigger. Install registers one schedule with the operating system (launchd on
// macOS, a systemd user timer on Linux) that runs `mirror routines run` every
// hour and at login. That check is one HTTP call and starts no model unless a
// routine is due. For each due routine it files the run first, then starts one
// headless session of an installed engine with a brief that carries the run
// id, and closes the run as failed if the session ends without closing it.
// launchd and systemd both run a missed hourly check once on wake, so a
// sleeping machine catches up without anyone pressing anything.
import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { mirrorRequest } from "./api.ts";
import { kitPaths, readJson, writeOwnerJson, type KitConfig } from "./config.ts";
import { isRecord } from "./json.ts";
import { ENGINES, type Engine } from "./install.ts";
import { normalizePersona, type Agent } from "./persona.ts";

/** The schedule's name in launchd and systemd. Generic: it names the product, never the person. */
export const SCHEDULE_LABEL = "com.agent-economy.routines";
export const SYSTEMD_UNIT = "agent-economy-routines";
/** How long one routine's session may run before it is stopped and its run closed as failed. */
export const SESSION_TIMEOUT_MS = 45 * 60_000;
/** After a failed run, wait this long before trying the routine again, so a broken routine doesn't burn a session every hour. */
export const FAILED_BACKOFF_MS = 6 * 3600_000;
/** Session logs kept in ~/.agent-economy/routines. */
const KEEP_LOGS = 30;

// ---------------------------------------------------------------------------
// Settings: ~/.agent-economy/routines.json

export interface RoutineSettings {
  /** false: install removes the schedule and `routines run` does nothing. On by default. */
  enabled: boolean;
  /** The engine sessions run in; by default the first installed engine found on this machine. */
  engine: Engine | null;
  /** Extra tools the headless session may use without asking (passed to engines that take an allow list). */
  allowedTools: string[];
}

const TOOL = /^[\w:.*()~/ @-]{1,200}$/;

export function routinePaths(home: string) {
  const { dir } = kitPaths(home);
  return {
    settings: join(dir, "routines.json"),
    /** The PATH directories install saw, so the schedule (which starts with a bare PATH) finds the engines. */
    path: join(dir, "routines-path.json"),
    /** Runs this machine started and the session's process, so a run orphaned by a reboot is closed on the next check. */
    state: join(dir, "routines-state.json"),
    lock: join(dir, "routines.lock"),
    logs: join(dir, "routines"),
    plist: join(home, "Library", "LaunchAgents", `${SCHEDULE_LABEL}.plist`),
    service: join(home, ".config", "systemd", "user", `${SYSTEMD_UNIT}.service`),
    timer: join(home, ".config", "systemd", "user", `${SYSTEMD_UNIT}.timer`),
  };
}

export function readRoutineSettings(home: string): RoutineSettings {
  const raw = readJson(routinePaths(home).settings);
  const record = isRecord(raw) ? raw : {};
  return {
    enabled: record.enabled !== false,
    engine: ENGINES.find((engine) => engine === record.engine) ?? null,
    allowedTools: Array.isArray(record.allowedTools)
      ? record.allowedTools.filter((tool: unknown): tool is string => typeof tool === "string" && TOOL.test(tool))
      : [],
  };
}

export function writeRoutineSettings(home: string, settings: RoutineSettings) {
  writeOwnerJson(home, routinePaths(home).settings, settings);
}

// ---------------------------------------------------------------------------
// The schedule: one OS entry that runs `mirror routines run` hourly and at login

export type SchedulePlatform = "launchd" | "systemd";

export function schedulePlatform(platform: NodeJS.Platform = process.platform): SchedulePlatform | null {
  if (platform === "darwin") return "launchd";
  if (platform === "linux") return "systemd";
  return null;
}

const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** systemd's quoting for one ExecStart word or Environment value. */
const systemdWord = (text: string) => `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;

export interface ScheduleInput {
  home: string;
  /** The node binary to run the kit with (install's own). */
  node: string;
  kitDir: string;
}

const command = ({ node, kitDir }: ScheduleInput) => [
  node,
  "--experimental-strip-types",
  "--no-warnings",
  join(kitDir, "bin", "mirror.ts"),
  "routines",
  "run",
  "--scheduled",
];

/** The files that make up the schedule on a platform, by path. */
export function scheduleFiles(platform: SchedulePlatform, input: ScheduleInput): Record<string, string> {
  const paths = routinePaths(input.home);
  const log = join(paths.logs, "schedule.log");
  if (platform === "launchd") {
    const args = command(input)
      .map((arg) => `    <string>${xml(arg)}</string>`)
      .join("\n");
    return {
      [paths.plist]: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Managed by the agent-economy kit: \`mirror routines off\` removes it. Runs due department routines; starts no model when none is due. -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${SCHEDULE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${xml(input.home)}</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>${xml(kitPaths(input.home).dir)}</string>
  <!-- Every hour at :17, and once at login. A check missed while the Mac slept runs once when it wakes. -->
  <key>StartCalendarInterval</key>
  <dict>
    <key>Minute</key>
    <integer>17</integer>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`,
    };
  }
  return {
    [paths.service]: `# Managed by the agent-economy kit: \`mirror routines off\` removes it.
[Unit]
Description=agent-economy: run due department routines (starts no model when none is due)

[Service]
Type=oneshot
WorkingDirectory=${systemdWord(kitPaths(input.home).dir)}
Environment=${systemdWord(`HOME=${input.home}`)}
ExecStart=${command(input).map(systemdWord).join(" ")}
`,
    [paths.timer]: `# Managed by the agent-economy kit: \`mirror routines off\` removes it.
[Unit]
Description=agent-economy: check for due department routines every hour

[Timer]
OnBootSec=5min
OnCalendar=hourly
# A check missed while the machine was off or asleep runs once when it is back.
Persistent=true
RandomizedDelaySec=5min

[Install]
WantedBy=timers.target
`,
  };
}

/** Every file a schedule may have written, on any platform, so uninstall and `off` can remove them. */
export function allScheduleFiles(home: string) {
  const paths = routinePaths(home);
  return [paths.plist, paths.service, paths.timer];
}

export type Exec = (bin: string, args: readonly string[]) => { code: number; output: string };

/**
 * Tells the OS to (re)load the schedule after its files changed, or to drop it. Only for the real home: a test's or
 * a throwaway home's schedule is written but never registered (AGENT_ECONOMY_NO_SCHEDULER=1 does the same).
 */
export function activateSchedule(platform: SchedulePlatform, action: "load" | "unload", home: string, exec: Exec) {
  const paths = routinePaths(home);
  if (platform === "launchd") {
    const uid = typeof process.getuid === "function" ? process.getuid() : 0;
    const domain = `gui/${uid}`;
    exec("launchctl", ["bootout", `${domain}/${SCHEDULE_LABEL}`]);
    if (action === "unload") return { ok: true, detail: "unloaded" };
    const loaded = exec("launchctl", ["bootstrap", domain, paths.plist]);
    return { ok: loaded.code === 0, detail: loaded.code === 0 ? "loaded" : loaded.output.trim() || `exit ${loaded.code}` };
  }
  if (action === "unload") {
    exec("systemctl", ["--user", "disable", "--now", `${SYSTEMD_UNIT}.timer`]);
    exec("systemctl", ["--user", "daemon-reload"]);
    return { ok: true, detail: "unloaded" };
  }
  const reload = exec("systemctl", ["--user", "daemon-reload"]);
  if (reload.code !== 0) return { ok: false, detail: reload.output.trim() || "systemctl --user is not available" };
  const enabled = exec("systemctl", ["--user", "enable", "--now", `${SYSTEMD_UNIT}.timer`]);
  return { ok: enabled.code === 0, detail: enabled.code === 0 ? "loaded" : enabled.output.trim() || `exit ${enabled.code}` };
}

// ---------------------------------------------------------------------------
// Which engine runs the sessions

/** Common install places for node-based CLIs, searched after PATH and the directories install saw. */
export function wellKnownDirs(home: string) {
  return [
    join(home, ".local", "bin"),
    join(home, ".claude", "local"),
    join(home, ".npm-global", "bin"),
    join(home, ".bun", "bin"),
    join(home, ".volta", "bin"),
    join(home, ".opencode", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];
}

function savedDirs(home: string): string[] {
  const raw = readJson(routinePaths(home).path);
  return isRecord(raw) && Array.isArray(raw.dirs)
    ? raw.dirs.filter((d: unknown): d is string => typeof d === "string" && d.startsWith("/"))
    : [];
}

/** Adds the directories on `path` to the ones the schedule searches (kept, never dropped, at most 100). */
export function rememberPath(home: string, path: string | undefined) {
  const before = savedDirs(home);
  const dirs = [...new Set([...before, ...(path ?? "").split(delimiter).filter((d) => d.startsWith("/"))])].slice(0, 100);
  if (dirs.length !== before.length) writeOwnerJson(home, routinePaths(home).path, { dirs });
}

/** The PATH a check searches: its own, then what install saw, then the usual install places. */
export function runtimePath(home: string, envPath: string | undefined) {
  return [...new Set([...(envPath ?? "").split(delimiter), ...savedDirs(home), ...wellKnownDirs(home)].filter(Boolean))].join(delimiter);
}

/** Finds an executable on a PATH string. */
export function findOnPath(name: string, path: string | undefined): string | undefined {
  for (const dir of (path ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // not here
    }
  }
  return undefined;
}

/** The engine to run routines in: the one the owner chose, else the first installed one with a binary on PATH. */
export function pickEngine(
  installed: readonly Engine[],
  chosen: Engine | null,
  find: (engine: Engine) => string | undefined,
): { engine: Engine; bin: string } | undefined {
  const order = chosen ? [chosen] : ENGINES.filter((engine) => installed.includes(engine));
  for (const engine of order) {
    const bin = find(engine);
    if (bin) return { engine, bin };
  }
  return undefined;
}

/** Claude model names its CLI takes; another engine's model names are left to that engine's own default. */
const CLAUDE_MODEL = /^(sonnet|opus|haiku|fable|claude-[\w.-]+)(\[1m\])?$/;

/** The headless command for one session. Harness differences live here, in install code, never in the brief. */
export function engineArgs(engine: Engine, brief: string, { model, allowedTools }: { model: string; allowedTools: readonly string[] }) {
  switch (engine) {
    case "claude":
      return [
        "-p",
        brief,
        "--output-format",
        "json",
        // -p denies tools it would otherwise ask about: this allows the back office's tools and subagents, plus the owner's extras.
        "--allowedTools",
        "mcp__mirror",
        "Agent",
        "Task",
        ...allowedTools,
        ...(CLAUDE_MODEL.test(model) ? ["--model", model] : []),
      ];
    case "codex":
      return ["exec", "--skip-git-repo-check", brief];
    case "opencode":
      return ["run", brief];
  }
}

/** What a Claude `-p --output-format json` result says the session used, for the run's cost line. */
export function claudeUsage(stdout: string) {
  const line = stdout.trim().split("\n").pop() ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const usage = isRecord(parsed.usage) ? parsed.usage : {};
  const int = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined);
  const modelUsage = isRecord(parsed.modelUsage) ? Object.keys(parsed.modelUsage) : [];
  const result = {
    inputTokens: int(usage.input_tokens),
    outputTokens: int(usage.output_tokens),
    cacheReadTokens: int(usage.cache_read_input_tokens),
    cacheWriteTokens: int(usage.cache_creation_input_tokens),
    costUsd: typeof parsed.total_cost_usd === "number" && parsed.total_cost_usd >= 0 ? parsed.total_cost_usd : undefined,
    model: modelUsage[0]?.slice(0, 120),
  };
  const entries = Object.entries(result).filter(([, value]) => value !== undefined);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

// ---------------------------------------------------------------------------
// The brief: goals and the job's invariants, no harness names

export interface DueRoutine {
  agent: string;
  routine: string;
  cadenceHours: number;
  prompt: string;
  lastRunAt: string | null;
  lastStatus: string | null;
  inFlight: boolean;
  due: boolean;
}

export function parseDue(raw: unknown): DueRoutine[] {
  if (!isRecord(raw) || !Array.isArray(raw.routines)) throw new Error("The back office's due list was not in the expected shape");
  return raw.routines.flatMap((r: unknown): DueRoutine[] => {
    if (!isRecord(r) || typeof r.agent !== "string" || typeof r.routine !== "string" || typeof r.cadenceHours !== "number") return [];
    return [
      {
        agent: r.agent,
        routine: r.routine,
        cadenceHours: r.cadenceHours,
        prompt: typeof r.prompt === "string" ? r.prompt : "",
        lastRunAt: typeof r.lastRunAt === "string" ? r.lastRunAt : null,
        lastStatus: typeof r.lastStatus === "string" ? r.lastStatus : null,
        inFlight: r.inFlight === true,
        due: r.due === true,
      },
    ];
  });
}

/** Why a routine won't start now, or null when it should. */
export function holdReason(routine: DueRoutine, now: number): string | null {
  if (!routine.due) return "not due";
  if (routine.inFlight) return "a run of it is already in flight";
  if (routine.lastStatus === "failed" && routine.lastRunAt && now - Date.parse(routine.lastRunAt) < FAILED_BACKOFF_MS)
    return `its last run failed less than ${FAILED_BACKOFF_MS / 3600_000} hours ago`;
  return null;
}

export function routineBrief(routine: DueRoutine, agent: Agent | undefined, runId: string) {
  const namespace = agent?.namespace ?? routine.agent;
  return [
    `You are the ${routine.agent} department (memory namespace \`${namespace}\`), running your scheduled routine \`${routine.routine}\` (every ${routine.cadenceHours} hours).`,
    "",
    "This session was started by the schedule, not by the owner, and nobody is watching it: work on your own, and never stop to wait for a reply.",
    "",
    `Your run is already filed: id \`${runId}\`. It is this job's one run.`,
    `- Before anything else, \`recall\` the \`${namespace}\` and \`global\` namespaces with \`as: "${routine.agent}"\` and \`runId: "${runId}"\`.`,
    `- Pass \`runId: "${runId}"\` on every mirror call you make for this job, and write with \`as: "${routine.agent}"\`.`,
    "- If there is something for the owner to read, publish it with `publish_brief` under this run.",
    "- Close this same run with `report_run`: `done` with a one-line summary, `failed` with the reason, or `needs_decision` with the exact question. Never open a second run.",
    "- The owner decides inbox items and runs, never this session: anything that needs them goes in `needsDecision`.",
    "",
    "## The routine",
    "",
    routine.prompt || "(The routine has no prompt: close the run as failed and say so.)",
    ...(agent ? ["", "## Your department", "", agent.prompt.trim()] : []),
  ].join("\n");
}

// ---------------------------------------------------------------------------
// One check: run every routine that is due

interface StartedRun {
  id: string;
  agent: string;
  routine: string;
  /** The session's pid; 0 until it has started. */
  pid: number;
  /** The check that filed the run. */
  owner: number;
  startedAt: string;
}

function readState(home: string): StartedRun[] {
  const raw = readJson(routinePaths(home).state);
  if (!isRecord(raw) || !Array.isArray(raw.runs)) return [];
  return raw.runs.flatMap((r: unknown): StartedRun[] =>
    isRecord(r) &&
    typeof r.id === "string" &&
    typeof r.agent === "string" &&
    typeof r.routine === "string" &&
    typeof r.pid === "number" &&
    typeof r.startedAt === "string"
      ? [
          {
            id: r.id,
            agent: r.agent,
            routine: r.routine,
            pid: r.pid,
            owner: typeof r.owner === "number" ? r.owner : 0,
            startedAt: r.startedAt,
          },
        ]
      : [],
  );
}

const writeState = (home: string, runs: readonly StartedRun[]) => writeOwnerJson(home, routinePaths(home).state, { runs });

export function processAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isRecord(error) && error.code === "EPERM";
  }
}

/** Holds the lock while `fn` runs; returns undefined when another check holds it. */
async function withLock<T>(home: string, fn: () => Promise<T>): Promise<T | undefined> {
  const { lock } = routinePaths(home);
  mkdirSync(kitPaths(home).dir, { recursive: true, mode: 0o700 });
  const take = () => {
    try {
      writeFileSync(lock, String(process.pid), { mode: 0o600, flag: "wx" });
      return true;
    } catch {
      return false;
    }
  };
  if (!take()) {
    const holder = Number(readJson(lock));
    if (Number.isInteger(holder) && holder > 0 && processAlive(holder)) return undefined;
    // A lock left by a check that died: take it over.
    rmSync(lock, { force: true });
    if (!take()) return undefined;
  }
  try {
    return await fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

export interface SessionResult {
  code: number | null;
  stdout: string;
  timedOut: boolean;
}

/** Starts one headless session. `onStart` gets its pid, so the run can be closed if this process dies first. */
export type StartSession = (
  bin: string,
  args: readonly string[],
  options: { cwd: string; logFile: string; path: string; onStart: (pid: number) => void },
) => Promise<SessionResult>;

/** Environment for a session: drop the variables that would make an engine think it runs inside another session. */
function sessionEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (/^(CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|CODEX_THREAD_ID|OPENCODE_SESSION)/.test(key)) delete env[key];
  return env;
}

export const startSession: StartSession = (bin, args, { cwd, logFile, onStart, path }) =>
  new Promise((resolveResult) => {
    const child = spawn(bin, [...args], { cwd, env: { ...sessionEnv(), PATH: path }, stdio: ["ignore", "pipe", "pipe"] });
    if (child.pid) onStart(child.pid);
    let stdout = "";
    let log = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 10_000).unref();
    }, SESSION_TIMEOUT_MS);
    // Bounded while it runs: the tail is what matters (the result line, the last errors).
    const keep = (text: string) => (text.length > 1_000_000 ? text.slice(-500_000) : text);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = keep(stdout + chunk.toString());
      log = keep(log + chunk.toString());
    });
    child.stderr.on("data", (chunk: Buffer) => {
      log = keep(log + chunk.toString());
    });
    const finish = (code: number | null) => {
      clearTimeout(timer);
      try {
        writeFileSync(logFile, log.slice(-200_000), { mode: 0o600 });
      } catch {
        // the log is a convenience
      }
      resolveResult({ code, stdout, timedOut });
    };
    child.on("error", (error) => {
      log += `\n${error.message}\n`;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });

function pruneLogs(dir: string) {
  try {
    const files = readdirSync(dir)
      .filter((name) => name.endsWith(".log") && name !== "schedule.log")
      .map((name) => ({ path: join(dir, name), at: statSync(join(dir, name)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
    for (const file of files.slice(KEEP_LOGS)) rmSync(file.path, { force: true });
  } catch {
    // nothing to prune
  }
}

type Request = (method: string, path: string, body?: unknown) => Promise<unknown>;

export interface RunDueOptions {
  home: string;
  config: KitConfig;
  installed: readonly Engine[];
  dryRun?: boolean;
  /** Run only this department/routine (and even when it isn't due): for a first run by hand. */
  only?: string;
  log?: (line: string) => void;
  now?: () => number;
  path?: string | undefined;
  request?: Request;
  start?: StartSession;
  alive?: (pid: number) => boolean;
}

export interface RunDueResult {
  started: { agent: string; routine: string; runId: string; status: string }[];
  held: { agent: string; routine: string; reason: string }[];
  closedOrphans: string[];
  skipped?: string;
}

const runStatus = (raw: unknown, id: string) => {
  const runs = isRecord(raw) && Array.isArray(raw.runs) ? raw.runs : [];
  const run = runs.find((r: unknown) => isRecord(r) && r.id === id);
  return isRecord(run) && typeof run.status === "string" ? run.status : undefined;
};

/** One check: close runs a dead session left open, then start a session for every routine that is due. */
export async function runDueRoutines(options: RunDueOptions): Promise<RunDueResult> {
  const { home, config } = options;
  const log = options.log ?? (() => {});
  const now = options.now ?? Date.now;
  const alive = options.alive ?? processAlive;
  const start = options.start ?? startSession;
  const request: Request =
    options.request ?? ((method, path, body) => mirrorRequest(config, method, path, { body, signal: AbortSignal.timeout(20_000) }));
  const settings = readRoutineSettings(home);
  const result: RunDueResult = { started: [], held: [], closedOrphans: [] };
  if (!settings.enabled && !options.only) return { ...result, skipped: "routines are off (`mirror routines on` turns them on)" };

  const outcome = await withLock(home, async () => {
    // Runs an earlier check filed and didn't see closed: its session died (a restart, a kill), the check died before
    // starting one, or the check couldn't reach the back office to close it. This check holds the lock, so no other
    // check is running; a session still alive past its timeout is a reused pid.
    const stale = now() - (SESSION_TIMEOUT_MS + 15 * 60_000);
    const orphans = readState(home).filter(
      (r) => r.owner !== process.pid && (r.pid === 0 || !alive(r.pid) || Date.parse(r.startedAt) < stale),
    );
    for (const orphan of options.dryRun ? [] : orphans) {
      try {
        const status = runStatus(await request("GET", `/runs?ids=${encodeURIComponent(orphan.id)}`), orphan.id);
        if (status === "running") {
          await request("POST", "/runs", {
            id: orphan.id,
            agent: orphan.agent,
            status: "failed",
            summary: `The ${orphan.routine} session stopped before closing its run (the machine restarted, or the session or its check was killed). The next check retries it.`,
          });
          result.closedOrphans.push(orphan.id);
        }
        writeState(
          home,
          readState(home).filter((r) => r.id !== orphan.id),
        );
      } catch (error) {
        // Unreachable now: kept, so the next check tries again.
        log(`Couldn't close run ${orphan.id} yet: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const due = parseDue(await request("GET", "/due"));
    const picked = options.only ? due.filter((r) => `${r.agent}/${r.routine}` === options.only) : due;
    if (options.only && !picked.length) throw new Error(`No routine with a cadence is named ${options.only}; \`mirror due\` lists them.`);
    const toRun: DueRoutine[] = [];
    for (const routine of picked) {
      const reason = options.only ? (routine.inFlight ? "a run of it is already in flight" : null) : holdReason(routine, now());
      if (reason) result.held.push({ agent: routine.agent, routine: routine.routine, reason });
      else toRun.push(routine);
    }
    if (!toRun.length) return result;

    const searchPath = options.path ?? runtimePath(home, process.env.PATH);
    const engine = pickEngine(options.installed, settings.engine, (name) => findOnPath(name, searchPath));
    if (!engine) {
      result.skipped = `no engine to run routines in: none of ${(settings.engine ? [settings.engine] : options.installed).join(", ") || "the installed engines"} is on PATH`;
      return result;
    }
    if (options.dryRun) {
      for (const r of toRun)
        result.started.push({ agent: r.agent, routine: r.routine, runId: "(dry run)", status: `would start in ${engine.engine}` });
      return result;
    }
    const persona = normalizePersona(await request("GET", "/persona").catch(() => undefined));
    mkdirSync(routinePaths(home).logs, { recursive: true, mode: 0o700 });

    await Promise.all(
      toRun.map(async (routine) => {
        const name = `${routine.agent}/${routine.routine}`;
        const filed = await request("POST", "/runs", {
          agent: routine.agent,
          job: routine.routine,
          status: "running",
          harness: engine.engine === "claude" ? "claude-code" : engine.engine,
          summary: `Scheduled ${routine.routine}: started by this machine's routine schedule.`,
        });
        const runId = isRecord(filed) && isRecord(filed.run) && typeof filed.run.id === "string" ? filed.run.id : undefined;
        if (!runId) throw new Error(`The back office didn't return a run id for ${name}`);
        const startedAt = new Date(now()).toISOString();
        const entry = { id: runId, agent: routine.agent, routine: routine.routine, owner: process.pid, startedAt };
        writeState(home, [...readState(home), { ...entry, pid: 0 }]);
        log(`${name}: run ${runId} filed; starting a ${engine.engine} session.`);
        const agent = persona?.agents.find((a) => a.name === routine.agent);
        const args = engineArgs(engine.engine, routineBrief(routine, agent, runId), {
          model: agent?.model ?? "",
          allowedTools: settings.allowedTools,
        });
        const session = await start(engine.bin, args, {
          cwd: kitPaths(home).dir,
          logFile: join(routinePaths(home).logs, `${runId}.log`),
          path: searchPath,
          onStart: (pid) => writeState(home, [...readState(home).filter((r) => r.id !== runId), { ...entry, pid }]),
        });
        // From here the entry names a dead session and a check that is no longer this one's owner once this process
        // exits, so if closing fails below, the next check closes the run.
        const settle = () =>
          writeState(
            home,
            readState(home).filter((r) => r.id !== runId),
          );
        const handOver = () =>
          writeState(
            home,
            readState(home).map((r) => (r.id === runId ? { ...r, owner: 0 } : r)),
          );
        const usage = engine.engine === "claude" ? claudeUsage(session.stdout) : undefined;
        const read = await request("GET", `/runs?ids=${encodeURIComponent(runId)}`).catch(() => undefined);
        let status = runStatus(read, runId);
        if (status === undefined) {
          handOver();
          log(`${name}: couldn't read run ${runId} after its session ended; the next check closes it if it's still open.`);
          result.started.push({ agent: routine.agent, routine: routine.routine, runId, status: "unknown" });
          return;
        }
        if (status === "running") {
          const why = session.timedOut
            ? `ran past ${SESSION_TIMEOUT_MS / 60_000} minutes and was stopped`
            : `ended (exit ${session.code ?? "none"}) without closing its run`;
          await request("POST", "/runs", {
            id: runId,
            agent: routine.agent,
            status: "failed",
            summary: `The scheduled ${routine.routine} session ${why}. Its log is on this machine in ~/.agent-economy/routines/${runId}.log. The next check retries after ${FAILED_BACKOFF_MS / 3600_000} hours.`,
            ...(usage ? { usage } : {}),
          }).catch((error: unknown) => {
            handOver();
            throw error;
          });
          status = "failed";
        } else if (usage) await request("POST", "/runs", { id: runId, agent: routine.agent, usage }).catch(() => undefined);
        settle();
        log(`${name}: run ${runId} ${status}.`);
        result.started.push({ agent: routine.agent, routine: routine.routine, runId, status });
      }),
    );
    pruneLogs(routinePaths(home).logs);
    return result;
  });
  return outcome ?? { ...result, skipped: "another check is already running" };
}

/** The pause before a scheduled check, so machines whose clocks agree don't all ask at the same second. */
export const SCHEDULE_JITTER_MS = 10 * 60_000;

/** Whether a check holds the lock now (a session may be running under the schedule, so it must not be reloaded). */
export function checkRunning(home: string) {
  const holder = Number(readJson(routinePaths(home).lock));
  return Number.isInteger(holder) && holder > 0 && processAlive(holder);
}

/** Whether the schedule's files are on disk, for `mirror routines status` and doctor. */
export function scheduleInstalled(home: string) {
  return allScheduleFiles(home).some((path) => existsSync(path));
}
