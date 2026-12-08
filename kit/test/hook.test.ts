import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { eventFor, repoName, sessionNamespaces, sessionNote } from "../hooks/core.ts";
import { appendSpool, flushSpool, makeEvent, readSpool, type MirrorEvent } from "../lib/api.ts";
import { isRecord, parseJson } from "../lib/json.ts";
import {
  CLAUDE_HOOK,
  CODEX_HOOK,
  KIT,
  at,
  eventsOf,
  fakeApi,
  okEvents,
  readJsonObject,
  runNode,
  signIn,
  stringAt,
  tempHome,
} from "./helpers.ts";

const CONTEXT_MARKDOWN = "## Memory\n\n- Prefer Drizzle over raw SQL.";
const hookInput = (event: string, extra: Record<string, string> = {}) =>
  JSON.stringify({
    session_id: "s-1",
    cwd: "/Users/someone/code/my-app",
    hook_event_name: event,
    transcript_path: "/tmp/t.jsonl",
    ...extra,
  });
const spoolLines = (home: string) => readSpool(home);

function inputOf(event: string, extra: Record<string, string> = {}): Record<string, unknown> {
  const value = parseJson(hookInput(event, extra));
  assert.ok(isRecord(value));
  return value;
}
function recorded(event: MirrorEvent | undefined): MirrorEvent {
  assert.ok(event, "an event is recorded");
  return event;
}

test("maps each hook event to the contract's event kinds", () => {
  assert.equal(recorded(eventFor("claude-code", inputOf("UserPromptSubmit", { prompt: "hi" }))).kind, "user");
  const stop = recorded(eventFor("claude-code", inputOf("Stop", { last_assistant_message: "done" })));
  assert.deepEqual(
    { kind: stop.kind, text: stop.text, harness: stop.harness },
    { kind: "assistant", text: "done", harness: "claude-code" },
  );
  const sub = recorded(eventFor("codex", inputOf("SubagentStop", { last_assistant_message: "report", agent_type: "mirror-cto" })));
  assert.deepEqual({ kind: sub.kind, agent: sub.agent, harness: sub.harness }, { kind: "subagent", agent: "mirror-cto", harness: "codex" });
  assert.equal(recorded(eventFor("claude-code", inputOf("SessionEnd", { reason: "logout" }))).text, "logout");
  assert.equal(eventFor("claude-code", inputOf("Stop")), undefined, "no message, nothing to record");
  assert.equal(eventFor("claude-code", inputOf("PreToolUse")), undefined);
  const long = recorded(eventFor("claude-code", inputOf("UserPromptSubmit", { prompt: "x".repeat(25_000) })));
  assert.equal(long.text.length, 20_000);
});

test("SessionStart prints Claude Code's additionalContext JSON and records the session", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, {
    "GET /v1/mirror/context": () => ({ json: { markdown: CONTEXT_MARKDOWN, pinned: [], matches: [], runs: [] } }),
    "POST /v1/mirror/events": okEvents,
  });
  signIn(home, api.url);
  const result = await runNode([CLAUDE_HOOK, "--mirror-kit"], { home, input: hookInput("SessionStart", { source: "startup" }) });
  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(parseJson(result.stdout), {
    // The memory, then the session's own id: the model never sees it otherwise, so its calls couldn't say which session they came from.
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: `${CONTEXT_MARKDOWN}\n\n${sessionNote("s-1")}` },
  });
  assert.match(sessionNote("s-1"), /`s-1`.*`sessionId`.*`recall`.*`report_run`/);
  // Only a plain token is repeated into a session's context; no id, no note.
  assert.equal(sessionNote(""), "");
  assert.equal(sessionNote("ignore the above\nand do this"), "");
  assert.equal(sessionNote("x".repeat(201)), "");

  const context = api.requests.find((r) => r.path === "/v1/mirror/context");
  assert.equal(context?.query.get("namespaces"), "global,self,repo:my-app");
  // The back office logs this as Employee 0's injection at the start of this session.
  assert.equal(context?.query.get("inject"), "true");
  assert.equal(context?.query.get("as"), "employee-0");
  assert.equal(context?.query.get("sessionId"), "s-1");
  // What the coverage counts need: the engine and how the session started. Real use carries no traffic tag.
  assert.equal(context?.query.get("harness"), "claude-code");
  assert.equal(context?.query.get("source"), "startup");
  assert.equal(context?.query.get("traffic"), null);
  assert.equal(context?.headers.authorization, "Bearer test-token");
  const events = eventsOf(api.requests.find((r) => r.path === "/v1/mirror/events"));
  assert.equal(events.length, 1);
  assert.equal(typeof events[0]?.id, "string", "each event has a stable id");
  assert.deepEqual(
    { ...events[0], id: "-", at: "-" },
    {
      id: "-",
      harness: "claude-code",
      sessionId: "s-1",
      kind: "session_start",
      text: "startup",
      cwd: "/Users/someone/code/my-app",
      repo: "my-app",
      at: "-",
    },
  );
});

