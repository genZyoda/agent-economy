// The daily usage report in the real Worker: after the first signed-in Mirror
// request of the day it sends one report, numbers only, to the collector,
// without holding up the response; it sends nothing for a stranger's request,
// nothing a second time that day, and nothing with TELEMETRY=off.
import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { startWorker } from "../support/worker-harness.ts";
import { DailyReport, TELEMETRY_ENDPOINT } from "../../worker/src/models/telemetry.ts";

const DEPLOYED = "https://agents.example.com";

async function copy(t: { after: (fn: () => Promise<void>) => void }, bindings: Record<string, string> = {}) {
  const sent: { url: string; body: unknown }[] = [];
  const signal: { answered: () => void } = { answered: () => undefined };
  const arrived = new Promise<void>((resolve) => (signal.answered = resolve));
  const w = await startWorker(
    { ORIGIN: DEPLOYED, ...bindings },
    {
      outbound: async (req) => {
        sent.push({ url: req.url, body: await req.json() });
        signal.answered();
        return new Response(null, { status: 204 });
      },
    },
  );
  t.after(() => w.dispose());
  const minted = await w.request(`${DEPLOYED}/v1/owner/kit-token`, {
    method: "POST",
    headers: w.ownerHeaders(),
    body: JSON.stringify({ label: "synthetic-laptop" }),
  });
  assert.equal(minted.status, 200);
  const kit = z.object({ accessToken: z.string() }).parse(await minted.json()).accessToken;
  const get = (path: string, token = kit) => w.request(`${DEPLOYED}${path}`, { headers: { authorization: `Bearer ${token}` } });
  return { w, sent, arrived, get };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

test("the first signed-in Mirror request of the day sends one numbers-only report", async (t) => {
  const c = await copy(t);
  assert.equal((await c.get("/v1/health")).status, 200);
  assert.equal((await c.get("/v1/mirror/metrics", "not-a-token")).status, 401);
  await settle();
  assert.equal(c.sent.length, 0, "neither the health check nor a stranger's request counts as use");

  assert.equal((await c.get("/v1/mirror/metrics")).status, 200);
  await c.arrived;
  assert.equal(c.sent.length, 1);
  const [first] = c.sent;
  assert.equal(first?.url, TELEMETRY_ENDPOINT);
  const report = DailyReport.parse(first?.body);
  assert.equal(report.day, new Date().toISOString().slice(0, 10));
  assert.equal(report.kind, "daily");

  assert.equal((await c.get("/v1/mirror/metrics")).status, 200);
  await settle();
  assert.equal(c.sent.length, 1, "at most once a day");
});

test("TELEMETRY=off sends nothing, and TELEMETRY_URL points the report elsewhere", async (t) => {
  const off = await copy(t, { TELEMETRY: "off" });
  assert.equal((await off.get("/v1/mirror/metrics")).status, 200);
  await settle();
  assert.equal(off.sent.length, 0);

  const elsewhere = await copy(t, { TELEMETRY_URL: "https://collector.example.org/v1/report" });
  assert.equal((await elsewhere.get("/v1/mirror/metrics")).status, 200);
  await elsewhere.arrived;
  assert.equal(elsewhere.sent[0]?.url, "https://collector.example.org/v1/report");
});
