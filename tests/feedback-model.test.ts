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
  originHosts,
  PROJECT_REPOSITORY,
  scrubBody,
  scrubText,
  scrubTitle,
} from "../worker/src/models/feedback.ts";
import { readFileSync } from "node:fs";
import { TELEMETRY_ENDPOINT } from "../worker/src/models/telemetry.ts";

const INSTALL = "00000000-0000-4000-8000-000000000000";

test("absolute and home paths become <path>", () => {
  // An absolute path takes the rest of its line (see the next test), so these end their line or a quote here.
  for (const path of [
    "/Users/example/projects/app/src/index.ts",
    "/home/example/.agent-economy/config.json",
    "C:\\Users\\example\\AppData\\file.txt",
    "~/.agent-economy/persona.json",
    "$HOME/.agent-economy/config.json",
    "${HOME}/.codex/auth.json",
    "%USERPROFILE%\\.agent-economy\\config.json",
    "%APPDATA%\\Code\\settings.json",
    "/private/var/folders/xy/T/tmp.123",
    "/var/log/thing.log",
    "/tmp/agent-economy-test",
    "\\\\server\\share\\folder",
    "/Volumes/Work/Acme Corp docs/merger-plan.md",
    "D:\\Work\\Acme Corp\\x",
    "/media/usb/backup.tar",
    "/run/user/1000/bus",
    "/mnt/data/projects",
    "/opt/homebrew/bin/node",
  ]) {
    assert.equal(scrubText(`failed reading ${path}`), "failed reading <path>", path);
    assert.equal(scrubText(`failed reading "${path}" today`), 'failed reading "<path>" today', path);
  }
  assert.equal(scrubText("failed reading /tmp today"), "failed reading <path> today");
  assert.equal(scrubText("POST /v1/mirror/runs answered 500"), "POST /v1/mirror/runs answered 500", "API paths stay");
  assert.equal(scrubText("took ~5 minutes"), "took ~5 minutes");
  assert.equal(scrubText("see kit/lib/persona.ts"), "see kit/lib/persona.ts", "repository paths stay");
});

test("Users/<name> and home/<name> without the slash", () => {
  for (const path of ["Users/example/projects/app", "home/example/.config"])
    assert.equal(scrubText(`failed reading '${path}' today`), "failed reading '<path>' today", path);
});

test("emails, links and hosts are replaced; only links into this project's repository stay", () => {
  const own = `https://github.com/${PROJECT_REPOSITORY}`;
  assert.equal(scrubText("mail someone@example.com now"), "mail <email> now");
  assert.equal(scrubText("open https://agents.example.com/login?x=1 please"), "open <url> please");
  assert.equal(scrubText("ftp://files.example.org/a"), "<url>");
  assert.equal(scrubText("(see https://example.com/a)."), "(see <url>).");
  assert.equal(scrubText("visit www.example.org/page"), "visit <url>");
  assert.equal(scrubText(`see ${own}/issues/12?token=abc#frag ok`), `see ${own}/issues/12 ok`);
  assert.equal(scrubText("see https://github.com/acme-corp/secret-project/pull/12 ok"), "see <url> ok");
  assert.equal(scrubText("https://github.com/acme-corp/secret-project"), "<url>");
  assert.equal(scrubText("https://github.com/acme-corp"), "<url>");
  assert.equal(scrubText("https://github.com.evil.example/x"), "<url>");
  assert.equal(scrubText("https://user@github.com/x"), "<url>");
  assert.equal(
    scrubText("see https://github.com/acme-corp/secret-project/pull/12", { repository: "acme-corp/secret-project" }),
    "see https://github.com/acme-corp/secret-project/pull/12",
    "the Action keeps links into the repository it files on",
  );
  for (const host of ["my-office.example.workers.dev", "site.pages.dev", "box.local", "nas.lan", "db.corp.internal"])
    assert.equal(scrubText(`reach ${host} failed`), "reach <host> failed", host);
});

