// Finds the apps this machine's harnesses are connected to, as the owner works,
// and sends their names and statuses to the back office
// (POST /v1/mirror/integrations), where the desktop app shows each one as an
// integration and the briefs pull from it. Nothing else leaves the machine:
// never a URL, header, token, account, tool argument or anything a tool returned.
//
//   Claude Code  each session's transcript (~/.claude/projects/<folder>/<session>.jsonl) records the session's live
//                tool list as it changes: tools added and removed (named mcp__<server>__<tool>, so the server is in the
//                name), servers that need sign-in or failed, and each server's display name. That covers claude.ai
//                connectors too, which no config file lists. The transcript format is Claude Code's own and
//                undocumented, so every field is read defensively; with no transcript to read, the user-scope
//                servers in ~/.claude.json stand in.
//   T3 Code      an adapter, for a source that isn't MCP: the X agent T3 Code runs through its Grok provider
//                (~/.t3/userdata/settings.json, or $T3CODE_HOME/userdata). Connected when that provider is enabled.
//
// Runs in the background, started by the hooks at most every few minutes (see
// maybeReportIntegrations in ../hooks/core.ts), and from `mirror sync` and
// `mirror integrations`. Only the new part of each transcript is read, and the
// list is sent only when it changed (or every few hours, so the back office
// knows the machine is still in use).
//
// Then, after a send and otherwise at most hourly, it asks the back office which apps the owner removed, and it
// switches those off in the harness
// (./integration-off.ts), so a removed app is off limits to every session, not only left out of the briefs.
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { mirrorRequest } from "./api.ts";
import { kitPaths, readJson, writeOwnerJson, type KitConfig } from "./config.ts";
import { applyClaudeDenies, denyRule } from "./integration-off.ts";
import { isRecord } from "./json.ts";

export type IntegrationStatus = "ok" | "needs-auth" | "failed";
export type IntegrationSource = "claude-code" | "t3code";

export interface FoundIntegration {
  app: string;
  name: string;
  kind: "mcp" | "custom";
  status: IntegrationStatus;
  lastUsedAt: string | null;
}

export interface IntegrationsReport {
  machine: string;
  sources: { source: IntegrationSource; integrations: FoundIntegration[] }[];
}

/** One server as one session last saw it. */
interface SeenServer {
  /** What Claude Code calls it, e.g. "claude.ai Gmail"; "" until a record names it. */
  display: string;
  /** Its tools the session has now (names without the mcp__<server>__ prefix). */
  tools: string[];
  /** The session loaded its instructions (a server that has tools or instructions is connected). */
  instructions: boolean;
  /** needs-auth or failed when the session said so and it has no tools since. */
  problem: "needs-auth" | "failed" | null;
  lastUsedAt: string | null;
}

interface SessionState {
  /** Bytes of the transcript already read. */
  offset: number;
  /** The transcript's modification time when last read (ms). */
  mtime: number;
  servers: Record<string, SeenServer>;
}

/** An app the kit saw: its name and the Claude Code server keys behind it. */
interface KnownApp {
  name: string;
  keys: string[];
}

interface State {
  sessions: Record<string, SessionState>;
  /** Each app slug's name and server keys, kept while the app is removed: its off switch hides it from the transcripts. */
  known: Record<string, KnownApp>;
  /** The apps the owner removed, as the back office last said. */
  hidden: string[];
  /** The deny rules the kit added to Claude Code's settings, so Restore takes out only those. */
  denied: string[];
  /** The report last sent, as JSON, and when. */
  sent: string;
  sentAt: number;
  /** When the removed apps were last read from the back office. */
  hiddenAt: number;
}

/** Sessions touched this recently count; older ones stop vouching for a server, so one disconnected drops off. */
export const RECENT_MS = 3 * 86_400_000;
/** Transcripts looked at per run, newest first. */
const MAX_TRANSCRIPTS = 12;
/** The most of one transcript read in one run; the rest is read next time. */
const MAX_READ_BYTES = 32 * 1024 * 1024;
/** A report that hasn't changed is still sent this often. */
const RESEND_MS = 6 * 3_600_000;
/** The removed apps are read after every send, and otherwise this often (the hourly sync), not on every hook run. */
export const HIDDEN_CHECK_MS = 3_600_000;
/** The back office takes at most this many per source. */
const MAX_PER_SOURCE = 60;
/**
 * Servers that aren't apps: the kit's own back office (shown as Agents) and T3 Code's own tools for running threads.
 */
