// Synthetic data in the shape each service returns, relative to a given
// "now". Used by the tests and by demo mode (`--demo`), so screenshots and
// fixtures never hold anyone's real items.
import { demoBlocks } from "./demo-blocks.ts";
import type { AskItem } from "./ask.ts";
import type { CatchUpData } from "./catchup.ts";
import type { ItemContext } from "./context.ts";
import { digestsFrom, type Digest } from "./digest.ts";
import { addDays } from "./dates.ts";
import { missedRuns, type BackOfficeInput, type Integration, type PlannerItem } from "./sources.ts";
import type { SessionView } from "./sessions.ts";
import type { StandupData } from "./standup.ts";
import { standupView, type StandupRun } from "../../../worker/src/models/standup.ts";

const iso = (now: Date, hoursAgo: number) => new Date(now.getTime() - hoursAgo * 3_600_000).toISOString();

export function demoPlanner(day: string, now: Date): PlannerItem[] {
  const base = { details: "", url: "", done: false, deletedAt: null, weekly: false, ongoing: false, cancelled: false, version: 1 };
  return [
    {
      ...base,
      id: "p1",
      title: "Team standup",
      kind: "event",
      date: day,
      originalDate: day,
      time: "10:00",
      duration: 30,
      createdAt: iso(now, 72),
    },
    {
      ...base,
      id: "p2",
      title: "Deep work: draft the launch plan",
      kind: "task",
      date: day,
      originalDate: day,
      time: "13:00",
      duration: 90,
      createdAt: iso(now, 30),
    },
    {
      ...base,
      id: "p3",
      title: "Dentist",
      kind: "event",
      date: day,
      originalDate: day,
      time: "16:30",
      duration: 45,
      createdAt: iso(now, 200),
    },
    {
      ...base,
      id: "p4",
      title: "Renew passport photos",
      kind: "task",
      date: day,
      originalDate: addDays(day, -3),
      time: "",
      duration: 20,
      details: "The photo shop on the corner is open until six.",
      createdAt: iso(now, 100),
    },
    {
      ...base,
      id: "p11",
      title: "Research: which note-taking app fits the team",
      kind: "task",
      date: day,
      originalDate: day,
      time: "",
      duration: 60,
      details: "Compare three options on price, offline use and export.",
      createdAt: iso(now, 20),
    },
    {
      ...base,
      id: "p5",
      title: "Send the quarterly numbers",
      kind: "task",
      date: addDays(day, 1),
      originalDate: addDays(day, 1),
      time: "",
      duration: 45,
      createdAt: iso(now, 50),
    },
    {
      ...base,
      id: "p6",
      title: "Book flights for March",
      kind: "task",
      date: addDays(day, 9),
      originalDate: addDays(day, 9),
      time: "",
      duration: 30,
      createdAt: iso(now, 20),
    },
    {
      ...base,
      id: "p7",
      title: "Read the onboarding notes",
      kind: "task",
      date: null,
      originalDate: null,
      time: "",
      duration: 0,
      createdAt: iso(now, 400),
    },
    {
      ...base,
      id: "p8",
      title: "Old: tidy the garage",
      kind: "task",
      date: day,
      originalDate: addDays(day, -40),
      time: "",
      duration: 60,
      createdAt: iso(now, 1000),
    },
    {
      ...base,
      id: "p9",
      title: "Water the plants",
      kind: "task",
      date: day,
      originalDate: day,
      time: "",
      duration: 5,
      done: true,
      createdAt: iso(now, 10),
    },
    {
      ...base,
      id: "p10",
      title: "Weekly: run three times",
      kind: "task",
      date: null,
      originalDate: null,
      time: "",
      duration: 0,
      weekly: true,
      createdAt: iso(now, 90),
    },
  ];
}

