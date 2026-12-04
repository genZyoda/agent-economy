// The window: a day strip across the top, the apps rail, the ranked triage
// list and a detail pane in each app's colour; Morning and Night are two modes
// of the same page. Plain DOM, no framework. Every string from a service is
// escaped before it reaches innerHTML; there are no inline styles or scripts
// (the CSP forbids both), so positions are set through the CSSOM.
import { catchUpView, WINDOW_LABELS, WINDOWS, windowStart, type CatchUpView, type CatchUpWindow } from "../shared/catchup.ts";
import { age, longDay, minutesOf } from "../shared/dates.ts";
import type { AppState, LifeAlertApi, Mode } from "../shared/ipc.ts";
import { sourceName } from "../shared/catalog.ts";
import { AGENTS, PLANNER, TIER_NAMES, type DayEvent, type QueueItem, type SourceId } from "../shared/model.ts";
import { logo, paneClass } from "./logos.ts";

declare global {
  interface Window {
    lifeAlert: LifeAlertApi;
  }
}

const api = window.lifeAlert;
const root = document.getElementById("app");

type Folder = SourceId; // "all" or a source slug
interface Ui {
  folder: Folder;
  sel?: string;
  mode: Mode;
  window: CatchUpWindow;
  calendar: boolean;
  settings: boolean;
  sheet: boolean;
  toast?: { text: string; undo?: string };
  signing?: string;
  message?: string;
}

let st: AppState | null = null;
const ui: Ui = { folder: "all", mode: "missed", window: "last", calendar: false, settings: false, sheet: false };
let toastTimer: number | undefined;

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c] ?? c);
const lg = (id: string) => `<span class="lg">${logo(id, Number(st?.view.snapshot.day.slice(8, 10)) || undefined)}</span>`;

const folders = (): Folder[] => ["all", ...(st?.view.snapshot.sources ?? [])];
const folderName = (f: Folder) => (f === "all" ? "All apps" : sourceName(f));

// -------------------------------------------------------------- helpers

function sourceState(f: Folder): string {
  if (!st) return "unavailable";
  const s = st.view.snapshot.status;
  if (f === "all") return "ok";
  if (f === AGENTS) return s.backOffice.state;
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

// ---------------------------------------------------------------- parts

function ring(): string {
  if (!st) return "";
  const left = st.view.count;
  const cleared = st.view.clearedToday;
  const total = left + cleared;
  const f = total === 0 ? 1 : cleared / total;
  const c = 2 * Math.PI * 14;
  return `<svg class="ring" viewBox="0 0 34 34" aria-hidden="true"><circle cx="17" cy="17" r="14" fill="none" stroke="#ffffff33" stroke-width="4"/><circle class="ring-fill" cx="17" cy="17" r="14" fill="none" stroke="#c8f169" stroke-width="4" stroke-dasharray="${(c * f).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 17 17)" stroke-linecap="round"/></svg>`;
}

function top(): string {
  if (!st) return "";
  const n = st.view.count;
  return `<header class="top">
    <h1>${ui.mode === "night" ? "Tonight" : ui.mode === "missed" ? "What you missed" : esc(longDay(st.view.snapshot.day))}</h1>
    <div class="mode" role="tablist" aria-label="Mode">
      ${(
        [
          ["missed", "Missed", missedNow().newCount],
          ["morning", "Queue", st.view.count],
          ["night", "Night", 0],
        ] as const
      )
        .map(
          ([m, label, n]) =>
            `<button role="tab" data-mode="${m}" class="${ui.mode === m ? "on" : ""}" aria-selected="${ui.mode === m}">${label}${n ? ` <em>${n}</em>` : ""}</button>`,
        )
        .join("")}
    </div>
    <div class="zero" title="FYI, finished work and reading never count">${ring()}<span>${n ? `${n} to zero` : st.view.snapshot.status.backOffice.state === "ok" ? "Inbox zero" : "Not connected"}</span></div>
    <div class="tools">
      <button class="tool" data-act="refresh" title="Refresh (⌘R)" aria-label="Refresh"><span class="${st.refreshing ? "spin" : ""}">↻</span></button>
      <button class="tool ${st.pinned ? "on" : ""}" data-act="pin" title="${st.pinned ? "Stop floating" : "Float on top of other windows"}">${st.pinned ? "Unpin" : "Pin"}</button>
      <button class="tool" data-act="settings" title="Connections and settings" aria-label="Connections">Connections</button>
    </div>
  </header>`;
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
      return `<button class="ap ${ui.folder === f ? "on" : ""}" data-folder="${esc(f)}">${lg(f)}<span class="nm">${esc(folderName(f))}</span><em class="${c ? "" : "z"}">${c}</em></button>`;
    })
    .join("");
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
  if (s.queueBrief.state !== "ok")
    rows.push(
      `<div class="ap off" title="Your agents write a queue brief each morning: labels, counts and links from your mail, calendar and other apps">${lg("all")}<span class="nm">Apps from your agents</span><span class="add">Waiting</span></div>`,
    );
  if (!Object.keys(s.connectors).length)
    rows.push(
      `<button class="ap off" data-act="settings">${lg(PLANNER)}<span class="nm">Planner</span><span class="add">Add</span></button>`,
    );
  return rows.join("") || `<div class="quiet pad">Everything is connected.</div>`;
}

