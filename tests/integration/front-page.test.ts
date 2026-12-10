// The front page in the real Worker: today's briefs reach the page, and
// reacting is a JSON post from the page itself (session and Origin checked)
// that writes the owner's interest memory.
// Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { addDepartments, origin, schema, startWorker } from "../support/worker-harness.ts";
import { required } from "../support/json.ts";
import { frontPage, loadedValue, pagePost } from "../support/front-page.ts";
import { publishBrief } from "../../worker/src/services/briefs.ts";
import { listMemories, listRuns, reportRun, saveAgent } from "../../worker/src/services/mirror.ts";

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
          need: "merge",
          blocks: "the 0.3 release",
          count: 1,
          since: new Date(Date.now() - 3_600_000).toISOString(),
        },
        { key: "merged", title: "Pull requests merged", app: "github", tier: "fyi", count: 3 },
        { key: "pr-0", title: "Pull request #0 merged", app: "github", tier: "done" },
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
  assert.deepEqual(second?.kind === "queue" ? [second.need, second.holdsUp] : [], ["Ready to merge", "the 0.3 release"]);
  assert.ok(
    view.done.list.some((row) => row.kind === "queue" && row.line === "Pull request #0 merged"),
    "a done line is under Done",
  );
  assert.equal(view.needsYou.count, 2);
  assert.ok(view.done.list.some((row) => row.kind === "queue" && row.line.includes("Pull requests merged")));
  assert.ok(!view.done.list.some((row) => row.kind === "brief"));
  assert.deepEqual(loadedValue(view.briefs.list), []);

  // Answered from the page, the question leaves Needs you and waits under Done until the department finishes.
  const answered = await pagePost(w, cookie, `/v1/mirror/runs/${asking.id}/decision`, {
    decision: "Wait for the fix.",
    expectedUpdatedAt: asking.updatedAt,
  });
  assert.equal(answered.status, 200);
  await answered.body?.cancel();
  // Times read in the browser's zone on a copy that wasn't set to one.
  const after = await frontPage(w, cookie, { "x-time-zone": "Asia/Tokyo" });
  assert.ok(!after.needsYou.list.some((row) => row.id === asking.id));
  const row = after.done.list.find((r) => r.kind === "run" && r.id === `run:${asking.id}`);
  assert.ok(row?.kind === "run");
  assert.equal(row.status.words, "Answered, waiting on cto");
  assert.equal(row.line, "You answered cto · release plan");
  const tokyo = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tokyo", hour: "numeric", minute: "2-digit" }).format(new Date(row.at));
  assert.ok(row.when.includes(tokyo), `${row.when} reads in Tokyo time (${tokyo})`);
});

test("Done's count is a floor only when finished runs from the last day were left unread", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  await addDepartments(w.db, "research");
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const runs = (prefix: string, count: number, hoursAgo: number) =>
    Array.from({ length: count }, (_, i) => ({
      ownerId: "owner",
      id: `${prefix}-${String(i).padStart(3, "0")}`,
      agent: "research",
      status: "done" as const,
      startedAt: at(hoursAgo + i / 100),
      finishedAt: at(hoursAgo + i / 100),
      updatedAt: at(hoursAgo + i / 100),
    }));
  // D1 binds at most 100 values per statement: one row at a time.
  const insert = async (rows: ReturnType<typeof runs>) => {
    for (const row of rows) await w.db.insert(schema.mirrorRuns).values(row);
  };
  // More than a page of finished runs, all days old, and two from today.
  await insert(runs("old", 60, 72));
  await insert(runs("new", 2, 1));
  // Started a week ago and answered within the hour, behind more than a page of newer-started runs: still Done.
  await w.db.insert(schema.mirrorRuns).values({
    ownerId: "owner",
    id: "answered-late",
    agent: "research",
    status: "done",
    startedAt: at(24 * 7),
    finishedAt: at(0.5),
    updatedAt: at(0.5),
  });
  const quiet = await frontPage(w, cookie);
  assert.equal(quiet.done.count, "3", "old runs past the page don't make today's count a floor");
  // A busy day: more finished runs in the last day than one page holds. The newest finish still shows, though it
  // started before all of them: the page is cut at the oldest finishes.
  await insert(runs("busy", 60, 2));
  const busy = await frontPage(w, cookie);
  assert.match(busy.done.count, /^\d+\+$/);
  assert.ok(
    busy.done.list.some((row) => row.kind === "run" && row.id.endsWith("answered-late")),
    "the newest finish is on the page",
  );
  // list_runs' finishedSince: only finished runs, newest finished first; a running run changed in the window isn't one.
  await w.db.insert(schema.mirrorRuns).values({
    ownerId: "owner",
    id: "still-running",
    agent: "research",
    status: "running",
    startedAt: at(0.2),
    updatedAt: at(0.1),
  });
  const kit = (await w.kitToken()).accessToken;
  const since = encodeURIComponent(at(1.5));
  const listed = listRuns.output.parse(
    await (await w.request(`/v1/mirror/runs?finishedSince=${since}&limit=5`, { headers: { authorization: `Bearer ${kit}` } })).json(),
  );
  assert.deepEqual(
    listed.runs.map((r) => r.id),
    ["answered-late", "new-000", "new-001"],
  );
});

