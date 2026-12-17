# Life Journey: the desktop app

A menu-bar app for macOS that ranks what needs you today in one list, across
your agents and the apps they read for you. Like a mail client for your whole
day: every connected app is a folder, the inbox is a single ranked triage
list, and the ring in the corner counts down to zero.

It is a client of **your own back office**. It reads with its own token, which can
also hide or restore an integration in one click but can never decide (it works
only on the back office's REST API, never MCP, so no assistant tool is in its
reach), and it
never calls a model. It changes four things, each only when you press: a pull
request you press **Merge** on and confirm, a proposal you press **Approve** or
**Deny** on, a run's question you answer with **Send answer**, and an integration
you **Remove** or **Restore** (one call with its own token); Approve, Deny and Send
answer go through the approval page's own sign-in (see below). Thinking happens in your own engines (Claude Code, Codex,
OpenCode) on your own accounts, which write what they found into the back
office as structured briefs.

## What you get

- **One live queue**: everything waiting on you, ranked. Anything new since
  you last looked carries a **New** badge, and a **Since you last looked**
  strip above the list counts the runs that finished, what merged and
  deployed, and the files and links they made. **Mark all seen**, or closing
  the window, moves "since you last looked" forward, but only to the last
  refresh where every connected source answered, so nothing is skipped
  because a fetch failed. Closed or superseded runs drop out on refresh.
- **A detail pane with everything needed to decide**: the full question with
  its options and links, what the agent did, every proposal in an approval
  batch, and for a pull request its checks, review, size and what merging
  deploys, plus the agent's thread, links and files. A run's question has
  its own **Your answer** box: **Send answer** sends it to the back office
  through the approval page's sign-in. **Full context** on any proposal or
  question loads everything the back office knows about it
  (`get_item_context`): what approving changes, the run it came from, its
  pull requests and its recent memory activity.
- **Ask about any item, in a side session of its own.** **Ask** on a
  proposal, a run's question or a pull request starts a new T3 Code thread
  ("Ask · …") about that one item, which loads its context first. Every press
  is its own thread, so any number run at once and none waits behind a busy
  session; their answers show on the item. A **Follow up** goes into the
  item's side session while it is idle and starts a new one when it is busy.
  You can tell it to approve or answer there too.
- **Your owner page, in a window.** **Owner page** (or **Open the owner
  page** in the menu-bar menu) opens your back office's own page, the same
  screen you use on the web, in a locked-down window that can't leave your
  back office. Signed out, your back office's own login shows there, and that
  sign-in also covers Approve, Deny and answers until the app quits. Links
  elsewhere open in your browser.
- **Approve and Deny on every proposal.** Approve and Deny decide that
  one proposal in place (a spinner, then "Approved ✓", "Rejected" or "Didn't
  save. Try again"). They go with **this Mac's pass**, which setup put in the
  app's `tokens.json` (0600): it can only Approve, Deny and answer runs, as you
  press them, and nothing else (no keys, machines or settings). It's listed
  under Connections on your approval page, where you can switch it off. With
  no pass (or once you switch it off), the next press opens your back office's
  own login page in a small window of its own: you type your owner key there,
  the back office sets its usual approval-page cookie, which stays in that
  window's in-memory session until the app quits, and the app then asks for a
  new pass through that session, so you sign in at most once. The app never
  sees your key and sends only the approval page's own request for the
  proposal you pressed. **Message** on a card sends your words to the agent
  behind it: into the thread of the run that filed it while that thread is
  idle, else a new side session about the proposal, or a new thread with
  Employee 0 (shown in Sessions); typed before Approve or Deny, the same words
  go with your decision as its note.
- **Your morning and night briefs**, in full, as a reading view: section by
  section, with the reading list (each item marked **More** or **Less**), the
  journal and plan questions answerable in place, and yesterday's briefs a tab
  away. When a new brief lands, a card slides out of the menu bar with real
  counts (questions, approvals, pull requests ready, read time). Pick the
  card, a receipt or one big number in Connections, or turn it off.
- **A menu-bar icon** showing how many things need you, with the top five in
  its menu. The menu stays short: Open Life Journey, quick add, the latest
  brief, Connections and Quit. Hold Option (⌥) while clicking the icon for the
  full menu (Calendar, Float on top, the companion, missed-brief and
  error-report switches, the connection lines, Show onboarding again, Launch at
  login, Refresh now and the version), or set `"advancedMenu": true` in the
  app's `settings.json` to always show it.
- **A main window**: today's timed items along the top (with **Open calendar**
  for an hour-by-hour view), the apps rail (one folder per source with its
  count, plus **All apps**), the ranked list with **Done** and **Later**, and a
  detail pane in each app's own colour. Drag the handle between the list and
  the pane to resize it (or use the arrow keys on it; double-click resets);
  drag the pane off the right edge to hide it and give the list the full
  width. Pick an item, click the **Details** tab on the edge, drag the tab
  back, or press `]` to bring it back. The width and whether it's hidden are
  kept on this Mac. In a narrow list, titles wrap to two lines and the row's
  buttons show only on the selected row.
