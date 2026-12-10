// The owner page at `/`, in the real Worker: sign-in with the owner key, the
// page's shell under its strict CSP, what it reads (GET /v1/pages/front: runs
// waiting with their question under Needs you; GET /v1/pages/more: the inbox
// in readable form with the memory as it is now and a warning when it
// changed, health numbers with overdue departments), deciding through the
// session-only /v1 operations with the version check, and the protections
// around all of it. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { addDepartments, origin, schema, startWorker, type TestWorker } from "../support/worker-harness.ts";
import { frontPage, loadedValue, morePage, pagePost } from "../support/front-page.ts";
import type { FrontPageView } from "../../worker/src/models/front-page.ts";
import { z } from "zod";
import { markdownPlain, type MdBlock, type MdInline } from "../../worker/src/models/markdown.ts";

/** What a reader sees of some Markdown blocks: their words. */
const words = (md: readonly MdBlock[]) => markdownPlain(md);
/** A question card's heading as words. */
const asked = (ask: MdInline[]) => words([{ kind: "paragraph", children: ask }]);
/** The runs waiting under Needs you. */
const runsOf = (view: FrontPageView) => view.needsYou.list.flatMap((row) => (row.kind === "run" ? [row] : []));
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
    const shell = await w.request("/", { headers: { cookie } });
    assert.equal(shell.status, 200);
    // The page runs only the scripts this Worker serves: no inline script, no eval, no other origin, no framing.
    assert.equal(
      shell.headers.get("content-security-policy"),
      "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; " +
        "base-uri 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
    );
    assert.equal(shell.headers.get("x-frame-options"), "DENY");
    assert.equal(shell.headers.get("cache-control"), "private, no-store");
    const shellHtml = await shell.text();
    const scripts = [...shellHtml.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
    assert.equal(scripts.length, 1);
    const [, src] = required(/src="(\/assets\/[^"]+\.js)"/.exec(required(scripts[0])));
    assert.doesNotMatch(shellHtml, /<script\b[^>]*>[^<]/, "no inline script");
    const asset = await w.request(required(src));
    assert.equal(asset.status, 200);
    assert.match(required(asset.headers.get("content-type")), /^text\/javascript/);
    assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(asset.headers.get("x-content-type-options"), "nosniff");
    assert.equal((await w.request("/assets/no-such-file.js")).status, 404);
    assert.equal((await w.request("/assets/..%2Fwrangler.jsonc")).status, 404);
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
  const w = await startWorker({}, { memoryMode: "approve" });
  try {
    const cookie = await w.ownerCookie();
    const call = await agent(w);
    const post = (path: string, body: Record<string, string>, headers?: Record<string, string>) => pagePost(w, cookie, path, body, headers);
    const errorOf = async (response: { json(): Promise<unknown> }) =>
      z.object({ error: z.object({ code: z.string(), message: z.string() }) }).parse(await response.json()).error;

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
    await addDepartments(w.db, "editor");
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

    await t.test("the page reads runs, the inbox and health in words, as text the page escapes", async () => {
      const view = await frontPage(w, cookie);
      // Needs you: the question as the agent wrote it, the summary, and the version the answer is checked against.
      const [run] = runsOf(view);
      assert.equal(asked(required(run).ask), "Which source should lead <the summary>?");
      assert.equal(words(required(run).summary), "Compared two sources.");
      assert.equal(required(run).updatedAt, waiting.updatedAt);
      // The two memory proposals wait on More; Needs you points there, and More's link counts them.
      assert.deepEqual(
        view.needsYou.list.map((row) => row.kind),
        ["run", "proposals"],
      );
      assert.equal(view.more.links.find((link) => link.href === "/more#inbox")?.count, "2");
      const more = await morePage(w, cookie);
      // Inbox: titles, the proposed text as written, why and who.
      const cards = loadedValue(more.inbox.list);
      const memory = required(cards.find((card) => card.id === newMemory.id));
      assert.equal(memory.headline, "Remember for every agent, in every session");
      assert.ok(
        memory.blocks.some((block) => block.kind === "quote" && words(block.md) === "Prefer <b>plain</b> words & short sentences."),
      );
      assert.equal(words(memory.reason), "Said twice this week.");
      // Where it came from in human terms; the caller string only in the details.
      assert.match(memory.source, /From an agent on synthetic-laptop/);
      assert.doesNotMatch(memory.source, /assistant:kit/);
      assert.ok(
        memory.details.some(
          (row) => row.name === "Proposed by" && row.parts.some((p) => p.text.startsWith("assistant:kit:synthetic-laptop")),
        ),
      );
      // A pin shows the memory as it is now.
      const pinCard = required(cards.find((card) => card.id === pin.id));
      assert.equal(pinCard.headline, "Load a memory for the editor codebase in every session");
      assert.ok(
        pinCard.blocks.some((block) => block.kind === "text" && block.label === "Now" && words(block.md) === "Uses a synthetic editor."),
      );
      // Health: the week's numbers and the departments off schedule.
      const health = loadedValue(more.health);
      const stat = (name: string) => health.stats.find((s) => s.name === name)?.value;
      assert.ok(stat("Repeat corrections") !== undefined);
      assert.ok(stat("Approval rate") !== undefined);
      assert.equal(stat("Waiting in inbox"), "2");
      assert.equal(stat("Open decisions"), "1");
      assert.ok(health.flagged.some((f) => f.overdue && f.name === "research · scheduled"));
      assert.ok(health.flagged.some((f) => !f.overdue && f.name === "writing · scheduled"));
    });

    await t.test("reading either page takes the session; a token or key can't read it", async () => {
      const kit = (await w.kitToken("synthetic-reader")).accessToken;
      for (const path of ["/v1/pages/front", "/v1/pages/more"]) {
        assert.equal((await w.request(path)).status, 401, path);
        assert.equal((await w.request(path, { headers: { authorization: `Bearer ${kit}` } })).status, 401, path);
        assert.equal((await w.request(path, { headers: { cookie, authorization: `Bearer ${kit}` } })).status, 401, path);
        assert.equal((await w.request(path, { headers: { authorization: `Owner ${w.ownerKey}` } })).status, 401, path);
      }
    });

    await t.test("a decision without this site's Origin, or from a token, is refused and changes nothing", async () => {
      assert.equal((await post(`/v1/mirror/inbox/${newMemory.id}/decision`, { decision: "approve" }, {})).status, 403);
      assert.equal(
        (await post(`/v1/mirror/inbox/${newMemory.id}/decision`, { decision: "approve" }, { origin: "https://evil.example" })).status,
        403,
      );
      assert.equal(
        (await post(`/v1/mirror/runs/${waiting.id}/decision`, { decision: "A", expectedUpdatedAt: waiting.updatedAt }, {})).status,
        403,
      );
      const kit = (await w.kitToken("synthetic-decider")).accessToken;
      const asAgent = await w.request(`/v1/mirror/inbox/${newMemory.id}/decision`, {
        method: "POST",
        headers: { authorization: `Bearer ${kit}`, "content-type": "application/json", origin },
        body: JSON.stringify({ decision: "approve" }),
      });
      assert.ok(asAgent.status === 401 || asAgent.status === 403, `a kit token can't decide (${asAgent.status})`);
      const [item] = await w.db.select().from(schema.mirrorInbox).where(eq(schema.mirrorInbox.id, newMemory.id));
      assert.equal(required(item).status, "pending");
    });

    await t.test("approving applies the change, and the page no longer offers it", async () => {
      const approved = await post(`/v1/mirror/inbox/${newMemory.id}/decision`, { decision: "approve", note: "Yes, keep it." });
      assert.equal(approved.status, 200);
      const [item] = await w.db.select().from(schema.mirrorInbox).where(eq(schema.mirrorInbox.id, newMemory.id));
      assert.equal(required(item).status, "approved");
      assert.equal(required(item).decisionNote, "Yes, keep it.");
      const created = await w.db
        .select()
        .from(schema.mirrorMemories)
        .where(eq(schema.mirrorMemories.id, required(required(item).resultId)));
      assert.equal(required(created[0]).pinned, true);
      assert.ok(!loadedValue((await morePage(w, cookie)).inbox.list).some((card) => card.id === newMemory.id));
    });

    await t.test("a memory that changed after proposing is flagged, and approving it is refused in words", async () => {
      // The words change after the owner was shown them.
      await call("PATCH", `/v1/mirror/memories/${plain.id}`, { body: "Uses a different editor.", expectedVersion: plain.version });
      const card = required(loadedValue((await morePage(w, cookie)).inbox.list).find((c) => c.id === pin.id));
      const texts = card.blocks.map(
        (block) => ("label" in block ? `${block.label}: ` : "") + ("md" in block ? words(block.md) : "text" in block ? block.text : ""),
      );
      assert.ok(
        texts.some((text) => text.startsWith("This memory changed after it was proposed, so approving will be refused.")),
        texts.join("\n"),
      );
      assert.ok(texts.includes("When proposed: Uses a synthetic editor."));
      assert.ok(texts.includes("Now: Uses a different editor."));
      const refused = await post(`/v1/mirror/inbox/${pin.id}/decision`, { decision: "approve", note: "Keep my words" });
      assert.equal(refused.status, 409);
      assert.match((await errorOf(refused)).message, /changed after it was proposed/);
      const [memory] = await w.db.select().from(schema.mirrorMemories).where(eq(schema.mirrorMemories.id, plain.id));
      assert.equal(required(memory).pinned, false);
      assert.equal((await post(`/v1/mirror/inbox/${pin.id}/decision`, { decision: "reject" })).status, 200);
    });

    await t.test("an answer to a question that changed after the page loaded is refused, and nothing is recorded", async () => {
      const shown = required(runsOf(await frontPage(w, cookie))[0]).updatedAt;
      assert.equal(shown, waiting.updatedAt);
      // The agent rewrites its question while the owner is typing.
      await call("POST", "/v1/mirror/runs", {
        id: waiting.id,
        agent: waiting.agent,
        status: "needs_decision",
        needsDecision: "Actually: should we drop the secondary source entirely?",
      });
      const refused = await post(`/v1/mirror/runs/${waiting.id}/decision`, {
        decision: "Lead with the primary source.",
        expectedUpdatedAt: shown,
      });
      assert.equal(refused.status, 409);
      assert.match((await errorOf(refused)).message, /This question changed after the page loaded/);
      const [run] = await w.db.select().from(schema.mirrorRuns).where(eq(schema.mirrorRuns.id, waiting.id));
      assert.equal(required(run).decision, "");
      const again = required(runsOf(await frontPage(w, cookie))[0]);
      assert.match(`${asked(again.ask)} ${words(again.askMore)}`, /drop the secondary source entirely/);
    });

    await t.test("answering a run records the decision and clears it from the page", async () => {
      const current = required(runsOf(await frontPage(w, cookie))[0]).updatedAt;
      const empty = await post(`/v1/mirror/runs/${waiting.id}/decision`, { decision: "   ", expectedUpdatedAt: current });
      assert.equal(empty.status, 400);
      const answered = await post(`/v1/mirror/runs/${waiting.id}/decision`, {
        decision: "Lead with the primary source.",
        expectedUpdatedAt: current,
      });
      assert.equal(answered.status, 200);
      const [run] = await w.db.select().from(schema.mirrorRuns).where(eq(schema.mirrorRuns.id, waiting.id));
      assert.equal(required(run).decision, "Lead with the primary source.");
      assert.deepEqual((await frontPage(w, cookie)).needsYou.list, []);
      assert.deepEqual(loadedValue((await morePage(w, cookie)).inbox.list), []);
    });

    await t.test("unknown items and bad choices are explained, not applied", async () => {
      assert.equal((await post("/v1/mirror/inbox/no-such-item/decision", { decision: "approve" })).status, 404);
      assert.equal((await post("/v1/mirror/inbox/no-such-item/decision", { decision: "maybe" })).status, 400);
    });
  } finally {
    await w.dispose();
  }
});