export function demoBackOffice(day: string, now: Date): BackOfficeInput {
  return {
    decisions: [
      {
        id: "r1",
        agent: "product",
        status: "needs_decision",
        summary: "Three onboarding flows drafted.",
        needsDecision: "Which onboarding flow should we build first? Three drafts are ready; your pick decides what gets built.",
        job: "onboarding-options",
        startedAt: iso(now, 20),
        finishedAt: null,
        decidedAt: null,
        updatedAt: iso(now, 18),
        threadUrl: "t3-thread://v2/demo/onboarding",
      },
      {
        id: "r2",
        agent: "cto",
        status: "needs_decision",
        summary: "",
        needsDecision: "Turn on automatic deploys after a merge you approve?",
        job: "auto-deploy",
        startedAt: iso(now, 6),
        finishedAt: null,
        decidedAt: null,
        updatedAt: iso(now, 5),
      },
      {
        id: "r3",
        agent: "gtm",
        status: "needs_decision",
        summary: "",
        needsDecision: "Already answered, waiting for the agent.",
        job: "answered",
        startedAt: iso(now, 6),
        finishedAt: null,
        decidedAt: iso(now, 1),
        updatedAt: iso(now, 1),
      },
    ],
    finished: [
      {
        id: "f1",
        agent: "writing",
        status: "done",
        summary: "",
        needsDecision: "",
        job: "weekly-draft",
        startedAt: iso(now, 3),
        finishedAt: iso(now, 2),
        decidedAt: null,
        updatedAt: iso(now, 2),
      },
      {
        id: "f2",
        agent: "cto",
        status: "done",
        summary: "",
        needsDecision: "",
        job: "fix",
        startedAt: iso(now, 4),
        finishedAt: iso(now, 1),
        decidedAt: null,
        updatedAt: iso(now, 1),
      },
      {
        id: "f3",
        agent: "cto",
        status: "done",
        summary: "",
        needsDecision: "",
        job: "old",
        startedAt: iso(now, 60),
        finishedAt: iso(now, 50),
        decidedAt: null,
        updatedAt: iso(now, 50),
      },
    ],
    inbox: [
      {
        id: "i1",
        kind: "memory",
        namespace: "global",
        reason: "You said twice this week that reviews **must** pass before a merge",
        agent: "cto",
        status: "pending",
        createdAt: iso(now, 30),
        payload: {
          body: [
            "## Code review before merging",
            "",
            "Every pull request gets a review of its *current* head before it merges:",
            "",
            "- Run `npm run check` and report what failed.",
            "- A fix made after review needs a **fresh review**, not a fresh approval.",
            "- Never merge on a red check. See [the checklist](https://example.com/review-checklist).",
            "",
            "> Why: a red build reached main twice last month.",
          ].join("\n"),
        },
      },
      {
        id: "i2",
        kind: "pin",
        namespace: "writing",
        reason: "Pin the newsletter voice notes",
        agent: "writing",
        status: "pending",
        createdAt: iso(now, 10),
        payload: {
          body: "**Newsletter voice.** Short sentences, one idea each.\n\n1. Open with the point.\n2. No `TODO` left in a draft.\n3. ~~Sign off with a quote~~ End on the next step.",
        },
      },
      {
        id: "i3",
        kind: "memory",
        namespace: "x",
        reason: "Decided already",
        agent: "x",
        status: "approved",
        createdAt: iso(now, 10),
        payload: {},
      },
    ],
    due: [
      {
        agent: "routine",
        routine: "weekly-review",
        cadenceHours: 168,
        lastRunAt: iso(now, 240),
        lastDoneAt: iso(now, 240),
        inFlight: false,
        due: true,
      },
      { agent: "x", routine: "weekly-posts", cadenceHours: 168, lastRunAt: null, lastDoneAt: null, inFlight: false, due: true },
      {
        agent: "writing",
        routine: "weekly-draft",
        cadenceHours: 168,
        lastRunAt: iso(now, 2),
        lastDoneAt: iso(now, 2),
        inFlight: false,
        due: false,
      },
    ],
    briefs: [
      {
        id: "b1",
        runId: "m1",
        agent: "routine",
        kind: "queue",
        title: "Morning queue",
        body: "",
        blocks: [],
        createdAt: iso(now, 2),
        items: [
          {
            key: "m1",
            title: "Invoice from the design studio, due Friday",
            url: "https://mail.google.com/mail/u/0/#inbox",
            app: "gmail",
            tier: "deadline",
            since: iso(now, 26),
          },
          {
            key: "m2",
            title: "A client is waiting on a reply about the contract",
            url: "https://mail.google.com/mail/u/0/#inbox",
            app: "gmail",
            tier: "waiting",
            since: iso(now, 40),
          },
          {
            key: "m3",
            title: "An introduction to a founder building in your space",
            url: "https://mail.google.com/mail/u/0/#inbox",
            app: "gmail",
            tier: "waiting",
            since: iso(now, 18),
          },
          {
            key: "m4",
            title: "Sign the updated contractor agreement",
            url: "https://mail.google.com/mail/u/0/#inbox",
            app: "gmail",
            tier: "blocks",
            since: iso(now, 6),
          },
          {
            key: "m5",
            title: "Your accountant asked which receipts to keep",
            url: "https://mail.google.com/mail/u/0/#inbox",
            app: "gmail",
            tier: "decision",
            since: iso(now, 30),
          },
          {
            key: "c1",
            title: "Coffee chat invite, Friday 10:00",
            url: "https://calendar.google.com/",
            app: "calendar",
            tier: "deadline",
            since: iso(now, 8),
          },
          {
            key: "x1",
            title: "3 replies on your launch post worth answering",
            url: "https://x.com/notifications",
            app: "x",
            tier: "fading",
            count: 3,
            since: iso(now, 4),
          },
          {
            key: "e1",
            title: "Design review",
            url: "https://calendar.google.com/",
            app: "calendar",
            tier: "event",
            time: "11:30",
            minutes: 45,
          },
          { key: "f1", title: "Emails filed", app: "gmail", tier: "fyi", count: 21 },
        ],
      },
      {
        id: "b2",
        runId: "m2",
        agent: "routine",
        kind: "reading",
        title: "Night reading",
        body: "",
        blocks: [],
        createdAt: iso(now, 1),
        items: [{}, {}, {}],
      },
    ],
  };
}

