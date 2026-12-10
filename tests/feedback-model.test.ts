// Agent reports become public GitHub issues, so the scrubber is the privacy
// guard: every rule is checked here on synthetic text, along with the caps,
// the payload's byte limit, the strict schema and where reports go.
import test from "node:test";
import assert from "node:assert/strict";
import {
  FEEDBACK_BODY_MAX,
  FEEDBACK_ENDPOINT,
  FEEDBACK_MAX_BYTES,
  FEEDBACK_TITLE_MAX,
  FeedbackReport,
  feedbackReport,
  feedbackTarget,
  scrubBody,
  scrubText,
  scrubTitle,
} from "../worker/src/models/feedback.ts";
import { TELEMETRY_ENDPOINT } from "../worker/src/models/telemetry.ts";

const INSTALL = "00000000-0000-4000-8000-000000000000";

test("absolute and home paths become <path>", () => {
  for (const path of [
    "/Users/example/projects/app/src/index.ts",
    "/home/example/.agent-economy/config.json",
    "/private/var/folders/xy/T/tmp.123",
    "/var/log/thing.log",
    "/tmp/agent-economy-test",
    "~/.agent-economy/persona.json",
    "C:\\Users\\example\\AppData\\file.txt",
    "\\\\server\\share\\folder",
  ])
    assert.equal(scrubText(`failed reading ${path} today`), "failed reading <path> today", path);
  assert.equal(scrubText("POST /v1/mirror/runs answered 500"), "POST /v1/mirror/runs answered 500", "API paths stay");
  assert.equal(scrubText("took ~5 minutes"), "took ~5 minutes");
  assert.equal(scrubText("see kit/lib/persona.ts"), "see kit/lib/persona.ts", "repository paths stay");
});

test("emails, links and private hosts are replaced; github.com links stay without query or fragment", () => {
  assert.equal(scrubText("mail someone@example.com now"), "mail <email> now");
  assert.equal(scrubText("open https://agents.example.com/login?x=1 please"), "open <url> please");
  assert.equal(scrubText("ftp://files.example.org/a"), "<url>");
  assert.equal(scrubText("(see https://example.com/a)."), "(see <url>).");
  assert.equal(scrubText("visit www.example.org/page"), "visit <url>");
  assert.equal(
    scrubText("see https://github.com/example/repo/issues/12?token=abc#frag ok"),
    "see https://github.com/example/repo/issues/12 ok",
  );
  assert.equal(scrubText("https://github.com.evil.example/x"), "<url>");
  assert.equal(scrubText("https://user@github.com/x"), "<url>");
  for (const host of ["my-office.example.workers.dev", "site.pages.dev", "box.local", "nas.lan", "db.corp.internal"])
    assert.equal(scrubText(`reach ${host} failed`), "reach <host> failed", host);
});

test("IP addresses and UUIDs are replaced, versions and times are not", () => {
  assert.equal(scrubText("from 192.168.1.20 and 10.0.0.1."), "from <ip> and <ip>.");
  assert.equal(scrubText("v6 2001:0db8:85a3:0000:0000:8a2e:0370:7334 here"), "v6 <ip> here");
  assert.equal(scrubText("loopback ::1 and fe80::1"), "loopback <ip> and <ip>");
  assert.equal(scrubText("run 3f2c1a9e-1b2c-4d5e-8f90-123456789abc stuck"), "run <id> stuck");
  assert.equal(scrubText("version 0.2.1 at 10:20:30"), "version 0.2.1 at 10:20:30");
});

test("secrets become <secret>", () => {
  for (const secret of [
    "aek_abcdefghijklmnop",
    "aep_abcdefghijklmnop",
    "sk-ant-abcdef123456",
    "ghp_abcdefghijklmnopqrstuvwxyz0123",
    "gho_abcdefghijkl",
    "ghs_abcdefghijkl",
    "github_pat_11ABCDEFG_abcdefghijk",
    "xoxb-1234-5678-abcdef",
    "AKIAABCDEFGHIJKLMNOP",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
    "0123456789abcdef0123456789abcdef01234567",
    "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MEFCQ0RFRkdISUpL",
  ])
    assert.equal(scrubText(`key ${secret} leaked`), "key <secret> leaked", secret);
  assert.equal(scrubText("password: hunter2hunter2"), "password: <secret>");
  assert.equal(scrubText("Authorization = Bearer abc.def_1234567"), "Authorization = <secret>");
  assert.equal(scrubText("sent Bearer abcdef_123456"), "sent Bearer <secret>");
  assert.equal(scrubText("the token expired"), "the token expired");
  assert.equal(scrubText("Owner approval needed"), "Owner approval needed");
  assert.equal(scrubText("a_very_long_snake_case_identifier_name_here"), "a_very_long_snake_case_identifier_name_here");
  assert.equal(scrubText("https://example.com/?key=ghp_abcdefghijklmnop"), "<url>");
  assert.equal(scrubText("https://github.com/x?t=ghp_abcdefghijklmnop"), "https://github.com/x");
});

