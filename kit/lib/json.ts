// Type guards for data that enters the kit from outside (JSON files, HTTP
// responses, harness input). The kit has no runtime dependencies, so these are
// small hand-written guards rather than schemas.

/** A plain JSON object (not null, not an array). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

/** Any function: all that can be known about a callable from outside. */
export type Method = (...args: unknown[]) => unknown;

/** An object with a callable `key`, so it can be called as a method (keeping `this`). */
export function hasMethod<K extends string>(value: unknown, key: K): value is Record<K, Method> {
  return typeof value === "object" && value !== null && key in value && typeof Reflect.get(value, key) === "function";
}

/** Parses JSON text into `unknown`, for narrowing by the caller. */
export function parseJson(text: string): unknown {
  return JSON.parse(text);
}
