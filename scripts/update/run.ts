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
//    kit for the engines it was installed into; rebuild Life Alert when it is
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
import { sectionBody } from "../release/changelog.ts";
import { runDeploy } from "../setup/deploy.ts";
import type { Prompter } from "../setup/prompt.ts";
import type { CommandRunner } from "../setup/runner.ts";
import { LOCAL_CONFIG } from "../setup/wrangler-config.ts";

export const DESKTOP_APP_PATH = (home: string) => join(home, "Applications", "Life Alert.app");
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
}

export interface UpdateOptions {
  /** Confirmed beforehand (a person at no terminal, or Life Alert after its own dialog). */
  yes: boolean;
  desktop: boolean;
}

/** What the last update did, for `mirror status` and Life Alert. */
export interface UpdateResult {
  ok: boolean;
  from: string | undefined;
  to: string | undefined;
  finishedAt: string;
  message: string;
}

/** The version of the installed Life Alert, from its Info.plist (packager copies package.json's version there). */
export function desktopVersion(home: string) {
  try {
    const plist = readFileSync(join(DESKTOP_APP_PATH(home), "Contents", "Info.plist"), "utf8");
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

/** Stage 1. Returns whether everything ended on the latest release. */
export async function runUpdate(options: UpdateOptions, deps: UpdateDeps): Promise<boolean> {
  const { log, repoDir, home } = deps;
  const git = (...args: string[]) => deps.run({ command: "git", args, cwd: repoDir });
  const stop = (message: string, from?: string, to?: string) => {
    log(message);
    record(home, { ok: false, from, to, message });
    return false;
  };

  if ((await git("rev-parse", "--is-inside-work-tree")).code !== 0)
    return stop("This folder isn't a git clone of agent-economy. Run `npm run update` from your clone.");
  const changes = await git("status", "--porcelain", "--untracked-files=no");
  if (changes.stdout.trim())
    return stop(
      [
        "Stopped: this clone has local changes, and an update must not mix with them:",
        ...changes.stdout
          .trim()
          .split("\n")
          .slice(0, 10)
          .map((line) => `  ${line}`),
        "Commit them on a branch of your own, or set them aside (`git stash`), then run `npm run update` again.",
      ].join("\n"),
    );

  log("Fetching releases…");
  const fetched = await git("fetch", "--quiet", "--tags", "origin");
  if (fetched.code !== 0)
    return stop(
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
  const contained = (await git("merge-base", "--is-ancestor", latest.tag, "HEAD")).code === 0;

  if (!contained) {
    const branch = await git("symbolic-ref", "--quiet", "--short", "HEAD");
    if (branch.code !== 0)
      return stop(`Stopped: this clone isn't on a branch. Switch to main (\`git switch main\`), then run it again.`, from, to);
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
      if (!deps.interactive) return stop("Not updating: run `npm run update -- --yes` to confirm without a terminal.", from, to);
      const answer = await deps.prompt.ask(
        `  Update ${branch.stdout.trim()} to ${latest.tag}, apply its database migrations and redeploy? [y/N]: `,
      );
      if (!/^y(es)?$/i.test(answer.trim())) return stop("Not updating. Nothing was changed.", from, to);
    }
    const before = (await git("rev-parse", "HEAD")).stdout.trim();
    const moved = await git("merge", "--ff-only", "--quiet", latest.tag);
    if (moved.code !== 0)
      return stop(
        `Stopped: ${branch.stdout.trim()} has commits that aren't in ${latest.tag}, so it can't move to it without a merge. ` +
          `Update from a branch that follows the releases (main), or merge ${latest.tag} yourself.`,
        from,
        to,
      );
    log(`Moved ${branch.stdout.trim()} to ${latest.tag}.`);
    const lockChanged = (await git("diff", "--quiet", before, "HEAD", "--", "package-lock.json")).code !== 0;
    if (lockChanged || !existsSync(join(repoDir, "node_modules"))) {
      log("Installing the dependencies this release changed (`npm ci`)…");
      const installed = await deps.run({ command: "npm", args: ["ci", "--no-audit", "--no-fund"], cwd: repoDir });
      if (installed.code !== 0)
        return stop(
          `Stopped: \`npm ci\` failed (exit ${installed.code}). The code is on ${latest.tag}, nothing is deployed yet. Fix it, then run \`npm run update\` again.`,
          from,
          to,
        );
    }
  } else log(`This clone already has ${latest.tag}.`);

  // Stage 2 runs the release's own code.
  const args = [
    ...NODE_TS_FLAGS,
    join(repoDir, "scripts", "update.ts"),
    "--after-pull",
    ...(from ? ["--from", from] : []),
    ...(options.desktop ? [] : ["--no-desktop"]),
  ];
  const stage2 = await deps.run({ command: deps.node, args, cwd: repoDir, interactive: true });
  return stage2.code === 0;
}

/** Stage 2, with the release's code: migrations and the Worker, the kit, Life Alert. */
export async function runAfterPull(options: { from: string | undefined; desktop: boolean }, deps: UpdateDeps): Promise<boolean> {
  const { log, repoDir, home } = deps;
  const to = packageVersion(repoDir);
  const fail = (message: string) => {
    log(message);
    record(home, { ok: false, from: options.from, to, message });
    return false;
  };
  const done: string[] = [];

  // The back office: only from the machine that deployed it.
  if (existsSync(join(repoDir, LOCAL_CONFIG))) {
    const config = readConfig(home);
    const live = await (deps.backOfficeVersion ?? (() => (config ? liveVersion(config.api) : Promise.resolve(undefined))))();
    if (live && live === to) log(`Back office: already on ${to}.`);
    else {
      log(`Back office: applying pending database migrations, then deploying ${to}…`);
      const deployed = await runDeploy({ run: deps.run, log: (line) => log(`  ${line}`), repoDir, env: deps.env });
      if (!deployed)
        return fail(
          "Stopped: the back office wasn't updated (see above). A failed migration stops before the new Worker goes live, so the old one keeps serving. " +
            "Fix what it says, then run `npm run update` again.",
        );
      done.push(`back office ${to}`);
    }
  } else
    log(
      "Back office: this machine doesn't deploy it (no worker/wrangler.local.jsonc). Run `npm run update` on the machine you deploy from.",
    );

  // The kit, for the engines it was installed into here.
  const manifest = readManifest(home);
  if (manifest.installed) {
    const installed = kitRelease(kitPaths(home).kit).version;
    if (installed === to) log(`Kit: already on ${to}.`);
    else {
      log(`Kit: reinstalling ${to} for ${manifest.engines.join(", ") || "no engines"}…`);
      try {
        install({ home, engines: manifest.engines, log: (line) => log(`  ${line}`) });
      } catch (error) {
        return fail(`Stopped: reinstalling the kit failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (manifest.engines.includes("codex")) log(`  ${CODEX_TRUST_NOTE}`);
      done.push(`kit ${to}`);
    }
  } else log("Kit: not installed on this machine. `npm run setup -- --join` connects it.");

  // Life Alert, when it is installed here.
  if (options.desktop && deps.platform === "darwin" && existsSync(DESKTOP_APP_PATH(home)) && desktopVersion(home) === to)
    log(`Life Alert: already on ${to}.`);
  else if (options.desktop && deps.platform === "darwin" && existsSync(DESKTOP_APP_PATH(home))) {
    const dir = join(repoDir, "desktop");
    log("Life Alert: rebuilding it from this release (it quits and reopens)…");
    const step = async (args: readonly string[]) => deps.run({ command: "npm", args, cwd: dir });
    const deps1 = await step(["ci", "--no-audit", "--no-fund"]);
    const built = deps1.code === 0 ? await step(["run", "install-app"]) : deps1;
    if (built.code !== 0)
      return fail(`Stopped: rebuilding Life Alert failed:\n${(built.stderr || built.stdout).trim().split("\n").slice(-8).join("\n")}`);
    done.push(`Life Alert ${to}`);
  }

  const message = done.length ? `Updated to ${to}: ${done.join(", ")}.` : `Everything here is already on ${to}.`;
  log("");
  log(message);
  log("Other machines you joined: run `npm run update` in their clones too.");
  record(home, { ok: true, from: options.from, to, message });
  return true;
}