- **Pin**: floats a narrow version of the window over everything else, on
  every desktop.
- **Quick add** from anywhere (⌃⌥Space by default) to your planner, if you
  connect one.
- **Launch at login**, as an option.

## The ranking rule

Highest first:

1. Someone is stopped on you (an agent run waiting on your answer, a person waiting on a reply)
2. A deadline within 48 hours
3. It blocks your own work
4. An agent decision (approvals in your inbox)
5. Fresh but fading
6. Housekeeping (overdue routines, old tasks, an untidy inbox)

Within a tier, whatever has waited longest comes first, then the quickest.
FYI lines, finished work and reading never count toward zero, so zero is
reachable. **Done** means seen, for today; it comes back tomorrow if it's
still open. **Later** hides it until tomorrow morning. The rule lives in
`src/shared/rank.ts`, with tests in `test/`.

## Sources

| Source                           | How it arrives                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Required |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **Agents** (your back office)    | Runs waiting on your answer, pending approvals in your inbox, overdue routines, and today's finished jobs and reading. Read with a `mirror:read` token.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Yes      |
| **Integrations**                 | Every MCP server and connector your harness is connected to, found by the kit as you work, plus X through T3 Code's Grok provider. Each becomes a folder by its name (Gmail, Notion, anything), marked Reconnect when it needs signing in again, with its own logo when one can be found. Hover and click × to remove one from the app, your briefs and your agents (the kit blocks its tools in Claude Code); it goes to the **Hidden** dropdown at the bottom of the sidebar (and in Settings), where **Restore** brings it back. Your morning and night briefs fill the folders with a `queue` brief (see below); see [docs/integrations.md](../docs/integrations.md). |
| **GitHub** (optional)            | Your open pull requests with check status, merges and deployments, read through the GitHub CLI (`gh`) you are signed in to on this Mac. The app never sees the GitHub token and sends only fixed GraphQL documents. **Merge** on a ready pull request asks once (naming it, the commit and the method; squash where allowed), re-reads it, and merges only at that commit with checks green. When an item asks about exactly one ready pull request, Merge sits right on its row and is the main button in its detail; a merged item leaves the list. The agent sees the merge; its question stays open until you answer it. Off in Connections, or absent without `gh`.  | No       |
| **Planner** (optional connector) | Any planner that speaks the small items API below: dated tasks become deadlines, timed items fill the day, and quick add writes to it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | No       |

Messages and other private chats are never read, and the app never asks for
Full Disk Access.

### The queue brief

Your morning and night briefs go through each integration (`list_integrations`)
in their own sessions, keep what you should see, and publish it with
`publish_brief`, kind `queue`, under their run. Each item's `app` is the
integration's slug, so it lands in that integration's folder.
Each item is one line, **labels, counts, times and links only, never message or
mail text**:

