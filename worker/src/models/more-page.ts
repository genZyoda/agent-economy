// The More page as data: everything the owner page moved off its front, at
// `/more` (the same React app, its own route): proposals still waiting for a
// yes or no (memory in approve mode, a department's definition), the
// departments, this week's runs and health, spend, the memory log, exchanges
// between departments and connections, and the way to the memory setting on
// the history page. Nothing here is gone from the product; it is one click
// further away. Same contract as the front page: the page parses every
// response with this schema and shows its words as text.
//
// Pure: no I/O, no framework.
import { z } from "zod";
import {
  cadenceLabel,
  connectionFacts,
  departmentFacts,
  flaggedDepartments,
  hueOf,
  jobLabel,
  latestRunByDepartment,
  LOG_OP_LABELS,
  logMemoryLines,
  logOutcomeLabel,
  noRunWords,
  percent,
  prose,
  reviewText,
  routineLabel,
  runStatusLabel,
  runsThisWeek,
  threadLink,
  weekList,
  whenLabel,
  type ConnectionSummary,
  type MemoryLookupResult,
} from "./approval.ts";
import { inboxCard, InboxCardSchema, LinkSchema, loaded, StatusSchema, type Loaded } from "./front-page.ts";
import { MdBlockSchema } from "./markdown-blocks.ts";
import { MEMORY_MODES, type MemoryMode } from "./memory-changes.ts";
import {
  MEMORY_LOG_OPS,
  type AgentDefinition,
  type computeMetrics,
  type Exchange,
  type InboxItem,
  type MemoryLogEntry,
  type MemoryLogOp,
  type MemoryRef,
  type Run,
} from "./mirror.ts";
import { monthLabel, monthOf, spendLead, usdLabel, type SpendSummary } from "./spend.ts";

export type Metrics = ReturnType<typeof computeMetrics>;

/** What the server loaded for the More page. */
export interface MorePageInput {
  now: string;
  /** Pending inbox items: every one shows here, with Approve and Reject. */
  inbox: Loaded<InboxItem[]>;
  memories: MemoryLookupResult;
  proposalThreads?: ReadonlyMap<string, string>;
  agents: AgentDefinition[] | undefined;
  /** The newest runs of every status (up to RECENT_RUNS), for the week's column and each department's newest run. */
  recentRuns: Loaded<Run[]>;
  /** True when there were more runs than were read. */
  recentRunsCut?: boolean;
  metrics: Loaded<Metrics>;
  connections: Loaded<ConnectionSummary[]>;
  departments: Loaded<AgentDefinition[]>;
  exchanges: Loaded<Exchange[]>;
  memoryLog: Loaded<MemoryLogEntry[]>;
  logOp?: MemoryLogOp;
  /** Whether memory changes wait for the owner; null when it couldn't be read. */
  mode: MemoryMode | null;
  /** What the agents cost this month. Left out, the page doesn't show it. */
  spend?: Loaded<SpendSummary>;
  timeZone: string;
}

const Md = z.array(MdBlockSchema);

const DepartmentRowSchema = z.object({
  name: z.string(),
  hue: z.number().int(),
  description: Md,
  status: StatusSchema.nullable(),
  /** "job · when" for its newest run; when there is none, why. */
  latest: z.string(),
  facts: z.array(z.string()),
});

const WeekRowSchema = z.object({
  id: z.string(),
  agent: z.string(),
  hue: z.number().int(),
  status: StatusSchema,
  job: z.string(),
  when: z.string(),
  thread: LinkSchema.nullable(),
});

const HealthSchema = z.object({
  flagged: z.array(z.object({ overdue: z.boolean(), label: z.string(), name: z.string(), when: z.string() })),
  onSchedule: z.string(),
  stats: z.array(z.object({ name: z.string(), value: z.string(), hint: z.string() })),
});

export const LogRowSchema = z.object({
  id: z.string(),
  label: z.string(),
  attention: z.boolean(),
  when: z.string(),
  line: z.string(),
  /** The memories it names, opened up, when the page looked them up. */
  memories: z.array(z.object({ id: z.string(), namespace: z.string(), facts: z.string(), text: z.string() })),
  /** How many more it names than are listed. */
  more: z.number().int(),
  reason: Md,
});

