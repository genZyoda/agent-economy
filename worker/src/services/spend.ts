// What the agents cost: the kit sends each engine session's token totals,
// read from the engine's own logs; the owner (or an assistant they tell)
// enters subscriptions and other fixed costs; Cloudflare's analytics add the
// back office's own usage when a token for them is stored. The summary puts
// money out of pocket first and what the plans absorbed beside it. The
// Worker never calls a model: estimates come from a price table.
import { z } from "@hono/zod-openapi";
import { ownerOnly } from "../ops/core.ts";
import { AppError } from "../errors.ts";
import { reportError } from "../observability.ts";
import { clip } from "../models/mirror.ts";
import {
  BILLINGS,
  CADENCES,
  COST_KINDS,
  isMonth,
  monthBounds,
  monthOf,
  SPEND_LIMITS,
  summarizeSpend,
  USAGE_HARNESSES,
  type CloudflareUsage,
} from "../models/spend.ts";
import { PRICES_UPDATED } from "../models/pricing-data.ts";
import type { Repos } from "../repos.ts";
import { op } from "./kit.ts";
import { Flag, RecordId, Timestamp } from "./schemas.ts";

const read = ownerOnly({ permissions: ["mirror:read"], http: ["session", "oauth"], mcp: ["oauth"] });
const write = ownerOnly({ permissions: ["mirror:write"], http: ["session", "oauth"], mcp: ["oauth"] });
// Ending or removing a cost changes past months' totals, so it takes delete permission like forgetting a memory.
const remove = ownerOnly({ permissions: ["mirror:delete"], http: ["session", "oauth"], mcp: ["oauth"] });
// The kit sends usage over HTTP with its token; there is no MCP tool for it, since a model can't see its own token counts.
const record = ownerOnly({ permissions: ["mirror:write"], http: ["session", "oauth"] });

/** Pruning reads the newest rows to find the cap's cutoff, so it runs on about one batch in this many. */
const PRUNE_EVERY = 50;

const Tokens = z.number().int().min(0).max(100_000_000_000);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date such as 2026-12-01.");
const Month = z.string().refine(isMonth, "Use a month such as 2026-12.");

const SessionUsageInput = z.object({
  harness: z.enum(USAGE_HARNESSES),
  sessionId: z.string().trim().min(1).max(200),
  model: z.string().trim().max(120).describe('The model id the engine logged; "" when it logged none.'),
  project: z.string().trim().max(120).default("").describe("The repository or folder the session ran in, by name only."),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime(),
  inputTokens: Tokens,
  outputTokens: Tokens,
  cacheReadTokens: Tokens.default(0),
  cacheWriteTokens: Tokens.default(0),
  reasoningTokens: Tokens.default(0),
  costUsd: z.number().min(0).max(1_000_000).nullable().default(null).describe("What the engine itself reported, if it does."),
  billing: z.enum(BILLINGS).default("unknown").describe("plan: a subscription covers it; metered: paid per token; unknown."),
  plan: z.string().trim().max(80).default("").describe('The plan the engine is signed in with, e.g. "Max" or "pro".'),
});

export const recordUsage = op.define({
  id: "spend.recordUsage",
  description:
    "For the kit: store engine sessions' token totals per model, read from each engine's own session logs. Each row replaces " +
    "that session's earlier totals for the model, so resending is safe. Only numbers and names: never conversation text.",
  input: z.object({ sessions: z.array(SessionUsageInput).min(1).max(SPEND_LIMITS.sessionsPerBatch) }),
  output: z.object({ recorded: z.number().int() }),
  auth: record,
  changes: ["spend"],
  http: { method: "POST", path: "/v1/mirror/usage", body: ["sessions"], maxBodyBytes: 200_000 },
  async execute({ input, repos }) {
    const recorded = await repos.spend.upsertUsage(
      input.sessions.map((s) => ({ ...s, model: clip(s.model, 120), project: clip(s.project, 120), plan: clip(s.plan, 80) })),
      new Date().toISOString(),
    );
    if (Math.random() < 1 / PRUNE_EVERY) await repos.spend.pruneUsage(SPEND_LIMITS.usageRows);
    return { recorded };
  },
});

const FixedCostSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(COST_KINDS),
  amountUsd: z.number(),
  cadence: z.enum(CADENCES),
  startedOn: z.string(),
  endedOn: z.string().nullable(),
  note: z.string(),
  createdAt: Timestamp,
});

