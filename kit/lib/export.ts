// `mirror export`: your memory, departments and persona as readable markdown,
// plus one JSON file with everything, so leaving is always an option. It
// reads through the same kit API the hooks use (GET /v1/mirror/memories and
// /persona, with this machine's kit token); it never touches the database
// directly.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mirrorRequest } from "./api.ts";
import type { KitConfig } from "./config.ts";
import { isArray, isRecord } from "./json.ts";
import { normalizePersona, type Agent, type Persona } from "./persona.ts";

export interface ExportedMemory {
  id: string;
  namespace: string;
  type: string;
  body: string;
  pinned: boolean;
  source: string;
  agent: string;
  reinforcements: number;
  createdAt: string;
  updatedAt: string;
}

export interface MirrorExport {
  exportedAt: string;
  api: string;
  memories: ExportedMemory[];
  persona: Persona;
}

const str = (value: unknown) => (typeof value === "string" ? value : "");

/** One memory from the API, narrowed to what the export keeps; undefined when it isn't a memory. */
export function toExportedMemory(raw: unknown): ExportedMemory | undefined {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.namespace !== "string" || typeof raw.body !== "string") return undefined;
  return {
    id: raw.id,
    namespace: raw.namespace,
    type: str(raw.type) || "fact",
    body: raw.body,
    pinned: raw.pinned === true,
    source: str(raw.source),
    agent: str(raw.agent),
    reinforcements: typeof raw.reinforcements === "number" ? raw.reinforcements : 0,
    createdAt: str(raw.createdAt),
    updatedAt: str(raw.updatedAt),
  };
}

const PAGE = 200;
const MAX_PAGES = 500;

type ApiConfig = Pick<KitConfig, "api" | "accessToken">;

/** One pass over every live memory, page by page (newest first). */
async function fetchMemories(config: ApiConfig) {
  const byId = new Map<string, ExportedMemory>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ limit: String(PAGE), ...(cursor ? { cursor } : {}) });
    const result = await mirrorRequest(config, "GET", `/memories?${query}`, { signal: AbortSignal.timeout(30_000) });
    const memories = isRecord(result) && isArray(result.memories) ? result.memories : [];
    for (const memory of memories.map(toExportedMemory)) if (memory) byId.set(memory.id, memory);
    const next = isRecord(result) && typeof result.nextCursor === "string" ? result.nextCursor : undefined;
    if (!next) return byId;
    cursor = next;
  }
  throw new Error(`More than ${MAX_PAGES * PAGE} memories; the export stopped rather than write a partial copy`);
}

const fingerprint = (memories: ReadonlyMap<string, ExportedMemory>) =>
  [...memories.values()]
    .map((memory) => `${memory.id}@${memory.updatedAt}`)
    .sort()
    .join("|");

const PASSES = 3;

/**
 * Every live memory, plus the persona and departments. The list pages by
 * offset, newest first, so a memory changed mid-pass moves to the front and
 * can push another one past a page boundary unseen. So it reads until two
 * passes agree; `complete` is false when memory kept changing for all of them.
 */
export async function fetchExport(config: ApiConfig, { now = new Date() } = {}): Promise<MirrorExport & { complete: boolean }> {
  let memories = await fetchMemories(config);
  let complete = false;
  for (let pass = 1; pass < PASSES && !complete; pass++) {
    const again = await fetchMemories(config);
    complete = fingerprint(again) === fingerprint(memories);
    memories = again;
  }
  const persona = normalizePersona(await mirrorRequest(config, "GET", "/persona", { signal: AbortSignal.timeout(30_000) }));
  if (!persona) throw new Error("The back office's persona response was not in the expected shape");
  return { exportedAt: now.toISOString(), api: config.api, memories: [...memories.values()], persona, complete };
}

/** A file name for a namespace: `repo:my-app` → `repo-my-app.md`. */
export function namespaceFile(namespace: string) {
  return `${
    namespace
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "namespace"
  }.md`;
}

const day = (iso: string) => iso.slice(0, 10);

/** A list item whose later lines are indented, so a multi-line body stays one item. */
function item(head: string, body: string) {
  const [first = "", ...rest] = body.trim().split("\n");
  return [`- ${head}${first}`, ...rest.map((line) => (line.trim() ? `  ${line}` : ""))].join("\n");
}

