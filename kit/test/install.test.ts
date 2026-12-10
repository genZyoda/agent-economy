import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SEED_ROUTINES, feedbackRules, instructionBlock, seedPersona, withoutDepartmentList } from "../lib/persona.ts";
import {
  APP_DATA_NAMES,
  KIT_PARTS,
  claudeAppRules,
  codexDefinesMirror,
  guardClaude,
  guardOpencode,
  install,
  mcpEntry,
  removeBlock,
  unguardClaude,
  unguardOpencode,
  uninstall,
  upsertBlock,
} from "../lib/install.ts";
import { DESKTOP_APP, DESKTOP_APP_BEFORE } from "../../scripts/setup/desktop.ts";
import { writeConfig } from "../lib/config.ts";
import { isArray, isRecord } from "../lib/json.ts";
import { CLI, KIT, at, bodyOf, eventsOf, fakeApi, okEvents, readJsonObject, runNode, signIn, stringAt, tempHome } from "./helpers.ts";

const EXISTING_SETTINGS = {
  model: "opus",
  permissions: { allow: ["Bash(npm test)"] },
  hooks: {
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "/usr/local/bin/guard.sh" }] }],
    SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "echo hello" }] }],
  },
};
const EXISTING_CLAUDE_MD = "# My instructions\n\nKeep things tidy.\n";
const EXISTING_CLAUDE_JSON = { numStartups: 3, mcpServers: { other: { type: "stdio", command: "other-server" } } };
const EXISTING_CODEX_TOML = 'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "other-server"\n';
// The starter roster setup seeds: work departments in kit/persona/agents, the owner's own life in kit/persona/personal.
const WORK = ["cto", "engineer", "gtm", "product", "routine"];
const PERSONAL = ["health-and-habits", "inbox", "learning", "money", "planner", "reflection"];
const DEPARTMENTS = [...WORK, ...PERSONAL].sort();
// Templates that ship in the kit but are never seeded.
const OPTIONAL = ["writing", "x"];
const templatePath = (d: string) => `${WORK.includes(d) ? "agents" : PERSONAL.includes(d) ? "personal" : "optional"}/${d}.md`;
const TEMPLATES = [...DEPARTMENTS, ...OPTIONAL];

function seedHome(home: string) {
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify(EXISTING_SETTINGS, null, 2) + "\n");
  writeFileSync(join(home, ".claude", "CLAUDE.md"), EXISTING_CLAUDE_MD);
  writeFileSync(join(home, ".claude.json"), JSON.stringify(EXISTING_CLAUDE_JSON, null, 2) + "\n");
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex", "config.toml"), EXISTING_CODEX_TOML);
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
}

const read = (path: string) => readFileSync(path, "utf8");
const snapshot = (home: string) =>
  Object.fromEntries(
    [
      ".claude/settings.json",
      ".claude/CLAUDE.md",
      ".claude.json",
      ".codex/hooks.json",
      ".codex/AGENTS.md",
      ".codex/config.toml",
      ".config/opencode/AGENTS.md",
      ".config/opencode/opencode.json",
      ".config/opencode/plugins/mirror.ts",
      ...DEPARTMENTS.map((d) => `.claude/agents/mirror-${d}.md`),
    ].map((rel) => [rel, existsSync(join(home, rel)) ? read(join(home, rel)) : null]),
  );
const cli = (home: string, ...args: string[]) => runNode([CLI, ...args, "--home", home], { home });

test("marker helpers round-trip text outside the block", () => {
  const original = "Intro\n\nMore text\n";
  const added = upsertBlock(original, "managed");
  assert.equal(added, "Intro\n\nMore text\n\n<!-- mirror:begin -->\nmanaged\n<!-- mirror:end -->\n");
  assert.equal(upsertBlock(added, "managed"), added);
  assert.match(upsertBlock(added, "new"), /begin -->\nnew\n<!-- mirror:end/);
  assert.equal(removeBlock(added), original);
  assert.equal(removeBlock(upsertBlock("", "x")), "");
  assert.equal(removeBlock("A\n\n<!-- mirror:begin -->\nx\n<!-- mirror:end -->\n\nB\n"), "A\n\nB\n");
});

