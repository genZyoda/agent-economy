// `mirror doctor`: checks each step of getting started, in order, and says
// what to run when one isn't right. It reads files and calls the back office;
// it never changes anything. Whether the engines' files match what install
// would write comes from install's own planner, so the doctor can't drift
// from what install does.
import { existsSync, statSync } from "node:fs";
import { MirrorApiError, mirrorRequest, readSpool } from "./api.ts";
import { RECONNECT_HINT, kitPaths, readConfig, type KitConfig } from "./config.ts";
import { enginePaths, planInstall, readManifest, type Engine, type FileChange, type InstallPlan } from "./install.ts";
import { isRecord } from "./json.ts";
import { kitRelease } from "./release.ts";

export type CheckLevel = "ok" | "warn" | "fail";

export interface Check {
  level: CheckLevel;
  name: string;
  detail: string;
  /** What to run or do when the check is not ok. */
  fix?: string;
}

const MIN_NODE: readonly [number, number] = [22, 13];
const DAY = 86_400_000;
const ENGINE_LABEL: Record<Engine, string> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" };
const JOIN = "npm run setup -- --join";
/** How to bring a machine's kit and the back office to the same release. */
export const UPDATE_HINT = "Run `npm run update` in your agent-economy clone, on the machine you deploy from and then on this one.";

/** Whether a "major.minor.patch" version is at least `min`. */
export function nodeIsSupported(version: string, min: readonly [number, number] = MIN_NODE) {
  const [major = 0, minor = 0] = version.replace(/^v/, "").split(".").map(Number);
  return major > min[0] || (major === min[0] && minor >= min[1]);
}

/** A file's permission bits, or undefined when it doesn't exist. */
function modeOf(path: string) {
  try {
    return statSync(path).mode & 0o777;
  } catch {
    return undefined;
  }
}

const octal = (mode: number) => `0${mode.toString(8)}`;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function nodeCheck(version: string): Check {
  return nodeIsSupported(version)
    ? { level: "ok", name: "Node.js", detail: version }
    : {
        level: "fail",
        name: "Node.js",
        detail: `${version} is older than ${MIN_NODE.join(".")}`,
        fix: "Install Node.js 22.13 or later (nodejs.org, or your version manager).",
      };
}

function stateDirCheck(home: string): Check {
  const { dir, config } = kitPaths(home);
  const dirMode = modeOf(dir);
  const fileMode = modeOf(config);
  if (fileMode === undefined)
    return { level: "fail", name: "Kit token file", detail: `${config} is missing`, fix: `Run \`npm run setup\` (or \`${JOIN}\`).` };
  const loose = [
    ...(dirMode !== undefined && dirMode !== 0o700 ? [`${dir} is ${octal(dirMode)}`] : []),
    ...(fileMode !== 0o600 ? [`${config} is ${octal(fileMode)}`] : []),
  ];
  return loose.length
    ? {
        level: "fail",
        name: "Kit token file",
        detail: `readable by others: ${loose.join(", ")}`,
        fix: `chmod 700 ${dir} && chmod 600 ${config}`,
      }
    : { level: "ok", name: "Kit token file", detail: `${config} (owner-only)` };
}

function tokenCheck(config: KitConfig | undefined, now: number): Check {
  if (!config)
    return {
      level: "fail",
      name: "Kit token",
      detail: "missing or unreadable",
      fix: RECONNECT_HINT,
    };
  if (!Number.isFinite(config.expiresAt) || config.expiresAt <= now + 60_000)
    return { level: "fail", name: "Kit token", detail: "expired", fix: RECONNECT_HINT };
  const days = Math.floor((config.expiresAt - now) / DAY);
  return days < 30
    ? { level: "warn", name: "Kit token", detail: `expires in ${days} days`, fix: RECONNECT_HINT }
    : { level: "ok", name: "Kit token", detail: `valid for ${days} more days` };
}

async function reachableCheck(api: string, signal: AbortSignal): Promise<Check & { version?: string }> {
  try {
    const response = await fetch(`${api}/v1/health`, { headers: { Accept: "application/json" }, signal });
    const body: unknown = await response.json().catch(() => undefined);
    if (response.ok && isRecord(body) && body.ok === true && body.name === "agent-economy") {
      const version = typeof body.version === "string" ? body.version : undefined;
      return {
        level: "ok",
        name: "Back office",
        detail: `${api} is up${version ? ` (version ${version})` : ""}`,
        ...(version ? { version } : {}),
      };
    }
    return {
      level: "fail",
      name: "Back office",
      detail: `${api}/v1/health answered HTTP ${response.status}, not the back office's health check`,
      fix: "Check the address in ~/.agent-economy/config.json, or redeploy with `npm run deploy` from the machine you deployed from.",
    };
  } catch (error) {
    return {
      level: "fail",
      name: "Back office",
      detail: `${api} is unreachable: ${message(error)}`,
      fix: "Check your connection; if it persists, redeploy with `npm run deploy` from the machine you deployed from.",
    };
  }
}

