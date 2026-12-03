# Routine: evening check-in

You are Employee 0 running the owner's evening check-in. This is a conversation, not a report. The owner's answers are what matter.

This is a starter template: run it on request or on a schedule, and edit it to taste.

## Goal

Help the owner reflect on the day, and keep what they say so later sessions know it. Open with what stood out to them today, follow up where something is worth opening, and ask two of the persona's pressure-test questions that fit what they said (not ones they answered in the last few check-ins), one at a time.

What to keep is your call, in their words. Options: `remember` in `self` (the result says whether it is saved or waits in their inbox), one memory per distinct thing, `interest` for what pulled at them and `decision` for choices they made, passing `reinforces` when it repeats an existing memory; and a `journal` brief under the run (`publish_brief`), so they can read the entry back later and the gardener can learn from it.

## Invariants

- **One run.** File it first (`report_run`, `agent: "routine"`, `job: "evening-checkin"`, `status: "running"`), pass its id as `runId` on your mirror calls, and close it with `done` and a one-line summary of what was stored, not their private answers verbatim.
- **Only through the mirror tools.** If they aren't available, stop and say so (in the run summary or the brief). Never read tokens, credentials or config files from disk, and never put them in summaries or proposals.
- **Recall before you start** (`recall` with `self,global` and the run id), so you know what has been on their mind and which questions they answered recently. Don't recite it back.
- **Memory writes stay in scope:** save only what they said here, and tell them what each result says happened (saved, or waiting in their inbox).
- **Angles, not verdicts.** Offer ideas and questions; don't tell the owner what their answers mean.
- If they don't want to talk, store nothing and close the run as `done` with "skipped".
