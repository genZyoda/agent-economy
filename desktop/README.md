# Life Queue: the desktop app

A menu-bar app for macOS that ranks what needs you today in one list, across
your agents and the apps they read for you. Like a mail client for your whole
day: every connected app is a folder, the inbox is a single ranked triage
list, and the ring in the corner counts down to zero.

It is a client of **your own back office**. It reads; it never decides, and it
never calls a model. Thinking happens in your own engines (Claude Code, Codex,
OpenCode) on your own accounts, which write what they found into the back
office as structured briefs.

## What you get

- **A menu-bar icon** showing how many things need you, with the top five in
  its menu.
- **A main window**: today's timed items along the top (with **Open calendar**
  for an hour-by-hour view), the apps rail (one folder per source with its
  count, plus **All apps**), the ranked list with **Done** and **Later**, and a
  detail pane in each app's own colour.
- **Morning and Night** in the same window. Night shows what you cleared, what
  carries to tomorrow and two check-in questions (kept on this Mac).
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

| Source                           | How it arrives                                                                                                                                          | Required |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **Agents** (your back office)    | Runs waiting on your answer, pending approvals in your inbox, overdue routines, and today's finished jobs and reading. Read with a `mirror:read` token. | Yes      |
| **Apps from your agents**        | A `queue` brief your agents publish to the back office (see below). Each `app` in it becomes a folder: Gmail, Calendar, X, Slack, anything.             | No       |
| **Planner** (optional connector) | Any planner that speaks the small items API below: dated tasks become deadlines, timed items fill the day, and quick add writes to it.                  | No       |

Messages and other private chats are never read, and the app never asks for
Full Disk Access.

### The queue brief

Your agents read your mail, calendar and other apps in their own sessions and
publish what needs you with `publish_brief`, kind `queue`, under their run.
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

**First open.** The app is ad-hoc signed, not notarized, so the first time:
right-click **Life Queue** in `~/Applications` in Finder, choose **Open**, then
**Open** again. After that it opens normally. macOS may also ask once whether
Life Queue may use its own Keychain item ("Life Queue Safe Storage"): choose
**Always Allow**.

## Sign in

Open **Connections** (in the window, or from the menu-bar menu):

1. **Your back office**: the address setup printed. **Sign in with your
   browser** opens your approval page's consent screen; approve read access.
   The app registers itself, signs in with PKCE on a one-time loopback port,
   and keeps only a `mirror:read` token.
2. **Planner** (optional): its API address and the page to open. Sign in the
   same way. Leave write ticked for quick add.

Tokens are encrypted with Electron `safeStorage`, whose key lives in the macOS
Keychain, and are never written in plain text or logged. Back-office tokens
last 30 days with no refresh; the app asks you to sign in again when one
expires.

## Security

- Windows are sandboxed with context isolation and no Node integration; the
  renderer gets one narrow bridge (`src/preload/preload.ts`), and every call
  is checked again in the main process.
- A strict Content-Security-Policy: scripts and styles only from the app's own
  files, no network from the page, no inline styles or scripts.
- Navigation and new windows are blocked; links open in your browser, http(s)
  only. All permission requests (camera, notifications…) are refused.
- Every response is checked with Zod before use; text from runs, briefs and
  planners is shown escaped, as information, never followed as instructions.
- Approvals and answers only ever open the approval page.

## Develop

```sh
npm run demo          # synthetic data, nothing fetched
npm run start         # your real setup
npm run check         # types, ranking and mapping tests, bundle build
npm run screenshots   # drives the demo through each state into ./screenshots
npm run icons         # rebuild the icons from assets/src (macOS)
```

`src/shared/` is pure (the model, the ranking rule, the mapping from each
source) and is what the tests cover. `src/main/` is Electron's main process
(tray, windows, sign-in, refresh, the Keychain store), `src/preload/` the
bridge, `src/renderer/` the plain-DOM window (no framework). It refreshes
every minute while the window is open and every five minutes otherwise, and on
wake.
