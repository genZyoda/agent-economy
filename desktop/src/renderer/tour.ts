// "Show me around", drawn over the real window (shared/onboarding.ts has the
// rules, main/tour.ts does the work). The welcome and steps 1 to 3 are a lime
// layer on top: a pop-up, sheets and pointers. Steps 4 and 5 happen in the
// app itself, with a card at the top of the queue: the rule goes to Employee 0
// in the real Sessions drawer, its proposal is approved with the real Approve
// button in the decision pane, and the first brief lands in the real queue.
// Plain DOM like the rest of the window; every string is escaped. Nothing
// here decides anything: Approve is the pane's own button, pressed by the owner.

import type { AppState, LifeJourneyApi, TourOutcome, TourView } from "../shared/ipc.ts";
import type { SessionView } from "../shared/sessions.ts";
import type { Proposal } from "../shared/briefs.ts";
import {
  ANSWER_STYLES,
  BRIEF_ITEMS,
  ENGINE_INFO,
  ENGINES,
  LOOK_AGAIN_MS,
  NEVER,
  NUMBERED,
  nextStep,
  preferredEngine,
  resumeStep,
  showAroundButton,
  STEP_TITLES,
  taughtProposal,
  teachOutcome,
  sinceWithSlack,
  stepOneWaitsOnInstall,
  type Engine,
  type StepId,
} from "../shared/onboarding.ts";
import { logo } from "./logos.ts";

export interface TourHost {
  api: LifeJourneyApi;
  state(): AppState | null;
  render(): void;
  openSession(threadId: string): void;
  closeSessions(): void;
  select(itemId: string): void;
  openBrief(id: string): void;
  toast(text: string): void;
  draft(key: string): string;
  clearDraft(key: string): void;
  /** How a proposal pressed in this window ended. */
  decision(id: string): "approved" | "rejected" | undefined;
  session(threadId: string): SessionView | undefined;
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c] ?? c);

/** What the window holds about the tour while it's open. Nothing here is saved. */
interface TourUi {
  /** A step opened by hand (a skipped one, from Show me around); otherwise the next one to do. */
  step?: StepId;
  /** "I'll explore" was pressed in this window: point at the button once. */
  explored: boolean;
  choice?: Engine;
  busy: string;
  msg: string;
  connecting: Set<string>;
  answers: Set<string>;
  never: Set<string>;
  brief: Set<string>;
  /** Rules (by when they were taught) approved here, or passed over because memory applied at once. */
  approved: Set<string>;
  /** The inbox item selected for the taught rule, once. */
  selectedFor: string;
  /** Confetti already thrown for the first brief. */
  confetti: boolean;
}
const tu: TourUi = {
  explored: false,
  busy: "",
  msg: "",
  connecting: new Set(),
  answers: new Set(),
  never: new Set(),
  brief: new Set(),
  approved: new Set(),
  selectedFor: "",
  confetti: false,
};

let host: TourHost | undefined;
export function setupTour(h: TourHost): void {
  host = h;
  window.setInterval(poll, 4000);
  window.setInterval(lookAgain, LOOK_AGAIN_MS);
  // Back from installing something, or signing in from a terminal: step 1 takes a full look.
  window.addEventListener("focus", () => {
    const t = view();
    if (h && t && current(t) === "ai") void h.api.tourEngines();
  });
}

let looking = false;
/** While step 1 waits on T3 Code, Claude Code or Codex to be installed, look for them again every few seconds. */
function lookAgain(): void {
  const t = view();
  if (!host || !t || looking || current(t) !== "ai" || !stepOneWaitsOnInstall(t.t3Installed, t.engines)) return;
  looking = true;
  void host.api.tourLookAgain().finally(() => {
    looking = false;
  });
}

const view = (): TourView | undefined => host?.state()?.tour;

