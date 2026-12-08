// The files that carry the release's version, kept equal by tests/boundaries:
// the repository's package.json (and its lockfile), the kit's package.json
// (what an installed kit reports), the desktop app's package.json (what Life
// Journey reports, and its lockfile) and the Worker's version.ts (GET /v1/health).
import { createHash } from "node:crypto";
import { z } from "zod";

export const VERSION_FILES = {
  json: ["package.json", "kit/package.json", "desktop/package.json"],
  lockfiles: ["package-lock.json", "desktop/package-lock.json"],
  worker: "worker/src/version.ts",
} as const;

const JsonObject = z.record(z.string(), z.unknown());

/** package.json with a new version, formatted the way npm and Prettier write it. */
export function withPackageVersion(text: string, version: string) {
  const pkg = JsonObject.parse(JSON.parse(text));
  return `${JSON.stringify({ ...pkg, version }, null, 2)}\n`;
}

/** A lockfile with a new version for the package itself (its top level and its "" package). */
export function withLockfileVersion(text: string, version: string) {
  const lock = JsonObject.parse(JSON.parse(text));
  const packages = JsonObject.parse(lock.packages ?? {});
  const root = JsonObject.parse(packages[""] ?? {});
  return `${JSON.stringify({ ...lock, version, packages: { ...packages, "": { ...root, version } } }, null, 2)}\n`;
}

/** worker/src/version.ts with a new version. Throws when the file isn't in its expected shape. */
export function withWorkerVersion(text: string, version: string) {
  const pattern = /export const VERSION = "[^"]*";/;
  if (!pattern.test(text)) throw new Error('worker/src/version.ts no longer declares `export const VERSION = "…";`.');
  return text.replace(pattern, `export const VERSION = "${version}";`);
}

// Released migrations live in scripts/check-migrations.ts between these markers.
export const RELEASED_BEGIN = "// released:begin";
export const RELEASED_END = "// released:end";

const digest = (content: string) => createHash("sha256").update(content).digest("hex");

export interface MigrationFiles {
  tag: string;
  sql: string;
  snapshot: string;
}

/** The released tags already listed between the markers. */
export function releasedTags(checker: string): string[] {
  const block = releasedBlock(checker);
  return [...block.matchAll(/^\s*"(\d{4}_[A-Za-z0-9_]+)",$/gm)].map((m) => m[1] ?? "");
}

function releasedBlock(checker: string) {
  const begin = checker.indexOf(RELEASED_BEGIN);
  const end = checker.indexOf(RELEASED_END);
  if (begin < 0 || end < begin) throw new Error(`scripts/check-migrations.ts lost its ${RELEASED_BEGIN} / ${RELEASED_END} markers.`);
  return checker.slice(begin, end);
}

/**
 * Adds every migration not yet listed to the released list, in journal order,
 * leaving the entries already there exactly as they are. Returns the new text
 * and the tags it added.
 */
export function freezeMigrations(checker: string, migrations: readonly MigrationFiles[]) {
  const listed = releasedTags(checker);
  listed.forEach((tag, i) => {
    if (migrations[i]?.tag !== tag) throw new Error(`Released migration ${tag} is no longer at position ${i} of the journal.`);
  });
  const added = migrations.slice(listed.length);
  if (!added.length) return { text: checker, added: [] };
  const entries = added
    .map(({ tag, sql, snapshot }) => `  [\n    "${tag}",\n    "${digest(sql)}",\n    "${digest(snapshot)}",\n  ],\n`)
    .join("");
  const end = checker.indexOf(RELEASED_END);
  const lineStart = checker.lastIndexOf("\n", end) + 1;
  return { text: checker.slice(0, lineStart) + entries + checker.slice(lineStart), added: added.map((m) => m.tag) };
}
