# Contributing

Thanks for wanting to help. agent-economy is a small back office that
strangers clone and deploy to their own Cloudflare accounts, so the bar for a
change is: it still works for someone running `npm run setup` on a free
account, and for someone pulling it onto a deployment they already have.

The rules live in [AGENTS.md](AGENTS.md). They apply to people as much as to
agents, and if you work with a coding agent it reads them on its own. This page
is the short version, in the order you'll hit them.

## Before you start

- **Small fixes**: open a pull request.
- **Anything bigger** (a new operation, a schema change, a new install target):
  open an issue first and describe the problem, so we can agree on the shape
  before you write it.
- **Security problems**: never in a public issue. See [SECURITY.md](SECURITY.md).

## Set up a clone

```sh
git clone https://github.com/genZyoda/agent-economy.git && cd agent-economy
npm install
npm run hooks:install                          # once per clone: npm run check:quick before each push
cp worker/.dev.vars.example worker/.dev.vars   # then set OWNER_KEY_HASH (instructions inside)
npm run dev                                    # the Worker on http://127.0.0.1:8787 with a local D1
```

Node 22.13 or later. You don't need a Cloudflare account to develop: `npm run dev`
and the tests run everything locally.

## The rules that most often matter

- **TypeScript, strictly.** No `any`, no `as` casts (except `as const`), no
  non-null `!`; `unknown` only where outside data enters, narrowed right away.
  See `.claude/skills/typescript-best-practices/SKILL.md`.
- **The Worker's layers.** Requests enter through `controllers/`, capabilities
  are declared in `services/` with `op.define`, our data goes through
  `repositories/` (Drizzle), other systems through `gateways/`, pure rules
  live in `models/`. `tests/boundaries.test.ts` enforces the direction. See
  `.claude/skills/backend-coding/SKILL.md`.
- **Drizzle only.** No hand-written SQL: not in queries, seeds, backfills,
  fixtures or migrations. For a schema change, edit `worker/src/db/schema.ts`
  and run `npm run db:generate -- --name descriptive_name`, then commit the
  generated SQL, snapshot and journal together. A released migration is
  frozen forever: people have applied it to their own databases.
- **The back office never calls a model.** Intelligence runs in the engines
  people already pay for.
- **The owner decides.** Changing the memory mode, reading the memory
  history and undoing accept the approval-page session only. Inbox items are
  decided and runs answered there too, or by the owner's own assistant with
  the `decide_inbox` and `answer_run` MCP tools, only on the owner's explicit
  instruction in the current conversation and only where the owner turned it
  on (`AGENT_DECISIONS`, off by default). Departments, routines and subagents
  never decide or answer. Every memory change goes through `services/memory-store.ts`,
  so it lands with its history entry. Never add another token, key or path
  that can decide.
- **The kit and setup have no npm dependencies.** They run on Node with type
  stripping, so a fresh machine needs nothing but Node.
- **Agent rules are goals, not scripts.** The persona, department templates and
  tool descriptions don't name a harness or script rigid steps.
- **No frontend framework.** The pages are server-rendered HTML with no
  scripts. Keep it that way.
- **Public repository.** No personal content: no real notes, memories,
  persona text, account or database ids, domains or secrets. Examples and
  fixtures are synthetic.

## Checks

```sh
npm run format     # before committing; CI rejects unformatted code
npm run check      # everything CI runs
```

**The system test.** A change to the kit, setup, hooks, the OpenCode plugin,
MCP or the persona and department templates needs `npm run test:system` on a
Mac or Linux machine before it is merged. It deploys nothing: it runs the back
office locally with a throwaway database, connects a throwaway home through
setup, and runs one real session in each harness it finds. It isn't part of
CI. A harness it can't find, or a model step without credentials, is reported
as **NOT RUN** and the script exits 2: say so in your PR rather than calling it
a pass. [AGENTS.md](AGENTS.md) lists what each harness needs. OpenCode's steps
use OpenCode's free model and need no key.

Never add test-only MCP config, headers or settings to the system test: that
hides exactly the bugs it exists to catch.

## Pull requests

- One focused change per PR, on a descriptive branch. PRs are squash-merged.
- Fill in the [template](.github/PULL_REQUEST_TEMPLATE.md), including the
  system-test line.
- Fix any doc sentence your change makes false in the same PR.
- Never force-push a shared branch or skip the pre-push hook with
  `--no-verify`.

**Who merges.** Only the maintainer, [@genZyoda](https://github.com/genZyoda),
approves changes into this repository, through the code-owner review.
Automated reviews (Cursor Bugbot, the `pr-reviewer` agent, CI) help, but they
don't count as approval. A merge to `main` deploys nothing: every user deploys
their own copy when they next pull, so treat `main` as a release.

## Code of conduct

Everyone taking part agrees to the [Code of Conduct](CODE_OF_CONDUCT.md).
