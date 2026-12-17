// The D1 database schema, defined once in TypeScript. Queries are written
// with Drizzle against these tables, and migrations are generated from this
// file with `npm run db:generate -- --name <what-changed>` (drizzle.config.ts).
import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { APPROVAL_MODES, DEPARTMENT_MODES, type Routine } from "../models/departments.ts";
import {
  CHANGE_VIAS,
  DEFAULT_MEMORY_MODE,
  MEMORY_MODES,
  REFUSAL_STATES,
  type DefinitionState,
  type MemoryState,
} from "../models/memory-changes.ts";
import {
  BRIEF_KINDS,
  EVENT_KINDS,
  EXCHANGE_STATUSES,
  INBOX_KINDS,
  INBOX_STATUSES,
  MEMORY_LOG_OPS,
  MEMORY_TYPES,
  REACTIONS,
  RUN_STATUSES,
  type BriefItem,
} from "../models/mirror.ts";
import { BILLINGS, CADENCES, COST_KINDS, USAGE_HARNESSES } from "../models/spend.ts";
import { FAILURE_KINDS } from "../models/telemetry.ts";
import { INTEGRATION_KINDS, INTEGRATION_SOURCES, INTEGRATION_STATUSES } from "../models/integrations.ts";
import { DRAFT_STATUSES } from "../models/drafts.ts";

/** The deployment's owner. One row, id "owner", created the first time the owner key is used. */
export const owners = sqliteTable("owners", {
  id: text("id").primaryKey(),
  createdAt: integer("created_at").notNull(),
  /** When setup seeded the starter persona and departments; seeding never runs twice. */
  seededAt: integer("seeded_at"),
  /**
   * Whether agents' memory changes apply at once (auto, the default) or wait for approval (approve, an opt-in). Only the
   * page session changes it. New rows get auto from $defaultFn. The column's SQL default still reads approve: changing it
   * would make drizzle-kit rebuild this table, which every other table references, and D1 can't drop a table that other
   * rows still point at. Copies made while approve was the default are switched to auto once (memoryModeSwitchedAt).
   */
  memoryMode: text("memory_mode", { enum: MEMORY_MODES })
    .notNull()
    .default("approve")
    .$defaultFn(() => DEFAULT_MEMORY_MODE),
  /** When this copy was moved to auto once, or the owner chose a mode themselves; null until then. Never cleared. */
  memoryModeSwitchedAt: integer("memory_mode_switched_at"),
});

/** Approval-page sessions. Only a hash of each session token is stored. */
export const sessions = sqliteTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    expiresAt: integer("expires_at").notNull(),
    /** Fingerprint of the OWNER_KEY_HASH in force when this was issued; a new owner key ends it. */
    keyFingerprint: text("key_fingerprint").notNull().default(""),
  },
  (t) => [index("sessions_expiry").on(t.expiresAt)],
);

/** Single-use links that sign a browser in (POST /v1/owner/login-link). Only a hash is stored. */
export const loginLinks = sqliteTable(
  "login_links",
  {
    tokenHash: text("token_hash").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    expiresAt: integer("expires_at").notNull(),
    /** Fingerprint of the OWNER_KEY_HASH in force when this was issued; a new owner key ends it. */
    keyFingerprint: text("key_fingerprint").notNull().default(""),
  },
  (t) => [index("login_links_expiry").on(t.expiresAt)],
);

/**
 * Connectors (claude.ai, ChatGPT, other MCP clients) approved by the owner.
 * OAuth protocol state lives in OAUTH_KV; this table is the authoritative
 * record of what each connection may do and whether it was revoked. Every
 * bearer request checks it.
 */
export const oauthConsents = sqliteTable(
  "oauth_consents",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    clientId: text("client_id").notNull(),
    clientName: text("client_name").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    resource: text("resource").notNull(),
    /** Space-separated OAuth scopes. */
    scopes: text("scopes").notNull(),
    createdAt: integer("created_at").notNull(),
    lastUsedAt: integer("last_used_at"),
    revokedAt: integer("revoked_at"),
    /** Fingerprint of the OWNER_KEY_HASH in force when this was issued; a new owner key ends it. */
    keyFingerprint: text("key_fingerprint").notNull().default(""),
  },
  (t) => [index("oauth_consents_owner").on(t.ownerId, t.revokedAt)],
);

