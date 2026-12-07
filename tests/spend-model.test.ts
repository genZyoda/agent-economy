// The spend rules, pure: how a model id finds its price, what a cost adds to
// a month, Cloudflare against its allowances, the month's summary (money out
// of pocket first, what plans absorbed apart) and how the page words it.
// Synthetic numbers only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  apiValue,
  barPercent,
  cloudflareMonth,
  fixedCostInMonth,
  monthBounds,
  monthNav,
  planLabel,
  priceFor,
  spendLead,
  summarizeSpend,
  tokenLabel,
  usdLabel,
  type FixedCost,
  type UsageGroup,
} from "../worker/src/models/spend.ts";
import { spendPage, spendPanel } from "../worker/src/views/spend-page.ts";

const prices = {
  "model-a": [3, 15, 0.3, 3.75],
  "model-a-2": [1, 5, 0.1, 1.25],
  "grok-9": [2, 6, 0.5, 2],
} as const;

test("a model id finds its price exactly, without a prefix, variant or date, or by dropping trailing parts", () => {
  assert.deepEqual(priceFor("model-a", prices), { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 });
  assert.equal(priceFor("vendor/model-a-2", prices)?.input, 1);
  assert.equal(priceFor("model-a-2[1m]", prices)?.input, 1);
  assert.equal(priceFor("model-a-2-20260101", prices)?.input, 1);
  assert.equal(priceFor("grok-9-build", prices)?.input, 2);
  assert.equal(priceFor("model-a-2-turbo-preview", prices)?.input, 1);
  assert.equal(priceFor("nothing-like-it", prices), undefined);
  assert.equal(priceFor("", prices), undefined);
});

