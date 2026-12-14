// The floating companion: a small card, always on top, that shows a session's
// new reply wherever the owner is. Reply opens it into the conversation;
// Open puts it away and opens the app on that session. It sends only what the
// owner types, and every string is escaped.
import { morphChildren, morphInner, syncAttributes } from "./morph.ts";
import { STATE_NAMES, type SessionView } from "../shared/sessions.ts";
import type { LifeJourneyApi } from "../shared/ipc.ts";
import { chatEntries, chatState, pendingFor, stillPending, type Pending } from "../shared/chat.ts";
import { markdownHtml, markdownPreview } from "../shared/markdown.ts";
import { composerKey, livePreview, syncComposer } from "./composer.ts";
import { follow, isPinned, LATEST_HTML, pinToBottom } from "./follow.ts";
import { attachFiles, carriesFiles, chipsHtml, imageFiles, sentImagesHtml, type Attached } from "./attach.ts";
import { withAttachments } from "../shared/attachments.ts";

declare global {
  interface Window {
    lifeJourney: LifeJourneyApi;
  }
}

const api = window.lifeJourney;
const card = document.getElementById("card");
const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c] ?? c);
const shortTitle = (s: SessionView) => s.title.replace(/^(Brief|Do it) · /, "");

let session: SessionView | undefined;
let expanded = false;
/** What the owner sent from here that T3 Code doesn't show yet. */
let pending: Pending[] = [];
/** Images dropped or pasted into the reply box, waiting to go with the next message. */
let attached: Attached[] = [];
let error = "";
/** The last link error shown, so a link that then opens clears only that. */
let linkError = "";
/** What's on screen, so polling redraws only when something changed. */
let drawn = "";
/** The session and size on screen, to tell a small update from a new layout. */
let shape = "";

function head(s: SessionView): string {
  return `<div class="hd"><span class="dot" aria-hidden="true"></span><span class="who">Employee 0 · ${esc(STATE_NAMES[chatState(s, pending)])}</span>
    ${expanded ? '<button class="ic" data-act="small" title="Make it small" aria-label="Make it small">⌄</button>' : ""}
    <button class="ic" data-act="open" title="Open in Life Journey" aria-label="Open in Life Journey">↗</button>
    <button class="ic" data-act="close" title="Put it away (Esc)" aria-label="Put it away">×</button></div>`;
}

const PREVIEW_MAX = 160;
/** The agent's latest reply, all its messages together. */
const lastReply = (s: SessionView) =>
  chatEntries(s, [])
    .filter((e) => e.role === "agent")
    .at(-1)?.text ?? "";

/** What went wrong last (a send or a link that didn't open), on either card. */
const errorLine = () => (error ? `<div class="err">${esc(error)}</div>` : "");

/** Puts the error line in step with `error` on the big card without redrawing the box being typed in. */
function syncError(c: HTMLElement): void {
  const line = c.querySelector<HTMLElement>(".err");
  if (!error) return void line?.remove();
  if (line) line.textContent = error;
  else c.querySelector(".comp")?.insertAdjacentHTML("beforebegin", errorLine());
}

function small(s: SessionView): string {
  const reply = lastReply(s);
  const said = s.state === "working" ? "<p>Working on it…</p>" : reply ? markdownPreview(reply, PREVIEW_MAX) : "<p>No reply yet.</p>";
  return `${head(s)}<div class="tt">${esc(shortTitle(s))}</div>
    <div class="said md" data-act="big" title="Open the conversation">${said}</div>
    ${errorLine()}
    <div class="acts"><button class="go" data-act="big">Reply</button><button data-act="open">Open in Life Journey</button></div>`;
}

function messages(s: SessionView): string {
  const entries = chatEntries(s, pending);
  const working = chatState(s, pending) === "working" && !entries.at(-1)?.streaming;
  return `${entries
    .map((e) =>
      e.role === "agent"
        ? `<div class="m agent"><div class="by">Employee 0</div><div class="md">${markdownHtml(e.text, e.streaming)}</div></div>`
        : `<div class="m you${e.pending ? " pending" : ""}">${e.note ? `<div class="note">${esc(e.note)}</div>` : ""}${e.text.trim() ? `<div class="md">${markdownHtml(e.text)}</div>` : ""}${sentImagesHtml(e.images)}</div>`,
    )
    .join("")}${working ? '<div class="m agent typing">Working…</div>' : ""}`;
}