const NOT_APPS = new Set(["mirror", "t3-code"]);

/** Claude Code's key for a server: its name with anything but letters, digits, _ and - as _. */
export const serverKey = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, "_");

/** The server key inside a tool name such as mcp__claude_ai_Gmail__search_threads. */
export function serverOfTool(tool: string): string | undefined {
  const match = /^mcp__(.+?)__./.exec(tool);
  return match?.[1];
}

/** The name to show: "claude.ai Gmail" → "Gmail"; a key with no display name: "claude_ai_Google_Calendar" → "Google Calendar". */
export function displayName(key: string, display: string): string {
  const name = display || (key.startsWith("claude_ai_") ? key.slice("claude_ai_".length).replace(/_/g, " ") : key);
  return (
    name
      .replace(/^claude\.ai\s+/i, "")
      .trim()
      .slice(0, 80) || key.slice(0, 80)
  );
}

/** The folder slug: lowercase letters, digits and dashes, starting with a letter. */
export function appSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const lettered = /^[a-z]/.test(slug) ? slug : `app-${slug}`;
  return lettered.slice(0, 32).replace(/-+$/g, "") || "app";
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v) => typeof v === "string") : []);
/** failedMcpServers holds names or { name, errorCode } objects. */
const names = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap((v) => (typeof v === "string" ? [v] : isRecord(v) && typeof v.name === "string" ? [v.name] : []))
    : [];

function server(servers: Record<string, SeenServer>, key: string): SeenServer {
  const existing = servers[key];
  if (existing) return existing;
  const fresh: SeenServer = { display: "", tools: [], instructions: false, problem: null, lastUsedAt: null };
  servers[key] = fresh;
  return fresh;
}

/** Applies transcript lines to a session's servers, in order. Lines that aren't the records it reads are skipped. */
export function applyTranscriptLines(servers: Record<string, SeenServer>, lines: readonly string[]) {
  for (const line of lines) {
    // Most lines are conversation; only these records are parsed.
    const delta = line.includes('"deferred_tools_delta"');
    const instructions = line.includes('"mcp_instructions_delta"');
    const used = line.includes('"tool_use"') && line.includes('"mcp__');
    if (!delta && !instructions && !used) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry)) continue;
    const attachment = isRecord(entry.attachment) ? entry.attachment : undefined;
    if (attachment?.type === "deferred_tools_delta") {
      for (const tool of [...strings(attachment.addedNames), ...strings(attachment.readdedNames)]) {
        const key = serverOfTool(tool);
        if (!key) continue;
        const s = server(servers, key);
        const short = tool.slice(`mcp__${key}__`.length);
        if (!s.tools.includes(short)) s.tools.push(short);
        s.problem = null;
      }
      for (const tool of strings(attachment.removedNames)) {
        const key = serverOfTool(tool);
        const s = key ? servers[key] : undefined;
        if (s && key) s.tools = s.tools.filter((t) => t !== tool.slice(`mcp__${key}__`.length));
      }
      for (const name of strings(attachment.needsAuthMcpServers)) {
        const s = server(servers, serverKey(name));
        s.display = name;
        if (!s.tools.length) s.problem = "needs-auth";
      }
      for (const name of names(attachment.failedMcpServers)) {
        const s = server(servers, serverKey(name));
        s.display = name;
        if (!s.tools.length) s.problem = "failed";
      }
    } else if (attachment?.type === "mcp_instructions_delta") {
      for (const name of strings(attachment.addedNames)) {
        const s = server(servers, serverKey(name));
        s.display = name;
        s.instructions = true;
      }
      for (const name of strings(attachment.removedNames)) {
        const s = servers[serverKey(name)];
        if (s) s.instructions = false;
      }
    } else if (used && isRecord(entry.message) && Array.isArray(entry.message.content)) {
      // Normalised to UTC: the back office takes only full ISO times.
      const at =
        typeof entry.timestamp === "string" && !Number.isNaN(Date.parse(entry.timestamp)) ? new Date(entry.timestamp).toISOString() : null;
      for (const part of entry.message.content) {
        if (!isRecord(part) || part.type !== "tool_use" || typeof part.name !== "string") continue;
        const key = serverOfTool(part.name);
        if (!key || !at) continue;
        const s = server(servers, key);
        // A call means the session had the tool and it ran: the server is connected.
        const short = part.name.slice(`mcp__${key}__`.length);
        if (!s.tools.includes(short)) s.tools.push(short);
        s.problem = null;
        if (!s.lastUsedAt || at > s.lastUsedAt) s.lastUsedAt = at;
      }
    }
  }
}