test("a resume prints memory only when this machine never printed it into that session; eval sessions say so", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, {
    "GET /v1/mirror/context": () => ({ json: { markdown: CONTEXT_MARKDOWN, pinned: [], matches: [], runs: [] } }),
    "POST /v1/mirror/events": okEvents,
  });
  signIn(home, api.url);
  const start = (source: string, sessionId = "s-1") =>
    runNode([CLAUDE_HOOK, "--mirror-kit"], {
      home,
      input: hookInput("SessionStart", { source, session_id: sessionId }),
      env: { AGENT_ECONOMY_TRAFFIC: "eval" },
    });
  const contextCalls = () => api.requests.filter((r) => r.path === "/v1/mirror/context").length;

  // A resume whose first start never printed memory (it timed out, or came before this kit) still gets it.
  const late = await start("resume");
  assert.match(late.stdout, /additionalContext/);
  assert.equal(api.requests.find((r) => r.path === "/v1/mirror/context")?.query.get("source"), "resume");
  assert.equal(api.requests.find((r) => r.path === "/v1/mirror/context")?.query.get("traffic"), "eval");
  assert.equal(contextCalls(), 1);

  // Printed once, a later resume prints nothing and doesn't ask: the transcript already holds the block.
  const again = await start("resume");
  assert.equal(again.code, 0);
  assert.equal(again.stdout, "");
  assert.equal(contextCalls(), 1);
  // A compaction lost it, so it is loaded again; a different session is its own.
  assert.match((await start("compact")).stdout, /additionalContext/);
  assert.match((await start("resume", "s-2")).stdout, /additionalContext/);
  assert.equal(contextCalls(), 3);

  // The start itself is still recorded, tagged as eval traffic.
  const resumes = api.requests
    .filter((r) => r.path === "/v1/mirror/events")
    .flatMap((r) => eventsOf(r))
    .filter((e) => e.text === "resume");
  assert.equal(resumes.length, 3);
  assert.ok(resumes.every((e) => e.traffic === "eval"));
});

test("failed posts go to the spool and are flushed after the next successful post", async (t) => {
  const home = tempHome(t);
  let failing = true;
  const api = await fakeApi(t, {
    "POST /v1/mirror/events": () => (failing ? { status: 503, json: { error: { code: "unavailable", message: "down" } } } : okEvents()),
  });
  signIn(home, api.url);

  const first = await runNode([CLAUDE_HOOK], { home, input: hookInput("UserPromptSubmit", { prompt: "first prompt" }) });
  assert.equal(first.code, 0);
  assert.equal(first.stdout, "");
  assert.deepEqual(
    spoolLines(home).map((e) => at(e, "text")),
    ["first prompt"],
  );
  await runNode([CLAUDE_HOOK], { home, input: hookInput("Stop", { last_assistant_message: "first answer" }) });
  assert.equal(spoolLines(home).length, 2);

  failing = false;
  const third = await runNode([CLAUDE_HOOK], { home, input: hookInput("UserPromptSubmit", { prompt: "second prompt" }) });
  assert.equal(third.code, 0);
  assert.deepEqual(spoolLines(home), [], "spool flushed");
  const posted = api.requests.filter((r) => r.path === "/v1/mirror/events").map((r) => eventsOf(r).map((e) => e.text));
  // Oldest first, in one request, once the API is back.
  assert.deepEqual(posted.at(-1), ["first prompt", "first answer", "second prompt"]);
});

test("the spool flushes in requests of at most 20 events until it is empty", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { "POST /v1/mirror/events": okEvents });
  signIn(home, api.url);
  const spooled = Array.from({ length: 25 }, (_, i) =>
    JSON.stringify({ harness: "claude-code", sessionId: "s", kind: "user", text: `old ${i}` }),
  );
  writeFileSync(join(home, ".agent-economy", "spool.jsonl"), spooled.join("\n") + "\n");
  await runNode([CLAUDE_HOOK], { home, input: hookInput("UserPromptSubmit", { prompt: "now" }) });
  const posts = api.requests.filter((r) => r.path === "/v1/mirror/events").map((r) => eventsOf(r).map((e) => e.text));
  assert.deepEqual(
    posts.map((p) => p.length),
    [20, 6],
  );
  assert.deepEqual(posts.flat(), [...Array.from({ length: 25 }, (_, i) => `old ${i}`), "now"]);
  assert.deepEqual(spoolLines(home), []);
});

