// The Worker's one error type. Every failure a caller can see is an AppError:
// a stable code, its HTTP status and a default message are defined once here,
// so throwing an error is one line and every response has the same shape:
//   { "error": { "code": "not_found", "message": "…", "details"?: { … } } }
import { z } from "@hono/zod-openapi";
import { ERRORS, ERROR_CODES, type ErrorCode } from "./error-codes.ts";
import type { Permission } from "./ops/permissions.ts";

export { ERROR_CODES, isErrorCode, type ErrorCode } from "./error-codes.ts";

/** Structural details safe to show any caller. Never input values or stack traces. */
export interface ErrorDetails {
  requiredPermissions?: Permission[];
  issues?: { path: string; message: string }[];
  currentVersion?: number;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details?: ErrorDetails;

  /** `message` defaults to the code's standard message. */
  constructor(code: ErrorCode, message: string = ERRORS[code].message, details?: ErrorDetails) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.details = details;
  }

  get status(): number {
    return ERRORS[this.code].status;
  }

  toJSON() {
    return { code: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) };
  }

  /** This error as a JSON response, with any extra headers (e.g. WWW-Authenticate). */
  toResponse(headers: HeadersInit = {}): Response {
    const all = new Headers(headers);
    all.set("Content-Type", "application/json");
    return new Response(JSON.stringify({ error: this.toJSON() }), { status: this.status, headers: all });
  }

  /** Wraps anything thrown into an AppError. Unknown errors become `internal` without leaking their message. */
  static from(error: unknown): AppError {
    return error instanceof AppError ? error : new AppError("internal");
  }

  static notFound(what = "That record") {
    return new AppError("not_found", `${what} was not found.`);
  }

  static conflict(currentVersion: number, message?: string) {
    return new AppError("conflict", message, { currentVersion });
  }

  static invalid(message?: string, issues?: ErrorDetails["issues"]) {
    return new AppError("invalid_input", message, issues ? { issues } : undefined);
  }

  static forbidden(message?: string) {
    return new AppError("forbidden", message);
  }
}

/** The error body in the OpenAPI document and SDK types. */
export const ErrorBodySchema = z
  .object({
    error: z.object({
      code: z.enum(ERROR_CODES),
      message: z.string(),
      details: z
        .object({
          requiredPermissions: z.array(z.string()).optional(),
          issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
          currentVersion: z.number().optional(),
        })
        .optional(),
    }),
  })
  .openapi("Error");

const describe: Partial<Record<number, string>> = {
  400: "Invalid input or ambiguous credentials",
  401: "Missing, expired or invalid credentials",
  403: "Credentials lack the required permission",
  404: "Not found",
  409: "The record changed since it was read",
};

/** OpenAPI response entries for the error statuses an operation can return. */
export const errorResponses = Object.fromEntries(
  Object.entries(describe).map(([status, description]) => [
    status,
    { description, content: { "application/json": { schema: ErrorBodySchema } } },
  ]),
);

/** The header naming why an answer failed, when the Worker knows a fixed reason; read by the outage alert. */
export const FAILURE_REASON_HEADER = "X-Failure-Reason";

/**
 * D1 refused work because the account used up the free plan's daily rows. The allowance is per Cloudflare account,
 * so every app on it fails until midnight UTC; the answer says so and names the reason in its headers.
 */
export class D1DailyLimitError extends AppError {
  constructor() {
    super("unavailable", "The database's free daily allowance is used up. It comes back at midnight UTC.");
    this.name = "D1DailyLimitError";
  }

  override toResponse(headers: HeadersInit = {}): Response {
    const all = new Headers(headers);
    all.set(FAILURE_REASON_HEADER, "d1_daily_limit");
    return super.toResponse(all);
  }
}
