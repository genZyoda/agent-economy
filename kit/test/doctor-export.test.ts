// `mirror doctor` and `mirror export`, against a fake back office and
// throwaway homes. Every memory here is synthetic.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { kitPaths } from "../lib/config.ts";
import { UPDATE_HINT, nodeIsSupported, versionCheck } from "../lib/doctor.ts";
import { namespaceFile, renderExport, type ExportedMemory } from "../lib/export.ts";
import { enginePaths } from "../lib/install.ts";
import { CLI, fakeApi, readJsonObject, runNode, signIn, tempHome } from "./helpers.ts";

const cli = (home: string, ...args: string[]) => runNode([CLI, ...args, "--home", home], { home });

const health = () => ({ json: { ok: true, name: "agent-economy", version: "0.1.0" } });
const oneMemory = () => ({ json: { memories: [], nextCursor: null } });
const persona = {
  markdown: "# Employee 0\n\nA synthetic persona.",
  agents: [
    {
      name: "research",
      description: "Reads and summarises.",
      prompt: "Find sources and summarise them.",
      namespace: "research",
      mode: "spawned",
      approval: "standard",
      routines: [{ name: "weekly-reading", cadenceHours: 168, prompt: "Collect the week's reading." }],
    },
  ],
  memoryMode: "approve",
  version: "v1",
};

const memory = (id: string, namespace: string, body: string, extra: Partial<ExportedMemory> = {}) => ({
  id,
  namespace,
  type: "fact",
  body,
  pinned: false,
  source: "test",
  agent: "",
  reinforcements: 0,
  lastReinforcedAt: null,
  lastUsedAt: null,
  appliedFrom: null,
  sourceBriefId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  deletedAt: null,
  version: 1,
  ...extra,
});

test("nodeIsSupported compares major and minor", () => {
  assert.equal(nodeIsSupported("v22.13.0"), true);
  assert.equal(nodeIsSupported("v24.0.1"), true);
  assert.equal(nodeIsSupported("v22.12.9"), false);
  assert.equal(nodeIsSupported("v20.19.0"), false);
});

test("doctor with no kit token fails at the token and says what to run", async (t) => {
  const home = tempHome(t);
  const result = await cli(home, "doctor");
  assert.equal(result.code, 1);
  assert.match(result.stdout, /FAIL\s+Kit token file\s+.*config\.json is missing/);
  assert.match(result.stdout, /FAIL\s+Kit installed\s+not installed/);
  assert.match(result.stdout, /npm run setup -- --join/);
  assert.match(result.stdout, /check\(s\) failed/);
});

test("doctor passes on a fresh install, then catches a loose token file, a removed MCP entry and a rejected token", async (t) => {
  const home = tempHome(t);
  let reject = false;
  const api = await fakeApi(t, {
    "GET /v1/health": health,
    "GET /v1/mirror/memories": () => (reject ? { status: 401, json: { error: { code: "unauthorized", message: "no" } } } : oneMemory()),
  });
  signIn(home, api.url, { expiresIn: 200 * 86400 * 1000 });
  const installed = await cli(home, "install", "--engines", "claude");
  assert.equal(installed.code, 0, installed.stderr);

  const healthy = await cli(home, "doctor");
  assert.equal(healthy.code, 0, healthy.stdout + healthy.stderr);
  assert.match(healthy.stdout, /ok\s+Back office\s+.* is up \(version 0\.1\.0\)/);
  assert.match(healthy.stdout, /ok\s+Token accepted/);
  assert.match(healthy.stdout, /ok\s+Claude Code files\s+hooks and the mirror MCP entry are in place/);
  assert.match(healthy.stdout, /All set/);

  // The doctor changes nothing: the files it checks are as install left them.
  const claudeJson = enginePaths(home).claude.mcp;
  const before = readFileSync(claudeJson, "utf8");

  chmodSync(kitPaths(home).config, 0o644);
  const loose = await cli(home, "doctor");
  assert.equal(loose.code, 1);
  assert.match(loose.stdout, /FAIL\s+Kit token file\s+readable by others: .*config\.json is 0644/);
  assert.match(loose.stdout, /chmod 600/);
  chmodSync(kitPaths(home).config, 0o600);

  const settings = readJsonObject(claudeJson);
  writeFileSync(claudeJson, JSON.stringify({ ...settings, mcpServers: {} }), { mode: 0o600 });
  const unwired = await cli(home, "doctor");
  assert.equal(unwired.code, 1);
  assert.match(unwired.stdout, /FAIL\s+Claude Code files\s+.*\.claude\.json would change/);
  writeFileSync(claudeJson, before, { mode: 0o600 });

  // A remembered failed sign-in for mirror hides a working header from Claude Code: that is broken wiring, not a note.
  const cache = enginePaths(home).claude.needsAuthCache;
  writeFileSync(cache, JSON.stringify({ mirror: { timestamp: 1 } }));
  const cached = await cli(home, "doctor");
  assert.equal(cached.code, 1);
  assert.match(cached.stdout, /FAIL\s+Claude Code files\s+.*mcp-needs-auth-cache\.json would change/);
  writeFileSync(cache, "{}\n");

  reject = true;
  const rejected = await cli(home, "doctor");
  assert.equal(rejected.code, 1);
  assert.match(rejected.stdout, /FAIL\s+Token accepted\s+the back office refused this token/);
  assert.equal(readFileSync(claudeJson, "utf8"), before);
  // Nor anything in the back office: it never recalls (which would mark memories used and write to the memory log).
  assert.ok(api.requests.every((request) => request.method === "GET" && request.path !== "/v1/mirror/context"));
});

