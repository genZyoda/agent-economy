// worker/wrangler.jsonc is checked in with placeholder ids. Setup fills in
// this account's real ids and writes the result to the git-ignored
// worker/wrangler.local.jsonc, which every deploy and migration uses.
// `npm run deploy` writes it again from the current template and the ids
// already saved in it, so template edits always reach the deployment.
import { isArray, isRecord, parseJson } from "../../kit/lib/json.ts";

export const DATABASE_NAME = "agent-economy";
export const KV_TITLE = "agent-economy-oauth";
export const TEMPLATE_CONFIG = "worker/wrangler.jsonc";
export const LOCAL_CONFIG = "worker/wrangler.local.jsonc";

/** Calls `visit` for each character outside a JSON string; returns the text it keeps. */
function scan(text: string, visit: (index: number) => { keep: string; skipTo?: number }) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      out += char;
      if (char === "\\") {
        out += text[i + 1] ?? "";
        i++;
      } else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    const { keep, skipTo } = visit(i);
    out += keep;
    if (skipTo !== undefined) i = skipTo - 1;
  }
  return out;
}

/** Removes // and /* *\/ comments, then trailing commas, outside strings: JSONC to plain JSON. */
export function stripJsonc(text: string) {
  const withoutComments = scan(text, (i) => {
    if (text[i] === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      return { keep: "", skipTo: end < 0 ? text.length : end };
    }
    if (text[i] === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      return { keep: " ", skipTo: end < 0 ? text.length : end + 2 };
    }
    return { keep: text[i] ?? "" };
  });
  return scan(withoutComments, (i) => {
    if (withoutComments[i] !== ",") return { keep: withoutComments[i] ?? "" };
    const rest = withoutComments.slice(i + 1).trimStart();
    return { keep: rest.startsWith("}") || rest.startsWith("]") ? "" : "," };
  });
}

export function parseJsonc(text: string): unknown {
  return parseJson(stripJsonc(text));
}

export interface ResourceIds {
  databaseId: string;
  kvId: string;
  accountId?: string | undefined;
}

/** Picks the entry to fill: the one whose key matches, else the only one. */
function pick(entries: unknown[], matches: (entry: Record<string, unknown>) => boolean) {
  const records = entries.filter(isRecord);
  return records.find(matches) ?? (records.length === 1 ? records[0] : undefined);
}

/**
 * The template with real ids filled in. Throws a readable error when the
 * template has no D1 database or KV namespace to fill.
 */
export function fillConfig(
  template: unknown,
  ids: ResourceIds,
  telemetry: "on" | "off" = "on",
  agentDecisions: "on" | "off" = "off",
): Record<string, unknown> {
  if (!isRecord(template)) throw new Error(`${TEMPLATE_CONFIG} is not a JSON object`);
  const config = structuredClone(template);
  const databases = isArray(config.d1_databases) ? config.d1_databases : [];
  const database = pick(databases, (entry) => entry.database_name === DATABASE_NAME);
  if (!database) throw new Error(`${TEMPLATE_CONFIG} has no d1_databases entry named "${DATABASE_NAME}" to fill in`);
  database.database_id = ids.databaseId;
  const namespaces = isArray(config.kv_namespaces) ? config.kv_namespaces : [];
  const namespace = pick(namespaces, (entry) => entry.binding === "OAUTH_KV");
  if (!namespace) throw new Error(`${TEMPLATE_CONFIG} has no kv_namespaces entry (binding OAUTH_KV) to fill in`);
  namespace.id = ids.kvId;
  if (ids.accountId) config.account_id = ids.accountId;
  if (telemetry === "off") config.vars = { ...(isRecord(config.vars) ? config.vars : {}), TELEMETRY: "off" };
  if (agentDecisions === "on") config.vars = { ...(isRecord(config.vars) ? config.vars : {}), AGENT_DECISIONS: "on" };
  return config;
}

