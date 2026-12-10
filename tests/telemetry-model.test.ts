// The anonymous usage report: what leaves a copy is numbers, yes/no, fixed
// words, a random id, a version and a date. These tests fail if a field that
// could carry free text (memory, names, paths, addresses) is ever added, or if
// the schemas start accepting fields they don't declare.
import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import {
  DailyReport,
  ERROR_CLASSES,
  INSTALL_STAGES,
  SETUP_SCHEMA_VERSION,
  FAILURE_KINDS,
  Report,
  SetupReport,
  TELEMETRY_ENDPOINT,
  dailyReport,
  failureKind,
  isLocalOrigin,
  isServerFailure,
  type FailureKind,
  machineTelemetryOff,
  sessionsPerHarness,
  telemetryTarget,
  type DailyInput,
} from "../worker/src/models/telemetry.ts";
import {
  ERROR_CLASSES as KIT_ERROR_CLASSES,
  INSTALL_STAGES as KIT_STAGES,
  SETUP_SCHEMA,
  SETUP_TELEMETRY_ENDPOINT,
  machineTelemetryOff as kitMachineOff,
  setupReport,
  setupReportTarget,
} from "../kit/lib/telemetry.ts";
import { telemetryChoice, telemetryOffIn } from "../scripts/setup/wrangler-config.ts";

const INSTALL = "3f1c2a4e-9b7d-4c1e-8a2f-6d5e4c3b2a10";

const input = (over: Partial<DailyInput> = {}): DailyInput => ({
  installId: INSTALL,
  version: "0.1.0",
  now: new Date("2026-12-07T12:00:00Z"),
  memoryMode: "approve",
  harnesses: [
    { harness: "claude-code", sessions: 12, injectedSessions: 11 },
    { harness: "codex", sessions: 3, injectedSessions: 0 },
    { harness: "chat", sessions: 2, injectedSessions: 0 },
    { harness: "something-new", sessions: 1, injectedSessions: 1 },
  ],
  injections: 20,
  injectedSessionCount: 12,
  recalls: 9,
  recallHitRate: 0.8234,
  misses: 0,
  repeatCorrectionRate: 0.1,
  approvalRate: null,
  memories: { total: 40, pinned: 6, createdThisWeek: 5, reinforcedThisWeek: 1, usedThisWeek: 7 },
  inbox: { pending: 2, approvedThisWeek: 3, rejectedThisWeek: 1 },
  runs: { total: 8, done: 6, failed: 1 },
  openDecisions: 1,
  departments: 7,
  routinesOverdue: 2,
  failures: [
    { kind: "mcp", count: 3 },
    { kind: "hooks", count: 1 },
    { kind: "something-new", count: 2 },
  ],
  ...over,
});

/** Every string the JSON Schema allows, with whether it is constrained to a fixed form. */
function looseStrings(schema: unknown, path = "$"): string[] {
  if (Array.isArray(schema)) return schema.flatMap((s, i) => looseStrings(s, `${path}[${i}]`));
  if (typeof schema !== "object" || schema === null) return [];
  const node = Object.fromEntries(Object.entries(schema));
  const own =
    node.type === "string" && node.const === undefined && node.enum === undefined && node.pattern === undefined && node.format === undefined
      ? [path]
      : [];
  return [...own, ...Object.entries(node).flatMap(([key, value]) => looseStrings(value, `${path}.${key}`))];
}

/** Every object the JSON Schema allows that would take keys it doesn't declare. */
function openObjects(schema: unknown, path = "$"): string[] {
  if (Array.isArray(schema)) return schema.flatMap((s, i) => openObjects(s, `${path}[${i}]`));
  if (typeof schema !== "object" || schema === null) return [];
  const node = Object.fromEntries(Object.entries(schema));
  const own = node.type === "object" && node.additionalProperties !== false ? [path] : [];
  return [...own, ...Object.entries(node).flatMap(([key, value]) => openObjects(value, `${path}.${key}`))];
}

