// `npm run update`, stage 1 against real git repositories (an "origin" with two
// tagged releases and a clone on the first), stage 2 with a fake runner.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { readJson, writeConfig } from "../lib/config.ts";
import { install } from "../lib/install.ts";
import { isRecord } from "../lib/json.ts";
import { spawnRunner, type Command, type CommandRunner } from "../../scripts/setup/runner.ts";
import { desktopSettingsPath, signDesktopIn } from "../../scripts/setup/desktop.ts";
import { lastUpdatePath, porcelainLines, runAfterPull, runUpdate, type UpdateDeps } from "../../scripts/update/run.ts";
import { TEMPLATE, scriptedPrompter } from "./setup-fakes.ts";
import { tempHome } from "./helpers.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

const changelog = (version: string, todo: string) =>
  `# Changelog\n\n## Unreleased\n\n### What you need to do\n\nNothing.\n\n### Changes\n\n## ${version} (2026-01-01)\n\n### What you need to do\n\n${todo}\n\n### Changes\n\n- Something.\n`;

function release(dir: string, version: string, todo = "Nothing.") {
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "agent-economy", version }, null, 2) + "\n");
  writeFileSync(join(dir, "CHANGELOG.md"), changelog(version, todo));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", `Release ${version}`);
  git(dir, "tag", `v${version}`);
}

/** An origin with v0.1.0 and v0.2.0, and a clone of it on v0.1.0. */
function repos(t: TestContext) {
  const root = tempHome(t);
  const origin = join(root, "origin");
  mkdirSync(origin);
  git(origin, "init", "-q");
  release(origin, "0.1.0");
  release(origin, "0.2.0", "Trust the new hooks in Codex with `/hooks`.");
  const clone = join(root, "clone");
  git(root, "clone", "-q", origin, clone);
  git(clone, "reset", "-q", "--hard", "v0.1.0");
  mkdirSync(join(clone, "node_modules"));
  return { root, origin, clone, home: join(root, "home") };
}

/** Real git; npm and the stage-2 node process are recorded, not run. */
function runner() {
  const calls: Command[] = [];
  const run: CommandRunner = async (command) => {
    calls.push(command);
    if (command.command === "git") return spawnRunner(command);
    return { code: 0, stdout: "", stderr: "" };
  };
  return { calls, run };
}

function deps(repoDir: string, home: string, run: CommandRunner, extra: Partial<UpdateDeps> = {}) {
  const lines: string[] = [];
  mkdirSync(home, { recursive: true });
  const value: UpdateDeps = {
    run,
    prompt: scriptedPrompter().prompt,
    log: (line) => lines.push(line),
    repoDir,
    home,
    platform: "linux",
    env: {},
    interactive: false,
    node: "/usr/bin/node",
    ...extra,
  };
  return { deps: value, output: () => lines.join("\n") };
}

const head = (dir: string) => git(dir, "describe", "--tags", "--exact-match", "HEAD");
const lastUpdate = (home: string) => {
  const value = readJson(lastUpdatePath(home));
  assert.ok(isRecord(value));
  return value;
};

test("update stops on local changes and changes nothing", async (t) => {
  const { clone, home } = repos(t);
  writeFileSync(join(clone, "package.json"), "{}\n");
  const { calls, run } = runner();
  const { deps: d, output } = deps(clone, home, run);
  assert.equal(await runUpdate({ yes: true, desktop: true }, d), false);
  // The first line keeps its leading space: " M" is git's own column for a change not yet staged.
  assert.match(output(), /local changes[^\n]*:\n {3}M package\.json\n[\s\S]*run `npm run update` again/);
  assert.ok(!calls.some((c) => c.args.includes("fetch")), "nothing fetched");
  assert.equal(lastUpdate(home).ok, false);
  assert.equal(lastUpdate(home).step, "local-changes", "the record names where it stopped");
});

test("porcelain lines keep their leading status column; only line ends are trimmed", () => {
  assert.deepEqual(porcelainLines(" M package.json\nM  README.md\r\n M worker/src/index.ts\n\n"), [
    " M package.json",
    "M  README.md",
    " M worker/src/index.ts",
  ]);
  assert.deepEqual(porcelainLines(""), []);
  assert.deepEqual(porcelainLines("\n  \n"), []);
});

