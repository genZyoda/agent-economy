// The red-CI guard for `npm run deploy`. A deploy puts this checkout's commit
// live; if CI on that commit failed, never started (a GitHub billing or quota
// stop fails every job before it runs) or hasn't finished, nobody has seen it
// pass. Before changing anything, deploy asks this guard, which reads the CI
// workflow's runs for HEAD through the `gh` command line.
//
// Can't tell (no `gh`, not signed in, a repository gh can't read, no CI run for
// the commit) is a note, never a block: most copies are deployed from a clone
// with no `gh` at all. A run that failed, was cancelled or is still going asks
// on a terminal; without one it refuses unless the override (--allow-red) was
// given. Inside GitHub Actions the guard is skipped: there the deploy job's own
// `needs: [checks]` is the gate. Every gh call goes through the injected runner.
import type { CommandRunner } from "./runner.ts";

export const ALLOW_RED = "--allow-red";

/** The workflow file whose runs decide it: .github/workflows/ci.yml. */
const WORKFLOW = "ci.yml";

export interface CiCheck {
  run: CommandRunner;
  repoDir: string;
  log: (line: string) => void;
  env: Readonly<Record<string, string | undefined>>;
  /** The commit about to go live (HEAD). Undefined outside a git clone: nothing to check. */
  commit: string | undefined;
  /** The command being run, for the advice: "npm run deploy". */
  command: string;
  /** Asks a person at a terminal; left out, a red commit is refused unless allowRed. */
  ask?: ((question: string) => Promise<string>) | undefined;
  /** The explicit override: carry on, saying so. */
  allowRed: boolean;
}

interface CiRun {
  id: string;
  status: string;
  conclusion: string;
  url: string;
  createdAt: string;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Parses `gh run list --json databaseId,status,conclusion,url,createdAt`; undefined when it isn't that shape. */
export function parseRuns(stdout: string): CiRun[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const runs: CiRun[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) return undefined;
    const status = text("status" in item ? item.status : undefined);
    if (!status) return undefined;
    const id = "databaseId" in item ? item.databaseId : undefined;
    runs.push({
      id: typeof id === "number" || typeof id === "string" ? String(id) : "",
      status,
      conclusion: text("conclusion" in item ? item.conclusion : undefined),
      url: text("url" in item ? item.url : undefined),
      createdAt: text("createdAt" in item ? item.createdAt : undefined),
    });
  }
  return runs;
}

/**
 * Whether `gh run view --json jobs` shows a run GitHub never started: it has jobs and none ran a step (a billing or
 * minutes stop fails every job in seconds that way). Undefined when the output isn't that shape.
 */
export function neverStarted(stdout: string): boolean | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || !("jobs" in parsed) || !Array.isArray(parsed.jobs)) return undefined;
  const jobs: unknown[] = parsed.jobs;
  if (!jobs.length) return undefined;
  const conclusion = (job: unknown) => (typeof job === "object" && job !== null && "conclusion" in job ? job.conclusion : undefined);
  const noSteps = (job: unknown) =>
    typeof job === "object" && job !== null && "steps" in job && Array.isArray(job.steps) && !job.steps.length;
  // A billing stop fails every job (the opt-in deploy job is skipped); a run cancelled before it started is not one.
  return (
    jobs.every((job) => noSteps(job) && (conclusion(job) === "failure" || conclusion(job) === "skipped")) &&
    jobs.some((job) => conclusion(job) === "failure")
  );
}

/** What the newest run says about the commit: green, or the problem in words. */
export function verdict(
  runs: readonly CiRun[],
): { green: true } | { green: false; problem: string; url: string; id: string; failed: boolean } | undefined {
  const newest = [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!newest) return undefined;
  const { url, id } = newest;
  if (newest.status !== "completed")
    return { green: false, url, id, failed: false, problem: `CI on this commit hasn't finished (${newest.status})` };
  if (newest.conclusion === "success") return { green: true };
  return {
    green: false,
    url,
    id,
    failed: newest.conclusion === "failure",
    problem:
      newest.conclusion === "startup_failure"
        ? "CI on this commit never started"
        : `CI on this commit ended ${newest.conclusion || "without a result"}`,
  };
}

/** Checks the commit about to be deployed passed CI; asks or refuses when it didn't. Returns whether to go ahead. */
export async function checkCi(check: CiCheck): Promise<boolean> {
  const { log } = check;
  if (!check.commit || check.env.GITHUB_ACTIONS === "true") return true;
  const listed = await check.run({
    command: "gh",
    args: [
      "run",
      "list",
      "--commit",
      check.commit,
      "--workflow",
      WORKFLOW,
      "--limit",
      "20",
      "--json",
      "databaseId,status,conclusion,url,createdAt",
    ],
    cwd: check.repoDir,
    env: { GH_PROMPT_DISABLED: "1" },
  });
  const runs = listed.code === 0 ? parseRuns(listed.stdout) : undefined;
  const found = runs ? verdict(runs) : undefined;
  if (!found) {
    log(
      runs
        ? `No CI run found for ${check.commit.slice(0, 7)}, so it can't be checked. Going ahead.`
        : "Couldn't read CI for this commit (the `gh` command line, signed in, checks it). Going ahead.",
    );
    return true;
  }
  if (found.green) return true;
  let { problem } = found;
  if (found.failed && found.id) {
    const viewed = await check.run({
      command: "gh",
      args: ["run", "view", found.id, "--json", "jobs"],
      cwd: check.repoDir,
      env: { GH_PROMPT_DISABLED: "1" },
    });
    if (viewed.code === 0 && neverStarted(viewed.stdout))
      problem = "GitHub never started CI's jobs on this commit (each failed without running a step, as a billing or minutes stop does)";
  }
  log(`Commit ${check.commit.slice(0, 7)} hasn't passed CI: ${problem}.${found.url ? ` See ${found.url}` : ""}`);
  log(
    "Deploying it would put code live that no CI check has passed. Fix CI (or wait for it), or, when CI can't start, run `npm run check` on this commit first, then deploy again.",
  );
  if (check.allowRed) {
    log(`Going ahead anyway (${ALLOW_RED}).`);
    return true;
  }
  if (check.ask) {
    const answer = await check.ask("  Deploy this commit anyway? [y/N]: ");
    if (/^y(es)?$/i.test(answer.trim())) return true;
    log("Stopped: nothing was changed.");
    return false;
  }
  log(`Stopped: nothing was changed. With no terminal to ask on, run \`${check.command} -- ${ALLOW_RED}\` to go ahead anyway.`);
  return false;
}
