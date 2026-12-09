// Reading the alert health signal: the times each path last worked come from
// key-value records (readable while D1 is down), the count of runs filed from
// error reports from D1. A database that can't be read makes that one check
// fail; the others still answer, so an outage shows instead of hiding them.
import { ALERT_RUN_DAYS, alertHealth, type AlertHealth } from "../models/alert-health.ts";
import { ERROR_TRIAGE_JOB } from "../models/error-reports.ts";
import { reportError } from "../observability.ts";
import type { AlertStateRepo } from "../repositories/alert-state.ts";
import type { MirrorRepo } from "../repositories/mirror.ts";

export interface AlertHealthDeps {
  sentryConfigured: boolean;
  outageConfigured: boolean;
  state: AlertStateRepo;
  runs: () => MirrorRepo["runs"];
  now: Date;
}

export async function readAlertHealth(deps: AlertHealthDeps): Promise<AlertHealth> {
  const since = new Date(deps.now.getTime() - ALERT_RUN_DAYS * 86400 * 1000).toISOString();
  const [sentryLastDelivery, outageLastSent, alertRuns] = await Promise.all([
    deps.state.last("sentry"),
    deps.state.last("outage"),
    (async () => {
      try {
        return await deps.runs().jobSince(ERROR_TRIAGE_JOB, since);
      } catch (error) {
        reportError(error, "alert health");
        return null;
      }
    })(),
  ]);
  return alertHealth({
    sentryConfigured: deps.sentryConfigured,
    sentryLastDelivery,
    outageConfigured: deps.outageConfigured,
    outageLastSent,
    alertRuns,
    now: deps.now,
  });
}
