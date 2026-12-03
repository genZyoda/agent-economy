// The front page in the real Worker: today's briefs show at the top of the side
// column with reaction buttons, and reacting is a plain form post from the page
// itself (session and Origin checked) that writes the owner's interest memory.
// Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { origin, startWorker } from "../support/worker-harness.ts";
import { required } from "../support/json.ts";
import { publishBrief } from "../../worker/src/services/briefs.ts";
import { listMemories, reportRun, saveAgent } from "../../worker/src/services/mirror.ts";

const form = { "content-type": "application/x-www-form-urlencoded" };

test("today's briefs show on the front page, and the owner reacts to them with plain forms", async (t) => {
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
  const page = async (path = "/") => (await w.request(path, { headers: { cookie } })).text();

  await t.test("the brief, its sourced item and the reaction forms render, escaped", async () => {
    const html = await page();
    assert.match(html, /<h2 id="briefs">Today's briefs<\/h2>/);
    assert.match(html, /<span class="kicker">Digest · routine<\/span>/);
    assert.match(html, /Morning &#60;digest&#62;/);
    assert.match(html, /<a href="https:\/\/example\.com\/rates" rel="noreferrer noopener">Rates held &#60;again&#62;<\/a>/);
    assert.match(
      html,
      new RegExp(`<form class="react" method="post" action="/briefs/${brief.id}/react"><input type="hidden" name="itemKey" value="rates">`),
    );
    assert.match(html, /<button class="quiet" name="reaction" value="skipped">Skip/);
    assert.match(html, /One brief came in today\./);
    assert.doesNotMatch(html, /<script|<digest>/);
  });

  await t.test("a reaction from another site is refused, and a bad one is explained on the brief", async () => {
    const forged = await w.request(`/briefs/${brief.id}/react`, {
      method: "POST",
      headers: { ...form, cookie, origin: "https://evil.example" },
      body: new URLSearchParams({ reaction: "more" }).toString(),
    });
    assert.equal(forged.status, 403);
    const bad = await w.request(`/briefs/${brief.id}/react`, {
      method: "POST",
      headers: { ...form, cookie, origin },
      body: new URLSearchParams({ reaction: "love" }).toString(),
    });
    assert.equal(bad.status, 400);
    assert.match(await bad.text(), /role="alert"><strong>Problem:<\/strong> Choose a reaction\./);
  });

  await t.test("more on an item writes an interest memory in self and confirms on the page", async () => {
    const reacted = await w.request(`/briefs/${brief.id}/react`, {
      method: "POST",
      headers: { ...form, cookie, origin },
      body: new URLSearchParams({ reaction: "more", itemKey: "rates" }).toString(),
      redirect: "manual",
    });
    assert.equal(reacted.status, 303);
    assert.equal(reacted.headers.get("location"), "/?done=reacted-more#briefs");
    const landed = await page("/?done=reacted-more");
    assert.match(landed, /Noted: more like this\./);
    assert.match(landed, /<h2 id="briefs"/);
    const { memories } = listMemories.output.parse(
      await (await w.request("/v1/mirror/memories?namespaces=self", { headers: { authorization: `Bearer ${kit}` } })).json(),
    );
    assert.equal(required(memories.find((m) => m.type === "interest")).namespace, "self");
  });

  await t.test("signed out, a reaction goes to the login page", async () => {
    const out = await w.request(`/briefs/${brief.id}/react`, {
      method: "POST",
      headers: { ...form, origin },
      body: new URLSearchParams({ reaction: "more" }).toString(),
      redirect: "manual",
    });
    assert.equal(out.status, 303);
    assert.equal(out.headers.get("location"), "/login");
  });
});
