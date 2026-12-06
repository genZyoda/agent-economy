// The approval page at `/`, in the real Worker: sign-in with the owner key,
// runs waiting with an answer box, the inbox in readable form (with the
// memory as it is now and a warning when it changed), deciding through plain
// forms with the version check, health numbers with overdue departments, and
// the protections around all of it. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { origin, schema, startWorker, type TestWorker } from "../support/worker-harness.ts";
import { required } from "../support/json.ts";
import { proposeChange, remember, reportRun, updateMemory } from "../../worker/src/services/mirror.ts";
import type { Json } from "../../worker/src/repositories/idempotency.ts";

const form = { "content-type": "application/x-www-form-urlencoded" };

async function agent(w: TestWorker) {
  const token = (await w.kitToken()).accessToken;
  return async (method: string, path: string, body?: Json) => {
    const response = await w.request(path, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return response.json();
  };
}

test("signing in to the approval page", async () => {
  const w = await startWorker();
  try {
    const anonymous = await w.request("/");
    assert.equal(anonymous.status, 303);
    assert.equal(anonymous.headers.get("location"), "/login");

    const page = await w.request("/login");
    assert.equal(page.status, 200);
    const csp = required(page.headers.get("content-security-policy"));
    assert.match(csp, /default-src 'none'/);
    assert.doesNotMatch(csp, /script-src/);
    assert.equal(page.headers.get("x-frame-options"), "DENY");
    const html = await page.text();
    assert.match(html, /<input type="password" name="key"/);
    assert.doesNotMatch(html, /<script/i);

    assert.equal((await w.login("not-the-owner-key-0123456789")).status, 401);
    // Form posts must come from this Worker's own page.
    const noOrigin = await w.request("/login", {
      method: "POST",
      headers: form,
      body: new URLSearchParams({ key: w.ownerKey }).toString(),
    });
    assert.equal(noOrigin.status, 403);
    const foreign = await w.request("/login", {
      method: "POST",
      headers: { ...form, origin: "https://evil.example" },
      body: new URLSearchParams({ key: w.ownerKey }).toString(),
    });
    assert.equal(foreign.status, 403);
    assert.equal(await w.db.$count(schema.sessions), 0);

    const signedIn = await w.login();
    assert.equal(signedIn.status, 303);
    assert.equal(signedIn.headers.get("location"), "/");
    const setCookie = required(signedIn.headers.get("set-cookie"));
    for (const flag of [/^ae_session=[a-f0-9]{64};/, /HttpOnly/, /SameSite=Lax/, /Path=\//, /Max-Age=2592000/])
      assert.match(setCookie, flag);
    const cookie = w.cookie(signedIn);
    assert.equal((await w.request("/", { headers: { cookie } })).status, 200);
    // Signed in, the login page goes straight on.
    assert.equal((await w.request("/login", { headers: { cookie } })).headers.get("location"), "/");

    // Signing out needs the Origin too, and ends the session.
    assert.equal((await w.request("/logout", { method: "POST", headers: { cookie } })).status, 403);
    const out = await w.request("/logout", { method: "POST", headers: { cookie, origin } });
    assert.equal(out.status, 303);
    assert.match(required(out.headers.get("set-cookie")), /Max-Age=0/);
    assert.equal((await w.request("/", { headers: { cookie } })).headers.get("location"), "/login");
  } finally {
    await w.dispose();
  }
});

test("the approval page shows what needs the owner and decides through the existing operations", async (t) => {
  const w = await startWorker();
  try {
    const cookie = await w.ownerCookie();
    const call = await agent(w);
    const view = async () => {
      const response = await w.request("/", { headers: { cookie } });
      assert.equal(response.status, 200);
      return response.text();
    };
    const post = (path: string, fields: Record<string, string>, headers: Record<string, string> = { origin }) =>
      w.request(path, { method: "POST", headers: { cookie, ...form, ...headers }, body: new URLSearchParams(fields).toString() });

    // A department with a schedule that last ran long ago, and one that never ran.
    const seeded = await w.request("/v1/owner/seed", {
      method: "POST",
      headers: w.ownerHeaders(),
      body: JSON.stringify({
        persona: [],
        agents: [
          { name: "research", description: "Finds sources.", prompt: "You are research.", cadenceHours: 24 },
          { name: "writing", description: "Drafts.", prompt: "You are writing.", cadenceHours: 168 },
        ],
      }),
    });
    assert.equal(seeded.status, 200);
    const old = new Date(Date.now() - 3 * 86400 * 1000).toISOString();
    await w.db
      .insert(schema.mirrorRuns)
      .values({ ownerId: "owner", id: "old-run", agent: "research", status: "done", startedAt: old, updatedAt: old });

    const waiting = reportRun.output.parse(
      await call("POST", "/v1/mirror/runs", {
        agent: "editor",
        status: "needs_decision",
        summary: "Compared two sources.",
        needsDecision: "Which source should lead <the summary>?",
      }),
    ).run;
    const newMemory = proposeChange.output.parse(
      await call("POST", "/v1/mirror/inbox", {
        kind: "memory",
        namespace: "global",
        payload: { type: "rule", body: "Prefer <b>plain</b> words & short sentences.", pinned: true },
        reason: "Said twice this week.",
      }),
    ).item;
    const plain = required(
      remember.output.parse(
        await call("POST", "/v1/mirror/memories", { namespace: "repo:editor", type: "fact", body: "Uses a synthetic editor." }),
      ).memory,
    );
    const pin = required(
      updateMemory.output.parse(await call("PATCH", `/v1/mirror/memories/${plain.id}`, { pinned: true, expectedVersion: plain.version }))
        .proposal,
    );

    await t.test("runs, the inbox and health render readably and escaped", async () => {
      const html = await view();
      assert.doesNotMatch(html, /<script/i);
      // Needs you: the question, the summary and an answer box per run.
      assert.match(html, /Needs you <span class="muted">\(1\)<\/span>/);
      assert.match(html, /Which source should lead &#60;the summary&#62;\?/);
      assert.match(html, /Compared two sources\./);
      assert.match(html, new RegExp(`action="/runs/${waiting.id}/decision"`));
      assert.match(html, /<textarea name="decision"[^>]*required/);
      // Inbox: titles, kinds, the proposed text escaped, why and who.
      assert.match(html, /Inbox <span class="muted">\(2\)<\/span>/);
      assert.match(html, /<h3 id="inbox-[^"]+">Remember for every agent, in every session<\/h3>/);
      assert.match(html, /Prefer &#60;b&#62;plain&#60;\/b&#62; words &#38; short sentences\./);
      assert.match(html, /Said twice this week\./);
      // Where it came from in human terms; the caller string only behind the details toggle.
      assert.match(html, /From an agent on synthetic-laptop/);
      assert.match(
        html,
        /<details class="more"><summary>Details<\/summary>[\s\S]*?<dt>Proposed by<\/dt><dd>assistant:kit:synthetic-laptop/,
      );
      // A pin shows the memory as it is now.
      assert.match(html, /Load a memory for the editor codebase in every session/);
      assert.match(html, /<span class="label">Now<\/span><p class="text">Uses a synthetic editor\.<\/p>/);
      assert.match(html, new RegExp(`action="/inbox/${pin.id}/decision"`));
      // Health: the week's numbers and the departments off schedule.
      assert.match(html, /Repeat corrections/);
      assert.match(html, /Approval rate/);
      assert.match(html, /<dt>Waiting in inbox<\/dt><dd>2<\/dd>/);
      assert.match(html, /<dt>Open decisions<\/dt><dd>1<\/dd>/);
      assert.match(html, /Overdue<\/span> <strong>research · scheduled<\/strong>/);
      assert.match(html, /Not run yet<\/span> <strong>writing · scheduled<\/strong>/);
    });

    await t.test("a decision without this site's Origin is refused and changes nothing", async () => {
      assert.equal((await post(`/inbox/${newMemory.id}/decision`, { decision: "approve" }, {})).status, 403);
      assert.equal((await post(`/runs/${waiting.id}/decision`, { decision: "A" }, {})).status, 403);
      const [item] = await w.db.select().from(schema.mirrorInbox).where(eq(schema.mirrorInbox.id, newMemory.id));
      assert.equal(required(item).status, "pending");
    });

    await t.test("approving applies the change and leaves the page", async () => {
      const approved = await post(`/inbox/${newMemory.id}/decision`, { decision: "approve", note: "Yes, keep it." });
      assert.equal(approved.status, 303);
      // Nothing followed it in the list, so the result lands at the end of the inbox, where the card was.
      assert.equal(approved.headers.get("location"), "/?done=approved&at=inbox%3A#done");
      const [item] = await w.db.select().from(schema.mirrorInbox).where(eq(schema.mirrorInbox.id, newMemory.id));
      assert.equal(required(item).status, "approved");
      assert.equal(required(item).decisionNote, "Yes, keep it.");
      const created = await w.db
        .select()
        .from(schema.mirrorMemories)
        .where(eq(schema.mirrorMemories.id, required(required(item).resultId)));
      assert.equal(required(created[0]).pinned, true);
      const html = await (await w.request(required(approved.headers.get("location")), { headers: { cookie } })).text();
      // The result shows in the inbox, as one line the redirect scrolls to, not as a banner over the page.
      assert.match(html, /<h2 id="inbox">[^]*?<p class="landed" id="done" role="status">Approved ✓ The change is applied\.<\/p>/);
      assert.doesNotMatch(html, /class="notice ok"/);
      // The sections a decision returns to are on the page.
      for (const id of ["inbox", "needs-you", "connections"]) assert.match(html, new RegExp(`<h2 id="${id}"`));
      assert.doesNotMatch(html, new RegExp(`/inbox/${newMemory.id}/decision`));
    });

    await t.test("a memory that changed after proposing is flagged, and approving it is refused with the note kept", async () => {
      // The words change after the owner was shown them.
      await call("PATCH", `/v1/mirror/memories/${plain.id}`, { body: "Uses a different editor.", expectedVersion: plain.version });
      const html = await view();
      assert.match(html, /This memory changed after it was proposed, so approving will be refused\./);
      assert.match(html, /<span class="label">When proposed<\/span><p class="text">Uses a synthetic editor\.<\/p>/);
      assert.match(html, /<span class="label">Now<\/span><p class="text">Uses a different editor\.<\/p>/);
      const refused = await post(`/inbox/${pin.id}/decision`, { decision: "approve", note: "Keep my words" });
      assert.equal(refused.status, 409);
      const page = await refused.text();
      assert.match(page, /role="alert"/);
      assert.match(page, /changed after it was proposed/);
      assert.match(page, /Reload/);
      assert.match(page, /<textarea name="note"[^>]*>Keep my words<\/textarea>/);
      const [memory] = await w.db.select().from(schema.mirrorMemories).where(eq(schema.mirrorMemories.id, plain.id));
      assert.equal(required(memory).pinned, false);
      assert.equal(
        (await post(`/inbox/${pin.id}/decision`, { decision: "reject", next: "later-card" })).headers.get("location"),
        "/?done=rejected&at=inbox%3Alater-card#done",
      );
    });

    await t.test("an answer to a question that changed after the page loaded is refused, with the answer kept", async () => {
      const html = await view();
      const shown = required(/name="updatedAt" value="([^"]+)"/.exec(html))[1];
      assert.equal(shown, waiting.updatedAt);
      // The agent rewrites its question while the owner is typing.
      await call("POST", "/v1/mirror/runs", {
        id: waiting.id,
        agent: waiting.agent,
        status: "needs_decision",
        needsDecision: "Actually: should we drop the secondary source entirely?",
      });
      const refused = await post(`/runs/${waiting.id}/decision`, { decision: "Lead with the primary source.", updatedAt: shown });
      assert.equal(refused.status, 409);
      const page = await refused.text();
      assert.match(
        page,
        /This question changed after the page loaded, so your answer wasn&#39;t sent|This question changed after the page loaded/,
      );
      assert.match(page, /drop the secondary source entirely/);
      assert.match(page, /<textarea name="decision"[^>]*>Lead with the primary source\.<\/textarea>/);
      const [run] = await w.db.select().from(schema.mirrorRuns).where(eq(schema.mirrorRuns.id, waiting.id));
      assert.equal(required(run).decision, "");
    });

    await t.test("answering a run records the decision and clears it from the page", async () => {
      const current = required(/name="updatedAt" value="([^"]+)"/.exec(await view()))[1];
      const empty = await post(`/runs/${waiting.id}/decision`, { decision: "   ", updatedAt: current });
      assert.equal(empty.status, 400);
      const answered = await post(`/runs/${waiting.id}/decision`, { decision: "Lead with the primary source.", updatedAt: current });
      assert.equal(answered.headers.get("location"), "/?done=answered&at=run%3A#done");
      const [run] = await w.db.select().from(schema.mirrorRuns).where(eq(schema.mirrorRuns.id, waiting.id));
      assert.equal(required(run).decision, "Lead with the primary source.");
      const html = await (await w.request(required(answered.headers.get("location")), { headers: { cookie } })).text();
      assert.match(html, /<h2 id="needs-you">[^]*?<p class="landed" id="done" role="status">Answer sent ✓[^]*?Nothing is waiting on you\./);
      assert.match(html, /No proposals to decide\./);
    });

    await t.test("unknown items and bad choices are explained, not applied", async () => {
      assert.equal((await post("/inbox/no-such-item/decision", { decision: "approve" })).status, 404);
      assert.equal((await post("/inbox/no-such-item/decision", { decision: "maybe" })).status, 400);
    });
  } finally {
    await w.dispose();
  }
});

test("the Connections section lists kit tokens and connectors, each with a Revoke button", async () => {
  const w = await startWorker();
  try {
    const kit = (await w.kitToken("synthetic-laptop")).accessToken;
    const cookie = await w.ownerCookie();
    const html = await (await w.request("/", { headers: { cookie } })).text();
    assert.match(html, /<h2 id="connections">Connections <span class="muted">\(1\)<\/span>/);
    assert.match(html, /<span class="tag">Kit token<\/span><h3[^>]*>Kit on synthetic-laptop<\/h3>/);
    const [row] = await w.db.select().from(schema.kitTokens);
    const id = required(row).id;
    assert.match(html, new RegExp(`<form method="post" action="/connections/${id}/revoke">`));

    const revoke = (headers: Record<string, string>) =>
      w.request(`/connections/${id}/revoke`, { method: "POST", headers: { ...form, ...headers }, body: "" });
    // The same protections as every other form: this site's Origin and the session.
    assert.equal((await revoke({ cookie })).status, 403);
    assert.equal((await revoke({ cookie, origin: "https://evil.example" })).status, 403);
    assert.equal((await revoke({ origin })).headers.get("location"), "/login");
    const bearer = { authorization: `Bearer ${kit}` };
    assert.equal((await w.request("/v1/mirror/context", { headers: bearer })).status, 200, "still connected");

    const done = await revoke({ cookie, origin });
    assert.equal(done.status, 303);
    assert.equal(done.headers.get("location"), "/?done=revoked&at=connection%3A#done");
    assert.equal((await w.request("/v1/mirror/context", { headers: bearer })).status, 401, "revoked at once");
    const after = await (await w.request(required(done.headers.get("location")), { headers: { cookie } })).text();
    assert.match(
      after,
      /<h2 id="connections">[^]*?<p class="landed" id="done" role="status">Revoked\. It can no longer reach the Mirror\./,
    );
    assert.match(after, /Nothing is connected\./);
    // Revoking again explains instead of failing silently.
    const again = await revoke({ cookie, origin });
    assert.equal(again.status, 404);
    assert.match(await again.text(), /role="alert"/);
  } finally {
    await w.dispose();
  }
});
