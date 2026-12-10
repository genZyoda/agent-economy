// The update check: at most once a day, in the background, the kit asks
// github.com (and nothing else) for the latest release of the repository it
// came from, and keeps the answer in ~/.agent-economy/updates.json. Session
// start only reads that file, so it never waits on the network; the notice
// appears at the session after a check finds a newer release.
//
// It reads GitHub's web pages, never its REST API: api.github.com allows 60
// anonymous calls an hour per IP address, shared by every device on a network,
// so one busy network would leave every copy on it without news. Instead:
//
// 1. `github.com/<owner>/<repo>/releases/latest` redirects to the latest
//    stable release's tag page (drafts and pre-releases never count). The
//    check reads the redirect's Location and doesn't follow it.
// 2. The release's notes are its section of CHANGELOG.md at that tag, from
//    raw.githubusercontent.com, read by the same code `npm run release --
//    notes` uses (kit/lib/changelog.ts). They are Markdown, kept as text.
//
// A failed or refused check (offline, 429, 403, a 5xx, an answer it can't
// read) is silent, keeps what was known, and tries again sooner: after an
// hour, then two, four and so on, never later than the usual day.
//
// GitHub answers anonymously only for a public repository: while the
// repository is private (404), the check finds nothing and no notice appears.
//
// Off switches: `mirror updates off` (kept in the same file) or
// AGENT_ECONOMY_NO_UPDATE_CHECK=1 in the environment.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sectionBody, sectionDate } from "./changelog.ts";
import { ensureStateDir, kitPaths, readJson, writeOwnerJson } from "./config.ts";
import { isRecord } from "./json.ts";
import { KIT_ROOT, isNewer, kitRelease, parseVersion, releasePage, type Repository } from "./release.ts";

export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** The first retry after a failed check; each further failure in a row doubles it, up to CHECK_INTERVAL_MS. */
export const RETRY_MS = 60 * 60 * 1000;
/** Release notes are kept for Life Journey to show; a cap keeps the file small. */
const MAX_NOTES = 20_000;
/** A CHANGELOG.md longer than this isn't read. */
const MAX_CHANGELOG = 2_000_000;
const NODE_TS_FLAGS = ["--experimental-strip-types", "--no-warnings"] as const;
const REDIRECTS: readonly number[] = [301, 302, 303, 307, 308];

export interface LatestRelease {
  version: string;
  notes: string;
  /** The release's date from its CHANGELOG.md heading (YYYY-MM-DD), or "". */
  publishedAt: string;
}

export interface UpdateState {
  /** False when the owner turned the check off. */
  enabled: boolean;
  /** When a check last started (epoch ms), successful or not. */
  checkedAt: number;
  /** The newest release the last successful check found; absent when there is none (or the repository is private). */
  latest?: LatestRelease | undefined;
  /** Failed checks in a row since the last one that worked. */
  failures?: number | undefined;
  /** After a failed check, when the next one is due (epoch ms): sooner than a day. */
  retryAt?: number | undefined;
}

export const updatesPath = (home: string) => kitPaths(home).updates;

const disabledByEnv = (env: NodeJS.ProcessEnv) => env.AGENT_ECONOMY_NO_UPDATE_CHECK === "1";

const finiteNumber = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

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
  const failures = finiteNumber(raw.failures);
  const retryAt = finiteNumber(raw.retryAt);
  return {
    enabled: raw.enabled !== false,
    checkedAt: finiteNumber(raw.checkedAt) ?? 0,
    ...(latest ? { latest } : {}),
    ...(failures !== undefined && failures >= 1 ? { failures: Math.floor(failures) } : {}),
    ...(retryAt !== undefined ? { retryAt } : {}),
  };
}

export function writeUpdateState(home: string, state: UpdateState) {
  writeOwnerJson(home, updatesPath(home), state);
}

/** When the next check is due: the retry after a failure, else a day after the last one started. */
export const nextCheckAt = (state: UpdateState) => state.retryAt ?? state.checkedAt + CHECK_INTERVAL_MS;

/** How long to wait after the nth failure in a row: an hour, doubling, never more than a day. */
export const retryDelay = (failures: number) => Math.min(RETRY_MS * 2 ** Math.min(Math.max(failures - 1, 0), 10), CHECK_INTERVAL_MS);

/**
 * What `github.com/<owner>/<repo>/releases/latest` answered, not followed: the
 * latest stable release's version when it redirects to
 * `/<owner>/<repo>/releases/tag/vX.Y.Z`; "none" when the repository has no
 * release (a redirect to its releases list) or can't be seen (404); undefined
 * for anything else (a refusal, an error, a page it doesn't expect).
 */
