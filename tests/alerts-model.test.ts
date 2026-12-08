// Outage alerts: only server failures alert, the reason is read from D1's own
// refusal (wrapped or not), the alert carries fixed words, numbers and times
// only, and the same failure within a window is one alert.
import test from "node:test";
import assert from "node:assert/strict";
import { ALERT_WINDOW_MS, OutageAlert, alertKey, alertTarget, isD1DailyLimit, outageAlert } from "../worker/src/models/alerts.ts";

const NOW = new Date("2026-01-15T12:00:00Z");
const ORIGIN = "https://agents.example.com";
const LIMIT =
  "D1_ERROR: Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.";

test("only https addresses without credentials are alert targets", () => {
  assert.equal(alertTarget(undefined), null);
  assert.equal(alertTarget("  "), null);
  assert.equal(alertTarget("http://hooks.example.com/x"), null);
  assert.equal(alertTarget("https://user:pw@hooks.example.com/x"), null);
  assert.equal(alertTarget("not a url"), null);
  assert.equal(alertTarget(" https://hooks.example.com/x?token=abc "), "https://hooks.example.com/x?token=abc");
});

test("D1's daily-limit refusal is recognised directly and through wrapping errors", () => {
  assert.equal(isD1DailyLimit(new Error(LIMIT)), true);
  assert.equal(isD1DailyLimit(new Error(LIMIT.replace("read", "write"))), true);
  assert.equal(isD1DailyLimit(new Error("Failed query: select 1", { cause: new Error(LIMIT) })), true);
  assert.equal(isD1DailyLimit(new Error("D1_ERROR: no such table: memories")), false);
  assert.equal(isD1DailyLimit(LIMIT), false, "only errors count");
  assert.equal(isD1DailyLimit(undefined), false);
});

test("only server failures alert, with the route class and reason", () => {
  for (const status of [200, 401, 404, 429])
    assert.equal(outageAlert({ path: "/mcp", status, d1Limit: false, origin: ORIGIN, now: NOW }), null);
  const alert = outageAlert({ path: "/v1/mirror/runs?x=secret", status: 503, d1Limit: true, origin: ORIGIN, now: NOW });
  assert.ok(alert);
  assert.deepEqual(OutageAlert.parse(alert), alert);
  assert.equal(alert.route, "mirror");
  assert.equal(alert.reason, "d1_daily_limit");
  assert.equal(alert.status, 503);
  assert.equal(alert.at, NOW.toISOString());
  assert.doesNotMatch(JSON.stringify(alert), /secret/, "nothing from the request but its route class");
  const plain = outageAlert({ path: "/mcp", status: 500, d1Limit: false, origin: ORIGIN, now: NOW });
  assert.equal(plain?.reason, "server_error");
  assert.equal(plain?.route, "mcp");
});

test("the same failure within a window is one alert; the next window is another", () => {
  const a = { route: "mcp", status: 500, reason: "server_error" } as const;
  assert.equal(alertKey(a, NOW), alertKey(a, new Date(NOW.getTime() + 1000)));
  assert.notEqual(alertKey(a, NOW), alertKey(a, new Date(NOW.getTime() + ALERT_WINDOW_MS)));
  assert.notEqual(alertKey(a, NOW), alertKey({ ...a, status: 503 }, NOW));
  assert.notEqual(alertKey(a, NOW), alertKey({ ...a, route: "mirror" }, NOW));
});

test("an alert declares every field; anything else is refused", () => {
  const alert = outageAlert({ path: "/", status: 500, d1Limit: false, origin: ORIGIN, now: NOW });
  assert.throws(() => OutageAlert.parse({ ...alert, message: "free text" }));
});
