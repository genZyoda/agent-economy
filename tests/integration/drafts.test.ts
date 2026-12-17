// Drafts in the real Worker: an agent publishes a draft and revises it on the
// version it last read, every version is kept (the newest DRAFT_LIMITS.versions),
// only the owner's page session comments, and a revision marks the comments it
// answers. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { origin, startWorker } from "../support/worker-harness.ts";
import type { Json } from "../../worker/src/repositories/idempotency.ts";
import { commentOnDraft, getDraft, listDrafts, saveDraft } from "../../worker/src/services/drafts.ts";
import { reportRun, saveAgent } from "../../worker/src/services/mirror.ts";
import { DRAFT_LIMITS, newDraft, versionOf } from "../../worker/src/models/drafts.ts";
import { draftsRepo } from "../../worker/src/repositories/drafts.ts";
import { errorBody } from "../support/json.ts";

type Auth = "kit" | "session" | "session-no-origin";

async function office(t: { after: (fn: () => Promise<void>) => void }) {
  const w = await startWorker();
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const kit = (await w.kitToken()).accessToken;
  const call = async (method: string, path: string, body?: Json, auth: Auth = "kit") => {
    const headers: Record<string, string> =
      auth === "session"
        ? { cookie, origin, "content-type": "application/json" }
        : auth === "session-no-origin"
          ? { cookie, "content-type": "application/json" }
          : { authorization: `Bearer ${kit}`, "content-type": "application/json" };
    const response = await w.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  for (const name of ["writing", "gtm"])
    saveAgent.output.parse(
      (
        await call(
          "PUT",
          `/v1/mirror/agents/${name}`,
          { description: `The ${name} department.`, prompt: `You are ${name}.`, routines: [] },
          "session",
        )
      ).body,
    );
  const run = reportRun.output.parse(
    (await call("POST", "/v1/mirror/runs", { agent: "writing", status: "running", job: "draft", summary: "Drafting." })).body,
  ).run;
  return { call, run, w };
}

test("drafts: published, revised on the version last read, commented on by the owner only", async (t) => {
  const { call, run } = await office(t);

  const created = await call("POST", "/v1/mirror/drafts", {
    title: "An example post",
    status: "research",
    body: "# Research\n\nWhat the example draws on.",
    tags: ["blog", "Blog", "essay"],
    link: "https://example.com/artifact",
    as: "writing",
    runId: run.id,
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const first = saveDraft.output.parse(created.body).draft;
  assert.equal(first.version, 1);
  assert.equal(first.agent, "writing");
  assert.equal(first.runId, run.id);
  assert.deepEqual(first.tags, ["blog", "essay"], "tags are lowercased and kept once");

  await t.test("a new draft needs its title, status and body, and a link must be http(s)", async () => {
    const missing = await call("POST", "/v1/mirror/drafts", { title: "No body", status: "notes" });
    assert.equal(missing.status, 400);
    const scripted = await call("POST", "/v1/mirror/drafts", {
      title: "Bad link",
      status: "notes",
      body: "Text.",
      link: "javascript:alert(1)",
    });
    assert.equal(scripted.status, 400);
  });

  await t.test("a run of another department is refused", async () => {
    const other = await call("POST", "/v1/mirror/drafts", { title: "T", status: "notes", body: "B", as: "gtm", runId: run.id });
    assert.equal(other.status, 400);
    assert.match(errorBody(other.body).message, /writing department/);
  });

  await t.test("only the owner's page session comments; the kit token and a post without this Worker's Origin are refused", async () => {
    const byKit = await call("POST", `/v1/mirror/drafts/${first.id}/comments`, { body: "An agent can't comment." });
    assert.equal(byKit.status, 403);
    const noOrigin = await call("POST", `/v1/mirror/drafts/${first.id}/comments`, { body: "No origin." }, "session-no-origin");
    assert.equal(noOrigin.status, 403);
    const byOwner = await call("POST", `/v1/mirror/drafts/${first.id}/comments`, { body: "Lead with the example." }, "session");
    assert.equal(byOwner.status, 201, JSON.stringify(byOwner.body));
    const comment = commentOnDraft.output.parse(byOwner.body).comment;
    assert.equal(comment.version, 1);
    assert.equal(comment.addressedVersion, null);
    const listed = listDrafts.output.parse((await call("GET", "/v1/mirror/drafts?tag=blog")).body).drafts;
    assert.equal(listed[0]?.openComments, 1);
    assert.equal("body" in (listed[0] ?? {}), false, "the list leaves the text out");
  });

  await t.test("a revision changes only what it names, needs the version last read, and marks the comments it answers", async () => {
    const read = getDraft.output.parse((await call("GET", `/v1/mirror/drafts/${first.id}`)).body);
    const commentId = read.comments[0]?.id;
    assert.ok(commentId);
    const stale = await call("POST", "/v1/mirror/drafts", { id: first.id, expectedVersion: 2, status: "rough" });
    assert.equal(stale.status, 409);
    const noVersion = await call("POST", "/v1/mirror/drafts", { id: first.id, status: "rough" });
    assert.equal(noVersion.status, 400);
    const revised = await call("POST", "/v1/mirror/drafts", {
      id: first.id,
      expectedVersion: 1,
      status: "rough",
      body: "# Rough draft\n\nThe example first.",
      note: "Led with the example.",
      addressed: [commentId],
      as: "writing",
      runId: run.id,
    });
    assert.equal(revised.status, 200, JSON.stringify(revised.body));
    const second = saveDraft.output.parse(revised.body);
    assert.equal(second.saved, true);
    assert.equal(second.draft.version, 2);
    assert.equal(second.draft.title, "An example post", "the title is kept");
    assert.equal(second.draft.link, "https://example.com/artifact", "the link is kept");

    const now = getDraft.output.parse((await call("GET", `/v1/mirror/drafts/${first.id}`)).body);
    assert.equal(now.currentVersion, 2);
    assert.deepEqual(
      now.versions.map((v) => [v.version, v.status, v.note]),
      [
        [2, "rough", "Led with the example."],
        [1, "research", ""],
      ],
    );
    assert.equal(now.comments[0]?.addressedVersion, 2);
    assert.match(now.note, /owner's own words/);

    const old = getDraft.output.parse((await call("GET", `/v1/mirror/drafts/${first.id}?version=1`)).body);
    assert.equal(old.draft.version, 1);
    assert.equal(old.draft.status, "research");
    assert.match(old.draft.body, /What the example draws on/);
    assert.equal(old.currentVersion, 2);

    const same = saveDraft.output.parse(
      (await call("POST", "/v1/mirror/drafts", { id: first.id, expectedVersion: 2, status: "rough" })).body,
    );
    assert.equal(same.saved, false, "a save that changes nothing adds no version");
    assert.equal(same.draft.version, 2);

    const cleared = saveDraft.output.parse(
      (await call("POST", "/v1/mirror/drafts", { id: first.id, expectedVersion: 2, link: "" })).body,
    ).draft;
    assert.equal(cleared.link, "");
    assert.equal(cleared.agent, "employee-0", "a save without as is Employee 0's");
  });

  await t.test("the newest versions are kept, the current one always", async () => {
    let version = getDraft.output.parse((await call("GET", `/v1/mirror/drafts/${first.id}`)).body).currentVersion;
    for (let i = 0; i < DRAFT_LIMITS.versions + 2; i++) {
      const saved = saveDraft.output.parse(
        (await call("POST", "/v1/mirror/drafts", { id: first.id, expectedVersion: version, body: `Take ${i}.` })).body,
      );
      version = saved.draft.version;
    }
    const now = getDraft.output.parse((await call("GET", `/v1/mirror/drafts/${first.id}`)).body);
    assert.equal(now.versions.length, DRAFT_LIMITS.versions);
    assert.equal(now.versions[0]?.version, version);
    assert.equal((await call("GET", `/v1/mirror/drafts/${first.id}?version=1`)).status, 404);
  });

  await t.test("a page of more drafts than one query binds still counts their open comments", async () => {
    for (let i = 0; i < 100; i++) await call("POST", "/v1/mirror/drafts", { title: `Bulk ${i}`, status: "notes", body: "Text." });
    const listed = await call("GET", "/v1/mirror/drafts?limit=200");
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const drafts = listDrafts.output.parse(listed.body).drafts;
    assert.ok(drafts.length > 100);
    assert.ok(drafts.every((d) => d.openComments === 0));
  });

  await t.test("comment ids that are unknown or already answered change nothing", async () => {
    const now = getDraft.output.parse((await call("GET", `/v1/mirror/drafts/${first.id}`)).body);
    const answered = now.comments[0]?.id;
    assert.ok(answered);
    const same = saveDraft.output.parse(
      (
        await call("POST", "/v1/mirror/drafts", {
          id: first.id,
          expectedVersion: now.currentVersion,
          addressed: [answered, "no-such-comment"],
        })
      ).body,
    );
    assert.equal(same.saved, false);
    assert.equal(same.draft.version, now.currentVersion);
  });

  await t.test("filters by status and tag", async () => {
    await call("POST", "/v1/mirror/drafts", { title: "Notes only", status: "notes", body: "Notes.", tags: ["newsletter"] });
    const research = listDrafts.output.parse((await call("GET", "/v1/mirror/drafts?status=research&limit=200")).body).drafts;
    assert.deepEqual(research, []);
    const notes = listDrafts.output.parse((await call("GET", "/v1/mirror/drafts?status=notes&limit=1")).body).drafts;
    assert.deepEqual(
      notes.map((d) => d.title),
      ["Notes only"],
    );
    const blog = listDrafts.output.parse((await call("GET", "/v1/mirror/drafts?tag=blog")).body).drafts;
    assert.deepEqual(
      blog.map((d) => d.title),
      ["An example post"],
    );
  });
});

test("drafts: a draft the owner just commented on outlives the ones touched longest ago", async (t) => {
  const { call } = await office(t);
  const make = async (title: string) =>
    saveDraft.output.parse((await call("POST", "/v1/mirror/drafts", { title, status: "notes", body: "Text." })).body).draft;
  const kept = await make("Commented on");
  const filler: string[] = [];
  for (let i = 1; i < DRAFT_LIMITS.drafts; i++) filler.push((await make(`Filler ${i}`)).id);
  assert.equal((await call("POST", `/v1/mirror/drafts/${kept.id}/comments`, { body: "Keep this one." }, "session")).status, 201);
  await make("One more");
  assert.equal((await call("GET", `/v1/mirror/drafts/${kept.id}`)).status, 200, "the commented draft is kept");
  assert.equal((await call("GET", `/v1/mirror/drafts/${filler[0]}`)).status, 404, "the one touched longest ago went");
});

test("drafts: a comment that lands while a prune is choosing what to drop keeps its draft", async (t) => {
  const { call, w } = await office(t);
  const make = async (title: string) =>
    saveDraft.output.parse((await call("POST", "/v1/mirror/drafts", { title, status: "notes", body: "Text." })).body).draft;
  const oldest = await make("Oldest");
  for (let i = 1; i < DRAFT_LIMITS.drafts; i++) await make(`Filler ${i}`);
  const repo = draftsRepo(w.db, "owner");
  const extra = newDraft(
    { id: crypto.randomUUID(), title: "One more", status: "notes", body: "Text." },
    { agent: "", runId: "", at: new Date().toISOString() },
  );
  await repo.insert(extra, versionOf(extra, ""));
  // The prune has read which drafts are the oldest; the owner's comment lands before it deletes them.
  const batch = w.db.batch.bind(w.db);
  let race: (() => Promise<unknown>) | undefined = () =>
    repo.addComment({
      id: crypto.randomUUID(),
      draftId: oldest.id,
      version: 1,
      body: "Keep this one.",
      // A clock behind the one that saved the drafts: the guard must not depend on time.
      createdAt: "2000-01-01T00:00:00.000Z",
      addressedVersion: null,
      addressedAt: null,
    });
  t.mock.method(w.db, "batch", async (queries: Parameters<typeof batch>[0]) => {
    const now = race;
    race = undefined;
    if (now) await now();
    return batch(queries);
  });
  await repo.prune(extra.id);
  t.mock.restoreAll();
  assert.ok(await repo.get(oldest.id), "the draft the owner just commented on is kept");
  assert.deepEqual(
    (await repo.comments(oldest.id)).map((c) => c.body),
    ["Keep this one."],
  );
});

test("drafts: a comment on a draft that is already gone is not kept", async (t) => {
  const { w } = await office(t);
  const repo = draftsRepo(w.db, "owner");
  const id = crypto.randomUUID();
  const kept = await repo.addComment({
    id: crypto.randomUUID(),
    draftId: id,
    version: 1,
    body: "Too late.",
    createdAt: new Date().toISOString(),
    addressedVersion: null,
    addressedAt: null,
  });
  assert.equal(kept, false);
  assert.deepEqual(await repo.comments(id), []);
});
