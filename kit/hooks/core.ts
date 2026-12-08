// Shared hook runner for Claude Code and Codex (both send the same hook JSON
// on stdin and read the same SessionStart output). A hook must never break or
// slow a session: everything is caught, a turn is capped at ~1.2 s (session
// start at ~4 s, since it fetches memory over the internet), the exit code is
// always 0, and nothing is printed unless there is context to add.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeEvent, mirrorRequest, postEvents, trafficOf, type MirrorEvent } from "../lib/api.ts";
import { ensureStateDir, kitPaths, usableConfig, type KitConfig } from "../lib/config.ts";
import { isRecord, parseJson } from "../lib/json.ts";
import { maybeCheckForUpdates, updateNotice } from "../lib/updates.ts";

export const HOOK_BUDGET_MS = 1200;
/**
 * Session start fetches memory from a back office on the internet: a cold TLS
 * connection plus the Worker's database read is often over a second, so it gets
 * longer. It stays under the timeout install gives the hook (see install.ts).
 */
export const START_BUDGET_MS = 4000;
/** Node 22 runs the kit's TypeScript only with type stripping; --no-warnings keeps hooks silent. */
export const NODE_TS_FLAGS = ["--experimental-strip-types", "--no-warnings"] as const;
const SYNC_INTERVAL_MS = 60 * 60 * 1000;

function readStdin(stream: NodeJS.ReadableStream) {
  return new Promise<string>((resolve) => {
    let data = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => (data += chunk));
    stream.on("end", () => resolve(data));
    stream.on("error", () => resolve(data));
  });
}

const str = (value: unknown) => (typeof value === "string" ? value : "");

/** A namespace-safe name: lowercase letters, digits and dashes. */
export const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);

/**
 * The repository a folder belongs to, named after its git remote (so
 * worktrees and clones share one memory) or, without a remote, the top-level
 * folder. Reads git's files directly: no subprocess in the hook's budget.
 */
export function repoName(cwd: string) {
  let dir = cwd;
  for (let depth = 0; dir && depth < 40; depth++) {
    const dotGit = join(dir, ".git");
    if (existsSync(dotGit)) {
      let gitDir = dotGit;
      try {
        if (statSync(dotGit).isFile()) {
          // A worktree: .git points at <main>/.git/worktrees/<name>, whose commondir is the main .git.
          const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
          const worktreeDir = pointer?.[1] ? resolve(dir, pointer[1].trim()) : "";
          const common =
            worktreeDir && existsSync(join(worktreeDir, "commondir")) ? readFileSync(join(worktreeDir, "commondir"), "utf8").trim() : "";
          gitDir = common ? resolve(worktreeDir, common) : worktreeDir;
        }
        const config = readFileSync(join(gitDir, "config"), "utf8");
        const remote = /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/.exec(config)?.[1];
        const fromRemote = remote ? basename(remote.replace(/\/+$/, "")).replace(/\.git$/, "") : "";
        return slug(fromRemote || basename(dirname(gitDir) === dir ? dir : dirname(gitDir)));
      } catch {
        return slug(basename(dir));
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // Not in a repository: the folder's own name, made namespace-safe.
  return slug(basename(cwd));
}

/** Namespaces loaded at session start: global, self and the current repo. */
export function sessionNamespaces(cwd: string) {
  const names = ["global", "self"];
  const repo = cwd ? repoName(cwd) : "";
  if (repo) names.push(`repo:${repo}`);
  return names;
}

/** Maps hook input to a Mirror event, or undefined when there is nothing to record. */
export function eventFor(harness: string, input: Record<string, unknown>): MirrorEvent | undefined {
  const sessionId = str(input.session_id);
  const cwd = str(input.cwd);
  const base = { harness, sessionId, cwd };
  switch (str(input.hook_event_name)) {
    case "SessionStart":
      return makeEvent({
        ...base,
        kind: "session_start",
        text: str(input.source) || "startup",
        repo: cwd ? repoName(cwd) : undefined,
        traffic: trafficOf(),
      });
    case "UserPromptSubmit":
      return str(input.prompt) ? makeEvent({ ...base, kind: "user", text: str(input.prompt) }) : undefined;
    case "Stop":
      return str(input.last_assistant_message)
        ? makeEvent({ ...base, kind: "assistant", text: str(input.last_assistant_message) })
        : undefined;
    case "SubagentStop":
      return str(input.last_assistant_message)
        ? makeEvent({ ...base, kind: "subagent", agent: str(input.agent_type) || undefined, text: str(input.last_assistant_message) })
        : undefined;
    case "SessionEnd":
      return makeEvent({ ...base, kind: "session_end", text: str(input.reason) || "other" });
    default:
      return undefined;
  }
}

/**
 * Starts `mirror sync` in the background at most once an hour. Detached and
 * unreferenced: the session never waits for it. `node` is the Node to run it
 * with: the hook's own by default; OpenCode's plugin, which runs inside
 * OpenCode's runtime, passes the Node that ran install.
 */
export function maybeAutoSync(home: string, now = Date.now(), node = process.execPath) {
  if (process.env.AGENT_ECONOMY_NO_AUTOSYNC === "1") return false;
  const paths = kitPaths(home);
  let last = 0;
  try {
    last = Number(readFileSync(paths.lastSync, "utf8").trim()) || 0;
  } catch {
    // Never synced.
  }
  if (now - last < SYNC_INTERVAL_MS) return false;
  ensureStateDir(home);
  // Claim the slot first so parallel sessions don't all sync.
  writeFileSync(paths.lastSync, String(now), { mode: 0o600 });
  const bin = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "mirror.ts");
  const child = spawn(node, [...NODE_TS_FLAGS, bin, "sync", "--quiet"], { detached: true, stdio: "ignore", env: process.env });
  child.on("error", () => {});
  child.unref();
  return true;
}

/** How often the hooks start an integrations check: the first turns after a connector is added show it. */
export const INTEGRATIONS_INTERVAL_MS = 3 * 60 * 1000;

/**
 * Starts `mirror integrations` in the background at most every few minutes, from Claude Code's hooks: it reads the
 * new part of the recent transcripts for the session's connected servers and sends their names and statuses when
 * they changed (kit/lib/integrations.ts). Detached and unreferenced: the session never waits for it.
 */
export function maybeReportIntegrations(home: string, now = Date.now(), node = process.execPath) {
  if (process.env.AGENT_ECONOMY_NO_AUTOSYNC === "1") return false;
  const paths = kitPaths(home);
  let last = 0;
  try {
    last = Number(readFileSync(paths.integrationsLast, "utf8").trim()) || 0;
  } catch {
    // Never checked.
  }
  if (now - last < INTEGRATIONS_INTERVAL_MS) return false;
  ensureStateDir(home);
  writeFileSync(paths.integrationsLast, String(now), { mode: 0o600 });
  const bin = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "mirror.ts");
  const child = spawn(node, [...NODE_TS_FLAGS, bin, "integrations", "--quiet"], { detached: true, stdio: "ignore", env: process.env });
  child.on("error", () => {});
  child.unref();
  return true;
}

/**
 * One line telling the session its own id, so the calls it makes can say which session they came from. Without it a
 * run can't be traced to the session that worked it: the model never sees the id its engine gave the hook. "" when
 * the engine gave none, or one that isn't a plain token.
 */
export function sessionNote(sessionId: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(sessionId)) return "";
  return `This session's id is \`${sessionId}\`. Passing it as \`sessionId\` on \`recall\` and \`report_run\` ties what this session does, and any run it works, to it in the memory log.`;
}

