// Life Journey's main process: the menu-bar icon with the "now" count, the
// main window, the pin-to-float mode, the quick-add hotkey, launch at login,
// sign-in and the refresh loop. Windows are sandboxed, isolated and load only
// the app's own files; links open in the default browser.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  screen,
  session,
  Tray,
  type IpcMainInvokeEvent,
  type KeyboardEvent as TrayClick,
  type Session as ElectronSession,
  type MenuItemConstructorOptions,
  type Rectangle,
} from "electron";
import { z } from "zod";
import {
  AGENT_TEST_FLAG,
  agentTestCandidates,
  agentTestRefusals,
  HANDOFF_LOG,
  MOCK_KEYCHAIN_FLAG,
  isLocalAddress,
  localOnlyFetch,
  REFUSED_EXIT,
  strictlyInside,
  syntheticCommand,
} from "../shared/agent-test.ts";
import { arrivalCopy, shouldArrive, snoozeDue, snoozeFor, type Arrival } from "../shared/arrival.ts";
import { linkPulls } from "../shared/briefs.ts";
import type { MergeAsk } from "../shared/merge.ts";
import { doItPrompt, doItTask, HAND_OFFS, handedMessage, t3PromptLink } from "../shared/doit.ts";
import { catchUpView, emptyCatchUp, openableLink } from "../shared/catchup.ts";
import { dayOf, startOfDayIso } from "../shared/dates.ts";
import { demoBackOffice, demoCatchUp, demoDigests, demoIntegrations, demoPlanner, demoSessions, demoUpdate } from "../shared/demo.ts";
import {
  availableRelease,
  confirmUpdateText,
  kitCheckDue,
  parseUpdatesFile,
  trayUpdateLabel,
  unseenResult,
  updateFailureReport,
  updateView,
  type LastUpdate,
  type UpdateView,
} from "../shared/update.ts";
import { readLastUpdate, readUpdates, startKitCheck, startUpdate, updateTarget } from "./update.ts";
import { digestsFrom, readingMinutes, type Digest, type PublishedBrief } from "../shared/digest.ts";
import type { AppState, ArrivalStyle, ServiceName } from "../shared/ipc.ts";
import type { QueueView, Snapshot } from "../shared/model.ts";
import { buildView, pruneLocal } from "../shared/rank.ts";
import { ReplySchema, type Reply } from "../shared/replies.ts";
import { answerMessage, conversationLink, openingMessage } from "../shared/conversation.ts";
import { openFailedMessage, openLink, type OpenResult } from "../shared/open.ts";
import type { OwnerPageLink } from "../shared/owner-page.ts";
import {
  companionPick,
  oneBriefSession,
  rankSessions,
  briefThreads,
  stateOf,
  type ThreadShow,
  sessionTitle,
  shownSessions,
  THREAD_ID_PATTERN,
  threadGone,
  threadIdOf,
  viewOf,
  withSession,
  type Session,
  type SessionView,
} from "../shared/sessions.ts";
import { handleMedia, registerMediaScheme } from "./media.ts";
import {
  findT3,
  releaseHeldTurns,
  sendHeld,
  showThread,
  startHeld,
  startThread,
  t3Holder,
  T3Error,
  T3Unreachable,
  t3Runner,
  type T3Runner,
  type T3Target,
  type TurnEnd,
} from "./t3.ts";
import { ADAPTER_SITES } from "../shared/icons.ts";
import { IconStore } from "./icons.ts";
import { hiddenIntegrations, mapBackOffice, mapIntegrations, mapPlanner, routineStartPrompt } from "../shared/sources.ts";
import {
  runThreadUrl,
  itemContext,
  addPlannerItem,
  buildSnapshot,
  canWriteBackOffice,
  canWritePlanner,
  completePlannerItem,
  filesFor,
  finishSnapshot,
  HttpError,
  insideHome,
  proposeMemory,
  setIntegrationHidden,
  reportFeedback,
  emptySourceCache,
} from "./api.ts";
import { ChangeFeedClient, realFeedDeps } from "./changes.ts";
import {
  DUE_PLAN,
  tickAction,
  FULL_PLAN,
  OUTSIDE_PLAN,
  TOPICS,
  isFullPlan,
  mergePlans,
  planFor,
  type ChangeTopic,
  type RefreshPlan,
} from "../shared/changes.ts";
import { findGh, ghRunner, mergePull, type MergeOutcome } from "./github.ts";
import { loggedHands, osHands, type Hands } from "./handoff.ts";
import { adoptFolder, migrateFrom, PREVIOUS_NAMES, RENAMED_FROM, type Adopted } from "./migrate.ts";
import { signIn } from "./oauth.ts";
import {
  answerThroughApprovalPage,
  approvalSignedIn,
  decideThroughApprovalPage,
  openOwnerPage,
  ownerPageOpen,
  signInToApprovalPage,
  signOutOfApprovalPage,
} from "./approval.ts";
import { answerWithPass, decideWithPass, keepPassFromSession } from "./pass.ts";
import {
  DecideInput,
  proposalMessage,
  proposalOpening,
  RunAnswerInput,
  SAVED,
  ANSWER_SENT,
  type DecideOutcome,
  type ProposalRef,
  type RunAnswerOutcome,
} from "../shared/decide.ts";
import { askOpening, askTitle, AskInput, AskItemSchema, findAskable, isBusy, replyRoute, type AskItem } from "../shared/ask.ts";
import { contextView, type ContextView } from "../shared/context.ts";
import { demoContext } from "../shared/demo.ts";
import type { Proposal } from "../shared/briefs.ts";
import { plainWords } from "../shared/markdown.ts";
import { ReplyError, writeReply } from "./replies.ts";
import {
  AttachmentError,
  attachmentPaths,
  attachmentsFolder,
  formerAttachmentsFolder,
  copyAttachments,
  pruneAttachments,
  pruneFormerAttachments,
  saveAttachment,
} from "./attachments.ts";
import { ATTACHMENT_ID, MAX_IMAGES, withAttachments } from "../shared/attachments.ts";
import { checkArrival } from "./arrival-check.ts";
import { createTour } from "./tour.ts";
import { addT3Project, engineCandidates, engineStatus, findEngine, runCommand, startLogin } from "./onboarding.ts";
import { freshTour, holdMissedBrief, tourFinished, type Engine, type WindowNow } from "../shared/onboarding.ts";
import { takeScreenshots } from "./screenshots.ts";
import { fullTrayMenu, trayEntries, type TrayEntry, type TrayItem } from "../shared/tray.ts";
import { dataDir, local, outbox, seen, sent, sessions, settings, tokens, triage, wakeBriefLog, type Service } from "./store.ts";
import { logTriage, triageDue, triageOpening } from "../shared/triage.ts";
import { logWakeBrief, startingLine, WAKE_TRIES_PER_DAY, wakeBriefOpening, wakeBriefsDue } from "../shared/wake-brief.ts";

const argv = process.argv.slice(1);
const DEMO = argv.includes("--demo");
// Screenshots only ever show the synthetic demo, never the owner's real queue.
const SCREENSHOTS = argv.includes("--screenshots") && DEMO;
// The arrival card's click test runs only on the synthetic demo too.
const CHECK_ARRIVAL = argv.includes("--check-arrival") && DEMO;
/**
 * Demo mode as a fresh install, for recording the tour: Sam, building Ledgerline, with an empty queue until the
 * first brief. `--demo --onboarding` starts there; "Show onboarding again" in the demo goes there too.
 */
let demoFresh = DEMO && argv.includes("--onboarding");
const outArg = argv.find((a) => a.startsWith("--out="));
const SHOTS_DIR = outArg ? outArg.slice("--out=".length) : join(process.cwd(), "screenshots");
const RENDERER = join(__dirname, "renderer");

app.setName("Life Journey");
// Chromium never touches the Keychain: the app keeps nothing there (see
// store.ts), and without this it would still create a key for its own use,
// which macOS guards with a login-password prompt after every update.
app.commandLine.appendSwitch("use-mock-keychain");
if (DEMO) app.setPath("userData", join(app.getPath("temp"), `life-journey-demo-${process.pid}`));
// Development only: run a copy against its own folder, never the installed app's.
const dataArg = argv.find((x) => x.startsWith("--data-dir="));
if (dataArg && !app.isPackaged) app.setPath("userData", dataArg.slice("--data-dir=".length));
// The app was "Life Alert": its folder (sign-ins, settings, sessions, everything) is adopted
// before anything writes to the new one, so nobody is signed out. Only for the real folder,
// never a demo, agent-test or --data-dir copy.
function adoptEarlierFolder(): Adopted {
  if (DEMO || argv.includes(AGENT_TEST_FLAG)) return { kind: "none" };
  if (app.getPath("userData") !== join(app.getPath("appData"), app.getName())) return { kind: "none" };
  try {
    return adoptFolder(join(app.getPath("appData"), RENAMED_FROM), app.getPath("userData"));
  } catch (error) {
    return { kind: "skipped", reason: error instanceof Error ? error.message : String(error) };
  }
}
const ADOPTED = adoptEarlierFolder();
if (ADOPTED.kind === "skipped") writeSync(2, `Life Journey: kept the ${RENAMED_FROM} folder where it is: ${ADOPTED.reason}\n`);
// Development only: briefs from a JSON file (an array of {title, body, createdAt, job?, items?}), shown as if published.
// For checking how a brief from before the routines published them renders; ignored when packaged.
const briefArg = argv.find((x) => x.startsWith("--briefs-file="));
const BRIEFS_FILE = briefArg && !app.isPackaged ? briefArg.slice("--briefs-file=".length) : undefined;
const arrivalArg = argv.find((x) => x.startsWith("--arrival="));
/** Development only: --arrival=card|receipt|number shows that card for the newest brief on launch. */
const ARRIVAL_FORCED =
  arrivalArg && !app.isPackaged ? z.enum(["card", "receipt", "number"]).safeParse(arrivalArg.slice("--arrival=".length)) : undefined;
/** Development only: --t3-bin=<path> runs another `t3` (a synthetic one for the chat check); ignored when packaged. */
const t3Arg = argv.find((x) => x.startsWith("--t3-bin="));
const T3_BIN_FORCED = t3Arg && !app.isPackaged ? t3Arg.slice("--t3-bin=".length) : undefined;
/**
 * Development only: --agent-test runs a copy an agent can drive without
 * touching the owner's screen, browser, T3 Code, Finder or real sign-ins
 * (shared/agent-test.ts, driven by scripts/agent-test.ts). It refuses to
 * start unless the data folder and HOME are throwaway folders in the system
 * temp folder, the back office, if any, is on this machine, and
 * --use-mock-keychain is on its command line (so nothing asks the Keychain).
 */
const AGENT_TEST = argv.includes(AGENT_TEST_FLAG);
if (AGENT_TEST) {
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return undefined;
    }
  };
  const tempRoot = real(tmpdir()) ?? tmpdir();
  const chosen = dataArg ? real(dataArg.slice("--data-dir=".length)) : undefined;
  // Settings are read only from a folder that passed, never the installed app's.
  const saved = chosen && strictlyInside(chosen, tempRoot) ? settings.get() : { backOffice: "", plannerApi: "" };
  const refusals = agentTestRefusals({
    packaged: app.isPackaged,
    mockKeychain: process.argv.includes(MOCK_KEYCHAIN_FLAG),
    demo: DEMO,
    t3Bin: T3_BIN_FORCED ? real(T3_BIN_FORCED) : undefined,
    fakeT3Dir: real(join(app.getAppPath(), "test", "e2e")) ?? join(app.getAppPath(), "test", "e2e"),
    dataDir: chosen,
    tempRoot,
    home: real(homedir()) ?? homedir(),
    backOffice: saved.backOffice,
    plannerApi: saved.plannerApi,
  });
  if (refusals.length) {
    writeSync(2, `Life Journey agent test mode refused to start:\n${refusals.map((r) => `- ${r}\n`).join("")}`);
    process.exit(REFUSED_EXIT);
  }
  // Nothing reaches the screen: windows load, draw and can be captured, but never show or take focus.
  const stay = () => undefined;
  BrowserWindow.prototype.show = stay;
  BrowserWindow.prototype.showInactive = stay;
  BrowserWindow.prototype.focus = stay;
  BrowserWindow.prototype.moveTop = stay;
  // Leaving "all workspaces" turns the process back into a foreground app with a Dock icon, from native code; never here.
  const onAllWorkspaces = BrowserWindow.prototype.setVisibleOnAllWorkspaces;
  BrowserWindow.prototype.setVisibleOnAllWorkspaces = function (this: BrowserWindow, visible, options) {
    onAllWorkspaces.call(this, visible, { ...options, skipTransformProcessType: true });
  };
  if (app.dock) {
    app.dock.show = async () => undefined;
    app.dock.hide();
  }
  app.on("browser-window-created", (_e, win) => win.webContents.setBackgroundThrottling(false));
  // No request leaves this machine, from main or from any window's session.
  globalThis.fetch = localOnlyFetch(globalThis.fetch, (url) => testHands?.note({ kind: "blocked", url }));
  app.on("session-created", (s) => keepOnThisMachine(s));
}
/** Links, sign-in, Finder, the clipboard and dialogs: the OS normally, the hand-off log in agent test mode. */
const testHands = AGENT_TEST ? loggedHands(join(dataDir(), HANDOFF_LOG)) : undefined;
const hands: Hands = testHands ?? osHands;
function keepOnThisMachine(s: ElectronSession): void {
  s.webRequest.onBeforeRequest((details, cb) => {
    const web = /^(?:https?|wss?):/i.test(details.url);
    if (web && !isLocalAddress(details.url)) {
      testHands?.note({ kind: "blocked", url: details.url });
      cb({ cancel: true });
    } else cb({});
  });
}
let shotStyle: ArrivalStyle | undefined;
const arrivalStyle = (): ArrivalStyle => shotStyle ?? (ARRIVAL_FORCED?.success ? ARRIVAL_FORCED.data : settings.get().arrival);
// Local data from the app's earlier name comes along once; sign-ins don't.
if (!DEMO && !AGENT_TEST) {
  migrateFrom(
    PREVIOUS_NAMES.map((n) => join(app.getPath("appData"), n)),
    dataDir(),
  );
  tokens.forgetLegacy();
}
const FIRST_INSTANCE = app.requestSingleInstanceLock();
if (!FIRST_INSTANCE) app.exit(0);

