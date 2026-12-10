# Keep or cut

agent-economy ships with more than one person needs on day one. This page
lists each optional part: what it does, whether you need it, and how to
turn it off or remove it. The core is not optional: the Worker (memory, the
inbox, runs and the approval rule), the kit's hooks and `mirror` MCP entry,
and the approval page's inbox.

Two kinds of change:

- **Your data** (departments, routines, the persona) lives in your back
  office after the first setup. Change it there, on your approval page or
  by asking an agent to propose it. Editing files in the repository
  doesn't change a back office that has already been seeded.
- **The code** is changed in your clone. After a code cut, run
  `npm run check`, and redeploy with `npm run deploy` (Worker changes) or
  rerun `npm run setup` / `npm run setup -- --join` (kit changes). Removing
  code never removes data from your D1 database.

## Starter departments

Setup seeds eleven departments into an empty back office: five for work
(`kit/persona/agents/`) and six for the rest of your life
(`kit/persona/personal/`). Each is a memory namespace, a prompt and optional
routines; none has any access the others lack. Keep the ones that match what
you do; the rest cost nothing but a line in every session's roster.

| Department          | What it does                                                                            | Keep it if                                     |
| ------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `cto`               | Architecture, technical decisions, audits, the engineering plan and review standards.   | You write code with your agents (most people). |
| `engineer`          | Builds, fixes and ships code in any repository, end to end, through the PR.             | You write code with your agents.               |
| `product`           | What to build next, scope, user problems, the shape of features.                        | You decide what to build.                      |
| `gtm`               | Positioning, launches, channels, pricing, outreach and pipeline.                        | You ship or sell something to other people.    |
| `routine`           | Weekly review of memory, runs and captured work; routine `weekly-review`.               | You want a weekly pattern report with numbers. |
| `planner`           | Your day and week, todos and calendar; routine `week-plan` on request.                  | You want help planning your time.              |
| `inbox`             | Triages email and messages and drafts replies; never sends. Routine `triage`.           | Your agents can read your mail or messages.    |
| `money`             | Budget and spending, research only; never touches accounts. Routine `spending-review`.  | You want help seeing where your money goes.    |
| `health-and-habits` | Sleep, movement, food and habits, in your words. Not medical advice.                    | You are building habits.                       |
| `reflection`        | Journaling in your own words, read back with angles, not verdicts. Routine `read-back`. | You keep a journal.                            |
| `learning`          | What you are learning, a plan, sources worth your time, and practice.                   | You are learning something.                    |

Optional templates, never seeded (`kit/persona/optional/`): `writing` (long-form
in your voice; routine `weekly-draft`) and `x` (studies your posts and drafts
new ones; never posts; routine `weekly-posts`). Add one by asking Employee 0 to propose it; each
file names its routine (from `SEED_ROUTINES` in `kit/lib/persona.ts`) so the proposal carries it.

New departments: the persona and `save_agent` ask agents to propose one only
for a recurring stream of work that needs its own memory and routines, after
checking the roster for overlap, and the `routine` department's weekly review
flags departments that overlap, with evidence.

- **Retire one you have:** ask an agent to retire it (`remove_agent`); it
  waits in your inbox, and approving it removes the department. Its memories
  and runs are kept. Over REST it is `DELETE /v1/mirror/agents/{name}`,
  which applies directly only from your signed-in session.
- **Never seed it:** before your first `npm run setup`, delete its file in
  `kit/persona/agents/` or `kit/persona/personal/` (and its entry in `SEED_ROUTINES` in
  `kit/lib/persona.ts`, if it has routines). Tests that count the starter
  departments will need the same change.
- **Inline instead of spawned:** a department can run in Employee 0's own
  context rather than as a subagent (`mode: inline`); propose the change to
  its definition.

## Routines

| Routine                                                               | What it does                                                                                                         | Need it?                                                                                       |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Department routines (`weekly-posts`, `weekly-review`, `weekly-draft`) | Named jobs with a cadence; the approval page lists them as overdue when no run has counted lately.                   | Only if you run them. A routine you never run just shows as overdue.                           |
| Gardener (`kit/routines/gardener.md`)                                 | With the morning and evening briefs, turns captured conversation into memory and episodes, and tends what is stored. | Recommended: without it, what you say in one session reaches others only if an agent saves it. |
| Morning brief and evening check-in (`kit/routines/*.md`)              | A daily digest, and two pressure-test questions at night.                                                            | Optional.                                                                                      |

The back office never runs anything on a schedule: routines run when you
schedule them in your harness (for example as scheduled tasks; `docs/gardener.md`
shows how for each harness). To stop one,
unschedule it. To remove a department routine, propose the department's
routines without it; approved, it no longer shows as overdue.

## Harnesses

Setup installs into every harness it finds (Claude Code, Codex, OpenCode 1
and 2). The kit is the same for each; only the install step differs.