test("doctor leaves an MCP entry of the owner's own alone, whatever its mode", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { "GET /v1/health": health, "GET /v1/mirror/memories": oneMemory });
  signIn(home, api.url);
  const config = enginePaths(home).codex.mcp;
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(config, '[mcp_servers.mirror]\nurl = "https://example.invalid/mcp"\n', { mode: 0o644 });
  chmodSync(config, 0o644);
  const installed = await cli(home, "install", "--engines", "codex");
  assert.equal(installed.code, 0, installed.stderr);
  const result = await cli(home, "doctor");
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /holds the kit token/);
  assert.match(result.stdout, /warn\s+Codex files\s+.*already defines the MCP server "mirror"/);
  // The entry is the owner's, so the passing line doesn't claim the kit put it there.
  assert.doesNotMatch(result.stdout, /ok\s+Codex files\s+hooks and the mirror MCP entry are in place/);
  assert.match(result.stdout, /ok\s+Codex files\s+the kit's hooks and files are in place; install left the file\(s\) below as is/);
});

test("doctor says when the address answers but isn't the back office", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { "GET /v1/health": () => ({ status: 200, json: { hello: "world" } }) });
  signIn(home, api.url);
  const result = await cli(home, "doctor");
  assert.equal(result.code, 1);
  assert.match(result.stdout, /FAIL\s+Back office\s+.*not the back office's health check/);
  assert.doesNotMatch(result.stdout, /Token accepted/);
});