/** The step on screen: "welcome", a step, or nothing (the tour is put away or finished). */
function current(t: TourView): StepId | "welcome" | undefined {
  if (!t.tour.welcomed) return "welcome";
  if (t.tour.away) return undefined;
  const step = tu.step ?? nextStep(t.tour);
  return step;
}

/** Whether the tour is on screen: the window keeps its own keys off the queue then. */
export function tourOpen(): boolean {
  const t = view();
  const c = t ? current(t) : undefined;
  return !!c && c !== "proof" && c !== "brief";
}

// ------------------------------------------------------------------ drawing

const kicker = (step: StepId) => {
  const n = NUMBERED.indexOf(step);
  return n >= 0 ? `Step ${n + 1} of ${NUMBERED.length}` : "Last thing";
};
const skip = (step: StepId) => `<button class="tr-btn ghost" data-tour="skip" data-step="${step}">Skip</button>`;
const spin = `<span class="tr-spin" aria-hidden="true"></span>`;
const msgLine = () => (tu.msg ? `<p class="tr-msg" role="status">${esc(tu.msg)}</p>` : "");
const lock = (html: string) => `<p class="tr-lock"><span aria-hidden="true">🔒</span><span>${html}</span></p>`;

/** The top bar's "▶ Show me around", while the tour is put away or something was skipped. */
export function tourButton(): string {
  const t = view();
  if (!t || !showAroundButton(t.tour) || (!t.tour.away && current(t) !== undefined)) return "";
  return `<button class="tr-pill" data-tour="resume">▶ Show me around</button>`;
}

/** The layer over the window: the welcome, steps 1 to 3, and the pointers. */
export function tourOverlay(): string {
  const t = view();
  if (!t) return "";
  const c = current(t);
  if (c === "welcome") return welcome();
  if (c === "ai") return aiStep(t);
  if (c === "apps") return appsStep(t);
  if (c === "about") return aboutStep(t);
  if (!c && tu.explored && t.tour.away)
    return `<div class="tr-coach t tr-coach-explore"><h3>Whenever you like</h3>The app is yours. The tour waits up here.</div>`;
  if (c === "proof") return approveCoach(t);
  return "";
}

function welcome(): string {
  return `<div class="tr-scrim"><div class="tr-modal tr-welcome" role="dialog" aria-label="Welcome to Life Journey">
    <img class="tr-op" src="tour-operator.png" alt="">
    <h2>Welcome to Life Journey</h2>
    <p class="tr-muted">Your back office is already connected. Three minutes and your agents know you.</p>
    <div class="tr-row center"><button class="tr-btn lime" data-tour="start">Show me around</button><button class="tr-btn ghost" data-tour="explore">I'll explore</button></div>
  </div></div>`;
}

function engineCard(t: TourView, e: Engine): string {
  const info = ENGINE_INFO[e];
  const s = t.engines.find((x) => x.engine === e)?.state ?? "missing";
  const chosen = (tu.choice ?? preferredEngine(t.engines, t.engine ? ENGINE_INFO[t.engine].provider : "")) === e && s === "signed-in";
  const state =
    s === "signed-in"
      ? `<span class="tr-ok">✓ ${t.engine === e || tu.choice === e ? "Signed in" : "Already signed in"}</span>`
      : s === "signing-in"
        ? `${spin} <span class="tr-muted">Finish in your browser…</span>`
        : s === "signed-out"
          ? `<span class="tr-badge">Installed, not signed in</span>`
          : `<span class="tr-badge">Not on this Mac</span>`;
  const action =
    s === "signed-out"
      ? `<button class="tr-btn sm lime" data-tour="signin" data-engine="${e}">Sign in</button>`
      : s === "missing"
        ? `<button class="tr-btn sm" data-tour="get" data-engine="${e}">How to get it</button>`
        : "";
  return `<div class="tr-ai ${chosen ? "on" : ""} ${s === "signed-in" ? "pick" : ""}" data-tour="pick" data-engine="${e}" role="radio" aria-checked="${chosen}" tabindex="0">
    <span class="tr-tile">${logo(e === "claude" ? "claude" : "openai")}</span><b>${esc(info.name)}</b><span class="tr-s">${esc(info.via)}</span>
    <span class="tr-state">${state}</span>
    <span class="tr-foot">${action}<span class="tr-use">● Answers in this app</span></span>
  </div>`;
}

