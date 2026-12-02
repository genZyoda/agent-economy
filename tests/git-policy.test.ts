import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { REASONS, checkCommand, hookOutput, parseHookInput, simpleCommands, type PolicyContext } from "../scripts/git-policy.ts";

const onBranch = (branch: string | undefined): PolicyContext => ({ currentBranch: () => branch });
const feature = onBranch("feature/guardrails");

function verdict(command: string, context = feature) {
  const result = checkCommand(command, context);
  return result.kind === "allow" ? "allow" : result.reason;
}

test("the shell reader resolves quotes, escapes, separators and heredocs", () => {
  assert.deepEqual(simpleCommands(`git commit -m "a --no-verify b" && git push`), [
    ["git", "commit", "-m", "a --no-verify b"],
    ["git", "push"],
  ]);
  assert.deepEqual(simpleCommands(`echo 'x; y' | cat; (cd sub && git status)`), [
    ["echo", "x; y"],
    ["cat"],
    ["cd", "sub"],
    ["git", "status"],
  ]);
  assert.deepEqual(simpleCommands(`git log > out.txt 2>&1`), [["git", "log"]]);
  assert.deepEqual(simpleCommands(`git commit -F - <<'EOF'\ngit push --force\nEOF\ngit status`), [
    ["git", "commit", "-F", "-"],
    ["git", "status"],
  ]);
  assert.deepEqual(simpleCommands(`git \\\n  push # a comment with --force`), [["git", "push"]]);
});

test("commit: --no-verify and -n are refused, message text is not", () => {
  for (const command of [
    "git commit --no-verify -m wip",
    "git commit -m wip --no-verify",
    "git commit --no-veri -m wip",
    "git commit -n -m wip",
    "git commit -anm wip",
    "git commit -an",
    "cd worker && git commit -qn",
    "GIT_AUTHOR_NAME=x git commit -n",
    "env FOO=1 git -C sub commit -n",
    "sudo git commit --no-verify",
    `bash -c "git commit --no-verify -m x"`,
    `sh -lc 'git add . && git commit -n'`,
    "git merge --no-verify feature",
    `bash -o pipefail -c "git commit --no-verify -m x"`,
    `bash -eo pipefail -c "git commit -n"`,
    `bash -ceo pipefail "git commit -n"`,
    `bash --norc -c "git commit -n"`,
    `bash --rcfile empty +x -c -e "git commit -n"`,
  ]) {
    assert.equal(verdict(command), REASONS.noVerify, command);
  }
  for (const command of [
    `git commit -m "Block --no-verify in agent hooks"`,
    `git commit -m 'explain why -n is refused'`,
    `git commit -m "$(cat <<'EOF'\nAdd guard for --no-verify and git push --force\nEOF\n)"`,
    `git commit -F - <<'EOF'\nDon't run git commit -n or git push -f\nEOF`,
    "git commit -mno-verify",
    "git commit -m -n",
    "git commit --message --no-verify",
    "git commit --no-verbose -m x",
    "git commit -am wip -- -n",
    "git commit -S -m signed",
    "git commit --amend --no-edit",
    "git merge -n feature",
    "echo git commit --no-verify",
    "grep -rn -- '--no-verify' scripts",
  ]) {
    assert.equal(verdict(command), "allow", command);
  }
});

test("push: force in every spelling is refused", () => {
  for (const command of [
    "git push --force",
    "git push -f origin feature",
    "git push origin feature -f",
    "git push -uf origin feature",
    "git push --force-with-lease",
    "git push --force-with-lease=feature:abc123 origin feature",
    "git push --forc origin feature",
    "git push --force-if-includes origin feature",
    "git push origin +feature",
    "git push origin +HEAD:feature",
    "git push --mirror",
    "git push --m origin",
    `bash -o pipefail -c "git push --force"`,
    "git -c color.ui=never push --force",
    "true; git push -f",
    "git status && git push --force 2>&1 | tail",
  ]) {
    assert.equal(verdict(command), REASONS.force, command);
  }
  for (const command of [
    "git push -u origin feature",
    "git push origin feature --follow-tags",
    "git push -n origin feature",
    "git push --dry-run",
    "git push --progress origin feature",
    "git push --atomic origin feature",
    `bash -o pipefail -c "git push origin feature"`,
    `bash -o pipefail deploy.sh "git push --force"`,
    "git push origin v1.2.0",
    "git push -o ci.skip origin feature",
    `git push origin feature # never --force`,
  ]) {
    assert.equal(verdict(command), "allow", command);
  }
});

