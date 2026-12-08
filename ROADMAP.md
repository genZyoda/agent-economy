# Roadmap

What agent-economy is ready for today, and what we are building next. It is
a plan, not a promise: the order follows what unblocks what, and it changes
as people use it. Shipped work moves to the [changelog](CHANGELOG.md). To ask
for something, open a [feature request](.github/ISSUE_TEMPLATE/feature_request.yml)
and describe the problem first.

## Who it is ready for today

| You are…                                                      | Ready?                      | Notes                                                                                                                                   |
| ------------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| A developer on macOS or Linux using Claude Code in a terminal | **Yes**                     | One command to set up, `npm run doctor` to find what's wrong, `npm run update` to stay current.                                         |
| A developer on Codex or OpenCode                              | Mostly                      | Codex needs a one-time `/hooks` trust step; departments run inline rather than as subagents.                                            |
| A T3 Code user                                                | Memory and departments: yes | T3 Code runs the same harnesses, so the install reaches its threads. Connections you already set up are not discovered yet (see below). |
| A developer working across many repositories                  | Works, with rough edges     | The install is per machine and loads everywhere; memory saved for one repository doesn't come back on its own yet (see below).          |
| Someone without a terminal, on the Claude or ChatGPT apps     | Not yet                     | The connector works, but deploying a copy still needs a terminal, and chat apps get no automatic memory or capture.                     |

## Now

- **Releases and updates.** Tagged releases with notes, version stamps on every part, `npm run update`, a once-a-day notice at session start when a newer release is out, and an Update button in Life Journey.
- **Life Journey polish.** Back and forward, images in message boxes, thread links that open in your agent app, approving and denying proposals in place, a resizable detail pane, and a test mode so agents can check the app without touching your screen.
- **One Markdown reader everywhere** an agent's words show: the approval page, department pages and the desktop app.
- **Keeping memory and work apart** in every department, not just Employee 0: a request to build something is a job, not a memory.
- **Integrations, found as you work.** The MCP servers and connectors your Claude Code sessions have show up in Life Journey by themselves, and the morning and night briefs fill their folders (docs/integrations.md).
- **Seeing what loads.** A view of which memory each session was given, so you can tell whether it reached the agent.

## Next

1. **"It remembered a day later", without luck.** Today a session starts with pinned memory only, and memory saved for one repository is saved unpinned, so it doesn't load by itself. The plan: tell each session which repository namespace it is in, name repository namespaces the same way on write as on read, treat a standing rule for a repository like a department's (it waits for your approval, then loads), and end setup with one guided round: teach it something, approve it, open a new session, see it.
2. **A first run that can't fail in the first five minutes.** Check for a terminal before anything is deployed, say "run this in your own terminal, not through an agent" above the command, and end setup by listing what it found.
3. **Your agents and briefs from a phone.** Today the back-office pages fit a narrow screen, but replying to a brief means reacting to it; a typed answer to the evening check-in only reaches Employee 0 from a session on your computer, and starting a job, steering a department or following a run needs a terminal or the desktop app. The plan: make the morning and night briefs and the approval page phone-first (big tap targets, one column, quick to load), let you type or dictate an answer under any brief item that goes straight into a live conversation about that brief, and add a phone view for what is running, what waits on you and a way to start or steer a job, all through the same page session so nothing new can decide for you.
4. **Integrations beyond Claude Code.** Today the kit finds the MCP servers and connectors your Claude Code sessions have (including when T3 Code drives Claude), plus X through T3 Code's Grok provider. Next: Codex (its config and session logs), OpenCode (its plugin sees each session's tools) and ChatGPT, so every harness's connections show up the same way ([docs/integrations.md](docs/integrations.md)).
5. **Fresher integrations.** Integrations are filled when the morning and night briefs run, so a folder shows what the last brief found. Next: refreshing more often, up to live updates, without a cron job of its own and without reading more than the owner wants read.
6. **Creator integrations.** The apps you publish with show up as integrations, read-only, and the briefs surface what's new on them (new comments, subscribers, replies, how a post is doing) at brief time. For each platform the order is: its official MCP server, then a vetted open-source one, then our own read-only adapter (the same slot as X), then a paid service. What's known today:
   - **YouTube.** There is no official MCP connector. Open-source servers built on the YouTube Data API (each user brings their own API key) and transcript servers exist, as do paid hosted ones. Vet an open-source server first, then consider our own adapter.
   - **Substack.** The official MCP server only works for some publications, where the user is an admin. The fallback is a built-in, read-only adapter on the publication's public RSS feed. Community servers that sign in with a browser cookie are unofficial and a terms-of-service gray area, so they aren't the default.
   - **To look at next.** Other newsletter and blog platforms (Ghost, beehiiv, Medium), podcasts (RSS), short video and social (TikTok, Instagram) and memberships (Patreon).
7. **A home that isn't a codebase.** An optional plain folder for everyday threads, so life doesn't have to happen inside one repository.
8. **The gardener, scheduled by setup.** Captured turns only become jobs and memory when the gardener runs, and today you schedule it yourself (docs/gardener.md). Setup could offer to schedule it in the harness it finds (a cron or launchd entry with the `mirror pending` check in front, or a scheduled task in an agent app), so feedback is captured even when no session acted on it.
9. **Telling us how it went.** `mirror doctor` already finds what's wrong locally; next are a prefilled issue link when setup fails or finishes, and Discussions. Nothing is sent without you.

## Later

- **A path for people without a terminal.** First a "set it up for someone" guide; then, possibly, a deploy button with a first-visit page in the browser to create the owner key (a change to how the key is born, so it gets its own design review).
- **Self-installing Life Journey updates.** Today Life Journey rebuilds from your clone. A signed, notarized app that downloads its own updates needs a paid Apple developer membership, so it waits until people who don't have the clone want the app.
- **Opt-in health numbers**, counts only and off by default, once enough copies exist for the numbers to mean something.
- **More agent apps** for Life Journey's sessions, through the Agent Client Protocol.
- **Pages as an output, in every harness.** Reading lists, research and briefs land as well-designed pages you can read and tick off (Claude artifacts where the harness has them, and pages the back office serves for any other harness) instead of long replies you scroll back through in a session.
