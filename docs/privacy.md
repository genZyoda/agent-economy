# Privacy: what's yours, what leaves, and how to turn it off

Your data lives in your own Cloudflare account. Two small things leave a
copy, both on by default and both turned off by one setting: a daily set of
anonymous usage counts, and short scrubbed reports agents file when
agent-economy itself gets in their way. This page lists every field of both.

## What's public, what's yours

- **The code is public** (MIT). Anyone can read exactly what runs.
- **Your data stays in your Cloudflare account**: memories, proposals, runs
  and captured conversation live in your own D1 database, and none of it is
  sent to the authors or any third party. The one thing that leaves is a
  daily set of anonymous counts, described below, which one setting turns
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
first); this page is the full disclosure.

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
your copy ([Deploy on merge](updating.md#deploy-on-merge-optional)), also set the repository variable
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