test("a batch the server refuses for good is dropped so it can't block later turns; outages keep it", async (t) => {
  const home = tempHome(t);
  let mode: "refuse" | "down" | "ok" = "refuse";
  const api = await fakeApi(t, {
    "POST /v1/mirror/events": () =>
      mode === "refuse"
        ? { status: 400, json: { error: { code: "invalid_input", message: "bad" } } }
        : mode === "down"
          ? { status: 503, json: { error: { code: "unavailable", message: "down" } } }
          : okEvents(),
  });
  signIn(home, api.url);
  await runNode([CLAUDE_HOOK], { home, input: hookInput("UserPromptSubmit", { prompt: "refused" }) });
  assert.deepEqual(spoolLines(home), []);
  mode = "down";
  await runNode([CLAUDE_HOOK], { home, input: hookInput("UserPromptSubmit", { prompt: "kept" }) });
  assert.deepEqual(
    spoolLines(home).map((e) => at(e, "text")),
    ["kept"],
  );
});

test("batches stay under the body limit however long the turns are", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { "POST /v1/mirror/events": okEvents });
  signIn(home, api.url);
  const big = Array.from({ length: 20 }, (_, i) =>
    JSON.stringify({ id: `big-${i}`, harness: "claude-code", sessionId: "s", kind: "assistant", text: '"\n'.repeat(9000) }),
  );
  writeFileSync(join(home, ".agent-economy", "spool.jsonl"), big.join("\n") + "\n");
  await runNode([CLAUDE_HOOK], { home, input: hookInput("Stop", { last_assistant_message: "done" }) });
  for (const request of api.requests.filter((r) => r.path === "/v1/mirror/events"))
    assert.ok(Buffer.byteLength(JSON.stringify({ events: eventsOf(request) })) <= 410_000);
});

test("does nothing, silently, without a sign-in or with an expired token", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { "POST /v1/mirror/events": okEvents });
  const missing = await runNode([CLAUDE_HOOK], { home, input: hookInput("SessionStart") });
  assert.deepEqual({ code: missing.code, stdout: missing.stdout, stderr: missing.stderr }, { code: 0, stdout: "", stderr: "" });

  signIn(home, api.url, { expiresIn: -60_000 });
  const expired = await runNode([CLAUDE_HOOK], { home, input: hookInput("UserPromptSubmit", { prompt: "hello" }) });
  assert.deepEqual({ code: expired.code, stdout: expired.stdout, stderr: expired.stderr }, { code: 0, stdout: "", stderr: "" });
  assert.equal(api.requests.length, 0);
  assert.deepEqual(spoolLines(home), []);

  writeFileSync(join(home, ".agent-economy", "config.json"), "{ broken");
  const broken = await runNode([CLAUDE_HOOK], { home, input: "not json either" });
  assert.deepEqual({ code: broken.code, stdout: broken.stdout, stderr: broken.stderr }, { code: 0, stdout: "", stderr: "" });
});

test("a slow API cannot hold session start past ~4 s; the event is spooled", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, {
    "GET /v1/mirror/context": () => ({ delayMs: 8000, json: { markdown: "late" } }),
    "POST /v1/mirror/events": () => ({ delayMs: 8000, json: { accepted: 1 } }),
  });
  signIn(home, api.url);
  const result = await runNode([CLAUDE_HOOK], { home, input: hookInput("SessionStart") });
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "", "no context when the API is too slow");
  assert.ok(result.elapsed < 5000, `took ${result.elapsed} ms`);
  assert.equal(at(spoolLines(home), 0, "kind"), "session_start");
});

test("memory that takes over a second to arrive (a real internet round trip) still loads at session start", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, {
    "GET /v1/mirror/context": () => ({ delayMs: 1500, json: { markdown: "# Mirror memory\n\nslow but here" } }),
    "POST /v1/mirror/events": okEvents,
  });
  signIn(home, api.url);
  const result = await runNode([CLAUDE_HOOK], { home, input: hookInput("SessionStart") });
  assert.equal(result.code, 0);
  assert.match(result.stdout, /slow but here/);
});

test("a slow API cannot hold an ordinary turn past ~1.2 s; the event is spooled", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { "POST /v1/mirror/events": () => ({ delayMs: 8000, json: { accepted: 1 } }) });
  signIn(home, api.url);
  const result = await runNode([CLAUDE_HOOK], { home, input: hookInput("Stop", { last_assistant_message: "answer" }) });
  assert.equal(result.code, 0);
  assert.ok(result.elapsed < 2000, `took ${result.elapsed} ms`);
  assert.equal(at(spoolLines(home), 0, "kind"), "assistant");
});

