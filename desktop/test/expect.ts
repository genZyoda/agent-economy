// A few expect-style helpers over node:assert, so the tests read as
// statements about the queue without pulling in a test framework.
import assert from "node:assert/strict";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function matchesObject(actual: unknown, expected: unknown): boolean {
  if (!isRecord(expected)) return Object.is(actual, expected);
  if (!isRecord(actual)) return false;
  return Object.entries(expected).every(([k, v]) => matchesObject(actual[k], v));
}

export function expect(actual: unknown) {
  return {
    toBe: (expected: unknown) => assert.strictEqual(actual, expected),
    toEqual: (expected: unknown) => assert.deepStrictEqual(actual, expected),
    toMatch: (re: RegExp) => assert.match(String(actual), re),
    toMatchObject: (expected: Record<string, unknown>) =>
      assert.ok(matchesObject(actual, expected), `expected ${JSON.stringify(actual)} to match ${JSON.stringify(expected)}`),
    toHaveLength: (n: number) => assert.strictEqual(Array.isArray(actual) ? actual.length : -1, n),
    toBeLessThan: (n: number) => assert.ok(typeof actual === "number" && actual < n, `${String(actual)} is not below ${n}`),
  };
}
