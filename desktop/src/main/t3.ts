// The owner's T3 Code, through its `t3` command line: start a thread in a
// project, send it a message, and read its latest messages. Fixed argument
// lists, no shell; every message goes in on stdin (`-`), so nothing the owner
// typed can be read as a flag; every reply is parsed with Zod.

import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { THREAD_ID_PATTERN, ThreadShowSchema, ThreadStartSchema, type ThreadShow } from "../shared/sessions.ts";

/** Which agent the project's new threads use (T3 Code needs it when the project has no default). */
export interface T3Target {
  project: string;
  provider: string;
  model: string;
}

const checkId = (id: string) => {
  if (!THREAD_ID_PATTERN.test(id)) throw new T3Error("That isn't a T3 Code thread.");
};
/** Titles go in as a flag's value; a leading dash could read as another flag. */
const safeTitle = (t: string) =>
  t
    .replace(/^[-\s]+/, "")
    .replace(/\s+/g, " ")
    .slice(0, 120) || "Life Journey";

const TIMEOUT_MS = 30_000;

/**
 * Where `t3` usually lives: T3 Code's own bin folder first (it follows the installed app), then Homebrew, the system,
 * and the user's own bin folder last, where an older standalone copy may linger.
 */
export function findT3(home = homedir(), exists: (path: string) => boolean = existsSync): string | undefined {
  return [join(home, ".t3/bin/t3"), "/opt/homebrew/bin/t3", "/usr/local/bin/t3", join(home, ".local/bin/t3")].find((p) => exists(p));
}

export class T3Error extends Error {
  /** The error's own name when `t3` printed one (`ProjectAlreadyExistsError`, say), so callers needn't match words. */
  readonly kind: string | undefined;
  constructor(message: string, kind?: string) {
    super(message);
    this.kind = kind;
  }
}
/** T3 Code certainly did nothing: `t3` isn't installed, or no T3 Code server was running to take the request. */
export class T3Unreachable extends T3Error {}

/** What `t3` prints when no server answers: then nothing it was asked to do happened. */
const UNREACHABLE =
  /ECONNREFUSED|\bno running (?:T3 Code )?server\b|\b(?:server|service|T3 Code) (?:is )?not running\b|\bno server (?:is )?(?:running|answered)\b/i;
const NOT_RUNNING = "T3 Code isn't running. Open it and try again.";

/** A logger's prefix on `t3`'s own error lines: `[14:15:59.482] ERROR (#2): `. */
const LOG_PREFIX = /^\[[\d:.]+\]\s+(?:ERROR|FATAL|WARN)\b[^:]*:\s*/;
/** The logger's error lines, which beat a warning printed before them. */
const LOG_ERROR = /^\[[\d:.]+\]\s+(?:ERROR|FATAL)\b/;
/** Couldn't reach the server, in so many words: a bare "connect" (a folder named `connection`) doesn't count. */
const CONNECT =
  /\b(?:couldn'?t|could not|cannot|can'?t|unable to|failed to)\s+connect\b|\bconnection\s+(?:refused|failed|reset|closed|lost)\b/i;
