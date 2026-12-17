// `mirror install` / `uninstall` / the file half of `sync`. Every change is
// planned first as a list of file writes and deletes, so --dry-run can print
// it and a refusal (a settings file that is not valid JSON) stops before
// anything is written. Install merges: it only touches hooks tagged as ours,
// text between our markers, MCP entries it recorded as its own, and files
// carrying the managed mark. Uninstall removes exactly those, deletes files
// only when install created them and nothing else is left in them, and
// removes the installed runtime copy.
//
// The MCP entries carry this machine's kit token as an Authorization header,
// because Agent SDK sessions (T3 Code's) can't run an engine's OAuth sign-in.
// The token already sits in ~/.agent-economy/config.json (0600), so the
// engine files that now hold it are set to 0600 as well.
//
// Install also writes one OS schedule (kit/lib/routines.ts) that runs the
// department routines the back office says are due, and registers it with
// launchd or systemd for the real home only.
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { kitPaths, readConfig, readJson, writeFileAtomic, writeOwnerJson } from "./config.ts";
import { isArray, isRecord, parseJson } from "./json.ts";
import { addedDenies } from "./integrations.ts";
import { withDenies } from "./integration-off.ts";
import { KIT_DIR, MANAGED_AGENT_MARK, claudeAgentFile, currentPersona, instructionBlock, type Persona } from "./persona.ts";
import {
  activateSchedule,
  allScheduleFiles,
  checkRunning,
  readRoutineSettings,
  rememberPath,
  routinePaths,
  scheduleFiles,
  schedulePlatform,
  type Exec,
  type SchedulePlatform,
} from "./routines.ts";

export const ENGINES = ["claude", "codex", "opencode"] as const;
export type Engine = (typeof ENGINES)[number];
const isEngine = (value: unknown): value is Engine => ENGINES.some((engine) => engine === value);
export const HOOK_TAG = "--mirror-kit";
export const MARK_BEGIN = "<!-- mirror:begin -->";
export const MARK_END = "<!-- mirror:end -->";
export const TOML_MARK_BEGIN = "# mirror:begin (managed by the agent-economy kit)";
export const TOML_MARK_END = "# mirror:end";
export const PLUGIN_MARK = "// mirror:managed";
/**
 * What a Codex user still has to do after install. Codex runs a hook only once
 * the user has trusted it ("Non-managed hooks must be reviewed and trusted
 * before they run", https://learn.chatgpt.com/docs/hooks), and records trust
 * against the hook's hash, so the kit can't, and shouldn't, do it for them.
 */
export const CODEX_TRUST_NOTE =
  "Codex: one step left. Open Codex, run /hooks and trust the five agent-economy hooks. Until then Codex skips them, so sessions start without your memory and turns aren't captured (the mirror tools already work). Codex asks again if an update changes the hooks.";
/** The same step in one line, repeated in setup's final summary so it isn't lost in the install step's output. */
export const CODEX_TRUST_TODO =
  "Open Codex, run /hooks once and trust the five agent-economy hooks, or Codex sessions start without your memory.";
/** The name the back office's MCP server gets in each engine's config. */
export const MCP_NAME = "mirror";
const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "Stop", "SubagentStop", "SessionEnd"] as const;
type HookEvent = (typeof HOOK_EVENTS)[number];
// The scripts stop themselves at 1.2 s (4 s at session start); these are only the harness's outer limit.
/** Seconds each engine gives a hook; above the kit's own budget (START_BUDGET_MS) so the kit, not the engine, ends a slow run. */
const HOOK_TIMEOUT = { claude: 6, codex: 6 } as const;
/**
 * Codex caps a SessionEnd hook at 3 s and warns on every session when asked
 * for more, so its SessionEnd hook asks for exactly that (still above the
 * kit's 1.2 s turn budget).
 */
const codexTimeout = (event: HookEvent) => (event === "SessionEnd" ? 3 : HOOK_TIMEOUT.codex);
/** The runtime copied into ~/.agent-economy/kit: everything hooks, the CLI and the plugin import, and the routine prompts a schedule runs. Never tests. */
export const KIT_PARTS = ["package.json", "bin", "hooks", "lib", "persona", "routines", "templates"] as const;

export function enginePaths(home: string) {
  return {
    claude: {
      dir: join(home, ".claude"),
      settings: join(home, ".claude", "settings.json"),
      instructions: join(home, ".claude", "CLAUDE.md"),
      agents: join(home, ".claude", "agents"),
      // Claude Code keeps user-scope MCP servers in ~/.claude.json.
      mcp: join(home, ".claude.json"),
      // Where Claude Code remembers servers whose sign-in failed; a cached entry hides a working header.
      needsAuthCache: join(home, ".claude", "mcp-needs-auth-cache.json"),
    },
    codex: {
      dir: join(home, ".codex"),
      hooks: join(home, ".codex", "hooks.json"),
      instructions: join(home, ".codex", "AGENTS.md"),
      mcp: join(home, ".codex", "config.toml"),
    },
    opencode: {
      dir: join(home, ".config", "opencode"),
      instructions: join(home, ".config", "opencode", "AGENTS.md"),
      plugin: join(home, ".config", "opencode", "plugins", "mirror.ts"),
      mcp: join(home, ".config", "opencode", "opencode.json"),
      mcpJsonc: join(home, ".config", "opencode", "opencode.jsonc"),
    },
  };
}

/** Engines whose config directory exists; Claude Code when none do. */
export function detectEngines(home: string): Engine[] {
  const paths = enginePaths(home);
  const found = ENGINES.filter((engine) => existsSync(paths[engine].dir));
  return found.length ? found : ["claude"];
}

export function parseEngines(value: string): Engine[] {
  const engines = value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const known: Engine[] = [];
  for (const engine of engines) {
    if (!isEngine(engine)) throw new Error(`Unknown engine "${engine}" (use ${ENGINES.join(", ")})`);
    known.push(engine);
  }
  if (!known.length) throw new Error(`No engines given (use ${ENGINES.join(", ")})`);
  return [...new Set(known)];
}

/** The back office's MCP endpoint for an API base URL. */
export const mcpUrl = (api: string) => `${api.replace(/\/+$/, "")}/mcp`;

// ---------------------------------------------------------------- text blocks

interface Marks {
  begin: string;
  end: string;
}
const HTML_MARKS: Marks = { begin: MARK_BEGIN, end: MARK_END };
const TOML_MARKS: Marks = { begin: TOML_MARK_BEGIN, end: TOML_MARK_END };

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
const blockPattern = (marks: Marks) => new RegExp(`${escapeRegExp(marks.begin)}[\\s\\S]*?${escapeRegExp(marks.end)}`);

