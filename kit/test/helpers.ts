// Test helpers: temp homes, a fake back office on node:http, and a child
// process runner. Tests never touch the real home directory: every child
// process gets HOME pointed at a throwaway directory.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { writeConfig } from "../lib/config.ts";
import { isArray, isRecord, parseJson } from "../lib/json.ts";

export const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const CLI = join(KIT, "bin", "mirror.ts");
export const CLAUDE_HOOK = join(KIT, "hooks", "claude.ts");
export const CODEX_HOOK = join(KIT, "hooks", "codex.ts");
/** How the kit's TypeScript is launched on Node 22. */
export const NODE_TS_FLAGS = ["--experimental-strip-types", "--no-warnings"] as const;

export function tempHome(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "agent-economy-kit-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

export function signIn(home: string, api: string, { expiresIn = 30 * 86400 * 1000 } = {}) {
  writeConfig(home, { api, accessToken: "test-token", expiresAt: Date.now() + expiresIn });
}

export interface RecordedRequest {
  method: string | undefined;
  path: string;
  query: URLSearchParams;
  headers: IncomingHttpHeaders;
  body: unknown;
}

export interface RouteResult {
  status?: number;
  json?: unknown;
  delayMs?: number;
  redirect?: string;
}

export type Route = (request: RecordedRequest) => RouteResult | Promise<RouteResult>;

/**
 * A fake back office. `routes` maps "METHOD /path" to (request) => {status, json, delayMs}.
 * Every request is recorded in `requests`.
 */
export async function fakeApi(t: TestContext, routes: Record<string, Route> = {}) {
  const requests: RecordedRequest[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    let body: unknown;
    try {
      body = raw ? parseJson(raw) : undefined;
    } catch {
      body = raw;
    }
    const entry: RecordedRequest = { method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers, body };
    requests.push(entry);
    const handler = routes[`${req.method} ${url.pathname}`];
    const result = handler ? await handler(entry) : { status: 404, json: { error: { code: "not_found", message: "no route" } } };
    if (result.delayMs) await new Promise((resolve) => setTimeout(resolve, result.delayMs));
    if (res.destroyed) return;
    if (result.redirect) {
      res.writeHead(302, { Location: result.redirect }).end();
      return;
    }
    res.writeHead(result.status ?? 200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(result.json ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url, requests, routes };
}

export interface NodeResult {
  code: number | null;
  stdout: string;
  stderr: string;
  elapsed: number;
}

/** Runs node (with type stripping) on args. `input` is written to stdin; `holdStdin` leaves stdin open. */
export function runNode(
  args: readonly string[],
  { env = {}, input, holdStdin = false, home }: { env?: Record<string, string>; input?: string; holdStdin?: boolean; home?: string } = {},
) {
  return new Promise<NodeResult>((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [...NODE_TS_FLAGS, ...args], {
      env: { PATH: process.env.PATH, HOME: home ?? process.env.HOME, AGENT_ECONOMY_NO_AUTOSYNC: "1", ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk));
    child.on("close", (code) => resolve({ code, stdout, stderr, elapsed: Date.now() - started }));
    if (input !== undefined) child.stdin.write(input);
    if (!holdStdin) child.stdin.end();
  });
}

export const okEvents = (): RouteResult => ({ status: 200, json: { accepted: 1 } });

/** The JSON body of a recorded request as an object (fails the test otherwise). */
export function bodyOf(request: RecordedRequest | undefined): Record<string, unknown> {
  if (!request || !isRecord(request.body)) throw new Error(`expected a JSON object body, got ${JSON.stringify(request?.body)}`);
  return request.body;
}

/** The events posted in a recorded POST /events request. */
export function eventsOf(request: RecordedRequest | undefined): Array<Record<string, unknown>> {
  const events = bodyOf(request).events;
  if (!isArray(events)) throw new Error("expected an events array");
  return events.filter(isRecord);
}

/** Reads a JSON file that must hold an object. */
export function readJsonObject(path: string): Record<string, unknown> {
  const value = parseJson(readFileSync(path, "utf8"));
  if (!isRecord(value)) throw new Error(`${path} does not hold a JSON object`);
  return value;
}

/** Follows object keys and array indexes; undefined when the path does not exist. */
export function at(value: unknown, ...path: ReadonlyArray<string | number>): unknown {
  let current = value;
  for (const key of path) {
    if (typeof key === "number") current = isArray(current) ? current[key] : undefined;
    else current = isRecord(current) ? current[key] : undefined;
  }
  return current;
}

/** Like `at`, but the value must be a string. */
export function stringAt(value: unknown, ...path: ReadonlyArray<string | number>): string {
  const found = at(value, ...path);
  if (typeof found !== "string") throw new Error(`expected a string at ${path.join(".")}, got ${JSON.stringify(found)}`);
  return found;
}
