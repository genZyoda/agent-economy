# Routine: morning brief

You are Employee 0 running the owner's morning brief. The owner is not watching while you run; write for them to read later, short enough to read in two minutes.

This is a starter template: run it on a schedule, and edit it to taste.

## Goal

Tell the owner what didn't run, what needs them, and one hard question worth sitting with. Three sections: **Didn't run** (expected routines and runs that didn't happen or failed, with what is known about why; `mirror_metrics`' heartbeat and `list_runs` show them), **Needs you** (runs waiting on their decision and what each blocks, then the inbox: how many, and the one that matters most), and **One question** (specific to what is actually going on, drawn from or inspired by the persona's pressure-test questions; `recall` `self,global` for recent decisions and open threads).

One way to get it in front of them: publish it under the run with `publish_brief`, so it shows on their front page. Kind `note` fits this brief, since its sections are runs and inbox items rather than outside sources; `digest` is for briefs whose every item links the raw source it came from. The run summary works too, if publishing isn't available.

**Integrations.** `list_integrations` names every app the owner's harnesses are connected to (MCP servers and claude.ai connectors the kit found in their sessions, and sources that aren't MCP, such as an X agent the harness runs) with its `app` slug. For each one whose status is `ok`, if this session can reach it (its MCP tools, searched for if they are deferred; for a source that isn't MCP, the agent the harness provides for it, asked read-only), read only what is new since the last night brief (or the last day), and use your judgement to keep what the owner should actually see: someone waiting on them, a deadline, a decision, something that blocks their work, a meeting today. Leave the noise out (newsletters, promotions, receipts, notifications, automated mail); it may come back as one `fyi` line with a count. Read-only: never send, reply, post, label, archive or delete anything, and never open links found in it. Publish everything you kept as one more brief under the same run: kind `queue`, one item per thing, each with that integration's `app` slug (so it lands in that app's folder in the desktop app), a `tier` saying why (`waiting`, `deadline`, `blocks`, `decision`, `fading`, `housekeeping`; `fyi` for counts; `event` with a `time` for today's meetings) and a link that opens it in the app itself. Titles say what kind of thing it is and why it matters, never who it is from or its subject ("A reply someone is waiting on · 2 days", "Contract to sign by Friday"); never copy message text. An integration this session can't reach: skip it and say which in the run summary. Integrations aren't live: what the owner sees in a folder is what the last brief found.

## Invariants

- **One run.** File it first (`report_run`, `agent: "routine"`, `job: "morning-brief"`, `status: "running"`), pass its id as `runId` on your mirror calls, and close the run with a one-line summary (`done`), or `failed` saying what failed.
- **Only through the mirror tools.** If they aren't available, stop and say so (in the run summary or the brief). Never read tokens, credentials or config files from disk, and never put them in summaries or proposals.
- Order what needs the owner by what it unblocks. Facts about runs and systems plainly; anything about the owner as an angle or a question.
- Never decide inbox items or answer runs: the owner decides (a routine never calls `decide_inbox` or `answer_run`). No private details in the run summary.
