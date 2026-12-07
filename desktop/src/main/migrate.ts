// Moving the owner's local data over from the app's earlier name. The app was
// called "Life Queue" before it was "Life Alert"; macOS keeps each name's data
// in its own Application Support folder. On first launch under the new name,
// this copies what the owner set up (addresses, done/later marks, check-in
// answers, the quick-add outbox) so nothing has to be entered again. Plain
// files only: no Electron, so it is tested directly.
//
// Sign-ins are not carried over. The old app kept them encrypted with a
// Keychain key tied to its own name, and reading that key would put a Keychain
// password prompt in front of the owner, which this app no longer does at all.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const PREVIOUS_NAMES = ["Life Queue"] as const;
const FILES = ["local.json", "checkins.json", "outbox.json"] as const;
const MARKER = "migrated.json";

function readObject(path: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.fromEntries(Object.entries(parsed)) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Copies the earlier app's files into `toDir` once. Settings merge key by
 * key, with anything already set under the new name winning (setup may have
 * written the back-office address there first). Returns what it moved.
 */
export function migrateFrom(fromDirs: readonly string[], toDir: string): string[] {
  if (existsSync(join(toDir, MARKER))) return [];
  const moved: string[] = [];
  for (const from of fromDirs) {
    if (!existsSync(from)) continue;
    const oldSettings = readObject(join(from, "settings.json"));
    if (oldSettings) {
      const merged = { ...oldSettings, ...(readObject(join(toDir, "settings.json")) ?? {}) };
      writeFileSync(join(toDir, "settings.json"), JSON.stringify(merged, null, 2), { mode: 0o600 });
      moved.push("settings.json");
    }
    for (const name of FILES) {
      if (!existsSync(join(from, name)) || existsSync(join(toDir, name))) continue;
      copyFileSync(join(from, name), join(toDir, name));
      moved.push(name);
    }
    break;
  }
  writeFileSync(join(toDir, MARKER), JSON.stringify({ at: new Date().toISOString(), moved }, null, 2), { mode: 0o600 });
  return moved;
}
