// The optional desktop app (desktop/): setup can build it, install it into
// ~/Applications and point it at this back office. macOS only for now. It is
// opt-in: asked on a terminal, `--desktop` to build without asking, and
// skipped when output isn't a terminal unless `--desktop` is given.
//
// The kit itself stays dependency-free; only this step installs the desktop
// folder's own dependencies (Electron), in that folder.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Prompter } from "./prompt.ts";
import type { CommandRunner } from "./runner.ts";

export const DESKTOP_APP = "Life Journey";

/** The app's name before "Life Journey". Its app and folder are taken over by the new one. */
export const DESKTOP_APP_BEFORE = "Life Alert";

/**
 * Where the app keeps its settings (no secrets: addresses and preferences).
 * Until the app has opened under its new name, that's still the old name's
 * folder: writing to the new one first would leave the app a folder to merge
 * into instead of one it can simply adopt.
 */
export function desktopSettingsPath(home: string): string {
  const support = join(home, "Library", "Application Support");
  const now = join(support, DESKTOP_APP);
  const before = join(support, DESKTOP_APP_BEFORE);
  return join(!existsSync(now) && existsSync(before) ? before : now, "settings.json");
}

/** The installed app: under its name, or its old name until it is rebuilt. */
export function installedDesktopApp(home: string): string | undefined {
  return [DESKTOP_APP, DESKTOP_APP_BEFORE].map((n) => join(home, "Applications", `${n}.app`)).find((p) => existsSync(p));
}

export type DesktopChoice = "ask" | "yes" | "no";

export function desktopPlan(platform: NodeJS.Platform, choice: DesktopChoice): string[] {
  if (platform !== "darwin") return ["Skip the desktop app: it is built for macOS only for now."];
  if (choice === "no") return ["Skip the desktop app (--no-desktop)."];
  return [
    `${choice === "yes" ? "Build" : "Offer to build"} the desktop app (${DESKTOP_APP}): install desktop/'s own dependencies, package it and copy it to ~/Applications.`,
    "Point it at this back office and sign it in: its own token to read your queue, and its pass to Approve, Deny and answer runs, " +
      "minted with the owner key setup holds in memory and saved in the app's own tokens.json (owner-only). The owner key is never saved.",
  ];
}

/** Where the app's Update button runs `npm run update`: this clone, with this Node. */
export interface DesktopUpdateSource {
  clone: string;
  node: string;
}

/**
 * Writes the back-office address into the app's settings, keeping anything
 * the owner set there already (other connectors, preferences). Never a token:
 * those go in the app's tokens.json (signDesktopIn).
 */
export function pointDesktopAt(home: string, api: string, source?: DesktopUpdateSource): void {
  mergeDesktopSettings(home, { backOffice: api, ...source });
}

/**
 * Tells the app which clone and Node its Update button uses, keeping every
 * other setting. `npm run update` calls it too, so a copy installed before the
 * app had the button learns it on its first update from the command line.
 */
export function tellDesktopWhere(home: string, source: DesktopUpdateSource): void {
  mergeDesktopSettings(home, { clone: source.clone, node: source.node });
}

function readObject(path: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return Object.fromEntries(Object.entries(parsed));
  } catch {
    // Not there yet, or unreadable: start empty.
  }
  return {};
}

