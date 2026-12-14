// Integrations: the kit reads which servers Claude Code's sessions have from
// their transcripts (only the new part each time), adds the X adapter when
// T3 Code runs a Grok provider, and sends names and statuses only when the
// list changed. Synthetic transcripts and settings in a throwaway home.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  appSlug,
  applyTranscriptLines,
  displayName,
  findIntegrations,
  HIDDEN_CHECK_MS,
  syncIntegrations,
  t3CodeIntegrations,
} from "../lib/integrations.ts";
import { withDenies } from "../lib/integration-off.ts";
import { planUninstall } from "../lib/install.ts";
import { integrationRules } from "../lib/persona.ts";
import { kitPaths } from "../lib/config.ts";
import { fakeApi, tempHome } from "./helpers.ts";

const delta = (fields: Record<string, unknown>) =>
  JSON.stringify({
    type: "attachment",
    attachment: {
      type: "deferred_tools_delta",
      addedNames: [],
      addedLines: [],
      removedNames: [],
      readdedNames: [],
      pendingMcpServers: [],
      needsAuthMcpServers: [],
      failedMcpServers: [],
      ...fields,
    },
  });
const instructions = (addedNames: string[], removedNames: string[] = []) =>
  JSON.stringify({ type: "attachment", attachment: { type: "mcp_instructions_delta", addedNames, addedBlocks: [], removedNames } });
const toolUse = (name: string, timestamp: string) =>
  JSON.stringify({
    type: "assistant",
    timestamp,
    message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name, input: {} }] },
  });