/**
 * The block's content with anything that looks like one of our markers
 * defused, so text inside it (an approved persona section, say) can't end
 * the block early or start a second one: each sync would otherwise leave
 * text outside the block or grow the file.
 */
export function neutralizeMarkers(content: string) {
  return content
    .replace(
      /<!--(\s*)mirror:(begin|end)(\s*)-->/gi,
      (_, before: string, which: string, after: string) => `<!--${before}mirror-${which}-text${after}-->`,
    )
    .replace(/^(\s*#\s*)mirror:(begin|end)\b/gim, (_, before: string, which: string) => `${before}mirror-${which}-text`);
}

/** Puts `content` between the markers, replacing an existing block or appending one. */
export function upsertBlock(text: string, content: string, marks: Marks = HTML_MARKS) {
  const pattern = blockPattern(marks);
  const block = `${marks.begin}\n${neutralizeMarkers(content).trim()}\n${marks.end}`;
  if (pattern.test(text)) return text.replace(pattern, () => block);
  const before = text.replace(/\s+$/, "");
  return before ? `${before}\n\n${block}\n` : `${block}\n`;
}

/** Removes the marker block and the blank lines install added around it. */
export function removeBlock(text: string, marks: Marks = HTML_MARKS) {
  const match = text.match(blockPattern(marks));
  // A non-global match always carries its index.
  if (!match || match.index === undefined) return text;
  const before = text.slice(0, match.index).replace(/\s+$/, "");
  const after = text.slice(match.index + match[0].length).replace(/^\s+/, "");
  if (!before && !after) return "";
  if (!after) return `${before}\n`;
  if (!before) return after;
  return `${before}\n\n${after}`;
}

// --------------------------------------------------------------------- hooks

type Settings = Record<string, unknown>;

const isOurs = (hook: unknown) => isRecord(hook) && typeof hook.command === "string" && hook.command.includes(HOOK_TAG);

function quote(path: string) {
  return `"${path.replace(/(["\\$`])/g, "\\$1")}"`;
}

/**
 * The command an engine runs for a hook. It goes through the kit's
 * `bin/hook.sh` launcher, which uses the Node that ran install and falls
 * back to `node` on PATH once that one is gone (after an nvm or Homebrew
 * upgrade), and never prints an error or fails the session.
 */
export function hookCommand(script: string) {
  const launcher = join(dirname(dirname(script)), "bin", "hook.sh");
  return `/bin/sh ${quote(launcher)} ${quote(process.execPath)} ${quote(script)} ${HOOK_TAG}`;
}

/** Reads a JSON settings file. Refuses to continue on invalid JSON rather than clobber it. */
function readSettings(path: string): Settings {
  if (!existsSync(path)) return {};
  return parseSettings(path, readFileSync(path, "utf8"));
}

/** Parses a JSON settings file's text; `path` only names it in the error. */
function parseSettings(path: string, text: string): Settings {
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = parseJson(text);
  } catch {
    throw new Error(`${path} is not valid JSON; fix it by hand and run install again (nothing was changed)`);
  }
  if (!isRecord(parsed)) throw new Error(`${path} is not a JSON object; nothing was changed`);
  return parsed;
}

/** Adds or updates our tagged hook for each event, keeping every other hook. `timeout` is in seconds, per event if a function. */
export function mergeHooks(settings: Settings, command: string, timeoutFor: number | ((event: HookEvent) => number)): Settings {
  const next = structuredClone(settings);
  const hooks = isRecord(next.hooks) ? next.hooks : {};
  next.hooks = hooks;
  for (const event of HOOK_EVENTS) {
    const timeout = typeof timeoutFor === "number" ? timeoutFor : timeoutFor(event);
    const existing = hooks[event];
    const groups = isArray(existing) ? existing : [];
    let found = false;
    for (const group of groups) {
      if (!isRecord(group) || !isArray(group.hooks)) continue;
      for (const hook of group.hooks) {
        if (!isRecord(hook) || !isOurs(hook)) continue;
        if (found) continue;
        found = true;
        hook.type = "command";
        hook.command = command;
        hook.timeout = timeout;
      }
    }
    if (!found) groups.push({ hooks: [{ type: "command", command, timeout }] });
    hooks[event] = groups;
  }
  return next;
}

/** Removes our tagged hooks and any group, event or hooks object left empty by that. */
export function removeHooks(settings: Settings): Settings {
  const next = structuredClone(settings);
  const hooks = next.hooks;
  if (!isRecord(hooks)) return next;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!isArray(groups)) continue;
    const kept = groups.flatMap((group) => {
      if (!isRecord(group) || !isArray(group.hooks) || !group.hooks.some(isOurs)) return [group];
      const hooks = group.hooks.filter((hook) => !isOurs(hook));
      return hooks.length ? [{ ...group, hooks }] : [];
    });
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  if (!Object.keys(hooks).length) delete next.hooks;
  return next;
}

// ------------------------------------------------- the desktop app's folder

/**
 * Life Journey keeps its sign-ins, including its pass to Approve, Deny and answer runs, in tokens.json in its own
 * data folder (under its current name and the one before). Agents never need to read it, so install asks the engines
 * that support it to refuse: Claude Code with a `Read` deny rule (it covers its file tools, not a shell command), and
 * OpenCode with a `read` deny pattern. Codex has no setting that refuses reads of a path, so nothing is written there.
 * Defence in depth only: the folder is 0700 and the pass can do nothing but those decisions. Nothing an agent has to
 * open lives there: images the owner attaches to a message are kept beside it, in "<name> Attachments".
 */
export const APP_DATA_NAMES = ["Life Journey", "Life Alert"] as const;
const appDataDir = (home: string, name: string) => join(home, "Library", "Application Support", name);
/** Claude Code's rules, relative to the home folder so no user name is written. */
export const claudeAppRules = () => APP_DATA_NAMES.map((name) => `Read(~/Library/Application Support/${name}/**)`);
/** OpenCode's patterns: absolute, since its patterns match the path a tool is given. */
export const opencodeAppPatterns = (home: string) => APP_DATA_NAMES.map((name) => `${appDataDir(home, name)}/*`);

/** The last change planned for a file, if any. */
function lastWrite(writes: FileChange[], path: string): FileChange | undefined {
  for (let i = writes.length - 1; i >= 0; i--) if (writes[i]?.path === path) return writes[i];
  return undefined;
}

