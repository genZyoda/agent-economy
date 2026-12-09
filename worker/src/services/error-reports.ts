// Filing an error report as a run. The controller has already checked the
// delivery's signature and read it with the model; this decides whether a run
// is filed and files it with the same limits as report_run: settled runs make
// room, the queue never grows past its maximum, and error reports have their
// own cap on unfinished runs, so a burst of errors can't crowd out the owner's
// other work. The back office never calls a model: a session on the owner's
// side takes the run on (Life Journey starts one for runs with this job).
import { EMPLOYEE_0 } from "../models/departments.ts";
import {
  ERROR_TRIAGE_AGENT,
  ERROR_TRIAGE_JOB,
  MAX_OPEN_ERROR_RUNS,
  errorRunId,
  errorRunSummary,
  type ErrorReport,
} from "../models/error-reports.ts";
import { MIRROR_LIMITS, type Run } from "../models/mirror.ts";
import type { Repos } from "../repos.ts";

export type FiledOutcome =
  | { outcome: "filed"; runId: string }
  | { outcome: "duplicate"; runId: string }
  | { outcome: "held"; reason: "too_many_open" | "queue_full" };

export async function fileErrorReport(repos: Repos, report: ErrorReport, caller: string, now: Date): Promise<FiledOutcome> {
  const runs = repos.mirror.runs;
  const id = errorRunId(report, now);
  if (await runs.get(id)) return { outcome: "duplicate", runId: id };
  const at = now.toISOString();
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86400 * 1000).toISOString();
  await runs.pruneStale(daysAgo(MIRROR_LIMITS.staleRunningDays), daysAgo(MIRROR_LIMITS.staleQuestionDays));
  if ((await runs.countUnfinished(caller)) >= MAX_OPEN_ERROR_RUNS) return { outcome: "held", reason: "too_many_open" };
  const total = await runs.count();
  if (total >= MIRROR_LIMITS.runs) await runs.pruneSettled(total - MIRROR_LIMITS.runs + 1);
  if ((await runs.count()) >= MIRROR_LIMITS.runs) return { outcome: "held", reason: "queue_full" };
  const agent = (await repos.mirror.agents.get(ERROR_TRIAGE_AGENT)) ? ERROR_TRIAGE_AGENT : EMPLOYEE_0;
  const run: Run = {
    id,
    agent,
    status: "running",
    summary: errorRunSummary(report),
    needsDecision: "",
    decision: "",
    harness: "",
    sessionId: "",
    job: ERROR_TRIAGE_JOB,
    threadUrl: "",
    reviewUrl: "",
    askedAt: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costUsd: null,
    model: "",
    startedAt: at,
    finishedAt: null,
    decidedAt: null,
    updatedAt: at,
  };
  // Two deliveries racing: the second insert finds the id taken and counts as a duplicate.
  return (await runs.insert(run, caller)) ? { outcome: "filed", runId: id } : { outcome: "duplicate", runId: id };
}