async function tokenAcceptedCheck(config: KitConfig, signal: AbortSignal): Promise<Check> {
  try {
    // A plain read: recall (GET /context) would mark memories used and write to the memory log.
    await mirrorRequest(config, "GET", "/memories?limit=1", { signal });
    return { level: "ok", name: "Token accepted", detail: "the back office answered a read with it" };
  } catch (error) {
    if (error instanceof MirrorApiError && (error.status === 401 || error.status === 403))
      return {
        level: "fail",
        name: "Token accepted",
        detail: "the back office refused this token (a newer one replaced it, or the owner key was reset)",
        fix: RECONNECT_HINT,
      };
    return { level: "fail", name: "Token accepted", detail: message(error) };
  }
}

/** Whether the back office has the persona and departments every session loads (setup seeds them). */
async function personaCheck(config: KitConfig, signal: AbortSignal): Promise<Check> {
  try {
    const body = await mirrorRequest(config, "GET", "/persona", { signal });
    const agents = isRecord(body) && Array.isArray(body.agents) ? body.agents.length : 0;
    const markdown = isRecord(body) && typeof body.markdown === "string" ? body.markdown.trim() : "";
    if (agents > 0 && markdown)
      return { level: "ok", name: "Persona", detail: `Employee 0's persona and ${agents} department(s) are ready for every session` };
    return {
      level: "fail",
      name: "Persona",
      detail: "the back office has no persona or departments yet, so sessions start without Employee 0",
      fix: "Run `npm run setup` on the machine you deploy from: its seed step adds the starter persona and departments.",
    };
  } catch (error) {
    return { level: "warn", name: "Persona", detail: `couldn't read it: ${message(error)}` };
  }
}