/** How a session started, as the engines' session-start hooks say it; anything else isn't sent. */
const START_SOURCES = ["startup", "resume", "clear", "compact"] as const;
const startSourceOf = (value: string) => START_SOURCES.find((known) => known === value);

/**
 * The memory a session starts with, as markdown: "" when there is none,
 * undefined when the back office couldn't be reached in time (the caller may
 * retry).
 * `GET /context` for the folder's namespaces, logged in the back office's memory
 * log as this session's injection by Employee 0 (a session isn't a department
 * until it recalls as one; the session id ties the two together). The persona is
 * left out: it is already in the engine's instructions file. The session's own id
 * follows the memory. Shared by the hooks and the OpenCode plugin.
 */
export async function sessionStartContext(
  config: Pick<KitConfig, "api" | "accessToken">,
  {
    cwd,
    sessionId,
    harness,
    source = "",
    signal,
  }: { cwd: string; sessionId: string; harness: string; source?: string; signal?: AbortSignal | undefined },
) {
  const started = startSourceOf(source);
  const traffic = trafficOf();
  const params = new URLSearchParams({
    namespaces: sessionNamespaces(cwd).join(","),
    limit: "20",
    includePersona: "false",
    inject: "true",
    as: "employee-0",
    harness,
    ...(sessionId ? { sessionId: sessionId.slice(0, 200) } : {}),
    ...(started ? { source: started } : {}),
    ...(traffic ? { traffic } : {}),
  });
  const context = await mirrorRequest(config, "GET", `/context?${params}`, { signal }).catch(() => undefined);
  if (!isRecord(context) || typeof context.markdown !== "string") return undefined;
  return [context.markdown.trim(), sessionNote(sessionId)].filter(Boolean).join("\n\n");
}

/** The delivered-sessions record keeps about this many of the newest ids once it grows past twice that. */
const DELIVERED_KEEP = 1000;