test("without a terminal it needs --yes, and with it moves to the latest release and runs stage 2 there", async (t) => {
  const { clone, home } = repos(t);
  const first = runner();
  const unconfirmed = deps(clone, home, first.run);
  assert.equal(await runUpdate({ yes: false, desktop: true }, unconfirmed.deps), false);
  assert.match(unconfirmed.output(), /0\.2\.0 is out; this clone is on 0\.1\.0[\s\S]*Trust the new hooks in Codex[\s\S]*--yes/);
  assert.equal(head(clone), "v0.1.0", "not moved");

  const { calls, run } = runner();
  const { deps: d, output } = deps(clone, home, run);
  assert.equal(await runUpdate({ yes: true, desktop: false }, d), true);
  assert.equal(head(clone), "v0.2.0");
  assert.match(output(), /Moved main to v0\.2\.0/);
  assert.ok(!calls.some((c) => c.command === "npm"), "the lockfile didn't change, so no npm ci");
  const stage2 = calls.find((c) => c.command === "/usr/bin/node");
  assert.deepEqual(stage2?.args.slice(-5), ["--after-pull", "--from", "0.1.0", "--no-desktop", "--yes"]);
  assert.ok(stage2?.args.includes(join(clone, "scripts", "update.ts")), "stage 2 runs the release's own script");
});

test("asked on a terminal, no means nothing changes", async (t) => {
  const { clone, home } = repos(t);
  const { run } = runner();
  const { deps: d, output } = deps(clone, home, run, { interactive: true, prompt: scriptedPrompter({ ask: ["n"] }).prompt });
  assert.equal(await runUpdate({ yes: false, desktop: true }, d), false);
  assert.equal(head(clone), "v0.1.0");
  assert.match(output(), /Not updating\. Nothing was changed\./);
});

test("a branch with its own commits is never merged or reset", async (t) => {
  const { clone, home } = repos(t);
  writeFileSync(join(clone, "mine.txt"), "mine\n");
  git(clone, "add", "mine.txt");
  git(clone, "commit", "-qm", "mine");
  const before = git(clone, "rev-parse", "HEAD");
  const { run } = runner();
  const { deps: d, output } = deps(clone, home, run);
  assert.equal(await runUpdate({ yes: true, desktop: true }, d), false);
  assert.equal(git(clone, "rev-parse", "HEAD"), before);
  assert.match(output(), /has commits that aren't in v0\.2\.0/);
});

test("re-running on the latest release moves nothing and still lets stage 2 check each part", async (t) => {
  const { clone, home } = repos(t);
  git(clone, "merge", "-q", "--ff-only", "v0.2.0");
  const { calls, run } = runner();
  const { deps: d, output } = deps(clone, home, run);
  assert.equal(await runUpdate({ yes: false, desktop: true }, d), true, "no question when nothing moves");
  assert.match(output(), /already has v0\.2\.0/);
  const stage2 = calls.find((c) => c.command === "/usr/bin/node");
  assert.ok(stage2 && !stage2.args.includes("--yes"), "unconfirmed: stage 2 asks before changing anything");
});

/** A clone that deploys: a local Wrangler config with saved ids. */
function deployingClone(t: TestContext) {
  const repo = tempHome(t);
  mkdirSync(join(repo, "worker"), { recursive: true });
  mkdirSync(join(repo, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(repo, "node_modules", ".bin", "wrangler"), "");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "agent-economy", version: "0.2.0" }));
  writeFileSync(join(repo, "worker", "wrangler.jsonc"), TEMPLATE);
  writeFileSync(
    join(repo, "worker", "wrangler.local.jsonc"),
    TEMPLATE.replace("00000000-0000-0000-0000-000000000000", "11111111-1111-1111-1111-111111111111").replace(
      "00000000000000000000000000000000",
      "22222222222222222222222222222222",
    ),
  );
  return repo;
}

test("stage 2: migrations are applied before the deploy, and a failed migration stops before the Worker goes live", async (t) => {
  const repo = deployingClone(t);
  const home = tempHome(t);
  for (const failMigrations of [true, false]) {
    const calls: string[] = [];
    const run: CommandRunner = async (command) => {
      const line = command.args.join(" ");
      calls.push(line);
      if (failMigrations && line.includes("d1 migrations apply")) return { code: 1, stdout: "", stderr: "migration 0013 failed" };
      return { code: 0, stdout: "", stderr: "" };
    };
    const { deps: d, output } = deps(repo, home, run, { backOfficeVersion: async () => "0.1.0" });
    const ok = await runAfterPull({ from: "0.1.0", desktop: true, yes: true }, d);
    const migrate = calls.findIndex((c) => c.includes("d1 migrations apply agent-economy --remote"));
    const deploy = calls.findIndex((c) => c.startsWith("wrangler deploy"));
    assert.ok(migrate >= 0, "migrations applied");
    if (failMigrations) {
      assert.equal(ok, false);
      assert.equal(deploy, -1, "never deployed past a failed migration");
      assert.match(output(), /old one keeps serving/);
      assert.equal(lastUpdate(home).ok, false);
      assert.equal(lastUpdate(home).step, "deploy");
    } else {
      assert.equal(ok, true, output());
      assert.ok(deploy > migrate, "deployed after migrating");
      assert.equal(lastUpdate(home).to, "0.2.0");
    }
  }
});

