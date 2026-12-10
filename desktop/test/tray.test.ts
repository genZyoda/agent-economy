import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import { ADVANCED_TRAY_ITEMS, fullTrayMenu, TRAY_ITEMS, trayEntries, type TrayEntry, type TrayItem } from "../src/shared/tray.ts";

// Every line in the order main builds them, with the separators where main puts them.
const ALL: TrayEntry<string>[] = [
  { id: "update", item: "Update available" },
  "separator",
  { id: "wake-notice", item: "Starting the morning brief" },
  "separator",
  { id: "count", item: "3 to zero" },
  { id: "top", item: "1. Review the plan" },
  { id: "top", item: "2. Answer the question" },
  "separator",
  { id: "open", item: "Open Life Journey" },
  { id: "owner-page", item: "Open the owner page" },
  { id: "quick-add", item: "Quick add to planner…" },
  { id: "brief", item: "Read the morning brief" },
  { id: "calendar", item: "Calendar" },
  { id: "float", item: "Float on top" },
  { id: "companion", item: "Floating companion for replies" },
  { id: "wake-brief", item: "Start a missed brief when this Mac wakes" },
  { id: "error-triage", item: "Start a session for each error report" },
  "separator",
  { id: "back-office", item: "Back office: connected" },
  { id: "planner", item: "Planner: connected" },
  { id: "connections", item: "Connections…" },
  { id: "onboarding", item: "Show onboarding again" },
  { id: "launch-at-login", item: "Launch at login" },
  { id: "refresh", item: "Refresh now" },
  "separator",
  { id: "version", item: "Life Journey 1.2.3" },
  { id: "quit", item: "Quit Life Journey" },
];

const ids = (entries: TrayEntry<string>[]) => entries.map((e) => (e === "separator" ? "—" : e.id));

describe("the menu-bar menu", () => {
  it("shows people the short menu: what needs them, the window, the owner page, quick add, the brief, Connections and Quit", () => {
    expect(ids(trayEntries(ALL, false))).toEqual([
      "update",
      "—",
      "wake-notice",
      "—",
      "count",
      "top",
      "top",
      "—",
      "open",
      "owner-page",
      "quick-add",
      "brief",
      "—",
      "connections",
      "—",
      "quit",
    ]);
  });

  it("shows the full menu, unchanged, when advanced", () => {
    expect(trayEntries(ALL, true)).toEqual(ALL);
  });

  it("keeps the switches, status lines, refresh and version for the full menu only", () => {
    const advanced: TrayItem[] = [
      "calendar",
      "float",
      "companion",
      "wake-brief",
      "error-triage",
      "back-office",
      "planner",
      "onboarding",
      "launch-at-login",
      "refresh",
      "version",
    ];
    expect([...ADVANCED_TRAY_ITEMS].sort()).toEqual([...advanced].sort());
    const everyone = TRAY_ITEMS.filter((i) => !ADVANCED_TRAY_ITEMS.has(i));
    expect(everyone).toEqual(["update", "wake-notice", "count", "top", "open", "owner-page", "quick-add", "brief", "connections", "quit"]);
  });

  it("never leads, trails or doubles a separator", () => {
    const entries: TrayEntry<string>[] = [
      "separator",
      { id: "refresh", item: "Refresh now" },
      "separator",
      "separator",
      { id: "count", item: "Nothing needs you" },
      "separator",
      { id: "version", item: "v" },
      "separator",
    ];
    expect(ids(trayEntries(entries, false))).toEqual(["count"]);
    expect(ids(trayEntries(entries, true))).toEqual(["refresh", "—", "count", "—", "version"]);
  });

  it("opens the full menu when the setting is on or Option is held", () => {
    expect(fullTrayMenu({ advancedMenu: false, optionKey: false })).toBe(false);
    expect(fullTrayMenu({ advancedMenu: true, optionKey: false })).toBe(true);
    expect(fullTrayMenu({ advancedMenu: false, optionKey: true })).toBe(true);
  });
});