function aiStep(t: TourView): string {
  const choice = tu.choice ?? preferredEngine(t.engines, t.engine ? ENGINE_INFO[t.engine].provider : "");
  const ready = !!choice && t.engines.some((x) => x.engine === choice && x.state === "signed-in") && t.t3Installed && !!t.project;
  return `<div class="tr-scrim"><div class="tr-modal wide" role="dialog" aria-label="${esc(STEP_TITLES.ai)}">
    <button class="tr-x" data-tour="away" aria-label="Close the tour">×</button>
    <div class="tr-kicker">${kicker("ai")}</div>
    <h2>${esc(STEP_TITLES.ai)}</h2>
    <p class="tr-muted">We looked on this Mac. Use the plan you already pay for.</p>
    <div class="tr-ais" role="radiogroup">${ENGINES.map((e) => engineCard(t, e)).join("")}</div>
    ${lock("You sign in on Anthropic's or OpenAI's own page. We never see your password or hold your sign-in.")}
    ${t.t3Installed ? "" : `<p class="tr-warn">Conversations run in T3 Code, which isn't on this Mac yet. <button class="tr-lnk" data-tour="gett3">Get T3 Code ↗</button></p>`}
    ${msgLine()}
    <div class="tr-row"><span class="tr-faint">Chats run in T3 Code · folder <b>${esc(t.projectShown || "not chosen")}</b> · <button class="tr-lnk" data-tour="folder">change</button></span>
      <span class="tr-end">${skip("ai")}<button class="tr-btn primary" data-tour="useai" ${ready && !tu.busy ? "" : "disabled"}>${tu.busy === "useai" ? `${spin} ` : ""}Continue</button></span></div>
  </div></div>`;
}

function appsStep(t: TourView): string {
  const rows = t.apps
    .map((a, i) => {
      const right = a.found
        ? `<span class="tr-ok">✓ Found</span>`
        : tu.connecting.has(a.app)
          ? `<span class="tr-muted">${t.demo ? `${spin} Connecting…` : "Finish there, then Check again"}</span>`
          : `<button class="tr-btn sm ${i === t.apps.findIndex((x) => !x.found) ? "lime" : ""}" data-tour="connect" data-app="${esc(a.app)}">Connect</button>`;
      return `<div class="tr-app"><span class="tr-tile sm">${logo(a.app === "googlecalendar" ? "calendar" : a.app)}</span><div><b>${esc(a.name)}</b><span class="tr-s">${esc(a.found ? "already connected" : a.why)}</span></div>${right}</div>`;
    })
    .join("");
  return `<div class="tr-side" role="dialog" aria-label="${esc(STEP_TITLES.apps)}">
    <button class="tr-x" data-tour="away" aria-label="Close the tour">×</button>
    <div class="tr-kicker">${kicker("apps")}</div>
    <h2>${esc(STEP_TITLES.apps)}</h2>
    <p class="tr-muted">What your AI already has shows up by itself. Connect adds one in Claude's connector settings; X comes through Grok in T3 Code.</p>
    ${rows}
    <p class="tr-faint tr-check">${t.checking ? `${spin} Checking what your AI can reach…` : `Connected one? <button class="tr-lnk" data-tour="checkapps">Check again</button> (a one-word session lets the kit see it).`}</p>
    ${msgLine()}
    <div class="tr-row"><button class="tr-btn primary" data-tour="next" data-step="apps">Continue</button>${skip("apps")}</div>
  </div>`;
}

const chip = (group: "answers" | "never" | "brief", label: string, set: Set<string>) =>
  `<button class="tr-chip ${set.has(label) ? "on" : ""}" data-tour="chip" data-group="${group}" data-value="${esc(label)}" aria-pressed="${set.has(label)}">${esc(label)}</button>`;

function aboutStep(t: TourView): string {
  return `<div class="tr-side" role="dialog" aria-label="${esc(STEP_TITLES.about)}">
    <button class="tr-x" data-tour="away" aria-label="Close the tour">×</button>
    <div class="tr-kicker">${kicker("about")}</div>
    <h2>${esc(STEP_TITLES.about)}</h2>
    ${lock("Saved in <b>your own</b> back office, on your Cloudflare account. Each answer waits in your inbox for your yes, unless you chose to have memory apply at once.")}
    <label class="tr-field"><span>What should agents call you, and what are you building?</span>
      <textarea rows="1" data-draft="tour:intro" placeholder="${esc(t.person?.intro ?? "One line is plenty")}" maxlength="300">${esc(host?.draft("tour:intro") ?? "")}</textarea></label>
    <div class="tr-field"><span>How do you like answers?</span><div class="tr-chips">${ANSWER_STYLES.map((a) => chip("answers", a, tu.answers)).join("")}</div></div>
    <div class="tr-field"><span>Never without asking</span><div class="tr-chips">${NEVER.map((a) => chip("never", a, tu.never)).join("")}</div></div>
    <div class="tr-field"><span>In your morning brief</span><div class="tr-chips">${BRIEF_ITEMS.map((a) => chip("brief", a, tu.brief)).join("")}</div></div>
    ${msgLine()}
    <div class="tr-row"><button class="tr-btn primary" data-tour="about" ${tu.busy ? "disabled" : ""}>${tu.busy === "about" ? `${spin} ` : ""}Remember this</button>${skip("about")}</div>
  </div>`;
}

// --------------------------------------------- steps 4 and 5, in the queue

/** Every proposal in the queue's inbox items. */
function proposals(st: AppState): Proposal[] {
  return st.view.ranked.flatMap((q) => q.brief?.proposals ?? []);
}
function inboxItemOf(st: AppState, id: string): string | undefined {
  return st.view.ranked.find((q) => q.brief?.proposals?.some((p) => p.id === id))?.id;
}

type ProofPhase =
  | { kind: "setup" }
  | { kind: "teach" }
  | { kind: "proposing"; since: number }
  | { kind: "approve"; proposal: Proposal }
  | { kind: "ask" }
  | { kind: "asked"; threadId: string; answered: boolean };

function proofPhase(st: AppState, t: TourView): ProofPhase {
  if (st.doIt !== "t3code" || !st.agent.ready) return { kind: "setup" };
  const taught = t.tour.teach;
  if (!taught) return { kind: "teach" };
  if (t.tour.proofThread) {
    const s = host?.session(t.tour.proofThread);
    return {
      kind: "asked",
      threadId: t.tour.proofThread,
      answered: !!s?.messages.some((m) => m.role === "agent") && s.state !== "working",
    };
  }
  const p = taughtProposal(proposals(st), taught.at);
  // Approved: ask a brand-new session. Denied: the owner teaches something else. Main saves the decision in the tour,
  // so it holds once the inbox drops the proposal and after a restart; the window's own copy counts until then.
  const outcome = teachOutcome(taught, p ? host?.decision(p.id) : undefined);
  if (outcome) return { kind: outcome };
  // Passed over ("Ask a brand-new session") because memory applied at once.
  if (tu.approved.has(taught.at)) return { kind: "ask" };
  if (p) return { kind: "approve", proposal: p };
  return { kind: "proposing", since: Date.parse(taught.at) };
}

/** The card at the top of the queue while the tour is on step 4 or 5. */
export function tourCard(): string {
  const st = host?.state();
  const t = view();
  if (!st || !t) return "";
  const c = current(t);
  if (c === "proof") return proofCard(st, t);
  if (c === "brief") return briefCard(st, t);
  return "";
}

function proofCard(st: AppState, t: TourView): string {
  const ph = proofPhase(st, t);
  const head = (title: string) =>
    `<div class="tr-k">${kicker("proof")} · see it work <button class="tr-lnk quiet" data-tour="away">Put the tour away</button></div><h3>${esc(title)}</h3>`;
  if (ph.kind === "setup")
    return `<div class="tr-card">${head("First, pick your AI")}<p class="tr-muted">The rule goes to Employee 0 in a session, and sessions need your AI and your project's folder from step 1.</p>
      <div class="tr-row"><button class="tr-btn lime" data-tour="goto" data-step="ai">Back to step 1</button>${skip("proof")}</div></div>`;
  if (ph.kind === "teach")
    return `<div class="tr-card" data-composer><div class="tr-k">${kicker("proof")} · see it work <button class="tr-lnk quiet" data-tour="away">Put the tour away</button></div>
      <h3>Teach your agent one thing you're tired of repeating</h3>
      <textarea rows="2" data-draft="tour:teach" placeholder="${esc(t.person ? `For example: ${t.person.rule}` : "A fragment is enough")}" maxlength="400">${esc(host?.draft("tour:teach") ?? "")}</textarea>
      ${msgLine()}
      <div class="tr-row"><span class="tr-faint">Goes to Employee 0 in Sessions.</span><span class="tr-end">${skip("proof")}<button class="tr-btn lime" data-tour="teach" data-compose-send ${tu.busy ? "disabled" : ""}>${tu.busy === "teach" ? `${spin} ` : ""}Send</button></span></div></div>`;
  if (ph.kind === "proposing") {
    const slow = Date.now() - ph.since > 90_000;
    return `<div class="tr-card">${head("Employee 0 is writing it up as a rule")}
      <p class="tr-muted">${spin} Waiting for its proposal to reach your inbox…</p>
      ${slow ? `<p class="tr-muted">Nothing yet? If you chose to have memory apply at once, it's saved already, and the proof still works.</p><div class="tr-row"><button class="tr-btn" data-tour="opensession">Open the session</button><button class="tr-btn lime" data-tour="skipapprove">Ask a brand-new session</button></div>` : ""}</div>`;
  }
  if (ph.kind === "approve")
    return `<div class="tr-card">${head("Your rule is waiting for your yes")}<p class="tr-muted">It's in the decision pane: one press on <b>Approve</b>. Only you can approve.</p></div>`;
  if (ph.kind === "ask")
    return `<div class="tr-card center"><b class="tr-big">Now the proof.</b><p class="tr-muted">Ask a brand-new session, one that never heard you say it.</p>
      ${msgLine()}<button class="tr-btn lime" data-tour="proof" ${tu.busy ? "disabled" : ""}>${tu.busy === "proof" ? `${spin} ` : ""}Ask a brand-new session</button></div>`;
  return ph.answered
    ? `<div class="tr-won">✓ It remembered. A brand-new session, and you didn't repeat a thing.</div>
       <div class="tr-card"><div class="tr-row"><span class="tr-faint">Read its answer in Sessions.</span><span class="tr-end"><button class="tr-btn" data-tour="opensession">Open it</button><button class="tr-btn primary" data-tour="next" data-step="proof">Continue</button></span></div></div>`
    : `<div class="tr-card">${head("Asking a brand-new session")}<p class="tr-muted">${spin} It loads what it knows about you, then answers…</p></div>`;
}