export function parseLatestRedirect(status: number, location: string | null, repository: Repository): string | undefined {
  if (status === 404) return "none";
  if (!REDIRECTS.includes(status) || !location) return undefined;
  let url: URL;
  try {
    url = new URL(location, "https://github.com");
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com" || url.port || url.search || url.hash) return undefined;
  const releases = `/${repository.owner}/${repository.name}/releases`.toLowerCase();
  const path = url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname;
  if (path.toLowerCase() === releases) return "none";
  const prefix = `${releases}/tag/`;
  if (!path.toLowerCase().startsWith(prefix)) return undefined;
  const tag = path.slice(prefix.length);
  const version = tag.startsWith("v") ? parseVersion(tag) : undefined;
  return version ? version.join(".") : undefined;
}

/** A release's notes and date from CHANGELOG.md's text: its section's body (capped) and its heading's date, "" when it has none. */
export function releaseNotes(changelog: string, version: string): { notes: string; publishedAt: string } {
  if (changelog.length > MAX_CHANGELOG) return { notes: "", publishedAt: "" };
  return { notes: (sectionBody(changelog, version) ?? "").slice(0, MAX_NOTES), publishedAt: sectionDate(changelog, version) };
}

/**
 * Asks github.com for the repository's latest release and records the answer.
 * "found" with the release (and its notes when they could be read); "none" when
 * the repository has no release or can't be seen anonymously; "failed" for
 * anything else (offline, refused, rate-limited, unreadable). A failure keeps
 * what was known and makes the next check due sooner.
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
  writeUpdateState(home, { ...state, checkedAt: now, retryAt: undefined });
  const get = (url: string, redirect: "manual" | "error") =>
    fetchImpl(url, { headers: { "User-Agent": "agent-economy-kit" }, redirect, signal: AbortSignal.timeout(timeoutMs) });
  // Each write reads the file again first: `mirror updates off` may have run while GitHub answered.
  const record = (latest: LatestRelease | undefined, failed: boolean) => {
    const current = readUpdateState(home);
    const failures = failed ? (current.failures ?? 0) + 1 : 0;
    writeUpdateState(home, {
      enabled: current.enabled,
      checkedAt: now,
      ...(latest ? { latest } : {}),
      ...(failed ? { failures, retryAt: now + retryDelay(failures) } : {}),
    });
  };

  let found: string | undefined;
  try {
    const response = await get(`https://github.com/${repository.owner}/${repository.name}/releases/latest`, "manual");
    found = parseLatestRedirect(response.status, response.headers.get("location"), repository);
    await response.body?.cancel();
  } catch {
    found = undefined;
  }
  if (found === undefined) {
    record(readUpdateState(home).latest, true);
    return "failed";
  }
  if (found === "none") {
    record(undefined, false);
    return "none";
  }

  // A tag without CHANGELOG.md, or without a section for it, has empty notes. Notes that couldn't be read keep
  // what was known for this version, and the next check comes sooner to fetch them.
  let notes: { notes: string; publishedAt: string } | undefined;
  try {
    const response = await get(`https://raw.githubusercontent.com/${repository.owner}/${repository.name}/v${found}/CHANGELOG.md`, "error");
    const tooLong = Number(response.headers.get("content-length") ?? 0) > MAX_CHANGELOG;
    if (response.ok && !tooLong) notes = releaseNotes(await response.text(), found);
    else {
      if (response.status === 404 || tooLong) notes = { notes: "", publishedAt: "" };
      await response.body?.cancel();
    }
  } catch {
    notes = undefined;
  }
  const known = readUpdateState(home).latest;
  const kept = known?.version === found ? { notes: known.notes, publishedAt: known.publishedAt } : { notes: "", publishedAt: "" };
  record({ version: found, ...(notes ?? kept) }, !notes);
  return "found";
}

/**
 * Starts `mirror updates check` in the background when one is due: a day after
 * the last, or sooner after a failure. Detached and unreferenced: the session
 * never waits for it. The slot is claimed first, so parallel sessions don't all
 * check.
 */
export function maybeCheckForUpdates(home: string, now = Date.now(), node = process.execPath, env = process.env) {
  if (disabledByEnv(env)) return false;
  const state = readUpdateState(home);
  if (!state.enabled || now < nextCheckAt(state)) return false;
  ensureStateDir(home);
  writeUpdateState(home, { ...state, checkedAt: now, retryAt: undefined });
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