/**
 * Long-lived bearer tokens for the kit on one machine (POST /v1/owner/kit-token).
 * Only a hash is stored. Issuing a new token for a label revokes the previous one.
 */
export const kitTokens = sqliteTable(
  "kit_tokens",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    label: text("label").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    /** Space-separated scopes; always mirror:read mirror:write today. */
    scopes: text("scopes").notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    lastUsedAt: integer("last_used_at"),
    revokedAt: integer("revoked_at"),
    /** Fingerprint of the OWNER_KEY_HASH in force when this was issued; a new owner key ends it. */
    keyFingerprint: text("key_fingerprint").notNull().default(""),
    /** Only for the /v1 REST API, never MCP: the token setup gives the desktop app, which has no use for an assistant's tools. */
    restOnly: integer("rest_only", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [index("kit_tokens_label").on(t.ownerId, t.label, t.revokedAt)],
);

/**
 * The desktop app's pass on one Mac (POST /v1/owner/app-pass, or from the approval-page session): a bearer whose only
 * power is the owner's Approve, Deny and run answers. Only a hash is stored; issuing a new pass for a label revokes
 * the previous one. It has no expiry: it lasts until the owner revokes it on the approval page or replaces the owner key.
 */
export const appPasses = sqliteTable(
  "app_passes",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    label: text("label").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: integer("created_at").notNull(),
    lastUsedAt: integer("last_used_at"),
    revokedAt: integer("revoked_at"),
    /** Fingerprint of the OWNER_KEY_HASH in force when this was issued; a new owner key ends it. */
    keyFingerprint: text("key_fingerprint").notNull(),
  },
  (t) => [index("app_passes_label").on(t.ownerId, t.label, t.revokedAt)],
);

/** Retried creates and commands, bound to owner, caller and operation. */
export const idempotencyKeys = sqliteTable(
  "idempotency_keys",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    caller: text("caller").notNull(),
    operation: text("operation").notNull(),
    key: text("key").notNull(),
    requestHash: text("request_hash").notNull(),
    response: text("response").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.caller, t.operation, t.key] }), index("idempotency_expiry").on(t.createdAt)],
);

// ---------------------------------------------------------------------------
// The Mirror: memory and back office for the owner's agents (models/mirror.ts).

/** What the agents know about the owner and their own work, by namespace (global, self, a department, repo:…). */
export const mirrorMemories = sqliteTable(
  "mirror_memories",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    namespace: text("namespace").notNull(),
    type: text("type", { enum: MEMORY_TYPES }).notNull(),
    body: text("body").notNull(),
    /** Pinned memories are loaded into every session of their namespace; the rest are searched. */
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    source: text("source").notNull().default(""),
    /** How often the owner had to say this again: a repeat correction means memory failed. */
    reinforcements: integer("reinforcements").notNull().default(0),
    lastReinforcedAt: text("last_reinforced_at"),
    lastUsedAt: text("last_used_at"),
    /** The inbox proposal whose approval last wrote this row (null after any other change), so a retried approval knows it already landed. */
    appliedFrom: text("applied_from"),
    /** The department the writer declared it was acting as (`as`); "owner" or "" otherwise. A declared identity, not authentication. */
    agent: text("agent").notNull().default(""),
    /** The brief the owner reacted to when this memory came from a reaction on the approval page; null otherwise. */
    sourceBriefId: text("source_brief_id"),
    /** The mirror_memory_changes row of the last change to this memory: proves, inside the batch, that the change it records landed. */
    lastChangeId: text("last_change_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_memories_namespace").on(t.ownerId, t.namespace, t.pinned),
    index("mirror_memories_brief").on(t.ownerId, t.sourceBriefId),
    check(
      "mirror_memories_type",
      sql`${t.type} in ('fact', 'rule', 'procedure', 'preference', 'decision', 'interest', 'voice', 'persona', 'episode')`,
    ),
  ],
);

