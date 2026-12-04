// The Sessions panel: every conversation started from the app (answers and
// comments in a brief, "Do it" tasks), ranked so the ones waiting on the owner
// come first, and the open one as a chat. The conversations are T3 Code
// threads; this only shows them and sends what the owner types.

import { STATE_NAMES, type SessionView } from "../shared/sessions.ts";

export interface PanelState {
  open: boolean;
  sel?: string;
  list: SessionView[];
  chat?: SessionView;
  sending: boolean;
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

const fromLabel = (s: SessionView) => (s.from.kind === "brief" ? s.from.briefTitle : "Planner task");

export function panelHtml(p: PanelState, draft: string): string {
  if (!p.open) return "";
  const waiting = p.list.filter((s) => s.state === "waiting").length;
  const list = p.list.length
    ? p.list
        .map(
          (s) => `<button class="ss-item ${s.threadId === p.sel ? "on" : ""} st-${s.state}" data-session="${esc(s.threadId)}">
        <span class="ss-dot" aria-hidden="true"></span>
        <span class="ss-meta"><b>${esc(s.title.replace(/^(Brief|Do it) · /, ""))}</b><span>${esc(STATE_NAMES[s.state])} · ${esc(fromLabel(s))}</span></span>
        ${s.unread ? '<span class="ss-new" aria-label="New reply"></span>' : ""}
      </button>`,
        )
        .join("")
    : `<p class="quiet ss-empty">Nothing yet. Answer or comment in a brief, or press Do it on a task, and the conversation shows up here.</p>`;
  const c = p.chat;
  const chat = c
    ? `<div class="ss-ch"><div><b>${esc(c.title.replace(/^(Brief|Do it) · /, ""))}</b><span class="ss-pill st-${c.state}">${esc(STATE_NAMES[c.state])}</span></div>${c.link ? `<button class="lnk" data-open="${esc(c.link)}">Open in T3 Code ↗</button>` : ""}</div>
      <div class="ss-msgs">${c.messages.map((m) => `<div class="ss-msg ss-${m.role}">${m.role === "agent" ? '<div class="ss-who">Employee 0</div>' : ""}${messageHtml(m.text)}</div>`).join("")}${c.state === "working" ? '<div class="ss-msg ss-agent ss-typing">Working…</div>' : ""}</div>
      <div class="ss-comp"><textarea data-draft="chat:${esc(c.threadId)}" rows="2" placeholder="Reply to Employee 0…  ⌘↩ to send">${esc(draft)}</textarea><button class="primary" data-act="agentsend" ${p.sending ? "disabled" : ""}>Send</button></div>`
    : `<div class="ss-none quiet">${p.missing ? esc(p.missing) : "Pick a session to see the conversation."}</div>`;
  return `<aside class="sess" aria-label="Sessions">
    <div class="ss-h"><b>Sessions</b><span class="quiet">${waiting ? `${waiting} waiting on you` : "in T3 Code"}</span><button class="ss-x" data-act="agentclose" aria-label="Close sessions">×</button></div>
    <div class="ss-list">${list}</div>
    <div class="ss-chat">${chat}</div>
  </aside>`;
}