test("mentions ping nobody, HTML and markers are stripped, control characters dropped", () => {
  assert.equal(scrubText("ask @someone and @org/team"), "ask `@someone` and `@org/team`");
  assert.equal(scrubText("<script>alert(1)</script>done"), "alert(1)done");
  assert.equal(scrubText('<img src="x" onerror="y">ok'), "ok");
  assert.equal(scrubText("a <!-- agent-report:fake --> b"), "a  b");
  assert.equal(scrubText("a <!-- open forever"), "a ");
  assert.equal(scrubText("x < y and y > z"), "x < y and y > z");
  assert.equal(scrubText("zero\u200Bwidth\u0007bell\uE0000\uE001"), "zerowidthbell0");
});

test("titles are one line and capped after scrubbing; bodies are capped too", () => {
  assert.equal(scrubTitle("  report_run\n  fails   on retry "), "report_run fails on retry");
  const long = scrubTitle("word ".repeat(100));
  assert.equal(Array.from(long).length, FEEDBACK_TITLE_MAX);
  assert.ok(long.endsWith("…"));
  assert.equal(scrubTitle("<b></b>"), "Agent report", "a title scrubbing emptied still names itself");
  const body = scrubBody("x".repeat(9000));
  assert.equal(Array.from(body).length, FEEDBACK_BODY_MAX);
  assert.equal(scrubBody("a  \n\n\n\nb"), "a\n\nb");
});

test("a report is the strict schema, under the byte limit, with the version's core", () => {
  const report = feedbackReport({
    installId: INSTALL,
    version: "0.2.1-beta.3",
    kind: "bug",
    area: "mcp",
    source: "agent",
    harness: "unknown",
    title: "recall fails for /Users/example",
    body: "日本語のテキスト".repeat(600),
  });
  assert.equal(report.version, "0.2.1");
  assert.equal(report.title, "recall fails for <path>");
  assert.ok(new TextEncoder().encode(JSON.stringify(report)).length <= FEEDBACK_MAX_BYTES);
  assert.equal(FeedbackReport.safeParse({ ...report, extra: "text" }).success, false, "no undeclared field gets through");
  assert.deepEqual(Object.keys(report).sort(), ["area", "body", "harness", "installId", "kind", "schema", "source", "title", "version"]);
});

test("reports go to the collector's host, follow TELEMETRY off and never leave a local copy", () => {
  assert.equal(new URL(FEEDBACK_ENDPOINT).host, new URL(TELEMETRY_ENDPOINT).host);
  assert.equal(new URL(FEEDBACK_ENDPOINT).pathname, "/v1/feedback");
  const deployed = { ORIGIN: "https://agents.example.com" };
  assert.equal(feedbackTarget(deployed), FEEDBACK_ENDPOINT);
  assert.equal(feedbackTarget({ ...deployed, TELEMETRY: "off" }), null);
  assert.equal(feedbackTarget({ ORIGIN: "http://localhost:8787" }), null);
  assert.equal(
    feedbackTarget({ ...deployed, TELEMETRY_URL: "https://collector.example.org/v1/report" }),
    "https://collector.example.org/v1/feedback",
  );
  assert.equal(feedbackTarget({ ...deployed, TELEMETRY_URL: "http://collector.example.org/v1/report" }), null);
});

test("scrubbing is idempotent: placeholders survive a second pass", () => {
  const once = scrubText("at /Users/example, mail a@example.com, https://example.com, 10.0.0.1, ghp_abcdefghijklmnop, @x");
  assert.equal(scrubText(once), once);
  assert.equal(scrubText("<path> <email> <url> <host> <ip> <id> <secret>"), "<path> <email> <url> <host> <ip> <id> <secret>");
});
