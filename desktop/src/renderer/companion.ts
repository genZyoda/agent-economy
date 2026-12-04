// The floating companion: a small card, always on top, that shows a session's
// new reply wherever the owner is. Reply opens it into the conversation;
// Open puts it away and opens the app on that session. It sends only what the
// owner types, and every string is escaped.
import { STATE_NAMES, type SessionView } from "../shared/sessions.ts";
import type { LifeAlertApi } from "../shared/ipc.ts";
import { messageHtml } from "./sessions.ts";

declare global {
  interface Window {
    lifeAlert: LifeAlertApi;
  }
}

const api = window.lifeAlert;
const card = document.getElementById("card");
const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c] ?? c);
const shortTitle = (s: SessionView) => s.title.replace(/^(Brief|Do it) · /, "");

let session: SessionView | undefined;
let expanded = false;
let sending = false;
let error = "";
/** What's on screen, so polling redraws only when something changed. */
let drawn = "";
/** The session and size on screen, to tell a small update from a new layout. */
let shape = "";

function head(s: SessionView): string {
  return `<div class="hd"><span class="dot" aria-hidden="true"></span><span class="who">Employee 0 · ${esc(STATE_NAMES[s.state])}</span>
    ${expanded ? '<button class="ic" data-act="small" title="Make it small" aria-label="Make it small">⌄</button>' : ""}
    <button class="ic" data-act="open" title="Open in Life Alert" aria-label="Open in Life Alert">↗</button>
    <button class="ic" data-act="close" title="Put it away (Esc)" aria-label="Put it away">×</button></div>`;
}

function small(s: SessionView): string {
  const said = s.state === "working" ? "Working on it…" : s.latest || "No reply yet.";
  return `${head(s)}<div class="tt">${esc(shortTitle(s))}</div>
    <div class="said" data-act="big">${esc(said)}</div>
    <div class="acts"><button class="go" data-act="big">Reply</button><button data-act="open">Open in Life Alert</button></div>`;
}

function messages(s: SessionView): string {
  return `${s.messages.map((m) => `<div class="m ${m.role}">${m.role === "agent" ? '<div class="by">Employee 0</div>' : ""}${messageHtml(m.text)}</div>`).join("")}${s.state === "working" ? '<div class="m agent typing">Working…</div>' : ""}`;
}

function big(s: SessionView): string {
  return `${head(s)}<div class="tt">${esc(shortTitle(s))}</div>
    <div class="msgs">${messages(s)}</div>
    ${error ? `<div class="err">${esc(error)}</div>` : ""}
    <div class="comp"><textarea rows="2" placeholder="Reply to Employee 0…  ⌘↩" aria-label="Your reply"></textarea><button data-act="send" ${sending ? "disabled" : ""}>Send</button></div>`;
}

function render(): void {
  if (!card) return;
  const s = session;
  if (!s) {
    card.className = "cp in";
    card.innerHTML = `<div class="hd"><span class="who">No session to show</span><button class="ic" data-act="close" aria-label="Put it away">×</button></div>`;
    return;
  }
  const key = JSON.stringify([s.threadId, s.state, s.messages.length, s.latest, expanded, sending, error]);
  if (key === drawn) return;
  const nextShape = `${s.threadId}|${expanded}`;
  const sameShape = nextShape === shape;
  drawn = key;
  shape = nextShape;
  card.className = `cp in st-${s.state} ${expanded ? "big" : ""}`;
  const box = card.querySelector<HTMLElement>(".msgs");
  const text = card.querySelector("textarea");
  if (expanded && sameShape && box && text) {
    // Keep what the owner is typing: redraw only the messages and the header.
    const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
    box.innerHTML = messages(s);
    if (stick) box.scrollTop = box.scrollHeight;
    const hd = card.querySelector(".hd");
    if (hd) hd.outerHTML = head(s);
    const send = card.querySelector<HTMLButtonElement>('[data-act="send"]');
    if (send) send.disabled = sending;
    return;
  }
  card.innerHTML = expanded ? big(s) : small(s);
  const fresh = card.querySelector<HTMLElement>(".msgs");
  if (fresh) fresh.scrollTop = fresh.scrollHeight;
  if (expanded) card.querySelector("textarea")?.focus();
}

async function load(): Promise<void> {
  const got = await api.getCompanion().catch(() => null);
  if (!got) return;
  session = got.session;
  expanded = got.expanded;
  if (expanded && session?.unread) void api.sessionSeen(session.threadId);
  render();
}

async function setBig(on: boolean): Promise<void> {
  expanded = on;
  await api.companionExpand(on);
  if (on && session?.unread) void api.sessionSeen(session.threadId);
  render();
}

async function send(): Promise<void> {
  const s = session;
  const t = card?.querySelector("textarea");
  const text = t?.value.trim() ?? "";
  if (!s || !t || !text || sending) return;
  sending = true;
  error = "";
  render();
  const r = await api.sessionSend(s.threadId, text).catch(() => ({ ok: false, message: "Couldn't reach T3 Code." }));
  sending = false;
  if (r.ok) {
    t.value = "";
    session = { ...s, state: "working", messages: [...s.messages, { role: "you", text }] };
  } else error = r.message ?? "Couldn't send.";
  render();
}

card?.addEventListener("click", (e) => {
  const t = e.target;
  if (!(t instanceof Element)) return;
  const act = t.closest<HTMLElement>("[data-act]")?.dataset.act;
  if (act === "big") return void setBig(true);
  if (act === "small") return void setBig(false);
  if (act === "open") return void api.companionOpen();
  if (act === "close") return void api.companionClose();
  if (act === "send") return void send();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && e.target instanceof HTMLTextAreaElement) {
    e.preventDefault();
    return void send();
  }
  if (e.key === "Escape") void (expanded ? setBig(false) : api.companionClose());
});

api.onCompanion(() => {
  drawn = "";
  shape = "";
  void load();
});
void load();
// While it's up, the conversation keeps itself current.
window.setInterval(() => void load(), 3000);
