// `npm run update`: move this clone to the latest release and bring everything
// it runs up to that release, in two stages.
//
// 1. With the code that is here now: stop on local changes, fetch the tags,
//    find the newest `vX.Y.Z`, show its "What you need to do" and ask, then
//    fast-forward the current branch to the tag (never a merge, never a reset)
//    and install the dependencies when the lockfile changed.
// 2. With the release's own code, in a fresh process (so a release can change
//    how it is applied): on the machine that deploys, apply every pending
//    database migration and then deploy the Worker (`npm run deploy`'s path:
//    a failed migration stops before the new Worker goes live); reinstall the
//    kit for the engines it was installed into; rebuild Life Journey when it is
//    installed. Each step says what it did.
//
// Safe to re-run: on the latest release already, stage 2 runs only for the
// parts not yet on it. Never unattended: it asks on a terminal, and without
// one it needs --yes, which a person (or their agent, on their say) passes.
// Every process goes through the injected runner, like setup.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { kitPaths, readConfig, writeOwnerJson } from "../../kit/lib/config.ts";
import { CODEX_TRUST_NOTE, install, readManifest } from "../../kit/lib/install.ts";
import { formatVersion, kitRelease, latestVersionTag } from "../../kit/lib/release.ts";
import { sectionBody } from "../../kit/lib/changelog.ts";
import { DESKTOP_APP_BEFORE, desktopSignIn, installedDesktopApp, tellDesktopWhere } from "../setup/desktop.ts";
import { runDeploy } from "../setup/deploy.ts";
import { ALLOW_STALE } from "../setup/freshness.ts";
import { appPassWorks, liveCommit } from "../setup/owner-api.ts";
import type { Prompter } from "../setup/prompt.ts";
import type { CommandRunner } from "../setup/runner.ts";
import { LOCAL_CONFIG } from "../setup/wrangler-config.ts";

export const lastUpdatePath = (home: string) => kitPaths(home).lastUpdate;

export interface UpdateDeps {
  run: CommandRunner;
  prompt: Prompter;
  log: (line: string) => void;
  repoDir: string;
  home: string;
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  /** Whether a person is at a terminal to answer the question. */
  interactive: boolean;
  /** The Node running this, for stage 2. */
  node: string;
  /** For tests: the back office's version, instead of asking its /v1/health. */
  backOfficeVersion?: () => Promise<string | undefined>;
  /** For tests: the commit the back office was deployed from, instead of asking its /v1/health. */
  backOfficeCommit?: () => Promise<string | undefined>;
  /** For tests: whether the back office still takes Life Journey's pass, instead of asking it. */
  appPassWorks?: (api: string, pass: string) => Promise<boolean | undefined>;
}

export interface UpdateOptions {
  /** Confirmed beforehand (a person at no terminal, or Life Journey after its own dialog). */
  yes: boolean;
  desktop: boolean;
  /** Deploy even when the live back office runs a commit this clone doesn't contain (--allow-stale). */
  allowStale?: boolean | undefined;
}

/** What the last update did, for `mirror status` and Life Journey. */
export interface UpdateResult {
  ok: boolean;
  from: string | undefined;
  to: string | undefined;
  finishedAt: string;
  message: string;
  /** Where a failed update stopped, as a fixed word (UPDATE_STEPS); Life Journey names it in its report. */
  step?: UpdateStep | undefined;
}

/** The fixed names of the places an update can stop. "confirm" is the person (or a missing --yes) saying no, never a fault. */
export const UPDATE_STEPS = [
  "clone",
  "local-changes",
  "fetch",
  "branch",
  "confirm",
  "merge",
  "dependencies",
  "deploy",
  "kit",
  "desktop",
] as const;
export type UpdateStep = (typeof UPDATE_STEPS)[number];

/** The version of the installed Life Journey, from its Info.plist (packager copies package.json's version there). */
export function desktopVersion(home: string) {
  try {
    const app = installedDesktopApp(home);
    if (!app) return undefined;
    const plist = readFileSync(join(app, "Contents", "Info.plist"), "utf8");
    return /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
  } catch {
    return undefined;
  }
}

const NODE_TS_FLAGS = ["--experimental-strip-types", "--no-warnings"];

