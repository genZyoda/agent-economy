// The scrubber keeps only paths this repository really has, so its list must
// match `git ls-files`: this fails when a file was added, moved or removed
// without `npm run repo-paths`.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_PATHS_FILE, repoPathsSource, trackedPaths } from "../scripts/repo-paths.ts";

const root = join(import.meta.dirname, "..");

test("the scrubber's list of repository paths matches git ls-files (run `npm run repo-paths` if not)", () => {
  assert.equal(readFileSync(join(root, REPO_PATHS_FILE), "utf8"), repoPathsSource(trackedPaths(root)));
});
