// The standup endpoint in the real Worker: read scope, the roster's stations,
// lanes from the runs as filed, a refused time zone. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { addDepartments, schema, startWorker } from "../support/worker-harness.ts";
import { z } from "zod";
import { StandupViewSchema } from "../../worker/src/models/standup.ts";

const Filed = z.object({ run: z.object({ id: z.string(), reviewUrl: z.string() }) });

test("standup: stations, lanes and counts from the runs as filed, on the owner's days", async (t) => {
  const w = await startWorker();
  t.after(() => w.dispose());
  const token = (await w.kitToken()).accessToken;
  await addDepartments(w.db, "cto", "product");
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await w.request(path, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };

  assert.equal(
    (
      await call("POST", "/v1/mirror/runs", {
        agent: "cto",
        status: "running",
        job: "settings-page",
        summary: "Building the settings page",
      })
    ).status,
    200,
  );
  const asked = await call("POST", "/v1/mirror/runs", { agent: "cto", status: "running", job: "release" });
  const askedId = Filed.parse(asked.body).run.id;
  await call("POST", "/v1/mirror/runs", {
    id: askedId,
    agent: "cto",
    status: "needs_decision",
    needsDecision: "Cut the release **today**?",
  });
  const shipped = await call("POST", "/v1/mirror/runs", { agent: "product", status: "running", job: "board" });
  const shippedId = Filed.parse(shipped.body).run.id;
  await call("POST", "/v1/mirror/runs", { id: shippedId, agent: "product", status: "done", summary: "Board designed. Four directions." });
  const pr = await call("POST", "/v1/mirror/runs", {
    agent: "product",
    status: "running",
    job: "pr",
    reviewUrl: "https://example.com/pull/9",
  });
  assert.equal(pr.status, 200);
  const prRun = Filed.parse(pr.body).run;
  const prId = prRun.id;
  assert.equal(prRun.reviewUrl, "https://example.com/pull/9");
  assert.equal((await call("POST", "/v1/mirror/runs", { id: prId, agent: "product", reviewUrl: "javascript:alert(1)" })).status, 400);

  const res = await call("GET", "/v1/mirror/standup?days=3&tz=America/Los_Angeles");
  assert.equal(res.status, 200);
  const view = StandupViewSchema.parse(res.body);
  assert.equal(view.timeZone, "America/Los_Angeles");
  assert.equal(view.days.length, 3);
  assert.deepEqual(
    view.stations.map((s) => [s.name, s.light]),
    [
      ["cto", "need"],
      ["product", "review"],
    ],
  );
  assert.equal(view.lanes.blocked.items[0]?.title, "Cut the release today?");
  assert.equal(view.lanes.running.items[0]?.title, "Building the settings page");
  assert.equal(view.lanes.done.items[0]?.title, "Board designed");
  assert.equal(view.counts.waiting, 1);
  assert.equal(view.lanes.review.items[0]?.reviewUrl, "https://example.com/pull/9");
  // Cleared, it leaves Needs review.
  await call("POST", "/v1/mirror/runs", { id: prId, agent: "product", reviewUrl: "" });
  const after = StandupViewSchema.parse((await call("GET", "/v1/mirror/standup")).body);
  assert.equal(after.lanes.review.total, 0);
  assert.equal(after.lanes.running.items[0]?.id, prId);
  assert.equal(view.counts.doneToday, 1);
  assert.equal(view.days.at(-1)?.done, 1);

  // A run started weeks ago that finished today, or got a review link today, is in today's lanes and counts.
  const old = "2020-01-01T00:00:00.000Z";
  await w.db.insert(schema.mirrorRuns).values([
    { ownerId: "owner", id: "long-done", agent: "cto", status: "running", startedAt: old, updatedAt: old },
    { ownerId: "owner", id: "long-review", agent: "cto", status: "done", startedAt: old, finishedAt: old, updatedAt: old },
  ]);
  await call("POST", "/v1/mirror/runs", { id: "long-done", agent: "cto", status: "done", summary: "Finished at last." });
  await call("POST", "/v1/mirror/runs", { id: "long-review", agent: "cto", reviewUrl: "https://example.com/pull/10" });
  const late = StandupViewSchema.parse((await call("GET", "/v1/mirror/standup")).body);
  assert.ok(
    late.lanes.done.items.some((i) => i.id === "long-done"),
    "a run started weeks ago and done today is under Done",
  );
  assert.ok(
    late.lanes.review.items.some((i) => i.id === "long-review"),
    "and one given a review link today is under Needs review",
  );
  assert.equal(late.counts.doneToday, 2);

  // A question waits from when it was asked: a later link-only report doesn't make it look new.
  const waitingSince = late.counts.oldestWaitSince;
  assert.ok(waitingSince, "a question is waiting");
  await call("POST", "/v1/mirror/runs", { id: askedId, agent: "cto", threadUrl: "https://example.com/thread/1" });
  const relinked = StandupViewSchema.parse((await call("GET", "/v1/mirror/standup")).body);
  assert.equal(relinked.counts.oldestWaitSince, waitingSince);
  assert.equal(relinked.lanes.blocked.items.find((i) => i.id === askedId)?.at, waitingSince);

  assert.equal((await call("GET", "/v1/mirror/standup?tz=Not/AZone")).status, 400);
  assert.equal((await call("GET", "/v1/mirror/standup?days=40")).status, 400);
  assert.equal((await w.request("/v1/mirror/standup")).status, 401, "it needs a sign-in");
});