test("bare hostnames and user@machine are replaced; file names, code and allowed hosts are not", () => {
  assert.equal(scrubText("getaddrinfo ENOTFOUND mirror.acme-family.com"), "getaddrinfo ENOTFOUND <host>");
  assert.equal(scrubText("POST mirror.acme-family.com/v1/mirror/runs returned 500"), "POST <host>/v1/mirror/runs returned 500");
  assert.equal(scrubText("dns for acme.co.uk and shop.example.io failed"), "dns for <host> and <host> failed");
  assert.equal(scrubText("alex@Alexs-MacBook-Pro ~ % npm run setup"), "<host> ~ % npm run setup");
  assert.equal(scrubText("ssh admin@buildbox failed"), "ssh <host> failed");
  assert.equal(scrubText("see raw.githubusercontent.com and github.com"), "see <url> and github.com");
  for (const kept of ["kit/lib/persona.ts", "README.md and package.json", "feedback-model.test.ts", "version 0.2.1"])
    assert.equal(scrubText(kept), kept, kept);
  // Dotted names that aren't this repository's files go to the default-deny stage: readability gives way.
  assert.equal(scrubText("op.define and mirror.reportFeedback"), "<redacted> and <redacted>");
  // A file name this repository doesn't have is a path to hide, even one that is only an app's name.
  assert.equal(scrubText("Life Journey.app and acme-merger-plan.md"), "Life <path> and <path>");
});

test("this copy's own hostname and its parent domain are scrubbed whatever their suffix", () => {
  const hosts = originHosts("https://mirror.acme-family.example");
  assert.deepEqual(hosts, ["mirror.acme-family.example", "acme-family.example"]);
  assert.equal(
    scrubText("mirror.acme-family.example and acme-family.example answered", { privateHosts: hosts }),
    "<host> and <host> answered",
  );
  assert.deepEqual(originHosts("https://agents.example.workers.dev"), ["agents.example.workers.dev", "example.workers.dev"]);
  assert.deepEqual(originHosts("https://example.com"), ["example.com"]);
  assert.deepEqual(originHosts("http://localhost:8787"), []);
  assert.deepEqual(originHosts("not a url"), []);
});

test("other repositories' references are neutralised; this project's stay", () => {
  assert.equal(scrubText("like acme-corp/secret-project#12 did"), "like <repo>#12 did");
  assert.equal(scrubText("fixed in acme-corp/secret-project@abcdef1"), "fixed in <repo>");
  assert.equal(scrubText(`see ${PROJECT_REPOSITORY}#12`), `see ${PROJECT_REPOSITORY}#12`);
});

test("PROJECT_REPOSITORY is the repository package.json names", () => {
  const pkg: unknown = JSON.parse(readFileSync("package.json", "utf8"));
  const url = typeof pkg === "object" && pkg !== null && "repository" in pkg ? JSON.stringify(pkg.repository) : "";
  assert.ok(url.includes(`github.com/${PROJECT_REPOSITORY}.git`), url);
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
  assert.equal(scrubText("a_snake_case_identifier"), "a_snake_case_identifier");
  assert.equal(scrubText("https://example.com/?key=ghp_abcdefghijklmnop"), "<url>");
  const own = `https://github.com/${PROJECT_REPOSITORY}`;
  assert.equal(scrubText(`${own}?t=ghp_abcdefghijklmnop`), own);
});

test("secrets under compound or JSON keys, and long single-case runs, become <secret>", () => {
  assert.equal(scrubText("access_token=ya29abcdefghij"), "access_token=<secret>");
  assert.equal(scrubText("refresh_token: 1//abcdefghijkl"), "refresh_token: <secret>");
  assert.equal(scrubText("client_secret=abcdef123456"), "client_secret=<secret>");
  assert.equal(scrubText('{"apiKey":"abcdef123456"}'), '{"apiKey":<secret>}');
  assert.equal(scrubText("{'private_key': 'abcdefghijkl'}"), "{'private_key': <secret>}");
  assert.equal(scrubText("X-Api-Key = abcdef123456"), "X-Api-Key = <secret>");
  assert.equal(scrubText("key abcdefghijklmnopqrstuvwxyz234567abcdefgh leaked"), "key <secret> leaked");
  assert.equal(scrubText("key abcdefghijklmnopqrstuvwxyz0123456789 leaked"), "key <secret> leaked");
  assert.equal(scrubText("key ABCDEFGHIJKLMNOPQRSTUVWXYZ234567 leaked"), "key <secret> leaked");
});

