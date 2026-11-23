// The persona (Employee 0) and the department roster. The Worker is the source
// of truth (GET /v1/mirror/persona); `mirror sync` caches its answer in
// ~/.agent-economy/persona.json. Until the first sync, the starter templates in
// kit/persona are used. Setup seeds those templates into the back office.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { kitPaths, readJson } from "./config.ts";
import { isRecord } from "./json.ts";

export const KIT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SEED_DIR = join(KIT_DIR, "persona");

// Agent names become file names; anything else from the server is rejected.
export const AGENT_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** Splits `---` frontmatter (simple `key: value` lines) from a markdown body. */
export function parseFrontmatter(text: string): { data: Record<string, string>; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.replace(/\r\n/g, "\n"));
  const [, head = "", rest = ""] = match ?? [];
  if (!match) return { data: {}, body: text.trim() };
  const data: Record<string, string> = {};
  for (const line of head.split("\n")) {
    const [, key, value = ""] = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line) ?? [];
    if (key) data[key] = value.trim().replace(/^"(.*)"$/, "$1");
  }
  return { data, body: rest.trim() };
}

/** One department: a Claude Code subagent and a memory namespace. */
export interface Agent {
  name: string;
  description: string;
  prompt: string;
  namespace: string;
  tools: string[] | null;
}

export interface Persona {
  markdown: string;
  agents: Agent[];
  version: string;
}

/** Validates a persona payload from the API or the cache. Returns undefined if unusable. */
export function normalizePersona(raw: unknown): Persona | undefined {
  if (!isRecord(raw) || typeof raw.markdown !== "string" || !Array.isArray(raw.agents)) return undefined;
  const agents = raw.agents.flatMap((agent: unknown): Agent[] => {
    if (!isRecord(agent) || typeof agent.name !== "string" || !AGENT_NAME.test(agent.name)) return [];
    if (typeof agent.prompt !== "string") return [];
    const tools = Array.isArray(agent.tools)
      ? agent.tools.filter((tool: unknown): tool is string => typeof tool === "string" && /^[\w:.*()-]+$/.test(tool))
      : null;
    return [
      {
        name: agent.name,
        description: typeof agent.description === "string" ? agent.description.replace(/\s+/g, " ").trim() : "",
        prompt: agent.prompt,
        namespace: typeof agent.namespace === "string" ? agent.namespace : agent.name,
        tools,
      },
    ];
  });
  return { markdown: raw.markdown, agents, version: typeof raw.version === "string" ? raw.version : "unknown" };
}

/** Memory entries hold up to 4000 characters, so the persona is stored one section (## heading) per entry. */
export const PERSONA_SECTION_LIMIT = 4000;
export function personaSections(markdown: string) {
  const sections: string[] = [];
  for (const part of markdown.split(/\n(?=## )/)) {
    const text = part.trim();
    if (!text) continue;
    if (text.length > PERSONA_SECTION_LIMIT)
      throw new Error(`A persona section is over ${PERSONA_SECTION_LIMIT} characters: ${text.slice(0, 40)}…`);
    sections.push(text);
  }
  return sections;
}

/** The starter persona shipped with the kit (kit/persona). */
export function seedPersona(seedDir = SEED_DIR) {
  const employee = parseFrontmatter(readFileSync(join(seedDir, "employee-0.md"), "utf8"));
  const agentsDir = join(seedDir, "agents");
  const agents = readdirSync(agentsDir)
    .filter((file) => file.endsWith(".md"))
    .sort()
    .map((file) => {
      const { data, body } = parseFrontmatter(readFileSync(join(agentsDir, file), "utf8"));
      return { name: data.name, description: data.description, namespace: data.namespace, prompt: body, tools: null };
    });
  const persona = normalizePersona({ markdown: employee.body, agents, version: "seed" });
  if (!persona) throw new Error("The seed persona in kit/persona is malformed");
  return persona;
}

// Expected hours between scheduled runs, for the heartbeat. Others run on request.
export const SEED_CADENCE: Readonly<Record<string, number>> = { x: 168, routine: 168, writing: 168 };

/**
 * The body of `POST /v1/owner/seed`: the persona one section per entry, and
 * each department with its cadence. The back office stores them as approved.
 */
export function seedPayload(seedDir = SEED_DIR) {
  const persona = seedPersona(seedDir);
  return {
    persona: personaSections(persona.markdown),
    agents: persona.agents.map((agent) => ({
      name: agent.name,
      description: agent.description,
      prompt: agent.prompt,
      namespace: agent.namespace,
      cadenceHours: SEED_CADENCE[agent.name] ?? null,
    })),
  };
}

/** The cached persona from the last sync, else the seed. */
export function currentPersona(home: string) {
  return normalizePersona(readJson(kitPaths(home).persona)) ?? seedPersona();
}

const HARNESS_NOTE: Readonly<Record<string, string>> = {
  claude:
    "Each department is a Claude Code subagent named `mirror-<name>`. Delegate to them with the Agent tool; run independent departments in parallel.",
  codex:
    "Codex has no `mirror-<name>` subagents installed. For department work, call `recall` with the department's namespace and work from its brief, or hand the task to a Claude Code session.",
  opencode:
    "OpenCode has no `mirror-<name>` subagents installed. For department work, call `recall` with the department's namespace and work from its brief, or hand the task to a Claude Code session.",
};

/** The instruction block written between the markers for one engine. */
export function instructionBlock(persona: Persona, engine: string) {
  const roster = persona.agents.map((agent) => `- \`mirror-${agent.name}\` (namespace \`${agent.namespace}\`): ${agent.description}`);
  return [
    `<!-- Managed by the agent-economy kit (persona ${persona.version}). To change the persona, ask any session to propose a change and approve it on your approval page; \`mirror sync\` rewrites this block. -->`,
    "",
    persona.markdown.trim(),
    "",
    "## Roster",
    "",
    HARNESS_NOTE[engine] ?? HARNESS_NOTE.claude,
    "",
    ...roster,
  ].join("\n");
}

export const MANAGED_AGENT_MARK = "<!-- mirror:managed -->";

/** A Claude Code subagent file for one department. */
export function claudeAgentFile(agent: Agent) {
  const lines = ["---", `name: mirror-${agent.name}`, `description: ${JSON.stringify(agent.description || `${agent.name} department`)}`];
  if (agent.tools && agent.tools.length) lines.push(`tools: ${agent.tools.join(", ")}`);
  lines.push("---", "", MANAGED_AGENT_MARK, "", agent.prompt.trim(), "");
  return lines.join("\n");
}
