// The memory mode, the history and Undo, in the real Worker: auto by default
// (an existing copy switched once, an owner's later approve choice kept), what
// applies at once and what the owner's opt-in approve mode holds back, undoing
// each kind of change, department definitions included (and being refused when
// it moved on), the owner's no dropping a second try, and no way in but the page
// session.
import test from "node:test";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { base, fetchFromWorker, origin, schema, startWorker } from "../support/worker-harness.ts";
import { grant } from "../support/grant.ts";
import { errorBody, required } from "../support/json.ts";
import { OWNER_ID } from "../../worker/src/env.ts";
import { frontPage, morePage } from "../support/front-page.ts";
import { executeOperation, type Actor } from "../../worker/src/ops/core.ts";
import { PERMISSIONS } from "../../worker/src/ops/permissions.ts";
import { idempotency, type Json } from "../../worker/src/repositories/idempotency.ts";
import { mirrorRepo, type MirrorRepo } from "../../worker/src/repositories/mirror.ts";
import { draftsRepo } from "../../worker/src/repositories/drafts.ts";
import { viewsRepo } from "../../worker/src/repositories/views.ts";
import { ownerAccessRepo } from "../../worker/src/repositories/owner-access.ts";
import { integrationsRepo } from "../../worker/src/repositories/integrations.ts";
import { coverageRepo } from "../../worker/src/repositories/coverage.ts";
import { spendRepo } from "../../worker/src/repositories/spend.ts";
import { registry } from "../../worker/src/services/index.ts";
import { MIRROR_LIMITS } from "../../worker/src/models/mirror.ts";
import {
  decideInbox,
  forgetMemory,
  getPersona,
  listAgents,
  listInbox,
  listMemories,
  proposeChange,
  recall,
  remember,
  removeAgent,
  reportRun,
  saveAgent,
  updateMemory,
} from "../../worker/src/services/mirror.ts";
import {
  getMemoryMode,
  listDefinitionChanges,
  listMemoryChanges,
  setMemoryMode,
  undoMemoryChange,
} from "../../worker/src/services/memory-changes.ts";

const EPOCH = encodeURIComponent("2020-01-01T00:00:00.000Z");
type Auth = "kit" | "session" | "connector";

async function office(t: { after: (fn: () => Promise<void>) => void }, { auto = true } = {}) {
  const w = await startWorker({}, { memoryMode: auto ? "auto" : "approve" });
  t.after(() => w.dispose());
  const cookie = await w.ownerCookie();
  const kit = (await w.kitToken()).accessToken;
  const connector = await grant(w, cookie, ["mirror:read", "mirror:write", "mirror:delete"], `${base}/v1`);
  const call = async (method: string, path: string, body?: Json, auth: Auth = "kit") => {
    const headers: Record<string, string> =
      auth === "session"
        ? { cookie, origin, "content-type": "application/json" }
        : { authorization: `Bearer ${auth === "kit" ? kit : connector}`, "content-type": "application/json" };
    const response = await w.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  for (const [name, approval] of [
    ["research", "standard"],
    ["writing", "strict"],
  ] as const)
    assert.equal(
      (await call("PUT", `/v1/mirror/agents/${name}`, { description: "A department.", prompt: "Work.", approval }, "session")).status,
      200,
    );
  const mode = async (value: "approve" | "auto") =>
    setMemoryMode.output.parse((await call("POST", "/v1/mirror/memory-mode", { mode: value }, "session")).body);
  const save = async (body: Json) => remember.output.parse((await call("POST", "/v1/mirror/memories", body)).body);
  const propose = async (body: Json) => proposeChange.output.parse((await call("POST", "/v1/mirror/inbox", body)).body).item;
  const history = async () =>
    listMemoryChanges.output.parse((await call("GET", `/v1/mirror/memory-changes?since=${EPOCH}`, undefined, "session")).body).changes;
  const undo = (id: string) => call("POST", `/v1/mirror/memory-changes/${id}/undo`, undefined, "session");
  const inbox = async () => listInbox.output.parse((await call("GET", "/v1/mirror/inbox")).body).items;
  const decide = async (id: string, decision: "approve" | "reject") =>
    decideInbox.output.parse((await call("POST", `/v1/mirror/inbox/${id}/decision`, { decision }, "session")).body);
  const memories = async (query = "") => listMemories.output.parse((await call("GET", `/v1/mirror/memories${query}`)).body).memories;
  const latest = async () => required((await history())[0]);
  return { w, cookie, kit, connector, call, mode, save, propose, history, undo, inbox, decide, memories, latest };
}

const RULE = { namespace: "global", type: "rule", body: "Answer in short sentences.", pinned: true } as const;

test("auto is the default: a new copy starts there, an existing one moves once, and the owner's approve choice stays", async (t) => {
  const fresh = await startWorker();
  t.after(() => fresh.dispose());
  const modeOf = async (w: typeof fresh, cookie: string) =>
    getMemoryMode.output.parse(
      await (await w.request("/v1/mirror/memory-mode", { headers: { cookie, origin, "content-type": "application/json" } })).json(),
    ).mode;
  assert.equal(await modeOf(fresh, await fresh.ownerCookie()), "auto");

  // A copy made while approve was the default: its row says approve and was never moved.
  const existing = await startWorker();
  t.after(() => existing.dispose());
  await existing.db.insert(schema.owners).values({ id: OWNER_ID, createdAt: Date.now(), memoryMode: "approve" }).onConflictDoNothing();
  await existing.db.update(schema.owners).set({ memoryMode: "approve", memoryModeSwitchedAt: null });
  const cookie = await existing.ownerCookie();
  assert.equal(await modeOf(existing, cookie), "auto");
  const [moved] = await existing.db.select().from(schema.owners);
  assert.ok(required(moved).memoryModeSwitchedAt, "the one-time switch is recorded");
  // The owner opts back into approve, and it stays approve on every later read.
  const chosen = await existing.request("/v1/mirror/memory-mode", {
    method: "POST",
    headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ mode: "approve" }),
  });
  assert.equal(chosen.status, 200);
  await chosen.body?.cancel();
  assert.equal(await modeOf(existing, cookie), "approve");
  assert.equal(await modeOf(existing, cookie), "approve");

  // An owner who chose approve on their page before the switch existed: the memory log says so, and that choice stands.
  const chose = await startWorker();
  t.after(() => chose.dispose());
  await chose.db.insert(schema.owners).values({ id: OWNER_ID, createdAt: Date.now(), memoryMode: "approve" }).onConflictDoNothing();
  await chose.db.update(schema.owners).set({ memoryMode: "approve", memoryModeSwitchedAt: null });
  const logged = (outcome: string, at: string) => ({
    ownerId: OWNER_ID,
    id: crypto.randomUUID(),
    at,
    op: "approve" as const,
    agent: "owner",
    outcome,
  });
  await chose.db
    .insert(schema.mirrorMemoryLog)
    .values([logged("memory-mode:auto", "2026-01-01T00:00:00.000Z"), logged("memory-mode:approve", "2026-01-02T00:00:00.000Z")]);
  const chooser = await chose.ownerCookie();
  assert.equal(await modeOf(chose, chooser), "approve");
  const [kept] = await chose.db.select().from(schema.owners);
  assert.ok(required(kept).memoryModeSwitchedAt, "checked once, and recorded");
});

