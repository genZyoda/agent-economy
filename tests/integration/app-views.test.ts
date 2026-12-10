// The owner page's views in a chat client (MCP Apps) over the real MCP
// endpoint: show_needs_you, show_today and show_brief link to the one ui://
// view resource, which is a self-contained page that declares no outside
// origin; each result carries the owner page's sections as structured content
// and the same in words. Read-only by default; where the owner turned on
// AGENT_DECISIONS, the view's Send answer is the existing answer_run tool,
// called over the same connection, and nothing else can decide. Synthetic
// data only.
import test from "node:test";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { addDepartments, base, fetchFromWorker, startWorker, type TestWorker } from "../support/worker-harness.ts";
import { grant } from "../support/grant.ts";
import {
  APP_EXTENSION,
  APP_VIEW,
  BriefAppSchema,
  NeedsYouAppSchema,
  TodayAppSchema,
  VIEW_ANSWER_NOTE,
} from "../../worker/src/models/app-views.ts";
import { reportRun } from "../../worker/src/services/mirror.ts";

async function connect(w: TestWorker, token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
    fetch: (url, init) =>
      fetchFromWorker(w)(url, {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${token}` },
      }),
  });
  const client = new Client({ name: "app-views-test", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

const Result = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
  structuredContent: z.unknown().optional(),
});
const ToolMeta = z.object({ ui: z.object({ resourceUri: z.string(), visibility: z.array(z.string()) }), "ui/resourceUri": z.string() });
const Contents = z.object({
  contents: z.array(
    z.object({
      uri: z.string(),
      mimeType: z.string(),
      text: z.string(),
      _meta: z.object({ ui: z.object({ csp: z.record(z.string(), z.array(z.string())), prefersBorder: z.boolean() }) }),
    }),
  ),
});

async function kit(w: TestWorker) {
  const token = (await w.kitToken()).accessToken;
  const call = async (path: string, body: unknown) => {
    const response = await w.request(path, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  return { token, call };
}

async function seed(call: Awaited<ReturnType<typeof kit>>["call"]) {
  const asked = await call("/v1/mirror/runs", {
    agent: "cto",
    status: "needs_decision",
    job: "release",
    summary: "Synthetic.",
    needsDecision: "Ship the synthetic parser now? <script>alert(1)</script>",
  });
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  const brief = await call("/v1/mirror/runs", { agent: "routine", status: "done", job: "morning-brief", summary: "Brief written." });
  const briefRun = reportRun.output.parse(brief.body).run;
  const published = await call("/v1/mirror/briefs", {
    runId: briefRun.id,
    kind: "digest",
    title: "Morning brief",
    body: "A quiet synthetic morning.\n\n## Markets\n\nNothing moved.",
  });
  assert.equal(published.status, 201, JSON.stringify(published.body));
  return { run: reportRun.output.parse(asked.body).run };
}

test("the show_ tools link to one view that can reach nothing, and say the same in words", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const { token, call } = await kit(w);
  await addDepartments(w.db, "cto", "routine");
  const { run } = await seed(call);
  const client = await connect(w, token);
  t.after(() => client.close());

  await t.test("listed with the view's metadata and read-only hints, and the server names the extension", async () => {
    const tools = (await client.listTools()).tools.filter((tool) => tool.name.startsWith("show_"));
    assert.deepEqual(tools.map((tool) => tool.name).sort(), ["show_brief", "show_needs_you", "show_today"]);
    for (const tool of tools) {
      const meta = ToolMeta.parse(tool._meta);
      assert.equal(meta.ui.resourceUri, APP_VIEW.uri);
      assert.equal(meta["ui/resourceUri"], APP_VIEW.uri);
      assert.equal(tool.annotations?.readOnlyHint, true);
      assert.doesNotMatch(tool.description ?? "", /Claude|ChatGPT|Codex|Cursor|OpenCode|T3/, "goals, not harnesses");
    }
    assert.ok(client.getServerCapabilities()?.extensions?.[APP_EXTENSION]);
    const others = (await client.listTools()).tools.filter((tool) => !tool.name.startsWith("show_"));
    assert.ok(
      others.every((tool) => tool._meta === undefined || !("ui" in tool._meta)),
      "only the views draw in the view",
    );
  });

  await t.test("the view resource is one self-contained page with an empty CSP", async () => {
    const read = Contents.parse(await client.readResource({ uri: APP_VIEW.uri }));
    const [content] = read.contents;
    assert.ok(content);
    assert.equal(content.mimeType, "text/html;profile=mcp-app");
    assert.deepEqual(content._meta.ui.csp, { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] });
    assert.match(content.text, /^<!doctype html>/);
    assert.equal(content.text.match(/<script>/g)?.length, 1, "one inline script, the view's own");
    assert.doesNotMatch(
      content.text,
      /<script[^>]+src=|<link[^>]+href=|@import|url\(\s*["']?(https?:)?\/\//i,
      "nothing loaded from anywhere",
    );
    assert.equal((await w.request("/mcp/owner-view.html")).status, 404, "never served at a URL");
  });

  await t.test("show_needs_you: the run waiting on the owner, read-only, with the page link in words", async () => {
    const result = Result.parse(await client.callTool({ name: "show_needs_you", arguments: {} }));
    assert.notEqual(result.isError, true, result.content[0]?.text);
    const view = NeedsYouAppSchema.parse(result.structuredContent);
    assert.equal(view.decisions, false);
    const [row] = view.needsYou.list;
    assert.equal(row?.kind, "run");
    assert.equal(row?.id, run.id);
    assert.equal(result.content[0]?.text, view.text);
    assert.match(view.text, /The cto department asks/);
    assert.match(view.text, new RegExp(`Answer on your page: ${base}/`));
  });

  await t.test("show_today and show_brief: what finished, and the morning brief set as the page sets it", async () => {
    const today = TodayAppSchema.parse(Result.parse(await client.callTool({ name: "show_today", arguments: {} })).structuredContent);
    assert.ok(today.done.list.some((row) => row.kind === "brief" && row.line === "Morning brief"));
    assert.equal(today.history.href, "/history");
    const morning = BriefAppSchema.parse(
      Result.parse(await client.callTool({ name: "show_brief", arguments: { which: "morning" } })).structuredContent,
    );
    assert.equal(morning.brief?.slot, "morning");
    assert.equal(morning.brief?.sections[0]?.heading, "Markets");
    const byId = BriefAppSchema.parse(
      Result.parse(await client.callTool({ name: "show_brief", arguments: { id: morning.brief?.id ?? "" } })).structuredContent,
    );
    assert.equal(byId.brief?.id, morning.brief?.id);
    const evening = Result.parse(await client.callTool({ name: "show_brief", arguments: { which: "evening" } }));
    assert.equal(BriefAppSchema.parse(evening.structuredContent).brief, null);
    assert.equal(evening.content[0]?.text, "No evening brief has come in yet.");
  });

  await t.test("off by default, the view's answer has no tool to call", async () => {
    assert.ok(!(await client.listTools()).tools.some((tool) => tool.name === "answer_run" || tool.name === "decide_inbox"));
  });
});

test("where the owner turned on AGENT_DECISIONS, the view's Send answer is answer_run over the same connection", async (t) => {
  const w = await startWorker({ AGENT_DECISIONS: "on" });
  t.after(() => w.dispose());
  const { token, call } = await kit(w);
  await addDepartments(w.db, "cto", "routine");
  const { run } = await seed(call);
  const client = await connect(w, token);
  t.after(() => client.close());
  const shown = NeedsYouAppSchema.parse(Result.parse(await client.callTool({ name: "show_needs_you", arguments: {} })).structuredContent);
  assert.equal(shown.decisions, true);
  const [row] = shown.needsYou.list;
  assert.ok(row?.kind === "run");
  // What the host forwards when the owner presses Send answer: the existing tool, with the version the view showed.
  const sent = Result.parse(
    await client.callTool({
      name: "answer_run",
      arguments: { id: row.id, answer: "Ship it.", note: VIEW_ANSWER_NOTE, expectedUpdatedAt: row.updatedAt },
    }),
  );
  assert.notEqual(sent.isError, true, sent.content[0]?.text);
  const again = NeedsYouAppSchema.parse(Result.parse(await client.callTool({ name: "show_needs_you", arguments: {} })).structuredContent);
  assert.ok(!again.needsYou.list.some((r) => r.id === run.id), "answered, it no longer needs the owner");
  // As on the owner page, the answered question waits under Done until its department picks the answer up; times read
  // in the zone the caller passed, since this copy wasn't set to one.
  const today = TodayAppSchema.parse(
    Result.parse(await client.callTool({ name: "show_today", arguments: { timeZone: "Asia/Tokyo" } })).structuredContent,
  );
  const answered = today.done.list.find((r) => r.id === `run:${run.id}`);
  assert.match(answered?.line ?? "", /^You answered cto/);
  const tokyoDay = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tokyo", month: "short", day: "numeric" }).format(new Date());
  assert.ok(answered?.when.startsWith(tokyoDay), `${answered?.when} reads in Tokyo time`);
  // A second press with the version the view showed is refused: the run changed since.
  const raw = await client.callTool({
    name: "answer_run",
    arguments: { id: row.id, answer: "Ship it twice.", note: VIEW_ANSWER_NOTE, expectedUpdatedAt: row.updatedAt },
  });
  const stale = Result.parse(raw);
  assert.equal(stale.isError, true);
});

test("a read-only connector sees the views, with no answer box even where answers are on", async (t) => {
  const w = await startWorker({ AGENT_DECISIONS: "on" });
  t.after(() => w.dispose());
  const { call } = await kit(w);
  await addDepartments(w.db, "cto", "routine");
  await seed(call);
  const cookie = await w.ownerCookie();
  const client = await connect(w, await grant(w, cookie, ["mirror:read"], `${base}/mcp`));
  t.after(() => client.close());
  const view = NeedsYouAppSchema.parse(Result.parse(await client.callTool({ name: "show_needs_you", arguments: {} })).structuredContent);
  assert.equal(view.decisions, false);
  assert.equal(view.needsYou.count, 1);
});

test("show_brief finds a morning brief behind more than a page of newer briefs", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const { token, call } = await kit(w);
  await addDepartments(w.db, "cto", "routine");
  await seed(call);
  // Each note from its own run, so a page's run ids are more than one read may bind.
  for (let i = 0; i < 120; i++) {
    const notes = await call("/v1/mirror/runs", { agent: "cto", status: "done", job: "notes", summary: "Synthetic notes." });
    const notesRun = reportRun.output.parse(notes.body).run;
    const note = await call("/v1/mirror/briefs", { runId: notesRun.id, kind: "note", title: `Note ${i}`, body: "A synthetic note." });
    assert.equal(note.status, 201, JSON.stringify(note.body));
  }
  const client = await connect(w, token);
  t.after(() => client.close());
  const morning = BriefAppSchema.parse(
    Result.parse(await client.callTool({ name: "show_brief", arguments: { which: "morning" } })).structuredContent,
  );
  assert.equal(morning.brief?.slot, "morning");
  assert.equal(morning.brief?.title, "Morning brief");
});
