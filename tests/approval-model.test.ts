// How the approval page reads proposals, memory lookups, numbers and errors,
// and how it renders them (escaped, readable, with the right warnings).
import test from "node:test";
import { markdownPlain } from "../worker/src/models/markdown.ts";
import assert from "node:assert/strict";
import {
  runActivitySummary,
  cadenceLabel,
  choose,
  chosenReactions,
  gist,
  proposalSubject,
  reactionButtonWords,
  connectionFacts,
  decisionError,
  departmentFacts,
  flaggedDepartments,
  kindLabel,
  logFilter,
  logMemoryLines,
  logOutcomeLabel,
  memoryLookup,
  percent,
  proposalTitle,
  readProposal,
  referencedMemories,
  routineLabel,
  runStatusLabel,
  runUsageLabel,
  t3ThreadDeepLink,
  threadLink,
  timeZoneOrUtc,
  whenLabel,
} from "../worker/src/models/approval.ts";
import { morePageView, MorePageViewSchema, type MorePageInput } from "../worker/src/models/more-page.ts";
import {
  computeMetrics,
  type AgentDefinition,
  type Exchange,
  type InboxItem,
  type Memory,
  type MemoryLogEntry,
  type MemoryRef,
  type Run,
} from "../worker/src/models/mirror.ts";
import {
  BUTTON_WORDS,
  buttonLabel,
  buttonState,
  frontPageView,
  FrontPageViewSchema,
  proposalBlocks,
  RETRY_WORDS,
  type Block,
  type FrontPageInput,
} from "../worker/src/models/front-page.ts";
import { departmentPage } from "../worker/src/views/department-page.ts";
import { consentPage } from "../worker/src/oauth/consent-page.ts";
import { loginPage } from "../worker/src/views/login-page.ts";

const item = (id: string, kind: InboxItem["kind"], payload: Record<string, unknown>, namespace = "global"): InboxItem => ({
  id,
  kind,
  namespace,
  payload,
  reason: "",
  source: "gardener",
  agent: "",
  runId: null,
  status: "pending",
  decisionNote: "",
  resultId: null,
  createdAt: "2026-11-19T20:00:00.000Z",
  decidedAt: null,
});

const memory = (id: string, fields: Partial<Memory> = {}): Memory => ({
  id,
  namespace: "global",
  type: "rule",
  body: "Synthetic rule.",
  pinned: true,
  source: "owner",
  reinforcements: 0,
  lastReinforcedAt: null,
  lastUsedAt: null,
  appliedFrom: null,
  agent: "",
  sourceBriefId: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  deletedAt: null,
  version: 1,
  ...fields,
});

const lookup = (entries: Memory[] = [], failed = false) => ({ found: new Map(entries.map((m) => [m.id, m])), failed });

test("each kind's payload reads as a typed proposal", () => {
  assert.deepEqual(readProposal(item("a", "memory", { type: "rule", body: "Hi", pinned: true })), {
    kind: "memory",
    type: "rule",
    body: "Hi",
    pinned: true,
  });
  assert.deepEqual(readProposal(item("b", "pin", { memoryId: "m1", pinned: false, expectedVersion: 1 })), {
    kind: "pin",
    memoryId: "m1",
    pinned: false,
    expectedVersion: 1,
  });
  assert.deepEqual(readProposal(item("c", "forget", { memoryId: "m1", expectedVersion: 1 })), {
    kind: "forget",
    memoryId: "m1",
    expectedVersion: 1,
  });
  assert.deepEqual(readProposal(item("d", "recommendation", { text: "Do it" })), { kind: "recommendation", text: "Do it" });
  const agent = readProposal(item("e", "agent", { name: "research", prompt: "P", cadenceHours: 24 }));
  assert.equal(agent.kind, "agent");
});

test("a payload that doesn't match its kind keeps the raw JSON", () => {
  const proposal = readProposal(item("a", "pin", { memoryId: 4 }));
  assert.equal(proposal.kind, "unreadable");
  assert.ok(proposal.kind === "unreadable" && proposal.raw.includes('"memoryId": 4'));
});

test("referenced memories are each listed once, with their namespaces, sorted", () => {
  const refs = referencedMemories([
    item("1", "update", { memoryId: "m2", expectedVersion: 1, body: "x" }, "self"),
    item("2", "forget", { memoryId: "m1", expectedVersion: 1 }),
    item("3", "pin", { memoryId: "m2", pinned: true, expectedVersion: 1 }, "self"),
    item("4", "memory", { type: "fact", body: "new" }),
  ]);
  assert.deepEqual(refs, { ids: ["m1", "m2"], namespaces: ["global", "self"] });
});

