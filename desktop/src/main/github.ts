// GitHub, read-only, through the GitHub CLI (`gh`) the owner already signed in
// to on this Mac: their open pull requests with check status, what merged and
// what deployed. The app never sees the GitHub token (gh keeps it) and only
// ever sends the two GraphQL queries below, which read and cannot change
// anything. No gh, or gh signed out: the section says so and the rest works.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { z } from "zod";
import type { CheckLine, Checks, Deploy, Merge, PullRequest } from "../shared/catchup.ts";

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
    number title url isDraft createdAt updatedAt mergeable reviewDecision additions deletions changedFiles body
    repository { nameWithOwner }
    reviews(last: 10) { nodes { author { login } state submittedAt } }
    commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 30) { nodes {
      __typename ... on CheckRun { name status conclusion } ... on StatusContext { context state } } } } } } } } } }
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
  reviewDecision: z.string().nullable().optional(),
  additions: z.number().optional(),
  deletions: z.number().optional(),
  changedFiles: z.number().optional(),
  body: z.string().nullable().optional(),
  reviews: z
    .object({
      nodes: z.array(
        z.object({ author: z.object({ login: z.string() }).nullable(), state: z.string(), submittedAt: z.string().nullable() }),
      ),
    })
    .optional(),
  commits: z.object({
    nodes: z.array(
      z.object({
        commit: z.object({
          statusCheckRollup: z
            .object({
              state: z.string(),
              contexts: z.object({ nodes: z.array(z.unknown()) }).optional(),
            })
            .nullable(),
        }),
      }),
    ),
  }),
});
const CheckRunNode = z.object({
  __typename: z.literal("CheckRun"),
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
});
const StatusNode = z.object({ __typename: z.literal("StatusContext"), context: z.string(), state: z.string() });

function checkOf(raw: unknown): CheckLine | undefined {
  const run = CheckRunNode.safeParse(raw);
  if (run.success) {
    const c = run.data;
    const state: CheckLine["state"] =
      c.status !== "COMPLETED"
        ? "pending"
        : c.conclusion === "SUCCESS" || c.conclusion === "NEUTRAL" || c.conclusion === "SKIPPED"
          ? "passing"
          : "failing";
    return { name: c.name, state };
  }
  const st = StatusNode.safeParse(raw);
  if (st.success)
    return {
      name: st.data.context,
      state: st.data.state === "SUCCESS" ? "passing" : st.data.state === "PENDING" || st.data.state === "EXPECTED" ? "pending" : "failing",
    };
  return undefined;
}

/** The first paragraph of a pull request's description, without markup noise. */
export function summaryOf(body: string): string {
  const text = body.replace(/<!--[\s\S]*?-->/g, "").replace(/\r/g, "");
  const para = text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/^#+\s.*$/gm, "").trim())
    .find((p) => p.length > 0);
  if (!para) return "";
  const flat = para.replace(/\s+/g, " ");
  return flat.length > 600 ? `${flat.slice(0, 599).trimEnd()}…` : flat;
}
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

/** Each reviewer's latest review, ignoring plain comments. */
function latestReviews(
  nodes: readonly { author: { login: string } | null; state: string; submittedAt: string | null }[],
): { by: string; state: string }[] {
  const latest = new Map<string, string>();
  for (const r of nodes) if (r.author && r.state !== "COMMENTED" && r.state !== "PENDING") latest.set(r.author.login, r.state);
  return [...latest].map(([by, state]) => ({ by, state }));
}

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
  const pulls = keep(OpenPr, a.open.nodes).map((p): PullRequest => ({
    repo: p.repository.nameWithOwner,
    number: p.number,
    title: p.title,
    url: p.url,
    draft: p.isDraft,
    checks: checksOf(p.commits.nodes[0]?.commit.statusCheckRollup?.state),
    conflicts: p.mergeable === "CONFLICTING",
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    review: p.reviewDecision ?? undefined,
    reviews: latestReviews(p.reviews?.nodes ?? []),
    checkList: (p.commits.nodes[0]?.commit.statusCheckRollup?.contexts?.nodes ?? []).flatMap((n) => {
      const c = checkOf(n);
      return c ? [c] : [];
    }),
    size: p.additions === undefined ? undefined : { additions: p.additions, deletions: p.deletions ?? 0, files: p.changedFiles ?? 0 },
    summary: summaryOf(p.body ?? ""),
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

/** The environments each repository's recent deployments went to, whatever their age. */
export function deployTargets(raw: unknown): Record<string, string[]> {
  const repos = Object.values(DeploysAnswer.parse(raw).data);
  return Object.fromEntries(
    keep(RepoDeploys, repos).map((r) => [
      r.nameWithOwner,
      [...new Set(r.deployments.nodes.flatMap((d) => (d.environment ? [d.environment] : [])))],
    ]),
  );
}

/** Everything GitHub contributes to "What you missed", since `since`. */
export async function fetchGitHub(
  gh: GhRunner,
  since: string,
): Promise<{ pulls: PullRequest[]; merges: Merge[]; deploys: Deploy[]; deployTargets: Record<string, string[]> }> {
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
  if (!repos.length) return { pulls, merges, deploys: [], deployTargets: {} };
  const dq = deploysQuery(repos);
  if (!dq.vars.length) return { pulls, merges, deploys: [], deployTargets: {} };
  const answer2: unknown = JSON.parse(await gh(["api", "graphql", "-f", `query=${dq.query}`, ...dq.vars]));
  return { pulls, merges, deploys: parseDeploys(answer2, since), deployTargets: deployTargets(answer2) };
}