/** Whether a session still has the server, and how it stands. */
function standing(s: SeenServer): IntegrationStatus | undefined {
  if (s.tools.length > 0 || (s.instructions && !s.problem)) return "ok";
  return s.problem ?? undefined;
}

/** Reads the part of a transcript added since `offset`, up to whole lines. */
function readNew(path: string, offset: number, size: number): { lines: string[]; offset: number } {
  const end = Math.min(size, offset + MAX_READ_BYTES);
  if (end <= offset) return { lines: [], offset };
  const buffer = Buffer.alloc(end - offset);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buffer, 0, buffer.length, offset);
  } finally {
    closeSync(fd);
  }
  const lastNewline = buffer.lastIndexOf(0x0a);
  if (lastNewline < 0) return { lines: [], offset: end < size ? end : offset };
  return { lines: buffer.subarray(0, lastNewline).toString("utf8").split("\n"), offset: offset + lastNewline + 1 };
}

/** The newest Claude Code transcripts touched within RECENT_MS. */
export function recentTranscripts(home: string, now = Date.now()): { path: string; mtime: number; size: number }[] {
  const root = join(home, ".claude", "projects");
  const found: { path: string; mtime: number; size: number }[] = [];
  let folders: string[] = [];
  try {
    folders = readdirSync(root);
  } catch {
    return [];
  }
  for (const folder of folders) {
    let files: string[] = [];
    try {
      files = readdirSync(join(root, folder));
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.endsWith(".jsonl")) continue;
      const path = join(root, folder, file);
      try {
        const st = statSync(path);
        if (st.isFile() && now - st.mtimeMs < RECENT_MS) found.push({ path, mtime: st.mtimeMs, size: st.size });
      } catch {
        // Gone since the listing.
      }
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime).slice(0, MAX_TRANSCRIPTS);
}

/** User-scope MCP servers in ~/.claude.json: what stands in when no transcript says anything. */
function configuredServers(home: string): string[] {
  const config = readJson(join(home, ".claude.json"));
  return isRecord(config) && isRecord(config.mcpServers) ? Object.keys(config.mcpServers) : [];
}

function readState(home: string): State {
  const raw = readJson(kitPaths(home).integrationsState);
  const state: State = { sessions: {}, known: {}, hidden: [], denied: [], sent: "", sentAt: 0, hiddenAt: 0 };
  if (!isRecord(raw)) return state;
  if (typeof raw.sent === "string") state.sent = raw.sent;
  state.hidden = strings(raw.hidden);
  state.denied = strings(raw.denied);
  if (isRecord(raw.known))
    for (const [slug, value] of Object.entries(raw.known))
      if (isRecord(value) && typeof value.name === "string") state.known[slug] = { name: value.name, keys: strings(value.keys) };
  if (typeof raw.sentAt === "number") state.sentAt = raw.sentAt;
  if (typeof raw.hiddenAt === "number") state.hiddenAt = raw.hiddenAt;
  if (isRecord(raw.sessions))
    for (const [path, value] of Object.entries(raw.sessions)) {
      if (!isRecord(value) || typeof value.offset !== "number" || typeof value.mtime !== "number" || !isRecord(value.servers)) continue;
      const servers: Record<string, SeenServer> = {};
      for (const [key, s] of Object.entries(value.servers)) {
        if (!isRecord(s)) continue;
        servers[key] = {
          display: typeof s.display === "string" ? s.display : "",
          tools: strings(s.tools),
          instructions: s.instructions === true,
          problem: s.problem === "needs-auth" || s.problem === "failed" ? s.problem : null,
          lastUsedAt: typeof s.lastUsedAt === "string" ? s.lastUsedAt : null,
        };
      }
      state.sessions[path] = { offset: value.offset, mtime: value.mtime, servers };
    }
  return state;
}

