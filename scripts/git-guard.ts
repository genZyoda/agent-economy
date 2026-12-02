// Agent hook: refuses shell commands that break this repository's git rules
// (see scripts/git-policy.ts for what and why). Wired up for Claude Code in
// .claude/settings.json (PreToolUse on Bash) and for Cursor in
// .cursor/hooks.json (beforeShellExecution). It reads the hook's JSON on
// stdin and answers in that harness's shape. It has no npm dependencies, so it
// works in a fresh clone before `npm install`.
//
// It fails open: if the input can't be read, the command goes ahead and the
// pre-push hook, CI and branch protection still apply.
import { execFileSync } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { checkCommand, hookOutput, parseHookInput } from "./git-policy.ts";

function currentBranch(cwd: string | undefined, dir: string | undefined): string | undefined {
  const base = cwd ?? process.cwd();
  const where = dir === undefined ? base : isAbsolute(dir) ? dir : join(base, dir);
  try {
    const branch = execFileSync("git", ["-C", where, "symbolic-ref", "--quiet", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
    return branch || undefined;
  } catch {
    return undefined;
  }
}

async function main() {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const input = parseHookInput(Buffer.concat(chunks).toString("utf8"));
  if (input.kind === "unknown") return;
  const verdict = checkCommand(input.command, { currentBranch: (dir) => currentBranch(input.cwd, dir) });
  const output = hookOutput(input, verdict);
  if (output !== undefined) process.stdout.write(`${output}\n`);
}

main().catch(() => {
  // Fail open; see the note at the top.
});
