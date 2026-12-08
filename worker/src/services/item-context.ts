// get_item_context: everything about one item in the owner's queue (an inbox
// proposal, a run, an exchange, or a pull request named by its link), in one
// read. Side sessions call it first, so a question about an item starts with
// what the owner sees; the desktop app's item cards draw from it too.
// Read-only: it writes nothing, not even a memory log row.
import { z } from "@hono/zod-openapi";
import { ownerOnly } from "../ops/core.ts";
import { AppError } from "../errors.ts";
import { readProposal } from "../models/approval.ts";
import {
  canonicalPullRequest,
  CONTEXT_ACTIVITY_LIMIT,
  CONTEXT_LIST_LIMIT,
  CONTEXT_NOTE,
  ITEM_KINDS,
  memoryChange,
  namesPullRequest,
  pullRequestUrls,
} from "../models/item-context.ts";
import { isPrivateNamespace, type Exchange, type InboxItem, type Memory, type Run } from "../models/mirror.ts";
import type { Repos } from "../repos.ts";
import { ExchangeSchema } from "./departments.ts";
import { op } from "./kit.ts";
import { MemoryLogEntrySchema, MemoryRefSchema, memoryRefsFor } from "./memory-log.ts";
import { InboxSchema, RunSchema } from "./mirror.ts";
import { RecordId } from "./schemas.ts";

/** How many runs one page of a pull request lookup reads, and at most how many pages. */
const PR_SCAN_PAGE = 50;
const PR_SCAN_PAGES = 4;

const read = ownerOnly({ permissions: ["mirror:read"], http: ["session", "oauth"], mcp: ["oauth"] });

/** What approving a proposal changes: the memory's words now, and after. */
const ChangeSchema = z.object({
  memoryId: z.string().nullable().describe("The memory it changes; null for a new memory, a department or a recommendation."),
  before: z.string().nullable().describe("The memory's words now; null when there is none, it is gone, or hidden is true."),
  after: z.string().nullable().describe("The words once approved; null when approving removes it, or when hidden is true."),
  removes: z
    .boolean()
    .describe("Approving removes something: it forgets the memory or removes the department. Read this, not a null after."),
  hidden: z.boolean().describe("The memory is in a private namespace (self, soul, dream), so its words are left out of before and after."),
  stale: z.boolean().describe("The memory changed or was removed since the proposal was made, so approving it would be refused."),
});

const ContextSchema = z.object({
  kind: z.enum(ITEM_KINDS),
  id: z.string(),
  item: InboxSchema.nullable().describe("For kind inbox: the proposal."),
  change: ChangeSchema.nullable().describe("For kind inbox: what approving it changes."),
  exchange: ExchangeSchema.nullable().describe("For kind exchange: the question and its answer."),
  run: RunSchema.nullable().describe("The run the item belongs to (or is); null when it has none or it was pruned."),
  threadUrl: z.string().describe("Where the work happened: the run's (or the exchange's) thread link; empty when none."),
  pullRequests: z.array(z.string()).describe("Pull request links named in the run, the proposal or the exchange."),
  proposals: z.array(InboxSchema).describe("Other inbox items proposed in the same run, newest first."),
  exchanges: z.array(ExchangeSchema).describe("Exchanges asked or answered in the same run, newest first."),
  runs: z.array(RunSchema).describe("For kind pr: the runs that name this pull request, newest first."),
  activity: z.array(MemoryLogEntrySchema).describe("The run's recent memory activity, newest first."),
  memories: z.array(MemoryRefSchema).describe("What the memory ids in the activity stand for."),
  note: z.string(),
});
type Context = z.infer<typeof ContextSchema>;

const Input = z
  .object({
    kind: z.enum(ITEM_KINDS).describe("inbox (a proposal), run, exchange, or pr (a pull request by its link)."),
    id: z.string().trim().min(1).max(300).describe("The item's id, or for kind pr the pull request's https://github.com/… link."),
  })
  .superRefine((input, ctx) => {
    const ok = input.kind === "pr" ? canonicalPullRequest(input.id) !== null : RecordId.safeParse(input.id).success;
    if (!ok)
      ctx.addIssue({
        code: "custom",
        path: ["id"],
        message: input.kind === "pr" ? "Give the pull request's https://github.com/owner/repo/pull/N link." : "Use the item's id.",
      });
  });

const empty = (kind: Context["kind"], id: string): Context => ({
  kind,
  id,
  item: null,
  change: null,
  exchange: null,
  run: null,
  threadUrl: "",
  pullRequests: [],
  proposals: [],
  exchanges: [],
  runs: [],
  activity: [],
  memories: [],
  note: CONTEXT_NOTE,
});

/** What approving this proposal changes, with the memory it changes as it is now. */
async function changeOf(repos: Repos, item: InboxItem): Promise<Context["change"]> {
  const proposal = readProposal(item);
  switch (proposal.kind) {
    case "memory":
      return { memoryId: null, before: null, after: proposal.body, removes: false, hidden: false, stale: false };
    case "recommendation":
      return { memoryId: null, before: null, after: proposal.text, removes: false, hidden: false, stale: false };
    case "agent":
      return {
        memoryId: null,
        before: null,
        after: proposal.remove ? null : (proposal.prompt ?? proposal.description ?? ""),
        removes: Boolean(proposal.remove),
        hidden: false,
        stale: false,
      };
    case "unreadable":
      return { memoryId: null, before: null, after: proposal.raw, removes: false, hidden: false, stale: false };
    case "pin":
    case "update":
    case "forget": {
      const memory: Memory | null = await repos.mirror.memories.get(proposal.memoryId);
      const live = memory && !memory.deletedAt ? memory : null;
      const proposedBody = proposal.kind === "update" ? proposal.body : undefined;
      return memoryChange(
        { kind: proposal.kind, memoryId: proposal.memoryId, expectedVersion: proposal.expectedVersion, proposedBody },
        live,
        isPrivateNamespace,
      );
    }
  }
}

