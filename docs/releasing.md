# Releasing

A release is what people update to. It is a `vX.Y.Z` tag on `main` with a
GitHub Release whose notes are its section of [CHANGELOG.md](../CHANGELOG.md).
Merging to `main` is not a release: copies follow tags, and `npm run update`
moves a clone to the newest one.

## Versions

- One version for everything: `package.json` and its lockfile, `kit/package.json`
  (what an installed kit reports in `mirror status`), `desktop/package.json`
  (what Life Journey reports) and `worker/src/version.ts` (`GET /v1/health`).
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
   `npm run release --silent -- notes X.Y.Z | gh release create vX.Y.Z --verify-tag --title "agent-economy X.Y.Z" --notes-file -`.

Publishing is outward-facing: the release reaches every copy's update notice
within a day. An agent publishes only when the owner has said to ship that
release.

## How copies find out and update

- **Session start.** At most once a day the kit asks github.com for the
  latest release, in the background (`kit/lib/updates.ts`), and the next
  session starts with one line when it is newer than the installed kit: the
  version and a link built from the repository, never the release's own text.
  It never waits on the network. It reads GitHub's web pages, not its REST
  API, whose anonymous limit (60 calls an hour per IP address, shared by every
  device on a network) is easy to exhaust: the version is where
  `github.com/<owner>/<repo>/releases/latest` redirects (the latest stable
  release's `/releases/tag/vX.Y.Z`; drafts and pre-releases never count), read
  without following it, and the notes are that version's section of
  CHANGELOG.md at the tag, from `raw.githubusercontent.com`, read by the same
  code as `npm run release -- notes`. A failed or refused check is silent,
  keeps what it knew, and tries again after an hour, then two, four and so on,
  never later than a day. Turn it off with `mirror updates off`, or
  `AGENT_ECONOMY_NO_UPDATE_CHECK=1` in the environment. GitHub shows a
  repository's releases anonymously only when it is public: while a
  repository is private the check finds nothing.
- **`npm run update`** moves a clone to the newest tag and brings the back
  office (migrations first, then the Worker), the kit and Life Journey to it
  (`scripts/update/run.ts`). An agent runs it only on the owner's yes.
- **Life Journey** reads the kit's `updates.json` (it never asks GitHub
  itself) and shows "agent-economy X is available" with the release notes.
  Its **Update** button runs `npm run update -- --yes` in the clone setup and
  `npm run update` told it about, only after a confirm dialog; the rebuild at
  the end quits and reopens it, and it then shows what `last-update.json`
  says. Without a known clone it says to run `npm run update` there.
- **GitHub.** Watch → Custom → Releases on the repository to get an email.