test("answered questions and the day's queue and log briefs never crowd out what still needs reading or deciding", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  await addDepartments(w.db, "research");
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  // D1 binds at most 100 values per statement: one row at a time.
  // A question asked days ago, behind more than a page of questions answered since.
  await w.db.insert(schema.mirrorRuns).values({
    ownerId: "owner",
    id: "still-asking",
    agent: "research",
    status: "needs_decision",
    needsDecision: "Which plan?",
    startedAt: at(72),
    updatedAt: at(72),
  });
  for (let i = 0; i < 60; i++) {
    await w.db.insert(schema.mirrorRuns).values({
      ownerId: "owner",
      id: `answered-${String(i).padStart(3, "0")}`,
      agent: "research",
      status: "needs_decision",
      needsDecision: "Go?",
      decision: "Go.",
      decidedAt: at(1 + i / 100),
      startedAt: at(2),
      updatedAt: at(1 + i / 100),
    });
  }
  // More than a page of finished runs answered more recently still: they keep their answer, but they're Done as
  // finished runs and must not push the answered questions off the page.
  for (let i = 0; i < 60; i++) {
    await w.db.insert(schema.mirrorRuns).values({
      ownerId: "owner",
      id: `finished-${String(i).padStart(3, "0")}`,
      agent: "research",
      status: "done",
      decision: "Ship it.",
      decidedAt: at(0.5 + i / 1000),
      startedAt: at(2),
      finishedAt: at(0.4),
      updatedAt: at(0.4),
    });
  }
  // One brief to read, then more queue and log briefs than a page of briefs holds.
  await w.db.insert(schema.mirrorRuns).values({
    ownerId: "owner",
    id: "brief-run",
    agent: "research",
    status: "done",
    startedAt: at(3),
    finishedAt: at(3),
    updatedAt: at(3),
  });
  const brief = (id: string, kind: "digest" | "queue" | "log", hoursAgo: number) => ({
    ownerId: "owner",
    id,
    runId: "brief-run",
    agent: "research",
    kind,
    title: id,
    body: `The ${kind}.`,
    createdAt: at(hoursAgo),
  });
  await w.db.insert(schema.mirrorBriefs).values(brief("to-read", "digest", 3));
  for (let i = 0; i < 20; i++) {
    await w.db.insert(schema.mirrorBriefs).values(brief(`log-${i}`, "log", 2 - i / 100));
    await w.db.insert(schema.mirrorBriefs).values(brief(`queue-${i}`, "queue", 2 - i / 100));
  }
  const view = await frontPage(w, cookie);
  assert.ok(
    view.needsYou.list.some((row) => row.kind === "run" && row.id.endsWith("still-asking")),
    "the open question is on the page",
  );
  assert.ok(
    view.done.list.some((row) => row.kind === "run" && row.line.startsWith("You answered")),
    "answered questions show under Done, past the finished runs answered since",
  );
  assert.deepEqual(
    loadedValue(view.briefs.list).map((card) => card.title),
    ["to-read"],
  );
  // list_runs' decidedSince with a status: runs answered in the window, newest answered first.
  const kit = (await w.kitToken()).accessToken;
  const listed = listRuns.output.parse(
    await (
      await w.request(`/v1/mirror/runs?status=needs_decision&decidedSince=${encodeURIComponent(at(1.015))}&limit=5`, {
        headers: { authorization: `Bearer ${kit}` },
      })
    ).json(),
  );
  assert.deepEqual(
    listed.runs.map((r) => r.id),
    ["answered-000", "answered-001"],
  );
});

test("a department change shows under Done with its words, and the page's own Undo puts it back", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const kit = (await w.kitToken()).accessToken;
  await addDepartments(w.db, "research");
  const changed = await w.request("/v1/mirror/agents/research", {
    method: "PUT",
    headers: { authorization: `Bearer ${kit}`, "content-type": "application/json" },
    body: JSON.stringify({ description: "Reads <b>papers</b>." }),
  });
  assert.equal(changed.status, 200);
  await changed.body?.cancel();
  const row = (await frontPage(w, cookie)).done.list.find((r) => r.kind === "department");
  assert.ok(row?.kind === "department");
  assert.equal(row.line, "Changed the research department");
  assert.equal(row.snippet, "Reads <b>papers</b>.", "the agent's words, as text");
  assert.equal(row.undone, null);
  // Undo goes through the page's own session-only request, from this Worker's Origin.
  const undone = await pagePost(w, cookie, `/v1/mirror/definition-changes/${encodeURIComponent(row.id)}/undo`);
  assert.equal(undone.status, 200);
  await undone.body?.cancel();
  const after = (await frontPage(w, cookie)).done.list.find((r) => r.kind === "department" && r.id === row.id);
  assert.ok(after?.kind === "department" && after.undone !== null, "the change shows as undone");
});