/** Whether this machine's hooks already printed session-start memory into this session. */
export function deliveredBefore(home: string, sessionId: string) {
  if (!sessionId) return false;
  try {
    return readFileSync(kitPaths(home).deliveredSessions, "utf8").split("\n").includes(sessionId);
  } catch {
    return false;
  }
}

/**
 * Notes that session-start memory reached this session: called only after it was printed, so a start that timed out
 * (even one the back office logged) still gets memory on its next resume.
 */
export function recordDelivered(home: string, sessionId: string) {
  if (!sessionId || sessionId.includes("\n")) return;
  ensureStateDir(home);
  const path = kitPaths(home).deliveredSessions;
  appendFileSync(path, `${sessionId}\n`, { mode: 0o600 });
  const ids = readFileSync(path, "utf8").split("\n").filter(Boolean);
  if (ids.length > DELIVERED_KEEP * 2) writeFileSync(path, `${ids.slice(-DELIVERED_KEEP).join("\n")}\n`, { mode: 0o600 });
}

/**
 * Whether a session start leaves memory out: a resumed session this machine already printed it into still holds the
 * block in its transcript, so printing it again only stacks copies. Compaction and clear lose it, and a session whose
 * first start never got it (it timed out) still needs it.
 */
export const skipsMemory = (home: string, source: string, sessionId: string) => source === "resume" && deliveredBefore(home, sessionId);

/** Runs one hook invocation. Returns the text to print on stdout (possibly empty). */
export async function runHook(harness: string, rawInput: string, options: { home?: string; deadline?: number } = {}) {
  return (await runHookFor(harness, rawInput, options)).output;
}

/** Runs one hook invocation: what to print, and the session whose memory it carries ("" when none). */
export async function runHookFor(
  harness: string,
  rawInput: string,
  { home = homedir(), deadline = Date.now() + HOOK_BUDGET_MS }: { home?: string; deadline?: number } = {},
): Promise<{ output: string; deliveredTo: string }> {
  const none = { output: "", deliveredTo: "" };
  const config = usableConfig(home);
  if (!config) return none;
  let input: unknown;
  try {
    input = parseJson(rawInput);
  } catch {
    return none;
  }
  // Harnesses send a JSON object; anything else has nothing to record.
  if (!isRecord(input)) return none;
  // Leave time after the network gives up to write the spool.
  // Session start waits for memory; every other turn spends at most half a second, and anything unsent stays spooled.
  const isStart = str(input.hook_event_name) === "SessionStart";
  const budget = isStart ? deadline - Date.now() - 200 : Math.min(500, deadline - Date.now() - 200);
  const signal = AbortSignal.timeout(Math.max(50, budget));
  const event = eventFor(harness, input);
  const posting = event ? postEvents(config, home, [event], { signal }).catch(() => false) : Promise.resolve(false);
  // Claude Code's transcripts say which servers its sessions have; Codex and OpenCode aren't read yet.
  if (harness === "claude-code") {
    try {
      maybeReportIntegrations(home);
    } catch {
      // Best effort: the next turn tries again.
    }
  }

  if (str(input.hook_event_name) !== "SessionStart") {
    await posting;
    return none;
  }
  const sessionId = str(input.session_id);
  const source = str(input.source);
  if (skipsMemory(home, source, sessionId)) {
    await posting;
    return none;
  }
  const [markdown] = await Promise.all([sessionStartContext(config, { cwd: str(input.cwd), sessionId, harness, source, signal }), posting]);
  try {
    maybeAutoSync(home);
  } catch {
    // Syncing is best effort.
  }
  let notice = "";
  try {
    // Reads a file a background check wrote earlier; the check itself never runs in the session's time.
    notice = updateNotice(home);
    maybeCheckForUpdates(home);
  } catch {
    // The update check is best effort.
  }
  const context = [markdown, notice].filter(Boolean).join("\n\n");
  if (!context) return none;
  return {
    output: JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } }) + "\n",
    deliveredTo: markdown ? sessionId : "",
  };
}

/** Entry point for the per-harness hook scripts. Always exits 0. */
export async function runHookMain(harness: string) {
  const started = Date.now();
  // Until the event is known, the longest budget applies.
  const hardStop = setTimeout(() => process.exit(0), START_BUDGET_MS);
  hardStop.unref();
  try {
    const raw = await readStdin(process.stdin);
    const deadline = started + (/"hook_event_name"\s*:\s*"SessionStart"/.test(raw) ? START_BUDGET_MS : HOOK_BUDGET_MS);
    const { output, deliveredTo } = await runHookFor(harness, raw, { deadline });
    if (output) await new Promise((resolve) => process.stdout.write(output, () => resolve(undefined)));
    if (deliveredTo) recordDelivered(homedir(), deliveredTo);
  } catch {
    // Never surface errors into the session.
  }
  process.exit(0);
}