test("no field in any report can carry free text, and no report takes a field it doesn't declare", () => {
  for (const [name, schema] of Object.entries({ DailyReport, SetupReport, Report })) {
    const json = z.toJSONSchema(schema, { io: "input" });
    assert.deepEqual(looseStrings(json), [], `${name} has a free-text string field`);
    assert.deepEqual(openObjects(json), [], `${name} accepts undeclared fields`);
  }
});

test("the free-text check catches a text field and an open object", () => {
  const sneaky = z.strictObject({ installId: z.uuid(), note: z.string() });
  assert.deepEqual(looseStrings(z.toJSONSchema(sneaky, { io: "input" })), ["$.properties.note"]);
  assert.deepEqual(openObjects(z.toJSONSchema(z.object({ n: z.number() }), { io: "input" })), ["$"]);
});

test("strings that are allowed are short, fixed-form values", () => {
  const report = dailyReport(input());
  for (const bad of [
    { ...report, note: "my memory text" },
    { ...report, installId: "someone's laptop" },
    { ...report, version: "0.1.0 (repo: secret-project)" },
    { ...report, day: "/Users/someone" },
    { ...report, memoryMode: "approve because" },
    { ...report, sessions: { ...report.sessions, "repo:secret": 1 } },
  ])
    assert.equal(DailyReport.safeParse(bad).success, false, JSON.stringify(bad));
});

test("the daily report counts sessions per harness, coverage, repeats and rounds rates", () => {
  const report = dailyReport(input());
  assert.deepEqual(report.sessions, { claudeCode: 12, codex: 3, opencode: 0, other: 3 });
  assert.deepEqual(report.injectedSessions, { claudeCode: 11, codex: 0, opencode: 0, other: 1 });
  assert.equal(report.repeatInjections, 8);
  assert.equal(report.recallHitRate, 0.823);
  assert.equal(report.approvalRate, null);
  assert.equal(report.day, "2026-12-07");
  assert.deepEqual(report.runs, { total: 8, done: 6, failed: 1, openDecisions: 1 });
  assert.equal(dailyReport(input({ injections: 3, injectedSessionCount: 5 })).repeatInjections, 0, "never negative");
  assert.equal(dailyReport(input({ version: "1.2.3-beta.4" })).version, "1.2.3", "a pre-release suffix is dropped, not sent");
  assert.deepEqual(Object.keys(report).sort(), Object.keys(DailyReport.shape).sort(), "every declared field, nothing else");
});

test("server failures are counted per route class, from the path alone", () => {
  const cases: Record<string, FailureKind> = {
    "/v1/mirror/memories": "mirror",
    "/v1/mirror/runs/abc/decision": "mirror",
    "/mcp": "mcp",
    "/mcp/sse": "mcp",
    "/mcpx": "other",
    "/authorize": "oauth",
    "/oauth/token": "oauth",
    "/.well-known/oauth-authorization-server": "oauth",
    "/login": "oauth",
    "/login/link": "oauth",
    "/logout": "oauth",
    "/": "pages",
    "/more": "pages",
    "/v1/pages/front": "pages",
    "/v1/pages/more": "pages",
    "/assets/index-abc.js": "pages",
    "/departments/cto": "pages",
    "/history": "pages",
    "/history/abc/undo": "pages",
    "/spend": "pages",
    "/spend/costs": "pages",
    "/memory-mode": "pages",
    "/v1/hooks/session-start": "hooks",
    "/v1/owner/kit-token": "other",
    "/v1/connections": "other",
    "/v1/health": "other",
    "/v1/mirrorx": "other",
    "/anything/else": "other",
  };
  for (const [path, kind] of Object.entries(cases)) assert.equal(failureKind(path), kind, path);
  assert.deepEqual([...FAILURE_KINDS].sort(), Object.keys(dailyReport(input()).errors).sort(), "every kind is a field of the report");
  for (const status of [500, 502, 503, 599]) assert.equal(isServerFailure(status), true, String(status));
  for (const status of [200, 204, 303, 400, 401, 404, 429, 600]) assert.equal(isServerFailure(status), false, String(status));
});

