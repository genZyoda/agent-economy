// The page's WebMCP tools against a fake model context, on Node: what gets
// registered, what the read tools answer, and that an acting tool sends
// nothing until the owner presses Confirm on the page's confirmation (and
// nothing at all on Cancel, a second request, or a withdrawn one). The
// Worker is a fake `fetch` answering with view models built from synthetic
// records.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClient } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { frontPageView } from "../../worker/src/models/front-page.ts";
import { morePageView } from "../../worker/src/models/more-page.ts";
import { WEBMCP_NEVER, WEBMCP_TOOLS } from "../../worker/src/models/webmcp.ts";
import { empty, emptyMore, item, NOW, run } from "../../tests/support/front-page-fixtures.ts";
import { AgentConfirm } from "../src/agent-confirm.tsx";
import { answerOwner, dismissOutcome } from "../src/agent-request.ts";
import { findModelContext } from "../src/model-context.ts";
import { registerOwnerTools } from "../src/webmcp.ts";

interface Registered {
  name: string;
  description: string;
  inputSchema: unknown;
  annotations: { readOnlyHint: boolean; consequentialHint: boolean };
  execute: (input: unknown, client?: unknown) => Promise<{ text: string; [key: string]: unknown }>;
}

/** A stand-in for the browser's `document.modelContext`, as the W3C draft shapes it. */
function fakeModelContext() {
  const tools = new Map<string, Registered>();
  const host = {
    modelContext: {
      registerTool(tool: Registered, options: { signal: AbortSignal }) {
        if (tools.has(tool.name)) throw new Error("InvalidStateError: duplicate name");
        tools.set(tool.name, tool);
        options.signal.addEventListener("abort", () => tools.delete(tool.name));
        return Promise.resolve(undefined);
      },
      getTools: () => [...tools.values()].map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      executeTool: async (name: string, input: unknown, signal?: AbortSignal) => {
        const tool = tools.get(name);
        if (!tool) throw new Error(`No tool ${name}`);
        return tool.execute(input, { signal });
      },
    },
  };
  return { host, tools };
}

const asking = run("run-1", {
  agent: "cto",
  status: "needs_decision",
  needsDecision: "Ship <today>?",
  updatedAt: "2026-11-30T12:00:00.000Z",
});
const front = frontPageView({
  ...empty,
  runs: { ok: true, value: [asking] },
  memory: {
    mode: "auto",
    cut: false,
    changes: {
      ok: true,
      value: [
        {
          id: "change-1",
          at: NOW,
          memoryId: "m1",
          before: null,
          after: { namespace: "global", type: "rule", body: "Keep replies **short**.", pinned: false, deleted: false },
          via: "applied",
          source: "owner",
          agent: "",
          runId: null,
          reason: "",
          undoneAt: null,
          run: null,
        },
      ],
    },
  },
});
const read = morePageView({
  ...emptyMore,
  inbox: {
    ok: true,
    value: [
      item("rec-1", "recommendation", { text: "Cite sources." }),
      item("mem-1", "memory", { type: "rule", body: "x" }),
      item("new-1", "recommendation", { text: "Stand-in." }),
    ],
  },
});
// Every inbox kind today is about memory or a department; "new-1" stands in for a kind that isn't, to show the path.
const more = {
  ...read,
  inbox: {
    ...read.inbox,
    list: read.inbox.list.ok
      ? {
          ok: true as const,
          value: read.inbox.list.value.map((card) => (card.id === "new-1" ? { ...card, proposalKind: "example-kind" } : card)),
        }
      : read.inbox.list,
  },
};

