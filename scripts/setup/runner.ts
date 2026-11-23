// Every process setup starts (npm, npx wrangler) goes through a CommandRunner,
// so tests can swap in a fake and check exactly what would run.
import { spawn } from "node:child_process";

export interface Command {
  command: string;
  args: readonly string[];
  cwd: string;
  /** Written to the child's stdin, which is then closed. */
  input?: string | undefined;
  /** Added to the environment. */
  env?: Readonly<Record<string, string>> | undefined;
  /** Hand the terminal to the child (for `wrangler login`): nothing is captured. */
  interactive?: boolean | undefined;
}

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (command: Command) => Promise<CommandResult>;

/** Runs commands for real with child_process.spawn. */
export const spawnRunner: CommandRunner = (command) =>
  new Promise((resolve) => {
    const child = spawn(command.command, [...command.args], {
      cwd: command.cwd,
      env: { ...process.env, ...command.env },
      stdio: command.interactive ? "inherit" : ["pipe", "pipe", "pipe"],
      // npm and npx are .cmd shims on Windows.
      shell: process.platform === "win32",
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("error", (error) => resolve({ code: 127, stdout, stderr: stderr + error.message }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    if (child.stdin) {
      if (command.input !== undefined) child.stdin.write(command.input);
      child.stdin.end();
    }
  });