```json
{
  "kind": "queue",
  "title": "Morning queue",
  "body": "Triage of mail, calendar and X.",
  "items": [
    {
      "key": "m1",
      "title": "A client is waiting on a reply",
      "app": "gmail",
      "tier": "waiting",
      "url": "https://mail.example.com/…",
      "since": "2026-01-15T08:00:00Z"
    },
    { "key": "c1", "title": "Design review", "app": "calendar", "tier": "event", "time": "11:30", "minutes": 45 },
    { "key": "x1", "title": "3 replies worth answering", "app": "x", "tier": "fading", "count": 3 },
    { "key": "f1", "title": "Emails filed", "app": "gmail", "tier": "fyi", "count": 21 }
  ]
}
```

`tier` is one of `waiting`, `deadline`, `blocks`, `decision`, `fading`,
`housekeeping` (ranked as above), `fyi` (a count that never needs you) or
`event` (a timed block today, with `time` and optional `minutes`). `app` is a
short lowercase slug; the app knows names, colours and marks for common ones
and gives the rest a neutral look. The newest queue brief from the last 36
hours is the one shown.

### The items API (planner connector)

A planner connector is an OAuth 2.1 protected resource (RFC 9728 metadata,
dynamic client registration, PKCE with S256) with scopes `planner:read` and
`planner:write`:

- `GET {api}/items?from=YYYY-MM-DD&to=YYYY-MM-DD&status=open&limit=200` and
  `GET {api}/items?list=inbox&status=open` return
  `{ "items": [{ "id", "title", "kind": "task"|"event", "date", "originalDate", "time": "HH:MM"|"", "duration", "details", "url", "done", "weekly", "ongoing", "cancelled", "createdAt", "version" }], "nextCursor" }`.
- `POST {api}/items` with `{ "title", "kind": "task", "date" }` and an
  `Idempotency-Key` header adds one (quick add).
- `POST {api}/items/{id}/status` with `{ "done": true, "expectedVersion" }`
  completes one (Done on a planner task).

Without write access, quick adds wait on your Mac and Done is local only.

**Do it** on a planner task hands it to one of your agents. The app writes
the request from the task (its title, notes, link, id and version) and either
opens a new T3 Code thread with it filled in (`t3code://new?prompt=…`) or
copies it for any other agent, as you choose in Connections. You press send.
The agent does the task with its own tools; for research or reading it
writes you a summary and adds a "Read: …" task pointing to it. Then it
ticks the original off in your planner, so the line leaves the list on the
next refresh. If the task needs you (paying, signing, sending as you, a
choice), the agent leaves it open and says what's left. The app itself runs
nothing and calls no model.

### Sessions: talking to your agents from the app

With **T3 Code** as your agent app, set a T3 Code project folder (and the
provider and model new threads use) in Connections. Then "Do it", answers
and comments in a brief start or continue real T3 Code threads in that
project, through T3 Code's `t3` command line. **Sessions** (top right, or
the bar along the bottom of the window) brings up a drawer with them as chips,
waiting on you first, then stopped, working and done. Open one to read the
replies and answer in place; **Open in T3 Code** takes you to the same thread
there; Esc puts the drawer away.