let tray: Tray | null = null;
let main: BrowserWindow | null = null;
let quick: BrowserWindow | null = null;
let arrivalWin: BrowserWindow | null = null;
let companionWin: BrowserWindow | null = null;
let arrival: Arrival | null = null;
/** When every connected source last answered: "seen" never moves past what the window could actually show. */
let lastGoodAt: string | null = null;
let snapshot: Snapshot | null = null;
let view: QueueView | null = null;
let pinned = false;
let unpinnedBounds: Rectangle | null = null;
let refreshing = false;
/** Only for a back office without the change feed (an older copy): the old timer, until it is updated. */
let refreshTimer: NodeJS.Timeout | null = null;
/** Reloads at the next local midnight, so "today" turns over with nothing else happening. */
let midnightTimer: NodeJS.Timeout | null = null;
/** What a refresh asked for while another ran: run once it ends. */
let queuedPlan: RefreshPlan | null = null;
/** Pushes arriving close together, gathered into one refresh. */
let pushedPlan: RefreshPlan | null = null;
let pushTimer: NodeJS.Timeout | null = null;
/** The last answer of every source: a refresh reloads only what its plan names. */
const sourceCache = emptySourceCache();
let outsideAt = 0;
let pendingFocus: AppState["focus"];
let shownAt = 0;

// ------------------------------------------------------------------ data

const today = () => dayOf(new Date());

function emptySnapshot(): Snapshot {
  return {
    day: today(),
    asOf: new Date().toISOString(),
    items: [],
    events: [],
    tallies: { jobsDone: 0, toRead: 0, fyi: [] },
    status: { backOffice: { state: "unavailable", message: "Not set up" }, queueBrief: { state: "unavailable" }, connectors: {} },
    sources: ["agents"],
    catchUp: emptyCatchUp(),
    digests: [],
  };
}

/** The demo's removed integrations, so Remove and Restore work without a back office. */
const demoHidden = new Set(["slack"]);

/** Sam's fresh install, as far as the tour has gone (shared/onboarding.ts). Synthetic, like every demo. */
function demoFreshSnapshot(now: Date): Snapshot {
  const day = dayOf(now);
  const office = mapBackOffice(tour.demo.backOffice(now), day, now, "https://backoffice.example/");
  const integrations = tour.demo.integrations();
  const briefs = tour.demo.backOffice(now).briefs.filter((b) => b.kind !== "queue");
  return finishSnapshot({
    day,
    asOf: now.toISOString(),
    items: office.items,
    events: office.events,
    tallies: office.tallies,
    status: {
      backOffice: { state: "ok" },
      queueBrief: { state: office.queueBriefFound ? "ok" : "unavailable" },
      connectors: {},
      integrations: mapIntegrations(integrations),
      hiddenIntegrations: [],
    },
    sources: ["agents", ...integrations.map((i) => i.app)],
    approvalPageUrl: "https://backoffice.example/",
    catchUp: emptyCatchUp(),
    digests: digestsFrom(
      briefs.map((b) => ({ id: b.id, runId: b.runId, title: b.title, body: b.body, items: [], createdAt: b.createdAt })),
      new Map(briefs.map((b) => [b.runId, { job: "morning-brief" }])),
    ),
  });
}

function demoSnapshot(now: Date): Snapshot {
  if (demoFresh) return demoFreshSnapshot(now);
  const day = dayOf(now);
  const planner = mapPlanner(demoPlanner(day, now), day, "https://planner.example/");
  const office = mapBackOffice(demoBackOffice(day, now), day, now, "https://backoffice.example/");
  return finishSnapshot({
    day,
    asOf: now.toISOString(),
    items: linkPulls([...planner.items, ...office.items], demoCatchUp(now).pulls, demoCatchUp(now).deployTargets ?? {}, now),
    events: [...planner.events, ...office.events],
    tallies: office.tallies,
    status: {
      backOffice: { state: "ok" },
      queueBrief: { state: "ok" },
      connectors: { planner: { state: "ok" } },
      integrations: mapIntegrations(demoIntegrations(demoHidden)),
      hiddenIntegrations: hiddenIntegrations(demoIntegrations(demoHidden)),
    },
    sources: ["agents", "planner", ...demoIntegrations(demoHidden).flatMap((i) => (i.status === "ok" && !i.hidden ? [i.app] : []))],
    approvalPageUrl: "https://backoffice.example/",
    plannerUrl: "https://planner.example/",
    catchUp: demoCatchUp(now),
    digests: demoDigests(now),
  });
}

/** Development only: briefs from --briefs-file, added to what the back office returned. */
function devDigests(): Digest[] {
  if (!BRIEFS_FILE) return [];
  try {
    const raw: unknown = JSON.parse(readFileSync(BRIEFS_FILE, "utf8"));
    const list = z
      .array(
        z.object({
          title: z.string(),
          body: z.string(),
          createdAt: z.string(),
          job: z.string().default(""),
          threadUrl: z.string().optional(),
          items: z.array(z.unknown()).default([]),
        }),
      )
      .parse(raw);
    const briefs: PublishedBrief[] = list.map((b, i) => ({ id: `dev-${i}`, runId: `dev-run-${i}`, ...b }));
    const runs = new Map(list.map((b, i) => [`dev-run-${i}`, { job: b.job, ...(b.threadUrl ? { threadUrl: b.threadUrl } : {}) }]));
    return digestsFrom(briefs, runs).map((d) => ({ ...d, files: filesFor(d.paths) }));
  } catch (e) {
    console.warn("--briefs-file:", e instanceof Error ? e.message : e);
    return [];
  }
}

/** Integration icons, found and cached in this app's folder (src/main/icons.ts). */
let iconStore: IconStore | undefined;
const icons = () => (iconStore ??= new IconStore(join(app.getPath("userData"), "integration-icons.json")));

/** Puts the icons found so far on the snapshot's integrations, and looks for missing or old ones in the background. */
function withIcons(snap: Snapshot): void {
  if (DEMO || AGENT_TEST) return;
  const live = snap.status.integrations ?? {};
  const hidden = snap.status.hiddenIntegrations ?? [];
  for (const [id, i] of Object.entries(live)) {
    const found = icons().get(id);
    if (found) i.icon = found.icon;
  }
  for (const h of hidden) {
    const found = icons().get(h.id);
    if (found) h.icon = found.icon;
  }
  const wanted = [
    ...Object.entries(live).map(([id, i]) => ({ app: id, name: i.name, kind: i.kind })),
    ...hidden.map((h) => ({ app: h.id, name: h.name, kind: ADAPTER_SITES[h.id] ? ("custom" as const) : ("mcp" as const) })),
  ];
  void icons()
    .resolve(wanted)
    .then((changed) => {
      if (changed) recompute();
    })
    .catch(() => {
      // No icons this time: the built-in mark or a letter shows.
    });
}

function recompute(): void {
  const now = new Date();
  const snap = snapshot ?? emptySnapshot();
  withIcons(snap);
  view = buildView(snap, local.get(), now);
  updateTray();
  broadcast();
}

/**
 * Reloads what `plan` names (everything by default) and redraws. A refresh asked for while one runs waits for it, then
 * runs with what both asked for, so a push is never dropped.
 */
async function refresh(plan: RefreshPlan = FULL_PLAN): Promise<void> {
  if (refreshing) {
    queuedPlan = mergePlans(queuedPlan, plan);
    return;
  }
  refreshing = true;
  broadcast();
  try {
    const now = new Date();
    if (DEMO) {
      snapshot = demoSnapshot(now);
    } else {
      await flushOutbox();
      const s = settings.get();
      // A full refresh follows whoever is signed in now (a new sign-in or address starts the feed over).
      if (isFullPlan(plan)) feed.follow(tokens.get("backOffice"));
      // The back office's last answers count only while its feed is live and would have said they changed; otherwise
      // (connecting, refused, an older copy) every refresh reads it in full, as before the feed.
      const read: RefreshPlan = feed.state === "live" ? plan : { ...plan, backOffice: FULL_PLAN.backOffice };
      // Read while the feed wasn't live: a write during this read may never be pushed, so read in full again once it is.
      if (feed.state !== "live" && read.backOffice.size) readUnheard = true;
      const ghBin = s.github ? findGitHub() : undefined;
      snapshot = await buildSnapshot(
        {
          backOffice: tokens.get("backOffice"),
          backOfficeOrigin: s.backOffice,
          planner: tokens.get("planner"),
          plannerApi: s.plannerApi,
          plannerPage: s.plannerPage,
          gh: ghBin ? ghRunner(ghBin) : undefined,
          githubOff: !s.github,
          catchUpSince: catchUpSince(now),
        },
        dayOf(now),
        now,
        read,
        sourceCache,
      );
      // Read again in half an hour only once this read answered; a failed one is retried by schedule() instead.
      if (read.backOffice.has("due") && snapshot.status.backOffice.state === "ok") dueReadAt = now.getTime();
      const extra = devDigests();
      if (extra.length) snapshot.digests = [...extra, ...snapshot.digests].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      // Only a source that is connected and failed holds "seen" back; one that is
      // signed out or not set up has nothing to show either way.
      const answered = (state: string) => state !== "error";
      const allOk =
        snapshot.status.backOffice.state === "ok" &&
        Object.values(snapshot.status.connectors).every((c) => answered(c.state)) &&
        (!s.github || answered(snapshot.catchUp.github.state));
      // "Seen" can move only as far as the oldest answer shown was read (the planner and GitHub between their reads).
      if (allOk) lastGoodAt = snapshot.readAsOf ?? snapshot.asOf;
      // Forget marks for items that are gone, but only when both sources answered.
      if (snapshot.status.backOffice.state === "ok" && Object.values(snapshot.status.connectors).every((c) => c.state === "ok"))
        local.set(pruneLocal(local.get(), new Set(snapshot.items.map((i) => i.id)), snapshot.day, now));
    }
    maybeArrive(now);
    maybeCheckForUpdates(now);
    if (!DEMO) void maybeTriage(now);
    // Only from a read that started after the last wake or drop (a refresh begun before the Mac slept can't count).
    if (!DEMO && now.getTime() > staleSince) void maybeWakeBrief(now);
  } finally {
    refreshing = false;
    recompute();
    schedule();
    const next = queuedPlan;
    queuedPlan = null;
    if (next) void refresh(next);
  }
}

/** A back-office read ran while the feed wasn't live, so writes during it may not have been pushed. */
let readUnheard = false;

/** A push from the change feed: the moved topics' reads, gathered for a second so a burst of writes is one refresh. */
function pushed(topics: ChangeTopic[], reconnected: boolean): void {
  // Back after a drop (sleep, network): also the sources that can't push, which may have moved meanwhile.
  const plan = mergePlans(planFor(topics), reconnected ? OUTSIDE_PLAN : null);
  if (!plan) return;
  pushedPlan = mergePlans(pushedPlan, plan);
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    const next = pushedPlan;
    pushedPlan = null;
    if (next) void refresh(next);
  }, 1000);
}

/** The planner and GitHub, which can't push: on focus, at most every two minutes. */
function refreshOutside(): void {
  if (DEMO || Date.now() - outsideAt < 120_000) return;
  outsideAt = Date.now();
  void refresh(OUTSIDE_PLAN);
}

/** When the routines that came due were last read: time alone moves them, so the feed never pushes it. */
let dueReadAt = 0;
/** The last wake, unlock or drop of the feed: a snapshot from before it can't say what happened since. */
let staleSince = 0;
/** The tick already reconnected the feed for this refusal. */
let reconnectedSignedOut = false;
/**
 * Every minute, with no request: what comes due as time passes, against the last snapshot. A put-away arrival card
 * coming back, a missed brief's retry, error triage, the kit's daily update check, and the clock in the menu bar. The
 * refreshes used to do this on their timer; with the feed live there is none. Every half hour it also reads which
 * routines came due (one small read).
 */
function tick(): void {
  if (refreshing) return;
  const now = new Date();
  if (snapshot?.status.backOffice.state === "ok") reconnectedSignedOut = false;
  const action = DEMO ? "none" : tickAction(now.getTime(), dueReadAt, feed.state === "live", snapshot?.status.backOffice.state);
  if (action === "due") {
    void refresh(DUE_PLAN);
    return;
  }
  // Refused while the socket stays open: reconnect once (the feed then learns it's signed out), not every minute.
  if (action === "reconnect" && !reconnectedSignedOut) {
    reconnectedSignedOut = true;
    feed.recheck(tokens.get("backOffice"));
  }
  maybeArrive(now);
  maybeCheckForUpdates(now);
  if (!DEMO) void maybeTriage(now);
  // A missed brief starts only from a snapshot read since the last wake or drop: one from before the Mac slept can't
  // show a brief that ran meanwhile (the refresh after waking runs this itself).
  if (!DEMO && snapshot && Date.parse(snapshot.asOf) > staleSince) void maybeWakeBrief(now);
  recompute();
}

/** The back office's change feed: pushes reload what moved; its state shows in the window. */
const feed = new ChangeFeedClient(
  {
    changed: pushed,
    state: (state) => {
      if (state !== "live") staleSince = Date.now();
      schedule();
      broadcast();
      // Refused: one full read, so the window says to sign in again instead of showing old answers as fine.
      if (state === "signed-out" && tokens.get("backOffice")) void refresh();
      // Live after reading without it (the first versions came late, or a reconnect): once more in full, so a write made
      // while nothing was listening isn't missed.
      if (state === "live" && readUnheard) {
        readUnheard = false;
        pushed([...TOPICS], false);
      }
    },
  },
  // In agent test mode the socket, like every request, stays on this machine.
  AGENT_TEST
    ? {
        ...realFeedDeps,
        connect: (url, token, on) => {
          if (!isLocalAddress(url)) {
            testHands?.note({ kind: "blocked", url });
            throw new Error("Agent test mode: only this machine.");
          }
          return realFeedDeps.connect(url, token, on);
        },
      }
    : realFeedDeps,
);

/**
 * "Seen" moves forward only to the last time every connected source answered,
 * never to "now": closing the window while offline, or mid-refresh, must not
 * skip what the window couldn't show.
 */
function markSeenUpTo(): boolean {
  if (DEMO) return true;
  // No guard on a refresh in flight: lastGoodAt only changes in the same
  // synchronous step that swaps in the snapshot the window shows.
  if (!lastGoodAt) return false;
  const prev = seen.get();
  if (!prev || lastGoodAt > prev) seen.set(lastGoodAt);
  return true;
}

// -------------------------------------------------------------- arrival

/** The newest brief, if it hasn't announced itself yet: the card slides out of the menu bar. */
function maybeArrive(now: Date): void {
  if (arrivalStyle() === "off" || !snapshot) return;
  if (arrivalWin && !arrivalWin.isDestroyed()) return;
  const newest = snapshot.digests[0];
  const forced = !!ARRIVAL_FORCED?.success && !arrival;
  if (forced && newest) {
    arrival = arrivalFor(newest, now);
    return showArrival(false);
  }
  if (DEMO || !newest) return;
  if (shouldArrive(newest, seen.arrival(), now)) {
    seen.setArrival(newest.id);
    seen.setSnooze(null);
    arrival = arrivalFor(newest, now);
    return showArrival(false);
  }
  // Put away with "Later": back once when its time is up, if the brief is still unread.
  if (snoozeDue(newest, seen.snooze(), now)) {
    seen.setSnooze(null);
    arrival = arrivalFor(newest, now);
    showArrival(true);
  }
}

