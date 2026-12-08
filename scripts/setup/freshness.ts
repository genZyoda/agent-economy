// The stale-checkout guard. `npm run setup`, `npm run deploy` and `npm run
// update` deploy whatever this clone has checked out, over the live back office,
// and reinstall the kit from it. A branch forked weeks ago would silently roll
// both back. Before changing anything they ask this guard, which looks for two
// things:
//
// 1. Behind origin: after a fetch, HEAD lacks the latest release (vX.Y.Z tag),
//    or lacks commits on origin's default branch. A clone that follows releases
//    (on the latest release, with main moving on past it) is not behind.
// 2. Older than what's live: deploys stamp the Worker with their commit
//    (DEPLOYED_COMMIT, reported by /v1/health); a live commit this checkout
//    doesn't contain would be rolled back.
//
// A failed or offline fetch, an unreachable back office, or one deployed before
// deploys were stamped is a note, never a block. When either check finds
// something, it says what and how to fix it, then asks on a terminal; without
// one it refuses unless the override (--allow-stale) was given. Every git call
// goes through the injected runner.
import type { CommandRunner } from "./runner.ts";

export const ALLOW_STALE = "--allow-stale";

export interface FreshnessCheck {
  /** Runs git (a real runner in the scripts; tests use real temporary repositories). */
  git: CommandRunner;
  repoDir: string;
  log: (line: string) => void;
  /** What is about to happen, in the messages: "Deploying the back office", say. */
  action: string;
  /** The command being run, for the advice: "npm run deploy". */
  command: string;
  /** Fetch origin and compare with its latest release and default branch. Update leaves this off: it has just moved to the latest release. */
  upstream: boolean;
  /** The commit the live back office reports; left out (or answering undefined), that check is skipped. */
  liveCommit?: (() => Promise<string | undefined>) | undefined;
  /** Asks a person at a terminal; left out, a stale checkout is refused unless allowStale. */
  ask?: ((question: string) => Promise<string>) | undefined;
  /** The explicit override: carry on, saying so. */
  allowStale: boolean;
}

export interface Freshness {
  /** Whether to go ahead. */
  ok: boolean;
  /** HEAD, to stamp on the deployed Worker; undefined outside a git clone. */
  commit: string | undefined;
}

const SHA = /^[0-9a-f]{40}$/;
const RELEASE = /^v\d+\.\d+\.\d+$/;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Compares newest first: v0.10.0 before v0.9.0. */
function newerRelease(a: string, b: string) {
  const parts = (tag: string) => tag.slice(1).split(".").map(Number);
  const [pa, pb] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

/** Checks that this checkout isn't older than origin or the live back office; asks or refuses when it is. */
export async function checkFreshness(check: FreshnessCheck): Promise<Freshness> {
  const { log } = check;
  const git = (...args: string[]) =>
    check.git({ command: "git", args, cwd: check.repoDir, env: { GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "ssh -o BatchMode=yes" } });
  const isAncestor = async (ancestor: string, of: string) => (await git("merge-base", "--is-ancestor", ancestor, of)).code === 0;
  const count = async (range: string) => Number((await git("rev-list", "--count", range)).stdout.trim()) || 0;

  const inside = await git("rev-parse", "--is-inside-work-tree");
  if (inside.code !== 0 || inside.stdout.trim() !== "true") return { ok: true, commit: undefined };
  const head = (await git("rev-parse", "HEAD")).stdout.trim();
  if (!SHA.test(head)) return { ok: true, commit: undefined };
  const branchName = (await git("symbolic-ref", "--quiet", "--short", "HEAD")).stdout.trim();
  const where = branchName ? `branch ${branchName}` : `a detached HEAD at ${head.slice(0, 7)}`;

  // A shallow clone can't prove ancestry either way: "can't tell" is a note, never a block.
  if ((await git("rev-parse", "--is-shallow-repository")).stdout.trim() === "true") {
    log(
      "This is a shallow clone, so it can't be checked against origin or the live back office. Going ahead; a full `git clone` gets the check.",
    );
    return { ok: true, commit: head };
  }

  const problems: string[] = [];
  let releases = false;
  if (check.upstream) {
    const fetched = await git("fetch", "--quiet", "--tags", "origin");
    if (fetched.code !== 0) {
      const reason = (fetched.stderr.trim().split("\n")[0] ?? "").trim() || `exit ${fetched.code}`;
      log(`Couldn't fetch origin to check this checkout is current (${reason}). Going ahead with what it has.`);
    } else {
      const defaultRef = (await git("symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD")).stdout.trim();
      const base = defaultRef || ((await git("rev-parse", "--verify", "--quiet", "origin/main")).code === 0 ? "origin/main" : "");
      const latest = (await git("tag", "--list", "v*")).stdout
        .split("\n")
        .map((tag) => tag.trim())
        .filter((tag) => RELEASE.test(tag))
        .sort(newerRelease)[0];
      releases = latest !== undefined;
      const hasLatest = latest === undefined || (await isAncestor(latest, "HEAD"));
      if (latest && !hasLatest) {
        problems.push(`it doesn't include the latest release, ${latest} (${plural(await count(`HEAD..${latest}`), "commit")} behind it)`);
      } else if (base) {
        const behind = await count(`HEAD..${base}`);
        // On the latest release with main moved on past it is how a clone that follows releases looks: not stale.
        const followsReleases = latest !== undefined && hasLatest && (await isAncestor("HEAD", base));
        if (behind > 0 && !followsReleases) problems.push(`it is ${plural(behind, "commit")} behind ${base}`);
      }
    }
  }

  if (check.liveCommit) {
    const live = await check.liveCommit();
    if (live && SHA.test(live) && live !== head) {
      const known = (await git("cat-file", "-e", `${live}^{commit}`)).code === 0;
      if (!known)
        problems.push(
          `the live back office was deployed from commit ${live.slice(0, 7)}, which isn't in this checkout, so deploying would replace it with something else`,
        );
      else if (!(await isAncestor(live, head)))
        problems.push(
          `the live back office was deployed from commit ${live.slice(0, 7)}, which has ${plural(await count(`${head}..${live}`), "commit")} this checkout doesn't, so deploying would roll them back`,
        );
    }
  }

  if (!problems.length) return { ok: true, commit: head };
  log(`This checkout (${where}) looks out of date: ${problems.join("; ")}.`);
  log(`${check.action} from it would put older code over newer code.`);
  log(
    `To bring it up to date: \`git checkout main && git pull\`${releases ? " (or `npm run update`, if you follow releases)" : ""}, then run \`${check.command}\` again.`,
  );
  if (check.allowStale) {
    log(`Going ahead anyway (${ALLOW_STALE}).`);
    return { ok: true, commit: head };
  }
  if (check.ask) {
    const answer = await check.ask(`  ${check.action} from this checkout anyway? [y/N]: `);
    if (/^y(es)?$/i.test(answer.trim())) return { ok: true, commit: head };
    log("Stopped: nothing was changed.");
    return { ok: false, commit: head };
  }
  const override = `${check.command}${check.command.includes(" -- ") ? " " : " -- "}${ALLOW_STALE}`;
  log(`Stopped: nothing was changed. With no terminal to ask on, run \`${override}\` to go ahead anyway.`);
  return { ok: false, commit: head };
}
