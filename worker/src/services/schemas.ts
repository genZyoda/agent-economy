// Shared request/response schemas. The same objects drive runtime validation,
// OpenAPI documents and MCP tool schemas.
import { z } from "@hono/zod-openapi";
import { AppError } from "../errors.ts";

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