/** Adds the deny rules to Claude Code's settings, keeping every rule the owner has. */
export function guardClaude(settings: Settings): Settings {
  const next = structuredClone(settings);
  const permissions = isRecord(next.permissions) ? next.permissions : {};
  const deny = isArray(permissions.deny) ? permissions.deny : [];
  for (const rule of claudeAppRules()) if (!deny.includes(rule)) deny.push(rule);
  permissions.deny = deny;
  next.permissions = permissions;
  return next;
}

/** Removes exactly the rules guardClaude adds, and any list or object left empty by that. */
export function unguardClaude(settings: Settings): Settings {
  const next = structuredClone(settings);
  const permissions = next.permissions;
  if (!isRecord(permissions) || !isArray(permissions.deny)) return next;
  const ours = new Set(claudeAppRules());
  const kept = permissions.deny.filter((rule) => typeof rule !== "string" || !ours.has(rule));
  if (kept.length) permissions.deny = kept;
  else delete permissions.deny;
  if (!Object.keys(permissions).length) delete next.permissions;
  return next;
}

/** Adds the read-deny patterns to OpenCode's config; undefined when its `permission` isn't a shape the kit can extend. */
export function guardOpencode(settings: Settings, home: string): Settings | undefined {
  const next = structuredClone(settings);
  if (next.permission !== undefined && !isRecord(next.permission)) return undefined;
  const permission = isRecord(next.permission) ? next.permission : {};
  if (permission.read !== undefined && !isRecord(permission.read)) return undefined;
  const read = isRecord(permission.read) ? permission.read : {};
  for (const pattern of opencodeAppPatterns(home)) read[pattern] = "deny";
  permission.read = read;
  next.permission = permission;
  return next;
}

/** Removes exactly the patterns guardOpencode adds, and any object left empty by that. */
export function unguardOpencode(settings: Settings, home: string): Settings {
  const next = structuredClone(settings);
  const permission = next.permission;
  if (!isRecord(permission) || !isRecord(permission.read)) return next;
  for (const pattern of opencodeAppPatterns(home)) if (permission.read[pattern] === "deny") delete permission.read[pattern];
  if (!Object.keys(permission.read).length) delete permission.read;
  if (!Object.keys(permission).length) delete next.permission;
  return next;
}

// ----------------------------------------------------------------------- MCP

/** The Authorization header that signs an engine in to the back office's MCP server with the kit token. */
export const bearer = (token: string) => `Bearer ${token}`;

type JsonEngine = "claude" | "opencode";
/** Where a JSON config keeps its MCP servers: a key path from the top of the file. */
type ServersPath = readonly string[];

/** The keys the kit owns in an MCP entry; uninstall and the merge below touch only these. */
const AUTH_HEADER = "Authorization";

/**
 * The back office's MCP entry for a JSON engine, merged into the entry the kit
 * wrote before (`previous`), so keys the owner added (a timeout, say) survive.
 * The kit sets only `type`, `url` and the sign-in: with a kit token, the
 * Authorization header (and, for OpenCode, `oauth: false`, so it never starts
 * an OAuth sign-in instead); without one, it removes them again.
 *
 * Claude Code: `type: "http"`, `url`, `headers` in ~/.claude.json.
 * OpenCode: `type: "remote"`, `url`, `headers`, `oauth`
 * (https://opencode.ai/docs/mcp-servers/: "OAuth is enabled for remote servers
 * unless `oauth` is `false`"). Older kits wrote `enabled: true`, which OpenCode 2
 * replaced with `disabled`; that one value is dropped.
 */
export function mcpEntry(
  engine: JsonEngine,
  url: string,
  token: string | undefined,
  previous: Record<string, unknown> = {},
): Record<string, unknown> {
  const entry = structuredClone(previous);
  entry.type = engine === "opencode" ? "remote" : "http";
  entry.url = url;
  const headers = isRecord(entry.headers) ? entry.headers : {};
  if (token) headers[AUTH_HEADER] = bearer(token);
  else delete headers[AUTH_HEADER];
  if (Object.keys(headers).length) entry.headers = headers;
  else delete entry.headers;
  if (engine === "opencode") {
    if (token) entry.oauth = false;
    else if (entry.oauth === false) delete entry.oauth;
    if (entry.enabled === true) delete entry.enabled;
  }
  // Keep the familiar order: type and url first.
  const { type, url: at, ...rest } = entry;
  return { type, url: at, ...rest };
}

/**
 * Where OpenCode's config keeps MCP servers. OpenCode 2 nests them under
 * `mcp.servers` ("V2 does not place server names directly under `mcp`",
 * https://opencode.ai/docs/mcp-servers/) and still reads OpenCode 1's
 * `mcp.<name>`; OpenCode 1 reads only `mcp.<name>`. So the kit writes the
 * shape the file already uses: `mcp.servers` when that key exists, else `mcp`.
 */
export function opencodeServersPath(settings: Settings): ServersPath {
  const mcp = settings.mcp;
  const servers = isRecord(mcp) ? mcp.servers : undefined;
  // A V1 server that happens to be called "servers" has a url, a command or a type of its own.
  const nested = isRecord(servers) && !("url" in servers) && !("command" in servers) && !("type" in servers);
  return nested ? ["mcp", "servers"] : ["mcp"];
}

function serversAt(settings: Settings, path: ServersPath): Record<string, unknown> | undefined {
  let current: unknown = settings;
  for (const key of path) current = isRecord(current) ? current[key] : undefined;
  return isRecord(current) ? current : undefined;
}

/** Our entry at `path`, if it is an object. */
function mcpEntryAt(settings: Settings, path: ServersPath): Record<string, unknown> | undefined {
  const entry = serversAt(settings, path)?.[MCP_NAME];
  return isRecord(entry) ? entry : undefined;
}

/** Reads the `url` of the entry named `mirror` at `path`: undefined when there is none, "" when it has no URL. */
function mcpEntryUrl(settings: Settings, path: ServersPath): string | undefined {
  const entry = serversAt(settings, path)?.[MCP_NAME];
  if (!isRecord(entry)) return entry === undefined ? undefined : "";
  return typeof entry.url === "string" ? entry.url : "";
}

function setMcpEntry(settings: Settings, path: ServersPath, entry: Record<string, unknown>): Settings {
  const next = structuredClone(settings);
  let parent: Record<string, unknown> = next;
  for (const key of path) {
    const child = parent[key];
    const container = isRecord(child) ? child : {};
    parent[key] = container;
    parent = container;
  }
  parent[MCP_NAME] = entry;
  return next;
}