/** Proposals waiting for the owner: new memories, pins, edits, agent changes, recommendations. */
export const mirrorInbox = sqliteTable(
  "mirror_inbox",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    kind: text("kind", { enum: INBOX_KINDS }).notNull(),
    namespace: text("namespace").notNull(),
    /** The proposed change, validated by the service before it is stored and again when applied. */
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    reason: text("reason").notNull().default(""),
    source: text("source").notNull().default(""),
    /** The department the proposer declared it was acting as (`as`); "" for Employee 0 or the owner. */
    agent: text("agent").notNull().default(""),
    /** The run it was proposed in, when the call passed one. */
    runId: text("run_id"),
    status: text("status", { enum: INBOX_STATUSES }).notNull().default("pending"),
    decisionNote: text("decision_note").notNull().default(""),
    resultId: text("result_id"),
    createdAt: text("created_at").notNull(),
    decidedAt: text("decided_at"),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_inbox_status").on(t.ownerId, t.status, t.createdAt),
    check("mirror_inbox_kind", sql`${t.kind} in ('memory', 'pin', 'update', 'forget', 'agent', 'recommendation')`),
    check("mirror_inbox_status", sql`${t.status} in ('pending', 'approved', 'rejected')`),
  ],
);

/** What each department did, and what it is waiting on the owner for. Also the heartbeat. */
export const mirrorRuns = sqliteTable(
  "mirror_runs",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    agent: text("agent").notNull(),
    status: text("status", { enum: RUN_STATUSES }).notNull(),
    summary: text("summary").notNull().default(""),
    needsDecision: text("needs_decision").notNull().default(""),
    decision: text("decision").notNull().default(""),
    harness: text("harness").notNull().default(""),
    sessionId: text("session_id").notNull().default(""),
    /** Who reported the run first (a kit token's label, a connector's client id): bounds each caller's open questions. */
    caller: text("caller").notNull().default(""),
    /** The department job or routine this run is; matched against routine names for the heartbeat. */
    job: text("job").notNull().default(""),
    /** The run's own thread (http(s) or t3-thread://), validated before it is stored. */
    threadUrl: text("thread_url").notNull().default(""),
    /** What the run cost, when the engine exposed it: tokens summed over its reports, cost in US dollars, the last model named. */
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    /** Of the input, the prompt tokens served from the prompt cache and those written to it, when the engine said. */
    cacheReadTokens: integer("cache_read_tokens"),
    cacheWriteTokens: integer("cache_write_tokens"),
    costUsd: real("cost_usd"),
    model: text("model").notNull().default(""),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
    decidedAt: text("decided_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_runs_agent").on(t.ownerId, t.agent, t.startedAt),
    index("mirror_runs_started").on(t.ownerId, t.startedAt),
    // The heartbeat's latest run per department and job, read as one row each instead of every run.
    index("mirror_runs_job").on(t.ownerId, t.agent, t.job, t.startedAt),
    // Lists of one status (waiting on the owner, running, done since), newest first, without scanning the others.
    index("mirror_runs_by_status").on(t.ownerId, t.status, t.startedAt),
    index("mirror_runs_by_status_finished").on(t.ownerId, t.status, t.finishedAt),
    check("mirror_runs_status", sql`${t.status} in ('running', 'done', 'failed', 'needs_decision')`),
  ],
);