test("the daily report's errors: per route class, unknown kinds as other, never negative, capped", () => {
  assert.deepEqual(dailyReport(input()).errors, { mirror: 0, mcp: 3, oauth: 0, pages: 0, hooks: 1, other: 2 });
  assert.deepEqual(dailyReport(input({ failures: [] })).errors, { mirror: 0, mcp: 0, oauth: 0, pages: 0, hooks: 0, other: 0 });
  const odd = dailyReport(
    input({
      failures: [
        { kind: "pages", count: -4 },
        { kind: "mirror", count: 9_999_999 },
        { kind: "mirror", count: 5 },
      ],
    }),
  );
  assert.equal(odd.errors.pages, 0);
  assert.equal(odd.errors.mirror, 10_000_000);
  assert.equal(dailyReport(input()).schema, 2);
});

test("setup's report, built by the kit without Zod, is exactly what the collector's schema accepts", () => {
  const context = { installId: INSTALL, home: "/nowhere", version: "0.1.0", platform: "darwin", arch: "arm64", nodeVersion: "22.13.1" };
  const finished = { ok: true, failedStep: 0, stage: "none", errorClass: "none", via: "agent" } as const;
  const ok = setupReport({ ...finished, mode: "deploy", steps: 9, engines: ["claude", "codex"] }, context);
  assert.deepEqual(SetupReport.parse(ok), ok);
  assert.equal(ok.schema, SETUP_SCHEMA_VERSION);
  assert.equal(ok.outcome, "ok");
  assert.equal(ok.stage, "none");
  assert.equal(ok.errorClass, "none");
  assert.equal(ok.via, "agent");
  assert.equal(ok.arch, "arm64");
  assert.deepEqual(ok.engines, { claude: true, codex: true, opencode: false });
  const failed = setupReport(
    { mode: "join", ok: false, failedStep: 3, steps: 7, stage: "connect", errorClass: "owner-key-rejected", via: "terminal", engines: [] },
    { ...context, platform: "freebsd", arch: "riscv64", nodeVersion: "v24.1.0" },
  );
  assert.deepEqual(SetupReport.parse(failed), failed);
  assert.equal(failed.outcome, "failed");
  assert.equal(failed.stage, "connect");
  assert.equal(failed.errorClass, "owner-key-rejected");
  assert.equal(failed.os, "other");
  assert.equal(failed.arch, "other");
  assert.equal(failed.nodeMajor, 24);
  // A stop before the first step is a failure at step 0.
  const preflight = setupReport(
    { mode: "deploy", ok: false, failedStep: 0, steps: 12, stage: "preflight", errorClass: "needs-terminal", via: "terminal", engines: [] },
    context,
  );
  assert.deepEqual(SetupReport.parse(preflight), preflight);
  assert.equal(preflight.outcome, "failed");
  // A finished run never names a stage or error, whatever it was handed.
  const tidy = setupReport(
    { ...finished, stage: "deploy", errorClass: "network", failedStep: 4, mode: "deploy", steps: 9, engines: [] },
    context,
  );
  assert.equal(tidy.stage, "none");
  assert.equal(tidy.errorClass, "none");
  assert.equal(tidy.failedStep, 0);
  assert.equal(
    SetupReport.safeParse({ ...failed, errorClass: "ENOENT: /Users/someone" }).success,
    false,
    "error text has no field to go in",
  );
  assert.equal(SETUP_TELEMETRY_ENDPOINT, TELEMETRY_ENDPOINT, "the kit and the Worker send to the same place");
  assert.equal(SETUP_SCHEMA, SETUP_SCHEMA_VERSION);
  assert.deepEqual([...KIT_STAGES], [...INSTALL_STAGES], "the kit's stages are the model's");
  assert.deepEqual([...KIT_ERROR_CLASSES], [...ERROR_CLASSES], "the kit's error classes are the model's");
});

