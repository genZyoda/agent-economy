// Thin client for the back office's Mirror API: ${api}/v1/mirror/*, with the
// kit token as a bearer token, JSON in and out. Errors arrive as
// {error:{code,message}}.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { ensureStateDir, kitPaths, writeFileAtomic, type KitConfig } from "./config.ts";
import { isRecord, parseJson } from "./json.ts";

export class MirrorApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "MirrorApiError";
    this.status = status;
    this.code = code;
  }
}

type ApiConfig = Pick<KitConfig, "api" | "accessToken">;

/** Calls the Mirror API. `path` is relative to /v1/mirror (e.g. "/context?limit=1"). Returns the parsed JSON body. */
export async function mirrorRequest(
  config: ApiConfig,
  method: string,
  path: string,
  { body, signal }: { body?: unknown; signal?: AbortSignal | undefined } = {},
): Promise<unknown> {
  const response = await fetch(`${config.api}/v1/mirror${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? null : JSON.stringify(body),
    signal: signal ?? null,
  });
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text ? parseJson(text) : {};
  } catch {
    parsed = undefined;
  }
  if (!response.ok) {
    const error = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : {};
    const code = typeof error.code === "string" ? error.code : `http_${response.status}`;
    const message = typeof error.message === "string" ? error.message : `${method} ${path} failed with HTTP ${response.status}`;
    throw new MirrorApiError(response.status, code, message);
  }
  if (parsed === undefined) throw new MirrorApiError(response.status, "invalid_json", `${method} ${path} returned non-JSON`);
  return parsed;
}

export const HARNESSES = ["claude-code", "codex", "opencode", "other"] as const;
export type Harness = (typeof HARNESSES)[number];
export const EVENT_KINDS = ["session_start", "user", "assistant", "subagent", "session_end"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export const MAX_EVENT_TEXT = 20_000;
export const MAX_BATCH = 20;
// The spool is a safety net for short outages, not an archive.
const MAX_SPOOL_BYTES = 5 * 1024 * 1024;

const isHarness = (value: string): value is Harness => HARNESSES.some((harness) => harness === value);

/** One event in the contract's shape. */
export interface MirrorEvent {
  id: string;
  harness: Harness;
  sessionId: string;
  kind: EventKind;
  text: string;
  at: string;
  agent?: string;
  cwd?: string;
  /** Session starts: the repository (as repo:<name> names it) and eval or test traffic. */
  repo?: string;
  traffic?: Traffic;
}

/** Sessions the engine was told are evals or tests (AGENT_ECONOMY_TRAFFIC), counted apart from real use. */
export const TRAFFIC = ["eval", "test"] as const;
export type Traffic = (typeof TRAFFIC)[number];
export function trafficOf(env: NodeJS.ProcessEnv = process.env): Traffic | undefined {
  const value = env.AGENT_ECONOMY_TRAFFIC?.trim().toLowerCase();
  return TRAFFIC.find((tag) => tag === value);
}

/** Builds an event in the contract's shape, dropping empty optional fields. */
export function makeEvent({
  harness,
  sessionId,
  kind,
  text,
  agent,
  cwd,
  repo,
  traffic,
  at,
}: {
  harness: string;
  sessionId?: string | undefined;
  kind: EventKind;
  text?: string | undefined;
  agent?: string | undefined;
  cwd?: string | undefined;
  repo?: string | undefined;
  traffic?: Traffic | undefined;
  at?: string | undefined;
}): MirrorEvent {
  const event: MirrorEvent = {
    // A stable id, so a batch retried from the spool is never stored twice.
    id: randomUUID(),
    harness: isHarness(harness) ? harness : "other",
    sessionId: String(sessionId || "unknown"),
    kind,
    text: String(text ?? "").slice(0, MAX_EVENT_TEXT),
    at: at ?? new Date().toISOString(),
  };
  if (agent) event.agent = String(agent);
  if (cwd) event.cwd = String(cwd);
  if (repo) event.repo = String(repo).slice(0, 80);
  if (traffic) event.traffic = traffic;
  return event;
}

// The spool is a directory of segment files. Each append writes a new
// segment (a temp file renamed into place, so it is complete when it
// appears) and never touches an existing one. Only the flusher, holding the
// lock, deletes or rewrites segments. An append can therefore land in the
// middle of a flush without being lost.
const SEGMENT_SUFFIX = ".jsonl";
const MAX_SEGMENTS = 5000;

function parseLines(text: string): unknown[] {
  return text
    .split("\n")
    .filter((line) => line.trim())
    .flatMap((line) => {
      try {
        return [parseJson(line)];
      } catch {
        return [];
      }
    });
}

/** Spool files, oldest first: the single-file spool of older kits, then segments by name (their names start with the time). */
function spoolFiles(home: string) {
  const paths = kitPaths(home);
  let names: string[] = [];
  try {
    names = readdirSync(paths.spoolDir)
      .filter((name) => name.endsWith(SEGMENT_SUFFIX))
      .sort();
  } catch {
    // No spool directory yet.
  }
  return [...(existsSync(paths.spool) ? [paths.spool] : []), ...names.map((name) => join(paths.spoolDir, name))];
}

function readFileEvents(path: string): unknown[] {
  try {
    return parseLines(readFileSync(path, "utf8"));
  } catch {
    return [];
  }
}

/** Spooled events, oldest first, as stored: they are posted back unchanged. */
export function readSpool(home: string): unknown[] {
  return spoolFiles(home).flatMap(readFileEvents);
}

function spoolBytes(files: readonly string[]) {
  let bytes = 0;
  for (const file of files) {
    try {
      bytes += statSync(file).size;
    } catch {
      // Flushed meanwhile.
    }
  }
  return bytes;
}

export function appendSpool(home: string, events: readonly unknown[]) {
  if (!events.length) return;
  ensureStateDir(home);
  const dir = kitPaths(home).spoolDir;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const files = spoolFiles(home);
  if (files.length >= MAX_SEGMENTS || spoolBytes(files) > MAX_SPOOL_BYTES) return;
  const name = `${String(Date.now()).padStart(15, "0")}-${process.pid}-${randomUUID().slice(0, 8)}${SEGMENT_SUFFIX}`;
  writeFileAtomic(join(dir, name), events.map((event) => JSON.stringify(event) + "\n").join(""), 0o600);
}

/** A batch stays under the Worker's body limit (450 KB) once JSON-escaped. */
export const MAX_BATCH_BYTES = 400_000;
const LOCK_STALE_MS = 30_000;

const idOf = (event: unknown) => (isRecord(event) && typeof event.id === "string" ? event.id : undefined);

/** One flusher at a time: another hook that finds the lock leaves its events in the spool for the next flush. */
function withSpoolLock<T>(home: string, run: () => Promise<T>): Promise<T | undefined> {
  const lock = `${kitPaths(home).spool}.lock`;
  try {
    openSync(lock, "wx", 0o600);
  } catch {
    try {
      if (Date.now() - statSync(lock).mtimeMs < LOCK_STALE_MS) return Promise.resolve(undefined);
      rmSync(lock, { force: true });
      openSync(lock, "wx", 0o600);
    } catch {
      return Promise.resolve(undefined);
    }
  }
  return run().finally(() => rmSync(lock, { force: true }));
}

/** The leading events that fit one request: at most MAX_BATCH events and MAX_BATCH_BYTES. */
function nextBatch(spooled: readonly unknown[]) {
  const batch: unknown[] = [];
  let bytes = 2;
  for (const event of spooled.slice(0, MAX_BATCH)) {
    const size = Buffer.byteLength(JSON.stringify(event)) + 1;
    if (batch.length && bytes + size > MAX_BATCH_BYTES) break;
    batch.push(event);
    bytes += size;
  }
  return batch;
}

/**
 * Drops sent (or permanently refused) events by id, under the flush lock.
 * Only segments that held them are deleted or rewritten; segments appended
 * meanwhile are new files, untouched here.
 */
function removeFromSpool(home: string, sent: readonly unknown[]) {
  // Events without an id (spooled by an older kit) are matched by their content.
  const keyOf = (event: unknown) => idOf(event) ?? JSON.stringify(event);
  const sentKeys = new Set(sent.map(keyOf));
  for (const file of spoolFiles(home)) {
    const events = readFileEvents(file);
    const keep = events.filter((event) => !sentKeys.has(keyOf(event)));
    if (keep.length === events.length) continue;
    if (!keep.length) rmSync(file, { force: true });
    else writeFileAtomic(file, keep.map((event) => JSON.stringify(event) + "\n").join(""), 0o600);
  }
}

/** A refusal that will never succeed on retry: bad input, too large, not found. Auth, rate limits and timeouts are retried. */
const permanent = (error: unknown) =>
  error instanceof MirrorApiError && error.status >= 400 && error.status < 500 && ![401, 403, 408, 429].includes(error.status);

/**
 * Sends spooled events, oldest first, in batches until the spool is empty, a
 * request fails, or the signal fires. Returns how many were sent.
 */
export async function flushSpool(config: ApiConfig, home: string, { signal }: { signal?: AbortSignal | undefined } = {}) {
  return (
    (await withSpoolLock(home, async () => {
      let sent = 0;
      for (let round = 0; round < 10 && !signal?.aborted; round++) {
        const batch = nextBatch(readSpool(home));
        if (!batch.length) break;
        try {
          await mirrorRequest(config, "POST", "/events", { body: { events: batch }, signal });
          sent += batch.length;
          removeFromSpool(home, batch);
        } catch (error) {
          // A batch the server will never accept is dropped, so it can't block every later turn.
          if (permanent(error)) removeFromSpool(home, batch);
          break;
        }
      }
      return sent;
    })) ?? 0
  );
}

/**
 * Records events: they go to the spool first, then the spool is flushed, so a
 * failed or slow request never loses a turn. Returns whether these events
 * have left the spool.
 */
export async function postEvents(
  config: ApiConfig,
  home: string,
  events: readonly MirrorEvent[],
  { signal }: { signal?: AbortSignal | undefined } = {},
) {
  appendSpool(home, events);
  await flushSpool(config, home, { signal });
  const waiting = new Set(readSpool(home).map(idOf));
  return events.every((event) => !waiting.has(event.id));
}