function arrivalFor(d: Digest, now: Date): Arrival {
  const snap = snapshot ?? emptySnapshot();
  const last = seen.get() ?? new Date(now.getTime() - 12 * 3_600_000).toISOString();
  const v = catchUpView(snap.catchUp, last);
  return arrivalCopy(
    d,
    {
      questions: v.decisions.length,
      approvals: snap.catchUp.inboxPending,
      readyPulls: v.pulls.filter((p) => p.ready).length,
      finished: v.runs.filter((r) => r.event === "finished").length,
    },
    readingMinutes(d),
  );
}

/** GitHub is read back to the earlier of the last look and 36 hours ago (enough for "Today"), at most two weeks. */
function catchUpSince(now: Date): string {
  const floor = new Date(now.getTime() - 14 * 86_400_000).toISOString();
  const day = new Date(now.getTime() - 36 * 3_600_000).toISOString();
  const last = seen.get();
  const earliest = last && last < day ? last : day;
  return earliest < floor ? floor : earliest;
}

/**
 * No timer while the back office pushes. One at the next local midnight, so "today" turns over. And whenever the feed
 * isn't live (a back office too old for it, a network that blocks sockets, a refused sign-in, or still connecting), the
 * old one (every minute on screen, every five otherwise), until it is.
 */
function schedule(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
  if (!midnightTimer && !DEMO) {
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
    midnightTimer = setTimeout(() => {
      midnightTimer = null;
      void refresh();
    }, midnight.getTime() - now.getTime());
  }
  // Live and the back office answered: nothing to read on a timer. A read that failed is tried again on the old timer,
  // live or not, since no push may come to retry it.
  if (DEMO || (feed.state === "live" && snapshot?.status.backOffice.state !== "error")) return;
  const visible = !!main?.isVisible() && !main.isMinimized();
  refreshTimer = setTimeout(() => void refresh(), visible ? 60_000 : 5 * 60_000);
}

// --------------------------------------------------------------- update
//
// "Update available": the kit's daily check writes ~/.agent-economy/updates.json
// and `npm run update` writes last-update.json; the app only reads them, and
// never asks GitHub itself. Update runs `npm run update -- --yes` in the
// owner's clone only after they confirm in main's own dialog; it is never
// started on a timer or by anything else.

/** The version an update started here is moving to, while it runs. */
let updateRunning: string | undefined;
/** What the last update said, shown until put away. */
let updateResult: LastUpdate | undefined;
/** When this app run last started the kit's check, so it never starts more than once a day. */
let kitCheckStartedAt = 0;
const updateLog = () => join(dataDir(), "update.log");

function updatesNow() {
  return DEMO ? parseUpdatesFile(demoUpdate(app.getVersion(), new Date(), demoFresh)) : readUpdates();
}

function currentUpdate(): UpdateView {
  const s = settings.get();
  return updateView({
    updates: updatesNow(),
    appVersion: app.getVersion(),
    // Agent test mode never updates anything: there is no clone to update and no process to start.
    runnable: DEMO || (!AGENT_TEST && !!updateTarget(s)),
    running: updateRunning,
    result: updateResult,
    log: DEMO ? undefined : updateLog(),
  });
}

/**
 * Starts the kit's own check (detached) when the kit's file says it is due (a day old, or a failed check's
 * retry time has come), this app hasn't started one in the last hour, and this Mac knows a Node.
 */
function maybeCheckForUpdates(now: Date): void {
  if (DEMO || AGENT_TEST || process.env.AGENT_ECONOMY_NO_UPDATE_CHECK === "1") return;
  const node = settings.get().node;
  if (!node || !kitCheckDue(readUpdates(), now.getTime(), kitCheckStartedAt)) return;
  if (startKitCheck(node)) kitCheckStartedAt = now.getTime();
}

/** On launch: an update that finished since the window last showed one says how it went, once. */
function showLastUpdateOnce(): void {
  if (DEMO) return;
  const last = readLastUpdate();
  if (!last) return;
  // Reported on every launch until it goes (updateReportedAt dedupes), whether or not the window already showed it: a
  // launch with no back office sign-in yet must not lose the report.
  reportUpdateFailure(last);
  if (!unseenResult(last, seen.updateShown())) return;
  updateResult = last;
  seen.setUpdateShown(last.finishedAt);
}

/**
 * An update that stopped on a fault is reported to agent-economy's maintainer once (the back office scrubs it, and
 * sends nothing where the owner turned reports off). Tried on every launch until the app has a back office token to
 * send it with; marked as reported just before the one send, so a failure is never reported twice, and a send that
 * fails then isn't repeated. Never in demo or agent test mode.
 */
function reportUpdateFailure(last: LastUpdate): void {
  if (DEMO || AGENT_TEST) return;
  const report = updateFailureReport(last, seen.updateReported());
  const grant = tokens.get("backOffice");
  if (!report || !grant || !canWriteBackOffice(grant)) return;
  seen.setUpdateReported(last.finishedAt);
  void reportFeedback(grant, report);
}

/**
 * The owner pressed Update. Main re-reads what's available and checks the
 * clone and Node again, asks in its own dialog (Cancel is the default), and
 * only then starts `npm run update -- --yes`, detached, with its output in a
 * log in the app's folder. The rebuild at its end quits and reopens the app.
 */
async function runUpdate(version: string): Promise<{ ok: boolean; message: string; cancelled?: boolean }> {
  if (updateRunning) return { ok: false, message: `An update to ${updateRunning} is already running.` };
  const latest = availableRelease(updatesNow(), app.getVersion());
  if (!latest || latest.version !== version)
    return { ok: false, message: "That release isn't the one available any more. Look again after the next refresh." };
  const target = DEMO || AGENT_TEST ? undefined : updateTarget(settings.get());
  if (!DEMO && !target) return { ok: false, message: "Run `npm run update` in your agent-economy clone." };
  const { message, detail } = confirmUpdateText(version, app.getVersion());
  const opts = { type: "question" as const, buttons: ["Cancel", "Update"], defaultId: 0, cancelId: 0, message, detail };
  const parent = main && !main.isDestroyed() ? main : undefined;
  if (!SCREENSHOTS) {
    if ((await hands.ask(parent, opts)) !== 1) return { ok: false, cancelled: true, message: "Not updated. Nothing was changed." };
  }
  updateResult = undefined;
  updateRunning = version;
  if (DEMO) {
    // The demo shows the running row and a result without running anything.
    setTimeout(() => {
      updateRunning = undefined;
      updateResult = {
        ok: true,
        finishedAt: new Date().toISOString(),
        message: `Updated to ${version} (demo: nothing was really updated).`,
      };
      updateTray();
      broadcast();
    }, 4_000);
  } else if (target) {
    try {
      startUpdate(target, version, updateLog(), () => {
        // Still up when it finished: the rebuild didn't replace this app (or failed). Say what it said.
        updateRunning = undefined;
        const last = readLastUpdate();
        if (last) {
          updateResult = last;
          seen.setUpdateShown(last.finishedAt);
          reportUpdateFailure(last);
        } else
          updateResult = {
            ok: false,
            finishedAt: new Date().toISOString(),
            message: "The update stopped without saying why. Its log has the details.",
          };
        updateTray();
        broadcast();
      });
    } catch {
      updateRunning = undefined;
      broadcast();
      return { ok: false, message: "Couldn't start the update. Run `npm run update` in your agent-economy clone." };
    }
  }
  updateTray();
  broadcast();
  return { ok: true, message: `Updating to ${version}. Life Journey quits and reopens when it's done.` };
}

// ---------------------------------------------------------------- state

function connections(): AppState["connections"] {
  const s = settings.get();
  const planner = tokens.get("planner");
  return {
    plannerApi: s.plannerApi,
    plannerPage: s.plannerPage,
    backOffice: s.backOffice,
    planner: { signedIn: DEMO || !!planner, canWrite: DEMO || canWritePlanner(planner) },
    backOfficeSignedIn: DEMO || !!tokens.get("backOffice"),
    approvalSignedIn: DEMO || approvalSignedIn(),
    approvalPass: !DEMO && !!tokens.pass(settings.get().backOffice),
    github: DEMO || settings.get().github,
    ghInstalled: DEMO || !!findGitHub(),
  };
}

function state(): AppState {
  if (!view) recompute();
  const s = settings.get();
  const v = view ?? buildView(emptySnapshot(), { done: {}, later: {} }, new Date());
  const st: AppState = {
    view: v,
    pinned,
    launchAtLogin: s.launchAtLogin,
    hotkey: s.hotkey,
    demo: DEMO,
    outbox: outbox.get().length,
    refreshing,
    live: DEMO || feed.state === "live",
    connections: connections(),
    repliesDir: s.repliesDir,
    sent: sent.get(),
    arrival: s.arrival,
    doIt: handOff(),
    agent: {
      project: s.agentProject,
      provider: s.agentProvider,
      model: s.agentModel,
      t3Installed: DEMO || !!t3Bin(),
      ready: !!agentTarget(),
      companion: s.companion,
    },
    lastSeenAt: seen.get(),
    startOfDay: startOfDayIso(v.snapshot.day),
    update: currentUpdate(),
    tour: tour.view(),
    notice: currentWakeNotice(),
    focus: pendingFocus,
  };
  pendingFocus = undefined;
  return st;
}

function broadcast(): void {
  if (main && !main.isDestroyed()) main.webContents.send("la:state", state());
}

// ----------------------------------------------------------------- tray

function trayIcon() {
  const img = nativeImage.createFromPath(join(__dirname, "assets", "trayTemplate.png"));
  img.setTemplateImage(true);
  return img;
}

function updateTray(): void {
  if (!tray || !view) return;
  tray.setTitle(view.count > 0 ? ` ${view.count}` : "", { fontType: "monospacedDigit" });
  tray.setToolTip(view.count > 0 ? `Life Journey · ${view.count} to zero` : "Life Journey · nothing needs you");
}

/** The menu opens on a click rather than from setContextMenu, so holding Option can show the full menu for that click. */
function popUpTrayMenu(e: TrayClick): void {
  tray?.popUpContextMenu(trayMenu(e.altKey));
}

function trayMenu(optionKey = false): Menu {
  const v = view;
  const s = settings.get();
  const c = connections();
  const top = (v?.ranked ?? []).filter((i) => i.group === "needs-you").slice(0, 5);
  const updateLabel = trayUpdateLabel(currentUpdate());
  const wakeNotice = currentWakeNotice();
  const digest = v?.snapshot.digests[0];
  const line = (id: TrayItem, item: MenuItemConstructorOptions): TrayEntry<MenuItemConstructorOptions> => ({ id, item });
  const entries: TrayEntry<MenuItemConstructorOptions>[] = [
    ...(updateLabel ? [line("update", { label: updateLabel, click: () => showMain() }), "separator" as const] : []),
    ...(wakeNotice ? [line("wake-notice", { label: wakeNotice, enabled: false }), "separator" as const] : []),
    line("count", { label: v && v.count > 0 ? `${v.count} to zero` : "Nothing needs you", enabled: false }),
    ...top.map((i, n) =>
      line("top", {
        label: `${n + 1}.  ${i.title.length > 54 ? `${i.title.slice(0, 53)}…` : i.title}`,
        sublabel: i.why,
        click: () => showMain({ itemId: i.id }),
      }),
    ),
    "separator",
    line("open", { label: "Open Life Journey", accelerator: "CommandOrControl+O", click: () => showMain() }),
    ...(s.backOffice && !DEMO ? [line("owner-page", { label: "Open the owner page", click: () => void showOwnerPage() })] : []),
    ...(s.plannerApi || DEMO
      ? [line("quick-add", { label: "Quick add to planner…", accelerator: s.hotkey, click: () => showQuickAdd() })]
      : []),
    ...(digest ? [line("brief", { label: `Read the ${digest.slot} brief`, click: () => showMain({ brief: digest.id }) })] : []),
    line("calendar", { label: "Calendar", click: () => showMain({ calendar: true }) }),
    line("float", { label: "Float on top", type: "checkbox", checked: pinned, click: () => setPinned(!pinned) }),
    ...(handOff() === "t3code"
      ? [
          line("companion", {
            label: "Floating companion for replies",
            type: "checkbox",
            checked: s.companion,
            click: () => {
              settings.set({ ...settings.get(), companion: !s.companion });
              if (!settings.get().companion) closeCompanion();
              broadcast();
            },
          }),
          line("wake-brief", {
            label: "Start a missed brief when this Mac wakes",
            type: "checkbox",
            checked: s.wakeBrief,
            click: () => {
              settings.set({ ...settings.get(), wakeBrief: !s.wakeBrief });
              broadcast();
            },
          }),
          line("error-triage", {
            label: "Start a session for each error report",
            type: "checkbox",
            checked: s.errorTriage,
            click: () => {
              settings.set({ ...settings.get(), errorTriage: !s.errorTriage });
              broadcast();
            },
          }),
        ]
      : []),
    "separator",
    line("back-office", {
      label: c.backOfficeSignedIn ? "Back office: connected" : "Back office: sign in…",
      click: () => (c.backOfficeSignedIn ? showMain({ settings: true }) : void startSignIn("backOffice")),
    }),
    ...(s.plannerApi || DEMO
      ? [
          line("planner", {
            label: c.planner.signedIn ? `Planner: connected${c.planner.canWrite ? "" : " (read only)"}` : "Planner: sign in…",
            click: () => (c.planner.signedIn ? showMain({ settings: true }) : void startSignIn("planner")),
          }),
        ]
      : []),
    line("connections", { label: "Connections…", click: () => showMain({ settings: true }) }),
    line("onboarding", { label: "Show onboarding again", click: () => replayTour() }),
    line("launch-at-login", {
      label: "Launch at login",
      type: "checkbox",
      checked: s.launchAtLogin,
      click: () => setLaunchAtLogin(!s.launchAtLogin),
    }),
    // The window keeps its own ⌘R (renderer/app.ts), with or without this line.
    line("refresh", { label: "Refresh now", accelerator: "CommandOrControl+R", click: () => void refresh() }),
    "separator",
    line("version", { label: `Life Journey ${app.getVersion()}`, enabled: false }),
    line("quit", { label: "Quit Life Journey", accelerator: "CommandOrControl+Q", click: () => app.quit() }),
  ];
  const full = fullTrayMenu({ advancedMenu: s.advancedMenu, optionKey });
  return Menu.buildFromTemplate(trayEntries(entries, full).map((e) => (e === "separator" ? { type: "separator" } : e.item)));
}

