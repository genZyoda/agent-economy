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
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function shoot(win: BrowserWindow | null, file: string): Promise<void> {
  if (!win) return;
  await wait(700);
  const img = await win.webContents.capturePage();
  writeFileSync(file, img.toPNG());
}

export async function takeScreenshots(d: Driver): Promise<void> {
  mkdirSync(d.outDir, { recursive: true });
  const out = (name: string) => join(d.outDir, name);

  d.showMain({ mode: "morning" });
  await wait(1200);
  await shoot(d.getMain(), out("1-morning.png"));

  d.showMain({ mode: "morning", itemId: "mail:b1:m1" });
  await shoot(d.getMain(), out("2-detail-gmail.png"));

  d.showMain({ calendar: true });
  await shoot(d.getMain(), out("3-calendar.png"));

  d.showMain({ mode: "night" });
  await shoot(d.getMain(), out("4-night.png"));

  d.showMain({ mode: "morning", settings: true });
  await shoot(d.getMain(), out("5-connections.png"));

  d.showMain({ mode: "morning" });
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
  d.showMain({ mode: "morning" });
  await shoot(d.getMain(), out("9-zero.png"));
}
