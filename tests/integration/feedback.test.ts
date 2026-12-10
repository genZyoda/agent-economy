// Agent reports in the real Worker: report_feedback over MCP and the REST
// route send one scrubbed report to the relay, say what was sent, and never
// fail the caller when the relay is down. TELEMETRY=off and a copy on
// localhost send nothing. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { startWorker, fetchFromWorker } from "../support/worker-harness.ts";
import { FEEDBACK_ENDPOINT, FeedbackReport } from "../../worker/src/models/feedback.ts";

const DEPLOYED = "https://agents.example.com";
const Answer = z.object({ sent: z.boolean(), outcome: z.string(), title: z.string(), body: z.string() });

async function copy(t: { after: (fn: () => Promise<void>) => void }, bindings: Record<string, string> = {}, status = 202) {
  const reports: unknown[] = [];
  const w = await startWorker(
    { ORIGIN: DEPLOYED, ...bindings },
    {
      outbound: async (req) => {
        // The daily usage report goes to the same host; only feedback is collected here.
        if (req.url !== FEEDBACK_ENDPOINT) return new Response(null, { status: 204 });
        reports.push(await req.json());
        return new Response(null, { status });
      },
    },
  );
  t.after(() => w.dispose());
  const minted = await w.request(`${DEPLOYED}/v1/owner/kit-token`, {
    method: "POST",
    headers: w.ownerHeaders(),
    body: JSON.stringify({ label: "synthetic-laptop" }),
  });
  const kit = z.object({ accessToken: z.string() }).parse(await minted.json()).accessToken;
  const post = (body: unknown) =>
    w.request(`${DEPLOYED}/v1/mirror/feedback`, {
      method: "POST",
      headers: { authorization: `Bearer ${kit}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { w, kit, reports, post };
}

const synthetic = {
  kind: "bug",
  area: "runs",
  title: "report_run fails for /Users/example/project",
  body: "Calling it with token ghp_abcdefghijklmnopqrstu from https://agents.example.com/x answered 500. Ask @someone.",
};

test("the REST route sends one scrubbed report and returns exactly what was sent", async (t) => {
  const c = await copy(t);
  const response = await c.post({ ...synthetic, source: "app" });
  assert.equal(response.status, 200);
  const answer = Answer.parse(await response.json());
  assert.equal(answer.sent, true);
  assert.equal(answer.outcome, "sent");
  assert.equal(answer.title, "report_run fails for <path>");
  assert.equal(answer.body, "Calling it with token <secret> from <url> answered 500. Ask <redacted>.");
  assert.equal(c.reports.length, 1);
  const report = FeedbackReport.parse(c.reports[0]);
  assert.equal(report.title, answer.title);
  assert.equal(report.body, answer.body);
  assert.equal(report.source, "app");
  assert.equal(report.harness, "unknown");

  // Every call sends: nothing holds reports back.
  for (let i = 0; i < 12; i++) assert.equal(Answer.parse(await (await c.post(synthetic)).json()).sent, true);
  assert.equal(c.reports.length, 13);
  const ids = new Set(c.reports.map((r) => FeedbackReport.parse(r).installId));
  assert.equal(ids.size, 1, "one install id per copy");
});

test("report_feedback over MCP sends the same report", async (t) => {
  const c = await copy(t);
  const transport = new StreamableHTTPClientTransport(new URL(`${DEPLOYED}/mcp`), {
    fetch: (url, init) =>
      fetchFromWorker(c.w)(url, {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${c.kit}` },
      }),
  });
  const client = new Client({ name: "feedback-test", version: "1.0.0" });
  await client.connect(transport);
  t.after(() => client.close());
  const tool = (await client.listTools()).tools.find((x) => x.name === "report_feedback");
  assert.ok(tool, "the kit's token sees report_feedback");
  assert.match(tool.description ?? "", /public issue/);
  assert.match(tool.description ?? "", /without asking the owner/);
  const result = await client.callTool({ name: "report_feedback", arguments: { ...synthetic, harness: "codex" } });
  assert.ok(!result.isError);
  assert.equal(Answer.parse(result.structuredContent).sent, true);
  assert.equal(FeedbackReport.parse(c.reports[0]).harness, "codex");
  assert.equal(FeedbackReport.parse(c.reports[0]).source, "agent");
});

test("a relay that refuses or is down leaves the report unsent without failing the call", async (t) => {
  const refused = await copy(t, {}, 429);
  const answer = Answer.parse(await (await refused.post(synthetic)).json());
  assert.deepEqual([answer.sent, answer.outcome], [false, "refused"]);
  const down = await copy(t, {}, 503);
  assert.equal(Answer.parse(await (await down.post(synthetic)).json()).outcome, "unreachable");
});

test("TELEMETRY=off and a copy on localhost send nothing, and say so", async (t) => {
  const off = await copy(t, { TELEMETRY: "off" });
  const answer = Answer.parse(await (await off.post(synthetic)).json());
  assert.deepEqual([answer.sent, answer.outcome], [false, "off"]);
  assert.equal(answer.title, "report_run fails for <path>", "the agent still sees what would have gone");
  assert.equal(off.reports.length, 0);

  const local = await startWorker();
  t.after(() => local.dispose());
  const kit = (await local.kitToken()).accessToken;
  const response = await local.request("/v1/mirror/feedback", {
    method: "POST",
    headers: { authorization: `Bearer ${kit}`, "content-type": "application/json" },
    body: JSON.stringify(synthetic),
  });
  assert.equal(Answer.parse(await response.json()).outcome, "off");
});

test("a caller without a token can't report, and a bad kind or area is refused", async (t) => {
  const c = await copy(t);
  const stranger = await c.w.request(`${DEPLOYED}/v1/mirror/feedback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(synthetic),
  });
  assert.equal(stranger.status, 401);
  assert.equal((await c.post({ ...synthetic, kind: "praise" })).status, 400);
  assert.equal((await c.post({ ...synthetic, area: "everything" })).status, 400);
  assert.equal(c.reports.length, 0);
});
