// Every MCP tool's real output matches the outputSchema it declares. The server checks
// structuredContent against the Zod schema after the operation has already parsed it once,
// and the client checks it again against the JSON Schema it got from tools/list, so a schema
// that changes its own output, or whose JSON Schema disagrees with the Zod one, makes the call
// fail even though its write landed. This calls every registered tool over a real MCP client,
// on a back office with data in it (runs with memory activity, briefs with chart and feed blocks,
// costs, exchanges), and fails if any tool is left out. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { base, fetchFromWorker, startWorker, type TestWorker } from "../support/worker-harness.ts";
import { grant } from "../support/grant.ts";
import { registry } from "../../worker/src/services/index.ts";

async function connect(w: TestWorker, token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
    fetch: (url, init) =>
      fetchFromWorker(w)(url, {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${token}` },
      }),
  });
  const client = new Client({ name: "output-schema-test", version: "1.0.0" });
  await client.connect(transport);
  const listed = (await client.listTools()).tools;
  const tools = new Set(listed.map((tool) => tool.name));
  return { client, tools, listed };
}

const days = (n: number, start = 100) =>
  Array.from({ length: n }, (_, i) => {
    const c = start + i;
    return { t: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), o: c - 0.5, h: c + 1, l: c - 1, c };
  });

const blocks = [
  {
    type: "chart",
    key: "watch",
    title: "Example watchlist",
    caption: "Two example symbols.",
    series: [
      {
        symbol: "AAA",
        name: "Example Index Fund",
        unit: "USD",
        source: { name: "Example Quotes", url: "https://example.com/q" },
        points: days(30),
      },
      { symbol: "BBB", source: { name: "Example Quotes" }, points: days(30, 50).map(({ t, c }) => ({ t, c })) },
    ],
    annotations: [{ t: "2026-01-03", symbol: "AAA", label: "Example event" }],
    asOf: "2026-02-01T14:00:00.000Z",
  },
  {
    type: "feed",
    key: "reading",
    title: "Example reading",
    items: [
      {
        key: "a1",
        title: "An example article",
        url: "https://example.com/a1",
        kind: "article",
        source: "Example Times",
        topic: "markets",
        why: "An example of why it matters.",
        minutes: 6,
        symbols: ["AAA"],
        publishedAt: "2026-02-01T09:00:00.000Z",
      },
    ],
  },
];

const Text = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
});
/** A result's output: its structured content (a view tool's text is words, not JSON), else its JSON text. */
const json = (result: unknown): Record<string, unknown> => {
  const parsed = Text.parse(result);
  if (parsed.structuredContent) return parsed.structuredContent;
  const text = parsed.content[0]?.text ?? "{}";
  return z.record(z.string(), z.unknown()).parse(JSON.parse(text));
};
const pick = (value: unknown, ...path: string[]): unknown => {
  let at = value;
  for (const key of path) at = z.record(z.string(), z.unknown()).parse(at)[key];
  return at;
};
const str = (value: unknown) => z.string().parse(value);
const num = (value: unknown) => z.number().parse(value);

test("every MCP tool's output matches its declared outputSchema, on a back office with data in it", async (t) => {
  const w = await startWorker({ AGENT_DECISIONS: "on" }, { memoryMode: "approve" });
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const kit = await connect(w, (await w.kitToken()).accessToken);
  const owner = await connect(w, await grant(w, cookie, ["mirror:read", "mirror:write", "mirror:delete"], `${base}/mcp`));
  t.after(async () => {
    await kit.client.close();
    await owner.client.close();
  });

  for (const [name, routines] of [
    ["gtm", []],
    ["spare", []],
    ["routine", [{ name: "morning", cadenceHours: 24, prompt: "The morning digest." }]],
  ] as const) {
    const saved = await w.request(`/v1/mirror/agents/${name}`, {
      method: "PUT",
      headers: { cookie, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ description: `The ${name} department.`, prompt: `You are ${name}.`, routines }),
    });
    assert.equal(saved.status, 200);
  }

  const called = new Set<string>();
  const failures: string[] = [];
  /** Calls a tool on whichever client lists it; a thrown error or isError result is a failure. */
  const call = async (name: string, args: Record<string, unknown>) => {
    called.add(name);
    const { client } = kit.tools.has(name) ? kit : owner;
    try {
      const result = await client.callTool({ name, arguments: args });
      if (result.isError) failures.push(`${name}: ${JSON.stringify(result.content).slice(0, 600)}`);
      return json(result);
    } catch (error) {
      failures.push(`${name}: ${error instanceof Error ? error.message.slice(0, 600) : String(error)}`);
      return {};
    }
  };

  // Runs with memory activity: a department job, filed first, recalling and writing under its run id.
  const run = str(
    pick(await call("report_run", { agent: "gtm", status: "running", job: "launch-plan", summary: "A synthetic job." }), "run", "id"),
  );
  const sessionId = "synthetic-session";
  await call("recall", { namespaces: ["gtm", "global"], as: "gtm", runId: run, q: "synthetic", recent: 3, sessionId });
  const remembered = await call("remember", { namespace: "gtm", type: "fact", body: "A synthetic fact.", as: "gtm", runId: run });
  const memoryId = str(pick(remembered, "memory", "id"));
  const updated = await call("update_memory", {
    id: memoryId,
    expectedVersion: num(pick(remembered, "memory", "version")),
    body: "A synthetic fact, revised.",
    as: "gtm",
    runId: run,
  });
  await call("log_missed", { what: "A synthetic gap.", reason: "Nothing covered it.", namespace: "gtm", as: "gtm", runId: run });
  await call("propose_change", { kind: "memory", namespace: "global", payload: { type: "rule", body: "A synthetic rule." }, runId: run });
  await call("publish_brief", {
    runId: run,
    as: "gtm",
    kind: "digest",
    title: "A synthetic digest",
    body: "The readable text.",
    items: [{ key: "i1", title: "An item", url: "https://example.com/i1", source: { type: "news", name: "Example Times" } }],
    blocks,
  });
  await call("publish_brief", {
    runId: run,
    as: "gtm",
    kind: "queue",
    title: "A synthetic queue",
    body: "Counts only.",
    items: [{ key: "q1", title: "Emails filed", app: "mail", tier: "fyi", count: 3 }],
  });
  // A draft, revised once, then read.
  const drafted = await call("save_draft", {
    title: "A synthetic draft",
    status: "rough",
    body: "The rough text.",
    tags: ["blog"],
    link: "https://example.com/draft",
    as: "gtm",
    runId: run,
  });
  const draftId = str(pick(drafted, "draft", "id"));
  await call("save_draft", { id: draftId, expectedVersion: 1, status: "final", note: "Finished.", as: "gtm", runId: run });
  await call("list_drafts", { tag: "blog" });
  await call("get_draft", { id: draftId });
  await call("get_draft", { id: draftId, version: 1 });
  // A view of the owner's own, made, listed and removed.
  const viewed = await call("save_view", {
    name: "example-view",
    definition: {
      title: "Example view",
      parts: [
        { type: "drafts", tags: ["blog"] },
        { type: "links", links: [{ title: "A page", url: "https://example.com/page" }] },
      ],
    },
    as: "gtm",
    runId: run,
  });
  await call("list_views", {});
  await call("remove_view", { name: "example-view", expectedVersion: num(pick(viewed, "view", "version")), as: "gtm", runId: run });
  await call("report_run", {
    id: run,
    agent: "gtm",
    status: "needs_decision",
    needsDecision: "A synthetic question?",
    usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1, costUsd: 0.01, model: "example-model" },
  });
  await call("list_runs", {});
  await call("list_runs", { activity: true });
  await call("list_runs", { activity: true, openDecisions: true });
  await call("list_runs", { ids: [run], activity: true });
  await call("list_briefs", {});
  await call("list_briefs", { runId: run });
  await call("get_item_context", { kind: "run", id: run });
  // The owner page's views, while a run waits on the owner and briefs are in.
  await call("show_needs_you", {});
  await call("show_today", {});
  await call("show_brief", {});
  await call("show_brief", { which: "morning" });
  await call("answer_run", { id: run, answer: "Yes, go ahead.", note: "The owner said go ahead.", status: "done" });

  // Memory, inbox, departments.
  await call("list_memories", {});
  await call("list_memory_log", {});
  const inbox = await call("list_inbox", {});
  const items = z.array(z.object({ id: z.string() })).parse(pick(inbox, "items"));
  const firstInbox = items[0];
  assert.ok(firstInbox, "the proposal waits in the inbox");
  await call("get_item_context", { kind: "inbox", id: firstInbox.id });
  await call("decide_inbox", { ids: [firstInbox.id], decision: "approve", note: "The owner approved it." });
  await call("list_agents", {});
  await call("save_agent", { name: "gtm", description: "The gtm department, revised." });
  await call("get_persona", {});
  const asked = await call("ask_department", { to: "routine", question: "What is due?", as: "gtm", runId: run });
  const exchangeId = str(pick(asked, "exchange", "id"));
  await call("answer_department", { exchangeId, answer: "The morning digest.", as: "routine" });
  await call("list_exchanges", {});
  await call("get_item_context", { kind: "exchange", id: exchangeId });
  await call("list_due", {});

  // Signals, events, spend, integrations, metrics.
  await call("log_signal", { source: "example", metric: "synthetic.count", value: 3, note: "A synthetic signal." });
  await call("list_signals", {});
  const events = await call("list_events", {});
  const eventIds = z
    .array(z.object({ id: z.string() }))
    .parse(pick(events, "events"))
    .map((e) => e.id);
  await call("mark_events_processed", { ids: eventIds.length ? eventIds.slice(0, 5) : ["no-such-event"] });
  const cost = await call("save_cost", { name: "Example service", kind: "subscription", amountUsd: 12, cadence: "monthly" });
  await call("spend_summary", {});
  await call("end_cost", { id: str(pick(cost, "cost", "id")) });
  await call("list_integrations", {});
  await call("mirror_metrics", {});
  await call("mirror_metrics", { coverage: true });
  await call("report_feedback", {
    kind: "friction",
    area: "docs",
    title: "A synthetic report",
    body: "Nothing is sent from a local copy.",
  });

  // The default mode's outputs: a change applied at once, and one the owner turned down before, dropped.
  const declined = { kind: "memory", namespace: "global", payload: { type: "rule", body: "A synthetic rule, turned down." } };
  const waiting = await call("propose_change", declined);
  await call("decide_inbox", { ids: [str(pick(waiting, "item", "id"))], decision: "reject", note: "The owner said no." });
  const switched = await w.request("/v1/mirror/memory-mode", {
    method: "POST",
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: JSON.stringify({ mode: "auto" }),
  });
  assert.equal(switched.status, 200);
  assert.equal(pick(await call("propose_change", declined), "item", "status"), "dropped");
  const applied = await call("propose_change", {
    kind: "memory",
    namespace: "global",
    payload: { type: "rule", body: "A synthetic rule, applied." },
  });
  assert.equal(pick(applied, "item", "status"), "applied");
  const agentApplied = await call("save_agent", { name: "gtm", description: "The gtm department, applied." });
  assert.equal(pick(agentApplied, "agent", "description"), "The gtm department, applied.");

  // Removals last.
  await call("forget_memory", { id: memoryId, expectedVersion: num(pick(updated, "memory", "version")), as: "gtm" });
  await call("remove_agent", { name: "spare" });

  assert.deepEqual(failures, [], failures.join("\n"));
  const every = registry.operations.flatMap((op) => (op.mcp ? [op.mcp.name] : [])).sort();
  assert.deepEqual([...called].sort(), every, "every MCP tool is called here; add a call for a new tool");
  for (const name of every) assert.ok(kit.tools.has(name) || owner.tools.has(name), `${name} is listed to a caller`);
});

/** Every place a JSON Schema closes an object. */
const closedAt = (schema: unknown, path = "$"): string[] =>
  Array.isArray(schema)
    ? schema.flatMap((item, i) => closedAt(item, `${path}[${i}]`))
    : typeof schema === "object" && schema !== null
      ? Object.entries(schema).flatMap(([key, value]) =>
          key === "additionalProperties" && value === false ? [path] : closedAt(value, `${path}.${key}`),
        )
      : [];

test("advertised output schemas stay open, so a field a later deploy adds never fails a session that cached tools/list", async (t) => {
  const w = await startWorker({ AGENT_DECISIONS: "on" }, { memoryMode: "approve" });
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const kit = await connect(w, (await w.kitToken()).accessToken);
  const owner = await connect(w, await grant(w, cookie, ["mirror:read", "mirror:write", "mirror:delete"], `${base}/mcp`));
  t.after(async () => {
    await kit.client.close();
    await owner.client.close();
  });
  const closed = [...kit.listed, ...owner.listed].flatMap((tool) => closedAt(tool.outputSchema).map((at) => `${tool.name} ${at}`));
  assert.deepEqual(closed, []);
  // Input schemas are the caller's to satisfy, so they stay as Zod writes them.
  assert.ok(
    kit.listed.some((tool) => closedAt(tool.inputSchema).length > 0),
    "input schemas are unchanged",
  );
});
