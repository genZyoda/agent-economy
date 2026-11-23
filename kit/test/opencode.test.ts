import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CLI, eventsOf, fakeApi, okEvents, runNode, signIn, tempHome } from "./helpers.ts";

const messages = [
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

// The plugin reads the sign-in from the real home directory (os.homedir()),
// so the import runs in a child process with HOME pointed at the temp home.
test("the installed OpenCode plugin posts the latest exchange on session.idle (V1 and V2 shapes)", async (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  const api = await fakeApi(t, { "POST /v1/mirror/events": okEvents });
  signIn(home, api.url);
  assert.equal((await runNode([CLI, "install", "--engines", "opencode", "--home", home], { home })).code, 0);
  const plugin = pathToFileURL(join(home, ".config", "opencode", "plugins", "mirror.ts")).href;
  const script = `
    const { default: plugin } = await import(${JSON.stringify(plugin)});
    const messages = ${JSON.stringify(messages)};
    // V1: server() returns an event hook; messages come from the SDK client.
    const hooks = await plugin.server({ directory: "/code/app", client: { session: { messages: async () => ({ data: messages }) } } });
    await hooks.event({ event: { type: "session.idle", properties: { sessionID: "oc-1" } } });
    messages.push({ info: { id: "m5", role: "user" }, parts: [{ type: "text", text: "follow up" }] });
    await hooks.event({ event: { type: "session.idle", properties: { sessionID: "oc-1" } } });
    await hooks.event({ event: { type: "message.updated", properties: {} } });
    // V2: setup(ctx) subscribes to the event stream.
    async function* stream() { yield { type: "session.idle", properties: { sessionID: "oc-2" } }; }
    const stop = await plugin.setup({ location: { directory: "/code/two" }, event: { subscribe: () => stream() }, session: { context: async () => messages.slice(0, 2) } });
    await new Promise((r) => setTimeout(r, 300));
    stop();
  `;
  const result = await runNode(["--input-type=module", "-e", script], { home });
  assert.equal(result.code, 0, result.stderr);
  const batches = api.requests.map((r) => eventsOf(r).map((e) => `${e.harness}/${e.sessionId}/${e.kind}:${e.text}`));
  assert.deepEqual(batches, [
    ["opencode/oc-1/user:new question", "opencode/oc-1/assistant:new answer"],
    ["opencode/oc-1/user:follow up"],
    ["opencode/oc-2/user:old question", "opencode/oc-2/assistant:old answer"],
  ]);
  assert.equal(eventsOf(api.requests[0])[0]?.cwd, "/code/app");
});