/** Removes the entry at `path`, and any container that leaves empty. */
function removeMcpEntry(settings: Settings, path: ServersPath): Settings {
  const next = structuredClone(settings);
  const chain: Array<Record<string, unknown>> = [next];
  for (const key of path) {
    const child = chain[chain.length - 1]?.[key];
    if (!isRecord(child)) return next;
    chain.push(child);
  }
  delete chain[chain.length - 1]?.[MCP_NAME];
  for (let depth = path.length; depth > 0; depth--) {
    const container = chain[depth];
    const key = path[depth - 1];
    if (!container || key === undefined || Object.keys(container).length) break;
    delete chain[depth - 1]?.[key];
  }
  return next;
}

/** The lines of the kit's Codex block other than its table header, `url` and `http_headers`: keys the owner added, kept on every install. */
function codexKeptLines(text: string) {
  const match = text.match(blockPattern(TOML_MARKS));
  if (!match) return [];
  const lines = match[0].split("\n").slice(1, -1);
  const kept = lines.filter((line) => line.trim() !== `[mcp_servers.${MCP_NAME}]` && !/^\s*(url|http_headers)\s*=/.test(line));
  while (kept.length && !kept[kept.length - 1]?.trim()) kept.pop();
  while (kept.length && !kept[0]?.trim()) kept.shift();
  return kept;
}

/**
 * The TOML table Codex reads for a streamable-HTTP MCP server, between the
 * kit's markers. `http_headers` is Codex's documented "Static HTTP headers
 * included with each MCP HTTP request"
 * (https://developers.openai.com/codex/config-reference). Keys the owner added
 * to the block before (`startup_timeout_sec`, say) are kept after the kit's own.
 */
export const codexMcpBlock = (url: string, token: string | undefined, previous = "") =>
  [
    `[mcp_servers.${MCP_NAME}]`,
    `url = ${JSON.stringify(url)}`,
    ...(token ? [`http_headers = { ${AUTH_HEADER} = ${JSON.stringify(bearer(token))} }`] : []),
    ...codexKeptLines(previous),
  ].join("\n");

/** A TOML key path split on its dots, with quotes and spaces around each part removed: `mcp_servers . "mirror"` → ["mcp_servers", "mirror"]. */
function tomlKeyPath(key: string) {
  return key
    .split(".")
    .map((part) => part.trim().replace(/^"(.*)"$|^'(.*)'$/, (_, double?: string, single?: string) => double ?? single ?? ""));
}

/**
 * Whether Codex's config.toml, outside the kit's own block, already defines an
 * MCP server named `mirror` in any of TOML's spellings: a `[mcp_servers.mirror]`
 * table (or a sub-table of it), a dotted key (`mcp_servers.mirror.url = …`), a
 * key under `[mcp_servers]` (`mirror = { … }` or `mirror.url = …`), or an
 * inline `mcp_servers = { mirror = … }`. Adding the kit's table then would
 * define the server twice, which Codex refuses to load.
 */
export function codexDefinesMirror(text: string) {
  let table: string[] = [];
  for (const raw of removeBlock(text, TOML_MARKS).split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const header = /^\[\[?([^\]]+)\]\]?/.exec(line);
    if (header?.[1]) {
      table = tomlKeyPath(header[1]);
      if (table[0] === "mcp_servers" && table[1] === MCP_NAME) return true;
      continue;
    }
    const assignment = /^((?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*'))*)\s*=(.*)$/.exec(line);
    if (!assignment?.[1]) continue;
    const path = [...table, ...tomlKeyPath(assignment[1])];
    if (path[0] !== "mcp_servers") continue;
    if (path[1] === MCP_NAME) return true;
    // An inline table holding every server: mcp_servers = { mirror = { … } }.
    if (path.length === 1 && new RegExp(`[{,]\\s*(?:${MCP_NAME}|"${MCP_NAME}"|'${MCP_NAME}')\\s*[.=]`).test(assignment[2] ?? ""))
      return true;
  }
  return false;
}

const jsonText = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

// -------------------------------------------------------------------- planning

function readText(path: string) {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/** Subagent files in `dir` that carry the managed mark. */
function managedAgentFiles(dir: string) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^mirror-[a-z0-9-]+\.md$/.test(name))
    .map((name) => join(dir, name))
    .filter((file) => readText(file)?.includes(MANAGED_AGENT_MARK));
}

/**
 * The OpenCode plugin: the template with its relative kit imports
 * (`"../lib/…"`, `"../hooks/…"`) pointed at the installed kit, and the Node
 * that ran install filled in for its hourly `mirror sync`.
 */
export function opencodePlugin(kitDir: string, node = process.execPath) {
  const template = readFileSync(join(KIT_DIR, "templates", "opencode-plugin.ts"), "utf8");
  return template
    .replace(/"\.\.\/(lib|hooks)\/([a-z-]+\.ts)"/g, (_, dir: string, name: string) =>
      JSON.stringify(pathToFileURL(join(kitDir, dir, name)).href),
    )
    .replace('const INSTALL_NODE = "";', () => `const INSTALL_NODE = ${JSON.stringify(node)};`);
}

/**
 * A planned file change: write `content` (with `mode`, else the file's own), or
 * delete the file. `before` is the file's text when the change was planned
 * (undefined: it did not exist), so applying can tell when something else
 * (a running engine) wrote the file meanwhile.
 */
export type FileChange =
  | { path: string; action: "create" | "update"; content: string; mode?: number; before: string | undefined }
  | { path: string; action: "delete"; content: null; before: string | undefined };

/** Files holding the kit token: written, and kept, owner-only. */
const OWNER_ONLY = 0o600;

/** MCP entries install wrote, by engine, with the URL it wrote (so uninstall only removes an unchanged entry). */
export type McpRecord = Partial<Record<"claude" | "opencode", string>>;

export interface Manifest {
  version: 1;
  engines: Engine[];
  created: string[];
  mcp: McpRecord;
}

export interface InstallPlan {
  writes: FileChange[];
  /** Files that hold the kit token and must be owner-only (0600). */
  secure: string[];
  skipped: string[];
  kitDir: string;
  manifest: Manifest;
}

/**
 * Plans an install: every file whose content would change, the notes for
 * what was left alone, and the manifest to write. Reads only; throws before
 * anything is written if a settings file can't be merged safely.
 */