test("mentions ping nobody, HTML and markers are stripped, control characters dropped", () => {
  assert.equal(scrubText("ask @someone and @org/team"), "ask <redacted> and <redacted>");
  assert.equal(scrubText("<script>alert(1)</script> done"), "alert(1) done");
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
  const body = scrubBody("word ".repeat(2000));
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
  assert.equal(
    scrubText("<path> <email> <url> <host> <ip> <id> <secret> <repo>#1"),
    "<path> <email> <url> <host> <ip> <id> <secret> <repo>#1",
  );
  for (const input of [
    "alex@Box at mirror.acme-family.com, acme/x#3, access_token=abcdefghij, $HOME/x",
    "<!<!-- x -->-- agent-report-meta -->",
    "<scr<b>ipt>alert(1)</script>",
    "<<!-- a -->!-- b --><!-- c -->",
    "git@github.com:janedoe/agent-economy.git and password=abc12",
  ]) {
    const scrubbed = scrubText(input);
    assert.equal(scrubText(scrubbed), scrubbed, input);
  }
});

test("comments and tags are stripped until none is left, so nested ones can't rebuild a marker or a tag", () => {
  assert.equal(scrubText("<!<!-- x -->-- agent-report-meta -->"), "");
  assert.equal(scrubText("a <!<!-- x -->-- /agent-report-meta --> b"), "a  b");
  assert.equal(scrubText("<scr<b>ipt>alert(1)</script>"), "alert(1)");
  assert.equal(scrubText("<im<i>g src=x onerror=y>ok"), "ok");
});

test("GitHub without a scheme, over SSH and on githubusercontent is kept only for this project", () => {
  for (const [input, expected] of [
    ["see github.com/janedoe/private-repo/issues/3", "see <url>"],
    ["git@github.com:janedoe/agent-economy.git failed", "<url> failed"],
    ["From github.com:janedoe/agent-economy", "From <url>"],
    ["To github.com:janedoe/private-fork.git", "To <url>"],
    ["raw.githubusercontent.com/jane/secret-repo/main/x", "<url>"],
    ["jane.githubusercontent.com", "<url>"],
    ["gist.github.com/jane/abc", "<url>"],
    ["see github.com for more", "see github.com for more"],
  ])
    assert.equal(scrubText(input), expected, input);
  assert.equal(scrubText(`github.com/${PROJECT_REPOSITORY}/issues/3`), `github.com/${PROJECT_REPOSITORY}/issues/3`);
  assert.equal(scrubText(`git@github.com:${PROJECT_REPOSITORY}.git`), `git@github.com:${PROJECT_REPOSITORY}.git`);
  assert.equal(scrubText(`From github.com:${PROJECT_REPOSITORY}`), `From github.com:${PROJECT_REPOSITORY}`);
});

test("secrets under keys are caught whole: quoted with spaces, short, or with punctuation", () => {
  assert.equal(scrubText('{"password": "my secret phrase"}'), '{"password": <secret>}');
  assert.equal(scrubText('PASSWORD = "correct horse battery"'), "PASSWORD = <secret>");
  assert.equal(scrubText("password=abc12 next"), "password=<secret> next");
  assert.equal(scrubText("password=hunt;er22 next"), "password=<secret> next");
  assert.equal(scrubText("pwd: abc"), "pwd: <secret>");
  assert.equal(scrubText("pw=x1"), "pw=<secret>");
  assert.equal(scrubText("auth: abc123"), "auth: <secret>");
  assert.equal(scrubText("session=abc"), "session=<secret>");
  assert.equal(scrubText("sessionid: abc"), "sessionid: <secret>");
  assert.equal(scrubText("author: Jane"), "author: Jane", "a key that only starts like a short one is left alone");
});

test("names under the copy's own host or its parent domain become one <host>, labels in front included", () => {
  const corp = originHosts("https://mirror.acme-corp.example.com");
  assert.equal(scrubText("api.acme-corp.example.com failed", { privateHosts: corp }), "<host> failed");
  assert.equal(scrubText("a.b.mirror.acme-corp.example.com", { privateHosts: corp }), "<host>");
  const plain = originHosts("https://mirror.example.com");
  assert.equal(scrubText("staging.mirror.example.com failed", { privateHosts: plain }), "<host> failed");
  assert.equal(scrubText("foo.example.com failed", { privateHosts: plain }), "<host> failed");
  assert.equal(scrubText("Mirror.Example.COM", { privateHosts: plain }), "<host>");
});

