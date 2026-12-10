// "Show me around": the first-open tour. A welcome, then four steps and the
// first brief, each skippable, and whatever was skipped stays a press away.
//
//   1 ai     Which AI do your agents use? Claude (Claude Code) or ChatGPT
//            (Codex), read from their own command lines; signing in runs that
//            command's own login, which opens Anthropic's or OpenAI's page.
//   2 apps   Plug in your apps: what the harness already has shows as found.
//   3 about  A little about you: four quick answers, each one a memory
//            proposal that goes through the owner's usual approval rules.
//   4 proof  Teach one rule to Employee 0 in Sessions, approve it with one
//            press, then ask a brand-new session, which knows it from memory.
//   5 brief  The first morning brief, now; Employee 0 proposes it daily.
//
// This file holds the rules and the words, as pure code with tests: the
// tour's saved state, reading the sign-in commands' output, the provider and
// model each choice sets in T3 Code, the proposals step 3 files, the
// messages the sessions open with, and the synthetic "Sam, building
// Ledgerline" the demo records with. Nothing here calls a model: the
// sessions are the owner's own agents, and the demo is labelled synthetic.

import { z } from "zod";
import type { BackOfficeInput, Integration } from "./sources.ts";
import type { SessionView } from "./sessions.ts";

export const STEPS = ["ai", "apps", "about", "proof", "brief"] as const;
export type StepId = (typeof STEPS)[number];
export const STEP_STATES = ["todo", "done", "skipped"] as const;
export type StepState = (typeof STEP_STATES)[number];

/** The four numbered steps; the brief comes after them, unnumbered. */
export const NUMBERED: readonly StepId[] = ["ai", "apps", "about", "proof"];

export const STEP_TITLES: Record<StepId, string> = {
  ai: "Which AI do your agents use?",
  apps: "Plug in your apps",
  about: "A little about you",
  proof: "Teach your agent one thing",
  brief: "Your first brief",
};

const Thread = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_:%-]{0,199}$/)
  .optional();

/** What the app keeps about the tour on this Mac, in its settings. */
export const TourSchema = z.object({
  /** The welcome was answered (Show me around or I'll explore). */
  welcomed: z.boolean().default(false),
  /** Put away with "I'll explore" or closed: the top bar keeps a "Show me around" button until it's finished. */
  away: z.boolean().default(false),
  steps: z
    .object({
      ai: z.enum(STEP_STATES).default("todo"),
      apps: z.enum(STEP_STATES).default("todo"),
      about: z.enum(STEP_STATES).default("todo"),
      proof: z.enum(STEP_STATES).default("todo"),
      brief: z.enum(STEP_STATES).default("todo"),
    })
    .default({ ai: "todo", apps: "todo", about: "todo", proof: "todo", brief: "todo" }),
  /** The proof's sessions and when the rule was taught, so a proposal filed after it is the one to approve. */
  teach: z
    .object({
      threadId: Thread,
      at: z.string().max(40),
      rule: z.string().max(500),
      /** What the owner pressed on its proposal, kept here so it holds after the inbox drops it and after a restart. */
      decision: z.enum(["approved", "rejected"]).optional(),
    })
    .optional(),
  proofThread: Thread,
  briefThread: Thread,
  briefAt: z.string().max(40).optional(),
  /** What step 3 filed, by question, so a second press never files the same answer twice. */
  filed: z.array(z.string().max(40)).max(10).default([]),
});
export type Tour = z.infer<typeof TourSchema>;

export const freshTour = (): Tour => TourSchema.parse({});

/** The first step not yet done or skipped; undefined when every one is. */
export function nextStep(t: Tour): StepId | undefined {
  return STEPS.find((s) => t.steps[s] === "todo");
}

/** Every step done or skipped. */
export const tourFinished = (t: Tour) => !nextStep(t);

/** The step to open when the owner presses "Show me around": the next one to do, else the first one skipped. */
export function resumeStep(t: Tour): StepId {
  return nextStep(t) ?? STEPS.find((s) => t.steps[s] === "skipped") ?? "ai";
}