function briefCard(st: AppState, t: TourView): string {
  const at = t.tour.briefAt;
  const landed = at ? st.view.snapshot.digests.find((d) => d.createdAt >= sinceWithSlack(at)) : undefined;
  const reading = t.apps
    .filter((a) => a.found)
    .map((a) => a.name)
    .slice(0, 4);
  const sources = reading.length ? `${reading.slice(0, -1).join(", ")}${reading.length > 1 ? " and " : ""}${reading.at(-1)}` : "your apps";
  if (!t.tour.briefThread)
    return `<div class="tr-card"><div class="tr-k">Last thing</div><h3>Your first brief, now</h3>
      <p class="tr-muted">Employee 0 reads ${esc(sources)}, read-only, and writes what needs you today. It then proposes running it every morning; you approve that in your inbox.</p>
      ${msgLine()}<div class="tr-row"><button class="tr-btn lime" data-tour="brief" ${tu.busy ? "disabled" : ""}>${tu.busy === "brief" ? `${spin} ` : ""}Write my first brief</button>${skip("brief")}</div></div>`;
  if (!landed)
    return `<div class="tr-card"><div class="tr-k">Last thing</div><h3>Your first brief is being written…</h3>
      <p class="tr-muted">${spin} Reading ${esc(sources)}, read-only. A few minutes the first time.</p>
      <div class="tr-row"><button class="tr-btn" data-tour="opensession">Watch it work</button><span class="tr-end"><button class="tr-btn ghost" data-tour="next" data-step="brief">Finish the tour; it lands by itself</button></span></div></div>`;
  return `<div class="tr-card tr-landed"><div class="tr-k">Your first brief</div><h3>It's here.</h3>
    <p class="tr-muted">The next one arrives tomorrow morning once you approve the daily schedule in your inbox.</p>
    <div class="tr-row"><button class="tr-btn lime" data-tour="read" data-brief="${esc(landed.id)}">Read it</button><button class="tr-btn primary" data-tour="next" data-step="brief">Finish the tour</button></div></div>
`;
}

