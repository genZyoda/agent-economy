// The update check: at most once a day, in the background, the kit asks
// GitHub (and nothing else) for the latest release of the repository it came
// from, and keeps the answer in ~/.agent-economy/updates.json. Session start
// only reads that file, so it never waits on the network; the notice appears
// at the session after a check finds a newer release. A failed or rate-limited
// check is silent and waits for the next day.
//
// GitHub answers anonymously only for a public repository: while the
// repository is private, the check finds nothing and no notice appears.
//
// Off switches: `mirror updates off` (kept in the same file) or
// AGENT_ECONOMY_NO_UPDATE_CHECK=1 in the environment.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureStateDir, kitPaths, readJson, writeOwnerJson } from "./config.ts";
import { isRecord, parseJson } from "./json.ts";
import { KIT_ROOT, isNewer, kitRelease, parseVersion, releasePage, type Repository } from "./release.ts";

export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Release notes are kept for Life Journey to show; a cap keeps the file small. */
const MAX_NOTES = 20_000;
const NODE_TS_FLAGS = ["--experimental-strip-types", "--no-warnings"] as const;

export interface LatestRelease {
  version: string;
  notes: string;
  publishedAt: string;
}

export interface UpdateState {
  /** False when the owner turned the check off. */
  enabled: boolean;
  /** When a check last started (epoch ms), successful or not. */
  checkedAt: number;
  /** The newest release the last successful check found; absent when there is none (or the repository is private). */
  latest?: LatestRelease | undefined;
}

export const updatesPath = (home: string) => kitPaths(home).updates;

const disabledByEnv = (env: NodeJS.ProcessEnv) => env.AGENT_ECONOMY_NO_UPDATE_CHECK === "1";

function readLatest(value: unknown): LatestRelease | undefined {
  if (!isRecord(value)) return undefined;
  const { version, notes, publishedAt } = value;
  if (typeof version !== "string" || !parseVersion(version)) return undefined;
  return {
    version,
    notes: typeof notes === "string" ? notes.slice(0, MAX_NOTES) : "",
    publishedAt: typeof publishedAt === "string" ? publishedAt : "",
  };
}

export function readUpdateState(home: string): UpdateState {
  const raw = readJson(updatesPath(home));
  if (!isRecord(raw)) return { enabled: true, checkedAt: 0 };
  const latest = readLatest(raw.latest);
  return {
    enabled: raw.enabled !== false,
    checkedAt: typeof raw.checkedAt === "number" && Number.isFinite(raw.checkedAt) ? raw.checkedAt : 0,
    ...(latest ? { latest } : {}),
  };
}

export function writeUpdateState(home: string, state: UpdateState) {
  writeOwnerJson(home, updatesPath(home), state);
}

/** The latest release from GitHub's `releases/latest` answer, or undefined when it isn't a stable release. */
export function parseRelease(body: unknown): LatestRelease | undefined {
  if (!isRecord(body) || body.draft === true || body.prerelease === true) return undefined;
  const tag = typeof body.tag_name === "string" ? body.tag_name : "";
  const version = parseVersion(tag);
  if (!tag.startsWith("v") || !version) return undefined;
  return readLatest({ version: version.join("."), notes: body.body, publishedAt: body.published_at });
}

/**
 * Asks GitHub for the repository's latest release and records the answer.
 * "none" when the repository has no release or can't be seen anonymously (404);
 * "failed" for anything else (offline, rate-limited), which keeps what was known.
 */
export async function checkForUpdates(
  home: string,
  {
    repository = kitRelease().repository,
    fetchImpl = fetch,
    now = Date.now(),
    timeoutMs = 10_000,
  }: { repository?: Repository | undefined; fetchImpl?: typeof fetch; now?: number; timeoutMs?: number } = {},
): Promise<"found" | "none" | "failed" | "off"> {
  const state = readUpdateState(home);
  if (!state.enabled || disabledByEnv(process.env)) return "off";
  if (!repository) return "failed";
  writeUpdateState(home, { ...state, checkedAt: now });
  try {
    const response = await fetchImpl(`https://api.github.com/repos/${repository.owner}/${repository.name}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "agent-economy-kit", "X-GitHub-Api-Version": "2022-11-28" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Read again before writing: `mirror updates off` may have run while GitHub answered.
    const enabled = () => readUpdateState(home).enabled;
    if (response.status === 404) {
      writeUpdateState(home, { enabled: enabled(), checkedAt: now });
      return "none";
    }
    if (!response.ok) return "failed";
    const latest = parseRelease(parseJson(await response.text()));
    if (!latest) return "failed";
    writeUpdateState(home, { enabled: enabled(), checkedAt: now, latest });
    return "found";
  } catch {
    return "failed";
  }
}

/**
 * Starts `mirror updates check` in the background at most once a day. Detached
 * and unreferenced: the session never waits for it. The slot is claimed first,
 * so parallel sessions don't all check.
 */
export function maybeCheckForUpdates(home: string, now = Date.now(), node = process.execPath, env = process.env) {
  if (disabledByEnv(env)) return false;
  const state = readUpdateState(home);
  if (!state.enabled || now - state.checkedAt < CHECK_INTERVAL_MS) return false;
  ensureStateDir(home);
  writeUpdateState(home, { ...state, checkedAt: now });
  const bin = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "mirror.ts");
  const child = spawn(node, [...NODE_TS_FLAGS, bin, "updates", "check", "--quiet"], { detached: true, stdio: "ignore", env });
  child.on("error", () => {});
  child.unref();
  return true;
}

/** The newer release, when there is one this machine hasn't got and the check is on. */
export function availableUpdate(home: string, installed = kitRelease(KIT_ROOT).version, env = process.env) {
  if (disabledByEnv(env)) return undefined;
  const state = readUpdateState(home);
  if (!state.enabled || !state.latest || !installed || !isNewer(state.latest.version, installed)) return undefined;
  return { installed, latest: state.latest };
}

/**
 * One line for the session's starting context when a newer release is out, or
 * "". Only the version and a link built from the repository: the release's
 * own text never reaches the model from here.
 */
export function updateNotice(home: string, kitDir: string = KIT_ROOT, env = process.env) {
  const { version, repository } = kitRelease(kitDir);
  const update = availableUpdate(home, version, env);
  if (!update || !repository) return "";
  return (
    `agent-economy ${update.latest.version} is out; this machine has ${update.installed} (release notes: ${releasePage(repository, update.latest.version)}). ` +
    "Mention it to the owner once. If they want it, run `npm run update` in their agent-economy clone, which asks before it changes anything; never update without their yes. " +
    "`mirror updates off` turns this notice off."
  );
}