/**
 * Whether the tour is on screen (its welcome, or a step), so the app holds back what it would start on its own,
 * such as a missed morning brief: the tour's last step writes the first brief itself. Put away or finished, nothing
 * is held.
 */
export const tourOnScreen = (t: Tour) => !tourFinished(t) && (!t.welcomed || !t.away);

/** The main window as main sees it at one moment. */
export interface WindowNow {
  exists: boolean;
  visible: boolean;
  minimized: boolean;
  /**
   * Until when a launch that is about to show the window counts it as shown (it refreshes first). A deadline, not a
   * flag: whatever happens to that launch (a refresh that throws, a window that never reveals), it runs out by itself.
   */
  comingUntil: number;
}

/** Whether the window is on screen, or about to be. Agent test mode never shows windows; its hidden one stands in. */
export function windowShowing(w: WindowNow, now: number, agentTest: boolean): boolean {
  if (now < w.comingUntil) return true;
  if (!w.exists) return false;
  return agentTest || (w.visible && !w.minimized);
}

/**
 * Whether a missed brief waits: only while the tour is on screen in a window that shows it (its last step writes
 * the first brief). Closed, hidden or minimised, finished or put away, nothing is held.
 */
export const holdMissedBrief = (t: Tour, w: WindowNow, now: number, agentTest: boolean) =>
  tourOnScreen(t) && windowShowing(w, now, agentTest);

/** Whether the top bar shows "Show me around": put away, or something skipped. */
export const showAroundButton = (t: Tour) => t.welcomed && (!tourFinished(t) || STEPS.some((s) => t.steps[s] === "skipped"));

export function markStep(t: Tour, step: StepId, state: StepState): Tour {
  return { ...t, steps: { ...t.steps, [step]: state } };
}

/** "Show onboarding again": back to the welcome, every step to do. Sessions already started are kept in T3 Code. */
export const replayTour = (): Tour => freshTour();

// ------------------------------------------------------------------ step 1

export const ENGINES = ["claude", "codex"] as const;
export type Engine = (typeof ENGINES)[number];

/** What each choice means in T3 Code: its provider instance and the model new threads use. */
export const ENGINE_INFO: Record<Engine, { name: string; via: string; provider: string; model: string; company: string }> = {
  claude: { name: "Claude", via: "through Claude Code", provider: "claudeAgent", model: "claude-opus-5-5", company: "Anthropic" },
  codex: { name: "ChatGPT", via: "through Codex", provider: "codex", model: "gpt-6.1-sol", company: "OpenAI" },
};

export const engineOfProvider = (provider: string): Engine | undefined => ENGINES.find((e) => ENGINE_INFO[e].provider === provider);

export type EngineState = "missing" | "signed-out" | "signed-in" | "signing-in";
export interface EngineStatus {
  engine: Engine;
  state: EngineState;
}

const ClaudeStatus = z.object({ loggedIn: z.boolean() });
/**
 * Demo mode's engines when the tour starts. A fresh install (demo onboarding, or "Show onboarding again") is signed in
 * to neither, so each Sign in plays the simulated sign-in; the plain demo has Claude signed in already.
 */
export function demoEngines(fresh: boolean): Record<Engine, EngineState> {
  return fresh ? { claude: "signed-out", codex: "signed-out" } : { claude: "signed-in", codex: "signed-out" };
}

/** `claude auth status --json`: signed in when it says loggedIn. Anything else reads as signed out. */
export function claudeSignedIn(stdout: string): boolean {
  // The whole output is one JSON object, printed over several lines; anything around it is ignored.
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start < 0 || end < start) return false;
  try {
    const parsed = ClaudeStatus.safeParse(JSON.parse(stdout.slice(start, end + 1)));
    return parsed.success && parsed.data.loggedIn;
  } catch {
    return false;
  }
}

/** `codex login status`: exits 0 and says "Logged in" when signed in. */
export function codexSignedIn(code: number, output: string): boolean {
  return code === 0 && /\blogged in\b/i.test(output) && !/\bnot logged in\b/i.test(output);
}

