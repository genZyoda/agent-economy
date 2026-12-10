// The tour's work on this Mac (shared/onboarding.ts has its rules): which of
// Claude Code and Codex is installed and signed in, signing in with that
// command's own login (it opens Anthropic's or OpenAI's page; the app never
// sees a password or holds a sign-in), and adding the owner's project to T3
// Code. Fixed argument lists, no shell, short timeouts, and nothing the owner
// typed ever reaches a command line. Output is read with the parsers in
// shared/onboarding.ts, never shown raw.

import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { claudeSignedIn, codexSignedIn, type Engine, type EngineStatus } from "../shared/onboarding.ts";
import { T3Error, type T3Runner } from "./t3.ts";

/** Where each command usually lives; an app opened from Finder has almost nothing on its PATH. */
export function engineCandidates(engine: Engine, home = homedir()): string[] {
  return engine === "claude"
    ? [join(home, ".local/bin/claude"), join(home, ".claude/local/claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"]
    : [
        join(home, ".local/bin/codex"),
        "/opt/homebrew/bin/codex",
        "/usr/local/bin/codex",
        "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
        "/Applications/Codex.app/Contents/Resources/codex",
      ];
}

export function findEngine(engine: Engine, home = homedir()): string | undefined {
  return engineCandidates(engine, home).find((p) => existsSync(p));
}

/** Runs a command and gives back its exit code and output; never rejects. */
/** `out` is stdout and stderr together; `stdout` alone, for output parsed as a whole (Claude's status is JSON over several lines). */
export type CommandRunner = (
  bin: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<{ code: number; out: string; stdout: string }>;

export const runCommand: CommandRunner = (bin, args, timeoutMs) =>
  new Promise((resolve) => {
    const child = execFile(
      bin,
      [...args],
      { timeout: timeoutMs, maxBuffer: 1024 * 1024, env: { ...process.env, NO_COLOR: "1" } },
      (err, stdout, stderr) => {
        const code = !err ? 0 : typeof err.code === "number" ? err.code : 1;
        resolve({ code, out: `${stdout}\n${stderr}`, stdout: String(stdout) });
      },
    );
    // A command that exits before its input is closed would otherwise raise an uncaught EPIPE.
    child.stdin?.on("error", () => {});
    child.stdin?.end();
  });

const STATUS_ARGS: Record<Engine, readonly string[]> = { claude: ["auth", "status", "--json"], codex: ["login", "status"] };
/** Each command's own browser sign-in. */
export const LOGIN_ARGS: Record<Engine, readonly string[]> = { claude: ["auth", "login"], codex: ["login"] };

/** Whether one engine is installed and signed in. */
export async function engineStatus(engine: Engine, bin: string | undefined, run: CommandRunner = runCommand): Promise<EngineStatus> {
  if (!bin) return { engine, state: "missing" };
  const r = await run(bin, STATUS_ARGS[engine], 15_000);
  const signedIn = engine === "claude" ? claudeSignedIn(r.stdout) : codexSignedIn(r.code, r.out);
  return { engine, state: signedIn ? "signed-in" : "signed-out" };
}

/**
 * Starts the command's own sign-in, detached: it opens the company's page in the owner's browser and finishes there.
 * The app only watches the status afterwards. Resolves once it started; rejects when it couldn't.
 */
export function startLogin(engine: Engine, bin: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [...LOGIN_ARGS[engine]], { detached: true, stdio: "ignore", env: { ...process.env, NO_COLOR: "1" } });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

/**
 * Adds the folder as a T3 Code project, titled with its name. A folder T3 Code already has is fine. The folder was
 * checked to be inside the home folder before it gets here.
 */
export async function addT3Project(t3: T3Runner, folder: string): Promise<void> {
  try {
    await t3(["project", "add", "--title", basename(folder).replace(/^[-\s]+/, "") || "Project", folder]);
  } catch (e) {
    if (e instanceof T3Error && (e.kind === "ProjectAlreadyExistsError" || /already/i.test(e.message))) return;
    throw e;
  }
}
