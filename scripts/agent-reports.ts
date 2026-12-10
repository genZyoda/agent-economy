// The agent-reports sync, run by .github/workflows/agent-reports.yml every ten
// minutes: it reads the reports the maintainer's relay has collected from
// copies of agent-economy, opens a public issue for each new one, brings an
// existing issue's metadata up to date when the same report came in again,
// and tells the relay what it filed. Text is scrubbed again and escaped before
// it is published (scripts/agent-reports/issue.ts). Without FEEDBACK_SYNC_TOKEN
// (a fork, or the secret not set yet) it does nothing.
//
//   FEEDBACK_SYNC_TOKEN  the relay's bearer token (a repository secret)
//   GITHUB_TOKEN         the workflow's token, with issues: write
//   GITHUB_REPOSITORY    owner/name, set by Actions
import { z } from "zod";
import { FEEDBACK_ENDPOINT } from "../worker/src/models/feedback.ts";
import { issueBody, issueTitle, PendingList, planFor, REPORT_LABEL, updatedIssueBody, type PendingItem } from "./agent-reports/issue.ts";

const TIMEOUT_MS = 15_000;
/** At most this many new issues a run, so a burst at the relay can't flood the tracker; the rest wait for the next run. */
const MAX_NEW_PER_RUN = 20;
const GITHUB_API = "https://api.github.com";

const pendingUrl = new URL("/v1/feedback/pending", FEEDBACK_ENDPOINT).toString();
const filedUrl = (id: string) => new URL(`/v1/feedback/${encodeURIComponent(id)}/filed`, FEEDBACK_ENDPOINT).toString();

const Issue = z.object({ number: z.number().int().positive(), body: z.string().nullable().optional(), state: z.string() });

interface Context {
  relayToken: string;
  githubToken: string;
  repository: string;
}

async function request(url: string, init: RequestInit & { token: string }) {
  const { token, ...rest } = init;
  return fetch(url, {
    ...rest,
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      accept: "application/json",
      authorization: `Bearer ${token}`,
      "user-agent": "agent-economy-agent-reports",
      ...(rest.body ? { "content-type": "application/json" } : {}),
    },
  });
}

const github = (ctx: Context, path: string, init: RequestInit = {}) =>
  request(`${GITHUB_API}/repos/${ctx.repository}${path}`, { ...init, token: ctx.githubToken });

async function ensureLabel(ctx: Context, name: string, color: string, description: string) {
  const found = await github(ctx, `/labels/${encodeURIComponent(name)}`);
  await found.body?.cancel();
  if (found.ok) return;
  const made = await github(ctx, "/labels", { method: "POST", body: JSON.stringify({ name, color, description }) });
  await made.body?.cancel();
  // 422: another run made it first.
  if (!made.ok && made.status !== 422) throw new Error(`Creating the ${name} label answered ${made.status}.`);
}

async function openIssue(ctx: Context, item: PendingItem): Promise<number> {
  const response = await github(ctx, "/issues", {
    method: "POST",
    body: JSON.stringify({
      title: issueTitle(item.title, ctx.repository),
      body: issueBody(item, ctx.repository),
      labels: [REPORT_LABEL, item.kind],
    }),
  });
  if (!response.ok) throw new Error(`Opening an issue answered ${response.status}.`);
  return Issue.parse(await response.json()).number;
}

/** Updates the issue's metadata block; false when the issue is gone (deleted or transferred), so a new one is opened. */
async function updateIssue(ctx: Context, issueNumber: number, item: PendingItem): Promise<boolean> {
  const read = await github(ctx, `/issues/${issueNumber}`);
  if (read.status === 404 || read.status === 410) {
    await read.body?.cancel();
    return false;
  }
  if (!read.ok) throw new Error(`Reading issue ${issueNumber} answered ${read.status}.`);
  const issue = Issue.parse(await read.json());
  const edited = await github(ctx, `/issues/${issueNumber}`, {
    method: "PATCH",
    body: JSON.stringify({ body: updatedIssueBody(issue.body ?? "", item) }),
  });
  await edited.body?.cancel();
  if (!edited.ok) throw new Error(`Editing issue ${issueNumber} answered ${edited.status}.`);
  return true;
}

/** Tells the relay the item is filed; tried twice, since a lost answer after opening an issue would open it again. */
async function markFiled(ctx: Context, item: PendingItem, issueNumber: number) {
  let status = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await request(filedUrl(item.id), {
        method: "POST",
        token: ctx.relayToken,
        body: JSON.stringify({ issueNumber, count: item.count }),
      });
      await response.body?.cancel();
      if (response.ok) return;
      status = response.status;
    } catch {
      status = 0;
    }
  }
  throw new Error(`The relay didn't take filed for issue ${issueNumber} (${status || "no answer"}).`);
}

async function main(): Promise<number> {
  const relayToken = process.env.FEEDBACK_SYNC_TOKEN?.trim();
  if (!relayToken) {
    console.log("No FEEDBACK_SYNC_TOKEN: nothing to sync.");
    return 0;
  }
  const githubToken = process.env.GITHUB_TOKEN?.trim();
  const repository = z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/)
    .safeParse(process.env.GITHUB_REPOSITORY);
  if (!githubToken || !repository.success) {
    console.error("GITHUB_TOKEN and GITHUB_REPOSITORY are needed.");
    return 1;
  }
  const ctx: Context = { relayToken, githubToken, repository: repository.data };

  const pending = await request(pendingUrl, { token: relayToken });
  if (!pending.ok) {
    await pending.body?.cancel();
    console.error(`The relay answered ${pending.status} to pending.`);
    return 1;
  }
  const { items } = PendingList.parse(await pending.json());
  const work = items.map((item) => ({ item, plan: planFor(item) })).filter(({ plan }) => plan.action !== "skip");
  if (!work.length) {
    console.log("Nothing new.");
    return 0;
  }
  await ensureLabel(ctx, REPORT_LABEL, "5319e7", "Filed automatically from an agent's report");
  for (const kind of new Set(work.map(({ item }) => item.kind))) await ensureLabel(ctx, kind, "ededed", `Agent report: ${kind}`);

  let opened = 0;
  let updated = 0;
  let failed = 0;
  for (const { item, plan } of work) {
    try {
      if (plan.action === "update" && (await updateIssue(ctx, plan.issueNumber, item))) {
        await markFiled(ctx, item, plan.issueNumber);
        updated += 1;
        continue;
      }
      if (opened >= MAX_NEW_PER_RUN) continue;
      const issueNumber = await openIssue(ctx, item);
      opened += 1;
      await markFiled(ctx, item, issueNumber);
    } catch (error) {
      failed += 1;
      console.error(`Item ${item.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  console.log(`Opened ${opened}, updated ${updated}, failed ${failed}.`);
  return failed ? 1 : 0;
}

process.exitCode = await main();
