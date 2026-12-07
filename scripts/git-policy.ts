// Which shell commands break this repository's git rules (AGENTS.md, "Git
// workflow" and "Owner approval"). Pure: the agent hooks in scripts/git-guard.ts
// feed it the command an agent is about to run, and tests feed it synthetic
// ones. It reads the command the way a shell would (quotes, escapes, `&&`,
// `;`, pipes, subshells, `sh -c`, heredocs), so text inside a commit message
// or a heredoc is never mistaken for a flag.
//
// It is a guardrail for agents, not a security boundary: a determined script
// can always hide a command. Server-side branch protection is the boundary.

export type Verdict = { readonly kind: "allow" } | { readonly kind: "block"; readonly reason: string };

export interface PolicyContext {
  /** The branch checked out in `dir` (relative to where the command runs), or undefined if unknown or detached. */
  readonly currentBranch: (dir: string | undefined) => string | undefined;
}

export const HOOKS_DIR = ".githooks";

const PROTECTED_BRANCH = "main";

export const REASONS = {
  noVerify:
    "Blocked: `--no-verify` (or `git commit -n`) skips the repository's git hooks (today the pre-push quick checks; any hook added later too). AGENTS.md asks for checks to pass before committing and pushing. Drop the flag, read the hook's output and fix what fails; CI runs the same checks and more.",
  force:
    "Blocked: this force-pushes (`--force`, `-f`, `--force-with-lease`, `--mirror` or a `+` refspec), which rewrites published history. AGENTS.md: never force-push or overwrite repository history. Push a new commit on top instead (a fix or `git revert`); if the branch really has diverged, stop and ask the owner.",
  main: "Blocked: this pushes to `main` (directly, through `HEAD` while on main, or with `--all`/`--branches`/`--prune`/`--delete`). AGENTS.md: never push directly to main; push a feature branch and open a pull request. It merges through the pull request once it is ready under AGENTS.md's owner-approval rules.",
  hooksPath: `Blocked: this changes or removes \`core.hooksPath\`, which turns off the repository's git hooks. Run \`npm run hooks:install\` to point it at ${HOOKS_DIR}; ask the owner before changing the hooks themselves.`,
} as const;

const ALLOW: Verdict = { kind: "allow" };
const block = (reason: string): Verdict => ({ kind: "block", reason });

// ---------------------------------------------------------------------------
// A small shell reader: words grouped into simple commands.

const BREAKS = new Set([";", "&", "|", "(", ")", "`", "\n"]);

/** Splits a command line into simple commands, each a list of words with quotes and escapes resolved. */
export function simpleCommands(command: string): string[][] {
  const commands: string[][] = [[]];
  let word = "";
  let started = false;
  let skipNextWord = false;
  const heredocs: { delimiter: string; stripTabs: boolean }[] = [];
  let readingHeredocDelimiter: { stripTabs: boolean } | undefined;

  const current = () => commands[commands.length - 1] ?? [];
  const finishWord = () => {
    if (started) {
      if (readingHeredocDelimiter) {
        heredocs.push({ delimiter: word, ...readingHeredocDelimiter });
        readingHeredocDelimiter = undefined;
      } else if (skipNextWord) skipNextWord = false;
      else current().push(word);
    }
    word = "";
    started = false;
  };
  const breakCommand = () => {
    finishWord();
    skipNextWord = false;
    if (current().length) commands.push([]);
  };

  for (let i = 0; i < command.length; i++) {
    const char = command.charAt(i);
    if (char === "'") {
      const end = command.indexOf("'", i + 1);
      const stop = end === -1 ? command.length : end;
      word += command.slice(i + 1, stop);
      started = true;
      i = stop;
    } else if (char === '"') {
      started = true;
      for (i++; i < command.length && command.charAt(i) !== '"'; i++) {
        const inner = command.charAt(i);
        if (inner === "\\" && i + 1 < command.length && '"\\$`\n'.includes(command.charAt(i + 1))) {
          i++;
          word += command.charAt(i);
        } else word += inner;
      }
    } else if (char === "\\" && i + 1 < command.length) {
      i++;
      if (command.charAt(i) !== "\n") {
        word += command.charAt(i);
        started = true;
      }
    } else if (char === "#" && !started) {
      // A comment runs to the end of the line.
      while (i + 1 < command.length && command.charAt(i + 1) !== "\n") i++;
    } else if (char === "<" && command.startsWith("<<", i) && !command.startsWith("<<<", i)) {
      finishWord();
      const stripTabs = command.charAt(i + 2) === "-";
      i += stripTabs ? 2 : 1;
      readingHeredocDelimiter = { stripTabs };
    } else if (char === "<" || char === ">") {
      // A redirection: drop a leading fd number and the target word.
      if (/^\d+$/.test(word)) {
        word = "";
        started = false;
      } else finishWord();
      while (i + 1 < command.length && "<>&|".includes(command.charAt(i + 1))) i++;
      skipNextWord = true;
    } else if (char === "$" && command.charAt(i + 1) === "(") {
      breakCommand();
      i++;
    } else if (char === "\n") {
      breakCommand();
      // Skip each pending heredoc's body: it is data, not commands.
      for (const heredoc of heredocs.splice(0)) {
        while (i < command.length) {
          const end = command.indexOf("\n", i + 1);
          const line = command.slice(i + 1, end === -1 ? command.length : end);
          i = end === -1 ? command.length : end;
          if ((heredoc.stripTabs ? line.replace(/^\t+/, "") : line) === heredoc.delimiter) break;
        }
      }
    } else if (BREAKS.has(char)) {
      breakCommand();
    } else if (/\s/.test(char)) {
      finishWord();
    } else {
      word += char;
      started = true;
    }
  }
  finishWord();
  return commands.filter((words) => words.length > 0);
}

