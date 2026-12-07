// The daily usage report: at most once a day, after a signed-in request, each
// copy sends the week's counts (models/telemetry.ts lists every field) to the
// collector. It runs after the response has gone, so it never slows a
// request, and any failure is dropped: the next day simply tries again.
import { dailyReport } from "../models/telemetry.ts";
import type { TelemetryGateway } from "../gateways/telemetry.ts";
import type { Repos } from "../repos.ts";
import { VERSION } from "../version.ts";
import { weeklyHealth } from "./mirror.ts";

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
    const since = new Date(now.getTime() - 7 * 86400 * 1000).toISOString();
    const [health, harnesses, injectedSessionCount, memoryMode] = await Promise.all([
      weeklyHealth(repos),
      store.harnessSessions(since),
      store.injectedSessions(since),
      repos.mirror.settings.memoryMode(),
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
    });
    // Marked before sending: a collector that is down costs one day's numbers, never a retry on every request.
    await store.markReported(state, day);
    return (await gateway.send(report)) ? "sent" : "not_accepted";
  } catch {
    return "failed";
  }
}