export function planInstall({
  home = homedir(),
  engines,
  persona = currentPersona(home),
  api = readConfig(home)?.api,
  token = tokenFor(home, api),
  platform = schedulePlatform(),
  node = process.execPath,
}: {
  home?: string;
  engines: readonly Engine[];
  persona?: Persona | undefined;
  api?: string | undefined;
  /** The kit token the MCP entries sign in with; by default this machine's, if it is for `api`. */
  token?: string | undefined;
  /** Where the routine schedule goes (null: this OS has none the kit writes). */
  platform?: SchedulePlatform | null;
  /** The node binary the schedule runs the kit with. */
  node?: string;
}): InstallPlan {
  const paths = enginePaths(home);
  const kitDir = kitPaths(home).kit;
  const manifest = readManifest(home);
  const created = new Set(manifest.created);
  const mcp: McpRecord = { ...manifest.mcp };
  const writes: FileChange[] = [];
  const secure = new Set<string>();
  const write = (path: string, content: string) => {
    const current = readText(path);
    if (current === content) return;
    if (current === undefined) created.add(path);
    const mode = secure.has(path) ? { mode: OWNER_ONLY } : {};
    writes.push({ path, content, action: current === undefined ? "create" : "update", before: current, ...mode });
  };
  const skipped: string[] = [];
  const url = api ? mcpUrl(api) : undefined;
  if (!url) skipped.push("MCP servers: no back office URL yet (run setup first); the next install or `mirror sync` adds them");
  else if (!token)
    skipped.push(
      "MCP sign-in header: this machine has no kit token for that back office yet, so the MCP entries carry none; the next install or `mirror sync` after setup adds it",
    );

  /** Adds our MCP entry to a JSON config unless someone else's entry has the name. */
  const planJsonMcp = (engine: JsonEngine, path: string) => {
    if (!url) return;
    const settings = readSettings(path);
    const where = engine === "claude" ? ["mcpServers"] : opencodeServersPath(settings);
    const existing = mcpEntryUrl(settings, where);
    if (existing !== undefined && existing !== mcp[engine]) {
      skipped.push(`${path} already has an MCP server named "${MCP_NAME}" that the kit did not add; left as is`);
      return;
    }
    const recorded = mcp[engine];
    // An older kit wrote OpenCode's entry straight under `mcp`. Once the file nests servers under `mcp.servers`, the
    // kit's own flat entry moves there (with any keys the owner added to it); someone else's flat entry is left alone.
    const nested = where.length > 1;
    const flatUrl = nested ? mcpEntryUrl(settings, ["mcp"]) : undefined;
    if (nested && existing === undefined && flatUrl !== undefined && flatUrl !== recorded) {
      skipped.push(`${path} already has an MCP server named "${MCP_NAME}" that the kit did not add; left as is`);
      return;
    }
    const stale = nested && recorded !== undefined && flatUrl === recorded;
    mcp[engine] = url;
    // Merge into the entry the kit wrote before, keeping keys the owner added to it.
    const previous = mcpEntryAt(settings, where) ?? (stale ? mcpEntryAt(settings, ["mcp"]) : undefined);
    const entry = mcpEntry(engine, url, token, previous);
    if (token) secure.add(path);
    if (JSON.stringify(mcpEntryAt(settings, where)) === JSON.stringify(entry) && !stale) return;
    const updated = setMcpEntry(settings, where, entry);
    write(path, jsonText(stale ? removeMcpEntry(updated, ["mcp"]) : updated));
  };

  /** Drops Claude Code's cached "needs authentication" for our server, keeping every other entry. */
  const planNeedsAuthCache = (path: string) => {
    const text = readText(path);
    if (text === undefined || !text.trim()) return;
    let cache: unknown;
    try {
      cache = parseJson(text);
    } catch {
      skipped.push(`${path} is not valid JSON; left as is (if Claude Code still says "${MCP_NAME}" needs authentication, delete it)`);
      return;
    }
    if (!isRecord(cache) || !(MCP_NAME in cache)) return;
    const next = { ...cache };
    delete next[MCP_NAME];
    write(path, jsonText(next));
  };

  for (const engine of engines) {
    const instructions = paths[engine].instructions;
    write(instructions, upsertBlock(readText(instructions) ?? "", instructionBlock(persona)));
    if (engine === "claude") {
      const p = paths.claude;
      write(
        p.settings,
        jsonText(guardClaude(mergeHooks(readSettings(p.settings), hookCommand(join(kitDir, "hooks", "claude.ts")), HOOK_TIMEOUT.claude))),
      );
      // Inline departments are roles Employee 0 takes on in its own context, so they get no subagent file.
      const spawned = persona.agents.filter((agent) => agent.mode !== "inline");
      const wanted = new Set(spawned.map((agent) => `mirror-${agent.name}.md`));
      for (const agent of spawned) {
        const file = join(p.agents, `mirror-${agent.name}.md`);
        const current = readText(file);
        if (current !== undefined && !current.includes(MANAGED_AGENT_MARK)) {
          skipped.push(`${file} exists and is not managed by the kit; left as is`);
          continue;
        }
        write(file, claudeAgentFile(agent, persona.memoryMode));
      }
      // Departments removed from the roster: delete their managed files.
      for (const file of managedAgentFiles(p.agents)) {
        if (!wanted.has(basename(file))) writes.push({ path: file, content: null, action: "delete", before: readText(file) });
      }
      planJsonMcp("claude", p.mcp);
      if (url && token && mcp.claude === url) planNeedsAuthCache(p.needsAuthCache);
    }
    if (engine === "codex") {
      const p = paths.codex;
      write(p.hooks, jsonText(mergeHooks(readSettings(p.hooks), hookCommand(join(kitDir, "hooks", "codex.ts")), codexTimeout)));
      if (url) {
        const text = readText(p.mcp) ?? "";
        if (codexDefinesMirror(text)) {
          skipped.push(
            `${p.mcp} already defines the MCP server "${MCP_NAME}"; left as is (point its url at ${url} to use your back office)`,
          );
          // A block the kit added earlier would now define the server twice.
          const without = removeBlock(text, TOML_MARKS);
          if (without !== text) write(p.mcp, without);
        } else {
          if (token) secure.add(p.mcp);
          write(p.mcp, upsertBlock(text, codexMcpBlock(url, token, text), TOML_MARKS));
        }
      }
    }
    if (engine === "opencode") {
      const p = paths.opencode;
      const current = readText(p.plugin);
      if (current !== undefined && !current.includes(PLUGIN_MARK))
        skipped.push(`${p.plugin} exists and is not managed by the kit; left as is`);
      else write(p.plugin, opencodePlugin(kitDir));
      if (url && existsSync(p.mcpJsonc))
        skipped.push(`${p.mcpJsonc} is JSONC, which the kit does not edit; add the MCP server "${MCP_NAME}" (${url}) by hand`);
      else planJsonMcp("opencode", p.mcp);
      // Life Journey's folder: on top of whatever planJsonMcp planned for the same file.
      if (existsSync(p.mcpJsonc))
        skipped.push(`${p.mcpJsonc} is JSONC, which the kit does not edit; OpenCode isn't told to refuse reading Life Journey's folder`);
      else {
        const planned = lastWrite(writes, p.mcp);
        const base = planned ? (planned.content === null ? {} : parseSettings(p.mcp, planned.content)) : readSettings(p.mcp);
        const guarded = guardOpencode(base, home);
        if (!guarded)
          skipped.push(
            `${p.mcp} sets "permission" in a shape the kit doesn't extend; OpenCode isn't told to refuse reading Life Journey's folder`,
          );
        else if (planned) planned.content = jsonText(guarded);
        else write(p.mcp, jsonText(guarded));
      }
    }
  }
  planSchedule({ home, platform, node, kitDir, write, writes, skipped });
  const allEngines = [...new Set([...manifest.engines, ...engines])];
  return {
    writes,
    secure: [...secure].sort(),
    skipped,
    kitDir,
    manifest: { version: 1, engines: allEngines, created: [...created].sort(), mcp },
  };
}

