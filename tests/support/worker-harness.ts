// Runs the real Worker bundle in Miniflare with isolated D1 and KV, and a
// synthetic owner key generated for each test. No real accounts or data.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions, type Request as MiniflareRequest, Response } from "miniflare";
import { z } from "zod";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "../../worker/src/db/schema.ts";
import { mirrorRepo } from "../../worker/src/repositories/mirror.ts";
import { OWNER_ID } from "../../worker/src/env.ts";

export { schema };

/**
 * Puts synthetic departments on the roster, straight through the repository: runs are only filed under a department
 * that exists (or Employee 0), so a test that reports runs needs its departments first.
 */
export async function addDepartments(db: Parameters<typeof mirrorRepo>[0], ...names: string[]) {
  const agents = mirrorRepo(db, "owner").agents;
  for (const name of names)
    assert.ok(
      await agents.save(
        {
          name,
          description: `The ${name} department.`,
          prompt: `You are ${name}.`,
          namespace: name,
          tools: null,
          mode: "spawned",
          approval: "standard",
          routines: [],
          model: "",
          effort: "",
          updatedAt: new Date().toISOString(),
          version: 1,
        },
        null,
      ),
      `department ${name} was not created`,
    );
}

export const base = "http://localhost:8787";
export const origin = base;

/** The Worker's own entry point, and a test-only one that reports how many D1 queries each request ran. */
export const WORKER_ENTRY = "worker/src/index.ts";
export const QUERY_COUNTING_ENTRY = "tests/worker-entry/query-counter.ts";
/** The response header the query-counting entry reports its count in. */
export const QUERY_COUNT_HEADER = "x-test-d1-queries";

const bundles = new Map<string, Promise<string>>();
const bundle = (entry: string) => {
  const built = bundles.get(entry) ?? bundleEntry(entry);
  bundles.set(entry, built);
  return built;
};
const bundleEntry = (entry: string) =>
  build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    conditions: ["workerd", "worker", "browser"],
    external: ["cloudflare:workers", "node:*"],
  }).then((r) => r.outputFiles[0].text);

/** The built front page; `npm run test:worker` builds it first. */
export function builtFrontPage() {
  if (!existsSync("dist/web/index.html")) throw new Error("The front page isn't built: run `npm run build:web` first.");
  return "dist/web";
}