test("titles and badges say what approving does", () => {
  assert.equal(proposalTitle({ kind: "pin", memoryId: "m", pinned: true, expectedVersion: 1 }), "Load in every session");
  assert.equal(proposalTitle({ kind: "pin", memoryId: "m", pinned: false, expectedVersion: 1 }), "Stop loading in every session");
  assert.equal(proposalTitle({ kind: "memory", type: "rule", body: "b", pinned: true }), "Remember, and load in every session");
  assert.equal(proposalTitle({ kind: "agent", name: "research" }), "Change the research department");
  assert.equal(proposalTitle({ kind: "agent", name: "research" }, []), "Add the research department");
  assert.equal(proposalTitle({ kind: "agent", name: "research", remove: true }), "Remove the research department");
  assert.equal(kindLabel({ kind: "pin", memoryId: "m", pinned: false, expectedVersion: 1 }), "Unpin");
  assert.equal(kindLabel({ kind: "recommendation", text: "t" }), "Rule");
});

test("a memory lookup distinguishes found, changed, missing and failed", () => {
  const pin = { kind: "pin", memoryId: "m1", pinned: true, expectedVersion: 1 } as const;
  assert.deepEqual(memoryLookup({ kind: "recommendation", text: "t" }, lookup()), { phase: "none" });
  assert.deepEqual(memoryLookup(pin, lookup()), { phase: "missing" });
  assert.deepEqual(memoryLookup(pin, lookup([], true)), { phase: "error" });
  assert.equal(memoryLookup(pin, lookup([memory("m1")])).phase, "found");
  const stale = { kind: "forget", memoryId: "m1", expectedVersion: 2 } as const;
  assert.equal(memoryLookup(stale, lookup([memory("m1")])).phase, "changed", "a memory edited after the proposal will refuse approval");
});

test("numbers and times read plainly", () => {
  assert.equal(percent(null), "None yet");
  assert.equal(percent(0.126), "13%");
  assert.equal(cadenceLabel(24), "Every day");
  assert.equal(cadenceLabel(168), "Every 7 days");
  assert.equal(cadenceLabel(6), "Every 6 hours");
  assert.equal(cadenceLabel(1), "Every hour");
  assert.equal(cadenceLabel(null), null);
  assert.equal(whenLabel("2026-11-19T20:05:00.000Z"), "Nov 19, 8:05 PM UTC");
  assert.equal(whenLabel("2026-11-19T20:05:00.000Z", "America/New_York"), "Nov 19, 3:05 PM");
  assert.equal(timeZoneOrUtc("Not/AZone"), "UTC");
  assert.equal(timeZoneOrUtc(undefined), "UTC");
  assert.equal(timeZoneOrUtc("Europe/Berlin"), "Europe/Berlin");
});

test("a conflict or a vanished item asks for a reload; other failures say what happened", () => {
  assert.deepEqual(decisionError({ code: "conflict", message: "This item was already rejected." }), {
    message: "This item was already rejected. Reload to see it as it is now.",
    refresh: true,
  });
  assert.equal(decisionError({ code: "not_found", message: "Inbox item not found." }).refresh, true);
  assert.equal(decisionError({ code: "invalid_input", message: "Choose Approve or Reject." }).message, "Choose Approve or Reject.");
  assert.deepEqual(decisionError({ code: "internal", message: "boom" }), { message: "That didn't save. Try again.", refresh: false });
});

test("departments off schedule are the overdue and never-run ones", () => {
  const heartbeat = [
    { agent: "a", overdue: true, neverRun: false },
    { agent: "b", overdue: false, neverRun: false },
    { agent: "c", overdue: false, neverRun: true },
  ];
  assert.deepEqual(
    flaggedDepartments(heartbeat).map((h) => h.agent),
    ["a", "c"],
  );
});

/** A card's body as plain lines, the way the page reads it out: "Label: text", notes and quotes as they are. */
const read = (blocks: readonly Block[]) =>
  blocks
    .flatMap((b) => {
      switch (b.kind) {
        case "text":
          return [`${b.label}: ${markdownPlain(b.md)}`];
        case "facts":
          return b.facts.map((f) => (f.name ? `${f.name}: ${f.value}` : f.value));
        case "list":
          return b.items.map((i) => `${b.label}: ${i.title} — ${markdownPlain(i.md)}`);
        case "more":
          return [`${b.summary}: ${markdownPlain(b.md)}`];
        case "notice":
          return [`${b.tone}: ${b.text}`];
        case "quote":
          return [markdownPlain(b.md)];
        default:
          return [b.text];
      }
    })
    .join("\n");

