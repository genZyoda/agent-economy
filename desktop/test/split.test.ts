import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import {
  COLLAPSE_AT,
  DEFAULT_SPLIT,
  dragWidth,
  keyStep,
  LIST_MIN,
  maxPane,
  PANE_MIN,
  paneWidth,
  parseSplit,
  RAIL,
  HANDLE,
  release,
} from "../src/shared/split.ts";

describe("the queue and detail split", () => {
  it("reads back what was kept, and falls back to the default on anything else", () => {
    expect(parseSplit(JSON.stringify({ width: 420, collapsed: true }))).toEqual({ width: 420, collapsed: true });
    expect(parseSplit(null)).toEqual(DEFAULT_SPLIT);
    expect(parseSplit("not json")).toEqual(DEFAULT_SPLIT);
    // Out-of-range widths are brought within range, not dropped: a pane wider than 4000px on two displays comes back.
    expect(parseSplit(JSON.stringify({ width: 12, collapsed: false }))).toEqual({ width: PANE_MIN, collapsed: false });
    expect(parseSplit(JSON.stringify({ width: 5200, collapsed: false }))).toEqual({ width: 5200, collapsed: false });
    expect(parseSplit(JSON.stringify({ width: null, collapsed: false }))).toEqual(DEFAULT_SPLIT);
    expect(parseSplit(JSON.stringify({ width: "wide" }))).toEqual(DEFAULT_SPLIT);
  });

  it("leaves the queue its minimum width at half a screen", () => {
    const w = 1000;
    expect(maxPane(w)).toBe(w - RAIL - HANDLE - LIST_MIN);
    expect(paneWidth({ width: 900, collapsed: false }, w)).toBe(maxPane(w));
    expect(paneWidth({ width: 320, collapsed: false }, w)).toBe(320);
    // A narrow window never draws the pane under its minimum.
    expect(paneWidth({ width: 320, collapsed: false }, 700)).toBe(PANE_MIN);
  });

  it("follows the pointer while held, and shows it's about to close below the threshold", () => {
    expect(dragWidth(380, -40, 1400)).toEqual({ width: 420, closing: false });
    expect(dragWidth(380, -2000, 1000)).toEqual({ width: maxPane(1000), closing: false });
    expect(dragWidth(380, 120, 1000)).toEqual({ width: 260, closing: false });
    expect(dragWidth(380, 380 - COLLAPSE_AT + 1, 1000).closing).toBe(true);
  });

  it("collapses when let go past the threshold, keeping the chosen width for next time", () => {
    const before = { width: 420, collapsed: false };
    expect(release(before, 420, 300, 1400)).toEqual({ width: 420, collapsed: true });
    expect(release(before, 420, 150, 1400)).toEqual({ width: PANE_MIN, collapsed: false });
    expect(release(before, 420, -60, 1400)).toEqual({ width: 480, collapsed: false });
  });

  it("opens again when the edge is dragged back from closed, and a click on it does nothing", () => {
    const closed = { width: 420, collapsed: true };
    expect(release(closed, 0, -360, 1400)).toEqual({ width: 360, collapsed: false });
    expect(release(closed, 0, -3, 1400)).toEqual(closed);
  });

  it("moves with the keyboard and closes past its minimum", () => {
    const open = { width: 320, collapsed: false };
    expect(keyStep(open, "ArrowLeft", 1400)).toEqual({ width: 344, collapsed: false });
    expect(keyStep(open, "ArrowRight", 1400)).toEqual({ width: 320, collapsed: true });
    expect(keyStep(open, "Enter", 1400)).toEqual({ width: 320, collapsed: true });
    expect(keyStep({ width: 320, collapsed: true }, "ArrowLeft", 1400)).toEqual(open);
    expect(keyStep(open, "x", 1400)).toBe(undefined);
  });
});