const KEYWORDS = new Set(["!", "{", "}", "if", "then", "else", "elif", "fi", "do", "done", "while", "until", "time"]);
const WRAPPERS = new Set(["command", "builtin", "exec", "nohup", "nice", "sudo", "env", "time", "xargs"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Drops keywords, variable assignments and wrappers (`env`, `sudo`, `command`…) in front of the program. */
function program(words: readonly string[]): string[] {
  let i = 0;
  while (i < words.length) {
    const word = words[i] ?? "";
    if (KEYWORDS.has(word) || ASSIGNMENT.test(word)) i++;
    else if (WRAPPERS.has(basename(word))) {
      i++;
      // The wrapper's own options (`sudo -u x`, `env -i`) are skipped loosely: a value that looks like a word is taken as the program.
      while (i < words.length && (words[i] ?? "").startsWith("-")) i++;
    } else break;
  }
  return words.slice(i);
}

// ---------------------------------------------------------------------------
// The policy.

const MAX_DEPTH = 4;

/** Whether running `command` would break the repository's git rules, and why. */
export function checkCommand(command: string, context: PolicyContext, depth = 0): Verdict {
  for (const words of simpleCommands(command)) {
    const argv = program(words);
    const name = basename(argv[0] ?? "");
    let verdict = ALLOW;
    if (name === "git") verdict = checkGit(argv.slice(1), context);
    else if (depth < MAX_DEPTH && SHELLS.has(name)) {
      const script = shellScript(argv.slice(1));
      if (script !== undefined) verdict = checkCommand(script, context, depth + 1);
    } else if (depth < MAX_DEPTH && name === "eval") verdict = checkCommand(argv.slice(1).join(" "), context, depth + 1);
    if (verdict.kind === "block") return verdict;
  }
  return ALLOW;
}

const SHELL_LONG_WITH_VALUE = new Set(["--rcfile", "--init-file"]);

/** The script given to `sh -c`, if any: the first word after the options, which may come before or after `-c` (`bash -eo pipefail -c …`). */
function shellScript(args: readonly string[]): string | undefined {
  let hasScript = false;
  let i = 0;
  for (; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--" || arg === "-") {
      i++;
      break;
    }
    if (arg.startsWith("--")) {
      if (SHELL_LONG_WITH_VALUE.has(arg)) i++;
    } else if (/^[-+]./.test(arg)) {
      if (arg.startsWith("-") && arg.includes("c")) hasScript = true;
      // Each o or O in a cluster takes the next word as its value (`-o pipefail`, `-O extglob`).
      i += arg.replace(/[^oO]/g, "").length;
    } else break;
  }
  return hasScript ? args[i] : undefined;
}

const GIT_GLOBALS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix"]);

function checkGit(args: readonly string[], context: PolicyContext): Verdict {
  let dir: string | undefined;
  let i = 0;
  for (; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (!arg.startsWith("-")) break;
    const [option = "", attached] = splitOption(arg);
    const value = attached ?? (GIT_GLOBALS_WITH_VALUE.has(option) ? args[++i] : undefined);
    if (option === "-C" && value !== undefined) dir = dir === undefined || value.startsWith("/") ? value : `${dir}/${value}`;
    if (option === "-c" && value !== undefined) {
      const eq = value.indexOf("=");
      const key = eq === -1 ? value : value.slice(0, eq);
      if (isHooksPathKey(key) && (eq === -1 || !isHooksDir(value.slice(eq + 1)))) return block(REASONS.hooksPath);
    }
    if (option === "--config-env" && value !== undefined && isHooksPathKey(value.split("=")[0] ?? "")) return block(REASONS.hooksPath);
  }
  const subcommand = args[i];
  const rest = args.slice(i + 1);
  switch (subcommand) {
    case "commit":
      return checkCommit(rest);
    case "merge":
      return hasNoVerify(optionsBeforeDoubleDash(rest)) ? block(REASONS.noVerify) : ALLOW;
    case "push":
      return checkPush(rest, () => context.currentBranch(dir));
    case "config":
      return checkConfig(rest);
    default:
      return ALLOW;
  }
}

/** `--name=value` → [`--name`, `value`]; anything else → [arg]. Short options keep attached values for the caller. */
function splitOption(arg: string): [string, string | undefined] {
  if (arg.startsWith("--")) {
    const eq = arg.indexOf("=");
    return eq === -1 ? [arg, undefined] : [arg.slice(0, eq), arg.slice(eq + 1)];
  }
  if (arg.length > 2 && (arg.startsWith("-C") || arg.startsWith("-c"))) return [arg.slice(0, 2), arg.slice(2)];
  return [arg, undefined];
}

function optionsBeforeDoubleDash(args: readonly string[]): string[] {
  const end = args.indexOf("--");
  return (end === -1 ? args : args.slice(0, end)).filter((arg) => arg.startsWith("-"));
}

/** Git accepts any unambiguous prefix of a long option; `--no-veri` is the shortest that can only mean `--no-verify`. */
function isLongOption(arg: string, option: string, shortest: number): boolean {
  const [name = ""] = splitOption(arg);
  return name.length >= shortest && option.startsWith(name);
}

function hasNoVerify(options: readonly string[]): boolean {
  return options.some((arg) => isLongOption(arg, "--no-verify", "--no-veri".length));
}

const COMMIT_LONG_WITH_VALUE = new Set([
  "--message",
  "--file",
  "--author",
  "--date",
  "--template",
  "--reuse-message",
  "--reedit-message",
  "--fixup",
  "--squash",
  "--cleanup",
  "--trailer",
  "--pathspec-from-file",
]);
// Short options that take a value: m, F, C, c, t take the rest of the cluster or the next word; S and u take only an attached value.
const COMMIT_SHORT_WITH_VALUE = new Set(["m", "F", "C", "c", "t"]);
const COMMIT_SHORT_ATTACHED_ONLY = new Set(["S", "u"]);

function checkCommit(args: readonly string[]): Verdict {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--") break;
    if (arg.startsWith("--")) {
      if (hasNoVerify([arg])) return block(REASONS.noVerify);
      const [name, attached] = splitOption(arg);
      if (attached === undefined && COMMIT_LONG_WITH_VALUE.has(name)) i++;
    } else if (arg.startsWith("-") && arg.length > 1) {
      for (let j = 1; j < arg.length; j++) {
        const flag = arg.charAt(j);
        if (flag === "n") return block(REASONS.noVerify);
        if (COMMIT_SHORT_ATTACHED_ONLY.has(flag)) break;
        if (COMMIT_SHORT_WITH_VALUE.has(flag)) {
          if (j === arg.length - 1) i++;
          break;
        }
      }
    }
  }
  return ALLOW;
}