function packageVersion(repoDir: string) {
  try {
    const pkg: unknown = JSON.parse(readFileSync(join(repoDir, "package.json"), "utf8"));
    const version: unknown = pkg && typeof pkg === "object" ? Reflect.get(pkg, "version") : undefined;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

function record(home: string, result: Omit<UpdateResult, "finishedAt">) {
  try {
    writeOwnerJson(home, lastUpdatePath(home), { ...result, finishedAt: new Date().toISOString() });
  } catch {
    // The record is a convenience; the terminal output already said what happened.
  }
}

async function liveVersion(api: string): Promise<string | undefined> {
  try {
    const response = await fetch(`${api}/v1/health`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    const body: unknown = response.ok ? await response.json() : undefined;
    const version: unknown = body && typeof body === "object" ? Reflect.get(body, "version") : undefined;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `git status --porcelain` lines, each as git wrote it. Only line ends are trimmed: a leading space is
 * part of the status (" M file" is changed in the worktree, "M  file" is staged).
 */
export function porcelainLines(stdout: string): string[] {
  return stdout
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "");
}

/** Stage 1. Returns whether everything ended on the latest release. */
export async function runUpdate(options: UpdateOptions, deps: UpdateDeps): Promise<boolean> {
  const { log, repoDir, home } = deps;
  const git = (...args: string[]) => deps.run({ command: "git", args, cwd: repoDir });
  const stop = (step: UpdateStep, message: string, from?: string, to?: string) => {
    log(message);
    record(home, { ok: false, from, to, message, step });
    return false;
  };

  if ((await git("rev-parse", "--is-inside-work-tree")).code !== 0)
    return stop("clone", "This folder isn't a git clone of agent-economy. Run `npm run update` from your clone.");
  const changes = porcelainLines((await git("status", "--porcelain", "--untracked-files=no")).stdout);
  if (changes.length)
    return stop(
      "local-changes",
      [
        "Stopped: this clone has local changes, and an update must not mix with them:",
        ...changes.slice(0, 10).map((line) => `  ${line}`),
        "Commit them on a branch of your own, or set them aside (`git stash`), then run `npm run update` again.",
      ].join("\n"),
    );

  log("Fetching releases…");
  const fetched = await git("fetch", "--quiet", "--tags", "origin");
  if (fetched.code !== 0)
    return stop(
      "fetch",
      `Stopped: couldn't fetch from origin (${fetched.stderr.trim().split("\n")[0] ?? "no answer"}). Check your connection and run it again.`,
    );
  const tags = (await git("tag", "--list", "v*")).stdout.split("\n").filter(Boolean);
  const latest = latestVersionTag(tags);
  const from = packageVersion(repoDir);
  if (!latest) {
    log("No release has been published yet, so there is nothing to update to.");
    record(home, { ok: true, from, to: from, message: "No release published yet." });
    return true;
  }
  const to = formatVersion(latest.version);
  let confirmed = options.yes;
  const contained = (await git("merge-base", "--is-ancestor", latest.tag, "HEAD")).code === 0;

  if (!contained) {
    const branch = await git("symbolic-ref", "--quiet", "--short", "HEAD");
    if (branch.code !== 0)
      return stop("branch", `Stopped: this clone isn't on a branch. Switch to main (\`git switch main\`), then run it again.`, from, to);
    const changelog = (await git("show", `${latest.tag}:CHANGELOG.md`)).stdout;
    const todo = (sectionBody(changelog, to) ?? "")
      .split(/^### Changes\s*$/m)[0]
      ?.replace(/^### What you need to do\s*/m, "")
      .trim();
    log("");
    log(`agent-economy ${to} is out; this clone is on ${from ?? "an earlier version"}.`);
    if (todo) log(`What you need to do (from its notes):\n${todo.replace(/^/gm, "  ")}`);
    log("");
    if (!options.yes) {
      if (!deps.interactive) return stop("confirm", "Not updating: run `npm run update -- --yes` to confirm without a terminal.", from, to);
      const answer = await deps.prompt.ask(
        `  Update ${branch.stdout.trim()} to ${latest.tag}, apply its database migrations and redeploy? [y/N]: `,
      );
      if (!/^y(es)?$/i.test(answer.trim())) return stop("confirm", "Not updating. Nothing was changed.", from, to);
    }
    const before = (await git("rev-parse", "HEAD")).stdout.trim();
    const moved = await git("merge", "--ff-only", "--quiet", latest.tag);
    if (moved.code !== 0) {
      const diverged = (await git("merge-base", "--is-ancestor", "HEAD", latest.tag)).code !== 0;
      return stop(
        "merge",
        diverged
          ? `Stopped: ${branch.stdout.trim()} has commits that aren't in ${latest.tag}, so it can't move to it without a merge. ` +
              `Update from a branch that follows the releases (main), or merge ${latest.tag} yourself.`
          : `Stopped: git couldn't move ${branch.stdout.trim()} to ${latest.tag}: ${moved.stderr.trim().split("\n").slice(0, 4).join(" ")}`,
        from,
        to,
      );
    }
    log(`Moved ${branch.stdout.trim()} to ${latest.tag}.`);
    const lockChanged = (await git("diff", "--quiet", before, "HEAD", "--", "package-lock.json")).code !== 0;
    if (lockChanged || !existsSync(join(repoDir, "node_modules"))) {
      log("Installing the dependencies this release changed (`npm ci`)…");
      const installed = await deps.run({ command: "npm", args: ["ci", "--no-audit", "--no-fund"], cwd: repoDir });
      if (installed.code !== 0)
        return stop(
          "dependencies",
          `Stopped: \`npm ci\` failed (exit ${installed.code}). The code is on ${latest.tag}, nothing is deployed yet. Fix it, then run \`npm run update\` again.`,
          from,
          to,
        );
    }
    confirmed = true;
  } else {
    const exact = (await git("describe", "--tags", "--exact-match", "HEAD")).stdout.trim() === latest.tag;
    log(
      exact
        ? `This clone already has ${latest.tag}.`
        : `This clone is ahead of ${latest.tag} (unreleased commits, for example from main). Parts already on ${latest.tag}'s version are left alone; \`npm run deploy\` deploys unreleased code.`,
    );
  }

  // Stage 2 runs the release's own code.
  const args = [
    ...NODE_TS_FLAGS,
    join(repoDir, "scripts", "update.ts"),
    "--after-pull",
    ...(from ? ["--from", from] : []),
    ...(options.desktop ? [] : ["--no-desktop"]),
    ...(confirmed ? ["--yes"] : []),
    ...(options.allowStale ? [ALLOW_STALE] : []),
  ];
  const stage2 = await deps.run({ command: deps.node, args, cwd: repoDir, interactive: true });
  return stage2.code === 0;
}

/**
 * Stage 2, with the release's code: migrations and the Worker, the kit, Life
 * Journey. It works out first which parts aren't on the release yet; when any
 * are and the update wasn't confirmed in stage 1 (a clone already on the tag),
 * it asks, or stops without a terminal unless --yes was given.
 */
export async function runAfterPull(
  options: { from: string | undefined; desktop: boolean; yes: boolean; allowStale?: boolean | undefined },
  deps: UpdateDeps,
): Promise<boolean> {
  const { log, repoDir, home } = deps;
  const to = packageVersion(repoDir);
  const fail = (step: UpdateStep, message: string) => {
    log(message);
    record(home, { ok: false, from: options.from, to, message, step });
    return false;
  };

  const deploys = existsSync(join(repoDir, LOCAL_CONFIG));
  const config = readConfig(home);
  const live = deploys
    ? await (deps.backOfficeVersion ?? (() => (config ? liveVersion(config.api) : Promise.resolve(undefined))))()
    : undefined;
  const backOffice = deploys && !(live && live === to);
  const manifest = readManifest(home);
  const kit = manifest.installed && kitRelease(kitPaths(home).kit).version !== to;
  const installedApp = deps.platform === "darwin" ? installedDesktopApp(home) : undefined;
  const appInstalled = options.desktop && installedApp !== undefined;
  // A copy still under the old name (alone, or beside a new one) is rebuilt whatever the version: installing removes it.
  const desktop = appInstalled && (existsSync(join(home, "Applications", `${DESKTOP_APP_BEFORE}.app`)) || desktopVersion(home) !== to);

  if (!deploys)
    log(
      "Back office: this machine doesn't deploy it (no worker/wrangler.local.jsonc). Run `npm run update` on the machine you deploy from.",
    );
  else if (!backOffice) log(`Back office: already on ${to}.`);
  if (!manifest.installed) log("Kit: not installed on this machine. `npm run setup -- --join` connects it.");
  else if (!kit) log(`Kit: already on ${to}.`);
  if (appInstalled && !desktop) log(`Life Journey: already on ${to}.`);

  const parts = [
    backOffice ? "apply pending database migrations and redeploy the back office" : "",
    kit ? "reinstall the kit" : "",
    desktop ? "rebuild Life Journey" : "",
  ].filter(Boolean);
  if (parts.length && !options.yes) {
    if (!deps.interactive)
      return fail("confirm", `Not changing anything: run \`npm run update -- --yes\` to ${parts.join(", ")} without a terminal.`);
    const answer = await deps.prompt.ask(`  Bring this machine to ${to}: ${parts.join(", ")}? [y/N]: `);
    if (!/^y(es)?$/i.test(answer.trim())) return fail("confirm", "Not changing anything.");
  }
  const done: string[] = [];

  // An installed Life Journey learns this clone and Node, so its own Update button can run this next time.
  if (installedApp) {
    try {
      tellDesktopWhere(home, { clone: repoDir, node: deps.node });
    } catch {
      // Only the button needs it; the command line still works.
    }
  }

  if (backOffice) {
    log(`Back office: applying pending database migrations, then deploying ${to}…`);
    const deployed = await runDeploy({
      run: deps.run,
      log: (line) => log(`  ${line}`),
      repoDir,
      env: deps.env,
      // Stage 1 has just moved this clone to the latest release, so only the live back office is compared: one deployed
      // from newer, unreleased code (from main, say) would be rolled back.
      freshness: {
        git: deps.run,
        command: "npm run update",
        upstream: false,
        liveCommit: deps.backOfficeCommit ?? (config ? () => liveCommit(config.api) : undefined),
        ask: deps.interactive && !options.yes ? (question) => deps.prompt.ask(question) : undefined,
        allowStale: options.allowStale === true,
      },
    });
    if (!deployed)
      return fail(
        "deploy",
        "Stopped: the back office wasn't updated (see above). A failed migration stops before the new Worker goes live, so the old one keeps serving. " +
          "Fix what it says, then run `npm run update` again.",
      );
    done.push(`back office ${to}`);
  }

  if (kit) {
    log(`Kit: reinstalling ${to} for ${manifest.engines.join(", ") || "no engines"}…`);
    try {
      install({ home, engines: manifest.engines, log: (line) => log(`  ${line}`) });
    } catch (error) {
      return fail("kit", `Stopped: reinstalling the kit failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (manifest.engines.includes("codex")) log(`  ${CODEX_TRUST_NOTE}`);
    done.push(`kit ${to}`);
  }

  if (desktop) {
    const dir = join(repoDir, "desktop");
    log("Life Journey: rebuilding it from this release (it quits and reopens)…");
    const step = async (args: readonly string[]) => deps.run({ command: "npm", args, cwd: dir });
    const installedDeps = await step(["ci", "--no-audit", "--no-fund"]);
    const built = installedDeps.code === 0 ? await step(["run", "install-app"]) : installedDeps;
    if (built.code !== 0)
      return fail(
        "desktop",
        `Stopped: rebuilding Life Journey failed:\n${(built.stderr || built.stdout).trim().split("\n").slice(-8).join("\n")}`,
      );
    done.push(`Life Journey ${to}`);
  }

  // An update can't mint the app's pass (the owner key is never kept), so it only says what happens without one.
  if (installedApp && config) {
    const pass = desktopSignIn(home, config.api).pass;
    const works = pass ? await (deps.appPassWorks ?? appPassWorks)(config.api, pass.token) : false;
    if (works === false)
      log(
        "Life Journey: it has no working pass to decide with. It asks for your owner key once, the first time you approve from it, " +
          "and keeps its own pass after that; or run `npm run setup` to give it one now.",
      );
  }

  const message = done.length ? `Updated to ${to}: ${done.join(", ")}.` : `Everything here is already on ${to}.`;
  log("");
  log(message);
  log("Other machines you joined: run `npm run update` in their clones too.");
  record(home, { ok: true, from: options.from, to, message });
  return true;
}
