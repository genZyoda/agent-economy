// Which lines the menu-bar menu shows. Most people get a short menu: what needs
// them, the window, the owner page, quick add, the brief, Connections and Quit. The rest (the
// switches, status lines, refresh and the version) is the full menu, shown when
// the `advancedMenu` setting is on, or for one click while Option is held.
// main/main.ts builds each line; this decides which of them appear.

export const TRAY_ITEMS = [
  "update",
  "wake-notice",
  "count",
  "top",
  "open",
  "owner-page",
  "quick-add",
  "brief",
  "calendar",
  "float",
  "companion",
  "wake-brief",
  "error-triage",
  "back-office",
  "planner",
  "connections",
  "onboarding",
  "launch-at-login",
  "refresh",
  "version",
  "quit",
] as const;
export type TrayItem = (typeof TRAY_ITEMS)[number];

/** The lines only the full menu shows. */
export const ADVANCED_TRAY_ITEMS: ReadonlySet<TrayItem> = new Set<TrayItem>([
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
]);

/** The full menu: the setting is on, or Option was held for this click. */
export function fullTrayMenu(o: { advancedMenu: boolean; optionKey: boolean }): boolean {
  return o.advancedMenu || o.optionKey;
}

export type TrayEntry<T> = { id: TrayItem; item: T } | "separator";

/**
 * The entries the menu shows, in order: lines outside the short menu dropped when `advanced` is off, and separators
 * tidied so none leads, trails or doubles up.
 */
export function trayEntries<T>(entries: readonly TrayEntry<T>[], advanced: boolean): TrayEntry<T>[] {
  const kept = entries.filter((e) => e === "separator" || advanced || !ADVANCED_TRAY_ITEMS.has(e.id));
  const out: TrayEntry<T>[] = [];
  for (const e of kept) {
    if (e === "separator" && (out.length === 0 || out[out.length - 1] === "separator")) continue;
    out.push(e);
  }
  while (out[out.length - 1] === "separator") out.pop();
  return out;
}