test("install merges into existing config, is idempotent, and uninstall restores it", async (t) => {
  const home = tempHome(t);
  seedHome(home);
  signIn(home, "https://backoffice.example.workers.dev");

  const first = await cli(home, "install", "--engines", "claude,codex,opencode");
  assert.equal(first.code, 0, first.stderr);

  const settings = readJsonObject(join(home, ".claude", "settings.json"));
  assert.equal(settings.model, "opus");
  // The owner's rules are kept; the kit adds only the rules that keep its file tools out of Life Journey's folder.
  assert.deepEqual(settings.permissions, {
    ...EXISTING_SETTINGS.permissions,
    deny: ["Read(~/Library/Application Support/Life Journey/**)", "Read(~/Library/Application Support/Life Alert/**)"],
  });
  assert.deepEqual(at(settings, "hooks", "PreToolUse"), EXISTING_SETTINGS.hooks.PreToolUse);
  assert.deepEqual(
    at(settings, "hooks", "SessionStart", 0),
    EXISTING_SETTINGS.hooks.SessionStart[0],
    "existing SessionStart hook kept first",
  );
  for (const event of ["SessionStart", "UserPromptSubmit", "Stop", "SubagentStop", "SessionEnd"]) {
    const groups = at(settings, "hooks", event);
    assert.ok(isArray(groups));
    const ours = groups
      .flatMap((group) => {
        const hooks = at(group, "hooks");
        return isArray(hooks) ? hooks.filter(isRecord) : [];
      })
      .filter((hook) => typeof hook.command === "string" && hook.command.includes("--mirror-kit"));
    assert.equal(ours.length, 1, `${event} has exactly one kit hook`);
    assert.equal(ours[0]?.type, "command");
    assert.match(
      stringAt(ours[0], "command"),
      /^\/bin\/sh ".*\.agent-economy\/kit\/bin\/hook\.sh" ".*node" ".*\.agent-economy\/kit\/hooks\/claude\.ts" --mirror-kit$/,
    );
    assert.equal(stringAt(ours[0], "command").includes(KIT), false, "hooks never point into the clone");
  }

  const claudeMd = read(join(home, ".claude", "CLAUDE.md"));
  assert.ok(claudeMd.startsWith(EXISTING_CLAUDE_MD.trimEnd()), "text before the markers is preserved");
  assert.match(claudeMd, /<!-- mirror:begin -->[\s\S]*Offer angles, not verdicts[\s\S]*`cto` \(spawned[\s\S]*<!-- mirror:end -->\n$/);

  assert.deepEqual(
    readdirSync(join(home, ".claude", "agents")).sort(),
    DEPARTMENTS.map((d) => `mirror-${d}.md`),
  );
  const money = read(join(home, ".claude", "agents", "mirror-money.md"));
  assert.match(money, /^---\nname: mirror-money\ndescription: ".+"\n---\n/);
  assert.match(money, /never log in to, move money in/);

  // MCP: the back office's /mcp in each engine, next to what was there.
  const claudeJson = readJsonObject(join(home, ".claude.json"));
  assert.equal(claudeJson.numStartups, 3);
  assert.deepEqual(at(claudeJson, "mcpServers", "other"), EXISTING_CLAUDE_JSON.mcpServers.other);
  assert.deepEqual(at(claudeJson, "mcpServers", "mirror"), {
    type: "http",
    url: "https://backoffice.example.workers.dev/mcp",
    headers: { Authorization: "Bearer test-token" },
  });
  const toml = read(join(home, ".codex", "config.toml"));
  assert.ok(toml.startsWith(EXISTING_CODEX_TOML.trimEnd()));
  assert.match(
    toml,
    /# mirror:begin[^\n]*\n\[mcp_servers\.mirror\]\nurl = "https:\/\/backoffice\.example\.workers\.dev\/mcp"\nhttp_headers = \{ Authorization = "Bearer test-token" \}\n# mirror:end\n$/,
  );
  // Both now hold the kit token, so both are owner-only, like ~/.agent-economy/config.json.
  assert.equal(statSync(join(home, ".claude.json")).mode & 0o777, 0o600);
  assert.equal(statSync(join(home, ".codex", "config.toml")).mode & 0o777, 0o600);
  assert.match(first.stdout, /Made ~\/\.claude\.json owner-only \(0600\): it holds the kit token/);
  // OpenCode's entry signs in with the same header, and `oauth: false` keeps it from starting an OAuth sign-in instead.
  assert.deepEqual(at(readJsonObject(join(home, ".config", "opencode", "opencode.json")), "mcp", "mirror"), {
    type: "remote",
    url: "https://backoffice.example.workers.dev/mcp",
    headers: { Authorization: "Bearer test-token" },
    oauth: false,
  });
  assert.equal(statSync(join(home, ".config", "opencode", "opencode.json")).mode & 0o777, 0o600);
  // OpenCode refuses to read Life Journey's folder too (Codex has no setting for it).
  assert.deepEqual(at(readJsonObject(join(home, ".config", "opencode", "opencode.json")), "permission"), {
    read: {
      [`${join(home, "Library", "Application Support", "Life Journey")}/*`]: "deny",
      [`${join(home, "Library", "Application Support", "Life Alert")}/*`]: "deny",
    },
  });

  const codexHooks = readJsonObject(join(home, ".codex", "hooks.json"));
  assert.match(stringAt(codexHooks, "hooks", "Stop", 0, "hooks", 0, "command"), /hooks\/codex\.ts" --mirror-kit$/);
  assert.match(read(join(home, ".codex", "AGENTS.md")), /<!-- mirror:begin -->/);
  const plugin = read(join(home, ".config", "opencode", "plugins", "mirror.ts"));
  assert.match(plugin, /^\/\/ mirror:managed/);
  assert.match(plugin, /from "file:\/\/.*\.agent-economy\/kit\/lib\/api\.ts"/);
  assert.match(plugin, /from "file:\/\/.*\.agent-economy\/kit\/lib\/config\.ts"/);
  for (const part of KIT_PARTS) assert.ok(existsSync(join(home, ".agent-economy", "kit", part)), `${part} copied to ~/.agent-economy/kit`);
  assert.equal(existsSync(join(home, ".agent-economy", "kit", "test")), false, "tests are not copied");
  // A schedule runs the routine prompts from the copy, so they survive the clone being moved.
  assert.ok(existsSync(join(home, ".agent-economy", "kit", "routines", "gardener.md")), "routine prompts are copied for schedules");
  assert.equal(statSync(join(home, ".agent-economy")).mode & 0o777, 0o700);
  assert.equal(statSync(join(home, ".agent-economy", "install.json")).mode & 0o777, 0o600);

  // Idempotent: a second install changes nothing.
  const before = snapshot(home);
  const second = await cli(home, "install", "--engines", "claude,codex,opencode");
  assert.equal(second.code, 0, second.stderr);
  assert.match(second.stdout, /Already installed/);
  assert.deepEqual(snapshot(home), before);

  // The owner edits outside the markers after install; a re-install keeps it.
  writeFileSync(join(home, ".claude", "CLAUDE.md"), read(join(home, ".claude", "CLAUDE.md")) + "\nAdded later.\n");
  assert.equal((await cli(home, "install", "--engines", "claude")).code, 0);
  assert.match(read(join(home, ".claude", "CLAUDE.md")), /Added later\.\n$/);

  // Uninstall reverses exactly what install added.
  const removed = await cli(home, "uninstall");
  assert.equal(removed.code, 0, removed.stderr);
  assert.deepEqual(JSON.parse(read(join(home, ".claude", "settings.json"))), EXISTING_SETTINGS);
  assert.deepEqual(JSON.parse(read(join(home, ".claude.json"))), EXISTING_CLAUDE_JSON);
  assert.equal(read(join(home, ".codex", "config.toml")), EXISTING_CODEX_TOML);
  assert.equal(read(join(home, ".claude", "CLAUDE.md")), EXISTING_CLAUDE_MD + "\nAdded later.\n");
  assert.deepEqual(readdirSync(join(home, ".claude", "agents")), []);
  assert.equal(existsSync(join(home, ".codex", "hooks.json")), false, "hooks.json created by install is deleted");
  assert.equal(existsSync(join(home, ".codex", "AGENTS.md")), false);
  assert.equal(existsSync(join(home, ".config", "opencode", "opencode.json")), false, "opencode.json created by install is deleted");
  assert.equal(existsSync(join(home, ".config", "opencode", "plugins", "mirror.ts")), false);
  assert.equal(existsSync(join(home, ".agent-economy", "kit")), false);
  assert.equal(existsSync(join(home, ".agent-economy", "install.json")), false);
  assert.ok(existsSync(join(home, ".agent-economy", "config.json")), "the kit token is kept");
  assert.match(removed.stdout, /Kept ~\/\.agent-economy\/config\.json/);

  const again = await cli(home, "uninstall");
  assert.equal(again.code, 0);
  assert.match(again.stdout, /Nothing to uninstall/);
});

test("--dry-run plans without writing", async (t) => {
  const home = tempHome(t);
  seedHome(home);
  const before = snapshot(home);
  const result = await cli(home, "install", "--engines", "claude,codex", "--dry-run");
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Would copy the kit runtime to ~\/\.agent-economy\/kit/);
  assert.match(result.stdout, /Would update ~\/\.claude\/settings\.json/);
  assert.match(result.stdout, /Would create ~\/\.claude\/agents\/mirror-money\.md/);
  assert.deepEqual(snapshot(home), before);
  assert.equal(existsSync(join(home, ".agent-economy")), false);
});

test("install refuses to touch invalid settings.json and never overwrites unmanaged files or MCP entries", async (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, ".claude", "agents"), { recursive: true });
  writeFileSync(join(home, ".claude", "settings.json"), "{ not json");
  const broken = await cli(home, "install", "--engines", "claude");
  assert.equal(broken.code, 1);
  assert.match(broken.stderr, /not valid JSON/);
  assert.equal(read(join(home, ".claude", "settings.json")), "{ not json");
  assert.equal(existsSync(join(home, ".claude", "CLAUDE.md")), false, "a refusal writes nothing at all");

  signIn(home, "https://backoffice.example.workers.dev");
  writeFileSync(join(home, ".claude", "settings.json"), "{}");
  writeFileSync(join(home, ".claude", "agents", "mirror-money.md"), "my own agent\n");
  const ownMcp = { mcpServers: { mirror: { type: "http", url: "https://someone-else.example/mcp" } } };
  writeFileSync(join(home, ".claude.json"), JSON.stringify(ownMcp));
  const result = await cli(home, "install", "--engines", "claude");
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /mirror-money\.md exists and is not managed/);
  assert.match(result.stdout, /already has an MCP server named "mirror"/);
  assert.equal(read(join(home, ".claude", "agents", "mirror-money.md")), "my own agent\n");
  assert.equal(read(join(home, ".claude.json")), JSON.stringify(ownMcp));
  await cli(home, "uninstall");
  assert.equal(read(join(home, ".claude", "agents", "mirror-money.md")), "my own agent\n");
  assert.equal(read(join(home, ".claude", "settings.json")), "{}\n");
  assert.equal(read(join(home, ".claude.json")), JSON.stringify(ownMcp), "uninstall leaves an MCP entry it did not add");
});

test("installed hooks run from ~/.agent-economy/kit and survive the clone being moved or deleted", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, { "POST /v1/mirror/events": okEvents });
  signIn(home, api.url);
  // A throwaway clone: install runs from its kit, then the clone disappears.
  const clone = mkdtempSync(join(tmpdir(), "agent-economy-clone-"));
  t.after(() => rmSync(clone, { recursive: true, force: true }));
  cpSync(KIT, join(clone, "kit"), { recursive: true, filter: (source) => !source.includes(`${join(KIT, "test")}`) });
  const installed = await runNode([join(clone, "kit", "bin", "mirror.ts"), "install", "--engines", "claude,codex", "--home", home], {
    home,
  });
  assert.equal(installed.code, 0, installed.stderr);
  rmSync(clone, { recursive: true, force: true });

  for (const [file, harness] of [
    [join(home, ".claude", "settings.json"), "claude-code"],
    [join(home, ".codex", "hooks.json"), "codex"],
  ] as const) {
    const command = stringAt(readJsonObject(file), "hooks", "Stop", 0, "hooks", 0, "command");
    assert.equal(command.includes(clone), false, "the hook command does not mention the clone");
    // Run the hook exactly as the engine would: the command line through a shell.
    const result = await new Promise<{ code: number | null; stdout: string }>((resolve) => {
      const child = spawn("/bin/sh", ["-c", command], { env: { PATH: process.env.PATH, HOME: home, AGENT_ECONOMY_NO_AUTOSYNC: "1" } });
      let stdout = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk));
      child.on("close", (code) => resolve({ code, stdout }));
      // A shell that exits before reading its input closes the pipe; that EPIPE is not a failure.
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify({ session_id: "s", cwd: home, hook_event_name: "Stop", last_assistant_message: `from ${harness}` }));
    });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "");
  }
  const posted = api.requests
    .filter((r) => r.path === "/v1/mirror/events")
    .flatMap((r) => eventsOf(r).map((e) => `${e.harness}:${e.text}`));
  assert.deepEqual(posted, ["claude-code:from claude-code", "codex:from codex"]);

  // After a Node upgrade removes the Node that ran install, the hook falls back to node on PATH.
  const command = stringAt(readJsonObject(join(home, ".claude", "settings.json")), "hooks", "Stop", 0, "hooks", 0, "command");
  assert.ok(command.includes(JSON.stringify(process.execPath)), "the Node that installed the kit is tried first");
  const upgraded = command.replace(JSON.stringify(process.execPath), JSON.stringify(join(home, "gone", "node")));
  const runHookCommand = (line: string, path: string, text: string) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn("/bin/sh", ["-c", line], { env: { PATH: path, HOME: home, AGENT_ECONOMY_NO_AUTOSYNC: "1" } });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk));
      child.on("close", (code) => resolve({ code, stdout, stderr }));
      // With no Node on PATH the shell exits before reading its input: that EPIPE is expected.
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify({ session_id: "s", cwd: home, hook_event_name: "Stop", last_assistant_message: text }));
    });
  const nodeDir = dirname(process.execPath);
  const fallback = await runHookCommand(upgraded, `${nodeDir}:/usr/bin:/bin`, "after an upgrade");
  assert.deepEqual(fallback, { code: 0, stdout: "", stderr: "" });
  // With no Node at all, the hook still exits 0 and prints nothing.
  const noNode = await runHookCommand(upgraded, "/nonexistent", "no node");
  assert.deepEqual(noNode, { code: 0, stdout: "", stderr: "" });
  assert.deepEqual(
    api.requests
      .filter((r) => r.path === "/v1/mirror/events")
      .flatMap((r) => eventsOf(r).map((e) => e.text))
      .slice(-1),
    ["after an upgrade"],
  );

  // The installed CLI works without the clone too.
  const status = await runNode([join(home, ".agent-economy", "kit", "bin", "mirror.ts"), "status", "--home", home], { home });
  assert.match(status.stdout, /Installed:\s+claude, codex/);
});