/** Marks the schedule files as the kit's, so `off` and uninstall only remove their own. */
const SCHEDULE_MARK = "Managed by the agent-economy kit";

/**
 * The routine schedule's files: written while routines are on, removed (only if the kit's) when they are off. Left
 * alone while a check is running, since reloading the schedule would stop the sessions it started.
 */
function planSchedule({
  home,
  platform,
  node,
  kitDir,
  write,
  writes,
  skipped,
}: {
  home: string;
  platform: SchedulePlatform | null;
  node: string;
  kitDir: string;
  write: (path: string, content: string) => void;
  writes: FileChange[];
  skipped: string[];
}) {
  if (!platform) return;
  if (checkRunning(home)) {
    skipped.push("Routine schedule: a routine check is running, so it is left as is until the next install or `mirror sync`");
    return;
  }
  const settings = readRoutineSettings(home);
  const wanted = settings.enabled ? scheduleFiles(platform, { home, node, kitDir }) : {};
  for (const [path, content] of Object.entries(wanted)) {
    const current = readText(path);
    if (current !== undefined && !current.includes(SCHEDULE_MARK)) {
      skipped.push(`${path} exists and is not managed by the kit; left as is (routines won't fire on a schedule from this machine)`);
      continue;
    }
    write(path, content);
  }
  for (const path of allScheduleFiles(home)) {
    if (path in wanted) continue;
    const current = readText(path);
    if (current?.includes(SCHEDULE_MARK)) writes.push({ path, content: null, action: "delete", before: current });
  }
}

/** Runs a command for the schedule, never throwing: the OS tools may be missing. */
const execQuiet: Exec = (bin, args) => {
  try {
    return { code: 0, output: execFileSync(bin, [...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000 }) };
  } catch (error) {
    const status = isRecord(error) && typeof error.status === "number" ? error.status : 1;
    const stderr = isRecord(error) && (typeof error.stderr === "string" || Buffer.isBuffer(error.stderr)) ? String(error.stderr) : "";
    return { code: status, output: stderr || (error instanceof Error ? error.message : String(error)) };
  }
};

/** Registers the schedule with the OS when its files changed. Only for the account's own home, and never with AGENT_ECONOMY_NO_SCHEDULER=1. */
export function applySchedule({
  home,
  applied,
  platform = schedulePlatform(),
  exec = execQuiet,
  force = false,
  uninstalling = false,
  log,
}: {
  home: string;
  applied: readonly FileChange[];
  platform?: SchedulePlatform | null;
  exec?: Exec;
  force?: boolean;
  /** Uninstall unloads even while a check runs (it stops that check's sessions); nothing else does. */
  uninstalling?: boolean;
  log: (line: string) => void;
}) {
  if (!platform) return;
  const files = new Set(allScheduleFiles(home));
  const touched = applied.filter((change) => files.has(change.path));
  if (!touched.length && !force) return;
  if (!uninstalling && checkRunning(home)) {
    log("Routine schedule: a routine check is running, so it is left as is; the next install or `mirror sync` applies the change.");
    return;
  }
  // The account's own home from the user database, not $HOME: a test or a throwaway home that sets HOME is never registered.
  if (resolve(home) !== resolve(userInfo().homedir) || process.env.AGENT_ECONOMY_NO_SCHEDULER === "1") {
    log("Routine schedule: written, not registered (not this user's own home, or AGENT_ECONOMY_NO_SCHEDULER=1).");
    return;
  }
  const loading = allScheduleFiles(home).some((path) => existsSync(path));
  const result = activateSchedule(platform, loading ? "load" : "unload", home, exec);
  if (!loading) log("Routine schedule: removed.");
  else if (result.ok) log("Routine schedule: on. Due department routines run every hour, at login and on wake.");
  else log(`Routine schedule: written but not registered (${result.detail}). \`mirror routines on\` tries again.`);
}

/** This machine's kit token, when it was minted for the back office at `api`. */
function tokenFor(home: string, api: string | undefined) {
  const config = readConfig(home);
  if (!config || !api || config.api !== api.replace(/\/+$/, "")) return undefined;
  return config.accessToken;
}

/** Files in `paths` that exist and are readable by anyone but the owner. */
function looseFiles(paths: readonly string[]) {
  return paths.filter((path) => existsSync(path) && (statSync(path).mode & 0o777) !== OWNER_ONLY);
}

export function readManifest(home: string) {
  const raw = readJson(kitPaths(home).manifest);
  const engines = isRecord(raw) && isArray(raw.engines) ? raw.engines.filter(isEngine) : [];
  const created = isRecord(raw) && isArray(raw.created) ? raw.created.filter((p): p is string => typeof p === "string") : [];
  const rawMcp = isRecord(raw) && isRecord(raw.mcp) ? raw.mcp : {};
  const mcp: McpRecord = {};
  if (typeof rawMcp.claude === "string") mcp.claude = rawMcp.claude;
  if (typeof rawMcp.opencode === "string") mcp.opencode = rawMcp.opencode;
  return { engines, created, mcp, installed: isRecord(raw) };
}

