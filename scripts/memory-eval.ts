// npm run eval:memory -- [--hours 24 | --since <ISO> --until <ISO>] [--private soul,dream] [--json] [--strict]
//
// Scores a window of your own back office's memory log and runs against what memory loading is expected to do (see
// EXPECTATIONS in memory-eval-rules.ts): department jobs recall first, as themselves, under their run, with search
// text, and get their own notes back; session start loads the right namespaces; runs can be tied to their sessions;
// nothing from a never-injected private namespace reaches a session that didn't ask for it.
//
// It reads through this machine's kit connection (the one `npm run setup` made), read-only: the memory log, runs, the
// roster, and each memory's id, namespace and pinned state. Memory text is dropped as it is read and never printed,
// so the report holds ids and namespaces only. --json prints the full report; --strict exits 1 when anything failed.
import { parseArgs } from "node:util";
import { mirrorRequest } from "../kit/lib/api.ts";
import { RECONNECT_HINT, usableConfig, type KitConfig } from "../kit/lib/config.ts";
import { isArray, isRecord } from "../kit/lib/json.ts";
import { NEVER_INJECTED_NAMESPACES } from "../worker/src/models/mirror.ts";
import { hasFailures, renderReport, scoreWindow, type EvalEntry, type EvalMemory, type EvalRun } from "./memory-eval-rules.ts";

const PAGE = 200;
/** A stop on paging, so a back office that never ends a list can't keep the script going. */
const MAX_PAGES = 500;
const REQUEST_TIMEOUT_MS = 30_000;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const strings = (value: unknown) => (isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** Reads every page of a list endpoint, until `stop` says a row is past what is needed. */
async function pages(config: KitConfig, path: string, key: string, stop: (row: Record<string, unknown>) => boolean = () => false) {
  const rows: Record<string, unknown>[] = [];
  let cursor = "";
  for (let page = 0; page < MAX_PAGES; page++) {
    const join = path.includes("?") ? "&" : "?";
    const body = await mirrorRequest(config, "GET", `${path}${join}limit=${PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const list = isRecord(body) && isArray(body[key]) ? body[key].filter(isRecord) : [];
    for (const row of list) {
      if (stop(row)) return rows;
      rows.push(row);
    }
    cursor = isRecord(body) ? text(body.nextCursor) : "";
    if (!cursor) return rows;
  }
  throw new Error(`${path} has more than ${MAX_PAGES} pages; narrow the window.`);
}

const entryFrom = (row: Record<string, unknown>): EvalEntry => ({
  id: text(row.id),
  at: text(row.at),
  op: text(row.op),
  sessionId: text(row.sessionId),
  agent: text(row.agent),
  memoryIds: strings(row.memoryIds),
  query: text(row.query),
  runId: text(row.runId) || null,
  namespaces: strings(row.namespaces),
});
const runFrom = (row: Record<string, unknown>): EvalRun => ({
  id: text(row.id),
  agent: text(row.agent),
  job: text(row.job),
  sessionId: text(row.sessionId),
  startedAt: text(row.startedAt),
});
// Only what the rules need: the text is left behind here.
const memoryFrom = (row: Record<string, unknown>): EvalMemory => ({
  id: text(row.id),
  namespace: text(row.namespace),
  pinned: row.pinned === true,
});

function windowFrom(values: { hours?: string | undefined; since?: string | undefined; until?: string | undefined }) {
  const until = values.until ? new Date(values.until) : new Date();
  const hours = Number(values.hours ?? "24");
  const since = values.since ? new Date(values.since) : new Date(until.getTime() - hours * 3600 * 1000);
  if (Number.isNaN(until.getTime()) || Number.isNaN(since.getTime()) || !(hours > 0) || since >= until)
    throw new Error("Give --hours as a positive number, or --since and --until as ISO times with since before until.");
  return { since: since.toISOString(), until: until.toISOString() };
}

async function main() {
  const { values } = parseArgs({
    options: {
      hours: { type: "string" },
      since: { type: "string" },
      until: { type: "string" },
      private: { type: "string" },
      json: { type: "boolean", default: false },
      strict: { type: "boolean", default: false },
    },
  });
  const window = windowFrom(values);
  const privateNamespaces = values.private
    ? values.private
        .split(",")
        .map((name) => name.trim().toLowerCase())
        .filter(Boolean)
    : NEVER_INJECTED_NAMESPACES;
  const config = usableConfig();
  if (!config) throw new Error(`This machine isn't connected to a back office. ${RECONNECT_HINT}`);

  const query = `since=${encodeURIComponent(window.since)}&until=${encodeURIComponent(window.until)}`;
  // One list after another: a long log read alongside four others could run into the API's rate limit.
  const entries = await pages(config, `/memory-log?${query}`, "entries");
  // Runs come newest first: stop at the first one that started before the window.
  const runs = await pages(config, "/runs", "runs", (row) => text(row.startedAt) < window.since);
  const agents = await mirrorRequest(config, "GET", "/agents", { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const live = await pages(config, "/memories", "memories");
  // Forgotten memories still explain ids an older log entry names.
  const forgotten = await pages(config, "/memories?deleted=only", "memories");
  const departments = (isRecord(agents) && isArray(agents.agents) ? agents.agents.filter(isRecord) : []).map((agent) => ({
    name: text(agent.name),
    namespace: text(agent.namespace) || text(agent.name),
  }));
  const report = scoreWindow(
    { entries: entries.map(entryFrom), runs: runs.map(runFrom), departments, memories: [...live, ...forgotten].map(memoryFrom) },
    window,
    privateNamespaces,
  );
  console.log(values.json ? JSON.stringify(report, null, 2) : renderReport(report));
  if (values.strict && hasFailures(report)) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
