// npm run release -- prepare X.Y.Z   on a release branch: stamp X.Y.Z everywhere,
//                                    freeze the migrations it ships, date the changelog
// npm run release -- notes [X.Y.Z]   print a release's notes (default: this version)
// npm run release -- publish         on an up-to-date main, after the release PR merged:
//                                    tag vX.Y.Z, push the tag and create the GitHub Release
//
// See docs/releasing.md. Publishing is outward-facing: it is run on the owner's
// say, never by a schedule. Every process goes through execFileSync with fixed
// argument lists (no shell).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { compareVersions, formatVersion, latestVersionTag, parseVersion } from "../kit/lib/release.ts";
import { UNRELEASED, promoteUnreleased, sectionBody } from "../kit/lib/changelog.ts";
import {
  VERSION_FILES,
  freezeMigrations,
  releasedTags,
  withLockfileVersion,
  withPackageVersion,
  withWorkerVersion,
  type MigrationFiles,
} from "./release/versions.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CHECKER = "scripts/check-migrations.ts";
const MIGRATIONS = "worker/migrations";

const read = (path: string) => readFileSync(join(root, path), "utf8");
const write = (path: string, text: string) => writeFileSync(join(root, path), text);
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

function currentVersion() {
  return z.object({ version: z.string() }).parse(JSON.parse(read("package.json"))).version;
}

function migrations(): MigrationFiles[] {
  const journal = z
    .object({ entries: z.array(z.object({ idx: z.number(), tag: z.string() })) })
    .parse(JSON.parse(read(`${MIGRATIONS}/meta/_journal.json`)));
  return journal.entries.map(({ idx, tag }) => ({
    tag,
    sql: read(`${MIGRATIONS}/${tag}.sql`),
    snapshot: read(`${MIGRATIONS}/meta/${String(idx).padStart(4, "0")}_snapshot.json`),
  }));
}

function localTags() {
  const out = git("tag", "--list", "v*");
  return out ? out.split("\n") : [];
}

function prepare(target: string | undefined) {
  const version = target ? parseVersion(target) : undefined;
  if (!version) throw new Error("Usage: npm run release -- prepare X.Y.Z");
  const text = formatVersion(version);
  if (git("status", "--porcelain", "--untracked-files=no"))
    throw new Error("The working tree has changes. Commit or set them aside first.");
  const latest = latestVersionTag(localTags());
  if (latest && compareVersions(version, latest.version) <= 0)
    throw new Error(`${text} isn't newer than the latest release, ${formatVersion(latest.version)}.`);
  const current = parseVersion(currentVersion());
  // The first release may keep the version the project already carries.
  if (current && compareVersions(version, current) < 0) throw new Error(`${text} is older than this copy's ${currentVersion()}.`);
  const date = new Date().toISOString().slice(0, 10);

  // Everything is worked out before anything is written, so a refusal leaves the tree as it was.
  const changelog = promoteUnreleased(read("CHANGELOG.md"), text, date);
  const frozen = freezeMigrations(read(CHECKER), migrations());
  const writes: [string, string][] = [
    ...VERSION_FILES.json.map((path): [string, string] => [path, withPackageVersion(read(path), text)]),
    ...VERSION_FILES.lockfiles.map((path): [string, string] => [path, withLockfileVersion(read(path), text)]),
    [VERSION_FILES.worker, withWorkerVersion(read(VERSION_FILES.worker), text)],
    [CHECKER, frozen.text],
    ["CHANGELOG.md", changelog],
  ];
  for (const [path, content] of writes) write(path, content);

  console.log(`Prepared ${text}:`);
  console.log(`- version ${text} in ${[...VERSION_FILES.json, ...VERSION_FILES.lockfiles, VERSION_FILES.worker].join(", ")}`);
  console.log(
    frozen.added.length ? `- froze ${frozen.added.length} migration(s): ${frozen.added.join(", ")}` : "- no new migrations to freeze",
  );
  console.log(`- CHANGELOG.md: ${UNRELEASED} is now ${text} (${date}), with a fresh ${UNRELEASED} section above it`);
  console.log("");
  console.log("Next: run `npm run format && npm run db:check && npm test`, commit on a release branch and open the release PR.");
  console.log("Once it has merged, publish from an up-to-date main with `npm run release -- publish`.");
}

function notes(target: string | undefined) {
  const version = target ?? currentVersion();
  const body = sectionBody(read("CHANGELOG.md"), version);
  if (body === undefined) throw new Error(`CHANGELOG.md has no section for ${version}.`);
  return body;
}

function publish() {
  const version = currentVersion();
  if (!parseVersion(version)) throw new Error(`package.json's version "${version}" isn't X.Y.Z.`);
  const tag = `v${version}`;
  if (git("rev-parse", "--abbrev-ref", "HEAD") !== "main") throw new Error("Publish from main, after the release PR has merged.");
  if (git("status", "--porcelain")) throw new Error("The working tree has changes. Publish from a clean main.");
  git("fetch", "--quiet", "--tags", "origin", "main");
  if (git("rev-parse", "HEAD") !== git("rev-parse", "origin/main"))
    throw new Error("This main isn't origin/main. Pull (or push nothing) until they match, then publish.");
  if (localTags().includes(tag)) throw new Error(`${tag} already exists. Prepare a newer version.`);
  const body = notes(version);
  const all = migrations();
  const listed = releasedTags(read(CHECKER));
  if (listed.length !== all.length)
    throw new Error(
      `${all.length - listed.length} migration(s) aren't in the released list yet. Run \`npm run release -- prepare\` in the release PR.`,
    );
  const dir = mkdtempSync(join(tmpdir(), "agent-economy-release-"));
  try {
    const file = join(dir, "notes.md");
    writeFileSync(file, `${body}\n`);
    git("tag", "--annotate", tag, "--message", `agent-economy ${version}`);
    git("push", "origin", `refs/tags/${tag}`);
    execFileSync("gh", ["release", "create", tag, "--verify-tag", "--title", `agent-economy ${version}`, "--notes-file", file], {
      cwd: root,
      stdio: "inherit",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`Published ${tag}. Copies that check for updates will see it within a day.`);
}

const [command, argument] = process.argv.slice(2);
try {
  switch (command) {
    case "prepare":
      prepare(argument);
      break;
    case "notes":
      console.log(notes(argument));
      break;
    case "publish":
      publish();
      break;
    default:
      console.log("Usage: npm run release -- prepare X.Y.Z | notes [X.Y.Z] | publish   (see docs/releasing.md)");
      if (command) process.exitCode = 1;
  }
} catch (error) {
  console.error(`release: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
