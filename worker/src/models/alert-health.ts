// The alert health signal: whether each path that brings a failure to an
// agent is set up, and when it last worked. A monitor the owner runs (their
// own fleet view, say) reads it with a token of its own. Only yes/no, fixed
// words, counts and times: nothing an alert, a delivery or a run said.
import { z } from "zod";

/** How far back the count of runs filed from error reports looks. */
export const ALERT_RUN_DAYS = 7;

export const ALERT_HEALTH_DETAILS = [
  "not configured",
  "configured, nothing received yet",
  "receiving",
  "configured, nothing sent yet",
  "sending",
  "database unavailable",
  "none filed",
  "filed",
] as const;

export const AlertHealthCheck = z.strictObject({
  name: z.enum(["sentry-webhook", "outage-path", "alert-runs"]),
  ok: z.boolean(),
  lastEventAt: z.iso.datetime().nullable(),
  detail: z.enum(ALERT_HEALTH_DETAILS),
  count: z.number().int().min(0).optional(),
});
export type AlertHealthCheck = z.infer<typeof AlertHealthCheck>;

export const AlertHealth = z.strictObject({
  checkedAt: z.iso.datetime(),
  checks: z.array(AlertHealthCheck),
});
export type AlertHealth = z.infer<typeof AlertHealth>;

export interface AlertHealthInput {
  /** Whether the Sentry webhook secret is stored. */
  sentryConfigured: boolean;
  /** The last Sentry delivery with a valid signature. */
  sentryLastDelivery: string | null;
  /** Whether a usable outage alert address is stored. */
  outageConfigured: boolean;
  /** The last outage alert a receiver took. */
  outageLastSent: string | null;
  /** Runs filed from error reports in the last ALERT_RUN_DAYS days, or null when the database couldn't be read. */
  alertRuns: { count: number; latestStartedAt: string | null } | null;
  now: Date;
}

export function alertHealth(input: AlertHealthInput): AlertHealth {
  const sentry: AlertHealthCheck = {
    name: "sentry-webhook",
    ok: input.sentryConfigured,
    lastEventAt: input.sentryLastDelivery,
    detail: !input.sentryConfigured ? "not configured" : input.sentryLastDelivery ? "receiving" : "configured, nothing received yet",
  };
  const outage: AlertHealthCheck = {
    name: "outage-path",
    ok: input.outageConfigured,
    lastEventAt: input.outageLastSent,
    detail: !input.outageConfigured ? "not configured" : input.outageLastSent ? "sending" : "configured, nothing sent yet",
  };
  const runs: AlertHealthCheck = input.alertRuns
    ? {
        name: "alert-runs",
        ok: true,
        lastEventAt: input.alertRuns.latestStartedAt,
        detail: input.alertRuns.count > 0 ? "filed" : "none filed",
        count: input.alertRuns.count,
      }
    : { name: "alert-runs", ok: false, lastEventAt: null, detail: "database unavailable" };
  return { checkedAt: input.now.toISOString(), checks: [sentry, outage, runs] };
}