test("export pages through memory and writes owner-only markdown and JSON", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, {
    "GET /v1/mirror/memories": (request) =>
      request.query.get("cursor")
        ? // The second page repeats one memory, as a write mid-export would: it is kept once.
          {
            json: {
              memories: [memory("m2", "repo:demo-app", "Run the linter before pushing."), memory("m3", "global", "Use metric units.")],
              nextCursor: null,
            },
          }
        : {
            json: {
              memories: [
                memory("m1", "global", "Prefer small pull requests.\nOne change per PR.", {
                  pinned: true,
                  type: "rule",
                  reinforcements: 2,
                }),
                memory("m2", "repo:demo-app", "Run the linter before pushing."),
              ],
              nextCursor: "next",
            },
          },
    "GET /v1/mirror/persona": () => ({ json: persona }),
  });
  signIn(home, api.url);
  const out = join(home, "export");
  const result = await cli(home, "export", "--out", out);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Exported 3 memories and 1 departments/);
  // Two passes of two pages: the second pass confirms nothing moved while it read.
  assert.equal(api.requests.filter((r) => r.path === "/v1/mirror/memories").length, 4);
  assert.doesNotMatch(result.stdout, /kept changing/);
  assert.equal(api.requests[0]?.headers.authorization, "Bearer test-token");

  const global = readFileSync(join(out, "memories", "global.md"), "utf8");
  assert.match(global, /^# global/);
  assert.match(
    global,
    /## Pinned\n\n- \*\*rule\*\* \(`m1`, updated 2026-01-02, reinforced 2×\): Prefer small pull requests\.\n  One change per PR\./,
  );
  assert.match(global, /## Not pinned\n\n- \*\*fact\*\* \(`m3`/);
  assert.match(readFileSync(join(out, "memories", "repo-demo-app.md"), "utf8"), /^# repo:demo-app/);
  const departments = readFileSync(join(out, "departments.md"), "utf8");
  assert.match(departments, /## research\n\nReads and summarises\./);
  assert.match(departments, /`weekly-reading`, every 168 h/);
  assert.match(readFileSync(join(out, "README.md"), "utf8"), /3 memories in 2 namespaces, 1 departments/);
  const json = readJsonObject(join(out, "mirror.json"));
  assert.ok(Array.isArray(json.memories) && json.memories.length === 3);
  assert.equal(statSync(join(out, "mirror.json")).mode & 0o777, 0o600);
  assert.equal(statSync(join(out, "memories")).mode & 0o777, 0o700);

  const again = await cli(home, "export", "--out", out);
  assert.equal(again.code, 1);
  assert.match(again.stderr, /already exists and isn't empty/);
});

test("export defaults to a folder in the home directory, never the current one", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, {
    "GET /v1/mirror/memories": () => ({ json: { memories: [], nextCursor: null } }),
    "GET /v1/mirror/persona": () => ({ json: { ...persona, agents: [] } }),
  });
  signIn(home, api.url);
  const result = await cli(home, "export");
  assert.equal(result.code, 0, result.stderr);
  const folder = join(home, `agent-economy-export-${new Date().toISOString().slice(0, 10)}`);
  assert.ok(result.stdout.includes(folder));
  assert.match(readFileSync(join(folder, "README.md"), "utf8"), /0 memories in 0 namespaces/);
});

test("export writes nothing when memory keeps changing while it reads, so a retry can use the same folder", async (t) => {
  const home = tempHome(t);
  let tick = 0;
  let busy = true;
  const api = await fakeApi(t, {
    "GET /v1/mirror/memories": () => ({
      json: {
        memories: [
          memory("m1", "global", "Busy.", { updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, busy ? tick++ : tick)).toISOString() }),
        ],
        nextCursor: null,
      },
    }),
    "GET /v1/mirror/persona": () => ({ json: persona }),
  });
  signIn(home, api.url);
  const result = await cli(home, "export");
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, /kept changing while it was read .* nothing was written/);
  assert.equal(api.requests.filter((r) => r.path === "/v1/mirror/memories").length, 3);
  const folder = join(home, `agent-economy-export-${new Date().toISOString().slice(0, 10)}`);
  assert.equal(existsSync(folder), false);

  busy = false;
  const retry = await cli(home, "export");
  assert.equal(retry.code, 0, retry.stderr);
  assert.match(readFileSync(join(folder, "README.md"), "utf8"), /1 memories in 1 namespaces/);
});

test("renderExport gives colliding namespace names their own files", () => {
  assert.equal(namespaceFile("repo:My App"), "repo-my-app.md");
  const files = renderExport({
    exportedAt: "2026-01-03T00:00:00.000Z",
    api: "https://example.invalid",
    memories: [memory("a", "repo:x", "one"), memory("b", "repo-x", "two")],
    persona: { markdown: "", agents: [], memoryMode: "approve", version: "v" },
  });
  assert.ok(files.has("memories/repo-x.md"));
  assert.ok(files.has("memories/repo-x-2.md"));
  assert.equal(files.get("persona.md"), "No persona sections yet.\n");
});

test("export needs a kit token", (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, "x"));
  return cli(home, "export").then((result) => {
    assert.equal(result.code, 1);
    assert.match(result.stderr, /no kit token/);
  });
});

test("the doctor compares this machine's kit with the back office's release", () => {
  assert.equal(versionCheck("0.2.0", undefined), undefined, "nothing to compare with an unreachable back office");
  assert.equal(versionCheck("0.2.0", "0.2.0")?.level, "ok");
  const skew = versionCheck("0.1.0", "0.2.0");
  assert.equal(skew?.level, "warn");
  assert.match(skew?.detail ?? "", /kit is 0\.1\.0, the back office is 0\.2\.0/);
  assert.equal(skew?.fix, UPDATE_HINT);
  assert.match(versionCheck(undefined, "0.2.0")?.detail ?? "", /predates version stamps/);
});