const OFF_WORDS = new Set(["off", "0", "false", "no", "disabled"]);
const saysOff = (value: unknown) => typeof value === "string" && OFF_WORDS.has(value.trim().toLowerCase());

/** Whether a generated local config turns the daily usage report off (vars.TELEMETRY "off"). */
export function telemetryOffIn(config: unknown): boolean {
  return isRecord(config) && isRecord(config.vars) && saysOff(config.vars.TELEMETRY);
}

/**
 * The usage-report setting a deploy writes: AGENT_ECONOMY_TELEMETRY=off (or DO_NOT_TRACK=1) turns it off, any other
 * AGENT_ECONOMY_TELEMETRY value turns it back on, and with neither the previous deploy's choice stands (a deploy with no
 * local config, such as CI's, has none to keep, so its environment must say off). CI alone
 * changes nothing here: it only quiets setup's own report.
 */
export function telemetryChoice(env: Readonly<Record<string, string | undefined>>, previous: unknown): "on" | "off" {
  const own = env.AGENT_ECONOMY_TELEMETRY?.trim();
  if (own) return saysOff(own) ? "off" : "on";
  const dnt = env.DO_NOT_TRACK?.trim();
  if (dnt && !saysOff(dnt)) return "off";
  return telemetryOffIn(previous) ? "off" : "on";
}

/** Whether a generated local config lets the owner's assistant apply inbox decisions (vars.AGENT_DECISIONS "on"). */
export function agentDecisionsOnIn(config: unknown): boolean {
  return isRecord(config) && isRecord(config.vars) && config.vars.AGENT_DECISIONS === "on";
}

/**
 * Whether a deploy lets the owner's assistant apply inbox decisions with decide_inbox and answer runs with answer_run: AGENT_ECONOMY_AGENT_DECISIONS=on turns
 * it on, any other value turns it off, and with neither the previous deploy's choice stands. Off unless the owner said on.
 */
export function agentDecisionsChoice(env: Readonly<Record<string, string | undefined>>, previous: unknown): "on" | "off" {
  const own = env.AGENT_ECONOMY_AGENT_DECISIONS?.trim().toLowerCase();
  if (own) return own === "on" || own === "true" || own === "yes" || own === "1" ? "on" : "off";
  return agentDecisionsOnIn(previous) ? "on" : "off";
}

/** The database name migrations are applied to, as the template spells it. */
export function databaseNameOf(config: Record<string, unknown>) {
  const databases = isArray(config.d1_databases) ? config.d1_databases : [];
  const database = pick(databases, (entry) => entry.database_name === DATABASE_NAME);
  return database && typeof database.database_name === "string" ? database.database_name : DATABASE_NAME;
}

/** A real resource id, not the template's all-zero placeholder. */
const realId = (value: unknown): value is string => typeof value === "string" && /[^0-]/.test(value);

/**
 * The resource ids (and the chosen Cloudflare account) saved in a generated
 * local config, or undefined when it holds none.
 */
export function savedIds(config: unknown): ResourceIds | undefined {
  if (!isRecord(config)) return undefined;
  const database = pick(isArray(config.d1_databases) ? config.d1_databases : [], (entry) => entry.database_name === DATABASE_NAME);
  const namespace = pick(isArray(config.kv_namespaces) ? config.kv_namespaces : [], (entry) => entry.binding === "OAUTH_KV");
  if (!realId(database?.database_id) || !realId(namespace?.id)) return undefined;
  return {
    databaseId: database.database_id,
    kvId: namespace.id,
    accountId: typeof config.account_id === "string" && config.account_id ? config.account_id : undefined,
  };
}

export function localConfigText(config: Record<string, unknown>) {
  return [
    "// Generated by `npm run setup` (and again by `npm run deploy`) from wrangler.jsonc with this account's resource ids.",
    "// Git-ignored: edit wrangler.jsonc instead; the next deploy picks the change up. Deleting it makes setup look the ids up again.",
    JSON.stringify(config, null, 2),
    "",
  ].join("\n");
}
