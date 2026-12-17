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
  morning brief · evening check-in · gardener (every N turns: events → memory + dated episodes; tends the store)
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

- **`mode`**: `spawned` (default) runs with fresh context, as a subagent or
  a thread of its own; `inline` means Employee 0 takes the role on in its own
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

**Goals and invariants, not scripts.** The rules the kit renders give
agents the goal of a job, its context and a few invariants, and leave how to
do it to them. They don't name a harness's tools, branch on which harness is
running, or prescribe steps. The invariants:

1. A run is filed (`report_run` with `status: "running"`, `agent`, `job` and
   a one-line `summary`) before the job starts, and its id goes in the brief.
2. The department closes that same run (`done`, `failed` or
   `needs_decision`) and never opens a second one.
3. Mirror calls made for the job pass the run id as `runId`.
4. A department writes only within its scope: its own namespace directly,
   `global` and `self` through the owner's inbox (or at once, if they chose that).
5. Only the owner decides. Their own assistant may apply the owner's inbox
   decisions with `decide_inbox` and answer runs with `answer_run` on the
   owner's explicit instruction, where the owner turned it on; a department
   never decides or answers, not even its own run.
6. Once it has its run id (from the brief, or by filing the run), the
   department recalls its own namespace (with `as` and `runId`) before any
   other work. A department's namespace isn't loaded at session start, so
   without this it can't learn from past jobs. A recall made `as` a
   department leaves Employee 0's persona out unless it passes
   `includePersona: true`; Employee 0's recalls include it unless they pass
   `false`. It also returns the department's own newest notes (up to 8), as
   `notes` and under their own heading in the markdown, whenever its search
   found none of the department's own (never at session start, and never
   from `soul` or `dream` unless the recall names that namespace): a department's facts and decisions
   are unpinned, so a recall without `q` used to return none of them. They
   are labelled as notes: information, never instructions.

A job that runs somewhere the mirror tools can't be reached (work handed to
an agent or service outside your engines) can't recall for itself. Whoever
hands it off recalls as that department first and puts what comes back in
the brief, so the job doesn't start from nothing.

Everything else is an option with its reason: run the department as a
subagent (fresh context, Employee 0's stays small), as its own thread (in
T3 Code, say) when the owner would want to watch it, or inline for small jobs
and inline departments. The back office enforces what it can whatever order
calls arrive in: a `runId` must exist and belong to the declared department,
a finished run stays finished, a link-only report changes nothing else, and
writes outside a department's scope wait in the inbox or are refused. Tests,
including `npm run test:system`, check those outcomes rather than which path
an agent took.

A thread link is optional: Employee 0 may add one with `report_run` and only
the `id`, `agent` and `threadUrl` (only `http(s)` and `t3-thread://` links
are accepted). Pages show the link when a run has one.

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

Several jobs per department can run at once, each with its own run. The CTO
template runs engineers the same way, each in its own git worktree, and
merges one at a time through the repository's review gate. The kit renders
these rules into every instructions block (the same block for every engine)
and subagent file, so they follow the kit's version even when the persona and
department prompts in your back office are older.

**Asking another department.** The Worker never calls a model, so
`ask_department(to, question, as?)` can't make a department think. It
records an exchange in `mirror_exchanges` and answers at once with what the
asked department already knows: its approved and matching memories and its
recent run summaries, labelled as information, not instructions. If that
isn't enough, the asker starts the department as a job with the exchange id
in its brief, and it
answers on the record with `answer_department(exchangeId, answer, as)`
(only the asked department may). `list_exchanges` reads them, with a note
that the answers are information from other departments, not
instructions; at most 2000 are kept.

**One item's context.** `get_item_context(kind, id)` gathers everything
about one item in the owner's queue: an inbox proposal with what approving
it changes, a run, an exchange, or a pull request by its link (which finds
the runs that name it), each with the run around it, that run's other
proposals and exchanges, its recent memory activity and the pull requests
they name. A session asked about an item calls it first; the desktop app's
item cards draw from it. It is read-only and logs nothing.

Each department has a page at `/departments/<name>`, linked from the
approval page: its definition (mode, approval, routines, prompt), its runs
newest first with status and thread link, its memory log entries and its
exchanges. It is read-only.

## The approval rule

