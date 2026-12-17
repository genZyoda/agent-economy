// The owner's own views in the real Worker: an agent saves a view's
// definition, the owner page links it, its page shows what its parts select
// (drafts with the owner's comment box), every change is kept, and only the
// owner's page session undoes one. A fresh copy has none. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { origin, startWorker } from "../support/worker-harness.ts";
import type { Json } from "../../worker/src/repositories/idempotency.ts";
import { listViews, removeView, saveView, undoViewChange } from "../../worker/src/services/views.ts";
import { saveDraft } from "../../worker/src/services/drafts.ts";
import { saveAgent } from "../../worker/src/services/mirror.ts";
import { FrontPageViewSchema } from "../../worker/src/models/front-page.ts";
import { ViewPageViewSchema } from "../../worker/src/models/view-page.ts";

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
    const text = await response.text();
    return { status: response.status, body: text.startsWith("{") ? JSON.parse(text) : text, type: response.headers.get("content-type") };
  };
  saveAgent.output.parse(
    (await call("PUT", "/v1/mirror/agents/writing", { description: "Writing.", prompt: "You write.", routines: [] }, "session")).body,
  );
  return { call };
}

const definition = {
  title: "Example drafts",
  description: "Drafts for an example blog.",
  parts: [
    { type: "drafts", title: "Blog", tags: ["blog"] },
    { type: "links", links: [{ title: "Research page", url: "https://example.com/research" }] },
  ],
};

