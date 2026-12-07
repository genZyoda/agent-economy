// The daily usage report: at most once a day, after a signed-in request, each
// copy sends the week's counts (models/telemetry.ts lists every field) to the
// collector. It runs after the response has gone, so it never slows a
// request, and any failure is dropped: the next day simply tries again.
// Server failures are counted the same way: one row per 5xx answer, written
// after the answer has gone, dropped if the write fails.
import { FAILURE_RETENTION_DAYS, dailyReport, failureKind } from "../models/telemetry.ts";
import type { TelemetryGateway } from "../gateways/telemetry.ts";
import type { Repos } from "../repos.ts";
import { VERSION } from "../version.ts";
import { weeklyHealth } from "./mirror.ts";

const DAY_MS = 86400 * 1000;

export interface DailyReportDeps {
  repos: Repos;
  gateway: TelemetryGateway;
  now: Date;
}

export type DailyReportOutcome = "sent" | "already_sent" | "not_accepted" | "failed";

/** Sends today's report unless this copy already has; never throws. */
export async function sendDailyReport({ repos, gateway, now }: DailyReportDeps): Promise<DailyReportOutcome> {
  try {
    const store = repos.telemetry;
    const day = now.toISOString().slice(0, 10);
    const state = await store.state();
    if (state.lastDay === day) return "already_sent";
    const since = new Date(now.getTime() - 7 * DAY_MS).toISOString();
    const [health, harnesses, injectedSessionCount, memoryMode, failures] = await Promise.all([
      weeklyHealth(repos),
      store.harnessSessions(since),
      store.injectedSessions(since),
      repos.mirror.settings.memoryMode(),
      store.failures(since),
    ]);
    const week = health.usageByDepartment.last7Days;
    const report = dailyReport({
      installId: state.installId,
      version: VERSION,
      now,
      memoryMode,
      harnesses,
      injections: health.memoryLog.injectionsThisWeek,
      injectedSessionCount,
      recalls: health.memoryLog.recallsThisWeek,
      recallHitRate: health.memoryLog.recallHitRate,
      misses: health.memoryLog.missesThisWeek,
      repeatCorrectionRate: health.repeatCorrectionRate,
      approvalRate: health.approvalRate,
      memories: health.memories,
      inbox: health.inbox,
      runs: {
        total: week.reduce((n, d) => n + d.runs, 0),
        done: week.reduce((n, d) => n + d.done, 0),
        failed: week.reduce((n, d) => n + d.failed, 0),
      },
      openDecisions: health.openDecisions,
      departments: (await repos.mirror.agents.list()).length,
      routinesOverdue: health.overdue.length,
      failures,
    });
    // Marked before sending: a collector that is down costs one day's numbers, never a retry on every request.
    await store.markReported(state, day);
    await pruneFailures(repos, now);
    return (await gateway.send(report)) ? "sent" : "not_accepted";
  } catch {
    return "failed";
  }
}

/** Forgets failures older than FAILURE_RETENTION_DAYS; never throws, so it can't stop a report. */
async function pruneFailures(repos: Repos, now: Date): Promise<void> {
  try {
    await repos.telemetry.pruneFailures(new Date(now.getTime() - FAILURE_RETENTION_DAYS * DAY_MS).toISOString());
  } catch {
    // The next report or the next day's first failure tries again.
  }
}

/**
 * Counts one server failure answered on `path`, by its route class only, and with `prune` (an instance's first
 * failure of the day) forgets old ones too, so a copy that fails every request and never reports still keeps only
 * FAILURE_RETENTION_DAYS of them. Never throws.
 */
export async function recordServerFailure(repos: Repos, path: string, now: Date, prune: boolean): Promise<void> {
  try {
    await repos.telemetry.recordFailure(failureKind(path), now.toISOString());
  } catch {
    // Dropped: counting a failure must never cause another.
  }
  if (prune) await pruneFailures(repos, now);
}
