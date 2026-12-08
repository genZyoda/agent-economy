# Integrations

Integrations are the apps your harness is already connected to: MCP servers
you added, claude.ai connectors (Gmail, Calendar, Notion, GitHub…), and a few
sources that aren't MCP. Life Journey shows each one in its sidebar by name,
and your morning and night briefs fill each one's folder with what you should
see. There is nothing to set up in agent-economy: connect an app in your
harness and it shows up.

## How connections are found

The kit's hooks run in every Claude Code session (including the Claude
sessions T3 Code drives). At most every three minutes, a hook starts a small
background check (`mirror integrations --quiet`) that:

1. reads the newest Claude Code session transcripts on this machine
   (`~/.claude/projects/…`, the last three days, only the part it hasn't read
   yet). Claude Code records there which MCP tools each session has, which
   servers need signing in again and which failed to start. A server's tools
   appearing makes it connected; a sign-in prompt makes it "needs sign-in";
   a failure makes it "not working". The newest session's view wins.
2. falls back to the servers listed in `~/.claude.json` when no recent session
   says anything.
3. asks each adapter for sources that aren't MCP (below).
4. sends the list to your back office only when it changed (and every six
   hours otherwise), with `POST /v1/mirror/integrations`.

What leaves the machine is each integration's **name, slug, kind and status**
and when a session last used it, plus the machine's host name. Never a URL,
token, account, tool name, or anything a tool returned. The kit's own `mirror`
server and T3 Code's own tools aren't integrations and are left out.

`mirror integrations --dry-run` prints what would be sent, without sending
it. `AGENT_ECONOMY_NO_AUTOSYNC=1` turns the background check off.

The back office keeps one list per machine and harness, merges them (one
working connection anywhere is enough) and drops a machine's list after 30
days without a report. Agents read it with the `list_integrations` MCP tool;
the desktop app reads `GET /v1/mirror/integrations`.

## Adapters for sources that aren't MCP

| Integration | Where                              | Connected when                                                                                                              |
| ----------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **X**       | T3 Code, through its Grok provider | T3 Code's settings have an enabled Grok provider whose binary exists. Read-only: briefs ask Grok what's new and never post. |

In other harnesses an adapter simply reports nothing; it is never an error.

## Picked up at brief time, not live

Integrations aren't polled. When the morning brief and the night brief run
(`kit/routines/morning-brief.md`, `kit/routines/evening-checkin.md`), the
session calls `list_integrations`, reads what's new in each one it can reach,
uses its own judgement to keep only what you should see, and publishes one
`queue` brief whose lines carry each integration's slug as `app`. The desktop
app shows the newest queue brief from the last 36 hours, so a folder shows
what the last brief found.

The same privacy line as the rest of the app applies: lines are labels,
counts, times and links. Never who a message is from, its subject or its text.
Briefs are read-only in every integration: they never send, reply, post,
label, archive or delete.

## Adding GitHub (or any app)

Add it to your harness as a connector, the same as any other. For GitHub in
claude.ai: Settings → Connectors → **Add custom connector**, with GitHub's
remote MCP server `https://api.githubcopilot.com/mcp/`, then sign in to
GitHub. The next Claude Code session picks it up and it appears in the sidebar
within a few minutes.

## Not supported yet

- **Codex, OpenCode and ChatGPT.** Only Claude Code's connections are found
  today. Their connections don't show up yet (see [ROADMAP.md](../ROADMAP.md)).
- **Live updates.** Folders change only when a brief runs.
- **Other adapters.** X through T3 Code's Grok provider is the only source
  that isn't MCP.
