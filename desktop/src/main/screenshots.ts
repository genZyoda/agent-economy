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
 * The brief's blocks: the chart as it opens, a hover on a bar (a real mouse
 * move, so the crosshair and legend follow), another symbol and range, compare
 * mode, then the feed filtered by a topic. Uses only the page's own controls.
 */
async function blocksFlow(win: BrowserWindow | null, out: (name: string) => string): Promise<void> {
  if (!win) return;
  const run = (js: string) => win.webContents.executeJavaScript(js, true).catch(() => undefined);
  const scrollTo = (sel: string) =>
    run(
      `(() => { const p = document.querySelector(".rpage"), el = document.querySelector(${JSON.stringify(sel)}); if (p && el) p.scrollTop += el.getBoundingClientRect().top - 150; })()`,
    );
  await scrollTo(".bk.chart");
  await shoot(win, out("4f-chart.png"));
  const box = await win.webContents
    .executeJavaScript(
      `(() => { const r = document.querySelector(".ct-host")?.getBoundingClientRect(); return r ? [r.left + r.width * 0.7, r.top + r.height * 0.45] : null; })()`,
      true,
    )
    .catch(() => null);
  if (Array.isArray(box) && typeof box[0] === "number" && typeof box[1] === "number") {
    win.webContents.sendInputEvent({ type: "mouseMove", x: Math.round(box[0]), y: Math.round(box[1]) });
    await wait(300);
    await shoot(win, out("4g-chart-crosshair.png"));
  }
  await run(`document.querySelector('[data-ct-sym="1"]')?.click(); document.querySelector('[data-ct-range="1Y"]')?.click()`);
  await shoot(win, out("4h-chart-symbol-1y.png"));
  await run(`document.querySelector('[data-ct-compare]')?.click()`);
  await shoot(win, out("4i-chart-compare.png"));
  await scrollTo(".bk.feed");
  await shoot(win, out("4j-feed.png"));
  await run(`document.querySelector('[data-fd-topic="venture"]')?.click()`);
  await shoot(win, out("4k-feed-venture.png"));
  await run(`document.querySelector('[data-fd-topic=""]')?.click(); document.querySelector('[data-fd-group="watch"]')?.click()`);
  await shoot(win, out("4l-feed-watch.png"));
  await run(`document.querySelector('[data-fd-group=""]')?.click(); document.querySelector(".rpage").scrollTop = 0`);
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
    await blocksFlow(d.getMain(), out);
    await commentFlow(d.getMain(), out);
    await sessionsFlow(d.getMain(), out);
  }
  if (night) {
    d.showMain({ brief: night });
    await shoot(d.getMain(), out("4b-night-brief.png"));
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