// -------------------------------------------------------------- windows

const webPreferences = () => ({
  preload: join(__dirname, "preload.js"),
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  spellcheck: false,
  devTools: !app.isPackaged,
});

function harden(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    void openExternal(url);
    return { action: "deny" };
  });
  // The app's own pages load with loadFile, which never fires this; anything
  // else (a link, a file dropped on the window) stays out.
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.on("will-attach-webview", (e) => e.preventDefault());
}

function createMain(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1240,
    height: 780,
    minWidth: 380,
    minHeight: 480,
    show: false,
    title: "Life Journey",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 22 },
    backgroundColor: "#0b1530",
    webPreferences: webPreferences(),
  });
  harden(win);
  void win.loadFile(join(RENDERER, "index.html"));
  win.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on("show", () => {
    shownAt = Date.now();
    app.dock?.show();
    schedule();
    refreshOutside();
  });
  win.on("focus", refreshOutside);
  win.on("blur", () => void offerHeld());
  win.on("hide", () => {
    // Closing the window counts as having looked, up to the last time everything loaded.
    if (shownAt && Date.now() - shownAt > 5_000) markSeenUpTo();
    shownAt = 0;
    // The owner page's window keeps the Dock icon while it is open.
    if (!pinned && !ownerPageOpen()) app.dock?.hide();
    schedule();
  });
  return win;
}

function showMain(focus?: AppState["focus"]): void {
  if (!main || main.isDestroyed()) main = createMain();
  pendingFocus = focus;
  const win = main;
  const reveal = () => {
    // The launch's "about to show" ends here, once the window really is on screen.
    windowComingUntil = 0;
    win.show();
    win.focus();
    broadcast();
  };
  if (win.webContents.isLoading()) win.once("ready-to-show", reveal);
  else reveal();
}

/**
 * The owner page: the back office's own `/`, the screen the web and this app share, in a window as locked down as
 * the approval sign-in and on its session (main/approval.ts), so the owner signs in at most once per app run. This
 * app wraps it and keeps the native pieces a web page can't do.
 */
/** A link on the owner page that leaves the back office: opened through the allowlist, or the owner is told why not. */
async function leaveOwnerPage(where: Exclude<OwnerPageLink, { where: "stay" }>, from: BrowserWindow): Promise<void> {
  const out: OpenResult =
    where.where === "open" ? await openExternal(where.link) : { ok: false, message: openFailedMessage(undefined, false) };
  if (out.ok || !out.message) return;
  await hands.ask(from.isDestroyed() ? undefined : from, {
    type: "warning",
    buttons: ["OK"],
    defaultId: 0,
    cancelId: 0,
    message: out.message,
  });
}

const ownerWindows = new WeakSet<BrowserWindow>();
function showOwnerPage(): { ok: boolean; message?: string } {
  if (DEMO) return { ok: false, message: "The demo has no back office to open." };
  const origin = settings.get().backOffice;
  if (!origin) return { ok: false, message: "Add your back office's address in Connections first." };
  const win = openOwnerPage(origin, (where, from) => void leaveOwnerPage(where, from), broadcast);
  if (!ownerWindows.has(win)) {
    ownerWindows.add(win);
    // A Dock icon while it is open, as for the main window.
    win.on("show", () => app.dock?.show());
    win.on("closed", () => {
      if (!pinned && !(main && !main.isDestroyed() && main.isVisible())) app.dock?.hide();
    });
  }
  return { ok: true };
}

function setPinned(on: boolean): void {
  if (!main || main.isDestroyed()) main = createMain();
  pinned = on;
  const win = main;
  if (on) {
    unpinnedBounds = win.getBounds();
    const area = screen.getDisplayMatching(unpinnedBounds).workArea;
    win.setAlwaysOnTop(true, "floating");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setBounds({ width: 400, height: 640, x: area.x + area.width - 416, y: area.y + 16 }, true);
  } else {
    win.setAlwaysOnTop(false);
    win.setVisibleOnAllWorkspaces(false);
    if (unpinnedBounds) win.setBounds(unpinnedBounds, true);
  }
  if (!win.isVisible()) showMain();
  updateTray();
  broadcast();
}

function createQuickAdd(): BrowserWindow {
  const win = new BrowserWindow({
    width: 620,
    height: 132,
    show: false,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: "#142650",
    roundedCorners: true,
    webPreferences: webPreferences(),
  });
  harden(win);
  void win.loadFile(join(RENDERER, "quickadd.html"));
  win.on("blur", () => win.hide());
  return win;
}

function showQuickAdd(): void {
  if (!quick || quick.isDestroyed()) quick = createQuickAdd();
  const win = quick;
  const cursor = screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(cursor).workArea;
  win.setPosition(Math.round(area.x + (area.width - 620) / 2), Math.round(area.y + area.height * 0.22));
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  const reveal = () => {
    win.show();
    win.focus();
    win.webContents.send("la:quickadd-open", connections());
  };
  if (win.webContents.isLoading()) win.once("ready-to-show", reveal);
  else reveal();
}

const ARRIVAL_SIZE: Record<Exclude<ArrivalStyle, "off">, { width: number; height: number }> = {
  card: { width: 392, height: 340 },
  receipt: { width: 310, height: 560 },
  number: { width: 360, height: 250 },
};

/** A small frameless card under the menu-bar icon; it slides in, and goes away on its own after a minute. */
/** Whether the card on screen is a snoozed card's one comeback. */
let arrivalIsComeback = false;
/** How the last card was put away; read by the click test. */
let lastDismiss: "later" | "read" | null = null;

function showArrival(comeback: boolean): void {
  const style = arrivalStyle();
  if (style === "off") return;
  const size = ARRIVAL_SIZE[style];
  if (arrivalWin && !arrivalWin.isDestroyed()) arrivalWin.destroy();
  const win = new BrowserWindow({
    ...size,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    focusable: true,
    webPreferences: webPreferences(),
  });
  arrivalWin = win;
  arrivalIsComeback = comeback;
  harden(win);
  void win.loadFile(join(RENDERER, "arrival.html"), { query: { style } });
  const b = tray?.getBounds();
  const area = screen.getDisplayNearestPoint(b ? { x: b.x, y: b.y } : screen.getCursorScreenPoint()).workArea;
  const x = b
    ? Math.round(Math.min(Math.max(area.x + 8, b.x + b.width / 2 - size.width / 2), area.x + area.width - size.width - 8))
    : area.x + area.width - size.width - 16;
  win.setPosition(x, area.y + 6);
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.once("ready-to-show", () => win.showInactive());
  // Goes after a minute, as if "Later" was pressed; if it has focus then, as soon as it loses it.
  setTimeout(() => {
    if (win.isDestroyed() || win !== arrivalWin) return;
    if (!win.isFocused()) dismissArrival(true);
    else win.once("blur", () => win === arrivalWin && dismissArrival(true));
  }, 60_000);
}

/**
 * Puts the card away. "Later" (or Esc, or a minute passing) snoozes it: it
 * comes back once, two hours on, if the brief is still unread. Reading the
 * brief clears the snooze.
 */
function dismissArrival(later: boolean): void {
  if (arrivalWin && !arrivalWin.isDestroyed()) arrivalWin.destroy();
  arrivalWin = null;
  lastDismiss = later ? "later" : "read";
  if (DEMO || !arrival) return;
  seen.setSnooze(later ? snoozeFor(arrival.digestId, arrivalIsComeback, new Date()) : null);
}

/** The owner opened a brief in the window. Its card, if still up, goes away as read (no comeback), and any snooze is cleared. */
function briefRead(brief: string): void {
  if (arrival?.digestId === brief && arrivalWin && !arrivalWin.isDestroyed()) dismissArrival(false);
  if (!DEMO && seen.snooze()?.id === brief) seen.setSnooze(null);
}

// --------------------------------------------------------------- actions

/**
 * "Do it": hands a planner task to an agent session. The request is written
 * here from the item as the app last read it, never from text the window
 * sends, and handed over as the owner chose. The owner sends it; the agent
 * does the work and ticks the item off with its own planner tools.
 */
async function doIt(itemId: string): Promise<{ ok: boolean; message: string; threadId?: string }> {
  const q = view?.ranked.find((i) => i.id === itemId);
  const task = q && doItTask(q);
  if (!task) return { ok: false, message: "Only planner tasks can be handed to an agent." };
  const prompt = doItPrompt(task);
  const how = handOff();
  const target = agentTarget();
  if (how === "t3code" && target) {
    try {
      const threadId = await startSession(target, { kind: "task", itemId }, sessionTitle({ kind: "task", itemId }, task.title), prompt);
      return {
        ok: true,
        message: "Handed to Employee 0 in T3 Code. Follow it in Sessions; it ticks the task off when it's done.",
        threadId,
      };
    } catch (e) {
      return { ok: false, message: e instanceof T3Error ? e.message : "Couldn't start the session." };
    }
  }
  if (how === "t3code") {
    if (!DEMO) {
      const opened = await hands.open(t3PromptLink(prompt)).then(
        () => true,
        () => false,
      );
      if (!opened) {
        hands.copy(prompt);
        return { ok: false, message: "T3 Code didn't open, so the request is on your clipboard instead." };
      }
    }
    return { ok: true, message: handedMessage("t3code") };
  }
  hands.copy(prompt);
  return { ok: true, message: handedMessage("copy") };
}

/**
 * An answer typed in a brief, when the owner's agent app is T3 Code: it goes
 * into the brief's own thread (or a new conversation about the brief) for
 * Employee 0 to pick up now. The brief's run and thread come from what the app
 * last read, never from the window. Nothing is saved for the next brief, so
 * the answer is handled once, unless it couldn't be sent: then it is saved
 * for the next brief instead (keepForNextBrief), never lost.
 */
async function talkItThrough(
  briefId: string,
  key: string,
  reply: Reply,
  now: Date,
  images: readonly string[] = [],
): Promise<{ ok: boolean; message: string; threadId?: string }> {
  const d = view?.snapshot.digests.find((x) => x.id === briefId);
  if (!d) return { ok: false, message: "That brief isn't loaded any more. Refresh and try again." };
  const target = agentTarget();
  const brief = { title: d.title, runId: d.runId, threadUrl: d.threadUrl };
  if (target) {
    const from = { kind: "brief" as const, briefId, briefTitle: d.title };
    const title = `Brief · ${d.title}`;
    const known = sessions.get().find((s) => s.from.kind === "brief" && s.from.briefId === briefId)?.threadId;
    // The brief's conversation, then its own thread; a thread T3 Code says is
    // gone is skipped, and with none left a new conversation starts.
    let failure: unknown;
    let threadId: string | undefined;
    for (const id of briefThreads(known, d.threadUrl)) {
      try {
        if (!DEMO) await sendWatched(id, withAttachments(answerMessage(reply), images));
        threadId = id;
        break;
      } catch (e) {
        failure = e;
        if (!(e instanceof T3Error && threadGone(e.message))) break;
      }
    }
    if (!threadId && (failure === undefined || (failure instanceof T3Error && threadGone(failure.message)))) {
      try {
        threadId = DEMO
          ? `demo-${Date.now()}`
          : (await startWatched(target, title, withAttachments(openingMessage(brief, reply), images))).threadId;
      } catch (e) {
        failure = e;
      }
    }
    if (threadId) {
      // It was sent: listing it in Sessions is a nicety, never a reason to save the answer again.
      try {
        rememberSession({ threadId, title, from });
      } catch {
        // Sessions just won't list it.
      }
    }
    if (threadId) {
      sent.add(key, now.toISOString());
      broadcast();
      return { ok: true, message: "Sent to Employee 0. The reply shows up in Sessions.", threadId };
    }
    return keepForNextBrief(key, reply, now, failure, images);
  }
  const { link, into } = conversationLink(brief, reply, images);
  if (!DEMO) {
    const opened = await hands.open(link).then(
      () => true,
      () => false,
    );
    if (!opened) return keepForNextBrief(key, reply, now, undefined, images);
  }
  sent.add(key, now.toISOString());
  broadcast();
  return {
    ok: true,
    message:
      into === "thread"
        ? "In the brief's thread with Employee 0. Press send there and talk it through."
        : "Opened a conversation with Employee 0 about this brief. Press send there and talk it through.",
  };
}

/**
 * An answer that couldn't go into a conversation is never lost: it is saved
 * in the replies folder the routines read, like any reply typed with no agent
 * app, and the next brief picks it up. Only if that fails too does the owner
 * see an error, and their words stay in the box.
 */
function keepForNextBrief(
  key: string,
  reply: Reply,
  now: Date,
  failure: unknown,
  images: readonly string[],
): { ok: boolean; message: string } {
  try {
    // Its images go with it, as paths under the words, like any reply saved here.
    if (!DEMO) writeReply(settings.get().repliesDir, reply, now, homedir(), images);
  } catch (e) {
    const why = e instanceof ReplyError ? e.message : "Couldn't save it either.";
    const sending = failure instanceof T3Error ? `${failure.message} ` : "";
    return { ok: false, message: `${sending}${why} Your answer is still here.` };
  }
  sent.add(key, now.toISOString());
  broadcast();
  return {
    ok: true,
    message: reply.kind === "plan" ? "Saved to your plan; the next brief will pick it up." : "Saved; the next brief will pick it up.",
  };
}

// ------------------------------------------------------------ proposals
//
// Approve and Deny on a proposal card go with this Mac's pass (main/pass.ts),
// which can do nothing else; without one (or once the owner switched it off),
// through the approval page's own session (main/approval.ts): the owner signs in
// on the back office's login page, and main then asks for a new pass through
// it. Either way main sends the page's decide request for the one item the
// owner pressed, as main last read it. Nothing is ever decided without that press.

/** Every pending proposal as main last read it. */
function pendingProposals(): Proposal[] {
  return (view?.ranked ?? []).flatMap((q) => q.brief?.proposals ?? []);
}

/** A pending proposal as main last read it; the window only names it. */
function proposalById(id: string): Proposal | undefined {
  for (const q of view?.ranked ?? []) {
    const p = q.brief?.proposals?.find((x) => x.id === id);
    if (p) return p;
  }
  return undefined;
}

