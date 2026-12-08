// Local state for the kit: ~/.agent-economy holds the kit token (config.json),
// the event spool and its lock, the cached persona, the install manifest and
// the installed copy of the kit's runtime. Everything is owner-only:
// directory 0700, files 0600.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isRecord, parseJson } from "./json.ts";

/** The saved kit token. `expiresAt` is epoch milliseconds (NaN when unreadable). */
export interface KitConfig {
  api: string;
  accessToken: string;
  expiresAt: number;
}

/** What to run when this machine has no usable kit token. */
export const RECONNECT_HINT =
  "From your agent-economy clone, run `npm run setup -- --join` (or `npm run setup` on the machine you deploy from).";

/** Paths under the kit's state directory for a given home directory. */
export function kitPaths(home: string = homedir()) {
  const dir = join(home, ".agent-economy");
  return {
    dir,
    config: join(dir, "config.json"),
    /** The spool: one small file per append, so appending never races a flush. */
    spoolDir: join(dir, "spool"),
    /** The single-file spool older kits kept; still read and drained. */
    spool: join(dir, "spool.jsonl"),
    persona: join(dir, "persona.json"),
    manifest: join(dir, "install.json"),
    lastSync: join(dir, "last-sync"),
    /** Sessions this machine's hooks printed session-start memory into, newest last, so a resume doesn't print it again. */
    deliveredSessions: join(dir, "delivered-sessions"),
    /** The size and time of each engine log whose usage was last sent, so unchanged sessions aren't read again. */
    usageState: join(dir, "usage-state.json"),
    /** How far each recent transcript was read for integrations, what each session had, and the last report sent. */
    integrationsState: join(dir, "integrations-state.json"),
    /** When the hooks last started an integrations check (ms), so parallel sessions start one at a time. */
    integrationsLast: join(dir, "integrations-last"),
    /** What the daily update check last found, and whether it is on (kit/lib/updates.ts). */
    updates: join(dir, "updates.json"),
    /** What `npm run update` last did. */
    lastUpdate: join(dir, "last-update.json"),
    kit: join(dir, "kit"),
  };
}

export function ensureStateDir(home: string = homedir()) {
  const { dir } = kitPaths(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

/** Reads a JSON file; returns undefined when it is missing or not valid JSON. */
export function readJson(path: string): unknown {
  try {
    return parseJson(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** Writes a file atomically (temp file + rename) with the given mode. */
export function writeFileAtomic(path: string, text: string, mode = 0o600) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, { mode });
  chmodSync(temp, mode);
  renameSync(temp, path);
}

export function writeOwnerJson(home: string | undefined, path: string, value: unknown) {
  ensureStateDir(home);
  writeFileAtomic(path, JSON.stringify(value, null, 2) + "\n", 0o600);
}

/**
 * The saved kit token, validated. Returns undefined when it is missing or
 * malformed: callers treat that the same as "not connected".
 */
export function readConfig(home: string = homedir()): KitConfig | undefined {
  const raw = readJson(kitPaths(home).config);
  if (!isRecord(raw)) return undefined;
  const { api, accessToken, expiresAt } = raw;
  if (typeof api !== "string" || !api || typeof accessToken !== "string" || !accessToken) return undefined;
  const expires = typeof expiresAt === "string" || typeof expiresAt === "number" ? new Date(expiresAt).getTime() : NaN;
  return { api: api.replace(/\/+$/, ""), accessToken, expiresAt: expires };
}

export function writeConfig(home: string | undefined, config: KitConfig) {
  writeOwnerJson(home, kitPaths(home).config, {
    api: config.api.replace(/\/+$/, ""),
    accessToken: config.accessToken,
    expiresAt: new Date(config.expiresAt).toISOString(),
  });
}

/** A config whose token has not expired (with a minute of slack), or undefined. */
export function usableConfig(home: string = homedir(), now = Date.now()): KitConfig | undefined {
  const config = readConfig(home);
  if (!config) return undefined;
  if (!Number.isFinite(config.expiresAt) || config.expiresAt <= now + 60_000) return undefined;
  return config;
}
