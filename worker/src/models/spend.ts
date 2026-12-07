// What the agents cost the owner: money that leaves their pocket (flat
// subscriptions they enter, pay-per-token usage, Cloudflare beyond its
// allowance) and, kept apart, what the plans absorbed at API prices. Usage
// arrives from the kit, read from each engine's own session logs; the back
// office never calls a model. Pure: no I/O, no framework.
import { PRICES } from "./pricing-data.ts";

export const USAGE_HARNESSES = ["claude-code", "codex", "opencode", "grok", "other"] as const;
export type UsageHarness = (typeof USAGE_HARNESSES)[number];

/** How a session was paid for: a flat plan (subscription), per token (an API key), or not known. */
export const BILLINGS = ["plan", "metered", "unknown"] as const;
export type Billing = (typeof BILLINGS)[number];

export const COST_KINDS = ["subscription", "api", "cloud", "other"] as const;
export type CostKind = (typeof COST_KINDS)[number];

export const CADENCES = ["monthly", "yearly", "once"] as const;
export type Cadence = (typeof CADENCES)[number];

export const SPEND_LIMITS = {
  /** Session rows one kit request may send. */
  sessionsPerBatch: 200,
  /** Usage rows kept; past this the oldest are pruned. */
  usageRows: 50000,
  /** Costs the owner may enter. */
  fixedCosts: 100,
  /** Grouped usage rows one summary reads. */
  summaryRows: 10000,
} as const;

/** One engine session's totals for one model, as the kit read them from the engine's logs. */
export interface SessionUsage {
  harness: UsageHarness;
  sessionId: string;
  model: string;
  /** The repository or folder the session ran in, by name only. */
  project: string;
  startedAt: string;
  endedAt: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  /** What the engine itself said it cost, in US dollars; null when it doesn't say. */
  costUsd: number | null;
  billing: Billing;
  /** The plan the engine is signed in with, e.g. "Claude Max" or "ChatGPT Pro"; "" when unknown or none. */
  plan: string;
}

/** A cost the owner entered: a subscription, a prepaid credit, a cloud plan. */
export interface FixedCost {
  id: string;
  name: string;
  kind: CostKind;
  amountUsd: number;
  cadence: Cadence;
  /** First day it applies, YYYY-MM-DD. */
  startedOn: string;
  /** Last day it applies, YYYY-MM-DD; null while it continues. */
  endedOn: string | null;
  note: string;
  createdAt: string;
}

/** Usage summed over sessions that share a harness, model, billing, plan, project and day. */
export interface UsageGroup {
  harness: UsageHarness;
  model: string;
  billing: Billing;
  plan: string;
  project: string;
  day: string;
  /** Whether these sessions' engine reported its own cost. */
  costReported: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  costUsd: number;
}

/** Distinct sessions per line key: a session that used two models, or ran over two days, counts once in each line. */
export interface SessionCounts {
  harness: Readonly<Record<string, number>>;
  model: Readonly<Record<string, number>>;
  project: Readonly<Record<string, number>>;
  day: Readonly<Record<string, number>>;
}

/** Per-million-token prices in US dollars. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

const DATE_SUFFIX = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/;

/**
 * The API price for a model id as an engine reports it: exact, then without a
 * provider prefix, a bracketed variant ("[1m]") or a date, then with trailing
 * dash-segments dropped one at a time ("grok-4.7-build" is priced as
 * "grok-4.7"). Undefined when nothing matches.
 */
export function priceFor(model: string, prices: Readonly<Record<string, readonly [number, number, number, number]>> = PRICES) {
  let key = model
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+\//, "")
    .replace(/\[.*\]$/, "");
  const found = (k: string) => {
    const row = prices[k];
    return row ? { input: row[0], output: row[1], cacheRead: row[2], cacheWrite: row[3] } : undefined;
  };
  if (!key) return undefined;
  const exact = found(key) ?? found(key.replace(DATE_SUFFIX, ""));
  if (exact) return exact;
  key = key.replace(DATE_SUFFIX, "");
  while (key.includes("-")) {
    key = key.slice(0, key.lastIndexOf("-"));
    const shorter = found(key);
    if (shorter) return shorter;
  }
  return undefined;
}

type Tokens = Pick<UsageGroup, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens">;