async function decideProposal(raw: unknown): Promise<DecideOutcome> {
  const parsed = DecideInput.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Notes go up to 1000 characters. Shorten it and try again." };
  const ask = parsed.data;
  if (!proposalById(ask.id)) return { ok: false, message: "This proposal isn't loaded any more. Refresh and look again." };
  // The demo shows the buttons working without a back office.
  if (DEMO) {
    if (demoFresh) {
      tour.recordDecision(pendingProposals(), ask.id, ask.decision === "approve" ? "approved" : "rejected");
      tour.demo.decided(ask.id, ask.decision === "approve");
      void refresh();
    }
    return { ok: true, status: ask.decision === "approve" ? "approved" : "rejected", message: SAVED[ask.decision] };
  }
  // The tour keeps what the owner pressed on the rule it taught (read before the refresh drops it from the inbox).
  const pending = pendingProposals();
  const kept = (out: DecideOutcome): DecideOutcome => {
    if (out.ok && out.status) tour.recordDecision(pending, ask.id, out.status);
    return out;
  };
  const origin = settings.get().backOffice;
  if (!origin) return { ok: false, message: "Add your back office's address in Connections first." };
  // This Mac's pass. A 401 means the back office no longer takes it (switched off, or a new owner key): nothing was
  // decided, the pass is forgotten, and the owner signs in below, once, for the decision they pressed.
  const pass = tokens.pass(origin);
  if (pass) {
    const out = kept(await decideWithPass(origin, pass, ask));
    if (!out.signedOut) {
      if (out.ok) void refresh();
      broadcast();
      return out;
    }
    broadcast();
  }
  const parent = main && !main.isDestroyed() ? main : undefined;
  const signIn = async () => {
    const ok = await signInToApprovalPage(origin, parent);
    broadcast();
    return ok;
  };
  if (!approvalSignedIn() && !(await signIn())) return { ok: false, cancelled: true, message: "Sign-in closed. Nothing was decided." };
  let out = kept(await decideThroughApprovalPage(origin, ask));
  // The session ran out: the owner signs in again, and the decision they pressed is sent once more.
  if (out.signedOut) {
    broadcast();
    if (!(await signIn())) return { ok: false, cancelled: true, message: "Sign-in closed. Nothing was decided." };
    out = kept(await decideThroughApprovalPage(origin, ask));
  }
  if (out.ok) void refresh();
  // Signed in now: ask for this Mac's pass through that session, so the next decision needs no sign-in.
  if (!out.signedOut) await keepPassFromSession(origin);
  broadcast();
  return out;
}

/** What hiding or restoring an integration came to. */
interface HideOutcome {
  ok: boolean;
  message: string;
}

/**
 * Removes an integration from the app and the briefs, or restores it: one call with the app's own token, which
 * decides nothing. A token from before the app asked for write access is upgraded once, through the same browser
 * sign-in that connected it, and kept.
 */
async function hideIntegration(rawApp: unknown, rawHidden: unknown): Promise<HideOutcome> {
  const appId = z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,31}$/)
    .parse(rawApp);
  const hidden = z.boolean().parse(rawHidden);
  const done: HideOutcome = { ok: true, message: hidden ? "Removed from Life Journey and your briefs." : "Restored." };
  if (DEMO) {
    if (hidden) demoHidden.add(appId);
    else demoHidden.delete(appId);
    void refresh();
    return done;
  }
  if (!settings.get().backOffice) return { ok: false, message: "Add your back office's address in Connections first." };
  // "no-write": this token was never given write access; "rejected": the back office refused the token.
  const attempt = async (): Promise<HideOutcome | "no-write" | "rejected"> => {
    const grant = tokens.get("backOffice");
    if (!grant || !canWriteBackOffice(grant)) return "no-write";
    try {
      await setIntegrationHidden(grant, appId, hidden);
      return done;
    } catch (e) {
      if (!(e instanceof HttpError)) return { ok: false, message: "Didn't save: couldn't reach your back office." };
      if (e.status === 401 || e.status === 403) return "rejected";
      if (e.status === 409)
        return { ok: false, message: "You have too many integrations hidden. Restore one in Connections to hide another." };
      return { ok: false, message: `Didn't save: your back office answered ${e.status}. Try again.` };
    }
  };
  let out = await attempt();
  if (out === "no-write" || out === "rejected") {
    const signed = await startSignIn("backOffice");
    if (!signed.ok) return { ok: false, message: signed.message ?? "Sign-in didn't finish. Nothing changed." };
    out = await attempt();
    if (out === "no-write") out = { ok: false, message: "Your back office didn't give this app write access. Nothing changed." };
    else if (out === "rejected") out = { ok: false, message: "Your back office refused this app's new sign-in. Nothing changed." };
  }
  // Refresh either way: a hide that landed before a later error still shows as it is.
  void refresh();
  return out;
}

/** Where a thread stands, from what `t3` showed; unreadable counts as busy, so nothing is sent into it. */
const stateOfThread = (shown: ThreadShow | undefined): SessionView["state"] => (shown ? stateOf(shown.thread.status) : "working");

/** A run's question as main last read it: the run's updatedAt the owner was shown. */
function runQuestionById(id: string): { updatedAt: string } | undefined {
  for (const q of view?.ranked ?? []) {
    const b = q.brief;
    if (b?.kind === "run" && b.runId === id && b.runUpdatedAt) return { updatedAt: b.runUpdatedAt };
  }
  return undefined;
}

/**
 * The owner's answer typed in a run's answer box, sent the way the approval
 * page sends it: through its own session, for the run as main last read it.
 * Only what the owner typed and pressed Send on goes; nothing else answers.
 */
async function answerRun(raw: unknown): Promise<RunAnswerOutcome> {
  const parsed = RunAnswerInput.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Type an answer first (up to 2000 characters)." };
  const ask = parsed.data;
  if (!runQuestionById(ask.id)) return { ok: false, message: "This question isn't loaded any more. Refresh and look again." };
  if (DEMO) return { ok: true, message: ANSWER_SENT };
  const origin = settings.get().backOffice;
  if (!origin) return { ok: false, message: "Add your back office's address in Connections first." };
  // This Mac's pass first, as for Approve and Deny; a pass the back office no longer takes answered nothing.
  const pass = tokens.pass(origin);
  if (pass) {
    const out = await answerWithPass(origin, pass, ask.id, ask.answer, ask.expectedUpdatedAt);
    if (!out.signedOut) {
      if (out.ok || out.changed) void refresh();
      broadcast();
      return out;
    }
    broadcast();
  }
  const parent = main && !main.isDestroyed() ? main : undefined;
  const signIn = async () => {
    const ok = await signInToApprovalPage(origin, parent);
    broadcast();
    return ok;
  };
  if (!approvalSignedIn() && !(await signIn())) return { ok: false, cancelled: true, message: "Sign-in closed. Nothing was sent." };
  let out = await answerThroughApprovalPage(origin, ask.id, ask.answer, ask.expectedUpdatedAt);
  // The session ran out: the owner signs in again, and the answer they pressed Send on goes once more.
  if (out.signedOut) {
    broadcast();
    if (!(await signIn())) return { ok: false, cancelled: true, message: "Sign-in closed. Nothing was sent." };
    out = await answerThroughApprovalPage(origin, ask.id, ask.answer, ask.expectedUpdatedAt);
  }
  if (out.ok || out.changed) void refresh();
  if (!out.signedOut) await keepPassFromSession(origin);
  broadcast();
  return out;
}

// ------------------------------------------------------------ asking about one item
//
// Ask on an item starts a side session of its own in the owner's agent app, so
// any number run at once and none waits behind a busy thread. Main writes the
// opening from its own copy of the item; the agent loads the rest with
// get_item_context. A reply typed later goes into that item's newest side
// session while it is idle, and starts another one otherwise.

/** The side session the card shows as an item's newest, if it is one about this item, with where it stands now. */
async function shownAskSession(
  item: AskItem,
  threadId: string | undefined,
): Promise<{ threadId: string; state: SessionView["state"] } | undefined> {
  if (!threadId) return undefined;
  const newest = sessions
    .get()
    .find((s) => s.threadId === threadId && s.from.kind === "ask" && s.from.item.kind === item.kind && s.from.item.id === item.id);
  if (!newest) return undefined;
  if (DEMO) return { threadId: newest.threadId, state: "done" };
  const shown = await showThread(t3(), newest.threadId).catch(() => undefined);
  // A thread that can't be read is treated as busy: the reply starts a new one rather than vanish into it.
  return { threadId: newest.threadId, state: shown ? viewOf(newest, shown).state : "working" };
}

/** Starts a side session about an item, or (a follow-up) sends into its idle one. */
async function askItem(raw: unknown, followUp: boolean): Promise<{ ok: boolean; message: string; threadId?: string }> {
  const parsed = AskInput.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false,
      message: parsed.error.issues.some((i) => i.path[0] === "question")
        ? "Questions go up to 4000 characters."
        : "This item or its side session isn't one the app knows. Refresh and try again.",
    };
  const { item, question, threadId } = parsed.data;
  const found = findAskable(view?.ranked ?? [], item);
  if (!found) return { ok: false, message: "This item isn't loaded any more. Refresh and look again." };
  const target = agentTarget();
  if (!target) return { ok: false, message: "Set up T3 Code in Connections to ask agents from here." };
  try {
    if (followUp && question) {
      const route = replyRoute(await shownAskSession(item, threadId));
      if (route.into === "thread") {
        if (!DEMO) await sendWatched(route.threadId, question);
        return { ok: true, message: "Sent into this item's side session. The answer shows here.", threadId: route.threadId };
      }
    }
    const from = { kind: "ask" as const, item, title: found.title.slice(0, 200) };
    const started = await startSession(target, from, askTitle(found.title), askOpening(item, found.title, question));
    return {
      ok: true,
      message: followUp
        ? "That session was busy, so this started a new side session. The answer shows here."
        : "Asked in a new side session. The answer shows here.",
      threadId: started,
    };
  } catch (e) {
    return { ok: false, message: e instanceof T3Error ? e.message : "Couldn't reach T3 Code. Your words are still here; try again." };
  }
}

/** One item's full context for its card, read with the back office's read token. */
async function contextFor(raw: unknown): Promise<{ ok: true; context: ContextView } | { ok: false; message: string }> {
  const parsed = AskItemSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Not an item the app knows." };
  if (DEMO) return { ok: true, context: contextView(demoContext(parsed.data)) };
  const grant = tokens.get("backOffice");
  if (!grant) return { ok: false, message: "Sign in to your back office in Connections to see the full context." };
  try {
    return { ok: true, context: contextView(await itemContext(grant, parsed.data.kind, parsed.data.id)) };
  } catch {
    return { ok: false, message: "Couldn't load the full context. Try again in a moment." };
  }
}

/**
 * What the owner typed on a proposal card, for the agent behind it: into the
 * thread of the run that filed it while that thread is idle, else a new side
 * session about the proposal, or a new conversation with Employee 0 when the
 * run has no thread. Nothing waits behind a busy thread. Only the owner's words
 * go, with the proposal named from main's own copy.
 */
async function messageProposal(id: string, text: string): Promise<{ ok: boolean; message: string; threadId?: string }> {
  const p = proposalById(id);
  if (!p) return { ok: false, message: "This proposal isn't loaded any more. Refresh and look again." };
  const target = agentTarget();
  if (!target)
    return {
      ok: false,
      message:
        "Set up T3 Code in Connections to message agents from here. Your words stay in the box and go with Approve or Deny as the note.",
    };
  // The proposal is Markdown; the agent and the session list get its plain words.
  const words = plainWords(p.text);
  const ref: ProposalRef = { id: p.id, title: words, agent: p.agent, ...(p.runId ? { runId: p.runId } : {}) };
  const from = { kind: "proposal" as const, inboxId: p.id, title: words.slice(0, 200) };
  const title = sessionTitle(from, words);
  try {
    // The filing run's thread first: from what was last read, or asked of the back office when that run wasn't loaded.
    const grant = tokens.get("backOffice");
    const runThread = threadIdOf(p.threadUrl ?? (p.runId && grant && !DEMO ? await runThreadUrl(grant, p.runId) : undefined));
    // A busy run thread would hold the message until its turn ends: a side session about the proposal answers now.
    const runBusy = runThread && !DEMO ? isBusy(stateOfThread(await showThread(t3(), runThread).catch(() => undefined))) : false;
    if (runThread && runBusy) {
      const item = { kind: "inbox" as const, id: p.id };
      const askFrom = { kind: "ask" as const, item, title: words.slice(0, 200) };
      const threadId = await startSession(target, askFrom, askTitle(words), askOpening(item, words, text));
      return { ok: true, message: "The run's thread is busy, so this started a side session about it. The answer shows here.", threadId };
    }
    if (runThread) {
      if (!DEMO) await sendWatched(runThread, proposalMessage(ref, text));
      // A thread already listed (or a brief's, deliberately hidden) keeps its place; only a new one is added.
      const known = sessions.get().find((s) => s.threadId === runThread);
      if (!known) rememberSession({ threadId: runThread, title, from });
      return {
        ok: true,
        message: known?.hidden
          ? "Sent into the thread of the run that filed it. Open that thread in T3 Code for the reply."
          : "Sent into the thread of the run that filed it. The reply shows up in Sessions.",
        ...(known?.hidden ? {} : { threadId: runThread }),
      };
    }
    const earlier = sessions.get().find((s) => s.from.kind === "proposal" && s.from.inboxId === p.id)?.threadId;
    if (earlier) {
      if (!DEMO) await sendWatched(earlier, text);
      return { ok: true, message: "Sent into your thread with Employee 0 about it. The reply shows up in Sessions.", threadId: earlier };
    }
    const threadId = await startSession(target, from, title, proposalOpening(ref, text));
    return { ok: true, message: "Started a thread with Employee 0 about it. The reply shows up in Sessions.", threadId };
  } catch (e) {
    return { ok: false, message: e instanceof T3Error ? e.message : "Couldn't reach T3 Code. Your words are still here; try again." };
  }
}

// ------------------------------------------------------------ sessions
//
// Conversations the owner starts from the app run as T3 Code threads in the
// project they chose, through the `t3` command line. The app sends only what
// the owner typed (or the request it wrote from their planner task), reads the
// replies to show them, and never answers an agent's question or approves
// anything for them.

/**
 * Agent test mode runs only synthetic commands: the path, if it is there now, when it resolves (symlinks followed)
 * to a stand-in in test/e2e or a script in the temp folder; checked on every look, since one may appear later.
 */
function agentTestCommand(path: string | undefined): string | undefined {
  if (!path || !existsSync(path)) return undefined;
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return undefined;
    }
  };
  const found = real(path);
  const fakeDir = real(join(app.getAppPath(), "test", "e2e")) ?? join(app.getAppPath(), "test", "e2e");
  return found && syntheticCommand(found, fakeDir, real(tmpdir()) ?? tmpdir()) ? path : undefined;
}