/** A fake Worker: the two page reads, and every POST recorded. */
function fakeWorker() {
  const posts: { path: string; body: unknown }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === "POST") {
      posts.push({ path, body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }
    const body = path.startsWith("/v1/pages/more") ? more : front;
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { posts, restore: () => (globalThis.fetch = original) };
}

const setup = (t: test.TestContext) => {
  const worker = fakeWorker();
  const { host, tools } = fakeModelContext();
  const context = findModelContext([host]);
  assert.ok(context, "a host with registerTool counts as a model context");
  const controller = registerOwnerTools(context, new QueryClient());
  t.after(() => {
    controller.abort();
    worker.restore();
    answerOwner(false);
    dismissOutcome();
  });
  return { worker, host, tools, controller };
};

const confirmation = () => renderToStaticMarkup(<AgentConfirm />);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Waits until the page shows a confirmation (the tool reads the page first). */
async function asked() {
  for (let i = 0; i < 100 && !confirmation().includes("alertdialog"); i++) await tick();
  assert.match(confirmation(), /role="alertdialog"/, "the confirmation should be on the page");
}

test("feature detection: only something with a registerTool function is a model context", () => {
  assert.equal(findModelContext([{}]), null);
  assert.equal(findModelContext([{ modelContext: null }]), null);
  assert.equal(findModelContext([{ modelContext: { registerTool: "no" } }]), null);
  assert.ok(findModelContext([{}, { modelContext: { registerTool: () => undefined } }]), "navigator's, when document has none");
});

test("every tool registers with its name, a description, a JSON Schema and the right hints; aborting unregisters them", (t) => {
  const { host, tools, controller } = setup(t);
  assert.deepEqual(
    host.modelContext.getTools().map((tool) => tool.name),
    ["get_needs_you", "get_done_today", "get_brief", "get_memory_change", "undo_memory_change", "answer_run", "decide_item"],
  );
  for (const tool of tools.values()) {
    assert.doesNotMatch(tool.name, WEBMCP_NEVER, tool.name);
    const acts = WEBMCP_TOOLS.find((spec) => spec.name === tool.name)?.acts;
    assert.equal(tool.annotations.readOnlyHint, !acts, tool.name);
    assert.equal(tool.annotations.consequentialHint, acts, tool.name);
  }
  controller.abort();
  assert.equal(tools.size, 0);
});

test("the read tools answer in words and Markdown blocks, never HTML, and send nothing", async (t) => {
  const { host, worker } = setup(t);
  const needs = await host.modelContext.executeTool("get_needs_you", {});
  assert.equal(needs.text, "One thing needs you.");
  assert.match(JSON.stringify(needs.items), /"id":"run-1".*"answerWith":"answer_run"/);
  assert.match(JSON.stringify(needs), /Ship <today>\?/, "the agent's words as text, not markup");
  const done = await host.modelContext.executeTool("get_done_today", undefined);
  assert.match(done.text, /One thing was done/);
  const change = await host.modelContext.executeTool("get_memory_change", { id: "change-1" });
  assert.match(change.text, /^Saved a memory for every agent/);
  assert.match(JSON.stringify(change.shown), /"kind":"strong"/, "Markdown arrives as blocks");
  assert.match((await host.modelContext.executeTool("get_brief", { id: "nope" })).text, /There is no brief/);
  assert.match((await host.modelContext.executeTool("get_brief", { id: 4 })).text, /isn't what this tool takes/);
  assert.match((await host.modelContext.executeTool("get_needs_you", { extra: true })).text, /isn't what this tool takes/);
  assert.doesNotMatch(JSON.stringify([needs, done, change]), /<\/?(p|div|strong|em|a)\b/);
  assert.deepEqual(worker.posts, []);
});

test("answer_run shows its answer on the page and sends it only when the owner presses Confirm", async (t) => {
  const { host, worker } = setup(t);
  assert.equal(confirmation(), "", "nothing on the page before an agent asks");
  const pending = host.modelContext.executeTool("answer_run", {
    id: "run-1",
    text: "Ship it, **after** the [notes](https://example.com/n).",
  });
  await asked();
  const shown = confirmation();
  assert.match(shown, /role="alertdialog"/);
  assert.match(shown, /Send this answer to the cto department\?/);
  assert.match(shown, /It answers “Ship &lt;today&gt;\?”/);
  assert.match(shown, /<strong>after<\/strong>/);
  assert.match(shown, /\(https:\/\/example.com\/n\)/, "the owner sees where a link goes");
  assert.match(shown, />Send answer<\/button>/);
  assert.match(shown, />Cancel<\/button>/);
  assert.deepEqual(worker.posts, [], "nothing sent while the owner hasn't pressed");
  answerOwner(true);
  assert.equal((await pending).text, "The owner confirmed. The answer was sent.");
  assert.deepEqual(worker.posts, [
    {
      path: "/v1/mirror/runs/run-1/decision",
      body: { decision: "Ship it, **after** the [notes](https://example.com/n).", expectedUpdatedAt: "2026-11-30T12:00:00.000Z" },
    },
  ]);
  assert.match(confirmation(), /role="status".*The answer was sent\./, "the page says what became of it");
  dismissOutcome();
  assert.equal(confirmation(), "");
});

test("a slow send that finishes after a newer request never covers that request's result", async (t) => {
  const { host } = setup(t);
  const page = globalThis.fetch;
  let release = () => {};
  let first = true;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST" && first) {
      first = false;
      await new Promise<void>((resolve) => (release = resolve));
      return new Response("{}", { status: 500 });
    }
    return page(input, init);
  };
  t.after(() => (globalThis.fetch = page));
  const slow = host.modelContext.executeTool("undo_memory_change", { id: "change-1" });
  await asked();
  answerOwner(true);
  await tick();
  const quick = host.modelContext.executeTool("answer_run", { id: "run-1", text: "Yes." });
  await asked();
  answerOwner(true);
  assert.match((await quick).text, /The answer was sent/);
  release();
  assert.match((await slow).text, /didn't go through/);
  assert.match(confirmation(), /The answer was sent\./, "the newer result stays");
  assert.doesNotMatch(confirmation(), /didn(’|'|&#x27;)t go through/);
});

test("a confirmed request that doesn't go through says so on the page, not only to the agent", async (t) => {
  const { host, worker } = setup(t);
  const page = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "POST" ? new Response("{}", { status: 500 }) : page(input, init);
  t.after(() => (globalThis.fetch = page));
  const pending = host.modelContext.executeTool("answer_run", { id: "run-1", text: "Yes." });
  await asked();
  answerOwner(true);
  assert.match((await pending).text, /didn't go through/);
  assert.match(confirmation(), /role="status".*It didn(’|'|&#x27;)t go through/);
  assert.deepEqual(worker.posts, [], "the fake Worker refused it before recording");
});

test("Cancel, a second request while one waits, and a withdrawn request all send nothing", async (t) => {
  const { host, worker } = setup(t);
  const first = host.modelContext.executeTool("undo_memory_change", { id: "change-1" });
  await asked();
  assert.match(confirmation(), /Undo: Saved a memory for every agent/);
  const second = await host.modelContext.executeTool("decide_item", { id: "new-1", decision: "approve" });
  assert.match(second.text, /Another request is already waiting/);
  answerOwner(false);
  assert.match((await first).text, /pressed Cancel/);
  const controller = new AbortController();
  const withdrawn = host.modelContext.executeTool("undo_memory_change", { id: "change-1" }, controller.signal);
  await asked();
  controller.abort();
  assert.match((await withdrawn).text, /withdrawn/);
  assert.equal(confirmation(), "");
  assert.deepEqual(worker.posts, []);
});

test("a call withdrawn while the page is still reading answers that it was withdrawn, and sends nothing", async (t) => {
  const { host, worker } = setup(t);
  const reading = globalThis.fetch;
  // The Worker never answers the read; only the agent's withdrawal ends it, as a browser's aborted fetch does.
  globalThis.fetch = (_input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    });
  t.after(() => (globalThis.fetch = reading));
  for (const [name, input] of [
    ["undo_memory_change", { id: "change-1" }],
    ["get_needs_you", {}],
  ] as const) {
    const controller = new AbortController();
    const pending = host.modelContext.executeTool(name, input, controller.signal);
    await tick();
    controller.abort();
    assert.match((await pending).text, /withdrawn/, name);
  }
  assert.equal(confirmation(), "");
  assert.deepEqual(worker.posts, []);
});

test("decide_item says the More page couldn't be read, rather than that the item is gone", async (t) => {
  const { host, worker } = setup(t);
  const page = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).startsWith("/v1/pages/more") ? new Response("{}", { status: 500 }) : page(input, init);
  t.after(() => (globalThis.fetch = page));
  const answer = await host.modelContext.executeTool("decide_item", { id: "new-1", decision: "approve" });
  assert.match(answer.text, /couldn't be loaded/);
  assert.doesNotMatch(answer.text, /There is no/);
  assert.equal(confirmation(), "");
  assert.deepEqual(worker.posts, []);
});

test("decide_item works only on items that aren't about memory or a department, and sends the page's own decision", async (t) => {
  const { host, worker } = setup(t);
  for (const id of ["mem-1", "rec-1"])
    assert.match(
      (await host.modelContext.executeTool("decide_item", { id, decision: "approve" })).text,
      /about memory or a department/,
      id,
    );
  const pending = host.modelContext.executeTool("decide_item", { id: "new-1", decision: "deny" });
  await asked();
  assert.match(confirmation(), />Deny<\/button>/);
  assert.match(confirmation(), /Stand-in\./, "the item's own words, so the owner sees what they decide");
  answerOwner(true);
  assert.match((await pending).text, /It is decided/);
  assert.deepEqual(worker.posts, [{ path: "/v1/mirror/inbox/new-1/decision", body: { decision: "reject" } }]);
});

test("undo shows what the change did, an answer longer than the back office takes is refused, and Confirm waits a moment", async (t) => {
  const { host, worker } = setup(t);
  const pending = host.modelContext.executeTool("undo_memory_change", { id: "change-1" });
  await asked();
  assert.match(confirmation(), /Keep replies <strong>short<\/strong>\./, "the memory's words, before the owner undoes it");
  assert.match(confirmation(), /class="approve" disabled=""/, "Confirm starts off, so a press meant for something else can't land");
  answerOwner(false);
  await pending;
  const long = await host.modelContext.executeTool("answer_run", { id: "run-1", text: "x".repeat(2001) });
  assert.match(long.text, /isn't what this tool takes/);
  assert.deepEqual(worker.posts, []);
});