function memoryLine(memory: ExportedMemory) {
  const meta = [
    `\`${memory.id}\``,
    memory.updatedAt && `updated ${day(memory.updatedAt)}`,
    memory.agent && `by ${memory.agent}`,
    memory.reinforcements > 0 && `reinforced ${memory.reinforcements}×`,
  ].filter(Boolean);
  return item(`**${memory.type}** (${meta.join(", ")}): `, memory.body);
}

function namespacePage(namespace: string, memories: readonly ExportedMemory[]) {
  const pinned = memories.filter((memory) => memory.pinned);
  const other = memories.filter((memory) => !memory.pinned);
  return [
    `# ${namespace}`,
    "",
    `${memories.length} memor${memories.length === 1 ? "y" : "ies"}. Pinned ones load into every session that reads this namespace.`,
    ...(pinned.length ? ["", "## Pinned", "", ...pinned.map(memoryLine)] : []),
    ...(other.length ? ["", "## Not pinned", "", ...other.map(memoryLine)] : []),
    "",
  ].join("\n");
}

function departmentSection(agent: Agent) {
  const routines = agent.routines.map(
    (routine) => `- \`${routine.name}\`${routine.cadenceHours ? `, every ${routine.cadenceHours} h` : ""}: ${routine.prompt}`,
  );
  return [
    `## ${agent.name}`,
    "",
    agent.description,
    "",
    `- Mode: ${agent.mode}`,
    `- Approval: ${agent.approval}`,
    `- Memory namespace: \`${agent.namespace}\``,
    ...(routines.length ? ["", "Routines:", "", ...routines] : []),
    "",
    "Brief:",
    "",
    agent.prompt.trim(),
    "",
  ].join("\n");
}

/** The export as files: relative path → content. Pure, so it can be tested without a back office. */
export function renderExport(data: MirrorExport): Map<string, string> {
  const files = new Map<string, string>();
  const byNamespace = new Map<string, ExportedMemory[]>();
  for (const memory of data.memories) byNamespace.set(memory.namespace, [...(byNamespace.get(memory.namespace) ?? []), memory]);
  const namespaces = [...byNamespace.keys()].sort();
  const index: string[] = [];
  const used = new Set<string>();
  for (const namespace of namespaces) {
    const base = namespaceFile(namespace);
    let file = base;
    for (let n = 2; used.has(file); n++) file = base.replace(/\.md$/, `-${n}.md`);
    used.add(file);
    const memories = (byNamespace.get(namespace) ?? []).sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || a.type.localeCompare(b.type) || b.updatedAt.localeCompare(a.updatedAt),
    );
    files.set(`memories/${file}`, namespacePage(namespace, memories));
    index.push(`- [${namespace}](memories/${file}): ${memories.length}`);
  }
  files.set("persona.md", data.persona.markdown.trim() ? `${data.persona.markdown.trim()}\n` : "No persona sections yet.\n");
  files.set(
    "departments.md",
    ["# Departments", "", ...(data.persona.agents.length ? data.persona.agents.map(departmentSection) : ["None yet.", ""])].join("\n"),
  );
  files.set("mirror.json", JSON.stringify(data, null, 2) + "\n");
  files.set(
    "README.md",
    [
      "# Mirror export",
      "",
      `Exported ${data.exportedAt} from ${data.api}.`,
      "",
      `${data.memories.length} memories in ${namespaces.length} namespaces, ${data.persona.agents.length} departments. Memory mode: ${data.persona.memoryMode}.`,
      "Memories in the trash are not included.",
      "",
      "## Memories by namespace",
      "",
      ...(index.length ? index : ["None yet."]),
      "",
      "## Also here",
      "",
      "- [persona.md](persona.md): Employee 0's instructions, as every session loads them.",
      "- [departments.md](departments.md): each department's brief, mode, namespace and routines.",
      "- [mirror.json](mirror.json): everything above as JSON, for scripts or another tool.",
      "",
      "This folder holds your own memory. Keep it somewhere private.",
      "",
    ].join("\n"),
  );
  return files;
}

/** Writes the files into a new or empty directory, owner-only (it is personal data). */
export function writeExport(dir: string, files: ReadonlyMap<string, string>) {
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`${dir} already exists and isn't empty; choose another --out`);
  for (const [path, content] of files) {
    const full = join(dir, path);
    mkdirSync(join(full, ".."), { recursive: true, mode: 0o700 });
    writeFileSync(full, content, { mode: 0o600 });
  }
}