**Images.** Drag an image onto the reply box, or paste one (⌘V), and it waits
under your words as a small preview; × takes it back off. This works in the
Sessions drawer, the floating companion and a brief's answer boxes. PNG,
JPEG, GIF and WebP only (checked by the file's bytes, not its name), up to
10 MB each and six per message. T3 Code's `t3` command line takes text only,
so the app saves each image in a folder of its own beside its data folder
(`~/Library/Application Support/Life Journey Attachments`, 0600 files,
cleared after two weeks; not inside the data folder, which the kit asks
agents' file tools to refuse because it holds the app's sign-ins) and the message ends with an "Attached
images" block listing their paths; the agent, on this Mac, opens them
itself. The chat shows that block as image chips, not paths. If `t3` gains
an attachment flag, the same ids can go as real attachments instead.

Answering or commenting in a brief opens nothing: a toast says it was sent,
and the conversation waits behind the bar along the bottom until you open it.
Briefs show one conversation in Sessions, the brief you answered last.
Answering the same brief again continues its thread; answering another brief
starts (or joins) that brief's own thread and replaces the one shown. A
replaced conversation is kept out of sight, so going back to that brief
continues its thread rather than starting a second one; it stays in T3 Code,
and nothing is deleted. "Do it" sessions are kept as they are.

When a session replies while you're in another app, the **floating companion**
comes up in the corner of your screen, on top of everything: the reply, with
**Reply** to open it into the conversation there and **Open in Life Journey** to
go to the drawer. Drag it anywhere; Esc or × puts it away. Each reply brings it
up once. Turn it off in Connections or the full menu-bar menu (Option-click the icon). The app sends only what you typed (or the request it wrote
from your task) and never answers or approves anything for you. Without
`t3` or a project, it opens T3 Code with the request filled in instead.

### Back and forward

The arrows at the top left, next to the window's own buttons, step back and
forward through where you've been, like a browser: the apps in the rail, the
item open in the detail pane, a brief, the calendar, Connections and
Sessions. ⌘[ and ⌘] do the same from anywhere in the window (what you've
typed is kept), and so do a mouse's back and forward buttons. Going
somewhere new after going back drops the places ahead.

### Briefs and replies

Your morning and night routines publish their brief with `publish_brief`,
kind `note`, titled `Morning brief · <date>` or `Night brief · <date>`, under
their run (job `morning-brief` or `night-brief`). The body is the Markdown
they also post to their thread, one `## ` heading per section; a numbered
`Reading` section and published items `r1`…`r5` become the reading list, and
numbered questions under a journal or check-in heading become reply boxes. After the questions (or in a Journal or Check-in section of
its own, when the brief has none) there's a free-writing box for whatever is on
your mind; what you type there is kept on this Mac until you send it.
Briefs from the last 60 hours are shown, newest first.

With **T3 Code** as your agent app (Connections), an answer goes straight
into a conversation with Employee 0 about that brief, so you can talk it
through while you catch up. It opens in the brief's own thread with your
answer filled in. If the brief has no thread yet, it starts a new one that
links itself to the brief's run, so your next answers land there too. You
press send. Nothing is saved for the next brief, so each answer is handled
once. The one exception: if the answer can't be sent (T3 Code isn't running,
or every thread it could go to is gone), it is saved as a reply file instead,
under the same rules as below, and the app says "Saved; the next brief will
pick it up". What you typed is never lost.

To comment on any passage, highlight it and press **Comment**. Comments
collect in a tray at the bottom of the brief and go together, each passage
quoted above what you said.

Otherwise the app can't write to the back office or post to a thread, so
replies go to a **replies folder** you choose in Connections (inside your
home folder), the same folder your routines already read:

- a plan is appended to `<YYYY-MM-DD>-plan.md` (today for the morning brief,
  tomorrow for the night brief);
- a journal answer or a More/Less on a reading item is a new file in
  `from-app/`, named `<time>-<morning|night>-journal.md` or
  `…-reading-<n>.md`, never overwriting one that exists.

Files are 0600 and folders 0700, and nothing is written outside the chosen
folder. Your routines read `from-app/` on their next run, handle each file as
they would the same reply in the thread, then move it to `from-app/processed/`.

## Install

The easy way is setup: `npm run setup` (or `npm run setup -- --join` on
another machine) offers to build and install the app and points it at your
back office. `--desktop` builds it without asking; `--no-desktop` skips it.

By hand, from this folder:

```sh
npm ci
node node_modules/electron/install.js   # if npm skipped Electron's download
npm run install-app                     # builds, packages, ad-hoc signs, copies to ~/Applications
```

**After any change, reinstall.** The installed app is a packaged copy: pulling
or merging new code changes nothing on screen until it is rebuilt and
reinstalled. From the repository root, one command does it all:

```sh
npm run desktop:install
```

It builds, quits the running Life Journey, replaces
`~/Applications/Life Journey.app` and opens the new one. Your sign-ins, settings
and marks in `~/Library/Application Support/Life Journey` stay as they are. Add
`-- --no-open` to leave it closed afterwards.