export { addDays };

/** "What you missed" for the demo: synthetic runs, pull requests, merges and deploys. */
/** The integrations a harness might have: connectors found in its sessions, and X through an adapter. */
export function demoIntegrations(hidden: ReadonlySet<string> = new Set(["slack"])): Integration[] {
  const list: Omit<Integration, "hidden">[] = [
    { app: "gmail", name: "Gmail", kind: "mcp", status: "ok" },
    { app: "calendar", name: "Calendar", kind: "mcp", status: "ok" },
    { app: "notion", name: "Notion", kind: "mcp", status: "ok" },
    { app: "x", name: "X", kind: "custom", status: "ok" },
    { app: "linear", name: "Linear", kind: "mcp", status: "needs-auth" },
    { app: "slack", name: "Slack", kind: "mcp", status: "ok" },
  ];
  return list.map((i) => ({ ...i, hidden: hidden.has(i.app) }));
}

export function demoCatchUp(now: Date): CatchUpData {
  const office = demoBackOffice(addDays("2026-01-01", 0), now);
  const run = (
    id: string,
    agent: string,
    job: string,
    status: "running" | "done" | "failed",
    summary: string,
    startedH: number,
    doneH?: number,
  ) => ({
    id,
    agent,
    job,
    status,
    summary,
    needsDecision: "",
    startedAt: iso(now, startedH),
    finishedAt: doneH === undefined ? null : iso(now, doneH),
    decidedAt: null,
    updatedAt: iso(now, doneH ?? startedH),
    threadUrl: `t3-thread://v2/demo/${id}`,
  });
  const runs = missedRuns([
    ...office.decisions,
    run("c1", "cto", "site-keyboard-nav", "done", "Arrow keys now move between projects on the site; merged and deployed.", 3.5, 0.6),
    run("c2", "writing", "weekly-draft", "done", "Drafted this week's essay, 1,200 words, waiting in your drafts folder.", 2.8, 1.9),
    run("c3", "x", "weekly-posts", "done", "Five suggested posts based on what performed last week.", 2.2, 1.4),
    run("c4", "cto", "header-images", "done", "Made four header images for the launch post.", 1.6, 0.9),
    run("c5", "product", "pricing-page", "running", "Comparing three pricing page layouts.", 0.4),
    run("c6", "gtm", "launch-list", "failed", "Couldn't reach the launch list sheet; it needs a new share link.", 1.2, 1.1),
  ]);
  const pr = (repo: string, number: number, title: string, checks: "passing" | "failing" | "pending", hoursAgo: number, draft = false) => ({
    repo,
    number,
    title,
    url: `https://code.example/${repo}/pull/${number}`,
    draft,
    checks,
    conflicts: false,
    // A made-up commit id, the same every run: the demo never reaches GitHub.
    head: String(number).padStart(4, "0").repeat(10),
    createdAt: iso(now, hoursAgo + 2),
    updatedAt: iso(now, hoursAgo),
  });
  return {
    runs,
    pulls: [
      pr("you/website", 41, "Arrow-key navigation between projects", "passing", 0.7),
      pr("you/back-office", 22, "A spend page for agent runs", "passing", 1.5),
      pr("you/back-office", 21, "Episodic memory for the gardener", "pending", 0.3),
      pr("you/website", 39, "Old experiment", "failing", 40, true),
    ],
    merges: [
      {
        repo: "you/website",
        number: 40,
        title: "Gradual scroll on the home page",
        url: "https://code.example/you/website/pull/40",
        mergedAt: iso(now, 0.6),
      },
    ],
    deploys: [{ repo: "you/website", environment: "production", at: iso(now, 0.55), sha: "9a0d618", url: "https://site.example/" }],
    produced: [
      { kind: "folder", label: "header-images", target: "/Users/you/Pictures/header-images", at: iso(now, 0.9), job: "header-images" },
      {
        kind: "link",
        label: "docs.example · launch-essay",
        target: "https://docs.example/launch-essay",
        at: iso(now, 1.9),
        job: "weekly-draft",
      },
    ],
    inboxPending: 3,
    github: { state: "ok" },
  };
}