/** Conversation captured by engine hooks, waiting for the gardener to extract memory from it. */
export const mirrorEvents = sqliteTable(
  "mirror_events",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    harness: text("harness").notNull(),
    sessionId: text("session_id").notNull(),
    kind: text("kind", { enum: EVENT_KINDS }).notNull(),
    agent: text("agent").notNull().default(""),
    cwd: text("cwd").notNull().default(""),
    /** The repository the session ran in, named as the kit names it (repo:<name> namespaces); "" when the kit didn't say. */
    repo: text("repo").notNull().default(""),
    /** "" for real use, or what the engine was told it is (eval, test): kept apart from real use on the coverage page. */
    traffic: text("traffic").notNull().default(""),
    text: text("text").notNull().default(""),
    at: text("at").notNull(),
    receivedAt: text("received_at").notNull(),
    processedAt: text("processed_at"),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_events_pending").on(t.ownerId, t.processedAt, t.receivedAt),
    index("mirror_events_session").on(t.ownerId, t.sessionId, t.at),
    index("mirror_events_kind").on(t.ownerId, t.kind, t.at),
    check("mirror_events_kind", sql`${t.kind} in ('session_start', 'user', 'assistant', 'subagent', 'session_end')`),
  ],
);

/** Numbers the owner chooses to log (sleep, focus time, what resonated) and the system's own counters. */
export const mirrorSignals = sqliteTable(
  "mirror_signals",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    source: text("source").notNull(),
    metric: text("metric").notNull(),
    value: real("value"),
    note: text("note").notNull().default(""),
    at: text("at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.id] }), index("mirror_signals_metric").on(t.ownerId, t.metric, t.at)],
);

/** Department definitions; the kit installs each as a subagent in every engine. */
export const mirrorAgents = sqliteTable(
  "mirror_agents",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    name: text("name").notNull(),
    description: text("description").notNull(),
    prompt: text("prompt").notNull(),
    namespace: text("namespace").notNull(),
    tools: text("tools", { mode: "json" }).$type<string[] | null>(),
    /**
     * The single cadence departments had before routines. Read as a routine named "scheduled" while `routines` is
     * empty (models/departments.ts) and cleared on the department's next save; nothing writes it any more.
     */
    cadenceHours: integer("cadence_hours"),
    /** spawned (a subagent or its own thread) or inline (Employee 0 takes the role on). Checked by the service. */
    mode: text("mode", { enum: DEPARTMENT_MODES }).notNull().default("spawned"),
    /** standard, or strict: every memory write the department makes goes to the inbox. Checked by the service. */
    approval: text("approval", { enum: APPROVAL_MODES }).notNull().default("standard"),
    /** Named routines ({ name, cadenceHours, prompt }), validated by the service before they are stored. */
    routines: text("routines", { mode: "json" }).$type<Routine[]>().notNull().default([]),
    /** The model its jobs run on (an alias such as sonnet, or a full id); "" inherits the session's. Checked by the service. */
    model: text("model").notNull().default(""),
    /** The reasoning effort its jobs run at (low, medium, high, xhigh, max); "" inherits the session's. Checked by the service. */
    effort: text("effort").notNull().default(""),
    /** The mirror_definition_changes row of the last change to this definition: proves, inside the batch, that the change it records landed. */
    lastChangeId: text("last_change_id"),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
    version: integer("version").notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.name] })],
);

/** The memory audit log: every injection, recall, write, proposal, decision, archive and reported miss. Capped (MIRROR_LIMITS.memoryLog). */
export const mirrorMemoryLog = sqliteTable(
  "mirror_memory_log",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    at: text("at").notNull(),
    op: text("op", { enum: MEMORY_LOG_OPS }).notNull(),
    sessionId: text("session_id").notNull().default(""),
    agent: text("agent").notNull().default(""),
    memoryIds: text("memory_ids", { mode: "json" }).$type<string[]>().notNull().default([]),
    query: text("query").notNull().default(""),
    outcome: text("outcome").notNull().default(""),
    reason: text("reason").notNull().default(""),
    /** The run (report_run id) this memory activity happened in, validated when logged; null when the call named none. */
    runId: text("run_id"),
    /** The namespaces an inject or recall asked for (after defaults); empty for other operations and for rows logged before this existed. */
    namespaces: text("namespaces", { mode: "json" }).$type<string[]>().notNull().default([]),
    /** For an injection: the engine, the repository, how the session started (startup, resume, clear, compact) and the traffic ("" real, eval, test), as the hook said. */
    harness: text("harness").notNull().default(""),
    repo: text("repo").notNull().default(""),
    source: text("source").notNull().default(""),
    traffic: text("traffic").notNull().default(""),
    /** For an injection: the characters of context it added; null for other operations and older rows. */
    contextChars: integer("context_chars"),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_memory_log_at").on(t.ownerId, t.at),
    index("mirror_memory_log_run").on(t.ownerId, t.runId, t.at),
    index("mirror_memory_log_op").on(t.ownerId, t.op, t.at),
    index("mirror_memory_log_agent").on(t.ownerId, t.agent, t.at),
    check(
      "mirror_memory_log_op",
      sql`${t.op} in ('inject', 'recall', 'remember', 'reinforce', 'reject', 'propose', 'approve', 'archive', 'missed', 'brief', 'react', 'answer')`,
    ),
  ],
);