/** The run's own context: its proposals, exchanges, memory activity and the pull requests everything names. */
async function aroundRun(repos: Repos, context: Context, run: Run, extraTexts: readonly string[]): Promise<Context> {
  const [proposals, exchanges, activityByRun] = await Promise.all([
    repos.mirror.inbox.byRun(run.id, CONTEXT_LIST_LIMIT),
    repos.mirror.exchanges.byRun(run.id, CONTEXT_LIST_LIMIT),
    repos.mirror.memoryLog.forRuns([run.id], CONTEXT_ACTIVITY_LIMIT),
  ]);
  const activity = activityByRun.get(run.id) ?? [];
  return {
    ...context,
    run,
    threadUrl: context.threadUrl || run.threadUrl,
    proposals: proposals.filter((p) => p.id !== context.item?.id),
    exchanges: exchanges.filter((x) => x.id !== context.exchange?.id),
    activity,
    memories: await memoryRefsFor(repos, activity),
    pullRequests: pullRequestUrls([
      ...extraTexts,
      run.summary,
      run.needsDecision,
      run.decision,
      run.threadUrl,
      ...proposals.map((p) => p.reason),
      ...exchanges.map((x: Exchange) => x.answer),
    ]),
  };
}

export const getItemContext = op.define({
  id: "mirror.getItemContext",
  description:
    "Everything about one item in the owner's queue, in one read: an inbox proposal (its full words, what approving changes, " +
    "the reason, source and department), a run (its summary, question and answer, thread link), or an exchange; with the run it belongs to, " +
    "the other proposals and exchanges of that run, its recent memory activity, and the pull request links they name. " +
    "kind pr with a pull request's link finds the runs that name it. Call it first when the owner asks about an item. Read-only.",
  input: Input,
  output: ContextSchema,
  auth: read,
  http: { method: "GET", path: "/v1/mirror/item-context", query: ["kind", "id"] },
  mcp: { name: "get_item_context", title: "Get an item's context", readOnly: true, destructive: false },
  async execute({ input, repos }) {
    const context = empty(input.kind, input.id);
    switch (input.kind) {
      case "inbox": {
        const item = await repos.mirror.inbox.get(input.id);
        if (!item) throw new AppError("not_found", "Inbox item not found.");
        const withItem = { ...context, item, change: await changeOf(repos, item) };
        const run = item.runId ? await repos.mirror.runs.get(item.runId) : null;
        if (run) return aroundRun(repos, withItem, run, [item.reason]);
        return { ...withItem, pullRequests: pullRequestUrls([item.reason]) };
      }
      case "run": {
        const run = await repos.mirror.runs.get(input.id);
        if (!run) throw new AppError("not_found", "Run not found.");
        return aroundRun(repos, context, run, []);
      }
      case "exchange": {
        const exchange = await repos.mirror.exchanges.get(input.id);
        if (!exchange) throw new AppError("not_found", "Exchange not found.");
        const withExchange = { ...context, exchange, threadUrl: exchange.threadUrl };
        const texts = [exchange.question, exchange.answer];
        const run = exchange.runId ? await repos.mirror.runs.get(exchange.runId) : null;
        if (run) return aroundRun(repos, withExchange, run, texts);
        return { ...withExchange, pullRequests: pullRequestUrls(texts) };
      }
      case "pr": {
        const url = canonicalPullRequest(input.id);
        if (!url) throw new AppError("invalid_input", "Give the pull request's https://github.com/owner/repo/pull/N link.");
        // The text match is a substring ("…/pull/1" is inside "…/pull/12"), so pages are read until enough runs name exactly
        // this one, or PR_SCAN_PAGES pages were read. Owner and repository names compare ignoring case, as GitHub does.
        const naming: Run[] = [];
        for (let page = 0; page < PR_SCAN_PAGES && naming.length < CONTEXT_LIST_LIMIT; page++) {
          const { runs, hasMore } = await repos.mirror.runs.list({ mentions: url, limit: PR_SCAN_PAGE, offset: page * PR_SCAN_PAGE });
          for (const run of runs)
            if (namesPullRequest([run.summary, run.needsDecision, run.decision, run.threadUrl], url) && naming.length < CONTEXT_LIST_LIMIT)
              naming.push(run);
          if (!hasMore) break;
        }
        const [newest] = naming;
        const base = { ...context, id: url, runs: naming, pullRequests: [url] };
        if (!newest) return base;
        const around = await aroundRun(repos, base, newest, []);
        return { ...around, pullRequests: [url, ...around.pullRequests.filter((u) => u.toLowerCase() !== url.toLowerCase())] };
      }
    }
  },
});

export const itemContextOperations = [getItemContext];