const Line = z.object({
  key: z.string(),
  label: z.string(),
  sessions: z.number(),
  tokens: z.number(),
  meteredUsd: z.number().describe("Paid per token: the engine's reported cost, or the API-price estimate."),
  apiValueUsd: z.number().describe("What these tokens would cost at API prices, whoever paid."),
});

const CloudflareMonth = z.object({
  totals: z.object({ requests: z.number(), d1RowsRead: z.number(), d1RowsWritten: z.number() }),
  peak: z.object({ requests: z.number(), d1RowsRead: z.number(), d1RowsWritten: z.number() }),
  peakShareOfFree: z.number().describe("The busiest day's largest share of the Free plan's daily allowance; 1 is all of it."),
  overUsd: z.number().describe("What Workers Paid charges beyond its included usage this month."),
});

export const SpendSummarySchema = z.object({
  month: z.string(),
  daysElapsed: z.number(),
  days: z.number(),
  outOfPocket: z.object({
    totalUsd: z.number().describe("Money out of pocket this month: fixed costs, pay-per-token use and Cloudflare beyond its allowance."),
    fixedUsd: z.number(),
    meteredUsd: z.number(),
    cloudUsd: z.number(),
    projectedUsd: z.number().describe("The month's total if pay-per-token use keeps its pace."),
  }),
  fixed: z.array(z.object({ cost: FixedCostSchema, monthUsd: z.number() })),
  coveredByPlansUsd: z.number().describe("What the sessions a subscription covered would have cost at API prices."),
  unknownBillingUsd: z.number().describe("Sessions whose billing the kit couldn't tell, at API prices; not in the total."),
  tokens: z.number(),
  sessions: z.number(),
  byHarness: z.array(Line),
  byModel: z.array(Line),
  byProject: z.array(Line),
  byDepartment: z.array(Line),
  byDay: z.array(Line),
  unpricedPlans: z.array(z.object({ harness: z.enum(USAGE_HARNESSES), plan: z.string(), label: z.string() })),
  unpricedModels: z.array(z.string()),
  cloudflare: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("off"), onPaidPlan: z.boolean() }),
    z.object({ kind: z.literal("failed"), message: z.string(), onPaidPlan: z.boolean() }),
    CloudflareMonth.extend({ kind: z.literal("ok"), onPaidPlan: z.boolean() }),
  ]),
  pricesUpdated: z.string().describe("When the API price table was last refreshed."),
});

/** How long the front page's panel waits for Cloudflare's analytics before showing the rest without them. */
const PANEL_CLOUDFLARE_TIMEOUT_MS = 1500;

/** Cloudflare's usage for a month's days so far, or why it isn't there. Never fails the summary. */