const ExchangeCardSchema = z.object({
  id: z.string(),
  answered: z.boolean(),
  /** "Answered" or "Waiting for an answer". */
  state: z.string(),
  title: z.string(),
  when: z.string(),
  question: Md,
  answerLabel: z.string(),
  answer: Md,
  thread: LinkSchema.nullable(),
});

const ConnectionCardSchema = z.object({ id: z.string(), kind: z.string(), name: z.string(), facts: z.array(z.string()) });

/** Each part of More: its heading, the line under it, and what it says when there is nothing to show. */
const SectionWordsSchema = z.object({ title: z.string(), description: z.string(), empty: z.string() });

/** The words of More's parts, in one place, so the page only lays them out. */
export const MORE_SECTIONS = {
  departments: {
    title: "Departments",
    description: "Your company. Open one for its runs, memory and exchanges.",
    empty: "No departments yet. Setup seeds the starter ones; agents propose new ones to your inbox.",
  },
  week: {
    title: "This week",
    description: "What your departments worked on in the last 7 days.",
    empty: "No runs this week. Departments file one when they start a job.",
  },
  health: { title: "Health", description: "The last 7 days.", empty: "" },
  spend: { title: "Spend", description: "", empty: "" },
  memory: { title: "Memory setting", description: "", empty: "" },
  log: {
    title: "Memory log",
    description:
      "What memory did lately: loaded at session start, recalled, written, proposed, decided, archived, or reported missing. Newest first.",
    empty: "",
  },
  exchanges: {
    title: "Exchanges",
    description: "Questions departments asked each other, and the answers, newest first.",
    empty: "No exchanges yet. When a department asks another with ask_department, the thread shows here.",
  },
  connections: {
    title: "Connections",
    description:
      "Your machines' kit tokens and the connectors you approved. Revoking stops it at once; a machine reconnects with npm run setup -- --join, a connector by connecting again.",
    empty: "Nothing is connected. Setup connects this machine; claude.ai and ChatGPT connect through your MCP address.",
  },
} as const;

export const MorePageViewSchema = z.object({
  sections: z.object({
    departments: SectionWordsSchema,
    week: SectionWordsSchema,
    health: SectionWordsSchema,
    spend: SectionWordsSchema,
    memory: SectionWordsSchema,
    log: SectionWordsSchema,
    exchanges: SectionWordsSchema,
    connections: SectionWordsSchema,
  }),
  inbox: z.object({ description: z.string(), empty: z.string(), warning: z.string(), list: loaded(z.array(InboxCardSchema)) }),
  /** The memory setting, in words, with the way to change it. */
  memory: z.object({ mode: z.enum(MEMORY_MODES).nullable(), words: z.string(), link: LinkSchema }),
  departments: loaded(z.array(DepartmentRowSchema)),
  week: z.object({ more: z.string(), list: loaded(z.array(WeekRowSchema)) }),
  health: loaded(HealthSchema),
  log: z.object({
    op: z.enum(MEMORY_LOG_OPS).nullable(),
    options: z.array(z.object({ value: z.string(), label: z.string() })),
    empty: z.string(),
    list: loaded(z.array(LogRowSchema)),
  }),
  exchanges: loaded(z.array(ExchangeCardSchema)),
  connections: loaded(z.array(ConnectionCardSchema)),
  spend: loaded(
    z.object({
      month: z.string(),
      stats: z.array(z.object({ name: z.string(), value: z.string(), hint: z.string() })),
      cloudflare: z.string(),
      missing: z.string(),
      dek: z.string(),
    }),
  ).nullable(),
});
export type MorePageView = z.infer<typeof MorePageViewSchema>;

function departmentRow(department: AgentDefinition, latest: Run | undefined, listCut: boolean, loaded: boolean, timeZone: string) {
  const routines = department.routines.map(routineLabel);
  return {
    name: department.name,
    hue: hueOf(department.name),
    description: reviewText(department.description),
    status: latest ? runStatusLabel(latest) : null,
    latest: latest ? `${jobLabel(latest.job)} · ${whenLabel(latest.startedAt, timeZone)}` : noRunWords(listCut, loaded),
    facts: [...departmentFacts(department), routines.length ? `Routines: ${routines.join("; ")}` : "No routines"],
  };
}

function weekRow(run: Run, timeZone: string) {
  return {
    id: run.id,
    agent: run.agent,
    hue: hueOf(run.agent),
    status: runStatusLabel(run),
    job: jobLabel(run.job),
    when: whenLabel(run.startedAt, timeZone),
    thread: threadLink(run.threadUrl),
  };
}