/** A file changed between planning a change to it and writing it: an engine (Claude Code rewrites ~/.claude.json) wrote it meanwhile. */
export class ChangedMeanwhile extends Error {
  readonly path: string;
  constructor(path: string) {
    super(`${path} changed while the kit was updating it`);
    this.name = "ChangedMeanwhile";
    this.path = path;
  }
}

/** How often install or uninstall plans again after a file changed under it, before giving up. */
const ATTEMPTS = 5;

/**
 * Applies planned changes in order, pushing each one to `applied`. Just before
 * replacing a file it reads the file again and, if it no longer holds what the
 * plan read, stops with ChangedMeanwhile, so the caller plans again from the
 * new content instead of renaming over another program's write.
 */
export function applyWrites(
  writes: readonly FileChange[],
  { applied = [], beforeWrite }: { applied?: FileChange[]; beforeWrite?: ((path: string) => void) | undefined } = {},
) {
  for (const change of writes) {
    beforeWrite?.(change.path);
    if (readText(change.path) !== change.before) throw new ChangedMeanwhile(change.path);
    if (change.content === null) {
      rmSync(change.path, { force: true });
      applied.push(change);
      continue;
    }
    mkdirSync(dirname(change.path), { recursive: true });
    const mode = change.mode ?? (existsSync(change.path) ? statSync(change.path).mode & 0o777 : 0o644);
    // Write and rename, so an engine reading settings.json mid-install never sees half a file.
    writeFileAtomic(change.path, change.content, mode);
    applied.push(change);
  }
  return applied;
}

/**
 * Plans and applies until a plan applies cleanly: a file another program wrote
 * meanwhile is planned again from what it holds now. Changes already written stay
 * (planning again finds them done), so every attempt only finishes the job.
 */
function applyFresh<P extends { writes: FileChange[] }>(
  plan: () => P,
  beforeWrite: ((path: string) => void) | undefined,
  /** Records what a partly applied attempt did before planning again (install's manifest), so the next plan knows those changes are the kit's. */
  keep?: (plan: P, applied: readonly FileChange[]) => void,
): { plan: P; applied: FileChange[] } {
  const applied: FileChange[] = [];
  for (let attempt = 1; ; attempt++) {
    const next = plan();
    try {
      applyWrites(next.writes, { applied, beforeWrite });
      return { plan: next, applied };
    } catch (error) {
      if (!(error instanceof ChangedMeanwhile) || attempt >= ATTEMPTS) {
        if (error instanceof ChangedMeanwhile)
          throw new Error(`${error.path} kept changing while the kit updated it; close the program writing it and run this again`);
        throw error;
      }
      keep?.(next, applied);
    }
  }
}

/** One log line per file, in the order first changed, with its last action. */
function changedFiles(applied: readonly FileChange[]) {
  const last = new Map<string, FileChange["action"]>();
  for (const change of applied) {
    const first = last.get(change.path);
    // A file created and then updated in a later attempt was still created by this run.
    last.set(change.path, first === "create" && change.action === "update" ? "create" : change.action);
  }
  return [...last];
}

/**
 * Copies the kit's runtime into ~/.agent-economy/kit, so installed hooks
 * never point into the clone: moving or deleting it breaks nothing.
 */
export function copyKit(kitDir: string, source = KIT_DIR) {
  if (resolve(source) === resolve(kitDir)) return false;
  mkdirSync(kitDir, { recursive: true, mode: 0o700 });
  for (const part of KIT_PARTS) {
    // Copy beside the old copy, then swap, so a hook starting mid-install still finds a complete kit.
    const staged = join(kitDir, `.${part}.new`);
    const retired = join(kitDir, `.${part}.old`);
    rmSync(staged, { recursive: true, force: true });
    rmSync(retired, { recursive: true, force: true });
    cpSync(join(source, part), staged, { recursive: true });
    if (existsSync(join(kitDir, part))) renameSync(join(kitDir, part), retired);
    renameSync(staged, join(kitDir, part));
    rmSync(retired, { recursive: true, force: true });
  }
  return true;
}

type Log = (line: string) => void;

export function install({
  home = homedir(),
  engines,
  dryRun = false,
  persona,
  api,
  token,
  log = console.log,
  beforeWrite,
}: {
  home?: string;
  engines: readonly Engine[];
  dryRun?: boolean;
  persona?: Persona;
  api?: string;
  token?: string;
  log?: Log;
  /** For tests: runs just before each file is written, to stand in for an engine writing the same file. */
  beforeWrite?: (path: string) => void;
}) {
  const base = api ?? readConfig(home)?.api;
  const planNow = () => planInstall({ home, engines, persona, api: base, token: token ?? tokenFor(home, base) });
  const show = (path: string) => (path.startsWith(home) ? `~/${relative(home, path)}` : path);
  if (dryRun) {
    const plan = planNow();
    log(`Would copy the kit runtime to ${show(plan.kitDir)}`);
    for (const change of plan.writes) log(`Would ${change.action} ${show(change.path)}`);
    for (const path of looseFiles(plan.secure)) log(`Would make ${show(path)} owner-only (0600): it holds the kit token`);
    if (!plan.writes.length) log("Engine files are already up to date.");
    for (const note of plan.skipped) log(`Skipped: ${note}`);
    return plan;
  }
  // Files holding the token that others can read now: the writes tighten some, the chmod below the rest.
  const looseBefore = looseFiles(planNow().secure);
  copyKit(kitPaths(home).kit);
  /** The manifest for what has been written so far: a file an earlier attempt created looks pre-existing to a later plan, yet is still the kit's. */
  const manifestFor = (manifest: Manifest, applied: readonly FileChange[]): Manifest => ({
    ...manifest,
    created: [...new Set([...manifest.created, ...applied.filter((c) => c.action === "create").map((c) => c.path)])].sort(),
  });
  /**
   * After a raced attempt, an engine's MCP URL is recorded only if that engine's config write landed (or it was
   * already recorded): a URL that never reached the file would make the next plan treat our own entry as foreign.
   */
  const landedMcp = (manifest: Manifest, applied: readonly FileChange[]): Manifest => {
    const recorded = readManifest(home).mcp;
    const landed = new Set(applied.map((change) => change.path));
    const paths = enginePaths(home);
    const mcp: McpRecord = { ...recorded };
    for (const engine of ["claude", "opencode"] as const) {
      const url = manifest.mcp[engine];
      if (url !== undefined && (url === recorded[engine] || landed.has(paths[engine].mcp))) mcp[engine] = url;
    }
    return { ...manifest, mcp };
  };
  const { plan, applied } = applyFresh(planNow, beforeWrite, (partial, done) =>
    writeOwnerJson(home, kitPaths(home).manifest, manifestFor(landedMcp(partial.manifest, done), done)),
  );
  plan.manifest = manifestFor(plan.manifest, applied);
  const loose = [...new Set([...looseBefore, ...looseFiles(plan.secure)])].filter((path) => plan.secure.includes(path));
  for (const path of loose) chmodSync(path, OWNER_ONLY);
  writeOwnerJson(home, kitPaths(home).manifest, plan.manifest);
  const changed = changedFiles(applied);
  for (const [path, action] of changed)
    log(`${action === "create" ? "Created" : action === "delete" ? "Deleted" : "Updated"} ${show(path)}`);
  for (const path of loose) log(`Made ${show(path)} owner-only (0600): it holds the kit token`);
  if (!changed.length && !loose.length) log("Already installed; nothing changed.");
  for (const note of plan.skipped) log(`Skipped: ${note}`);
  // The schedule starts with a bare PATH: keep the directories this install saw, so it finds the engines.
  rememberPath(home, process.env.PATH);
  // launchd opens the schedule's log there before the first check runs.
  mkdirSync(routinePaths(home).logs, { recursive: true, mode: 0o700 });
  applySchedule({ home, applied, log });
  return plan;
}

