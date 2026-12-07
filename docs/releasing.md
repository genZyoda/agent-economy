# Releasing

A release is what people update to. It is a `vX.Y.Z` tag on `main` with a
GitHub Release whose notes are its section of [CHANGELOG.md](../CHANGELOG.md).
Merging to `main` is not a release: copies follow tags, and `npm run update`
moves a clone to the newest one.

## Versions

- One version for everything: `package.json` and its lockfile, `kit/package.json`
  (what an installed kit reports in `mirror status`), `desktop/package.json`
  (what Life Alert reports) and `worker/src/version.ts` (`GET /v1/health`).
  `tests/boundaries.test.ts` fails when they differ.
- Semantic versioning, stable releases only: bump the patch for fixes, the
  minor for anything people notice, the major when an update needs more of
  them than `npm run update` and the "What you need to do" block.
- Every release must work against the database of the release before it:
  migrations are additive, because the old Worker keeps serving for the
  minute between applying migrations and deploying.

## While working

Every pull request that people would notice adds a line under **Changes** in
the `Unreleased` section of `CHANGELOG.md`, and anything an update can't do by
itself (Codex asking to re-trust hooks, a setting to change) goes under
**What you need to do**. Leave "Nothing." when there is nothing.

## Cutting a release

1. **Prepare**, on a release branch from an up-to-date `main`:

   ```sh
   git switch -c release/vX.Y.Z origin/main
   npm run release -- prepare X.Y.Z
   npm run format && npm run db:check && npm test
   ```

   `prepare` writes the version into every file above, adds every migration
   the release ships to the `released` list in `scripts/check-migrations.ts`
   (from then on they are frozen: `npm run db:check` fails if one changes),
   and turns `Unreleased` into the release's dated section with a fresh
   `Unreleased` above it. Read the notes it will publish with
   `npm run release -- notes X.Y.Z`.

2. **Open the release PR** and merge it like any other: review, CI, and the
   system test when the release touches the kit, setup or hooks.

3. **Publish**, from `main` once the PR has merged:

   ```sh
   git switch main && git pull
   npm run release -- publish
   ```

   `publish` refuses unless `main` is clean and matches `origin/main`, the tag
   doesn't exist yet, the changelog has the version's section and every
   migration is frozen. It then creates the annotated tag, pushes it, and
   creates the GitHub Release with `gh release create --verify-tag`. If `gh`
   fails after the tag was pushed, finish by hand rather than running
   `publish` again (it refuses an existing tag):
   `npm run release -- notes X.Y.Z > notes.md` and
   `gh release create vX.Y.Z --verify-tag --title "agent-economy X.Y.Z" --notes-file notes.md`.

Publishing is outward-facing: the release reaches every copy's update notice
within a day. An agent publishes only when the owner has said to ship that
release.
