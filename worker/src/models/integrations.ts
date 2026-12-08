// The apps the owner's harnesses are connected to, as the kit sees them while
// the owner works: MCP servers and claude.ai connectors from each session's
// own tool list, and sources an adapter provides that aren't MCP, such as an
// X agent a harness runs. Names and statuses only: never a URL, token, account or
// anything a tool returned. Each machine reports per source and replaces its
// earlier report for that source. Pure: no I/O, no framework.

/**
 * Where a report came from: a harness's own sessions (Claude Code today; Codex and OpenCode are on the roadmap), or an
 * adapter for a source that isn't MCP, such as the X agent T3 Code runs through its Grok provider.
 */
export const INTEGRATION_SOURCES = ["claude-code", "codex", "opencode", "t3code", "other"] as const;
export type IntegrationSource = (typeof INTEGRATION_SOURCES)[number];

/** mcp: an MCP server or claude.ai connector; custom: a source an adapter provides, such as X through Grok. */
export const INTEGRATION_KINDS = ["mcp", "custom"] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];

export const INTEGRATION_STATUSES = ["ok", "needs-auth", "failed"] as const;
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

/** Lowercase letters, digits and dashes, starting with a letter: the same slugs the desktop app's folders use. */
export const APP_SLUG = /^[a-z][a-z0-9-]{0,31}$/;

export const INTEGRATION_LIMITS = {
  /** Integrations one source may report at once. */
  perSource: 60,
  /** Rows one list returns. */
  listRows: 500,
  /** Integrations the owner may have hidden at once; hiding one more is refused until one is restored. */
  hidden: 200,
  /** A machine's report not refreshed for this many days is dropped: that machine or harness is no longer in use. */
  staleDays: 30,
  /** Characters in a display name. */
  name: 80,
  /** Characters in a machine label. */
  machine: 120,
} as const;

export interface IntegrationRow {
  machine: string;
  source: IntegrationSource;
  app: string;
  name: string;
  kind: IntegrationKind;
  status: IntegrationStatus;
  /** When a session last called one of its tools, if the kit saw it. */
  lastUsedAt: string | null;
  /** When the machine last reported this source. */
  reportedAt: string;
}

/** One app across every machine and source that reported it. */
export interface Integration {
  app: string;
  name: string;
  kind: IntegrationKind;
  /** The best status any report gives it: one working connection is enough to read it. */
  status: IntegrationStatus;
  sources: IntegrationSource[];
  machines: string[];
  lastUsedAt: string | null;
  reportedAt: string;
  /** The owner removed it from the desktop app and the briefs. Detection still reports it; it stays hidden until restored. */
  hidden: boolean;
}

const RANK: Record<IntegrationStatus, number> = { ok: 0, "needs-auth": 1, failed: 2 };
const later = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a > b ? a : b);

/** Folds per-machine, per-source rows into one entry per app, sorted by name, marking the ones the owner hid. */
export function mergeIntegrations(rows: readonly IntegrationRow[], hidden: ReadonlySet<string> = new Set()): Integration[] {
  const byApp = new Map<string, Integration>();
  for (const row of rows) {
    const seen = byApp.get(row.app);
    if (!seen) {
      byApp.set(row.app, {
        app: row.app,
        name: row.name,
        kind: row.kind,
        status: row.status,
        sources: [row.source],
        machines: [row.machine],
        lastUsedAt: row.lastUsedAt,
        reportedAt: row.reportedAt,
        hidden: hidden.has(row.app),
      });
      continue;
    }
    if (RANK[row.status] < RANK[seen.status]) {
      seen.status = row.status;
      seen.name = row.name;
      seen.kind = row.kind;
    }
    if (!seen.sources.includes(row.source)) seen.sources.push(row.source);
    if (!seen.machines.includes(row.machine)) seen.machines.push(row.machine);
    seen.lastUsedAt = later(seen.lastUsedAt, row.lastUsedAt);
    if (row.reportedAt > seen.reportedAt) seen.reportedAt = row.reportedAt;
  }
  return [...byApp.values()].sort((a, b) => a.name.localeCompare(b.name) || a.app.localeCompare(b.app));
}
