// `--demo --check-arrival`: a test that runs in the real app. For each take
// (card, receipt, big number) and each brief (morning, night) it shows the
// arrival card with the synthetic demo data, finds "Later" on screen, checks
// that nothing (a glow, a tail, an edge) sits on top of it, clicks it with a
// real input event, and checks the card went away and was snoozed. It also
// checks "Read the brief" the same way, and that reading the brief in the
// window puts the card away as read. Exits non-zero on any failure.
import type { BrowserWindow } from "electron";
import type { ArrivalStyle } from "../shared/ipc.ts";

type Take = Exclude<ArrivalStyle, "off">;
type Slot = "morning" | "night";

interface Driver {
  arrive: (style: Take, slot: Slot) => boolean;
  getArrival: () => BrowserWindow | null;
  /** Opens the card's brief in the main window, as the owner would without touching the card. */
  readInWindow: () => void;
  /** How the last card was put away: "later", "read", or null if it wasn't. */
  lastDismiss: () => "later" | "read" | null;
  resetDismiss: () => void;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const Point = (v: unknown): { x: number; y: number; hit: boolean } | null => {
  if (typeof v !== "object" || v === null) return null;
  const x = "x" in v && typeof v.x === "number" ? v.x : NaN;
  const y = "y" in v && typeof v.y === "number" ? v.y : NaN;
  const hit = "hit" in v && v.hit === true;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y, hit } : null;
};

async function press(win: BrowserWindow, selector: string): Promise<string | null> {
  // Wait for the slide-in and a few frames of the glow's drift, so the check
  // sees the card where a person would click it.
  await wait(1400);
  const got: unknown = await win.webContents.executeJavaScript(
    `(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b) return null;
      const r = b.getBoundingClientRect(); const x = Math.round(r.x + r.width * 0.8), y = Math.round(r.y + r.height / 2);
      const top = document.elementFromPoint(x, y); return { x, y, hit: !!top && b.contains(top) }; })()`,
  );
  const p = Point(got);
  if (!p) return `no ${selector} button`;
  if (!p.hit) return `${selector} is covered by another element at its right side`;
  win.webContents.sendInputEvent({ type: "mouseMove", x: p.x, y: p.y });
  win.webContents.sendInputEvent({ type: "mouseDown", x: p.x, y: p.y, button: "left", clickCount: 1 });
  win.webContents.sendInputEvent({ type: "mouseUp", x: p.x, y: p.y, button: "left", clickCount: 1 });
  await wait(700);
  return null;
}

export async function checkArrival(d: Driver): Promise<boolean> {
  const failures: string[] = [];
  for (const style of ["card", "receipt", "number"] as const) {
    for (const slot of ["morning", "night"] as const) {
      for (const [selector, want] of [
        ["[data-close]", "later"],
        ["[data-open]", "read"],
      ] as const) {
        const name = `${style} · ${slot} · ${want === "later" ? "Later" : "Read the brief"}`;
        d.resetDismiss();
        if (!d.arrive(style, slot)) {
          failures.push(`${name}: no ${slot} brief to show`);
          continue;
        }
        const win = d.getArrival();
        if (!win) {
          failures.push(`${name}: no card window`);
          continue;
        }
        await new Promise<void>((r) => (win.webContents.isLoading() ? win.webContents.once("did-finish-load", () => r()) : r()));
        const err = await press(win, selector);
        const gone = win.isDestroyed();
        if (err) failures.push(`${name}: ${err}`);
        else if (!gone) failures.push(`${name}: the card is still on screen`);
        else if (d.lastDismiss() !== want) failures.push(`${name}: put away as ${d.lastDismiss() ?? "nothing"}, wanted ${want}`);
        process.stdout.write(`${err || !gone || d.lastDismiss() !== want ? "FAIL" : "ok  "} ${name}\n`);
        if (!win.isDestroyed()) win.destroy();
      }
    }
  }
  // Reading the brief in the window while its card is up puts the card away as read, so it never comes back.
  d.resetDismiss();
  if (d.arrive("card", "morning")) {
    const win = d.getArrival();
    await wait(800);
    d.readInWindow();
    await wait(300);
    const ok = !!win && win.isDestroyed() && d.lastDismiss() === "read";
    if (!ok)
      failures.push(
        `card · read in the window: ${win && !win.isDestroyed() ? "the card is still up" : `put away as ${d.lastDismiss() ?? "nothing"}`}`,
      );
    process.stdout.write(`${ok ? "ok  " : "FAIL"} card · read in the window while the card is up\n`);
    if (win && !win.isDestroyed()) win.destroy();
  }
  for (const f of failures) console.error(`FAIL ${f}`);
  process.stdout.write(failures.length ? `${failures.length} failed\n` : "arrival card: all passed\n");
  return failures.length === 0;
}