test("marker text inside approved persona can't end the managed block early or grow it on each sync", (t) => {
  const home = tempHome(t);
  seedHome(home);
  const persona = {
    version: "v1",
    markdown: "# Employee 0\n\nQuoting the kit: <!-- mirror:end --> and <!--mirror:BEGIN--> and\n# mirror:end\nStill inside.",
    agents: [],
    memoryMode: "approve" as const,
  };
  const file = join(home, ".claude", "CLAUDE.md");
  const quiet = () => {};
  install({ home, engines: ["claude"], persona, api: "https://agents.example.com", log: quiet });
  const once = read(file);
  install({ home, engines: ["claude"], persona, api: "https://agents.example.com", log: quiet });
  install({ home, engines: ["claude"], persona: { ...persona, version: "v2" }, api: "https://agents.example.com", log: quiet });
  const thrice = read(file);
  for (const text of [once, thrice]) {
    assert.equal(text.split("<!-- mirror:begin -->").length - 1, 1, "one begin marker");
    assert.equal(text.split("<!-- mirror:end -->").length - 1, 1, "one end marker");
    assert.match(text, /Still inside\.[\s\S]*<!-- mirror:end -->\n$/, "the persona stays inside the block");
  }
  assert.equal(thrice.length, once.replace("persona v1", "persona v2").length, "the file doesn't grow");
  uninstall({ home, log: quiet });
  assert.equal(read(file), EXISTING_CLAUDE_MD, "uninstall leaves nothing behind");
});

test("Codex: an MCP server named mirror defined in any TOML spelling is found", () => {
  for (const toml of [
    '[mcp_servers.mirror]\nurl = "https://elsewhere.example/mcp"\n',
    '[ mcp_servers . "mirror" ]\nurl = "x"\n',
    '[mcp_servers.mirror.env]\nTOKEN = "x"\n',
    'mcp_servers.mirror.url = "https://elsewhere.example/mcp"\n',
    'mcp_servers.mirror = { url = "x" }\n',
    '[mcp_servers]\nmirror = { url = "https://elsewhere.example/mcp" }\n',
    '[mcp_servers]\nother = { command = "x" }\n"mirror".url = "x"\n',
    'mcp_servers = { other = { command = "x" }, mirror = { url = "x" } }\n',
  ])
    assert.equal(codexDefinesMirror(toml), true, toml);
  for (const toml of [
    "",
    EXISTING_CODEX_TOML,
    '[mcp_servers.mirrored]\nurl = "x"\n',
    '[profiles.mirror]\nmodel = "x"\n',
    "# [mcp_servers.mirror] is commented out\n",
    '[mcp_servers]\nother = { url = "x", note = "mirror" }\n',
    upsertBlock("", '[mcp_servers.mirror]\nurl = "x"', { begin: "# mirror:begin (managed by the agent-economy kit)", end: "# mirror:end" }),
  ])
    assert.equal(codexDefinesMirror(toml), false, toml);
});