const DEMO_MORNING = `# Morning brief
## Today
- **10:00** Coffee chat at the corner café (from your planner)
- **14:30** Design review, 45 min

Your plan, from last night: "Finish the onboarding draft and send it to the team."

## You asked for
**A list of the open-source schedulers:** [twelve compared](https://example.com/schedulers), with the two that fit marked.

## Needs you
**Questions**
1. **Merge [PR #18](https://github.com/you/back-office/pull/18)?** ([thread](t3-thread://v2/demo/thread-1)) It adds the weekly export. Checks and review passed. *Angle: merge.*
2. **Which landing page direction?** ([thread](t3-thread://v2/demo/thread-2)) Three mockups are in [the comparison](https://example.com/mockups). *Your call.*

**Approvals: 2, both from your assistant sessions**
- A standing rule about code reviews. *Approve: your words.*
- Pin the newsletter voice notes. *Your call.*

Decide here: https://backoffice.example/

## Overnight
- **Ready for you:** the [weekly writing draft](https://example.com/draft).
- The CTO run finished the export script.

## Didn't run
- **Weekly X posts** has never run.

## Reading
1. **[A field guide to evaluation harnesses](https://example.com/evals)** · long, about 30 min. How to tell if a change made an agent better. Because you're learning evals.
2. **[A new open model family](https://example.com/open-models)** · short, about 5 min, **promotion**. Because you follow open-weight models.
3. **[A thread on memory for agents](https://x.com/someone/status/1)** · short, about 2 min. Because you build agent memory.

Reply with a number and more or less.

## Journal
1. What did you dream, even a fragment?
2. What small device do you wish existed this morning?
3. What would make today feel finished by six?
`;

const DEMO_NIGHT = `# Night brief
## Needs you
1. **Which landing page direction?** ([thread](t3-thread://v2/demo/thread-2)) Still waiting. *Your call.*

## Today
- **Ready for you:** the export script, merged and deployed.
- The writing draft run failed: it couldn't reach the planner.

## Tomorrow
- **09:30** Standup
What do you want to plan for tomorrow?

## Check-in
1. What resonated with you today?
2. Any "what if" ideas today?
3. What would you regret not doing this week?

If a dream comes tonight, even a fragment, reply with it whenever you wake.
`;

/** The morning and night briefs for the demo: synthetic, in the shape the routines publish. */
export function demoDigests(now: Date): Digest[] {
  const at = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
  return digestsFrom(
    [
      { id: "dm1", runId: "rm1", title: "Morning brief · today", body: DEMO_MORNING, items: [], blocks: demoBlocks(now), createdAt: at(3) },
      { id: "dn0", runId: "rn0", title: "Night brief · yesterday", body: DEMO_NIGHT, items: [], createdAt: at(16) },
    ],
    new Map([
      ["rm1", { job: "morning-brief", threadUrl: "t3-thread://v2/demo/morning" }],
      ["rn0", { job: "night-brief", threadUrl: "t3-thread://v2/demo/night" }],
    ]),
  );
}