let t3Found: string | undefined;
/**
 * T3 Code's `t3`, looked for again on each call until it is found, so T3 Code installed while the app is open
 * (the tour's step 1 sends people to get it) is noticed without a restart. Agent test mode runs only the `t3` it
 * was given (a synthetic one), never the owner's T3 Code.
 */
function t3Bin(): string | undefined {
  if (DEMO) return undefined;
  t3Found ??= AGENT_TEST ? agentTestCommand(T3_BIN_FORCED) : (T3_BIN_FORCED ?? findT3());
  return t3Found;
}
/** The GitHub CLI; never in agent test mode, where it would act as the owner. */
const findGitHub = () => (AGENT_TEST ? undefined : findGh());
const t3 = (): T3Runner => {
  const bin = t3Bin();
  if (!bin) throw new T3Unreachable("T3 Code's t3 command isn't installed on this Mac.");
  return t3Runner(bin);
};
const holder = () => {
  const bin = t3Bin();
  if (!bin) throw new T3Unreachable("T3 Code's t3 command isn't installed on this Mac.");
  return t3Holder(bin);
};

/** Sends into a session and holds the turn: when the agent finishes, the windows and the companion hear of it. */
async function sendWatched(threadId: string, message: string): Promise<void> {
  const { ended } = await sendHeld(holder(), threadId, message);
  watchTurn(threadId, ended);
}

/** Starts a session and holds its first turn, the same way. */
async function startWatched(target: T3Target, title: string, message: string): Promise<{ threadId: string }> {
  const { threadId, ended } = await startHeld(holder(), target, title, message);
  watchTurn(threadId, ended);
  return { threadId };
}

function watchTurn(threadId: string, ended: Promise<TurnEnd>): void {
  // After the caller has recorded the session (a turn can end before its start or send call returns).
  void ended.then(() => setImmediate(() => void turnEnded(threadId)));
}

/** How the owner hands work to an agent. Demo mode shows the T3 Code flow with synthetic sessions. */
const handOff = () => (DEMO ? "t3code" : settings.get().doIt);

/** The project and model new threads use; undefined when conversations aren't set up here. */
function agentTarget(): T3Target | undefined {
  const s = settings.get();
  if (DEMO) return { project: "demo", provider: "", model: "" };
  if (s.doIt !== "t3code" || !t3Bin() || !s.agentProject) return undefined;
  const project = insideHome(s.agentProject);
  return project ? { project, provider: s.agentProvider, model: s.agentModel } : undefined;
}

function rememberSession(s: Omit<Session, "createdAt" | "seenAt" | "link" | "hidden">): void {
  sessions.set(withSession(sessions.get(), { ...s, link: "", createdAt: new Date().toISOString(), seenAt: null, hidden: false }));
}

/**
 * Error triage (shared/triage.ts): a session for each new run the back office filed from an error report, in the
 * project the owner chose, so an agent looks into every error. Never in demo mode; the owner can turn it off.
 */
let triaging = false;
async function maybeTriage(now: Date): Promise<void> {
  if (triaging || !snapshot || !settings.get().errorTriage) return;
  const target = agentTarget();
  if (!target) return;
  const due = triageDue(snapshot.catchUp.runs, triage.get(), now);
  if (!due.length) return;
  triaging = true;
  try {
    for (const run of due) {
      let started = false;
      try {
        await startSession(
          target,
          { kind: "run", runId: run.id },
          sessionTitle({ kind: "run", runId: run.id }, run.id),
          triageOpening(run),
        );
        started = true;
      } catch {
        // T3 Code closed or busy: tried again after a while (TRIAGE_RETRY_MS).
      }
      triage.set(logTriage(triage.get(), run.id, started, new Date()));
    }
  } finally {
    triaging = false;
  }
}

/**
 * A missed brief (shared/wake-brief.ts): on launch, wake or unlock (every refresh, really, since those are what
 * refresh after a sleep), if a scheduled brief's window is open and the back office answered with no run of it
 * today, start it once in a session in the project the owner chose. Never in demo mode; the owner can turn it off.
 */
let wakeStarting = false;
/**
 * Until when a launch that is about to show the window counts it as shown (it refreshes first): unbounded during the
 * launch refresh, then a deadline that runs out by itself, ended early when the window reveals or the refresh fails.
 */
let windowComingUntil = 0;
const WINDOW_COMING_MAX_MS = 30_000;
function windowNow(): WindowNow {
  const w = main && !main.isDestroyed() ? main : undefined;
  return { exists: !!w, visible: !!w?.isVisible(), minimized: !!w?.isMinimized(), comingUntil: windowComingUntil };
}
/** What the window and the menu say while one starts, and since when. */
let wakeNotice: { text: string; at: number } | undefined;
const WAKE_NOTICE_MS = 10 * 60_000;
async function maybeWakeBrief(now: Date): Promise<void> {
  const s = settings.get();
  if (wakeStarting || !snapshot || !s.wakeBrief) return;
  // While the tour is on screen its own last step writes the first brief; start nothing behind it. Only while the
  // window really shows it: closed, hidden or minimised (a launch at login, say), the missed brief starts as usual.
  if (holdMissedBrief(savedTour(), windowNow(), Date.now(), AGENT_TEST)) return;
  // Only a refresh where the back office answered in full can say a run is missing.
  if (snapshot.status.backOffice.state !== "ok" || snapshot.catchUp.truncated) return;
  const target = agentTarget();
  if (!target) return;
  const due = wakeBriefsDue(s.wakeBriefs, snapshot.catchUp.runs, wakeBriefLog.get(), now);
  if (!due.length) return;
  wakeStarting = true;
  try {
    for (const brief of due) {
      wakeNotice = { text: startingLine(brief), at: Date.now() };
      broadcast();
      updateTray();
      let started = false;
      let unreachable = false;
      try {
        await startSession(
          target,
          { kind: "routine", job: brief.job },
          sessionTitle({ kind: "routine", job: brief.job }, brief.title),
          wakeBriefOpening(brief, now),
        );
        started = true;
      } catch (e) {
        // Only a T3 Code that wasn't there is tried again (WAKE_RETRY_MS, a few times a day); any other failure may
        // have come after the thread was made, so it counts as started.
        unreachable = e instanceof T3Unreachable;
      }
      // Logged under the moment it was judged due, so a start that ends after midnight still counts for its own day.
      const log = logWakeBrief(wakeBriefLog.get(), brief.job, started || !unreachable, now);
      wakeBriefLog.set(log);
      if (!started) {
        const name = brief.title.toLowerCase();
        wakeNotice = {
          text:
            unreachable && (log[brief.job]?.tries ?? 0) < WAKE_TRIES_PER_DAY
              ? `Couldn't start your ${name} yet: T3 Code isn't running. Trying again shortly.`
              : `Couldn't start your ${name}: T3 Code didn't answer. Check T3 Code, or start it there.`,
          at: Date.now(),
        };
      }
    }
  } finally {
    wakeStarting = false;
    broadcast();
    updateTray();
  }
}

function currentWakeNotice(): string | undefined {
  return wakeNotice && Date.now() - wakeNotice.at < WAKE_NOTICE_MS ? wakeNotice.text : undefined;
}

async function startSession(target: T3Target, from: Session["from"], title: string, message: string): Promise<string> {
  const threadId = DEMO ? `demo-${Date.now()}` : (await startWatched(target, title, message)).threadId;
  rememberSession({ threadId, title, from });
  return threadId;
}

// ------------------------------------------------------------------ the tour

/**
 * Claude Code's and Codex's command lines for the tour's step 1, looked for on each call, so one installed while
 * the step is open shows up. In agent test mode only the usual places inside its throwaway HOME, and only a
 * synthetic stand-in found there (test/e2e), never the owner's real ones; none in the demo.
 */
const engineBin = (e: Engine): string | undefined =>
  DEMO
    ? undefined
    : AGENT_TEST
      ? agentTestCandidates(engineCandidates(e, homedir()), homedir())
          .map(agentTestCommand)
          .find((p) => p !== undefined)
      : findEngine(e);

/** The tour's saved state. The plain demo (screenshots) starts with it finished; --onboarding starts at the welcome. */
function savedTour() {
  const t = settings.get().tour;
  if (t) return t;
  return DEMO && !demoFresh
    ? { ...freshTour(), welcomed: true, steps: { ai: "done", apps: "done", about: "done", proof: "done", brief: "done" } as const }
    : freshTour();
}

const tour = createTour({
  demo: DEMO,
  home: homedir(),
  getTour: savedTour,
  setTour: (t) => settings.set({ ...settings.get(), tour: t }),
  agent: () => {
    const s = settings.get();
    return { project: s.agentProject, provider: s.agentProvider, model: s.agentModel, clone: s.clone };
  },
  setAgent: (a) =>
    settings.set({ ...settings.get(), doIt: "t3code", agentProject: a.project, agentProvider: a.provider, agentModel: a.model }),
  t3Installed: () => !!t3Bin(),
  demoFresh: () => demoFresh,
  addProject: (folder) => addT3Project(t3(), folder),
  insideHome: (path) => insideHome(path),
  engineBin,
  engineStatus: (e, bin) => engineStatus(e, bin, runCommand),
  startLogin,
  startSession: async (from, title, message) => {
    const target = agentTarget();
    if (!target) throw new T3Error("Choose your AI and your project's folder in step 1 first.");
    return startSession(target, from, title, message);
  },
  startQuiet: async (title, message) => {
    const target = agentTarget();
    if (!target) throw new T3Error("Choose your AI and your project's folder in step 1 first.");
    await startThread(t3(), target, title, message);
  },
  propose: (p) => {
    const grant = tokens.get("backOffice");
    if (!grant) throw new Error("not signed in");
    return proposeMemory(grant, p);
  },
  integrations: () => snapshot?.status.integrations ?? {},
  open: (url) => openExternal(url),
  pickFolder: () =>
    hands.pickFolder(main && !main.isDestroyed() ? main : undefined, {
      title: "Your project's folder",
      properties: ["openDirectory", "createDirectory"],
    }),
  refresh: () => void refresh(),
  broadcast: () => broadcast(),
});

/** "Show onboarding again": the tour from the welcome, on a Mac that's already set up. The demo goes back to Sam's fresh install. */
function replayTour(): void {
  if (DEMO) demoFresh = true;
  tour.replay();
  showMain();
}

/** Every session with its status and messages, ranked: waiting on the owner first. */
async function listSessions(): Promise<SessionView[]> {
  if (DEMO) return rankSessions(demoFresh ? tour.demo.sessions(Date.now()) : demoSessions(new Date()));
  const all = shownSessions(sessions.get()).slice(0, 20);
  const shown = await Promise.all(all.map((s) => showThread(t3(), s.threadId).catch(() => undefined)));
  return rankSessions(all.map((s, i) => viewOf(s, shown[i])));
}

async function oneSession(threadId: string): Promise<SessionView | undefined> {
  if (DEMO) return (demoFresh ? tour.demo.sessions(Date.now()) : demoSessions(new Date())).find((s) => s.threadId === threadId);
  const s = shownSessions(sessions.get()).find((x) => x.threadId === threadId);
  if (!s) return undefined;
  return viewOf(s, await showThread(t3(), threadId, 60).catch(() => undefined));
}

async function sendInSession(threadId: string, text: string, ids: readonly string[] = []): Promise<{ ok: boolean; message?: string }> {
  if (!shownSessions(sessions.get()).some((x) => x.threadId === threadId) && !DEMO)
    return { ok: false, message: "That session wasn't started here." };
  try {
    const message = withAttachments(text, attachmentPaths(attachDir(), ids));
    if (!message) return { ok: false, message: "Type a message or attach an image first." };
    if (!DEMO) await sendWatched(threadId, message);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof T3Error || e instanceof AttachmentError ? e.message : "Couldn't reach T3 Code." };
  }
}

/** Where images dropped or pasted into a message box are kept: beside the app's data folder, which agents are refused, so they can open them. */
const attachDir = () => attachmentsFolder(app.getPath("userData"));
const AttachIds = z.array(z.string().regex(ATTACHMENT_ID)).max(MAX_IMAGES).default([]);

function markSessionSeen(threadId: string): void {
  if (DEMO) return;
  const now = new Date().toISOString();
  sessions.set(sessions.get().map((s) => (s.threadId === threadId ? { ...s, seenAt: now } : s)));
}

// ------------------------------------------------------------ companion
//
// A small card, always on top, that shows a session's new reply wherever the
// owner is, and opens into the conversation. It reads what the sessions list
// reads and sends only what the owner types in it; it never answers for them.

const COMPANION_SMALL = { width: 380, height: 188 };
const COMPANION_BIG = { width: 420, height: 580 };
/** The thread the companion shows, and whether it's opened into the chat. */
let companion: { threadId: string; expanded: boolean } | null = null;
/** The reply time the companion last showed, per thread, so each reply comes up once. */
const companionShown: Record<string, string> = {};

function companionBounds(size: { width: number; height: number }): Electron.Rectangle {
  const near = companionWin && !companionWin.isDestroyed() ? companionWin.getBounds() : undefined;
  const area = screen.getDisplayNearestPoint(near ? { x: near.x, y: near.y } : screen.getCursorScreenPoint()).workArea;
  // Anchored at its bottom-right corner, so opening it grows it up and left.
  const right = near ? near.x + near.width : area.x + area.width - 18;
  const bottom = near ? near.y + near.height : area.y + area.height - 18;
  return {
    ...size,
    x: Math.round(Math.max(area.x + 8, Math.min(right, area.x + area.width - 8) - size.width)),
    y: Math.round(Math.max(area.y + 8, Math.min(bottom, area.y + area.height - 8) - size.height)),
  };
}

function showCompanion(threadId: string, expanded = false): void {
  companion = { threadId, expanded };
  if (companionWin && !companionWin.isDestroyed()) {
    companionWin.setBounds(companionBounds(expanded ? COMPANION_BIG : COMPANION_SMALL), true);
    companionWin.webContents.send("la:companion", null);
    companionWin.showInactive();
    return;
  }
  const win = new BrowserWindow({
    ...companionBounds(expanded ? COMPANION_BIG : COMPANION_SMALL),
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    focusable: true,
    webPreferences: webPreferences(),
  });
  companionWin = win;
  harden(win);
  void win.loadFile(join(RENDERER, "companion.html"));
  win.setAlwaysOnTop(true, "floating");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.once("ready-to-show", () => win.showInactive());
  win.on("closed", () => {
    if (companionWin === win) companionWin = null;
  });
}

function closeCompanion(): void {
  if (companionWin && !companionWin.isDestroyed()) companionWin.destroy();
  companionWin = null;
  companion = null;
  void offerHeld();
}

