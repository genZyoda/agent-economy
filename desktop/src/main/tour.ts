// The tour in the main process: its saved state, what each step does on this
// Mac, and Sam's fresh install for demo mode. The rules and words are in
// shared/onboarding.ts; main.ts wires this to its windows and IPC. Every
// input from the window is parsed here again with Zod.
//
// What it may do, and only when the owner presses it:
// - read whether Claude Code and Codex are signed in, and start that command's
//   own sign-in (the company's page, in the owner's browser);
// - set the T3 Code provider, model and project new conversations use, and add
//   that project with `t3 project add`;
// - open claude.ai's connector settings, and start a one-word session so the
//   kit reports the apps the harness has;
// - file step 3's answers as memory proposals with the app's own token;
// - start the proof's and the first brief's sessions with Employee 0.
// It never decides anything: the rule taught in step 4 is approved with the
// pass, on the owner's press, through the same path as any proposal.

import { z } from "zod";
import {
  aboutProposals,
  AboutSchema,
  appRows,
  CHECK_APPS_MESSAGE,
  CONNECTORS_PAGE,
  DEMO_PERSON,
  demoEngines,
  demoTourBackOffice,
  demoTourIntegrations,
  demoTourSession,
  ENGINE_INFO,
  ENGINES,
  engineOfProvider,
  FIRST_BRIEF_MESSAGE,
  markStep,
  newlyInstalled,
  PROOF_MESSAGE,
  recordTeachDecision,
  replayTour,
  STEPS,
  STEP_STATES,
  teachMessage,
  TeachInput,
  tilde,
  type AppRow,
  type Engine,
  type EngineStatus,
  type Tour,
} from "../shared/onboarding.ts";
import type { Proposal } from "../shared/briefs.ts";
import type { BackOfficeInput, Integration } from "../shared/sources.ts";
import type { Session, SessionView } from "../shared/sessions.ts";
import type { IntegrationStatus } from "../shared/model.ts";

/** What the window draws the tour from. */
export interface TourView {
  tour: Tour;
  engines: EngineStatus[];
  /** The engine new conversations use now, from the provider in settings. */
  engine?: Engine;
  t3Installed: boolean;
  /** The project folder the tour shows: the one chosen, else the folder setup ran in. */
  project: string;
  projectShown: string;
  apps: AppRow[];
  /** A "Check again" session is running: the list may change in a moment. */
  checking: boolean;
  demo: boolean;
  /** Demo mode: the synthetic person's words, offered as placeholders. Nobody real. */
  person?: { intro: string; rule: string };
}

export interface TourDeps {
  demo: boolean;
  home: string;
  getTour(): Tour;
  setTour(t: Tour): void;
  /** The agent settings: project folder (absolute), provider and model, and the folder setup ran in. */
  agent(): { project: string; provider: string; model: string; clone: string };
  setAgent(a: { project: string; provider: string; model: string }): void;
  /** Whether T3 Code's `t3` is on this Mac. Looks again each time while it isn't, so an install shows without a restart. */
  t3Installed(): boolean;
  /** Demo mode: whether this is the fresh-install demo (demo onboarding), signed in to nothing yet. */
  demoFresh(): boolean;
  /** Adds the folder as a T3 Code project. */
  addProject(folder: string): Promise<void>;
  /** A folder inside the home folder, resolved, or undefined. */
  insideHome(path: string): string | undefined;
  engineBin(engine: Engine): string | undefined;
  engineStatus(engine: Engine, bin: string | undefined): Promise<EngineStatus>;
  startLogin(engine: Engine, bin: string): Promise<void>;
  /** Starts a session the owner sees in Sessions, and returns its thread id. */
  startSession(from: Session["from"], title: string, message: string): Promise<string>;
  /** Starts a thread that isn't listed in Sessions (the one-word apps check). */
  startQuiet(title: string, message: string): Promise<void>;
  propose(p: { namespace: string; type: string; body: string; reason: string }): Promise<"pending" | "applied">;
  integrations(): Record<string, IntegrationStatus>;
  open(url: string): Promise<{ ok: boolean; message?: string }>;
  pickFolder(): Promise<string | undefined>;
  refresh(): void;
  broadcast(): void;
}

const Step = z.enum(STEPS);
const StepState = z.enum(STEP_STATES);
const EngineInput = z.enum(ENGINES);
const AppInput = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const LOGIN_WATCH_MS = 3 * 60_000;

export interface Outcome {
  ok: boolean;
  message?: string;
}