/** Synthetic agent sessions for demo mode and screenshots: one of each state. */
export function demoSessions(now: Date): SessionView[] {
  const at = (h: number) => new Date(now.getTime() - h * 36e5).toISOString();
  return [
    {
      threadId: "demo-landing",
      title: "Brief · Which landing page direction?",
      link: "t3-thread://v2/demo/landing",
      from: { kind: "brief", briefId: "d-m", briefTitle: "Morning brief" },
      state: "waiting",
      latest: "I'd pick B: it's the only one with the product above the fold. Want me to tell the GTM department?",
      messages: [
        { role: "you", text: "> Three mockups are in the comparison.\n\nWhich one would you pick, and why?" },
        {
          role: "agent",
          text: "I'd pick B: it's the only one with the product above the fold, and its headline is the shortest. A reads like a manifesto; C buries the demo. Want me to tell the GTM department?",
        },
      ],
      unread: true,
      updatedAt: at(0.1),
    },
    {
      threadId: "demo-export",
      title: "Brief · Merge the weekly export?",
      link: "t3-thread://v2/demo/export",
      from: { kind: "brief", briefId: "d-m", briefTitle: "Morning brief" },
      state: "working",
      latest: "Reading the pull request and its test run…",
      messages: [
        { role: "you", text: "> It adds the weekly export.\n\nDoes it include last week's data?" },
        { role: "agent", text: "Reading the pull request and its test run…" },
      ],
      unread: false,
      updatedAt: at(0.02),
    },
    {
      threadId: "demo-notes",
      title: "Do it · Research: which note-taking app fits the team",
      link: "t3-thread://v2/demo/notes",
      from: { kind: "task", itemId: "planner:p11" },
      state: "done",
      latest: 'Done. Obsidian wins on offline use and export; the summary is in your planner as "Read: note-taking apps".',
      messages: [
        { role: "you", text: "Do this task from my planner for me: Research: which note-taking app fits the team." },
        {
          role: "agent",
          text: 'Done. Obsidian wins on offline use and export; the summary is in your planner as "Read: note-taking apps", and I ticked the task off.',
        },
      ],
      unread: true,
      updatedAt: at(1.5),
    },
  ];
}

/** A synthetic newer release for demo mode: one minor version past the app's own. */
export function demoUpdate(appVersion: string, now: Date) {
  const [major = 0, minor = 0] = appVersion.split(".").map(Number);
  return {
    enabled: true,
    checkedAt: now.getTime(),
    latest: {
      version: `${major}.${minor + 1}.0`,
      publishedAt: iso(now, 20),
      notes: [
        "### What you need to do",
        "",
        "Nothing.",
        "",
        "### Changes",
        "",
        "- **Life Journey** shows when a new release is out and updates itself after you confirm.",
        "- The weekly review counts finished runs by department.",
        "- Briefs keep their reading list when a source is offline.",
      ].join("\n"),
    },
  };
}

/** A synthetic item context, so the demo's cards show what the back office would return. */
export function demoContext(item: AskItem): ItemContext {
  const at = "2026-01-05T09:00:00.000Z";
  return {
    kind: item.kind,
    id: item.id,
    change:
      item.kind === "inbox"
        ? {
            memoryId: "demo-memory",
            before: "Ship small pull requests.",
            after: "Ship small pull requests, each with a test.",
            removes: false,
            hidden: false,
            stale: false,
          }
        : null,
    run: {
      id: "demo-run",
      agent: "cto",
      job: "example-job",
      status: "needs_decision",
      summary: "Opened https://github.com/example/app/pull/7 with the fix.",
      needsDecision: "Merge it now, or wait for the review?",
      decision: "",
      threadUrl: "",
      updatedAt: at,
    },
    threadUrl: "",
    pullRequests: ["https://github.com/example/app/pull/7"],
    proposals: [],
    runs: [],
    activity: [{ op: "recall", at, memoryIds: [], reason: "" }],
    memories: [],
  };
}

/**
 * The standup for demo mode and screenshots: synthetic runs through the back
 * office's own rules (worker/src/models/standup.ts), so the board and the
 * scene show exactly what a real copy would, never anyone's real work.
 */
