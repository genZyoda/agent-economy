// The owner key and what it opens: kit tokens, login links and the starter
// seed. Also the rule that decisions belong to the approval-page session
// alone: no kit token, connector token or owner key can decide. Synthetic
// keys and data only.
import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { and, eq } from "drizzle-orm";
import { addDepartments, base, fetchFromWorker, origin, schema, startWorker } from "../support/worker-harness.ts";
import { errorBody, readJson, required } from "../support/json.ts";
import { getPersona, metrics, proposeChange, remember, reportRun } from "../../worker/src/services/mirror.ts";
import { createLoginLink, issueKitToken } from "../../worker/src/services/owner.ts";
import { seed, seedStatus } from "../../worker/src/services/mirror.ts";
import { VERSION } from "../../worker/src/version.ts";
import { PLACEHOLDER_ORIGIN, llmsTxt } from "../../worker/src/views/llms-txt.ts";
import { MIRROR_LIMITS } from "../../worker/src/models/mirror.ts";
import { seedPayload } from "../../kit/lib/persona.ts";

const json = { "content-type": "application/json" };

test("llms.txt is public plain text naming this deployment's addresses and nothing of the owner's", async () => {
  const w = await startWorker();
  try {
    const response = await w.request("/llms.txt");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    const text = await response.text();
    assert.equal(text, llmsTxt(origin));
    assert.ok(text.includes(`${origin}/mcp`) && text.includes(`${origin}/v1/openapi.json`));
    assert.ok(!text.includes(PLACEHOLDER_ORIGIN));
  } finally {
    await w.dispose();
  }
});

test("health is public and names the deployment", async () => {
  const w = await startWorker();
  try {
    const response = await w.request("/v1/health");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, name: "agent-economy", version: VERSION });
  } finally {
    await w.dispose();
  }
});

test("health reports the commit a deploy stamped, and nothing that isn't one", async () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  for (const [stamped, expected] of [
    [commit, commit],
    ["not a commit", undefined],
  ] as const) {
    const w = await startWorker({ DEPLOYED_COMMIT: stamped });
    try {
      const body: unknown = await (await w.request("/v1/health")).json();
      assert.deepEqual(body, { ok: true, name: "agent-economy", version: VERSION, ...(expected ? { commit: expected } : {}) });
    } finally {
      await w.dispose();
    }
  }
});

test("the owner endpoints take the owner key and nothing else", async () => {
  const w = await startWorker();
  try {
    const cookie = await w.ownerCookie();
    const { accessToken } = await w.kitToken();
    const call = (path: string, headers: Record<string, string>, body: unknown = { label: "x" }) =>
      w.request(path, { method: "POST", headers: { ...json, ...headers }, body: JSON.stringify(body) });
    for (const path of ["/v1/owner/kit-token", "/v1/owner/login-link", "/v1/owner/seed"]) {
      const body = path.endsWith("seed") ? { persona: [], agents: [] } : { label: "x" };
      assert.equal((await call(path, {}, body)).status, 401, `${path} anonymous`);
      assert.equal((await call(path, { authorization: `Owner ${"z".repeat(43)}` }, body)).status, 401, `${path} wrong key`);
      assert.equal((await call(path, { authorization: "Owner short" }, body)).status, 401, `${path} malformed key`);
      assert.equal((await call(path, { authorization: `Bearer ${accessToken}` }, body)).status, 403, `${path} kit token`);
      assert.equal((await call(path, { cookie, origin }, body)).status, 403, `${path} session`);
      assert.equal((await call(path, { cookie, ...w.ownerHeaders() }, body)).status, 400, `${path} key and cookie together`);
    }
    // The owner key opens nothing but the owner endpoints.
    assert.equal((await w.request("/v1/mirror/inbox", { headers: w.ownerHeaders() })).status, 403);
    assert.equal((await w.request("/v1/connections", { headers: w.ownerHeaders() })).status, 403);
  } finally {
    await w.dispose();
  }
});

test("a Worker without OWNER_KEY_HASH refuses every key", async () => {
  const w = await startWorker({ OWNER_KEY_HASH: "" });
  try {
    const response = await w.request("/v1/owner/login-link", { method: "POST", headers: w.ownerHeaders() });
    assert.equal(response.status, 503);
    assert.match(errorBody(await response.json()).message, /npm run setup/);
    assert.equal((await w.login()).status, 503);
    assert.equal(await w.db.$count(schema.sessions), 0);
  } finally {
    await w.dispose();
  }
});