test("proposal details show the memory as it is now, what was proposed, and a warning when it changed", () => {
  const changed = read(
    proposalBlocks({ kind: "forget", memoryId: "m1", expectedVersion: 1, body: "Old words." }, "global", {
      phase: "changed",
      memory: memory("m1", { body: "New <words>.", version: 2 }),
    }),
  );
  assert.match(changed, /^warn: .*changed after it was proposed/m);
  assert.match(changed, /^When proposed: Old words\.$/m);
  assert.match(changed, /^Now: New <words>\.$/m, "agent text stays as it was written; React shows it as text");
  const missing = read(proposalBlocks({ kind: "pin", memoryId: "m1", pinned: true, expectedVersion: 1 }, "global", { phase: "missing" }));
  assert.match(missing, /no longer in the Mirror/);
  const update = read(
    proposalBlocks({ kind: "update", memoryId: "m1", expectedVersion: 1, body: "Edited.", namespace: "self" }, "global", {
      phase: "found",
      memory: memory("m1"),
    }),
  );
  assert.match(update, /^Proposed: Edited\.$/m);
  assert.match(update, /^Namespace: global → self$/m);
  const agent = read(
    proposalBlocks({ kind: "agent", name: "research", prompt: "<p>", cadenceHours: 48, tools: [] }, "research", { phase: "none" }),
  );
  assert.match(agent, /^Scheduled: Every 2 days$/m);
  const routines = read(
    proposalBlocks(
      {
        kind: "agent",
        name: "research",
        mode: "inline",
        approval: "strict",
        routines: [{ name: "weekly-<review>", cadenceHours: 168, prompt: "<b>Read</b> the week" }],
      },
      "research",
      { phase: "none" },
    ),
  );
  assert.match(routines, /^Runs: inline$/m);
  assert.match(routines, /^Approval: strict$/m);
  assert.match(routines, /^Routines: weekly-<review>: every 7 days — <b>Read<\/b> the week$/m);
  assert.match(
    read(proposalBlocks({ kind: "agent", name: "research", routines: [] }, "research", { phase: "none" })),
    /removes all its routines/,
  );
  assert.match(agent, /^Tools: None$/m);
  assert.match(agent, /^Show the prompt \(3 characters\): <p>$/m);
  const unreadable = proposalBlocks({ kind: "unreadable", raw: '{"memoryId": 4}' }, "global", { phase: "none" });
  assert.deepEqual(unreadable[1], { kind: "more", summary: "What was sent", md: [{ kind: "code", text: '{"memoryId": 4}' }] });
});

