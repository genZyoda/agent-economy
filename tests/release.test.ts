import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compareVersions, githubRepository, isNewer, latestVersionTag, parseVersion, releasePage } from "../kit/lib/release.ts";
import { UNRELEASED_TEMPLATE, hasUnreleasedChanges, promoteUnreleased, sectionBody } from "../scripts/release/changelog.ts";
import { freezeMigrations, releasedTags, withLockfileVersion, withPackageVersion, withWorkerVersion } from "../scripts/release/versions.ts";
import { checkCommand } from "../scripts/git-policy.ts";

test("versions: X.Y.Z with an optional v, nothing else", () => {
  assert.deepEqual(parseVersion("1.2.3"), [1, 2, 3]);
  assert.deepEqual(parseVersion("v0.10.0"), [0, 10, 0]);
  for (const bad of ["1.2", "1.2.3-beta.1", "01.2.3", "v1.2.3 x", "x1.2.3", "1.2.3.4", "", "1.2.3\nmore"])
    assert.equal(parseVersion(bad), undefined, bad);
  assert.ok(compareVersions([0, 10, 0], [0, 9, 9]) > 0);
  assert.ok(isNewer("0.2.0", "0.1.9"));
  assert.ok(!isNewer("0.1.0", "0.1.0"));
  assert.ok(!isNewer("garbage", "0.1.0"));
  assert.equal(latestVersionTag(["v0.2.0", "v0.10.0", "nightly", "v0.9.1", "0.11.0"])?.tag, "v0.10.0");
  assert.equal(latestVersionTag([]), undefined);
});

test("the upstream repository is read strictly, and release pages are built, not copied", () => {
  assert.deepEqual(githubRepository({ type: "git", url: "https://github.com/example/agent-economy.git" }), {
    owner: "example",
    name: "agent-economy",
  });
  assert.deepEqual(githubRepository("git+https://github.com/example/thing"), { owner: "example", name: "thing" });
  for (const bad of ["https://example.com/a/b", "https://github.com/a/b/c", "http://github.com/a/b", "https://github.com/../b", 42, {}])
    assert.equal(githubRepository(bad), undefined, String(bad));
  assert.equal(releasePage({ owner: "o", name: "r" }, "1.2.3"), "https://github.com/o/r/releases/tag/v1.2.3");
  const pkg: unknown = JSON.parse(readFileSync("kit/package.json", "utf8"));
  assert.ok(
    pkg && typeof pkg === "object" && "repository" in pkg && githubRepository(pkg.repository),
    "kit/package.json names its upstream",
  );
});

const changelog = `# Changelog

Intro.

## Unreleased

### What you need to do

Run \`mirror updates off\` if you like.

### Changes

- A change.

## 0.1.0 (2026-01-01)

### What you need to do

Nothing.

### Changes

- First.
`;

test("the changelog: notes come from a release's section, and prepare promotes Unreleased", () => {
  assert.ok(hasUnreleasedChanges(changelog));
  assert.equal(sectionBody(changelog, "0.1.0"), "### What you need to do\n\nNothing.\n\n### Changes\n\n- First.");
  const promoted = promoteUnreleased(changelog, "0.2.0", "2026-02-02");
  assert.ok(promoted.includes(`Intro.\n\n${UNRELEASED_TEMPLATE}\n## 0.2.0 (2026-02-02)\n`));
  assert.match(
    sectionBody(promoted, "0.2.0") ?? "",
    /^### What you need to do\n\nRun `mirror updates off` if you like\.\n\n### Changes\n\n- A change\.$/,
  );
  assert.equal(sectionBody(promoted, "0.1.0"), sectionBody(changelog, "0.1.0"));
  assert.ok(!hasUnreleasedChanges(promoted), "the fresh Unreleased section is empty");
  assert.throws(() => promoteUnreleased(promoted, "0.3.0", "2026-03-03"), /nothing to release/);
  assert.throws(() => promoteUnreleased(changelog, "0.1.0", "2026-03-03"), /already has a section/);
  assert.throws(() => promoteUnreleased(changelog.replace("### What you need to do\n\nRun", "Run"), "0.2.0", "x"), /What you need to do/);
  assert.ok(sectionBody(readFileSync("CHANGELOG.md", "utf8"), "Unreleased") !== undefined, "CHANGELOG.md keeps an Unreleased section");
});

test("version files: package, lockfile and the Worker change only their version", () => {
  const pkg = `{\n  "name": "x",\n  "version": "0.1.0",\n  "private": true\n}\n`;
  assert.equal(withPackageVersion(pkg, "0.2.0"), pkg.replace("0.1.0", "0.2.0"));
  const lock = `{\n  "name": "x",\n  "version": "0.1.0",\n  "packages": {\n    "": {\n      "name": "x",\n      "version": "0.1.0"\n    },\n    "node_modules/y": {\n      "version": "0.1.0"\n    }\n  }\n}\n`;
  const bumped = withLockfileVersion(lock, "0.2.0");
  assert.equal(bumped.split("0.2.0").length - 1, 2);
  assert.ok(bumped.includes(`"node_modules/y": {\n      "version": "0.1.0"`), "dependencies keep their versions");
  assert.equal(withWorkerVersion('// c\nexport const VERSION = "0.1.0";\n', "0.2.0"), '// c\nexport const VERSION = "0.2.0";\n');
  assert.throws(() => withWorkerVersion("export const V = 1;", "0.2.0"), /no longer declares/);
});

test("freezing migrations appends the unreleased ones and never touches released entries", () => {
  const checker = `const released = [\n  // released:begin\n  [\n    "0000_a",\n    "aa",\n    "bb",\n  ],\n  // released:end\n];\n`;
  assert.deepEqual(releasedTags(checker), ["0000_a"]);
  const migrations = [
    { tag: "0000_a", sql: "A", snapshot: "{}" },
    { tag: "0001_b", sql: "B", snapshot: "{}" },
  ];
  const { text, added } = freezeMigrations(checker, migrations);
  assert.deepEqual(added, ["0001_b"]);
  assert.deepEqual(releasedTags(text), ["0000_a", "0001_b"]);
  assert.ok(text.startsWith(checker.slice(0, checker.indexOf("  // released:end"))), "earlier entries are unchanged");
  assert.ok(text.includes('"df7e70e5021544f4834bbee64a9e3789febc4be81470df629cad6ddb03320a5c"'), "the SQL's SHA-256");
  assert.deepEqual(freezeMigrations(text, migrations).added, [], "idempotent");
  assert.throws(() => freezeMigrations(checker, [{ tag: "0000_other", sql: "", snapshot: "" }]), /no longer at position/);
  assert.throws(() => freezeMigrations("const released = [];", migrations), /markers/);
  const real = readFileSync("scripts/check-migrations.ts", "utf8");
  assert.ok(releasedTags(real).length >= 4, "the real checker keeps its markers around the released list");
});

test("pushing a release tag is allowed by the git guard; pushing main still isn't", () => {
  const onMain = { currentBranch: () => "main" };
  assert.equal(checkCommand("git push origin refs/tags/v0.2.0", onMain).kind, "allow");
  assert.notEqual(checkCommand("git push origin main", onMain).kind, "allow");
});
