import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { sessionNote } from "../hooks/core.ts";
import { CLI, eventsOf, fakeApi, okEvents, runNode, signIn, tempHome } from "./helpers.ts";

const MEMORY = "# Mirror memory\n\n- Synthetic pinned preference";
/** What a session is given: the memory, then its own id. */
const withNote = (sessionId: string) => `${MEMORY}\n\n${sessionNote(sessionId)}`;

// OpenCode 1's message shape: { info: { id, role }, parts }.
const v1Messages = [
  { info: { id: "m1", role: "user" }, parts: [{ type: "text", text: "old question" }] },
  { info: { id: "m2", role: "assistant" }, parts: [{ type: "text", text: "old answer" }] },
  { info: { id: "m3", role: "user" }, parts: [{ type: "text", text: "new question" }] },
  {
    info: { id: "m4", role: "assistant" },
    parts: [
      { type: "tool", text: "ignored" },
      { type: "text", text: "new answer" },
    ],
  },
];

// OpenCode 2's (SessionMessageInfo): users carry `text`, assistants a `content` list.
const v2Messages = [
  { id: "a1", type: "agent-selected", agent: "build" },
  { id: "u1", type: "user", text: "v2 question" },
  {
    id: "r1",
    type: "assistant",
    content: [
      { type: "reasoning", text: "thinking" },
      { type: "tool", name: "execute" },
      { type: "text", text: "v2 answer" },
    ],
  },
];

async function installPlugin(t: TestContext) {
  const home = tempHome(t);
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  const api = await fakeApi(t, {
    "POST /v1/mirror/events": okEvents,
    "GET /v1/mirror/context": () => ({ json: { markdown: MEMORY, pinned: [], matches: [], runs: [] } }),
  });
  signIn(home, api.url);
  assert.equal((await runNode([CLI, "install", "--engines", "opencode", "--home", home], { home })).code, 0);
  const pluginPath = join(home, ".config", "opencode", "plugins", "mirror.ts");
  return { home, api, plugin: pathToFileURL(pluginPath).href, source: readFileSync(pluginPath, "utf8") };
}

const turns = (api: Awaited<ReturnType<typeof installPlugin>>["api"]) =>
  api.requests
    .filter((r) => r.path === "/v1/mirror/events")
    .flatMap((r) => eventsOf(r).map((e) => `${e.harness}/${e.sessionId}/${e.kind}:${e.text}`));

test("install points the plugin at the installed kit and the Node that ran install", async (t) => {
  const { source } = await installPlugin(t);
  assert.match(source, /^\/\/ mirror:managed/);
  for (const module of ["hooks/core.ts", "lib/api.ts", "lib/config.ts", "lib/json.ts"])
    assert.match(source, new RegExp(`from "file://.*\\.agent-economy/kit/${module.replace(".", "\\.")}"`), module);
  assert.doesNotMatch(source, /from "\.\.\//, "no import is left relative to the template");
  assert.ok(source.includes(`const INSTALL_NODE = ${JSON.stringify(process.execPath)};`));
});

// The plugin reads the sign-in from the real home directory (os.homedir()),
// so the import runs in a child process with HOME pointed at the temp home.
test("OpenCode 2: memory goes into each request's system prompt, and a finished session's turns are captured once", async (t) => {
  const { home, api, plugin } = await installPlugin(t);
  const script = `
    const { default: plugin } = await import(${JSON.stringify(plugin)});
    const messages = ${JSON.stringify(v2Messages)};
    const hooks = {};
    let disposed = 0;
    let push;
    const events = (async function* () { yield await new Promise((resolve) => (push = resolve)); })();
    const ctx = {
      location: { directory: "/code/app" },
      session: {
        hook: async (name, callback) => { hooks[name] = callback; return { dispose: async () => { disposed++; } }; },
        context: async ({ sessionID }) => (sessionID === "ses-2" ? messages : []),
      },
      event: { subscribe: () => events },
    };
    const stop = await plugin.setup(ctx);
    // Two model requests in one session: memory on both, fetched once.
    const first = { sessionID: "ses-2", system: [{ type: "text", text: "base" }], messages: [], options: {} };
    await hooks.context(first);
    const second = { sessionID: "ses-2", system: [], messages: [], options: {} };
    await hooks.context(second);
    console.log(JSON.stringify({ first: first.system, second: second.system }));
    // The idle hook runs before the session goes idle; the idle event after. The turn is posted once.
    await hooks["experimental.idle"]({ sessionID: "ses-2", background: [] });
    push({ type: "session.idle", data: { sessionID: "ses-2" } });
    await new Promise((r) => setTimeout(r, 300));
    await stop();
    console.log(JSON.stringify({ disposed }));
  `;
  const result = await runNode(["--input-type=module", "-e", script], { home });
  assert.equal(result.code, 0, result.stderr);
  const [systems, cleanup] = result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(systems.first, [
    { type: "text", text: "base" },
    { type: "text", text: withNote("ses-2") },
  ]);
  assert.deepEqual(systems.second, [{ type: "text", text: withNote("ses-2") }]);
  assert.deepEqual(cleanup, { disposed: 2 });
  const context = api.requests.filter((r) => r.path === "/v1/mirror/context");
  assert.equal(context.length, 1, "memory is fetched once per session");
  assert.equal(context[0]?.query.get("inject"), "true");
  assert.equal(context[0]?.query.get("sessionId"), "ses-2");
  assert.equal(context[0]?.query.get("as"), "employee-0");
  assert.equal(context[0]?.query.get("includePersona"), "false");
  assert.deepEqual(turns(api), [
    "opencode/ses-2/session_start:startup",
    "opencode/ses-2/user:v2 question",
    "opencode/ses-2/assistant:v2 answer",
  ]);
  assert.equal(eventsOf(api.requests.find((r) => r.path === "/v1/mirror/events" && eventsOf(r)[0]?.kind === "user"))[0]?.cwd, "/code/app");
});

test("OpenCode 1: memory through the system transform, and session.idle posts the latest exchange", async (t) => {
  const { home, api, plugin } = await installPlugin(t);
  const script = `
    const { default: plugin } = await import(${JSON.stringify(plugin)});
    const messages = ${JSON.stringify(v1Messages)};
    const hooks = await plugin.server({ directory: "/code/app", client: { session: { messages: async () => ({ data: messages }) } } });
    const output = { system: ["base"] };
    await hooks["experimental.chat.system.transform"]({ sessionID: "oc-1", model: {} }, output);
    console.log(JSON.stringify(output.system));
    await hooks.event({ event: { type: "session.idle", properties: { sessionID: "oc-1" } } });
    messages.push({ info: { id: "m5", role: "user" }, parts: [{ type: "text", text: "follow up" }] });
    await hooks.event({ event: { type: "session.idle", properties: { sessionID: "oc-1" } } });
    await hooks.event({ event: { type: "message.updated", properties: {} } });
    await hooks.dispose();
  `;
  const result = await runNode(["--input-type=module", "-e", script], { home });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout.trim()), ["base", withNote("oc-1")]);
  assert.deepEqual(turns(api), [
    "opencode/oc-1/session_start:startup",
    "opencode/oc-1/user:new question",
    "opencode/oc-1/assistant:new answer",
    "opencode/oc-1/user:follow up",
  ]);
});