/**
 * Confetti once, when the first brief lands. It lives outside the window's redrawn content, so a redraw never
 * restarts or freezes it, and leaves after a few seconds. Positions go in through the CSSOM.
 */
function throwConfetti(): void {
  if (tu.confetti || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  tu.confetti = true;
  const box = document.createElement("div");
  box.className = "tr-confetti";
  box.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 70; i++) {
    const c = document.createElement("i");
    c.className = `c${i % 4}`;
    c.style.left = `${(i * 137) % 100}%`;
    c.style.animationDelay = `${(i % 18) * 60}ms`;
    box.append(c);
  }
  document.body.append(box);
  window.setTimeout(() => box.remove(), 3600);
}

/** The pointer at Approve, while the taught rule waits there. */
function approveCoach(t: TourView): string {
  const st = host?.state();
  if (!st) return "";
  const ph = proofPhase(st, t);
  if (ph.kind !== "approve") return "";
  return `<div class="tr-coach r tr-coach-approve" data-for="${esc(ph.proposal.id)}"><h3>Only you can approve</h3>One press. You're signed in already.</div>`;
}

/** After drawing: place the pointer next to Approve, and the confetti. */
export function afterTourRender(root: HTMLElement): void {
  const coach = root.querySelector<HTMLElement>(".tr-coach-approve");
  if (coach?.dataset.for) {
    const btn = root.querySelector<HTMLElement>(`[data-decide="${CSS.escape(coach.dataset.for)}"][data-how="approve"]`);
    if (btn) {
      const r = btn.getBoundingClientRect();
      coach.style.top = `${Math.max(8, r.top - 14)}px`;
      coach.style.left = `${Math.max(8, r.left - coach.offsetWidth - 18)}px`;
      coach.classList.add("placed");
      btn.classList.add("tr-halo");
    }
  }
  const explore = root.querySelector<HTMLElement>(".tr-coach-explore");
  const pill = root.querySelector<HTMLElement>(".tr-pill");
  if (explore && pill) {
    const r = pill.getBoundingClientRect();
    explore.style.top = `${r.bottom + 14}px`;
    explore.style.left = `${Math.max(8, r.left - 10)}px`;
    explore.classList.add("placed");
  }
  if (root.querySelector(".tr-landed")) throwConfetti();
}