function transcript(home: string, session: string, lines: string[]) {
  const dir = join(home, ".claude", "projects", "-work-example-app");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${session}.jsonl`);
  writeFileSync(path, lines.join("\n") + "\n");
  return path;
}

const claudeCode = (report: ReturnType<typeof findIntegrations>["report"]) =>
  report.sources.find((s) => s.source === "claude-code")?.integrations ?? [];

test("names and slugs: claude.ai connectors lose the prefix, any name becomes a folder slug", () => {
  assert.equal(displayName("claude_ai_Gmail", "claude.ai Gmail"), "Gmail");
  assert.equal(displayName("claude_ai_Google_Calendar", ""), "Google Calendar");
  assert.equal(displayName("example-notes", ""), "example-notes");
  assert.equal(appSlug("Google Calendar"), "google-calendar");
  assert.equal(appSlug("3D Prints"), "app-3d-prints");
});

test("transcript records: tools added and removed, sign-in and failures, display names and last use", () => {
  const servers = {};
  applyTranscriptLines(servers, [
    "not json at all",
    JSON.stringify({ type: "user", message: { role: "user", content: "mentions deferred_tools_delta in text" } }),
    delta({
      addedNames: ["ToolSearch", "mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Gmail__get_thread", "mcp__notes__find"],
      needsAuthMcpServers: ["example-crm"],
      failedMcpServers: [{ name: "claude.ai Broken", errorCode: "TOOLS_LIST_FAILED" }],
    }),
    instructions(["claude.ai Gmail"]),
    toolUse("mcp__claude_ai_Gmail__search_threads", "2026-12-01T01:00:00-08:00"),
    delta({ removedNames: ["mcp__notes__find"] }),
  ]);
  const view = Object.fromEntries(Object.entries(servers).map(([key, value]) => [key, value]));
  assert.deepEqual(Object.keys(view).sort(), ["claude_ai_Broken", "claude_ai_Gmail", "example-crm", "notes"]);
  assert.equal(
    JSON.stringify(view.claude_ai_Gmail),
    JSON.stringify({
      display: "claude.ai Gmail",
      tools: ["search_threads", "get_thread"],
      instructions: true,
      problem: null,
      lastUsedAt: "2026-12-01T09:00:00.000Z",
    }),
  );
});

test("detection: the newest session decides, the kit's own server and T3 Code's tools are left out", (t) => {
  const home = tempHome(t);
  transcript(home, "s1", [
    delta({
      addedNames: ["mcp__mirror__recall", "mcp__t3-code__delegate_task", "mcp__claude_ai_Gmail__search_threads", "mcp__notes__find"],
      needsAuthMcpServers: ["example-crm"],
    }),
    instructions(["claude.ai Gmail", "mirror", "notes"]),
    delta({ removedNames: ["mcp__notes__find"] }),
    instructions([], ["notes"]),
  ]);
  const found = claudeCode(findIntegrations(home, Date.now(), {}).report);
  assert.deepEqual(
    found.map((i) => [i.app, i.name, i.status]),
    [
      ["example-crm", "example-crm", "needs-auth"],
      ["gmail", "Gmail", "ok"],
    ],
  );
  assert.ok(found.every((i) => i.kind === "mcp"));
});

test("detection: a server the newest session dropped stays gone, even if an older session still had it", (t) => {
  const home = tempHome(t);
  const older = transcript(home, "s-old", [delta({ addedNames: ["mcp__example-notes__find", "mcp__claude_ai_Gmail__search_threads"] })]);
  utimesSync(older, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  transcript(home, "s-new", [
    delta({ addedNames: ["mcp__example-notes__find", "mcp__claude_ai_Gmail__search_threads"] }),
    delta({ removedNames: ["mcp__example-notes__find"] }),
  ]);
  assert.deepEqual(
    claudeCode(findIntegrations(home, Date.now(), {}).report).map((i) => i.app),
    ["gmail"],
  );
});

test("detection: a tool call keeps a server connected, even when the tools were listed in an older session", (t) => {
  const home = tempHome(t);
  const older = transcript(home, "s-old", [delta({ addedNames: ["mcp__example-notes__find"] })]);
  utimesSync(older, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  transcript(home, "s-new", [
    delta({ needsAuthMcpServers: ["example-notes"] }),
    toolUse("mcp__example-notes__find", "2026-12-01T09:00:00.000Z"),
  ]);
  const found = claudeCode(findIntegrations(home, Date.now(), {}).report);
  assert.deepEqual(
    found.map((i) => [i.app, i.status, i.lastUsedAt]),
    [["example-notes", "ok", "2026-12-01T09:00:00.000Z"]],
  );
});

test("detection falls back to ~/.claude.json when no transcript says anything", (t) => {
  const home = tempHome(t);
  writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({ mcpServers: { mirror: {}, "example-notes": { url: "https://notes.example/mcp?key=secret" } } }),
  );
  const found = claudeCode(findIntegrations(home, Date.now(), {}).report);
  assert.deepEqual(found, [{ app: "example-notes", name: "example-notes", kind: "mcp", status: "ok", lastUsedAt: null }]);
});

test("the T3 Code adapter: X is connected when an enabled Grok provider exists, and nothing otherwise", (t) => {
  const home = tempHome(t);
  assert.deepEqual(t3CodeIntegrations(home, {}), []);
  const dir = join(home, ".t3", "userdata");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ providerInstances: { grok: { driver: "grok", enabled: false } } }));
  assert.deepEqual(t3CodeIntegrations(home, {}), []);
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ providerInstances: { grok: { driver: "grok", enabled: true, config: {} } } }));
  assert.deepEqual(t3CodeIntegrations(home, {}), [{ app: "x", name: "X", kind: "custom", status: "ok", lastUsedAt: null }]);
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({ providerInstances: { grok: { driver: "grok", config: { binaryPath: join(home, "missing", "grok") } } } }),
  );
  assert.deepEqual(t3CodeIntegrations(home, {}), [], "a provider whose binary is gone isn't connected");
});

test("sending: names and statuses only, again only when something changed, and only new lines are read", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { "POST /v1/mirror/integrations": () => ({ json: { recorded: 1 } }) });
  const config = { api: api.url, accessToken: "test-token" };
  const path = transcript(home, "s1", [delta({ addedNames: ["mcp__claude_ai_Gmail__search_threads"] })]);

  const posts = () => api.requests.filter((r) => r.method === "POST");
  const first = await syncIntegrations(config, home, { env: {} });
  assert.equal(first.sent, true);
  assert.equal(posts().length, 1);
  const body = JSON.stringify(posts()[0]?.body);
  assert.match(body, /"app":"gmail"/);
  assert.doesNotMatch(body, /http|token|search_threads/, "no URLs, tokens or tool names leave the machine");

  const again = await syncIntegrations(config, home, { env: {} });
  assert.equal(again.sent, false, "unchanged: nothing sent");
  assert.equal(posts().length, 1);

  appendFileSync(path, delta({ addedNames: ["mcp__example-notes__find"] }) + "\n");
  const offsetBefore = JSON.stringify(readFileSync(kitPaths(home).integrationsState, "utf8"));
  const third = await syncIntegrations(config, home, { env: {} });
  assert.equal(third.sent, true);
  assert.deepEqual(
    claudeCode(third.report).map((i) => i.app),
    ["example-notes", "gmail"],
    "the appended record is read and the earlier one still counts",
  );
  assert.notEqual(JSON.stringify(readFileSync(kitPaths(home).integrationsState, "utf8")), offsetBefore);
});

test("a failed send is retried on the next run", async (t) => {
  const home = tempHome(t);
  let fail = true;
  const api = await fakeApi(t, {
    "POST /v1/mirror/integrations": () =>
      fail ? { status: 503, json: { error: { code: "unavailable", message: "down" } } } : { json: { recorded: 1 } },
  });
  const config = { api: api.url, accessToken: "test-token" };
  transcript(home, "s1", [delta({ addedNames: ["mcp__claude_ai_Gmail__search_threads"] })]);
  await assert.rejects(syncIntegrations(config, home, { env: {} }));
  fail = false;
  const retry = await syncIntegrations(config, home, { env: {} });
  assert.equal(retry.sent, true);
  assert.equal(api.requests.filter((r) => r.method === "POST").length, 2);
});

test("switching off: the kit's deny rules become exactly the wanted ones; the owner's rules and other settings stay", () => {
  const settings = { model: "example", permissions: { allow: ["Read"], deny: ["Bash(rm *)", "mcp__mine"] } };
  const on = withDenies(settings, ["mcp__claude_ai_Gmail", "mcp__mine"], []);
  assert.deepEqual(on.settings.permissions, { allow: ["Read"], deny: ["Bash(rm *)", "mcp__mine", "mcp__claude_ai_Gmail"] });
  assert.deepEqual(on.added, ["mcp__claude_ai_Gmail"], "a rule the owner already had stays theirs");
  const off = withDenies(on.settings, [], on.added);
  assert.deepEqual(off.settings, settings, "restoring takes out only what the kit added");
  assert.deepEqual(off.added, []);
  const same = withDenies(off.settings, [], []);
  assert.equal(same.settings, off.settings, "nothing to change: the same object, so nothing is written");
  const empty = withDenies({ model: "example" }, ["mcp__x"], []);
  assert.deepEqual(withDenies(empty.settings, [], empty.added).settings, { model: "example" }, "no empty permissions left behind");
});

test("switching off: a removed app is denied in Claude Code, stays listed while denied, and Restore takes the rule out", async (t) => {
  const home = tempHome(t);
  let hidden: string[] = ["gmail"];
  const api = await fakeApi(t, {
    "POST /v1/mirror/integrations": () => ({ json: { recorded: 1 } }),
    "GET /v1/mirror/integrations": () => ({
      json: { integrations: ["gmail", "example-notes"].map((app) => ({ app, name: app, hidden: hidden.includes(app) })) },
    }),
  });
  const config = { api: api.url, accessToken: "test-token" };
  const settingsPath = join(home, ".claude", "settings.json");
  const path = transcript(home, "s1", [delta({ addedNames: ["mcp__claude_ai_Gmail__search_threads", "mcp__example-notes__find"] })]);
  writeFileSync(settingsPath, JSON.stringify({ permissions: { deny: ["mcp__mine"] }, theme: "dark" }));
  const deny = () => {
    const parsed: unknown = JSON.parse(readFileSync(settingsPath, "utf8"));
    return JSON.stringify(parsed);
  };

  await syncIntegrations(config, home, { env: {} });
  assert.equal(deny(), JSON.stringify({ permissions: { deny: ["mcp__mine", "mcp__claude_ai_Gmail"] }, theme: "dark" }));

  // Denied, Gmail's tools leave the sessions; it is still reported, so it stays in the owner's Hidden list.
  appendFileSync(path, delta({ removedNames: ["mcp__claude_ai_Gmail__search_threads"] }) + "\n");
  const later = await syncIntegrations(config, home, { env: {} });
  assert.deepEqual(
    claudeCode(later.report).map((i) => i.app),
    ["example-notes", "gmail"],
  );
  assert.match(deny(), /mcp__claude_ai_Gmail/, "the rule stays while the app is removed");

  hidden = [];
  const gets = () => api.requests.filter((r) => r.method === "GET").length;
  const before = gets();
  await syncIntegrations(config, home, { env: {} });
  assert.equal(gets(), before, "nothing new to send: the removed apps aren't asked for again within the hour");
  assert.match(deny(), /mcp__claude_ai_Gmail/);
  const anHourOn = Date.now() + HIDDEN_CHECK_MS;
  await syncIntegrations(config, home, { env: {}, now: anHourOn });
  assert.equal(gets(), before + 1, "an hour on, they are");
  assert.equal(deny(), JSON.stringify({ permissions: { deny: ["mcp__mine"] }, theme: "dark" }), "only the kit's rule is taken out");
  const restored = await syncIntegrations(config, home, { env: {}, now: anHourOn + 1000 });
  assert.deepEqual(
    claudeCode(restored.report).map((i) => i.app),
    ["example-notes"],
    "restored and not in any session now: it drops out until a session sees it again",
  );
});

test("switching off: a settings file that isn't JSON is left alone, and a back office it can't read changes nothing", async (t) => {
  const home = tempHome(t);
  let up = true;
  const api = await fakeApi(t, {
    "POST /v1/mirror/integrations": () => ({ json: { recorded: 1 } }),
    "GET /v1/mirror/integrations": () =>
      up
        ? { json: { integrations: [{ app: "gmail", name: "Gmail", hidden: true }] } }
        : { status: 503, json: { error: { code: "down", message: "down" } } },
  });
  const config = { api: api.url, accessToken: "test-token" };
  const settingsPath = join(home, ".claude", "settings.json");
  transcript(home, "s1", [delta({ addedNames: ["mcp__claude_ai_Gmail__search_threads"] })]);
  writeFileSync(settingsPath, "{ not json");
  await syncIntegrations(config, home, { env: {} });
  assert.equal(readFileSync(settingsPath, "utf8"), "{ not json");

  writeFileSync(settingsPath, "{}");
  await syncIntegrations(config, home, { env: {} });
  assert.match(readFileSync(settingsPath, "utf8"), /mcp__claude_ai_Gmail/);
  up = false;
  await syncIntegrations(config, home, { env: {}, now: Date.now() + HIDDEN_CHECK_MS });
  assert.match(readFileSync(settingsPath, "utf8"), /mcp__claude_ai_Gmail/, "unreachable: the last answer stands");
});

test("uninstall takes out the deny rules the kit added, and only those", (t) => {
  const home = tempHome(t);
  const settingsPath = join(home, ".claude", "settings.json");
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify({ permissions: { deny: ["mcp__mine", "mcp__claude_ai_Gmail"] } }));
  mkdirSync(dirname(kitPaths(home).integrationsState), { recursive: true });
  writeFileSync(kitPaths(home).integrationsState, JSON.stringify({ denied: ["mcp__claude_ai_Gmail"] }));
  const change = planUninstall({ home }).writes.find((w) => w.path === settingsPath);
  assert.equal(change?.content, JSON.stringify({ permissions: { deny: ["mcp__mine"] } }, null, 2) + "\n");
});

test("the rendered rules say a removed integration is off limits, without naming a harness", () => {
  assert.match(integrationRules, /list_integrations/);
  assert.match(integrationRules, /off limits/);
  assert.doesNotMatch(integrationRules, /Claude Code|Codex|OpenCode|T3/);
});