/** What `t3` quotes ('/a/folder', "a title") and paths: the owner's words and folders, never what went wrong. */
const QUOTED_OR_PATH = /(^|[\s(=:,])(['"`])[^\n]*?\2(?=$|[\s).,;:])|\S*\/\S*/g;
/** A stack frame, which says nothing the owner can act on. */
const STACK_FRAME = /^at\s/;
/** The error's own name in front of its message: `ProjectAlreadyExistsError: An active project…`. */
const ERROR_NAME = /^([A-Z][A-Za-z0-9]*(?:Error|Exception)):\s*/;

export interface T3Failure {
  /** One human line: the first meaningful line `t3` printed, at most 200 characters. */
  message: string;
  /** The error's own name, when it gave one. */
  kind: string | undefined;
  /** No T3 Code server took the request, so nothing it was asked to do happened. */
  unreachable: boolean;
}

/**
 * What a failed `t3` said. It prints its errors on stderr when run in a terminal, but on stdout, with a logger's prefix
 * and a stack trace, when run from an app with no terminal; so stderr comes first, then stdout, and only the lines a
 * person would read count (never the stack). The message can hold a path in the home folder: it is shown to the
 * owner, never logged.
 */
export function readT3Failure(stdout: string, stderr: string): T3Failure {
  const said = (text: string) =>
    text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !STACK_FRAME.test(l));
  const errLines = said(stderr);
  const lines = errLines.length > 0 ? errLines : said(stdout);
  const line = lines.find((l) => LOG_ERROR.test(l)) ?? lines[0] ?? "";
  // stderr is all error; stdout may hold other output, so only the error's own line is read there.
  // Only the wording matters, and only near the start: a cap keeps the checks quick on output of any length.
  const text = (errLines.length > 0 ? errLines.join("\n") : line).slice(0, 2000).replace(QUOTED_OR_PATH, "$1");
  const first = line.replace(LOG_PREFIX, "");
  const name = ERROR_NAME.exec(first);
  const message = (name ? first.slice(name[0].length) : first).trim();
  const unreachable = UNREACHABLE.test(text);
  return {
    message: unreachable || CONNECT.test(text) ? NOT_RUNNING : (message || "T3 Code didn't answer.").slice(0, 200),
    kind: name?.[1],
    unreachable,
  };
}

export type T3Runner = (args: readonly string[], stdin?: string) => Promise<string>;

export function t3Runner(bin: string): T3Runner {
  return (args, stdin) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        bin,
        [...args],
        { timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, NO_COLOR: "1" } },
        (err, stdout, stderr) => {
          if (!err) return resolve(stdout);
          const code = err.code;
          if (code === "ENOENT" || code === "EACCES") return reject(new T3Unreachable("T3 Code's t3 command couldn't be run."));
          const failed = readT3Failure(stdout, stderr);
          reject(failed.unreachable ? new T3Unreachable(failed.message, failed.kind) : new T3Error(failed.message, failed.kind));
        },
      );
      // t3 may exit before reading its input (a server that isn't running, a bad argument). The write then fails
      // with EPIPE; the exit and what t3 printed are what the callback above reports, so the write error itself is
      // dropped here instead of surfacing as an uncaught exception in main.
      child.stdin?.on("error", () => {});
      child.stdin?.end(stdin ?? "");
    });
}

const json = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    throw new T3Error("T3 Code answered with something unexpected.");
  }
};

/** Starts a thread in the project with the owner's message; returns its id and link. */
export async function startThread(t3: T3Runner, target: T3Target, title: string, message: string): Promise<{ threadId: string }> {
  const model = target.provider && target.model ? ["--provider", target.provider, "--model", target.model] : [];
  const out = ThreadStartSchema.safeParse(
    json(await t3(["thread", "start", "--json", "--title", safeTitle(title), ...model, target.project, "-"], message)),
  );
  if (!out.success) throw new T3Error("T3 Code started something without a thread id.");
  return out.data;
}

/** Sends the owner's message; a busy thread takes it as its next turn. */
export async function sendToThread(t3: T3Runner, threadId: string, message: string): Promise<void> {
  checkId(threadId);
  await t3(["thread", "send", "--json", threadId, "-"], message);
}

/** The thread's status and latest messages. */
export async function showThread(t3: T3Runner, threadId: string, messages = 40): Promise<ThreadShow> {
  checkId(threadId);
  const out = ThreadShowSchema.safeParse(json(await t3(["thread", "show", "--json", "--messages", String(messages), threadId])));
  if (!out.success) throw new T3Error("T3 Code sent a thread the app couldn't read.");
  return out.data;
}

// ------------------------------------------------------------- held turns
//
// Instead of asking T3 Code every few seconds whether a session has replied, each message the app sends is held open
// with `t3 thread start|send --wait`, which returns when the agent finishes its turn. One process per turn in flight,
// sleeping until then; nothing is asked again.

/** How a held turn ended: the agent finished, the run failed, it waits for an answer, or the wait itself was lost. */
export type TurnEnd = "done" | "failed" | "asks" | "lost";

/** What a held `t3` call gives back: each stderr line as it arrives, and its end. */
export interface HeldCall {
  readonly done: Promise<{ code: number | null; stdout: string; stderr: string }>;
  /** Ends the call's process. */
  readonly kill: () => void;
}
export type T3Holder = (args: readonly string[], stdin: string, onLine: (line: string) => void) => HeldCall;

/** A turn longer than this is let go (its process ended): the session still shows its reply when next read. */
const HOLD_MAX_MS = 6 * 3_600_000;
/** Kept output, enough for a reply; the rest is dropped. */
const HOLD_MAX_BYTES = 1_000_000;
/** A send not refused within this long was taken: refusals (a gone thread, no server) come back at once. */
export const SEND_TAKEN_MS = 3000;

const holding = new Set<() => void>();

/** Lets go of every held turn (the app is quitting). */
export function releaseHeldTurns(): void {
  for (const kill of [...holding]) kill();
}

