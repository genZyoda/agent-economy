import type { z } from "zod";
// Replay protection for retried creates and commands. A key is bound to the
// owner, the caller (website or OAuth client) and the operation; reusing it
// with a different payload is refused.
import { and, eq, gt, lte } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { idempotencyKeys as keys } from "../db/schema.ts";
import { AppError } from "../errors.ts";

const RETENTION_MS = 24 * 3600 * 1000;
const encoder = new TextEncoder();

/** A JSON-shaped request: what an operation's validated input looks like. */
export type Json = string | number | boolean | null | undefined | readonly Json[] | { readonly [key: string]: Json };

// The same request always hashes the same, whatever its key order.
const stable = (value: Json): Json =>
  Array.isArray(value)
    ? value.map(stable)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, v]) => [k, stable(v)]),
        )
      : value;

export async function requestHash(value: Json) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(stable(value))));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface IdempotencyService {
  run<T>(operation: string, key: string | undefined, request: Json, schema: z.ZodType<T>, perform: () => Promise<T>): Promise<T>;
  // A stable record ID for a create retried with the same key.
  derivedId(operation: string, key: string): Promise<string>;
}

export function idempotency(db: Database, ownerId: string, caller: string): IdempotencyService {
  return {
    async run(operation, key, request, schema, perform) {
      if (!key) return perform();
      const hash = await requestHash(request);
      const now = Date.now();
      const [existing] = await db
        .select({ requestHash: keys.requestHash, response: keys.response })
        .from(keys)
        .where(
          and(
            eq(keys.ownerId, ownerId),
            eq(keys.caller, caller),
            eq(keys.operation, operation),
            eq(keys.key, key),
            gt(keys.createdAt, now - RETENTION_MS),
          ),
        );
      if (existing) {
        if (existing.requestHash !== hash) throw new AppError("idempotency_mismatch");
        // The stored response is what perform() returned for this same request.
        return schema.parse(JSON.parse(existing.response));
      }
      const result = schema.parse(await perform());
      const record = { requestHash: hash, response: JSON.stringify(result), createdAt: now };
      await db.batch([
        db.delete(keys).where(and(eq(keys.ownerId, ownerId), lte(keys.createdAt, now - RETENTION_MS))),
        db
          .insert(keys)
          .values({ ownerId, caller, operation, key, ...record })
          .onConflictDoUpdate({ target: [keys.ownerId, keys.caller, keys.operation, keys.key], set: record }),
      ]);
      return result;
    },
    async derivedId(operation, key) {
      return (await requestHash({ ownerId, caller, operation, key })).slice(0, 32);
    },
  };
}
