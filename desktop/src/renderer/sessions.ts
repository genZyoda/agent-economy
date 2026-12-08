// The Sessions panel: every conversation started from the app (answers and
// comments in a brief, "Do it" tasks), ranked so the ones waiting on the owner
// come first, and the open one as a chat. The conversations are T3 Code
// threads; this only shows them and sends what the owner types.

import { chatEntries, chatState, type ChatEntry, type Pending } from "../shared/chat.ts";
import { markdownHtml } from "../shared/markdown.ts";
import { sentImagesHtml } from "./attach.ts";
import { STATE_NAMES, type SessionView } from "../shared/sessions.ts";

export interface PanelState {
  open: boolean;
  sel?: string;
  list: SessionView[];
  chat?: SessionView;
  /** Messages sent from here that T3 Code doesn't show yet, per thread. */
  pending: Record<string, Pending[]>;
  /** Set when the setup isn't done, to say what's missing. */
  missing?: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

/** A message's text: "> " lines become a quote, blank lines paragraphs, the rest plain. */
export function messageHtml(text: string): string {
  const out: string[] = [];
  let quote: string[] = [];
  const flush = () => {
    if (quote.length) out.push(`<blockquote>${quote.map(esc).join("<br>")}</blockquote>`);
    quote = [];
  };
  for (const para of text.trim().split(/\n{2,}/)) {
    const lines = para.split("\n");
    if (lines.every((l) => l.startsWith(">"))) {
      quote.push(...lines.map((l) => l.replace(/^>\s?/, "")));
      continue;
    }
    flush();
    out.push(`<p>${lines.map(esc).join("<br>")}</p>`);
  }
  flush();
  return out.join("");
}

const fromLabel = (s: SessionView) =>
  s.from.kind === "brief"
    ? s.from.briefTitle
    : s.from.kind === "proposal"
      ? `Proposal: ${s.from.title}`
      : s.from.kind === "run"
        ? `Error report: run ${s.from.runId}`
        : s.from.kind === "routine"
          ? `Missed brief, started on wake: ${s.from.job}`
          : s.from.kind === "ask"
            ? `Asked about: ${s.from.title}`
            : "Planner task";
const shortTitle = (s: SessionView) => s.title.replace(/^(Brief|Do it|Proposal|Ask) · /, "");

/**
 * The Sessions drawer, up from the bottom of the window: the sessions as a row
 * of chips (waiting on you first), and the open one as a chat under them. When
 * it's down, a slim bar along the bottom shows the top session's latest words.
 */
export function panelHtml(p: PanelState, draft: string, chips = ""): string {
  if (!p.open) return peekHtml(p.list);
  const waiting = p.list.filter((s) => s.state === "waiting").length;
  const list = p.list.length
    ? p.list
        .map(
          (
            s,
          ) => `<button class="ss-item ${s.threadId === p.sel ? "on" : ""} st-${s.state}" data-session="${esc(s.threadId)}" title="${esc(`${STATE_NAMES[s.state]} · ${fromLabel(s)}`)}">
        <span class="ss-dot" aria-hidden="true"></span><b>${esc(shortTitle(s))}</b>${s.unread ? '<span class="ss-new" aria-label="New reply"></span>' : ""}
      </button>`,
        )
        .join("")
    : `<p class="quiet ss-empty">Nothing yet. Answer or comment in a brief, or press Do it on a task, and the conversation shows up here.</p>`;
  const c = p.chat && p.chat.threadId === p.sel ? p.chat : undefined;
  const chat = c
    ? `${chatHead(c, p.pending[c.threadId] ?? [])}
      <div class="ss-msgs"><div class="ss-col">${chatBody(c, p.pending[c.threadId] ?? [])}</div></div>
      <div class="ss-comp" data-drop="chat:${esc(c.threadId)}"><div class="att" data-att="chat:${esc(c.threadId)}">${chips}</div><textarea data-draft="chat:${esc(c.threadId)}" rows="2" placeholder="Reply to Employee 0…  ⌘↩ to send · drop or paste images" aria-label="Your reply">${esc(draft)}</textarea><button class="primary" data-act="agentsend">Send</button></div>`
    : `<div class="ss-none quiet">${p.missing ? esc(p.missing) : p.sel ? "Loading the conversation…" : "Pick a session to see the conversation."}</div>`;
  return `<aside class="sess open" aria-label="Sessions" data-sel="${esc(p.sel ?? "")}">
    <button class="ss-grip" data-act="agentclose" aria-label="Put the sessions away"></button>
    <div class="ss-h"><b>Sessions</b><span class="quiet">${waiting ? `${waiting} waiting on you` : "in T3 Code"}</span><button class="ss-x" data-act="agentclose" aria-label="Close sessions">×</button></div>
    <div class="ss-list">${list}</div>
    <div class="ss-chat">${chat}</div>
  </aside>`;
}

/** The open conversation's header: its name, where it stands, where it came from. */
export function chatHead(c: SessionView, pending: readonly Pending[]): string {
  const state = chatState(c, pending);
  return `<div class="ss-ch"><div><b>${esc(shortTitle(c))}</b><span class="ss-pill st-${state}">${esc(STATE_NAMES[state])}</span><span class="ss-from">${esc(fromLabel(c))}</span></div>${c.link ? `<button class="lnk" data-open="${esc(c.link)}">Open in T3 Code ↗</button>` : ""}</div>`;
}

/** One entry: the owner's words as typed, the agent's as Markdown. */
export function entryHtml(e: ChatEntry, cls = "ss"): string {
  if (e.role === "agent")
    return `<div class="${cls}-msg ${cls}-agent"><div class="${cls}-who">Employee 0</div><div class="md">${markdownHtml(e.text, e.streaming)}</div></div>`;
  return `<div class="${cls}-msg ${cls}-you${e.pending ? " pending" : ""}">${e.note ? `<div class="${cls}-note">${esc(e.note)}</div>` : ""}${e.text.trim() ? messageHtml(e.text) : ""}${sentImagesHtml(e.images)}</div>`;
}

/** The conversation, oldest first, with "Working…" while the agent has the turn. */
export function chatBody(c: SessionView, pending: readonly Pending[], cls = "ss"): string {
  const entries = chatEntries(c, pending);
  const working = chatState(c, pending) === "working" && !entries.at(-1)?.streaming;
  return `${entries.map((e) => entryHtml(e, cls)).join("")}${working ? `<div class="${cls}-msg ${cls}-agent ${cls}-typing">Working…</div>` : ""}`;
}

/** The drawer put away: one line with the top session, or nothing when there are none. */
function peekHtml(list: readonly SessionView[]): string {
  const top = list[0];
  if (!top) return "";
  const waiting = list.filter((s) => s.state === "waiting").length;
  const words = top.state === "working" ? "Working…" : top.latest;
  return `<aside class="sess peek" aria-label="Sessions">
    <button class="ss-bar st-${top.state}" data-session="${esc(top.threadId)}">
      <span class="ss-dot" aria-hidden="true"></span>
      <b>${esc(shortTitle(top))}</b>
      <span class="ss-said">${esc(words)}</span>
      <span class="ss-count">${waiting ? `${waiting} waiting on you` : `${list.length} session${list.length === 1 ? "" : "s"}`} ↑</span>
    </button>
  </aside>`;
}
