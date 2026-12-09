// Outage alerts: when this Worker answers a request with a server error, it can
// tell an address the owner chose (ALERT_WEBHOOK_URL), so an agent starts on
// it at once instead of the owner noticing first. The alert is posted straight
// from the Worker without touching D1, so it still goes out when the database
// is the thing that's down (the free plan's daily allowance, say). The rules
// here are pure: whether to alert, what the alert says, and how often. An alert
// carries fixed words, numbers and a time, never anything a request contained.
import { z } from "zod";
import { failureKind, FAILURE_KINDS, isServerFailure } from "./telemetry.ts";

/** The header carrying the alert's signature, `sha256=<hex HMAC of the body>`, when ALERT_WEBHOOK_SECRET is set. */
export const ALERT_SIGNATURE_HEADER = "x-agent-economy-signature";

/** At most one alert per route class, status and reason within this window, per Worker instance and data centre. */
export const ALERT_WINDOW_MS = 30 * 60_000;

/** Why a request failed, as far as the Worker can tell without reading what it carried. */
export const ALERT_REASONS = ["d1_daily_limit", "server_error"] as const;
export type AlertReason = (typeof ALERT_REASONS)[number];

export const OutageAlert = z.strictObject({
  /** Which back office: always this one. A receiver may hear from other apps too. */
  source: z.literal("agent-economy"),
  kind: z.literal("server_failure"),
  /** A stable id for this alert window, so a receiver can drop a repeat. */
  id: z.string().regex(/^[a-z0-9_:-]{1,120}$/),
  status: z.number().int().min(500).max(599),
  route: z.enum(FAILURE_KINDS),
  reason: z.enum(ALERT_REASONS),
  /** The back office's address, so the agent knows which copy to look at. */
  origin: z.string().url(),
  at: z.string().datetime(),
});
export type OutageAlert = z.infer<typeof OutageAlert>;

/**
 * The address alerts go to, or null when there isn't one: unset, not https, or carrying a user name or password in the
 * URL. Only https leaves the Worker.
 */
export function alertTarget(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

const D1_DAILY_LIMIT = /exceeded D1's free tier daily row (read|write) limit/i;

/**
 * Whether an error is D1 refusing work because the account used up the free plan's daily rows. The allowance is per
 * Cloudflare account, so every app on it fails together until midnight UTC. Drizzle wraps D1's error, so its causes are
 * read too.
 */
export function isD1DailyLimit(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if (D1_DAILY_LIMIT.test(current.message)) return true;
    current = current.cause;
  }
  return false;
}

/** The window an alert belongs to: the same failure within it is one alert. */
export function alertKey(alert: Pick<OutageAlert, "route" | "status" | "reason">, now: Date): string {
  const window = Math.floor(now.getTime() / ALERT_WINDOW_MS);
  return `${alert.route}:${alert.status}:${alert.reason}:${window}`;
}

/** The alert for an answer, or null when the answer isn't a server failure. */
export function outageAlert(input: {
  path: string;
  status: number;
  /** The answer's X-Failure-Reason header, if it had one. */
  failureReason: string | null;
  origin: string;
  now: Date;
}): OutageAlert | null {
  if (!isServerFailure(input.status)) return null;
  const route = failureKind(input.path);
  const reason: AlertReason = input.failureReason === "d1_daily_limit" ? "d1_daily_limit" : "server_error";
  return OutageAlert.parse({
    source: "agent-economy",
    kind: "server_failure",
    id: alertKey({ route, status: input.status, reason }, input.now),
    status: input.status,
    route,
    reason,
    origin: input.origin,
    at: input.now.toISOString(),
  });
}