/** What install would change for one engine, or the error that stops it planning. */
function planFor(home: string, engine: Engine, config: KitConfig | undefined): InstallPlan | Error {
  try {
    return planInstall({ home, engines: [engine], api: config?.api });
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/** Install state, and whether each engine's files hold what install would write now. */
function installChecks(home: string, config: KitConfig | undefined): Check[] {
  const manifest = readManifest(home);
  if (!manifest.installed)
    return [
      { level: "fail", name: "Kit installed", detail: "not installed on this machine", fix: "Run `npm run setup` (or `" + JOIN + "`)." },
    ];
  const checks: Check[] = [];
  const kitDir = kitPaths(home).kit;
  checks.push(
    existsSync(kitDir)
      ? {
          level: "ok",
          name: "Kit installed",
          detail: `${kitDir}${versionLabel(kitRelease(kitDir).version)}, for ${manifest.engines.join(", ") || "no engines"}`,
        }
      : { level: "fail", name: "Kit installed", detail: `${kitDir} is missing`, fix: `Run \`${JOIN}\` to reinstall it.` },
  );
  const paths = enginePaths(home);
  for (const engine of manifest.engines) {
    const name = `${ENGINE_LABEL[engine]} files`;
    const planned = planFor(home, engine, config);
    if (planned instanceof Error) {
      checks.push({ level: "fail", name, detail: planned.message, fix: "Fix the file it names, then run `npm run setup -- --join`." });
      continue;
    }
    // Hooks and the MCP entry are what connect a session; instructions and department files only lag behind.
    const wiring = new Set<string>([
      paths.claude.needsAuthCache,
      paths[engine].mcp,
      engine === "claude" ? paths.claude.settings : "",
      engine === "codex" ? paths.codex.hooks : "",
    ]);
    if (engine === "opencode") wiring.add(paths.opencode.plugin);
    const describe = (write: FileChange) => `${write.path} would ${write.action === "delete" ? "be deleted" : "change"}`;
    // Only the files install puts the kit token in (and so keeps owner-only); an MCP entry of the owner's own is theirs.
    const loose = planned.secure.flatMap((path) => {
      const mode = modeOf(path);
      return mode !== undefined && mode !== 0o600 ? [`${path} holds the kit token but is ${octal(mode)}`] : [];
    });
    const broken = [...planned.writes.filter((write) => wiring.has(write.path)).map(describe), ...loose];
    const stale = planned.writes.filter((write) => !wiring.has(write.path)).map(describe);
    if (broken.length)
      checks.push({
        level: "fail",
        name,
        detail: broken.join("; "),
        fix: "Run `npm run setup -- --join` (or `mirror sync`) to repair them.",
      });
    else
      checks.push({
        level: "ok",
        name,
        // When install left a file as is (an MCP entry of the owner's own, a JSONC config), it can't vouch for that file.
        detail: planned.skipped.length
          ? "the kit's hooks and files are in place; install left the file(s) below as is"
          : "hooks and the mirror MCP entry are in place",
      });
    if (stale.length)
      checks.push({
        level: "warn",
        name,
        detail: `instructions or department files are older than this kit: ${stale.join("; ")}`,
        fix: "Run `npm run setup -- --join` (or `mirror sync`) to refresh them.",
      });
    for (const note of planned.skipped) checks.push({ level: "warn", name, detail: note });
    if (engine === "codex")
      checks.push({
        level: "warn",
        name,
        detail: "Codex runs only hooks you trusted; that can't be checked from outside Codex.",
        fix: "Open Codex once, run `/hooks` and trust the agent-economy hooks.",
      });
  }
  return checks;
}

function spoolCheck(home: string): Check {
  const waiting = readSpool(home).length;
  return waiting
    ? {
        level: "warn",
        name: "Spool",
        detail: `${waiting} captured event(s) waiting to be sent`,
        fix: "They go out with the next turn once the back office is reachable.",
      }
    : { level: "ok", name: "Spool", detail: "empty" };
}

const versionLabel = (version: string | undefined) => (version ? ` (version ${version})` : "");

/**
 * Whether this machine's kit and the back office are the same release. A kit
 * from before version stamps has no version; it is reported, not failed.
 */
export function versionCheck(kitVersion: string | undefined, backOfficeVersion: string | undefined): Check | undefined {
  if (!backOfficeVersion) return undefined;
  if (!kitVersion)
    return {
      level: "warn",
      name: "Versions",
      detail: `the installed kit predates version stamps; the back office is ${backOfficeVersion}`,
      fix: UPDATE_HINT,
    };
  if (kitVersion === backOfficeVersion) return { level: "ok", name: "Versions", detail: `kit and back office are both ${kitVersion}` };
  return {
    level: "warn",
    name: "Versions",
    detail: `this machine's kit is ${kitVersion}, the back office is ${backOfficeVersion}`,
    fix: UPDATE_HINT,
  };
}

/** Every check, in the order getting started takes them. Network checks run only once a usable token exists. */
export async function runDoctor({
  home,
  now = Date.now(),
  nodeVersion = process.version,
  timeoutMs = 10_000,
}: {
  home: string;
  now?: number;
  nodeVersion?: string;
  timeoutMs?: number;
}): Promise<Check[]> {
  const config = readConfig(home);
  const checks: Check[] = [nodeCheck(nodeVersion), stateDirCheck(home)];
  const token = tokenCheck(config, now);
  checks.push(token);
  let backOfficeVersion: string | undefined;
  if (config) {
    const reachable = await reachableCheck(config.api, AbortSignal.timeout(timeoutMs));
    checks.push(reachable);
    if (reachable.level === "ok" && token.level !== "fail") {
      const accepted = await tokenAcceptedCheck(config, AbortSignal.timeout(timeoutMs));
      checks.push(accepted);
      if (accepted.level === "ok") checks.push(await personaCheck(config, AbortSignal.timeout(timeoutMs)));
    }
    backOfficeVersion = reachable.version;
  }
  checks.push(...installChecks(home, config));
  if (readManifest(home).installed && existsSync(kitPaths(home).kit)) {
    const versions = versionCheck(kitRelease(kitPaths(home).kit).version, backOfficeVersion);
    if (versions) checks.push(versions);
  }
  checks.push(spoolCheck(home));
  return checks;
}

const MARK: Record<CheckLevel, string> = { ok: "ok  ", warn: "warn", fail: "FAIL" };

/** Plain-text lines for a terminal: one per check, with its fix indented under it. */
export function formatChecks(checks: readonly Check[]) {
  const width = Math.max(...checks.map((check) => check.name.length));
  const lines = checks.flatMap((check) => [
    `${MARK[check.level]}  ${check.name.padEnd(width)}  ${check.detail}`,
    ...(check.fix && check.level !== "ok" ? [`${" ".repeat(width + 8)}→ ${check.fix}`] : []),
  ]);
  const failed = checks.filter((check) => check.level === "fail").length;
  const warned = checks.filter((check) => check.level === "warn").length;
  lines.push(
    "",
    failed
      ? `${failed} check(s) failed. Fix the first one and run the doctor again: later checks often follow from it.`
      : `All set${warned ? ` (${warned} note(s) above)` : ""}.`,
  );
  return lines;
}