/**
 * Every change to a memory, with what it was before and after, for the owner to review and undo. Kept for HISTORY_DAYS
 * and capped (MIRROR_LIMITS.memoryChanges).
 */
export const mirrorMemoryChanges = sqliteTable(
  "mirror_memory_changes",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    at: text("at").notNull(),
    memoryId: text("memory_id").notNull(),
    /** The memory's state (MemoryStateSchema) before the change; null when the change created it. */
    before: text("before", { mode: "json" }).$type<MemoryState | null>(),
    after: text("after", { mode: "json" }).$type<MemoryState>().notNull(),
    via: text("via", { enum: CHANGE_VIAS }).notNull(),
    source: text("source").notNull().default(""),
    agent: text("agent").notNull().default(""),
    runId: text("run_id"),
    reason: text("reason").notNull().default(""),
    undoneAt: text("undone_at"),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_memory_changes_at").on(t.ownerId, t.at),
    check("mirror_memory_changes_via", sql`${t.via} in ('applied', 'direct', 'approved', 'owner', 'undo')`),
  ],
);

/**
 * Every change to a department's definition (created, changed, retired), with the definition before and after, for the
 * owner to review and undo like a memory change. Kept for HISTORY_DAYS and capped (MIRROR_LIMITS.memoryChanges).
 */
export const mirrorDefinitionChanges = sqliteTable(
  "mirror_definition_changes",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    at: text("at").notNull(),
    name: text("name").notNull(),
    /** The definition (DefinitionStateSchema) before the change; null when the change created the department. */
    before: text("before", { mode: "json" }).$type<DefinitionState | null>(),
    /** The definition after the change; null when the change retired the department. */
    after: text("after", { mode: "json" }).$type<DefinitionState | null>(),
    via: text("via", { enum: CHANGE_VIAS }).notNull(),
    source: text("source").notNull().default(""),
    agent: text("agent").notNull().default(""),
    runId: text("run_id"),
    reason: text("reason").notNull().default(""),
    undoneAt: text("undone_at"),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_definition_changes_at").on(t.ownerId, t.at),
    check("mirror_definition_changes_via", sql`${t.via} in ('applied', 'direct', 'approved', 'owner', 'undo')`),
  ],
);

/**
 * What the owner said no to, so it can't quietly come back: a hash of what was rejected or undone (changeKeys), never
 * the words. Outlives the history. Capped (MIRROR_LIMITS.refusals).
 */
export const mirrorRefusals = sqliteTable(
  "mirror_refusals",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    key: text("key").notNull(),
    state: text("state", { enum: REFUSAL_STATES }).notNull(),
    at: text("at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.key] }),
    index("mirror_refusals_at").on(t.ownerId, t.at),
    check("mirror_refusals_state", sql`${t.state} in ('undone', 'rejected', 'lifted')`),
  ],
);

