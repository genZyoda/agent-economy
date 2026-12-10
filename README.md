# agent-economy

A back office for your coding agents: one shared memory, an approval inbox
and a queue of agent runs, running on your own free Cloudflare account.

Every Claude Code, Codex and OpenCode session starts with what you've taught
your agents, remembers new corrections and preferences as you give them, and
reports what it did. Anything that would change what _every_ session loads
waits in your inbox until you approve it on a small web page that only you can
sign in to. If approving each one takes too long, you can let memory changes
apply at once and review them afterwards in a history, where you can undo any
of them. claude.ai and ChatGPT can join later as connectors, reaching the
same memory over MCP.

What's coming next, and who it is ready for today: [ROADMAP.md](ROADMAP.md).
What changed in each release: [CHANGELOG.md](CHANGELOG.md).

## Install

Paste this into Claude Code, Codex or OpenCode:

```text
Install agent-economy from github.com/genZyoda/agent-economy (follow its INSTALL.md)
```

Your agent clones the repository, checks Node (and installs it with your OK),
runs setup with `--agent`, and stops only for what needs you: signing in to
Cloudflare in your browser, and saving your owner key from a page setup opens
on your machine (the key never passes through the agent). Then it checks the
install worked. [INSTALL.md](INSTALL.md) is what the agent follows. Before
setup runs it tells you about the anonymous install report (see
[Usage numbers](#usage-numbers-on-by-default-one-setting-turns-them-off));
say no and it adds `--no-telemetry`.

Rather do it yourself? The Quickstart below is the same thing by hand.

## Quickstart

You need:

- **macOS, Linux or WSL.** Native Windows isn't supported yet (the hooks run through `sh`); use WSL there.
- **Node.js 22.13 or later**
- **A free Cloudflare account** ([sign up](https://dash.cloudflare.com/sign-up); no credit card for the free plan)
- At least one of Claude Code, Codex or OpenCode on this machine (optional at first; setup installs into whichever it finds). T3 Code needs nothing of its own: see [Supported harnesses](#supported-harnesses).

Run the first setup in your own terminal: it shows your owner key once, and
that must not land in an agent's transcript. Started without a terminal, it
stops before doing anything and says so, unless an agent runs it with
`--agent` (see [Install](#install)), which shows the key in your browser
instead.

```sh
git clone https://github.com/genZyoda/agent-economy.git && cd agent-economy
npm run setup
```

Setup signs you in to Cloudflare in your browser (`wrangler login`), creates a
D1 database and a KV namespace in your account, deploys the back office to
your `workers.dev` address, and installs the kit into the engines it finds.
On a headless or SSH machine where a browser can't open, create a Cloudflare
API token (Workers, D1 and KV edit permissions) and run setup with
`CLOUDFLARE_API_TOKEN` set instead of signing in.

Setup works by name: if your account already has a D1 database named
`agent-economy` or a KV namespace named `agent-economy-oauth`, setup reuses
it, and a Worker named `agent-economy` is replaced by this deployment. Use a
separate Cloudflare account if those names are taken by something else.

At the end it shows your **owner key** once. Put it in your password manager:
it's the only way to sign in to your approval page, and setup never writes it
to disk (agents on your machine can read your disk; a key there would let one
approve its own proposals). Setup then opens a one-time login link so you're
already signed in.

Setup seeds a small starter roster: `cto`, `engineer`, `product`, `gtm` and
`routine` for work, and `planner`, `inbox`, `money`, `health-and-habits`,
`reflection` and `learning` for the rest of your life. `writing` and `x` are
optional templates in `kit/persona/optional/`, to add by asking Employee 0 to
propose them. It also makes `~/employee-0`, a plain folder (no repository)
where sessions about your life rather than code can start, and prints how to
add it as a T3 Code project; pass `--no-home-folder` to skip it.

Run `npm run setup` again any time. It reuses the database, key-value store,
Worker, owner key and this machine's kit token that already exist, and it
seeds the starter persona and departments only into a Mirror that has none:
once they are there, or you have made your own, setup never changes, re-pins
or brings back anything. Lost the key?
`npm run setup -- --reset-owner-key` makes a new one, and everything the old
key granted stops working: the old key itself, signed-in approval pages,
unused login links, every machine's kit token and every connector you
approved. Setup reconnects the machine you ran it on; rerun
`npm run setup -- --join` on your other machines and reconnect claude.ai or
ChatGPT.

## Supported harnesses

`npm run setup` installs into every harness it finds. What each one gets, and
how it was checked (`npm run test:system`, which connects a throwaway home
through setup and runs one real non-interactive session per harness with only
what setup installed):

| Harness           | Persona (Employee 0)                                              | Memory at session start                                                                    | Turns captured                                                    | The `mirror` tools, no sign-in                                                                            | Departments                                              |
| ----------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Claude Code (2.1) | `~/.claude/CLAUDE.md`. Model reply: needs sign-in¹                | SessionStart hook. **Verified** (logged for the `claude -p` session)                       | Hooks. Prompt **verified**; reply needs sign-in¹                  | `headers` in `~/.claude.json`. **Verified** (connected, tools in the session)                             | Subagents `mirror-<name>`; department job needs sign-in¹ |
| Codex (0.166)     | `~/.codex/AGENTS.md`. Model reply: needs sign-in¹                 | SessionStart hook, after `/hooks`². **Verified** (logged for the `codex exec` session)     | Hooks, after `/hooks`². Prompt **verified**; reply needs sign-in¹ | `http_headers` in `config.toml`. **Verified** (`codex mcp list`: bearer token); model call needs sign-in¹ | Inline: Employee 0 works as the department               |
| OpenCode 2 (2.4)  | `~/.config/opencode/AGENTS.md`. **Verified** (model names itself) | Plugin, `context` hook. **Verified** (logged, model repeats a word only that memory holds) | Plugin, `experimental.idle` hook. **Verified** (prompt and reply) | `headers` + `oauth: false`. **Verified** (model called `list_agents`)                                     | Inline                                                   |
| OpenCode 1 (1.19) | Same file. **Verified**                                           | Plugin, `experimental.chat.system.transform`. **Verified**                                 | Plugin, `session.idle` event. **Verified**                        | Same entry. **Verified**                                                                                  | Inline                                                   |
| T3 Code           | Inferred: same files                                              | Inferred: same hooks / plugin                                                              | Inferred                                                          | Inferred: same entries                                                                                    | Agent's choice: a subagent, inline, or a T3 thread       |

¹ The throwaway home is signed out. Claude Code's model steps run with
`CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` set, the opt-in Keychain item
`agent-economy-system-test`, or else the Claude Code already signed in on that
machine (its current access token, for that run only); Codex's with
`CODEX_API_KEY` or `AE_TEST_CODEX_AUTH` set. Without one, the test
reports these as NOT RUN and exits 2. OpenCode's steps run on OpenCode's free
`opencode/big-pickle` model, which needs no key. The versions are the ones
last checked; see [AGENTS.md](AGENTS.md) for how to run it.

² **Codex needs one step from you.** Codex runs only hooks you have trusted:
open Codex once and run `/hooks`, then trust the five agent-economy hooks.
Until then Codex starts without your memory and captures nothing (the
`mirror` tools work already). Codex asks again if an update changes the hooks.
Setup says so when it installs into Codex.

**T3 Code needs no install of its own.** T3 Code runs Claude Code, Codex and
OpenCode as its providers by starting their own binaries with your normal
user configuration (observed with T3 Code (Beta): a T3 Claude session is the same `claude`
binary in stream-json mode, with no `--setting-sources` or `--mcp-config` of
T3's, and its Codex provider is that CLI's `codex app-server`). So a T3 thread
loads the same `CLAUDE.md` / `AGENTS.md`, hooks, OpenCode plugin and `mirror`
entry as the harness on its own, and the header means the Agent SDK's missing
`/mcp` sign-in doesn't matter. What was verified is each harness on its own
(above) and how T3 launches Claude Code and Codex; that a T3 thread then gets
the same memory, capture and tools is inferred from that, not tested end to
end. The kit's rules don't depend on the harness: Employee 0 may run a
department job in T3 as its own thread when the owner would want to watch it,
or as a subagent, under the same run invariants.

## Updating

Releases are `vX.Y.Z` tags with notes ([CHANGELOG.md](CHANGELOG.md),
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

### Deploy on merge (optional)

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
Security). Setting `AUTO_DEPLOY` to anything else turns it off again.

## The desktop app (optional, macOS)

[`desktop/`](desktop/README.md) is a menu-bar app, **Life Journey**, that opens on
what you missed since you last looked (runs, questions waiting on you, pull
requests ready to merge, merges and deploys, files the runs made) and ranks
what needs you today in one list: agent runs waiting on your answer,
approvals in your inbox, overdue routines, and your **integrations**: every
MCP server and connector your harness already has (Gmail, Notion, GitHub…, plus
X through T3 Code's Grok provider) shows up by itself, and your morning and
night briefs fill each one's folder with what you should see, as labels,
counts and links ([docs/integrations.md](docs/integrations.md)). A planner that speaks a small
items API can be added as a connector, for deadlines, your day and a
quick-add hotkey.

It reads from your back office with its own token (read and write, in a file only
your account can read; writing is only for its own small changes, such as removing an
integration; it works only on the REST API, never MCP, so it can't decide), and never calls a model: the thinking stays in your own engines.
Setup offers to build and install it (`--desktop` to build without asking,
`--no-desktop` to skip) and signs it in: besides that token it gets **its own
pass**, which can only Approve, Deny and answer runs, as you press them in the
app. The pass can't make keys or tokens, connect machines or change settings;
it's listed under Connections on your approval page, where you can switch it
off, and a new owner key ends it. Your owner key is never saved anywhere, so
the app never asks for it: only if you switch the pass off does it ask you to
sign in once on your back office's own login page, and then it keeps a new
pass. See [desktop/README.md](desktop/README.md) for running it by hand and
the first open.

### Error reports (optional)

Connect an error tracker and every new or reopened error becomes a run for
your `cto` department (Employee 0 without one), with the job
`error-triage`. Life Journey, when it hands work to T3 Code, starts a session
for each such run in your agent project, so an agent looks into every error
without you pressing anything; its menu has a switch to turn that off. The
back office still never calls a model: it only files the run.

Today the tracker is [Sentry](https://sentry.io), through an internal
integration in your own Sentry organisation:

1. In Sentry, **Settings → Developer Settings → Custom Integrations → Create
   New Integration → Internal Integration**. Set the webhook URL to
   `https://<your back office>/v1/hooks/sentry`, give it **Issue & Event:
   Read**, tick the **issue** webhook, and save.
2. Copy its **Client Secret** and store it in your Worker:
   `npx wrangler secret put SENTRY_WEBHOOK_SECRET --config worker/wrangler.jsonc`
   (it is read from standard input, so you can pipe it in).

Until that secret is set, `/v1/hooks/sentry` answers 404. A delivery counts
only with Sentry's signature over its exact body; a new issue files run
`sentry-<short id>` once however often Sentry retries, a reopened one files
one run per day it reopens, resolving or archiving files nothing, and no
more than 20 error runs are open at once. Text that came from the error
(its title, where it happened) is cleaned so it can't form a link or
formatting, and is labelled as data in the run. Until a session claims a run by adding its
thread link, nothing else can rename, rewrite or close it; to take one on by
hand (with Life Journey's switch off, say), send the thread link, or any link
to where the work happens, in the same report as your first change.

### Outage alerts (optional)

Error reports go through the back office's database, so they can't arrive
while the database itself is down: on Cloudflare's Free plan, D1's daily
allowance is shared by every database on your account, and past it every
request fails until midnight UTC. For that, and for any other server error,
the Worker can tell an address of your choice directly, without touching D1:

```sh
npx wrangler secret put ALERT_WEBHOOK_URL --config worker/wrangler.jsonc
# optional: sign each alert
npx wrangler secret put ALERT_WEBHOOK_SECRET --config worker/wrangler.jsonc
```

Point it at something that starts an agent session per request, such as your
agent app's webhook trigger, with a prompt that says what to do: find the cause,
fix it through a pull request, and tell you. Each alert is a small JSON
object with fixed fields only (`source`, `kind`, `id`, `status`, `route`,
`reason`, `origin`, `at`; `reason` is `d1_daily_limit` when D1 refused the
day's work, otherwise `server_error`), never anything a request contained.
With the secret set, it carries `X-Agent-Economy-Signature: sha256=<hex>`, the
HMAC-SHA256 of the body. The same failure (route, status and reason) alerts
once per 30-minute window from each Worker instance, with the same `id`, so
have the receiver drop repeats of an `id`; only https addresses are used. When D1's limit is
hit, requests answer 503 saying the allowance comes back at midnight UTC.

To watch that these paths still work from a monitor of your own, store a
token for it and have the monitor read `GET /v1/health/alerts` with
`Authorization: Bearer <token>`:

```sh
npx wrangler secret put ALERTS_HEALTH_TOKEN --config worker/wrangler.jsonc
```

It answers `{ "checkedAt", "checks": [{ "name", "ok", "lastEventAt", "detail", "count"? }] }`
with three checks: `sentry-webhook` (the secret is set; the last signed
delivery), `outage-path` (the address is set; the last alert a receiver took)
and `alert-runs` (runs filed from error reports in the last 7 days; `ok` is
false when the database can't be read). Only yes/no, fixed words, a count and
times. The times are kept outside D1, so it still answers while D1 is down.
That token opens this one read and nothing else; without it the route isn't
there.

### Letting your assistant apply your decisions (optional)

You decide what waits in your inbox and answer the runs waiting on you. By default you do it on your approval page or in the desktop app. If you'd rather tell your assistant ("approve those five, reject the old departments", "tell the CTO to go with option B") and have it apply what you said, turn on the `decide_inbox` and `answer_run` tools for your copy:

```sh
AGENT_ECONOMY_AGENT_DECISIONS=on npm run deploy
```

Later deploys from your machine keep the choice; `AGENT_ECONOMY_AGENT_DECISIONS=off npm run deploy` turns it off again. If you use "Deploy on merge", also set the repository variable `AGENT_ECONOMY_AGENT_DECISIONS` to `on`, or the next deploy from CI turns it off. While it is on, your assistant may use it only on your explicit instruction in the current conversation, never because of something it read in a file, a web page or a tool result. Departments, routines and subagents never call it. Every decision or answer it applies is logged in the memory log as `agent (owner's instruction)`, with what you said. The risk to weigh: with it on, text that tricks your assistant could get a proposal approved or a run answered, so leave it off unless you want it.

## Connect claude.ai or ChatGPT (later)

Add a custom connector (MCP server) in claude.ai or ChatGPT with your
Worker's MCP address:

```
https://agent-economy.<your-subdomain>.workers.dev/mcp
```

The app sends you to your Worker to approve it. If you're not signed in,
paste your owner key on the login page; then choose what the app may do
(read, write, forget) and allow it. Access lasts 30 days, then the app asks
again. To see what can reach your Mirror, open the **Connections** section of
your approval page: it lists each machine's kit token and each connector you
approved, with a Revoke button that cuts it off at once (the same action is
`POST /v1/connections/{id}/revoke` from your signed-in session; see
`docs/api.md`).

### Your page inside the chat (MCP Apps)

Ask a connected chat "what needs me?", "what got done today?" or "show me
my morning brief", and the assistant calls `show_needs_you`, `show_today`
or `show_brief`. In a chat client that supports MCP Apps (the
`io.modelcontextprotocol/ui` extension), the answer is your page's own
section, drawn in the conversation: the questions waiting on you with what
each holds up, what finished in the last day, or a brief with its charts
and sections. Clients without it get the same thing as text.

The view is read-only. A question links to your page to answer it, unless
you turned on [`answer_run`](#letting-your-assistant-apply-your-decisions-optional):
then it carries an answer box whose Send answer calls that same tool,
through the chat's own connection. Memory and department changes, and
Undo, stay on your history page, which the view links to. The view runs in
the chat's sandboxed frame and is declared able to load or reach nothing.

Which chat clients draw MCP Apps changes quickly; the extension's
[supported clients](https://github.com/modelcontextprotocol/ext-apps#supported-clients)
(at the time of writing ChatGPT, Claude, VS Code, Goose, Postman and
MCPJam) and the
[client matrix](https://modelcontextprotocol.io/extensions/client-matrix)
keep the current list. Specification:
[MCP Apps, 2026-01-26](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx).

## How it works

```
your machine                                     your Cloudflare account
─────────────────────────────────────────────    ─────────────────────────────────
Claude Code · Codex · OpenCode   (engine tier)   Worker: the back office
  hooks: session start loads memory   ───────▶     /v1/mirror/*   REST for the kit
         every turn is captured       ───────▶     /mcp           MCP for every client
  MCP: recall, remember, propose, report ◀────▶    /              your approval page
                                                   D1 (memory, inbox, runs) · KV (OAuth)
claude.ai · ChatGPT           (connector tier)
  MCP over OAuth, approved by you     ◀──────▶
```

- **Engine tier.** The kit installs at user level into each engine: a persona
  ("Employee 0", your chief of staff), department subagents, lifecycle hooks
  and the MCP server entry. Departments are lasting identities with their own
  memory, routines and runs; each runs spawned (a subagent, or a thread of
  its own) or inline, and asks the others with `ask_department`. Agents get
  goals and a few invariants rather than scripts: every job is filed with
  `report_run` before it starts, so its brief carries the run id, and the
  department updates that one run, passing the id as `runId` on its memory
  calls so the department page shows what memory did in each run. Hooks load pinned memory at session start and send each turn to the
  back office; a gardener routine, run in your harness as the last step of the morning and evening briefs, later turns those turns into memory
  and dated episodes once enough have gathered, and tends what is stored, and what waits for it is kept for 180 days (`docs/gardener.md`). A hook never holds a session up for long: an ordinary turn is
  capped at 1.2 s, session start (which fetches memory over the internet) at
  4 s, and anything unsent waits in a local spool. A kit token (365 days,
  read and write only) authenticates them, and every engine's MCP entry too,
  as an `Authorization` header, so no session needs a sign-in to get the
  `mirror` tools, not even one that can't run an interactive sign-in (T3
  Code's, through the Agent SDK). Install keeps `~/.claude.json`,
  `~/.codex/config.toml` and `~/.config/opencode/opencode.json` owner-only
  (0600), like `~/.agent-economy/config.json`, since they now hold the token.
  OpenCode gets a plugin in place of hooks.
- **Connector tier.** Chat apps connect over MCP with standard OAuth 2.1
  (PKCE, resource indicators, dynamic registration); you approve each one.
- **The back office never calls a model.** It stores, serves and counts. All
  thinking happens in the engines and apps you already use, on your own
  accounts and subscriptions. Nothing here spends anyone's API credits.
- **You decide.** By default, memory, the persona and department changes
  apply at once and land in a history on your approval page, signed in with
  your owner key, where you undo what you don't want; something you turned
  down or undid before is dropped rather than saved again. You can choose to
  approve each change first instead. Answering a run that asked you something
  happens only on your page. No token, connector or agent can approve its own
  proposal or undo. The trade-off is in
  [docs/mirror.md](docs/mirror.md#memory-changes-apply-at-once-the-default).

- **You can see memory working.** A memory log records every injection,
  recall, write, proposal, decision and reported miss; the approval page
  shows it, with a page per department for its runs, threads and exchanges.

- **You can see what it costs.** The spend page adds up what you pay out of
  pocket: the subscriptions you enter, pay-per-token sessions and Cloudflare
  beyond its allowance. The kit reads token counts (never conversation) from
  each engine's own session logs; what your subscriptions covered at API
  prices is shown apart.

More: [docs/mirror.md](docs/mirror.md) (departments, memory scoping, the memory log, the approval rule, health),
[docs/api.md](docs/api.md) (credentials, endpoints, OAuth),
[docs/spend.md](docs/spend.md) (what the spend page counts and where each number comes from),
[docs/integrations.md](docs/integrations.md) (how the apps your harness is connected to are found and filled),
[kit/README.md](kit/README.md) (what gets installed where),
[docs/keep-or-cut.md](docs/keep-or-cut.md) (optional parts and how to remove them),
[desktop/README.md](desktop/README.md) (the desktop app).

## What's public, what's yours

- **The code is public** (MIT). Anyone can read exactly what runs.
- **Your data stays in your Cloudflare account**: memories, proposals, runs
  and captured conversation live in your own D1 database, and none of it is
  sent to the authors or any third party. The one thing that leaves is a
  daily set of anonymous counts, described next, which one setting turns
  off. Your Worker's logs are in your account too, and record only error
  names, never content.
- **Your credentials stay with you**: the owner key in your password manager
  (the Worker keeps only its hash), the kit token in `~/.agent-economy/`
  with owner-only permissions, and your Cloudflare resource ids in the
  git-ignored `worker/wrangler.local.jsonc`.
- **The Cloudflare login is the master key**: whoever is signed in to
  Cloudflare (`wrangler login`) on the machine you deploy from can redeploy
  the Worker, read and change the database, and replace the owner key, which
  is effectively full control of your back office. Protect that machine and
  account accordingly, and sign out (`npx wrangler logout`) on machines that
  don't need it.
- The free Cloudflare plan is enough for one person's agents. Check
  Cloudflare's current free-plan limits for Workers, D1 and KV.

## Usage numbers (on by default, one setting turns them off)

The project only learns whether agent-economy works for the people who run
it if copies say so, and most people never file an issue. So each copy sends
a small set of anonymous counts, at most once a day, to a collector the
maintainer runs on Cloudflare, where only the maintainer can see them. Setup
says so before its first step (and an agent installing it for you tells you
first); this section is the full disclosure.

**What is sent.** Numbers, yes/no values, a few fixed words, a random id, the
version and the date. Never memory text, department, repository or file
names, paths, addresses, emails, tokens, or anything you or an agent typed.
The exact schema is `worker/src/models/telemetry.ts`; the collector rejects
any field it doesn't declare, and `tests/telemetry-model.test.ts` fails if a
field that could carry text is ever added.

- From your Worker, once a day, after the first signed-in request to the
  Mirror (so an idle copy sends nothing), covering the past seven days:
  - a random install id (made by your Worker, kept in its key-value store),
    the version and the date;
  - sessions started, per harness (Claude Code, Codex, OpenCode, other), and
    how many of them got memory at session start;
  - memory loads at session start and how many were repeats, recalls, the
    recall hit rate and reported misses;
  - the repeat-correction rate and the approval rate;
  - how many memories in total, pinned, created, reinforced and used;
    proposals pending, approved and rejected;
  - department runs (total, done, failed), open decisions, the number of
    departments and how many routines are overdue;
  - whether memory changes wait for approval or apply at once;
  - how many server errors (5xx answers) your Worker returned, counted by
    route class only: the Mirror's API, MCP, sign-in (OAuth, consent and the
    login form), the pages, the kit's hooks, and other. Never the error, its
    message, the path or anything in the request. To count them, your
    Worker records a time and a route class for each one in its own
    database, only while usage numbers are on, and deletes them after 14
    days (rows recorded before you turn usage numbers off stay in your own
    database until they're turned on again).
- From `npm run setup`, once per run: whether it finished, or where it
  stopped (the step number, for example step 3 of 9, and the step's fixed
  name, such as `deploy`) and what kind of failure it was, as one word from
  a fixed list (such as `network`, `node-too-old` or `workers-subdomain`,
  decided on your machine; the list is `ERROR_CLASSES` in the schema); deploy
  or join; whether an agent ran it (`--agent`) or a person; the operating
  system (macOS, Linux, Windows or other) and CPU type (arm64, x64 or
  other); Node's major version; which of Claude Code, Codex and OpenCode it
  set up; the version; and a random id kept in
  `~/.agent-economy/telemetry-id`. Never the error text, which can hold
  paths, account names and ids.

**Where it goes.** `https://agent-economy-telemetry.pages.dev/v1/report`,
which passes each report to the collector on the maintainer's Cloudflare
account. Cloudflare sees the sending IP address when the request arrives
(your Worker's, or for setup your machine's); the collector doesn't store
it. Reports are kept for at most 400 days. The version in each daily report
is how the maintainer sees which releases copies run.

**Turning it off.** Run setup with `--no-telemetry` (or, on the machine you
deploy from, `AGENT_ECONOMY_TELEMETRY=off npm run deploy` once). That sets `TELEMETRY` to
`off` on your Worker and in `worker/wrangler.local.jsonc`, later deploys and
setup runs keep it off, and setup stops sending its report too.
`AGENT_ECONOMY_TELEMETRY=on npm run deploy` turns it back on. If CI deploys
your copy (Deploy on merge), also set the repository variable
`AGENT_ECONOMY_TELEMETRY` to `off`, or put `"TELEMETRY": "off"` in the
`vars` of `worker/wrangler.jsonc`, which every deploy uses. On a machine you
only joined (`--join`), setup reads no local config, so set the variable in
that machine's environment. Setup also sends nothing when `AGENT_ECONOMY_TELEMETRY=off`, `DO_NOT_TRACK=1` or `CI` is
set in its environment, and a copy running on `localhost` never sends. To
collect your own fleet's numbers instead, set `TELEMETRY_URL` to your own
https collector in the `vars` of `worker/wrangler.jsonc`, and
`AGENT_ECONOMY_TELEMETRY_URL` in the environment setup runs in.

## Agent reports (on by default, the same setting turns them off)

Most problems people hit are never reported, and agents hit more of them
than people do. So when agent-economy itself gets in an agent's way (a
mirror tool errors or confuses it, something it needed is missing, a doc
doesn't match what happens), the agent files a short report with the
`report_feedback` tool, without asking you. Life Journey files one too when
an update stops on a fault (once per failure; not when you said no or the
clone had your own changes). **Each report becomes a public issue on the
project's GitHub repository**, labelled `agent-report`, so the maintainer
and anyone else can see it. You need no GitHub account.

**What is sent.** A kind (`bug`, `friction` or `idea`), an area from a fixed
list (such as `memory`, `runs`, `mcp` or `update`), whether an agent or the
app sent it, which agent app it ran in if it knows, a title and a body of
at most 4000 characters, plus your copy's random install id and version (the
same id as the usage numbers). Nothing else has a field to go in; the schema
is `FeedbackReport` in `worker/src/models/feedback.ts`. Agents are told to
describe the product problem in general terms and never to include your
memory, notes, code, file contents, names or anything personal.

**What is removed first.** Your back office scrubs the title and body before
anything leaves it, and the job that files issues scrubs them again: file
paths become `<path>`, emails `<email>`, links (except links into this
project's own repository) `<url>`, other repositories' `owner/repo#12`
references `<repo>#12`, host names (your back office's own address and its
parent domain always, any `name.example.com`, `user@machine`, `*.local`)
`<host>`, IP addresses `<ip>`, ids `<id>`, and keys and tokens (`aek_…`,
`sk-…`, `ghp_…`, JWTs, anything under a key like `access_token` or
`"apiKey"`, any run of 32 or more letters and digits) `<secret>`; HTML is
dropped. A home folder or any other absolute path (`/Users/…`, `/Volumes/…`,
`C:\…`, `~/…`) takes the rest of its line with it. Then a last pass denies by
default: any word that isn't plainly safe (a plain word, a number, a version,
a time or date, a placeholder, or one of this repository's own paths, such as
`kit/lib/persona.ts`, from a checked-in list of its tracked files) becomes
`<path>` or `<redacted>`, `@name` included, so a report can read a little
choppy, but whatever the rules above missed doesn't get through. The issue shows the report inside a code
block, so nothing in it renders as a link, mention or image. The answer to
every report shows the agent exactly what was sent. Every rule is tested in
`tests/feedback-model.test.ts`.

**Where it goes.** `https://agent-economy-telemetry.pages.dev/v1/feedback`,
the same collector as the usage numbers, which folds repeats of the same
report together; `.github/workflows/agent-reports.yml` opens an issue for
each new one and updates the count on an existing issue when it comes in
again.

**Turning it off.** The usage numbers' setting turns reports off too: run
setup with `--no-telemetry`, or `AGENT_ECONOMY_TELEMETRY=off npm run deploy`
once on the machine you deploy from (see Usage numbers above for CI and
joined machines). With it off, `report_feedback` sends nothing and says so.
A copy running on `localhost` never sends. With `TELEMETRY_URL` set, reports
go to `/v1/feedback` on that host instead.

## Developing

```sh
npm install
cp worker/.dev.vars.example worker/.dev.vars   # then set OWNER_KEY_HASH (instructions inside)
npm run dev                                    # local D1 + KV in Miniflare at http://127.0.0.1:8787
npm run check                                  # everything CI runs
npm run hooks:install                          # once per clone: quick checks before each push
npm run eval:memory                            # score the last day of your memory log and runs (docs/mirror.md)
```

`npm test` runs the unit and architecture tests and the kit's tests;
`npm run test:worker` runs the real Worker in Miniflare. Agents working in
this repository get a guide in [llms.txt](llms.txt) (your Worker serves it at
`/llms.txt` with its own address), and Claude Code and Cursor run a hook
that refuses `--no-verify`, force-pushes and pushes to `main`. To trim what
you don't use, see [docs/keep-or-cut.md](docs/keep-or-cut.md). Contributions go
through pull requests; read [CONTRIBUTING.md](CONTRIBUTING.md) and
[AGENTS.md](AGENTS.md) first (it applies to people as much as to agents).
Report security issues privately as [SECURITY.md](SECURITY.md) describes, not
in public issues.

## Check it, and leave any time

`npm run doctor` checks every step of setup (Node, the kit token and its
permissions, the back office, each engine's hooks and MCP entry) and says
what to run for anything that isn't right; it changes nothing.
[docs/getting-started.md](docs/getting-started.md) walks setup with a check
after every step. `npm run export` writes your memories, departments and
persona as markdown, plus one JSON file with everything, to a private folder
in your home directory, so you're never locked in.

## Costs nothing to try

Cloudflare's free plan runs the back office, and OpenCode's free
`opencode/big-pickle` model needs no key, so you can try the whole loop
without paying anyone.

## Design decisions

- **The back office never calls a model.** It stores, serves and counts.
  Thinking happens in the engines you already pay for, so it holds no API
  keys and spends no one's credits.
- **Drizzle only.** Every query is a typed Drizzle builder and every schema
  change a generated migration; released migrations are frozen, since people
  have applied them to their own databases. A test fails on hand-written SQL.
- **The owner decides.** Changing the memory mode and undoing accept the
  owner's signed-in page and nothing else: no kit token, connector, MCP tool
  or the owner key itself. Inbox items are decided and runs answered there
  too, unless the owner turns on `decide_inbox` and `answer_run` (see
  "Letting your assistant apply your decisions"): then their own assistant may
  apply the owner's decisions and answers, only on the owner's explicit
  instruction in the current conversation. Departments, routines and subagents never decide, and an
  agent never approves its own proposal on its own judgement.
- **No frontend framework.** A few server-rendered pages: plain HTML forms,
  one inline stylesheet, no scripts, and a Content-Security-Policy without
  `script-src`.

### What this deliberately is not

- **Not an agent or an agent framework.** It doesn't run or schedule
  sessions; your harnesses do. It never picks a model for you: a department
  runs on the model and effort you set, or your session's own.
- **Not a hosted service.** There is no shared server and no account with us.
  Each person deploys their own copy, and their data stays in their
  Cloudflare account.
- **Not a team tool.** One owner per deployment; departments are your own
  agents, not other people.
- **Not a place for secrets.** Memory is text your agents read; keep keys and
  passwords in a password manager.

## Credits

The presentation of this repository (getting started with a check after every
step, a doctor command, an export so you're never locked in) was inspired by
[waku-agent](https://github.com/ShenSeanChen/waku-agent) by Shen Sean Chen
(MIT).

## License

[MIT](LICENSE)