function row(q: QueueItem, i: number, compact = false): string {
  const fyi = q.group === "fyi";
  return `<div class="qi ${q.id === ui.sel ? "sel" : ""} ${fyi ? "fyi" : ""}" data-id="${esc(q.id)}" role="button" tabindex="0" aria-label="${esc(q.title)}">
    <span class="rk t${q.tier}">${fyi ? "i" : i + 1}</span>${lg(q.source)}
    <span class="txt"><span class="tt">${esc(q.title)}</span><span class="why">${esc(q.why)}</span></span>
    ${compact || fyi ? "" : `<span class="qa"><button class="d" data-done="${esc(q.id)}" title="Done (E)">Done</button><button data-later="${esc(q.id)}" title="Later: back tomorrow (L)">Later</button></span>`}
  </div>`;
}

function handled(): string {
  if (!st) return "";
  const t = st.view.snapshot.tallies;
  const bits = [
    t.jobsDone ? `${t.jobsDone} agent job${t.jobsDone === 1 ? "" : "s"} finished` : "",
    ...t.fyi.map((f) => `${f.count} ${f.title.charAt(0).toLowerCase()}${f.title.slice(1)}`),
    t.toRead ? `${t.toRead} to read tonight` : "",
    st.view.clearedToday ? `${st.view.clearedToday} cleared by you` : "",
  ].filter(Boolean);
  return bits.length
    ? `<div class="handled"><b>Handled for you</b> · ${bits.map(esc).join(" · ")}<span class="hint">None of these count toward zero.</span></div>`
    : "";
}

function zero(name: string): string {
  return `<div class="empty"><div><div class="big">0</div><h2>${esc(name === "Needs you" ? "Nothing needs you" : `${name}: all clear`)}</h2><p>Everything left is FYI. Go do something you chose.</p></div></div>`;
}

function list(compact: boolean): string {
  if (!st) return "";
  const items = openItems();
  const counted = items.filter((q) => q.group === "needs-you");
  const fyi = items.filter((q) => q.group === "fyi");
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
  return `<section class="list">${chips}
    <div class="lh"><h2>${esc(name)}</h2><span>${counted.length} left · ranked</span><span class="asof" title="Last refreshed">as of ${esc(new Date(asOf).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))}</span></div>
    ${counted.length ? counted.map((q, i) => row(q, i, compact)).join("") : zero(name)}
    ${fyi.length ? `<div class="sub">For your information</div>${fyi.map((q, i) => row(q, i, compact)).join("")}` : ""}
    ${handled()}
    ${st.outbox ? `<div class="handled warn">${st.outbox} quick-add${st.outbox === 1 ? "" : "s"} waiting on this Mac to reach the planner.</div>` : ""}
  </section>`;
}