- **Install into fewer:** `npm run setup -- --engines claude` (any of
  `claude,codex,opencode`). To remove the kit from a machine:
  `node --experimental-strip-types --no-warnings ~/.agent-economy/kit/bin/mirror.ts uninstall`,
  which removes exactly what install added.
- **Remove Codex or OpenCode support from the code:** the install code for
  each lives in `kit/lib/install.ts`, with Codex's hook adapter in
  `kit/hooks/codex.ts` and OpenCode's plugin in
  `kit/templates/opencode-plugin.ts`; their tests are in `kit/test/`
  (`opencode.test.ts`, and the Codex cases in `install.test.ts` and
  `hook.test.ts`). Most people should keep them: they do nothing on a
  machine without that harness.

## The system test, per harness

`npm run test:system` connects a throwaway home through setup and runs one
real session in each harness it finds. It isn't in CI and costs nothing
unless you run it. You need it when you change the kit, setup, hooks, MCP
or the templates; otherwise skip it.

- Leave a harness out of a run with `--skip-claude`, `--skip-codex` or
  `--skip-opencode` (reported as skipped). A harness with no binary or no
  credentials is reported as NOT RUN, never as a pass.
- To cut a harness from the test entirely (after removing its support),
  delete its section in `scripts/system-test.ts`.

## Connectors (claude.ai, ChatGPT)

The OAuth server (`worker/src/oauth/`, `worker/src/controllers/oauth.ts`)
lets chat apps reach your memory over MCP. If you never add a connector it
does nothing, and every connection you do approve can be revoked from the
approval page. It isn't worth removing: the kit's MCP entry shares the same
`/mcp` endpoint.

## The desktop app

`desktop/` is a macOS menu-bar client that ranks what needs you across the
back office and the `queue` briefs your agents publish (see
[desktop/README.md](../desktop/README.md)). **Need it?** Only if you want the
queue on your desktop rather than on the approval page. **Turn it off:** answer
no when setup offers it, or pass `--no-desktop`; quit it and delete
`~/Applications/Life Journey.app` (and `~/Library/Application Support/Life Journey`)
to remove it. **Cut the code:** delete `desktop/`, its job in
`.github/workflows/ci.yml` (and from the `checks` gate), `check:desktop` in
`package.json`, `desktop/tsconfig.json` in `scripts/source-policy.ts`, and
`scripts/setup/desktop.ts` with its test and the step in `scripts/setup/run.ts`.
`queue` briefs still work without it; they show on the approval page.

## The approval page's sections

The page (the React app in `web/`, what it says in
`worker/src/models/front-page.ts` and `worker/src/models/approval.ts`) has one required part, the **inbox** and
**runs waiting on you**: that is where you approve, and nothing else can.
The rest is for reading:

| Section                 | What it shows                                                        | Need it?                                       |
| ----------------------- | -------------------------------------------------------------------- | ---------------------------------------------- |
| Briefs and reactions    | What runs produced for you to read, with reactions that feed memory. | If departments publish briefs.                 |
| Connections             | Each machine's kit token and each connector, with Revoke.            | Keep: it's how you cut off a lost machine.     |
| Health and overdue list | The week's numbers and routines that haven't run.                    | Optional.                                      |
| Memory changes          | What changed in memory, with Undo, and whether changes wait for you. | Keep if you let memory changes apply at once.  |
| Departments and pages   | Each department's definition, runs, memory activity and exchanges.   | Optional.                                      |
| Exchanges               | Questions departments asked each other, and the answers.             | If departments use `ask_department`.           |
| This week               | What your departments worked on in the last 7 days.                  | Optional.                                      |
| Memory log              | Every injection, recall, write, proposal and decision.               | Optional, but it's how you see memory working. |

To remove one from the code,
drop it from the view and the data the controller loads for it
(`worker/src/controllers/pages.ts`), and update
`tests/approval-model.test.ts` and `tests/integration/approval-page.test.ts`.
Never remove the inbox or the decision forms, and never add another way to
decide.

## Repository guardrails (for people changing the code)

- **Agent git hooks** (`.claude/settings.json`, `.cursor/hooks.json`,
  `scripts/git-guard.ts`): refuse an agent's `--no-verify`, force-push, push
  to `main` or `core.hooksPath` change, with the reason. Delete the two
  config files to turn them off; nothing else depends on them.
- **Pre-push checks** (`.githooks/pre-push`): opt in once per clone with
  `npm run hooks:install`; it runs `npm run check:quick` (source policy,
  formatting, types, lint) before each push. Turn it off with
  `git config --unset core.hooksPath` in your own terminal (the agent guard
  refuses it for agents, on purpose). CI runs everything either way.
- **`llms.txt`** (repository root, and `/llms.txt` on your Worker): a
  plain-text guide for agents. Generated from
  `worker/src/views/llms-txt.ts` (`npm run llms:txt`). To stop serving it,
  remove its route in `worker/src/controllers/pages.ts` and from the list in
  `tests/boundaries.test.ts`.