// Applies one migration file to a D1 binding the way wrangler does.
export async function applyMigration(d1: Awaited<ReturnType<Miniflare["getD1Database"]>>, file: string) {
  const statements = readFileSync(`worker/migrations/${file}`, "utf8")
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join(" ");
  await d1.exec(statements);
}
export const migrationFiles = () =>
  readdirSync("worker/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort();

/** A fresh owner key, as setup makes one: 32 random bytes, base64url. */
export const newOwnerKey = () => randomBytes(32).toString("base64url");
export const ownerKeyHash = (key: string) => createHash("sha256").update(key).digest("hex");

type MiniflareOptions = Extract<Parameters<typeof convertV4MiniflareOptions>[0], { script: string }>;

// `outbound(req)` answers outbound requests the test expects (a connector's
// client metadata document); anything it leaves undefined fails the test.
export async function startWorker(
  bindings: Record<string, string> = {},
  {
    migrations = migrationFiles(),
    ratelimits,
    outbound,
    ownerKey = newOwnerKey(),
    entry = WORKER_ENTRY,
    memoryMode,
  }: {
    /**
     * The owner's memory mode from the start. Left out, the copy has the default (auto). `approve`, the opt-in, is for
     * tests about the inbox: changes then wait for the owner.
     */
    memoryMode?: "approve" | "auto";
    /** The entry point to bundle: the Worker, or QUERY_COUNTING_ENTRY to count each request's D1 queries. */
    entry?: string;
    migrations?: string[];
    ratelimits?: MiniflareOptions["ratelimits"];
    outbound?: (request: MiniflareRequest) => globalThis.Response | undefined | Promise<globalThis.Response | undefined>;
    ownerKey?: string;
  } = {},
) {
  const script = await bundle(entry);
  const options = (keyHash: string) =>
    convertV4MiniflareOptions({
      ...(ratelimits ? { ratelimits } : {}),
      modules: true,
      script,
      compatibilityDate: "2026-10-20",
      compatibilityFlags: ["global_fetch_strictly_public"],
      d1Databases: ["DB"],
      kvNamespaces: ["OAUTH_KV"],
      // The change feed, as worker/wrangler.jsonc binds it.
      durableObjects: { CHANGES: { className: "ChangeFeedObject", useSQLite: true } },
      // The front page as `npm run build:web` built it, behind the Worker as in worker/wrangler.jsonc.
      assets: { directory: builtFrontPage(), binding: "ASSETS", run_worker_first: true, routerConfig: { has_user_worker: true } },
      bindings: { ...bindings, OWNER_KEY_HASH: keyHash },
      outboundService: async (req) => {
        const answer = await outbound?.(req);
        if (answer) return new Response(answer.body, { status: answer.status, headers: Object.fromEntries(answer.headers) });
        throw Error("Unexpected outbound request " + new URL(req.url).href);
      },
    } satisfies MiniflareOptions);
  const mf = new Miniflare(options(bindings.OWNER_KEY_HASH ?? ownerKeyHash(ownerKey)));
  const d1 = await mf.getD1Database("DB");
  for (const file of migrations) await applyMigration(d1, file);
  // Tests inspect and arrange D1 rows through Drizzle, like the Worker does.
  const db = drizzle(d1, { schema });
  if (memoryMode)
    await db
      .insert(schema.owners)
      .values({ id: OWNER_ID, createdAt: Date.now(), memoryMode, memoryModeSwitchedAt: Date.now() })
      .onConflictDoNothing();
  const request = (path: string, init: Parameters<Miniflare["dispatchFetch"]>[1] = {}) =>
    mf.dispatchFetch(path.startsWith("http") ? path : base + path, { ...init, redirect: "manual" });
  const cookie = (response: { headers: Headers }) => z.string().min(1).parse(response.headers.get("set-cookie")?.split(";")[0]);
  /** Signs in on the login form with the owner key, as a browser would. */
  const login = (key = ownerKey, returnTo = "/") =>
    request("/login", {
      method: "POST",
      headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ key, returnTo }).toString(),
    });
  async function ownerCookie() {
    const response = await login();
    assert.equal(response.status, 303);
    return cookie(response);
  }
  const ownerHeaders = (key = ownerKey) => ({ authorization: `Owner ${key}`, "content-type": "application/json" });
  /** A kit token, as setup mints one. */
  async function kitToken(label = "synthetic-laptop") {
    const response = await request("/v1/owner/kit-token", { method: "POST", headers: ownerHeaders(), body: JSON.stringify({ label }) });
    assert.equal(response.status, 200);
    return z.object({ accessToken: z.string(), expiresAt: z.number(), scopes: z.array(z.string()) }).parse(await response.json());
  }
  /** Replaces the owner key, as `npm run setup -- --reset-owner-key` does: the Worker restarts with the new hash and keeps its data. */
  const rekey = (key: string) => mf.setOptions(options(ownerKeyHash(key)));
  return { mf, db, request, cookie, login, ownerCookie, ownerKey, ownerHeaders, kitToken, rekey, dispose: () => mf.dispose() };
}

// Collects every Set-Cookie name=value pair from a response.
export function setCookies(response: { headers: Headers }) {
  return (response.headers.getSetCookie?.() ?? [response.headers.get("set-cookie")].filter(Boolean)).map((c) => c.split(";")[0]);
}

export async function pkce() {
  const verifier = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const challenge = Buffer.from(digest).toString("base64url");
  return { verifier, challenge };
}

export type TestWorker = Awaited<ReturnType<typeof startWorker>>;
export type TestRequestInit = NonNullable<Parameters<TestWorker["request"]>[1]>;

/** Adapt DOM fetch types to Miniflare without casts or buffered SSE. */
export function fetchFromWorker(worker: TestWorker): typeof fetch {
  return async (input, init) => {
    const request = new globalThis.Request(input, init);
    const response = await worker.request(request.url, {
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body: request.method === "GET" || request.method === "HEAD" ? undefined : new Uint8Array(await request.arrayBuffer()),
      signal: request.signal,
    });
    const reader = response.body?.getReader();
    const body = reader
      ? new ReadableStream<Uint8Array>({
          async pull(controller) {
            const part = await reader.read();
            if (part.done) controller.close();
            else controller.enqueue(part.value);
          },
          cancel: (reason: unknown) => reader.cancel(reason),
        })
      : null;
    return new globalThis.Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: Object.fromEntries(response.headers),
    });
  };
}