/** Claude Code's connected servers, from the recent transcripts (reading only what's new) or else ~/.claude.json. */
export function claudeCodeIntegrations(home: string, state: State, now = Date.now()): FoundIntegration[] {
  const recent = recentTranscripts(home, now);
  const keep: Record<string, SessionState> = {};
  for (const t of recent) {
    const previous = state.sessions[t.path];
    const session: SessionState = previous && previous.offset <= t.size ? previous : { offset: 0, mtime: t.mtime, servers: {} };
    try {
      const { lines, offset } = readNew(t.path, session.offset, t.size);
      applyTranscriptLines(session.servers, lines);
      session.offset = offset;
      session.mtime = t.mtime;
    } catch {
      // Unreadable now; try again next run.
    }
    keep[t.path] = session;
  }
  state.sessions = keep;

  // Newest session first: its view of a server wins, including that it is gone (its tools were removed); older recent
  // ones add only servers it doesn't mention at all (a project's own).
  const byKey = new Map<string, FoundIntegration>();
  const gone = new Set<string>();
  const sessions = Object.values(keep).sort((a, b) => b.mtime - a.mtime);
  for (const session of sessions)
    for (const [key, s] of Object.entries(session.servers)) {
      if (NOT_APPS.has(key)) continue;
      const status = standing(s);
      const seen = byKey.get(key);
      if (seen) {
        if (s.lastUsedAt && (!seen.lastUsedAt || s.lastUsedAt > seen.lastUsedAt)) seen.lastUsedAt = s.lastUsedAt;
        continue;
      }
      if (gone.has(key)) continue;
      if (!status) {
        gone.add(key);
        continue;
      }
      const name = displayName(key, s.display);
      byKey.set(key, { app: appSlug(name), name, kind: "mcp", status, lastUsedAt: s.lastUsedAt });
    }
  if (!sessions.some((s) => Object.keys(s.servers).length))
    for (const key of configuredServers(home)) {
      if (NOT_APPS.has(key) || byKey.has(key)) continue;
      const name = displayName(key, key);
      byKey.set(key, { app: appSlug(name), name, kind: "mcp", status: "ok", lastUsedAt: null });
    }
  remember(state, byKey);
  // A removed app the kit switched off drops out of the transcripts; it is still reported, so the owner can restore it.
  const hidden = new Set(state.hidden);
  const found = new Set([...byKey.values()].map((i) => i.app));
  for (const [slug, app] of Object.entries(state.known))
    if (hidden.has(slug) && !found.has(slug))
      byKey.set(`known:${slug}`, { app: slug, name: app.name, kind: "mcp", status: "ok", lastUsedAt: null });
  return dedupe([...byKey.values()]);
}

/** Notes which server keys sit behind each app; an app neither seen now nor removed is forgotten. */
function remember(state: State, byKey: ReadonlyMap<string, FoundIntegration>) {
  const hidden = new Set(state.hidden);
  const next: Record<string, KnownApp> = {};
  for (const [slug, app] of Object.entries(state.known)) if (hidden.has(slug)) next[slug] = { name: app.name, keys: [...app.keys] };
  for (const [key, item] of byKey) {
    const app = next[item.app] ?? { name: item.name, keys: [] };
    if (!app.keys.includes(key)) app.keys.push(key);
    app.keys.sort();
    next[item.app] = app;
  }
  state.known = next;
}

/** The deny rules for the apps the owner removed: one per server key the kit saw behind each. */
export function wantedDenies(state: Pick<State, "known" | "hidden">): string[] {
  const rules = new Set<string>();
  for (const slug of state.hidden) for (const key of state.known[slug]?.keys ?? []) if (!NOT_APPS.has(key)) rules.add(denyRule(key));
  return [...rules].sort();
}

/** The apps the owner removed, from the back office; undefined when it can't be read (the last answer stands). */
async function removedApps(config: Pick<KitConfig, "api" | "accessToken">): Promise<string[] | undefined> {
  try {
    const body = await mirrorRequest(config, "GET", "/integrations?hidden=include", { signal: AbortSignal.timeout(15_000) });
    if (!isRecord(body) || !Array.isArray(body.integrations)) return undefined;
    return body.integrations.flatMap((i) => (isRecord(i) && i.hidden === true && typeof i.app === "string" ? [i.app] : [])).sort();
  } catch {
    return undefined;
  }
}

