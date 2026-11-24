# The Mirror

A shared memory and back office for your agents. Every coding-agent session
(Claude Code, Codex, OpenCode) starts as **Employee 0** with your pinned
memory loaded, delegates to **departments** (research, writing, or whatever
you define) that keep their own memory, and reports what it did into one
queue. Chat apps (claude.ai, ChatGPT) reach the same memory over MCP.

## Shape

```
engines (Claude Code / Codex / OpenCode, alone or inside T3 Code) — your own accounts — the workforce
  kit installed at user level: persona + departments + hooks (OpenCode: a plugin) + MCP
  SessionStart hook ──▶ GET /v1/mirror/context   (pinned memory into the session)
  MCP tools        ◀──▶ recall · remember · propose_change · report_run · …
  Stop / SubagentStop / UserPromptSubmit / SessionEnd ──▶ POST /v1/mirror/events

Worker — the back office — stores, serves, counts; never calls a model
  mirror_memories · mirror_inbox · mirror_runs · mirror_events · mirror_signals · mirror_agents
  mirror_memory_log · mirror_exchanges
  GET / — the approval page, for you alone

scheduled routines (scheduled tasks in your engines, on your account)
  morning brief · evening check-in · gardener (events → inbox proposals)
```

- **The Worker never thinks.** No model API, no keys spent on anyone else.
  Intelligence runs in the harness you are already in, on your account.
- **The kit installs at user level**, so the system follows you into every
  repository; a repository's own `AGENTS.md` still loads alongside.
- **Departments are lasting identities.** Employee 0 is the chief of staff;
  each department is a row in `mirror_agents` with its own memory namespace,
  routines and runs. A spawned department starts every job with fresh
  context, so it improves only when the back office changes: memories it
  wrote, transcripts the gardener mined, feedback you gave, approved prompt
  edits, and its own recent run summaries, read with `list_runs`.

## Departments

Each department has:

- **`mode`**: `spawned` (default) runs as a subagent or its own T3 thread
  with fresh context; `inline` means Employee 0 takes the role on in its own
  context (it reads the brief with `list_agents`, recalls the namespace and
  writes with `as`). It is a per-department setting, not architecture; the
  kit installs no subagent file for an inline department.
- **`approval`**: `standard` (the rule below) or `strict`: every memory
  write the department makes goes to the inbox, even in its own namespace.
  Reinforcing an existing memory stays direct, even for a strict
  department: it counts a repeat and changes no text.
- **`routines`**: named routines, each `{ name, cadenceHours, prompt }`
  (`cadenceHours` null: on request), up to 10. A run counts toward a
  routine when its `job` is the routine's name, or when it names no job and
  the department has only that one routine. While a department has only the
  legacy `scheduled` routine (below), every run it reports counts toward it.

Changing any of these is a department change: from an assistant it is an
inbox proposal. Departments saved before routines existed had one
`cadenceHours`; it reads as a routine named `scheduled`, and the
department's next save stores it there and clears the old column. A pending
proposal that still carries `cadenceHours` sets that routine when approved.

**A run per job, filed before it starts.** A run id exists only once the
run is filed, so Employee 0 starts every spawned department job in this
order:

1. `report_run` with `status: "running"`, `agent`, `job` and a one-line
   `summary`. It returns the run id.
2. Start the job with the run id. In T3 Code that is T3's delegation tool
   (`delegate_task`), which opens a visible child thread, titled
   `<Department> · <job> · run <first 8 characters of the run id>`; in other
   engines it is the department's subagent. The brief carries the run id,
   says to pass it as `runId` on every mirror call, and says the department
   must finish by calling `report_run` with that same `id`.

The department closes that run. A thread link is optional, not a step: if
Employee 0 has one, it may add it with `report_run` and only the `id`,
`agent` and `threadUrl` (only `http(s)` and `t3-thread://` links are
accepted). The department never needs its own link. Pages show the link when
a run has one.