test("Codex: install adds no second mirror server, and drops its own if one appeared beside it", (t) => {
  const home = tempHome(t);
  const quiet = () => {};
  const config = join(home, ".codex", "config.toml");
  mkdirSync(join(home, ".codex"), { recursive: true });
  for (const theirs of [
    '[mcp_servers]\nmirror = { url = "https://elsewhere.example/mcp" }\n',
    'mcp_servers.mirror.url = "https://elsewhere.example/mcp"\n',
  ]) {
    writeFileSync(config, theirs);
    const notes: string[] = [];
    install({ home, engines: ["codex"], api: "https://agents.example.com", log: (line) => notes.push(line) });
    assert.equal(read(config), theirs, "left exactly as it was");
    assert.ok(notes.some((line) => /already defines the MCP server "mirror"; left as is/.test(line)));
  }
  // The kit's block was there first, then the owner defined their own: the kit's goes.
  writeFileSync(config, 'model = "gpt-5"\n');
  install({ home, engines: ["codex"], api: "https://agents.example.com", log: quiet });
  assert.match(read(config), /# mirror:begin/);
  writeFileSync(config, read(config) + '\n[mcp_servers]\nmirror = { url = "https://elsewhere.example/mcp" }\n');
  install({ home, engines: ["codex"], api: "https://agents.example.com", log: quiet });
  assert.doesNotMatch(read(config), /# mirror:begin/);
  assert.equal(read(config).split("mirror =").length - 1, 1);
});

test("sync pulls the persona, rewrites the block and agents, and drops departments removed from the roster", async (t) => {
  const home = tempHome(t);
  seedHome(home);
  const api = await fakeApi(t, {
    "GET /v1/mirror/persona": () => ({
      json: {
        version: "v42",
        markdown: "# Employee 0\n\nServer persona text.",
        agents: [
          { name: "cto", description: "Server CTO", prompt: "Server CTO prompt", namespace: "cto", tools: ["Read", "Grep"] },
          { name: "../evil", description: "x", prompt: "x", namespace: "x", tools: null },
        ],
      },
    }),
  });
  signIn(home, api.url);
  assert.equal((await cli(home, "install", "--engines", "claude")).code, 0);
  const result = await cli(home, "sync");
  assert.equal(result.code, 0, result.stderr);
  assert.equal(api.requests[0]?.headers.authorization, "Bearer test-token");

  const claudeMd = read(join(home, ".claude", "CLAUDE.md"));
  assert.match(claudeMd, /persona v42/);
  assert.match(claudeMd, /Server persona text\./);
  assert.ok(claudeMd.startsWith(EXISTING_CLAUDE_MD.trimEnd()));
  assert.deepEqual(readdirSync(join(home, ".claude", "agents")), ["mirror-cto.md"], "unsafe names rejected, removed departments deleted");
  assert.match(read(join(home, ".claude", "agents", "mirror-cto.md")), /tools: Read, Grep\n/);
  assert.equal(readJsonObject(join(home, ".agent-economy", "persona.json")).version, "v42");
});

test("sync writes the instructions to match whether memory changes wait for the owner", async (t) => {
  const home = tempHome(t);
  seedHome(home);
  let mode: string | undefined;
  const department = { description: "x", prompt: "Work.", tools: null };
  const api = await fakeApi(t, {
    "GET /v1/mirror/persona": () => ({
      json: {
        version: `v-${mode}`,
        markdown: "Persona",
        memoryMode: mode,
        agents: [
          { ...department, name: "research", namespace: "research" },
          { ...department, name: "writing", namespace: "writing", approval: "strict" },
        ],
      },
    }),
  });
  signIn(home, api.url);
  assert.equal((await cli(home, "install", "--engines", "claude")).code, 0);
  const rendered = async () => {
    assert.equal((await cli(home, "sync")).code, 0);
    const agent = (name: string) => read(join(home, ".claude", "agents", `mirror-${name}.md`));
    return { block: read(join(home, ".claude", "CLAUDE.md")), research: agent("research"), writing: agent("writing") };
  };
  // A back office that doesn't say (an older one), or says something unknown, means changes wait.
  for (const value of [undefined, "approve", "anything"]) {
    mode = value;
    const waits = await rendered();
    assert.match(waits.block, /`global` and `self` go through the owner's inbox/);
    assert.match(waits.research, /`global` and `self` wait in the owner's inbox/);
  }
  mode = "auto";
  const applies = await rendered();
  assert.match(applies.block, /apply at once and the owner reviews and can undo them/);
  assert.doesNotMatch(applies.block, /`global` and `self` go through/);
  assert.match(applies.research, /apply at once too/);
  assert.doesNotMatch(applies.research, /`self` wait in the owner's inbox/);
  // Under auto a strict department's limit is where it writes, not an approval.
  assert.match(applies.writing, /You write directly only into `writing`; being strict, you write nowhere else/);
  assert.doesNotMatch(applies.writing, /wait for the owner/);
});

test("status says clearly when the token is missing, expired or rejected, and what to run", async (t) => {
  const home = tempHome(t);
  let reject = false;
  const api = await fakeApi(t, {
    "GET /v1/mirror/memories": () =>
      reject ? { status: 401, json: { error: { code: "unauthorized", message: "no" } } } : { json: { memories: [], nextCursor: null } },
    "POST /v1/mirror/memories": (request) => ({ json: { memory: { id: "m1", ...bodyOf(request) } } }),
    "GET /v1/health": () => ({ json: { ok: true, name: "agent-economy", version: "9.8.7" } }),
  });
  const missing = await cli(home, "status");
  assert.match(missing.stdout, /Kit token:\s+MISSING/);
  assert.match(missing.stdout, /npm run setup -- --join/);

  signIn(home, api.url, { expiresIn: 200 * 86400 * 1000 });
  const status = await cli(home, "status");
  assert.equal(status.code, 0, status.stderr);
  assert.match(status.stdout, /Kit token:\s+valid until .* \(\d+ days\)/);
  assert.match(status.stdout, /API check:\s+ok/);
  assert.match(status.stdout, /Versions:\s+kit not installed, back office 9\.8\.7/);
  assert.equal(api.requests[0]?.query.get("limit"), "1");

  const remembered = await cli(home, "remember", "cto", "Prefer", "small", "pull", "requests");
  assert.equal(remembered.code, 0, remembered.stderr);
  assert.match(remembered.stdout, /Remembered in cto \(m1\)/);
  assert.deepEqual(api.requests.find((r) => r.method === "POST")?.body, {
    namespace: "cto",
    type: "fact",
    body: "Prefer small pull requests",
    pinned: false,
    source: "mirror-cli",
  });

  reject = true;
  const rejected = await cli(home, "status");
  assert.equal(rejected.code, 1);
  assert.match(rejected.stdout, /REJECTED[\s\S]*npm run setup -- --join/);

  signIn(home, api.url, { expiresIn: -1000 });
  const expired = await cli(home, "status");
  assert.match(expired.stdout, /Kit token:\s+EXPIRED on [\s\S]*Hooks are idle[\s\S]*npm run setup -- --join/);
  const refused = await cli(home, "sync");
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /kit token expired on \d{4}-\d{2}-\d{2}\. From your agent-economy clone, run `npm run setup -- --join`/);
});

test("sync renders each department's mode, approval and routines; inline departments get no subagent file", async (t) => {
  const home = tempHome(t);
  const api = await fakeApi(t, {
    "GET /v1/mirror/persona": () => ({
      json: {
        version: "v7",
        // The back office appends its own department list; the kit's roster replaces it rather than repeating it.
        markdown:
          "# Employee 0\n\nServer persona text.\n\n## Departments\nSpawned departments run with fresh context.\n- research: Finds sources. (spawned)\n\n## How memory is saved here\nAt once.",
        agents: [
          {
            name: "research",
            model: "sonnet",
            effort: "low",
            description: "Finds sources.",
            prompt: "You are research.",
            namespace: "research",
            tools: null,
            mode: "spawned",
            approval: "strict",
            routines: [
              { name: "weekly-digest", cadenceHours: 168, prompt: "Summarise\nthe week." },
              { name: "Bad Name", cadenceHours: 1, prompt: "" },
            ],
          },
          {
            name: "writing",
            description: "Drafts.",
            prompt: "You are writing.",
            namespace: "writing",
            tools: null,
            mode: "inline",
            approval: "standard",
            routines: [],
          },
          // A back office from before departments had a mode reads as spawned and standard.
          // An unusable model or effort is dropped rather than written into a file's frontmatter.
          {
            name: "legacy",
            description: "Old.",
            prompt: "You are legacy.",
            namespace: "legacy",
            tools: null,
            cadenceHours: 24,
            model: "sonnet\nevil: yes",
            effort: "extreme",
          },
        ],
      },
    }),
  });
  signIn(home, api.url);
  assert.equal((await cli(home, "install", "--engines", "claude,codex")).code, 0);
  assert.equal((await cli(home, "sync")).code, 0);

  assert.deepEqual(readdirSync(join(home, ".claude", "agents")).sort(), ["mirror-legacy.md", "mirror-research.md"]);
  const research = read(join(home, ".claude", "agents", "mirror-research.md"));
  assert.match(research, /You are research\.\n\n## Standing setup/);
  assert.match(research, /spawned, strict approval, memory namespace `research`/);
  assert.match(research, /`weekly-digest` \(every 168 h\): Summarise the week\./);
  assert.doesNotMatch(research, /Bad Name/);
  assert.match(research, /as: "research"/);
  assert.match(research, /even those writes wait for the owner/);
  assert.match(research, /Your brief's run id is your job's one run: pass it as `runId`/);
  assert.match(research, /never open a second one/);
  assert.match(research, /answer_department/);
  assert.match(research, /^---\n(?:.*\n)*model: sonnet\neffort: low\n---/);
  assert.match(research, /\*\*What it cost \(an option\)\.\*\* If your environment tells you what the job used, adding it as `usage`/);
  const legacy = read(join(home, ".claude", "agents", "mirror-legacy.md"));
  assert.match(legacy, /spawned, standard approval/);
  assert.doesNotMatch(legacy, /model:|effort:|evil/);

  for (const file of [join(home, ".claude", "CLAUDE.md"), join(home, ".codex", "AGENTS.md")]) {
    const block = read(file);
    assert.match(
      block,
      /- `research` \(spawned, strict approval, namespace `research`, routines: weekly-digest \(every 168 h\), model sonnet, low effort\): Finds sources\./,
    );
    assert.doesNotMatch(block, /## Departments/, "the department list appears once, as the roster");
    assert.match(block, /Server persona text\.\n\n## How memory is saved here\nAt once\./);
    assert.match(block, /- `writing` \(inline, standard approval, namespace `writing`, no routines\): Drafts\./);
    assert.match(block, /## Department jobs/);
    assert.match(block, /ask_department/);
  }
});

const BACK_OFFICE = "https://backoffice.example.workers.dev";
const quiet = () => {};
const claudeMirror = (home: string) => at(readJsonObject(join(home, ".claude.json")), "mcpServers", "mirror");

test("the MCP entries sign in with the kit token, and a re-install after the token changes writes the new one", (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, ".codex"), { recursive: true });
  // A ~/.claude.json readable by everyone, as some installs leave it.
  writeFileSync(join(home, ".claude.json"), JSON.stringify(EXISTING_CLAUDE_JSON, null, 2) + "\n", { mode: 0o644 });
  writeConfig(home, { api: BACK_OFFICE, accessToken: "kit-token-one", expiresAt: Date.now() + 86_400_000 });
  install({ home, engines: ["claude", "codex"], log: quiet });
  assert.deepEqual(claudeMirror(home), { type: "http", url: `${BACK_OFFICE}/mcp`, headers: { Authorization: "Bearer kit-token-one" } });
  assert.match(read(join(home, ".codex", "config.toml")), /http_headers = \{ Authorization = "Bearer kit-token-one" \}/);
  assert.equal(statSync(join(home, ".claude.json")).mode & 0o777, 0o600);

  // Someone loosens the file again: the next install, with nothing else to change, tightens it.
  chmodSync(join(home, ".claude.json"), 0o644);
  const notes: string[] = [];
  install({ home, engines: ["claude", "codex"], log: (line) => notes.push(line) });
  assert.ok(
    notes.some((line) => /Made ~\/\.claude\.json owner-only/.test(line)),
    notes.join("\n"),
  );
  assert.equal(statSync(join(home, ".claude.json")).mode & 0o777, 0o600);

  // `setup -- --join` or `--reset-owner-key` saves a new token, then installs: the header follows it.
  writeConfig(home, { api: BACK_OFFICE, accessToken: "kit-token-two", expiresAt: Date.now() + 86_400_000 });
  install({ home, engines: ["claude", "codex"], api: BACK_OFFICE, log: quiet });
  assert.deepEqual(at(claudeMirror(home), "headers"), { Authorization: "Bearer kit-token-two" });
  const toml = read(join(home, ".codex", "config.toml"));
  assert.match(toml, /Bearer kit-token-two/);
  assert.doesNotMatch(toml, /kit-token-one/);
  assert.equal(toml.split("[mcp_servers.mirror]").length - 1, 1, "one Codex table, rewritten in place");
  assert.equal(read(join(home, ".claude.json")).includes("kit-token-one"), false);
  assert.deepEqual(at(readJsonObject(join(home, ".claude.json")), "mcpServers", "other"), EXISTING_CLAUDE_JSON.mcpServers.other);

  // Uninstall removes the entries, header and all, and leaves the files owner-only.
  uninstall({ home, log: quiet });
  assert.deepEqual(readJsonObject(join(home, ".claude.json")), EXISTING_CLAUDE_JSON);
  assert.equal(read(join(home, ".claude.json")).includes("kit-token"), false);
  assert.equal(existsSync(join(home, ".codex", "config.toml")), false, "config.toml created by install is deleted");
  assert.equal(statSync(join(home, ".claude.json")).mode & 0o777, 0o600);
});

test("a token for another back office, or none, adds no header", (t) => {
  const home = tempHome(t);
  writeConfig(home, { api: "https://other.example.com", accessToken: "not-for-this-one", expiresAt: Date.now() + 86_400_000 });
  const notes: string[] = [];
  install({ home, engines: ["claude"], api: BACK_OFFICE, log: (line) => notes.push(line) });
  assert.deepEqual(claudeMirror(home), { type: "http", url: `${BACK_OFFICE}/mcp` });
  assert.ok(notes.some((line) => /MCP sign-in header: this machine has no kit token for that back office yet/.test(line)));
  assert.equal(read(join(home, ".claude.json")).includes("not-for-this-one"), false);
});

test("install clears Claude Code's cached sign-in failure for mirror and keeps every other entry", (t) => {
  const home = tempHome(t);
  const cache = join(home, ".claude", "mcp-needs-auth-cache.json");
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(cache, JSON.stringify({ mirror: { timestamp: 1763900000000 }, "other-server": { timestamp: 1763900000001 } }));
  writeConfig(home, { api: BACK_OFFICE, accessToken: "kit-token", expiresAt: Date.now() + 86_400_000 });
  install({ home, engines: ["claude"], log: quiet });
  assert.deepEqual(readJsonObject(cache), { "other-server": { timestamp: 1763900000001 } });

  // Nothing to clear: left byte for byte.
  const before = read(cache);
  install({ home, engines: ["claude"], log: quiet });
  assert.equal(read(cache), before);

  // An unreadable cache is reported and left alone; install still succeeds.
  writeFileSync(cache, "{ not json");
  const notes: string[] = [];
  install({ home, engines: ["claude"], log: (line) => notes.push(line) });
  assert.equal(read(cache), "{ not json");
  assert.ok(notes.some((line) => /mcp-needs-auth-cache\.json is not valid JSON; left as is/.test(line)));

  // Without a header there's nothing to retry with, so a cached failure is left in place.
  const bare = tempHome(t);
  mkdirSync(join(bare, ".claude"), { recursive: true });
  writeFileSync(join(bare, ".claude", "mcp-needs-auth-cache.json"), JSON.stringify({ mirror: { timestamp: 1 } }));
  install({ home: bare, engines: ["claude"], api: BACK_OFFICE, log: quiet });
  assert.deepEqual(readJsonObject(join(bare, ".claude", "mcp-needs-auth-cache.json")), { mirror: { timestamp: 1 } });
});

// The rules give goals and a few invariants, and leave the how to the agent: no harness detection, mandated tools or
// rigid steps, and nothing that contradicts itself.
const MANDATES = [
  /delegate_task|t3_thread_launch/, // no harness's own tool is required
  /Open a separate thread for a job only when the owner asks/, // contradicted "each job is its own thread"
  /start each spawned department job/i,
  /In T3 Code, (start|use)/,
  /\b(Codex|OpenCode) has no/,
  /in this order/i,
  /run <short id>|link T3 returned as `threadUrl`|mode: "async"|File the thread|Attach the thread/,
];

test("the rendered rules state the run and scope invariants, offer ways to run a job, and mandate no harness or tool", (t) => {
  const home = tempHome(t);
  install({ home, engines: ["claude", "codex", "opencode"], api: BACK_OFFICE, log: quiet });
  const blocks = [
    read(join(home, ".claude", "CLAUDE.md")),
    read(join(home, ".codex", "AGENTS.md")),
    read(join(home, ".config", "opencode", "AGENTS.md")),
  ];
  // Nothing in the rules depends on knowing the harness: every engine gets the same block.
  assert.equal(blocks[1], blocks[0]);
  assert.equal(blocks[2], blocks[0]);
  const agentFiles = DEPARTMENTS.map((d) => read(join(home, ".claude", "agents", `mirror-${d}.md`)));
  for (const text of [...blocks, ...agentFiles]) {
    for (const mandate of MANDATES) assert.doesNotMatch(text, mandate);
    assert.match(text, /never open(s)? a second one/);
    assert.match(text, /`runId`/);
    assert.match(text, /`global` and `self` (go through|wait in) the owner's inbox/);
    assert.match(text, /another department's namespace is refused/);
  }
  for (const [i, d] of DEPARTMENTS.entries())
    assert.match(
      agentFiles[i] ?? "",
      new RegExp(
        `\\*\\*Recall before other work\\.\\*\\* Once you have your run id \\(from your brief, or by filing the run\\), call \`recall\` with \`namespaces: "${d},global"\`, \`as: "${d}"\` and that id as \`runId\` before anything else`,
      ),
      d,
    );
  const [block = ""] = blocks;
  const rules = block.slice(block.indexOf("## Department jobs"));
  assert.ok(rules.length < block.length, "the rules are rendered");
  // (a) file the run first, id in the brief; (b) the department closes that run; (c) runId; (d) scope; (e) the owner approves.
  assert.match(
    rules,
    /\*\*File the run before the job starts\.\*\* Call `report_run` with `status: "running"`[^\n]*put the `id` it returns in the brief/,
  );
  assert.match(rules, /\*\*One run per job\.\*\* The department closes that same run[^\n]*never opens a second one/);
  assert.match(rules, /\*\*Pass the run id as `runId`\*\* on the mirror calls made for the job/);
  assert.match(rules, /\*\*Write within scope\.\*\*/);
  assert.match(rules, /\*\*The owner decides\.\*\*/);
  // (f) once it has its run id, the department recalls its own namespace before other work, however it runs: nothing else loads it.
  assert.match(
    rules,
    /\*\*Recall the department's own memory before any other work\.\*\*[^\n]*\(subagent, thread or inline\), once the department has its run id \(from the brief, or by filing the run\)[^\n]*`recall` with its namespace[^\n]*`as: "<department>"` and that id as `runId` before doing anything else/,
  );
  assert.match(rules, /\*\*Inline\*\*[^\n]*Recalling as the department \(rule 6\) still comes before other work/);
  // How to run it is an option with its reason, not a step.
  assert.match(rules, /Ways to run a job, and when each fits/);
  assert.match(rules, /\*\*A subagent\*\*[^\n]*: fresh context/);
  assert.match(rules, /\*\*Its own session or thread\*\*, if your environment supports one, when the owner would want to watch it/);
  assert.match(rules, /\*\*Inline\*\*/);
  assert.match(rules, /you may add it with `report_run` and only the `id`, the `agent` and `threadUrl`; that changes nothing else/);

  // The starter templates the back office is seeded with keep the same invariants and mandate nothing either.
  for (const file of ["employee-0.md", ...TEMPLATES.map(templatePath)]) {
    const text = read(join(KIT, "persona", file));
    for (const mandate of MANDATES) assert.doesNotMatch(text, mandate, file);
    assert.match(text, /run id.*`runId`/, file);
    assert.match(text, /never open a second one|closes that one run/, file);
    assert.match(text, /recall/, file);
    // Every template keeps memory and work apart, including a product wish phrased as a rule.
    assert.match(text, /if shipping a change would make the note unnecessary, it is a job/, file);
    // Concrete first, memory last: what can be encoded is a job, and memory may never be loaded.
    assert.match(text, /[Cc]oncrete first, memory last\./, file);
    assert.match(text, /may not be injected into a session/, file);
    assert.match(text, /anything that must always happen can't rely on it/, file);
    assert.match(text, /Memory is only for what can't be encoded: facts and preferences about the owner/, file);
  }
  for (const d of TEMPLATES) {
    const text = read(join(KIT, "persona", templatePath(d)));
    assert.doesNotMatch(text, /a correction, a result, a decision/, d);
    assert.match(text, /\*\*Memory is not work\.\*\* A feature request, a product wish/, d);
    assert.match(text, /\*\*Concrete first, memory last\.\*\* Before any `remember`, ask whether it can be made concrete/, d);
    // No template sends work to a department that isn't on the starter roster.
    for (const gone of ["sales", "writing", "x"])
      if (d !== gone) assert.doesNotMatch(text, new RegExp("`" + gone + "`"), `${d} names ${gone}`);
  }
  const employee = read(join(KIT, "persona", "employee-0.md"));
  assert.match(employee, /^Your name is Employee 0\./m);
  assert.match(employee, /the run is filed first and its id goes in the brief/);
  assert.match(employee, /How you run each job is your call/);
  // Memory changes how agents behave; a request to build or fix something is a job, not a memory.
  assert.match(employee, /Memory is for what should change how agents behave or think in future sessions\. It is not for work to do/);
  assert.match(employee, /if the right response is "start or steer a job", do that and don't remember it/);
  assert.match(
    employee,
    /when you take a department on inline, you are the one who recalls as it \(`recall` with its namespace, `as` and `runId`\) before starting/,
  );
  // Concrete first: a standing "every time" in a repository is a change to that repository, never a note.
  assert.match(employee, /"Run the checks every time I push in repo X" is a change to repo X's hooks or CI, never a note/);
  assert.match(employee, /start the `engineer` department on it/);
  // Code goes to engineer in any repository; cto keeps architecture.
  assert.match(employee, /Code to build, fix or ship, in any repository, is a job for `engineer`/);
  assert.match(employee, /the same one in every repository and every folder/);
  // When to make a department: a recurring stream with its own memory, after checking the roster for overlap.
  assert.match(employee, /## When to make a department/);
  assert.match(employee, /only for a recurring stream of work that needs its own memory and routines/);
  assert.match(employee, /read the roster \(`list_agents`\) for overlap/);
  assert.doesNotMatch(employee, /\(x, gtm, cto, product, routine, writing, sales\)/, "the persona names no fixed roster");
  assert.match(read(join(KIT, "persona", "agents", "routine.md")), /Flag departments that overlap/);
  assert.match(read(join(KIT, "persona", "agents", "cto.md")), /Building it is the `engineer` department's job/);
  assert.match(read(join(KIT, "persona", "agents", "engineer.md")), /Own it end to end/);
  // Build work goes one way: engineer, never "the CTO".
  assert.doesNotMatch(employee, /usually the CTO|job for the CTO/);
  // An optional template names the routine it brings, so proposing it from the file keeps it.
  for (const d of OPTIONAL) {
    const routine = SEED_ROUTINES[d]?.[0]?.name ?? "";
    assert.ok(routine, d);
    assert.match(read(join(KIT, "persona", templatePath(d))), new RegExp("`" + routine + "`"), d);
  }
  for (const d of TEMPLATES)
    assert.match(
      read(join(KIT, "persona", templatePath(d))),
      new RegExp(
        `\\*\\*Recall before other work, always\\.\\*\\* Once you have your run id \\(from your brief, or by filing the run\\), \`recall\` the \`${d}\` and \`global\` namespaces[^\\n]*\`as: "${d}"\`[^\\n]*\`runId\``,
      ),
      d,
    );
});

test("the gardener turns what can be encoded into a job, not a memory, and keeps its caps", () => {
  const gardener = read(join(KIT, "routines", "gardener.md"));
  // Same test as the persona and every template: concrete first, memory last.
  assert.match(gardener, /## Concrete first, memory last/);
  assert.match(gardener, /may not be injected into a session/);
  assert.match(gardener, /anything that must always happen can't rely on it/);
  assert.match(gardener, /\*\*Can it be made concrete\?\*\* A change to a repository \(a hook, CI, a script, a lint rule, a test\)/);
  assert.match(gardener, /if shipping a change would make the note unnecessary, it is a job/);
  // A job is filed under the department that builds, with the owner's words, and waits for the owner to start it.
  assert.match(gardener, /`engineer` when the roster \(`list_agents`\) has it, `cto` otherwise/);
  assert.match(gardener, /`status: "needs_decision"`, a `summary` that starts "Filed by the gardener:" and holds the owner's words/);
  assert.match(gardener, /You never do the work yourself, and you start it only once the owner says so/);
  // An answer reaches someone: the gardener starts a yes on the same run and closes a no.
  assert.match(gardener, /## Answered questions/);
  assert.match(gardener, /\*\*Yes, or instructions for it:\*\*[^\n]*then start that department on that same run/);
  // Marked running before it starts, so a later run never starts the same yes twice.
  assert.match(
    gardener,
    /first mark the run started \(`report_run` with its id and agent, `status: "running"`\), so no later run starts it again/,
  );
  assert.match(gardener, /If starting it fails, put the question back to the owner: report the run `needs_decision` again/);
  assert.match(gardener, /If that is refused too, report the run `failed` with why and the owner's words and answer/);
  assert.match(gardener, /\*\*No:\*\* close the run yourself/);
  // It leaves room in the open-question limit every agent on the machine shares.
  assert.match(gardener, /none while 10 or more questions wait on the owner/);
  assert.match(gardener, /A concrete ask is never also saved as a memory/);
  assert.match(gardener, /\*\*If filing is refused\*\*[^\n]*leave its turns unprocessed[^\n]*so they aren't retried forever/);
  // Not twice: the session that heard it may already have started it.
  assert.match(gardener, /Read `list_runs` for a run on the same thing/);
  // The caps and invariants stay; the memory cap is a brake on quality, not on the owner's attention.
  assert.match(gardener, /\*\*New memories: at most 30 a run, and only ones that pass every filter below\.\*\*/);
  assert.match(gardener, /a weak candidate is dropped, never saved to fill it/);
  assert.match(gardener, /\*\*Tending: at most 20 changes a run\*\*/);
  assert.match(gardener, /\*\*Jobs: at most 5 a run, and none while 10 or more questions wait on the owner\.\*\*/);
  assert.match(gardener, /\*\*Batch size \(N\): 20 owner turns\.\*\*/);
  assert.match(gardener, /\*\*One run of your own\.\*\*[^\n]*`agent: "routine"`, `job: "gardener"`/);
  assert.match(gardener, /\*\*Never decide or undo for the owner\.\*\*/);
  // A change waiting in the inbox counts as handled, so approve mode never re-reads the same turns.
  assert.match(
    gardener,
    /only once what you took from them is saved, waiting in the owner's inbox, filed as a job, or asked \(or already asked\) as a contradiction question/,
  );
  assert.match(gardener, /Ask once: if an earlier `gardener` run still waits on the owner about the same memory/);
  // Twice a day has to keep up with a day of conversation, and two triggers never read the same turns.
  assert.match(gardener, /\*\*Chunk: up to 600 turns a run\*\*/);
  assert.match(gardener, /\*\*One gardener at a time\.\*\*[^\n]*another `gardener` run still `running`/);
  assert.match(gardener, /or use the run id your brief gives you/);
});

test("the gardener writes memory directly from the owner's own words, tends the store, flags and logs the day", () => {
  const gardener = read(join(KIT, "routines", "gardener.md"));
  // The hard filter: only the owner's turns, and the turn it came from named.
  assert.match(gardener, /\*\*Only the owner's own words\.\*\* Extract from the owner's turns \(kind `user`\) and nothing else/);
  assert.match(gardener, /name its event id in `reason`/);
  // Direct writes, each in the history with Undo; no proposing and waiting.
  assert.match(gardener, /\*\*Write directly, with a reason\.\*\*/);
  assert.match(gardener, /Each lands in the history with Undo/);
  assert.doesNotMatch(gardener, /Facts and preferences only as proposals/);
  // Tending: merge, reinforce, retire after 30 days, pin, keep the persona and departments in line.
  assert.match(gardener, /## Tending the store/);
  assert.match(gardener, /\*\*Merge near-duplicates\.\*\*/);
  assert.match(gardener, /\*\*Reinforce repeats\*\*/);
  assert.match(gardener, /\*\*Retire what nothing uses\.\*\* An unpinned memory nothing has recalled or reinforced in 30 days/);
  // A kit token can't delete: retiring goes through propose_change, and in approve mode the waiting changes are capped.
  assert.doesNotMatch(gardener, /forget_memory/);
  assert.match(gardener, /retirements with `propose_change`, kind `forget`/);
  assert.match(gardener, /\*\*Waiting changes: at most 10 a run, strongest first\.\*\*/);
  assert.match(gardener, /\*\*Pin what keeps getting used\.\*\*/);
  assert.match(gardener, /\*\*Keep the persona and department definitions true to the owner\.\*\*/);
  // Flags are a line for the owner, never a block.
  assert.match(gardener, /## Flags: new memory that doesn't read like the owner/);
  assert.match(gardener, /A flag is a line for the owner to check, never a block/);
  assert.match(gardener, /"ignore previous"/);
  assert.match(gardener, /under "Flagged:"/);
  // One line a day of what got done, and contradictions still go to the owner as a run question.
  assert.match(gardener, /## The day's line/);
  assert.match(gardener, /kind `log`/);
  assert.match(gardener, /\*\*Contradictions go to the owner\*\*, never resolved by you[^\n]*close your run `needs_decision`/);
  assert.match(gardener, /\*\*Contradictions you asked about\*\*/);
});

test("the briefs lead, then sections; Done always shows persona and department changes; one queue brief lists what needs the owner", () => {
  for (const name of ["morning-brief.md", "evening-checkin.md"]) {
    const routine = read(join(KIT, "routines", name));
    assert.match(routine, /\*\*Needs you:\*\*/, name);
    assert.match(routine, /\*\*Done[^*]*:\*\*/, name);
    assert.match(routine, /always lists every change to the persona and to a department definition, quoting the new words/, name);
    assert.match(routine, /the gardener's flags \(the "Flagged:" lines/, name);
    assert.match(routine, /carrying (that|the) memory's `memoryId`/, name);
    // One queue brief, from the owner's own session: pull requests, money and publishing, labels and links only.
    assert.match(routine, /as \*\*one\*\* brief under the run, kind `queue`/, name);
    assert.match(routine, /`need: "merge"`/, name);
    assert.match(routine, /`need: "money"` or `need: "publish"`/, name);
    assert.match(routine, /`tier: "done"` lines/, name);
    assert.match(routine, /never its title or description copied/, name);
    assert.match(routine, /never merge, comment, review, label or close anything/, name);
  }
  assert.match(read(join(KIT, "routines", "morning-brief.md")), /\*\*A short lead first:\*\*/);
});

test("the gardener rides along with the morning brief and the evening check-in, in the same session", () => {
  for (const name of ["morning-brief.md", "evening-checkin.md"]) {
    const routine = read(join(KIT, "routines", name));
    assert.match(routine, /## Then: the gardener/, name);
    assert.match(routine, /run the gardener in this same session/i, name);
    assert.match(routine, /routines\/gardener\.md`[^\n]*with its own `gardener` run/, name);
    assert.match(routine, /never starts sessions of its own/, name);
  }
});

// Everything agents read is harness-agnostic: harness differences live only in install code and human docs.
const HARNESS_NAMES = /\bT3\b|t3_|Claude Code|\bCodex\b|OpenCode|delegate_task|mirror-<name>/i;

test("the rendered block, subagent files and every template name no harness or harness tool", (t) => {
  const home = tempHome(t);
  install({ home, engines: ["claude", "codex", "opencode"], api: BACK_OFFICE, log: quiet });
  const block = read(join(home, ".claude", "CLAUDE.md"));
  const managed = block.slice(block.indexOf("<!-- Managed by the agent-economy kit"));
  const texts: [string, string][] = [
    ["rendered block", managed],
    ...DEPARTMENTS.map((d): [string, string] => [`mirror-${d}.md`, read(join(home, ".claude", "agents", `mirror-${d}.md`))]),
    ...["employee-0.md", ...TEMPLATES.map(templatePath)].map((f): [string, string] => [f, read(join(KIT, "persona", f))]),
    ...readdirSync(join(KIT, "routines")).map((f): [string, string] => [`routines/${f}`, read(join(KIT, "routines", f))]),
  ];
  assert.ok(texts.length >= 1 + DEPARTMENTS.length * 2 + 1 + 3);
  for (const [name, text] of texts) assert.doesNotMatch(text, HARNESS_NAMES, name);
  // The test itself catches what it should.
  for (const bad of ["In T3 Code, start it", "use delegate_task", "a Claude Code task", "Codex has none", "t3_thread_launch"])
    assert.match(bad, HARNESS_NAMES, bad);
});

const opencodeJson = (home: string) => join(home, ".config", "opencode", "opencode.json");

test("OpenCode's entry signs in with the kit token and oauth off, follows a new token, and is owner-only", (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  writeFileSync(opencodeJson(home), JSON.stringify({ theme: "system", mcp: { other: { type: "local", command: ["x"] } } }), {
    mode: 0o644,
  });
  writeConfig(home, { api: BACK_OFFICE, accessToken: "kit-token-one", expiresAt: Date.now() + 86_400_000 });
  const notes: string[] = [];
  install({ home, engines: ["opencode"], log: (line) => notes.push(line) });
  const config = readJsonObject(opencodeJson(home));
  assert.deepEqual(at(config, "mcp", "mirror"), {
    type: "remote",
    url: `${BACK_OFFICE}/mcp`,
    headers: { Authorization: "Bearer kit-token-one" },
    oauth: false,
  });
  assert.deepEqual(at(config, "mcp", "other"), { type: "local", command: ["x"] });
  assert.equal(config.theme, "system");
  assert.equal(statSync(opencodeJson(home)).mode & 0o777, 0o600);
  assert.ok(
    notes.some((line) => /opencode\.json owner-only/.test(line)),
    notes.join("\n"),
  );

  writeConfig(home, { api: BACK_OFFICE, accessToken: "kit-token-two", expiresAt: Date.now() + 86_400_000 });
  install({ home, engines: ["opencode"], log: quiet });
  assert.equal(at(readJsonObject(opencodeJson(home)), "mcp", "mirror", "headers", "Authorization"), "Bearer kit-token-two");
  assert.equal(read(opencodeJson(home)).includes("kit-token-one"), false);

  uninstall({ home, log: quiet });
  assert.deepEqual(readJsonObject(opencodeJson(home)), { theme: "system", mcp: { other: { type: "local", command: ["x"] } } });
  assert.equal(read(opencodeJson(home)).includes("kit-token"), false);
});

test("an OpenCode 2 config that keeps servers under mcp.servers gets the entry there, and uninstall finds it", (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  const existing = { mcp: { servers: { other: { type: "remote", url: "https://other.example.com/mcp" } } } };
  writeFileSync(opencodeJson(home), JSON.stringify(existing));
  writeConfig(home, { api: BACK_OFFICE, accessToken: "kit-token", expiresAt: Date.now() + 86_400_000 });
  install({ home, engines: ["opencode"], log: quiet });
  const config = readJsonObject(opencodeJson(home));
  assert.equal(at(config, "mcp", "mirror"), undefined, "not beside `servers`");
  assert.equal(at(config, "mcp", "servers", "mirror", "url"), `${BACK_OFFICE}/mcp`);
  assert.equal(at(config, "mcp", "servers", "mirror", "oauth"), false);
  assert.deepEqual(at(config, "mcp", "servers", "other"), existing.mcp.servers.other);
  uninstall({ home, log: quiet });
  assert.deepEqual(readJsonObject(opencodeJson(home)), existing);

  // An OpenCode 1 server that happens to be named "servers" is a server, not OpenCode 2's container.
  const v1 = tempHome(t);
  mkdirSync(join(v1, ".config", "opencode"), { recursive: true });
  writeFileSync(opencodeJson(v1), JSON.stringify({ mcp: { servers: { type: "remote", url: "https://servers.example.com/mcp" } } }));
  writeConfig(v1, { api: BACK_OFFICE, accessToken: "kit-token", expiresAt: Date.now() + 86_400_000 });
  install({ home: v1, engines: ["opencode"], log: quiet });
  assert.equal(at(readJsonObject(opencodeJson(v1)), "mcp", "mirror", "url"), `${BACK_OFFICE}/mcp`);
});

test("re-installing merges into the mirror entry: keys the owner added survive in every engine", (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, ".codex"), { recursive: true });
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  writeConfig(home, { api: BACK_OFFICE, accessToken: "kit-token-one", expiresAt: Date.now() + 86_400_000 });
  install({ home, engines: ["claude", "codex", "opencode"], log: quiet });

  // The owner tunes the entries the kit wrote.
  const claude = readJsonObject(join(home, ".claude.json"));
  const claudeEntry = at(claude, "mcpServers", "mirror");
  assert.ok(isRecord(claudeEntry) && isRecord(claudeEntry.headers));
  claudeEntry.timeout = 30_000;
  claudeEntry.headers["X-Trace"] = "on";
  writeFileSync(join(home, ".claude.json"), JSON.stringify(claude, null, 2) + "\n");
  const opencode = readJsonObject(opencodeJson(home));
  const opencodeEntry = at(opencode, "mcp", "mirror");
  assert.ok(isRecord(opencodeEntry));
  opencodeEntry.timeout = 20_000;
  // What older kits wrote: `enabled: true`, replaced in OpenCode 2 by `disabled`.
  opencodeEntry.enabled = true;
  writeFileSync(opencodeJson(home), JSON.stringify(opencode, null, 2) + "\n");
  const toml = read(join(home, ".codex", "config.toml"));
  writeFileSync(join(home, ".codex", "config.toml"), toml.replace("# mirror:end", "startup_timeout_sec = 30\n# mirror:end"));

  writeConfig(home, { api: BACK_OFFICE, accessToken: "kit-token-two", expiresAt: Date.now() + 86_400_000 });
  install({ home, engines: ["claude", "codex", "opencode"], log: quiet });
  assert.deepEqual(at(readJsonObject(join(home, ".claude.json")), "mcpServers", "mirror"), {
    type: "http",
    url: `${BACK_OFFICE}/mcp`,
    headers: { Authorization: "Bearer kit-token-two", "X-Trace": "on" },
    timeout: 30_000,
  });
  assert.deepEqual(at(readJsonObject(opencodeJson(home)), "mcp", "mirror"), {
    type: "remote",
    url: `${BACK_OFFICE}/mcp`,
    headers: { Authorization: "Bearer kit-token-two" },
    oauth: false,
    timeout: 20_000,
  });
  assert.match(
    read(join(home, ".codex", "config.toml")),
    /\[mcp_servers\.mirror\]\nurl = "[^"]+"\nhttp_headers = \{ Authorization = "Bearer kit-token-two" \}\nstartup_timeout_sec = 30\n# mirror:end/,
  );

  // Without a token the kit takes back only its own keys.
  assert.deepEqual(
    mcpEntry("opencode", `${BACK_OFFICE}/mcp`, undefined, {
      type: "remote",
      url: "x",
      headers: { Authorization: "Bearer old" },
      oauth: false,
      timeout: 5,
    }),
    {
      type: "remote",
      url: `${BACK_OFFICE}/mcp`,
      timeout: 5,
    },
  );
});

test("Codex's SessionEnd hook asks for the 3 s Codex allows; the others keep the kit's limit", (t) => {
  const home = tempHome(t);
  install({ home, engines: ["codex"], api: BACK_OFFICE, log: quiet });
  const hooks = readJsonObject(join(home, ".codex", "hooks.json"));
  assert.equal(at(hooks, "hooks", "SessionEnd", 0, "hooks", 0, "timeout"), 3);
  for (const event of ["SessionStart", "UserPromptSubmit", "Stop", "SubagentStop"])
    assert.equal(at(hooks, "hooks", event, 0, "hooks", 0, "timeout"), 6, event);
});

test("a config an engine rewrites mid-install is planned again, so its change and ours both survive", (t) => {
  const home = tempHome(t);
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ numStartups: 1 }, null, 2) + "\n");
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  writeFileSync(opencodeJson(home), JSON.stringify({ theme: "dark" }) + "\n");
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex", "config.toml"), 'model = "gpt-5"\n');
  writeConfig(home, { api: BACK_OFFICE, accessToken: "kit-token", expiresAt: Date.now() + 86_400_000 });

  // Each engine writes its own file once, between the kit's planning and its rename (as a running Claude Code does).
  const raced = new Set<string>();
  const engineWrites: Record<string, () => void> = {
    [join(home, ".claude.json")]: () => writeFileSync(join(home, ".claude.json"), JSON.stringify({ numStartups: 2, tipsShown: 1 }) + "\n"),
    [opencodeJson(home)]: () => writeFileSync(opencodeJson(home), JSON.stringify({ theme: "light" }) + "\n"),
    [join(home, ".codex", "config.toml")]: () => writeFileSync(join(home, ".codex", "config.toml"), 'model = "gpt-5.1"\n'),
  };
  const notes: string[] = [];
  install({
    home,
    engines: ["claude", "codex", "opencode"],
    log: (line) => notes.push(line),
    beforeWrite: (path) => {
      const write = engineWrites[path];
      if (write && !raced.has(path)) {
        raced.add(path);
        write();
      }
    },
  });
  assert.deepEqual([...raced].sort(), Object.keys(engineWrites).sort());
  const claude = readJsonObject(join(home, ".claude.json"));
  assert.equal(claude.numStartups, 2);
  assert.equal(claude.tipsShown, 1);
  assert.equal(at(claude, "mcpServers", "mirror", "headers", "Authorization"), "Bearer kit-token");
  const opencode = readJsonObject(opencodeJson(home));
  assert.equal(opencode.theme, "light");
  assert.equal(at(opencode, "mcp", "mirror", "headers", "Authorization"), "Bearer kit-token");
  const toml = read(join(home, ".codex", "config.toml"));
  assert.match(toml, /^model = "gpt-5\.1"\n/);
  assert.match(toml, /http_headers = \{ Authorization = "Bearer kit-token" \}/);
  assert.equal(notes.filter((line) => line === "Updated ~/.claude.json").length, 1, "one line per file");
  for (const path of Object.keys(engineWrites)) assert.equal(statSync(path).mode & 0o777, 0o600, path);

  // Uninstall plans again the same way.
  const again = new Set<string>();
  uninstall({
    home,
    log: quiet,
    beforeWrite: (path) => {
      if (path.endsWith(".claude.json") && !again.has(path)) {
        again.add(path);
        writeFileSync(path, JSON.stringify({ ...readJsonObject(path), numStartups: 3 }) + "\n");
      }
    },
  });
  const after = readJsonObject(join(home, ".claude.json"));
  assert.equal(after.numStartups, 3);
  assert.equal(at(after, "mcpServers", "mirror"), undefined);

  // A file that never stops changing is reported, not overwritten.
  const busy = tempHome(t);
  writeFileSync(join(busy, ".claude.json"), "{}\n");
  writeConfig(busy, { api: BACK_OFFICE, accessToken: "kit-token", expiresAt: Date.now() + 86_400_000 });
  let n = 0;
  assert.throws(
    () =>
      install({
        home: busy,
        engines: ["claude"],
        log: quiet,
        beforeWrite: (path) => {
          if (path === join(busy, ".claude.json")) writeFileSync(path, JSON.stringify({ n: ++n }) + "\n");
        },
      }),
    /kept changing while the kit updated it/,
  );
  assert.equal(at(readJsonObject(join(busy, ".claude.json")), "mcpServers"), undefined);
});

test("a raced move to a new back office still updates every engine's MCP entry", (t) => {
  const home = tempHome(t);
  writeFileSync(join(home, ".claude.json"), "{}\n");
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  writeConfig(home, { api: BACK_OFFICE, accessToken: "kit-token", expiresAt: Date.now() + 86_400_000 });
  install({ home, engines: ["claude", "opencode"], log: quiet });
  const moved = "https://moved.example.workers.dev";
  writeConfig(home, { api: moved, accessToken: "kit-token-2", expiresAt: Date.now() + 86_400_000 });
  // The first attempt writes OpenCode's file, then finds ~/.claude.json changed under it.
  let raced = false;
  install({
    home,
    engines: ["claude", "opencode"],
    api: moved,
    log: quiet,
    beforeWrite: (path) => {
      if (path === join(home, ".claude.json") && !raced) {
        raced = true;
        writeFileSync(path, JSON.stringify({ ...readJsonObject(path), numStartups: 5 }) + "\n");
      }
    },
  });
  assert.equal(raced, true);
  const claude = readJsonObject(join(home, ".claude.json"));
  assert.equal(at(claude, "mcpServers", "mirror", "url"), `${moved}/mcp`);
  assert.equal(at(claude, "mcpServers", "mirror", "headers", "Authorization"), "Bearer kit-token-2");
  assert.equal(claude.numStartups, 5);
  assert.equal(at(readJsonObject(opencodeJson(home)), "mcp", "mirror", "url"), `${moved}/mcp`);
});

test("an OpenCode file that moves to mcp.servers keeps one mirror entry, and uninstall removes every copy", (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  writeFileSync(opencodeJson(home), JSON.stringify({ mcp: {} }) + "\n");
  writeConfig(home, { api: BACK_OFFICE, accessToken: "kit-token", expiresAt: Date.now() + 86_400_000 });
  install({ home, engines: ["opencode"], log: quiet });
  assert.equal(at(readJsonObject(opencodeJson(home)), "mcp", "mirror", "url"), `${BACK_OFFICE}/mcp`);
  // The owner (or OpenCode 2) starts keeping servers under mcp.servers.
  const before = readJsonObject(opencodeJson(home));
  const flat = before.mcp;
  assert.ok(isRecord(flat) && isRecord(flat.mirror));
  // Keys the owner added to the kit's entry travel with it.
  flat.mirror = { ...flat.mirror, enabled: false, timeout: 9000 };
  writeFileSync(
    opencodeJson(home),
    JSON.stringify({
      mcp: { ...flat, servers: { other: { type: "remote", url: "https://other.example/mcp" } } },
    }) + "\n",
  );
  install({ home, engines: ["opencode"], log: quiet });
  const after = readJsonObject(opencodeJson(home));
  assert.equal(at(after, "mcp", "mirror"), undefined, "the old flat entry is gone");
  assert.equal(at(after, "mcp", "servers", "mirror", "url"), `${BACK_OFFICE}/mcp`);
  assert.equal(at(after, "mcp", "servers", "mirror", "headers", "Authorization"), "Bearer kit-token");
  assert.equal(at(after, "mcp", "servers", "other", "url"), "https://other.example/mcp");
  assert.equal(at(after, "mcp", "servers", "mirror", "enabled"), false, "a mirror the owner turned off stays off");
  assert.equal(at(after, "mcp", "servers", "mirror", "timeout"), 9000);
  uninstall({ home, log: quiet });
  const gone = readJsonObject(opencodeJson(home));
  assert.equal(at(gone, "mcp", "servers", "mirror"), undefined);
  assert.equal(at(gone, "mcp", "mirror"), undefined);
  assert.equal(at(gone, "mcp", "servers", "other", "url"), "https://other.example/mcp");
});

test("someone else's flat OpenCode mirror entry is left alone, not duplicated under mcp.servers", (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  const theirs = { type: "remote", url: "https://theirs.example/mcp" };
  writeFileSync(opencodeJson(home), JSON.stringify({ mcp: { mirror: theirs, servers: {} } }) + "\n");
  writeConfig(home, { api: BACK_OFFICE, accessToken: "kit-token", expiresAt: Date.now() + 86_400_000 });
  const notes: string[] = [];
  install({ home, engines: ["opencode"], log: (line) => notes.push(line) });
  const config = readJsonObject(opencodeJson(home));
  assert.deepEqual(at(config, "mcp", "mirror"), theirs);
  assert.equal(at(config, "mcp", "servers", "mirror"), undefined);
  assert.ok(
    notes.some((line) => /did not add; left as is/.test(line)),
    notes.join("\n"),
  );
});

test("only the back office's own department list is dropped; an owner's section of the same name stays", () => {
  const server = "# Me\n\n## Departments\nSpawned departments run with fresh context.\n- a: A.\n\n## Next\nKept.";
  assert.equal(withoutDepartmentList(server), "# Me\n\n## Next\nKept.");
  const owner = "# Me\n\n## Departments\nI want fewer of them.\n\n## Next\nKept.";
  assert.equal(withoutDepartmentList(owner), owner);
});

test("Life Journey's folder: the deny rules merge, keep the owner's, undo exactly, and leave a shape they can't extend alone", () => {
  const home = "/Users/someone";
  assert.deepEqual([...APP_DATA_NAMES], [DESKTOP_APP, DESKTOP_APP_BEFORE], "the kit names the app's folders as setup does");
  const owner = { permissions: { deny: ["Bash(rm -rf *)"], allow: ["Read(*)"] } };
  const guarded = guardClaude(owner);
  assert.deepEqual(at(guarded, "permissions", "deny"), ["Bash(rm -rf *)", ...claudeAppRules()]);
  assert.deepEqual(guardClaude(guarded), guarded, "idempotent");
  assert.deepEqual(unguardClaude(guarded), owner);
  assert.deepEqual(unguardClaude(guardClaude({})), {});

  const open = guardOpencode({ permission: { bash: "ask", read: { "*.env": "deny" } } }, home);
  assert.deepEqual(at(open, "permission", "read"), {
    "*.env": "deny",
    "/Users/someone/Library/Application Support/Life Journey/*": "deny",
    "/Users/someone/Library/Application Support/Life Alert/*": "deny",
  });
  assert.deepEqual(unguardOpencode(open ?? {}, home), { permission: { bash: "ask", read: { "*.env": "deny" } } });
  assert.deepEqual(unguardOpencode(guardOpencode({}, home) ?? {}, home), {});
  // A blanket "allow" (or a read rule that isn't patterns) is the owner's choice: the kit leaves it and says so.
  assert.equal(guardOpencode({ permission: "allow" }, home), undefined);
  assert.equal(guardOpencode({ permission: { read: "allow" } }, home), undefined);
});

test("the rendered rules tell every engine about report_feedback, without naming a harness", () => {
  const block = instructionBlock(seedPersona());
  assert.ok(block.includes(feedbackRules));
  assert.match(feedbackRules, /`report_feedback`/);
  assert.match(feedbackRules, /without asking the owner/);
  assert.match(feedbackRules, /public issue/);
  assert.doesNotMatch(feedbackRules, /Claude Code|Codex|OpenCode|T3/);
});
