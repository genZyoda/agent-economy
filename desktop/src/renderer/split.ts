// The handle between the queue and the detail pane. Drag it to set the pane's
// width live; drag the pane most of the way off the right edge and it's put
// away, leaving a tab on the edge to click or drag back. The width and whether
// it's away are kept on this Mac. Only a CSS variable changes while dragging,
// so nothing is redrawn under the pointer; the rules live in shared/split.ts.
import { dragWidth, keyStep, maxPane, paneWidth, parseSplit, release, type Split, PANE_MIN } from "../shared/split.ts";

const KEY = "detailPane";

let split: Split = ((): Split => {
  try {
    return parseSplit(localStorage.getItem(KEY));
  } catch {
    return parseSplit(null);
  }
})();

export const paneOpen = (): boolean => !split.collapsed;

function keep(next: Split): void {
  split = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(split));
  } catch {
    // Kept for this window only.
  }
}

/** The handle (pane open) or the edge tab (pane away), drawn between the queue and the pane. */
export function handleHtml(): string {
  const w = window.innerWidth;
  if (split.collapsed)
    return `<button class="pane-tab" data-split="tab" title="Show details: click, or drag left (])" aria-label="Show details" aria-expanded="false"><span>Details</span></button>`;
  return `<div class="split" data-split="handle" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Detail pane width: drag, or use the arrow keys; drag right off the edge to hide (])" aria-valuemin="${PANE_MIN}" aria-valuemax="${maxPane(w)}" aria-valuenow="${paneWidth(split, w)}" title="Drag to resize; drag off the right edge to hide; double-click to reset"></div>`;
}

/** Sets the pane's width on the page after a render (through the CSSOM: the CSP forbids inline styles). */
export function applySplit(root: HTMLElement): void {
  // A redraw in the middle of a drag (the clock, fresh state) keeps the pane where the pointer has it.
  root.style.setProperty("--pane-w", `${live ? live.width : paneWidth(split, window.innerWidth)}px`);
  root.querySelector(".body")?.classList.toggle("closing", !!live?.closing);
  // A render resets the window's classes; the drag's own class comes back with it.
  root.classList.toggle("resizing", !!live);
}

/** Where the pane is while its handle is held. */
let live: { width: number; closing: boolean } | undefined;

interface Hooks {
  root: HTMLElement;
  /** Redraws the window after the pane opens or closes. */
  render: () => void;
}

export function setupSplit({ root, render }: Hooks): { toggle: (open?: boolean) => void } {
  let drag: { startX: number; startW: number; from: Split; moved: boolean; id: number } | undefined;
  // The click that ends a drag isn't a click on the tab.
  let dragged = false;

  const toggle = (open?: boolean) => {
    const want = open ?? split.collapsed;
    if (want === !split.collapsed) return;
    keep({ ...split, collapsed: !want });
    render();
  };

  root.addEventListener("pointerdown", (e) => {
    const t = e.target;
    if (!(t instanceof Element) || e.button !== 0) return;
    const h = t.closest<HTMLElement>("[data-split]");
    if (!h) return;
    const open = h.dataset.split === "handle";
    drag = { startX: e.clientX, startW: open ? paneWidth(split, window.innerWidth) : 0, from: split, moved: false, id: e.pointerId };
    if (open) e.preventDefault();
  });

  window.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.startX;
    if (!drag.moved && Math.abs(dx) < 4) return;
    live = dragWidth(drag.startW, dx, window.innerWidth);
    if (!drag.moved) {
      drag.moved = true;
      // The window keeps the pointer for the whole drag, even if the handle is redrawn under it.
      root.setPointerCapture(e.pointerId);
      // Dragging the tab out brings the pane back first, at the pointer.
      if (split.collapsed) {
        split = { ...split, collapsed: false };
        render();
      }
    }
    applySplit(root);
  });

  const end = (e: PointerEvent) => {
    const d = drag;
    if (!d || e.pointerId !== d.id) return;
    drag = undefined;
    live = undefined;
    root.classList.remove("resizing");
    if (root.hasPointerCapture(e.pointerId)) root.releasePointerCapture(e.pointerId);
    if (!d.moved) return;
    dragged = true;
    window.setTimeout(() => (dragged = false), 0);
    // A drag the system cancels puts the pane back where it was.
    keep(e.type === "pointercancel" ? d.from : release(d.from, d.startW, e.clientX - d.startX, window.innerWidth));
    render();
  };
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);

  // The click that ends a drag reaches nothing: not the tab, and not Done, Later or Merge under the pointer.
  window.addEventListener(
    "click",
    (e) => {
      if (!dragged) return;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
  root.addEventListener("click", (e) => {
    const t = e.target;
    if (t instanceof Element && t.closest('[data-split="tab"]')) toggle(true);
  });
  root.addEventListener("dblclick", (e) => {
    const t = e.target;
    if (t instanceof Element && t.closest('[data-split="handle"]')) {
      keep(parseSplit(null));
      render();
    }
  });
  root.addEventListener("keydown", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement) || !t.dataset.split) return;
    // On the tab, Enter and Space only bring the pane back; they don't also reach the queue's keys.
    if (t.dataset.split === "tab") {
      if (e.key !== "Enter" && e.key !== " " && e.key !== "ArrowLeft") return;
      e.preventDefault();
      e.stopPropagation();
      toggle(true);
      root.querySelector<HTMLElement>('[data-split="handle"]')?.focus();
      return;
    }
    const next = keyStep(split, e.key, window.innerWidth);
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    keep(next);
    render();
    // Keep the keyboard on the handle (or on the tab, once the pane is away).
    root.querySelector<HTMLElement>("[data-split]")?.focus();
  });

  return { toggle };
}
