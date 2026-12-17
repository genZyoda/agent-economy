// Architectural guards: only adapters register routes/tools, and every route
// the Worker serves is either a declared operation, a declared public route,
// or adapter-owned protocol infrastructure.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { z } from "zod";
import ts from "typescript";
import { app } from "../worker/src/index.ts";
import { registry } from "../worker/src/services/index.ts";
import { isSessionOnly } from "../worker/src/ops/permissions.ts";
import { VERSION } from "../worker/src/version.ts";
import { checkRepositorySources, repositorySourceFiles } from "../scripts/source-policy.ts";
import { rawSqlProblems } from "../scripts/sql-policy.ts";

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(?:[cm]?[jt]s|[jt]sx)$/.test(path) ? [path] : [];
  });
}

test("only controllers register HTTP routes, MCP tools or Durable Objects", () => {
  const forbidden =
    /\w+\.openapi\(\s*(createRoute|route\b)|registerTool\(|createMcpHandler\(|new (OpenAPI)?Hono\(|\bapp\.(get|post|put|patch|delete|on|all|route)\(|extends DurableObject\b/;
  for (const file of files("worker/src")) {
    if (file.startsWith(join("worker", "src", "controllers"))) continue;
    assert.doesNotMatch(readFileSync(file, "utf8"), forbidden, `${file} registers routes, tools or objects directly`);
  }
});

// The layers (see .claude/skills/backend-coding/SKILL.md): controllers ->
// services -> repositories and gateways, with models at the centre and views
// (HTML from models) beside them. Dependencies point inward; each layer may
// import the framework files at worker/src root (errors, env, observability,
// ops, auth, oauth, db schema).
test("the layers depend inward", () => {
  const layers: { dir: string; forbidden: RegExp; why: string }[] = [
    {
      dir: "worker/src/models",
      forbidden:
        /from "\.\.\/(controllers|services|repositories|gateways|db|auth|oauth|ops|http)\/|from "(hono|@hono|drizzle-orm|cloudflare:workers)/,
      why: "models are pure: no other layer, no framework, no I/O",
    },
    {
      dir: "worker/src/views",
      forbidden:
        /from "\.\.\/(controllers|services|repositories|gateways|db|auth|oauth|ops|http)\/|from "(hono|@hono|drizzle-orm|cloudflare:workers)/,
      why: "views turn models into HTML: no other layer, no framework, no I/O",
    },
    {
      dir: "worker/src/services",
      // @hono/zod-openapi is Zod with OpenAPI annotations, not the HTTP framework; services use it for their schemas.
      forbidden:
        /from "hono|from "@hono\/(?!zod-openapi)|from "(drizzle-orm|cloudflare:workers)|\/db\/client\.ts|\/controllers\/|env\.(DB|OAUTH_KV|OWNER_KEY_HASH)|D1Database|\.prepare\(/,
      why: "services decide; storage goes through repositories and other systems through gateways",
    },
    {
      dir: "worker/src/repositories",
      forbidden: /from "(hono|@hono|cloudflare:workers)|\/(controllers|services|gateways)\//,
      why: "repositories store our own data and know nothing above them",
    },
    {
      dir: "worker/src/gateways",
      forbidden: /from "(hono|@hono|drizzle-orm|cloudflare:workers)|\/(controllers|services|repositories|db)\//,
      why: "gateways reach other systems and know nothing about ours",
    },
  ];
  for (const { dir, forbidden, why } of layers)
    for (const file of files(dir)) assert.doesNotMatch(readFileSync(file, "utf8"), forbidden, `${file}: ${why}`);
});

test("fetch leaves the Worker only from gateways", () => {
  // A bare fetch( call; method calls like app.fetch( are the framework's own, and so is a Durable Object's own
  // `async fetch(request)`, which answers requests rather than sending them.
  const bareFetch = /(^|[^.\w])(?<!async )fetch\(/m;
  for (const dir of ["controllers", "services", "repositories", "models", "views", "auth", "oauth", "db", "http", "ops"])
    for (const file of files(join("worker", "src", dir)))
      assert.doesNotMatch(readFileSync(file, "utf8"), bareFetch, `${file} calls fetch; put the call in worker/src/gateways`);
});

test("no `any` types and no type assertions except `as const`", () => {
  // Read with the TypeScript parser, so only real type positions count (not
  // the word "any" in a string or comment). See the typescript-best-practices skill.
  const problems: string[] = [];
  for (const file of repositorySourceFiles()) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node: ts.Node) => {
      const line = () => `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
      if (node.kind === ts.SyntaxKind.AnyKeyword) problems.push(`${line()} uses any`);
      const asConst = (type: ts.TypeNode) =>
        ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && type.typeName.text === "const";
      if ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && !asConst(node.type)) problems.push(`${line()} casts with as`);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual(problems, [], "type it properly: narrow at the boundary, use a schema, a guard or a generic");
});

test("the database is queried only through Drizzle", () => {
  const expressions = new Set([join("worker", "src", "db", "operators.ts"), join("worker", "src", "db", "schema.ts")]);
  const projectFiles = execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      "*.sql",
      "*.ts",
      "*.tsx",
      "*.mjs",
      "*.js",
      "*.cjs",
      "*.mts",
      "*.cts",
    ],
    { encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
  const sources = projectFiles.filter((file) => !file.endsWith(".sql") && existsSync(file));
  for (const file of sources) {
    // This file contains synthetic SQL strings to test the policy, never
    // database queries. Actual fixtures and all other tests are scanned.
    if (file === join("tests", "database-policy.test.ts")) continue;
    assert.deepEqual(
      rawSqlProblems(readFileSync(file, "utf8"), {
        expressions: expressions.has(file),
        migrationRunner: file === join("tests", "support", "worker-harness.ts"),
      }),
      [],
      `${file}: use typed Drizzle queries, not hand-written SQL`,
    );
  }
  const sqlFiles = projectFiles.filter((file) => file.endsWith(".sql"));
  for (const file of sqlFiles)
    assert.match(file, /^worker\/migrations\/\d{4}_[a-zA-Z0-9_]+\.sql$/, `${file}: SQL files belong only in generated migrations`);
});

test("every served route is declared", () => {
  const hono = (path: string) => path.replaceAll(/\{([^}]+)\}/g, ":$1");
  const declared = new Set<string>();
  for (const op of registry.operations) if (op.http) declared.add(`${op.http.method} ${hono(op.http.path)}`);
  const adapterOwned = new Set([
    // controllers/http.ts
    "GET /v1/health",
    "GET /v1/openapi.json",
    // controllers/oauth.ts
    "GET /authorize",
    "POST /authorize",
    "GET /.well-known/oauth-authorization-server",
    "OPTIONS /.well-known/oauth-authorization-server",
    "POST /oauth/token",
    "OPTIONS /oauth/token",
    "POST /oauth/register",
    "OPTIONS /oauth/register",
    "GET /.well-known/oauth-protected-resource/v1",
    "OPTIONS /.well-known/oauth-protected-resource/v1",
    // controllers/mcp.ts
    "GET /.well-known/oauth-protected-resource/mcp",
    "OPTIONS /.well-known/oauth-protected-resource/mcp",
    // controllers/pages.ts
    "GET /",
    "GET /assets/:file",
    "GET /more",
    "GET /views/:name",
    "GET /v1/pages/front",
    "GET /v1/pages/more",
    "GET /v1/pages/view/:name",
    "GET /departments/:name",
    "GET /history",
    "POST /history/:id/undo",
    "POST /history/departments/:id/undo",
    "GET /spend",
    "POST /spend/costs",
    "POST /spend/costs/:id/end",
    "POST /memory-mode",
    "GET /login",
    "POST /login",
    "GET /login/link",
    "POST /logout",
    "GET /favicon.ico",
    "GET /robots.txt",
    "GET /llms.txt",
    // controllers/hooks.ts
    "POST /v1/hooks/sentry",
    // controllers/health.ts
    "GET /v1/health/alerts",
    // controllers/change-feed.ts
    "GET /v1/changes",
  ]);
  const served = new Set<string>();
  for (const route of app.routes) {
    if (route.method === "ALL") {
      // Middleware, plus the MCP transport endpoint (served behind OAuth).
      assert.ok(route.path === "/mcp" || route.path.endsWith("*"), `unexpected catch-all ${route.path}`);
      continue;
    }
    const key = `${route.method} ${route.path}`;
    served.add(key);
    assert.ok(declared.has(key) || adapterOwned.has(key), `undeclared route ${key}`);
  }
  for (const key of [...declared, ...adapterOwned]) assert.ok(served.has(key), `declared but not served: ${key}`);
});

test("the owner endpoints are exactly the owner-key operations", () => {
  const ownerKey = registry.operations.filter((op) => op.auth.http?.includes("owner_key")).map((op) => op.http?.path);
  assert.deepEqual(ownerKey.sort(), ["/v1/owner/app-pass", "/v1/owner/kit-token", "/v1/owner/login-link", "/v1/owner/seed"]);
  // Deciding is the approval-page session's and the desktop app's pass; reacting to a brief (it writes the owner's
  // interest memory directly) is the session's alone.
  for (const id of ["mirror.decideInbox", "mirror.decideRun"]) {
    const op = registry.get(id);
    assert.deepEqual(op?.auth.http, ["session", "app_pass"], id);
    assert.equal(op?.mcp, undefined, id);
  }
  const react = registry.get("mirror.reactToBrief");
  assert.deepEqual(react?.auth.http, ["session"]);
  assert.equal(react?.mcp, undefined);
});

test("the desktop app's pass opens only the owner's decisions and its own check", () => {
  const withPass = registry.operations.filter((op) => op.auth.http?.includes("app_pass")).map((op) => op.id);
  assert.deepEqual(withPass.sort(), ["app.passStatus", "mirror.decideInbox", "mirror.decideRun"]);
  for (const op of registry.operations.filter((o) => o.auth.http?.includes("app_pass"))) {
    assert.equal(op.mcp, undefined, op.id);
    assert.ok(!op.auth.permissions.some(isSessionOnly), op.id);
  }
});

test("the Worker, the kit and Life Journey carry the package's version", () => {
  const version = (path: string) => z.object({ version: z.string() }).parse(JSON.parse(readFileSync(path, "utf8"))).version;
  const lockRoot = (path: string) =>
    z
      .object({ version: z.string(), packages: z.object({ "": z.object({ version: z.string() }) }) })
      .parse(JSON.parse(readFileSync(path, "utf8")));
  const pkg = version("package.json");
  assert.equal(VERSION, pkg);
  assert.equal(version("kit/package.json"), pkg, "kit/package.json is what an installed kit reports");
  assert.equal(version("desktop/package.json"), pkg, "desktop/package.json is what Life Journey reports");
  for (const lock of ["package-lock.json", "desktop/package-lock.json"]) {
    assert.equal(lockRoot(lock).version, pkg, lock);
    assert.equal(lockRoot(lock).packages[""].version, pkg, lock);
  }
});

test("the OpenAPI document covers every HTTP operation", async () => {
  const { openApiDocument } = await import("../worker/src/controllers/http.ts");
  const { paths } = z
    .object({ paths: z.record(z.string(), z.record(z.string(), z.object({ operationId: z.string().optional() }))) })
    .parse(openApiDocument(app, { ORIGIN: "http://localhost:8787" }));
  const documented = new Set(Object.values(paths).flatMap((p) => Object.values(p).map((o) => o.operationId)));
  for (const op of registry.operations) if (op.http) assert.ok(documented.has(op.id), `${op.id} missing from OpenAPI`);
});

test("application code handles optional values without non-null assertions", () => {
  const problems: string[] = [];
  for (const file of files("worker/src")) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node: ts.Node) => {
      if (ts.isNonNullExpression(node)) problems.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual(problems, [], "narrow optional values or strengthen the domain type");
});

test("all repository source is canonical TypeScript covered by strict configurations", () => {
  assert.deepEqual(checkRepositorySources(), []);
});