test("API value prices each kind of token at its own rate", () => {
  const value = apiValue(
    { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 2_000_000, cacheWriteTokens: 1_000_000 },
    { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  );
  assert.equal(Math.round(value * 100) / 100, 22.35);
});

const cost = (over: Partial<FixedCost> = {}): FixedCost => ({
  id: "c1",
  name: "Example Plan",
  kind: "subscription",
  amountUsd: 20,
  cadence: "monthly",
  startedOn: "2026-03-15",
  endedOn: null,
  note: "",
  createdAt: "2026-03-15T00:00:00.000Z",
  ...over,
});

test("a cost counts in full each month it runs, a yearly one a twelfth, a one-off in its month only", () => {
  assert.deepEqual(monthBounds("2026-02"), { start: "2026-02-01", end: "2026-03-01", days: 28 });
  assert.equal(fixedCostInMonth(cost(), "2026-02"), 0);
  assert.equal(fixedCostInMonth(cost(), "2026-03"), 20);
  assert.equal(fixedCostInMonth(cost(), "2026-09"), 20);
  assert.equal(fixedCostInMonth(cost({ endedOn: "2026-05-01" }), "2026-05"), 20);
  assert.equal(fixedCostInMonth(cost({ endedOn: "2026-05-01" }), "2026-06"), 0);
  assert.equal(fixedCostInMonth(cost({ endedOn: "2026-03-10" }), "2026-03"), 0, "ended before it started: it never applied");
  assert.equal(fixedCostInMonth(cost({ cadence: "once", amountUsd: 50, endedOn: "2026-03-10" }), "2026-03"), 0);
  assert.equal(fixedCostInMonth(cost({ cadence: "yearly", amountUsd: 120 }), "2026-04"), 10);
  assert.equal(fixedCostInMonth(cost({ cadence: "once", amountUsd: 50 }), "2026-03"), 50);
  assert.equal(fixedCostInMonth(cost({ cadence: "once", amountUsd: 50 }), "2026-04"), 0);
});

test("Cloudflare: totals, the busiest day against the Free allowance, and charges only beyond Workers Paid", () => {
  const days = [
    { day: "2026-03-01", requests: 50_000, d1RowsRead: 1_000_000, d1RowsWritten: 10_000 },
    { day: "2026-03-02", requests: 20_000, d1RowsRead: 4_000_000, d1RowsWritten: 5_000 },
  ];
  const free = cloudflareMonth(days, false);
  assert.deepEqual(free.totals, { requests: 70_000, d1RowsRead: 5_000_000, d1RowsWritten: 15_000 });
  assert.equal(free.peakShareOfFree, 0.8);
  assert.equal(free.overUsd, 0);
  const heavy = cloudflareMonth([{ day: "2026-03-01", requests: 12_000_000, d1RowsRead: 0, d1RowsWritten: 51_000_000 }], true);
  assert.equal(Math.round(heavy.overUsd * 100) / 100, 1.6);
});

const group = (over: Partial<UsageGroup> = {}): UsageGroup => ({
  harness: "claude-code",
  model: "claude-opus-5-5",
  billing: "plan",
  plan: "Max",
  project: "example-app",
  day: "2026-03-10",
  costReported: false,
  inputTokens: 1_000_000,
  outputTokens: 100_000,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
  costUsd: 0,
  ...over,
});

test("the month's spend: fixed costs and per-token money out of pocket, plan work apart, reported cost over estimates", () => {
  const summary = summarizeSpend({
    month: "2026-03",
    now: "2026-03-10T12:00:00.000Z",
    groups: [
      group(),
      group({ harness: "codex", model: "gpt-5.5", billing: "metered", plan: "", project: "other-app" }),
      group({ harness: "grok", model: "grok-4.7", billing: "metered", plan: "", costReported: true, costUsd: 4 }),
      group({ harness: "codex", model: "gpt-5.5", billing: "plan", plan: "free" }),
      group({ harness: "opencode", model: "mystery-model", billing: "unknown", plan: "" }),
    ],
    // Distinct sessions come from the store: one Claude Code session can sit in two model groups and still count once.
    sessionCounts: {
      harness: { "claude-code": 1, codex: 2, grok: 1, opencode: 1 },
      model: { "claude-opus-5-5": 1, "gpt-5.5": 2, "grok-4.7": 1, "mystery-model": 1 },
      project: { "example-app": 4, "other-app": 1 },
      day: { "2026-03-10": 5 },
    },
    departments: [
      // The same session on two models: one session for the department.
      { ...group({ harness: "codex", model: "gpt-5.5", billing: "metered", plan: "" }), sessionId: "s2", agent: "cto" },
      { ...group({ harness: "codex", model: "gpt-5.4", billing: "metered", plan: "" }), sessionId: "s2", agent: "cto" },
    ],
    costs: [cost({ name: "Grok Example", startedOn: "2026-01-01" })],
    cloudflare: { kind: "off" },
  });
  const gpt = apiValue(group(), { input: 5, output: 30, cacheRead: 0.5, cacheWrite: 5 });
  assert.equal(summary.outOfPocket.fixedUsd, 20);
  assert.equal(Math.round(summary.outOfPocket.meteredUsd * 100) / 100, Math.round((gpt + 4) * 100) / 100);
  assert.equal(summary.outOfPocket.totalUsd, summary.outOfPocket.fixedUsd + summary.outOfPocket.meteredUsd);
  // Ten days in, per-token money is on pace for 31/10 of itself; the subscription counts once.
  assert.equal(Math.round(summary.outOfPocket.projectedUsd * 100), Math.round((20 + summary.outOfPocket.meteredUsd * 3.1) * 100));
  assert.ok(summary.coveredByPlansUsd > 0);
  assert.equal(summary.unknownBillingUsd, 0, "an unpriced model adds nothing");
  assert.deepEqual(summary.unpricedModels, ["mystery-model"]);
  // The Max plan isn't covered by any cost; the free one never asks; Grok's is covered by "Grok Example" (but it was metered anyway).
  assert.deepEqual(
    summary.unpricedPlans.map((p) => p.label),
    ["Claude Max"],
  );
  assert.equal(summary.byDepartment[0]?.key, "cto");
  assert.equal(summary.byHarness[0]?.key, "codex", "the most money paid comes first");
  // Sessions are counted once each, however many models or days they used.
  assert.equal(summary.sessions, 5);
  assert.equal(summary.byHarness.find((line) => line.key === "claude-code")?.sessions, 1);
  assert.equal(summary.byHarness.find((line) => line.key === "codex")?.sessions, 2);
  assert.equal(summary.byDay.find((line) => line.key === "2026-03-10")?.sessions, 5);
  assert.equal(summary.byDepartment[0]?.sessions, 1);
});

test("a model the engine didn't name shares one line, with every session behind it counted", () => {
  const summary = summarizeSpend({
    month: "2026-03",
    now: "2026-03-10T12:00:00.000Z",
    groups: [group({ model: "" }), group({ model: "unknown" }), group({ project: "" })],
    sessionCounts: {
      harness: { "claude-code": 3 },
      model: { "": 1, unknown: 1, "claude-opus-5-5": 1 },
      project: { "": 1, "example-app": 2 },
      day: {},
    },
    departments: [],
    costs: [],
    cloudflare: { kind: "off" },
  });
  assert.equal(summary.byModel.find((line) => line.key === "unknown")?.sessions, 2);
  assert.equal(summary.byProject.find((line) => line.key === "-")?.sessions, 1);
});

test("plans are named with their provider, numbers read plainly, bars never vanish", () => {
  assert.equal(planLabel("claude-code", "Max"), "Claude Max");
  assert.equal(planLabel("codex", "pro"), "ChatGPT Pro");
  assert.equal(planLabel("codex", "ChatGPT Plus"), "ChatGPT Plus");
  assert.equal(planLabel("grok", ""), "Grok");
  assert.equal(usdLabel(0), "$0");
  assert.equal(usdLabel(0.004), "<$0.01");
  assert.equal(usdLabel(12.5), "$12.50");
  assert.equal(usdLabel(1234.5), "$1,235");
  assert.equal(tokenLabel(950), "950");
  assert.equal(tokenLabel(12_345), "12.3K");
  assert.equal(tokenLabel(4_500_000), "4.5M");
  assert.equal(tokenLabel(250_000_000), "250M");
  assert.equal(barPercent(0, 10), 0);
  assert.equal(barPercent(0.001, 10), 1);
  assert.equal(barPercent(10, 10), 100);
  assert.deepEqual(monthNav("2026-03", "2026-03"), { previous: "2026-02", next: null });
  assert.deepEqual(monthNav("2025-12", "2026-03"), { previous: "2025-11", next: "2026-01" });
});

const empty = summarizeSpend({
  month: "2026-03",
  now: "2026-03-10T00:00:00.000Z",
  groups: [],
  sessionCounts: { harness: {}, model: {}, project: {}, day: {} },
  departments: [],
  costs: [],
  cloudflare: { kind: "off" },
});

test("the lead says what's out of pocket and what to do when nothing is recorded yet", () => {
  assert.equal(spendLead(empty, "2026-03").headline, "$0 out of pocket this month");
  assert.match(spendLead(empty, "2026-03").dek, /Nothing recorded yet/);
  assert.equal(spendLead({ ...empty, month: "2026-01" }, "2026-03").headline, "$0 out of pocket in January 2026");
});

test("the spend page and panel escape what agents and the owner typed, and never carry scripts", () => {
  const hostile = '<script>alert("x")</script>';
  const summary = summarizeSpend({
    month: "2026-03",
    now: "2026-03-10T00:00:00.000Z",
    groups: [group({ model: hostile, project: hostile, plan: hostile })],
    sessionCounts: { harness: {}, model: {}, project: {}, day: {} },
    departments: [{ ...group(), sessionId: "s1", agent: hostile }],
    costs: [cost({ name: hostile, note: hostile })],
    cloudflare: { kind: "failed", message: hostile },
  });
  const html = spendPage({
    summary: { ok: true, value: { ...summary, pricesUpdated: "2026-03-01" } },
    month: "2026-03",
    current: "2026-03",
    failed: hostile,
  });
  assert.doesNotMatch(html, /<script/i);
  assert.match(html, /&#60;script&#62;/);
  assert.match(html, /action="\/spend\/costs"/);
  assert.match(html, /Plans you're signed in to/);
  const panel = spendPanel({ ok: true, value: summary }, "2026-03");
  assert.doesNotMatch(panel, /<script/i);
  assert.match(panel, /href="\/spend"/);
  assert.doesNotMatch(panel, /Cloudflare's usage didn't load/, "no Cloudflare note when the owner isn't on a paid plan");
  const late = spendPanel(
    {
      ok: true,
      value: { ...summary, cloudflare: { kind: "failed", message: "Cloudflare's analytics didn't answer in time.", onPaidPlan: true } },
    },
    "2026-03",
  );
  assert.match(late, /Cloudflare's usage didn't load, so any charge beyond your plan isn't in this total/);
  assert.doesNotMatch(spendPage({ summary: { ok: false, message: hostile }, month: "2026-03", current: "2026-03" }), /<script/i);
  assert.match(
    spendPage({ summary: { ok: true, value: { ...empty, pricesUpdated: "2026-03-01" } }, month: "2026-03", current: "2026-03" }),
    /None yet/,
  );
});