function mergeDesktopSettings(home: string, patch: Record<string, string>): void {
  const path = desktopSettingsPath(home);
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify({ ...readObject(path), ...patch }, null, 2)}\n`, { mode: 0o600 });
}

// ------------------------------------------------------------ signing the app in

/** The app's tokens file, beside its settings: 0600 in a 0700 folder, never the Keychain (desktop/src/main/store.ts). */
export const desktopTokensPath = (home: string) => join(dirname(desktopSettingsPath(home)), "tokens.json");

/** The app's token to read the queue (and its own small writes), in the shape the app keeps a sign-in. */
export interface DesktopGrant {
  accessToken: string;
  expiresAt: number | null;
  scopes: string[];
  resource: string;
}

/** The app's pass for one back office: it can only Approve, Deny and answer runs. */
export interface DesktopPass {
  token: string;
  /** The back office it was issued by, so a changed address never sends it elsewhere. */
  origin: string;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const rec = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v)) : undefined;

/** What the app holds for this back office now: its read token and its pass, each only if issued for `api`. */
export function desktopSignIn(home: string, api: string): { grant?: DesktopGrant; pass?: DesktopPass } {
  const all = readObject(desktopTokensPath(home));
  const out: { grant?: DesktopGrant; pass?: DesktopPass } = {};
  const g = rec(all.backOffice);
  const accessToken = str(g?.accessToken);
  const expiresAt = g?.expiresAt === null ? null : typeof g?.expiresAt === "number" ? g.expiresAt : undefined;
  const scopes = Array.isArray(g?.scopes) ? g.scopes.filter((x): x is string => typeof x === "string") : [];
  if (accessToken && expiresAt !== undefined && str(g?.resource) === `${api}/v1`)
    out.grant = { accessToken, expiresAt, scopes, resource: `${api}/v1` };
  const p = rec(all.decidePass);
  const token = str(p?.token);
  if (token && str(p?.origin) === api) out.pass = { token, origin: api };
  return out;
}

/**
 * Saves what setup minted for the app into its tokens.json, keeping every other sign-in there (the planner's). Written
 * to a temporary file and renamed, 0600 in a 0700 folder, so the app never reads half a file.
 */
export function signDesktopIn(home: string, patch: { grant?: DesktopGrant; pass?: DesktopPass }): void {
  const path = desktopTokensPath(home);
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const next = {
    ...readObject(path),
    ...(patch.grant ? { backOffice: patch.grant } : {}),
    ...(patch.pass ? { decidePass: patch.pass } : {}),
  };
  rmSync(`${path}.tmp`, { force: true });
  writeFileSync(`${path}.tmp`, JSON.stringify(next, null, 2), { mode: 0o600 });
  chmodSync(`${path}.tmp`, 0o600);
  renameSync(`${path}.tmp`, path);
}

export async function installDesktop(deps: {
  run: CommandRunner;
  prompt: Prompter;
  say: (line: string) => void;
  repoDir: string;
  home: string;
  platform: NodeJS.Platform;
  interactive: boolean;
  choice: DesktopChoice;
  api: string;
  /** The Node running setup, for the app's Update button. */
  node?: string;
}): Promise<void> {
  const { say } = deps;
  if (deps.platform !== "darwin") return say("Skipped: the desktop app is built for macOS only for now.");
  if (deps.choice === "no") return say("Skipped (--no-desktop).");
  if (deps.choice === "ask") {
    if (!deps.interactive) return say("Skipped. Run setup again with --desktop to build it.");
    const answer = await deps.prompt.ask(
      `  Build and install the desktop app (${DESKTOP_APP}) into ~/Applications? It downloads Electron, about 100 MB. [y/N]: `,
    );
    if (!/^y(es)?$/i.test(answer.trim())) return say("Skipped. Run setup again with --desktop whenever you like.");
  }
  const dir = join(deps.repoDir, "desktop");
  if (!existsSync(join(dir, "package.json"))) throw new Error("desktop/ is missing from this clone.");
  const step = async (args: readonly string[], what: string) => {
    say(`${what}…`);
    const r = await deps.run({ command: "npm", args, cwd: dir });
    if (r.code !== 0) throw new Error(`${what} failed:\n${(r.stderr || r.stdout).trim().split("\n").slice(-12).join("\n")}`);
  };
  await step(["ci", "--no-audit", "--no-fund"], "Installing the desktop app's dependencies");
  // npm may skip Electron's download script; fetch the binary explicitly.
  const fetchElectron = await deps.run({ command: "node", args: ["node_modules/electron/install.js"], cwd: dir });
  if (fetchElectron.code !== 0) throw new Error(`Downloading Electron failed:\n${fetchElectron.stderr.trim()}`);
  await step(["run", "install-app"], "Building and packaging it");
  pointDesktopAt(deps.home, deps.api, { clone: deps.repoDir, node: deps.node ?? process.execPath });
  say(`Installed ~/Applications/${DESKTOP_APP}.app and pointed it at ${deps.api}.`);
  say("First open: right-click it in Finder and choose Open (it isn't notarized).");
}