/** What these tokens cost at API prices, in US dollars. Reasoning is already inside output. */
export function apiValue(tokens: Tokens, price: ModelPrice): number {
  return (
    (tokens.inputTokens * price.input +
      tokens.outputTokens * price.output +
      tokens.cacheReadTokens * price.cacheRead +
      tokens.cacheWriteTokens * price.cacheWrite) /
    1_000_000
  );
}

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** "YYYY-MM" for an ISO time, in UTC. */
export const monthOf = (iso: string) => iso.slice(0, 7);

/** A month's first day, the first day of the next month (both YYYY-MM-DD) and its length in days. */
export function monthBounds(month: string) {
  const match = MONTH.exec(month);
  if (!match) throw new Error(`Not a month: ${month}`);
  const year = Number(match[1]),
    index = Number(match[2]) - 1;
  const start = new Date(Date.UTC(year, index, 1));
  const end = new Date(Date.UTC(year, index + 1, 1));
  return {
    start: start.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
    days: Math.round((end.getTime() - start.getTime()) / 86_400_000),
  };
}

export const isMonth = (value: string) => MONTH.test(value);

/** The month before, "YYYY-MM". */
export function previousMonth(month: string) {
  const { start } = monthBounds(month);
  const d = new Date(`${start}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}

/**
 * What a cost the owner entered adds to a month: a monthly one its whole
 * amount in every month it is active, a yearly one a twelfth, a one-off its
 * amount in the month it started. One ended before it started never applied.
 */
export function fixedCostInMonth(cost: Pick<FixedCost, "amountUsd" | "cadence" | "startedOn" | "endedOn">, month: string): number {
  const { start, end } = monthBounds(month);
  if (cost.endedOn !== null && cost.endedOn < cost.startedOn) return 0;
  if (cost.cadence === "once") return cost.startedOn >= start && cost.startedOn < end ? cost.amountUsd : 0;
  const active = cost.startedOn < end && (cost.endedOn === null || cost.endedOn >= start);
  if (!active) return 0;
  return cost.cadence === "monthly" ? cost.amountUsd : cost.amountUsd / 12;
}

/** Cloudflare's published Workers and D1 allowances and prices (checked 2026-12). Requests and rows, not dollars. */
export const CLOUDFLARE = {
  /** The Free plan's daily allowance; past it requests fail rather than bill. */
  freeDaily: { requests: 100_000, d1RowsRead: 5_000_000, d1RowsWritten: 100_000 },
  /** Included each month on Workers Paid. */
  paidIncluded: { requests: 10_000_000, d1RowsRead: 25_000_000_000, d1RowsWritten: 50_000_000 },
  /** US dollars per million beyond the Paid allowance. */
  paidOverPerMillion: { requests: 0.3, d1RowsRead: 0.001, d1RowsWritten: 1 },
} as const;

export interface CloudflareDay {
  day: string;
  requests: number;
  d1RowsRead: number;
  d1RowsWritten: number;
}

export type CloudflareUsage = { kind: "off" } | { kind: "failed"; message: string } | { kind: "ok"; days: readonly CloudflareDay[] };

type CloudMetric = keyof typeof CLOUDFLARE.freeDaily;
const CLOUD_METRICS: readonly CloudMetric[] = ["requests", "d1RowsRead", "d1RowsWritten"];

/** Whether the owner entered a Cloudflare plan (Workers Paid): a cloud cost whose name says Cloudflare or Workers. */
export const isCloudflarePlan = (cost: Pick<FixedCost, "kind" | "name">) => cost.kind === "cloud" && /cloudflare|workers/i.test(cost.name);

/** Cloudflare's month: totals, the busiest day against the Free allowance, and any charge beyond the Paid allowance. */
export function cloudflareMonth(days: readonly CloudflareDay[], onPaidPlan: boolean) {
  const totals = { requests: 0, d1RowsRead: 0, d1RowsWritten: 0 };
  const peak = { requests: 0, d1RowsRead: 0, d1RowsWritten: 0 };
  for (const day of days)
    for (const metric of CLOUD_METRICS) {
      totals[metric] += day[metric];
      peak[metric] = Math.max(peak[metric], day[metric]);
    }
  let overUsd = 0;
  if (onPaidPlan)
    for (const metric of CLOUD_METRICS)
      overUsd += (Math.max(0, totals[metric] - CLOUDFLARE.paidIncluded[metric]) / 1_000_000) * CLOUDFLARE.paidOverPerMillion[metric];
  const peakShareOfFree = Math.max(...CLOUD_METRICS.map((metric) => peak[metric] / CLOUDFLARE.freeDaily[metric]));
  return { totals, peak, peakShareOfFree, overUsd };
}

/** The provider a harness's plan is bought from, and words that name it in a subscription the owner entered. */
export const PLAN_PROVIDERS: Readonly<Record<UsageHarness, { label: string; words: RegExp }>> = {
  "claude-code": { label: "Claude", words: /claude|anthropic/i },
  codex: { label: "ChatGPT", words: /chatgpt|openai|codex/i },
  opencode: { label: "OpenCode", words: /opencode/i },
  grok: { label: "Grok", words: /grok|x\.?ai/i },
  other: { label: "Other", words: /$^/ },
};

export interface SpendLine {
  key: string;
  label: string;
  sessions: number;
  tokens: number;
  /** Pay-per-token money: the engine's reported cost, or the API-price estimate. */
  meteredUsd: number;
  /** What all of these tokens would cost at API prices, whoever paid. */
  apiValueUsd: number;
}

export interface SpendSummary {
  month: string;
  /** Days of the month that have passed (all of them for a past month). */
  daysElapsed: number;
  days: number;
  outOfPocket: {
    totalUsd: number;
    fixedUsd: number;
    meteredUsd: number;
    cloudUsd: number;
    /** The month's total if pay-per-token use keeps its pace; fixed costs count in full already. */
    projectedUsd: number;
  };
  fixed: { cost: FixedCost; monthUsd: number }[];
  /** API-price value of the sessions a plan covered: what the subscriptions absorbed. */
  coveredByPlansUsd: number;
  /** Sessions whose billing is unknown, at API prices; not counted in the total. */
  unknownBillingUsd: number;
  tokens: number;
  sessions: number;
  byHarness: SpendLine[];
  byModel: SpendLine[];
  byProject: SpendLine[];
  byDepartment: SpendLine[];
  byDay: SpendLine[];
  /** Plans the engines are signed in with that no subscription the owner entered covers yet. */
  unpricedPlans: { harness: UsageHarness; plan: string; label: string }[];
  /** Models with usage but no API price, so their value is missing from the estimates. */
  unpricedModels: string[];
  cloudflare:
    | { kind: "off"; onPaidPlan: boolean }
    | { kind: "failed"; message: string; onPaidPlan: boolean }
    | ({ kind: "ok"; onPaidPlan: boolean } & ReturnType<typeof cloudflareMonth>);
}

const HARNESS_LABELS: Readonly<Record<UsageHarness, string>> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  grok: "Grok",
  other: "Other",
};

export const harnessLabel = (harness: UsageHarness) => HARNESS_LABELS[harness];

const tokensOf = (g: Tokens) => g.inputTokens + g.outputTokens + g.cacheReadTokens + g.cacheWriteTokens;

/** A plan name as the page shows it: the provider first ("Claude Max", "ChatGPT Pro"). */
export function planLabel(harness: UsageHarness, plan: string) {
  const provider = PLAN_PROVIDERS[harness].label;
  const words = plan.trim();
  if (!words) return provider;
  const titled = words.charAt(0).toUpperCase() + words.slice(1);
  return titled.toLowerCase().startsWith(provider.toLowerCase()) ? titled : `${provider} ${titled}`;
}

type Lines = Map<string, SpendLine>;

/** Adds one group to a line keyed by `key`. Its session count is set apart, from distinct sessions. */
function addTo(lines: Lines, key: string, label: string, group: UsageGroup, meteredUsd: number, apiValueUsd: number) {
  const line = lines.get(key) ?? { key, label, sessions: 0, tokens: 0, meteredUsd: 0, apiValueUsd: 0 };
  line.tokens += tokensOf(group);
  line.meteredUsd += meteredUsd;
  line.apiValueUsd += apiValueUsd;
  lines.set(key, line);
}

/**
 * The lines, each with its distinct sessions. `keyOf` maps a stored value to its line's key, as the groups were added
 * (an empty model and the model "unknown" share a line), so every stored value behind a line is counted.
 */
function linesOf(
  lines: Lines,
  counts: Readonly<Record<string, number>>,
  keyOf: (stored: string) => string = (stored) => stored,
): SpendLine[] {
  const sessions = new Map<string, number>();
  for (const [stored, n] of Object.entries(counts)) sessions.set(keyOf(stored), (sessions.get(keyOf(stored)) ?? 0) + n);
  return [...lines.values()].map((line) => ({ ...line, sessions: sessions.get(line.key) ?? 0 }));
}

const modelKey = (model: string) => model || "unknown";
const projectKey = (project: string) => project || "-";

const byMoney = (a: SpendLine, b: SpendLine) => b.meteredUsd - a.meteredUsd || b.apiValueUsd - a.apiValueUsd || b.tokens - a.tokens;

/**
 * The month's spend. `groups` is the month's usage; `departments` the usage
 * of sessions a department's run named, already grouped by department.
 */
export function summarizeSpend(input: {
  month: string;
  now: string;
  groups: readonly UsageGroup[];
  /** Distinct sessions per engine, model, project and day. */
  sessionCounts: SessionCounts;
  departments: readonly (UsageGroup & { agent: string; sessionId: string })[];
  costs: readonly FixedCost[];
  cloudflare: CloudflareUsage;
}): SpendSummary {
  const { month, now } = input;
  const { days } = monthBounds(month);
  const current = monthOf(now);
  const daysElapsed = month < current ? days : month > current ? 0 : Math.max(1, Number(now.slice(8, 10)));

  const fixed = input.costs
    .map((cost) => ({ cost, monthUsd: fixedCostInMonth(cost, month) }))
    .filter((f) => f.monthUsd > 0)
    .sort((a, b) => b.monthUsd - a.monthUsd);
  const fixedUsd = fixed.reduce((n, f) => n + f.monthUsd, 0);

  const harness: Lines = new Map(),
    model: Lines = new Map(),
    project: Lines = new Map(),
    day: Lines = new Map();
  const unpricedModels = new Set<string>();
  const plans = new Map<string, { harness: UsageHarness; plan: string }>();
  let meteredUsd = 0,
    coveredByPlansUsd = 0,
    unknownBillingUsd = 0,
    tokens = 0;

  const money = (group: UsageGroup) => {
    const price = priceFor(group.model);
    if (!price && group.model) unpricedModels.add(group.model);
    const estimate = price ? apiValue(group, price) : 0;
    // The engine's own figure beats an estimate, both for the value and for what was paid.
    const value = group.costReported ? group.costUsd : estimate;
    return { value, metered: group.billing === "metered" ? value : 0 };
  };

  for (const group of input.groups) {
    const { value, metered } = money(group);
    meteredUsd += metered;
    if (group.billing === "plan") coveredByPlansUsd += value;
    if (group.billing === "unknown") unknownBillingUsd += value;
    tokens += tokensOf(group);
    addTo(harness, group.harness, harnessLabel(group.harness), group, metered, value);
    addTo(model, modelKey(group.model), group.model || "Unknown model", group, metered, value);
    addTo(project, projectKey(group.project), group.project || "No project", group, metered, value);
    addTo(day, group.day, group.day, group, metered, value);
    if (group.billing === "plan") plans.set(`${group.harness}\n${group.plan}`, { harness: group.harness, plan: group.plan });
  }

  const department: Lines = new Map();
  const departmentSessions = new Map<string, Set<string>>();
  for (const group of input.departments) {
    const { value, metered } = money(group);
    addTo(department, group.agent, group.agent, group, metered, value);
    departmentSessions.set(group.agent, (departmentSessions.get(group.agent) ?? new Set()).add(`${group.harness}\n${group.sessionId}`));
  }
  const counts = input.sessionCounts;

  const activeSubscriptions = fixed.filter((f) => f.cost.kind === "subscription");
  const unpricedPlans = [...plans.values()]
    // A free plan costs nothing, so there is nothing to add for it.
    .filter((p) => !/^free$/i.test(p.plan.trim()))
    .filter((p) => !activeSubscriptions.some((f) => PLAN_PROVIDERS[p.harness].words.test(f.cost.name)))
    .map((p) => ({ ...p, label: planLabel(p.harness, p.plan) }))
    .filter((p, i, all) => all.findIndex((q) => q.label === p.label) === i)
    .sort((a, b) => a.label.localeCompare(b.label));

  const onPaidPlan = fixed.some((f) => isCloudflarePlan(f.cost));
  const cloudflare: SpendSummary["cloudflare"] =
    input.cloudflare.kind === "ok"
      ? { kind: "ok", onPaidPlan, ...cloudflareMonth(input.cloudflare.days, onPaidPlan) }
      : input.cloudflare.kind === "failed"
        ? { kind: "failed", message: input.cloudflare.message, onPaidPlan }
        : { kind: "off", onPaidPlan };
  const cloudUsd = cloudflare.kind === "ok" ? cloudflare.overUsd : 0;
  const pace = daysElapsed > 0 ? days / daysElapsed : 1;

  return {
    month,
    daysElapsed,
    days,
    outOfPocket: {
      totalUsd: fixedUsd + meteredUsd + cloudUsd,
      fixedUsd,
      meteredUsd,
      cloudUsd,
      projectedUsd: fixedUsd + (meteredUsd + cloudUsd) * pace,
    },
    fixed,
    coveredByPlansUsd,
    unknownBillingUsd,
    tokens,
    // Engines partition sessions, so their counts add up to the month's.
    sessions: Object.values(counts.harness).reduce((n, c) => n + c, 0),
    byHarness: linesOf(harness, counts.harness).sort(byMoney),
    byModel: linesOf(model, counts.model, modelKey).sort(byMoney),
    byProject: linesOf(project, counts.project, projectKey).sort(byMoney),
    byDepartment: [...department.values()]
      .map((line) => ({ ...line, sessions: departmentSessions.get(line.key)?.size ?? 0 }))
      .sort(byMoney),
    byDay: linesOf(day, counts.day).sort((a, b) => a.key.localeCompare(b.key)),
    unpricedPlans,
    unpricedModels: [...unpricedModels].sort(),
    cloudflare,
  };
}

/** Dollars as the page shows them: "$0", "<$0.01", "$12.34", "$1,234". */
export function usdLabel(amount: number) {
  if (amount === 0) return "$0";
  if (amount > 0 && amount < 0.01) return "<$0.01";
  const digits = Math.abs(amount) >= 1000 ? 0 : 2;
  return `$${amount.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** Token counts as the page shows them: "950", "12.3K", "4.5M", "1.2B". */
export function tokenLabel(n: number) {
  if (n < 1000) return String(Math.round(n));
  const [value, unit] = n >= 1e9 ? [n / 1e9, "B"] : n >= 1e6 ? [n / 1e6, "M"] : [n / 1e3, "K"];
  return `${value >= 100 ? Math.round(value) : Number(value.toFixed(1))}${unit}`;
}

/** A bar's width as a whole percentage of the largest value, at least 1 when the value is above zero. */
export function barPercent(value: number, largest: number) {
  if (value <= 0 || largest <= 0) return 0;
  return Math.max(1, Math.min(100, Math.round((value / largest) * 100)));
}

export const CADENCE_LABELS: Readonly<Record<Cadence, string>> = { monthly: "a month", yearly: "a year", once: "once" };
export const COST_KIND_LABELS: Readonly<Record<CostKind, string>> = {
  subscription: "Subscription",
  api: "API credit",
  cloud: "Cloud",
  other: "Other",
};

/** A month as a heading: "December 2026". */
export function monthLabel(month: string) {
  const { start } = monthBounds(month);
  return new Date(`${start}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** The spend page's lead: the month's money out of pocket in words, and what to make of it. */
export function spendLead(
  summary: Pick<
    SpendSummary,
    "month" | "daysElapsed" | "days" | "outOfPocket" | "coveredByPlansUsd" | "fixed" | "unpricedPlans" | "sessions"
  >,
  current: string,
) {
  const { totalUsd, projectedUsd, meteredUsd } = summary.outOfPocket;
  const past = summary.month < current;
  const headline = `${usdLabel(totalUsd)} out of pocket${past ? ` in ${monthLabel(summary.month)}` : " this month"}`;
  const parts: string[] = [];
  if (!past && summary.daysElapsed > 0 && summary.daysElapsed < summary.days && Math.abs(projectedUsd - totalUsd) >= 0.01)
    parts.push(`On pace for ${usdLabel(projectedUsd)} by the end of ${monthLabel(summary.month)}.`);
  if (summary.coveredByPlansUsd > 0)
    parts.push(`Your subscriptions covered work that would have cost ${usdLabel(summary.coveredByPlansUsd)} at API prices.`);
  if (meteredUsd > 0) parts.push(`${usdLabel(meteredUsd)} of it was paid per token.`);
  if (!summary.fixed.length && summary.unpricedPlans.length)
    parts.push("Add what you pay for your subscriptions below, so the total counts them.");
  if (!summary.sessions && !summary.fixed.length)
    parts.push("Nothing recorded yet: the kit reads your engines' session logs on its hourly sync, and you add subscriptions below.");
  return { headline, dek: parts.join(" ") };
}

/** Months to offer around the one shown: the previous one, and the next one unless it is still to come. */
export function monthNav(month: string, current: string) {
  const previous = previousMonth(month);
  const { end } = monthBounds(month);
  const next = end.slice(0, 7);
  return { previous, next: next <= current ? next : null };
}