/** The engine the step selects first: the one already in use, else one signed in, Claude first. */
export function preferredEngine(statuses: readonly EngineStatus[], provider: string): Engine | undefined {
  const using = engineOfProvider(provider);
  if (using && statuses.some((s) => s.engine === using && s.state === "signed-in")) return using;
  return statuses.find((s) => s.state === "signed-in")?.engine;
}

/**
 * Step 1 is waiting on something to be installed: T3 Code, or Claude Code or Codex. Someone who goes and installs
 * it comes back to the same step, so while this holds the step looks again by itself (a cheap look for the
 * commands every few seconds, and a full one when the window comes back to the front), with no restart or button.
 */
export function stepOneWaitsOnInstall(t3Installed: boolean, engines: readonly EngineStatus[]): boolean {
  return !t3Installed || engines.some((s) => s.state === "missing");
}

/** The engines that read as missing but whose command is there now: worth a full look (installed, and signed in?). */
export function newlyInstalled(engines: readonly EngineStatus[], installed: (e: Engine) => boolean): Engine[] {
  return engines.filter((s) => s.state === "missing" && installed(s.engine)).map((s) => s.engine);
}

/** How often step 1 looks for a command the owner went to install, while it waits on one. */
export const LOOK_AGAIN_MS = 3000;

/** Folder names shown to the owner, with their home folder as ~. */
export const tilde = (path: string, home: string) =>
  home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;

// ------------------------------------------------------------------ step 2

/** Apps the step offers to connect when the harness doesn't have them yet, in this order. */
export const SUGGESTED_APPS: readonly { app: string; name: string; why: string; via: "claude" | "grok" }[] = [
  { app: "gmail", name: "Gmail", why: "replies someone is waiting on", via: "claude" },
  { app: "github", name: "GitHub", why: "pull requests ready to merge", via: "claude" },
  { app: "calendar", name: "Google Calendar", why: "your day, in the brief", via: "claude" },
  { app: "x", name: "X", why: "read-only, through Grok", via: "grok" },
  { app: "notion", name: "Notion", why: "docs waiting on you", via: "claude" },
  { app: "slack", name: "Slack", why: "threads that need you", via: "claude" },
];

/** Where Connect goes: claude.ai's connector settings, the page that adds an MCP connector for Claude and Claude Code. */
export const CONNECTORS_PAGE = "https://claude.ai/settings/connectors";

export interface AppRow {
  app: string;
  name: string;
  why: string;
  found: boolean;
  via: "claude" | "grok";
}

/**
 * The step's list: what the kit already found first (✓ Found), then the suggestions not found yet. Calendar is
 * matched by name too, as harnesses name it differently (calendar, googlecalendar, google-calendar).
 */
export function appRows(found: readonly { id: string; name: string }[]): AppRow[] {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
  const matches = (sugg: (typeof SUGGESTED_APPS)[number], f: { id: string; name: string }) => {
    const id = norm(f.id);
    const name = norm(f.name);
    if (id === norm(sugg.app) || name === norm(sugg.name) || name === norm(sugg.app)) return true;
    return sugg.app === "calendar" && (id.includes("calendar") || name.includes("calendar"));
  };
  const rows: AppRow[] = found.map((f) => {
    const sugg = SUGGESTED_APPS.find((s) => matches(s, f));
    return { app: f.id, name: f.name, why: "already connected", found: true, via: sugg?.via ?? "claude" };
  });
  for (const s of SUGGESTED_APPS) if (!found.some((f) => matches(s, f))) rows.push({ ...s, found: false });
  return rows;
}

/**
 * "Check again": a short session in the owner's project. The kit's hooks read that session's tool list and report
 * the integrations the harness has, so the new connector shows up here. It asks for nothing else.
 */
export const CHECK_APPS_MESSAGE =
  "Life Journey is checking which apps you can reach (the kit reports them from this session). Nothing to do: reply with one word, ok.";

// ------------------------------------------------------------------ step 3

export const ANSWER_STYLES = ["Short", "Give me options", "Explain why"] as const;
export const NEVER = ["Push to main", "Send as me", "Spend money", "Delete data"] as const;
export const BRIEF_ITEMS = ["Pull requests", "Calendar", "Replies waiting", "Markets"] as const;

