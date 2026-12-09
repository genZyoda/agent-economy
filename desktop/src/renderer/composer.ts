// The message boxes: Enter sends (Shift+Enter is a new line), Send can't be
// pressed while there's nothing to send, and what's typed shows as it will
// read once sent, through the app's one Markdown reader, as the owner types.
//
// A box is marked up as a composer: an element with `data-composer` holding
// the textarea, a `.mdlive` preview and the button with `data-compose-send`.
// `data-composer` says what it needs: "chat" words or an image, "words" words,
// "any" nothing (an empty Ask asks for a rundown). `data-long` keeps Enter as
// a new line (free writing); ⌘↩ still sends. A button busy sending carries
// `data-busy` and stays disabled.
import { canSend, enterAction, hasMarkdown } from "../shared/composer.ts";
import { markdownHtml } from "../shared/markdown.ts";

/** What's typed, drawn as it will read, or nothing when it has no Markdown in it. */
export const previewHtml = (text: string): string => (hasMarkdown(text) ? markdownHtml(text, true) : "");

/** The preview above a box, drawn with the box. */
export function livePreview(text: string): string {
  const html = previewHtml(text);
  return `<div class="mdlive md" aria-label="Preview"${html ? "" : " hidden"}>${html}</div>`;
}

/** Whether a composer's send button may be pressed, for drawing it. */
export const sendable = (need: "chat" | "words" | "any", text: string, attachments = 0): boolean =>
  need === "any" || canSend(text, attachments, need === "chat");

const needOf = (c: HTMLElement): "chat" | "words" | "any" =>
  c.dataset.composer === "any" ? "any" : c.dataset.composer === "words" ? "words" : "chat";

/** Puts a composer's Send button and preview in step with what's in its box. */
export function syncComposer(t: HTMLTextAreaElement): void {
  const c = t.closest<HTMLElement>("[data-composer]");
  if (!c) return;
  const ok = sendable(needOf(c), t.value, c.querySelectorAll(".att-chip").length);
  for (const btn of c.querySelectorAll<HTMLButtonElement>("[data-compose-send]")) btn.disabled = !ok || btn.dataset.busy === "1";
  const live = c.querySelector<HTMLElement>(".mdlive");
  if (live && live.dataset.src !== t.value) {
    live.dataset.src = t.value;
    const html = previewHtml(t.value);
    live.innerHTML = html;
    live.hidden = !html;
  }
}

/** Every composer in `scope`, in step with its box (after a redraw or a chip added). */
export function syncComposers(scope: ParentNode | null | undefined): void {
  for (const t of scope?.querySelectorAll<HTMLTextAreaElement>("[data-composer] textarea") ?? []) syncComposer(t);
}

/** Enter in a composer: presses its Send button when it may be pressed. True when the key was taken. */
export function composerKey(e: KeyboardEvent): boolean {
  const t = e.target;
  if (!(t instanceof HTMLTextAreaElement)) return false;
  const c = t.closest<HTMLElement>("[data-composer]");
  if (!c) return false;
  if (enterAction(e, c.dataset.long === "1") !== "send") return false;
  const btn = c.querySelector<HTMLButtonElement>("[data-compose-send]");
  // A box with no Send button here (its agent isn't set up) keeps Enter as typing.
  if (!btn) return false;
  e.preventDefault();
  syncComposer(t);
  if (!btn.disabled) btn.click();
  return true;
}
