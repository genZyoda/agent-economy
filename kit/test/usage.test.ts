// Reading usage from each engine's own logs, with synthetic logs in a temp
// home: Claude Code counts a reply once however many lines carry it and folds
// in its subagents; Codex turns running totals into each model's share;
// OpenCode and Grok keep the cost they report; the sign-in says how a session
// was paid for; and a send remembers what it sent, so unchanged sessions
// aren't read again. Only numbers and names are sent.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { billingOf, findSessions, readSession, syncUsage, type SessionUsage } from "../lib/usage.ts";
import { fakeApi, signIn, tempHome, type RecordedRequest } from "./helpers.ts";
import { readConfig } from "../lib/config.ts";

const T0 = "2026-03-10T09:00:00.000Z";
const T1 = "2026-03-10T09:30:00.000Z";
const lines = (...values: unknown[]) => values.map((v) => JSON.stringify(v)).join("\n") + "\n";
const noEnv = {};

function claudeLogs(home: string) {
  const dir = join(home, ".claude", "projects", "-work-example-app");
  mkdirSync(join(dir, "s1", "subagents"), { recursive: true });
  const reply = (id: string, model: string, at: string, usage: Record<string, unknown>) => ({
    type: "assistant",
    timestamp: at,
    requestId: `req-${id}`,
    cwd: "/work/example-app",
    message: { id, model, role: "assistant", content: [{ type: "text", text: "conversation text never leaves" }], usage },
  });
  const usage = {
    input_tokens: 10,
    output_tokens: 20,
    cache_read_input_tokens: 300,
    cache_creation_input_tokens: 40,
    output_tokens_details: { thinking_tokens: 5 },
  };
  writeFileSync(
    join(dir, "s1.jsonl"),
    lines(
      { type: "user", timestamp: T0, cwd: "/work/example-app", message: { role: "user", content: "hello" } },
      // One reply written as two lines (one per content block) with the same usage: counted once.
      reply("m1", "claude-opus-5-5", T0, usage),
      reply("m1", "claude-opus-5-5", T0, usage),
      reply("m2", "claude-opus-5-5", T1, usage),
      reply("m3", "<synthetic>", T1, usage),
    ),
  );
  writeFileSync(
    join(dir, "s1", "subagents", "agent-a.jsonl"),
    lines(reply("m9", "claude-haiku-5-5", T1, { input_tokens: 7, output_tokens: 3 })),
  );
  writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({ oauthAccount: { planDisplayName: "Max", emailAddress: "someone@example.com" } }),
  );
}