export const AboutSchema = z.object({
  intro: z.string().trim().max(300).default(""),
  answers: z.array(z.enum(ANSWER_STYLES)).max(ANSWER_STYLES.length).default([]),
  never: z.array(z.enum(NEVER)).max(NEVER.length).default([]),
  brief: z.array(z.enum(BRIEF_ITEMS)).max(BRIEF_ITEMS.length).default([]),
});
export type About = z.infer<typeof AboutSchema>;

/** One memory proposal from step 3, as the back office's propose takes it (kind memory). */
export interface AboutProposal {
  /** Which question it answers; at most one proposal per question. */
  key: "intro" | "answers" | "never" | "brief";
  namespace: "self" | "global";
  type: "fact" | "preference" | "rule";
  body: string;
  reason: string;
}

const list = (xs: readonly string[]) =>
  xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`.toLowerCase();

/**
 * The answers as memory proposals, in the owner's own words where they typed them: who they are and what they're
 * building, how they like answers and what goes in their brief (`self`), and what agents never do without asking
 * (`global`, a rule for every agent). Unanswered questions file nothing. They wait in the owner's inbox, or apply at
 * once where the owner chose that for memory: the back office decides, as for any proposal.
 */
/** The reason on every step-3 answer, so the teach step never mistakes one of them for the taught rule. */
export const ABOUT_REASON = "You answered it in Life Journey's tour.";

export function aboutProposals(a: About): AboutProposal[] {
  const reason = ABOUT_REASON;
  const out: AboutProposal[] = [];
  const intro = a.intro.replace(/\s+/g, " ").trim();
  if (intro) out.push({ key: "intro", namespace: "self", type: "fact", body: `What to call me and what I'm building: ${intro}`, reason });
  if (a.answers.length)
    out.push({ key: "answers", namespace: "self", type: "preference", body: `How I like answers: ${list(a.answers)}.`, reason });
  if (a.never.length)
    out.push({
      key: "never",
      namespace: "global",
      type: "rule",
      body: `Never ${list(a.never)} without asking me first.`,
      reason,
    });
  if (a.brief.length)
    out.push({ key: "brief", namespace: "self", type: "preference", body: `In my morning brief, I want: ${list(a.brief)}.`, reason });
  return out;
}

// ------------------------------------------------------------------ step 4

export const TEACH_MAX = 400;
export const TeachInput = z.string().trim().min(3).max(TEACH_MAX);

/**
 * What goes to Employee 0 when the owner teaches a rule: their words, quoted, and the goal (a rule for every
 * session that waits for the owner's yes). It never applies the rule itself; the owner approves it in the app.
 */
export function teachMessage(rule: string): string {
  const quoted = rule
    .trim()
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
  return [
    "I'm trying Life Journey's tour. Here is one thing I'm tired of repeating to my agents:",
    "",
    quoted,
    "",
    'Please propose it as a standing rule for every session: `propose_change` with kind "memory", namespace "global" and a payload of type "rule", pinned, with the rule in one plain sentence in my words, and a reason saying I asked for it here. ' +
      "Don't save it any other way: I'll approve it in Life Journey. Then tell me in one or two short sentences that it's waiting for my yes.",
  ].join("\n");
}

/**
 * The proof: a brand-new session, asked nothing about the rule. What it says back comes from the memory loaded at
 * the start of every session, never from this message.
 */
export const PROOF_MESSAGE =
  "Hi, a brand-new session here, before we start on anything. In two or three short sentences: greet me by name, say what I'm working on, and tell me how you'll work with me, from what you already know about me.";

/** How far the back office's clock may trail this Mac's before something it stamped looks older than our press. */
export const CLOCK_SLACK_MS = 2 * 60_000;

/** The earliest back-office time that counts as "after" `at` (this Mac's clock), allowing for clocks a little apart. */
export function sinceWithSlack(at: string): string {
  const t = Date.parse(at);
  return Number.isNaN(t) ? at : new Date(t - CLOCK_SLACK_MS).toISOString();
}