function detail(q: QueueItem | undefined): string {
  if (!q) {
    const zero = !st?.view.count;
    return `<div class="empty"><div><div class="big">${zero ? "✓" : "·"}</div><h2>${zero ? "Inbox zero" : "Nothing selected"}</h2><p>${zero ? "Nothing in any app needs you right now." : "Pick a line on the left."}</p></div></div>`;
  }
  const by = q.by ? ` · ${esc(q.by)}` : "";
  const main = q.url ? `<button class="main" data-open="${esc(q.url)}">${esc(q.actionLabel)} ↗</button>` : "";
  return `<div class="mark" aria-hidden="true">${logo(q.source)}</div>
    <div class="meta">${lg(q.source)}<span>${esc(sourceName(q.source))}${by}</span><span class="pill">${esc(TIER_NAMES[q.tier])}</span></div>
    <h2>${esc(q.title)}</h2>
    <div class="why2">Ranks here: ${esc(q.why)}</div>
    ${q.detail ? `<p class="body">${esc(q.detail).replace(/\n/g, "<br>")}</p>` : ""}
    <div class="acts">${main}${q.group === "needs-you" ? `<button data-done="${esc(q.id)}">Done</button><button data-later="${esc(q.id)}">Tomorrow</button>` : ""}</div>
    <div class="note">${
      q.approvalOnly
        ? "Done here means seen. Approvals and answers happen only on the approval page; this app can't decide anything."
        : q.planner && st?.connections.planner.canWrite
          ? "Done also completes it in your planner."
          : q.source !== AGENTS && q.source !== PLANNER
            ? "From your agents' triage: labels and links only. Nothing is read, sent or posted from here."
            : `Waiting ${esc(age(q.since, new Date()))}.`
    }</div>`;
}

function morning(compact: boolean): string {
  const items = openItems();
  if (!items.find((q) => q.id === ui.sel)) ui.sel = items.find((q) => q.group === "needs-you")?.id ?? items[0]?.id;
  const sel = items.find((q) => q.id === ui.sel);
  if (compact) return `<div class="body compact">${list(true)}</div>`;
  return `<div class="body">
    <nav class="rail" aria-label="Apps"><h3>Connected</h3>${railFolders()}<h3>Not connected</h3>${railOff()}</nav>
    ${list(false)}
    <section class="pane ${sel ? paneClass(sel.source) : ""}" aria-label="Details">${detail(sel)}</section>
  </div>`;
}

function night(): string {
  if (!st) return "";
  const left = st.view.ranked.filter((q) => q.group === "needs-you");
  const t = st.view.snapshot.tallies;
  const qs: [string, string][] = [
    ["well", "What went well today?"],
    ["lighter", "What would make tomorrow lighter?"],
  ];
  return `<div class="body night-body"><section class="list">
    <div class="tally">
      <div class="lime"><big>${st.view.clearedToday}</big><small>cleared today</small></div>
      <div class="coral"><big>${left.length}</big><small>carry to tomorrow</small></div>
      <div class="blue"><big>${t.jobsDone}</big><small>agent jobs done</small></div>
      <div class="violet"><big>${t.toRead}</big><small>to read tonight</small></div>
    </div>
    <div class="lh"><h2>Carries to tomorrow</h2><span>same order, keeps its age</span></div>
    ${
      left.length
        ? left
            .slice(0, 5)
            .map((q, i) => row(q, i, true))
            .join("")
        : `<div class="quiet pad">Nothing carries. Tomorrow starts at zero.</div>`
    }
    ${left.length > 5 ? `<div class="sub">+ ${left.length - 5} more</div>` : ""}
    <div class="lh"><h2>Check-in</h2><span>kept on this Mac</span></div>
    ${qs.map(([k, q]) => `<label class="nq"><b>${esc(q)}</b><textarea data-checkin="${k}" placeholder="A line is enough">${esc(st?.checkin[k] ?? "")}</textarea></label>`).join("")}
  </section></div>`;
}