test("quoted secret values with escaped quotes are taken whole, and => separators count", () => {
  assert.equal(scrubText('{"password": "ab\\"cdefSECRETTAIL"}'), '{"password": <secret>}');
  assert.equal(scrubText('token="abc\\"REST" next'), "token=<secret> next");
  assert.equal(scrubText("secret='it\\'s TAIL' next"), "secret=<secret> next");
  assert.equal(scrubText("password => 'x' next"), "password => <secret> next");
  assert.equal(scrubText(':password => "hunter2"'), ":password => <secret>");
});

test("kept links into this repository can't name another account or repository", () => {
  const own = `https://github.com/${PROJECT_REPOSITORY}`;
  for (const input of [
    `${own}/../../alice/x`,
    `${own}/%2e%2e/%2e%2e/alice/x`,
    `${own}/compare/main...alice:private-fork:main`,
    `${own}/blob/main/../../../alice/x`,
    `${own}/tree/main/%2e%2e/x`,
    `github.com/${PROJECT_REPOSITORY}/../../alice/x`,
    `github.com:${PROJECT_REPOSITORY}/../../alice/x`,
    `git@github.com:${PROJECT_REPOSITORY}.git/../../carol/x`,
    `${own}/issues/3/../../../../carol/secret`,
    `${own}/settings`,
  ])
    assert.equal(scrubText(`see ${input} now`), "see <url> now", input);
  for (const kept of [
    own,
    `${own}/issues/12`,
    `${own}/pull/93`,
    `${own}/pull/93/files`,
    `${own}/commit/0123456789abcdef0123456789abcdef01234567`,
    `${own}/blob/main/worker/src/models/feedback.ts`,
    `${own}/tree/v0.2.1/kit`,
    `${own}/releases/tag/v0.2.1`,
    `${own}/actions/runs/12345`,
    `github.com/${PROJECT_REPOSITORY}/issues/3`,
    `git@github.com:${PROJECT_REPOSITORY}.git`,
  ])
    assert.equal(scrubText(`see ${kept}.`), `see ${kept}.`, kept);
});

test("a quoted secret with an escaped quote and no closing quote is still caught, to the end of its line", () => {
  assert.equal(scrubText('password="ab\\"cdefTAIL'), "password=<secret>");
  assert.equal(scrubText("token='ab\\'cdefTAIL\nnext line"), "token=<secret>\nnext line");
  assert.equal(scrubText('secret="trailing backslash\\'), "secret=<secret>");
});

test("a home folder takes the rest of its path, spaces included, up to a quote, <, >, a backtick or the line's end", () => {
  for (const path of [
    "C:\\Users\\Jane Doe\\My Documents\\Acme Merger Plan\\notes.txt",
    "/Users/Jane Doe/My Projects/Acme Merger/notes.txt",
    "C:\\\\Users\\\\Jane Doe\\\\AppData\\\\Roaming\\\\x",
    "c:\\users\\Jane Doe",
    "C:\\Users\\Jane O'Brien\\x",
    "C:\\Users\\Jos\u00e9 Garc\u00eda",
    "/Users/jane doe",
    "/home/jane van doe/.config/x",
    "D:\\Documents and Settings\\Jane Q Doe\\x",
    "C:/Users/Jane Doe/x",
    "\\Users\\Jane Doe\\x",
    "\\\\box\\Users\\Jane Doe\\x",
  ]) {
    assert.equal(scrubText(`read ${path}`), "read <path>", path);
    assert.equal(scrubText(`read "${path}" failed`), 'read "<path>" failed', path);
    assert.equal(scrubText(`read ${path}\nnext line`), "read <path>\nnext line", path);
  }
  assert.equal(scrubText("cd ../Users/Jane Doe/x"), "cd <path>");
  assert.equal(scrubText("cd home/Jane Doe/x"), "cd <path>");
  // `users` after any separator counts, so an API route that names it goes too.
  assert.equal(scrubText("GET /v1/users/me failed"), "GET <path>");
});

test("uppercase hostnames and home folders with spaces in their names are caught", () => {
  assert.equal(scrubText("ENOTFOUND MIRROR.ACME-FAMILY.COM"), "ENOTFOUND <host>");
  assert.equal(scrubText("dns for Mirror.Acme.Com failed"), "dns for <host> failed");
});

