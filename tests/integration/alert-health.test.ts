// The alert health signal in the real Worker: off without its token, closed
// to any other token, and once open it shows each path's setup and when it
// last worked, including while the database is down. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { startWorker } from "../support/worker-harness.ts";
import { AlertHealth } from "../../worker/src/models/alert-health.ts";

const DEPLOYED = "https://agents.example.com";
const TOKEN = "synthetic-health-token-0123456789";
const SENTRY_SECRET = "synthetic-client-secret-0123456789";
const HOOK = "https://hooks.example.com/alerts/synthetic-token";
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

type Worker = Awaited<ReturnType<typeof startWorker>>;
const health = (w: Worker, token = TOKEN, base = "") =>
  w.request(`${base}/v1/health/alerts`, { headers: { authorization: `Bearer ${token}` } });
const check = async (w: Worker, name: string, base = "") => {
  const response = await health(w, TOKEN, base);
  assert.equal(response.status, 200);
  const found = AlertHealth.parse(await response.json()).checks.find((c) => c.name === name);
  assert.ok(found, `no ${name} check`);
  return found;
};

test("without ALERTS_HEALTH_TOKEN the route isn't there, and another token is refused", async (t) => {
  const off = await startWorker({ TELEMETRY: "off" });
  t.after(() => off.dispose());
  assert.equal((await health(off)).status, 404);

  const on = await startWorker({ TELEMETRY: "off", ALERTS_HEALTH_TOKEN: TOKEN });
  t.after(() => on.dispose());
  assert.equal((await health(on, "not-the-token")).status, 401);
  assert.equal((await on.request("/v1/health/alerts")).status, 401);
  const kit = (await on.kitToken()).accessToken;
  assert.equal((await health(on, kit)).status, 401, "a kit token doesn't open it");
});

test("with the database down it still answers, with the last outage alert sent", async (t) => {
  const w = await startWorker(
    { ORIGIN: DEPLOYED, TELEMETRY: "off", ALERTS_HEALTH_TOKEN: TOKEN, ALERT_WEBHOOK_URL: HOOK },
    { migrations: [], outbound: async () => new Response(null, { status: 202 }) },
  );
  t.after(() => w.dispose());
  assert.deepEqual(await check(w, "outage-path", DEPLOYED), {
    name: "outage-path",
    ok: true,
    lastEventAt: null,
    detail: "configured, nothing sent yet",
  });
  assert.deepEqual(await check(w, "alert-runs", DEPLOYED), {
    name: "alert-runs",
    ok: false,
    lastEventAt: null,
    detail: "database unavailable",
  });

  const failed = await w.request(`${DEPLOYED}/v1/owner/kit-token`, {
    method: "POST",
    headers: w.ownerHeaders(),
    body: JSON.stringify({ label: "synthetic" }),
  });
  assert.ok(failed.status >= 500);
  await settle();
  const outage = await check(w, "outage-path", DEPLOYED);
  assert.equal(outage.detail, "sending");
  assert.ok(outage.lastEventAt);
});

test("a signed Sentry delivery and the run it files show up", async (t) => {
  const w = await startWorker({ TELEMETRY: "off", ALERTS_HEALTH_TOKEN: TOKEN, SENTRY_WEBHOOK_SECRET: SENTRY_SECRET });
  t.after(() => w.dispose());
  await w.ownerCookie(); // signs the owner in, which sets up the owner the run belongs to
  assert.deepEqual(await check(w, "sentry-webhook"), {
    name: "sentry-webhook",
    ok: true,
    lastEventAt: null,
    detail: "configured, nothing received yet",
  });
  assert.deepEqual(await check(w, "alert-runs"), { name: "alert-runs", ok: true, lastEventAt: null, detail: "none filed", count: 0 });

  const body = JSON.stringify({
    action: "created",
    installation: { uuid: "00000000-0000-4000-8000-000000000000" },
    data: {
      issue: {
        id: "4242",
        shortId: "EXAMPLE-API-1",
        title: "TypeError: synthetic",
        culprit: "handler in src/routes/example.ts",
        level: "error",
        count: "1",
        firstSeen: "2026-12-07T10:00:00.123000Z",
        web_url: "https://example-org.sentry.io/issues/4242/",
        project: { id: "1", slug: "example-api", name: "example-api" },
      },
    },
    actor: { type: "application", id: "sentry", name: "Sentry" },
  });
  const delivered = await w.request("/v1/hooks/sentry", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sentry-hook-resource": "issue",
      "sentry-hook-signature": createHmac("sha256", SENTRY_SECRET).update(body).digest("hex"),
    },
    body,
  });
  assert.equal(delivered.status, 200);
  await settle();
  const sentry = await check(w, "sentry-webhook");
  assert.equal(sentry.detail, "receiving");
  assert.ok(sentry.lastEventAt);
  const runs = await check(w, "alert-runs");
  assert.equal(runs.detail, "filed");
  assert.equal(runs.count, 1);
});
