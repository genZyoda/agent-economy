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
`queue` brief whose lines carry each integration's slug as `app`. The same
brief lists what needs you outside the back office, read with your own `gh`
sign-in: pull requests ready to merge (`app: "github"`, `need: "merge"`, what
merging unblocks as `blocks`), money and publishing questions (`need: "money"`
or `"publish"`), and pull requests merged in the last day (`tier: "done"`).
The back office holds no GitHub or money credentials, so this is how the
owner page knows about them without the desktop app. The desktop app shows
the newest queue brief from the last 36 hours, so a folder shows what the
last brief found.

The same privacy line as the rest of the app applies: lines are labels,
counts, times and links. Never who a message is from, its subject or its text.
Briefs are read-only in every integration: they never send, reply, post,
label, archive or delete.

## Icons

Each integration's folder shows its own logo, found on your machine by the
desktop app and kept as a data URI in its own folder
(`integration-icons.json`, owner-only). It looks in this order and stops at
the first one it finds:

1. **The server's own icon.** For an http MCP server in `~/.claude.json`, the
   app sends an MCP `initialize` without credentials and reads
   `serverInfo.icons` (MCP 2025-11-25). A server that wants signing in
   answers 401 and simply has no icon from here. Claude.ai connectors are
   proxied by claude.ai, so their `serverInfo` never reaches your machine.
2. **The public connector directory.** For a connector, the app fetches
   Anthropic's public directory page (`https://claude.com/connectors`) whole,
   at most once a day, and matches by name on your machine. No integration
   name is sent anywhere.
3. **The site's own icon.** The icons the server's website declares
   (`<link rel="icon">`, `apple-touch-icon`, `/favicon.ico`), on the server's
   domain and the one above it (unless that is a shared host such as
   `vercel.app`), or on the directory entry's site. X uses
   `x.com`'s.
4. **A built-in mark** the app ships for a few common apps, then **the
   integration's first letter**.

Everything fetched is https only, to a domain name (never an IP address,
`localhost` or a local name, and the same for every redirect), size-capped and checked by its bytes.
The sites asked can tell from your IP address that someone there uses that
integration, the same as opening its home page; nothing else is sent. An
SVG is kept only when it has nothing active or external in it (no scripts,
event handlers, foreign objects, entities or outside references). The
renderer only ever gets a data URI, so its Content-Security-Policy stays
`img-src 'self' data:`. A found icon is checked again after a week, a missing
one after a day. A connector that isn't in the public directory and has no
site of its own (a private or brand-new one) shows its letter.

## Removing one

Hover over an integration in the sidebar (or open Settings → Integrations)
and click **×** / **Remove**. It disappears from the sidebar, and your morning
and night briefs stop reading it: `list_integrations` leaves hidden ones out,
so a brief never sees them. It stays hidden when the kit reports it again,
and on every machine, because the hidden list lives in your back office.

Agents stop using it too. The kit on each machine (the same background check
that finds your integrations, which runs every few minutes while you use
Claude Code there, and on `mirror sync`) asks the back office
which apps you removed and switches them off in Claude Code. It asks after it
sends that machine's list, and otherwise at most once an hour, so a removal
reaches a machine within the hour; `mirror integrations` asks right away. It adds a deny
rule for each server behind the app, `mcp__<server>` in
`~/.claude/settings.json` `permissions.deny` (for a claude.ai connector,
`mcp__claude_ai_<Name>`). Claude Code then removes those tools from every
session, including sessions already running and bypass mode. **Restore**
takes the rule out again. The kit only touches rules it added (it keeps a
list in `~/.agent-economy/integrations-state.json`), leaves a settings file
it can't read alone, and takes its rules out on `mirror uninstall`. If that
state file is lost while an app is removed, its rule stays (the app stays
blocked); take the `mcp__…` line out of `permissions.deny` by hand to undo it. The
rendered rules every engine loads also say a removed app is off limits, which
covers harnesses that have no such switch.

Nothing is disconnected: sign-ins stay, so Restore brings it straight back.
To really disconnect it, use **Disconnect in Claude** next to the list, which
opens claude.ai's connector settings. Hidden integrations sit
in the **Hidden** dropdown at the bottom of the sidebar (and in Settings →
Integrations), each with **Restore**.

Hiding and restoring is one call (`POST /v1/mirror/integrations/{app}/hidden`)
from your approval-page session or any token with write access: the desktop
app's own (so Remove needs no sign-in) or an assistant's kit token. It decides
nothing and is always undone with **Restore**; anything hidden, by you or an
assistant, is listed under **Hidden**.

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
- **Creator platforms.** Apps you publish with (video, newsletters, podcasts)
  aren't covered unless you connect an MCP server for them yourself. Read-only
  support is planned, preferring each platform's official MCP server, then an
  open-source one, then a built-in adapter like X's (for example a public RSS
  feed). See [ROADMAP.md](../ROADMAP.md).
- **Icons for claude.ai connectors outside the public directory.** Their
  server's own icon is behind claude.ai's proxy, so they show a letter.
