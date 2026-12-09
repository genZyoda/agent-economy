// The window: one live queue. A day strip across the top, the apps rail, the
// ranked triage list (new since you last looked is marked, and finished work
// sits in a "since you last looked" strip above it), and a detail pane that
// holds everything needed to decide. The morning and night briefs open as a
// reading view over it. Plain DOM, no framework. Every string from a service
// is escaped before it reaches innerHTML; there are no inline styles or
// scripts (the CSP forbids both), so positions are set through the CSSOM.
import { blockAnchor, blockClick, chartSlot, feedHtml, mountBlocks, symbolsIn } from "./blocks.ts";
import { morphChildren, syncAttributes } from "./morph.ts";
import type { DecisionBrief, Proposal } from "../shared/briefs.ts";
import { keepDecidedInbox, messageTarget, proposalsShown } from "../shared/decide.ts";
import { askItemOf, askSessionsFor, isBusy, type AskItem } from "../shared/ask.ts";
import type { ContextView } from "../shared/context.ts";
import { STATE_NAMES } from "../shared/sessions.ts";
import { catchUpView, type CatchUpView, type PullRequest } from "../shared/catchup.ts";
import { age, longDay, minutesOf } from "../shared/dates.ts";
import { questionParts, readingMinutes, type Digest, type Section } from "../shared/digest.ts";
import { readerBlocks, rich, richFaithful, richStart } from "../shared/draw.ts";
import { inlinesToHtml, type MdBlock } from "../shared/markdown.ts";
import type { AppState, LifeJourneyApi } from "../shared/ipc.ts";
import { sourceName } from "../shared/catalog.ts";
import { shortSha } from "../shared/merge.ts";
import { HAND_OFF_NAMES, HAND_OFFS } from "../shared/doit.ts";
import { setupComments } from "./comments.ts";
import { panelHtml, type PanelState } from "./sessions.ts";
import { pendingFor, stillPending } from "../shared/chat.ts";
import { mergeTarget } from "../shared/briefs.ts";
import { AGENTS, PLANNER, TIER_NAMES, type DayEvent, type QueueItem, type SourceId } from "../shared/model.ts";
import type { Reply } from "../shared/replies.ts";
import { logo, paneClass } from "./logos.ts";
import { ICON_DATA_URI } from "../shared/icons.ts";
import { attachFiles, carriesFiles, chipsHtml, imageFiles, type Attached } from "./attach.ts";
import { withAttachments } from "../shared/attachments.ts";
import { back, canBack, canForward, forward, here, settle, startNav, visit, type Nav, type Place } from "../shared/history.ts";
import { applySplit, handleHtml, paneOpen, setupSplit } from "./split.ts";
import { markdownHtml } from "../shared/markdown.ts";
import { composerKey, livePreview, sendable, syncComposer, syncComposers } from "./composer.ts";
import { follow, isPinned, pinToBottom } from "./follow.ts";
import { agentsViewHtml, boardHtml, loadStandup, playScene, reducedMotion, scenePlaying, skipScene, standup } from "./standup.ts";
import { boardModel, introMode, introSeenKey, type BoardModel, type BoardSlot } from "../shared/standup.ts";
import { afterTourRender, setupTour, tourButton, tourCard, tourClick, tourKey, tourOpen, tourOverlay } from "./tour.ts";

declare global {
  interface Window {
    lifeJourney: LifeJourneyApi;
  }
}

const api = window.lifeJourney;
const root = document.getElementById("app");

type Folder = SourceId; // "all" or a source slug
interface Ui {
  folder: Folder;
  /** Whether the Hidden list (removed integrations, each with Restore) is open. */
  hiddenOpen?: boolean;
  sel?: string;
  calendar: boolean;
  settings: boolean;
  sheet: boolean;
  /** The brief open in the reading view. */
  brief?: string;
  /** The Agents view (the board on its own) is open. */
  board?: boolean;
  sinceOpen: boolean;
  toast?: { text: string; undo?: string };
  message?: string;
  drafts: Record<string, string>;
  sending: Record<string, boolean>;
  /** Merges pressed in this window, by "repo#number": in progress, or how they ended. */
  merges: Record<string, { busy: boolean; ok?: boolean; message?: string }>;
  /** Proposals pressed in this window, by inbox id: in progress, or how they ended. */
  decisions: Record<string, { busy?: "approve" | "reject"; status?: "approved" | "rejected"; message?: string }>;
  /** Decided proposals, kept on screen where they were after a refresh drops them. */
  decided: Record<string, Proposal>;
  /** The inbox item as last drawn: once its last proposal is decided, its pane stays up showing the results. */
  inbox?: QueueItem;
  /** When the inbox was last drawn with open work, and when the owner last decided one here, on one counter (nextOrder). */
  inboxSeenAt?: number;
  decidedAt?: number;
  /** Proposal cards with their message box open, and what sending said. */
  propMsg: Record<string, { open: boolean; busy?: boolean; ok?: boolean; message?: string }>;
  /** Planner tasks handed to an agent from this window: id -> what happened. */
  handed: Record<string, string>;
  /** Comments on highlighted passages, per brief, waiting to be sent together. */
  comments: Record<string, { quote: string; text: string }[]>;
  /** The Sessions panel: conversations started from here, and the open one. */
  agent: PanelState;
  /** Images dropped or pasted into a message box, per box (its draft key), until it's sent. */
  attached: Record<string, Attached[]>;
  /** The update row: release notes open, Update pressed and waiting on main, and what it said. */
  update: { notes: boolean; busy: boolean; message?: string };
  /** Ask on an item, by "kind:id": its box open, sending, and what sending said. */
  ask: Record<string, { open: boolean; busy?: boolean; ok?: boolean; message?: string }>;
  /** An item's full context, by "kind:id": shown or not, loading, loaded, or why it didn't. */
  ctx: Record<string, { open: boolean; loading?: boolean; view?: ContextView; message?: string }>;
  /** A run's answer box, by run id: sending, and what sending said. */
  /** sentFor: the run version the sent answer was written for; a run asked again since shows the box afresh. */
  answers: Record<string, { busy?: boolean; ok?: boolean; message?: string; sentFor?: string }>;
  /** Each run answer draft's run version: the one on screen when the owner started typing it. */
  answerBase: Record<string, string>;
}

let st: AppState | null = null;
const ui: Ui = {
  folder: "all",
  calendar: false,
  settings: false,
  sheet: false,
  sinceOpen: false,
  drafts: {},
  sending: {},
  merges: {},
  decisions: {},
  decided: {},
  propMsg: {},
  handed: {},
  comments: {},
  agent: { open: false, list: [], pending: {} },
  attached: {},
  update: { notes: false, busy: false },
  ask: {},
  ctx: {},
  answers: {},
  answerBase: {},
};
let toastTimer: number | undefined;
/** One counter for ordering what happened in this window: two events never tie, as clock times can. */
let order = 0;
const nextOrder = () => ++order;

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c] ?? c);
/** An app's mark: its own icon when one was found (a data URI main checked; checked again here), else the built-in one or a letter. */
const lg = (id: string, icon = st?.view.snapshot.status.integrations?.[id]?.icon) =>
  icon && ICON_DATA_URI.test(icon)
    ? `<span class="lg"><img src="${esc(icon)}" alt=""></span>`
    : `<span class="lg">${logo(id, Number(st?.view.snapshot.day.slice(8, 10)) || undefined)}</span>`;

/** Where the owner disconnects a claude.ai connector for real: this app can only hide one. */
const CLAUDE_CONNECTORS = "https://claude.ai/settings/connectors";

/** The hover button that removes an integration from the rail and the briefs. */
const hideButton = (id: string, name: string) =>
  `<button class="aphide" data-hide="${esc(id)}" title="Remove ${esc(name)} from Life Journey and your briefs. It only hides it: it stays connected in your harness." aria-label="Remove ${esc(name)}">×</button>`;

const folders = (): Folder[] => ["all", ...(st?.view.snapshot.sources ?? [])];
const integrationsNow = () => st?.view.snapshot.status.integrations ?? {};
const folderName = (f: Folder) => (f === "all" ? "All apps" : (integrationsNow()[f]?.name ?? sourceName(f)));
const ago = (iso: string) => `${age(iso, new Date())} ago`.replace("just now ago", "just now");
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const homeTilde = (p: string) => p.replace(/^\/Users\/[^/]+/, "~");

// -------------------------------------------------------------- helpers

function sourceState(f: Folder): string {
  if (!st) return "unavailable";
  const s = st.view.snapshot.status;
  if (f === "all") return "ok";
  if (f === AGENTS) return s.backOffice.state;
  // GitHub read through the gh CLI, when it's on, is what fills its folder; a GitHub connector only names it.
  if (f === "github" && st.connections.github) return st.view.snapshot.catchUp.github.state;
  const integration = s.integrations?.[f];
  if (integration) return integration.state;
  if (f === "github") return st.view.snapshot.catchUp.github.state;
  return s.connectors[f]?.state ?? (s.backOffice.state === "ok" ? "ok" : s.backOffice.state);
}
const connected = (f: Folder) => sourceState(f) === "ok";

function openItems(): QueueItem[] {
  if (!st) return [];
  return st.view.ranked.filter((i) => ui.folder === "all" || i.source === ui.folder);
}

function countFor(f: Folder): number {
  if (!st) return 0;
  return f === "all" ? st.view.count : (st.view.countBySource[f] ?? 0);
}