/**
 * The proposal the teach step waits for: the newest rule for every session (`global`) an agent filed after the rule
 * was taught. The tour's own step-3 answers (same reason, filed moments earlier, one of them `global`) never count,
 * nor does anything for another layer, so a slow agent leaves the step waiting rather than pointing at the wrong card.
 */
export function taughtProposal<T extends { id: string; at: string; namespace?: string; reason: string }>(
  proposals: readonly T[],
  taughtAt: string,
): T | undefined {
  const since = sinceWithSlack(taughtAt);
  return [...proposals]
    .filter((p) => p.at >= since && p.namespace === "global" && p.reason.trim() !== ABOUT_REASON)
    .sort((a, b) => b.at.localeCompare(a.at))[0];
}

/**
 * Records what the owner pressed on a proposal when it is the taught rule's (as main last read the pending ones),
 * so the teach step knows it after the inbox drops the proposal and after a restart. Anything else changes nothing.
 */
export function recordTeachDecision<T extends { id: string; at: string; namespace?: string; reason: string }>(
  t: Tour,
  pending: readonly T[],
  id: string,
  decision: "approved" | "rejected",
): Tour {
  if (!t.teach || taughtProposal(pending, t.teach.at)?.id !== id) return t;
  return { ...t, teach: { ...t.teach, decision } };
}

/**
 * What a decision on the taught rule means for the teach step: approved, ask a brand-new session; denied, teach
 * another (and never take the denied rule as approved); undecided, keep waiting. The saved decision wins; the one
 * the window just saw counts until it's saved.
 */
export function teachOutcome(
  teach: { decision?: "approved" | "rejected" | undefined },
  seen: "approved" | "rejected" | undefined,
): "ask" | "teach" | undefined {
  const d = teach.decision ?? seen;
  return d === "rejected" ? "teach" : d === "approved" ? "ask" : undefined;
}

// ------------------------------------------------------------------ step 5

/**
 * The first brief: Employee 0 runs the morning brief now, as the routine department's job, and proposes running it
 * every morning (a department change, which always waits for the owner). The app starts the session and runs
 * nothing itself.
 */
export const FIRST_BRIEF_MESSAGE = [
  "Please run my morning brief now, my first one: as the routine department's `morning-brief` job, following the kit's morning brief routine (`~/.agent-economy/kit/routines/morning-brief.md`, or my edited copy). File the run first and publish the brief under it so it shows in Life Journey.",
  "",
  'Then make it daily: if no department has a `morning-brief` routine yet (`list_due` shows them), propose adding one to the routine department with `propose_change` (kind "agent", keeping its existing routines) with a 24-hour cadence whose prompt follows that same file. I\'ll approve it in Life Journey.',
].join("\n");

// ------------------------------------------------------------------ demo

/** The synthetic person the demo records with. Nobody real. */
export const DEMO_PERSON = {
  name: "Sam",
  intro: "Sam. Building Ledgerline, budgeting for freelancers.",
  project: "ledgerline",
  rule: "Run the tests before you say it's done.",
};

/** A fresh install's integrations in the demo: what Claude Code already had, plus what step 2 connected. */
export function demoTourIntegrations(connected: ReadonlySet<string>): Integration[] {
  const base: Integration[] = [
    { app: "gmail", name: "Gmail", kind: "mcp", status: "ok", hidden: false },
    { app: "github", name: "GitHub", kind: "mcp", status: "ok", hidden: false },
  ];
  const more: Integration[] = [
    { app: "calendar", name: "Calendar", kind: "mcp", status: "ok", hidden: false },
    { app: "x", name: "X", kind: "custom", status: "ok", hidden: false },
    { app: "notion", name: "Notion", kind: "mcp", status: "ok", hidden: false },
    { app: "slack", name: "Slack", kind: "mcp", status: "ok", hidden: false },
  ];
  return [...base, ...more.filter((i) => connected.has(i.app))];
}