export function demoStandup(now: Date, timeZone: string): StandupData {
  const run = (over: Partial<StandupRun> & Pick<StandupRun, "id" | "agent">): StandupRun => ({
    job: "",
    status: "done",
    summary: "",
    needsDecision: "",
    decidedAt: null,
    threadUrl: "",
    reviewUrl: "",
    askedAt: null,
    startedAt: iso(now, 3),
    finishedAt: null,
    updatedAt: iso(now, 2),
    ...over,
  });
  const done = (id: string, agent: string, summary: string, hoursAgo: number) =>
    run({ id, agent, summary, finishedAt: iso(now, hoursAgo), updatedAt: iso(now, hoursAgo), threadUrl: `t3-thread://v2/demo/${id}` });
  const runs: StandupRun[] = [
    run({
      id: "r1",
      agent: "product",
      status: "needs_decision",
      needsDecision: "Which onboarding flow should we build first?",
      updatedAt: iso(now, 50),
      threadUrl: "t3-thread://v2/demo/onboarding",
    }),
    run({
      id: "r2",
      agent: "cto",
      status: "needs_decision",
      needsDecision: "Turn on automatic deploys after a merge you approve?",
      updatedAt: iso(now, 5),
    }),
    run({
      id: "r3",
      agent: "cto",
      status: "needs_decision",
      needsDecision: "Which secrets plan: keychain only, or keychain plus a backup?",
      updatedAt: iso(now, 9),
    }),
    run({
      id: "v1",
      agent: "cto",
      status: "done",
      summary: "Settings page ready to merge.",
      reviewUrl: "https://github.com/example/app/pull/12",
      finishedAt: iso(now, 1),
      updatedAt: iso(now, 1),
    }),
    run({
      id: "v2",
      agent: "gtm",
      status: "done",
      summary: "Launch video cut, ready to watch.",
      reviewUrl: "https://example.com/preview/launch",
      finishedAt: iso(now, 4),
      updatedAt: iso(now, 4),
    }),
    run({
      id: "v3",
      agent: "writing",
      status: "running",
      summary: "Weekly essay draft ready to read.",
      reviewUrl: "https://example.com/drafts/weekly",
      updatedAt: iso(now, 2),
    }),
    run({
      id: "p1",
      agent: "cto",
      status: "running",
      summary: "Studio review page redesign",
      startedAt: iso(now, 2),
      threadUrl: "t3-thread://v2/demo/p1",
    }),
    run({
      id: "p2",
      agent: "cto",
      status: "running",
      summary: "Onboarding: Show me around",
      startedAt: iso(now, 3),
      threadUrl: "t3-thread://v2/demo/p2",
    }),
    run({ id: "p3", agent: "product", status: "running", summary: "Standup board design", startedAt: iso(now, 1) }),
    run({ id: "p4", agent: "routine", status: "running", job: "gardener", startedAt: iso(now, 0.5) }),
    run({ id: "p5", agent: "employee-0", status: "running", job: "morning-brief", startedAt: iso(now, 0.2) }),
    done("d1", "cto", "Decide-in-app pass shipped.", 6),
    done("d2", "cto", "Setup terminal look shipped.", 12),
    done("d3", "gtm", "Rollout strategy published.", 20),
    done("d4", "routine", "Night brief delivered.", 14),
    done("d5", "fund-manager", "Market pulse filed.", 16),
    done("d6", "x", "Weekly posts drafted. None sent.", 22),
    done("d7", "product", "Onboarding direction built.", 26),
  ];
  // A week of history: finished runs and questions on earlier days, so the chart has shape.
  const perDay = [30, 6, 2, 17, 24, 36];
  perDay.forEach((n, i) => {
    for (let k = 0; k < n; k++)
      runs.push(done(`h${i}-${k}`, ["cto", "product", "gtm", "routine"][k % 4] ?? "cto", "Earlier work.", 24 * (6 - i) + 30 + (k % 5)));
    if (i % 2)
      runs.push(
        run({
          id: `q${i}`,
          agent: "cto",
          needsDecision: "An earlier question.",
          startedAt: iso(now, 24 * (6 - i) + 30),
          decidedAt: iso(now, 24 * (6 - i) + 28),
        }),
      );
  });
  const view = standupView({
    runs,
    departments: ["employee-0", "cto", "product", "gtm", "routine", "sales", "writing", "x", "fund-manager", "dream", "soul"],
    inboxPending: 2,
    now,
    timeZone,
    days: 7,
  });
  return { view, shipped: [7, 1, 0, 4, 12, 18, 3], approvalPageUrl: "https://backoffice.example/" };
}