function health(metrics: Metrics, timeZone: string) {
  const flagged = flaggedDepartments(metrics.heartbeat);
  return {
    flagged: flagged.map((h) => ({
      overdue: h.overdue,
      label: h.overdue ? "Overdue" : "Not run yet",
      name: `${h.agent} · ${h.routine}`,
      when: `${cadenceLabel(h.cadenceHours) ?? ""} · ${h.lastRunAt ? `last ran ${whenLabel(h.lastRunAt, timeZone)}` : "hasn't run yet"}`,
    })),
    onSchedule: metrics.heartbeat.length ? "Every scheduled routine ran on time." : "No department has a scheduled routine yet.",
    stats: [
      { name: "Repeat corrections", value: percent(metrics.repeatCorrectionRate), hint: "Told twice" },
      { name: "Approval rate", value: percent(metrics.approvalRate), hint: "Of decided proposals" },
      { name: "Waiting in inbox", value: String(metrics.inbox.pending), hint: "Proposals" },
      { name: "Open decisions", value: String(metrics.openDecisions), hint: "Runs asking you" },
      { name: "Memory loaded", value: String(metrics.memoryLog.injectionsThisWeek), hint: "Session starts" },
      {
        name: "Recall hit rate",
        value: percent(metrics.memoryLog.recallHitRate),
        hint: "Searches whose query matched; pinned memory not counted",
      },
      metrics.memoryLog.missesMeasured
        ? { name: "Misses", value: String(metrics.memoryLog.missesThisWeek), hint: "Should have been saved" }
        : { name: "Misses", value: "Not measured", hint: "Nothing read captured turns this week" },
    ],
  };
}

/**
 * One memory log entry as a line. With `refs` (the memories the page looked up) each memory is opened to its
 * namespace, type, pinned state and first line in `memories`; without them the line lists bare ids.
 */
export function logRowView(entry: MemoryLogEntry, timeZone: string, refs?: ReadonlyMap<string, MemoryRef>) {
  const count = `${entry.memoryIds.length} ${entry.memoryIds.length === 1 ? "memory" : "memories"}`;
  const parts = [
    entry.agent ? `by ${entry.agent}` : "",
    entry.query ? `“${entry.query}”` : "",
    logOutcomeLabel(entry),
    entry.namespaces.length ? `asked for ${entry.namespaces.join(", ")}` : "",
    entry.memoryIds.length
      ? refs
        ? count
        : `${count}: ${entry.memoryIds.slice(0, 5).join(", ")}${entry.memoryIds.length > 5 ? "…" : ""}`
      : "",
    entry.sessionId ? `session ${entry.sessionId.slice(0, 12)}` : "",
  ].filter(Boolean);
  const { lines, more } = logMemoryLines(entry, refs);
  return {
    id: entry.id,
    label: LOG_OP_LABELS[entry.op],
    attention: entry.op === "missed" || entry.op === "reject",
    when: whenLabel(entry.at, timeZone),
    line: parts.join(" · "),
    memories: lines,
    more,
    reason: prose(entry.reason),
  };
}

/** The Spend panel's words, from the month's summary. */
export function spendPanelView(summary: SpendSummary, current: string) {
  const lead = spendLead(summary, current);
  const unpriced = summary.unpricedPlans;
  return {
    month: `${monthLabel(summary.month)} so far.`,
    stats: [
      {
        name: "Out of pocket",
        value: usdLabel(summary.outOfPocket.totalUsd),
        hint: summary.daysElapsed < summary.days ? `On pace for ${usdLabel(summary.outOfPocket.projectedUsd)}` : "The whole month",
      },
      { name: "Covered by plans", value: usdLabel(summary.coveredByPlansUsd), hint: "At API prices" },
    ],
    cloudflare:
      summary.cloudflare.kind === "failed" && summary.cloudflare.onPaidPlan
        ? "Cloudflare's usage didn't load, so any charge beyond your plan isn't in this total."
        : "",
    missing: unpriced.length
      ? `${unpriced.map((p) => p.label).join(", ")}: add what ${unpriced.length === 1 ? "it costs" : "they cost"} on the spend page.`
      : "",
    dek: lead.dek && !unpriced.length ? lead.dek : "",
  };
}

