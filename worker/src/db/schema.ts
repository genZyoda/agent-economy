// The D1 database schema, defined once in TypeScript. Queries are written
// with Drizzle against these tables, and migrations are generated from this
// file with `npm run db:generate -- --name <what-changed>` (drizzle.config.ts).
import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { EVENT_KINDS, INBOX_KINDS, INBOX_STATUSES, MEMORY_TYPES, RUN_STATUSES } from "../models/mirror.ts";

/** The deployment's owner. One row, id "owner", created the first time the owner key is used. */
export const owners = sqliteTable("owners", {
  id: text("id").primaryKey(),
  createdAt: integer("created_at").notNull(),
  /** When setup seeded the starter persona and departments; seeding never runs twice. */
  seededAt: integer("seeded_at"),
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
  },
  (t) => [index("kit_tokens_label").on(t.ownerId, t.label, t.revokedAt)],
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
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_memories_namespace").on(t.ownerId, t.namespace, t.pinned),
    check(
      "mirror_memories_type",
      sql`${t.type} in ('fact', 'rule', 'procedure', 'preference', 'decision', 'interest', 'voice', 'persona')`,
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
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
    decidedAt: text("decided_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_runs_agent").on(t.ownerId, t.agent, t.startedAt),
    index("mirror_runs_started").on(t.ownerId, t.startedAt),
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
    text: text("text").notNull().default(""),
    at: text("at").notNull(),
    receivedAt: text("received_at").notNull(),
    processedAt: text("processed_at"),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("mirror_events_pending").on(t.ownerId, t.processedAt, t.receivedAt),
    index("mirror_events_session").on(t.ownerId, t.sessionId, t.at),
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
    cadenceHours: integer("cadence_hours"),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
    version: integer("version").notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.name] })],
);