**Updating to a release.** When the kit's daily check finds a newer
agent-economy release, a row at the top of the window (and a line in the
menu-bar menu) says so, with its release notes. **Update** asks in a dialog
and then runs `npm run update -- --yes` in the clone setup built the app from
(setup and `npm run update` write `clone` and `node` into the app's settings),
which updates everything and rebuilds this app; it quits and reopens on its
own, and says how it went. Its output goes to `update.log` in the app's
Application Support folder. The app never asks GitHub itself: it reads
`~/.agent-economy/updates.json`, and when that is a day old it starts the
kit's own check. `mirror updates off` hides the row and stops the check; the
`AGENT_ECONOMY_NO_UPDATE_CHECK` variable reaches the app only if it was
started with it.

**First open.** The app is ad-hoc signed, not notarized, so the first time:
right-click **Life Journey** in `~/Applications` in Finder, choose **Open**, then
**Open** again. After that it opens normally. It never asks for your Keychain
or login password, on first open or after an update.

**Coming from Life Alert.** The app used to be called Life Alert. Installing
Life Journey quits and removes `~/Applications/Life Alert.app`, and the first
time Life Journey opens it takes over `~/Library/Application Support/Life Alert`
as it is (sign-ins, settings, sessions, attachments), so you stay signed in. It
leaves the old folder alone if the old app is still running from it, and never
replaces anything already in the new one. If "Launch at login" was on, Life
Journey registers itself; an app can't unregister another, so if System
Settings > General > Login Items still lists Life Alert, remove it there.

**Coming from Life Queue.** Before that it was called Life Queue. The first
time Life Journey opens it copies your addresses, done and later marks, check-in
answers and quick-add outbox from `~/Library/Application Support/Life Queue`,
and installing it removes `~/Applications/Life Queue.app`. Sign in once more:
the old sign-ins were locked in the Keychain. The old folder and its Keychain
item ("Life Queue Safe Storage") can then be deleted.

## Show me around: the onboarding tour

The first time the app opens, it offers **Show me around** or **I'll explore**. If you explore, a "▶ Show me around" button
waits in the top bar until you've seen it all. Every step can be skipped and is reachable again from that button:

1. **Which AI do your agents use?** Claude and ChatGPT, with whether each is signed in, read from their own
   commands (`claude auth status --json`, `codex login status`). **Sign in** runs that tool's own login; the app never
   sees a password or token. Your choice sets T3 Code's provider and model, and the folder you pick (setup's folder by
   default) becomes T3 Code's project. Without `t3` the step says so and links to T3 Code.
2. **Plug in your apps.** What your agents already reach shows as Found; Connect opens the harness's connector page,
   and Check again starts a one-word session so the kit sees what's new. X goes through Grok in T3 Code.
3. **A little about you.** Four optional questions. Each answer is a memory proposal in your inbox (about you, or a
   standing rule for what never happens without asking), decided like any other.
4. **Teach it one rule.** What you type goes to Employee 0 as a Sessions thread; it proposes the rule; you approve it
   with one press; then a brand-new session greets you and says the rule back, from memory.

Then **your first brief**: Employee 0 runs the morning brief now and proposes it daily, for you to approve.

**Show onboarding again** in the full menu-bar menu (Option-click the icon) replays it. `npm run demo:onboarding` runs it on synthetic data (Sam,
building Ledgerline), for recording.

## Sign in

Open **Connections** (in the window, or from the menu-bar menu):

1. **Your back office**: the address setup printed. **Sign in with your
   browser** opens your approval page's consent screen; approve read and write access.
   The app registers itself, signs in with PKCE on a one-time loopback port,
   and keeps a `mirror:read mirror:write` token (write is for removing and restoring
   integrations; deciding still goes through the approval page). A token from an
   older version is upgraded the first time you remove or restore one.
2. **Planner** (optional): its API address and the page to open. Sign in the
   same way. Leave write ticked for quick add.