function expandCompanion(on: boolean): void {
  if (!companion || !companionWin || companionWin.isDestroyed()) return;
  companion.expanded = on;
  companionWin.setBounds(companionBounds(on ? COMPANION_BIG : COMPANION_SMALL), true);
  if (on) companionWin.focus();
  else void offerHeld();
}

/**
 * A turn the app held has ended: the windows reload that session, and the companion comes up with its reply, unless the
 * owner is already looking at the app. Nothing asks T3 Code in between.
 */
async function turnEnded(threadId: string, attempt = 0): Promise<void> {
  for (const w of [main, companionWin]) if (w && !w.isDestroyed()) w.webContents.send("la:sessions", threadId);
  // T3 Code may be busy as a turn ends (or the session not recorded yet): read again shortly, twice at most.
  if ((await offerCompanion(threadId)) === "unread" && attempt < 2)
    setTimeout(() => void turnEnded(threadId, attempt + 1), 5000 * (attempt + 1));
}

/** Replies held back because the owner was in the app or the open companion: offered again once they leave. */
const companionHeld = new Set<string>();
/** Times in a row each held reply couldn't be read. */
const heldMisses = new Map<string, number>();
/** The one waiting retry of offerHeld, and how many it has made since the owner last left. */
let heldRetry: ReturnType<typeof setTimeout> | undefined;
let heldTries = 0;
/**
 * The newest pass of offerHeld, moved on by a new pass and by any reply brought up (a turn's end too): an older pass
 * stops without reading or changing anything more, so it never replaces a newer reply.
 */
let heldPass = 0;
/** Offers run one at a time, each reading and deciding after the one before it is done, so none acts on an older read. */
let offerQueue: Promise<unknown> = Promise.resolve();

type Offer = "shown" | "held" | "nothing" | "unread" | "stale";

/**
 * Brings the companion up with this session's new reply, unless the owner is already looking at the app. `current`
 * says whether the caller still counts when its turn comes; "stale" when it doesn't, and nothing is read or changed.
 */
function offerCompanion(threadId: string, current?: () => boolean): Promise<Offer> {
  const offer = offerQueue.then(() => (current && !current() ? "stale" : offerNow(threadId)));
  offerQueue = offer.catch(() => undefined);
  return offer;
}

async function offerNow(threadId: string): Promise<Offer> {
  if (DEMO || !agentTarget()) return "nothing";
  const s = shownSessions(sessions.get()).find((x) => x.threadId === threadId);
  const shown = s ? await showThread(t3(), threadId, 60).catch(() => undefined) : undefined;
  // Not readable yet (T3 Code busy, or the session not recorded yet), or still settling: not a "nothing new", so the
  // turn's end is told again shortly (with the companion off too: the windows read it again then).
  const one = s && shown ? viewOf(s, shown) : undefined;
  if (!one || one.state === "working") return "unread";
  // Read: whatever happens to it now, a later hold counts its misses afresh.
  heldMisses.delete(threadId);
  if (!settings.get().companion) return "nothing";
  const pick = companionPick([one], companionShown);
  if (!pick) {
    companionHeld.delete(threadId);
    return "nothing";
  }
  // Not now, and not counted as shown: they're in the app (which marks it seen if they look), or in the opened
  // companion, maybe mid-reply. It is offered again when they leave (offerHeld).
  const busy = (main && !main.isDestroyed() && main.isFocused()) || (companion?.expanded && companionWin && !companionWin.isDestroyed());
  if (busy) {
    companionHeld.add(threadId);
    return "held";
  }
  companionHeld.delete(threadId);
  companionShown[pick.threadId] = pick.updatedAt;
  heldPass++;
  showCompanion(pick.threadId);
  return "shown";
}

/** The owner left the app or put the companion away: a reply held back meanwhile comes up now (the newest still new). */
async function offerHeld(retrying = false): Promise<void> {
  // One pass at a time: a new one (another blur, say) replaces a retry still waiting.
  if (heldRetry) clearTimeout(heldRetry);
  heldRetry = undefined;
  if (!retrying) heldTries = 0;
  const pass = ++heldPass;
  if (!settings.get().companion) {
    companionHeld.clear();
    heldMisses.clear();
    return;
  }
  let unread = false;
  for (const threadId of [...companionHeld].reverse()) {
    const outcome = await offerCompanion(threadId, () => pass === heldPass);
    if (outcome === "stale") return;
    // Its own reply brought up ends this pass below; anyone else's (or a newer pass) ends it here, uncounted.
    if (outcome !== "shown" && pass !== heldPass) return;
    if (outcome === "shown" || outcome === "held") break;
    if (outcome !== "unread") continue;
    // One that can't be read three times running (gone from T3 Code, say) is let go.
    const misses = (heldMisses.get(threadId) ?? 0) + 1;
    if (misses >= 3) {
      companionHeld.delete(threadId);
      heldMisses.delete(threadId);
    } else {
      heldMisses.set(threadId, misses);
      unread = true;
    }
  }
  // A newer one couldn't be read (T3 Code busy): try again shortly, even if an older one came up, twice at most.
  if (unread && heldTries < 2) {
    heldTries++;
    heldRetry = setTimeout(() => void offerHeld(true), 5000 * heldTries);
  }
}

/**
 * Web addresses open in the browser; T3 Code thread links open in T3 Code,
 * through its own t3code:// deep link. Nothing else. When the system can't
 * open a link, it goes on the clipboard and the window says so.
 */
async function openExternal(url: string): Promise<OpenResult> {
  return openLink(url, { open: (link) => hands.open(link), copy: (text) => hands.copy(text) });
}

/**
 * Shows a file or folder an agent run produced, selected in a Finder window.
 * Only paths "What you missed" listed are accepted, and each is checked again
 * (still there, still inside the home folder with symlinks followed). Nothing
 * is ever opened, so an app bundle or script a run named can't be launched.
 */
function reveal(path: string): void {
  const known =
    snapshot?.catchUp.produced.some((p) => p.kind !== "link" && p.target === path) ||
    snapshot?.items.some((i) => i.brief?.files.some((f) => f.target === path)) ||
    snapshot?.digests.some((d) => d.files?.some((f) => f.target === path)) ||
    (!DEMO && path === updateLog());
  if (!known || insideHome(path) !== path) return;
  hands.reveal(path);
}

function setLaunchAtLogin(on: boolean): void {
  settings.set({ ...settings.get(), launchAtLogin: on });
  if (app.isPackaged && !DEMO && !AGENT_TEST) app.setLoginItemSettings({ openAtLogin: on });
  updateTray();
  broadcast();
}

const PLANNER_SCOPES = ["planner:read", "planner:write"];
// Read the queue, plus the app's own small writes (hiding an integration). This token can't decide or answer: only
// this Mac's pass (main/pass.ts) and the approval page's session can.
const BACK_OFFICE_SCOPES = ["mirror:read", "mirror:write"];

async function startSignIn(service: ServiceName): Promise<{ ok: boolean; message?: string }> {
  if (DEMO) return { ok: true };
  const s = settings.get();
  const resource = service === "planner" ? s.plannerApi : s.backOffice ? `${s.backOffice.replace(/\/$/, "")}/v1` : "";
  if (!resource) {
    showMain({ settings: true });
    return { ok: false, message: "Add the address first." };
  }
  try {
    const grant = await signIn({
      resource,
      scopes: service === "planner" ? PLANNER_SCOPES : BACK_OFFICE_SCOPES,
      clientName: "Life Journey (this Mac)",
      // Unlike links in the window, a browser that doesn't open must stop sign-in
      // with a message, not leave it waiting on the loopback port until it times out.
      openBrowser: async (url) => {
        const link = openableLink(url);
        if (!link) throw new Error("The sign-in address isn't a web address.");
        await hands.signInBrowser(link).catch(() => {
          throw new Error("Couldn't open your browser for sign-in. Try again.");
        });
      },
    });
    // The back office token never carries more than read and write: no delete, nothing session-only.
    if (service === "backOffice") grant.scopes = grant.scopes.filter((sc) => BACK_OFFICE_SCOPES.includes(sc));
    tokens.set(service, grant);
    void refresh();
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "The sign-in didn't finish." };
  } finally {
    updateTray();
    broadcast();
  }
}

async function flushOutbox(): Promise<void> {
  const grant = tokens.get("planner");
  if (!canWritePlanner(grant) || !grant) return;
  const left = [];
  for (const item of outbox.get()) {
    try {
      await addPlannerItem(grant, item);
    } catch {
      left.push(item);
    }
  }
  outbox.set(left);
}

async function quickAdd(title: string, todayFlag: boolean): Promise<{ ok: boolean; queued: boolean; message?: string }> {
  const item = {
    key: randomUUID(),
    title: title.trim().slice(0, 200),
    date: todayFlag ? today() : null,
    createdAt: new Date().toISOString(),
  };
  if (!item.title) return { ok: false, queued: false, message: "Type something first." };
  if (DEMO) return { ok: true, queued: false };
  const grant = tokens.get("planner");
  if (grant && canWritePlanner(grant)) {
    try {
      await addPlannerItem(grant, item);
      void refresh();
      return { ok: true, queued: false };
    } catch {
      /* fall through to the outbox */
    }
  }
  outbox.set([...outbox.get(), item]);
  broadcast();
  return {
    ok: true,
    queued: true,
    message:
      grant && canWritePlanner(grant)
        ? "Saved here; it'll reach the planner when it's back online."
        : "Saved on this Mac. Sign in to the planner with write access to send it.",
  };
}

async function markDone(id: string): Promise<void> {
  const item = snapshot?.items.find((i) => i.id === id);
  const l = local.get();
  l.done[id] = snapshot?.day ?? today();
  delete l.later[id];
  local.set(l);
  recompute();
  // Done on a planner task also completes it in the planner when allowed, but only
  // once the Undo window has passed, so Undo never has to reopen it remotely.
  const grant = tokens.get("planner");
  if (!DEMO && item?.planner && grant && canWritePlanner(grant)) {
    const target = item.planner;
    clearTimeout(pendingComplete.get(id)?.timer);
    const send = async () => {
      pendingComplete.delete(id);
      try {
        await completePlannerItem(grant, target.id, target.version);
      } catch {
        /* the local mark still holds; the next refresh shows the truth */
      }
    };
    pendingComplete.set(id, { timer: setTimeout(() => void send(), UNDO_WINDOW_MS), send });
  }
}

/** A little longer than the window's Undo toast (5 s). */
const UNDO_WINDOW_MS = 6_000;
const pendingComplete = new Map<string, { timer: ReturnType<typeof setTimeout>; send: () => Promise<void> }>();

/** On quit, send the completions still waiting out their Undo window. */
async function flushPendingCompletions(): Promise<void> {
  const waiting = [...pendingComplete.values()];
  for (const p of waiting) clearTimeout(p.timer);
  await Promise.allSettled(waiting.map((p) => p.send()));
}

function markLater(id: string): void {
  const l = local.get();
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(6, 0, 0, 0);
  l.later[id] = tomorrow.toISOString();
  local.set(l);
  recompute();
}

function undo(id: string): void {
  const pending = pendingComplete.get(id);
  if (pending) {
    clearTimeout(pending.timer);
    pendingComplete.delete(id);
  }
  const l = local.get();
  delete l.done[id];
  delete l.later[id];
  local.set(l);
  recompute();
}

// ------------------------------------------------------------------ IPC

const Str = z.string().max(2000);
const ConnectionsInput = z.object({ plannerApi: Str, plannerPage: Str, backOffice: Str });
const ServiceInput = z.enum(["planner", "backOffice"]);
const ReplyKey = z.string().min(1).max(200);
const ArrivalInput = z.enum(["card", "receipt", "number", "off"]);

/** The app's own pages, the only senders the bridge answers. */
const OUR_PAGES = new Set(
  ["index.html", "quickadd.html", "arrival.html", "companion.html"].map((name) => pathToFileURL(join(RENDERER, name)).href),
);

function fromOurPage(e: IpcMainInvokeEvent): boolean {
  const raw = e.senderFrame?.url;
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "file:" && OUR_PAGES.has(`file://${u.host}${u.pathname}`);
  } catch {
    return false;
  }
}

function handle(channel: string, fn: (...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, (e, ...args) => {
    if (!fromOurPage(e)) throw new Error("Refused");
    return fn(...args);
  });
}

const httpsOrEmpty = (s: string) => {
  const t = s.trim().replace(/\/$/, "");
  if (!t) return "";
  const u = new URL(t);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")))
    throw new Error("Use an https address.");
  return u.toString().replace(/\/$/, "");
};

const MergeInput = z.object({
  repo: z.string().max(201),
  number: z.number().int().positive(),
  head: z.string().regex(/^[0-9a-f]{40}$/),
});
const ThreadIdInput = z.string().regex(THREAD_ID_PATTERN);
const AgentInput = z.object({
  project: z.string().trim().max(1000),
  provider: z
    .string()
    .trim()
    .regex(/^(?:[A-Za-z0-9][A-Za-z0-9_.-]{0,79})?$/),
  model: z
    .string()
    .trim()
    .regex(/^(?:[A-Za-z0-9][A-Za-z0-9_.:\/-]{0,119})?$/),
});
const Slug = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);

/**
 * The owner pressed Merge. The confirm dialog belongs to main, not the page,
 * so only a person at this Mac can say yes; mergePull re-reads the pull
 * request and pins the merge to the commit they saw.
 */
async function merge(ask: MergeAsk): Promise<MergeOutcome> {
  // The demo shows what a merge looks like without merging anything.
  if (DEMO) return { ok: true, message: `Merged ${ask.repo} #${ask.number} (demo: nothing was really merged).` };
  if (!settings.get().github) return { ok: false, message: "Turn on GitHub in Connections first." };
  const bin = findGitHub();
  if (!bin) return { ok: false, message: "Install the GitHub CLI (gh) and sign in to merge from here." };
  const out = await mergePull(ghRunner(bin), ask, async ({ message, detail }) => {
    const opts = { type: "question" as const, buttons: ["Cancel", "Merge"], defaultId: 0, cancelId: 0, message, detail };
    const parent = main && !main.isDestroyed() ? main : undefined;
    return (await hands.ask(parent, opts)) === 1;
  });
  if (out.ok) void refresh();
  return out;
}

