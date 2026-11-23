// What the Worker records when something fails. Cloudflare Workers Logs (on by
// default in wrangler.jsonc) keeps these lines in your own account; nothing is
// sent to any third party. Only the error's name and where it happened are
// logged, never request bodies, memory text or credentials.
import { AppError } from "./errors.ts";

/** Logs an unexpected failure and returns the AppError to answer with. AppErrors are expected, so they aren't logged. */
export function reportError(error: unknown, where: string): AppError {
  if (error instanceof AppError) return error;
  console.error(`${where} failed`, error instanceof Error ? error.name : "unknown");
  return new AppError("internal");
}

/** Logs an OAuth protocol failure the library reported, by category and reason only. */
export function reportOAuthError(failure: { code: string; status: number; category: string; reason: string }) {
  if (failure.status >= 500) console.error("oauth failed", failure.code, failure.category, failure.reason);
}