function big(s: SessionView): string {
  return `${head(s)}<div class="tt">${esc(shortTitle(s))}</div>
    <div class="msgs">${messages(s)}</div>${LATEST_HTML}
    ${errorLine()}
    <div class="comp" data-composer="chat" data-drop="1">${livePreview("")}<div class="att">${chipsHtml("c", attached)}</div><textarea rows="2" placeholder="Reply to Employee 0…  ↩ to send · ⇧↩ new line" aria-label="Your reply"></textarea><button data-act="send" data-compose-send ${attached.length ? "" : "disabled"}>Send</button></div>`;
}

function render(): void {
  if (!card) return;
  const s = session;
  if (!s) {
    card.className = "cp in";
    card.innerHTML = `<div class="hd"><span class="who">No session to show</span><button class="ic" data-act="close" aria-label="Put it away">×</button></div>`;
    return;
  }
  const key = JSON.stringify([s.threadId, s.state, s.messages, pending, expanded, error]);
  if (key === drawn) return;
  const nextShape = `${s.threadId}|${expanded}`;
  const sameShape = nextShape === shape;
  drawn = key;
  shape = nextShape;
  card.className = `cp in st-${chatState(s, pending)} ${expanded ? "big" : ""}`;
  const box = card.querySelector<HTMLElement>(".msgs");
  const text = card.querySelector("textarea");
  if (expanded && sameShape && box && text) {
    // Keep what the owner is typing: redraw only the messages, the header and the error line.
    follow(box);
    const stick = isPinned(box);
    morphInner(box, messages(s));
    if (stick) pinToBottom(box);
    const hd = card.querySelector(".hd");
    const tpl = document.createElement("template");
    tpl.innerHTML = head(s);
    const nextHd = tpl.content.firstElementChild;
    if (hd && nextHd) {
      syncAttributes(hd, nextHd);
      morphChildren(hd, nextHd);
    }
    syncError(card);
    return;
  }
  card.innerHTML = expanded ? big(s) : small(s);
  if (!expanded) fitPreview(s);
  const fresh = card.querySelector<HTMLElement>(".msgs");
  if (fresh) {
    follow(fresh);
    pinToBottom(fresh);
  }
  if (expanded) card.querySelector("textarea")?.focus();
}

/** Shortens the preview, at a word, until it fits the card: no line is ever cut through. */
function fitPreview(s: SessionView): void {
  const said = card?.querySelector<HTMLElement>(".said");
  const reply = lastReply(s);
  if (!said || !reply || s.state === "working") return;
  for (let max = PREVIEW_MAX; said.scrollHeight > said.clientHeight + 1 && max > 24; max -= 10)
    said.innerHTML = markdownPreview(reply, max);
}

async function load(): Promise<void> {
  const got = await api.getCompanion().catch(() => null);
  if (!got) return;
  if (got.session?.threadId !== session?.threadId) {
    pending = [];
    attached = [];
  }
  session = got.session;
  expanded = got.expanded;
  pending = stillPending(session, pending, Date.now());
  if (expanded && session?.unread) void api.sessionSeen(session.threadId);
  render();
}

async function setBig(on: boolean): Promise<void> {
  expanded = on;
  await api.companionExpand(on);
  if (on && session?.unread) void api.sessionSeen(session.threadId);
  render();
}

/** Sends go one after another, in the order the owner pressed send. */
let queue: Promise<unknown> = Promise.resolve();

function drawChips(): void {
  const row = card?.querySelector(".comp .att");
  if (row) row.innerHTML = chipsHtml("c", attached);
  const box = card?.querySelector("textarea");
  if (box) syncComposer(box);
}

