// The one bridge between the window and the main process. The renderer gets
// exactly these calls through contextBridge and nothing else: no Node, no
// Electron, no network.
import type { Arrival } from "./arrival.ts";
import type { AskAsk, AskItem } from "./ask.ts";
import type { ContextView } from "./context.ts";
import type { DecideAsk, DecideOutcome, RunAnswerAsk, RunAnswerOutcome } from "./decide.ts";
import type { HandOff } from "./doit.ts";
import type { MergeAsk } from "./merge.ts";
import type { QueueView } from "./model.ts";
import type { Reply } from "./replies.ts";
import type { SessionView } from "./sessions.ts";
import type { UpdateView } from "./update.ts";
import type { About, Engine, StepId, StepState, Tour, EngineStatus, AppRow } from "./onboarding.ts";

/** The tour as the window draws it (main/tour.ts builds it). */
export interface TourView {
  tour: Tour;
  engines: EngineStatus[];
  engine?: Engine;
  t3Installed: boolean;
  project: string;
  projectShown: string;
  apps: AppRow[];
  checking: boolean;
  demo: boolean;
  person?: { intro: string; rule: string };
}

export interface TourOutcome {
  ok: boolean;
  message?: string;
  threadId?: string;
  project?: string;
  filed?: number;
  applied?: number;
}

export type ServiceName = "planner" | "backOffice";
export type ArrivalStyle = "card" | "receipt" | "number" | "off";

export interface ConnectionInfo {
  plannerApi: string;
  plannerPage: string;
  backOffice: string;
  planner: { signedIn: boolean; canWrite: boolean };
  backOfficeSignedIn: boolean;
  /** Signed in to the approval page in this app run, so Approve and Deny work here. Never saved to disk. */
  approvalSignedIn: boolean;
  /** This Mac holds its pass, so Approve, Deny and answers work without signing in. The pass itself never leaves main. */
  approvalPass: boolean;
  /** Read GitHub through the gh CLI (the owner's choice), and whether gh is installed. */
  github: boolean;
  ghInstalled: boolean;
}

export interface AppState {
  view: QueueView;
  pinned: boolean;
  launchAtLogin: boolean;
  hotkey: string;
  demo: boolean;
  outbox: number;
  refreshing: boolean;
  /** Whether the back office pushes changes (its change feed is connected): then nothing here needs to ask again. */
  live: boolean;
  connections: ConnectionInfo;
  /** Where replies go; empty when the owner hasn't chosen a folder. */
  repliesDir: string;
  /** Replies sent from this Mac: "<brief id>:<question key>" -> when. */
  sent: Record<string, string>;
  arrival: ArrivalStyle;
  /** How "Do it" hands a planner task to an agent. */
  doIt: HandOff;
  /** Where conversations started here run in T3 Code, and whether `t3` is installed. */
  agent: { project: string; provider: string; model: string; t3Installed: boolean; ready: boolean; companion: boolean };
  /** When the owner last caught up on this Mac (ISO), or null the first time. */
  lastSeenAt: string | null;
  /** The owner's midnight today, as an ISO time. */
  startOfDay: string;
  /** A newer agent-economy release, an update running, or what the last one said. */
  update: UpdateView;
  /** "Show me around", the first-open tour. */
  tour: TourView;
  /** A short line while the app starts something on its own, such as a missed brief ("Starting your morning brief…"). */
  notice?: string;
  /** Set when the window should open a given item or view. */
  focus?: { itemId?: string; calendar?: boolean; settings?: boolean; brief?: string; folder?: string; session?: string };
}