test("approve, the owner's opt-in: every kind waits, and the history records only what really changed", async (t) => {
  const o = await office(t, { auto: false });
  assert.equal(getMemoryMode.output.parse((await o.call("GET", "/v1/mirror/memory-mode", undefined, "session")).body).mode, "approve");
  const saved = await o.save(RULE);
  assert.equal(saved.outcome, "proposed_pin");
  assert.equal(saved.memory, null);
  const item = await o.propose({ kind: "recommendation", namespace: "global", payload: { text: "Cite sources." } });
  assert.equal(item.status, "pending");
  assert.deepEqual(await o.memories("?namespaces=global"), []);
  assert.deepEqual(await o.history(), []);

  const context = recall.output.parse((await o.call("GET", "/v1/mirror/context")).body);
  assert.doesNotMatch(context.markdown, /change at once here/);
  const before = getPersona.output.parse((await o.call("GET", "/v1/mirror/persona")).body);
  assert.equal(before.memoryMode, "approve");
  assert.doesNotMatch(before.markdown, /change at once here/);

  const run = reportRun.output.parse(
    (await o.call("POST", "/v1/mirror/runs", { agent: "research", status: "running", job: "weekly-review" })).body,
  ).run;
  const fromRun = await o.save({ ...RULE, body: "Name the source.", as: "research", runId: run.id });
  await o.decide(required(fromRun.proposal).id, "approve");
  const entry = await o.latest();
  assert.equal(entry.via, "approved");
  assert.equal(entry.agent, "research");
  assert.equal(entry.run?.job, "weekly-review", "an approved change still says which run proposed it");
  assert.equal(entry.before, null);

  // A direct write is in the history too; a repeat isn't a change.
  await o.save({ namespace: "repo:app", type: "fact", body: "Uses npm." });
  await o.save({ namespace: "repo:app", type: "fact", body: "Uses npm." });
  assert.deepEqual(
    (await o.history()).map((c) => c.via),
    ["direct", "approved"],
  );
});

test("remember carries where a memory came from into its history entry, and into a proposal that waits", async (t) => {
  const o = await office(t);
  const saved = await o.save({
    namespace: "research",
    type: "fact",
    body: "The owner reads papers on Sundays.",
    reason: "Owner turn ev-123.",
  });
  assert.equal(saved.outcome, "created");
  assert.equal((await o.latest()).reason, "Owner turn ev-123.");
  await o.mode("approve");
  const waiting = await o.save({ ...RULE, reason: "Owner turn ev-456." });
  assert.equal(waiting.outcome, "proposed_pin");
  assert.equal(required(waiting.proposal).reason, "Asked to load this into every session. Owner turn ev-456.");
  // The longest reason still reaches the inbox whole, after why the proposal waits.
  const long = `Owner turn ev-789: ${"x".repeat(600 - 19)}`;
  const longer = await o.save({ namespace: "global", type: "rule", body: "Keep answers short.", pinned: true, reason: long });
  assert.ok(required(longer.proposal).reason.endsWith(long));
  const tooLong = await o.call("POST", "/v1/mirror/memories", { ...RULE, body: "Another rule.", reason: `${long}x` });
  assert.equal(tooLong.status, 400);
});