function nowLabel(): string {
  const d = new Date();
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The first look shows the last four hours. */
function sinceIso(): string {
  return st?.lastSeenAt ?? new Date(Date.now() - 4 * 3_600_000).toISOString();
}
const isNew = (iso: string) => !!st && iso >= sinceIso();

function since(): CatchUpView {
  const empty = { runs: [], pulls: [], merges: [], deploys: [], produced: [], inboxPending: 0, github: { state: "ok" as const } };
  return catchUpView(st?.view.snapshot.catchUp ?? empty, sinceIso());
}

const digests = (): Digest[] => st?.view.snapshot.digests ?? [];
const todaysBrief = (slot: "morning" | "night") => digests().find((d) => d.slot === slot && d.day === st?.view.snapshot.day);

function link(url: string | undefined, label: string, cls = ""): string {
  return url ? `<button class="lnk ${cls}" data-open="${esc(url)}">${esc(label)} ↗</button>` : "";
}

// ---------------------------------------------------------------- parts

function ring(): string {
  if (!st) return "";
  const left = st.view.count;
  const cleared = st.view.clearedToday;
  const total = left + cleared;
  const f = total === 0 ? 1 : cleared / total;
  const c = 2 * Math.PI * 14;
  return `<svg class="ring" viewBox="0 0 34 34" aria-hidden="true"><circle cx="17" cy="17" r="14" fill="none" class="ring-track" stroke-width="4"/><circle class="ring-fill" cx="17" cy="17" r="14" fill="none" stroke-width="4" stroke-dasharray="${(c * f).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 17 17)" stroke-linecap="round"/></svg>`;
}

function briefButtons(): string {
  const out: string[] = [];
  for (const slot of ["morning", "night"] as const) {
    const d = todaysBrief(slot);
    if (d)
      out.push(
        `<button class="bb ${slot}" data-brief="${esc(d.id)}" title="${esc(d.title)}"><span>${slot === "morning" ? "☀" : "☾"}</span>${slot === "morning" ? "Morning brief" : "Night brief"}${isNew(d.createdAt) ? "<em>new</em>" : ""}</button>`,
      );
  }
  if (!out.length && digests()[0]) {
    const d = digests()[0];
    if (d) out.push(`<button class="bb" data-brief="${esc(d.id)}">Last brief</button>`);
  }
  return out.length ? `<div class="briefs">${out.join("")}</div>` : "";
}

function sessionsButton(): string {
  if (!st || st.doIt !== "t3code") return "";
  const waiting = ui.agent.list.filter((s) => s.state === "waiting").length;
  const unread = ui.agent.list.filter((s) => s.unread).length;
  return `<button class="tool ${ui.agent.open ? "on" : ""}" data-act="agent" title="Conversations you started from here">Sessions${waiting ? ` <em class="ss-badge">${waiting}</em>` : unread ? ' <em class="ss-badge dot"></em>' : ""}</button>`;
}

function top(): string {
  if (!st) return "";
  const n = st.view.count;
  return `<header class="top">
    ${navButtons()}
    <h1>${esc(longDay(st.view.snapshot.day))}</h1>
    ${tourButton()}
    ${briefButtons()}
    <div class="zero" title="FYI, finished work and reading never count">${ring()}<span>${n ? `${n} to zero` : st.view.snapshot.status.backOffice.state === "ok" ? "Inbox zero" : "Not connected"}</span></div>
    <div class="tools">
      <button class="tool" data-act="refresh" title="Refresh (⌘R)" aria-label="Refresh"><span class="${st.refreshing ? "spin" : ""}">↻</span></button>
      <button class="tool ${st.pinned ? "on" : ""}" data-act="pin" title="${st.pinned ? "Stop floating" : "Float on top of other windows"}">${st.pinned ? "Unpin" : "Pin"}</button>
      ${sessionsButton()}
      ${agentsButton()}
      <button class="tool" data-act="settings" title="Connections and settings" aria-label="Connections">Connections</button>
    </div>
  </header>`;
}

// ----------------------------------------------------------- agents board

/** The scene just dissolved into the board: its entrance plays once. */
let boardArriving = false;
let arriveTimer: number | undefined;
/** The brief the scene last played for; opening another (or the same one again later) plays it again. */
let introFor: string | undefined;

function agentsButton(): string {
  const n = standup.data ? standup.data.view.counts.waiting + standup.data.view.counts.inboxPending : 0;
  return `<button class="tool ${ui.board ? "on" : ""}" data-act="agents" title="Your agents: blocked by you, needs review, in progress, done">Agents${
    n ? ` <em class="ss-badge">${n}</em>` : ""
  }</button>`;
}

const modelFor = (slot: BoardSlot): BoardModel | undefined => (standup.data ? boardModel(standup.data, slot, new Date()) : undefined);

function agentsView(): string {
  const at = standup.at ? new Date(standup.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  return agentsViewHtml(modelFor("now"), standup, at, boardArriving);
}

/**
 * The top of a brief: once the standup has loaded, the date line and the board scroll away above a slim sticky
 * header (the board is too tall to pin over the brief); until then, the brief's own sticky header with its greeting.
 */
function briefTop(d: Digest, kick: string, rest: string): string {
  const m = modelFor(d.slot);
  if (!m) return `<header class="rh">${kick}<h1>${d.slot === "morning" ? "Good morning." : "Good evening."}</h1>${rest}</header>`;
  return `<div class="rtop">${kick}${boardHtml(m, { arriving: boardArriving, replay: true })}</div><header class="rh slim">${rest}</header>`;
}

function arrive(): void {
  boardArriving = !reducedMotion();
  render();
  window.clearTimeout(arriveTimer);
  arriveTimer = window.setTimeout(() => {
    boardArriving = false;
    render();
  }, 1800);
}

function seenToday(key: string): boolean {
  try {
    const was = localStorage.getItem(key) === "1";
    localStorage.setItem(key, "1");
    return was;
  } catch {
    return false;
  }
}

function playStandup(slot: BoardSlot, mode: "full" | "quick"): void {
  const data = loadStandup(api, render).then((d) => (d ? boardModel(d, slot, new Date()) : undefined));
  void playScene({ data, mode, slot, onDissolve: arrive, onDone: () => undefined });
}

/** Opening a brief plays the standup: the full show the first time that brief opens today, the quick one after. */
function maybeIntro(): void {
  if (!st || tourOpen() || ui.brief === introFor) return;
  introFor = ui.brief;
  const d = ui.brief ? digests().find((x) => x.id === ui.brief) : undefined;
  if (!d) {
    if (!ui.brief && scenePlaying()) skipScene();
    return;
  }
  const mode = introMode(reducedMotion(), seenToday(introSeenKey(st.view.snapshot.day, d.id)));
  if (mode === "none") return void loadStandup(api, render);
  playStandup(d.slot, mode);
}

function openAgents(on: boolean): void {
  ui.board = on;
  if (on) {
    ui.calendar = false;
    ui.settings = false;
    void loadStandup(api, render);
  }
  render();
}

/** An item on the board that lives in the queue (an answer box, the inbox): select it there, whatever folder was open. */
function focusFromBoard(id: string): void {
  if (!st?.view.ranked.some((q) => q.id === id)) return showToast("That isn't in your queue any more. Refresh to see the latest.");
  ui.board = false;
  ui.brief = undefined;
  ui.folder = "all";
  ui.sel = id;
  ui.sheet = compactMode();
  render();
}

function navButtons(): string {
  const b = !!nav && canBack(nav);
  const f = !!nav && canForward(nav);
  return `<div class="nav"><button class="navb" data-act="back" title="Back (⌘[)" aria-label="Back" ${b ? "" : "disabled"}>‹</button><button class="navb" data-act="forward" title="Forward (⌘])" aria-label="Forward" ${f ? "" : "disabled"}>›</button></div>`;
}

function dayStrip(): string {
  if (!st) return "";
  const evs = st.view.snapshot.events;
  const now = minutesOf(nowLabel());
  const chips = evs
    .map((e) => {
      const past = minutesOf(e.time) + e.minutes < now;
      return `<button class="ev ${past ? "past" : ""}" data-cal="1" title="${esc(e.title)}"><b>${esc(e.time)}</b>${lg(e.source)}<span>${esc(e.title)}</span></button>`;
    })
    .join("");
  const empty = `<span class="quiet">Nothing timed today</span>`;
  return `<div class="day"><span class="now">NOW ${esc(nowLabel())}</span>${chips || empty}<button class="opencal" data-cal="1">Open calendar</button></div>`;
}

function railFolders(): string {
  return folders()
    .filter(connected)
    .map((f) => {
      const c = countFor(f);
      const row = `<button class="ap ${ui.folder === f ? "on" : ""}" data-folder="${esc(f)}">${lg(f)}<span class="nm">${esc(folderName(f))}</span><em class="${c ? "" : "z"}">${c}</em></button>`;
      const integration = integrationsNow()[f];
      return integration ? `<div class="apw">${row}${hideButton(f, integration.name)}</div>` : row;
    })
    .join("");
}

/** The removed integrations as a dropdown: a toggle with the count, and when open each one with Restore. */
function hiddenList(where: "rail" | "settings"): string {
  const hidden = st?.view.snapshot.status.hiddenIntegrations ?? [];
  if (!hidden.length) return "";
  const open = !!ui.hiddenOpen;
  const toggle = `<button type="button" class="hidtoggle ${where}" data-act="hiddenlist" aria-expanded="${open}">${open ? "▾" : "▸"} Hidden <em>${hidden.length}</em></button>`;
  if (!open) return toggle;
  const rows = hidden
    .map(
      (h) =>
        `<div class="row intg hid">${lg(h.id, h.icon)}<span class="nm">${esc(h.name)}</span><button type="button" class="lnk" data-restore="${esc(h.id)}" aria-label="Restore ${esc(h.name)}">Restore</button></div>`,
    )
    .join("");
  return `${toggle}<div class="hidlist">${rows}</div>`;
}

/** The settings list: each integration with Remove, then the removed ones in the Hidden dropdown. */
function integrationRows(): string {
  if (!st) return "";
  const shown = Object.entries(integrationsNow())
    .map(
      ([id, i]) =>
        `<div class="row intg">${lg(id)}<span class="nm">${esc(i.name)}</span><button type="button" class="lnk" data-hide="${esc(id)}">Remove</button></div>`,
    )
    .join("");
  return `${shown}${hiddenList("settings")}`;
}

/** Removes an integration from the rail and the briefs, or restores it. */
async function setHidden(id: string, hidden: boolean): Promise<void> {
  const name = integrationsNow()[id]?.name ?? st?.view.snapshot.status.hiddenIntegrations?.find((h) => h.id === id)?.name ?? id;
  if (hidden && ui.folder === id) ui.folder = "all";
  const r = await api.hideIntegration(id, hidden).catch(() => ({ ok: false, message: "Didn't save. Try again." }));
  showToast(r.ok ? (hidden ? `${name} hidden here and from your briefs. Bring it back from Hidden.` : `${name} is back.`) : r.message);
  render();
}

function railOff(): string {
  if (!st) return "";
  const s = st.view.snapshot.status;
  const label = (state: string, msg?: string) =>
    state === "signed-out" ? "Sign in" : state === "unavailable" ? "Set up" : (msg ?? "Retry");
  const rows: string[] = [];
  if (s.backOffice.state !== "ok")
    rows.push(
      `<button class="ap off" data-${s.backOffice.state === "unavailable" ? 'act="settings"' : 'signin="backOffice"'}>${lg(AGENTS)}<span class="nm">Agents</span><span class="add">${esc(label(s.backOffice.state, s.backOffice.message))}</span></button>`,
    );
  for (const [id, c] of Object.entries(s.connectors)) {
    if (c.state === "ok") continue;
    rows.push(
      `<button class="ap off" data-signin="${id === PLANNER ? "planner" : ""}">${lg(id)}<span class="nm">${esc(sourceName(id))}</span><span class="add">${esc(label(c.state, c.message))}</span></button>`,
    );
  }
  const gh = st.view.snapshot.catchUp.github;
  if (st.connections.github && gh.state !== "ok")
    rows.push(
      `<button class="ap off" data-act="settings">${lg("github")}<span class="nm">GitHub</span><span class="add">${esc(label(gh.state, gh.message))}</span></button>`,
    );
  const integrations = Object.entries(s.integrations ?? {});
  for (const [id, i] of integrations) {
    if (i.state === "ok" || (id === "github" && st.connections.github)) continue;
    rows.push(
      `<div class="apw"><div class="ap off" title="${esc(i.name)} is connected in your harness but ${i.state === "signed-out" ? "needs you to sign in again there" : "isn't working there right now"}. Your briefs pick it up again once it works.">${lg(id)}<span class="nm">${esc(i.name)}</span><span class="add">${esc(i.state === "signed-out" ? "Reconnect" : "Not working")}</span></div>${hideButton(id, i.name)}</div>`,
    );
  }
  if (!integrations.length && s.queueBrief.state !== "ok" && s.backOffice.state === "ok")
    rows.push(
      `<div class="ap off" title="The MCP servers and connectors your harness has show up here after your next turn in a Claude Code session">${lg("all")}<span class="nm">Integrations</span><span class="add">Waiting</span></div>`,
    );
  if (!Object.keys(s.connectors).length)
    rows.push(
      `<button class="ap off" data-act="settings">${lg(PLANNER)}<span class="nm">Planner</span><span class="add">Add</span></button>`,
    );
  return rows.join("") || `<div class="quiet pad">Everything is connected.</div>`;
}

function row(q: QueueItem, i: number, compact = false): string {
  const fyi = q.group === "fyi";
  const fresh = isNew(q.since);
  return `<div class="qi ${q.id === ui.sel ? "sel" : ""} ${fyi ? "fyi" : ""} ${fresh ? "new" : ""}" data-id="${esc(q.id)}" role="button" tabindex="0" aria-label="${esc(q.title)}">
    <span class="rk t${q.tier}">${fyi ? "i" : i + 1}</span>${lg(q.source)}
    <span class="txt"><span class="tt">${fresh ? `<span class="nb">New</span>` : ""}${esc(q.title)}</span><span class="why">${esc(q.why)}</span></span>
    ${compact || fyi ? "" : `<span class="qa">${rowMain(q)}<button data-later="${esc(q.id)}" title="Later: back tomorrow (L)">Later</button></span>`}
  </div>`;
}

/** Merge on the row when the item is asking for exactly one ready pull request; otherwise Done. */
function rowMain(q: QueueItem): string {
  const p = mergeTarget(q);
  if (!p?.head) return `<button class="d" data-done="${esc(q.id)}" title="Done (E)">Done</button>`;
  const busy = ui.merges[`${p.repo}#${p.number}`]?.busy;
  return `<button class="d go" data-merge="${esc(p.repo)}" data-n="${p.number}" data-head="${esc(p.head)}" data-item="${esc(q.id)}" title="Merge ${esc(p.repo)} #${p.number} at ${esc(shortSha(p.head))}; you confirm once" ${busy ? "disabled" : ""}>${busy ? "Merging…" : "Merge"}</button>`;
}

const RUN_LABEL: Record<string, string> = { finished: "Finished", failed: "Failed", started: "Started", "needs you": "Asked you" };

/** Finished work since the last look, folded into one strip above the queue. */
function sinceStrip(): string {
  if (!st) return "";
  const v = since();
  const runs = v.runs.filter((r) => r.event !== "needs you");
  const finished = runs.filter((r) => r.event === "finished").length;
  const failed = runs.filter((r) => r.event === "failed").length;
  const bits = [
    finished ? `${finished} run${finished === 1 ? "" : "s"} finished` : "",
    failed ? `${failed} failed` : "",
    v.merges.length ? `${v.merges.length} merged` : "",
    v.deploys.length ? `${v.deploys.length} deployed` : "",
    v.produced.length ? `${v.produced.length} file${v.produced.length === 1 ? "" : "s"} and links` : "",
  ].filter(Boolean);
  const when = st.lastSeenAt ? `since ${clock(v.since)}` : "in the last 4 hours";
  const head = `<button class="sh-t" data-act="since"><b>Since you last looked</b> <span class="quiet">${esc(when)}</span><span class="bits">${bits.length ? bits.map(esc).join(" · ") : "Nothing finished"}</span><span class="chev">${ui.sinceOpen ? "▴" : "▾"}</span></button><button class="lnk seen" data-act="seen" title="Everything up to the last refresh counts as seen">Mark all seen</button>`;
  if (!ui.sinceOpen || !bits.length)
    return `<div class="since">${head}${st.view.snapshot.catchUp.truncated ? `<div class="quiet">Showing the newest 600 runs only.</div>` : ""}</div>`;
  const rows = [
    ...runs.map(
      (r) =>
        `<div class="mr"><span class="when">${esc(clock(r.at))}</span><span class="tag ${r.event === "failed" ? "coral" : r.event === "finished" ? "lime" : "blue"}">${esc(RUN_LABEL[r.event] ?? r.event)}</span><span class="txt"><b>${esc(r.job || r.agent)}</b> <span class="quiet">${esc(r.agent)}</span><span class="line">${esc(r.line)}</span></span>${link(r.threadUrl, "Thread")}</div>`,
    ),
    ...v.merges.map(
      (m) =>
        `<div class="mr"><span class="when">${esc(clock(m.mergedAt))}</span><span class="tag violet">Merged</span><span class="txt"><b>${esc(m.repo)} #${m.number}</b><span class="line">${esc(m.title)}</span></span>${link(m.url, "Pull request")}</div>`,
    ),
    ...v.deploys.map(
      (d) =>
        `<div class="mr"><span class="when">${esc(clock(d.at))}</span><span class="tag lime">Deployed</span><span class="txt"><b>${esc(d.repo)}</b> <span class="quiet">${esc(d.environment)} · ${esc(d.sha)}</span></span>${link(d.url, "Open")}</div>`,
    ),
    ...v.produced.map((f) =>
      f.kind === "link"
        ? `<div class="mr"><span class="when">${esc(clock(f.at))}</span><span class="tag blue">Link</span><span class="txt"><b>${esc(f.label)}</b><span class="line">${esc(f.job)}</span></span>${link(f.target, "Open")}</div>`
        : `<div class="mr"><span class="when">${esc(clock(f.at))}</span><span class="tag lime">${f.kind === "folder" ? "Folder" : "File"}</span><span class="txt"><b>${esc(f.label)}</b><span class="line">${esc(f.job)} · ${esc(homeTilde(f.target))}</span></span><button class="lnk" data-reveal="${esc(f.target)}">Show in Finder</button></div>`,
    ),
  ].join("");
  return `<div class="since open">${head}<div class="since-rows">${rows}</div></div>`;
}

function handled(): string {
  if (!st) return "";
  const t = st.view.snapshot.tallies;
  const bits = [
    ...t.fyi.map((f) => `${f.count} ${f.title.charAt(0).toLowerCase()}${f.title.slice(1)}`),
    st.view.clearedToday ? `${st.view.clearedToday} cleared by you` : "",
  ].filter(Boolean);
  return bits.length
    ? `<div class="handled"><b>Handled for you</b> · ${bits.map(esc).join(" · ")}<span class="hint">None of these count toward zero.</span></div>`
    : "";
}

function zero(name: string): string {
  const integration = integrationsNow()[ui.folder];
  const note = integration
    ? `Connected in your harness. Your morning and night briefs bring what's new from ${esc(integration.name)} here, filtered to what you should see; it isn't live.`
    : "Everything left is FYI. Go do something you chose.";
  return `<div class="empty"><div><div class="big">0</div><h2>${esc(name === "Needs you" ? "Nothing needs you" : `${name}: all clear`)}</h2><p>${note}</p></div></div>`;
}

function warnings(): string {
  if (!st) return "";
  const s = st.view.snapshot;
  const off = (what: string, state: { state: string; message?: string }) =>
    state.state === "ok" || state.state === "unavailable"
      ? ""
      : `<div class="handled warn">${esc(what)}: ${esc(state.message ?? "not connected")}${
          what === "Back office" && state.state === "signed-out"
            ? ` <button class="lnk main" data-signin="backOffice">Sign in with your browser</button>`
            : ` <button class="lnk" data-act="settings">Connections</button>`
        }</div>`;
  const notSetUp =
    s.status.backOffice.state === "unavailable"
      ? `<div class="handled warn">Add your back office's address to see what your agents need. <button class="lnk main" data-act="settings">Connections</button></div>`
      : "";
  return `${notSetUp}${off("Back office", s.status.backOffice)}${st.connections.github ? off("GitHub", s.catchUp.github) : ""}${ui.message && !ui.settings ? `<div class="handled">${esc(ui.message)}</div>` : ""}`;
}

/**
 * A quiet row at the top of the list when a newer release is out, an update
 * started here is running, or the last update has something to say. The
 * release notes are drawn only by shared/markdown.ts.
 */
function updateRow(): string {
  const u = st?.update;
  if (!u) return "";
  const log = u.log ? ` <button class="lnk" data-reveal="${esc(u.log)}">Show the log</button>` : "";
  if (u.running)
    return `<div class="handled upd"><b>Updating to ${esc(u.running)}…</b> Life Journey quits and reopens when it's done.${log}</div>`;
  const result = u.result
    ? `<div class="handled upd ${u.result.ok ? "" : "warn"}"><b>${u.result.ok ? "Update finished" : "Update stopped"}</b> · <span class="upd-msg">${esc(u.result.message)}</span>${log} <button class="lnk" data-act="updatedismiss">Dismiss</button></div>`
    : "";
  const a = u.available;
  if (!a) return result;
  const action = u.canRun
    ? `<button class="primary" data-update="${esc(a.version)}" ${ui.update.busy ? "disabled" : ""}>${ui.update.busy ? "Waiting…" : "Update"}</button>`
    : `<span class="hint">Run <code>npm run update</code> in your agent-economy clone.</span>`;
  const notes = a.notes.trim()
    ? `<button class="lnk" data-act="updatenotes" aria-expanded="${ui.update.notes}">${ui.update.notes ? "Hide the release notes" : "Release notes"}</button>`
    : "";
  return `${result}<div class="handled upd avail">
    <div class="upd-h"><span><b>agent-economy ${esc(a.version)} is available</b> · you have ${esc(a.current)}</span>${action}</div>
    ${notes}${ui.update.message ? `<span class="hint">${esc(ui.update.message)}</span>` : ""}
    ${ui.update.notes && a.notes.trim() ? `<div class="md upd-notes">${markdownHtml(a.notes)}</div>` : ""}
  </div>`;
}

function list(compact: boolean): string {
  if (!st) return "";
  const items = openItems();
  const counted = items.filter((q) => q.group === "needs-you");
  const fyi = items.filter((q) => q.group === "fyi");
  const fresh = counted.filter((q) => isNew(q.since)).length;
  const name = ui.folder === "all" ? "Needs you" : folderName(ui.folder);
  const chips = compact
    ? `<div class="chips">${folders()
        .filter(connected)
        .map(
          (f) =>
            `<button class="chip ${ui.folder === f ? "on" : ""}" data-folder="${esc(f)}">${lg(f)}${esc(f === "all" ? "All" : folderName(f))}<em>${countFor(f)}</em></button>`,
        )
        .join("")}</div>`
    : "";
  const asOf = st.view.snapshot.asOf;
  return `<section class="list">${chips}${st.notice ? `<div class="handled notice">${esc(st.notice)}</div>` : ""}${updateRow()}${warnings()}${sinceStrip()}
    <div class="lh"><h2>${esc(name)}</h2><span>${counted.length} left${fresh ? ` · <b class="newc">${fresh} new</b>` : ""} · ranked</span><span class="asof" title="Last refreshed">as of ${esc(new Date(asOf).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))}</span></div>
    ${tourCard()}
    ${counted.length ? counted.map((q, i) => row(q, i, compact)).join("") : zero(name)}
    ${fyi.length ? `<div class="sub">For your information</div>${fyi.map((q, i) => row(q, i, compact)).join("")}` : ""}
    ${handled()}
    ${st.outbox ? `<div class="handled warn">${st.outbox} quick-add${st.outbox === 1 ? "" : "s"} waiting on this Mac to reach the planner.</div>` : ""}
  </section>`;
}

// ---------------------------------------------------------- detail pane

const CHECKS: Record<string, string> = {
  passing: "Checks passing",
  failing: "Checks failing",
  pending: "Checks running",
  none: "No checks",
};
const REVIEW: Record<string, string> = {
  APPROVED: "Approved",
  CHANGES_REQUESTED: "Changes requested",
  REVIEW_REQUIRED: "Review required",
  COMMENTED: "Commented",
  DISMISSED: "Dismissed",
};

/** The Merge button, or what happened when it was pressed; after a merge a run's question stays open until it is answered. */
function mergeRow(p: PullRequest, ready: boolean, itemId: string | undefined, buttonElsewhere = false): string {
  const m = ui.merges[`${p.repo}#${p.number}`];
  // The detail's main button merges it; here only what happened is shown.
  if (buttonElsewhere && !m?.ok)
    return m?.message ? `<div class="mrg"><span class="${m.ok === false ? "bad" : "quiet"}">${esc(m.message)}</span></div>` : "";
  if (m?.ok) return `<div class="mrg ok"><span>${esc(m.message ?? "Merged.")}</span></div>`;
  if (!p.head) return "";
  const why = p.draft
    ? "It's a draft."
    : p.conflicts
      ? "It has merge conflicts."
      : p.checks === "failing"
        ? "Checks are failing."
        : p.checks === "pending"
          ? "Checks are still running."
          : p.checks === "none"
            ? "No checks ran on it, so merge it on GitHub."
            : "";
  const btn = `<button class="main merge" data-merge="${esc(p.repo)}" data-n="${p.number}" data-head="${esc(p.head)}"${itemId ? ` data-item="${esc(itemId)}"` : ""} ${!ready || m?.busy ? "disabled" : ""}>${m?.busy ? "Merging…" : `Merge #${p.number}`}</button>`;
  const note = m?.message
    ? `<span class="${m.ok === false ? "bad" : "quiet"}">${esc(m.message)}</span>`
    : why
      ? `<span class="quiet">${esc(why)}</span>`
      : `<span class="quiet">At ${esc(shortSha(p.head))}. You confirm once before anything merges.</span>`;
  return `<div class="mrg">${btn}${note}</div>`;
}

function pullCard(p: PullRequest, targets: readonly string[] | undefined, itemId?: string, buttonElsewhere = false): string {
  const ready = p.checks === "passing" && !p.conflicts && !p.draft;
  const checks = (p.checkList ?? [])
    .map(
      (c) => `<li class="ck ${c.state}"><span>${c.state === "passing" ? "✓" : c.state === "failing" ? "✕" : "…"}</span>${esc(c.name)}</li>`,
    )
    .join("");
  const reviews = (p.reviews ?? []).map((r) => `<li><b>${esc(r.by)}</b> ${esc(REVIEW[r.state] ?? r.state.toLowerCase())}</li>`).join("");
  return `<div class="prc ${ready ? "ready" : ""}">
    <div class="prh">${lg("github")}<b>${esc(p.repo)} #${p.number}</b><span class="tag ${ready ? "lime" : p.checks === "failing" || p.conflicts ? "coral" : "blue"}">${ready ? "Ready to merge" : p.draft ? "Draft" : p.conflicts ? "Has conflicts" : esc(CHECKS[p.checks] ?? "")}</span>${p.review ? `<span class="tag violet">${esc(REVIEW[p.review] ?? p.review)}</span>` : ""}</div>
    <h4>${esc(p.title)}</h4>
    ${p.summary ? `<div class="prs">${richStart(p.summary, PULL_PREVIEW)}</div>` : ""}
    <dl class="facts">
      ${p.size ? `<dt>Size</dt><dd><span class="add">+${p.size.additions}</span> <span class="del">−${p.size.deletions}</span> in ${p.size.files} file${p.size.files === 1 ? "" : "s"}</dd>` : ""}
      <dt>Checks</dt><dd>${checks ? `<ul class="cks">${checks}</ul>` : esc(CHECKS[p.checks] ?? "")}</dd>
      <dt>Reviews</dt><dd>${reviews ? `<ul class="rvs">${reviews}</ul>` : "None yet"}</dd>
      <dt>Merging</dt><dd>${targets?.length ? `Earlier merges here deployed to <b>${targets.map(esc).join("</b>, <b>")}</b>.` : "No deployments recorded for this repository, so merging alone deploys nothing GitHub knows about."}</dd>
      <dt>Updated</dt><dd>${esc(ago(p.updatedAt))}</dd>
    </dl>
    ${mergeRow(p, ready, itemId, buttonElsewhere)}
    <div class="acts2">${link(p.url, "Open the pull request")}${link(`${p.url}/checks`, "Checks")}${link(`${p.url}/files`, "Changes")}</div>
  </div>`;
}

/** How much of each proposal the list shows; Full context loads all of it. */
const PROPOSAL_PREVIEW = 600;
/** How much of a pull request's description its card shows. */
const PULL_PREVIEW = 600;
/** How much of a task's notes the pane shows. */
const DETAIL_PREVIEW = 900;

const itemKey = (item: AskItem) => `${item.kind}:${item.id}`;

/** An item's full context, as get_item_context gave it: what approving changes, the run, its links and activity. */
function contextHtml(item: AskItem): string {
  const c = ui.ctx[itemKey(item)];
  if (!c?.open) return "";
  if (c.loading) return `<div class="ictx quiet">Loading the full context…</div>`;
  if (!c.view) return `<div class="ictx"><span class="bad">${esc(c.message ?? "Couldn't load it.")}</span></div>`;
  const v = c.view;
  const parts: string[] = [];
  if (v.change) {
    if (v.change.stale) parts.push(`<p class="bad">The memory changed since this was proposed, so approving it would be refused.</p>`);
    if (v.change.before !== null) parts.push(`<h4 class="lbl">Now</h4><div class="ctx">${richFaithful(v.change.before)}</div>`);
    parts.push(
      v.change.removes
        ? `<h4 class="lbl">Once approved</h4><p class="quiet">Removed.</p>`
        : v.change.hidden || v.change.after === null
          ? `<h4 class="lbl">Once approved</h4><p class="quiet">A private memory: its words aren't shown here. The proposal above says what changes.</p>`
          : `<h4 class="lbl">Once approved</h4><div class="ctx">${richFaithful(v.change.after)}</div>`,
    );
  }
  if (v.run && item.kind !== "run") {
    parts.push(
      `<h4 class="lbl">The run it came from</h4><div class="quiet">${esc([v.run.agent, v.run.job, v.run.status].filter(Boolean).join(" · "))}</div>`,
    );
    if (v.run.summary) parts.push(`<div class="ctx">${richStart(v.run.summary, 1200)}</div>`);
    if (v.run.question) parts.push(`<div class="ctx"><b>Asked:</b> ${richStart(v.run.question, 600)}</div>`);
  }
  // An answer already on the run shows, whatever the item is, so the owner never answers twice without seeing it.
  if (v.run?.answer) parts.push(`<h4 class="lbl">Already answered</h4><div class="ctx plain">${esc(v.run.answer)}</div>`);
  if (v.runs.length)
    parts.push(
      `<h4 class="lbl">Runs that name it</h4><ul class="links">${v.runs.map((r) => `<li class="quiet">${esc(r)}</li>`).join("")}</ul>`,
    );
  if (v.proposals.length)
    parts.push(
      `<h4 class="lbl">Its other proposals</h4><ul class="links">${v.proposals.map((r) => `<li class="quiet">${esc(r)}</li>`).join("")}</ul>`,
    );
  const links = [
    v.threadUrl ? `<li><button class="lnk" data-open="${esc(v.threadUrl)}">The agent's thread ↗</button></li>` : "",
    ...v.pullRequests.map(
      (u) => `<li><button class="lnk" data-open="${esc(u)}">${esc(u.replace("https://github.com/", ""))} ↗</button></li>`,
    ),
  ].join("");
  if (links) parts.push(`<h4 class="lbl">Thread and pull requests</h4><ul class="links">${links}</ul>`);
  if (v.activity.length)
    parts.push(
      `<h4 class="lbl">Recent memory activity</h4><ul class="links">${v.activity.map((a) => `<li class="quiet">${esc(a)}</li>`).join("")}</ul>`,
    );
  return `<div class="ictx">${parts.join("") || `<p class="quiet">Nothing more than what's above.</p>`}</div>`;
}

/** Ask and Full context on an item, its side sessions' latest answers, and the ask box. */
function askHtml(item: AskItem): string {
  const key = itemKey(item);
  const a = ui.ask[key] ?? { open: false };
  const c = ui.ctx[key];
  const draftKey = `ask:${key}`;
  const draft = ui.drafts[draftKey] ?? "";
  const ready = st?.doIt === "t3code" && !!st.agent.ready;
  const asked = askSessionsFor(ui.agent.list, item).slice(0, 3);
  const answers = asked
    .map((s) => {
      const last = [...s.messages].reverse().find((m) => m.role === "agent");
      const words = last ? richStart(last.text, 1500) : `<span class="quiet">${isBusy(s.state) ? "Thinking…" : "No answer yet."}</span>`;
      return `<li class="iask"><div class="quiet">${esc(STATE_NAMES[s.state])} · ${esc(ago(s.updatedAt))} <button class="lnk" data-session="${esc(s.threadId)}">Open</button></div><div class="ctx">${words}</div></li>`;
    })
    .join("");
  const box = a.open
    ? `<div class="pmsg" data-composer="any">${livePreview(draft)}
        <textarea data-draft="${esc(draftKey)}" rows="2" maxlength="4000" placeholder="Ask anything about it, or leave empty for a rundown. ↩ to ask · ⇧↩ new line">${esc(draft)}</textarea>
        <div class="rbf"><span class="${a.message ? (a.ok ? "ok" : "bad") : "quiet"}">${esc(a.message ?? (ready ? "Each Ask starts its own side session; nothing waits behind a busy one." : "Set up T3 Code in Connections to ask agents from here."))}</span>${
          ready
            ? `${asked.length ? `<button data-ask-send="reply" data-ik="${esc(item.kind)}" data-iid="${esc(item.id)}" ${a.busy ? "disabled" : ""}>Follow up</button>` : ""}<button class="send" data-ask-send="new" data-compose-send ${a.busy ? 'data-busy="1"' : ""} data-ik="${esc(item.kind)}" data-iid="${esc(item.id)}" ${a.busy ? "disabled" : ""}>${a.busy ? "Asking…" : "Ask"}</button>`
            : ""
        }</div>
      </div>`
    : "";
  return `<div class="iacts"><button class="lnk" data-ask="${esc(key)}" aria-expanded="${a.open}">${a.open ? "Hide ask" : "Ask"}</button><button class="lnk" data-ctx="${esc(item.kind)}" data-iid="${esc(item.id)}" aria-expanded="${!!c?.open}">${c?.open ? "Hide context" : "Full context"}</button></div>
    ${contextHtml(item)}${answers ? `<ul class="iasks">${answers}</ul>` : ""}${box}`;
}

/** One proposal card: what it says, Approve / Deny / Decide, and a box for a note or a message to its agent. */
function proposalCard(p: Proposal, i: number): string {
  const d = ui.decisions[p.id] ?? {};
  const m = ui.propMsg[p.id] ?? { open: false };
  const draftKey = `prop:${p.id}`;
  const draft = ui.drafts[draftKey] ?? "";
  const who = p.agent.split(" · ")[0] || "the agent";
  const spin = `<span class="spin" aria-hidden="true">◌</span>`;
  const acts = d.status
    ? `<span class="pst ${d.status === "approved" ? "ok" : "quiet"}">${d.status === "approved" ? "Approved ✓" : "Rejected"}</span>`
    : `<button class="pa yes" data-decide="${esc(p.id)}" data-how="approve" ${d.busy ? "disabled" : ""}>${d.busy === "approve" ? `${spin} Approving` : "Approve"}</button><button class="pa no" data-decide="${esc(p.id)}" data-how="reject" ${d.busy ? "disabled" : ""}>${d.busy === "reject" ? `${spin} Rejecting` : "Deny"}</button>${d.message ? `<span class="pst bad">${esc(d.message)}</span>` : ""}`;
  const box = m.open
    ? `<div class="pmsg" data-composer="words">${livePreview(draft)}
        <textarea data-draft="${esc(draftKey)}" rows="2" maxlength="1000" placeholder="${esc(`A note for your decision, or a message to ${who}…`)}">${esc(draft)}</textarea>
        <div class="rbf"><span class="${m.message ? (m.ok ? "ok" : "bad") : "quiet"}">${esc(m.message ?? messageTarget(p, st?.doIt === "t3code" && !!st?.agent.ready))}</span>${st?.doIt === "t3code" && st.agent.ready ? `<button class="send" data-pmsg="${esc(p.id)}" data-compose-send ${m.busy ? 'data-busy="1"' : ""} ${m.busy || !sendable("words", draft) ? "disabled" : ""}>${m.busy ? "Sending…" : "Send to agent"}</button>` : ""}</div>
      </div>`
    : "";
  return `<li class="prop ${d.status ?? ""}" data-key="${esc(p.id)}">
        <div class="pn">${i + 1}</div>
        <div class="pb"><div class="pt">${richStart(p.text, PROPOSAL_PREVIEW, true)}</div>${p.reason ? `<div class="quiet pw"><span class="pl">Why</span>${richStart(p.reason, 400)}</div>` : ""}<div class="quiet">${esc(p.agent)} · ${esc(ago(p.at))}</div>
          <div class="pacts">${acts}${d.status ? "" : `<button class="lnk pm" data-pmopen="${esc(p.id)}" aria-expanded="${m.open}">${m.open ? "Hide message" : draft ? "Message (draft)" : "Message"}</button>`}</div>
          ${d.status ? (m.message ? `<div class="quiet">${esc(m.message)}</div>` : "") : box}
          ${askHtml({ kind: "inbox", id: p.id })}
        </div>
      </li>`;
}

function briefPane(q: QueueItem, b: DecisionBrief): string {
  const by = [b.agent, b.job].filter(Boolean).join(" · ");
  const files = b.files.map((f) => ({ raw: f.raw, target: f.target }));
  const askable = askItemOf(q);
  const runAnswer = b.kind === "run" && b.runId ? runAnswerBox(b.runId, b.runUpdatedAt ?? "") : "";
  const shownProposals = b.kind === "inbox" ? proposalsShown(b.proposals ?? [], ui.decided) : (b.proposals ?? []);
  const proposals = shownProposals.map(proposalCard).join("");
  const signedIn = !!st?.connections.approvalSignedIn;
  const hasPass = !!st?.connections.approvalPass;
  const signLine =
    b.kind === "inbox" && proposals
      ? `<p class="quiet psign">${hasPass ? "This Mac's pass decides what you press here, and can do nothing else. Switch it off under Connections on your approval page." : signedIn ? `Signed in to the approval page for this app run. <button class="lnk" data-act="approval-signout">Sign out</button>` : "Approve and Deny ask you to sign in once, on your back office's own login page; then this Mac keeps its own pass. The app never sees your key."}</p>`
      : "";
  const linkRows = [
    b.threadUrl ? `<li><button class="lnk" data-open="${esc(b.threadUrl)}">The agent's thread ↗</button></li>` : "",
    ...b.links.map((l) => `<li><button class="lnk" data-open="${esc(l.url)}">${esc(l.label)} ↗</button></li>`),
    ...b.files.map(
      (f) =>
        `<li><button class="lnk" data-reveal="${esc(f.target)}">${f.kind === "folder" ? "Folder" : "File"}: ${esc(f.label)}</button> <span class="quiet">${esc(homeTilde(f.target))}</span></li>`,
    ),
  ].join("");
  return `<div class="mark" aria-hidden="true">${logo(q.source)}</div>
    <div class="meta">${lg(q.source)}<span>${esc(sourceName(q.source))}${by ? ` · ${esc(by)}` : ""}</span><span class="pill">${esc(TIER_NAMES[q.tier])}</span>${b.askedAt ? `<span class="quiet">asked ${esc(ago(b.askedAt))}</span>` : ""}${isNew(q.since) ? `<span class="nb">New</span>` : ""}</div>
    <div class="dbody">
      <h3 class="lbl">${b.kind === "inbox" ? "The decision" : b.kind === "pull" ? "Merge?" : "The question"}</h3>
      <div class="qtext${b.question.length > 220 ? " long" : ""}">${rich(b.question, files)}</div>
      ${b.context ? `<h3 class="lbl">${b.kind === "inbox" ? "What approving does" : "What the agent did"}</h3><div class="ctx">${rich(b.context, files)}</div>` : ""}
      ${proposals ? `<h3 class="lbl">Every proposal, newest first</h3>${signLine}<ol class="props">${proposals}</ol>` : ""}
      ${b.pulls.length ? `<h3 class="lbl">Pull request${b.pulls.length === 1 ? "" : "s"} it's about</h3>${b.pulls.map((p) => pullCard(p, b.deployTargets[p.repo], q.id, mergeTarget(q) === p)).join("")}` : ""}
      ${linkRows ? `<h3 class="lbl">Thread, links and files</h3><ul class="links">${linkRows}</ul>` : ""}
      ${askable ? `<h3 class="lbl">Ask about it</h3>${askHtml(askable)}` : ""}
    </div>
    ${runAnswer}
    <div class="answer">
      <div class="how"><b>How to answer.</b> ${esc(b.howToAnswer)}</div>
      <div class="acts">${mergeTarget(q) ? rowMain(q).replace('class="d go"', 'class="main"') : ""}${b.kind === "run" || b.kind === "inbox" ? "" : q.url ? `<button class="main" data-open="${esc(q.url)}">${esc(q.actionLabel)} ↗</button>` : ""}<button data-done="${esc(q.id)}">Seen</button><button data-later="${esc(q.id)}">Tomorrow</button></div>
      <div class="note">${b.kind === "inbox" ? "\"Seen\" hides it here. Approve and Deny decide only the proposal you press, with this Mac's pass (it can do nothing but decide what you press) or the approval page's own sign-in. This app never holds your key." : b.kind === "pull" ? '"Seen" hides it here. Merging is the one thing this app changes, and only after you confirm.' : b.pulls.length ? 'Merge merges the pull request after one confirm and clears it from this list. The agent sees the merge; its question stays open until you answer it above. "Seen" hides it here.' : '"Send answer" goes the way Approve and Deny do: with this Mac\'s pass, or the approval page\'s own sign-in. "Seen" hides it here; the question stays open until you answer it.'}</div>
    </div>`;
}

/** The box under a run's question: the owner's answer, sent through the approval page's own session. */
function runAnswerBox(runId: string, updatedAt: string): string {
  const stored = ui.answers[runId] ?? {};
  // A confirmation belongs to the question it answered: a run asked again since shows the box afresh.
  const sent = !!stored.ok && (stored.sentFor === undefined || stored.sentFor === updatedAt);
  const a = stored.ok && !sent ? {} : stored;
  const key = `run:${runId}`;
  const base = ui.answerBase[key];
  const moved = base !== undefined && base !== updatedAt && !sent;
  if (sent) return `<div class="answer rans"><p class="ok">${esc(a.message ?? "Answer sent ✓")}</p></div>`;
  return `<div class="answer rans">
      <h3 class="lbl">Your answer</h3>
      ${moved ? `<p class="bad">The question changed since you started typing. Read it again: Send answer is refused until you clear your answer and write it for this one.</p>` : ""}
      <textarea data-draft="${esc(key)}" data-base="${esc(updatedAt)}" rows="3" maxlength="2000" placeholder="Answer the agent here.">${esc(ui.drafts[key] ?? "")}</textarea>
      <div class="rbf"><span class="${a.message ? "bad" : "quiet"}">${esc(a.message ?? "Goes to the back office through the approval page's sign-in (once per app run); the agent picks it up from there.")}</span><button class="send" data-answer-run="${esc(runId)}" ${a.busy ? "disabled" : ""}>${a.busy ? "Sending…" : "Send answer"}</button></div>
    </div>`;
}

function detail(q: QueueItem | undefined): string {
  if (!q) {
    const zero = !st?.view.count;
    return `<div class="empty"><div><div class="big">${zero ? "✓" : "·"}</div><h2>${zero ? "Inbox zero" : "Nothing selected"}</h2><p>${zero ? "Nothing in any app needs you right now." : "Pick a line on the left."}</p></div></div>`;
  }
  if (q.brief) return briefPane(q, q.brief);
  const by = q.by ? ` · ${esc(q.by)}` : "";
  const doIt = q.planner && q.group === "needs-you";
  const open = q.url ? `<button class="${doIt ? "" : "main"}" data-open="${esc(q.url)}">${esc(q.actionLabel)} ↗</button>` : "";
  const main = doIt
    ? `<button class="main" data-doit="${esc(q.id)}" title="Hand this to an agent; it ticks it off in your planner when it's done">Do it</button>${open}`
    : open;
  return `<div class="mark" aria-hidden="true">${logo(q.source)}</div>
    <div class="meta">${lg(q.source)}<span>${esc(sourceName(q.source))}${by}</span><span class="pill">${esc(TIER_NAMES[q.tier])}</span></div>
    <h2>${esc(q.title)}</h2>
    <div class="why2">Ranks here: ${esc(q.why)}</div>
    ${q.detail ? `<div class="body">${richStart(q.detail, DETAIL_PREVIEW)}</div>` : ""}
    ${q.routines?.length ? `<ul class="rtn">${q.routines.map((r) => `<li><span>${esc(r.label)}</span><button data-routine="${esc(r.agent)}" data-r="${esc(r.routine)}">Copy start prompt</button></li>`).join("")}</ul>` : ""}
    <div class="acts">${main}${q.group === "needs-you" ? `<button data-done="${esc(q.id)}">Done</button><button data-later="${esc(q.id)}">Tomorrow</button>` : ""}</div>
    <div class="note">${
      ui.handed[q.id]
        ? esc(ui.handed[q.id] ?? "")
        : doIt
          ? `Do it hands this to an agent (${st?.doIt === "t3code" ? "a new T3 Code thread" : "the request is copied for any agent"}); it ticks it off in your planner when it's done. Change how in Connections.`
          : q.routines?.length
            ? "Done hides it until a routine misses again. Starting one is up to an agent session: the app never runs anything."
            : q.approvalOnly
              ? "Done here means seen. Answer it in its pane: Send answer, Approve and Deny go through the approval page's own sign-in, never a token."
              : q.planner && st?.connections.planner.canWrite
                ? "Done also completes it in your planner."
                : q.source !== AGENTS && q.source !== PLANNER
                  ? "From your agents' triage: labels and links only. Nothing is read, sent or posted from here."
                  : `Waiting ${esc(age(q.since, new Date()))}.`
    }</div>`;
}

function queue(compact: boolean): string {
  const items = openItems();
  // Looked for in the whole queue, not just this folder's.
  const liveInbox = st?.view.ranked.find((q) => q.brief?.kind === "inbox");
  if (liveInbox) {
    ui.inbox = liveInbox;
    // Seen with work still open: a proposal not decided in this window.
    if ((liveInbox.brief?.proposals ?? []).some((p) => !ui.decisions[p.id]?.status)) ui.inboxSeenAt = nextOrder();
  }
  // Every proposal decided here: the inbox row is gone, but its pane keeps showing what was decided until the owner moves on.
  const keep =
    !!ui.inbox &&
    keepDecidedInbox({
      inboxInQueue: !!liveInbox,
      selected: ui.sel === ui.inbox.id,
      folderShowsInbox: ui.folder === "all" || ui.folder === ui.inbox.source,
      lastDecidedHereAt: ui.decidedAt,
      inboxLastSeenAt: ui.inboxSeenAt,
    });
  const keptInbox =
    keep && ui.inbox
      ? { ...ui.inbox, brief: ui.inbox.brief && { ...ui.inbox.brief, question: "Every proposal here is decided.", proposals: [] } }
      : undefined;
  if (!keptInbox && !items.find((q) => q.id === ui.sel)) ui.sel = items.find((q) => q.group === "needs-you")?.id ?? items[0]?.id;
  const sel = keptInbox ?? items.find((q) => q.id === ui.sel);
  if (compact) return `<div class="body compact">${list(true)}</div>`;
  const open = paneOpen();
  return `<div class="body ${open ? "" : "no-pane"}">
    <nav class="rail" aria-label="Apps"><h3>Connected</h3>${railFolders()}<h3>Not connected</h3>${railOff()}${hiddenList("rail")}</nav>
    ${list(false)}${handleHtml()}
    ${open ? `<section class="pane ${sel ? paneClass(sel.source) : ""}" aria-label="Details">${detail(sel)}</section>` : ""}
  </div>`;
}

// --------------------------------------------------------- brief reader

const SECTION_TONE: Record<string, string> = {
  today: "blue",
  "you-asked-for": "violet",
  "needs-you": "coral",
  overnight: "lime",
  "didn-t-run": "amber",
  reading: "violet",
  journal: "warm",
  "check-in": "warm",
  tomorrow: "blue",
  "one-question": "warm",
};

/** Journal sections, where a free-writing box goes after the questions. */
const JOURNAL_KEYS = new Set(["journal", "check-in", "checkin", "one-question"]);
const FREE_PREFIX = "freewrite:";

/** Free writing is kept on this Mac as it's typed, so closing the app never loses it. */
function freeDraft(key: string): string {
  try {
    return localStorage.getItem(FREE_PREFIX + key) ?? "";
  } catch {
    return "";
  }
}
function keepFreeDraft(key: string, text: string | undefined): void {
  try {
    if (text) localStorage.setItem(FREE_PREFIX + key, text);
    else localStorage.removeItem(FREE_PREFIX + key);
  } catch {
    // Kept for this window only.
  }
}

function freeWrite(d: Digest): string {
  return `<div class="jq free"><div class="jqq"><span class="bn">✎</span><span>${d.slot === "night" ? "Anything else from today, in your own words" : "Anything on your mind, in your own words"}</span></div>${replyBox(
    d,
    "journal-free",
    "free",
    "Free writing",
    d.slot === "night" ? "Write it out. No question to answer." : "Write whatever's there. No question to answer.",
  )}</div>`;
}

function replyBox(d: Digest, key: string, kind: "journal" | "plan" | "free", question: string, placeholder: string): string {
  if (!st) return "";
  const sentAt = st.sent[`${d.id}:${key}`];
  const talk = st.doIt === "t3code";
  if (!talk && !st.repliesDir)
    return `<div class="rb off">Choose where replies go to answer here: <button class="lnk" data-act="replies">Choose a replies folder</button>${d.threadUrl ? ` or ${link(d.threadUrl, "reply in the thread")}` : ""}</div>`;
  const draft = ui.drafts[`${d.id}:${key}`] ?? (kind === "free" ? freeDraft(`${d.id}:${key}`) : "");
  const busy = !!ui.sending[`${d.id}:${key}`];
  return `<div class="rb ${sentAt ? "sent" : ""} ${kind === "free" ? "free" : ""}" data-composer="words" ${kind === "free" ? 'data-long="1"' : ""} data-drop="${esc(`${d.id}:${key}`)}">
    ${livePreview(draft)}<div class="att" data-att="${esc(`${d.id}:${key}`)}">${chipsHtml(`${d.id}:${key}`, ui.attached[`${d.id}:${key}`] ?? [])}</div>
    <textarea data-draft="${esc(`${d.id}:${key}`)}" placeholder="${esc(placeholder)}" rows="${kind === "free" ? 6 : kind === "plan" ? 3 : 2}">${esc(draft)}</textarea>
    <div class="rbf">${sentAt ? `<span class="ok">Sent ${esc(clock(sentAt))}${talk ? " to Employee 0." : ". The next brief picks it up."}</span>` : `<span class="quiet">${kind === "free" ? (talk ? "Kept as you type. Send it to Employee 0 when you're done." : "Kept as you type. Send it when you're done; your next brief saves it.") : talk ? "Goes to Employee 0 in this brief's thread, to talk through now." : kind === "plan" ? "Goes to your plan file, like a reply in the thread." : "Kept for your next brief to save, like a reply in the thread."}</span>`}
    <button class="send" data-send="${esc(key)}" data-kind="${kind}" data-q="${esc(question)}" data-compose-send ${busy ? 'data-busy="1"' : ""} ${busy || !sendable("words", draft) ? "disabled" : ""}>${sentAt ? "Send more" : "Send"}</button></div>
  </div>`;
}

function readingRow(d: Digest, s: Section): string {
  if (!st || !/^reading$/i.test(s.heading) || !d.reading.length) return "";
  return `<div class="ml">${d.reading
    .map((r) => {
      const k = `${d.id}:r${r.n}`;
      const sent = st?.sent[`${k}:more`] ? "more" : st?.sent[`${k}:less`] ? "less" : "";
      return `<div class="mlr"><span class="n">${r.n}</span><span class="t">${esc(r.title)}${r.topic ? ` <span class="quiet">· ${esc(r.topic)}</span>` : ""}</span>
        <button class="ml-b ${sent === "more" ? "on" : ""}" data-lean="more" data-n="${r.n}" ${st?.repliesDir || st?.doIt === "t3code" ? "" : "disabled"}>More</button><button class="ml-b ${sent === "less" ? "on" : ""}" data-lean="less" data-n="${r.n}" ${st?.repliesDir || st?.doIt === "t3code" ? "" : "disabled"}>Less</button></div>`;
    })
    .join(
      "",
    )}${st.repliesDir || st.doIt === "t3code" ? "" : `<div class="quiet">Choose a replies folder in Connections to say more or less here.</div>`}</div>`;
}

function sectionHtml(d: Digest, s: Section): string {
  const files = (d.files ?? []).map((f) => ({ raw: f.raw, target: f.target }));
  const box = (q: Section["questions"][number], i: number, under: readonly MdBlock[] = [], checked: boolean | null = null) =>
    `<div class="jq"><div class="jqq"><span class="bn">${i + 1}</span><span>${checked === null ? "" : `<span class="md-task">${checked ? "☑" : "☐"}</span> `}${inlinesToHtml(q.inl, files)}</span></div>${readerBlocks(under, files, 1)}${replyBox(d, q.key, "journal", q.text, i === 0 && d.slot === "morning" ? "A fragment is enough" : "A line is enough")}</div>`;
  const numbered = s.questions.map((q, i) => ({ q, i }));
  const blocks = s.blocks
    .map((b, at) => {
      const asks = numbered.filter(({ q }) => q.at === at);
      if (!asks.length) return readerBlocks([b], files);
      // A list of questions: each item is a question with its own answer box.
      if (b.kind === "list")
        return asks
          .map(({ q, i }) => {
            const item = b.items[q.item ?? 0];
            return box(q, i, questionParts(item?.blocks ?? []).under, item?.checked ?? null);
          })
          .join("");
      return asks.map(({ q, i }) => box(q, i)).join("");
    })
    .join("");
  const plan = s.planAsk
    ? `<div class="jq plan">${replyBox(d, `${s.key}-plan`, "plan", s.planAsk, d.slot === "morning" ? "In your words: what would make today done?" : "In your words: what do you want tomorrow to hold?")}</div>`
    : "";
  const tone = SECTION_TONE[s.key] ?? "blue";
  const free = s.key === d.sections.find((x) => JOURNAL_KEYS.has(x.key))?.key ? freeWrite(d) : "";
  return `<section class="bs ${tone}" id="s-${esc(s.key)}">${s.heading ? `<h2>${esc(s.heading)}</h2>` : ""}${blocks}${readingRow(d, s)}${plan}${free}</section>`;
}

/** The comments waiting on this brief, and the one button that sends them all. */
function commentTray(d: Digest): string {
  const list = ui.comments[d.id] ?? [];
  if (!list.length || !st) return "";
  const talk = st.doIt === "t3code";
  const canSend = talk || !!st.repliesDir;
  const sending = !!ui.sending[`${d.id}:comments`];
  const items = list
    .map(
      (c, i) =>
        `<li><blockquote>${esc(c.quote.length > 160 ? `${c.quote.slice(0, 159)}…` : c.quote)}</blockquote><p>${esc(c.text)}</p><button class="cx" data-uncomment="${i}" aria-label="Remove this comment">×</button></li>`,
    )
    .join("");
  return `<div class="ctray" aria-label="Your comments on this brief">
    <div class="cth"><b>${list.length} comment${list.length === 1 ? "" : "s"}</b><span class="quiet">${canSend ? (talk ? "Highlight more to add. They go to Employee 0 together." : "Highlight more to add. They're saved for your next brief.") : "Choose a replies folder in Connections, or T3 Code as your agent app, to send these."}</span></div>
    <ul>${items}</ul>
    <div class="ctf"><button data-act="clearcomments">Discard</button><button class="primary" data-act="sendcomments" ${canSend && !sending ? "" : "disabled"}>${talk ? "Send to Employee 0" : "Save for the next brief"}</button></div>
  </div>`;
}

/** A brief's blocks, for the charts and feeds drawn in the reader. */
const blocksOf = (digestId: string) => digests().find((x) => x.id === digestId)?.blocks ?? [];

function reader(): string {
  if (!st || !ui.brief) return "";
  const all = digests();
  const d = all.find((x) => x.id === ui.brief);
  if (!d) return "";
  const tabs = all
    .slice(0, 6)
    .map(
      (x) =>
        `<button class="rt ${x.id === d.id ? "on" : ""}" data-brief="${esc(x.id)}"><b>${x.slot === "morning" ? "☀ Morning" : "☾ Night"}</b><span>${esc(x.day === st?.view.snapshot.day ? "Today" : longDay(x.day))}</span></button>`,
    )
    .join("");
  const nav =
    d.blocks.map((b) => `<button class="jn jn-blk" data-jump="${esc(blockAnchor(b.key).slice(2))}">${esc(b.title)}</button>`).join("") +
    d.sections
      .filter((s) => s.heading)
      .map((s) => `<button class="jn ${SECTION_TONE[s.key] ?? "blue"}" data-jump="${esc(s.key)}">${esc(s.heading)}</button>`)
      .join("");
  const symbols = symbolsIn(d.blocks);
  const blocks = d.blocks.map((b) => (b.type === "chart" ? chartSlot(d.id, b) : feedHtml(d.id, b, new Date(), symbols))).join("");
  return `<div class="reader ${d.slot}" role="dialog" aria-label="${esc(d.title)}">
    <aside class="rtabs"><div class="rk-h">Briefs</div>${tabs}<div class="quiet small">Kept here for the last few days. The thread stays the main copy.</div></aside>
    <article class="rpage">
      ${briefTop(
        d,
        `<div class="kick">${d.slot === "morning" ? "Morning brief" : "Night brief"} · ${esc(longDay(d.day))} · ${esc(clock(d.createdAt))}</div>`,
        `<div class="rmeta"><span>${readingMinutes(d)} min read</span>${d.threadUrl ? link(d.threadUrl, "Open the thread") : ""}<button class="x" data-act="closebrief">Close (Esc)</button></div>
        <nav class="jnav">${nav}</nav>`,
      )}
      ${blocks ? `<div class="bks">${blocks}</div>` : ""}
      ${d.sections.map((s) => sectionHtml(d, s)).join("")}
      ${d.sections.some((s) => JOURNAL_KEYS.has(s.key)) ? "" : `<section class="bs warm" id="s-journal"><h2>${d.slot === "night" ? "Check-in" : "Journal"}</h2>${freeWrite(d)}</section>`}
      ${commentTray(d)}
    </article>
  </div>`;
}

// ----------------------------------------------------- calendar, settings

function calendar(): string {
  if (!st) return "";
  const evs = st.view.snapshot.events;
  const start = 7 * 60,
    end = 23 * 60,
    hourPx = 56;
  const now = minutesOf(nowLabel());
  const hours = Array.from({ length: (end - start) / 60 }, (_, i) => 7 + i);
  const gaps = freeGaps(evs, Math.max(now, start), end);
  const topItem = st.view.ranked.find((q) => q.group === "needs-you");
  const px = (m: number) => ((m - start) / 60) * hourPx;
  return `<div class="cal" role="dialog" aria-label="Today's calendar"><div class="ch"><h2>${esc(longDay(st.view.snapshot.day))}</h2><span class="quiet">Timed items from your planner and your agents' queue brief</span><button class="x" data-cal="0">Close (Esc)</button></div>
    <div class="grid"><div class="hours">${hours.map((h) => `<div class="hr"><b>${h}:00</b></div>`).join("")}</div>
    <div class="lane" data-h="${px(end)}">
      ${gaps
        .map(
          (g) =>
            `<button class="blk gap" data-top="${px(g.from)}" data-h="${Math.max(28, px(g.to) - px(g.from) - 4)}" ${topItem ? `data-id="${esc(topItem.id)}"` : ""}>Free until ${esc(fmt(g.to))}${st && st.view.count ? ` · <b>${st.view.count} to clear</b>${topItem ? `, top: ${esc(topItem.title)}` : ""}` : ""}</button>`,
        )
        .join("")}
      ${evs.map((e) => `<div class="blk ev ${paneClass(e.source)} ${e.minutes < 45 ? "short" : ""}" data-top="${px(minutesOf(e.time))}" data-h="${Math.max(26, (e.minutes / 60) * hourPx - 4)}">${esc(e.title)}<small>${esc(e.time)} · ${esc(e.minutes)} min · ${esc(sourceName(e.source))}</small></div>`).join("")}
      ${now >= start && now <= end ? `<div class="nowline" data-top="${px(now)}"><span>Now ${esc(nowLabel())}</span></div>` : ""}
    </div></div></div>`;
}

const fmt = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;

function freeGaps(evs: DayEvent[], from: number, to: number): { from: number; to: number }[] {
  const busy = evs.map((e) => [minutesOf(e.time), minutesOf(e.time) + e.minutes] as const).sort((a, b) => a[0] - b[0]);
  const out: { from: number; to: number }[] = [];
  let cur = Math.ceil(from / 15) * 15;
  for (const [s, e] of busy) {
    if (s - cur >= 60) out.push({ from: cur, to: s });
    cur = Math.max(cur, e);
  }
  if (to - cur >= 60) out.push({ from: cur, to: Math.min(to, cur + 180) });
  return out.slice(0, 4);
}

function settingsSheet(): string {
  if (!st) return "";
  const c = st.connections;
  const s = st.view.snapshot.status;
  const planner = s.connectors[PLANNER];
  const status = (state: string, msg?: string) =>
    `<span class="status ${esc(state)}">${esc(state === "ok" ? "Connected" : state === "signed-out" ? "Not signed in" : (msg ?? "Not set up"))}</span>`;
  const arrivals: [string, string][] = [
    ["card", "Slide-out card"],
    ["receipt", "Receipt"],
    ["number", "One big number"],
    ["off", "Off"],
  ];
  return `<div class="scrim" data-close="1"></div><div class="sheet settings" role="dialog" aria-label="Connections">
    <div class="sh"><h2>Connections</h2><button class="x" data-close="1">Close (Esc)</button></div>
    ${st.demo ? `<p class="demo">Demo mode: synthetic data, nothing is fetched.</p>` : ""}
    <form class="conn" data-form="conn">
      <fieldset><legend>${lg(AGENTS)} Your back office ${status(s.backOffice.state, s.backOffice.message)}</legend>
        <label>Address (the one setup printed)<input name="backOffice" value="${esc(c.backOffice)}" placeholder="https://agent-economy.you.workers.dev" spellcheck="false"></label>
        <div class="row">${c.backOfficeSignedIn ? `<button type="button" data-signout="backOffice">Sign out</button>` : `<button type="button" class="primary" data-signin="backOffice">Sign in with your browser</button>`}<span class="quiet">Reads, and removes or restores integrations; never decides. Approve and Deny on a proposal use the approval page's own sign-in, held only while the app runs.</span></div>
      </fieldset>
      <fieldset><legend>☀ Morning and night briefs</legend>
        <p class="quiet">Your routines publish each brief to your back office; it opens here as a reading view and announces itself from the menu bar. Answers you type (journal, check-in, your plan, more or less on reading) are left as text files in a folder your routines read, and the next brief handles them as if you had replied in its thread.</p>
        <div class="row"><button type="button" data-act="replies">${st.repliesDir ? "Change folder" : "Choose a replies folder"}</button><span class="quiet">${st.repliesDir ? esc(homeTilde(st.repliesDir)) : "Not set: answering here is off."}</span></div>
        <div class="row arr">${arrivals.map(([k, l]) => `<label class="toggle"><input type="radio" name="arrival" data-arrival="${k}" ${st?.arrival === k ? "checked" : ""}> ${esc(l)}</label>`).join("")}</div>
      </fieldset>
      <fieldset><legend>${lg("all")} Integrations</legend>
        <p class="quiet">Whatever MCP servers and connectors your harness has (Claude Code, including when T3 Code drives it) show up here by themselves after your next turn there, plus X when T3 Code runs a Grok provider. Nothing to set up in this app. Your morning and night briefs go through each one and put what you should see in its folder: labels, counts, times and links, never message text, and not live.</p>
        ${integrationRows()}
        <p class="quiet"><b>Remove switches an integration off for your agents</b>: it leaves this app, your morning and night briefs stop reading it, and the kit blocks its tools in Claude Code (within minutes while you use it), on every machine, until you restore it. It stays signed in, so Restore brings it straight back. To really disconnect it, <button type="button" class="lnk" data-act="disconnectclaude">Disconnect in Claude</button> (claude.ai's connector settings).</p>
      </fieldset>
      <fieldset><legend>${lg("github")} GitHub <span class="quiet">optional, read only</span> ${c.github ? status(st.view.snapshot.catchUp.github.state, st.view.snapshot.catchUp.github.message) : ""}</legend>
        <p class="quiet">Your open pull requests with their checks and reviews, what merged and what deployed, read through the GitHub CLI (<code>gh</code>) you're signed in to on this Mac. The app never sees your GitHub token and never changes anything.${c.ghInstalled ? "" : " Install it with <code>brew install gh</code>, then run <code>gh auth login</code>."}</p>
        <label class="toggle"><input type="checkbox" data-pref="github" ${c.github ? "checked" : ""}> Show GitHub</label>
      </fieldset>
      <fieldset><legend>${lg(PLANNER)} Planner <span class="quiet">optional connector</span> ${planner ? status(planner.state, planner.message) : ""}</legend>
        <p class="quiet">Any planner that speaks the small items API in desktop/README.md. Adds dated tasks to the queue, timed ones to your day, and powers quick add. "Do it" hands a task to one of your agents, which does it and ticks it off.</p>
        <div class="row arr"><span class="quiet">Your agent app:</span>${HAND_OFFS.map((k) => `<label class="toggle"><input type="radio" name="doit" data-doit-how="${k}" ${st?.doIt === k ? "checked" : ""}> ${esc(HAND_OFF_NAMES[k])}</label>`).join("")}</div>
        ${
          st.doIt === "t3code"
            ? `<div class="agentset"><p class="quiet">Conversations you start here (answers, comments, Do it) run as threads in this T3 Code project, and their replies show in Sessions.${st.agent.t3Installed ? "" : " Install T3 Code first: the app uses its <code>t3</code> command."}</p>
          <label>T3 Code project folder<input name="agentProject" value="${esc(st.agent.project)}" placeholder="~/your-project" spellcheck="false"></label>
          <div class="row2"><label>Provider<input name="agentProvider" value="${esc(st.agent.provider)}" placeholder="claudeAgent" spellcheck="false"></label><label>Model<input name="agentModel" value="${esc(st.agent.model)}" placeholder="claude-opus-5-5" spellcheck="false"></label></div>
          <div class="row"><button type="button" data-act="saveagent">Save</button><span class="quiet">${st.agent.ready ? "Ready." : "Not set up yet."}</span></div>
          <label class="toggle"><input type="checkbox" data-pref="companion" ${st.agent.companion ? "checked" : ""}> Floating companion: when a session replies and you're elsewhere, a small card shows it on top of your other apps</label></div>`
            : ""
        }
        <label>API address<input name="plannerApi" value="${esc(c.plannerApi)}" placeholder="https://planner.example.com/v1" spellcheck="false"></label>
        <label>Planner page (opens in your browser)<input name="plannerPage" value="${esc(c.plannerPage)}" placeholder="https://planner.example.com/" spellcheck="false"></label>
        ${c.plannerApi ? `<div class="row">${c.planner.signedIn ? `<button type="button" data-signout="planner">Sign out</button><span class="quiet">${c.planner.canWrite ? "Read and write: quick add and Done reach the planner." : "Read only: quick adds wait on this Mac."}</span>` : `<button type="button" class="primary" data-signin="planner">Sign in with your browser</button><span class="quiet">Asks for read and write so quick add works; untick write on the consent page to stay read only.</span>`}</div>` : ""}
      </fieldset>
      <div class="row"><button type="submit" class="primary">Save addresses</button>${ui.message ? `<span class="msg">${esc(ui.message)}</span>` : ""}</div>
    </form>
    <div class="prefs">
      <label class="toggle"><input type="checkbox" data-pref="login" ${st.launchAtLogin ? "checked" : ""}> Launch at login (opens in the menu bar)</label>
      <p class="quiet">Quick add from anywhere: <kbd>${esc(st.hotkey.replace("Control", "⌃").replace("Alt", "⌥").replace("Command", "⌘").replace(/\+/g, " "))}</kbd>. Nothing here reads your messages, and the app never calls a model.</p>
    </div>
  </div>`;
}

function sheetDetail(): string {
  const q = openItems().find((i) => i.id === ui.sel);
  if (!q) return "";
  return `<div class="scrim" data-close="1"></div><div class="sheet"><button class="sx" data-close="1" aria-label="Close">×</button><section class="pane ${paneClass(q.source)}">${detail(q)}</section></div>`;
}

// --------------------------------------------------------------- render

function compactMode(): boolean {
  return window.innerWidth < 640;
}

function render(): void {
  if (!st || !root) return;
  const compact = compactMode();
  root.className = `app ${compact ? "is-compact" : ""} ${st.pinned ? "is-pinned" : ""} ${ui.brief ? "is-reading" : ""} ${ui.board ? "is-board" : ""} ${ui.agent.open ? "has-agent" : ui.agent.list.length && st.doIt === "t3code" ? "has-peek" : ""}`;
  const active = document.activeElement;
  const caret = active instanceof HTMLTextAreaElement ? active.selectionStart : null;
  const keepFocus =
    active instanceof HTMLTextAreaElement ? active.dataset.draft : active instanceof HTMLInputElement ? active.name : undefined;
  const scroller = root.querySelector(".rpage");
  const scrollTop = scroller?.scrollTop ?? 0;
  // The detail pane keeps its place too, so a decision or a message shows its result where the owner pressed.
  const paneKey = ui.sel;
  const paneTop = root.querySelector(".pane")?.scrollTop ?? 0;
  const shown = onScreen();
  // The drawer is kept in place, never taken out and put back, so a full render never drops what's
  // typed in it or where its conversation is scrolled (an element taken out of the page loses its scroll).
  const drawer = root.querySelector<HTMLElement>(".sess");
  const drawerFocus = !!drawer && active instanceof HTMLElement && drawer.contains(active);
  const tpl = document.createElement("template");
  tpl.innerHTML = `${top()}${dayStrip()}${queue(compact)}${ui.calendar ? calendar() : ""}${reader()}${ui.board ? agentsView() : ""}<template id="ss-slot"></template>${ui.settings ? settingsSheet() : ""}${ui.sheet && compact && !ui.settings ? sheetDetail() : ""}${tourOverlay()}${
    ui.toast
      ? `<div class="toast">${esc(ui.toast.text)}${ui.toast.undo ? ` <button data-undo="${esc(ui.toast.undo)}">Undo</button>` : ""}</div>`
      : ""
  }`;
  const slot = tpl.content.querySelector("#ss-slot");
  if (drawer && slot) {
    for (const n of [...root.childNodes]) if (n !== drawer) n.remove();
    const after: Node[] = [];
    for (let n = slot.nextSibling; n; n = n.nextSibling) after.push(n);
    drawer.after(...after);
    slot.remove();
    drawer.before(tpl.content);
  } else {
    slot?.remove();
    root.replaceChildren(tpl.content);
  }
  // Charts are kept elements, put back in their slots, so a redraw never resets their zoom.
  mountBlocks(root, blocksOf);
  if (drawerFocus && active instanceof HTMLElement) active.focus({ preventScroll: true });
  for (const el of root.querySelectorAll<HTMLElement>("[data-top]")) el.style.top = `${el.dataset.top}px`;
  for (const el of root.querySelectorAll<HTMLElement>("[data-h]")) el.style.height = `${el.dataset.h}px`;
  applySplit(root);
  const page = root.querySelector(".rpage");
  if (page) page.scrollTop = scrollTop;
  const pane = root.querySelector(".pane");
  if (pane && paneKey === ui.sel) pane.scrollTop = paneTop;
  if (keepFocus && !drawerFocus) {
    const el = root.querySelector<HTMLElement>(`[data-draft="${CSS.escape(keepFocus)}"], [name="${CSS.escape(keepFocus)}"]`);
    el?.focus();
    if (el instanceof HTMLTextAreaElement && caret !== null) el.setSelectionRange(caret, caret);
  }
  root.querySelector(".qi.sel")?.scrollIntoView({ block: "nearest" });
  keepStill(shown);
  syncComposers(root);
  renderPanel();
  queueMicrotask(maybeIntro);
  afterTourRender(root);
}

/** What slides in when it first appears; a redraw must not slide it in again. */
const ENTERING = [
  ".reader",
  ".toast",
  ".sess.open",
  ".sess.peek",
  ".tr-scrim",
  ".tr-modal",
  ".tr-side",
  ".tr-coach",
  ".tr-card",
  ".tr-won",
  ".tr-pill",
];
function onScreen(): Set<string> {
  return new Set(ENTERING.filter((sel) => root?.querySelector(sel)));
}
function keepStill(shown: Set<string>): void {
  for (const sel of shown) root?.querySelector(sel)?.classList.add("still");
}

// ------------------------------------------------------------- sessions

function panel(): string {
  if (st?.doIt !== "t3code") return "";
  const sel = ui.agent.sel;
  // A sent message T3 Code now shows is drawn once, whichever snapshot of the chat is on screen.
  const c = ui.agent.chat;
  if (sel && c?.threadId === sel && ui.agent.pending[sel]) {
    const left = stillPending(c, ui.agent.pending[sel] ?? [], Date.now());
    if (left.length) ui.agent.pending[sel] = left;
    else delete ui.agent.pending[sel];
  }
  return panelHtml(
    ui.agent,
    sel ? (ui.drafts[`chat:${sel}`] ?? "") : "",
    sel ? chipsHtml(`chat:${sel}`, ui.attached[`chat:${sel}`] ?? []) : "",
    sel ? (ui.attached[`chat:${sel}`] ?? []).length : 0,
  );
}

function afterPanel(stick: boolean): void {
  const m = root?.querySelector<HTMLElement>(".ss-msgs");
  if (m) follow(m, stick);
  if (m && stick) pinToBottom(m);
  const el = root?.querySelector<HTMLElement>(".sess.open");
  if (el && drawerHeight) el.style.height = `${clampHeight(drawerHeight)}px`;
  // What's under the drawer can scroll up above it: the brief's answer boxes stay reachable.
  if (el) root?.style.setProperty("--drawer-h", `${Math.round(el.getBoundingClientRect().height)}px`);
}

// The drawer moves like a sheet: drag its top edge to make it taller or
// shorter, drag it most of the way down (or flick it) to put it away, and
// drag the bar along the bottom up to bring it back. Its height is kept.

const MIN_OPEN = 240;
const HEIGHT_KEY = "drawerHeight";
let drawerHeight = ((): number => {
  try {
    return Number(localStorage.getItem(HEIGHT_KEY)) || 0;
  } catch {
    return 0;
  }
})();
let dragged = false;
let drag: { el: HTMLElement; startY: number; startH: number; y: number; t: number; v: number; peek: boolean } | undefined;

const clampHeight = (h: number) => Math.round(Math.max(MIN_OPEN, Math.min(h, window.innerHeight - 56)));

/** Set while the drawer slides away: it counts as put away from the moment it's asked. */
let drawerLeaving = false;
/** Bumped to call off a slide that's under way (Back brought the drawer back). */
let leaveToken = 0;

/** Slides the drawer down into the bar along the bottom. */
function putAway(): void {
  const el = root?.querySelector<HTMLElement>(".sess.open");
  if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    ui.agent.open = false;
    return renderPanel();
  }
  if (drawerLeaving) return;
  drawerLeaving = true;
  const token = ++leaveToken;
  el.classList.add("leaving");
  el.style.transform = "translateY(calc(100% + 24px))";
  window.setTimeout(() => {
    if (token !== leaveToken) return;
    drawerLeaving = false;
    ui.agent.open = false;
    renderPanel();
  }, 200);
}

/** Calls off a slide under way: the drawer stays open where it is. */
function keepDrawer(): void {
  if (!drawerLeaving) return;
  leaveToken++;
  drawerLeaving = false;
  const el = root?.querySelector<HTMLElement>(".sess.open.leaving");
  if (el) {
    el.classList.remove("leaving");
    el.style.transform = "";
  }
}

root?.addEventListener("pointerdown", (e) => {
  const t = e.target;
  if (!(t instanceof Element) || e.button !== 0) return;
  const open = t.closest<HTMLElement>(".sess.open");
  const peek = t.closest<HTMLElement>(".ss-bar");
  if (open && t.closest(".ss-grip, .ss-h") && !t.closest(".ss-x")) {
    drag = { el: open, startY: e.clientY, startH: open.getBoundingClientRect().height, y: e.clientY, t: e.timeStamp, v: 0, peek: false };
  } else if (peek) {
    drag = { el: peek, startY: e.clientY, startH: 0, y: e.clientY, t: e.timeStamp, v: 0, peek: true };
  }
});

root?.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const dy = e.clientY - drag.startY;
  if (!dragged && Math.abs(dy) > 4) {
    // Only a real drag holds the pointer, so a plain click still reaches its button.
    dragged = true;
    drag.el.setPointerCapture(e.pointerId);
  }
  if (!dragged) return;
  drag.v = (e.clientY - drag.y) / Math.max(1, e.timeStamp - drag.t);
  drag.y = e.clientY;
  drag.t = e.timeStamp;
  if (drag.peek) {
    drag.el.style.transform = `translateY(${Math.min(0, dy) / 3}px)`;
    return;
  }
  drag.el.classList.add("dragging");
  const h = drag.startH - dy;
  // Taller and shorter down to the smallest open size, then it follows the pointer down.
  drag.el.style.height = `${clampHeight(h)}px`;
  drag.el.style.transform = h < MIN_OPEN ? `translateY(${MIN_OPEN - h}px)` : "";
});

function endDrag(e: PointerEvent): void {
  const d = drag;
  drag = undefined;
  if (!d) return;
  d.el.classList.remove("dragging");
  if (!dragged) return;
  window.setTimeout(() => (dragged = false), 0);
  const dy = e.clientY - d.startY;
  if (d.peek) {
    d.el.style.transform = "";
    if (dy < -24) openSession(d.el.dataset.session);
    return;
  }
  const h = d.startH - dy;
  if (h < MIN_OPEN * 0.8 || d.v > 0.9) return putAway();
  d.el.style.transform = "";
  drawerHeight = clampHeight(h);
  try {
    localStorage.setItem(HEIGHT_KEY, String(drawerHeight));
  } catch {
    // Kept for this window only.
  }
}
root?.addEventListener("pointerup", endDrag);
root?.addEventListener("pointercancel", endDrag);

/**
 * Redraws only the drawer (or its peek bar), so polling never disturbs the
 * brief (a selection, a half-typed answer). An open drawer showing the same
 * session is patched in place: the list, the header and the messages change,
 * the box being typed in is never replaced, and the view follows new
 * messages only when it was already at the newest.
 */
function renderPanel(forceStick?: boolean): void {
  if (!root) return;
  const old = root.querySelector<HTMLElement>(".sess");
  const msgs = old?.querySelector<HTMLElement>(".ss-msgs");
  // Whether the owner is reading the newest message is what they did (scrolling), not a measure taken now;
  // another session than the one on screen always opens at its newest message.
  const other = !!old && old.dataset.sel !== (ui.agent.sel ?? "");
  const stick = forceStick ?? (!msgs || other || isPinned(msgs));
  const html = panel();
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const next = tpl.content.firstElementChild;
  const sameChat =
    !!old &&
    next instanceof HTMLElement &&
    old.classList.contains("open") &&
    next.classList.contains("open") &&
    old.dataset.sel === next.dataset.sel;
  if (old && next && sameChat) {
    for (const part of [".ss-h", ".ss-list", ".ss-ch", ".ss-col", ".ss-none"]) {
      const a = old.querySelector(part);
      const b = next.querySelector(part);
      // Only what changed is touched: messages already shown keep their nodes, so nothing blinks or re-lays out.
      if (a && b && a.innerHTML !== b.innerHTML) {
        syncAttributes(a, b);
        morphChildren(a, b);
      } else if (!a !== !b) return replaceDrawer(old, html, stick);
    }
  } else if (old) replaceDrawer(old, html, stick);
  else if (html) {
    const shown = onScreen();
    root.insertAdjacentHTML("beforeend", html);
    keepStill(shown);
  }
  root.classList.toggle("has-agent", ui.agent.open);
  root.classList.toggle("has-peek", !ui.agent.open && !!html);
  afterPanel(stick);
  const btn = root.querySelector('[data-act="agent"]');
  if (btn) btn.outerHTML = sessionsButton();
}

/** A new drawer (another session, or opened or put away), keeping the list's scroll and the focus. */
function replaceDrawer(old: HTMLElement, html: string, stick: boolean): void {
  const active = document.activeElement;
  const typing = active instanceof HTMLTextAreaElement && old.contains(active);
  const listLeft = old.querySelector(".ss-list")?.scrollLeft ?? 0;
  const shown = onScreen();
  old.outerHTML = html;
  keepStill(shown);
  const fresh = root?.querySelector(".sess");
  const list = fresh?.querySelector(".ss-list");
  if (list) list.scrollLeft = listLeft;
  if (typing) fresh?.querySelector<HTMLTextAreaElement>(".ss-comp textarea")?.focus({ preventScroll: true });
  afterPanel(stick);
}

let lastAsks = "";
let lastPanel = "";
/** One refresh at a time; a request while one runs is done once it ends. */
let refreshing: Promise<void> | undefined;
let refreshAgain: boolean | undefined;

function refreshSessions(full: boolean): Promise<void> {
  if (refreshing) {
    refreshAgain = (refreshAgain ?? false) || full;
    return refreshing;
  }
  refreshing = loadSessions(full).finally(() => {
    refreshing = undefined;
    const again = refreshAgain;
    refreshAgain = undefined;
    if (again !== undefined) void refreshSessions(again);
  });
  return refreshing;
}

async function loadSessions(full: boolean): Promise<void> {
  if (!st || st.doIt !== "t3code") return;
  try {
    const asked = ui.agent.sel;
    if (full || !ui.agent.sel) ui.agent.list = await api.sessions();
    // A session no longer listed (an older brief's, replaced) is never left on screen; one picked
    // while this list was loading (a brief just answered) may be newer than the list, so it stays.
    if (full && ui.agent.sel && ui.agent.sel === asked && !ui.agent.list.some((x) => x.threadId === ui.agent.sel)) ui.agent.sel = undefined;
    if (ui.agent.open && !ui.agent.sel) ui.agent.sel = ui.agent.list[0]?.threadId;
    const sel = ui.agent.sel;
    if (sel) {
      const got = await api.session(sel);
      // The owner may have picked another session meanwhile: never show this one under it.
      if (got && got.threadId === ui.agent.sel) {
        ui.agent.chat = got;
        // Main marks it seen only if this window is on screen and in front.
        if (ui.agent.open && got.unread && document.visibilityState === "visible" && document.hasFocus()) {
          void api.sessionSeen(sel);
          ui.agent.list = ui.agent.list.map((s) => (s.threadId === sel ? { ...s, unread: false } : s));
        }
      }
    }
    ui.agent.missing = st.agent.ready
      ? undefined
      : st.agent.t3Installed
        ? "Choose a T3 Code project for conversations in Connections."
        : "Install T3 Code to talk to your agents here.";
  } catch {
    // T3 Code closed or busy: keep what's shown and try again on the next tick.
  }
  // Side sessions' answers show on their items' cards: redraw the pane when one changes.
  const asks = JSON.stringify(ui.agent.list.filter((x) => x.from.kind === "ask").map((x) => [x.threadId, x.state, x.updatedAt]));
  if (asks !== lastAsks) {
    lastAsks = asks;
    render();
  }
  const now = JSON.stringify([ui.agent.sel, ui.agent.list, ui.agent.chat, ui.agent.pending, ui.agent.missing]);
  if (now === lastPanel) return;
  lastPanel = now;
  renderPanel();
}

function openSession(threadId?: string): void {
  // A session opened while the drawer slides away keeps it open.
  keepDrawer();
  const before = ui.agent.sel;
  ui.agent.open = true;
  if (threadId) ui.agent.sel = threadId;
  else if (!ui.agent.sel) ui.agent.sel = ui.agent.list[0]?.threadId;
  // Only this session's own messages, the fresher of what's on hand, or nothing until it loads.
  const listed = ui.agent.list.find((s) => s.threadId === ui.agent.sel);
  const kept = ui.agent.chat?.threadId === ui.agent.sel ? ui.agent.chat : undefined;
  ui.agent.chat = kept && (!listed || kept.updatedAt > listed.updatedAt) ? kept : listed;
  renderPanel(before !== ui.agent.sel ? true : undefined);
  void refreshSessions(true);
}

/** Sends go to T3 Code one after another, in the order the owner pressed send. */
let sendQueue: Promise<unknown> = Promise.resolve();

function sendInChat(): void {
  const threadId = ui.agent.sel;
  if (!threadId || ui.agent.chat?.threadId !== threadId) return;
  const key = `chat:${threadId}`;
  const text = (ui.drafts[key] ?? "").trim();
  const images = ui.attached[key] ?? [];
  // Empty, or already on its way: the words and images leave the box the moment send is pressed.
  if (!text && !images.length) return;
  delete ui.drafts[key];
  delete ui.attached[key];
  drawChips(key);
  const box = root?.querySelector<HTMLTextAreaElement>(".sess .ss-comp textarea");
  if (box) {
    box.value = "";
    syncComposer(box);
  }
  const sent = pendingFor(
    ui.agent.chat,
    withAttachments(
      text,
      images.map((a) => a.path),
    ),
    Date.now(),
  );
  ui.agent.pending[threadId] = [...(ui.agent.pending[threadId] ?? []), sent];
  renderPanel(true);
  sendQueue = sendQueue.then(async () => {
    const r = await api
      .sessionSend(
        threadId,
        text,
        images.map((a) => a.id),
      )
      .catch(() => ({ ok: false, message: "Couldn't reach T3 Code." }));
    if (r.ok) return void refreshSessions(false);
    ui.agent.pending[threadId] = (ui.agent.pending[threadId] ?? []).filter((p) => p !== sent);
    // Put the words and images back, ahead of anything added since.
    ui.attached[key] = [...images, ...(ui.attached[key] ?? [])];
    drawChips(key);
    const now = ui.drafts[key] ?? "";
    ui.drafts[key] = now ? `${text}\n${now}` : text;
    const b = root?.querySelector<HTMLTextAreaElement>(".sess .ss-comp textarea");
    if (b && ui.agent.sel === threadId) {
      b.value = ui.drafts[key] ?? "";
      syncComposer(b);
    }
    showToast(r.message ?? "Couldn't send.");
    render();
  });
}

// Back to the window with a conversation open: its reply is seen now.
window.addEventListener("focus", () => {
  if (ui.agent.open) void refreshSessions(false);
});

// Open conversations refresh every few seconds; the list every half minute.
let tick = 0;
window.setInterval(() => {
  tick++;
  if (ui.agent.open) void refreshSessions(tick % 4 === 0);
  // A side session still working on an answer is checked every few seconds, so it lands on its card.
  else if (tick % 12 === 0 || (tick % 2 === 0 && ui.agent.list.some((x) => x.from.kind === "ask" && isBusy(x.state))))
    void refreshSessions(true);
}, 2500);

/** Opens a link through main; when it can't, main has put the link on the clipboard and says so. */
async function openLink(url: string): Promise<void> {
  const r = await api.open(url).catch(() => ({ ok: false, message: "That link didn't open." }));
  if (r.ok) return;
  showToast(r.message ?? "That link didn't open.");
  render();
}

function showToast(text: string, undo?: string): void {
  ui.toast = { text, undo };
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    ui.toast = undefined;
    render();
  }, 5000);
}

function applyFocus(s: AppState): void {
  const f = s.focus;
  if (!f) return;
  ui.calendar = !!f.calendar;
  ui.settings = !!f.settings;
  if (f.brief) {
    ui.brief = f.brief;
    void api.briefRead(f.brief);
  }
  if (f.itemId) {
    ui.brief = undefined;
    ui.folder = "all";
    ui.sel = f.itemId;
    ui.sheet = compactMode();
  }
  if (f.folder) ui.folder = f.folder;
  if (f.session) openSession(f.session);
}

// --------------------------------------------------------------- events

function move(delta: number): void {
  const items = openItems();
  const i = Math.max(
    0,
    items.findIndex((q) => q.id === ui.sel),
  );
  const next = items[Math.min(items.length - 1, Math.max(0, i + delta))];
  if (next) ui.sel = next.id;
  render();
}

async function done(id: string): Promise<void> {
  const q = st?.view.ranked.find((i) => i.id === id);
  ui.sheet = false;
  showToast(`${q?.approvalOnly ? "Seen" : "Done"}: ${q?.title ?? ""}`, id);
  await api.done(id);
}

async function later(id: string): Promise<void> {
  const q = st?.view.ranked.find((i) => i.id === id);
  ui.sheet = false;
  showToast(`Back tomorrow morning: ${q?.title ?? ""}`, id);
  await api.later(id);
}

async function signIn(service: "planner" | "backOffice"): Promise<void> {
  ui.message = "Finish signing in in your browser…";
  render();
  const r = await api.signIn(service);
  ui.message = r.ok ? "Connected." : (r.message ?? "Not connected.");
  render();
}

async function send(briefId: string, key: string, reply: Reply, toastText: string): Promise<boolean> {
  ui.sending[key] = true;
  render();
  const images = ui.attached[key] ?? [];
  const r = await api.reply(
    briefId,
    key,
    reply,
    images.map((a) => a.id),
  );
  ui.sending[key] = false;
  if (r.ok) {
    delete ui.drafts[key];
    // Only the images that went: one dropped or removed while this was sending stays as the owner left it.
    const sent = new Set(images.map((a) => a.id));
    const left = (ui.attached[key] ?? []).filter((a) => !sent.has(a.id));
    if (left.length) ui.attached[key] = left;
    else delete ui.attached[key];
    keepFreeDraft(key, undefined);
    showToast(r.message ?? toastText);
    // The conversation waits behind the peek bar; the owner opens it if they want it.
    if (r.threadId) {
      // Closed, it waits behind the bar; open on a brief's conversation, it moves to this one (the other was replaced).
      if (!ui.agent.open || ui.agent.chat?.from.kind === "brief") ui.agent.sel = r.threadId;
      void refreshSessions(true);
    }
  } else showToast(r.message ?? "Couldn't send. Reply in the thread instead.");
  render();
  return r.ok;
}

async function sendComments(d: Digest): Promise<void> {
  const comments = ui.comments[d.id] ?? [];
  if (!comments.length) return;
  const key = `${d.id}:comments`;
  const ok = await send(d.id, key, { kind: "comments", briefTitle: d.title, slot: d.slot, day: d.day, comments }, "Comments sent.");
  if (ok) {
    delete ui.comments[d.id];
    render();
  }
}

/** Merges after main's confirm; a merged item leaves the list, like Done. */
async function mergePull(repo: string, n: number, head: string, itemId?: string): Promise<void> {
  const key = `${repo}#${n}`;
  ui.merges[key] = { busy: true };
  render();
  const r = await api.mergePull({ repo, number: n, head });
  ui.merges[key] = { busy: false, ok: r.cancelled ? undefined : r.ok, message: r.cancelled ? undefined : r.message };
  if (r.ok) {
    showToast(r.message);
    if (itemId) await api.done(itemId);
  }
  render();
}

/** The proposal as the window last drew it, kept so its card stays put once decided. */
function shownProposal(id: string): Proposal | undefined {
  for (const q of st?.view.ranked ?? []) {
    const p = q.brief?.proposals?.find((x) => x.id === id);
    if (p) return p;
  }
  return ui.decided[id];
}

/** Approve or Deny: main signs in on the approval page if needed and sends the page's own decision. */
async function decide(id: string, how: "approve" | "reject"): Promise<void> {
  const p = shownProposal(id);
  ui.decisions[id] = { busy: how };
  render();
  const note = (ui.drafts[`prop:${id}`] ?? "").trim();
  let r: Awaited<ReturnType<LifeJourneyApi["decideProposal"]>>;
  try {
    r = await api.decideProposal({ id, decision: how, note });
  } catch {
    r = { ok: false, message: "Didn't save. Try again." };
  }
  if (r.ok && r.status) {
    ui.decisions[id] = { status: r.status };
    ui.decidedAt = nextOrder();
    if (p) ui.decided[id] = p;
    if (note) {
      delete ui.drafts[`prop:${id}`];
      ui.propMsg[id] = { open: false, ok: true, message: "Your note went with the decision." };
    }
  } else ui.decisions[id] = r.cancelled ? {} : { message: r.message };
  render();
}

/** Sends the card's words to the agent behind the proposal; the reply shows up in Sessions. */
async function messageProposal(id: string): Promise<void> {
  const key = `prop:${id}`;
  const text = (ui.drafts[key] ?? "").trim();
  if (!text) return showToast("Type a message first.");
  ui.propMsg[id] = { open: true, busy: true };
  render();
  let r: Awaited<ReturnType<LifeJourneyApi["messageProposal"]>>;
  try {
    r = await api.messageProposal(id, text);
  } catch {
    r = { ok: false, message: "Couldn't send. Your words are still here; try again." };
  }
  ui.propMsg[id] = { open: true, ok: r.ok, message: r.message };
  if (r.ok) {
    delete ui.drafts[key];
    if (r.threadId) void refreshSessions(true);
  }
  render();
}

/** Ask (a new side session) or Follow up (its idle one, else a new one); the answer comes back into the card. */
async function askAbout(item: AskItem, followUp: boolean): Promise<void> {
  const key = itemKey(item);
  const draftKey = `ask:${key}`;
  const question = (ui.drafts[draftKey] ?? "").trim();
  if (followUp && !question) return showToast("Type your follow-up first.");
  ui.ask[key] = { open: true, busy: true };
  render();
  let r: Awaited<ReturnType<LifeJourneyApi["askItem"]>>;
  try {
    const shown = askSessionsFor(ui.agent.list, item)[0]?.threadId;
    r = await (followUp ? api.replyItem({ item, question, ...(shown ? { threadId: shown } : {}) }) : api.askItem({ item, question }));
  } catch {
    r = { ok: false, message: "Couldn't reach T3 Code. Your words are still here; try again." };
  }
  ui.ask[key] = { open: !r.ok, ok: r.ok, message: r.message };
  if (r.ok) {
    delete ui.drafts[draftKey];
    void refreshSessions(true);
  }
  render();
}

/** Full context: loaded from the back office the first time it's opened, then kept for this window. */
async function toggleContext(item: AskItem): Promise<void> {
  const key = itemKey(item);
  const cur = ui.ctx[key];
  if (cur?.open) {
    ui.ctx[key] = { ...cur, open: false };
    return render();
  }
  if (cur?.view) {
    ui.ctx[key] = { ...cur, open: true };
    return render();
  }
  ui.ctx[key] = { open: true, loading: true };
  render();
  let r: Awaited<ReturnType<LifeJourneyApi["itemContext"]>>;
  try {
    r = await api.itemContext(item);
  } catch {
    r = { ok: false, message: "Couldn't load the full context. Try again in a moment." };
  }
  ui.ctx[key] = r.ok ? { open: true, view: r.context } : { open: true, message: r.message };
  render();
}

/** Send answer on a run: main sends it through the approval page's own session, signing in first if needed. */
async function answerRun(runId: string): Promise<void> {
  const key = `run:${runId}`;
  const answer = (ui.drafts[key] ?? "").trim();
  if (!answer) return showToast("Type your answer first.");
  const expectedUpdatedAt = ui.answerBase[key];
  if (!expectedUpdatedAt) return showToast("Type your answer first.");
  ui.answers[runId] = { busy: true };
  render();
  let r: Awaited<ReturnType<LifeJourneyApi["answerRun"]>>;
  try {
    r = await api.answerRun({ id: runId, answer, expectedUpdatedAt });
  } catch {
    r = { ok: false, message: "Didn't send. Your answer is still here; try again." };
  }
  ui.answers[runId] = r.cancelled ? {} : { ok: r.ok, message: r.message, ...(r.ok ? { sentFor: expectedUpdatedAt } : {}) };
  if (r.ok) {
    delete ui.drafts[key];
    delete ui.answerBase[key];
  }
  render();
}

/** Update pressed: main asks in its own dialog and starts it only on a yes. */
async function runUpdate(version: string): Promise<void> {
  ui.update = { ...ui.update, busy: true, message: undefined };
  render();
  try {
    const r = await api.runUpdate(version);
    ui.update = { ...ui.update, busy: false, message: r.ok ? undefined : r.message };
  } catch {
    ui.update = { ...ui.update, busy: false, message: "Couldn't start the update. Run `npm run update` in your agent-economy clone." };
  }
  render();
}

async function doIt(id: string): Promise<void> {
  const r = await api.doIt(id);
  if (r.ok) ui.handed[id] = `${r.message} It leaves this list once it's ticked off.`;
  if (r.threadId) openSession(r.threadId);
  showToast(r.message);
  render();
}

function currentDigest(): Digest | undefined {
  return digests().find((d) => d.id === ui.brief);
}

root?.addEventListener("click", (e) => {
  const t = e.target;
  if (!(t instanceof Element)) return;
  // A drag ends in a click; the drag already did what it meant.
  if (dragged) {
    dragged = false;
    return;
  }
  if (blockClick(root ?? document, t, blocksOf, new Date())) return;
  if (tourClick(t)) return;
  const at = <T extends string>(attr: T) => t.closest<HTMLElement>(`[data-${attr}]`);
  const ua = at("unattach");
  if (ua?.dataset.unattach && ua.dataset.attKey) {
    const k = ua.dataset.attKey;
    ui.attached[k] = (ui.attached[k] ?? []).filter((x) => x.id !== ua.dataset.unattach);
    return drawChips(k);
  }
  const nb = at("act");
  if (nb?.dataset.act === "back") return go(-1);
  if (nb?.dataset.act === "forward") return go(1);
  const d = at("done");
  if (d?.dataset.done) return void done(d.dataset.done);
  const l = at("later");
  if (l?.dataset.later) return void later(l.dataset.later);
  const hd = at("hide");
  if (hd?.dataset.hide) return void setHidden(hd.dataset.hide, true);
  const rs = at("restore");
  if (rs?.dataset.restore) return void setHidden(rs.dataset.restore, false);
  const u = at("undo");
  if (u?.dataset.undo) {
    ui.toast = undefined;
    return void api.undo(u.dataset.undo);
  }
  const mg = at("merge");
  if (mg?.dataset.merge && mg.dataset.head && !mg.hasAttribute("disabled"))
    return void mergePull(mg.dataset.merge, Number(mg.dataset.n), mg.dataset.head, mg.dataset.item);
  const di = at("doit");
  if (di?.dataset.doit) return void doIt(di.dataset.doit);
  const dc = at("decide");
  if (dc?.dataset.decide && !dc.hasAttribute("disabled") && (dc.dataset.how === "approve" || dc.dataset.how === "reject"))
    return void decide(dc.dataset.decide, dc.dataset.how);
  const pmo = at("pmopen");
  if (pmo?.dataset.pmopen) {
    const id = pmo.dataset.pmopen;
    const cur = ui.propMsg[id] ?? { open: false };
    ui.propMsg[id] = { ...cur, open: !cur.open, message: undefined };
    render();
    if (!cur.open) root?.querySelector<HTMLTextAreaElement>(`[data-draft="${CSS.escape(`prop:${id}`)}"]`)?.focus();
    return;
  }
  const pms = at("pmsg");
  if (pms?.dataset.pmsg && !pms.hasAttribute("disabled")) return void messageProposal(pms.dataset.pmsg);
  const ak = at("ask");
  if (ak?.dataset.ask) {
    const key = ak.dataset.ask;
    const cur = ui.ask[key] ?? { open: false };
    ui.ask[key] = { ...cur, open: !cur.open, message: undefined };
    render();
    if (!cur.open) root?.querySelector<HTMLTextAreaElement>(`[data-draft="${CSS.escape(`ask:${key}`)}"]`)?.focus();
    return;
  }
  const as = at("ask-send");
  const askItemFrom = (el: HTMLElement): AskItem | undefined => {
    const kind = el.dataset.ik;
    const id = el.dataset.iid;
    return id && (kind === "inbox" || kind === "run" || kind === "pr") ? { kind, id } : undefined;
  };
  if (as && !as.hasAttribute("disabled")) {
    const item = askItemFrom(as);
    if (item) return void askAbout(item, as.dataset.askSend === "reply");
  }
  const cx = at("ctx");
  if (cx) {
    const kind = cx.dataset.ctx;
    const id = cx.dataset.iid;
    if (id && (kind === "inbox" || kind === "run" || kind === "pr")) return void toggleContext({ kind, id });
  }
  const ar = at("answer-run");
  if (ar?.dataset.answerRun && !ar.hasAttribute("disabled")) return void answerRun(ar.dataset.answerRun);
  const rt = at("routine");
  if (rt?.dataset.routine && rt.dataset.r) {
    void api.copyRoutinePrompt(rt.dataset.routine, rt.dataset.r);
    return showToast("Copied. Paste it into any agent session to run it now.");
  }
  const up = at("update");
  if (up?.dataset.update && !up.hasAttribute("disabled")) return void runUpdate(up.dataset.update);
  const rv = at("reveal");
  if (rv?.dataset.reveal) return void api.reveal(rv.dataset.reveal);
  const o = at("open");
  if (o?.dataset.open) return void openLink(o.dataset.open);
  const br = at("brief");
  if (br?.dataset.brief) {
    ui.brief = br.dataset.brief;
    void api.briefRead(br.dataset.brief);
    ui.calendar = false;
    return render();
  }
  const j = at("jump");
  if (j?.dataset.jump)
    return root?.querySelector(`#s-${CSS.escape(j.dataset.jump)}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  const sd = at("send");
  const dg = currentDigest();
  if (sd?.dataset.send && dg) {
    const key = `${dg.id}:${sd.dataset.send}`;
    // Free writing kept from an earlier session is on screen but not yet in this window's drafts.
    const text = (ui.drafts[key] ?? (sd.dataset.kind === "free" ? freeDraft(key) : "")).trim();
    // An answer is the owner's words; images go with them (a session or the companion can send images alone).
    if (!text) return showToast(ui.attached[key]?.length ? "Add a few words to go with the image." : "Type an answer first.");
    const free = sd.dataset.kind === "free";
    const base = { briefTitle: dg.title, slot: dg.slot, day: dg.day, question: sd.dataset.q ?? "", text };
    const kind = sd.dataset.kind === "plan" ? "plan" : "journal";
    return void send(
      dg.id,
      key,
      kind === "plan" ? { kind, ...base } : { kind, ...base, free },
      kind === "plan" ? "Saved to your plan. The next brief reads it." : "Sent. Your next brief saves it, like a reply in the thread.",
    );
  }
  const ml = at("lean");
  if (ml?.dataset.lean && dg) {
    const n = Number(ml.dataset.n);
    const item = dg.reading.find((r) => r.n === n);
    const lean = ml.dataset.lean === "less" ? "less" : "more";
    if (!item) return;
    return void send(
      dg.id,
      `${dg.id}:r${n}:${lean}`,
      {
        kind: "reading",
        briefTitle: dg.title,
        slot: dg.slot,
        day: dg.day,
        n,
        title: item.title,
        url: item.url,
        topic: item.topic,
        lean,
        text: "",
      },
      `${n} ${lean}: noted for your next brief.`,
    );
  }
  const c = at("cal");
  if (c) {
    ui.calendar = c.dataset.cal === "1";
    return render();
  }
  const f = at("folder");
  if (f?.dataset.folder) {
    const v = f.dataset.folder;
    const match = folders().find((x) => x === v);
    if (match) ui.folder = match;
    return render();
  }
  const si = at("signin");
  if (si?.dataset.signin === "planner" || si?.dataset.signin === "backOffice") return void signIn(si.dataset.signin);
  const so = at("signout");
  if (so?.dataset.signout === "planner" || so?.dataset.signout === "backOffice") return void api.signOut(so.dataset.signout);
  if (at("close")) {
    ui.settings = false;
    ui.sheet = false;
    ui.message = undefined;
    return render();
  }
  const a = at("act");
  if (a?.dataset.act === "refresh") return void api.refresh();
  if (a?.dataset.act === "disconnectclaude") return void openLink(CLAUDE_CONNECTORS);
  if (a?.dataset.act === "hiddenlist") {
    ui.hiddenOpen = !ui.hiddenOpen;
    return render();
  }
  if (a?.dataset.act === "updatenotes") {
    ui.update.notes = !ui.update.notes;
    return render();
  }
  if (a?.dataset.act === "updatedismiss") return void api.dismissUpdate();
  if (a?.dataset.act === "approval-signout") return void api.approvalSignOut().then(() => showToast("Signed out of the approval page."));
  if (a?.dataset.act === "agent") {
    if (ui.agent.open) return putAway();
    return openSession();
  }
  if (a?.dataset.act === "agentclose") return putAway();
  if (a?.dataset.act === "agentsend") return sendInChat();
  if (a?.dataset.act === "saveagent") {
    const val = (n: string) => root?.querySelector<HTMLInputElement>(`input[name="${n}"]`)?.value.trim() ?? "";
    return void api
      .setAgent({ project: val("agentProject"), provider: val("agentProvider"), model: val("agentModel") })
      .then(() => showToast("Saved."))
      .catch(() => showToast("That project folder must be inside your home folder."));
  }
  const sx = at("session");
  if (sx?.dataset.session) return openSession(sx.dataset.session);
  const dgc = currentDigest();
  if (a?.dataset.act === "sendcomments" && dgc) return void sendComments(dgc);
  if (a?.dataset.act === "clearcomments" && dgc) {
    delete ui.comments[dgc.id];
    return render();
  }
  const uc = at("uncomment");
  if (uc?.dataset.uncomment && dgc) {
    const i = Number(uc.dataset.uncomment);
    ui.comments[dgc.id] = (ui.comments[dgc.id] ?? []).filter((_, n) => n !== i);
    return render();
  }
  if (a?.dataset.act === "closebrief") {
    ui.brief = undefined;
    return render();
  }
  if (a?.dataset.act === "agents") return openAgents(!ui.board);
  if (a?.dataset.act === "closeagents") return openAgents(false);
  const sb = at("sb");
  if (sb?.dataset.sb === "refresh") return void loadStandup(api, render, 0);
  if (sb?.dataset.sb === "replay") return playStandup(ui.board ? "now" : (currentDigest()?.slot ?? "now"), "full");
  const sf = at("sb-focus");
  if (sf?.dataset.sbFocus) return focusFromBoard(sf.dataset.sbFocus);
  if (a?.dataset.act === "since") {
    ui.sinceOpen = !ui.sinceOpen;
    return render();
  }
  if (a?.dataset.act === "replies")
    return void api
      .chooseRepliesDir()
      .catch((err: unknown) => showToast(err instanceof Error ? err.message : "Choose a folder in your home folder."));
  if (a?.dataset.act === "seen") {
    return void api.markSeen().then((ok) => {
      if (ok) ui.sinceOpen = false;
      showToast(ok ? "Marked seen. New things show up from here on." : "Not marked: a source didn't load. Refresh and try again.");
      render();
    });
  }
  if (a?.dataset.act === "pin") return void api.setPinned(!st?.pinned);
  if (a?.dataset.act === "settings") {
    ui.settings = true;
    return render();
  }
  const q = at("id");
  if (q?.dataset.id) {
    ui.sel = q.dataset.id;
    ui.calendar = false;
    ui.sheet = compactMode();
    // Picking an item with the detail pane put away brings it back.
    if (!compactMode() && !paneOpen()) return split.toggle(true);
    return render();
  }
});

root?.addEventListener("change", (e) => {
  const t = e.target;
  if (t instanceof HTMLInputElement && t.dataset.pref === "login") void api.setLaunchAtLogin(t.checked);
  if (t instanceof HTMLInputElement && t.dataset.pref === "companion") void api.setCompanion(t.checked);
  if (t instanceof HTMLInputElement && t.dataset.pref === "github") void api.setGithub(t.checked);
  const how = t instanceof HTMLInputElement ? t.dataset.doitHow : undefined;
  if (how === "copy" || how === "t3code") void api.setDoIt(how);
  const style = t instanceof HTMLInputElement ? t.dataset.arrival : undefined;
  if (style === "card" || style === "receipt" || style === "number" || style === "off") void api.setArrival(style);
});

root?.addEventListener("input", (e) => {
  const t = e.target;
  if (t instanceof HTMLTextAreaElement) syncComposer(t);
  if (t instanceof HTMLTextAreaElement && t.dataset.draft) {
    ui.drafts[t.dataset.draft] = t.value;
    // A run answer remembers the question it was written for, from its first word until it is cleared.
    if (t.dataset.base !== undefined) {
      if (!t.value.trim()) delete ui.answerBase[t.dataset.draft];
      else if (!(t.dataset.draft in ui.answerBase)) ui.answerBase[t.dataset.draft] = t.dataset.base;
    }
    if (t.dataset.draft.endsWith(":journal-free")) keepFreeDraft(t.dataset.draft, t.value);
  }
});

root?.addEventListener("submit", (e) => {
  const form = e.target;
  if (!(form instanceof HTMLFormElement) || form.dataset.form !== "conn") return;
  e.preventDefault();
  const data = new FormData(form);
  const get = (k: string) => String(data.get(k) ?? "");
  api
    .saveConnections({ plannerApi: get("plannerApi"), plannerPage: get("plannerPage"), backOffice: get("backOffice") })
    .then(() => (ui.message = "Saved."))
    .catch(() => (ui.message = "Use https addresses."))
    .finally(render);
});

document.addEventListener("keydown", (e) => {
  // Back and forward, like a browser, from anywhere in the window (drafts are kept).
  if (e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && (e.key === "[" || e.key === "]")) {
    e.preventDefault();
    return go(e.key === "[" ? -1 : 1);
  }
  // Enter sends from a message box (Shift+Enter is a new line), through its own Send button.
  if (composerKey(e)) return;
  if (tourKey(e)) return;
  if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) {
    if (e.key === "Escape") e.target.blur();
    return;
  }
  // The tour's pop-up or sheet puts the tour away; the "Show me around" button brings it back.
  if (e.key === "Escape" && tourOpen() && !ui.settings) return void api.tourAway();
  if (e.key === "Escape") {
    // The drawer goes down first, before anything under it closes.
    if (ui.agent.open && !ui.settings) return putAway();
    if (ui.board && !ui.settings) {
      ui.board = false;
      return render();
    }
    if (ui.brief && !ui.settings) ui.brief = undefined;
    ui.calendar = false;
    ui.settings = false;
    ui.sheet = false;
    return render();
  }
  if (e.metaKey && e.key === "r") return void api.refresh();
  // The queue's keys act only on the queue.
  if (ui.brief || ui.settings || ui.calendar || ui.board || tourOpen()) return;
  if (e.key === "]" && !compactMode()) return split.toggle();
  if (e.key === "ArrowDown" || e.key === "j") return move(1);
  if (e.key === "ArrowUp" || e.key === "k") return move(-1);
  if (!ui.sel) return;
  if (e.key === "e") return void done(ui.sel);
  if (e.key === "l") return void later(ui.sel);
  if (e.key === "Enter") {
    // Enter on a focused button presses that button (it may be another row's Done or Later), never opens the selected item too.
    if (e.target instanceof HTMLButtonElement) return;
    const q = openItems().find((i) => i.id === ui.sel);
    const url = q?.brief?.answerUrl ?? q?.url;
    if (url) void openLink(url);
  }
});

// The scene follows the pointer: the detail pane's light moves with it.
document.addEventListener("pointermove", (e) => {
  if (!root) return;
  root.style.setProperty("--mx", `${Math.round((e.clientX / window.innerWidth) * 100)}%`);
  root.style.setProperty("--my", `${Math.round((e.clientY / window.innerHeight) * 100)}%`);
});

let resizeTimer: number | undefined;
window.addEventListener("resize", () => {
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(render, 60);
});
// Keep the clock and the day strip current without a refresh, but never while typing.
window.setInterval(() => {
  if (!(document.activeElement instanceof HTMLTextAreaElement)) render();
}, 60_000);

api.onState((s) => {
  st = s;
  const before = s.focus ? placeNow() : undefined;
  applyFocus(s);
  if (before) recordFrom(before);
  if (ui.board || ui.brief) void loadStandup(api, render, 120_000);
  if (document.activeElement instanceof HTMLTextAreaElement && !s.focus) return;
  render();
});
void api.getState().then((s) => {
  st = s;
  applyFocus(s);
  render();
  nav = startNav(placeNow());
  drawNav();
});

const split = root ? setupSplit({ root, render }) : { toggle: () => undefined };

setupComments({
  briefId: () => ui.brief,
  add(briefId, quote, text) {
    const list = ui.comments[briefId] ?? [];
    if (list.length >= 20) {
      showToast("That's 20 comments. Send these first.");
      return render();
    }
    ui.comments[briefId] = [...list, { quote, text }];
    render();
  },
});

// --------------------------------------------------------------- history
//
// Back and forward through the places the owner visits, like a browser. The
// place before each click or key is noted (capture phase) and compared with
// the place after it (bubble phase, after the handlers above): a change is a
// new entry. Changes the owner didn't make (an item finished and the next one
// selected) only update the current entry.

let nav: Nav | undefined;
let beforeEvent: Place | undefined;
let navigating = false;

function placeNow(): Place {
  const sessions = ui.agent.open && !drawerLeaving;
  return {
    folder: ui.folder,
    sel: ui.sel,
    calendar: ui.calendar,
    settings: ui.settings,
    brief: ui.brief,
    sessions,
    session: sessions ? ui.agent.sel : undefined,
  };
}

function drawNav(): void {
  const el = root?.querySelector(".top .nav");
  if (!el) return;
  const tpl = document.createElement("template");
  tpl.innerHTML = navButtons();
  const next = tpl.content.firstElementChild;
  if (next && el.innerHTML !== next.innerHTML) el.replaceWith(next);
}

function recordFrom(before: Place): void {
  if (!nav || navigating) return;
  nav = visit(settle(nav, before), placeNow());
  drawNav();
}

function go(step: -1 | 1): void {
  if (!nav) return;
  // Where the owner is now (an item may have finished and the next been selected) is kept either way.
  const settled = settle(nav, placeNow());
  const next = step < 0 ? back(settled) : forward(settled);
  const p = here(next);
  // This click or key is the move itself, not a visit.
  beforeEvent = undefined;
  nav = settled;
  if (next === settled || !p) return drawNav();
  nav = next;
  navigating = true;
  try {
    ui.folder = folders().find((f) => f === p.folder) ?? "all";
    ui.sel = p.sel;
    ui.calendar = p.calendar;
    ui.settings = p.settings;
    ui.brief = p.brief;
    ui.sheet = false;
    if (p.brief) void api.briefRead(p.brief);
    render();
    if (p.sessions) {
      keepDrawer();
      // A session hidden since (an older brief's) isn't brought back: the drawer opens on what's listed.
      const listed = p.session && ui.agent.list.some((x) => x.threadId === p.session) ? p.session : undefined;
      if (!ui.agent.open || ui.agent.sel !== listed) openSession(listed);
    } else if (ui.agent.open) putAway();
  } finally {
    navigating = false;
  }
  // The entry says where the owner landed, not where a hidden session used to be.
  nav = settle(nav, placeNow());
  drawNav();
}

for (const type of ["click", "keydown"] as const) document.addEventListener(type, () => (beforeEvent = placeNow()), { capture: true });
for (const type of ["click", "keydown"] as const)
  document.addEventListener(type, () => {
    const before = beforeEvent;
    beforeEvent = undefined;
    if (before) recordFrom(before);
  });

// The mouse's own back and forward buttons.
document.addEventListener("mousedown", (e) => {
  if (e.button === 3 || e.button === 4) e.preventDefault();
});
document.addEventListener("mouseup", (e) => {
  if (e.button === 3 || e.button === 4) {
    e.preventDefault();
    go(e.button === 3 ? -1 : 1);
  }
});

// ----------------------------------------------------------- attachments
//
// Images dropped on a message box or pasted into it wait under it as small
// previews and go with the message: main saves them and the message carries
// their paths (see shared/attachments.ts).

function drawChips(key: string): void {
  for (const el of root?.querySelectorAll<HTMLElement>("[data-att]") ?? [])
    if (el.dataset.att === key) {
      el.innerHTML = chipsHtml(key, ui.attached[key] ?? []);
      const box = el.closest("[data-composer]")?.querySelector("textarea");
      if (box) syncComposer(box);
    }
}

async function addImages(key: string, files: File[]): Promise<void> {
  if (!files.length) return;
  const r = await attachFiles(api, files, (ui.attached[key] ?? []).length);
  ui.attached[key] = [...(ui.attached[key] ?? []), ...r.added];
  drawChips(key);
  if (r.error) {
    showToast(r.error);
    render();
  }
}

const dropBox = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement>("[data-drop]") : null);

document.addEventListener("dragover", (e) => {
  // Nothing dropped on the window is ever opened; only a message box takes images.
  e.preventDefault();
  const box = dropBox(e.target);
  if (e.dataTransfer) e.dataTransfer.dropEffect = box && carriesFiles(e.dataTransfer) ? "copy" : "none";
  for (const el of root?.querySelectorAll(".dropping") ?? []) if (el !== box) el.classList.remove("dropping");
  if (box && carriesFiles(e.dataTransfer)) box.classList.add("dropping");
});
document.addEventListener("dragleave", (e) => {
  const box = dropBox(e.target);
  if (box && !(e.relatedTarget instanceof Node && box.contains(e.relatedTarget))) box.classList.remove("dropping");
});
document.addEventListener("drop", (e) => {
  e.preventDefault();
  for (const el of root?.querySelectorAll(".dropping") ?? []) el.classList.remove("dropping");
  const box = dropBox(e.target);
  if (box?.dataset.drop) void addImages(box.dataset.drop, imageFiles(e.dataTransfer));
});
document.addEventListener("paste", (e) => {
  const t = e.target;
  if (!(t instanceof HTMLTextAreaElement) || !t.dataset.draft) return;
  const files = imageFiles(e.clipboardData);
  if (!files.length) return;
  e.preventDefault();
  void addImages(t.dataset.draft, files);
});

// "Show me around" (tour.ts) acts through the window's own pieces: Sessions, the queue's selection, the reader.
setupTour({
  api,
  state: () => st,
  render,
  openSession,
  closeSessions: () => {
    if (ui.agent.open) putAway();
  },
  select: (itemId) => {
    ui.folder = "all";
    ui.brief = undefined;
    ui.sel = itemId;
    render();
  },
  openBrief: (id) => {
    ui.brief = id;
    render();
  },
  toast: (text) => {
    showToast(text);
    render();
  },
  draft: (key) => ui.drafts[key] ?? "",
  clearDraft: (key) => {
    delete ui.drafts[key];
  },
  decision: (id) => ui.decisions[id]?.status,
  session: (id) => ui.agent.list.find((x) => x.threadId === id) ?? (ui.agent.chat?.threadId === id ? ui.agent.chat : undefined),
});
