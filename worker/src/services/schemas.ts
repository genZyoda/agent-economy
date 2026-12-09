// Shared request/response schemas. The same objects drive runtime validation,
// OpenAPI documents and MCP tool schemas.
import { z } from "@hono/zod-openapi";
import { AppError } from "../errors.ts";
import { isThreadUrl } from "../models/departments.ts";
import { AGENT_NAME_PATTERN, NAMESPACE_PATTERN, canonicalNamespace } from "../models/mirror.ts";

export const RecordId = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,80}$/, "Use 1-80 letters, numbers, dashes or underscores.")
  .openapi({ example: "b4c1e2f0-3a1d-4c55-9a51-1f2e3d4c5b6a" });

export const Timestamp = z.string().openapi({ example: "2026-10-20T16:00:00.000Z", format: "date-time" });
export const Version = z.coerce
  .number()
  .int()
  .min(1)
  .describe("The version you last read. The change is refused if the record has changed since.");

export const IdempotencyKey = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,100}$/, "Use 8-100 letters, numbers or . _ : -")
  .describe("Optional. Retrying with the same key returns the original result instead of repeating the change.");

// Query strings arrive as text; MCP sends real booleans. Accept both.
export const Flag = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]);
export const Limit = z.coerce.number().int().min(1).max(200).default(50);
export const Cursor = z.string().max(200).describe("Pass nextCursor from the previous page.");

export function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const { o } = z
      .object({ o: z.number().int().min(0).max(100000) })
      .parse(JSON.parse(atob(cursor.replaceAll("-", "+").replaceAll("_", "/"))));
    return o;
  } catch {}
  throw new AppError("invalid_input", "That page cursor is not valid.", { issues: [{ path: "cursor", message: "Invalid cursor." }] });
}
export const encodeCursor = (offset: number) =>
  btoa(JSON.stringify({ o: offset }))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

/** Lowercase names such as global, self, research or repo:my-app. */
export const Namespace = z
  .string()
  .trim()
  .toLowerCase()
  .regex(NAMESPACE_PATTERN, "Use a lowercase name such as global, self, research or repo:my-app.")
  .openapi({ example: "global" });
/** A namespace something is saved into: repo: names take the form the session-start hook loads, so a save never lands where nothing reads it. */
export const StoredNamespace = Namespace.overwrite(canonicalNamespace);
export const AgentName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(AGENT_NAME_PATTERN, "Use a short lowercase name such as research or writing.");

/**
 * The department a caller declares it is acting as. A declared identity, a guardrail rather than authentication:
 * every agent on a machine shares one kit token. "employee-0" (or leaving it out) means Employee 0.
 */
export const As = AgentName.describe(
  'The department you are acting as, e.g. "research"; leave out (or "employee-0") when you are Employee 0. A declared identity that scopes where you may write.',
);
export const SessionId = z
  .string()
  .trim()
  .max(200)
  .describe(
    "The session you are in, when you know its id (your session's starting context gives it when the engine has one): it ties this call, and the run it names, to that session.",
  );

/** An http(s) address or a T3 Code thread link (t3-thread://…). */
export const ThreadUrl = z
  .string()
  .trim()
  .max(500)
  .refine(isThreadUrl, "Use an http(s) address or a thread link your app gave you.")
  .describe("Link to the session or thread this ran in, if you have one: an http(s) address or a thread link your app gave you.");

/** Where the owner reviews what a run made: the same kinds of link as a thread, or "" to say nothing waits for review. */
export const ReviewUrl = z
  .string()
  .trim()
  .max(500)
  .refine((url) => url === "" || isThreadUrl(url), "Use an http(s) address, a thread link your app gave you, or an empty string.")
  .describe(
    "The link where the owner reviews what this run made (a pull request, a preview, a draft) once it is ready for them and nothing is stuck on them. Empty clears it.",
  );