test("stage 2 won't roll back a back office deployed from newer code, unless --allow-stale; it stamps the release's commit", async (t) => {
  const repo = deployingClone(t);
  git(repo, "init", "-q");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "release");
  const release = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "newer.txt"), "unreleased");
  git(repo, "add", "newer.txt");
  git(repo, "commit", "-qm", "unreleased, deployed from main");
  const newer = git(repo, "rev-parse", "HEAD");
  git(repo, "reset", "-q", "--hard", "HEAD~1");
  const home = tempHome(t);
  for (const [live, allowStale, expected] of [
    [newer, false, false],
    [newer, true, true],
    [release, false, true],
  ] as const) {
    const { calls, run } = runner();
    const { deps: d, output } = deps(repo, home, run, { backOfficeVersion: async () => "0.1.0", backOfficeCommit: async () => live });
    assert.equal(await runAfterPull({ from: "0.1.0", desktop: true, yes: true, allowStale }, d), expected, output());
    const deploy = calls.find((c) => c.args.includes("deploy"));
    if (!expected) {
      assert.equal(deploy, undefined, "nothing deployed");
      assert.match(
        output(),
        /deployed from commit [0-9a-f]{7}, which has 1 commit this checkout doesn't, so deploying would roll them back/,
      );
      assert.match(output(), /`npm run update -- --allow-stale`/);
    } else assert.ok(deploy?.args.includes(`DEPLOYED_COMMIT:${release}`), "the deployed Worker carries its commit");
  }
});

test("stage 2: the kit is reinstalled for the engines it had, and a part already on the release is left alone", async (t) => {
  const repo = tempHome(t);
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "agent-economy", version: "0.0.1" }));
  const home = tempHome(t);
  mkdirSync(join(home, ".claude"), { recursive: true });
  install({ home, engines: ["claude"], log: () => {} });
  const kitPackage = join(home, ".agent-economy", "kit", "package.json");
  writeFileSync(kitPackage, JSON.stringify({ version: "0.0.0" }));
  const { run } = runner();
  const { deps: d, output } = deps(repo, home, run);
  assert.equal(await runAfterPull({ from: "0.0.0", desktop: true, yes: true }, d), true);
  assert.match(output(), /doesn't deploy it[\s\S]*Kit: reinstalling 0\.0\.1 for claude/);
  assert.ok(existsSync(kitPackage));
  assert.notEqual(readFileSync(kitPackage, "utf8"), JSON.stringify({ version: "0.0.0" }), "the kit was copied again");
});

test("stage 2 never changes anything unconfirmed: it asks, or stops without a terminal", async (t) => {
  const repo = deployingClone(t);
  const home = tempHome(t);
  const calls: string[] = [];
  const run: CommandRunner = async (command) => {
    calls.push(command.args.join(" "));
    return { code: 0, stdout: "", stderr: "" };
  };
  const quiet = deps(repo, home, run, { backOfficeVersion: async () => "0.1.0" });
  assert.equal(await runAfterPull({ from: "0.2.0", desktop: true, yes: false }, quiet.deps), false);
  assert.match(quiet.output(), /Not changing anything: run `npm run update -- --yes` to apply pending database migrations and redeploy/);
  const asked = deps(repo, home, run, {
    backOfficeVersion: async () => "0.1.0",
    interactive: true,
    prompt: scriptedPrompter({ ask: ["no"] }).prompt,
  });
  assert.equal(await runAfterPull({ from: "0.2.0", desktop: true, yes: false }, asked.deps), false);
  assert.deepEqual(calls, [], "nothing ran");
  const current = deps(repo, home, run, { backOfficeVersion: async () => "0.2.0" });
  assert.equal(await runAfterPull({ from: "0.2.0", desktop: true, yes: false }, current.deps), true, "nothing to change, nothing to ask");
});

test("stage 2: an installed Life Journey learns this clone and Node before it is rebuilt, keeping its other settings", async (t) => {
  const repo = tempHome(t);
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "agent-economy", version: "0.0.1" }));
  const home = tempHome(t);
  mkdirSync(join(home, "Applications", "Life Journey.app"), { recursive: true });
  const settingsPath = desktopSettingsPath(home);
  mkdirSync(join(settingsPath, ".."), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify({ backOffice: "https://back-office.example", launchAtLogin: true }));
  const { calls, run } = runner();
  const { deps: d, output } = deps(repo, home, run, { platform: "darwin", node: "/opt/node/bin/node" });
  assert.equal(await runAfterPull({ from: "0.0.0", desktop: true, yes: true }, d), true, output());
  assert.deepEqual(JSON.parse(readFileSync(settingsPath, "utf8")), {
    backOffice: "https://back-office.example",
    launchAtLogin: true,
    clone: repo,
    node: "/opt/node/bin/node",
  });
  assert.ok(calls.some((c) => c.args.join(" ") === "run install-app" && c.cwd === join(repo, "desktop")));
});