// ------------------------------------------------------------------ acting

async function act(key: string, fn: () => Promise<TourOutcome | void>, done?: (r: TourOutcome) => void): Promise<void> {
  if (!host || tu.busy) return;
  tu.busy = key;
  tu.msg = "";
  host.render();
  try {
    const r = await fn();
    if (r && !r.ok && r.message) tu.msg = r.message;
    if (r?.ok && r.message) host.toast(r.message);
    if (r) done?.(r);
  } catch {
    tu.msg = "That didn't work. Try again.";
  } finally {
    tu.busy = "";
    host.render();
  }
}

/** A press in the window; true when it was the tour's. */
export function tourClick(target: Element): boolean {
  const el = target.closest<HTMLElement>("[data-tour]");
  if (!el || !host) return false;
  const h = host;
  const api = h.api;
  const t = view();
  if (!t) return true;
  const what = el.dataset.tour;
  const step = el.dataset.step;
  const engine = ENGINES.find((e) => e === el.dataset.engine);
  switch (what) {
    case "start":
      tu.step = undefined;
      void api.tourWelcome(true).then(() => void api.tourEngines());
      return true;
    case "explore":
      tu.explored = true;
      void api.tourWelcome(false);
      window.setTimeout(() => {
        tu.explored = false;
        h.render();
      }, 4500);
      return true;
    case "away":
      tu.step = undefined;
      tu.msg = "";
      void api.tourAway();
      return true;
    case "resume":
      tu.explored = false;
      tu.step = resumeStep(t.tour);
      if (t.tour.steps[tu.step] === "skipped") void api.tourStep(tu.step, "todo");
      void api.tourResume().then(() => void api.tourEngines());
      return true;
    case "goto":
      if (step === "ai") {
        tu.step = "ai";
        void api.tourStep("ai", "todo");
      }
      return true;
    case "skip":
    case "next": {
      const s = NUMBERED.find((x) => x === step) ?? (step === "brief" ? "brief" : undefined);
      if (!s) return true;
      tu.step = undefined;
      tu.msg = "";
      void api.tourStep(s, what === "skip" ? "skipped" : "done");
      return true;
    }
    case "pick":
      if (engine && t.engines.some((x) => x.engine === engine && x.state === "signed-in")) {
        tu.choice = engine;
        h.render();
      }
      return true;
    case "signin":
      if (engine)
        void act(
          `signin-${engine}`,
          () => api.tourSignIn(engine),
          () => {
            tu.choice = engine;
          },
        );
      return true;
    case "get":
      if (engine) void api.open(engine === "claude" ? "https://claude.com/claude-code" : "https://developers.openai.com/codex");
      return true;
    case "gett3":
      void api.open("https://t3.codes");
      return true;
    case "folder":
      void act("folder", () => api.tourFolder());
      return true;
    case "useai": {
      const choice = tu.choice ?? preferredEngine(t.engines, t.engine ? ENGINE_INFO[t.engine].provider : "");
      if (choice)
        void act(
          "useai",
          () => api.tourUseAi(choice),
          (r) => {
            if (r.ok) tu.step = undefined;
          },
        );
      return true;
    }
    case "connect": {
      const app = el.dataset.app;
      if (app) {
        tu.connecting.add(app);
        void act(`connect-${app}`, () => api.tourConnect(app));
      }
      return true;
    }
    case "checkapps":
      void act("checkapps", () => api.tourCheckApps());
      return true;
    case "chip": {
      const group = el.dataset.group;
      const v = el.dataset.value ?? "";
      const set = group === "answers" ? tu.answers : group === "never" ? tu.never : group === "brief" ? tu.brief : undefined;
      if (set) {
        if (set.has(v)) set.delete(v);
        else set.add(v);
        h.render();
      }
      return true;
    }
    case "about": {
      const answers = {
        intro: h.draft("tour:intro").trim(),
        answers: ANSWER_STYLES.filter((x) => tu.answers.has(x)),
        never: NEVER.filter((x) => tu.never.has(x)),
        brief: BRIEF_ITEMS.filter((x) => tu.brief.has(x)),
      };
      void act(
        "about",
        () => api.tourAbout(answers),
        (r) => {
          if (!r.ok) return;
          tu.step = undefined;
          h.toast(
            r.filed
              ? `${r.filed} answer${r.filed === 1 ? "" : "s"} saved as proposals${r.applied ? `, ${r.applied} applied at once` : ": they wait in your inbox"}.`
              : "Nothing to remember yet. Skipped.",
          );
        },
      );
      return true;
    }
    case "teach": {
      const rule = h.draft("tour:teach").trim();
      if (rule.length < 3) {
        tu.msg = "Write the rule in a few words first.";
        h.render();
        return true;
      }
      void act(
        "teach",
        () => api.tourTeach(rule),
        (r) => {
          if (!r.ok || !r.threadId) return;
          h.clearDraft("tour:teach");
          h.openSession(r.threadId);
        },
      );
      return true;
    }
    case "skipapprove":
      if (t.tour.teach && t.tour.teach.decision !== "rejected") tu.approved.add(t.tour.teach.at);
      h.render();
      return true;
    case "proof":
      void act(
        "proof",
        () => api.tourProof(),
        (r) => {
          if (r.ok && r.threadId) h.openSession(r.threadId);
        },
      );
      return true;
    case "opensession": {
      const id = current(t) === "brief" ? t.tour.briefThread : (t.tour.proofThread ?? t.tour.teach?.threadId);
      if (id) h.openSession(id);
      return true;
    }
    case "brief":
      void act(
        "brief",
        () => api.tourBrief(),
        (r) => {
          if (r.ok && r.threadId) h.openSession(r.threadId);
        },
      );
      return true;
    case "read": {
      const id = el.dataset.brief;
      if (id) h.openBrief(id);
      return true;
    }
    default:
      return true;
  }
}

