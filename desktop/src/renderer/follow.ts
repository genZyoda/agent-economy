// Keeps a conversation on its newest message while the owner is reading
// there, and exactly where they put it once they scroll up. Whether the owner
// is "at the newest" is decided by what they did (their scrolling), not
// measured again at each redraw, so a reply that grows between polls, an
// image that loads late, or a redraw of the window around the conversation
// never pulls the view away. A "Latest" button shows while they're up.
import { atBottom } from "../shared/composer.ts";

const pinned = new WeakMap<HTMLElement, boolean>();
const lastTop = new WeakMap<HTMLElement, number>();
const watched = new WeakSet<HTMLElement>();

/** Whether the conversation in `box` follows new messages. A box never scrolled follows. */
export const isPinned = (box: HTMLElement): boolean => pinned.get(box) ?? true;

/** Shows the newest message, and follows from now on. */
export function pinToBottom(box: HTMLElement): void {
  pinned.set(box, true);
  box.scrollTop = box.scrollHeight;
  lastTop.set(box, box.scrollTop);
  showLatest(box);
}

const latestOf = (box: HTMLElement) => box.parentElement?.querySelector<HTMLElement>(":scope > .latest");

function showLatest(box: HTMLElement): void {
  const btn = latestOf(box);
  if (btn) btn.hidden = isPinned(box);
}

/**
 * Starts following `box` (once per element): the owner scrolling up stops it,
 * scrolling back down to the end starts it again (it starts as `pinnedAtStart`), and while it follows, any
 * growth of the conversation is shown at once. A `.latest` button beside the
 * box shows while it doesn't follow, and brings the view back down.
 */
export function follow(box: HTMLElement, pinnedAtStart = true): void {
  if (watched.has(box)) return showLatest(box);
  watched.add(box);
  // A conversation redrawn whole while the owner was scrolled up starts out not following.
  pinned.set(box, pinnedAtStart);
  lastTop.set(box, box.scrollTop);
  box.addEventListener(
    "scroll",
    () => {
      const before = lastTop.get(box) ?? 0;
      const top = box.scrollTop;
      lastTop.set(box, top);
      // Exactly at the end always follows (content that shrank moves the view up to it);
      // near the end follows unless the owner is on the way up.
      pinned.set(box, atBottom(box, 2) || (atBottom(box) && top >= before));
      showLatest(box);
    },
    { passive: true },
  );
  // Growth that isn't a scroll (a streamed word, a late image, a message added, the box resized)
  // keeps the newest in view. Messages added later are watched too; once the box leaves the page
  // (a whole redraw replaced it), both watchers stop, so nothing keeps an old conversation alive.
  const stop = (): void => {
    grew.disconnect();
    added.disconnect();
  };
  const grew = new ResizeObserver(() => {
    if (!box.isConnected) return stop();
    if (isPinned(box)) {
      box.scrollTop = box.scrollHeight;
      lastTop.set(box, box.scrollTop);
    }
  });
  const watchChildren = (): void => {
    for (const child of box.children) grew.observe(child);
  };
  const added = new MutationObserver(() => {
    if (!box.isConnected) return stop();
    watchChildren();
  });
  grew.observe(box);
  watchChildren();
  added.observe(box, { childList: true });
  latestOf(box)?.addEventListener("click", () => pinToBottom(box));
  showLatest(box);
}

/** The button that brings a conversation back to its newest message. */
export const LATEST_HTML = '<button type="button" class="latest" hidden aria-label="Jump to the latest message">↓ Latest</button>';