test("stage 2: a Life Alert.app left beside a current Life Journey.app gets the rebuild that removes it", async (t) => {
  const repo = tempHome(t);
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "agent-economy", version: "0.2.0" }));
  const home = tempHome(t);
  const plist = "<key>CFBundleShortVersionString</key>\n<string>0.2.0</string>";
  for (const name of ["Life Journey", "Life Alert"]) {
    mkdirSync(join(home, "Applications", `${name}.app`, "Contents"), { recursive: true });
    writeFileSync(join(home, "Applications", `${name}.app`, "Contents", "Info.plist"), plist);
  }
  const { calls, run } = runner();
  const { deps: d, output } = deps(repo, home, run, { platform: "darwin" });
  assert.equal(await runAfterPull({ from: "0.2.0", desktop: true, yes: true }, d), true, output());
  assert.ok(
    calls.some((c) => c.args.join(" ") === "run install-app"),
    output(),
  );
});

test("stage 2: a copy still installed as Life Alert is rebuilt as Life Journey, its settings written where the new app adopts them", async (t) => {
  const repo = tempHome(t);
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "agent-economy", version: "0.2.0" }));
  const home = tempHome(t);
  const old = join(home, "Applications", "Life Alert.app", "Contents");
  mkdirSync(old, { recursive: true });
  // Same version as the release: rebuilt anyway, because the name changed.
  writeFileSync(join(old, "Info.plist"), "<key>CFBundleShortVersionString</key>\n<string>0.2.0</string>");
  const oldFolder = join(home, "Library", "Application Support", "Life Alert");
  mkdirSync(oldFolder, { recursive: true });
  writeFileSync(join(oldFolder, "settings.json"), JSON.stringify({ backOffice: "https://back-office.example" }));
  const { calls, run } = runner();
  const { deps: d, output } = deps(repo, home, run, { platform: "darwin", node: "/opt/node/bin/node" });
  assert.equal(await runAfterPull({ from: "0.2.0", desktop: true, yes: true }, d), true, output());
  assert.ok(
    calls.some((c) => c.args.join(" ") === "run install-app"),
    output(),
  );
  assert.equal(
    existsSync(join(home, "Library", "Application Support", "Life Journey")),
    false,
    "the new folder is left for the app to adopt",
  );
  assert.deepEqual(JSON.parse(readFileSync(join(oldFolder, "settings.json"), "utf8")), {
    backOffice: "https://back-office.example",
    clone: repo,
    node: "/opt/node/bin/node",
  });
});

test("stage 2 can't mint Life Journey's pass, so it says what happens when the app has none that works", async (t) => {
  const repo = tempHome(t);
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "agent-economy", version: "0.0.1" }));
  const home = tempHome(t);
  const api = "https://back-office.example";
  writeConfig(home, { api, accessToken: "kit-token", expiresAt: Date.now() + 86400_000 });
  mkdirSync(join(home, "Applications", "Life Journey.app"), { recursive: true });
  const asked: string[] = [];
  const check = async (_api: string, pass: string) => (asked.push(pass), pass === "aep_works");
  const say = /no working pass to decide with/;

  const none = deps(repo, home, runner().run, { platform: "darwin", appPassWorks: check });
  assert.equal(await runAfterPull({ from: "0.0.0", desktop: true, yes: true }, none.deps), true, none.output());
  assert.match(none.output(), say);
  assert.deepEqual(asked, [], "no pass, nothing to ask the back office");

  signDesktopIn(home, { pass: { token: "aep_works", origin: api } });
  const working = deps(repo, home, runner().run, { platform: "darwin", appPassWorks: check });
  assert.equal(await runAfterPull({ from: "0.0.0", desktop: true, yes: true }, working.deps), true, working.output());
  assert.doesNotMatch(working.output(), say);

  signDesktopIn(home, { pass: { token: "aep_revoked", origin: api } });
  const revoked = deps(repo, home, runner().run, { platform: "darwin", appPassWorks: check });
  assert.equal(await runAfterPull({ from: "0.0.0", desktop: true, yes: true }, revoked.deps), true, revoked.output());
  assert.match(revoked.output(), say);
});