function codexLogs(home: string) {
  const dir = join(home, ".codex", "sessions", "2026", "03", "10");
  mkdirSync(dir, { recursive: true });
  const count = (at: string, input: number, cached: number, output: number) => ({
    timestamp: at,
    type: "event_msg",
    payload: {
      type: "token_count",
      info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: 1 } },
      rate_limits: { plan_type: "pro" },
    },
  });
  writeFileSync(
    join(dir, "rollout-2026-03-10T09-00-00-c1.jsonl"),
    lines(
      { timestamp: T0, type: "session_meta", payload: { id: "codex-1", cwd: "/work/other-app", timestamp: T0 } },
      { timestamp: T0, type: "turn_context", payload: { model: "gpt-5.5", cwd: "/work/other-app" } },
      count(T0, 1000, 400, 100),
      { timestamp: T1, type: "turn_context", payload: { model: "gpt-6-sol" } },
      count(T1, 1500, 600, 160),
    ),
  );
  writeFileSync(join(home, ".codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { id_token: "secret" } }));
}

function openCodeLogs(home: string) {
  const dir = join(home, ".local", "share", "opencode", "storage", "message", "ses_1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "msg_1.json"),
    JSON.stringify({
      role: "assistant",
      modelID: "model-x",
      cost: 0.25,
      tokens: { input: 100, output: 50, reasoning: 10, cache: { read: 5, write: 0 } },
      time: { created: Date.parse(T0), completed: Date.parse(T1) },
      path: { cwd: "/work/example-app" },
    }),
  );
  writeFileSync(join(dir, "msg_0.json"), JSON.stringify({ role: "user", time: { created: Date.parse(T0) } }));
}

function grokLogs(home: string) {
  const dir = join(home, ".grok", "sessions", encodeURIComponent("/work/example-app"), "g1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "usage.json"),
    JSON.stringify({
      sessionId: "g1",
      updatedAt: T1,
      session: {
        modelUsage: { "grok-4.7-build": { inputTokens: 1000, outputTokens: 200, cachedReadTokens: 50, costUsdTicks: 25_000_000_000 } },
      },
      turns: [{ endedAt: T0 }],
    }),
  );
  writeFileSync(
    join(home, ".grok", "auth.json"),
    JSON.stringify({ "https://auth.example": { auth_mode: "oidc", refresh_token: "secret" } }),
  );
}

const rowsOf = async (home: string) => {
  const billings = billingOf(home, noEnv);
  const rows: SessionUsage[] = [];
  for (const session of findSessions(home, { env: noEnv, now: Date.parse(T1) + 86_400_000, days: 36500 }))
    rows.push(...(await readSession(session, billings)));
  return rows;
};

test("each engine's logs read as per-session, per-model totals with how they were paid for", async (t) => {
  const home = tempHome(t);
  claudeLogs(home);
  codexLogs(home);
  openCodeLogs(home);
  grokLogs(home);
  const rows = await rowsOf(home);
  const find = (harness: string, model: string) => rows.find((r) => r.harness === harness && r.model === model);

  const opus = find("claude-code", "claude-opus-5-5");
  assert.deepEqual(
    opus && [
      opus.sessionId,
      opus.inputTokens,
      opus.outputTokens,
      opus.cacheReadTokens,
      opus.cacheWriteTokens,
      opus.reasoningTokens,
      opus.billing,
      opus.plan,
      opus.project,
    ],
    ["s1", 20, 40, 600, 80, 10, "plan", "Max", "example-app"],
  );
  assert.equal(opus?.startedAt, T0);
  assert.equal(opus?.endedAt, T1);
  assert.equal(find("claude-code", "claude-haiku-5-5")?.sessionId, "s1", "a subagent's usage is its session's");
  assert.equal(find("claude-code", "<synthetic>"), undefined);

  const gpt5 = find("codex", "gpt-5.5");
  const gpt6 = find("codex", "gpt-6-sol");
  assert.deepEqual(gpt5 && [gpt5.sessionId, gpt5.inputTokens, gpt5.cacheReadTokens, gpt5.outputTokens, gpt5.billing, gpt5.plan], [
    "codex-1",
    600,
    400,
    100,
    "plan",
    "pro",
  ]);
  assert.deepEqual(
    gpt6 && [gpt6.inputTokens, gpt6.cacheReadTokens, gpt6.outputTokens],
    [300, 200, 60],
    "the growth after the switch is the new model's",
  );

  const oc = find("opencode", "model-x");
  assert.deepEqual(oc && [oc.sessionId, oc.inputTokens, oc.costUsd, oc.billing], ["ses_1", 100, 0.25, "metered"]);

  const grok = find("grok", "grok-4.7-build");
  assert.deepEqual(grok && [grok.sessionId, grok.costUsd, grok.billing, grok.project], ["g1", 2.5, "plan", "example-app"]);

  assert.doesNotMatch(JSON.stringify(rows), /conversation text|hello|secret|someone@example/);
});

test("an API key in the environment means paid per token; no sign-in means unknown", (t) => {
  const home = tempHome(t);
  assert.deepEqual(billingOf(home, noEnv), {
    claude: { billing: "unknown", plan: "" },
    codex: { billing: "unknown", plan: "" },
    grok: { billing: "unknown", plan: "" },
  });
  claudeLogs(home);
  assert.equal(billingOf(home, { ANTHROPIC_API_KEY: "sk-synthetic" }).claude.billing, "metered");
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex", "auth.json"), JSON.stringify({ auth_mode: "apikey" }));
  assert.equal(billingOf(home, noEnv).codex.billing, "metered");
});

test("Codex cached input never counts for more than the input it is part of", async (t) => {
  const home = tempHome(t);
  const dir = join(home, ".codex", "sessions", "2026", "03", "10");
  mkdirSync(dir, { recursive: true });
  const count = (input: number, cached: number) => ({
    timestamp: T1,
    type: "event_msg",
    payload: { type: "token_count", info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: 10 } } },
  });
  writeFileSync(
    join(dir, "rollout-2026-03-10T09-00-00-c2.jsonl"),
    lines(
      { timestamp: T0, type: "session_meta", payload: { id: "codex-2", cwd: "/work/other-app", timestamp: T0 } },
      { timestamp: T0, type: "turn_context", payload: { model: "gpt-5.5" } },
      count(1000, 400),
      // Cached input reported higher with no new input: nothing more to count.
      count(1000, 900),
    ),
  );
  const row = (await rowsOf(home)).find((r) => r.sessionId === "codex-2");
  assert.deepEqual(row && [row.inputTokens, row.cacheReadTokens], [600, 400]);
});

