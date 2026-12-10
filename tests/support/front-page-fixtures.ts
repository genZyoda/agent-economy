// Synthetic records for the front page's tests: the model's (tests/) and the
// React page's (web/test/). No real people, ids or data.
import type { FrontPageInput } from "../../worker/src/models/front-page.ts";
import type { MorePageInput } from "../../worker/src/models/more-page.ts";
import { computeMetrics, type AgentDefinition, type Brief, type InboxItem, type Run } from "../../worker/src/models/mirror.ts";

export const NOW = "2026-11-30T15:00:00.000Z";

export const department = (name: string): AgentDefinition => ({
  name,
  description: `The ${name} department.`,
  prompt: `You are ${name}.`,
  namespace: name,
  tools: null,
  mode: "spawned",
  approval: "standard",
  routines: [],
  model: "",
  effort: "",
  updatedAt: NOW,
  version: 1,
});

export const item = (
  id: string,
  kind: InboxItem["kind"],
  payload: Record<string, unknown>,
  fields: Partial<InboxItem> = {},
): InboxItem => ({
  id,
  kind,
  namespace: "self",
  payload,
  reason: "",
  source: "assistant:kit:synthetic-laptop",
  agent: "",
  runId: null,
  status: "pending",
  decisionNote: "",
  resultId: null,
  createdAt: "2026-11-30T14:00:00.000Z",
  decidedAt: null,
  ...fields,
});

export const run = (id: string, fields: Partial<Run> = {}): Run => ({
  id,
  agent: "research",
  status: "done",
  summary: "",
  needsDecision: "",
  decision: "",
  harness: "claude-code",
  sessionId: "",
  job: "weekly-review",
  threadUrl: "",
  inputTokens: null,
  outputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  costUsd: null,
  model: "",
  startedAt: "2026-11-29T10:00:00.000Z",
  finishedAt: null,
  decidedAt: null,
  updatedAt: "2026-11-29T10:00:00.000Z",
  ...fields,
});

export const metrics = computeMetrics({
  now: Date.parse(NOW),
  memories: { total: 0, pinned: 0, createdThisWeek: 0, reinforcedThisWeek: 0, usedThisWeek: 0 },
  inbox: { pending: 0, approvedThisWeek: 0, rejectedThisWeek: 0 },
  events: { thisWeek: 0, unprocessed: 0, sessionsThisWeek: 0 },
  recallsThisWeek: 0,
  memoryLog: { injections: 0, recalls: 0, recallHits: 0, recallMisses: 0, misses: 0 },
  agents: [],
  lastRuns: [],
  openDecisions: 0,
  lastProcessedTurnAt: null,
});

export const empty: FrontPageInput = {
  runs: { ok: true, value: [] },
  recentRuns: { ok: true, value: [] },
  briefs: { ok: true, value: [] },
  now: NOW,
  inbox: { ok: true, value: [] },
  memories: { found: new Map(), failed: false },
  agents: [department("research")],
  timeZone: "UTC",
};

export const emptyMore: MorePageInput = {
  now: NOW,
  inbox: { ok: true, value: [] },
  memories: { found: new Map(), failed: false },
  agents: [department("research")],
  recentRuns: { ok: true, value: [] },
  metrics: { ok: true, value: metrics },
  connections: { ok: true, value: [] },
  departments: { ok: true, value: [department("research")] },
  exchanges: { ok: true, value: [] },
  memoryLog: { ok: true, value: [] },
  mode: "approve",
  timeZone: "UTC",
};

export const brief = (id: string, fields: Partial<Brief> = {}): Brief => ({
  id,
  runId: "r",
  agent: "routine",
  kind: "note",
  title: `Brief ${id}`,
  body: "",
  items: [],
  blocks: [],
  createdAt: NOW,
  ...fields,
});