Tokens are kept in `tokens.json` in the app's Application Support folder,
readable only by your account (0600 in a 0700 folder), the way the kit keeps
its back-office token for each engine, and are never logged or shown. They are
not in the Keychain: an app that isn't signed with an Apple developer identity
looks like a new app to the Keychain after every update, which meant a login
password prompt on every launch. Chromium's own Keychain use is switched off
too (`use-mock-keychain`). Back-office tokens
last 30 days with no refresh; the app asks you to sign in again when one
expires.

## Security

- Windows are sandboxed with context isolation and no Node integration; the
  renderer gets one narrow bridge (`src/preload/preload.ts`), and every call
  is checked again in the main process.
- A strict Content-Security-Policy: scripts and styles only from the app's own
  files, no network from the page, no inline styles or scripts.
- Navigation and new windows are blocked; links open in your browser
  (http(s)) or in T3 Code (`t3-thread://` run links, opened through T3 Code's own
  `t3code://threads/…` deep link, and the T3 Code prompt links the app writes
  itself for "Do it" and brief answers), nothing else. A link that doesn't
  open is copied to the clipboard, and the app says so. Files and
  folders a run mentions are listed only if they are inside your home folder
  and exist; each is only revealed in Finder,
  never opened, so nothing (an app bundle, a script) runs from here. Symlinks
  are followed before the home-folder check. All permission requests (camera, notifications…) are refused.
- Every response is checked with Zod before use; text from runs, briefs and
  planners is shown escaped, as information, never followed as instructions.
- Approvals and answers happen only when you press Approve, Deny or Send
  answer, with this Mac's pass (which can do nothing else) or the approval
  page's own session; the read token can't. The kit's install tells Claude
  Code and OpenCode not to read the app's data folder (Codex has no such
  setting); the folder is 0700 either way. Brief replies are
  only text files in the replies folder you chose (see above), including an
  answer saved because it couldn't be sent to T3 Code.
- The arrival card is its own window with the same sandbox, CSP and
  navigation rules; it only opens the brief or goes away.
- Update runs `npm run update -- --yes` only after you confirm in a dialog
  from the main process, from the clone and Node in the settings, checked
  again first (the clone inside your home folder, symlinks followed, holding
  `scripts/update.ts`), with fixed arguments and no shell. Never on a timer.

## Develop

```sh
npm run demo          # synthetic data, nothing fetched
npm run demo:onboarding   # the demo as a fresh install, starting on the onboarding tour
npm run start         # your real setup (the installed app's folder); owners only, agents use test:agent
npm run build && npx electron . --data-dir=/tmp/la   # a separate copy with its own folder
npm run check         # types, ranking and mapping tests, bundle build
npm run screenshots   # drives the demo through each state into ./screenshots
npm run icons         # rebuild the icons from assets/src (macOS)
```

Development flags, ignored or refused by the installed app: `--agent-test`
(see Agent test mode below), `--briefs-file=<json>`
reads briefs from a local file (an array of `{ title, body, createdAt, job?,
threadUrl?, items? }`) instead of the back office,
`--arrival=card|receipt|number` shows that arrival take at launch, and
`--t3-bin=<path>` runs another `t3` in place of T3 Code's.

### Agent test mode: how agents check the app

```sh
npm run test:agent                       # build, launch hidden, walk through, screenshots to a temp folder
npm run test:agent -- --out=/tmp/shots   # screenshots where you say (never inside the repository)
npm run test:agent -- --keep             # keep the temp folder: data, hand-off log
```

Agents get their own copy of Life Journey, the way they get their own browser
for a website. `test:agent` starts a throwaway back office (`wrangler dev`
with a temp D1, as `npm run test:system` does; it needs the repository's own
`npm ci`) seeded with synthetic runs, a brief and two proposals, and launches
the app with `--agent-test` through Playwright's Electron support. In that
mode (`src/shared/agent-test.ts`, applied in `src/main/main.ts`):

- windows load and draw (screenshots use `capturePage`) but never show or
  take focus; there is no Dock icon, menu-bar icon, quick-add shortcut or
  launch at login;
