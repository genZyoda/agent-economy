// What the Worker records when something fails. Cloudflare Workers Logs (on by
// default in wrangler.jsonc) keeps these lines in your own account; nothing is
// sent to any third party. Only the error's name and where it happened are
// logged, never request bodies, memory text or credentials.
import { AppError } from "./errors.ts";
import { isD1DailyLimit } from "./models/alerts.ts";

/** When this Worker instance last saw D1 refuse work for the day, so the outage alert can say why. */
let d1LimitSeenAt = 0;

/** Whether D1's daily-limit refusal was seen within the last `ms` in this Worker instance. */
export const d1LimitSeenWithin = (ms: number, now = Date.now()) => d1LimitSeenAt > 0 && now - d1LimitSeenAt <= ms;

/**
 * Logs an unexpected failure and returns the AppError to answer with. AppErrors are expected, so they aren't logged.
 * D1 refusing work because the account's free daily rows are used up answers 503 and says when it comes back.
 */
export function reportError(error: unknown, where: string): AppError {
  if (error instanceof AppError) return error;
  if (isD1DailyLimit(error)) {
    d1LimitSeenAt = Date.now();
    console.error(`${where} failed`, "d1 daily limit");
    return new AppError("unavailable", "The database's free daily allowance is used up. It comes back at midnight UTC.");
  }
  console.error(`${where} failed`, error instanceof Error ? error.name : "unknown");
  return new AppError("internal");
}

/** Logs an OAuth protocol failure the library reported, by category and reason only. */
export function reportOAuthError(failure: { code: string; status: number; category: string; reason: string }) {
  if (failure.status >= 500) console.error("oauth failed", failure.code, failure.category, failure.reason);
}