/** What the memory log says when it is empty, with or without a filter. */
export const emptyLogWords = (chosen: MemoryLogOp | undefined) =>
  chosen
    ? `Nothing logged as “${LOG_OP_LABELS[chosen]}” yet.`
    : "Nothing logged yet. Entries appear as sessions start and agents recall and remember.";

function exchangeCard(exchange: Exchange, timeZone: string) {
  const answered = exchange.status === "answered";
  return {
    id: exchange.id,
    answered,
    state: answered ? "Answered" : "Waiting for an answer",
    title: `${exchange.from} asked ${exchange.to}`,
    when: whenLabel(exchange.createdAt, timeZone),
    question: prose(exchange.question),
    answerLabel: answered ? `${exchange.to} answered${exchange.answeredAt ? `, ${whenLabel(exchange.answeredAt, timeZone)}` : ""}` : "",
    answer: answered ? prose(exchange.answer) : [],
    thread: threadLink(exchange.threadUrl),
  };
}

const map = <T, U>(part: Loaded<T[]>, each: (value: T) => U): Loaded<U[]> =>
  part.ok ? { ok: true, value: part.value.map(each) } : { ok: false, message: part.message };

/** The memory setting in words. Changing applies at once is the default; waiting for approval is the owner's opt-in. */
export function memoryModeWords(mode: MemoryMode | null): string {
  if (mode === null) return "Couldn't read whether memory changes wait for you. Reload to try again.";
  return mode === "auto"
    ? "Memory changes apply at once. Every change is in the history, where one press undoes it."
    : "Memory changes wait for your yes or no here. You can let them apply at once and review them in the history instead.";
}

/** Everything the More page shows, from what the server loaded. */
export function morePageView(input: MorePageInput): MorePageView {
  const { timeZone } = input;
  const week = input.recentRuns.ok ? runsThisWeek(input.recentRuns.value, input.now) : [];
  const read = input.recentRuns.ok ? input.recentRuns.value : [];
  const latest = latestRunByDepartment(read);
  const { shown, more } = weekList(week);
  // The newest runs were read up to a cap: when every one read is from this week and more were left, the week's
  // older runs may be missing, so the list says so instead of looking complete.
  const weekCut = (input.recentRunsCut ?? false) && read.length > 0 && week.length === read.length;
  return {
    sections: MORE_SECTIONS,
    inbox: {
      description:
        "Proposals that wait for your yes or no: ones from before changes applied at once, and every change while you have them wait for you.",
      empty: "Nothing waits for your yes or no.",
      warning:
        input.memories.failed && input.inbox.ok && input.inbox.value.length ? "Couldn't load all the memories these proposals change." : "",
      list: map(input.inbox, (item) => inboxCard(item, input)),
    },
    memory: {
      mode: input.mode,
      words: memoryModeWords(input.mode),
      link: { href: "/history#memory-mode", label: "Change the memory setting" },
    },
    departments: map(input.departments, (d) =>
      departmentRow(d, latest.get(d.name), input.recentRunsCut ?? false, input.recentRuns.ok, timeZone),
    ),
    week: {
      more: weekCut ? `Only the newest ${read.length} runs were read; each department's page has them all.` : more,
      list: input.recentRuns.ok ? { ok: true, value: shown.map((run) => weekRow(run, timeZone)) } : input.recentRuns,
    },
    health: input.metrics.ok ? { ok: true, value: health(input.metrics.value, timeZone) } : input.metrics,
    log: {
      op: input.logOp ?? null,
      options: [{ value: "", label: "Everything" }, ...MEMORY_LOG_OPS.map((op) => ({ value: op, label: LOG_OP_LABELS[op] }))],
      empty: emptyLogWords(input.logOp),
      list: map(input.memoryLog, (entry) => logRowView(entry, timeZone)),
    },
    exchanges: map(input.exchanges, (x) => exchangeCard(x, timeZone)),
    connections: map(input.connections, (c) => ({ id: c.id, name: c.clientName, ...connectionFacts(c, input.now, timeZone) })),
    spend: input.spend
      ? input.spend.ok
        ? { ok: true, value: spendPanelView(input.spend.value, monthOf(input.now)) }
        : { ok: false, message: `Couldn't load what your agents cost. ${input.spend.message}` }
      : null,
  };
}