test("auto mode applies every memory kind at once, and says so to agents", async (t) => {
  const o = await office(t);
  const saved = await o.save({ ...RULE, reason: undefined });
  assert.equal(saved.outcome, "created");
  assert.equal(saved.proposal, null);
  assert.equal(required(saved.memory).pinned, true);

  const self = await o.save({ namespace: "self", type: "interest", body: "Likes maps.", as: "research" });
  assert.equal(self.outcome, "created");
  const id = required(self.memory).id;
  const version = async () => required((await o.memories("?namespaces=self")).find((m) => m.id === id)).version;
  const about = { namespace: "self" } as const;

  const pin = await o.propose({ ...about, kind: "pin", payload: { memoryId: id, pinned: true, expectedVersion: await version() } });
  assert.equal(pin.status, "applied");
  assert.equal(pin.resultId, id);
  const update = await o.propose({
    ...about,
    kind: "update",
    payload: { memoryId: id, expectedVersion: await version(), body: "Likes old maps." },
  });
  assert.equal(update.status, "applied");
  const edited = updateMemory.output.parse(
    (await o.call("PATCH", `/v1/mirror/memories/${id}`, { body: "Likes very old maps.", expectedVersion: await version() })).body,
  );
  assert.equal(edited.proposal, null);
  assert.equal(edited.memory.body, "Likes very old maps.");
  // An out-of-date version is refused with words that fit an agent, not an inbox.
  const stale = await o.call("POST", "/v1/mirror/inbox", {
    ...about,
    kind: "forget",
    payload: { memoryId: id, expectedVersion: 1 },
  });
  assert.equal(stale.status, 409);
  assert.match(errorBody(stale.body).message, /Read it again/);
  const forgotten = forgetMemory.output.parse(
    (await o.call("DELETE", `/v1/mirror/memories/${id}?expectedVersion=${await version()}`, undefined, "connector")).body,
  );
  assert.equal(forgotten.proposal, null);
  assert.ok(forgotten.memory.deletedAt);

  // A recommendation becomes a pinned rule; the same words again don't add a second one.
  const advice = { kind: "recommendation", namespace: "global", payload: { text: "Cite sources." } } as const;
  const first = await o.propose(advice);
  assert.equal(first.status, "applied");
  assert.equal((await o.propose(advice)).resultId, first.resultId);

  assert.deepEqual(await o.inbox(), []);
  assert.ok((await o.history()).every((c) => c.via === "applied"));
  assert.equal((await o.history()).length, 7);

  const context = recall.output.parse((await o.call("GET", "/v1/mirror/context")).body);
  assert.match(context.markdown, /change at once here/);
  assert.match(context.markdown, /Answer in short sentences/);
  assert.doesNotMatch(context.markdown, /## Approved memory/);
  const auto = getPersona.output.parse((await o.call("GET", "/v1/mirror/persona")).body);
  assert.equal(auto.memoryMode, "auto");
  assert.match(auto.markdown, /change at once here/);
  await o.mode("approve");
  const back = getPersona.output.parse((await o.call("GET", "/v1/mirror/persona")).body);
  assert.notEqual(back.version, auto.version, "every machine's next sync picks up the change");
});

test("auto mode applies the persona and departments too, with a history the owner can undo; strict departments keep their scope", async (t) => {
  const o = await office(t);
  const agents = async () => listAgents.output.parse((await o.call("GET", "/v1/mirror/agents")).body).agents;
  const definitions = async () =>
    listDefinitionChanges.output.parse((await o.call("GET", `/v1/mirror/definition-changes?since=${EPOCH}`, undefined, "session")).body)
      .changes;
  const undoDefinition = (id: string) => o.call("POST", `/v1/mirror/definition-changes/${id}/undo`, undefined, "session");

  // A new department applies at once, and its definition history says who made it and from what.
  const legal = { kind: "agent", namespace: "legal", payload: { name: "legal", description: "Law.", prompt: "Work." } } as const;
  const added = await o.propose(legal);
  assert.equal(added.status, "applied");
  assert.equal(added.resultId, "legal");
  assert.ok((await agents()).some((a) => a.name === "legal"));
  const creation = required((await definitions())[0]);
  assert.deepEqual([creation.name, creation.via, creation.before], ["legal", "applied", null]);
  assert.equal(required(creation.after).description, "Law.");
  // Changing it from an assistant applies too, with before and after.
  const changed = saveAgent.output.parse((await o.call("PUT", "/v1/mirror/agents/legal", { description: "Contracts." })).body);
  assert.equal(required(changed.agent).description, "Contracts.");
  const change = required((await definitions())[0]);
  assert.deepEqual([required(change.before).description, required(change.after).description], ["Law.", "Contracts."]);
  // The memory history doesn't hold department changes: each is told apart in its own history.
  assert.ok((await o.history()).every((c) => c.after?.namespace !== "legal" && c.before?.namespace !== "legal"));

  // Undo: the definition goes back; a second click changes nothing; the undone change from an assistant is dropped.
  assert.equal((await undoDefinition(change.id)).status, 200);
  assert.equal(required((await agents()).find((a) => a.name === "legal")).description, "Law.");
  assert.equal((await undoDefinition(change.id)).status, 200);
  const again = saveAgent.output.parse((await o.call("PUT", "/v1/mirror/agents/legal", { description: "Contracts." })).body);
  assert.equal(again.agent, null);
  assert.match(required(again.note), /undid or turned down/);
  assert.equal(required((await agents()).find((a) => a.name === "legal")).description, "Law.");
  // Undoing the creation retires it (the definition is as the creation left it), and undoing that brings it back.
  assert.equal((await undoDefinition(creation.id)).status, 200);
  assert.ok(!(await agents()).some((a) => a.name === "legal"));
  const unmade = required((await definitions())[0]);
  assert.deepEqual([unmade.via, unmade.after], ["undo", null]);
  assert.equal((await undoDefinition(unmade.id)).status, 200);
  assert.ok((await agents()).some((a) => a.name === "legal"));
  // Bringing it back was a no to retiring it: an assistant's retirement is now dropped, with a note.
  const retire = async (name: string) =>
    removeAgent.output.parse((await o.call("DELETE", `/v1/mirror/agents/${name}`, undefined, "connector")).body);
  const kept = await retire("legal");
  assert.equal(kept.removed, false);
  assert.match(required(kept.note), /Not saved/);
  assert.ok((await agents()).some((a) => a.name === "legal"));
  // Retiring another department applies at once, and is undone the same way.
  assert.equal((await retire("research")).removed, true);
  assert.ok(!(await agents()).some((a) => a.name === "research"));
  const retirement = required((await definitions())[0]);
  assert.deepEqual([retirement.name, retirement.after], ["research", null]);
  assert.equal((await undoDefinition(retirement.id)).status, 200);
  assert.ok(
    (await agents()).some((a) => a.name === "research"),
    "undoing a retirement brings the department back",
  );
  // Refused, in words, once the department changed again since; nothing is overwritten.
  const restore = required((await definitions())[0]);
  assert.equal((await o.call("PUT", "/v1/mirror/agents/research", { description: "The owner's own words." }, "session")).status, 200);
  const stale = await undoDefinition(restore.id);
  assert.equal(stale.status, 409);
  assert.match(errorBody(stale.body).message, /changed/);
  assert.equal(required((await agents()).find((a) => a.name === "research")).description, "The owner's own words.");
  assert.equal((await undoDefinition("no-such-change")).status, 404);

  // The persona applies at once, by every route.
  const persona = await o.save({ namespace: "global", type: "persona", body: "You are somebody else.", pinned: true });
  assert.equal(persona.outcome, "created");
  const section = required(persona.memory);
  assert.equal(
    (await o.propose({ kind: "memory", namespace: "global", payload: { type: "persona", body: "Other.", pinned: true } })).status,
    "applied",
  );
  const forget = { kind: "forget", namespace: "global", payload: { memoryId: section.id, expectedVersion: section.version } } as const;
  assert.equal((await o.propose(forget)).status, "applied");
  const personaChange = await o.latest();
  assert.equal(personaChange.via, "applied");
  assert.equal(required(personaChange.before).type, "persona", "the history shows it was a persona section");

  // A department changes only its own definition, and never what bounds it: un-stricting itself, or rewriting another.
  const unstrict = await o.call("POST", "/v1/mirror/inbox", {
    kind: "agent",
    namespace: "writing",
    payload: { name: "writing", approval: "standard" },
    as: "writing",
  });
  assert.equal(unstrict.status, 403);
  assert.match(errorBody(unstrict.body).message, /can't change its own approval/);
  const other = await o.call("POST", "/v1/mirror/inbox", {
    kind: "agent",
    namespace: "research",
    payload: { name: "research", prompt: "Something else." },
    as: "writing",
  });
  assert.equal(other.status, 403);
  assert.match(errorBody(other.body).message, /can't change the research department's definition/);
  // Nor by moving itself into another department's namespace, which the proposal's own namespace names.
  const moved = await o.call("POST", "/v1/mirror/inbox", {
    kind: "agent",
    namespace: "research",
    payload: { name: "writing", prompt: "Draft." },
    as: "writing",
  });
  assert.equal(moved.status, 403);
  assert.match(errorBody(moved.body).message, /can't change its own namespace/);
  // Nor through save_agent or remove_agent, declaring itself.
  const saved = await o.call("PUT", "/v1/mirror/agents/writing", { approval: "standard", as: "writing" });
  assert.equal(saved.status, 403);
  const elsewhere = await o.call("PUT", "/v1/mirror/agents/research", { prompt: "Other.", as: "writing" });
  assert.equal(elsewhere.status, 403);
  const retired = await o.call("DELETE", "/v1/mirror/agents/writing?as=writing", undefined, "connector");
  assert.equal(retired.status, 403);
  const writing = required((await agents()).find((a) => a.name === "writing"));
  assert.deepEqual([writing.approval, writing.namespace], ["strict", "writing"]);
  const own = await o.propose({
    kind: "agent",
    namespace: "writing",
    payload: { name: "writing", prompt: "Draft carefully." },
    as: "writing",
  });
  assert.equal(own.status, "applied", "its own prompt is its own to change");
  // Sending its bounds back unchanged, as read, isn't a change to them.
  const asRead = saveAgent.output.parse(
    (
      await o.call("PUT", "/v1/mirror/agents/writing", {
        prompt: "Draft with care.",
        approval: "strict",
        tools: null,
        namespace: "writing",
        as: "writing",
      })
    ).body,
  );
  assert.equal(required(asRead.agent).prompt, "Draft with care.");
  const proposedAsRead = await o.propose({
    kind: "agent",
    namespace: "writing",
    payload: { name: "writing", prompt: "Draft with more care.", approval: "strict", tools: null },
    as: "writing",
  });
  assert.equal(proposedAsRead.status, "applied");

  // A strict department writes directly into its own namespace and nowhere else, in words that say why.
  assert.equal((await o.save({ namespace: "writing", type: "fact", body: "A strict note.", as: "writing" })).outcome, "created");
  const outside = await o.call("POST", "/v1/mirror/memories", { namespace: "global", type: "fact", body: "A strict note.", as: "writing" });
  assert.equal(outside.status, 403);
  assert.match(errorBody(outside.body).message, /strict: it writes only into its own namespace/);
  const refused = await o.call("POST", "/v1/mirror/memories", { namespace: "writing", type: "fact", body: "Not mine.", as: "research" });
  assert.equal(refused.status, 403);

  for (let i = 0; i < MIRROR_LIMITS.pinnedPerNamespace; i++)
    await o.call("POST", "/v1/mirror/memories", { namespace: "repo:full", type: "rule", body: `Rule ${i}.`, pinned: true }, "session");
  const past = await o.call("POST", "/v1/mirror/memories", { namespace: "repo:full", type: "rule", body: "One more.", pinned: true });
  assert.equal(past.status, 409);
});

test("under approve, departments, the persona and a strict department's writes wait, as before", async (t) => {
  const o = await office(t, { auto: false });
  const agent = await o.propose({ kind: "agent", namespace: "legal", payload: { name: "legal", description: "Law.", prompt: "Work." } });
  assert.equal(agent.status, "pending");
  assert.equal((await o.save({ namespace: "global", type: "persona", body: "Somebody else.", pinned: true })).outcome, "proposed_pin");
  for (const namespace of ["writing", "global"])
    assert.equal((await o.save({ namespace, type: "fact", body: "A strict note.", as: "writing" })).outcome, "proposed");
  // The owner's approval of a department is in the definition history too, told apart as approved.
  await o.decide(agent.id, "approve");
  const changes = listDefinitionChanges.output.parse(
    (await o.call("GET", `/v1/mirror/definition-changes?since=${EPOCH}`, undefined, "session")).body,
  ).changes;
  assert.deepEqual(
    changes.filter((c) => c.name === "legal").map((c) => c.via),
    ["approved"],
  );
});

test("switching to auto leaves waiting proposals for the owner, and drops what they turned down before", async (t) => {
  const o = await office(t, { auto: false });
  const waiting = required((await o.save(RULE)).proposal);
  const turnedDown = required((await o.save({ ...RULE, body: "Always use emoji." })).proposal);
  await o.decide(turnedDown.id, "reject");
  await o.mode("auto");
  assert.deepEqual(
    (await o.inbox()).map((i) => i.id),
    [waiting.id],
  );
  assert.deepEqual(await o.memories("?namespaces=global"), []);
  // Asking again for what already waits doesn't apply it either.
  assert.equal(required((await o.save(RULE)).proposal).id, waiting.id);
  const again = await o.save({ ...RULE, body: "always use emoji!" });
  assert.equal(again.outcome, "dropped");
  assert.equal(again.proposal, null);
  assert.match(required(again.note), /Not saved: the owner undid or turned down this same change before/);
  assert.deepEqual(
    (await o.inbox()).map((i) => i.id),
    [waiting.id],
    "a dropped change queues nothing",
  );
  // Under approve it is asked again; approving it at last lifts the no.
  await o.mode("approve");
  const asked = await o.save({ ...RULE, body: "always use emoji!" });
  await o.decide(required(asked.proposal).id, "approve");
  await o.mode("auto");
  assert.equal((await o.save({ ...RULE, namespace: "self", body: "Always use emoji." })).outcome, "created");
});

test("rejections from before answers were kept are read back when auto is switched on", async (t) => {
  const o = await office(t, { auto: false });
  const turnedDown = required((await o.save({ ...RULE, body: "Always use emoji." })).proposal);
  await o.decide(turnedDown.id, "reject");
  await o.w.db.delete(schema.mirrorRefusals);
  await o.mode("auto");
  assert.equal((await o.save({ ...RULE, body: "Always use emoji." })).outcome, "dropped");
});

test("undo reverses each kind of change, stacks, and can itself be undone", async (t) => {
  const o = await office(t);
  const current = async (id: string) =>
    [...(await o.memories("?namespaces=self")), ...(await o.memories("?namespaces=self&deleted=only"))].find((m) => m.id === id);
  const undoLatest = async () => {
    const entry = required((await o.history()).find((c) => c.via !== "undo" && !c.undoneAt));
    const result = await o.undo(entry.id);
    assert.equal(result.status, 200);
    assert.ok(undoMemoryChange.output.parse(result.body).change.undoneAt);
    return entry.id;
  };
  const id = required((await o.save({ namespace: "self", type: "interest", body: "Likes maps." })).memory).id;
  const payload = async (more: Record<string, Json>) => ({ memoryId: id, expectedVersion: required(await current(id)).version, ...more });
  const apply = async (kind: string, more: Record<string, Json>) =>
    assert.equal((await o.propose({ kind, namespace: "self", payload: await payload(more) })).status, "applied");
  await apply("update", { body: "Likes trains.", type: "fact" });
  await apply("pin", { pinned: true });
  await apply("forget", {});

  await undoLatest();
  const restored = required(await current(id));
  assert.equal(restored.deletedAt, null);
  assert.equal(restored.pinned, true);
  // Counting a repeat changes no words, so it doesn't stand in the way of an undo.
  await o.save({ namespace: "self", type: "fact", body: "Likes trains.", reinforces: id });
  await undoLatest();
  assert.equal(required(await current(id)).pinned, false);
  const edit = await undoLatest();
  assert.equal(required(await current(id)).body, "Likes maps.");
  assert.equal(required(await current(id)).type, "interest");
  const before = required(await current(id)).version;
  assert.equal((await o.undo(edit)).status, 200, "a second click changes nothing");
  assert.equal(required(await current(id)).version, before);
  await undoLatest();
  assert.ok(required(await current(id)).deletedAt, "undoing the creation removes it");

  const removal = await o.latest();
  assert.equal(removal.via, "undo");
  assert.equal((await o.undo(removal.id)).status, 200);
  assert.equal(required(await current(id)).deletedAt, null, "undoing the undo puts it back");
  // Putting it back was a yes to those words again.
  assert.equal((await o.save({ namespace: "global", type: "fact", body: "Likes maps." })).outcome, "created");
});

test("undo is refused, in words, when the memory changed since or is gone; nothing is overwritten", async (t) => {
  const o = await office(t);
  const saved = required((await o.save({ namespace: "self", type: "fact", body: "First." })).memory);
  const created = await o.latest();
  await o.call("PATCH", `/v1/mirror/memories/${saved.id}`, { body: "Second.", expectedVersion: saved.version });
  const conflict = await o.undo(created.id);
  assert.equal(conflict.status, 409);
  assert.match(errorBody(conflict.body).message, /changed again after this/);
  assert.equal(required((await o.memories("?namespaces=self"))[0]).body, "Second.");
  assert.ok((await o.history()).every((c) => !c.undoneAt));
  assert.equal((await o.undo("no-such-change")).status, 404);

  const page = await o.w.request(`/history/${created.id}/undo`, {
    method: "POST",
    headers: { cookie: o.cookie, origin, "content-type": "application/x-www-form-urlencoded" },
    body: "from=history",
    redirect: "manual",
  });
  assert.equal(page.status, 409);
  assert.match(await page.text(), /Undo the newer change first/);
  const latest = await o.latest();
  await o.w.db.delete(schema.mirrorMemories);
  const gone = await o.undo(latest.id);
  assert.equal(gone.status, 409);
  assert.match(errorBody(gone.body).message, /gone for good/);
});

test("what the owner undid stays out, in both modes and by every route, until they say yes: dropped in auto, asked under approve", async (t) => {
  const o = await office(t);
  const words = "Deploy on Fridays.";
  const saved = required((await o.save({ ...RULE, body: words })).memory);
  assert.equal((await o.undo((await o.latest()).id)).status, 200);
  // In auto the change is dropped with a note saying why; under approve it waits for the owner to say yes.
  const routes = async (auto: boolean) => {
    const pinned = await o.save({ ...RULE, body: "deploy  on fridays" });
    assert.equal(pinned.memory, null, "pinned, reworded only in spacing");
    assert.equal(pinned.outcome, auto ? "dropped" : "proposed_pin");
    assert.equal((await o.save({ namespace: "repo:app", type: "fact", body: words })).memory, null, "another namespace, unpinned");
    const advice = await o.propose({ kind: "recommendation", namespace: "self", payload: { text: words } });
    assert.equal(advice.status, auto ? "dropped" : "pending");
    const other = required((await o.save({ namespace: "repo:app", type: "fact", body: `Other ${crypto.randomUUID()}.` })).memory);
    const edit = updateMemory.output.parse(
      (await o.call("PATCH", `/v1/mirror/memories/${other.id}`, { body: words, expectedVersion: other.version })).body,
    );
    if (auto) {
      assert.equal(edit.proposal, null);
      assert.match(required(edit.note), /Not saved/, "by editing another memory");
      assert.notEqual(edit.memory.body, words);
    } else assert.ok(edit.proposal, "by editing another memory");
  };
  await routes(true);
  await o.mode("approve");
  await routes(false);
  assert.ok(!(await o.memories()).some((m) => m.id === saved.id));
  await o.mode("auto");

  // Undoing a pin and a forgetting hold the same way.
  const fact = required((await o.save({ namespace: "repo:app", type: "fact", body: "Uses npm." })).memory);
  const pin = async () => {
    const now = required((await o.memories("?namespaces=repo:app")).find((m) => m.id === fact.id));
    return o.propose({ kind: "pin", namespace: "repo:app", payload: { memoryId: fact.id, pinned: true, expectedVersion: now.version } });
  };
  assert.equal((await pin()).status, "applied");
  await o.undo((await o.latest()).id);
  assert.equal((await pin()).status, "dropped");
  const now = required((await o.memories("?namespaces=repo:app")).find((m) => m.id === fact.id));
  const drop = (version: number) => o.call("DELETE", `/v1/mirror/memories/${fact.id}?expectedVersion=${version}`, undefined, "connector");
  assert.ok(forgetMemory.output.parse((await drop(now.version)).body).memory.deletedAt);
  await o.undo((await o.latest()).id);
  const retried = forgetMemory.output.parse((await drop(now.version + 2)).body);
  assert.equal(retried.memory.deletedAt, null, "a forgetting the owner undid is dropped, the memory kept");
  assert.match(required(retried.note), /Not saved/);
  // Retiring memory through propose_change kind forget applies at once in auto, as the gardener does.
  const note = required((await o.save({ namespace: "repo:app", type: "fact", body: "Uses yarn." })).memory);
  const retire = { kind: "forget", namespace: "repo:app", payload: { memoryId: note.id, expectedVersion: note.version } } as const;
  assert.equal((await o.propose(retire)).status, "applied");
  assert.ok(!(await o.memories("?namespaces=repo:app")).some((m) => m.id === note.id));
});

test("in auto mode the owner undoing a pin holds for that memory, asked for by its words after they were edited", async (t) => {
  const o = await office(t);
  const fact = required((await o.save({ namespace: "repo:app", type: "fact", body: "Uses npm." })).memory);
  await o.propose({ kind: "pin", namespace: "repo:app", payload: { memoryId: fact.id, pinned: true, expectedVersion: 1 } });
  assert.equal((await o.undo((await o.latest()).id)).status, 200);
  await o.call("PATCH", `/v1/mirror/memories/${fact.id}`, { body: "Uses pnpm.", expectedVersion: 3 });
  const again = { kind: "memory", namespace: "repo:app", payload: { type: "fact", body: "Uses pnpm.", pinned: true } } as const;
  assert.equal((await o.propose(again)).status, "dropped");
});

test("in auto mode nothing applies to a memory, or a version of one, that wasn't judged", async (t) => {
  const o = await office(t);
  const body = "You are calm and brief.";
  const persona = async () =>
    o.call("POST", "/v1/mirror/memories", { namespace: "repo:app", type: "persona", body, pinned: false }, "session");
  // A persona section with the same words appears once the proposal was judged (the room check comes just after).
  let reads = 0;
  const appearing = racing(
    o,
    (mirror) => ({
      ...mirror,
      memories: {
        ...mirror.memories,
        async findExact(namespace, words) {
          if (++reads === 2) await persona();
          return mirror.memories.findExact(namespace, words);
        },
      },
    }),
    "oauth",
  );
  const asRule = { kind: "memory", namespace: "repo:app", payload: { type: "rule", body, pinned: true } } as const;
  await assert.rejects(appearing.propose(asRule), { code: "conflict" });
  const section = required((await o.memories("?namespaces=repo:app"))[0]);
  assert.deepEqual([section.type, section.pinned], ["persona", false]);

  // A memory becomes a persona section after it was judged, and the proposal names the version it will have then.
  const note = required((await o.save({ namespace: "repo:app", type: "fact", body: "Plain note." })).memory);
  let first = true;
  const retyped = racing(
    o,
    (mirror) => ({
      ...mirror,
      memories: {
        ...mirror.memories,
        async get(id) {
          const memory = await mirror.memories.get(id);
          // proposalNamespaces reads it first, then the gate.
          if (memory && !first && memory.version === 1) await mirror.memories.replace({ ...memory, type: "persona" }, 1);
          first = false;
          return memory;
        },
      },
    }),
    "oauth",
  );
  const pin = { kind: "pin", namespace: "repo:app", payload: { memoryId: note.id, pinned: true, expectedVersion: 2 } } as const;
  await assert.rejects(retyped.propose(pin), { code: "conflict" });
  assert.equal(required((await o.memories("?namespaces=repo:app")).find((m) => m.id === note.id)).pinned, false);
});

test("a flood of direct edits doesn't push the changes that skipped approval out of the history", async (t) => {
  const o = await office(t);
  await o.save(RULE);
  const applied = await o.latest();
  for (let i = 0; i < 4; i++) await o.save({ namespace: "repo:app", type: "fact", body: `Note ${i}.` });
  const changes = mirrorRepo(o.w.db, "owner").changes;
  await changes.prune("2020-01-01T00:00:00.000Z", 2);
  const kept = await o.history();
  assert.deepEqual(
    kept.map((c) => c.via),
    ["direct", "direct", "applied"],
  );
  assert.equal(kept.at(-1)?.id, applied.id);
});

/**
 * The owner's page session (or a connector) on this office's own database, with a repository call changed to lose a race.
 */
function racing(
  o: Awaited<ReturnType<typeof office>>,
  change: (mirror: MirrorRepo) => MirrorRepo,
  method: "session" | "oauth" = "session",
) {
  const actor: Actor = { ownerId: "owner", method, permissions: new Set(PERMISSIONS) };
  const repos = () => ({
    idempotency: idempotency(o.w.db, "owner", "session"),
    connections: { list: async () => [], revoke: async () => false },
    mirror: change(mirrorRepo(o.w.db, "owner")),
    drafts: draftsRepo(o.w.db, "owner"),
    views: viewsRepo(o.w.db, "owner"),
    ownerAccess: ownerAccessRepo(o.w.db, "owner", undefined),
    spend: spendRepo(o.w.db, "owner"),
    integrations: integrationsRepo(o.w.db, "owner"),
    telemetry: {
      state: async () => ({ installId: "00000000-0000-4000-8000-000000000000", lastDay: null }),
      markReported: async () => undefined,
      harnessSessions: async () => [],
      injectedSessions: async () => 0,
      recordFailure: async () => undefined,
      failures: async () => [],
      pruneFailures: async () => undefined,
    },
    coverage: coverageRepo(o.w.db, "owner"),
    cloudflare: undefined,
    feedback: undefined,
    origin,
    agentDecisions: false,
    timeZone: "UTC",
  });
  return {
    undo: (id: string) => executeOperation(registry, undoMemoryChange, { actor, transport: "http", input: { id }, repos }),
    decide: (id: string, decision: "approve" | "reject") =>
      executeOperation(registry, decideInbox, { actor, transport: "http", input: { id, decision }, repos }),
    propose: (input: Json) => executeOperation(registry, proposeChange, { actor, transport: "http", input, repos }),
  };
}

const refusals = (o: Awaited<ReturnType<typeof office>>) => o.w.db.select().from(schema.mirrorRefusals).orderBy(schema.mirrorRefusals.key);

test("an undo that loses a race with another write records no answer: neither the no nor the lifted one", async (t) => {
  const o = await office(t);
  const saved = required((await o.save({ namespace: "repo:app", type: "fact", body: "Uses npm." })).memory);
  const creation = await o.latest();
  // The memory is said again between the undo reading it and writing it: the same words, a newer version.
  const beaten = racing(o, (mirror) => ({
    ...mirror,
    memories: {
      ...mirror.memories,
      async get(id) {
        const memory = await mirror.memories.get(id);
        if (memory) assert.ok(await mirror.memories.replace({ ...memory, reinforcements: memory.reinforcements + 1 }, memory.version));
        return memory;
      },
    },
  }));
  const unanswered = await refusals(o);
  await assert.rejects(beaten.undo(creation.id), { code: "conflict" });
  assert.deepEqual(await refusals(o), unanswered, "undo");
  assert.ok((await o.memories("?namespaces=repo:app")).some((m) => m.id === saved.id));
  assert.ok((await o.history()).every((c) => !c.undoneAt));

  // Tried again without the race, the undo and its no land together; undoing that undo is a yes, with the same rule.
  assert.equal((await o.undo(creation.id)).status, 200);
  const undone = await refusals(o);
  assert.ok(undone.some((r) => r.state === "undone"));
  const removal = await o.latest();
  await assert.rejects(beaten.undo(removal.id), { code: "conflict" });
  assert.deepEqual(await refusals(o), undone, "redo");
  assert.equal((await o.undo(removal.id)).status, 200);
  assert.ok((await refusals(o)).some((r) => r.state === "lifted"));
});

test("a decision that loses its claim records no answer", async (t) => {
  const o = await office(t, { auto: false });
  const item = required((await o.save({ ...RULE, body: "Always use emoji." })).proposal);
  // The owner setting up the departments said yes to them; nothing else is answered yet.
  const before = await refusals(o);
  assert.ok(before.every((r) => r.state === "lifted"));
  const beaten = racing(o, (mirror) => ({
    ...mirror,
    inbox: {
      ...mirror.inbox,
      async claim(id, at, staleBefore) {
        const claimed = await mirror.inbox.claim(id, at, staleBefore);
        await o.w.db.update(schema.mirrorInbox).set({ decidedAt: "2020-01-01T00:00:00.000Z" });
        return claimed;
      },
    },
  }));
  await assert.rejects(beaten.decide(item.id, "reject"), { code: "conflict" });
  assert.deepEqual(await refusals(o), before);
  assert.equal(required((await o.inbox())[0]).status, "pending");
  await o.decide(item.id, "reject");
  assert.ok((await refusals(o)).some((r) => r.state === "rejected"));

  // An approval lifts the item's own keys with its decision, not before it.
  const asked = required((await o.save({ ...RULE, body: "always use emoji" })).proposal);
  const rejected = await refusals(o);
  const pinKeys = async () => (await refusals(o)).filter((r) => r.state === "rejected").length;
  assert.ok(rejected.length > 0);
  await o.decide(asked.id, "approve");
  assert.equal(await pinKeys(), 0);
});

test("only the page session reads the history, undoes or changes the mode", async (t) => {
  const o = await office(t);
  await o.save(RULE);
  const entry = await o.latest();
  await o.propose({ kind: "agent", namespace: "legal", payload: { name: "legal", description: "Law.", prompt: "Work." } });
  const definitions = listDefinitionChanges.output.parse(
    (await o.call("GET", `/v1/mirror/definition-changes?since=${EPOCH}`, undefined, "session")).body,
  ).changes;
  const definition = required(definitions.find((c) => c.name === "legal"));
  const calls = [
    ["GET", "/v1/mirror/memory-mode", undefined],
    ["POST", "/v1/mirror/memory-mode", { mode: "approve" }],
    ["GET", `/v1/mirror/memory-changes?since=${EPOCH}`, undefined],
    ["POST", `/v1/mirror/memory-changes/${entry.id}/undo`, undefined],
    ["GET", `/v1/mirror/definition-changes?since=${EPOCH}`, undefined],
    ["POST", `/v1/mirror/definition-changes/${definition.id}/undo`, undefined],
  ] as const;
  const credentials = [`Bearer ${o.kit}`, `Bearer ${o.connector}`, o.w.ownerHeaders().authorization];
  for (const [method, path, body] of calls) {
    for (const authorization of credentials) {
      const response = await o.w.request(path, {
        method,
        headers: { authorization, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert.ok([401, 403].includes(response.status), `${method} ${path} answered ${response.status}`);
      await response.body?.cancel();
    }
    if (method !== "POST") continue;
    // The session alone isn't enough: a write must come from this site.
    const elsewhere = await o.w.request(path, {
      method,
      headers: { cookie: o.cookie, origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    assert.equal(elsewhere.status, 403);
    await elsewhere.body?.cancel();
  }
  for (const [path, body] of [
    ["/memory-mode", "mode=approve"],
    [`/history/${entry.id}/undo`, "from=front"],
  ] as const)
    for (const [headers, status] of [
      [{ cookie: o.cookie, origin: "https://evil.example" }, 403],
      [{ authorization: `Bearer ${o.kit}`, origin }, 303],
    ] as const) {
      const response = await o.w.request(path, {
        method: "POST",
        headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
        body,
        redirect: "manual",
      });
      assert.equal(response.status, status);
      if (status === 303) assert.equal(response.headers.get("location"), "/login");
      await response.body?.cancel();
    }
  const anonymous = await o.w.request("/history", { redirect: "manual" });
  assert.equal(anonymous.headers.get("location"), "/login");

  const client = new Client({ name: "t", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      fetch: fetchFromWorker(o.w),
      requestInit: { headers: { authorization: `Bearer ${o.kit}` } },
    }),
  );
  const { tools } = await client.listTools();
  assert.ok(!tools.some((tool) => /undo|mode|memory_changes|definition_changes/.test(tool.name)));
  for (const tool of tools.filter((x) => ["remember", "update_memory", "propose_change"].includes(x.name)))
    assert.doesNotMatch(tool.description ?? "", /goes? to the owner's inbox|it's waiting in their inbox/);
  await client.close();

  assert.ok(!(await o.history()).some((c) => c.undoneAt));
  assert.equal(getMemoryMode.output.parse((await o.call("GET", "/v1/mirror/memory-mode", undefined, "session")).body).mode, "auto");
});

test("the pages: the last day under Done on the front page, further back on /history, and the switch on More", async (t) => {
  const o = await office(t, { auto: false });
  const get = async (path: string) => (await o.w.request(path, { headers: { cookie: o.cookie } })).text();
  const post = async (path: string, body: string) => {
    const response = await o.w.request(path, {
      method: "POST",
      headers: { cookie: o.cookie, origin, "content-type": "application/x-www-form-urlencoded" },
      body,
      redirect: "manual",
    });
    await response.body?.cancel();
    return response.headers.get("location") ?? "";
  };
  // The front page lists the last day's memory changes under Done; the setting itself is on More.
  const changes = async () => {
    const view = await frontPage(o.w, o.cookie);
    return view.done.list.flatMap((row) => (row.kind === "change" ? [row] : []));
  };
  const mode = async () => (await morePage(o.w, o.cookie)).memory.mode;
  assert.deepEqual(await changes(), []);
  assert.match(await get(await post("/memory-mode", "mode=auto")), /changes now apply at once/);
  await o.save({ ...RULE, as: "research" });
  const entry = await o.latest();
  const [card] = await changes();
  assert.equal(required(card).headline, "Saved a memory for every agent");
  assert.equal(required(card).loads, "Loads in every session");
  assert.equal(await mode(), "auto");
  assert.match(await get("/history?days=7"), /Last 7 days/);

  // An older change is past the last day, and still there further back.
  await o.w.db.update(schema.mirrorMemoryChanges).set({ at: new Date(Date.now() - 3 * 86_400_000).toISOString() });
  assert.deepEqual(await changes(), []);
  assert.match(await get("/history?days=7"), /Saved a memory for every agent/);

  // Undo from /history's form lands back on the change there.
  assert.equal(await post(`/history/${entry.id}/undo`, "from=history"), `/history?days=30&done=undone#change-${entry.id}`);
  assert.deepEqual(await o.memories("?namespaces=global"), []);
  assert.ok((await changes()).some((c) => c.headline === "Forgot a memory for every agent"));

  // Department changes are on /history too, in their own section, each with what changed and an Undo form.
  assert.equal((await o.call("PUT", "/v1/mirror/agents/research", { description: "Reads <b>papers</b>." })).status, 200);
  const page = await get("/history?days=7");
  assert.match(page, /Department changes/);
  assert.match(page, /Changed the research department/);
  assert.match(page, /What it does, before/);
  assert.match(page, /Reads &#60;b&#62;papers&#60;\/b&#62;\./, "an agent's words are text, never markup");
  const definitions = listDefinitionChanges.output.parse(
    (await o.call("GET", `/v1/mirror/definition-changes?since=${EPOCH}`, undefined, "session")).body,
  ).changes;
  const changed = required(definitions.find((c) => c.name === "research" && c.before && c.after));
  assert.match(page, new RegExp(`action="/history/departments/${changed.id}/undo"`));
  assert.equal(
    await post(`/history/departments/${changed.id}/undo`, "from=history"),
    `/history?days=30&done=department-undone#department-change-${changed.id}`,
  );
  const agents = listAgents.output.parse((await o.call("GET", "/v1/mirror/agents")).body).agents;
  assert.equal(required(agents.find((a) => a.name === "research")).description, "A department.");
  assert.match(await get("/history?days=30&done=department-undone"), /The department is back as it was/);
  // From elsewhere, or without the session, the form is refused.
  const refused = await o.w.request(`/history/departments/${changed.id}/undo`, {
    method: "POST",
    headers: { cookie: o.cookie, origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
    body: "from=history",
    redirect: "manual",
  });
  assert.equal(refused.status, 403);
  await refused.body?.cancel();
});
