// The optional desktop app (desktop/): setup can build it, install it into
// ~/Applications and point it at this back office. macOS only for now. It is
// opt-in: asked on a terminal, `--desktop` to build without asking, and
// skipped when output isn't a terminal unless `--desktop` is given.
//
// The kit itself stays dependency-free; only this step installs the desktop
// folder's own dependencies (Electron), in that folder.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
    "Point it at this back office. You sign in to it from the app, in your browser; it only ever reads.",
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
 * the app gets its own read-only token when the owner signs in from it.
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

function mergeDesktopSettings(home: string, patch: Record<string, string>): void {
  const path = desktopSettingsPath(home);
  let current: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) current = Object.fromEntries(Object.entries(parsed));
  } catch {
    // No settings yet.
  }
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify({ ...current, ...patch }, null, 2)}\n`, { mode: 0o600 });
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
  say("First open: right-click it in Finder and choose Open (it isn't notarized). Then sign in from its Connections sheet.");
}
