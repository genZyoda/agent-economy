// The alert health signal's wording: each check's fixed words follow from
// whether the path is set up and whether it has worked yet.
import test from "node:test";
import assert from "node:assert/strict";
import { AlertHealth, alertHealth } from "../worker/src/models/alert-health.ts";

const now = new Date("2026-12-08T12:00:00.000Z");
const at = "2026-12-08T11:00:00.000Z";

test("nothing set up says so, and a database that can't be read fails only its own check", () => {
  const health = AlertHealth.parse(
    alertHealth({ sentryConfigured: false, sentryLastDelivery: null, outageConfigured: false, outageLastSent: null, alertRuns: null, now }),
  );
  assert.equal(health.checkedAt, now.toISOString());
  assert.deepEqual(
    health.checks.map((c) => [c.name, c.ok, c.detail]),
    [
      ["sentry-webhook", false, "not configured"],
      ["outage-path", false, "not configured"],
      ["alert-runs", false, "database unavailable"],
    ],
  );
});

test("set up and working carries the last times and the count", () => {
  const health = alertHealth({
    sentryConfigured: true,
    sentryLastDelivery: at,
    outageConfigured: true,
    outageLastSent: at,
    alertRuns: { count: 3, latestStartedAt: at },
    now,
  });
  assert.deepEqual(health.checks, [
    { name: "sentry-webhook", ok: true, lastEventAt: at, detail: "receiving" },
    { name: "outage-path", ok: true, lastEventAt: at, detail: "sending" },
    { name: "alert-runs", ok: true, lastEventAt: at, detail: "filed", count: 3 },
  ]);
});

test("set up but quiet is still ok", () => {
  const health = alertHealth({
    sentryConfigured: true,
    sentryLastDelivery: null,
    outageConfigured: true,
    outageLastSent: null,
    alertRuns: { count: 0, latestStartedAt: null },
    now,
  });
  assert.deepEqual(
    health.checks.map((c) => [c.ok, c.detail]),
    [
      [true, "configured, nothing received yet"],
      [true, "configured, nothing sent yet"],
      [true, "none filed"],
    ],
  );
});