function registerIpc(): void {
  handle("la:getState", () => state());
  handle("la:refresh", () => refresh());
  handle("la:done", (id) => markDone(z.string().max(300).parse(id)));
  handle("la:later", (id) => markLater(z.string().max(300).parse(id)));
  handle("la:undo", (id) => undo(z.string().max(300).parse(id)));
  handle("la:open", (url) => openExternal(Str.parse(url)));
  handle("la:reveal", (path) => reveal(Str.parse(path)));
  handle("la:markSeen", () => {
    const ok = markSeenUpTo();
    broadcast();
    return ok;
  });
  handle("la:setGithub", (on) => {
    settings.set({ ...settings.get(), github: z.boolean().parse(on) });
    void refresh();
  });
  handle("la:setPinned", (on) => setPinned(z.boolean().parse(on)));
  handle("la:setLaunchAtLogin", (on) => setLaunchAtLogin(z.boolean().parse(on)));
  handle("la:saveConnections", (raw) => {
    const c = ConnectionsInput.parse(raw);
    const prev = settings.get();
    const next = {
      ...prev,
      plannerApi: httpsOrEmpty(c.plannerApi),
      plannerPage: httpsOrEmpty(c.plannerPage),
      backOffice: httpsOrEmpty(c.backOffice),
    };
    if (AGENT_TEST && [next.backOffice, next.plannerApi].some((a) => a && !isLocalAddress(a)))
      throw new Error("Agent test mode only talks to a back office on this machine.");
    // A changed address invalidates the token issued for the old one.
    if (next.plannerApi !== prev.plannerApi) tokens.set("planner", undefined);
    if (next.backOffice !== prev.backOffice) {
      tokens.set("backOffice", undefined);
      tokens.setPass(undefined);
    }
    settings.set(next);
    broadcast();
    void refresh();
  });
  handle("la:signIn", (s) => startSignIn(ServiceInput.parse(s)));
  handle("la:signOut", (s) => {
    const svc: Service = ServiceInput.parse(s);
    if (!DEMO) tokens.set(svc, undefined);
    void refresh();
  });
  handle("la:reply", async (briefId, key, raw, rawIds) => {
    const id = z.string().min(1).max(200).parse(briefId);
    const k = ReplyKey.parse(key);
    const reply = ReplySchema.parse(raw);
    const now = new Date();
    let images: string[];
    try {
      images = attachmentPaths(attachDir(), AttachIds.parse(rawIds));
    } catch (e) {
      return { ok: false, message: e instanceof AttachmentError ? e.message : "Couldn't attach those images." };
    }
    if (handOff() === "t3code") return talkItThrough(id, k, reply, now, images);
    try {
      if (!DEMO) writeReply(settings.get().repliesDir, reply, now, homedir(), images);
      sent.add(k, now.toISOString());
      broadcast();
      return {
        ok: true,
        message:
          reply.kind === "plan" ? "Saved to your plan. The next brief reads it." : "Saved for your next brief, like a reply in the thread.",
      };
    } catch (e) {
      return { ok: false, message: e instanceof ReplyError ? e.message : "Couldn't save the reply. Reply in the brief's thread instead." };
    }
  });
  handle("la:chooseRepliesDir", async () => {
    const parent = main && !main.isDestroyed() ? main : undefined;
    const opts = {
      title: "Where your morning and night routines read replies",
      properties: ["openDirectory" as const, "createDirectory" as const],
    };
    const dir = await hands.pickFolder(parent, opts);
    if (!dir) return;
    const inside = insideHome(dir);
    if (!inside) throw new Error("Choose a folder inside your home folder.");
    settings.set({ ...settings.get(), repliesDir: inside });
    broadcast();
  });
  handle("la:setArrival", (style) => {
    settings.set({ ...settings.get(), arrival: ArrivalInput.parse(style) });
    broadcast();
  });
  handle("la:getArrival", () => (arrival ? { arrival, style: arrivalStyle() } : null));
  handle("la:openBrief", (id) => {
    dismissArrival(false);
    showMain({ brief: z.string().max(200).parse(id) });
  });
  handle("la:dismissArrival", () => dismissArrival(true));
  handle("la:briefRead", (id) => briefRead(z.string().max(200).parse(id)));
  handle("la:mergePull", (ask) => merge(MergeInput.parse(ask)));
  handle("la:doIt", (id) => doIt(z.string().max(300).parse(id)));
  handle("la:decideProposal", (raw) => decideProposal(raw));
  handle("la:answerRun", (raw) => answerRun(raw));
  handle("la:hideIntegration", (appId, hidden) => hideIntegration(appId, hidden));
  handle("la:askItem", (raw) => askItem(raw, false));
  handle("la:replyItem", (raw) => askItem(raw, true));
  handle("la:itemContext", (raw) => contextFor(raw));
  handle("la:messageProposal", (id, text) =>
    messageProposal(
      z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,80}$/)
        .parse(id),
      z.string().trim().min(1).max(1000).parse(text),
    ),
  );
  handle("la:openOwnerPage", () => showOwnerPage());
  handle("la:approvalSignOut", async () => {
    const origin = settings.get().backOffice;
    if (origin && !DEMO) await signOutOfApprovalPage(origin);
    broadcast();
  });
  handle("la:sessions", () => listSessions());
  handle("la:session", (id) => oneSession(ThreadIdInput.parse(id)));
  handle("la:sessionSend", (id, text, ids) =>
    sendInSession(ThreadIdInput.parse(id), z.string().trim().max(8000).parse(text), AttachIds.parse(ids)),
  );
  handle("la:attach", (raw) => {
    try {
      const saved = saveAttachment(attachDir(), z.instanceof(Uint8Array).parse(raw));
      return { ok: true, id: saved, path: join(attachDir(), saved) };
    } catch (e) {
      return { ok: false, message: e instanceof AttachmentError ? e.message : "Couldn't attach that image." };
    }
  });
  // Seen only when the window asking is on screen and in front: a conversation left open in a
  // window in the background keeps its new reply new, so the companion can bring it up.
  // The tour. Every argument is parsed again in tour.ts.
  handle("la:tourEngines", () => tour.checkEngines());
  handle("la:tourLookAgain", () => tour.lookAgain());
  handle("la:tourWelcome", (show) => tour.welcome(z.boolean().parse(show)));
  handle("la:tourAway", () => tour.away());
  handle("la:tourResume", () => tour.resume());
  handle("la:tourStep", (step, state) => tour.step(step, state));
  handle("la:tourSignIn", (engine) => tour.signIn(engine));
  handle("la:tourFolder", () => tour.chooseFolder());
  handle("la:tourUseAi", (engine) => tour.useAi(engine));
  handle("la:tourConnect", (appId) => tour.connect(appId));
  handle("la:tourCheckApps", () => tour.checkApps());
  handle("la:tourAbout", (answers) => tour.about(answers));
  handle("la:tourTeach", (rule) => tour.teach(rule));
  handle("la:tourProof", () => tour.proof());
  handle("la:tourBrief", () => tour.brief());
  handle("la:tourReplay", () => replayTour());
  ipcMain.handle("la:sessionSeen", (e, id) => {
    if (!fromOurPage(e)) throw new Error("Refused");
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w && w.isVisible() && w.isFocused()) markSessionSeen(ThreadIdInput.parse(id));
  });
  handle("la:setAgent", (raw) => {
    const a = AgentInput.parse(raw);
    const expanded = a.project.replace(/^~(?=\/|$)/, homedir());
    const project = expanded ? insideHome(expanded) : "";
    if (project === undefined) throw new Error("Choose a folder inside your home folder.");
    settings.set({ ...settings.get(), agentProject: project, agentProvider: a.provider, agentModel: a.model });
    broadcast();
  });
  handle("la:getCompanion", async () => {
    if (!companion) return null;
    return { session: await oneSession(companion.threadId), expanded: companion.expanded };
  });
  handle("la:companionExpand", (on) => expandCompanion(z.boolean().parse(on)));
  handle("la:companionOpen", () => {
    const id = companion?.threadId;
    closeCompanion();
    showMain(id ? { session: id } : undefined);
  });
  handle("la:companionClose", () => closeCompanion());
  handle("la:setCompanion", (on) => {
    settings.set({ ...settings.get(), companion: z.boolean().parse(on) });
    if (!settings.get().companion) closeCompanion();
    broadcast();
  });
  handle("la:setDoIt", (how) => {
    settings.set({ ...settings.get(), doIt: z.enum(HAND_OFFS).parse(how) });
    broadcast();
  });
  handle("la:copyRoutinePrompt", (agent, routine) => hands.copy(routineStartPrompt(Slug.parse(agent), Slug.parse(routine))));
  handle("la:runUpdate", (version) =>
    runUpdate(
      z
        .string()
        .regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/)
        .parse(version),
    ),
  );
  handle("la:dismissUpdate", () => {
    updateResult = undefined;
    broadcast();
  });
  handle("la:quickAdd", (title, t) => quickAdd(Str.parse(title), z.boolean().parse(t)));
  handle("la:closeQuickAdd", () => quick?.hide());
}

// ------------------------------------------------------------ lifecycle

let quitting = false;
app.on("before-quit", (e) => {
  // Quitting with the window open counts as having looked, like closing it.
  if (!quitting && main && !main.isDestroyed() && main.isVisible() && shownAt && Date.now() - shownAt > 5_000) markSeenUpTo();
  quitting = true;
  if (pendingComplete.size === 0) return;
  e.preventDefault();
  void flushPendingCompletions().finally(() => app.quit());
});
app.on("second-instance", () => showMain());
app.on("activate", () => showMain());
app.on("window-all-closed", () => {
  /* stay in the menu bar */
});
app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  // The held turns' processes end with the app; the sessions go on in T3 Code.
  releaseHeldTurns();
});

// Pictures and sound in a brief's A2UI view load from the app's own scheme, which main serves after its checks.
registerMediaScheme();

app.whenReady().then(async () => {
  // No window may ask for the camera, location, notifications or anything else.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  handleMedia(session.defaultSession, testHands ? (url) => testHands.note({ kind: "blocked", url }) : undefined);
  if (AGENT_TEST) {
    keepOnThisMachine(session.defaultSession);
    // No Dock icon and no menu bar: the copy runs in the background.
    app.setActivationPolicy("accessory");
    app.dock?.hide();
  }
  registerIpc();
  // Launch at login named the app under its old name; it now names this one.
  if (ADOPTED.kind !== "none" && ADOPTED.kind !== "skipped" && app.isPackaged && settings.get().launchAtLogin)
    app.setLoginItemSettings({ openAtLogin: true });
  copyAttachments(formerAttachmentsFolder(app.getPath("userData")), attachDir());
  pruneAttachments(attachDir());
  pruneFormerAttachments(formerAttachmentsFolder(app.getPath("userData")));
  showLastUpdateOnce();
  // Briefs keep one conversation; tidy a list saved before that (the threads stay in T3 Code).
  if (!DEMO) {
    const saved = sessions.get();
    const tidy = oneBriefSession(saved);
    if (tidy.some((x, i) => x !== saved[i])) sessions.set(tidy);
  }

  // Agent test mode leaves the owner's menu bar alone.
  tray = AGENT_TEST ? null : new Tray(trayIcon());
  tray?.setIgnoreDoubleClickEvents(true);
  tray?.on("click", popUpTrayMenu);
  tray?.on("right-click", popUpTrayMenu);
  recompute();

  const s = settings.get();
  // Agent test mode never takes the owner's quick-add shortcut.
  if (!AGENT_TEST && !globalShortcut.register(s.hotkey, showQuickAdd)) console.warn("Quick-add shortcut is taken by another app.");

  // On wake the old socket is likely dead: reconnect, and the feed's versions say what moved while asleep (the planner and
  // GitHub come along). The network often isn't back yet; the feed keeps trying until it is. Without a feed (an older
  // back office), refresh now and again shortly, so a missed brief starts within a minute.
  const afterWake = () => {
    staleSince = Date.now();
    if (feed.state === "live" || feed.state === "connecting") return feed.restart();
    void refresh();
    setTimeout(() => void refresh(), 30_000);
  };
  powerMonitor.on("resume", afterWake);
  powerMonitor.on("unlock-screen", afterWake);

  if (CHECK_ARRIVAL) {
    await refresh();
    const ok = await checkArrival({
      arrive: (style, slot) => {
        shotStyle = style;
        const d = view?.snapshot.digests.find((x) => x.slot === slot);
        if (!d) return false;
        arrival = arrivalFor(d, new Date());
        showArrival(false);
        return true;
      },
      getArrival: () => arrivalWin,
      readInWindow: () => arrival && briefRead(arrival.digestId),
      lastDismiss: () => lastDismiss,
      resetDismiss: () => (lastDismiss = null),
    });
    quitting = true;
    app.exit(ok ? 0 : 1);
    return;
  }

  if (SCREENSHOTS) {
    await refresh();
    await takeScreenshots({
      outDir: SHOTS_DIR,
      showMain,
      setPinned,
      showQuickAdd,
      getMain: () => main,
      getQuick: () => quick,
      getTray: () => tray,
      trayMenu,
      briefIds: () => view?.snapshot.digests.map((x) => x.id) ?? [],
      arrive: (style) => {
        shotStyle = style;
        const d = view?.snapshot.digests[0];
        if (!d) return;
        arrival = arrivalFor(d, new Date());
        showArrival(false);
      },
      getArrival: () => arrivalWin,
      companion: (expanded) => showCompanion("demo-landing", expanded),
      getCompanion: () => companionWin,
      closeCompanion,
      markAllDone: () => {
        const l = local.get();
        for (const i of view?.ranked ?? []) if (i.group === "needs-you") l.done[i.id] = view?.snapshot.day ?? today();
        local.set(l);
        recompute();
      },
    });
    quitting = true;
    app.quit();
    return;
  }

  // First launch, or nothing set up yet: the window opens so there's something to see, once the first refresh is in.
  const atLogin = app.getLoginItemSettings().wasOpenedAtLogin;
  const showAtLaunch = DEMO || !s.backOffice || !atLogin;
  // Held until the window reveals (showMain below), so a refresh before it's on screen holds the missed brief too;
  // never longer than a launch could take, and not at all if the launch refresh fails.
  // For as long as the launch refresh takes (every source in it has its own timeout, and gh alone may take 40 s),
  // then a short deadline for the window to reveal; a refresh that throws ends it at once.
  windowComingUntil = showAtLaunch ? Number.POSITIVE_INFINITY : 0;
  try {
    // Listen first, so a write during the launch load still arrives as a push.
    if (!DEMO) {
      feed.follow(tokens.get("backOffice"));
      await feed.firstVersions();
    }
    await refresh();
  } catch (e) {
    windowComingUntil = 0;
    throw e;
  }
  if (showAtLaunch) windowComingUntil = Date.now() + WINDOW_COMING_MAX_MS;
  // What comes due as time passes, checked locally every minute (tick, above).
  setInterval(tick, 60_000);
  // Who is signed in to which engine shows only in the tour's first step; look only while it can show.
  if (!tourFinished(savedTour())) void tour.checkEngines();
  if (showAtLaunch) showMain();
});
