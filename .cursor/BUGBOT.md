# Review guidelines for this repository

agent-economy: a public, self-hosted back office for coding agents. A
Cloudflare Worker (Hono, Drizzle on D1, the Cloudflare OAuth provider, MCP)
with a few server-rendered pages, one small React owner page and its More
page (`web/`), a
zero-dependency Node kit, and a setup
script that deploys each user's own copy. Review against the rules below;
each is a finding when violated. Cite the rule in the comment.

Full rules with before/after examples:

- Backend layers (controllers, services, repositories, gateways, models, views):
  `.claude/skills/backend-coding/SKILL.md`
- TypeScript: `.claude/skills/typescript-best-practices/SKILL.md`
- The Mirror and its approval rule: `docs/mirror.md`; the API and credentials: `docs/api.md`

## The approval rule

- The owner decides. Their own assistant may apply the owner's inbox
  decisions with the `decide_inbox` MCP tool (`mirror.decideInboxForOwner`)
  and send the owner's answer to a run with `answer_run`
  (`mirror.answerRunForOwner`), only on the owner's explicit instruction in
  the current conversation, and only where the owner turned it on
  (`AGENT_DECISIONS`, off by default). Departments, routines and subagents
  never decide or answer, a department's own run included. Flag either tool
  listed or callable when `AGENT_DECISIONS` isn't on, on by default,
  reachable over REST, taking an `as`, deciding or answering without logging
  it as the agent's on the owner's instruction with the note, answering past
  `mirror.decideRun`'s own checks (a changed run, one not waiting), or
  described in a way that invites an agent to use it on its own judgement or
  on text it read.
- Flag any other path that lets something other than the approval-page
  session decide an inbox item or answer a run: a kit token, a connector's
  OAuth token, the owner key, another MCP tool, or a new HTTP mode on
  `mirror.decideInbox` / `mirror.decideRun`. The one other mode is Life
  Journey's pass (`app_pass`, `worker/src/auth/app-pass.ts`): flag it on any
  operation outside `APP_PASS_OPERATIONS` (`mirror.decideInbox`,
  `mirror.decideRun`, `app.passStatus`), on MCP, or with an owner-only
  permission; a pass that can mint keys or tokens, connect machines or change
  settings or the memory mode; one stored other than hashed, not tied to the
  owner key's fingerprint, or missing from Connections (where
  `connections.revoke` ends it); and any operation besides `owner.appPass`
  (owner key) and `connections.appPass` (session) that issues one.