test("push: main is refused, by name, through HEAD while on main, or by default", () => {
  for (const command of [
    "git push origin main",
    "git push origin HEAD:main",
    "git push origin feature:main",
    "git push origin feature:refs/heads/main",
    "git push origin :main",
    "git push origin --delete main",
    "git push -d origin main",
    "git push --all origin",
    "git push --branches",
    "git push --al origin",
    "git push --br origin",
    "git push --pru origin",
    "git push --de origin main",
    "git push --prune origin",
  ]) {
    assert.equal(verdict(command), REASONS.main, command);
  }
  const onMain = onBranch("main");
  for (const command of ["git push", "git push origin", "git push -u origin HEAD", "git push origin @"]) {
    assert.equal(verdict(command, onMain), REASONS.main, command);
    assert.equal(verdict(command), "allow", `${command} (on a feature branch)`);
  }
  assert.equal(verdict("git push", onBranch(undefined)), "allow", "unknown branch (detached or no repository)");
  assert.equal(verdict("git push origin main:backup-main"), "allow", "pushing local main to another branch");
  assert.equal(verdict("git push origin maintenance"), "allow");
  assert.equal(verdict("git pull origin main"), "allow");
  assert.equal(verdict("git fetch origin main && git rebase origin/main"), "allow");

  let asked: string | undefined;
  checkCommand("git -C ../other push", { currentBranch: (dir) => ((asked = dir), undefined) });
  assert.equal(asked, "../other", "the branch is read where -C points");
});

test("config: turning the hooks off is refused, installing them is not", () => {
  for (const command of [
    "git config core.hooksPath /dev/null",
    "git config --local core.hookspath .git/hooks",
    "git config set core.hooksPath elsewhere",
    "git config --unset core.hooksPath",
    "git config unset core.hooksPath",
    "git -c core.hooksPath=/dev/null push",
    "git -ccore.hooksPath=/dev/null commit -m x",
    "git -c core.hooksPath push",
    "git --config-env=core.hooksPath=HOOKS_DIR push",
  ]) {
    assert.equal(verdict(command), REASONS.hooksPath, command);
  }
  for (const command of [
    "git config core.hooksPath .githooks",
    "git config core.hooksPath .githooks/",
    "git config core.hooksPath ./.githooks",
    "git -c core.hooksPath=.githooks push -u origin feature",
    "git config --get core.hooksPath",
    "git config core.hooksPath",
    "git config user.name Someone",
    "npm run hooks:install",
  ]) {
    assert.equal(verdict(command), "allow", command);
  }
});

test("each harness's payload is read and answered in its own shape", () => {
  const claude = parseHookInput(
    JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git push -f" }, cwd: "/repo" }),
  );
  assert.deepEqual(claude, { kind: "claude", command: "git push -f", cwd: "/repo" });
  const denied = hookOutput(claude, { kind: "block", reason: REASONS.force });
  assert.ok(denied);
  assert.deepEqual(JSON.parse(denied), {
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: REASONS.force },
  });
  assert.equal(hookOutput(claude, { kind: "allow" }), undefined, "allowed commands get no answer, so normal permissions apply");

  const cursor = parseHookInput(JSON.stringify({ hook_event_name: "beforeShellExecution", command: "git commit -n", cwd: "/repo" }));
  assert.deepEqual(cursor, { kind: "cursor", command: "git commit -n", cwd: "/repo" });
  const cursorDenied = hookOutput(cursor, { kind: "block", reason: REASONS.noVerify });
  assert.ok(cursorDenied);
  assert.deepEqual(JSON.parse(cursorDenied), { permission: "deny", user_message: REASONS.noVerify, agent_message: REASONS.noVerify });
  assert.equal(hookOutput(cursor, { kind: "allow" }), undefined);

  for (const raw of ["", "not json", "[]", "{}", JSON.stringify({ tool_input: { file_path: "x" } })]) {
    assert.deepEqual(parseHookInput(raw), { kind: "unknown" }, raw);
  }
});

test("the hook script refuses over stdin, as the harness runs it", () => {
  const run = (payload: unknown) =>
    spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/git-guard.ts"], {
      input: JSON.stringify(payload),
      encoding: "utf8",
    });
  const refused = run({ tool_name: "Bash", tool_input: { command: "git push --force-with-lease" }, cwd: process.cwd() });
  assert.equal(refused.status, 0);
  assert.match(refused.stdout, /"permissionDecision":"deny"/);
  const allowed = run({ tool_name: "Bash", tool_input: { command: "git status" }, cwd: process.cwd() });
  assert.equal(allowed.status, 0);
  assert.equal(allowed.stdout, "");
  const garbage = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/git-guard.ts"], {
    input: "{",
    encoding: "utf8",
  });
  assert.equal(garbage.status, 0, "unreadable input fails open");
});

test("the committed hook configuration runs the guard", () => {
  const claude: unknown = JSON.parse(readFileSync(".claude/settings.json", "utf8"));
  assert.match(JSON.stringify(claude), /PreToolUse.*"matcher":"Bash".*scripts\/git-guard\.ts/);
  const cursor: unknown = JSON.parse(readFileSync(".cursor/hooks.json", "utf8"));
  assert.match(JSON.stringify(cursor), /beforeShellExecution.*scripts\/git-guard\.ts/);
  const prePush = readFileSync(".githooks/pre-push", "utf8");
  assert.match(prePush, /npm run --silent check:quick/);
});