const PUSH_LONG_WITH_VALUE = new Set(["--repo", "--receive-pack", "--exec", "--push-option"]);
// Each with its shortest unambiguous prefix among git push's options.
const PUSH_UPDATES_MAIN = [
  { option: "--all", shortest: "--al".length },
  { option: "--branches", shortest: "--b".length },
  { option: "--prune", shortest: "--pru".length },
];

function checkPush(args: readonly string[], currentBranch: () => string | undefined): Verdict {
  const positional: string[] = [];
  let deleting = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const [name, attached] = splitOption(arg);
      if (hasNoVerify([arg])) return block(REASONS.noVerify);
      // `--for` is the shortest prefix that can only mean --force, --force-with-lease or --force-if-includes.
      if ((name.length >= "--for".length && "--force".startsWith(name)) || name.startsWith("--force")) return block(REASONS.force);
      if (isLongOption(arg, "--mirror", "--m".length)) return block(REASONS.force);
      if (PUSH_UPDATES_MAIN.some(({ option, shortest }) => isLongOption(arg, option, shortest))) return block(REASONS.main);
      if (isLongOption(arg, "--delete", "--de".length)) deleting = true;
      if (attached === undefined && PUSH_LONG_WITH_VALUE.has(name)) i++;
    } else if (arg.startsWith("-") && arg.length > 1) {
      for (let j = 1; j < arg.length; j++) {
        const flag = arg.charAt(j);
        // -n on push is --dry-run, which pushes nothing, so it is allowed.
        if (flag === "f") return block(REASONS.force);
        if (flag === "d") deleting = true;
        if (flag === "o") {
          if (j === arg.length - 1) i++;
          break;
        }
      }
    } else positional.push(arg);
  }

  const refspecs = positional.slice(1);
  if (refspecs.length === 0) return currentBranch() === PROTECTED_BRANCH ? block(REASONS.main) : ALLOW;
  for (const refspec of refspecs) {
    if (refspec.startsWith("+")) return block(REASONS.force);
    const colon = refspec.indexOf(":");
    const source = colon === -1 ? refspec : refspec.slice(0, colon);
    const target = colon === -1 ? refspec : refspec.slice(colon + 1);
    const branch =
      target === "HEAD" || target === "@" || (colon === -1 && (source === "HEAD" || source === "@")) ? currentBranch() : target;
    if (branch !== undefined && isProtected(branch)) return block(REASONS.main);
    if (deleting && isProtected(source)) return block(REASONS.main);
  }
  return ALLOW;
}