test("a log that can't be read is not remembered, so the next sync reads it again", async (t) => {
  const home = tempHome(t);
  claudeLogs(home);
  const api = await fakeApi(t, { "POST /v1/mirror/usage": () => ({ status: 200, json: { recorded: 1 } }) });
  signIn(home, api.url);
  const config = readConfig(home);
  assert.ok(config);
  const log = join(home, ".claude", "projects", "-work-example-app", "s1.jsonl");
  chmodSync(log, 0o000);
  const blocked = await syncUsage(config, home, { env: noEnv, days: 36500 });
  assert.equal(blocked.sent, 0);
  chmodSync(log, 0o600);
  const retried = await syncUsage(config, home, { env: noEnv, days: 36500 });
  assert.equal(retried.sessions, 1, "the unreadable session is read again once it can be");
  assert.ok(retried.sent > 0);
});

test("a send posts only changed sessions and remembers them; a failed send is retried next time", async (t) => {
  const home = tempHome(t);
  claudeLogs(home);
  grokLogs(home);
  let fail = false;
  const api = await fakeApi(t, {
    "POST /v1/mirror/usage": () =>
      fail ? { status: 503, json: { error: { code: "unavailable", message: "down" } } } : { status: 200, json: { recorded: 1 } },
  });
  signIn(home, api.url);
  const config = readConfig(home);
  assert.ok(config);
  const sent = (requests: RecordedRequest[]) => requests.filter((r) => r.path === "/v1/mirror/usage");

  const first = await syncUsage(config, home, { env: noEnv, days: 36500 });
  assert.equal(first.sessions, 2);
  assert.equal(first.sent, 3);
  assert.equal(sent(api.requests).length, 1);
  assert.equal(api.requests[0]?.headers.authorization, "Bearer test-token");

  const again = await syncUsage(config, home, { env: noEnv, days: 36500 });
  assert.equal(again.sessions, 0, "nothing changed, nothing read");

  appendFileSync(
    join(home, ".claude", "projects", "-work-example-app", "s1.jsonl"),
    lines({
      type: "assistant",
      timestamp: T1,
      requestId: "r4",
      message: { id: "m4", model: "claude-opus-5-5", usage: { input_tokens: 1, output_tokens: 1 } },
    }),
  );
  fail = true;
  await assert.rejects(syncUsage(config, home, { env: noEnv, days: 36500 }));
  fail = false;
  const retried = await syncUsage(config, home, { env: noEnv, days: 36500 });
  assert.equal(retried.sessions, 1, "the session that failed to send is read again");
  assert.equal(retried.sent, 2);

  const dry = await syncUsage(undefined, home, { env: noEnv, days: 36500, all: true, dryRun: true });
  assert.equal(dry.sent, 0);
  assert.equal(dry.rows.length, 3);
});