- the profile (`--data-dir`) and HOME are throwaway folders; `gh` and T3
  Code's real `t3` are never used, only the `--t3-bin` it is given (the
  synthetic `test/e2e/fake-t3.ts`);
- every request from main or any window is held to this machine;
- links, T3 Code links, the sign-in browser, Show in Finder, the clipboard
  and dialogs go to `handoffs.jsonl` in the data folder (`src/main/handoff.ts`),
  not the OS. The walkthrough plays the browser for sign-in against the local
  back office's own `/login` and consent page;
- it refuses to start (exit 3) unless the data folder and HOME are inside the
  system temp folder, the back office, if any, is on this machine, `--demo`
  isn't given and `--t3-bin` is the synthetic one (in `test/e2e` or the temp
  folder). "On this machine" means any localhost service, so point it only at
  the throwaway back office `test:agent` starts, never a local copy of your
  real one. Redirects are followed one hop at a time and each hop is checked.

The walkthrough checks the guards, that nothing is on screen, sign-in, the
queue, a thread link, a web link and Show in Finder (each landing in the log),
a brief answered into a session with the agent's reply, Approve and Deny
through the back office's own `/login` session when the build has them, that
nothing tried to leave the machine and that the window logged no errors.
Exit 0 means every check passed, 1 a failed check, 2 NOT RUN (no Electron or
wrangler). Only the owner checks a real install: the menu bar, launch at
login and the keychain.

`npm run check:chat` (in agent test mode too) drives the real app's Sessions chat end to end against a
synthetic `t3` (`test/e2e/fake-t3.ts`: replies stream in, sends show up late,
calls finish out of order) and synthetic briefs, the way a person uses it:
an answer in a brief (nothing may open by itself; the bottom bar opens it),
sends while a reply streams, ⌘↩ twice, a long message, a second comment on
the same brief, a new brief arriving and answered, and another brief answered
with Sessions open (the drawer moves to it; still one session, on screen and
in `sessions.json`), quitting and reopening, and the floating
companion. It samples what the chat shows every 100 ms and fails on a message
that vanishes, shows twice or never shows, another session's messages under
the open one, raw Markdown, or a draft lost on switching. It also watches the
page itself: a message already on screen that is re-drawn instead of updated
in place (the chat blinks), or one that moves while new words arrive below it,
fails the check. The chat is updated through `src/renderer/morph.ts`, which
changes only what differs, so keep new chat drawing on it rather than setting
`innerHTML` on what is already shown. Screenshots go to
`--out=<folder>`. It needs Electron's binary, so it isn't part of CI.

`src/shared/` is pure (the model, the ranking rule, the mapping from each
source) and is what the tests cover. `src/main/` is Electron's main process
(tray, windows, sign-in, refresh, the local store, GitHub through `gh`), `src/preload/` the
bridge, `src/renderer/` the plain-DOM window (no framework). It doesn't poll:
main holds one socket to the back office's change feed (`GET /v1/changes`,
`src/main/changes.ts`), and after a write it reloads only the reads whose topic
moved (`src/shared/changes.ts`). After a sleep or a dropped network it
reconnects and catches up on what moved meanwhile. The planner and GitHub, which
can't push, are read at launch, on focus (at most every two minutes), on wake and
when a run changes; so are the routines that came due, which time alone moves,
and those are also read every half hour. Everything reloads at launch and at
local midnight. What comes due locally (a put-away brief coming back, a missed
brief's retry) is checked every minute against the last answers, with no
request. A back office too old for the feed is read the old way, every minute
while the window is open and every five minutes otherwise, until the app next
starts or signs in after it's updated. Sessions don't poll T3 Code either: each
message is sent with `t3 thread send --wait` (a new thread with `t3 thread start
--wait`), held in main until the turn ends, and the Sessions drawer and the
companion reload when it does (and when a send is taken, or the drawer opens).
A reply shows when its turn ends, not word by word. The companion comes up for a
reply in a session the app sent into; one that ends while you're in the app or
the open companion comes up once you leave it. A turn continued in T3 Code
itself, or still running when the app started, shows when the window next comes
to the front.
