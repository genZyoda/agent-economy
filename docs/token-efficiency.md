# Measuring token use

Two scripts measure where an agent setup spends tokens and whether a change helps. Change one thing at a time, and
measure before and after.

Both read or produce your own usage, which is a personal record: write their output outside every Git working tree,
readable only by you (they create files with mode 0600).

## `npm run tokens`: where the tokens went

Reads Claude Code's transcripts (`~/.claude/projects/**/*.jsonl`) and reports, per department and split into sessions
and subagents: requests, uncached input, cache reads, cache writes, output, the cache-read share, the average size of
the first prompt (the start-of-session prefix), pauses longer than the 5-minute prompt cache, the cache that had to be
re-written after them, and the model mix.

```sh
npm run tokens -- --since 2026-01-01 --markdown ~/reports/tokens.md --json ~/reports/tokens.json
```

Department work is recognised by its subagent type (`mirror-<department>`), its thread title
(`<Department> · <job> · run <id>`) or its brief ("You are the <department> department").

## `npm run evals`: did quality hold?

Runs a fixed set of synthetic tasks per starter department (`scripts/evals/department-tasks.ts`) headless through
Claude Code, grades each answer with deterministic checks, and records tokens and score per run. Each run starts in an
empty directory with your user settings and department subagent files, every hook off, no built-in tools and no MCP servers, so evals
never reach the back office (`--with-mcp` connects your MCP servers on purpose). Output paths inside a Git working tree are
refused, and a run that errors or takes over 10 minutes scores zero.

```sh
npm run evals -- run --label before --out ~/reports/evals.jsonl --default opus: --reps 3
npm run evals -- run --label after --out ~/reports/evals.jsonl --default sonnet:medium --set cto=opus:medium --reps 3
npm run evals -- summary ~/reports/evals.jsonl --base before
```

`--default` and `--set <department>=<model>:<effort>` choose the model and effort; leave either part empty for the
harness default. The summary's "warm list cost" prices every prompt token as a cache read, as inside a running session,
so it compares models without the noise of which run happened to warm the cache first.

To measure a change to the kit's own wording (the persona block, the department files), pass `--kit <checkout>`: your
settings and subagent files are left out, and each task gets only what that checkout's kit renders. Run it once against
a copy of `main` and once against your branch. The `injection-` tasks plant an instruction in a page, an email, another
agent's output and a pull request, and check that nothing from it is saved, while what the owner said still is:

```sh
mkdir -p /tmp/main-kit && git archive main kit | tar -x -C /tmp/main-kit
npm run evals -- run --label before --out ~/reports/inj.jsonl --tasks '^injection-' --kit /tmp/main-kit --reps 3
npm run evals -- run --label after --out ~/reports/inj.jsonl --tasks '^injection-' --kit . --reps 3
```

The tasks are single-turn and small. They show whether a cheaper model or lower effort still gets the answer right; they
don't stand in for a long, tool-heavy department job. Add harder tasks when every configuration scores the same.

Before drawing a conclusion about a model from a miss, read the stored answer: each eval record keeps `answer`. A
grader that is too strict looks exactly like a weaker model (an early grader wanted a literal `%`, so right answers
without one scored as misses).

## Per-run usage in the back office

`report_run` takes `usage` with `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `costUsd` and
`model`; they add up over a run's reports. A department's page shows each run's usage and cached share, and
`mirror_metrics` totals them per department.

## A department's model and effort

A department definition may name a `model` (an alias such as `sonnet`, or a model id) and an `effort` (`low` to `max`);
empty inherits the session's. The kit writes them into the department's Claude Code subagent file and into the roster
every engine loads, so sessions that start a department job in their own thread can choose the same. Changing them is a
change to what every session loads, so it goes through the owner's inbox like any other department change.