export function t3Holder(bin: string): T3Holder {
  return (args, stdin, onLine) => {
    const child = spawn(bin, [...args], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1" } });
    const kill = () => {
      child.kill();
    };
    holding.add(kill);
    const timer = setTimeout(kill, HOLD_MAX_MS);
    let stdout = "";
    let stderr = "";
    let pending = "";
    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < HOLD_MAX_BYTES) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (stderr.length < HOLD_MAX_BYTES) stderr += text;
      pending += text;
      const lines = pending.split("\n");
      pending = (lines.pop() ?? "").slice(-HOLD_MAX_BYTES);
      for (const line of lines) onLine(line.trim());
    });
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
    const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      let unreachable = false;
      child.on("error", () => {
        unreachable = true;
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        holding.delete(kill);
        if (pending.trim()) onLine(pending.trim());
        resolve({ code: unreachable ? null : code, stdout, stderr: unreachable ? "T3 Code's t3 command couldn't be run." : stderr });
      });
    });
    return { done, kill };
  };
}

/** A refused call as the error the app shows. */
const refusal = (stdout: string, stderr: string, code: number | null): T3Error => {
  if (code === null) return new T3Unreachable("T3 Code's t3 command couldn't be run.");
  const failed = readT3Failure(stdout, stderr);
  return failed.unreachable ? new T3Unreachable(failed.message, failed.kind) : new T3Error(failed.message, failed.kind);
};

const endOf = (code: number | null): TurnEnd => (code === 0 ? "done" : code === 2 ? "asks" : code === null ? "lost" : "failed");

/** What `--wait` prints before waiting, without --json: the new thread's id. */
const STARTED_LINE = /^Thread (\S+)$/;

/**
 * Starts a thread with the owner's message and holds its first turn: the id comes back as soon as T3 Code has it,
 * `ended` when the agent finishes.
 */
export function startHeld(
  hold: T3Holder,
  target: T3Target,
  title: string,
  message: string,
): Promise<{ threadId: string; ended: Promise<TurnEnd> }> {
  const model = target.provider && target.model ? ["--provider", target.provider, "--model", target.model] : [];
  return new Promise((resolve, reject) => {
    let started: string | undefined;
    // T3 Code names the thread as soon as it has it; one that hasn't within the usual time isn't coming.
    const gaveUp = setTimeout(() => {
      if (started) return;
      call.kill();
      reject(new T3Error("T3 Code didn't answer."));
    }, TIMEOUT_MS);
    const call = hold(["thread", "start", "--wait", "--title", safeTitle(title), ...model, target.project, "-"], message, (line) => {
      const id = STARTED_LINE.exec(line)?.[1];
      if (started || !id || !THREAD_ID_PATTERN.test(id)) return;
      started = id;
      clearTimeout(gaveUp);
      resolve({ threadId: id, ended: call.done.then(({ code }) => endOf(code)) });
    });
    void call.done.then(({ code, stdout, stderr }) => {
      clearTimeout(gaveUp);
      if (started) return;
      // A thread with no run to wait on prints its id on stdout and ends at once.
      const id = code === 0 ? stdout.trim() : "";
      if (id && THREAD_ID_PATTERN.test(id)) return resolve({ threadId: id, ended: Promise.resolve("done") });
      reject(code === 0 ? new T3Error("T3 Code started something without a thread id.") : refusal(stdout, stderr, code));
    });
  });
}

const WaitResult = z.object({ status: z.string() });

/**
 * Sends the owner's message (a busy thread takes it as its next turn) and holds that turn. Resolves once the send was
 * taken: refused at once, it rejects with why; `ended` comes when the agent finishes.
 */
export function sendHeld(hold: T3Holder, threadId: string, message: string): Promise<{ ended: Promise<TurnEnd> }> {
  checkId(threadId);
  const call = hold(["thread", "send", "--wait", "--json", threadId, "-"], message, () => {});
  const ended = call.done.then(({ code, stdout }): TurnEnd => {
    const result = WaitResult.safeParse(safeJson(stdout));
    if (!result.success) return endOf(code);
    return result.data.status === "completed" ? "done" : result.data.status === "waiting" ? "asks" : "failed";
  });
  return new Promise((resolve, reject) => {
    const taken = setTimeout(() => resolve({ ended }), SEND_TAKEN_MS);
    void call.done.then(({ code, stdout, stderr }) => {
      clearTimeout(taken);
      // With --json the result always reaches stdout once a run ended; without it, the send itself was refused.
      if (WaitResult.safeParse(safeJson(stdout)).success || code === 0) return resolve({ ended });
      reject(refusal(stdout, stderr, code));
    });
  });
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