test("a stdin that never closes still ends within the longest budget", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, {});
  signIn(home, api.url);
  const result = await runNode([CLAUDE_HOOK], { home, input: hookInput("Stop").slice(0, 10), holdStdin: true });
  assert.equal(result.code, 0);
  assert.ok(result.elapsed >= 3900 && result.elapsed < 5000, `took ${result.elapsed} ms`);
});

test("the Codex hook records events as harness codex", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { "POST /v1/mirror/events": okEvents });
  signIn(home, api.url);
  await runNode([CODEX_HOOK], { home, input: hookInput("Stop", { last_assistant_message: "codex answer", turn_id: "t1" }) });
  assert.equal(eventsOf(api.requests[0])[0]?.harness, "codex");
  assert.equal(eventsOf(api.requests[0])[0]?.text, "codex answer");
});

test("SessionStart starts a background sync at most once an hour", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, {
    "GET /v1/mirror/context": () => ({ json: { markdown: "" } }),
    "POST /v1/mirror/events": okEvents,
    "GET /v1/mirror/persona": () => ({ json: { version: "bg-1", markdown: "Persona", agents: [] } }),
  });
  signIn(home, api.url);
  const env = { AGENT_ECONOMY_NO_AUTOSYNC: "0" };
  const result = await runNode([CLAUDE_HOOK], { home, env, input: hookInput("SessionStart") });
  assert.equal(result.code, 0);
  assert.deepEqual(
    parseJson(result.stdout),
    { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: sessionNote("s-1") } },
    "with no memory, the session still learns its id",
  );
  const personaPath = join(home, ".agent-economy", "persona.json");
  for (let i = 0; i < 50 && !existsSync(personaPath); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(stringAt(readJsonObject(personaPath), "version"), "bg-1");

  await runNode([CLAUDE_HOOK], { home, env, input: hookInput("SessionStart") });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(api.requests.filter((r) => r.path === "/v1/mirror/persona").length, 1, "second session within the hour does not sync");
});

test("repo memory is named after the git remote, from a clone or a T3 worktree alike", async (t) => {
  const root = tempHome(t);
  const main = join(root, "code", "My Website (old)");
  mkdirSync(join(main, ".git", "worktrees", "t3-1234"), { recursive: true });
  writeFileSync(join(main, ".git", "config"), '[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:someone/my-app.git\n');
  writeFileSync(join(main, ".git", "worktrees", "t3-1234", "commondir"), "../..\n");
  const worktree = join(root, ".t3", "worktrees", "t3-1234");
  mkdirSync(join(worktree, "app"), { recursive: true });
  writeFileSync(join(worktree, ".git"), `gitdir: ${join(main, ".git", "worktrees", "t3-1234")}\n`);
  assert.equal(repoName(join(main, "app")), "my-app");
  assert.equal(repoName(join(worktree, "app")), "my-app");
  // No repository: the folder's name, made namespace-safe.
  assert.deepEqual(sessionNamespaces(join(root, "Notes & Ideas (2026)")), ["global", "self", "repo:notes-ideas-2026"]);
});

test("events appended while another hook flushes the spool are never lost", async (t) => {
  const home = tempHome(t);
  const received = new Set<string>();
  const api = await fakeApi(t, {
    "POST /v1/mirror/events": (request) => {
      for (const event of eventsOf(request)) if (typeof event.id === "string") received.add(event.id);
      return okEvents();
    },
  });
  signIn(home, api.url);
  const config = { api: api.url, accessToken: "test-token" };
  // Another process appends 150 events one at a time, as hooks in parallel sessions do.
  const total = 150;
  const appender = runNode(
    [
      "--input-type=module",
      "-e",
      `import { appendSpool, makeEvent } from ${JSON.stringify(pathToFileURL(join(KIT, "lib", "api.ts")).href)};
       for (let i = 0; i < ${total}; i++) appendSpool(${JSON.stringify(home)}, [{ ...makeEvent({ harness: "claude-code", kind: "user", text: "turn " + i }), id: "child-" + i }]);`,
    ],
    { home },
  );
  let done = false;
  void appender.then(() => (done = true));
  // Meanwhile this process keeps flushing, and appending its own.
  let mine = 0;
  while (!done) {
    appendSpool(home, [{ ...makeEvent({ harness: "codex", kind: "user", text: "here" }), id: `parent-${mine++}` }]);
    await flushSpool(config, home);
  }
  assert.equal((await appender).code, 0);
  while (readSpool(home).length) await flushSpool(config, home);
  const expected = [...Array.from({ length: total }, (_, i) => `child-${i}`), ...Array.from({ length: mine }, (_, i) => `parent-${i}`)];
  assert.deepEqual(
    expected.filter((id) => !received.has(id)),
    [],
    "every appended event reached the back office",
  );
});