function send(): void {
  const s = session;
  const t = card?.querySelector("textarea");
  const text = t?.value.trim() ?? "";
  const images = attached;
  if (!s || !t || (!text && !images.length)) return;
  // The words leave the box at once and wait on screen until T3 Code shows them.
  error = "";
  t.value = "";
  attached = [];
  drawChips();
  const sent = pendingFor(
    s,
    withAttachments(
      text,
      images.map((a) => a.path),
    ),
    Date.now(),
  );
  pending = [...pending, sent];
  render();
  queue = queue.then(async () => {
    const r = await api
      .sessionSend(
        s.threadId,
        text,
        images.map((a) => a.id),
      )
      .catch(() => ({ ok: false, message: "Couldn't reach T3 Code." }));
    if (r.ok) return;
    pending = pending.filter((p) => p !== sent);
    const box = card?.querySelector("textarea");
    if (box) box.value = box.value ? `${text}\n${box.value}` : text;
    attached = [...images, ...attached];
    drawChips();
    error = r.message ?? "Couldn't send.";
    render();
  });
}

async function addImages(files: File[]): Promise<void> {
  if (!files.length) return;
  const r = await attachFiles(api, files, attached.length);
  attached = [...attached, ...r.added];
  drawChips();
  if (r.error) {
    error = r.error;
    render();
  }
}

// Images dropped on the reply box, or pasted into it, go with the next message.
card?.addEventListener("dragover", (e) => {
  const comp = e.target instanceof Element ? e.target.closest(".comp") : null;
  if (!comp || !carriesFiles(e.dataTransfer)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  comp.classList.add("dropping");
});
card?.addEventListener("dragleave", (e) => {
  const comp = e.target instanceof Element ? e.target.closest(".comp") : null;
  if (comp && !(e.relatedTarget instanceof Node && comp.contains(e.relatedTarget))) comp.classList.remove("dropping");
});
card?.addEventListener("drop", (e) => {
  const comp = e.target instanceof Element ? e.target.closest(".comp") : null;
  if (!comp) return;
  e.preventDefault();
  comp.classList.remove("dropping");
  void addImages(imageFiles(e.dataTransfer));
});
card?.addEventListener("paste", (e) => {
  if (!(e.target instanceof HTMLTextAreaElement)) return;
  const files = imageFiles(e.clipboardData);
  if (!files.length) return;
  e.preventDefault();
  void addImages(files);
});
// Anything dropped anywhere else is ignored, never opened.
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => e.preventDefault());

card?.addEventListener("click", (e) => {
  const t = e.target;
  if (!(t instanceof Element)) return;
  // A link in a message: main opens it (web pages in the browser, threads in T3 Code) or refuses.
  const link = t.closest<HTMLElement>("[data-open]")?.dataset.open;
  if (link)
    return void api
      .open(link)
      .catch(() => ({ ok: false, message: "That link didn't open." }))
      .then((r) => {
        // A link that opens clears an earlier link's error, never a send's.
        if (r.ok) {
          if (!error || error !== linkError) return;
          error = "";
          return render();
        }
        error = linkError = r.message ?? "That link didn't open.";
        render();
      });
  const act = t.closest<HTMLElement>("[data-act]")?.dataset.act;
  if (act === "big") return void setBig(true);
  if (act === "small") return void setBig(false);
  if (act === "open") return void api.companionOpen();
  if (act === "close") return void api.companionClose();
  if (act === "send") return send();
  const un = t.closest<HTMLElement>("[data-unattach]")?.dataset.unattach;
  if (un) {
    attached = attached.filter((a) => a.id !== un);
    drawChips();
  }
});

card?.addEventListener("input", (e) => {
  if (e.target instanceof HTMLTextAreaElement) syncComposer(e.target);
});

document.addEventListener("keydown", (e) => {
  if (composerKey(e)) return;
  if (e.key === "Escape") void (expanded ? setBig(false) : api.companionClose());
});

api.onCompanion(() => {
  drawn = "";
  shape = "";
  void load();
});
void load();
// A turn in its session ended: show the reply. Nothing asks in between.
api.onSessions(() => void load());