test("the Connections section lists kit tokens and connectors, each revocable from the page", async () => {
  const w = await startWorker();
  try {
    const kit = (await w.kitToken("synthetic-laptop")).accessToken;
    const cookie = await w.ownerCookie();
    const [card] = loadedValue((await morePage(w, cookie)).connections);
    assert.equal(required(card).kind, "Kit token");
    assert.equal(required(card).name, "Kit on synthetic-laptop");
    const [row] = await w.db.select().from(schema.kitTokens);
    const id = required(row).id;
    assert.equal(required(card).id, id);

    const revoke = (headers: Record<string, string>) =>
      w.request(`/v1/connections/${id}/revoke`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: "{}",
      });
    // The same protections as every other write: this site's Origin and the session.
    assert.equal((await revoke({ cookie })).status, 403);
    assert.equal((await revoke({ cookie, origin: "https://evil.example" })).status, 403);
    assert.equal((await revoke({ origin })).status, 401);
    const bearer = { authorization: `Bearer ${kit}` };
    assert.equal((await w.request("/v1/mirror/context", { headers: bearer })).status, 200, "still connected");

    assert.equal((await revoke({ cookie, origin })).status, 200);
    assert.equal((await w.request("/v1/mirror/context", { headers: bearer })).status, 401, "revoked at once");
    assert.deepEqual(loadedValue((await morePage(w, cookie)).connections), []);
    // Revoking again explains instead of failing silently.
    const again = await revoke({ cookie, origin });
    assert.equal(again.status, 404);
  } finally {
    await w.dispose();
  }
});
