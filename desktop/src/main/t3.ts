// The owner's T3 Code, through its `t3` command line: start a thread in a
// project, send it a message, and read its latest messages. Fixed argument
// lists, no shell; every message goes in on stdin (`-`), so nothing the owner
// typed can be read as a flag; every reply is parsed with Zod.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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

/** Where `t3` usually lives: T3 Code's own bin folder, then Homebrew and the system. */
export function findT3(home = homedir()): string | undefined {
  return [join(home, ".t3/bin/t3"), "/opt/homebrew/bin/t3", "/usr/local/bin/t3"].find((p) => existsSync(p));
}

export class T3Error extends Error {}
/** T3 Code certainly did nothing: `t3` isn't installed, or no T3 Code server was running to take the request. */
export class T3Unreachable extends T3Error {}

/** What `t3` prints when no server answers: then nothing it was asked to do happened. */
const UNREACHABLE = /ECONNREFUSED|no running|not running|no server/i;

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
          const line = stderr
            .split("\n")
            .map((l) => l.trim())
            .find(Boolean);
          const code = err.code;
          if (code === "ENOENT" || code === "EACCES") return reject(new T3Unreachable("T3 Code's t3 command couldn't be run."));
          if (UNREACHABLE.test(stderr)) return reject(new T3Unreachable("T3 Code isn't running. Open it and try again."));
          reject(
            new T3Error(
              /connect/i.test(stderr) ? "T3 Code isn't running. Open it and try again." : (line ?? "T3 Code didn't answer.").slice(0, 200),
            ),
          );
        },
      );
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