test("the owner page and More work without any data, and say why a part couldn't load", () => {
  const metrics = computeMetrics({
    now: Date.parse("2026-11-20T00:00:00Z"),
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
  const empty: FrontPageInput = {
    runs: { ok: true, value: [] },
    recentRuns: { ok: true, value: [] },
    briefs: { ok: true, value: [] },
    now: "2026-11-20T00:00:00.000Z",
    inbox: { ok: true, value: [] },
    memories: lookup(),
    agents: undefined,
    timeZone: "UTC",
  };
  const emptyMore: MorePageInput = {
    now: empty.now,
    inbox: { ok: true, value: [] },
    memories: lookup(),
    agents: undefined,
    recentRuns: { ok: true, value: [] },
    metrics: { ok: true, value: metrics },
    connections: { ok: true, value: [] },
    departments: { ok: true, value: [] },
    exchanges: { ok: true, value: [] },
    memoryLog: { ok: true, value: [] },
    mode: null,
    timeZone: "UTC",
  };
  const view = frontPageView(empty);
  assert.ok(FrontPageViewSchema.safeParse(view).success, "what the Worker sends parses as what the page expects");
  assert.equal(view.masthead.headline, "Nothing needs you right now");
  assert.deepEqual([view.needsYou.list, view.done.list, view.needsYou.problems], [[], [], []]);
  assert.deepEqual(view.briefs.list, { ok: true, value: [] });
  const more = morePageView(emptyMore);
  assert.ok(MorePageViewSchema.safeParse(more).success);
  assert.equal(more.inbox.empty, "Nothing waits for your yes or no.");
  assert.match(more.memory.words, /Couldn't read whether memory changes wait for you/);
  assert.ok(more.health.ok && more.health.value.onSchedule === "No department has a scheduled routine yet.");
  assert.equal(more.log.empty, "Nothing logged yet. Entries appear as sessions start and agents recall and remember.");
  assert.equal(more.spend, null, "left out, spend isn't shown");
  // Every word More shows comes from the model, so the page only lays it out.
  assert.equal(more.sections.departments.title, "Departments");
  assert.match(more.sections.connections.empty, /^Nothing is connected\./);
  // A cap on the runs read that falls inside the week: the week says it is the newest ones, not all of them.
  const weekRun = (id: string, hoursAgo: number): Run => ({
    id,
    agent: "research",
    status: "done",
    summary: "",
    needsDecision: "",
    decision: "",
    harness: "claude-code",
    sessionId: "s",
    job: "weekly-review",
    threadUrl: "",
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costUsd: null,
    model: "",
    startedAt: new Date(Date.parse(empty.now) - hoursAgo * 3_600_000).toISOString(),
    finishedAt: null,
    decidedAt: null,
    updatedAt: new Date(Date.parse(empty.now) - hoursAgo * 3_600_000).toISOString(),
  });
  const thisWeek = { ok: true as const, value: [weekRun("w1", 1), weekRun("w2", 2)] };
  assert.equal(morePageView({ ...emptyMore, recentRuns: thisWeek }).week.more, "", "everything read, nothing left: complete");
  assert.equal(
    morePageView({ ...emptyMore, recentRuns: thisWeek, recentRunsCut: true }).week.more,
    "Only the newest 2 runs were read; each department's page has them all.",
  );
  const reachesBack = { ok: true as const, value: [weekRun("w1", 1), weekRun("old", 24 * 9)] };
  assert.equal(
    morePageView({ ...emptyMore, recentRuns: reachesBack, recentRunsCut: true }).week.more,
    "",
    "the runs read reach past the week, so the week is whole",
  );
  const flagged = morePageView({
    ...emptyMore,
    metrics: {
      ok: true,
      value: {
        ...metrics,
        heartbeat: [
          {
            agent: "routine",
            routine: "weekly-review",
            cadenceHours: 168,
            lastRunAt: null,
            lastStatus: null,
            overdue: false,
            neverRun: true,
          },
        ],
      },
    },
  });
  assert.deepEqual(flagged.health.ok ? flagged.health.value.flagged.map((h) => h.label) : [], ["Not run yet"]);

  const hostileInbox: FrontPageInput["inbox"] = {
    ok: true,
    value: [{ ...item('x"><script>', "recommendation", { text: "<img src=x onerror=alert(1)>" }), reason: "</p><script>" }],
  };
  const failingFront = frontPageView({ ...empty, inbox: hostileInbox, runs: { ok: false, message: "Couldn't load runs. <b>" } });
  assert.deepEqual(failingFront.needsYou.problems, ["Couldn't load runs. <b>"]);
  assert.deepEqual(
    failingFront.needsYou.list.map((row) => [row.kind, row.kind === "proposals" ? row.title : ""]),
    [["proposals", "One proposal waits for your yes or no"]],
    "what did load still shows; the proposal waits on More",
  );
  assert.equal(failingFront.masthead.headline, "One thing needs you");
  const failing = morePageView({
    ...emptyMore,
    inbox: hostileInbox,
    connections: {
      ok: true,
      value: [
        {
          id: 'k"1',
          clientName: "<script>Kit on laptop",
          redirectHost: "",
          resource: "kit",
          scopes: ["mirror:read"],
          createdAt: "2026-11-01T00:00:00.000Z",
          lastUsedAt: null,
          expiresAt: null,
        },
      ],
    },
  });
  assert.ok(failing.inbox.list.ok);
  assert.equal(failing.inbox.list.value[0]?.id, 'x"><script>', "ids reach the page as they are; the page encodes them in paths");
  // Raw HTML in a reason stays the text it is.
  assert.equal(markdownPlain(failing.inbox.list.value[0]?.reason ?? []), "</p><script>");
  assert.deepEqual(failing.connections, {
    ok: true,
    value: [
      {
        id: 'k"1',
        name: "<script>Kit on laptop",
        kind: "Kit token",
        facts: ["May: mirror:read", "Added Nov 1, 12:00 AM UTC", "Not used yet"],
      },
    ],
  });

  const departmentsAndLog = morePageView({
    ...emptyMore,
    departments: { ok: true, value: [hostileDepartment] },
    exchanges: { ok: true, value: [hostileExchange] },
    memoryLog: {
      ok: true,
      value: [
        {
          id: "l1",
          at: "2026-11-19T20:00:00.000Z",
          op: "missed",
          harness: "",
          repo: "",
          source: "",
          traffic: "",
          contextChars: null,
          sessionId: "<s>",
          agent: "<script>a",
          memoryIds: ["<m>"],
          query: "<img src=x>",
          outcome: "</li>",
          reason: "<script>why",
          runId: null,
          namespaces: ["<n>"],
        },
      ],
    },
    logOp: "missed",
  });
  assert.equal(departmentsAndLog.log.op, "missed");
  assert.ok(departmentsAndLog.log.list.ok);
  assert.match(departmentsAndLog.log.list.value[0]?.line ?? "", /“<img src=x>”/);
  assert.equal(departmentsAndLog.log.list.value[0]?.attention, true);
  assert.ok(departmentsAndLog.exchanges.ok);
  assert.equal(departmentsAndLog.exchanges.value[0]?.thread, null, "a javascript: thread link never becomes a link");
  assert.equal(departmentsAndLog.log.empty, "Nothing logged as “Missed” yet.");
});

test("connections are described in words: kind, what they may do, when used", () => {
  const kit = connectionFacts(
    {
      id: "k1",
      clientName: "Kit on laptop",
      redirectHost: "",
      resource: "kit",
      scopes: ["mirror:read", "mirror:write"],
      createdAt: "2026-11-01T10:00:00.000Z",
      lastUsedAt: null,
      expiresAt: "2027-11-01T10:00:00.000Z",
    },
    "2026-11-20T00:00:00.000Z",
  );
  assert.deepEqual(kit, {
    kind: "Kit token",
    facts: ["May: mirror:read, mirror:write", "Added Nov 1, 10:00 AM UTC", "Not used yet", "Expires Nov 1, 2027, 10:00 AM UTC"],
  });
  const connector = connectionFacts(
    {
      id: "c1",
      clientName: "Synthetic Assistant",
      redirectHost: "assistant.example",
      resource: "mcp",
      scopes: [],
      createdAt: "2026-11-01T10:00:00.000Z",
      lastUsedAt: "2026-11-02T10:00:00.000Z",
      expiresAt: null,
    },
    "2026-11-20T00:00:00.000Z",
  );
  assert.equal(connector.kind, "Connector");
  assert.deepEqual(connector.facts, [
    "May: nothing",
    "Returns to assistant.example",
    "Added Nov 1, 10:00 AM UTC",
    "Last used Nov 2, 10:00 AM UTC",
  ]);
});

test("connection dates carry the year when it isn't this year's, and an expiry always does", () => {
  const base = {
    id: "k2",
    clientName: "Kit on laptop",
    redirectHost: "",
    resource: "kit" as const,
    scopes: ["mirror:read"],
  };
  // A token that expires next December must never read as already expired this December.
  const nextYear = connectionFacts(
    { ...base, createdAt: "2026-12-10T02:08:00.000Z", lastUsedAt: "2026-12-10T03:00:00.000Z", expiresAt: "2027-12-10T02:08:00.000Z" },
    "2026-12-10T04:00:00.000Z",
  );
  assert.deepEqual(nextYear.facts.slice(1), [
    "Added Dec 10, 2:08 AM UTC",
    "Last used Dec 10, 3:00 AM UTC",
    "Expires Dec 10, 2027, 2:08 AM UTC",
  ]);
  // An expiry this year still names the year; dates from an earlier year name theirs.
  const lastYear = connectionFacts(
    { ...base, createdAt: "2025-03-01T10:00:00.000Z", lastUsedAt: "2025-12-31T23:30:00.000Z", expiresAt: "2026-12-20T00:00:00.000Z" },
    "2026-12-10T04:00:00.000Z",
  );
  assert.deepEqual(lastYear.facts.slice(1), [
    "Added Mar 1, 2025, 10:00 AM UTC",
    "Last used Dec 31, 2025, 11:30 PM UTC",
    "Expires Dec 20, 2026, 12:00 AM UTC",
  ]);
  // The year is the one in the owner's zone: 23:30 UTC on Dec 31 is already the new year in Tokyo.
  const tokyo = connectionFacts(
    { ...base, createdAt: "2025-12-31T23:30:00.000Z", lastUsedAt: null, expiresAt: null },
    "2026-06-01T00:00:00.000Z",
    "Asia/Tokyo",
  );
  assert.equal(tokyo.facts[1], "Added Jan 1, 8:30 AM");
});

test("whenLabel names the year only when asked", () => {
  assert.equal(whenLabel("2027-12-10T02:08:00.000Z"), "Dec 10, 2:08 AM UTC");
  assert.equal(whenLabel("2027-12-10T02:08:00.000Z", "UTC", "always"), "Dec 10, 2027, 2:08 AM UTC");
  assert.equal(whenLabel("2027-12-10T02:08:00.000Z", "UTC", { nowIso: "2027-01-01T00:00:00.000Z" }), "Dec 10, 2:08 AM UTC");
  assert.equal(whenLabel("2027-12-10T02:08:00.000Z", "UTC", { nowIso: "2026-12-10T00:00:00.000Z" }), "Dec 10, 2027, 2:08 AM UTC");
});

test("login and consent pages escape what they're given", () => {
  assert.match(loginPage({ returnTo: '/authorize?a="><script>' }), /value="\/authorize\?a=&#34;&#62;&#60;script&#62;"/);
  const consent = consentPage(
    {
      clientId: "c",
      clientName: "<Evil>",
      redirectHost: "127.0.0.1",
      redirectIsLoopback: true,
      scope: ["mirror:read"],
      clientDomain: undefined,
      redirectUri: "http://127.0.0.1/cb",
    },
    'h"x',
  );
  assert.match(consent, /Allow &#60;Evil&#62; to use your agents' memory\?/);
  assert.match(consent, /value="h&#34;x"/);
  assert.match(consent, /app on this computer/);
  assert.doesNotMatch(consent, /owner:manage|connections:/, "owner-only permissions are never offered");
});

const hostileDepartment: AgentDefinition = {
  name: "research",
  description: "<script>Finds things",
  prompt: "<img src=x onerror=alert(1)>",
  namespace: "research",
  tools: null,
  mode: "inline",
  approval: "strict",
  routines: [{ name: "weekly", cadenceHours: 168, prompt: "<b>review</b>" }],
  model: "",
  effort: "",
  updatedAt: "2026-11-19T20:00:00.000Z",
  version: 1,
};
const hostileExchange: Exchange = {
  id: 'x"1',
  from: "writing",
  to: "research",
  question: "<script>What do we know?",
  answer: "<img src=x>",
  status: "answered",
  runId: "",
  threadUrl: "javascript:alert(1)",
  createdAt: "2026-11-19T20:00:00.000Z",
  answeredAt: "2026-11-19T21:00:00.000Z",
  updatedAt: "2026-11-19T21:00:00.000Z",
};

test("department words: how it runs, routines, log filters and thread links", () => {
  assert.deepEqual(departmentFacts({ mode: "inline", approval: "strict", namespace: "research" }), [
    "Runs inline: Employee 0 takes the role on",
    "Strict approval: every memory write waits for you",
    "Memory: research",
    "Model: the session's",
  ]);
  assert.equal(
    departmentFacts({ mode: "spawned", approval: "standard", namespace: "x", model: "sonnet", effort: "low" })[3],
    "Model: sonnet, low effort",
  );
  assert.equal(routineLabel({ name: "weekly", cadenceHours: 168 }), "weekly: every 7 days");
  assert.equal(routineLabel({ name: "replies", cadenceHours: null }), "replies: on request");
  assert.equal(logFilter("recall"), "recall");
  assert.equal(logFilter("not-an-op"), undefined);
  assert.equal(logFilter(undefined), undefined);
  assert.deepEqual(threadLink("https://example.com/t/1"), { href: "https://example.com/t/1", label: "Open the thread" });
  assert.deepEqual(threadLink("t3-thread://v2/env-1/mcp:thread-1"), {
    href: "t3code://threads/env-1/mcp%3Athread-1",
    label: "Open the T3 thread",
  });
  // Links without an environment have no desktop deep link, so they show no link rather than a dead one.
  assert.equal(threadLink("t3-thread://thread/1"), null);
  assert.equal(threadLink("t3-thread://v1/thread-1"), null);
  assert.equal(threadLink("javascript:alert(1)"), null);
});

test("a T3 thread link becomes the t3code:// deep link the desktop app opens, encoded as T3 Code encodes it", () => {
  // The thread id is taken raw: a %3A in it is part of the id, so it is encoded again (%253A).
  assert.equal(
    t3ThreadDeepLink("t3-thread://v2/env-1/thread:delegated-task:command%3Amcp%3Ajob-1"),
    "t3code://threads/env-1/thread%3Adelegated-task%3Acommand%253Amcp%253Ajob-1",
  );
  assert.equal(t3ThreadDeepLink("t3-thread://v2/env.1/a(b)!c~d*e'f"), "t3code://threads/env%2E1/a%28b%29%21c%7Ed%2Ae%27f");
  assert.equal(t3ThreadDeepLink("t3-thread://v2/env-1/thread-1?x=1#y"), "t3code://threads/env-1/thread-1%3Fx%3D1%23y");
  for (const none of [
    "t3-thread://v2/env-1",
    "t3-thread://v2/env-1/",
    "t3-thread://v2//thread-1",
    "t3-thread://v1/thread-1",
    "https://example.com",
  ])
    assert.equal(t3ThreadDeepLink(none), null, none);
});

test("a department's page shows its definition, runs with thread links, log and exchanges, all escaped", () => {
  const run: Run = {
    id: "r1-0000000000",
    agent: "research",
    status: "needs_decision",
    summary: "<script>summary",
    needsDecision: "<img src=x>",
    decision: "",
    harness: "claude-code",
    sessionId: "s",
    job: "weekly",
    threadUrl: "https://example.com/thread/1",
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costUsd: null,
    model: "",
    startedAt: "2026-11-19T20:00:00.000Z",
    finishedAt: null,
    decidedAt: null,
    updatedAt: "2026-11-19T20:00:00.000Z",
  };
  const html = departmentPage({
    department: hostileDepartment,
    runs: { ok: true, value: [run, { ...run, id: "r2", status: "done", threadUrl: "javascript:alert(1)" }] },
    memoryLog: { ok: true, value: [] },
    exchanges: { ok: true, value: [hostileExchange] },
    memories: [],
    timeZone: "UTC",
    now: "2026-11-20T00:00:00.000Z",
  });
  assert.doesNotMatch(html, /<script|<img|<b>|javascript:/);
  assert.match(html, /Runs inline: Employee 0 takes the role on/);
  assert.match(html, /weekly: every 7 days/);
  assert.match(html, /<a href="https:\/\/example\.com\/thread\/1" rel="noreferrer noopener">Open the thread<\/a>/);
  assert.equal(html.match(/Open the thread/g)?.length, 1);
  assert.match(html, /Needs you/);
  assert.match(html, /writing asked research/);
  assert.match(html, /<form method="get" action="\/departments\/research"/);
  const failed = departmentPage({
    department: hostileDepartment,
    runs: { ok: false, message: "Couldn't load its runs. <b>" },
    memoryLog: { ok: true, value: [] },
    exchanges: { ok: true, value: [] },
    memories: [],
    timeZone: "UTC",
    now: "2026-11-20T00:00:00.000Z",
  });
  assert.match(failed, /Couldn&#39;t load its runs\. &#60;b&#62;/);
  assert.match(failed, /No exchanges yet\./);
});

test("run status labels: answered questions read as answered, open ones as needing the owner", () => {
  const at = "2026-11-30T12:00:00.000Z";
  assert.deepEqual(runStatusLabel({ status: "needs_decision", decidedAt: null }), { words: "Needs you", tone: "attention" });
  assert.deepEqual(runStatusLabel({ status: "needs_decision", decidedAt: at }), { words: "Answered", tone: "attention" });
  assert.deepEqual(runStatusLabel({ status: "done", decidedAt: null }), { words: "Done", tone: "done" });
  assert.deepEqual(runStatusLabel({ status: "running", decidedAt: null }), { words: "Running", tone: "running" });
  assert.deepEqual(runStatusLabel({ status: "failed", decidedAt: null }), { words: "Failed", tone: "attention" });
});

test("a recall's outcome says what its query matched, apart from pinned memory, in old and new entries alike", () => {
  assert.equal(logOutcomeLabel({ op: "recall", outcome: "no matches · 8 pinned loaded" }), "no matches · 8 pinned loaded");
  assert.equal(logOutcomeLabel({ op: "recall", outcome: "miss" }), "no matches");
  assert.equal(logOutcomeLabel({ op: "recall", outcome: "hit" }), "matched");
  assert.equal(logOutcomeLabel({ op: "remember", outcome: "created" }), "created");
});

test("a run's memory activity reads as counts of what its calls did, in a fixed order", () => {
  const ops = ["recall", "inject", "remember", "reinforce", "propose", "reject", "missed", "recall"] as const;
  assert.equal(runActivitySummary(ops.map((op) => ({ op }))), "3 recalled · 2 saved · 1 proposed · 1 refused · 1 missed");
  assert.equal(runActivitySummary([{ op: "archive" }]), "1 archived");
  assert.equal(runActivitySummary([]), "");
});

const recalled: MemoryLogEntry = {
  id: "l-recall",
  at: "2026-11-19T20:00:00.000Z",
  op: "recall",
  harness: "",
  repo: "",
  source: "",
  traffic: "",
  contextChars: null,
  sessionId: "session-abc",
  agent: "research",
  memoryIds: ["m-shown", "m-private", "m-gone"],
  query: "",
  outcome: "1 pinned loaded · 1 own note",
  reason: "",
  runId: "r1-0000000000",
  namespaces: ["research", "global"],
};
const refs: MemoryRef[] = [
  {
    kind: "shown",
    id: "m-shown",
    namespace: "research",
    type: "fact",
    pinned: false,
    firstLine: "Synthetic note <b>one</b>",
    forgotten: false,
  },
  { kind: "private", id: "m-private", namespace: "soul" },
];

test("a log row opens each memory to its namespace, type, pinned state and first line, and private ones to namespace and id only", () => {
  const { lines, more } = logMemoryLines(recalled, new Map(refs.map((ref) => [ref.id, ref])));
  assert.deepEqual(lines, [
    { id: "m-shown", namespace: "research", facts: "fact · not pinned", text: "Synthetic note <b>one</b>" },
    { id: "m-private", namespace: "soul", facts: "private", text: "" },
    // Removed since, or past the page's cap: the id alone.
    { id: "m-gone", namespace: "", facts: "", text: "" },
  ]);
  assert.equal(more, 0);
  // A page that looked nothing up shows bare ids, as before.
  assert.deepEqual(logMemoryLines(recalled, undefined), { lines: [], more: 0 });
  const many = { memoryIds: Array.from({ length: 15 }, (_, i) => `m-${i}`) };
  assert.deepEqual(
    [logMemoryLines(many, new Map()).lines.length, logMemoryLines(many, new Map()).more],
    [12, 3],
    "a long entry is cut, and says how many it left out",
  );
  const forgotten: MemoryRef = {
    kind: "shown",
    id: "m-f",
    namespace: "global",
    type: "rule",
    pinned: true,
    firstLine: "x",
    forgotten: true,
  };
  assert.equal(logMemoryLines({ memoryIds: ["m-f"] }, new Map([["m-f", forgotten]])).lines[0]?.facts, "rule · pinned · forgotten");
});

test("a run's card shows what each recalled memory is, escaped, and never a private memory's text", () => {
  const run: Run = {
    id: "r1-0000000000",
    agent: "research",
    status: "done",
    summary: "",
    needsDecision: "",
    decision: "",
    harness: "claude-code",
    sessionId: "session-abc",
    job: "weekly",
    threadUrl: "",
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costUsd: null,
    model: "",
    startedAt: "2026-11-19T20:00:00.000Z",
    finishedAt: "2026-11-19T20:10:00.000Z",
    decidedAt: null,
    updatedAt: "2026-11-19T20:10:00.000Z",
  };
  const html = departmentPage({
    department: hostileDepartment,
    runs: { ok: true, value: [{ ...run, activity: [recalled] }] },
    memoryLog: { ok: true, value: [recalled] },
    exchanges: { ok: true, value: [] },
    memories: refs,
    timeZone: "UTC",
    now: "2026-11-20T00:00:00.000Z",
  });
  assert.doesNotMatch(html, /<script|<img|<b>/);
  assert.match(
    html,
    /<span class="tag">research<\/span> fact · not pinned · Synthetic note &#60;b&#62;one&#60;\/b&#62; <span class="muted">id m-shown<\/span>/,
  );
  assert.match(html, /<span class="tag">soul<\/span> private · <span class="muted">id m-private<\/span>/);
  assert.match(html, /<li class="small"><span class="muted">id m-gone<\/span><\/li>/);
  assert.match(html, /asked for research, global/);
  assert.match(html, /session session-abc/);
  assert.match(html, /3 memories/);
});

test("a run's usage reads as one line: tokens in with the cached share, out, cost and model", () => {
  const none = { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, costUsd: null, model: "" };
  assert.equal(runUsageLabel(none), "");
  assert.equal(
    runUsageLabel({
      inputTokens: 2_000,
      outputTokens: 14_000,
      cacheReadTokens: 1_150_000,
      cacheWriteTokens: 48_000,
      costUsd: 0.84,
      model: "model-a",
    }),
    "1.2M tokens in, 96% from cache · 14k out · $0.84 · model-a",
  );
  assert.equal(
    runUsageLabel({ ...none, inputTokens: 900, outputTokens: 40 }),
    "900 tokens in · 40 out",
    "no cache numbers, no cached share",
  );
});

test("the button the owner clicked carries the result; its neighbours step back", () => {
  const idle = { isPending: false, isSuccess: false, isError: false };
  assert.equal(buttonState(idle, true), "idle");
  assert.equal(buttonState({ ...idle, isPending: true }, true), "pending");
  assert.equal(buttonState({ ...idle, isPending: true }, false), "off");
  assert.equal(buttonState({ ...idle, isSuccess: true }, true), "done");
  assert.equal(buttonState({ ...idle, isSuccess: true }, false), "off");
  assert.equal(buttonState({ ...idle, isError: true }, true), "failed");
  assert.equal(buttonState({ ...idle, isError: true }, false), "idle", "the other button stays usable after a failure");
  assert.equal(buttonLabel(BUTTON_WORDS.approve, "idle"), "Approve");
  assert.equal(buttonLabel(BUTTON_WORDS.approve, "pending"), "Approving…");
  assert.equal(buttonLabel(BUTTON_WORDS.approve, "done"), "Approved ✓");
  assert.equal(buttonLabel(BUTTON_WORDS.reject, "done"), "Rejected");
  assert.equal(buttonLabel(BUTTON_WORDS.reject, "failed"), RETRY_WORDS);
  assert.equal(buttonLabel(BUTTON_WORDS.approve, "off"), "Approve");
});

test("the choice shown on a brief and its items is the newest reaction of each kind, from what was stored", () => {
  const at = (minute: number) => `2026-11-30T15:${String(minute).padStart(2, "0")}:00.000Z`;
  const choiceOf = chosenReactions([
    { briefId: "b", itemKey: "x", reaction: "less", createdAt: at(5) },
    { briefId: "b", itemKey: "x", reaction: "more", createdAt: at(1) },
    { briefId: "b", itemKey: null, reaction: "saved", createdAt: at(2) },
    { briefId: "b", itemKey: null, reaction: "more", createdAt: at(3) },
    { briefId: "b", itemKey: null, reaction: "skipped", createdAt: at(1) },
  ]);
  assert.deepEqual(choiceOf("b", "x"), { lean: "less", keep: null });
  assert.deepEqual(choiceOf("b", null), { lean: "more", keep: "saved" }, "leaning and keeping are chosen apart");
  assert.deepEqual(choiceOf("b", "y"), { lean: null, keep: null });
  assert.deepEqual(choiceOf("other", "x"), { lean: null, keep: null });
  assert.equal(reactionButtonWords(choiceOf("b", "x"), "less"), "Less like this ✓");
  assert.equal(reactionButtonWords(choiceOf("b", "x"), "more"), "More like this");
  assert.deepEqual(choose(choiceOf("b", "x"), "more"), { lean: "more", keep: null }, "a click replaces its pair's choice");
  assert.deepEqual(choose(choiceOf("b", "x"), "saved"), { lean: "less", keep: "saved" });
});

test("two cards that do the same thing to different memories never read alike", () => {
  const unpinA = readProposal(item("a", "pin", { memoryId: "m-a", pinned: false, expectedVersion: 1 }));
  const unpinB = readProposal(item("b", "pin", { memoryId: "m-b", pinned: false, expectedVersion: 1 }));
  const memories = lookup([
    memory("m-a", { body: "Synthetic (2026-01-01): before frontend work, read the design notes and match the house style." }),
    memory("m-b", { body: "Whenever someone asks about the weather, check the synthetic forecast service first." }),
  ]);
  const a = proposalSubject(unpinA, memoryLookup(unpinA, memories));
  const b = proposalSubject(unpinB, memoryLookup(unpinB, memories));
  assert.equal(a, "before frontend work, read the design notes and match the house style.");
  assert.match(b, /^Whenever someone asks about the weather/);
  assert.notEqual(a, b);
  // A new memory shows its own words under the headline, so it needs no subject; nor does a department.
  assert.equal(proposalSubject(readProposal(item("c", "memory", { type: "rule", body: "Keep it short." })), { phase: "none" }), "");
  assert.equal(proposalSubject(readProposal(item("d", "agent", { name: "sales" })), { phase: "none" }), "");
  // A memory that is gone still shows the words the proposal carried.
  const gone = readProposal(item("e", "pin", { memoryId: "m-x", pinned: false, expectedVersion: 1, body: "Carried words." }));
  assert.equal(proposalSubject(gone, memoryLookup(gone, lookup())), "Carried words.");
});

test("a subject line drops the attribution and stops at a word", () => {
  assert.equal(gist('Synthetic (2026-01-01), on the app: "use one accent."'), "use one accent.");
  const long = gist(`${"alpha beta gamma ".repeat(12)}end`, 40);
  assert.ok(long.length <= 40, long);
  assert.match(long, /(alpha|beta|gamma)…$/);
});