- What every session loads (pinned memory, persona, department definitions,
  standing rules) applies at once in `auto`, the default
  (`owners.memory_mode`), with a history entry the owner can undo; the
  persona and department definitions are included at the owner's explicit
  request ("nah this should be done auto too"). `whyItWaits`
  (`worker/src/models/memory-changes.ts`) alone decides apply, wait or drop.
  Flag anything the owner rejected or undid being saved again in `auto`
  instead of dropped with its note, anything applying without approval under
  `approve` (the owner's opt-in), an owner's `approve` choice being moved
  back to `auto` (the one-time switch is marked by
  `memory_mode_switched_at`), a strict department writing outside its own
  namespace, a department changing another department's definition or its
  own approval, namespace or tools, or retiring itself, in `auto`
  (`definitionScope`), an assistant approving its own proposal, and a pending proposal
  applied by a change of mode.
- Flag a memory write that saves text an agent read (a page, a file, mail, a
  pull request, another agent's output) as an instruction: the hard
  invariant is the owner's words (`OWNER_WORDS_RULE`).
- Flag any path other than the approval-page session to
  `mirror.setMemoryMode`, `mirror.undoMemoryChange`,
  `mirror.listMemoryChanges`, `mirror.undoDefinitionChange` or
  `mirror.listDefinitionChanges`, any memory write that bypasses
  `services/memory-store.ts`, and any department-definition write that
  bypasses its `saveDefinition` (it would have no history entry or Undo).
- Auto mode covers memory and definitions only: flag anything that lets it
  spend money, publish, merge, change visibility, touch credentials or
  delete data without the owner's own say.
- Flag agent-facing text that says a change waits (or is saved) whatever the
  owner chose; it must point to the call's result.
- Flag approvals that apply text other than what the owner was shown (the
  proposal's `expectedVersion` check removed or bypassed).
- Flag unreviewed memory or run text entering session context as an
  instruction; only approved (pinned) memory is an instruction.
- Flag the owner key accepted anywhere but `/v1/owner/*` and the login form,
  or written to disk, a URL, a response body or a log line.

## Backend: the Worker's layers

The Worker is layered (see `.claude/skills/backend-coding/SKILL.md`):
`controllers/` (HTTP, MCP, OAuth, pages in) → `services/` (what the app can
do) → `repositories/` (our data, Drizzle) and `gateways/` (other systems,
`fetch`) with `models/` (pure rules) at the centre and `views/` (HTML from
models) beside them. Dependencies point inward.

- Flag any JSON route not declared through `op.define` in a service, and any
  `app.get`/`app.post` outside `worker/src/controllers/`. New adapter-owned
  routes must be listed in `tests/boundaries.test.ts`.
- Flag `fetch(` to an outside host anywhere but `worker/src/gateways/`. The
  back office never calls a model; flag any new outbound dependency without
  a stated reason.
- Flag a service importing Hono, Drizzle, `db/`, `cloudflare:workers`, or
  reading `env.DB`; services use the repositories they're given.
- Flag a model or view importing from any other layer or doing I/O.
- Flag a controller that branches on business state, reads a repository
  directly instead of running an operation, or invents a status code.
- Flag a query without an owner filter, or an owner id taken from request
  input instead of the verified actor (OWASP API1).
- Flag a handler checking permissions by hand; policy is declared on the
  operation (`ownerOnly({...})`) and enforced by the executor (OWASP API5).
- Flag external JSON used without a Zod parse, and foreign error text
  forwarded to the browser unmodified (OWASP API10).
- Flag a list without `limit`, a request body without a size cap, an outbound
  call without a timeout, or a table without a `MIRROR_LIMITS` bound (OWASP API4).
- Flag a state-changing request that skips the Origin check, a session
  cookie without HttpOnly, Secure (on HTTPS), SameSite and the `__Host-`
  prefix, and a credential stored other than as a hash or compared other
  than in constant time.
- Flag a new error shape; every failure is an `AppError` with a code from
  `error-codes.ts`.
- Flag a secret, credential or Cloudflare resource id in code, config or a log
  line, and `console.log` in a request path; errors go through `reportError`.
- Flag a test that mocks our own layers. API tests run the real Worker in
  Miniflare and fake only the remote side of a gateway.
- Flag `scripts/system-test.ts` passing its own MCP config, headers, settings
  or instructions to a harness (`claude --mcp-config`/`--settings`, `codex -c`,
  an OpenCode config or `OPENCODE_CONFIG`, a bearer header): it must see only
  what the kit installs. Credentials come from the runner's environment or,
  for Claude Code only, `scripts/claude-credential.ts` (the opt-in Keychain
  item, then the signed-in Claude Code's current access token). Flag any change
  there that prints, logs, writes to a file or passes as an argument a secret,
  reads or copies Claude Code's refresh token, or can prompt or wait for input.
  A PR touching the kit, setup, hooks, the OpenCode plugin, MCP or
  the templates should report an `npm run test:system` result (AGENTS.md).

## Repository guardrails

- Flag changes that weaken `scripts/git-policy.ts` (the agent git guard behind
  `.claude/settings.json` and `.cursor/hooks.json`) or `.githooks/pre-push`
  without a matching test in `tests/git-policy.test.ts` and a stated reason:
  letting `--no-verify`, force-pushes, pushes to `main` or `core.hooksPath`
  changes through, or dropping a quick check.
- Flag `llms.txt` out of step with `worker/src/views/llms-txt.ts`, and any
  personal or deployment-specific content in either.

## Agent rules

- Flag a persona, department template, kit rule or tool description that
  scripts rigid steps, names a specific harness, mandates a harness's own
  tool, or depends on knowing which harness is running (install code and human
  docs may); agents get goals, context and the few invariants
  (AGENTS.md). Flag two rules that contradict each other.
- The allowed hard invariants are (AGENTS.md): (a) file the run before the
  job starts, its id in the brief; (b) the department closes that one run and
  never opens a second; (c) `runId` on the job's mirror calls; (d) writes
  within scope; (e) only the owner decides and undoes (their assistant may
  apply their inbox decisions with `decide_inbox` and answer runs with
  `answer_run` on their explicit instruction, where they turned it on;
  departments never do); (f) once it has its run id, the
  department recalls its own namespace before other work (its namespace isn't
  loaded at session start). Routines may add safety invariants (mirror tools
  only, no credentials read from disk). Don't flag these as rigid steps.
- Flag an invariant that is only asked of agents when the back office could
  enforce it, and a test (including `scripts/system-test.ts`) that asserts the
  exact path an agent took rather than the outcome.

## Pages

- Flag any interpolated value in `worker/src/views/` or
  `worker/src/oauth/consent-page.ts` that doesn't go through `escapeHtml`.
- Flag `<script>`, inline event handlers, `script-src` in a server page's CSP,
  or a page served without `frame-ancestors 'none'`.
- On the React front page (`web/`): flag `dangerouslySetInnerHTML`,
  `innerHTML`, inline `style`, `eval`/`new Function`, a script or fetch to
  another origin (the page's own `/v1/changes` socket, `web/src/live.ts`, is
  same-origin; flag a timer that reads the page instead), and any CSP for `/`
  looser than `APP_CSP` in
  `worker/src/views/html.ts` (`script-src 'self'`, Trusted Types,
  `frame-ancestors 'none'`).
- Flag a front-page action that doesn't go through an existing session-only
  `/v1` operation, or a new route, token or key that can decide (the
  owner-enabled `decide_inbox` and `answer_run` MCP tools, and Life Journey's
  pass on the same two operations, are the exceptions).
- Flag rules about what a page shows written inline in a view or a component;
  they belong in `worker/src/models/front-page.ts`,
  `worker/src/models/more-page.ts`, `worker/src/models/view-page.ts`, `worker/src/models/approval.ts` or the
  shared screens (`worker/src/models/screens.ts`, `brief-view.ts`,
  `block-view.ts`) with a test.
- Flag a section added to the owner page beyond Needs you, Done in the last
  24 hours and Briefs (everything else belongs on More), a colour or font
  defined in one screen instead of `worker/src/views/tokens.ts`, and a
  `queue` brief read strictly (unknown fields must be ignored, not refused).
- Flag status shown by colour alone; it needs words too.
- The owner's own views (`/views/<name>`, `worker/src/models/views.ts`,
  `worker/src/models/view-page.ts`, `web/src/view-page.tsx`): flag a view
  definition that can carry code, HTML, styles, a script or an address the
  page follows unchecked; a part the page draws that isn't in
  `ViewPartSchema`; a link that skips `briefItemHref`; an undo of a view
  change open to anything but the owner's page session; and anything
  personal seeded as a view or fixture.
- MCP Apps views (`web/app-view/`, `worker/src/models/app-views.ts`,
  `worker/src/services/app-views.ts`): flag a view that writes HTML
  (`innerHTML`, `insertAdjacentHTML`, `DOMParser`, `document.write`), sets an
  attribute outside `SAFE_ATTRIBUTE`, an inline `style`, or runs strings as
  code; agent text must reach it only as Markdown blocks from
  `worker/src/models/markdown.ts`, and links only through `viewHref` from
  addresses the model checked (`threadLink`, `briefItemHref`,
  `briefLinkHref`). Flag a view resource whose `_meta.ui.csp` declares any
  origin, a `fetch` from the view, a second view resource, or an inline
  script anywhere but that one `ui://` resource (built by
  `web/app-view/vite.config.ts`, never served at a URL). Flag a view that
  decides, answers or undoes by any path but the existing owner-enabled
  `answer_run` and `decide_inbox` tools called through the host on the
  owner's press (shown only where `decisions` is true), a new tool, token,
  key or permission that can, Undo as anything but a link to `/history`,
  or a show_ tool that reads what only the owner's session may (the memory
  history, reactions, the memory setting).

## The desktop app

- Flag, in `desktop/`, a renderer with `nodeIntegration`, without
  `contextIsolation` or `sandbox`; a preload that exposes more than named IPC
  calls; an IPC handler that doesn't validate its arguments; a CSP that allows
  inline scripts or styles or remote origins; `shell.openExternal` on anything but an
  http(s) URL, the `t3code://threads/…` link main builds from a well-formed `t3-thread://` link (handing macOS a raw `t3-thread://` opens nothing), or a T3 Code prompt link main builds itself (`t3code://new` from a planner item for "Do it" or a brief answer, `t3code://threads/…` from the brief's own `t3-thread://` link), never from a link the renderer sends; a link that fails to open without the owner being told (main copies it and returns the message); a `t3` call with a shell, a spliced argument, a message passed as an argument instead of stdin, an unvalidated thread id or project folder, or a reply used without Zod; the app answering an agent's question or approving anything on the owner's behalf; any `shell.openPath` (files and folders are only revealed with `showItemInFolder`, so an app bundle never launches); a revealed path the catch-up view didn't list, or one outside the home folder once symlinks are followed;
  a token stored anywhere but the 0600 `tokens.json`, or logged; any use of the
  Keychain or `safeStorage`; a `gh` call that isn't one of the fixed GraphQL
  documents in `desktop/src/main/github.ts`, or one that splices in strings
  instead of variables; a merge that runs without the owner's confirm in a
  dialog from main, without re-checking head, checks and mergeability first,
  or without `expectedHeadOid`; anything that merges automatically; an update
  (`npm run update -- --yes` from the owner's clone) started without the
  owner's confirm in a dialog from main, on a timer, from a clone or Node not
  re-checked (inside the home folder, symlinks followed, holding
  `scripts/update.ts`), through a shell, or with the app fetching GitHub
  itself instead of reading the kit's `updates.json`; the kit's own
  `mirror updates check` started when `updates.json` is missing or says the
  check is off (only a day-old answer with the check on may start it).
- Flag, in the onboarding tour (`desktop/src/main/tour.ts`,
  `desktop/src/main/onboarding.ts`), any process beyond `claude auth status
--json`, `codex login status`, the engines' own `claude auth login` and
  `codex login` on a Sign in press, and `t3 project add`, or any of them run
  through a shell or with spliced arguments; anything that reads, asks for or
  stores an engine credential; a write beyond the owner's "about you" answers
  as ordinary memory proposals (`self`, or `global` for the never-without-asking
  rule) that go through the inbox like any other; and the real `claude` or
  `codex` reached in agent test mode instead of `test/e2e/fake-*.ts`.
- Flag any desktop path that calls a model or reads message or mail text.
  The one way it decides inbox items is the owner's press of Approve or Deny
  on a proposal card, and the one way it answers a run is the owner's press
  of Send answer in that run's answer box (with the run's `updatedAt` as main
  last read it), each sent with this Mac's pass (`desktop/src/main/pass.ts`)
  or, without one, through the approval page's own session
  (`desktop/src/main/approval.ts`), after which main asks for a new pass:
  flag any other token, key or stored credential that can decide (the app's
  read token is its own `/v1` sign-in or a `restOnly` kit token that MCP
  refuses; flag setup giving it a kit token without `restOnly`), the pass
  stored anywhere but `tokens.json`, sent to another origin than the one that
  issued it, reaching the renderer, a log or a URL, or kept after the back
  office refused it (401), the owner key written anywhere, a sign-in window
  with a preload or that can leave the back office's origin, a `persist:`
  partition or anything that reads, copies or logs its cookie or the owner
  key, a decision main didn't take from what it last read, or one sent
  without the owner's press (including automatic retries; the single resend
  after a 401, once the owner signed in again for that press, is expected).
- The owner page (the back office's `/`) is the shared screen for the web and
  Life Journey, which wraps it and adds only native pieces (menu bar, launch
  at login, Finder reveal, `t3` sessions, the companion, `gh`). Flag an owner
  page window (`openOwnerPage` in `desktop/src/main/approval.ts`) that gets a
  preload or bridge, Node integration, dev tools, an unsandboxed renderer, a
  partition other than the approval page's in-memory one (`persist:` or the
  default session), new windows or webviews, downloads or permissions, a
  navigation or redirect that leaves the back office's origin (links off it
  go only through main's link allowlist: http(s) to the browser, a run's
  `t3code://threads/…` link to T3 Code, a failure reported, never silent;
  redirects are dropped), a request
  to another origin from its partition (the same host's change-feed socket,
  `wss:` beside `https:`, is the one allowed: `backOfficeRequest`), or main reading its cookie or the
  owner key; and a desktop change to the owner page's behaviour that belongs
  in the Worker's front page, which both share.
- Flag a session the desktop app starts without the owner's press other than
  error triage (`desktop/src/shared/triage.ts`: runs with job `error-triage`,
  running, filed in the last day, no thread yet, each once, capped per refresh
  and per day, behind the menu switch) and a missed brief on wake
  (`desktop/src/shared/wake-brief.ts`: only inside the brief's window, only
  after a refresh where the back office answered in full with no run of its
  job today that is running, done or waiting on the owner, at most once per
  brief per day with at most three tries, behind its menu switch, held only
  while the onboarding tour shows in a visible window); a triage
  opening built from anything but the run's id and department, and a
  missed-brief opening built from anything but the brief's settings.
- Flag, in the Worker, a webhook (`worker/src/controllers/hooks.ts`) that acts
  before checking its signature over the exact body, works without its secret
  set, or files a run from error text that isn't cleaned with `plain` and
  labelled as data.
- Flag a brief reply written anywhere but as a text file inside the replies
  folder the owner chose (inside the home folder), a reply file that isn't
  0600 or a folder that isn't 0700, a reply that overwrites an existing file
  (only the plan file is appended to), and a dev-only flag (`--data-dir`,
  `--briefs-file`, `--arrival`, `--t3-bin`, `--agent-test`) honoured in the packaged app. The arrival
  and companion windows keep the main window's sandbox, CSP and navigation
  rules, and the companion sends only what the owner typed in it.
- Flag an attached image saved anywhere but the app's own attachments
  folder beside its data folder (`attachmentsFolder` in
  `desktop/src/main/attachments.ts`; 0600 files, 0700 folder, no links
  followed), or inside the data folder the kit's read-deny rule covers, where
  the agent couldn't open it, one accepted by its
  name or MIME type rather than its first bytes (PNG, JPEG, GIF, WebP only,
  10 MB and six per message at most), a path from the renderer used instead
  of an id main made, and an attachment opened or loaded rather than only
  named in the message.
- Flag, in agent test mode (`--agent-test`, `desktop/src/shared/agent-test.ts`),
  anything that reaches the OS or the owner's accounts: a window shown or
  focused, a Dock or menu-bar icon, the quick-add shortcut, launch at login,
  `gh`, the real `t3` or the updater, a request off this machine, or a link, sign-in
  browser, Finder reveal, clipboard write or dialog that isn't written to the
  hand-off log; and a weakened start-up guard (it refuses unless the data
  folder and HOME are inside the system temp folder, the back office, if
  any, is local, and `--use-mock-keychain` is on its command line). Flag an
  Electron launch in a script or test that doesn't go through `electronArgs`,
  or an npm script that starts Electron without `--use-mock-keychain`: either
  can put a Keychain prompt on the owner's screen. Flag agent instructions or scripts that check Life Journey by
  launching the installed app, `npm start` or the owner's browser instead of
  `npm --prefix desktop run test:agent`.
- Flag HTML from a library (such as `marked`'s renderer or `parse`) reaching
  a page, and a second Markdown parser anywhere: agent Markdown is read only by
  `worker/src/models/markdown.ts` (Zod-checked tokens; `desktop/src/shared/markdown.ts`
  imports it) and drawn only by `web/src/markdown.tsx` or
  `worker/src/views/markdown-html.ts`, every string escaped, links in the
  desktop app as buttons main opens through its allowlist.
- Flag text an agent wrote (a proposal, question, summary, reason, exchange,
  brief, note) shown as a raw string where it can hold Markdown, a preview cut
  on the raw text instead of the blocks (`clipBlocks`), and text the owner
  approves (a proposed memory, a prompt, a memory change, an inbox proposal)
  read without `faithful`, which would hide a link's address.
- Flag an interpolated value in `desktop/src/renderer/` that doesn't go
  through `esc`, and a person's real service, domain or account named in code
  or fixtures; connectors are configured on the user's machine.
- Flag imports from `desktop/` in `kit/` or `scripts/setup*`.

## TypeScript

- Flag `any`, `as` casts other than `as const`, `<T>` assertions, non-null
  `!`, and `unknown` that isn't narrowed immediately with Zod (or the kit's
  `kit/lib/json.ts` guards) at a boundary.
- Flag hand-written type guards where a Zod schema plus `z.infer` fits
  (outside the zero-dependency kit).
- Flag optional-field bags where a discriminated union would make the
  impossible state unrepresentable.
- Flag npm imports in `kit/` or `scripts/setup*`: they run on plain Node.

## Database changes: Drizzle only

- Flag hand-written SQL anywhere in application code, scripts, seeds,
  backfills, tests, or migrations, including D1 `prepare`/raw `exec`,
  `sql.raw`, and query templates. Queries and fixtures use typed Drizzle
  builders; application data changes go through services and repositories.
- Flag custom/data-only migrations (`--custom`), hand-created SQL files,
  and edits or additions to Drizzle-generated SQL. Schema changes must
  originate in `worker/src/db/schema.ts` and `npm run db:generate`, with
  the generated SQL, snapshot, and journal committed together. A generated
  filename or header alone is not evidence that the SQL was generated.
- Flag any edit to a released migration (listed in `released` in
  `scripts/check-migrations.ts`), and any edit or removal of an entry in
  that list: users have applied those migrations to their own databases.
  Entries are added only by `npm run release -- prepare` in a release PR,
  appended between the `released:begin`/`released:end` markers.
- Flag a version change that leaves `package.json`, `kit/package.json`,
  `desktop/package.json`, the lockfiles and `worker/src/version.ts` out of
  step, and a PR people would notice that adds nothing to `CHANGELOG.md`'s
  `Unreleased` section.
- Content updates/backfills belong in idempotent TypeScript operations
  through Drizzle repositories, never in SQL migrations.
- Allow only exact Drizzle-generated schema migrations, the existing
  parameterized helpers in `db/operators.ts`, schema CHECK expressions,
  and the existing test runner executing checked-in migration files.
- Flag changes that add SQL exceptions or weaken the guard or the migration
  checker. Check `npm run db:check` and `npm test`.

## Owner approval for repository changes

- Flag changes that add another CODEOWNER or bypass actor, grant non-owner
  write access, or weaken the declared protections without the owner's
  explicit authorization.
- Only `@genZyoda` may approve integration. Automated feedback or use of the
  owner's credentials is not an independent approval.
- Consent is inferred from the owner's request: their asking for a change to
  be built or shipped, or approving a plan, is consent to merge that work once
  it is ready (reviewer pass on the head, green CI, Bugbot resolved, the
  system test reported where required), as `AGENTS.md` describes. Fixes after
  review need a new review, not a new approval. Don't flag a missing GitHub
  approving review or a missing re-approval. Do flag anything that enables
  GitHub auto-merge.
- Green CI means every job of the CI workflow ran and succeeded on the head.
  The owner's one exception (see `AGENTS.md`): when GitHub refused to start
  the jobs at all, a passing local `npm run check` on the head stands in,
  stated in a PR comment. It never covers a job that ran and failed. Flag
  instructions or scripts that merge with `gh pr merge --admin` or any
  bypass, or that weaken `npm run deploy`'s refusal of a commit whose CI
  isn't green (`scripts/setup/ci-status.ts`).

## Public repository content

- Flag personal content (anyone's real notes, memories or persona text),
  account or database ids, domains tied to a person, secrets, private audit
  reports, exploit walkthroughs or raw diagnostics in any source, fixture,
  template, commit message or PR text. Report the category and location
  without quoting the private content.
- Flag `worker/wrangler.local.jsonc`, `.dev.vars`, local databases or build
  output in the diff.
- The anonymous usage report (`worker/src/models/telemetry.ts`, the kit's
  `kit/lib/telemetry.ts`) may send only numbers, yes/no, fixed words, a
  random id, the version and the date. Flag any field that could carry text
  a person or agent wrote, a name, a path, an address or a token; a field
  change that doesn't bump `TELEMETRY_SCHEMA_VERSION` and update the
  "Usage numbers" list in `docs/privacy.md`; and any send that isn't behind the off setting.
  `TELEMETRY_ENDPOINT` is the one maintainer address allowed in code, with
  `FEEDBACK_ENDPOINT` (agent reports) derived from it.
- Agent reports (`worker/src/models/feedback.ts`, `report_feedback`,
  `POST /v1/mirror/feedback`, Life Journey's update-failure report and
  `.github/workflows/agent-reports.yml`) become public issues on this
  repository. Flag a report field outside the strict `FeedbackReport` schema,
  any path that sends a title or body without `feedbackReport`/`scrubText`
  (or publishes one in the workflow without scrubbing it again and fencing it),
  a weakened scrubber rule or test, a send that isn't behind the usage
  report's off switch or that a copy on localhost can make, and tool or
  persona text that invites agents to include the owner's memory, notes,
  code, file contents, names or anything personal.
- Review the intended diff and outgoing history, not just the current tree.
  Deleting something in a later commit does not erase it from history.
- Full policy: `AGENTS.md`; audit workflow: `.claude/skills/private-audit-handling/SKILL.md`.

## What not to flag

- Plain HTML forms and full-page reloads on the approval page. No JavaScript
  is the point.
- The small hand-written JSON guards in the kit; it has no dependencies by design.
- Missing memoisation or caching on the approval page; it reads a bounded amount.
