# The gardener

Hooks capture every turn of every session into `mirror_events`. The gardener
is the routine that turns those turns into memory: the corrections,
preferences, decisions and facts you stated, proposed once in your words, and
one dated **episode** per session or batch, so agents can ask what happened
lately as well as what is related. The back office never calls a model, so the
gardener runs as a scheduled routine in a harness you already pay for. Its
prompt is `kit/routines/gardener.md`; install copies it to
`~/.agent-economy/kit/routines/gardener.md`.

## A batched summarizer

Summarizing after every turn is wasteful and noisy; a batch gives the model
enough context to tell what is worth keeping. So the gardener runs only once
at least **N owner turns** (20 by default) are waiting:

- `list_events` returns `pending: { turns, ownerTurns }`, the whole backlog,
  with every page. A run that finds fewer than N owner turns closes its run as
  "not due" and stops.
- `mirror pending --min N` asks the same question from a shell and exits `2`
  when the batch isn't due, so a schedule can skip starting a model at all:
  `mirror pending --min 20 && <run the gardener>`.

A run reads at most 200 turns, oldest first, and proposes at most 10
memories; reinforcements and episodes don't count toward that cap. What it
doesn't get to stays unprocessed, so a large backlog is worked through over
several runs instead of flooding the inbox. It marks turns processed only once
what it took from them is saved or proposed. Change N, the chunk or the cap in
the prompt's Settings section.

## Concrete first: jobs before memory

Memory may not load into a session, so a rule that must always hold can't
live there. Before anything becomes memory, the gardener asks whether it can
be made concrete (a hook, CI, a script, a lint rule, a test, a repository's
AGENTS.md, a skill, a setting, a routine) or is work to do (a feature, a
bug, a product wish phrased as a rule). If so, it is a **job**: the gardener
checks `list_runs` that nothing is already filed for it, then files a run for
`engineer` (or `cto` when the roster has no `engineer`) with your words, the
date and the source turns, as `needs_decision`: "You said … ; start it?". It
shows in your queue and you answer it. The gardener never does the work
itself and never also saves it as memory. At the start of its next run it
acts on your answers: a yes marks the run running and starts that department
on it (as a subagent or a session of its own, where the harness allows); if
that start fails, the question comes back to you with the reason, and your
next answer is handled the same way. A no closes it. At most 5 jobs a run, and none while
10 or more questions already wait on you, since every agent on a machine
shares one limit of open questions. A job you leave unanswered for 30 days is
pruned like any unanswered question. Only what can't be encoded (facts and
preferences about you, judgement calls that span repositories) goes on to
the filters below.

So a correction you gave a session that didn't act on it still reaches you,
as long as the gardener is scheduled.

## What it keeps and drops

The prompt holds these filters as explicit rules, adapted from the
consolidation step of [waku-agent](https://github.com/ShenSeanChen/waku-agent)
by Sean Chen (MIT licence):

1. Extract only what the owner said, never an assistant's reply.
2. Drop the agents' own operating state: balances, credits, billing, rate
   limits, tool errors, token counts.
3. Drop facts about what memory holds or lacks.
4. Drop facts that only restate memory the session recalled: when every name,
   number and date in a candidate is already in memory, it is dropped (or the
   existing memory is reinforced, when you said it again yourself).

waku-agent applies the last three in code after its summarizer; here they are
rules in the prompt, because the back office has no model to run them, and
the gardener `recall`s the namespaces a batch touches before saving.

## Episodes

An episode is a memory of type `episode`: `YYYY-MM-DD: ` and one sentence
about a decision or milestone, at most 400 characters. They live beside the
other memories so they keep history, Undo, search and scoping, and the type
lets the back office treat them differently:

- `recall` with `recent: N` returns the newest N episodes in the namespaces
  asked for, newest first by the date they are about. That is the recency
  half; `q` is the relevance half.
- They are never pinned, whoever asks, and the session-start hook never
  receives them, so they never load into every session.
- They follow the ordinary scoping rule. The gardener saves one in the
  namespace it is about: a department's or `repo:<name>` is saved at once (it
  loads nowhere by itself), and one for `self` is a proposal like any shared
  memory, waiting in the inbox unless you chose to let memory changes apply
  at once.

## Scheduling it

Install replaces `~/.agent-economy/kit/routines/` on every update, so to
change the prompt, keep your edited copy somewhere else and point the schedule
at it.

Schedule it every few hours; with the `mirror pending` check in front, a run
that isn't due never starts a model. Cron and launchd start with a short
`PATH`, so a small script with full paths is the simplest way. Save it as
`~/bin/gardener.sh` and `chmod +x` it:

```sh
#!/bin/sh
# Runs the gardener when at least 20 owner turns wait for it.
cd "$HOME" || exit 1
NODE=/usr/local/bin/node   # the output of `which node`
KIT="$HOME/.agent-economy/kit"
"$NODE" --experimental-strip-types --no-warnings "$KIT/bin/mirror.ts" pending --min 20
case $? in 0) ;; 2) exit 0 ;; *) exit 1 ;; esac
PROMPT="$(cat "$KIT/routines/gardener.md")"
# The last line depends on your harness: see below.
```

Then run it from crontab (`crontab -e`), every three hours:

```sh
0 */3 * * * "$HOME/bin/gardener.sh" >> "$HOME/.agent-economy/gardener.log" 2>&1
```

The script's last line, for each harness (use the binary's full path, from
`which`):

- **Claude Code:** `exec claude -p "$PROMPT" --allowedTools mcp__mirror`.
  `--allowedTools mcp__mirror` lets the headless session use the back
  office's tools without asking. A cloud scheduled task also works if your
  back office is connected there as a connector; the local kit token isn't
  available in the cloud.
- **Codex:** `exec codex exec --skip-git-repo-check "$PROMPT"`. Check the
  log after the first run: if Codex stops to ask before calling the `mirror`
  tools, allow them in its configuration.
- **OpenCode:** `exec opencode run "$PROMPT"`.
- **T3 Code:** no script needed. Ask any thread to schedule it, for example:
  "Schedule a task every 3 hours that runs the prompt in
  ~/.agent-economy/kit/routines/gardener.md." T3 Code runs scheduled tasks with
  your installed engines, so the `mirror` tools are there, and the prompt's own
  check (`pending.ownerTurns` below N) keeps a run that isn't due short.

Each run files one `report_run` (`agent: "routine"`, `job: "gardener"`) and
closes it with its counts, so you can see on the approval page what it did and
how much of the backlog is left.
