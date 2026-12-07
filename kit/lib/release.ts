// Releases: which version this copy of the kit is, and where its releases are
// published. A release is a `vX.Y.Z` tag on the upstream repository with a
// GitHub Release (docs/releasing.md). The kit's own package.json carries the
// version (kept equal to the repository's by a test) and the repository it
// came from, and install copies it to ~/.agent-economy/kit, so the installed
// kit can always say which release it is, even with the clone gone.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord, parseJson } from "./json.ts";

export type Version = readonly [number, number, number];

/** `1.2.3` or `v1.2.3`, nothing else (no pre-releases: the stable channel only). Undefined when it isn't one. */
export function parseVersion(text: string): Version | undefined {
  const match = /^v?(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.exec(text.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export const formatVersion = (version: Version) => version.join(".");

/** Negative when a is older than b, 0 when equal, positive when newer. */
export function compareVersions(a: Version, b: Version) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Whether `latest` is a newer release than `current`; false when either isn't a version. */
export function isNewer(latest: string, current: string) {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  return Boolean(a && b && compareVersions(a, b) > 0);
}

/** The newest of the given tags that are versions, or undefined. */
export function latestVersionTag(tags: readonly string[]) {
  let best: { tag: string; version: Version } | undefined;
  for (const tag of tags) {
    if (!tag.startsWith("v")) continue;
    const version = parseVersion(tag);
    if (version && (!best || compareVersions(version, best.version) > 0)) best = { tag, version };
  }
  return best;
}

export interface Repository {
  owner: string;
  name: string;
}

const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/;

/** A GitHub repository from a package.json `repository` (string or `{ url }`); undefined for anything else. */
export function githubRepository(field: unknown): Repository | undefined {
  const url = typeof field === "string" ? field : isRecord(field) && typeof field.url === "string" ? field.url : "";
  const match = /^(?:git\+)?https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!match?.[1] || !match[2] || !NAME.test(match[1]) || !NAME.test(match[2])) return undefined;
  return { owner: match[1], name: match[2] };
}

/** Where a release's page is: built from the repository and a checked version, never taken from a response. */
export const releasePage = (repo: Repository, version: string) => `https://github.com/${repo.owner}/${repo.name}/releases/tag/v${version}`;

/** The kit folder this module lives in: the clone's kit/ or the installed ~/.agent-economy/kit. */
export const KIT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The version and upstream of a kit folder, from its package.json. */
export function kitRelease(kitDir: string = KIT_ROOT): { version: string | undefined; repository: Repository | undefined } {
  try {
    const pkg = parseJson(readFileSync(join(kitDir, "package.json"), "utf8"));
    if (!isRecord(pkg)) return { version: undefined, repository: undefined };
    const version = typeof pkg.version === "string" && parseVersion(pkg.version) ? pkg.version : undefined;
    return { version, repository: githubRepository(pkg.repository) };
  } catch {
    return { version: undefined, repository: undefined };
  }
}