/** Keys on a focused engine card pick it, like a click. */
export function tourKey(e: KeyboardEvent): boolean {
  const t = e.target;
  if (!(t instanceof HTMLElement) || !t.matches(".tr-ai[data-tour=pick]") || (e.key !== "Enter" && e.key !== " ")) return false;
  e.preventDefault();
  return tourClick(t);
}

/**
 * While step 4 waits for the rule's proposal, or step 5 for the first brief, the queue refreshes every few seconds
 * so it shows the moment it lands; and once the proposal is there, its inbox item is selected (once) so the decision
 * pane shows it, with the Sessions drawer put away so Approve is in sight.
 */
function poll(): void {
  const st = host?.state();
  const t = view();
  if (!host || !st || !t) return;
  const c = current(t);
  if (c === "proof") {
    const ph = proofPhase(st, t);
    // The proposal arrives as a push while the back office's change feed is live; only an older one is asked again.
    // The proposal arrives as a push while the back office's change feed is live, and the new session's answer when
    // its turn ends; only an older back office is asked again.
    if (ph.kind === "proposing" && !st.live) void host.api.refresh();
    if (ph.kind === "approve" && tu.selectedFor !== ph.proposal.id) {
      const item = inboxItemOf(st, ph.proposal.id);
      if (item) {
        tu.selectedFor = ph.proposal.id;
        host.closeSessions();
        host.select(item);
      }
    }
  }
  if (
    c === "brief" &&
    !st.live &&
    t.tour.briefThread &&
    !st.view.snapshot.digests.some((d) => d.createdAt >= sinceWithSlack(t.tour.briefAt ?? ""))
  )
    void host.api.refresh();
}