/** What the demo's back office holds at each point of the tour, for Sam's fresh install. */
export function demoTourBackOffice(
  now: Date,
  stage: { taught?: { rule: string; at: string; decided: boolean }; brief?: { at: string } },
): BackOfficeInput {
  const at = (msAgo: number) => new Date(now.getTime() - msAgo).toISOString();
  const inbox =
    stage.taught && !stage.taught.decided
      ? [
          {
            id: "tour-rule",
            kind: "memory",
            namespace: "global",
            reason: "You asked for it in Sessions, a moment ago.",
            agent: "employee-0",
            status: "pending",
            createdAt: new Date(Date.parse(stage.taught.at) + 1500).toISOString(),
            payload: { type: "rule", body: stage.taught.rule, pinned: true },
            runId: null,
          },
        ]
      : [];
  const briefs = stage.brief
    ? [
        {
          id: "tour-queue",
          runId: "tour-brief-run",
          agent: "routine",
          kind: "queue",
          title: "Morning queue",
          body: "",
          blocks: [],
          createdAt: stage.brief.at,
          items: [
            {
              key: "g1",
              title: "A pull request is ready to merge",
              url: "https://github.com/",
              app: "github",
              tier: "waiting",
              since: at(3 * 3_600_000),
            },
            {
              key: "m1",
              title: "A reply someone is waiting on · 2 days",
              url: "https://mail.google.com/",
              app: "gmail",
              tier: "waiting",
              since: at(48 * 3_600_000),
            },
            {
              key: "c1",
              title: "Design review",
              url: "https://calendar.google.com/",
              app: "calendar",
              tier: "event",
              time: "11:30",
              minutes: 45,
            },
            {
              key: "x1",
              title: "3 replies worth answering, fading by tonight",
              url: "https://x.com/notifications",
              app: "x",
              tier: "fading",
              count: 3,
              since: at(4 * 3_600_000),
            },
          ],
        },
        {
          id: "tour-brief",
          runId: "tour-brief-run",
          agent: "routine",
          kind: "note",
          title: "Morning brief · your first",
          body: `# Morning brief\n\n## Needs you\n\n- A pull request on **ledgerline** is ready to merge: checks green.\n- A reply someone has been waiting on for two days.\n\n## One question\n\n1. What would make Ledgerline's invoices page feel finished this week?\n`,
          blocks: [],
          items: [],
          createdAt: stage.brief.at,
        },
      ]
    : [];
  return { decisions: [], finished: [], inbox, due: [], briefs };
}

/** One of the tour's sessions in the demo: working for a moment, then its synthetic reply. */
export function demoTourSession(
  kind: "teach" | "proof" | "brief" | "check",
  threadId: string,
  startedAt: number,
  now: number,
  said: string,
  ctx: { name: string; project: string; rule: string; style: readonly string[] },
): SessionView {
  const titles = {
    teach: "Teach · a standing rule",
    proof: "New session · say hello",
    brief: "Morning brief · your first",
    check: "Check apps",
  };
  const replies = {
    teach: "Got it. I've proposed that as a rule for every session. **It's waiting for your yes.**",
    proof: [
      `Ready, **${ctx.name}**. For **${ctx.project}** I'll ${ctx.style.includes("Short") ? "keep it short" : "keep you posted"}${ctx.style.includes("Give me options") ? " and give you two options" : ""}.`,
      ctx.rule ? `And as you taught me: **${ctx.rule.replace(/\.$/, "")}.**` : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    brief:
      "Your first morning brief is published: two things need you, and one question. I've also proposed running it every morning at 8; approve it in your inbox.",
    check: "ok",
  };
  const ready = now - startedAt > (kind === "proof" ? 2600 : 2200);
  const at = new Date(Math.min(now, startedAt + 2200)).toISOString();
  return {
    threadId,
    title: titles[kind],
    link: `t3-thread://v2/demo/${threadId}`,
    from: { kind: "tour", step: kind },
    state: ready ? (kind === "proof" ? "waiting" : "done") : "working",
    latest: ready ? replies[kind] : "Working…",
    messages: [{ role: "you", text: said }, ...(ready ? [{ role: "agent" as const, text: replies[kind] }] : [])],
    unread: ready,
    updatedAt: at,
  };
}
