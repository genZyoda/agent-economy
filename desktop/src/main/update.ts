// The Mac side of "Update available": reading the kit's update files, checking
// the clone and Node that setup and `npm run update` wrote into the settings,
// starting the kit's daily check when it is due, and running `npm run update`
// once the owner has said yes in main's confirm dialog. The app never fetches
// GitHub itself; the kit's check does, and the app only reads its answer.
//
// Every process runs from fixed argument lists with no shell, detached so it
// outlives the app (the update quits and reopens it).
import { spawn } from "node:child_process";
import { chmodSync, closeSync, existsSync, openSync, readFileSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { parseLastUpdate, parseUpdatesFile, type LastUpdate, type UpdatesFile } from "../shared/update.ts";
import { insideHome } from "./api.ts";

const NODE_TS_FLAGS = ["--experimental-strip-types", "--no-warnings"] as const;

const stateDir = (home: string) => join(home, ".agent-economy");

function readJsonFile(path: string): unknown {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    return raw;
  } catch {
    return undefined;
  }
}

export const readUpdates = (home = homedir()): UpdatesFile | undefined =>
  parseUpdatesFile(readJsonFile(join(stateDir(home), "updates.json")));

export const readLastUpdate = (home = homedir()): LastUpdate | undefined =>
  parseLastUpdate(readJsonFile(join(stateDir(home), "last-update.json")));

export interface UpdateTarget {
  /** The agent-economy clone, resolved, inside the home folder. */
  clone: string;
  /** The Node that ran setup or the last update. */
  node: string;
}

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * The clone and Node from the settings, checked again before every use: the
 * clone must be inside the home folder with symlinks followed and hold
 * `scripts/update.ts` and `package.json`; Node must be an absolute path to a
 * file. Undefined when either fails.
 */
export function updateTarget(settings: { clone: string; node: string }, home = homedir()): UpdateTarget | undefined {
  if (!settings.clone || !settings.node || !isAbsolute(settings.clone) || !isAbsolute(settings.node)) return undefined;
  const clone = insideHome(settings.clone, home);
  if (!clone || !isFile(join(clone, "scripts", "update.ts")) || !isFile(join(clone, "package.json"))) return undefined;
  if (!isFile(settings.node)) return undefined;
  return { clone, node: settings.node };
}

/**
 * Starts the kit's own `mirror updates check --quiet` in the background, with
 * the given Node, when the installed kit is there. Detached and ignored: its
 * answer lands in updates.json, which the next refresh reads.
 */
export function startKitCheck(node: string, home = homedir()): boolean {
  const bin = join(stateDir(home), "kit", "bin", "mirror.ts");
  if (!isAbsolute(node) || !isFile(node) || !existsSync(bin)) return false;
  try {
    const child = spawn(node, [...NODE_TS_FLAGS, bin, "updates", "check", "--quiet"], {
      detached: true,
      stdio: "ignore",
      env: withNodeOnPath(process.env, node),
    });
    child.on("error", () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** The environment with Node's own folder first on PATH: a packaged app has no shell PATH, and npm sits beside node. */
export function withNodeOnPath(env: NodeJS.ProcessEnv, node: string): NodeJS.ProcessEnv {
  const path = env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin";
  return { ...env, PATH: `${dirname(node)}${delimiter}${path}` };
}

/** The arguments for `npm run update -- --yes`, run straight with Node (no shell, no npm in between). */
export const updateArgs = (target: UpdateTarget) => [...NODE_TS_FLAGS, join(target.clone, "scripts", "update.ts"), "--yes"];

/**
 * Runs the update the owner confirmed: detached, so it carries on when the
 * rebuild quits this app, with its output in `log` (0600). `onExit` runs if the
 * app is still up when it finishes.
 */
export function startUpdate(target: UpdateTarget, version: string, log: string, onExit: (code: number | null) => void): void {
  const fd = openSync(log, "a", 0o600);
  let ended = false;
  const end = (code: number | null) => {
    if (ended) return;
    ended = true;
    onExit(code);
  };
  try {
    chmodSync(log, 0o600);
    writeSync(fd, `\n— Update to ${version}, started from Life Journey at ${new Date().toISOString()}\n`);
    const child = spawn(target.node, updateArgs(target), {
      cwd: target.clone,
      detached: true,
      stdio: ["ignore", fd, fd],
      env: withNodeOnPath(process.env, target.node),
    });
    child.on("error", () => end(null));
    child.on("exit", (code) => end(code));
    child.unref();
  } finally {
    closeSync(fd);
  }
}
