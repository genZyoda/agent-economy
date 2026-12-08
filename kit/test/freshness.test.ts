// The stale-checkout guard against real temporary git repositories: an
// "origin" and a clone of it, moved around to look stale or current. setup and
// deploy run with the fake wrangler, to check a stale checkout changes nothing.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { runDeploy } from "../../scripts/setup/deploy.ts";
import { checkFreshness, type FreshnessCheck } from "../../scripts/setup/freshness.ts";
import { runSetup } from "../../scripts/setup/run.ts";
import { spawnRunner } from "../../scripts/setup/runner.ts";
import { tempHome } from "./helpers.ts";
import { OPTIONS, fakeBackOffice, fakeRunner, newCloud, scriptedPrompter, setupDeps, tempRepo, type Cloud } from "./setup-fakes.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

function commit(dir: string, name: string) {
  writeFileSync(join(dir, `${name}.txt`), name);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", name);
  return git(dir, "rev-parse", "HEAD");
}

/** An origin with three commits on main, and a clone of it (on main, current). */
function repos(t: TestContext, clone?: string) {
  const root = tempHome(t);
  const origin = join(root, "origin");
  mkdirSync(origin);
  git(origin, "init", "-q");
  commit(origin, "one");
  commit(origin, "two");
  commit(origin, "three");
  const dir = clone ?? join(root, "clone");
  if (clone) {
    git(dir, "init", "-q");
    git(dir, "remote", "add", "origin", origin);
    git(dir, "fetch", "-q", "origin");
    git(dir, "checkout", "-q", "-b", "main", "origin/main");
  } else git(root, "clone", "-q", origin, dir);
  return { root, origin, clone: dir };
}

/** The guard's check with test defaults: no terminal, no override, compared with origin. */
function check(repoDir: string, extra: Partial<FreshnessCheck> = {}) {
  const lines: string[] = [];
  const value: FreshnessCheck = {
    git: spawnRunner,
    repoDir,
    log: (line) => lines.push(line),
    action: "Deploying the back office",
    command: "npm run deploy",
    upstream: true,
    allowStale: false,
    ...extra,
  };
  return { value, output: () => lines.join("\n") };
}

test("freshness: a folder that isn't a git clone goes ahead with nothing to stamp", async (t) => {
  const { value, output } = check(tempHome(t));
  assert.deepEqual(await checkFreshness(value), { ok: true, commit: undefined });
  assert.equal(output(), "");
});

test("freshness: a clone level with origin's main goes ahead and stamps HEAD", async (t) => {
  const { clone } = repos(t);
  const { value, output } = check(clone);
  assert.deepEqual(await checkFreshness(value), { ok: true, commit: git(clone, "rev-parse", "HEAD") });
  assert.equal(output(), "");
});

test("freshness: an old branch behind origin's main is refused without a terminal, naming the branch, the count and the fix", async (t) => {
  const { clone } = repos(t);
  git(clone, "checkout", "-q", "-b", "old-feature", "HEAD~2");
  commit(clone, "feature");
  const { value, output } = check(clone);
  const result = await checkFreshness(value);
  assert.equal(result.ok, false);
  assert.match(output(), /This checkout \(branch old-feature\) looks out of date: it is 2 commits behind origin\/main\./);
  assert.match(output(), /`git checkout main && git pull`/);
  assert.match(output(), /run `npm run deploy -- --allow-stale` to go ahead anyway/);
  assert.doesNotMatch(output(), /npm run update/, "no releases yet, so update isn't offered");
});

test("freshness: a local main that wasn't pulled counts as behind too", async (t) => {
  const { clone, origin } = repos(t);
  commit(origin, "four");
  const { value, output } = check(clone);
  assert.equal((await checkFreshness(value)).ok, false);
  assert.match(output(), /branch main\) looks out of date: it is 1 commit behind origin\/main/);
});