/** What a run produced for the owner to read: a digest, night reading, a stock note, a check-in question, the owner's journal answer, or a queue of what needs them in their other apps. Capped (MIRROR_LIMITS.briefs). */
export const mirrorBriefs = sqliteTable(
  "mirror_briefs",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    /** The run that produced it; checked to exist and to belong to the declared department when published. */
    runId: text("run_id").notNull(),
    agent: text("agent").notNull(),
    kind: text("kind", { enum: BRIEF_KINDS }).notNull(),
    title: text("title").notNull(),
    /** Markdown, shown escaped: it comes from agents that read the open web. */
    body: text("body").notNull(),
    /** The items the owner can react to one by one, validated by the service before they are stored. */
    items: text("items", { mode: "json" }).$type<BriefItem[]>().notNull().default([]),
    /** Typed blocks (charts, feeds) a client draws with its own UI, validated by the service before they are stored. */
    blocks: text("blocks", { mode: "json" }).$type<unknown[]>().notNull().default([]),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_briefs_created").on(t.ownerId, t.createdAt),
    index("mirror_briefs_run").on(t.ownerId, t.runId),
    index("mirror_briefs_kind").on(t.ownerId, t.kind, t.createdAt),
    check("mirror_briefs_kind", sql`${t.kind} in ('digest', 'reading', 'stock', 'checkin', 'journal', 'note', 'queue', 'log')`),
  ],
);

/** The owner's reactions to briefs and their items, from the approval page only. Capped (MIRROR_LIMITS.reactions). */
export const mirrorReactions = sqliteTable(
  "mirror_reactions",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    briefId: text("brief_id").notNull(),
    /** The brief item reacted to, or null for the brief as a whole. */
    itemKey: text("item_key"),
    reaction: text("reaction", { enum: REACTIONS }).notNull(),
    note: text("note").notNull().default(""),
    /** The interest memory the reaction wrote or reinforced, when it did. */
    memoryId: text("memory_id"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_reactions_brief").on(t.ownerId, t.briefId, t.createdAt),
    index("mirror_reactions_created").on(t.ownerId, t.createdAt),
    check("mirror_reactions_reaction", sql`${t.reaction} in ('more', 'less', 'saved', 'skipped')`),
  ],
);

/** Questions one department asked another (ask_department) and their answers. Capped (MIRROR_LIMITS.exchanges). */
export const mirrorExchanges = sqliteTable(
  "mirror_exchanges",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    from: text("from_agent").notNull(),
    to: text("to_agent").notNull(),
    question: text("question").notNull(),
    answer: text("answer").notNull().default(""),
    status: text("status", { enum: EXCHANGE_STATUSES }).notNull().default("open"),
    runId: text("run_id").notNull().default(""),
    threadUrl: text("thread_url").notNull().default(""),
    createdAt: text("created_at").notNull(),
    answeredAt: text("answered_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_exchanges_created").on(t.ownerId, t.createdAt),
    index("mirror_exchanges_to").on(t.ownerId, t.to, t.createdAt),
    index("mirror_exchanges_from").on(t.ownerId, t.from, t.createdAt),
    check("mirror_exchanges_status", sql`${t.status} in ('open', 'answered')`),
  ],
);

/**
 * Documents agents publish for the owner to work on with them (models/drafts.ts): the current version of each. Capped
 * (DRAFT_LIMITS.drafts).
 */
export const mirrorDrafts = sqliteTable(
  "mirror_drafts",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    title: text("title").notNull(),
    status: text("status", { enum: DRAFT_STATUSES }).notNull(),
    /** Markdown, shown escaped: it comes from agents that read the open web. */
    body: text("body").notNull(),
    /** A page outside the back office the draft points to (an http(s) address), or "". */
    link: text("link").notNull().default(""),
    tags: text("tags", { mode: "json" }).$type<string[]>().notNull().default([]),
    agent: text("agent").notNull(),
    runId: text("run_id").notNull().default(""),
    version: integer("version").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    /** When it was last saved or commented on: the drafts touched longest ago are the ones pruned. */
    activeAt: text("active_at").notNull(),
    /** A fresh random token on every save and comment: a prune deletes a draft only while it still has the token it read. */
    touch: text("touch").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_drafts_updated").on(t.ownerId, t.updatedAt),
    index("mirror_drafts_active").on(t.ownerId, t.activeAt),
    check("mirror_drafts_status", sql`${t.status} in ('research', 'notes', 'rough', 'final')`),
  ],
);