function isProtected(ref: string): boolean {
  return ref.replace(/^refs\/heads\//, "") === PROTECTED_BRANCH;
}

function isHooksDir(value: string): boolean {
  return value.replace(/^\.\//, "").replace(/\/+$/, "") === HOOKS_DIR;
}

function isHooksPathKey(key: string): boolean {
  return key.toLowerCase() === "core.hookspath";
}

const CONFIG_READS = new Set(["--get", "--get-all", "--get-regexp", "--list", "-l", "get", "list", "--show-origin", "--show-scope"]);
const CONFIG_REMOVES = new Set(["--unset", "--unset-all", "unset", "--remove-section"]);
const CONFIG_WITH_VALUE = new Set(["--file", "-f", "--blob", "--type", "--default", "--comment", "--value"]);

function checkConfig(args: readonly string[]): Verdict {
  const words: string[] = [];
  let reading = false;
  let removing = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    const [name, attached] = splitOption(arg);
    if (CONFIG_READS.has(name)) reading = true;
    else if (CONFIG_REMOVES.has(name)) removing = true;
    else if (name.startsWith("-")) {
      if (attached === undefined && CONFIG_WITH_VALUE.has(name)) i++;
    } else words.push(arg);
  }
  // `git config set core.hooksPath x` (Git 2.46+) has a leading subcommand word.
  if (words[0] === "set") words.shift();
  const keyIndex = words.findIndex(isHooksPathKey);
  if (keyIndex === -1 || reading) return ALLOW;
  if (removing) return block(REASONS.hooksPath);
  const value = words[keyIndex + 1];
  if (value === undefined) return ALLOW;
  return isHooksDir(value) ? ALLOW : block(REASONS.hooksPath);
}

// ---------------------------------------------------------------------------
// The hook's input and output, per harness.

export type HookInput =
  | { readonly kind: "claude"; readonly command: string; readonly cwd: string | undefined }
  | { readonly kind: "cursor"; readonly command: string; readonly cwd: string | undefined }
  | { readonly kind: "unknown" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/** Reads a harness's hook payload: Claude Code's `tool_input.command`, or Cursor's top-level `command`. */
export function parseHookInput(raw: string): HookInput {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return { kind: "unknown" };
  }
  if (!isRecord(payload)) return { kind: "unknown" };
  const cwd = text(payload.cwd);
  const toolInput = payload.tool_input;
  if (isRecord(toolInput)) {
    const command = text(toolInput.command);
    return command === undefined ? { kind: "unknown" } : { kind: "claude", command, cwd };
  }
  const command = text(payload.command);
  return command === undefined ? { kind: "unknown" } : { kind: "cursor", command, cwd };
}

/** What to print for a verdict, or undefined to print nothing (the harness carries on as it would without the hook). */
export function hookOutput(input: HookInput, verdict: Verdict): string | undefined {
  if (verdict.kind === "allow" || input.kind === "unknown") return undefined;
  if (input.kind === "claude") {
    return JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: verdict.reason },
    });
  }
  return JSON.stringify({ permission: "deny", user_message: verdict.reason, agent_message: verdict.reason });
}
