// Moving the owner's local data over from the app's earlier names. macOS keeps
// each name's data in its own Application Support folder, so a rename would
// otherwise start from nothing. Plain files only: no Electron, so it is tested
// directly.
//
// - "Life Alert" → "Life Journey": the whole folder is adopted (sign-ins in
//   tokens.json, settings, sessions, attachments, everything), so nobody is
//   signed out. `adoptFolder`.
// - "Life Queue" → "Life Alert" (earlier): only addresses, done/later marks,
//   check-in answers and the quick-add outbox were copied. Its sign-ins were
//   encrypted with a Keychain key tied to its own name, and reading that key
//   would put a Keychain password prompt in front of the owner, which this app
//   no longer does at all. `migrateFrom`.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

/** The name just before this one, whose whole folder is adopted. */
export const RENAMED_FROM = "Life Alert";
/** Older names, whose settings and local state are copied. */
export const PREVIOUS_NAMES = ["Life Queue"] as const;
const FILES = ["local.json", "checkins.json", "outbox.json"] as const;
const MARKER = "migrated.json";
const ADOPTED = "adopted.json";
/** Chromium's single-instance lock: a symlink to "<host>-<pid>" while that copy runs. */
const LOCK = "SingletonLock";

function readObject(path: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.fromEntries(Object.entries(parsed)) : undefined;
  } catch {
    return undefined;
  }
}

function lstat(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, it's just not ours.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/** Whether the app under its old name is running from that folder right now, by its lock. */
export function heldByRunningCopy(dir: string, alive: (pid: number) => boolean = pidAlive, host: string = hostname()): boolean {
  let target: string;
  try {
    target = readlinkSync(join(dir, LOCK));
  } catch {
    return false;
  }
  const dash = target.lastIndexOf("-");
  const pid = Number(target.slice(dash + 1));
  if (dash < 1 || !Number.isInteger(pid) || pid <= 0) return false;
  return target.slice(0, dash) === host && alive(pid);
}

export type Adopted =
  { kind: "none" } | { kind: "renamed" } | { kind: "merged"; moved: string[]; kept: string[] } | { kind: "skipped"; reason: string };

/**
 * Adopts the folder the app kept under its earlier name, once, before
 * anything has written to the new one. Never follows a symlink, never
 * replaces anything already in the new folder, and leaves both alone if the
 * old copy is still running or either path isn't a plain folder of ours.
 *
 * - No new folder yet: the old one is renamed to it, which keeps every file
 *   as it was (tokens.json stays 0600 in a 0700 folder).
 * - A new folder exists (setup or `npm run update` wrote its settings there
 *   first): each entry the new folder lacks is moved in, settings merge key by
 *   key with the new folder's winning, and the old folder is removed if that
 *   emptied it. A marker keeps this from running twice.
 */
export function adoptFolder(
  from: string,
  to: string,
  opts: { alive?: (pid: number) => boolean; host?: string; uid?: number } = {},
): Adopted {
  const old = lstat(from);
  if (!old) return { kind: "none" };
  const uid = opts.uid ?? process.getuid?.();
  if (old.isSymbolicLink() || !old.isDirectory()) return { kind: "skipped", reason: `${from} isn't a plain folder` };
  if (uid !== undefined && old.uid !== uid) return { kind: "skipped", reason: `${from} belongs to another user` };
  if (heldByRunningCopy(from, opts.alive, opts.host)) return { kind: "skipped", reason: "the app is still running under its old name" };

  // Electron makes the new folder, empty, as soon as its path is asked for: that's still nothing to keep.
  const empty = lstat(to);
  if (empty && !empty.isSymbolicLink() && empty.isDirectory() && readdirSync(to).length === 0) rmdirSync(to);
  const now = lstat(to);
  if (!now) {
    renameSync(from, to);
    chmodSync(to, 0o700);
    writeFileSync(join(to, ADOPTED), JSON.stringify({ at: new Date().toISOString(), from, kind: "renamed" }, null, 2), { mode: 0o600 });
    return { kind: "renamed" };
  }
  if (now.isSymbolicLink() || !now.isDirectory()) return { kind: "skipped", reason: `${to} isn't a plain folder` };
  if (existsSync(join(to, ADOPTED))) return { kind: "none" };

  const moved: string[] = [];
  const kept: string[] = [];
  for (const name of readdirSync(from).sort()) {
    const src = join(from, name);
    const entry = lstat(src);
    // Symlinks (Chromium's stale Singleton* locks among them) are never followed or moved.
    if (!entry || entry.isSymbolicLink()) {
      kept.push(name);
      continue;
    }
    const dest = join(to, name);
    if (name === "settings.json") {
      const oldSettings = readObject(src);
      if (oldSettings && entry.isFile()) {
        const merged = { ...oldSettings, ...(readObject(dest) ?? {}) };
        writeFileSync(dest, JSON.stringify(merged, null, 2), { mode: 0o600 });
        chmodSync(dest, 0o600);
        moved.push(name);
      } else kept.push(name);
      continue;
    }
    if (lstat(dest)) {
      kept.push(name);
      continue;
    }
    renameSync(src, dest);
    moved.push(name);
  }
  // Everything came over (settings.json was merged, not moved): the old folder goes.
  if (kept.length === 0) {
    try {
      rmSync(join(from, "settings.json"), { force: true });
      rmdirSync(from);
    } catch {
      // Leaving an old folder behind is harmless.
    }
  }
  writeFileSync(join(to, ADOPTED), JSON.stringify({ at: new Date().toISOString(), from, kind: "merged", moved, kept }, null, 2), {
    mode: 0o600,
  });
  return { kind: "merged", moved, kept };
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