/** Every saved version of a draft, the newest DRAFT_LIMITS.versions of each. */
export const mirrorDraftVersions = sqliteTable(
  "mirror_draft_versions",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    draftId: text("draft_id").notNull(),
    version: integer("version").notNull(),
    title: text("title").notNull(),
    status: text("status", { enum: DRAFT_STATUSES }).notNull(),
    body: text("body").notNull(),
    link: text("link").notNull().default(""),
    tags: text("tags", { mode: "json" }).$type<string[]>().notNull().default([]),
    agent: text("agent").notNull(),
    runId: text("run_id").notNull().default(""),
    /** What changed in this version, in the saving agent's words. */
    note: text("note").notNull().default(""),
    at: text("at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.draftId, t.version] }),
    check("mirror_draft_versions_status", sql`${t.status} in ('research', 'notes', 'rough', 'final')`),
  ],
);

/** The owner's comments on drafts, from their own page only. The newest DRAFT_LIMITS.comments of each draft. */
export const mirrorDraftComments = sqliteTable(
  "mirror_draft_comments",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    draftId: text("draft_id").notNull(),
    /** The version the owner read when they wrote it. */
    version: integer("version").notNull(),
    body: text("body").notNull(),
    createdAt: text("created_at").notNull(),
    /** The version an agent said answers it, once one did. */
    addressedVersion: integer("addressed_version"),
    addressedAt: text("addressed_at"),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.id] }), index("mirror_draft_comments_draft").on(t.ownerId, t.draftId, t.createdAt)],
);

/**
 * The owner's own views (models/views.ts): each a definition, as data, of a page drawn from the parts the owner page
 * knows. Capped (VIEW_LIMITS.views).
 */
export const mirrorViews = sqliteTable(
  "mirror_views",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    name: text("name").notNull(),
    /** The definition, checked with ViewDefinitionSchema before it is stored and again when it is read. */
    definition: text("definition", { mode: "json" }).$type<unknown>().notNull(),
    version: integer("version").notNull(),
    agent: text("agent").notNull().default(""),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.name] })],
);

/** Every change to a view, with its definition before and after, for the owner to undo. Capped (VIEW_LIMITS.changes). */
export const mirrorViewChanges = sqliteTable(
  "mirror_view_changes",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    at: text("at").notNull(),
    name: text("name").notNull(),
    /** The definition before; null when the change made the view. */
    before: text("before", { mode: "json" }).$type<unknown>(),
    /** The definition after; null when the change removed the view. */
    after: text("after", { mode: "json" }).$type<unknown>(),
    agent: text("agent").notNull().default(""),
    runId: text("run_id").notNull().default(""),
    /** The change this one undid, or "". */
    undoes: text("undoes").notNull().default(""),
    undoneAt: text("undone_at"),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_view_changes_name").on(t.ownerId, t.name, t.at),
    index("mirror_view_changes_at").on(t.ownerId, t.at),
  ],
);

/**
 * What each engine session used, per model, as the kit read it from the engine's own logs: one row per
 * harness, session and model, replaced (never added to) each time the kit sends the session's totals, so a
 * resend never counts twice. Capped (SPEND_LIMITS.usageRows).
 */
