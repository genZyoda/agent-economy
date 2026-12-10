// The front page in the real Worker: today's briefs reach the page, and
// reacting is a JSON post from the page itself (session and Origin checked)
// that writes the owner's interest memory.
// Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { origin, startWorker } from "../support/worker-harness.ts";
import { required } from "../support/json.ts";
import { frontPage, loadedValue, pagePost } from "../support/front-page.ts";
import { publishBrief } from "../../worker/src/services/briefs.ts";
import { listMemories, reportRun, saveAgent } from "../../worker/src/services/mirror.ts";

test("today's briefs show on the front page, and the owner reacts to them from it", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const kit = (await w.kitToken()).accessToken;
  const call = async (method: string, path: string, body: unknown, auth: "kit" | "session" = "kit") => {
    const headers: Record<string, string> =
      auth === "session"
        ? { cookie, origin, "content-type": "application/json" }
        : { authorization: `Bearer ${kit}`, "content-type": "application/json" };
    const response = await w.request(path, { method, headers, body: JSON.stringify(body) });
    return response.json();
  };
  saveAgent.output.parse(
    await call("PUT", "/v1/mirror/agents/routine", { description: "The routine department.", prompt: "You are routine." }, "session"),
  );
  const run = reportRun.output.parse(
    await call("POST", "/v1/mirror/runs", { agent: "routine", status: "running", job: "morning-brief" }),
  ).run;
  const { brief } = publishBrief.output.parse(
    await call("POST", "/v1/mirror/briefs", {
      runId: run.id,
      kind: "digest",
      title: "Morning <digest>",
      body: "Three things worth reading.",
      as: "routine",
      items: [
        {
          key: "rates",
          title: "Rates held <again>",
          url: "https://example.com/rates",
          topic: "rates",
          source: { type: "news", name: "Example Wire" },
        },
      ],
    }),
  );
  const post = (body: unknown, headers: Record<string, string> = { origin }) =>
    pagePost(w, cookie, `/v1/mirror/briefs/${brief.id}/react`, body, headers);

  await t.test("the brief and its sourced item reach the page as the agent wrote them", async () => {
    const view = await frontPage(w, cookie);
    assert.equal(view.briefs.note, "", "the whole day fits on the page");
    // Done lists it in one line that jumps to it.
    assert.deepEqual(
      view.done.list.filter((row) => row.kind === "brief").map((row) => [row.line, row.kind === "brief" ? row.href : ""]),
      [["Morning <digest>", `#brief-${brief.id}`]],
    );
    const [card] = loadedValue(view.briefs.list);
    // Its run's job makes it the morning brief.
    assert.equal(required(card).kicker, "Morning brief · routine");
    assert.equal(required(card).title, "Morning <digest>");
    assert.deepEqual(
      required(card).items.map((item) => [item.key, item.title, item.href]),
      [["rates", "Rates held <again>", "https://example.com/rates"]],
    );
  });

  await t.test("a reaction from another site is refused, and a bad one is explained", async () => {
    assert.equal((await post({ reaction: "more" }, { origin: "https://evil.example" })).status, 403);
    assert.equal((await post({ reaction: "more" }, {})).status, 403);
    const bad = await post({ reaction: "love" });
    assert.equal(bad.status, 400);
  });

  await t.test("more on an item writes an interest memory in self", async () => {
    const reacted = await post({ reaction: "more", itemKey: "rates" });
    assert.equal(reacted.status, 201);
    const { memories } = listMemories.output.parse(
      await (await w.request("/v1/mirror/memories?namespaces=self", { headers: { authorization: `Bearer ${kit}` } })).json(),
    );
    assert.equal(required(memories.find((m) => m.type === "interest")).namespace, "self");
  });

  await t.test("signed out, or with a kit token, a reaction is refused", async () => {
    const out = await w.request(`/v1/mirror/briefs/${brief.id}/react`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ reaction: "more" }),
    });
    assert.equal(out.status, 401);
    const asAgent = await w.request(`/v1/mirror/briefs/${brief.id}/react`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${kit}` },
      body: JSON.stringify({ reaction: "more" }),
    });
    assert.ok(asAgent.status === 401 || asAgent.status === 403, String(asAgent.status));
  });
});

test("Needs you: a waiting run, and the queue brief's pull requests and questions; Done: what it reports finished", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const kit = (await w.kitToken()).accessToken;
  const call = async (method: string, path: string, body: unknown, auth: "kit" | "session" = "kit") => {
    const headers: Record<string, string> =
      auth === "session"
        ? { cookie, origin, "content-type": "application/json" }
        : { authorization: `Bearer ${kit}`, "content-type": "application/json" };
    const response = await w.request(path, { method, headers, body: JSON.stringify(body) });
    return response.json();
  };
  for (const name of ["routine", "cto"]) {
    saveAgent.output.parse(
      await call("PUT", `/v1/mirror/agents/${name}`, { description: `The ${name} department.`, prompt: `You are ${name}.` }, "session"),
    );
  }
  const asking = reportRun.output.parse(
    await call("POST", "/v1/mirror/runs", {
      agent: "cto",
      status: "needs_decision",
      job: "release-plan",
      needsDecision: "Cut the release <today> or wait for the fix?",
    }),
  ).run;
  const queueRun = reportRun.output.parse(await call("POST", "/v1/mirror/runs", { agent: "routine", status: "running", job: "queue" })).run;
  publishBrief.output.parse(
    await call("POST", "/v1/mirror/briefs", {
      runId: queueRun.id,
      kind: "queue",
      title: "Queue",
      body: "What waits on you across your apps.",
      as: "routine",
      items: [
        {
          key: "pr-1",
          title: "Pull request #1 is ready to merge",
          url: "https://example.com/pulls/1",
          app: "github",
          tier: "blocks",
          count: 1,
          since: new Date(Date.now() - 3_600_000).toISOString(),
        },
        { key: "merged", title: "Pull requests merged", app: "github", tier: "fyi", count: 3 },
      ],
    }),
  );
  const view = await frontPage(w, cookie);
  // The run comes first, then the queue's line; the queue brief itself isn't listed as a brief.
  assert.deepEqual(
    view.needsYou.list.map((row) => [row.kind, row.kind === "queue" ? row.title : row.id]),
    [
      ["run", asking.id],
      ["queue", "Pull request #1 is ready to merge"],
    ],
  );
  const [first, second] = view.needsYou.list;
  assert.equal(first?.kind === "run" ? first.ask.length > 0 : false, true);
  assert.equal(second?.kind === "queue" ? second.href : null, "https://example.com/pulls/1");
  assert.equal(view.needsYou.count, 2);
  assert.ok(view.done.list.some((row) => row.kind === "queue" && row.line.includes("Pull requests merged")));
  assert.ok(!view.done.list.some((row) => row.kind === "brief"));
  assert.deepEqual(loadedValue(view.briefs.list), []);
});
