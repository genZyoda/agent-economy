// GitHub, read-only, through the GitHub CLI (`gh`) the owner already signed in
// to on this Mac: their open pull requests with check status, what merged and
// what deployed. The app never sees the GitHub token (gh keeps it) and only
// ever sends the two GraphQL queries below, which read and cannot change
// anything. No gh, or gh signed out: the section says so and the rest works.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { z } from "zod";
import type { Checks, Deploy, Merge, PullRequest } from "../shared/catchup.ts";

/** Where Homebrew and the official installer put gh; a packaged app has no shell PATH. */
export const GH_CANDIDATES = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"];

export function findGh(candidates: readonly string[] = GH_CANDIDATES): string | undefined {
  return candidates.find((p) => existsSync(p));
}

const TIMEOUT_MS = 20_000;

export class GhError extends Error {
  readonly signedOut: boolean;
  constructor(message: string, signedOut: boolean) {
    super(message);
    this.signedOut = signedOut;
  }
}

export type GhRunner = (args: readonly string[]) => Promise<string>;

export function ghRunner(bin: string): GhRunner {
  return (args) =>
    new Promise((resolve, reject) => {
      execFile(
        bin,
        [...args],
        {
          timeout: TIMEOUT_MS,
          maxBuffer: 8 * 1024 * 1024,
          // No prompts, no pager, no colour: a background read.
          env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1", PAGER: "cat" },
        },
        (err, stdout, stderr) => {
          if (!err) return resolve(stdout);
          const signedOut = /auth login|not logged|authentication/i.test(stderr);
          reject(new GhError(signedOut ? "Sign in with gh auth login" : "gh couldn't reach GitHub", signedOut));
        },
      );
    });
}

// Queries are constants: only the search strings and repository names vary,
// and they go in as GraphQL variables, never spliced into the query text.
export const PULLS_QUERY = `query($open: String!, $merged: String!) {
  open: search(query: $open, type: ISSUE, first: 40) { nodes { ... on PullRequest {
    number title url isDraft createdAt updatedAt mergeable repository { nameWithOwner }
    commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } } }
  merged: search(query: $merged, type: ISSUE, first: 40) { nodes { ... on PullRequest {
    number title url mergedAt repository { nameWithOwner } } } }
}`;

const REPO_PART = /^[A-Za-z0-9_.-]{1,100}$/;

export function deploysQuery(repos: readonly string[]): { query: string; vars: string[] } {
  const parts = repos.map((r) => r.split("/")).filter((p): p is [string, string] => p.length === 2 && p.every((x) => REPO_PART.test(x)));
  const decl = parts.map((_, i) => `$o${i}: String!, $n${i}: String!`).join(", ");
  const body = parts
    .map(
      (_, i) =>
        `r${i}: repository(owner: $o${i}, name: $n${i}) { nameWithOwner url deployments(last: 15) { nodes { environment createdAt commitOid latestStatus { state environmentUrl } } } }`,
    )
    .join("\n  ");
  return {
    query: `query(${decl}) {\n  ${body}\n}`,
    vars: parts.flatMap(([o, n], i) => ["-f", `o${i}=${o}`, "-f", `n${i}=${n}`]),
  };
}

const Repo = z.object({ nameWithOwner: z.string() });
const OpenPr = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  isDraft: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  mergeable: z.string(),
  repository: Repo,
  commits: z.object({
    nodes: z.array(z.object({ commit: z.object({ statusCheckRollup: z.object({ state: z.string() }).nullable() }) })),
  }),
});
const MergedPr = z.object({ number: z.number(), title: z.string(), url: z.string(), mergedAt: z.string(), repository: Repo });
const PullsAnswer = z.object({
  data: z.object({
    open: z.object({ nodes: z.array(z.unknown()) }),
    merged: z.object({ nodes: z.array(z.unknown()) }),
  }),
});
const RepoDeploys = z.object({
  nameWithOwner: z.string(),
  url: z.string(),
  deployments: z.object({
    nodes: z.array(
      z.object({
        environment: z.string().nullable(),
        createdAt: z.string(),
        commitOid: z.string(),
        latestStatus: z.object({ state: z.string(), environmentUrl: z.string().nullable().optional() }).nullable(),
      }),
    ),
  }),
});
const LIVE = new Set(["SUCCESS", "INACTIVE"]);
const DeploysAnswer = z.object({ data: z.record(z.string(), z.unknown()) });

function checksOf(state: string | undefined): Checks {
  if (!state) return "none";
  if (state === "SUCCESS") return "passing";
  if (state === "FAILURE" || state === "ERROR") return "failing";
  return "pending";
}

const keep = <T>(schema: z.ZodType<T>, raw: readonly unknown[]): T[] =>
  raw.flatMap((r) => {
    const p = schema.safeParse(r);
    return p.success ? [p.data] : [];
  });

export function parsePulls(raw: unknown): { pulls: PullRequest[]; merges: Merge[] } {
  const a = PullsAnswer.parse(raw).data;
  const pulls = keep(OpenPr, a.open.nodes).map((p) => ({
    repo: p.repository.nameWithOwner,
    number: p.number,
    title: p.title,
    url: p.url,
    draft: p.isDraft,
    checks: checksOf(p.commits.nodes[0]?.commit.statusCheckRollup?.state),
    conflicts: p.mergeable === "CONFLICTING",
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  }));
  const merges = keep(MergedPr, a.merged.nodes).map((m) => ({
    repo: m.repository.nameWithOwner,
    number: m.number,
    title: m.title,
    url: m.url,
    mergedAt: m.mergedAt,
  }));
  return { pulls, merges };
}

/**
 * Deployments that went live since `since`: latest status success, or inactive
 * (GitHub marks a live deployment inactive once a newer one replaces it).
 */
export function parseDeploys(raw: unknown, since: string): Deploy[] {
  const repos = Object.values(DeploysAnswer.parse(raw).data);
  return keep(RepoDeploys, repos).flatMap((r) =>
    r.deployments.nodes
      .filter((d) => d.createdAt >= since && LIVE.has(d.latestStatus?.state ?? ""))
      .map((d) => ({
        repo: r.nameWithOwner,
        environment: d.environment ?? "deployment",
        at: d.createdAt,
        sha: d.commitOid.slice(0, 7),
        url: d.latestStatus?.environmentUrl || `${r.url}/deployments`,
      })),
  );
}

/** Everything GitHub contributes to "What you missed", since `since`. */
export async function fetchGitHub(gh: GhRunner, since: string): Promise<{ pulls: PullRequest[]; merges: Merge[]; deploys: Deploy[] }> {
  const day = since.slice(0, 19) + "Z";
  const answer: unknown = JSON.parse(
    await gh([
      "api",
      "graphql",
      "-f",
      `query=${PULLS_QUERY}`,
      "-f",
      "open=is:pr is:open author:@me archived:false",
      "-f",
      `merged=is:pr is:merged author:@me merged:>=${day}`,
    ]),
  );
  const { pulls, merges } = parsePulls(answer);
  const repos = [...new Set([...merges.map((m) => m.repo), ...pulls.map((p) => p.repo)])].slice(0, 12);
  if (!repos.length) return { pulls, merges, deploys: [] };
  const dq = deploysQuery(repos);
  if (!dq.vars.length) return { pulls, merges, deploys: [] };
  const deploys = parseDeploys(JSON.parse(await gh(["api", "graphql", "-f", `query=${dq.query}`, ...dq.vars])), since);
  return { pulls, merges, deploys };
}