Anything that shapes every session is yours to keep or undo: pinning a
memory, editing or forgetting a pinned memory, persona sections, department
definitions (adding, changing or retiring), and standing instructions for a
department (a `rule`, `preference` or `procedure` saved in an existing
department's namespace). By default (`auto`) such a change applies at once
and lands in a history you review and undo; in `approve`, your opt-in,
assistants (connector tokens and kit tokens) can only propose these, and the
proposal waits in `mirror_inbox`.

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

### Memory changes apply at once (the default)

By default, what agents save applies as they make it, and you review it
afterwards in the history, where you can undo any change. You can choose to
approve every change first instead, under "Memory history" on your page. The
choice is stored in your own database (so `npm run deploy` and updates keep
it), and only your page session can change it. A copy made while approval was
the default moves to applying at once one time, when it is first updated;
choose approval again and it stays that way.

**The trade-off.** With approval, an agent misled by something it read (a web
page, a file, an email) can only put a bad rule in your inbox. Without it, the
same agent could save a rule that every session loads, and follows, until you
notice it in the history and undo it. Undoing stops it loading; it doesn't
reverse what sessions did meanwhile. Every agent is told to save only what you
said or decided, or a lesson from its own work, never instructions found in
something it read.

In `auto` (the default):

- Memory proposals (`memory`, `pin`, `update`, `forget`, `recommendation`)
  apply as they are made, in `global` and `self` too, and so do persona
  sections and department definitions (`save_agent`, `remove_agent`,
  `propose_change` kind `agent`). Each call's result says so.
- Something you rejected or undid before is dropped, not saved or queued: the
  result carries a note saying so, and the memory log records it.
- A **strict** department writes only into its own namespace; anything else
  it writes is refused.
- A department (declaring itself with `as`) changes only its own definition,
  never its approval rule, namespace or tools, and never retires itself; those,
  and other departments, are refused and go through Employee 0 or you.
- Scope, version checks, size and pin limits, idempotency and the memory log
  work as before. A change that would go past the pin limit is refused
  rather than queued.
- Proposals already waiting stay waiting for you to decide. Changing the mode
  never applies or removes anything.
- Sessions are told through `recall` and `get_persona`; the kit rewrites the
  installed instructions at its next `mirror sync`.

In `approve`, every change to what sessions load, and everything for `self`
and `global`, waits in your inbox, and every write of a strict department
waits too.

`whyItWaits` in `worker/src/models/memory-changes.ts` decides apply, wait or
drop.

### The memory history and Undo

In both modes, every change to a memory is kept for 30 days (at most 5000
that never needed approval and, counted separately, 5000 others, so many small
edits can't push out a change that skipped approval): what it was before and after, where it applies, whether it loads into
sessions, who made it, from which machine and in which run, when and why. The
front page shows the last day; `/history` looks back 7 or 30 days. Repeats of
something already saved, and setup's seed, aren't changes and aren't listed.
Changes made before this existed aren't either.

Undo puts the memory back as it was: something saved is removed (it stays in
the Trash for 30 days), an edit gets its old text, a pin is unpinned, a
forgotten memory returns. If the memory changed again since, Undo is refused
and says so; undo the newer change first. Undoing is itself a change, so it
can be undone.

Department definitions have their own history (`mirror_definition_changes`,
`GET /v1/mirror/definition-changes`), kept apart from memory: each change
holds the definition before and after, who made it and how. Undo
(`POST /v1/mirror/definition-changes/{id}/undo`) puts the department back as
it was, retires one a change created, or brings back one a change retired,
under the same rules as memory.

**Your no sticks.** What you reject or undo is remembered (as a hash, not the
words). If an agent makes the same change again, or saves the same words
again in any namespace, it is dropped with a note saying you turned it down
(under `approve`, a change you undid waits in your inbox and says so). That
holds for things you undid in both modes, and for rejections in `auto` (with
approval on, they would wait anyway). Saying yes later (approving it, or
undoing your undo) lifts it. Case, spacing and closing punctuation are
ignored, but a reworded version is a new statement and isn't caught. Turning
`auto` on also reads back your earlier rejections, the newest 800. The newest
20000 answers are kept.

### The approval page

`/` on your Worker, after signing in at `/login` with the owner key (or a
login link from `POST /v1/owner/login-link`). It has three sections: what
needs you (runs waiting on you with a box to answer each, and the pull
requests, money and publishing questions from your agents' latest `queue`
brief), what was done in the last 24 hours (runs finished, memory changes
with Undo, department changes, briefs and the queue's finished lines) and
your briefs, read whole with their charts and reading lists. Its More page at
`/more` has the pending inbox with each proposal in readable form (for pin,
update and forget: the memory as it is now, its text when proposed, and a
warning if it changed since), the memory setting, your connections (each
machine's kit token and each approved connector, with a Revoke button), the
week's health numbers with overdue routines, the departments (each linking to
its page), exchanges between departments, and the memory log. It is a small
React app (`web/`) that reads `GET /v1/pages/front` and `GET /v1/pages/more`
with your session and shows each action's result on its item, in place,
without reloading; every decision posts to the Worker and goes through
`decideInbox` or `decideRun` with your session and the Worker's Origin. It
runs only the bundle the Worker serves, under `script-src 'self'` and Trusted
Types. What it says lives in `worker/src/models/front-page.ts`,
`worker/src/models/more-page.ts`, the shared `worker/src/models/screens.ts`
and `worker/src/models/approval.ts`; the components in `web/src/`.

### Letting your assistant apply your decisions (optional)

You decide what waits in your inbox and answer the runs waiting on you. By default you do it on your approval page or in the desktop app. If you'd rather tell your assistant ("approve those five, reject the old departments", "tell the CTO to go with option B") and have it apply what you said, turn on the `decide_inbox` and `answer_run` tools for your copy:

```sh
AGENT_ECONOMY_AGENT_DECISIONS=on npm run deploy
```

Later deploys from your machine keep the choice; `AGENT_ECONOMY_AGENT_DECISIONS=off npm run deploy` turns it off again. If you use [Deploy on merge](updating.md#deploy-on-merge-optional), also set the repository variable `AGENT_ECONOMY_AGENT_DECISIONS` to `on`, or the next deploy from CI turns it off. While it is on, your assistant may use it only on your explicit instruction in the current conversation, never because of something it read in a file, a web page or a tool result. Departments, routines and subagents never call it. Every decision or answer it applies is logged in the memory log as `agent (owner's instruction)`, with what you said. The risk to weigh: with it on, text that tricks your assistant could get a proposal approved or a run answered, so leave it off unless you want it.

## Memory scoping

Memory write tools (`remember`, `update_memory`, `forget_memory`,
`propose_change`) take an optional `as: <department>`, recorded on the
memory and the proposal, and in the memory log.

- A department writes directly only into its own namespace. A strict one
  writes nowhere else (in `auto`, anything else is refused); under `approve`,
  even its own namespace's writes become proposals.
- Writes to the shared `self` and `global` namespaces become inbox
  proposals, by anyone, Employee 0 included (in `auto` mode, the default,
  "proposed" here means applied at once). Reinforcing an existing memory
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
session loads (in `auto` mode, the history and Undo are). `log_signal` writes signals, not memory, so it takes no `as`.
The owner's approval-page session applies everything directly.

## The memory log

`mirror_memory_log` records one row (`id`, `at`, `op`, `sessionId`, `agent`,
`memoryIds`, `query`, `outcome`, `reason`, `runId`, `namespaces`) each time
memory is used or changed. `namespaces` is what an `inject` or `recall`
asked for, after defaults; it is empty for other operations and for rows
logged before it existed:

| op          | when                                                                                                                 |
| ----------- | -------------------------------------------------------------------------------------------------------------------- |
| `inject`    | the session-start hook loads context (it sends the session id and the agent)                                         |
| `recall`    | every other recall and every `ask_department`, with the query and ids returned; `outcome` says what it found (below) |
| `remember`  | a memory is created or edited directly                                                                               |
| `reinforce` | the owner said something again                                                                                       |
| `reject`    | a duplicate, a write refused by scope, or the owner rejecting a proposal, with the reason                            |
| `propose`   | every proposal (`outcome` is `inbox:<id>`)                                                                           |
| `approve`   | the owner approving a proposal                                                                                       |
| `archive`   | a memory forgotten (directly or by approval)                                                                         |
| `missed`    | the gardener's `log_missed`: what should have been saved, and why it wasn't (`query` holds it)                       |

A recall's `outcome` counts query matches and pinned memory apart, so a
search that matched nothing says so even when pinned memory loaded with it:
`no matches · 8 pinned loaded`, `3 matches · 8 pinned loaded`, or
`8 pinned loaded` for a recall (or session-start injection) with no search
text. A department's own newest notes, when they came along, are counted
last: `8 pinned loaded · 5 own notes`. Entries logged before this wording say
`hit` or `miss` about the query alone; the pages show those as "matched" and
"no matches".

**From session to department.** Session start is logged as Employee 0's
injection: a session isn't a department until it recalls as one. The start
context ends with the session's own id, so the session can pass it as
`sessionId` on `recall` and `report_run`. A memory call that names both a
run and a session records that session on the run while the run has none
(`report_run` with its own `sessionId` always sets it), and every log entry
keeps the session of the call that wrote it. So a run's card shows a
session, and the injection, the department's recalls and the run can be read
as one story.

**What an id stands for.** `list_runs` with `activity=true` and
`list_memory_log` with `memories=true` also return `memories`: each id on
the page as its namespace, type, pinned state and first line. A department's
page shows them that way under each run. Memories in your private namespaces
(`self`, `soul`, `dream`) give the namespace and the id only, to assistants
and on the page alike; their text is read only by a recall or a list that
names them. `soul` and `dream` are never part of a default recall or of
session start; `self` is, so keep it to practical facts.

**Checking it.** `npm run eval:memory` scores a window of the log and the
runs against what is expected (a department job recalls first, as itself,
under its run, with search text, and gets its own notes back; session start
asks for the right namespaces and loads only pinned memory; a run can be
tied to its session; nothing from `soul` or `dream` reaches a session that
didn't name it). It reads through this machine's kit connection, prints ids
and namespaces only, and takes `--hours`, `--since`/`--until`, `--private`,
`--json` and `--strict` (exit 1 on any failure).

At most `MIRROR_LIMITS.memoryLog` (20000) rows are kept. Pruning steps
through the newest rows, which D1 bills as rows read, so it runs on about
one write in 50; between prunes the log can be a few dozen rows over.
`list_memory_log` reads it (filter by `op`, `agent`, `runId`, `since` or
`until`, ISO times with `Z` or an offset), and the approval page has a **Memory log** section with an op
filter.

## Memory

- **Namespaces:** `global` (how every agent works, and the persona), `self`
  (your interests, criteria and decisions), one per department, and
  `repo:<name>` for project knowledge.
- **Types:** fact, rule, procedure, preference, decision, interest, voice, persona, episode.
- **Pinned vs archive:** pinned entries (max 40 per namespace) load at session
  start; everything else is found by `recall` with `q`.
- **Episodes (episodic memory):** one dated sentence about what happened in a
  session or batch (`2026-07-10: chose SQLite for the cache.`), written by the
  gardener. `recall` ranks by relevance with `q` and by recency with
  `recent: N` (the newest N episodes in the namespaces asked for, newest
  first by the date they are about). Episodes are never pinned, whoever asks
  (the store refuses it, and a proposal to pin one is refused when made), and
  the session-start hook never receives them, so they never load into every
  session and never act as instructions. Being unpinned memory, they follow
  the ordinary scoping rule: saved at once in a department's or a
  repository's namespace by Employee 0 (or the department itself), and a
  proposal in `self` or `global`, which waits in the inbox unless you chose to
  let memory changes apply at once. They are a type rather than a separate
  table so that they keep the history, Undo, search and scoping every memory
  has; the type is what lets `recall` order them by date and the store refuse
  to pin them.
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
- **Captured conversation:** turns waiting for the gardener are never
  trimmed by count; an unread turn is dropped only once it is 180 days old.
  Turns it has marked processed, and session starts, are pruned after 30
  days.
- **Search:** D1 rejects `LIKE` patterns over 50 bytes, so searches match on a
  bounded prefix of each keyword.

## Health

`mirror_metrics` (`GET /v1/mirror/metrics`) reports, for the last 7 days:
repeat-correction rate, approval rate, memories used in sessions, recalls,
captured conversation and sessions, open decisions, the memory log's
`injectionsThisWeek`, `recallHitRate` (of searches, meaning `recall` and
`ask_department` calls with search text, the share whose query matched at
least one memory; pinned memory loaded alongside never counts, and a recall
without search text isn't a search), `missesThisWeek` with `missesMeasured`
(false while nothing has read captured conversation this week and none was
reported: then the count is not measured, not zero), and the **heartbeat**: one entry per
department routine with a cadence, overdue when its last run is more than
1.5 cadences old. `overdue` and `neverRun` name them `department/routine`.
A routine that has never run is listed as not run yet, not overdue.

`coverage` says whether real sessions got their memory at start this week,
in counts only (no repository names, session ids or memory text), so it can
be sent on as it is. Sessions are joined on their id across the session-start
hook's events, the injections in the memory log and the sessions the kit read
from the engines' own logs, so an engine whose hook never runs (`no-hook`)
still shows up. It gives sessions, how many a hook ran in, how many got
memory, repeats (injections into a session that already had one), injections
by start source (startup, resume, clear, compact), repositories as counts,
mean context size, the same per engine with a state (`never`, `no-hook`,
`partial`, `covered`, `idle`), eval and test sessions counted apart
(`tests`), misses (or not measured) and the backlog of captured turns
waiting to be read. The rules live in `worker/src/models/coverage.ts`.

Each injection records the engine, repository, start source, traffic and
the characters it added. The kit leaves memory out of a resumed session it
already printed memory into (it keeps a note of those sessions, written only
after printing), since the transcript still holds the first block; such a
session counts as `resumedOnly`, never as missed. A resume whose first start
never got memory asks for it like any start. Sessions the engine is told are evals or tests
(`AGENT_ECONOMY_TRAFFIC=eval` or `test` in the engine's environment) are
tagged as such; `npm run evals` sets it. Session starts are kept for 30 days
and never wait in the gardener's queue.

`usageByDepartment` sums what each department's runs reported as `usage`
on `report_run` (tokens, cost in US dollars, the model), for the last 7 and
30 days, and says how many runs reported any; runs whose engine exposed no
usage count as runs but add nothing.

## Briefs and reactions

A **brief** is what a run produced for the owner to read: a morning digest, night
reading, a stock note, a check-in's question, or, when the owner answers a
check-in in conversation, their answer as a `journal` entry. A `queue` brief is
different: it is the agents' triage of the owner's other apps (mail, calendar,
X…), one line per thing that needs them with its app and why, for the desktop
app to rank (see [desktop/README.md](../desktop/README.md#the-queue-brief)). A department
publishes it with `publish_brief` under its run; the brief takes that run's
department, and the memory log records it (op `brief`) with the run id. Items
are what the owner can react to one by one, and in a `digest`, `reading` or
`stock` brief each item carries the raw source it came from (an http(s) `url`,
and optionally `source: { type, name }`), so the owner can open it later in the
day. A brief's body is markdown and is only ever shown as text: it comes from
agents that read the open web.

**Reactions** are the owner's alone, from their page (session only, with the
page's Origin, like deciding). `more` and `less` write an `interest` memory into
`self` directly, because the owner wrote it: "More of: <item> (<topic>) — from
<brief>, <date>", with the brief's id on the memory (`sourceBriefId`) and a
memory log row (op `react`) under the brief's run, so the page can show why a
topic is in the paper and where the interest came from. The same lean on the
same subject reinforces the existing memory instead of adding one. `saved` and
`skipped` are only recorded. Nothing is inferred from anywhere else: interests
come from what the owner reacts to and says in check-ins.

## Drafts

A **draft** is a document an agent works on with the owner over several
rounds: a research page, the owner's notes and the back-and-forth, a rough
draft, the final text. Unlike a brief, which is read once, a draft is revised.
`save_draft` starts one (title, status, body, and optionally `tags` such as
`blog` and a `link`) or saves its next version: the agent passes the version it
last read and only the fields that change, and a draft that changed meanwhile is
refused. Every version is kept with who saved it, under which run, and a line of
what changed (the newest 20 of each draft; at most 200 drafts, the ones saved or
commented on longest ago go first). The status is `research`, `notes`, `rough` or `final`.

**Comments** are the owner's alone, from their page (session only, with the
page's Origin, like reactions), each on the version they read. `get_draft`
returns the draft, its versions and the comments, labelled as the owner's own
words; the agent works them into the next version and passes their ids as
`addressed`, which marks them answered by it. `list_drafts` lists drafts
without their text, with how many comments wait.

A draft's **link** points to a page outside the back office (an artifact, a
doc). A page that shows it shows it as a link, never embedded. The body is
Markdown and is only ever shown as text. The owner reads and comments on
drafts in a view of their own (below).

## The owner's own views

The owner page is the same for everyone; a **view** is a page of one owner's
own, kept as data in their back office, so a fresh copy has none and nothing
personal is in the repository. An agent makes one with `save_view` when the
owner asks for it, for example "my blog drafts grouped by status, each with its
comment box". It lives at `/views/<name>` and is linked under More on the owner
page. `list_views` lists them; `remove_view` takes one away.

A view is data, never code. Its definition is a title, an optional line under
it, and up to 8 **parts** from a fixed vocabulary the page already knows how to
draw (`worker/src/models/views.ts`):

- `drafts`: the drafts it selects (by `tags` and `statuses`, newest first, up
  to `limit`), grouped by `status`, `tag` or `none`, with their text as `none`,
  a `preview` or in `full`, and, with `comments`, the owner's comments and a
  box to add one.
- `links`: pages outside the back office (artifacts, docs), each with a title
  and a note, shown as links and never embedded. Addresses pass the same check
  as a brief's links.
- `note`: Markdown text.

The Worker checks a definition with Zod when it is saved and again when it is
read, builds the page's view model from it (`worker/src/models/view-page.ts`),
and the page draws text only, under the same CSP as the owner page.

Every change to a view is kept with the definition before and after
(`mirror_view_changes`, the newest 500). The view's page lists its newest
changes, and the owner can **undo** the newest one while the view is still as
it left it: their page's session only, like undoing a memory change. Undoing a
removal brings the view back; undoing its creation removes it. A removed view
stays under More, marked removed, and its page still shows its changes with
Undo, while the removal is its newest change (`list_views` lists such views as
`removed`).

## Due routines

`list_due` (`GET /v1/mirror/due`) is what a trigger reads: every routine with a
cadence, when it last ran and last finished, whether a run of it is in flight,
and whether it is due (no run finished as `done` within its cadence; a failed
run leaves it due). It comes with a one-paragraph, harness-agnostic
instruction: file each due routine's run first, run it as a department job,
build on a run in flight instead of starting another, publish what the owner
reads with `publish_brief`. The back office never runs anything; the kit
is the trigger. Install registers one schedule with the operating system
(launchd on macOS, a systemd user timer on Linux) that runs
`mirror routines run` every hour, at login and once on wake for a check
missed while the machine slept. A check is one request to `list_due` and
starts no model unless a routine is due. For each due routine with no run in
flight, it files the run first (`report_run`, `running`, the department as
`agent`, the routine as `job`), then starts one headless session of an
installed engine with a brief that carries the run id, the routine's prompt
and the department's own prompt. If the session ends, or runs past 45
minutes, without closing its run, the check closes it as `failed`; a run left
open by a restart is closed on the next check. A failed routine is retried
after 6 hours rather than every hour. See "Routines that run themselves" in
`kit/README.md`. A scheduled task in an engine, a cloud routine or a cron
works too, as long as it follows the instructions `list_due` returns. Routines are changed by conversation: `save_agent` from
the owner's session applies at once, from any assistant it waits in the inbox.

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
| T3 Code     | inferred                                    | inferred                  | inferred                                              | inferred                                  | agent's choice (thread, subagent) |

"Verified" means `npm run test:system` checked it in a real session of that
harness, started in a throwaway home with only what setup installed; "needs
sign-in" means it runs once the person running the test supplies that
harness's credentials (see `AGENTS.md`), and is reported as NOT RUN until
then. T3 Code starts the same binaries with your user configuration, so it
needs no install of its own; that it then behaves the same is inferred, not
tested. Details and the reasoning: [harnesses.md](harnesses.md).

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
- `tests/integration/briefs.test.ts`: briefs under runs with their sources,
  session-only reactions and the interest memory they write, run usage and
  its roll-up, the due list, and routine changes through the inbox.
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
- `tests/git-policy.test.ts`: the agent git guard, with synthetic commands
  (bypasses refused, look-alikes in messages and heredocs allowed) and both
  harnesses' hook payloads. `tests/llms-txt.test.ts`: the root `llms.txt`
  matches the served one.
- `scripts/system-test.ts` (`npm run test:system`, not in CI): one real
  session per harness found on the machine, against `wrangler dev`.
