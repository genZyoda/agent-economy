// Outage alerts in the real Worker: a server failure posts one signed alert to
// ALERT_WEBHOOK_URL without holding up the answer, a repeat within the window
// posts nothing more, and nothing goes without the setting. The database here
// has no tables, so every request that reads it fails, as when D1 is down.
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { startWorker } from "../support/worker-harness.ts";
import { ALERT_SIGNATURE_HEADER, OutageAlert } from "../../worker/src/models/alerts.ts";

const DEPLOYED = "https://agents.example.com";
const HOOK = "https://hooks.example.com/alerts/synthetic-token";
const SECRET = "synthetic-alert-secret";
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

async function broken(t: { after: (fn: () => Promise<void>) => void }, bindings: Record<string, string>, receiverStatus: number[] = []) {
  const sent: { url: string; body: string; signature: string | null }[] = [];
  const w = await startWorker(
    { ORIGIN: DEPLOYED, TELEMETRY: "off", ...bindings },
    {
      migrations: [],
      outbound: async (req) => {
        sent.push({ url: req.url, body: await req.text(), signature: req.headers.get(ALERT_SIGNATURE_HEADER) });
        return new Response(null, { status: receiverStatus.shift() ?? 202 });
      },
    },
  );
  t.after(() => w.dispose());
  const fail = () =>
    w.request(`${DEPLOYED}/v1/owner/kit-token`, {
      method: "POST",
      headers: w.ownerHeaders(),
      body: JSON.stringify({ label: "synthetic" }),
    });
  return { sent, fail };
}

test("a server failure posts one signed alert, once per window", async (t) => {
  const c = await broken(t, { ALERT_WEBHOOK_URL: HOOK, ALERT_WEBHOOK_SECRET: SECRET });
  const first = await c.fail();
  assert.ok(first.status >= 500, `expected a server failure, got ${first.status}`);
  await settle();
  assert.equal(c.sent.length, 1);
  const [delivery] = c.sent;
  assert.equal(delivery?.url, HOOK);
  const alert = OutageAlert.parse(JSON.parse(delivery?.body ?? ""));
  assert.equal(alert.status, first.status);
  assert.equal(alert.origin, DEPLOYED);
  assert.equal(alert.reason, "server_error");
  assert.equal(
    delivery?.signature,
    `sha256=${createHmac("sha256", SECRET)
      .update(delivery?.body ?? "")
      .digest("hex")}`,
  );

  assert.ok((await c.fail()).status >= 500);
  await settle();
  assert.equal(c.sent.length, 1, "the same failure within the window is one alert");
});

test("without ALERT_WEBHOOK_URL a failure posts nothing", async (t) => {
  const c = await broken(t, {});
  assert.ok((await c.fail()).status >= 500);
  await settle();
  assert.equal(c.sent.length, 0);
});

test("an http address is never posted to", async (t) => {
  const c = await broken(t, { ALERT_WEBHOOK_URL: "http://hooks.example.com/alerts" });
  assert.ok((await c.fail()).status >= 500);
  await settle();
  assert.equal(c.sent.length, 0);
});

test("a send the receiver refused is tried again on the next failure", async (t) => {
  const c = await broken(t, { ALERT_WEBHOOK_URL: HOOK }, [503]);
  assert.ok((await c.fail()).status >= 500);
  await settle();
  assert.equal(c.sent.length, 1);
  assert.ok((await c.fail()).status >= 500);
  await settle();
  assert.equal(c.sent.length, 2, "the refused alert didn't close its window");
  assert.ok((await c.fail()).status >= 500);
  await settle();
  assert.equal(c.sent.length, 2, "once taken, the window is closed");
});