export interface LifeJourneyApi {
  getState(): Promise<AppState>;
  onState(cb: (state: AppState) => void): () => void;
  refresh(): Promise<void>;
  done(itemId: string): Promise<void>;
  later(itemId: string): Promise<void>;
  undo(itemId: string): Promise<void>;
  /** Opens a web or T3 Code thread link; when it can't, says why (the link is on the clipboard then). */
  open(url: string): Promise<{ ok: boolean; message?: string }>;
  /** Shows a file or folder a run or brief mentioned, in Finder. */
  reveal(path: string): Promise<void>;
  /** False when nothing could be saved because a source didn't load. */
  markSeen(): Promise<boolean>;
  setGithub(on: boolean): Promise<void>;
  setPinned(pinned: boolean): Promise<void>;
  setLaunchAtLogin(on: boolean): Promise<void>;
  saveConnections(c: { plannerApi: string; plannerPage: string; backOffice: string }): Promise<void>;
  signIn(service: ServiceName): Promise<{ ok: boolean; message?: string }>;
  signOut(service: ServiceName): Promise<void>;
  /** Leaves an answer in the replies folder, where the next brief picks it up. */
  /**
   * Answers a brief's question. With T3 Code as the agent app, it goes into a
   * conversation with Employee 0 about the brief; otherwise it is left in the
   * replies folder for the next brief.
   */
  reply(briefId: string, key: string, reply: Reply, attachments?: string[]): Promise<{ ok: boolean; message?: string; threadId?: string }>;
  /**
   * Saves an image the owner dropped or pasted into a message box, in the
   * app's own folder, after checking it is a PNG, JPEG, GIF or WebP. The id
   * goes with the message; main turns ids it made back into paths.
   */
  attach(bytes: Uint8Array): Promise<{ ok: true; id: string; path: string } | { ok: false; message: string }>;
  chooseRepliesDir(): Promise<void>;
  setArrival(style: ArrivalStyle): Promise<void>;
  /** The arrival card's own calls. */
  getArrival(): Promise<{ arrival: Arrival; style: ArrivalStyle } | null>;
  openBrief(digestId: string): Promise<void>;
  dismissArrival(): Promise<void>;
  /** The owner opened a brief in the window: a card put away with "Later" for it needn't come back. */
  briefRead(id: string): Promise<void>;
  /**
   * Merges a pull request at the commit shown, after a confirm dialog in main
   * that names it, the commit and the method. Main re-reads the pull request
   * and refuses with a reason unless it is open, unchanged, mergeable and green.
   */
  mergePull(ask: MergeAsk): Promise<{ ok: boolean; message: string; cancelled?: boolean }>;
  /** Copies the one-line request that starts an overdue routine in any agent session. */
  copyRoutinePrompt(agent: string, routine: string): Promise<void>;
  /**
   * Hands a planner task to an agent the way the owner chose (a new T3 Code
   * thread or the clipboard). Main writes the request from its own copy of the
   * item; the agent does the work and ticks it off. The app runs nothing.
   */
  doIt(itemId: string): Promise<{ ok: boolean; message: string; threadId?: string }>;
  /**
   * Approves or rejects one pending proposal through the approval page's own
   * session, signing in on the back office's login page first if needed.
   */
  decideProposal(ask: Omit<DecideAsk, "note"> & { note?: string }): Promise<DecideOutcome>;
  /** Sends the owner's answer to a run's question through the approval page's own session, as the page does. */
  answerRun(ask: RunAnswerAsk): Promise<RunAnswerOutcome>;
  /**
   * Removes an integration from the app and the briefs (hidden: true), or restores it, with the app's own token in one
   * call. It only hides it: it stays connected in the harness.
   */
  hideIntegration(app: string, hidden: boolean): Promise<{ ok: boolean; message: string }>;
  /** Ask on an item: always a new side session about it in the owner's agent app. */
  askItem(ask: AskAsk): Promise<{ ok: boolean; message: string; threadId?: string }>;
  /** A follow-up typed on an item: into its newest side session while that one is idle, else a new one. */
  replyItem(ask: AskAsk): Promise<{ ok: boolean; message: string; threadId?: string }>;
  /** The item's full context from the back office (get_item_context), read-only. */
  itemContext(item: AskItem): Promise<{ ok: true; context: ContextView } | { ok: false; message: string }>;
  /** Sends what the owner typed to the agent behind a proposal: its run's thread, or Employee 0. */
  messageProposal(id: string, text: string): Promise<{ ok: boolean; message: string; threadId?: string }>;
  /** Ends the approval-page session this app run holds. */
  approvalSignOut(): Promise<void>;
  /** Opens the owner page (the back office's own `/`) in its hardened window, on the approval page's session. */
  openOwnerPage(): Promise<{ ok: boolean; message?: string }>;
  /** Sessions this Mac started, ranked, with their latest messages. */
  sessions(): Promise<SessionView[]>;
  session(threadId: string): Promise<SessionView | undefined>;
  /** Sends what the owner typed into a session they started here. */
  sessionSend(threadId: string, text: string, attachments?: string[]): Promise<{ ok: boolean; message?: string }>;
  sessionSeen(threadId: string): Promise<void>;
  setAgent(a: { project: string; provider: string; model: string }): Promise<void>;
  setDoIt(how: HandOff): Promise<void>;
  /** The floating companion: the session it shows, and whether it's opened into the chat. */
  getCompanion(): Promise<{ session?: SessionView; expanded: boolean } | null>;
  onCompanion(cb: () => void): () => void;
  /** A session's turn ended (the agent finished, failed or asks): read it again. Main pushes this; nothing polls. */
  onSessions(cb: (threadId: string) => void): () => void;
  companionExpand(on: boolean): Promise<void>;
  /** Puts the companion away and opens the app on its session. */
  companionOpen(): Promise<void>;
  companionClose(): Promise<void>;
  setCompanion(on: boolean): Promise<void>;
  /**
   * Runs `npm run update -- --yes` in the owner's clone for the version shown,
   * after a confirm dialog in main. Main re-reads what's available and refuses
   * unless it is still that version and the clone and Node check out.
   */
  runUpdate(version: string): Promise<{ ok: boolean; message: string; cancelled?: boolean }>;
  /** Puts away the last update's message. */
  dismissUpdate(): Promise<void>;
  /** The tour (shared/onboarding.ts). Each call does only what its step says, and only when pressed. */
  tourEngines(): Promise<void>;
  /** Step 1 waits on an install: look for the commands again (cheap), and redraw if one appeared. */
  tourLookAgain(): Promise<void>;
  /** The welcome's answer: true for Show me around, false for I'll explore. */
  tourWelcome(show: boolean): Promise<void>;
  tourAway(): Promise<void>;
  tourResume(): Promise<void>;
  tourStep(step: StepId, state: StepState): Promise<void>;
  /** Runs Claude Code's or Codex's own sign-in, which opens the company's page in the browser. */
  tourSignIn(engine: Engine): Promise<TourOutcome>;
  tourFolder(): Promise<TourOutcome>;
  /** New conversations use this AI, in the project shown, which is added to T3 Code. */
  tourUseAi(engine: Engine): Promise<TourOutcome>;
  tourConnect(app: string): Promise<TourOutcome>;
  tourCheckApps(): Promise<TourOutcome>;
  /** Files the answers as memory proposals, which wait for the owner's approval as usual. */
  tourAbout(answers: About): Promise<TourOutcome>;
  /** Teaches one rule to Employee 0 in a new session, which proposes it. */
  tourTeach(rule: string): Promise<TourOutcome>;
  /** A brand-new session that greets the owner from memory. */
  tourProof(): Promise<TourOutcome>;
  /** Employee 0 runs the first morning brief now and proposes it daily. */
  tourBrief(): Promise<TourOutcome>;
  tourReplay(): Promise<void>;
  quickAdd(title: string, today: boolean): Promise<{ ok: boolean; queued: boolean; message?: string }>;
  closeQuickAdd(): Promise<void>;
}