export const spendUsage = sqliteTable(
  "spend_usage",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    harness: text("harness", { enum: USAGE_HARNESSES }).notNull(),
    sessionId: text("session_id").notNull(),
    model: text("model").notNull(),
    /** The repository or folder the session ran in, by name. */
    project: text("project").notNull().default(""),
    /** The UTC day of the session's last activity, YYYY-MM-DD: the day its usage counts on. */
    day: text("day").notNull(),
    startedAt: text("started_at").notNull(),
    endedAt: text("ended_at").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    /** What the engine itself reported, in US dollars; 0 with costReported false when it reports none. */
    costUsd: real("cost_usd").notNull().default(0),
    costReported: integer("cost_reported", { mode: "boolean" }).notNull().default(false),
    billing: text("billing", { enum: BILLINGS }).notNull().default("unknown"),
    plan: text("plan").notNull().default(""),
    receivedAt: text("received_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.harness, t.sessionId, t.model] }),
    index("spend_usage_day").on(t.ownerId, t.day),
    index("spend_usage_session").on(t.ownerId, t.sessionId),
    check("spend_usage_harness", sql`${t.harness} in ('claude-code', 'codex', 'opencode', 'grok', 'other')`),
    check("spend_usage_billing", sql`${t.billing} in ('plan', 'metered', 'unknown')`),
  ],
);

/** Costs the owner entered: subscriptions, prepaid API credit, a cloud plan. Capped (SPEND_LIMITS.fixedCosts). */
export const spendCosts = sqliteTable(
  "spend_costs",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    id: text("id").notNull(),
    name: text("name").notNull(),
    kind: text("kind", { enum: COST_KINDS }).notNull(),
    amountUsd: real("amount_usd").notNull(),
    cadence: text("cadence", { enum: CADENCES }).notNull(),
    startedOn: text("started_on").notNull(),
    endedOn: text("ended_on"),
    note: text("note").notNull().default(""),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    check("spend_costs_kind", sql`${t.kind} in ('subscription', 'api', 'cloud', 'other')`),
    check("spend_costs_cadence", sql`${t.cadence} in ('monthly', 'yearly', 'once')`),
  ],
);

/**
 * Server failures (5xx answers) this Worker returned, one row each, for the daily usage report's error counts: when,
 * and the route class (models/telemetry.ts), nothing else. Not owner-scoped, as a failure can come before anyone signs
 * in. Written only while usage numbers are on, and pruned after FAILURE_RETENTION_DAYS.
 */
export const telemetryFailures = sqliteTable(
  "telemetry_failures",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: FAILURE_KINDS }).notNull(),
    at: text("at").notNull(),
  },
  (t) => [
    index("telemetry_failures_at").on(t.at),
    check("telemetry_failures_kind", sql`${t.kind} in ('mirror', 'mcp', 'oauth', 'pages', 'hooks', 'other')`),
  ],
);

/**
 * The apps each machine's harnesses are connected to, as the kit reported them: one row per machine, source
 * (a harness's own sessions, or an adapter such as T3 Code's Grok provider) and app. A report replaces that machine's rows for
 * its source. Names and statuses only. Reports older than INTEGRATION_LIMITS.staleDays are pruned.
 */
export const integrations = sqliteTable(
  "integrations",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    machine: text("machine").notNull(),
    source: text("source", { enum: INTEGRATION_SOURCES }).notNull(),
    app: text("app").notNull(),
    name: text("name").notNull(),
    kind: text("kind", { enum: INTEGRATION_KINDS }).notNull(),
    status: text("status", { enum: INTEGRATION_STATUSES }).notNull(),
    lastUsedAt: text("last_used_at"),
    reportedAt: text("reported_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.machine, t.source, t.app] }),
    index("integrations_reported").on(t.ownerId, t.reportedAt),
    check("integrations_source", sql`${t.source} in ('claude-code', 'codex', 'opencode', 't3code', 'other')`),
    check("integrations_kind", sql`${t.kind} in ('mcp', 'custom')`),
    check("integrations_status", sql`${t.status} in ('ok', 'needs-auth', 'failed')`),
  ],
);

// Integrations the owner removed from the desktop app and the briefs. Kept apart from the reports, which each
// machine replaces, so a hidden app stays hidden when detection sees it again. Only the owner's own session writes it.
// Capped (INTEGRATION_LIMITS.hidden).
export const hiddenIntegrations = sqliteTable(
  "hidden_integrations",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => owners.id),
    app: text("app").notNull(),
    hiddenAt: text("hidden_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.app] })],
);