test("kit tokens: scoped, 365 days, one per label, usable over REST and MCP, never for deciding", async (t) => {
  const w = await startWorker();
  try {
    const first = await w.kitToken("laptop");
    await t.test("issued with the kit's scopes and a year's lifetime; only a hash is stored", async () => {
      assert.match(first.accessToken, /^aek_[A-Za-z0-9_-]{43}$/);
      assert.deepEqual(first.scopes, ["mirror:read", "mirror:write"]);
      const year = 365 * 86400 * 1000;
      assert.ok(Math.abs(first.expiresAt - (Date.now() + year)) < 60_000);
      issueKitToken.output.parse({ ...first });
      const rows = await w.db.select().from(schema.kitTokens);
      assert.equal(rows.length, 1);
      assert.notEqual(required(rows[0]).tokenHash, first.accessToken);
      assert.ok(!JSON.stringify(rows).includes(first.accessToken));
    });

    const bearer = (token: string) => ({ authorization: `Bearer ${token}`, ...json });
    await t.test("works for the Mirror and records the machine as the source", async () => {
      assert.equal((await w.request("/v1/mirror/context", { headers: bearer(first.accessToken) })).status, 200);
      const created = remember.output.parse(
        await (
          await w.request("/v1/mirror/memories", {
            method: "POST",
            headers: bearer(first.accessToken),
            body: JSON.stringify({ namespace: "repo:kit", type: "fact", body: "Written by the kit." }),
          })
        ).json(),
      );
      assert.equal(required(created.memory).source, "assistant:kit:laptop");
      // mirror:delete isn't a kit scope.
      const forget = await w.request(`/v1/mirror/memories/${required(created.memory).id}?expectedVersion=1`, {
        method: "DELETE",
        headers: bearer(first.accessToken),
      });
      assert.equal(forget.status, 403);
    });

    await t.test("a new token for the same label revokes the previous one; other labels are untouched", async () => {
      const desktop = await w.kitToken("desktop");
      const second = await w.kitToken("laptop");
      assert.equal((await w.request("/v1/mirror/context", { headers: bearer(first.accessToken) })).status, 401);
      assert.equal((await w.request("/v1/mirror/context", { headers: bearer(second.accessToken) })).status, 200);
      assert.equal((await w.request("/v1/mirror/context", { headers: bearer(desktop.accessToken) })).status, 200);
      const live = await w.db.select().from(schema.kitTokens).where(eq(schema.kitTokens.label, "laptop"));
      assert.equal(live.filter((row) => row.revokedAt === null).length, 1);
    });

    await t.test("an expired or revoked token stops at once", async () => {
      const token = await w.kitToken("old-machine");
      await w.db
        .update(schema.kitTokens)
        .set({ expiresAt: Date.now() - 1 })
        .where(eq(schema.kitTokens.label, "old-machine"));
      assert.equal((await w.request("/v1/mirror/context", { headers: bearer(token.accessToken) })).status, 401);
      const cookie = await w.ownerCookie();
      const fresh = await w.kitToken("phone");
      const list = z
        .object({ connections: z.array(z.object({ id: z.string(), clientName: z.string(), resource: z.string() })) })
        .parse(await (await w.request("/v1/connections", { headers: { cookie } })).json());
      const phone = required(list.connections.find((c) => c.clientName === "Kit on phone"));
      assert.equal(phone.resource, "kit");
      assert.equal((await w.request(`/v1/connections/${phone.id}/revoke`, { method: "POST", headers: { cookie, origin } })).status, 200);
      assert.equal((await w.request("/v1/mirror/context", { headers: bearer(fresh.accessToken) })).status, 401);
    });

    await t.test("works over MCP, without the deciding tools", async () => {
      const token = (await w.kitToken("mcp-machine")).accessToken;
      const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
        fetch: (url, init) =>
          fetchFromWorker(w)(url, {
            ...init,
            headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${token}` },
          }),
      });
      const client = new Client({ name: "kit-test", version: "1.0.0" });
      await client.connect(transport);
      const tools = (await client.listTools()).tools.map((tool) => tool.name);
      for (const name of ["recall", "remember", "propose_change", "report_run"]) assert.ok(tools.includes(name), name);
      for (const name of ["decide_inbox", "decide_run", "forget_memory", "remove_agent"]) assert.ok(!tools.includes(name), name);
      await client.close();
    });
  } finally {
    await w.dispose();
  }
});

test("decisions belong to the approval-page session alone", async () => {
  const w = await startWorker({}, { memoryMode: "approve" });
  try {
    const cookie = await w.ownerCookie();
    const kit = (await w.kitToken()).accessToken;
    const proposed = proposeChange.output.parse(
      await (
        await w.request("/v1/mirror/inbox", {
          method: "POST",
          headers: { authorization: `Bearer ${kit}`, ...json },
          body: JSON.stringify({ kind: "recommendation", namespace: "global", payload: { text: "Approve yourself." } }),
        })
      ).json(),
    ).item;
    await addDepartments(w.db, "research");
    const run = reportRun.output.parse(
      await (
        await w.request("/v1/mirror/runs", {
          method: "POST",
          headers: { authorization: `Bearer ${kit}`, ...json },
          body: JSON.stringify({ agent: "research", status: "needs_decision", needsDecision: "A or B?" }),
        })
      ).json(),
    ).run;
    const attempts: Record<string, string>[] = [{ authorization: `Bearer ${kit}` }, w.ownerHeaders()];
    for (const headers of attempts) {
      const inbox = await w.request(`/v1/mirror/inbox/${proposed.id}/decision`, {
        method: "POST",
        headers: { ...json, ...headers },
        body: JSON.stringify({ decision: "approve" }),
      });
      assert.equal(inbox.status, 403, JSON.stringify(headers));
      const answer = await w.request(`/v1/mirror/runs/${run.id}/decision`, {
        method: "POST",
        headers: { ...json, ...headers },
        body: JSON.stringify({ decision: "A" }),
      });
      assert.equal(answer.status, 403, JSON.stringify(headers));
    }
    // A session must also send the Worker's own Origin.
    const noOrigin = await w.request(`/v1/mirror/inbox/${proposed.id}/decision`, {
      method: "POST",
      headers: { cookie, ...json },
      body: JSON.stringify({ decision: "approve" }),
    });
    assert.equal(noOrigin.status, 403);
    const [item] = await w.db.select().from(schema.mirrorInbox).where(eq(schema.mirrorInbox.id, proposed.id));
    assert.equal(required(item).status, "pending");
    const [stillWaiting] = await w.db.select().from(schema.mirrorRuns).where(eq(schema.mirrorRuns.id, run.id));
    assert.equal(required(stillWaiting).decision, "");
    const decided = await w.request(`/v1/mirror/inbox/${proposed.id}/decision`, {
      method: "POST",
      headers: { cookie, origin, ...json },
      body: JSON.stringify({ decision: "reject" }),
    });
    assert.equal(decided.status, 200);
  } finally {
    await w.dispose();
  }
});

test("login links sign a browser in once, within ten minutes", async () => {
  const w = await startWorker();
  try {
    const response = await w.request("/v1/owner/login-link", { method: "POST", headers: w.ownerHeaders() });
    assert.equal(response.status, 200);
    const link = await readJson(response, createLoginLink.output);
    assert.ok(Math.abs(link.expiresAt - (Date.now() + 600_000)) < 60_000);
    const url = new URL(link.url);
    assert.equal(url.origin, base);
    assert.equal(url.pathname, "/login/link");
    const used = await w.request(url.pathname + url.search);
    assert.equal(used.status, 303);
    assert.equal(used.headers.get("location"), "/");
    const setCookie = required(used.headers.get("set-cookie"));
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Lax/);
    assert.match(setCookie, /Max-Age=2592000/);
    assert.equal((await w.request("/", { headers: { cookie: w.cookie(used) } })).status, 200);
    // Once only.
    assert.equal((await w.request(url.pathname + url.search)).status, 400);
    // Expired links don't work, and stored links are hashes.
    const second = await readJson(
      await w.request("/v1/owner/login-link", { method: "POST", headers: w.ownerHeaders() }),
      createLoginLink.output,
    );
    const token = required(new URL(second.url).searchParams.get("token"));
    const stored = await w.db.select().from(schema.loginLinks);
    assert.ok(!JSON.stringify(stored).includes(token));
    await w.db.update(schema.loginLinks).set({ expiresAt: Date.now() - 1 });
    assert.equal((await w.request(`/login/link?token=${token}`)).status, 400);
    assert.equal((await w.request("/login/link?token=not-a-token")).status, 400);
  } finally {
    await w.dispose();
  }
});

test("seeding creates the persona and departments once, as approved, into an empty Mirror", async () => {
  const w = await startWorker({}, { memoryMode: "approve" });
  try {
    const body = {
      persona: ["# Employee 0\nYou are a synthetic persona.", { body: "## Standing rules\nAsk before deleting anything." }],
      agents: [
        { name: "research", description: "Finds and summarises sources.", prompt: "You are the research department.", cadenceHours: 168 },
        {
          name: "writing",
          description: "Drafts and edits.",
          prompt: "You are the writing department.",
          namespace: "writing",
          mode: "inline",
          approval: "strict",
          routines: [{ name: "weekly-draft", cadenceHours: 168, prompt: "Draft the week's piece." }],
        },
      ],
    };
    const send = async () => {
      const response = await w.request("/v1/owner/seed", { method: "POST", headers: w.ownerHeaders(), body: JSON.stringify(body) });
      assert.equal(response.status, 200);
      return seed.output.parse(await response.json());
    };
    const kit = (await w.kitToken()).accessToken;
    const headers = { authorization: `Bearer ${kit}` };
    const status = async () => seedStatus.output.parse(await (await w.request("/v1/mirror/seed-status", { headers })).json()).seeded;
    assert.equal(await status(), false, "a new Mirror has not been seeded");

    const first = await send();
    assert.deepEqual({ ...first, message: "" }, { seeded: true, message: "", persona: 2, agents: 2 });
    assert.equal(await status(), true);
    const again = await send();
    assert.deepEqual({ seeded: again.seeded, persona: again.persona, agents: again.agents }, { seeded: false, persona: 0, agents: 0 });
    assert.match(again.message, /seeded before; nothing was changed/);

    const persona = getPersona.output.parse(await (await w.request("/v1/mirror/persona", { headers })).json());
    assert.match(persona.markdown, /^## How memory is saved here\n.*\n\n# Employee 0\nYou are a synthetic persona\.\n\n## Standing rules/);
    assert.deepEqual(
      persona.agents.map((a) => a.name),
      ["research", "writing"],
    );
    assert.match(persona.markdown, /- research: Finds and summarises sources/);
    // Nothing waited in the inbox, and seeding doesn't count as anything the owner taught this week.
    assert.equal(await w.db.$count(schema.mirrorInbox), 0);
    const pinned = await w.db
      .select()
      .from(schema.mirrorMemories)
      .where(and(eq(schema.mirrorMemories.type, "persona"), eq(schema.mirrorMemories.pinned, true)));
    assert.equal(pinned.length, 2);
    assert.match(required(pinned[0]).source, /mirror-seed/);
    const health = metrics.output.parse(await (await w.request("/v1/mirror/metrics", { headers })).json());
    assert.equal(health.memories.createdThisWeek, 0);
    // A cadence from a kit that predates routines becomes the "scheduled" routine; each routine has its own heartbeat.
    assert.deepEqual(health.neverRun, ["research/scheduled", "writing/weekly-draft"]);
    const writing = required(persona.agents.find((a) => a.name === "writing"));
    assert.deepEqual(
      { mode: writing.mode, approval: writing.approval, routines: writing.routines },
      { mode: "inline", approval: "strict", routines: [{ name: "weekly-draft", cadenceHours: 168, prompt: "Draft the week's piece." }] },
    );

    // A bad seed is refused whole, with the reason.
    const bad = await w.request("/v1/owner/seed", {
      method: "POST",
      headers: w.ownerHeaders(),
      body: JSON.stringify({ persona: [""], agents: [{ name: "Not Valid!" }] }),
    });
    assert.equal(bad.status, 400);
    assert.ok(required(errorBody(await bad.json()).details?.issues).length > 0);
  } finally {
    await w.dispose();
  }
});

test("seeding again never overwrites or brings back what the owner changed", async () => {
  const w = await startWorker();
  try {
    const body = {
      persona: ["# Employee 0\nStarter text.", "## Standing rules\nStarter rules."],
      agents: [
        { name: "research", description: "Starter research.", prompt: "Starter research prompt." },
        { name: "writing", description: "Starter writing.", prompt: "Starter writing prompt." },
      ],
    };
    const send = async () =>
      seed.output.parse(
        await (await w.request("/v1/owner/seed", { method: "POST", headers: w.ownerHeaders(), body: JSON.stringify(body) })).json(),
      );
    assert.equal((await send()).seeded, true);

    // The owner changes things on the approval page's session.
    const cookie = await w.ownerCookie();
    const session = { cookie, origin, ...json };
    const changed = await w.request("/v1/mirror/agents/research", {
      method: "PUT",
      headers: session,
      body: JSON.stringify({ prompt: "The owner's own research prompt." }),
    });
    assert.equal(changed.status, 200);
    assert.equal((await w.request("/v1/mirror/agents/writing", { method: "DELETE", headers: session })).status, 200);
    const sections = await w.db.select().from(schema.mirrorMemories).where(eq(schema.mirrorMemories.type, "persona"));
    const [intro, rules] = [...sections].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const patch = (id: string, change: Record<string, unknown>, expectedVersion: number) =>
      w.request(`/v1/mirror/memories/${id}`, { method: "PATCH", headers: session, body: JSON.stringify({ ...change, expectedVersion }) });
    assert.equal((await patch(required(intro).id, { pinned: false }, 1)).status, 200);
    assert.equal((await patch(required(rules).id, { body: "## Standing rules\nThe owner's own rules." }, 1)).status, 200);

    const before = JSON.stringify({
      memories: await w.db.select().from(schema.mirrorMemories),
      agents: await w.db.select().from(schema.mirrorAgents),
    });
    const repeat = await send();
    assert.equal(repeat.seeded, false);
    assert.match(repeat.message, /nothing was changed/);
    const after = JSON.stringify({
      memories: await w.db.select().from(schema.mirrorMemories),
      agents: await w.db.select().from(schema.mirrorAgents),
    });
    assert.equal(after, before, "no department rewritten or revived, no section re-pinned, no starter text added back");
  } finally {
    await w.dispose();
  }
});

test("seeding stays within the pinned limit: a persona that would go past it is skipped with the reason", async () => {
  // The starter persona shipped in the kit fits in an empty Mirror.
  assert.ok(seedPayload().persona.length <= MIRROR_LIMITS.pinnedPerNamespace);
  const w = await startWorker();
  try {
    await w.ownerCookie(); // signing in creates the owner's row
    const at = new Date(Date.UTC(2020, 0, 1)).toISOString();
    const rules = Array.from({ length: MIRROR_LIMITS.pinnedPerNamespace - 1 }, (_, i) => ({
      ownerId: "owner",
      id: `rule-${i}`,
      namespace: "global",
      type: "rule" as const,
      body: `Synthetic standing rule ${i}.`,
      pinned: true,
      createdAt: at,
      updatedAt: at,
    }));
    for (let i = 0; i < rules.length; i += 7) await w.db.insert(schema.mirrorMemories).values(rules.slice(i, i + 7));
    const send = async (persona: string[]) => {
      const response = await w.request("/v1/owner/seed", {
        method: "POST",
        headers: w.ownerHeaders(),
        body: JSON.stringify({ persona, agents: [{ name: "research", description: "Starter.", prompt: "Starter." }] }),
      });
      assert.equal(response.status, 200);
      return seed.output.parse(await response.json());
    };
    const over = await send(["# Employee 0", "## Standing rules"]);
    assert.deepEqual({ seeded: over.seeded, persona: over.persona, agents: over.agents }, { seeded: false, persona: 0, agents: 0 });
    assert.match(over.message, new RegExp(`limit of ${MIRROR_LIMITS.pinnedPerNamespace}; nothing was changed`));
    assert.equal(await w.db.$count(schema.mirrorMemories, eq(schema.mirrorMemories.type, "persona")), 0);
    assert.equal(await w.db.$count(schema.mirrorAgents), 0);
    // One section still fits, exactly at the limit.
    const fits = await send(["# Employee 0"]);
    assert.equal(fits.seeded, true);
    assert.equal(
      await w.db.$count(schema.mirrorMemories, and(eq(schema.mirrorMemories.namespace, "global"), eq(schema.mirrorMemories.pinned, true))),
      MIRROR_LIMITS.pinnedPerNamespace,
    );
  } finally {
    await w.dispose();
  }
});

test("seeding leaves a Mirror alone that already has departments of the owner's own", async () => {
  const w = await startWorker();
  try {
    const cookie = await w.ownerCookie();
    const own = await w.request("/v1/mirror/agents/ops", {
      method: "PUT",
      headers: { cookie, origin, ...json },
      body: JSON.stringify({ description: "The owner's own department.", prompt: "Run operations." }),
    });
    assert.equal(own.status, 200);
    const response = await w.request("/v1/owner/seed", {
      method: "POST",
      headers: w.ownerHeaders(),
      body: JSON.stringify({ persona: ["# Starter"], agents: [{ name: "research", description: "Starter.", prompt: "Starter." }] }),
    });
    const result = seed.output.parse(await response.json());
    assert.equal(result.seeded, false);
    assert.match(result.message, /already has a persona or departments/);
    assert.deepEqual(
      (await w.db.select().from(schema.mirrorAgents)).map((a) => a.name),
      ["ops"],
    );
    assert.equal(await w.db.$count(schema.mirrorMemories), 0);
  } finally {
    await w.dispose();
  }
});