// ------------------------------------------------------ what you missed

function missedNow(): CatchUpView {
  if (!st) return catchUpView({ runs: [], pulls: [], merges: [], deploys: [], produced: [], inboxPending: 0, github: { state: "ok" } }, "");
  return catchUpView(st.view.snapshot.catchUp, windowStart(ui.window, st.lastSeenAt, new Date(), st.startOfDay));
}

const ago = (iso: string) => `${age(iso, new Date())} ago`.replace("just now ago", "just now");
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function link(url: string | undefined, label: string, cls = ""): string {
  return url ? `<button class="lnk ${cls}" data-open="${esc(url)}">${esc(label)} ↗</button>` : "";
}

const RUN_LABEL: Record<string, string> = { "needs you": "Needs you", finished: "Finished", failed: "Failed", started: "Started" };
const CHECKS: Record<string, string> = {
  passing: "Checks passing",
  failing: "Checks failing",
  pending: "Checks running",
  none: "No checks",
};

function missed(): string {
  if (!st) return "";
  const v = missedNow();
  const s = st.view.snapshot;
  const finished = v.runs.filter((r) => r.event === "finished").length;
  const ready = v.pulls.filter((p) => p.ready);
  const live = v.merges.length + v.deploys.length;
  const since = ui.window === "last" && !st.lastSeenAt ? "First look: the last 4 hours" : `Since ${clock(v.since)} (${ago(v.since)})`;
  const windows = WINDOWS.map(
    (w) => `<button class="chip ${ui.window === w ? "on" : ""}" data-window="${w}">${esc(WINDOW_LABELS[w])}</button>`,
  ).join("");
  const off = (what: string, state: { state: string; message?: string }) =>
    state.state === "ok"
      ? ""
      : `<div class="handled warn">${esc(what)}: ${esc(state.message ?? "not connected")}${
          what === "Back office" && state.state === "signed-out"
            ? ` <button class="lnk main" data-signin="backOffice">Sign in with your browser</button>`
            : state.state === "signed-out" || state.state === "unavailable"
              ? ` <button class="lnk" data-act="settings">Connections</button>`
              : ""
        }</div>`;

  const decisions = v.decisions
    .map(
      (r) => `<div class="mi need ${r.fresh ? "fresh" : ""}">
        <div class="mh"><span class="tag coral">${r.fresh ? "New · needs you" : "Still waiting"}</span><b>${esc(r.job || r.agent)}</b><span class="quiet">${esc(r.agent)} · asked ${esc(ago(r.updatedAt))}</span></div>
        <p class="q">${esc(r.question)}</p>
        <div class="acts2">${link(r.threadUrl, "Open thread")}${link(s.approvalPageUrl, "Answer on the approval page", "main")}</div>
      </div>`,
    )
    .join("");
  const pulls = v.pulls
    .map(
      (p) => `<div class="mi pr ${p.ready ? "ready" : ""}">
        <div class="mh"><span class="tag ${p.ready ? "lime" : p.checks === "failing" ? "coral" : "blue"}">${p.ready ? "Ready to merge" : esc(CHECKS[p.checks] ?? "")}</span><b>${esc(p.repo)} #${p.number}</b><span class="quiet">updated ${esc(ago(p.updatedAt))}${p.conflicts ? " · has conflicts" : ""}</span></div>
        <p>${esc(p.title)}</p>
        <div class="acts2">${link(p.url, "Open pull request", p.ready ? "main" : "")}</div>
      </div>`,
    )
    .join("");
  const inbox = v.inboxPending
    ? `<div class="mi"><div class="mh"><span class="tag violet">Inbox</span><b>${v.inboxPending} proposal${v.inboxPending === 1 ? "" : "s"} waiting for your approval</b></div><div class="acts2">${link(s.approvalPageUrl, "Open the approval page", "main")}</div></div>`
    : "";
  const runs = v.runs
    .map(
      (r) => `<div class="mr ${r.event.replace(" ", "-")}">
        <span class="when">${esc(clock(r.at))}</span>
        <span class="tag ${r.event === "failed" || r.event === "needs you" ? "coral" : r.event === "finished" ? "lime" : "blue"}">${esc(RUN_LABEL[r.event] ?? r.event)}</span>
        <span class="txt"><b>${esc(r.job || r.agent)}</b> <span class="quiet">${esc(r.agent)}</span><span class="line">${esc(r.line)}</span></span>
        ${link(r.threadUrl, "Thread")}
      </div>`,
    )
    .join("");
  const went = [
    ...v.merges.map(
      (m) =>
        `<div class="mr"><span class="when">${esc(clock(m.mergedAt))}</span><span class="tag violet">Merged</span><span class="txt"><b>${esc(m.repo)} #${m.number}</b><span class="line">${esc(m.title)}</span></span>${link(m.url, "Pull request")}</div>`,
    ),
    ...v.deploys.map(
      (d) =>
        `<div class="mr"><span class="when">${esc(clock(d.at))}</span><span class="tag lime">Deployed</span><span class="txt"><b>${esc(d.repo)}</b> <span class="quiet">${esc(d.environment)} · ${esc(d.sha)}</span></span>${link(d.url, "Open")}</div>`,
    ),
  ].join("");
  const files = v.produced
    .map((f) =>
      f.kind === "link"
        ? `<div class="mr"><span class="when">${esc(clock(f.at))}</span><span class="tag blue">Link</span><span class="txt"><b>${esc(f.label)}</b><span class="line">${esc(f.job)}</span></span>${link(f.target, "Open")}</div>`
        : `<div class="mr"><span class="when">${esc(clock(f.at))}</span><span class="tag lime">${f.kind === "folder" ? "Folder" : "File"}</span><span class="txt"><b>${esc(f.label)}</b><span class="line">${esc(f.job)} · ${esc(f.target.replace(/^\/Users\/[^/]+/, "~"))}</span></span><button class="lnk" data-reveal="${esc(f.target)}">${f.kind === "folder" ? "Open in Finder" : "Show in Finder"}</button></div>`,
    )
    .join("");
  const needsCount = v.decisions.length + ready.length + (v.inboxPending ? 1 : 0);
  return `<div class="body night-body"><section class="list missed">
    <div class="win"><div class="chips">${windows}</div><span class="quiet">${esc(since)}</span><button class="lnk seen" data-act="seen">Mark all seen</button></div>
    <div class="tally">
      <div class="coral"><big>${needsCount}</big><small>need you</small></div>
      <div class="lime"><big>${finished}</big><small>runs finished</small></div>
      <div class="blue"><big>${ready.length}</big><small>pull request${ready.length === 1 ? "" : "s"} ready to merge</small></div>
      <div class="violet"><big>${live}</big><small>merged or deployed</small></div>
    </div>
    ${off("Back office", s.status.backOffice)}${off("GitHub", s.catchUp.github)}${ui.message && !ui.settings ? `<div class="handled">${esc(ui.message)}</div>` : ""}
    <div class="lh"><h2>Needs you</h2><span>questions, merges and approvals, whenever they came in</span></div>
    ${decisions + pulls + inbox || `<div class="quiet pad">Nothing is waiting on you.</div>`}
    <div class="lh"><h2>Agent runs</h2><span>${v.runs.length} in this window</span></div>
    ${runs || `<div class="quiet pad">No runs started or finished in this window.</div>`}
    <div class="lh"><h2>Went live</h2><span>merges and deployments</span></div>
    ${went || `<div class="quiet pad">Nothing merged or deployed in this window.</div>`}
    <div class="lh"><h2>Files and links</h2><span>what the runs made</span></div>
    ${files || `<div class="quiet pad">No files or links mentioned by runs in this window.</div>`}
  </section></div>`;
}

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
  const apps = st.view.snapshot.sources.filter((x) => x !== AGENTS && x !== PLANNER);
  return `<div class="scrim" data-close="1"></div><div class="sheet settings" role="dialog" aria-label="Connections">
    <div class="sh"><h2>Connections</h2><button class="x" data-close="1">Close (Esc)</button></div>
    ${st.demo ? `<p class="demo">Demo mode: synthetic data, nothing is fetched.</p>` : ""}
    <form class="conn" data-form="conn">
      <fieldset><legend>${lg(AGENTS)} Your back office ${status(s.backOffice.state, s.backOffice.message)}</legend>
        <label>Address (the one setup printed)<input name="backOffice" value="${esc(c.backOffice)}" placeholder="https://agent-economy.you.workers.dev" spellcheck="false"></label>
        <div class="row">${c.backOfficeSignedIn ? `<button type="button" data-signout="backOffice">Sign out</button>` : `<button type="button" class="primary" data-signin="backOffice">Sign in with your browser</button>`}<span class="quiet">Read only, always. Answers and approvals open the approval page.</span></div>
      </fieldset>
      <fieldset><legend>${lg("all")} Apps from your agents ${status(s.queueBrief.state, "Waiting")}</legend>
        <p class="quiet">Your own agents read your mail, calendar and other apps in their own sessions and write a queue brief to your back office: labels, counts, times and links, never message text. Each app becomes a folder here.${apps.length ? ` Now: ${apps.map((a) => esc(sourceName(a))).join(", ")}.` : ""}</p>
      </fieldset>
      <fieldset><legend>${lg("github")} GitHub <span class="quiet">optional, read only</span> ${c.github ? status(st.view.snapshot.catchUp.github.state, st.view.snapshot.catchUp.github.message) : ""}</legend>
        <p class="quiet">Your open pull requests with their checks, what merged and what deployed, read through the GitHub CLI (<code>gh</code>) you're signed in to on this Mac. The app never sees your GitHub token and never changes anything.${c.ghInstalled ? "" : " Install it with <code>brew install gh</code>, then run <code>gh auth login</code>."}</p>
        <label class="toggle"><input type="checkbox" data-pref="github" ${c.github ? "checked" : ""}> Show GitHub in "What you missed"</label>
      </fieldset>
      <fieldset><legend>${lg(PLANNER)} Planner <span class="quiet">optional connector</span> ${planner ? status(planner.state, planner.message) : ""}</legend>
        <p class="quiet">Any planner that speaks the small items API in desktop/README.md. Adds dated tasks to the queue, timed ones to your day, and powers quick add.</p>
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
  root.className = `app ${ui.mode === "night" ? "night" : ""} ${compact ? "is-compact" : ""} ${st.pinned ? "is-pinned" : ""}`;
  const active = document.activeElement;
  const keepFocus =
    active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement ? active.dataset.checkin || active.name : undefined;
  root.innerHTML = `${top()}${ui.mode === "missed" ? "" : dayStrip()}${ui.mode === "night" ? night() : ui.mode === "missed" ? missed() : morning(compact)}${ui.calendar ? calendar() : ""}${ui.settings ? settingsSheet() : ""}${ui.sheet && compact && !ui.settings ? sheetDetail() : ""}${
    ui.toast
      ? `<div class="toast">${esc(ui.toast.text)}${ui.toast.undo ? ` <button data-undo="${esc(ui.toast.undo)}">Undo</button>` : ""}</div>`
      : ""
  }`;
  for (const el of root.querySelectorAll<HTMLElement>("[data-top]")) el.style.top = `${el.dataset.top}px`;
  for (const el of root.querySelectorAll<HTMLElement>("[data-h]")) el.style.height = `${el.dataset.h}px`;
  if (keepFocus) {
    const el = root.querySelector<HTMLElement>(`[data-checkin="${keepFocus}"], [name="${keepFocus}"]`);
    el?.focus();
  }
  root.querySelector(".qi.sel")?.scrollIntoView({ block: "nearest" });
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
  if (f.mode) ui.mode = f.mode;
  ui.calendar = !!f.calendar;
  ui.settings = !!f.settings;
  if (f.itemId) {
    ui.mode = "morning";
    ui.folder = "all";
    ui.sel = f.itemId;
    ui.sheet = compactMode();
  }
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
  showToast(`Done: ${q?.title ?? ""}`, id);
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

root?.addEventListener("click", (e) => {
  const t = e.target;
  if (!(t instanceof Element)) return;
  const at = <T extends string>(attr: T) => t.closest<HTMLElement>(`[data-${attr}]`);
  const d = at("done");
  if (d?.dataset.done) return void done(d.dataset.done);
  const l = at("later");
  if (l?.dataset.later) return void later(l.dataset.later);
  const u = at("undo");
  if (u?.dataset.undo) {
    ui.toast = undefined;
    return void api.undo(u.dataset.undo);
  }
  const w = at("window");
  if (w?.dataset.window) {
    const match = WINDOWS.find((x) => x === w.dataset.window);
    if (match) ui.window = match;
    return render();
  }
  const rv = at("reveal");
  if (rv?.dataset.reveal) return void api.reveal(rv.dataset.reveal);
  const o = at("open");
  if (o?.dataset.open) return void api.open(o.dataset.open);
  const m = at("mode");
  if (m?.dataset.mode === "morning" || m?.dataset.mode === "night" || m?.dataset.mode === "missed") {
    ui.mode = m.dataset.mode;
    ui.calendar = false;
    return render();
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
  if (a?.dataset.act === "seen") {
    ui.window = "last";
    showToast("Marked all seen. New things show up here from now on.");
    return void api.markSeen();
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
    if (ui.mode === "night") ui.mode = "morning";
    ui.sheet = compactMode();
    return render();
  }
});

root?.addEventListener("change", (e) => {
  const t = e.target;
  if (t instanceof HTMLInputElement && t.dataset.pref === "login") void api.setLaunchAtLogin(t.checked);
  if (t instanceof HTMLInputElement && t.dataset.pref === "github") void api.setGithub(t.checked);
});

let checkinTimer: number | undefined;
root?.addEventListener("input", (e) => {
  const t = e.target;
  if (!(t instanceof HTMLTextAreaElement) || !t.dataset.checkin || !st) return;
  st.checkin = { ...st.checkin, [t.dataset.checkin]: t.value };
  const answers = st.checkin;
  window.clearTimeout(checkinTimer);
  checkinTimer = window.setTimeout(() => void api.saveCheckin(answers), 500);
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
  if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) {
    if (e.key === "Escape") e.target.blur();
    return;
  }
  if (e.key === "Escape") {
    ui.calendar = false;
    ui.settings = false;
    ui.sheet = false;
    return render();
  }
  if (e.metaKey && e.key === "r") return void api.refresh();
  // The queue's keys act only on the queue.
  if (ui.mode !== "morning") return;
  if (e.key === "ArrowDown" || e.key === "j") return move(1);
  if (e.key === "ArrowUp" || e.key === "k") return move(-1);
  if (!ui.sel) return;
  if (e.key === "e") return void done(ui.sel);
  if (e.key === "l") return void later(ui.sel);
  if (e.key === "Enter") {
    const q = openItems().find((i) => i.id === ui.sel);
    if (q?.url) void api.open(q.url);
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
// Keep the clock and the day strip current without a refresh.
window.setInterval(render, 60_000);

api.onState((s) => {
  st = s;
  applyFocus(s);
  render();
});
void api.getState().then((s) => {
  st = s;
  applyFocus(s);
  render();
});