/** Plans the reverse of install. */
export function planUninstall({ home = homedir() }: { home?: string }) {
  const paths = enginePaths(home);
  const manifest = readManifest(home);
  const created = new Set(manifest.created);
  const writes: FileChange[] = [];
  const change = (path: string, next: string | null) => {
    const current = readText(path);
    if (current === undefined || current === next) return;
    // Delete when asked to, or when the file is left empty and install created it.
    const empty = next === null || !next.trim() || next.trim() === "{}";
    if (next === null || (empty && created.has(path))) writes.push({ path, content: null, action: "delete", before: current });
    else writes.push({ path, content: next, action: "update", before: current });
  };
  /** Removes our MCP entry, wherever the file keeps servers, only if it is still the one install wrote. */
  const unsetJsonMcp = (engine: JsonEngine, path: string, where: readonly ServersPath[]) => {
    const wrote = manifest.mcp[engine];
    if (!wrote || !existsSync(path)) return;
    const settings = readSettings(path);
    // Every place the kit's entry sits (an upgraded OpenCode file can hold it in both shapes).
    let next = settings;
    for (const servers of where) if (mcpEntryUrl(next, servers) === wrote) next = removeMcpEntry(next, servers);
    if (next !== settings) change(path, jsonText(next));
  };
  for (const engine of ENGINES) {
    const instructionsPath = paths[engine].instructions;
    const instructions = readText(instructionsPath);
    if (instructions !== undefined) change(instructionsPath, removeBlock(instructions));
    if (engine === "claude") {
      const p = paths.claude;
      // Our hooks, the deny rules the kit added for removed integrations, and Life Journey's folder rule; the owner's own rules stay.
      if (existsSync(p.settings))
        change(p.settings, jsonText(unguardClaude(withDenies(removeHooks(readSettings(p.settings)), [], addedDenies(home)).settings)));
      for (const file of managedAgentFiles(p.agents)) change(file, null);
      unsetJsonMcp("claude", p.mcp, [["mcpServers"]]);
    }
    if (engine === "codex") {
      const p = paths.codex;
      if (existsSync(p.hooks)) change(p.hooks, jsonText(removeHooks(readSettings(p.hooks))));
      const toml = readText(p.mcp);
      if (toml !== undefined) change(p.mcp, removeBlock(toml, TOML_MARKS));
    }
    if (engine === "opencode") {
      const p = paths.opencode;
      if (readText(p.plugin)?.includes(PLUGIN_MARK)) change(p.plugin, null);
      unsetJsonMcp("opencode", p.mcp, [["mcp", "servers"], ["mcp"]]);
      // Life Journey's folder, on top of the MCP entry's removal planned for the same file.
      if (existsSync(p.mcp)) {
        const planned = lastWrite(writes, p.mcp);
        if (planned?.content !== null) {
          const base = planned?.content !== undefined ? parseSettings(p.mcp, planned.content) : readSettings(p.mcp);
          const next = unguardOpencode(base, home);
          if (JSON.stringify(next) !== JSON.stringify(base)) {
            if (planned) writes.splice(writes.indexOf(planned), 1);
            change(p.mcp, jsonText(next));
          }
        }
      }
    }
  }
  for (const path of allScheduleFiles(home)) if (readText(path)?.includes(SCHEDULE_MARK)) change(path, null);
  return { writes };
}

export function uninstall({
  home = homedir(),
  dryRun = false,
  log = console.log,
  beforeWrite,
}: {
  home?: string;
  dryRun?: boolean;
  log?: Log;
  /** For tests: runs just before each file is written. */
  beforeWrite?: (path: string) => void;
}) {
  const state = kitPaths(home);
  const show = (path: string) => (path.startsWith(home) ? `~/${relative(home, path)}` : path);
  const routineState = routinePaths(home);
  const extras = [
    state.kit,
    state.manifest,
    state.persona,
    state.lastSync,
    state.usageState,
    state.integrationsState,
    state.updates,
    state.lastUpdate,
    routineState.path,
    routineState.state,
    routineState.logs,
  ].filter((path) => existsSync(path));
  if (dryRun) {
    const { writes } = planUninstall({ home });
    for (const change of writes) log(`Would ${change.action} ${show(change.path)}`);
    for (const path of extras) log(`Would delete ${show(path)}`);
    return { writes };
  }
  const { applied } = applyFresh(() => planUninstall({ home }), beforeWrite);
  applySchedule({ home, applied, uninstalling: true, log });
  for (const path of extras) rmSync(path, { recursive: true, force: true });
  const changed = changedFiles(applied);
  for (const [path, action] of changed) log(`${action === "delete" ? "Deleted" : "Updated"} ${show(path)}`);
  for (const path of extras) log(`Deleted ${show(path)}`);
  const writes = applied;
  if (!writes.length && !extras.length) log("Nothing to uninstall.");
  else log(`Kept ${show(state.config)} (this machine's kit token) and any spooled events; delete ${show(state.dir)} to remove them too.`);
  return { writes };
}