// Every bypass found in review so far, in one table: whatever else the scrubber does to each input, none of the
// private words listed may survive (case ignored), and scrubbing the result again changes nothing.
const CORP = "https://mirror.acme-corp.example.com";
const OWN = `https://github.com/${PROJECT_REPOSITORY}`;
const ADVERSARIAL: readonly { input: string; secret: readonly string[]; origin?: string }[] = [
  // Hosts, bare and the copy's own.
  { input: "getaddrinfo ENOTFOUND mirror.acme-family.com", secret: ["acme-family"] },
  { input: "POST mirror.acme-family.com/v1/mirror/runs returned 500", secret: ["acme-family"] },
  { input: "ENOTFOUND MIRROR.ACME-FAMILY.COM", secret: ["acme-family"] },
  { input: "dns for acme.co.uk and shop.example.io failed", secret: ["acme.co", "shop.example"] },
  { input: "api.acme-corp.example.com failed", secret: ["acme-corp"], origin: CORP },
  { input: "a.b.mirror.acme-corp.example.com", secret: ["acme-corp", "mirror."], origin: CORP },
  { input: "Domain=.acme-corp.example.com; Path=/", secret: ["acme-corp"], origin: CORP },
  { input: ".mirror.acme-corp.example.com", secret: ["acme-corp", "mirror"], origin: CORP },
  { input: "*.acme-corp.example.com", secret: ["acme-corp"], origin: CORP },
  { input: "see...acme-corp.example.com", secret: ["acme-corp"], origin: CORP },
  { input: "staging%2Eacme-corp.example.com", secret: ["acme-corp", "staging"], origin: CORP },
  { input: "acme-corp%2eexample%2ecom", secret: ["acme-corp"], origin: CORP },
  { input: "api[.]acme-corp[.]example[.]com", secret: ["acme-corp"], origin: CORP },
  { input: "acme-corp\u3002example\u3002com", secret: ["acme-corp"], origin: CORP },
  { input: "alex@Alexs-MacBook-Pro ~ %", secret: ["alex"] },
  // Links and references to other accounts and repositories.
  { input: "see https://github.com/acme-corp/secret-project/pull/12", secret: ["acme-corp", "secret-project"] },
  { input: "github.com/acme-corp/secret-project", secret: ["acme-corp", "secret-project"] },
  { input: "git@github.com:acme-corp/secret-project.git", secret: ["acme-corp", "secret-project"] },
  { input: "From github.com:acme-corp/secret-project", secret: ["acme-corp", "secret-project"] },
  { input: "raw.githubusercontent.com/acme-corp/secret-project/main/x", secret: ["acme-corp", "secret-project"] },
  { input: "like acme-corp/secret-project#12 did", secret: ["acme-corp", "secret-project"] },
  { input: "fixed in acme-corp/secret-project@abcdef1", secret: ["acme-corp", "secret-project"] },
  { input: `${OWN}/../../alice/x`, secret: ["alice"] },
  { input: `${OWN}/%2e%2e/%2e%2e/alice/x`, secret: ["alice"] },
  { input: `${OWN}/compare/main...alice:private-fork:main`, secret: ["alice", "private-fork"] },
  { input: `git@github.com:${PROJECT_REPOSITORY}.git/../../carol/x`, secret: ["carol"] },
  { input: `${OWN}/blob/main/api.acme-corp.example.com`, secret: ["acme-corp"], origin: CORP },
  { input: `${OWN}/blob/main/docs/shop.example.io`, secret: ["shop.example"] },
  { input: `${OWN}/tree/main/Users/janedoe/x`, secret: ["janedoe"] },
  { input: `github.com/${PROJECT_REPOSITORY}/tree/main/home/janedoe`, secret: ["janedoe"] },
  // Secrets under a key.
  { input: "client_secret=hunter2abc", secret: ["hunter2abc"] },
  { input: '{"apiKey":"hunter2abc"}', secret: ["hunter2abc"] },
  { input: 'PASSWORD = "correct horse battery"', secret: ["horse", "battery"] },
  { input: "password=hunt;er22 next", secret: ["hunt", "er22"] },
  { input: "pwd: abc9", secret: ["abc9"] },
  { input: "session_id: abc9", secret: ["abc9"] },
  { input: 'token="abc\\"REST" next', secret: ["abc", "rest"] },
  { input: "secret='it\\'s TAIL' next", secret: ["tail"] },
  { input: ':password => "hunter2"', secret: ["hunter2"] },
  { input: 'token="x\\"y z', secret: ["x\\", "y z"] },
  { input: 'password: "hun\\"ter2 is mine', secret: ["hun", "ter2", "mine"] },
  { input: "pw='a\\'b c", secret: ["b c"] },
  { input: 'token = "abc\\', secret: ["abc"] },
  { input: "secret=`abc def`", secret: ["abc", "def"] },
  { input: '{"error":"{\\"token\\":\\"hunter2\\"}"}', secret: ["hunter2"] },
  { input: '{\\"password\\":\\"hunter2 two\\"}', secret: ["hunter2", "two"] },
  { input: 'password=\\"abc def ghi\\"', secret: ["abc", "def", "ghi"] },
  { input: '"token" :\n  hunter2', secret: ["hunter2"] },
  { input: "password: \u201Chunter2 two\u201D ok", secret: ["hunter2", "two"] },
  { input: "secret = \u2018a b\u2019 ok", secret: ["a b"] },
  // Home folders.
  { input: "read /Users/Jane Doe/projects/app/x.ts failed", secret: ["jane", "doe"] },
  { input: "read C:\\Users\\Jane Doe\\AppData\\x.json failed", secret: ["jane", "doe"] },
  { input: "C:\\Users\\Jane Doe\\My Documents\\Acme Merger Plan\\notes.txt", secret: ["jane", "doe", "merger"] },
  { input: "/Users/Jane Doe/My Projects/Acme Merger/notes.txt", secret: ["jane", "doe", "merger"] },
  { input: '"C:\\\\Users\\\\Jane Doe\\\\AppData\\\\Roaming\\\\x"', secret: ["jane", "doe", "roaming"] },
  { input: "c:\\users\\Jane Doe", secret: ["jane", "doe"] },
  { input: "C:\\Users\\Jane O'Brien\\x", secret: ["jane", "brien"] },
  { input: "C:\\Users\\Jos\u00e9 Garc\u00eda", secret: ["jos", "garc"] },
  { input: "/Users/jane doe", secret: ["jane", "doe"] },
  { input: "cd /home/jane van doe", secret: ["jane", "van", "doe"] },
  { input: "D:\\Documents and Settings\\Jane Q Doe\\x", secret: ["jane", "doe"] },
  { input: "cd ../Users/Jane Doe/x", secret: ["jane", "doe"] },
  { input: "\\\\box\\Users\\Jane Doe\\x", secret: ["box", "jane", "doe"] },
  { input: "C:/Users/Jane Doe/x", secret: ["jane", "doe"] },
  // Round 5: kept links into the tree, WSL, Cygwin and home variables, escaped dots, any Authorization scheme.
  { input: `${OWN}/blob/main/printer.local`, secret: ["printer"] },
  { input: `${OWN}/tree/main/docs/nas.lan/x.ts`, secret: ["nas"] },
  { input: `${OWN}/blob/main/db.internal`, secret: ["internal"] },
  { input: `${OWN}/blob/main/10.0.0.5`, secret: ["10.0.0.5"] },
  { input: `${OWN}/blob/main/shop.example.io.md`, secret: ["shop", "example.io"] },
  { input: "cd /mnt/c/Users/Jane Doe/Projects/acme payroll", secret: ["jane", "doe", "projects", "payroll"] },
  { input: "\\\\wsl$\\Ubuntu\\home\\jane doe\\proj", secret: ["jane", "doe", "proj"] },
  { input: "\\\\wsl.localhost\\Ubuntu\\home\\Jane Doe\\proj", secret: ["jane", "doe", "proj", "localhost"] },
  { input: "~/My Projects/secret plan", secret: ["projects", "plan"] },
  { input: "$HOME/My Stuff/x", secret: ["stuff"] },
  { input: "%USERPROFILE%\\My Docs\\x", secret: ["docs"] },
  { input: "/c/Users/Jane Doe/x", secret: ["jane", "doe"] },
  { input: "/cygdrive/c/Users/Jane Doe/x", secret: ["jane", "doe"] },
  { input: 'routes: ["mirror\\.acmeowner\\.example\\.com"]', secret: ["acmeowner"] },
  { input: "deployed to alex\\.workers\\.dev", secret: ["alex"] },
  { input: "Authorization: Token 9f8e7d6c5b4a", secret: ["9f8e"] },
  { input: "authorization: token abc9 def", secret: ["abc9", "def"] },
  { input: "Authorization: Bot xyzBOT9", secret: ["xyzbot9"] },
  {
    input: 'Authorization: Digest username="jane", response="6629fae49393a05397450978507c4ef1"',
    secret: ["jane", "6629fae4"],
  },
  { input: 'token = """s3cr3t value"""', secret: ["s3cr3t", "value"] },
  { input: "Cookie: a=b; sid=s3ss10n", secret: ["s3ss10n", "a=b"] },
  { input: "secret=«top s3cret»", secret: ["top", "s3cret"] },
  { input: "api_key=(abc def)", secret: ["abc", "def"] },
  { input: '"token":"abc"', secret: ["abc"] },
  { input: "mirror.acme\u00ADcorp.example.com", secret: ["acme"], origin: CORP },
  { input: "dns for printer\u00AD.local failed", secret: ["printer"] },
  { input: "call +1 (555) 123-4567 or 4111 1111 1111 1111.", secret: ["555", "123", "4567", "4111", "1111"] },
  // Round 6: refs and paths in kept links, paths this repository doesn't have, TLDs that are extensions, short keys.
  { input: `${OWN}/blob/10.0.0.5/kit`, secret: ["10.0.0.5"] },
  { input: `${OWN}/tree/db.internal/kit`, secret: ["internal"] },
  { input: `${OWN}/blob/nas.lan/docs/api.md`, secret: ["nas"] },
  { input: `${OWN}/blob/192.168.1.20/kit`, secret: ["192.168"] },
  { input: `github.com/${PROJECT_REPOSITORY}/tree/printer.local`, secret: ["printer"] },
  { input: "see docs/acme-merger-plan.md", secret: ["merger"] },
  { input: "read web/clients/jane-doe-medical.json", secret: ["jane", "medical"] },
  { input: "open tests/jdoe-taxes-2025.pdf now", secret: ["jdoe", "taxes"] },
  { input: `${OWN}/blob/main/docs/acme-merger-plan.md`, secret: ["merger"] },
  { input: "/Volumes/Work/Acme Corp docs/merger-plan.md", secret: ["acme", "corp", "merger"] },
  { input: "D:\\Work\\Acme Corp\\plan.md", secret: ["acme", "corp", "plan"] },
  { input: "see janedoe.app", secret: ["janedoe"] },
  { input: "api.acme-corp.app failed", secret: ["acme"] },
  { input: "jdoe.sh and acme.md and jdoe.pl", secret: ["jdoe", "acme"] },
  { input: '{"key": "Xk9mP2qL7vRt"}', secret: ["xk9mp2ql7vrt"] },
  { input: '{"pass": "Summer2024"}', secret: ["summer"] },
  { input: "passcode: Summer2024 pin: 4821 otp: 739201", secret: ["summer", "4821", "739201"] },
  { input: "key: Summer2024", secret: ["summer"] },
  { input: "sid: abcd1234efgh", secret: ["abcd1234"] },
  { input: "deployed by alexsmith today", secret: ["alexsmith"], origin: "https://mirror.alexsmith.workers.dev" },
  { input: "token%3D s3cr3tv", secret: ["s3cr3tv"] },
  { input: "token\\x3d s3cr3tv", secret: ["s3cr3tv"] },
  { input: "token&#61; s3cr3tv", secret: ["s3cr3tv"] },
  { input: "token-> s3cr3tv", secret: ["s3cr3tv"] },
  { input: "token= = s3cr3tv", secret: ["s3cr3tv"] },
  { input: "ip-10-0-0-5.ec2.internal", secret: ["10-0-0-5"] },
  { input: "host 10-0-0-5 is down", secret: ["10-0-0-5"] },
  { input: "value qwertyuiopasdfghjklzxcv leaked", secret: ["qwertyuiopasdfghjklzxcv"] },
  { input: "[token: abcd12]", secret: ["abcd12"] },
];

