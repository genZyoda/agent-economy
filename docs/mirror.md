# The Mirror

A shared memory and back office for your agents. Every coding-agent session
(Claude Code, Codex, OpenCode) starts as **Employee 0** with your pinned
memory loaded, delegates to **departments** (research, writing, or whatever
you define) that keep their own memory, and reports what it did into one
queue. Chat apps (claude.ai, ChatGPT) reach the same memory over MCP.

## Shape

```
engines (Claude Code / Codex / OpenCode) — your own accounts — the workforce
  kit installed at user level: persona + departments + hooks + MCP
  SessionStart hook ──▶ GET /v1/mirror/context   (pinned memory into the session)
  MCP tools        ◀──▶ recall · remember · propose_change · report_run · …
  Stop / SubagentStop / UserPromptSubmit / SessionEnd ──▶ POST /v1/mirror/events

Worker — the back office — stores, serves, counts; never calls a model
  mirror_memories · mirror_inbox · mirror_runs · mirror_events · mirror_signals · mirror_agents
  GET / — the approval page, for you alone

scheduled routines (scheduled tasks in your engines, on your account)
  morning brief · evening check-in · gardener (events → inbox proposals)
```

- **The Worker never thinks.** No model API, no keys spent on anyone else.
  Intelligence runs in the harness you are already in, on your account.
- **The kit installs at user level**, so the system follows you into every
  repository; a repository's own `AGENTS.md` still loads alongside.
- **Departments are rebuilt every run.** They improve only when the back
  office changes: memories they wrote, transcripts the gardener mined,
  feedback you gave about their work, approved prompt edits, and their own
  recent run summaries, read with `list_runs`.

## The approval rule

Anything that shapes every session needs your approval: pinning a memory,
editing or forgetting a pinned memory, persona sections, department
definitions (adding, changing or retiring), and standing instructions for a
department (a `rule`, `preference` or `procedure` saved in an existing
department's namespace). Assistants (connector tokens and kit tokens) can
only propose these; the proposal waits in `mirror_inbox`.

- **Deciding is the approval page's.** `decideInbox` and `decideRun` accept
  only your approval-page session; no kit token, connector token, owner key
  or MCP tool can approve, reject or answer, so an assistant can't approve
  its own proposal.
- **The owner key isn't on disk.** Setup shows it once for your password
  manager and stores only its hash in the Worker. Agents on your machine
  have shell access; a key on disk would let one sign in and approve itself.
- **You approve what you saw.** Pin, update and forget proposals carry the
  memory's version (and text); if the memory changes after proposing, the
  approval is refused. Answers to runs carry the run's `updatedAt` as the page
  showed it; if the agent changed its question since, the answer is refused
  and the page shows the new question with your answer kept.
- **Claim, then apply.** An item is claimed before its change is applied, so
  two decisions at once can't both apply or contradict each other, and a
  decision interrupted midway is finished once, never applied twice.
- **Only approved memory is an instruction.** Session context labels
  unreviewed matches as information, and run summaries never enter it (agents
  read them with `list_runs`), because both can carry text an agent read on
  the web.
- **Setup's seed counts as approved.** `POST /v1/owner/seed` (owner key only)
  writes the starter persona and departments directly: you ran setup, so you
  chose them. It only creates, and only into a Mirror with no persona or
  departments yet; after that it changes nothing. Seeded rows don't count
  toward the week's numbers.

### The approval page

`/` on your Worker, after signing in at `/login` with the owner key (or a
login link from `POST /v1/owner/login-link`). It lists runs waiting on you
with a box to answer each, the pending inbox with each proposal in readable
form (for pin, update and forget: the memory as it is now, its text when
proposed, and a warning if it changed since), your connections (each
machine's kit token and each approved connector, with a Revoke button), and
the week's health numbers with overdue departments. It is server-rendered HTML with plain forms and no
scripts; every decision posts to the Worker and goes through `decideInbox`
or `decideRun` with your session. The rules for reading proposals live in
`worker/src/models/approval.ts`; the HTML in `worker/src/views/`.

## Memory

- **Namespaces:** `global` (how every agent works, and the persona), `self`
  (your interests, criteria and decisions), one per department, and
  `repo:<name>` for project knowledge.
- **Types:** fact, rule, procedure, preference, decision, interest, voice, persona.
- **Pinned vs archive:** pinned entries (max 40 per namespace) load at session
  start; everything else is found by `recall` with `q`.
- **Reinforcement:** saying something already known increments
  `reinforcements` instead of storing a copy. That is the repeat-correction
  signal: told twice means memory failed.
- **Runs:** at most 5000 are kept; past that, reporting a new run prunes the
  oldest settled ones: done, failed, or a question you have answered.
  Reporting a new run also prunes a run still marked running after 7 days
  without an update (its session most likely ended) and a question nobody
  answered for 30 days. Each caller (a machine's kit token, a connector) may
  have 100 unfinished runs (running, or a question not yet answered) and 20
  questions waiting on you at once. If the queue is ever full of runs waiting
  on you, answering questions on the approval page makes room. Agents report a
  run `done` once they have acted on your answer. The values are
  `MIRROR_LIMITS` in `worker/src/models/mirror.ts`.
- **Search:** D1 rejects `LIKE` patterns over 50 bytes, so searches match on a
  bounded prefix of each keyword.

## Health

`mirror_metrics` (`GET /v1/mirror/metrics`) reports, for the last 7 days:
repeat-correction rate, approval rate, memories used in sessions, recalls,
captured conversation and sessions, open decisions, and the **heartbeat**:
departments with a `cadenceHours` whose last run is more than 1.5 cadences old.
A department that has never run is listed as not run yet, not overdue.

## Kit

See `kit/README.md`. In short: `npm run setup` mints a kit token with the
owner key (`mirror:read mirror:write`, 365 days; a new token for the same
machine label revokes the previous one), writes `~/.agent-economy/config.json`
(owner-only), installs hooks and the MCP entry into each engine it finds, and
seeds the starter persona and departments.

## Hooks

Engine hooks spool every turn locally (owner-only, in `~/.agent-economy/`)
and flush it to `POST /v1/mirror/events` in small batches, so an outage never
blocks a session; session start waits briefly for memory from
`GET /v1/mirror/context`. Repo memory is named after the git remote
(`repo:<name>`), so clones and worktrees share it. Details in `kit/README.md`.

## Tests

- `tests/mirror-model.test.ts`: context rendering, persona, metrics.
- `tests/approval-model.test.ts`: how the approval page reads proposals, and
  that every page escapes what it shows.
- `tests/integration/mirror.test.ts`: the API over REST and MCP with real
  OAuth tokens, the approval rule, events, runs, heartbeat, scopes, and the
  exploit regressions (self-approval, swapped text, spoofed sources, prompt
  injection through run text, interrupted decisions).
- `tests/integration/approval-page.test.ts`: signing in, the page, deciding
  through its forms, the version check and Origin checks.
- `tests/integration/owner.test.ts`: the owner key, kit tokens, login links,
  the seed, and session-only deciding.
- `kit/test/`: install/uninstall merging, hook timing and spooling, setup.