test("freshness: on a terminal it asks, and only a yes goes ahead; --allow-stale goes ahead saying so", async (t) => {
  const { clone } = repos(t);
  git(clone, "checkout", "-q", "--detach", "HEAD~1");
  const asked: string[] = [];
  const answer = (reply: string) => async (question: string) => {
    asked.push(question);
    return reply;
  };
  assert.equal((await checkFreshness(check(clone, { ask: answer("") }).value)).ok, false);
  assert.equal((await checkFreshness(check(clone, { ask: answer("n") }).value)).ok, false);
  const yes = check(clone, { ask: answer("y") });
  assert.deepEqual(await checkFreshness(yes.value), { ok: true, commit: git(clone, "rev-parse", "HEAD") });
  assert.match(yes.output(), /a detached HEAD at [0-9a-f]{7}\) looks out of date: it is 1 commit behind/);
  assert.match(asked[0] ?? "", /Deploying the back office from this checkout anyway\? \[y\/N\]/);

  const allowed = check(clone, { allowStale: true });
  assert.equal((await checkFreshness(allowed.value)).ok, true);
  assert.match(allowed.output(), /Going ahead anyway \(--allow-stale\)/);
});

test("freshness: a clone on the latest release follows releases, even with main moved on; an older release is behind", async (t) => {
  const { clone, origin } = repos(t);
  git(origin, "tag", "v0.1.0", "HEAD~1");
  git(origin, "tag", "v0.2.0", "HEAD");
  commit(origin, "unreleased");
  git(clone, "fetch", "-q", "--tags", "origin");

  git(clone, "reset", "-q", "--hard", "v0.2.0");
  const current = check(clone);
  assert.equal((await checkFreshness(current.value)).ok, true, current.output());

  git(clone, "reset", "-q", "--hard", "v0.1.0");
  const old = check(clone);
  assert.equal((await checkFreshness(old.value)).ok, false);
  assert.match(old.output(), /it doesn't include the latest release, v0\.2\.0 \(1 commit behind it\)/);
  assert.match(old.output(), /or `npm run update`, if you follow releases/);

  // v0.10.0 is newer than v0.9.0 and v0.2.0.
  git(origin, "tag", "v0.9.0", "HEAD~1");
  git(origin, "tag", "v0.10.0", "HEAD");
  git(clone, "reset", "-q", "--hard", "v0.2.0");
  const behindTen = check(clone);
  assert.equal((await checkFreshness(behindTen.value)).ok, false);
  assert.match(behindTen.output(), /latest release, v0\.10\.0/);
});

test("freshness: a shallow clone can't prove ancestry, so it is a note, never a block", async (t) => {
  const { root, origin } = repos(t);
  git(origin, "tag", "v0.1.0", "HEAD~1");
  const shallow = join(root, "shallow");
  git(root, "clone", "-q", "--depth", "1", `file://${origin}`, shallow);
  const { value, output } = check(shallow, { liveCommit: async () => "0123456789abcdef0123456789abcdef01234567" });
  assert.deepEqual(await checkFreshness(value), { ok: true, commit: git(shallow, "rev-parse", "HEAD") });
  assert.match(output(), /shallow clone, so it can't be checked/);
});

test("freshness: a failed fetch is a note, never a block", async (t) => {
  const { clone, root } = repos(t);
  git(clone, "checkout", "-q", "--detach", "HEAD~2");
  git(clone, "remote", "set-url", "origin", join(root, "nowhere"));
  const { value, output } = check(clone);
  assert.equal((await checkFreshness(value)).ok, true);
  assert.match(output(), /Couldn't fetch origin to check this checkout is current \(.+\)\. Going ahead with what it has\./);
});

test("freshness: a live back office deployed from a commit this checkout lacks is refused; an older or unstamped one isn't", async (t) => {
  const { clone, origin } = repos(t);
  const newest = git(origin, "rev-parse", "HEAD");
  const oldest = git(origin, "rev-parse", "HEAD~2");
  git(clone, "checkout", "-q", "-b", "fork", "HEAD~1");
  // Compared with the live back office alone, as update does after moving to the latest release.
  const live = (commit: string | undefined) => check(clone, { upstream: false, liveCommit: async () => commit });

  const rollback = live(newest);
  assert.equal((await checkFreshness(rollback.value)).ok, false);
  assert.match(
    rollback.output(),
    new RegExp(`deployed from commit ${newest.slice(0, 7)}, which has 1 commit this checkout doesn't, so deploying would roll them back`),
  );

  const elsewhere = live("0123456789abcdef0123456789abcdef01234567");
  assert.equal((await checkFreshness(elsewhere.value)).ok, false);
  assert.match(elsewhere.output(), /deployed from commit 0123456, which isn't in this checkout/);

  for (const fine of [oldest, git(clone, "rev-parse", "HEAD"), undefined]) {
    const result = live(fine);
    assert.equal((await checkFreshness(result.value)).ok, true, result.output());
    assert.equal(result.output(), "");
  }
});

test("deploy from a stale checkout changes nothing; from a current one it stamps the commit on the Worker", async (t) => {
  const deployed: { cloud?: Cloud } = {};
  const api = await fakeBackOffice(t, () => deployed.cloud);
  const cloud = newCloud(api.url);
  deployed.cloud = cloud;
  const runner = fakeRunner(cloud);
  const repo = tempRepo(t);
  const { deps } = setupDeps(t, { runner, prompt: scriptedPrompter().prompt, repo });
  assert.equal(await runSetup({ ...OPTIONS, engines: ["claude"] }, deps), true);
  repos(t, repo);
  const local = join(repo, "worker", "wrangler.local.jsonc");
  const freshness = { git: spawnRunner, command: "npm run deploy", upstream: true, allowStale: false };

  git(repo, "checkout", "-q", "-b", "old", "HEAD~1");
  runner.calls.length = 0;
  const stale: string[] = [];
  const before = existsSync(local);
  assert.equal(await runDeploy({ run: runner.run, log: (line) => stale.push(line), repoDir: repo, env: {}, freshness }), false);
  assert.equal(before, true);
  assert.deepEqual(runner.calls, [], "nothing ran: no migration, no deploy");
  assert.match(stale.join("\n"), /branch old\) looks out of date: it is 1 commit behind origin\/main/);

  git(repo, "checkout", "-q", "main");
  const head = git(repo, "rev-parse", "HEAD");
  const output: string[] = [];
  assert.equal(
    await runDeploy({ run: runner.run, log: (line) => output.push(line), repoDir: repo, env: {}, freshness }),
    true,
    output.join("\n"),
  );
  assert.deepEqual(runner.lines(), [
    "npx wrangler d1 migrations apply agent-economy --remote --config worker/wrangler.local.jsonc",
    `npx wrangler deploy --config worker/wrangler.local.jsonc --var DEPLOYED_COMMIT:${head}`,
  ]);
});

test("setup from a stale checkout stops before signing in, deploying or installing the kit", async (t) => {
  const runner = fakeRunner(newCloud("http://127.0.0.1:9"));
  const repo = tempRepo(t);
  repos(t, repo);
  git(repo, "checkout", "-q", "-b", "all-old", "HEAD~2");
  for (const joining of [false, true]) {
    const { deps, output, home } = setupDeps(t, { runner, prompt: scriptedPrompter().prompt, repo });
    const ok = await runSetup(
      { ...OPTIONS, join: joining, printKey: true, api: joining ? "http://127.0.0.1:9" : undefined, engines: ["claude"] },
      { ...deps, stdoutIsTTY: false, git: spawnRunner, liveCommit: async () => undefined },
    );
    const text = output.join("\n");
    assert.equal(ok, false);
    assert.deepEqual(runner.calls, [], "nothing ran");
    assert.match(text, /branch all-old\) looks out of date: it is 2 commits behind origin\/main/);
    assert.match(text, joining ? /Installing the kit from it/ : /Deploying the back office and installing the kit from it/);
    assert.match(text, joining ? /`npm run setup -- --join --allow-stale`/ : /`npm run setup -- --allow-stale`/);
    assert.equal(existsSync(join(home, ".agent-economy", "kit")), false, "the kit wasn't installed");
    assert.equal(existsSync(join(repo, "worker", "wrangler.local.jsonc")), false, "no local config was written");
  }
});