test("views: a fresh copy has none; an agent saves one and the owner page links it", async (t) => {
  const { call } = await office(t);

  assert.deepEqual(listViews.output.parse((await call("GET", "/v1/mirror/views")).body).views, []);
  const front = FrontPageViewSchema.parse((await call("GET", "/v1/pages/front", undefined, "session-no-origin")).body);
  assert.equal(
    front.more.links.some((l) => l.href.startsWith("/views/")),
    false,
    "nothing personal on a fresh copy",
  );

  const saved = await call("PUT", "/v1/mirror/views/blog-drafts", { definition, as: "writing" });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const view = saveView.output.parse(saved.body).view;
  assert.equal(view.version, 1);
  assert.equal(view.agent, "writing");

  await t.test("a view is only the parts the page knows", async () => {
    const code = await call("PUT", "/v1/mirror/views/other", { definition: { title: "x", parts: [{ type: "html", body: "<b>" }] } });
    assert.equal(code.status, 400);
    const badName = await call("PUT", "/v1/mirror/views/Not%20OK", { definition });
    assert.equal(badName.status, 400);
    // Eight notes of three-byte characters: within every limit, and more bytes than a default request carries.
    const notes = Array.from({ length: 8 }, () => ({ type: "note", body: "€".repeat(4000) }));
    const large = await call("PUT", "/v1/mirror/views/large", { definition: { title: "Large", parts: notes } });
    assert.equal(large.status, 200, JSON.stringify(large.body).slice(0, 300));
    // Undoing its creation takes it away without leaving a removal to bring back.
    const page = ViewPageViewSchema.parse((await call("GET", "/v1/pages/view/large", undefined, "session-no-origin")).body);
    const creation = page.changes[0];
    assert.ok(creation?.undoable);
    assert.equal((await call("POST", `/v1/mirror/view-changes/${creation.id}/undo`, {}, "session")).status, 200);
  });

  await t.test("changing a view needs the version last read", async () => {
    const blind = await call("PUT", "/v1/mirror/views/blog-drafts", { definition });
    assert.equal(blind.status, 409);
    const same = saveView.output.parse((await call("PUT", "/v1/mirror/views/blog-drafts", { definition, expectedVersion: 1 })).body);
    assert.equal(same.saved, false);
  });

  await t.test("the owner page links it under More, and its page is the app's shell", async () => {
    const page = FrontPageViewSchema.parse((await call("GET", "/v1/pages/front", undefined, "session-no-origin")).body);
    assert.deepEqual(
      page.more.links.find((l) => l.href === "/views/blog-drafts"),
      { href: "/views/blog-drafts", label: "Example drafts", count: "", attention: false },
    );
    const shell = await call("GET", "/views/blog-drafts", undefined, "session-no-origin");
    assert.equal(shell.status, 200);
    assert.match(String(shell.type), /text\/html/);
  });

  await t.test("its page shows the drafts its parts select, with the owner's comment box", async () => {
    const blog = saveDraft.output.parse(
      (await call("POST", "/v1/mirror/drafts", { title: "Blog post", status: "rough", body: "Text.", tags: ["blog"] })).body,
    ).draft;
    await call("POST", "/v1/mirror/drafts", { title: "Not here", status: "rough", body: "Text.", tags: ["essay"] });
    await call("POST", `/v1/mirror/drafts/${blog.id}/comments`, { body: "Shorter, please." }, "session");
    const read = await call("GET", "/v1/pages/view/blog-drafts", undefined, "session-no-origin");
    assert.equal(read.status, 200, JSON.stringify(read.body));
    const page = ViewPageViewSchema.parse(read.body);
    assert.equal(page.title, "Example drafts");
    const drafts = page.parts[0];
    assert.ok(drafts?.type === "drafts");
    assert.deepEqual(
      drafts.groups.map((g) => [g.label, g.drafts.map((d) => d.title)]),
      [["Rough draft", ["Blog post"]]],
    );
    assert.equal(drafts.groups[0]?.drafts[0]?.comments?.length, 1);
    assert.equal(drafts.groups[0]?.drafts[0]?.status, "", "grouped by status, a card doesn't repeat its group's heading");
    const links = page.parts[1];
    assert.ok(links?.type === "links");
    assert.deepEqual(links.links, [{ href: "https://example.com/research", label: "Research page", note: "" }]);
    const byKit = await call("GET", "/v1/pages/view/blog-drafts");
    assert.equal(byKit.status, 401, "only the owner's page session reads the page");
    assert.equal((await call("GET", "/v1/pages/view/nothing-here", undefined, "session-no-origin")).status, 404);
  });

  await t.test("only the owner's page session undoes a change, and only the newest", async () => {
    const changed = saveView.output.parse(
      (
        await call("PUT", "/v1/mirror/views/blog-drafts", {
          definition: { ...definition, title: "Renamed" },
          expectedVersion: 1,
          as: "writing",
        })
      ).body,
    );
    assert.equal(changed.view.version, 2);
    const page = ViewPageViewSchema.parse((await call("GET", "/v1/pages/view/blog-drafts", undefined, "session-no-origin")).body);
    assert.deepEqual(
      page.changes.map((c) => c.undoable),
      [true, false],
    );
    const [newest, oldest] = page.changes;
    assert.ok(newest && oldest);
    assert.equal((await call("POST", `/v1/mirror/view-changes/${newest.id}/undo`)).status, 403);
    assert.equal((await call("POST", `/v1/mirror/view-changes/${newest.id}/undo`, undefined, "session-no-origin")).status, 403);
    assert.equal((await call("POST", `/v1/mirror/view-changes/${oldest.id}/undo`, undefined, "session")).status, 409);
    const undone = await call("POST", `/v1/mirror/view-changes/${newest.id}/undo`, undefined, "session");
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.equal(undoViewChange.output.parse(undone.body).exists, true);
    const back = listViews.output.parse((await call("GET", "/v1/mirror/views")).body).views;
    assert.equal(back[0]?.definition.title, "Example drafts");
    assert.equal(back[0]?.agent, "owner");
  });

  await t.test("a removed view comes back with Undo", async () => {
    const [current] = listViews.output.parse((await call("GET", "/v1/mirror/views")).body).views;
    assert.ok(current);
    const removed = await call("DELETE", `/v1/mirror/views/blog-drafts?expectedVersion=${current.version}`);
    assert.equal(removeView.output.parse(removed.body).removed, true);
    assert.deepEqual(listViews.output.parse((await call("GET", "/v1/mirror/views")).body).views, []);
    const listed = listViews.output.parse((await call("GET", "/v1/mirror/views")).body);
    assert.deepEqual(
      listed.removed.map((v) => v.name),
      ["blog-drafts"],
      "a removed view stays listed while it can come back",
    );
    const front = await call("GET", "/v1/pages/front", undefined, "session-no-origin");
    assert.ok(JSON.stringify(front.body).includes("/views/blog-drafts"), "More still links to it");
    const gone = await call("GET", "/v1/pages/view/blog-drafts", undefined, "session-no-origin");
    assert.equal(gone.status, 200, JSON.stringify(gone.body));
    const page = ViewPageViewSchema.parse(gone.body);
    assert.ok(page.removed.startsWith("This view was removed"));
    assert.deepEqual(page.parts, []);
    const removal = page.changes[0];
    assert.ok(removal?.undoable, "the removal can be undone");
    const undone = await call("POST", `/v1/mirror/view-changes/${removal.id}/undo`, {}, "session");
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    const back = listViews.output.parse((await call("GET", "/v1/mirror/views")).body);
    assert.deepEqual(
      back.views.map((v) => v.name),
      ["blog-drafts"],
    );
    assert.deepEqual(back.removed, []);
    assert.equal((await call("GET", "/v1/pages/view/never-was", undefined, "session-no-origin")).status, 404);
  });
});