async function cloudflareUsage(repos: Repos, month: string, today: string, timeoutMs?: number): Promise<CloudflareUsage> {
  if (!repos.cloudflare) return { kind: "off" };
  const { start, end } = monthBounds(month);
  const last = new Date(Date.parse(`${end}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  if (start > today) return { kind: "ok", days: [] };
  try {
    return { kind: "ok", days: await repos.cloudflare.usage(start, last < today ? last : today, timeoutMs) };
  } catch (error) {
    return { kind: "failed", message: reportError(error, "spend.cloudflare").message };
  }
}

export const spendSummary = op.define({
  id: "spend.summary",
  description:
    "What the owner's agents cost in a month (default: this one). Leads with money out of pocket: the subscriptions and other costs " +
    "they entered, pay-per-token use (engine-reported or estimated at API prices) and Cloudflare beyond its allowance, with a " +
    "projection for the month. Beside it: what the subscriptions absorbed at API prices, and usage by engine, model, project, " +
    "department and day. unpricedPlans lists plans the engines are signed in with that no entered subscription covers yet: ask the " +
    "owner what they pay and save it with save_cost.",
  input: z.object({
    month: Month.optional().describe("YYYY-MM; default this month (UTC)."),
    departments: Flag.optional().describe(
      "Include byDepartment and the session counts of the model, project and day lines (default true). The front page's panel leaves them out to save queries, and waits at most 1.5 s for Cloudflare's analytics so they never hold up the page.",
    ),
  }),
  output: SpendSummarySchema,
  auth: read,
  http: { method: "GET", path: "/v1/mirror/spend", query: ["month", "departments"] },
  mcp: { name: "spend_summary", title: "What the agents cost", readOnly: true, destructive: false },
  async execute({ input, repos }) {
    const now = new Date().toISOString();
    const month = input.month ?? monthOf(now);
    const { start, end } = monthBounds(month);
    const [groups, sessionCounts, departments, costs, cloudflare] = await Promise.all([
      repos.spend.usageGroups(start, end),
      repos.spend.sessionCounts(start, end, input.departments !== false),
      input.departments === false ? Promise.resolve([]) : repos.spend.departmentGroups(start, end),
      repos.spend.costs(),
      cloudflareUsage(repos, month, now.slice(0, 10), input.departments === false ? PANEL_CLOUDFLARE_TIMEOUT_MS : undefined),
    ]);
    return { ...summarizeSpend({ month, now, groups, sessionCounts, departments, costs, cloudflare }), pricesUpdated: PRICES_UPDATED };
  },
});

export const saveCost = op.define({
  id: "spend.saveCost",
  description:
    "Record something the owner pays for their agents: a subscription (to a model provider, a chat app or a coding tool), prepaid API credit, a cloud plan " +
    "(name a Cloudflare Workers plan with kind cloud) or anything else. Amounts are in US dollars. Save only what the owner told you.",
  input: z.object({
    name: z.string().trim().min(1).max(80).describe('What it is, e.g. "Claude Max" or "ChatGPT Pro".'),
    kind: z.enum(COST_KINDS).default("subscription"),
    amountUsd: z.number().min(0).max(1_000_000),
    cadence: z.enum(CADENCES).default("monthly"),
    startedOn: Day.optional().describe("First day it applies; default today."),
    note: z.string().trim().max(300).optional(),
  }),
  output: z.object({ cost: FixedCostSchema }),
  auth: write,
  changes: ["spend"],
  http: {
    method: "POST",
    path: "/v1/mirror/spend/costs",
    body: ["name", "kind", "amountUsd", "cadence", "startedOn", "note"],
    successStatus: 201,
  },
  mcp: { name: "save_cost", title: "Record a cost", readOnly: false, destructive: false },
  async execute({ input, repos }) {
    if ((await repos.spend.countCosts()) >= SPEND_LIMITS.fixedCosts)
      throw AppError.invalid(`You already have ${SPEND_LIMITS.fixedCosts} costs. End or remove one first.`);
    const now = new Date().toISOString();
    // The spend page lists the costs that count in the month on screen, and opens no month after this one, so a cost
    // that starts later or costs nothing would be saved where the owner can never see or end it.
    const amountUsd = Math.round(input.amountUsd * 100) / 100;
    if (amountUsd <= 0) throw AppError.invalid("Record only something that costs money: the amount must be at least $0.01.");
    const startedOn = input.startedOn ?? now.slice(0, 10);
    if (monthOf(startedOn) > monthOf(now))
      throw AppError.invalid("Record a cost once its month has started: the start date is after this month.");
    const cost = {
      id: crypto.randomUUID(),
      name: input.name,
      kind: input.kind,
      amountUsd,
      cadence: input.cadence,
      startedOn,
      endedOn: null,
      note: input.note ?? "",
      createdAt: now,
    };
    await repos.spend.insertCost(cost);
    return { cost };
  },
});

export const endCost = op.define({
  id: "spend.endCost",
  description:
    "Stop counting a cost: end it on a day (default today), so earlier months keep it, or remove it outright when it was entered by mistake.",
  input: z.object({
    id: RecordId,
    endedOn: Day.optional().describe("Last day it applies; default today."),
    remove: z.boolean().default(false).describe("Delete it from every month instead of ending it."),
  }),
  output: z.object({ ended: z.boolean() }),
  auth: remove,
  changes: ["spend"],
  http: { method: "POST", path: "/v1/mirror/spend/costs/{id}/end", params: ["id"], body: ["endedOn", "remove"] },
  mcp: { name: "end_cost", title: "End or remove a cost", readOnly: false, destructive: true },
  async execute({ input, repos }) {
    const endedOn = input.endedOn ?? new Date().toISOString().slice(0, 10);
    // Ended before it started, it never applied: removing it keeps it from lingering, unlisted, in no month at all.
    const neverApplied = !input.remove && (await repos.spend.costs()).some((cost) => cost.id === input.id && endedOn < cost.startedOn);
    const found = input.remove || neverApplied ? await repos.spend.deleteCost(input.id) : await repos.spend.endCost(input.id, endedOn);
    if (!found) throw AppError.notFound("That cost");
    return { ended: true };
  },
});

export const spendOperations = [recordUsage, spendSummary, saveCost, endCost];