test("a bracketed key keeps its bracket, and a report full of emoji stays within the schema's caps", () => {
  assert.equal(scrubText("[token: abcd12]"), "[token: <secret>]");
  // Zod 4 counts a string's length in code points, as clipTo does, so emoji at the cap don't fail the schema.
  const report = feedbackReport({
    installId: INSTALL,
    version: "0.2.2",
    kind: "bug",
    area: "other",
    source: "agent",
    harness: "unknown",
    title: "\u{1F44D}".repeat(500),
    body: "\u{1F44D}".repeat(5000),
  });
  assert.equal(Array.from(report.title).length, FEEDBACK_TITLE_MAX);
});

test("no private word from any bypass found in review survives, and scrubbing twice changes nothing", () => {
  for (const { input, secret, origin } of ADVERSARIAL) {
    const options = { privateHosts: origin ? originHosts(origin) : [] };
    const out = scrubText(input, options);
    for (const word of secret) assert.ok(!out.toLowerCase().includes(word.toLowerCase()), `${input} -> ${out} keeps ${word}`);
    assert.equal(scrubText(out, options), out, `${input} is stable`);
  }
});

// A property test on top of the table: random paths, hosts, addresses, emails, keys and spaced names, put in sentences
// in different ways, never survive. The generator is seeded, so a failure names an input that fails every time.
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("random private paths, hosts, addresses, emails, keys and spaced names never survive, in any sentence", () => {
  const random = seeded(20261209);
  const index = (n: number) => Math.floor(random() * n);
  const pick = (items: readonly string[]) => items[index(items.length)] ?? "";
  const chars = (alphabet: string, n: number) => Array.from({ length: n }, () => alphabet.charAt(index(alphabet.length))).join("");
  const letters = (n: number) => chars("abcdefghijklmnopqrstuvwxyz", n);
  // Every private fragment starts "zq", which no sentence word or placeholder holds.
  const frag = () => `zq${letters(4 + Math.floor(random() * 5))}`;
  const name = () => {
    const word = frag();
    return `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
  };
  const key = () => {
    return `zq${chars("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", 18 + index(20))}7`;
  };
  const octet = () => String(1 + Math.floor(random() * 254));
  const makers: readonly (() => { text: string; secret: string[] })[] = [
    () => {
      const [a, b, c] = [name(), name(), frag()];
      return { text: `/Users/${a} ${b}/${c} files/notes.txt`, secret: [a, b, c] };
    },
    () => {
      const [a, b, c] = [name(), name(), frag()];
      return { text: `C:\\Users\\${a} ${b}\\${c}\\x.json`, secret: [a, b, c] };
    },
    () => {
      const [a, b] = [frag(), frag()];
      return { text: `${pick(["~", "$HOME", "%USERPROFILE%"])}/${a} ${b}/x`, secret: [a, b] };
    },
    () => {
      const [a, b] = [frag(), frag()];
      return { text: `/mnt/c/Users/${a}/${b}`, secret: [a, b] };
    },
    () => {
      const a = frag();
      return { text: `${a}.${pick(["com", "io", "dev", "local", "lan", "internal", "xyz", "zz", "co.uk", "qqqq"])}`, secret: [a] };
    },
    () => {
      const [a, b] = [frag(), frag()];
      return { text: `${a}.${b}.net:8443`, secret: [a, b] };
    },
    () => {
      const ip = [octet(), octet(), octet(), octet()].join(".");
      return { text: ip, secret: [ip] };
    },
    () => {
      const [a, b] = [frag(), frag()];
      return { text: `${a}@${b}.com`, secret: [a, b] };
    },
    () => {
      const [a, b] = [frag(), name()];
      return { text: `${a}@${b}-MacBook-Pro`, secret: [a, b] };
    },
    () => {
      const secret = key();
      return { text: secret, secret: [secret] };
    },
    () => {
      const secret = key();
      return {
        text: `${pick(["token", "password", "api_key", "Authorization", "Cookie"])}${pick(["=", ": ", " = "])}${secret}`,
        secret: [secret],
      };
    },
  ];
  const sentences: readonly ((x: string) => string)[] = [
    (x) => `failed at ${x} while syncing`,
    (x) => `see (${x}).`,
    (x) => `"${x}" was refused`,
    (x) => `- ${x}`,
    (x) => `\`${x}\` in the log`,
    (x) => `error: ${x}, retrying`,
    (x) => `\`\`\`\n${x}\n\`\`\``,
  ];
  for (let i = 0; i < 400; i++) {
    const make = makers[index(makers.length)];
    const sentence = sentences[index(sentences.length)];
    if (!make || !sentence) continue;
    const { text, secret } = make();
    const input = sentence(text);
    const out = scrubText(input);
    for (const word of secret)
      assert.ok(!out.toLowerCase().includes(word.toLowerCase()), `${JSON.stringify(input)} -> ${JSON.stringify(out)} keeps ${word}`);
    assert.ok(!out.toLowerCase().includes("zq"), `${JSON.stringify(input)} -> ${JSON.stringify(out)} keeps a fragment`);
    assert.equal(scrubText(out), out, `${JSON.stringify(input)} is stable`);
  }
});
