// The queue and the detail pane share the window: a handle between them sets
// the pane's width, and dragging the pane most of the way off the right edge
// puts it away so the queue takes the full width. These are the rules for
// that split, kept pure so they're tested; the renderer only draws them.
import { z } from "zod";

/** The apps rail on the left, in CSS pixels (matches `.body` in styles.css). */
export const RAIL = 216;
/** The handle between the queue and the pane. */
export const HANDLE = 8;
/** The narrowest the pane gets while it's open. */
export const PANE_MIN = 300;
/** The narrowest the queue gets while the pane is open. */
export const LIST_MIN = 340;
export const PANE_DEFAULT = 380;
/** Let go with the pane narrower than this and it's put away. */
export const COLLAPSE_AT = 200;
/** Arrow keys on the handle move it this far. */
export const KEY_STEP = 24;

export interface Split {
  /** The width the owner chose; the window may show it narrower. */
  width: number;
  collapsed: boolean;
}

export const DEFAULT_SPLIT: Split = { width: PANE_DEFAULT, collapsed: false };

const SplitSchema = z.object({
  width: z.number().finite(),
  collapsed: z.boolean(),
});
/** Kept widths are brought within these, never thrown away: a wide window or two displays can allow a very wide pane. */
const KEPT_MAX = 100_000;

/** What was kept on this Mac, or the default when there's nothing usable. */
export function parseSplit(raw: string | null | undefined): Split {
  if (!raw) return DEFAULT_SPLIT;
  try {
    const parsed = SplitSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return DEFAULT_SPLIT;
    const width = Math.round(Math.min(Math.max(parsed.data.width, PANE_MIN), KEPT_MAX));
    return { width, collapsed: parsed.data.collapsed };
  } catch {
    return DEFAULT_SPLIT;
  }
}

/** The widest the pane can be in a window this wide, leaving the queue its minimum. */
export function maxPane(windowWidth: number): number {
  return Math.max(PANE_MIN, Math.floor(windowWidth - RAIL - HANDLE - LIST_MIN));
}

/** The width the pane is drawn at: the chosen width, within what this window allows. */
export function paneWidth(split: Split, windowWidth: number): number {
  return Math.round(Math.min(Math.max(split.width, PANE_MIN), maxPane(windowWidth)));
}

/** Where the pane is while the handle is held: it follows the pointer below its minimum, to show it's about to go. */
export function dragWidth(startWidth: number, dx: number, windowWidth: number): { width: number; closing: boolean } {
  const want = startWidth - dx;
  if (want < PANE_MIN) return { width: Math.max(0, Math.round(want)), closing: want < COLLAPSE_AT };
  return { width: Math.min(Math.round(want), maxPane(windowWidth)), closing: false };
}

/** Where the pane settles when the handle is let go. A tiny move from closed (a click) leaves it as it was. */
export function release(before: Split, startWidth: number, dx: number, windowWidth: number): Split {
  const want = startWidth - dx;
  if (want < COLLAPSE_AT) return { width: before.width, collapsed: true };
  return { width: Math.min(Math.max(Math.round(want), PANE_MIN), maxPane(windowWidth)), collapsed: false };
}

/** The handle from the keyboard: arrows widen or narrow it, Enter or Space puts it away or brings it back. */
export function keyStep(split: Split, key: string, windowWidth: number): Split | undefined {
  const shown = paneWidth(split, windowWidth);
  if (key === "Enter" || key === " ") return { ...split, collapsed: !split.collapsed };
  if (split.collapsed) return key === "ArrowLeft" ? { ...split, collapsed: false } : undefined;
  if (key === "ArrowLeft") return { width: Math.min(shown + KEY_STEP, maxPane(windowWidth)), collapsed: false };
  if (key === "ArrowRight") {
    const narrower = shown - KEY_STEP;
    return narrower < PANE_MIN ? { width: split.width, collapsed: true } : { width: narrower, collapsed: false };
  }
  if (key === "Home") return { width: maxPane(windowWidth), collapsed: false };
  if (key === "End") return { width: PANE_MIN, collapsed: false };
  return undefined;
}