export function createTour(d: TourDeps) {
  let engines: EngineStatus[] = ENGINES.map((engine) => ({ engine, state: d.demo ? "signed-out" : "missing" }));
  /** Engines whose own sign-in is under way, until when: a deadline, so a watch that stops can't leave one stuck. */
  const signingIn = new Map<Engine, number>();
  const stillSigningIn = (e: Engine) => (signingIn.get(e) ?? 0) > Date.now();
  /** Bumped by "Show onboarding again", so a demo step still pending from before can't bring back what it cleared. */
  let generation = 0;
  let checkingUntil = 0;
  /** What the window was last given for T3 Code, so a look that finds it installed now redraws the step. */
  let t3Shown: boolean | undefined;

  // ------------------------------------------------ demo: Sam's fresh install
  interface DemoState {
    connected: Set<string>;
    engines: Record<Engine, EngineStatus["state"]>;
    taught?: { rule: string; at: string; decided: boolean };
    brief?: { at: string };
    intro: string;
    style: string[];
    project: string;
    sessions: Map<string, { kind: "teach" | "proof" | "brief" | "check"; startedAt: number; said: string }>;
  }
  const demoState: DemoState = {
    connected: new Set(),
    engines: demoEngines(d.demoFresh()),
    intro: "",
    style: [],
    project: `${d.home}/${DEMO_PERSON.project}`,
    sessions: new Map(),
  };
  /** Something a moment later that outlives a replay: the real sign-in watch, "Check again"'s refreshes. */
  const later = (ms: number, fn: () => void) => setTimeout(fn, ms).unref?.();
  /** A demo step a moment later, part of this pass through the tour: dropped if the tour was replayed meanwhile. */
  const demoLater = (ms: number, fn: () => void) => {
    const g = generation;
    later(ms, () => {
      if (g === generation) fn();
    });
  };

  function save(t: Tour): void {
    d.setTour(t);
    d.broadcast();
  }
  const tour = () => d.getTour();

  function projectNow(): string {
    if (d.demo) return demoState.project;
    const a = d.agent();
    return a.project || a.clone || "";
  }

  function view(): TourView {
    const a = d.agent();
    const found = Object.entries(d.integrations())
      .filter(([, i]) => i.state === "ok")
      .map(([id, i]) => ({ id, name: i.name }));
    const project = projectNow();
    t3Shown = d.demo || d.t3Installed();
    return {
      tour: tour(),
      engines: d.demo ? ENGINES.map((engine) => ({ engine, state: demoState.engines[engine] })) : engines,
      engine: d.demo ? "claude" : engineOfProvider(a.provider),
      t3Installed: t3Shown,
      project,
      projectShown: tilde(project, d.home),
      apps: appRows(found),
      checking: Date.now() < checkingUntil,
      demo: d.demo,
      ...(d.demo ? { person: { intro: DEMO_PERSON.intro, rule: DEMO_PERSON.rule } } : {}),
    };
  }

  /** Each look is numbered, so a slow one that finishes after a newer one can't overwrite it. */
  let enginesLook = 0;
  async function checkEngines(): Promise<void> {
    if (d.demo) return;
    const look = ++enginesLook;
    const seen = await Promise.all(
      ENGINES.map(async (e) => {
        const s = await d.engineStatus(e, d.engineBin(e));
        return stillSigningIn(e) && s.state !== "signed-in" ? { engine: e, state: "signing-in" as const } : s;
      }),
    );
    if (look !== enginesLook) return;
    engines = seen;
    d.broadcast();
  }

  /**
   * Step 1 waits on something the owner went to install (shared/onboarding.ts, stepOneWaitsOnInstall): a cheap look
   * for the commands, with no process started. T3 Code showing up redraws the step; an engine showing up gets the
   * full look, which runs its status command to tell signed in from signed out.
   */
  async function lookAgain(): Promise<void> {
    if (d.demo) return;
    const t3 = d.t3Installed();
    if (newlyInstalled(engines, (e) => !!d.engineBin(e)).length) await checkEngines();
    else if (t3 !== t3Shown) d.broadcast();
  }

  /** The command's own sign-in; the status is watched until it says signed in, or a few minutes pass. */
  async function signIn(raw: unknown): Promise<Outcome> {
    const engine = EngineInput.parse(raw);
    if (d.demo) {
      demoState.engines[engine] = "signing-in";
      d.broadcast();
      demoLater(1700, () => {
        demoState.engines[engine] = "signed-in";
        d.broadcast();
      });
      return { ok: true };
    }
    const bin = d.engineBin(engine);
    if (!bin) return { ok: false, message: `${ENGINE_INFO[engine].via.replace("through ", "")} isn't installed on this Mac.` };
    try {
      await d.startLogin(engine, bin);
    } catch {
      return { ok: false, message: "The sign-in didn't start. Try again, or sign in from your terminal." };
    }
    const until = Date.now() + LOGIN_WATCH_MS;
    signingIn.set(engine, until);
    engines = engines.map((s) => (s.engine === engine ? { engine, state: "signing-in" } : s));
    d.broadcast();
    const watch = async () => {
      const s = await d.engineStatus(engine, bin).catch(() => undefined);
      if (s?.state === "signed-in" || Date.now() > until) {
        if (signingIn.get(engine) === until) signingIn.delete(engine);
        await checkEngines().catch(() => undefined);
        return;
      }
      later(2000, () => void watch());
    };
    later(2000, () => void watch());
    return { ok: true };
  }

  async function chooseFolder(): Promise<Outcome & { project?: string }> {
    const picked = await d.pickFolder();
    if (!picked) return { ok: false };
    const inside = d.insideHome(picked);
    if (!inside) return { ok: false, message: "Choose a folder inside your home folder." };
    if (d.demo) demoState.project = inside;
    else {
      const a = d.agent();
      d.setAgent({ project: inside, provider: a.provider, model: a.model });
    }
    d.broadcast();
    return { ok: true, project: tilde(inside, d.home) };
  }

  /** Continue on step 1: new conversations use this engine, in this project, which T3 Code now has. */
  async function useAi(raw: unknown): Promise<Outcome> {
    const engine = EngineInput.parse(raw);
    const project = projectNow();
    if (d.demo) {
      save(markStep(tour(), "ai", "done"));
      return { ok: true };
    }
    if (!d.t3Installed()) return { ok: false, message: "Install T3 Code first: conversations run there." };
    const folder = project ? d.insideHome(project) : undefined;
    if (!folder) return { ok: false, message: "Choose your project's folder first." };
    try {
      await d.addProject(folder);
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message.slice(0, 200) : "T3 Code didn't add the project." };
    }
    const info = ENGINE_INFO[engine];
    d.setAgent({ project: folder, provider: info.provider, model: info.model });
    save(markStep(tour(), "ai", "done"));
    return { ok: true };
  }

  async function connect(raw: unknown): Promise<Outcome> {
    const appId = AppInput.parse(raw);
    if (d.demo) {
      demoLater(700, () => {
        demoState.connected.add(appId);
        d.refresh();
      });
      return { ok: true };
    }
    // X comes through T3 Code's Grok provider, which the owner turns on in T3 Code; everything else is a connector.
    if (appId === "x") return { ok: true, message: "In T3 Code: Settings → Providers → add Grok. X shows up here after your next turn." };
    return d.open(CONNECTORS_PAGE);
  }

  /** "Check again": a one-word session, so the kit's hooks report what the harness has; then a few refreshes. */
  async function checkApps(): Promise<Outcome> {
    checkingUntil = Date.now() + 45_000;
    d.broadcast();
    if (!d.demo) {
      try {
        await d.startQuiet("Check apps", CHECK_APPS_MESSAGE);
      } catch (e) {
        checkingUntil = 0;
        d.broadcast();
        return { ok: false, message: e instanceof Error ? e.message.slice(0, 200) : "Couldn't start the check." };
      }
    }
    for (const ms of d.demo ? [1500] : [15_000, 30_000, 45_000])
      later(ms, () => {
        d.refresh();
        d.broadcast();
      });
    return { ok: true };
  }

  async function about(raw: unknown): Promise<Outcome & { filed?: number; applied?: number }> {
    const parsed = AboutSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, message: "Those answers didn't read right. Try again." };
    const proposals = aboutProposals(parsed.data);
    if (d.demo) {
      demoState.intro = parsed.data.intro;
      demoState.style = parsed.data.answers;
      save({ ...markStep(tour(), "about", "done"), filed: proposals.map((p) => p.key) });
      return { ok: true, filed: proposals.length, applied: 0 };
    }
    let filed = 0;
    let applied = 0;
    const done = new Set(tour().filed);
    try {
      for (const p of proposals) {
        // Filing is idempotent in the back office; this only saves a round trip for answers already sent.
        const outcome = await d.propose(p);
        filed++;
        if (outcome === "applied") applied++;
        done.add(p.key);
      }
    } catch {
      save({ ...tour(), filed: [...done] });
      return { ok: false, message: "Your back office didn't take it. Check Connections and try again.", filed, applied };
    }
    save({ ...markStep(tour(), "about", "done"), filed: [...done] });
    return { ok: true, filed, applied };
  }

  async function teach(raw: unknown): Promise<Outcome & { threadId?: string }> {
    const parsed = TeachInput.safeParse(raw);
    if (!parsed.success) return { ok: false, message: "Write the rule in a few words (up to 400 characters)." };
    const rule = parsed.data;
    const at = new Date().toISOString();
    try {
      const threadId = await start("teach", "Teach · a standing rule", teachMessage(rule));
      if (d.demo) {
        demoLater(2400, () => {
          demoState.taught = { rule, at, decided: false };
          d.refresh();
        });
      }
      save({ ...tour(), teach: { threadId, at, rule } });
      return { ok: true, threadId };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message.slice(0, 200) : "Couldn't reach T3 Code." };
    }
  }

  async function proof(): Promise<Outcome & { threadId?: string }> {
    try {
      const threadId = await start("proof", "New session · say hello", PROOF_MESSAGE);
      save({ ...tour(), proofThread: threadId });
      return { ok: true, threadId };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message.slice(0, 200) : "Couldn't reach T3 Code." };
    }
  }

  async function brief(): Promise<Outcome & { threadId?: string }> {
    try {
      // Taken before the session starts: a quick agent can publish the brief before start() returns.
      const at = new Date().toISOString();
      const threadId = await start("brief", "Morning brief · your first", FIRST_BRIEF_MESSAGE);
      if (d.demo)
        demoLater(2300, () => {
          demoState.brief = { at: new Date().toISOString() };
          d.refresh();
        });
      save({ ...tour(), briefThread: threadId, briefAt: at });
      return { ok: true, threadId };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message.slice(0, 200) : "Couldn't reach T3 Code." };
    }
  }

  async function start(kind: "teach" | "proof" | "brief", title: string, message: string): Promise<string> {
    if (d.demo) {
      const threadId = `demo-tour-${kind}-${Date.now()}`;
      demoState.sessions.set(threadId, {
        kind,
        startedAt: Date.now(),
        said: kind === "teach" ? (message.match(/^> (.*)$/m)?.[1] ?? "") : message,
      });
      return threadId;
    }
    return d.startSession({ kind: "tour", step: kind }, title, message);
  }

  function step(rawStep: unknown, rawState: unknown): void {
    save(markStep(tour(), Step.parse(rawStep), StepState.parse(rawState)));
  }

  return {
    view,
    checkEngines,
    lookAgain,
    signIn,
    chooseFolder,
    useAi,
    connect,
    checkApps,
    about,
    teach,
    proof,
    brief,
    step,
    /** What the owner pressed on a proposal, kept when it is the taught rule's (see recordTeachDecision). */
    recordDecision: (pending: readonly Proposal[], id: string, decision: "approved" | "rejected") => {
      const t = tour();
      const next = recordTeachDecision(t, pending, id, decision);
      if (next !== t) save(next);
    },
    welcome: (show: boolean) => save({ ...tour(), welcomed: true, away: !show }),
    away: () => save({ ...tour(), welcomed: true, away: true }),
    resume: () => save({ ...tour(), welcomed: true, away: false }),
    replay: () => {
      generation++;
      if (d.demo) {
        demoState.connected.clear();
        demoState.taught = undefined;
        demoState.brief = undefined;
        demoState.sessions.clear();
        // "Show onboarding again" in the demo goes back to Sam's fresh install.
        demoState.engines = demoEngines(true);
        d.refresh();
      }
      save(replayTour());
    },
    /** Demo mode: the queue, integrations and sessions of Sam's fresh install, as the tour has gone so far. */
    demo: {
      backOffice: (now: Date): BackOfficeInput =>
        demoTourBackOffice(now, {
          ...(demoState.taught ? { taught: demoState.taught } : {}),
          ...(demoState.brief ? { brief: demoState.brief } : {}),
        }),
      integrations: (): Integration[] => demoTourIntegrations(demoState.connected),
      decided: (id: string, approved: boolean) => {
        if (id !== "tour-rule" || !demoState.taught) return;
        // Approved, sessions know the rule; denied, it's gone and the owner teaches another.
        if (approved) demoState.taught = { ...demoState.taught, decided: true };
        else delete demoState.taught;
      },
      sessions: (now: number): SessionView[] => {
        const name = (demoState.intro.match(/^[A-Z][a-z]+/)?.[0] ?? DEMO_PERSON.name).trim();
        const project = demoState.intro.match(/[Bb]uilding ([A-Z][A-Za-z]+)/)?.[1] ?? "Ledgerline";
        return [...demoState.sessions.entries()]
          .map(([threadId, s]) =>
            demoTourSession(s.kind, threadId, s.startedAt, now, s.said, {
              name,
              project,
              rule: demoState.taught?.decided ? demoState.taught.rule : "",
              style: demoState.style.length ? demoState.style : ["Short", "Give me options"],
            }),
          )
          .reverse();
      },
    },
  };
}

export type TourController = ReturnType<typeof createTour>;