test("the collector address names no one: a neutral project address, and setup's override takes only https or this machine", () => {
  assert.doesNotMatch(TELEMETRY_ENDPOINT, /workers\.dev/, "a workers.dev address carries its account's subdomain");
  assert.equal(setupReportTarget({}), SETUP_TELEMETRY_ENDPOINT);
  assert.equal(setupReportTarget({ AGENT_ECONOMY_TELEMETRY_URL: "http://127.0.0.1:9999/v1/report" }), "http://127.0.0.1:9999/v1/report");
  assert.equal(
    setupReportTarget({ AGENT_ECONOMY_TELEMETRY_URL: "https://collector.example.org/v1/report" }),
    "https://collector.example.org/v1/report",
  );
  assert.equal(setupReportTarget({ AGENT_ECONOMY_TELEMETRY_URL: "http://collector.example.org/v1/report" }), SETUP_TELEMETRY_ENDPOINT);
  assert.equal(setupReportTarget({ AGENT_ECONOMY_TELEMETRY_URL: "not a url" }), SETUP_TELEMETRY_ENDPOINT);
});

test("off switches: TELEMETRY=off, a localhost copy, and a non-https TELEMETRY_URL send nothing", () => {
  const origin = "https://agents.example.com";
  assert.equal(telemetryTarget({ ORIGIN: origin }), TELEMETRY_ENDPOINT);
  for (const off of ["off", "OFF", " 0 ", "false", "no", "disabled"])
    assert.equal(telemetryTarget({ ORIGIN: origin, TELEMETRY: off }), null, off);
  assert.equal(telemetryTarget({ ORIGIN: origin, TELEMETRY: "on" }), TELEMETRY_ENDPOINT);
  assert.equal(telemetryTarget({ ORIGIN: "http://localhost:8787" }), null);
  assert.equal(telemetryTarget({ ORIGIN: "http://127.0.0.1:8787" }), null);
  assert.equal(
    telemetryTarget({ ORIGIN: origin, TELEMETRY_URL: "https://collector.example.org/v1/report" }),
    "https://collector.example.org/v1/report",
  );
  assert.equal(telemetryTarget({ ORIGIN: origin, TELEMETRY_URL: "http://collector.example.org/v1/report" }), null);
  assert.equal(isLocalOrigin("not a url"), true);
});

test("the machine's switches agree between the kit and the Worker's model", () => {
  const cases: Record<string, string | undefined>[] = [
    {},
    { AGENT_ECONOMY_TELEMETRY: "off" },
    { AGENT_ECONOMY_TELEMETRY: "on" },
    { DO_NOT_TRACK: "1" },
    { DO_NOT_TRACK: "0" },
    { CI: "true" },
    { CI: "" },
  ];
  for (const env of cases) assert.equal(kitMachineOff(env), machineTelemetryOff(env), JSON.stringify(env));
  assert.deepEqual(
    cases.map((env) => machineTelemetryOff(env)),
    [false, true, false, true, false, true, false],
  );
});

test("a deploy's choice: the setting wins, DO_NOT_TRACK turns it off, otherwise the last deploy's choice stands", () => {
  const off = { vars: { TELEMETRY: "off" } };
  assert.equal(telemetryChoice({}, undefined), "on");
  assert.equal(telemetryChoice({}, off), "off");
  assert.equal(telemetryChoice({ AGENT_ECONOMY_TELEMETRY: "on" }, off), "on");
  assert.equal(telemetryChoice({ AGENT_ECONOMY_TELEMETRY: "0" }, undefined), "off");
  assert.equal(telemetryChoice({ DO_NOT_TRACK: "1" }, undefined), "off");
  assert.equal(telemetryChoice({ CI: "1" }, off), "off");
  assert.equal(telemetryOffIn({ vars: { TELEMETRY: "Off" } }), true);
  assert.equal(telemetryOffIn({ vars: {} }), false);
});

test("sessions per harness count each session once, and only injected ones that started in the week", () => {
  const starts = [
    { harness: "claude-code", sessionId: "a" },
    { harness: "claude-code", sessionId: "a" },
    { harness: "claude-code", sessionId: "b" },
    { harness: "codex", sessionId: "c" },
  ];
  const rows = sessionsPerHarness(starts, ["a", "c", "not-started-this-week", ""]);
  assert.deepEqual(
    [...rows].sort((x, y) => x.harness.localeCompare(y.harness)),
    [
      { harness: "claude-code", sessions: 2, injectedSessions: 1 },
      { harness: "codex", sessions: 1, injectedSessions: 1 },
    ],
  );
  assert.deepEqual(sessionsPerHarness([], ["a"]), []);
});