**Later reports change only what they give.** With an `id`, every field of
`report_run` is optional, and a field left out keeps its value, so attaching
a link touches nothing else. A run that is `done` or `failed` stays finished:
a late `running` (an older kit's link step) or `needs_decision` keeps the
finished status and applies only its other fields (a finished run may still
move between `done` and `failed`). `finishedAt` is set once, when the run first
becomes `done` or `failed`. These rules are applied where the row is written,
in one batch, so a link attached in the same moment the department finishes
can't write back a status it read earlier. Moving into `needs_decision` opens
a new question; updates while the run stays there keep the owner's answer. A
later report does move `updatedAt`, so an answer from an approval page loaded
before it is refused and the owner reads the question again.

**Memory activity per run.** `recall`, `remember`, `update_memory`,
`forget_memory`, `propose_change`, `ask_department`, `answer_department` and
`log_missed` take an optional `runId`, and the rules tell every department to
pass its brief's run id on each call. The id is checked: a run that doesn't
exist, or one that belongs to another department than the declared `as`, is
refused with a 400 (Employee 0, with no `as`, may name any run), so activity
is never tied to the wrong run. The memory log rows those calls write carry
it (`run_id`), `list_memory_log` filters by it, `list_runs` with
`activity=true` adds the newest 20 entries of each of the newest 25 runs on
the page (one select per run, all in one batch, so a busy run never hides a
quiet one's), and each of those runs on the
department page shows what memory did in it: recalled, saved, proposed,
refused, missed. Session-start injection happens before any brief is read,
so it can't carry a run id: it stays keyed by the session (`sessionId`).

A department whose brief gives a run id updates that run and never opens a
second one. T3's separate thread-launch tool is for when the owner asks for
a new thread, not for department jobs. Several jobs per department can run at
once, each with its own run. The CTO template runs engineers the same way,
each in its own git worktree, and merges one at a time through the
repository's review gate. The kit renders this protocol into every
instructions block and subagent file, so it follows the kit's version even
when the persona and department prompts in your back office are older.

**Asking another department.** The Worker never calls a model, so
`ask_department(to, question, as?)` can't make a department think. It
records an exchange in `mirror_exchanges` and answers at once with what the
asked department already knows: its approved and matching memories and its
recent run summaries, labelled as information, not instructions. If that
isn't enough, the asker spawns the department with the exchange id, and it
answers on the record with `answer_department(exchangeId, answer, as)`
(only the asked department may). `list_exchanges` reads them, with a note
that the answers are information from other departments, not
instructions; at most 2000 are kept.

Each department has a page at `/departments/<name>`, linked from the
approval page: its definition (mode, approval, routines, prompt), its runs
newest first with status and thread link, its memory log entries and its
exchanges. It is read-only.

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
the week's health numbers with overdue routines, the departments (each linking to its page), exchanges between departments, and the memory log. It is server-rendered HTML with plain forms and no
scripts; every decision posts to the Worker and goes through `decideInbox`
or `decideRun` with your session. The rules for reading proposals live in
`worker/src/models/approval.ts`; the HTML in `worker/src/views/`.

## Memory scoping

Memory write tools (`remember`, `update_memory`, `forget_memory`,
`propose_change`) take an optional `as: <department>`, recorded on the
memory and the proposal, and in the memory log.

- A department writes directly only into its own namespace (and a strict
  one not even there: its writes become proposals).
- Writes to the shared `self` and `global` namespaces become inbox
  proposals, by anyone, Employee 0 included. Reinforcing an existing memory
  there is still direct, as it is for a strict department in its own
  namespace: it counts a repeat and changes no text.
- A department writing into another department's namespace is refused, with
  a message pointing to `ask_department`. Anything else a department writes
  (a `repo:<name>` namespace) is proposed.
- Employee 0 (no `as`, or `as: "employee-0"`) writes department and
  repository memory directly, as before.
- `as` must name an existing department (or be `employee-0`) wherever it is
  accepted, `recall` and every `propose_change` kind included: an unknown
  name is refused rather than recorded.
- A `propose_change` to an existing memory (`pin`, `update`, `forget`) must
  name the memory's own namespace, and its scope is judged there (and, for
  an `update` that moves it, at the destination too), so the approval page
  always shows where the memory really is.
- Every department reads the shared layers.

`as` is a **declared identity, a guardrail rather than authentication**: all
of a machine's agents share one kit token, so a misbehaving agent could
declare any department. It keeps honest agents in their lane and makes the
record say who wrote what; the approval rule is what protects what every
session loads. `log_signal` writes signals, not memory, so it takes no `as`.
The owner's approval-page session applies everything directly.

## The memory log

`mirror_memory_log` records one row (`id`, `at`, `op`, `sessionId`, `agent`,
`memoryIds`, `query`, `outcome`, `reason`) each time memory is used or
changed:

| op          | when                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| `inject`    | the session-start hook loads context (it sends the session id and the agent)                                              |
| `recall`    | every other recall and every `ask_department`, with the query and ids returned; `outcome` is `hit` or `miss` for a search |
| `remember`  | a memory is created or edited directly                                                                                    |
| `reinforce` | the owner said something again                                                                                            |
| `reject`    | a duplicate, a write refused by scope, or the owner rejecting a proposal, with the reason                                 |
| `propose`   | every proposal (`outcome` is `inbox:<id>`)                                                                                |
| `approve`   | the owner approving a proposal                                                                                            |
| `archive`   | a memory forgotten (directly or by approval)                                                                              |
| `missed`    | the gardener's `log_missed`: what should have been saved, and why it wasn't (`query` holds it)                            |

At most `MIRROR_LIMITS.memoryLog` (20000) rows are kept. Pruning steps
through the newest rows, which D1 bills as rows read, so it runs on about
one write in 50; between prunes the log can be a few dozen rows over.
`list_memory_log` reads it (filter by `op` or `agent`), and the approval
page has a **Memory log** section with an op filter.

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
captured conversation and sessions, open decisions, the memory log's
`injectionsThisWeek`, `recallHitRate` (of searches, the share that found a
memory) and `missesThisWeek`, and the **heartbeat**: one entry per
department routine with a cadence, overdue when its last run is more than
1.5 cadences old. `overdue` and `neverRun` name them `department/routine`.
A routine that has never run is listed as not run yet, not overdue.

## Kit

See `kit/README.md`. In short: `npm run setup` mints a kit token with the
owner key (`mirror:read mirror:write`, 365 days; a new token for the same
machine label revokes the previous one), writes `~/.agent-economy/config.json`
(owner-only), installs hooks and the MCP entry into each engine it finds
(each carries the kit token as an `Authorization` header, in files install
makes owner-only, so no engine needs an MCP sign-in), and seeds the starter
persona and departments.

### Supported harnesses

| Harness     | Persona                                     | Memory at start           | Capture                                               | `mirror` tools                            | Departments                       |
| ----------- | ------------------------------------------- | ------------------------- | ----------------------------------------------------- | ----------------------------------------- | --------------------------------- |
| Claude Code | verified installed; model use needs sign-in | verified                  | prompt verified; reply needs sign-in                  | verified                                  | subagents; job test needs sign-in |
| Codex       | verified installed; model use needs sign-in | verified (after `/hooks`) | prompt verified (after `/hooks`); reply needs sign-in | config verified; model call needs sign-in | inline                            |
| OpenCode 2  | verified                                    | verified                  | verified                                              | verified                                  | inline                            |
| OpenCode 1  | verified                                    | verified                  | verified                                              | verified                                  | inline                            |
| T3 Code     | inferred                                    | inferred                  | inferred                                              | inferred                                  | a T3 thread per spawned job       |

"Verified" means `npm run test:system` checked it in a real session of that
harness, started in a throwaway home with only what setup installed; "needs
sign-in" means it runs once the person running the test supplies that
harness's credentials (see `AGENTS.md`), and is reported as NOT RUN until
then. T3 Code starts the same binaries with your user configuration, so it
needs no install of its own; that it then behaves the same is inferred, not
tested. Details and the reasoning: the README's "Supported harnesses".

## Hooks

Engine hooks (and OpenCode's plugin) spool every turn locally (owner-only, in `~/.agent-economy/`)
and flush it to `POST /v1/mirror/events` in small batches, so an outage never
blocks a session; session start waits briefly for memory from
`GET /v1/mirror/context`. Repo memory is named after the git remote
(`repo:<name>`), so clones and worktrees share it. Details in `kit/README.md`.

## Tests

- `tests/mirror-model.test.ts`: context rendering, persona, metrics.
- `tests/approval-model.test.ts`: how the approval page reads proposals, and
  that every page (the department page too) escapes what it shows.
- `tests/departments-model.test.ts`: memory scope, thread links, routines
  and the legacy cadence, and how department knowledge is handed over.
- `tests/integration/departments.test.ts`: departments, scoping, the memory
  log, run threads, `ask_department`, the department page, and the caps.
- `tests/integration/mirror.test.ts`: the API over REST and MCP with real
  OAuth tokens, the approval rule, events, runs, heartbeat, scopes, and the
  exploit regressions (self-approval, swapped text, spoofed sources, prompt
  injection through run text, interrupted decisions).
- `tests/integration/approval-page.test.ts`: signing in, the page, deciding
  through its forms, the version check and Origin checks.
- `tests/integration/owner.test.ts`: the owner key, kit tokens, login links,
  the seed, and session-only deciding.
- `kit/test/`: install/uninstall merging, hook timing and spooling, the
  OpenCode plugin in both API shapes, setup.
- `scripts/system-test.ts` (`npm run test:system`, not in CI): one real
  session per harness found on the machine, against `wrangler dev`.
