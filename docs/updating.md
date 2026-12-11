# Updating

Releases are `vX.Y.Z` tags with notes ([CHANGELOG.md](../CHANGELOG.md),
[GitHub Releases](https://github.com/genZyoda/agent-economy/releases)); each
release's notes start with what, if anything, you need to do by hand.
`mirror status` shows which release this machine's kit and your back office
are, and `npm run doctor` says when they differ.

To update, run this from your clone, first on the machine you deploy from and
then on each machine you joined:

```sh
npm run update
```

It stops if the clone has local changes, fetches the releases, shows the
newest one's "What you need to do" and asks before changing anything. Then
it moves your branch to the release (a fast-forward, never a merge or a
reset), installs any dependencies the release changed, and, with the
release's own code: on the machine that deploys, applies every pending
database migration and only then deploys the Worker (a failed migration
stops before the new Worker goes live); reinstalls the kit for the engines it
was installed into; and rebuilds Life Journey if it is installed. Each part
already on the release is left alone, so it is safe to run again, and it asks
before changing any part even when the clone was already on the release. On a
clone ahead of the latest release (unreleased commits from `main`), parts
already on that release's version are left alone: `npm run deploy` deploys
unreleased code. Without a
terminal it needs `--yes`; `--no-desktop` leaves Life Journey as it is.

**Knowing there is one.** At most once a day the kit asks github.com, in the
background, for the latest release, and the next session starts with one
line when a newer one is out, so your agent can mention it (it runs
`npm run update` only when you say yes). It reads GitHub's release pages and
CHANGELOG.md, not GitHub's API, so it isn't caught by the API's small
anonymous limit. The check never slows a session; when it can't reach GitHub
it is silent and tries again within the hour, backing off to a day. It needs the repository to be public;
while it is private, it finds nothing. `mirror updates` shows what it last
found; `mirror updates off` turns it off, Life Journey's
row included (`AGENT_ECONOMY_NO_UPDATE_CHECK=1` turns off the check a session
starts, but an app opened from the Dock doesn't see your shell's variables). On GitHub, Watch → Custom → Releases
emails you instead. Life Journey shows the same news at the top of its window,
with the release notes and an **Update** button that runs `npm run update` in
your clone once you confirm, then quits and reopens on the new release.

`npm run setup` (or `npm run setup -- --join`) after a `git pull` still works
too. `npm run deploy` on its own updates only the back office: it rebuilds
`worker/wrangler.local.jsonc` from `worker/wrangler.jsonc` (so your edits
there, such as `ORIGIN` or `TIME_ZONE`, take effect), installs any
dependencies the update added, applies new migrations and redeploys, but
leaves the kit on each machine as it was. Run it on the machine you deployed
from: a machine connected with `--join` has no deployment of its own and
can't deploy.

**Out-of-date checkouts.** `npm run setup`, `npm run deploy` and
`npm run update` deploy whatever your clone has checked out, over the live
back office, and setup and update reinstall the kit from it. So before
changing anything they check the clone isn't stale. Setup and deploy fetch
`origin` and stop when the checkout doesn't include the latest release, or is
behind `origin`'s default branch (a clone on the latest release, with `main`
moved on past it, is fine). All three also stop when the live back office was
deployed from a commit this checkout doesn't contain: every deploy stamps its
commit on the Worker, which `/v1/health` reports as `commit`. The message
names the branch, how far behind it is and the fix (`git checkout main && git
pull`, or `npm run update`). On a terminal they ask before going ahead;
without one they refuse unless you pass `--allow-stale` (for example
`npm run deploy -- --allow-stale`). A failed or offline fetch, or a back
office deployed before the stamp existed, is only a note.

**Commits that haven't passed CI.** `npm run deploy` also asks GitHub (through
the `gh` command line, when it is installed and signed in) whether CI passed on
the commit it is about to deploy. When CI on it failed, never started (GitHub
refuses to start jobs when an account's Actions billing or spending limit
stops them) or hasn't finished, it says so with the run's link, asks on a
terminal, and without one refuses unless you pass `--allow-red`. No `gh`, no
sign-in or no CI run for the commit is only a note. The opt-in CI deploy below
skips this check: there the checks job already gates it.

## Deploy on merge (optional)

If you keep your own fork or copy on GitHub, CI can run `npm run deploy` for
you after every push to `main` that passes the checks. It is off by default,
so nothing deploys unless you turn it on for your repository:

1. In Cloudflare, create an API token (My Profile → API Tokens → Create
   Token) from the **Edit Cloudflare Workers** template, add the
   **D1 → Edit** account permission, and limit it to your account.
2. In your GitHub repository, under Settings → Secrets and variables →
   Actions, add these repository **secrets**:
   - `CLOUDFLARE_API_TOKEN`: the token from step 1.
   - `CLOUDFLARE_ACCOUNT_ID`: your account id (`account_id` in
     `worker/wrangler.local.jsonc`, or `npx wrangler whoami`).
   - `AGENT_ECONOMY_D1_DATABASE_ID` and `AGENT_ECONOMY_KV_NAMESPACE_ID`: the
     `database_id` and the `OAUTH_KV` `id` in `worker/wrangler.local.jsonc`.
3. Add a repository **variable** `AUTO_DEPLOY` set to `true`. If you turned
   the usage numbers off, also add a variable `AGENT_ECONOMY_TELEMETRY` set
   to `off`: a deploy from CI has no local config to remember that choice.
   If you turned on `decide_inbox` and `answer_run`, add a variable
   `AGENT_ECONOMY_AGENT_DECISIONS` set to `on` for the same reason; without
   it, a deploy from CI turns it off.

The `deploy` job in `.github/workflows/ci.yml` then applies new migrations
and deploys; if a migration fails, nothing is deployed. Pull requests,
including ones from forks, never run it, and the secrets live only in your
repository. Your Worker's own secrets (the owner key's hash and the rest)
stay where setup put them; the job doesn't touch them. The token can deploy
and change your database, so treat it like the Cloudflare login (see
[Privacy](privacy.md#whats-public-whats-yours)). Setting `AUTO_DEPLOY` to anything else turns it off again.