test("the plugin never throws into OpenCode: no sign-in, a failing back office, or an OpenCode without hooks", async (t) => {
  const { home, plugin } = await installPlugin(t);
  const script = `
    const { default: plugin } = await import(${JSON.stringify(plugin)});
    // OpenCode 2 without session hooks or an event stream.
    const stop = await plugin.setup({ location: {}, session: {} });
    await stop();
    // OpenCode 1 whose client fails.
    const hooks = await plugin.server({ directory: "/x", client: { session: { messages: async () => { throw new Error("boom"); } } } });
    await hooks.event({ event: { type: "session.idle", properties: { sessionID: "x" } } });
    const output = { system: [] };
    await hooks["experimental.chat.system.transform"]({}, output);
    console.log(JSON.stringify(output.system));
  `;
  const result = await runNode(["--input-type=module", "-e", script], { home: join(home, "signed-out") });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.trim(), "[]");
});

test("a memory fetch that fails is retried on the next model request; the session start is recorded once", async (t) => {
  const { home, api, plugin } = await installPlugin(t);
  // Swap in a back office whose first memory request fails.
  let calls = 0;
  const flaky = await fakeApi(t, {
    "POST /v1/mirror/events": okEvents,
    "GET /v1/mirror/context": () =>
      ++calls === 1 ? { status: 503, json: { error: { code: "unavailable", message: "down" } } } : { json: { markdown: MEMORY } },
  });
  signIn(home, flaky.url);
  const script = `
    const { default: plugin } = await import(${JSON.stringify(plugin)});
    const hooks = {};
    const ctx = {
      location: { directory: "/code/app" },
      session: { hook: async (name, callback) => { hooks[name] = callback; return { dispose: async () => {} }; }, context: async () => [] },
      event: { subscribe: () => (async function* () {})() },
    };
    const stop = await plugin.setup(ctx);
    const first = { sessionID: "ses-9", system: [], messages: [], options: {} };
    await hooks.context(first);
    const second = { sessionID: "ses-9", system: [], messages: [], options: {} };
    await hooks.context(second);
    const third = { sessionID: "ses-9", system: [], messages: [], options: {} };
    await hooks.context(third);
    await stop();
    console.log(JSON.stringify({ first: first.system, second: second.system, third: third.system }));
  `;
  const result = await runNode(["--input-type=module", "-e", script], { home });
  assert.equal(result.code, 0, result.stderr);
  const systems = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}");
  assert.deepEqual(systems.first, [], "no memory when the back office didn't answer");
  assert.deepEqual(systems.second, [{ type: "text", text: withNote("ses-9") }], "the next request tries again");
  assert.deepEqual(systems.third, [{ type: "text", text: withNote("ses-9") }]);
  assert.equal(flaky.requests.filter((r) => r.path === "/v1/mirror/context").length, 2, "fetched until it worked, then kept");
  assert.equal(turns(flaky).filter((turn) => turn.endsWith("session_start:startup")).length, 1, "the start is recorded once");
  assert.equal(api.requests.length, 0);
});
