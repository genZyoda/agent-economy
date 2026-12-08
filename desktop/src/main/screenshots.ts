// `--demo --screenshots`: drives the real app through its main states with
// synthetic data and saves what each window actually drew, plus the tray
// menu as macOS shows it. For review only; nothing here runs normally.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserWindow, Menu, Tray } from "electron";
import type { AppState } from "../shared/ipc.ts";

interface Driver {
  outDir: string;
  showMain: (focus?: AppState["focus"]) => void;
  setPinned: (on: boolean) => void;
  showQuickAdd: () => void;
  getMain: () => BrowserWindow | null;
  getQuick: () => BrowserWindow | null;
  getTray: () => Tray | null;
  trayMenu: () => Menu;
  markAllDone: () => void;
  briefIds: () => string[];
  arrive: (style: "card" | "receipt" | "number") => void;
  getArrival: () => BrowserWindow | null;
  companion: (expanded: boolean) => void;
  getCompanion: () => BrowserWindow | null;
  closeCompanion: () => void;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function shoot(win: BrowserWindow | null, file: string): Promise<void> {
  if (!win) return;
  await wait(700);
  const img = await win.webContents.capturePage();
  writeFileSync(file, img.toPNG());
}

/**
 * Highlights a passage in the open brief the way a person would (a selection
 * and a mouseup), presses Comment, types a note and adds it, shooting the box
 * and then the tray. Uses only the page's own controls.
 */
async function commentFlow(win: BrowserWindow | null, out: (name: string) => string): Promise<void> {
  if (!win) return;
  const run = (js: string) => win.webContents.executeJavaScript(js, true);
  await run(`(() => {
    const walk = document.createTreeWalker(document.querySelector(".rpage") ?? document.body, NodeFilter.SHOW_TEXT);
    let node = walk.nextNode();
    while (node && !(node.parentElement?.closest(".bs .bl") && (node.textContent ?? "").trim().length > 40)) node = walk.nextNode();
    if (!node) return false;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 40);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    return true;
  })()`).catch(() => false);
  await wait(300);
  await shoot(win, out("4c-comment-button.png"));
  await run(`(() => {
    document.querySelector(".cm-btn")?.click();
    const area = document.querySelector(".cm-pop textarea");
    if (area) area.value = "Can this wait until after the launch?";
  })()`).catch(() => undefined);
  await shoot(win, out("4d-comment-box.png"));
  await run(`document.querySelector(".cm-pop .primary")?.click()`).catch(() => undefined);
  await shoot(win, out("4e-comment-tray.png"));
}

/**
 * The morning brief's A2UI markets view: the whole view, a hover on the chart
 * (a real mouse move, so the crosshair and legend follow), a mover clicked
 * through to the chart, the news filtered to a topic, the explainers and the
 * watchlist table sorted. Uses only the page's own controls.
 */
async function blocksFlow(win: BrowserWindow | null, out: (name: string) => string): Promise<void> {
  if (!win) return;
  const run = (js: string) => win.webContents.executeJavaScript(js, true).catch(() => undefined);
  const scrollTo = (sel: string, offset = 150) =>
    run(
      `(() => { const p = document.querySelector(".rpage"), el = document.querySelector(${JSON.stringify(sel)}); if (p && el) p.scrollTop += el.getBoundingClientRect().top - ${offset}; })()`,
    );
  await scrollTo(".bk.a2");
  await wait(300);
  await shoot(win, out("4f-markets-view.png"));
  await scrollTo(".bk.a2 .ct-host", 260);
  const box = await win.webContents
    .executeJavaScript(
      `(() => { const r = document.querySelector(".bk.a2 .ct-host")?.getBoundingClientRect(); return r ? [r.left + r.width * 0.7, r.top + r.height * 0.45] : null; })()`,
      true,
    )
    .catch(() => null);
  if (Array.isArray(box) && typeof box[0] === "number" && typeof box[1] === "number") {
    win.webContents.sendInputEvent({ type: "mouseMove", x: Math.round(box[0]), y: Math.round(box[1]) });
    await wait(300);
    await shoot(win, out("4g-markets-chart-crosshair.png"));
  }
  await run(`document.querySelector('.a2-stat[data-ct-jump="NOVA"]')?.click()`);
  await wait(500);
  await run(`document.querySelector('[data-ct-range="1Y"]')?.click()`);
  await shoot(win, out("4h-markets-mover-to-chart.png"));
  await scrollTo(".bk.a2 .a2-tabs");
  await run(`document.querySelector('.bk.a2 [data-a2-choice="/topic"][data-a2-val="crypto"]')?.click()`);
  await shoot(win, out("4i-markets-news-crypto.png"));
  await run(`document.querySelector('.bk.a2 [data-a2-tab="tabs"][data-a2-idx="1"]')?.click()`);
  await shoot(win, out("4j-markets-explainers.png"));
  await run(`document.querySelector('.bk.a2 [data-a2-tab="tabs"][data-a2-idx="2"]')?.click()`);
  await run(`document.querySelector('.bk.a2 [data-a2-sort="table"][data-a2-col="day"]')?.click()`);
  await shoot(win, out("4k-markets-table-sorted.png"));
  await run(
    `document.querySelector('.bk.a2 [data-a2-tab="tabs"][data-a2-idx="0"]')?.click(); document.querySelector('.bk.a2 [data-a2-choice="/topic"][data-a2-val=""]')?.click(); document.querySelector(".rpage").scrollTop = 0`,
  );
}

/** The night brief's A2UI view, the other owner from the same template: meditation videos and birds chirping. */
async function calmFlow(win: BrowserWindow | null, out: (name: string) => string): Promise<void> {
  if (!win) return;
  const run = (js: string) => win.webContents.executeJavaScript(js, true).catch(() => undefined);
  const scrollTo = (sel: string) =>
    run(
      `(() => { const p = document.querySelector(".rpage"), el = document.querySelector(${JSON.stringify(sel)}); if (p && el) p.scrollTop += el.getBoundingClientRect().top - 150; })()`,
    );
  await scrollTo(".bk.a2");
  await wait(300);
  await shoot(win, out("4m-calm-view.png"));
  await run(`document.querySelector('.bk.a2 [data-a2-val="20"]')?.click()`);
  await run(`document.querySelector('.bk.a2 [data-a2-timer-act="start"]')?.click()`);
  await wait(2300);
  await shoot(win, out("4n-calm-timer-running.png"));
  await run(`document.querySelector('.bk.a2 [data-a2-timer-act="pause"]')?.click()`);
  await wait(400);
  await scrollTo(".bk.a2 .a2-surface > .a2-col > h4.a2-h3:last-of-type");
  await wait(400);
  await shoot(win, out("4o-calm-birdsong.png"));
  await run(`document.querySelector(".rpage").scrollTop = 0`);
}

/** Opens Sessions over the brief with the page's own button, then another session. */
async function sessionsFlow(win: BrowserWindow | null, out: (name: string) => string): Promise<void> {
  if (!win) return;
  const run = (js: string) => win.webContents.executeJavaScript(js, true).catch(() => undefined);
  await run(`document.querySelector('[data-act="clearcomments"]')?.click()`);
  await run(`document.querySelector('[data-act="agent"]')?.click()`);
  await wait(900);
  await shoot(win, out("5a-sessions-brief.png"));
  await run(`document.querySelector('[data-session="demo-notes"]')?.click()`);
  await wait(600);
  await shoot(win, out("5b-sessions-done.png"));
  await run(`document.querySelector('[data-act="closebrief"]')?.click()`);
  await wait(400);
  await shoot(win, out("5c-sessions-home.png"));
  await run(`document.querySelector('[data-act="agentclose"]')?.click()`);
  await wait(400);
  await shoot(win, out("5d-sessions-peek.png"));
}

/** Puts the reader's sticky and floating parts back in the flow (or hides them), so slices of the page stitch into one. */
const FLATTEN = `(() => {
  const page = document.querySelector(".rpage");
  if (!page) return;
  for (const el of page.querySelectorAll("*")) if (getComputedStyle(el).position === "sticky") el.style.position = "static";
  for (const el of document.querySelectorAll("body *")) if (getComputedStyle(el).position === "fixed" && !page.contains(el) && !el.contains(page)) el.style.visibility = "hidden";
})()`;

/**
 * The whole open brief as slices of its scrolling page, top to bottom, for
 * stitching into one tall picture (scripts outside the app do the stitching).
 */
async function fullPageSlices(win: BrowserWindow | null, dir: string, name: string): Promise<void> {
  if (!win) return;
  mkdirSync(dir, { recursive: true });
  const js = (code: string) => win.webContents.executeJavaScript(code, true).catch(() => null);
  await js(FLATTEN);
  await js(`document.querySelector(".rpage").scrollTop = 0`);
  await wait(500);
  const geo: unknown = await js(
    `(() => { const p = document.querySelector(".rpage"); const r = p.getBoundingClientRect(); return [r.left, r.top, r.width, p.clientHeight, p.scrollHeight]; })()`,
  );
  if (!Array.isArray(geo) || !geo.every((n) => typeof n === "number")) return;
  const [left, top, width, view, total] = geo.map((n: number) => Math.round(n));
  if (left === undefined || top === undefined || width === undefined || !view || !total) return;
  let i = 0;
  for (let at = 0; at < total && i < 60; at += view, i++) {
    await js(`document.querySelector(".rpage").scrollTop = ${at}`);
    await wait(450);
    const shown = Math.min(view, total - at);
    // The last slice is shorter: the page can't scroll past its end, so its bottom is what's left.
    const y = top + (view - shown);
    const img = await win.webContents.capturePage({ x: left, y: at + view > total ? y : top, width, height: shown });
    writeFileSync(join(dir, `${name}-${String(i).padStart(2, "0")}.png`), img.toPNG());
  }
}

/** Frames of the owner clicking through the markets view's chart and the feed, for a short recording. */
async function recordBrief(win: BrowserWindow | null, dir: string): Promise<void> {
  if (!win) return;
  mkdirSync(dir, { recursive: true });
  const js = (code: string) => win.webContents.executeJavaScript(code, true).catch(() => null);
  let frame = 0,
    recording = true;
  const grab = (async () => {
    while (recording && frame < 900) {
      const img = await win.webContents.capturePage();
      writeFileSync(join(dir, `f${String(frame++).padStart(4, "0")}.png`), img.toPNG());
      await wait(60);
    }
  })();
  const scrollTo = async (sel: string, offset = 140) => {
    for (let k = 0; k < 12; k++) {
      await js(
        `(() => { const p = document.querySelector(".rpage"), el = document.querySelector(${JSON.stringify(sel)}); if (p && el) p.scrollTop += (el.getBoundingClientRect().top - ${offset}) / ${12 - k}; })()`,
      );
      await wait(45);
    }
  };
  const box: unknown = await js(`document.querySelector(".rpage").scrollTop = 0`);
  void box;
  await wait(900);
  await scrollTo(".bk.a2");
  await wait(900);
  await scrollTo(".bk.a2 .ct-host", 280);
  const r: unknown = await js(
    `(() => { const r = document.querySelector(".bk.a2 .ct-host")?.getBoundingClientRect(); return r ? [r.left, r.top, r.width, r.height] : null; })()`,
  );
  if (Array.isArray(r) && r.every((n) => typeof n === "number")) {
    const [x, y, w, h] = r.map((n: number) => Math.round(n));
    if (x !== undefined && y !== undefined && w !== undefined && h !== undefined)
      for (let k = 0; k <= 30; k++) {
        win.webContents.sendInputEvent({ type: "mouseMove", x: Math.round(x + w * (0.15 + (0.75 * k) / 30)), y: Math.round(y + h * 0.45) });
        await wait(50);
      }
  }
  await wait(400);
  for (const step of [
    `document.querySelector('.bk.a2 [data-ct-range="1Y"]')?.click()`,
    `document.querySelector('.bk.a2 [data-ct-sym="1"]')?.click()`,
    `document.querySelector('.bk.a2 [data-ct-compare]')?.click()`,
    `document.querySelector('.bk.a2 [data-ct-sym="0"]')?.click()`,
  ]) {
    await js(step);
    await wait(1000);
  }
  await scrollTo(".bk.a2 .a2-row");
  await wait(600);
  await js(`document.querySelector('.a2-stat[data-ct-jump="ORBT"]')?.click()`);
  await wait(1400);
  await scrollTo(".bk.a2 .a2-tabs");
  await wait(600);
  for (const step of [
    `document.querySelector('.bk.a2 [data-a2-choice="/topic"][data-a2-val="crypto"]')?.click()`,
    `document.querySelector('.bk.a2 [data-a2-choice="/topic"][data-a2-val="markets"]')?.click()`,
    `document.querySelector('.bk.a2 [data-a2-choice="/topic"][data-a2-val=""]')?.click()`,
    `document.querySelector('.bk.a2 [data-a2-tab="tabs"][data-a2-idx="1"]')?.click()`,
    `document.querySelector('.bk.a2 [data-a2-tab="tabs"][data-a2-idx="2"]')?.click()`,
    `document.querySelector('.bk.a2 [data-a2-sort="table"][data-a2-col="day"]')?.click()`,
    `document.querySelector('.bk.a2 [data-a2-tab="tabs"][data-a2-idx="0"]')?.click()`,
  ]) {
    await js(step);
    await wait(1000);
  }
  await scrollTo(".bk.feed");
  await wait(800);
  for (const step of [
    `document.querySelector('.bk.feed [data-fd-topic="venture"]')?.click()`,
    `document.querySelector('.bk.feed [data-fd-topic=""]')?.click()`,
    `document.querySelector('.bk.feed [data-fd-group]:not([data-fd-group=""])')?.click()`,
    `document.querySelector('.bk.feed [data-fd-group=""]')?.click()`,
  ]) {
    await js(step);
    await wait(1000);
  }
  recording = false;
  await grab;
  await js(`document.querySelector(".rpage").scrollTop = 0`);
}

export async function takeScreenshots(d: Driver): Promise<void> {
  mkdirSync(d.outDir, { recursive: true });
  const out = (name: string) => join(d.outDir, name);

  d.showMain({});
  await wait(1200);
  await shoot(d.getMain(), out("1-queue.png"));

  d.showMain({ itemId: "gmail:b1:m2" });
  await shoot(d.getMain(), out("1b-home-gmail-item.png"));

  d.showMain({ itemId: "gmail:b1:m4", folder: "gmail" });
  await shoot(d.getMain(), out("1c-gmail-focused.png"));

  d.showMain({ itemId: "agents:run:r1" });
  await shoot(d.getMain(), out("2-detail-question.png"));

  d.showMain({ itemId: "agents:inbox" });
  await shoot(d.getMain(), out("2b-detail-approvals.png"));

  d.showMain({ itemId: "github:pr:you/website#41" });
  await shoot(d.getMain(), out("2c-detail-merge.png"));

  d.showMain({ itemId: "planner:p11" });
  await shoot(d.getMain(), out("2e-detail-doit.png"));

  d.showMain({ itemId: "agents:due" });
  await shoot(d.getMain(), out("2d-detail-routines.png"));

  d.showMain({ calendar: true });
  await shoot(d.getMain(), out("3-calendar.png"));

  const [morning, night] = d.briefIds();
  if (morning) {
    d.showMain({ brief: morning });
    await shoot(d.getMain(), out("4-morning-brief.png"));
    await recordBrief(d.getMain(), join(d.outDir, "brief-recording"));
    d.showMain({ brief: morning });
    await fullPageSlices(d.getMain(), join(d.outDir, "brief-full"), "morning");
    d.showMain({ brief: morning });
    await wait(600);
    await blocksFlow(d.getMain(), out);
    await commentFlow(d.getMain(), out);
    await sessionsFlow(d.getMain(), out);
  }
  if (night) {
    d.showMain({ brief: night });
    await shoot(d.getMain(), out("4b-night-brief.png"));
    await calmFlow(d.getMain(), out);
  }

  d.showMain({ settings: true });
  await shoot(d.getMain(), out("5-connections.png"));

  // The floating companion, small and opened into the chat.
  d.companion(false);
  await wait(1500);
  await shoot(d.getCompanion(), out("6a-companion.png"));
  d.companion(true);
  await wait(1200);
  await shoot(d.getCompanion(), out("6b-companion-open.png"));
  d.closeCompanion();

  for (const style of ["card", "receipt", "number"] as const) {
    d.arrive(style);
    await wait(1500);
    await shoot(d.getArrival(), out(`10-arrival-${style}.png`));
    d.getArrival()?.destroy();
  }

  d.showMain({});
  d.setPinned(true);
  await wait(600);
  await shoot(d.getMain(), out("6-floating.png"));
  d.setPinned(false);
  await wait(400);

  d.showQuickAdd();
  await shoot(d.getQuick(), out("7-quick-add.png"));
  d.getQuick()?.hide();

  // The tray menu: a separate process captures the screen region under the
  // menu-bar icon while the menu is open, then the menu is closed.
  const tray = d.getTray();
  if (tray) {
    const b = tray.getBounds();
    const region = `${Math.max(0, Math.round(b.x - 20))},0,460,560`;
    spawn("sh", ["-c", `sleep 1.2; screencapture -x -R ${region} "${out("8-tray-menu.png")}"`], { stdio: "ignore" });
    const menu = d.trayMenu();
    // Also write the menu as text, for machines where screen capture isn't allowed.
    const lines = menu.items.map((i) =>
      i.type === "separator"
        ? "────"
        : `${i.type === "checkbox" ? (i.checked ? "[x] " : "[ ] ") : ""}${i.label}${i.sublabel ? `  — ${i.sublabel}` : ""}${i.enabled ? "" : "  (label)"}`,
    );
    writeFileSync(out("8-tray-menu.txt"), `Menu-bar title: ${tray.getTitle()}\n${lines.join("\n")}\n`);
    setTimeout(() => menu.closePopup(), 2500);
    tray.popUpContextMenu(menu);
    await wait(3000);
  }

  d.markAllDone();
  d.showMain({});
  await shoot(d.getMain(), out("9-zero.png"));
}
