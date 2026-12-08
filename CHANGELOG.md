# Changelog

Every release of agent-economy, newest first. A release is a `vX.Y.Z` tag
with a [GitHub Release](https://github.com/genZyoda/agent-economy/releases)
whose notes are its section here. Each section starts with **What you need to
do**: the steps an update can't take for you. `npm run update` takes the rest
(see [Updating](README.md#updating)); how a release is cut is in
[docs/releasing.md](docs/releasing.md).

## Unreleased

### What you need to do

Nothing is required. To have errors from Sentry looked into by an agent, follow "Error reports" in the README (one integration in Sentry, one Worker secret).

Optional: to have your own assistant apply your inbox decisions and send your answers to runs when you tell it to (`decide_inbox` and `answer_run`), run `AGENT_ECONOMY_AGENT_DECISIONS=on npm run deploy` (see "Letting your assistant apply your decisions" in the README). It stays off unless you do.

Your back office keeps the departments and persona it has: seeding only fills an empty one. To get the new `engineer` department, the merged `gtm`, the personal departments or the updated persona wording, ask Employee 0 to propose them from `kit/persona/agents/`, `kit/persona/personal/` and `kit/persona/employee-0.md`; each waits in your inbox.

### Changes

- **Charts and a context feed in your briefs.** A brief can now carry typed blocks besides its text: a chart of the symbols you follow and a feed of what to read, watch and listen to, each item with why it matters. Life Journey draws them in the brief: an interactive chart (TradingView's open-source Lightweight Charts, bundled with the app) with symbols, ranges, compare mode, candles or line, a crosshair, scroll to zoom and drag to pan, and a feed you filter by topic and by read, watch, posts or listen. The approval page shows their text. The morning brief template publishes them when you follow markets or ask for context, taking the symbols from a connected trading integration's watchlists (read-only and private) or from what you told it. `publish_brief` takes `blocks` (see [docs/api.md](docs/api.md)). Updating applies one database migration (`0018`), which `npm run deploy` runs.
- **Department routines run themselves.** Routines with a cadence (the weekly review, weekly posts, weekly draft) used to need a trigger you set up yourself, so they mostly didn't run. Install now registers one OS schedule (launchd on macOS, a systemd user timer on Linux) that runs `mirror routines run` every hour, at login and on wake. It starts no model unless a routine is due. For each due routine it files the run, starts a headless session in your installed engine with the run id in its brief, and closes the run as failed if the session doesn't. New commands: `mirror due`, `mirror routines [status|run|on|off]`. See "Routines that run themselves" in `kit/README.md`. `npm run update` (or the next `mirror sync`) sets it up; `mirror routines off` turns it off.
- **Memory coverage in `mirror_metrics`.** `mirror_metrics` now shows, per engine, how many sessions got their memory at start, which engines have no hook, repeat loads, and captured turns waiting to be read. Repositories are counted, never listed. Each memory load now records its engine, repository, start source and size, and eval or test runs (`AGENT_ECONOMY_TRAFFIC`) are counted apart. Resuming a session that already got its memory no longer loads it again.
- **Setup, deploy and update won't quietly deploy an old checkout.** They fetch `origin` first and stop when the branch is behind it or misses the latest release, or when the live back office was deployed from a commit the checkout doesn't contain (deploys now stamp their commit, reported by `/v1/health`). On a terminal they ask; without one, `--allow-stale` goes ahead anyway. So when your back office was deployed from newer code than the release (from `main`, say), `npm run update` and Life Journey's Update button now stop before deploying instead of rolling it back.
- **Life Journey: each integration shows its own logo, and you can remove one.** The app finds an integration's logo by itself: the MCP server's own icon (`serverInfo.icons`), the public connector directory, or the icon its website declares, kept as a checked data URI; otherwise a built-in mark or its letter. Hover an integration and click × to remove it from the app and from your morning and night briefs, on every machine; it only hides it (it stays connected in your harness), and Settings → Integrations lists it under Hidden with Restore, plus a link to disconnect it in Claude. `list_integrations` leaves hidden ones out unless asked (`?hidden=include`). See [docs/integrations.md](docs/integrations.md).
- **Life Journey: a row's buttons show when you point at it.** In a narrow queue, hovering or tabbing into a row shows its Done (or Merge) and Later buttons over its corner, without selecting it first; they act on that row.
- **Life Journey: answer, decide and ask without leaving the app.** A run's question has its own answer box (sent through the approval page's sign-in, like Approve and Deny). **Full context** on a proposal or question shows what approving changes, the run, its pull requests and memory activity. **Ask** on any proposal, question or pull request starts its own side session in T3 Code that loads the item's context first; any number run at once, and their answers show on the item. A message to a busy run thread starts a side session instead of waiting behind it.
- **`get_item_context` gathers one item's context.** A new read-only MCP tool (and `GET /v1/mirror/item-context`) returns everything about an inbox proposal, a run, an exchange or a pull request link in one call: what approving changes, the run around it, its thread, its other proposals and exchanges, its memory activity and the pull requests named.
- **Your assistant can apply your inbox decisions, if you turn it on.** A new `decide_inbox` MCP tool lets the owner's own assistant approve or reject inbox items on the owner's explicit instruction in the conversation. It is off by default (`AGENT_DECISIONS`), is never for departments, routines or subagents, and logs every decision as the agent's on the owner's instruction, with what the owner said. Every rule and doc that said no tool could ever decide now says this.
- **Your assistant can send your answer to a run, under the same switch.** A new `answer_run` MCP tool sends the owner's own answer to a run waiting on them, on their explicit instruction in the conversation, through the same path as the approval page (a run that changed since it was read, or isn't waiting, is refused). It is on and off with `decide_inbox` (`AGENT_DECISIONS`), takes no `as` (no department answers, not even its own run), can close the run when the owner says so, and logs each answer as the agent's on the owner's instruction (a new `answer` entry in the memory log, under the run). The rules, docs and MCP instructions name both tools, and a test keeps the older page-only wording for runs from coming back. Updating applies one database migration (`0013`), which `npm run deploy` runs.
- **No more duplicate proposals.** A proposal for something already waiting in the inbox (the same memory, department or words) is merged into the one that waits when it makes the same change, and refused when it makes a different one, so the owner never decides one thing twice.
- **Life Alert is now Life Journey.** `npm run update` (or `npm --prefix desktop run install-app`) quits and removes `~/Applications/Life Alert.app` and installs `Life Journey.app`. Sign-in and settings carry over: on first open it takes over the old app's folder in Application Support as it is (sign-ins, settings, sessions and attachments), so you stay signed in.
- **The gardener files jobs, not just memory.** What you told a session that can be made concrete (a hook, CI, a script, a rule in a repository, a feature ask) becomes a run for `engineer` (or `cto`) in your queue asking whether to start it, instead of a memory that may never load; only what can't be encoded is proposed as memory. If you schedule your own edited copy of the gardener prompt, bring its new "Concrete first, memory last" section into it.
- **The system test signs Claude Code in by itself.** `npm run test:system` now finds a Claude sign-in without anyone pasting a token: the environment, then an opt-in macOS Keychain item (`agent-economy-system-test`), then the Claude Code already signed in on that machine (its current access token only, for that run; never the refresh token). The secret is never printed, logged or written.
- **Concrete first, memory last.** The persona, every department, the `remember` tool and the MCP instructions ask whether something can be made concrete (a hook, CI, a script, the repository's AGENTS.md, a skill, a setting, a routine) before saving it as memory, because memory may not load into a session.
- **`repo:` memory lands where it is read.** Saves slug `repo:` names the way the session-start hook does (`repo:my_repo` → `repo:my-repo`); reads find either spelling, so older rows stay reachable.
- **An `engineer` department** builds, tests, reviews and ships code in any repository; `cto` keeps architecture, plans, audits and review standards.
- **A new starter roster for new back offices:** `cto`, `engineer`, `product`, `gtm` (now with sales) and `routine` for work, and `planner`, `inbox`, `money`, `health-and-habits`, `reflection` and `learning` for the rest of life. `writing` and `x` are optional templates in `kit/persona/optional/`; `sales` is gone.
- **When to make a department.** Agents propose one only for a recurring stream of work with its own memory and routines, after checking the roster for overlap; the weekly review flags overlapping departments.
- **Life Journey: answers typed in a brief reach the brief's thread again.** Thread ids that contain `%3A` (a scheduled task's thread) were decoded and came back "not found". Ids now go through exactly as T3 Code gives them; a thread that's gone falls back to the brief's own thread or a new conversation, and if nothing can be sent the answer is saved for the next brief instead of lost.
- **A home folder for life threads.** Setup makes `~/employee-0`, a plain folder, and prints how to add it as a T3 Code project; `--no-home-folder` skips it.
- **Usage numbers count server errors.** The daily report (schema 2) adds how many 5xx answers your Worker returned in the past week, by route class only (Mirror API, MCP, sign-in, pages, hooks, other), so the project can see when copies are failing. Never the error text, paths or request contents; see "Usage numbers" in the README. The setup report is unchanged.
- **Error reports from Sentry become runs, and Life Journey starts a session for each.** An optional Sentry internal integration posts new and reopened issues to `/v1/hooks/sentry`; the back office checks the signature and files one `error-triage` run per issue for `cto` (or Employee 0). Life Journey, handing work to T3 Code, starts a session for each new one, with an opening written from the run's id only; its menu can turn that off. See "Error reports" in the README.
- **First setup needs a terminal.** Started without one (by an agent, say), setup stops before signing in to Cloudflare and says to run it in your own terminal, since it shows your owner key once.
- **Markdown wherever an agent's words show.** Briefs, proposals, notes and pull request descriptions are drawn as safe Markdown on the approval page, department pages and in Life Journey, from one reader; raw HTML stays text.
- **Thread links open in T3 Code** from Life Journey and its companion, and a link that doesn't open is copied and says so instead of failing silently.
- **Back and forward in Life Journey** (⌘[ and ⌘], the arrows, the mouse's buttons), and **images in message boxes**: drop or paste a picture and it goes with your message.

## 0.1.0 (2026-12-07)

### What you need to do

This is the first tagged release. If you set up from `main` before it, run
`npm run update` once from your clone on the machine you deploy from, and
`npm run update` on each other machine you joined: from then on your copy
says when a newer release is out.

### Changes

- **Releases.** Tagged releases with notes, a changelog, and `npm run release` to cut one ([docs/releasing.md](docs/releasing.md)).
- **Version stamps.** The back office (`GET /v1/health`), the kit as installed (`mirror status`) and Life Alert each say which release they are.
- **`npm run update`** moves your clone to the latest release, applies its database migrations before deploying the Worker, reinstalls the kit and rebuilds Life Alert. It asks first and stops on local changes.
- **An update notice at session start**, at most once a day, when a newer release is out. `mirror updates off` turns it off.
- **Life Alert says when an update is out**, with the release notes and an Update button that runs `npm run update` from your clone after you confirm; it rebuilds and reopens itself.
- **A public roadmap** in [ROADMAP.md](ROADMAP.md).
- **Anonymous usage numbers, on by default.** Once a day your back office sends counts (no content), and setup reports whether it finished; `AGENT_ECONOMY_TELEMETRY=off npm run deploy` turns both off ([what is sent](README.md#usage-numbers-on-by-default-one-setting-turns-them-off)).
- **The back office.** Shared memory with an approval inbox, a runs queue, departments with their own memory, briefs, a spend page and an approval page you sign in to with your owner key; memory changes can apply at once with a history and Undo.
- **The kit.** Session-start memory, turn capture and the `mirror` tools for Claude Code, Codex and OpenCode; `mirror doctor` and `mirror export`.
- **Life Alert** (macOS, optional). A desktop app that ranks what needs you across your agents.