/** One entry per slug (two servers can share a name), the working one first. */
function dedupe(list: FoundIntegration[]): FoundIntegration[] {
  const rank = { ok: 0, "needs-auth": 1, failed: 2 } as const;
  const bySlug = new Map<string, FoundIntegration>();
  for (const item of list) {
    const seen = bySlug.get(item.app);
    if (!seen || rank[item.status] < rank[seen.status]) bySlug.set(item.app, item);
  }
  return [...bySlug.values()].sort((a, b) => a.app.localeCompare(b.app)).slice(0, MAX_PER_SOURCE);
}

/**
 * The T3 Code adapter: X, through the Grok provider T3 Code runs, when one is enabled there. Grok has X search built
 * in; the briefs reach it through T3 Code (delegate_task with that provider). No provider, or no T3 Code: nothing.
 */
export function t3CodeIntegrations(home: string, env: NodeJS.ProcessEnv = process.env): FoundIntegration[] {
  const base = env.T3CODE_HOME || join(home, ".t3");
  const settings = readJson(join(base, "userdata", "settings.json"));
  if (!isRecord(settings) || !isRecord(settings.providerInstances)) return [];
  const grok = Object.values(settings.providerInstances).some((p) => {
    if (!isRecord(p) || p.driver !== "grok" || p.enabled === false) return false;
    const bin = isRecord(p.config) && typeof p.config.binaryPath === "string" ? p.config.binaryPath : "";
    return !bin || existsSync(bin);
  });
  return grok ? [{ app: "x", name: "X", kind: "custom", status: "ok", lastUsedAt: null }] : [];
}

/** What this machine is connected to now, and the state to save once it has been sent. */
export function findIntegrations(home: string = homedir(), now = Date.now(), env: NodeJS.ProcessEnv = process.env) {
  const state = readState(home);
  const report: IntegrationsReport = {
    machine: hostname().slice(0, 120) || "this machine",
    sources: [
      { source: "claude-code", integrations: claudeCodeIntegrations(home, state, now) },
      { source: "t3code", integrations: t3CodeIntegrations(home, env) },
    ],
  };
  return { report, state };
}

/** Sets Claude Code's deny rules to the removed apps' servers, when Claude Code is set up on this machine. */
function switchOff(home: string, state: State) {
  const dir = join(home, ".claude");
  if (!existsSync(dir)) return;
  state.denied = applyClaudeDenies(join(dir, "settings.json"), wantedDenies(state), state.denied);
}

/** The deny rules the kit added to Claude Code's settings (uninstall takes them out; the owner's own stay). */
export function addedDenies(home: string = homedir()): string[] {
  return readState(home).denied;
}

/**
 * Finds the integrations and sends them when they changed (or every few hours). The transcripts' read positions are
 * saved either way; a failed send is retried on the next run because `sent` only changes once it went through.
 */
export async function syncIntegrations(
  config: Pick<KitConfig, "api" | "accessToken"> | undefined,
  home: string = homedir(),
  {
    now = Date.now(),
    dryRun = false,
    force = false,
    env = process.env,
  }: { now?: number; dryRun?: boolean; force?: boolean; env?: NodeJS.ProcessEnv } = {},
): Promise<{ report: IntegrationsReport; sent: boolean }> {
  const { report, state } = findIntegrations(home, now, env);
  const text = JSON.stringify(report);
  const due = force || text !== state.sent || now - state.sentAt > RESEND_MS;
  let sent = false;
  if (config && !dryRun) {
    try {
      if (due) {
        await mirrorRequest(config, "POST", "/integrations", { body: report, signal: AbortSignal.timeout(15_000) });
        state.sent = text;
        state.sentAt = now;
        sent = true;
      }
      // Which apps the owner removed: after a send, when asked by hand, and otherwise at most hourly, so a hook run that
      // found nothing new makes no request at all.
      if (sent || force || now - state.hiddenAt >= HIDDEN_CHECK_MS) {
        const hidden = await removedApps(config);
        if (hidden) {
          state.hidden = hidden;
          state.hiddenAt = now;
        }
      }
      switchOff(home, state);
    } finally {
      writeOwnerJson(home, kitPaths(home).integrationsState, state);
    }
  } else if (!dryRun) writeOwnerJson(home, kitPaths(home).integrationsState, state);
  return { report, sent };
}
