// The rules behind the memory history and the owner's choice of whether memory
// changes wait (models/memory-changes.ts), and what the page says about them.
import test from "node:test";
import assert from "node:assert/strict";
import {
  changeHeadline,
  changeKeys,
  changeKind,
  loadsWhere,
  normalizeWords,
  pastRefusals,
  proposalKeys,
  refusalHolds,
  stateBefore,
  undoProblem,
  whyItWaits,
  DEFAULT_MEMORY_MODE,
  definitionHeadline,
  definitionKeys,
  definitionUndoProblem,
  memoryChangeSubject,
  modeNote,
  type DefinitionChange,
  type DefinitionState,
  type ChangeInRun,
  type MemoryState,
} from "../worker/src/models/memory-changes.ts";
import { historyPage } from "../worker/src/views/history-page.ts";
import { changeCard } from "../worker/src/views/memory-changes.ts";

const state = (fields: Partial<MemoryState> = {}): MemoryState => ({
  namespace: "global",
  type: "rule",
  body: "Keep replies short.",
  pinned: true,
  deleted: false,
  ...fields,
});
const change = (fields: Partial<ChangeInRun> = {}): ChangeInRun => ({
  id: "change-1",
  at: "2026-11-30T15:00:00.000Z",
  memoryId: "m1",
  before: null,
  after: state(),
  via: "applied",
  source: "assistant:kit:synthetic-laptop",
  agent: "research",
  runId: "run-1",
  reason: "The owner said so.",
  undoneAt: null,
  run: { id: "run-1", agent: "research", job: "weekly-review", threadUrl: "https://threads.example/1" },
  ...fields,
});

test("auto (the default) applies everything; the owner's recorded no drops it; approve, an opt-in, makes everything wait", () => {
  assert.equal(DEFAULT_MEMORY_MODE, "auto");
  assert.deepEqual(whyItWaits({ mode: "auto", refused: false }), { outcome: "apply" });
  const dropped = whyItWaits({ mode: "auto", refused: true });
  assert.equal(dropped.outcome, "drop");
  assert.match(dropped.outcome === "drop" ? dropped.why : "", /Not saved: the owner undid or turned down this same change before/);
  assert.equal(whyItWaits({ mode: "approve", refused: false }).outcome, "wait");
  const refusedWaits = whyItWaits({ mode: "approve", refused: true });
  assert.match(refusedWaits.outcome === "wait" ? refusedWaits.why : "", /turned this down/);
});

test("department definitions: keys follow the definition left, the persona is told apart, and undo needs the change's own state", () => {
  const state: DefinitionState = {
    description: "Finds sources.",
    prompt: "Work.",
    namespace: "research",
    tools: null,
    mode: "spawned",
    approval: "standard",
    routines: [],
    model: "",
    effort: "",
  };
  assert.deepEqual(definitionKeys("research", state), definitionKeys("research", { ...state, prompt: "  work " }));
  assert.notDeepEqual(definitionKeys("research", state), definitionKeys("research", { ...state, approval: "strict" }));
  assert.deepEqual(definitionKeys("research", null), ["agent|remove|research"]);
  assert.equal(definitionUndoProblem({ after: state }, state), null);
  assert.match(definitionUndoProblem({ after: state }, { ...state, prompt: "Other." }) ?? "", /changed again/);
  assert.equal(definitionUndoProblem({ after: null }, null), null);
  assert.equal(definitionHeadline({ name: "research", before: null, after: state }), "Added the research department");
  assert.equal(definitionHeadline({ name: "research", before: state, after: null }), "Retired the research department");
  const persona = { namespace: "global", type: "persona", body: "You are calm.", pinned: true, deleted: false } as const;
  assert.equal(memoryChangeSubject({ before: null, after: persona }), "persona");
  assert.equal(memoryChangeSubject({ before: null, after: { ...persona, type: "rule" } }), "memory");
  assert.match(modeNote("auto"), /department definitions change at once/);
  assert.match(modeNote("approve"), /waits in their inbox/);
});

test("an answer holds: undone in both modes, rejected only in auto, lifted in neither", () => {
  assert.deepEqual(
    (["undone", "rejected", "lifted"] as const).map((s) => [refusalHolds(s, "approve"), refusalHolds(s, "auto")]),
    [
      [true, true],
      [false, true],
      [false, false],
    ],
  );
});

test("the same words match whatever their case, spacing and closing punctuation, and other words don't", () => {
  assert.equal(normalizeWords("  Keep\n replies SHORT!! "), normalizeWords("keep replies short."));
  assert.notEqual(normalizeWords("Keep replies long."), normalizeWords("Keep replies short."));
});

test("a proposal carries the keys of the change it would make", () => {
  const shared = (a: string[], b: string[]) => a.filter((key) => b.includes(key)).length;
  const created = changeKeys("m1", null, state());
  assert.ok(shared(created, proposalKeys({ kind: "memory", payload: { type: "rule", body: "keep replies short", pinned: true } })));
  assert.ok(shared(created, proposalKeys({ kind: "recommendation", payload: { text: "Keep replies short" } })));
  const forgotten = changeKeys("m1", state(), state({ deleted: true }));
  assert.ok(shared(forgotten, proposalKeys({ kind: "forget", payload: { memoryId: "m1" } })));
  // With the memory at hand, another memory holding the same words counts as the same thing.
  assert.ok(shared(forgotten, proposalKeys({ kind: "forget", payload: { memoryId: "m2" } }, { id: "m2", state: state() })));
  const moved = changeKeys("m1", state(), state({ namespace: "self" }));
  assert.ok(shared(moved, proposalKeys({ kind: "update", payload: { memoryId: "m1", namespace: "self" } })));
  // Forgetting and saving the same words are different answers: a no to one isn't a no to the other.
  assert.equal(shared(created, forgotten), 0);
  assert.deepEqual(proposalKeys({ kind: "agent", payload: { name: "research" } }), []);
});

test("past rejections count unless the owner approved the same thing later", () => {
  const item = (body: string, status: "approved" | "rejected", day: number) => ({
    kind: "memory" as const,
    payload: { type: "fact", body },
    status,
    decidedAt: `2026-11-0${day}T00:00:00.000Z`,
  });
  const keys = pastRefusals(
    [item("One.", "rejected", 1), item("One.", "approved", 2), item("Two.", "approved", 1), item("Two.", "rejected", 2)],
    10,
  );
  assert.deepEqual(keys, ["words|two"]);
});

test("undo restores what was there, and says in words why it can't", () => {
  assert.equal(stateBefore({ before: null, after: state() }).deleted, true);
  assert.equal(stateBefore({ before: state({ body: "Old." }), after: state() }).body, "Old.");
  assert.equal(undoProblem({ after: state() }, state()), null);
  assert.match(undoProblem({ after: state() }, state({ body: "Newer." })) ?? "", /changed again/);
  assert.match(undoProblem({ after: state() }, state({ deleted: true })) ?? "", /forgotten after/);
  assert.match(undoProblem({ after: state({ deleted: true }) }, state()) ?? "", /already put back/);
  assert.match(undoProblem({ after: state() }, null) ?? "", /gone for good/);
});

test("the page's words: what happened, to whose memory, and where it loads", () => {
  const agents = [{ name: "research", namespace: "research" }];
  assert.equal(changeHeadline({ before: null, after: state() }), "Saved a memory for every agent");
  assert.equal(
    changeHeadline({ before: state({ namespace: "research" }), after: state({ namespace: "research", deleted: true }) }, agents),
    "Forgot a memory for the research department",
  );
  assert.equal(changeKind({ before: state({ pinned: false }), after: state() }), "pinned");
  assert.equal(changeKind({ before: state({ deleted: true }), after: state() }), "put back");
  assert.equal(loadsWhere(state()), "Loads in every session");
  assert.equal(loadsWhere(state({ namespace: "research" }), agents), "Loads in every research job");
  assert.equal(loadsWhere(state({ namespace: "repo:shop" })), "Loads in every session in the shop codebase");
  assert.equal(loadsWhere(state({ pinned: false })), null);
});

test("an entry opens to before and after, where, who, which run and why, all escaped", () => {
  const hostile = "<script>alert(1)</script>";
  const card = changeCard(
    change({
      before: state({ body: `Old ${hostile}` }),
      after: state({ body: `New ${hostile}` }),
      reason: hostile,
      source: `assistant:kit:${hostile}`,
    }),
    { agents: undefined, timeZone: "UTC" },
  );
  assert.doesNotMatch(card, /<script/);
  for (const words of [
    "Before",
    "After",
    "Loads in every session",
    "weekly review",
    "/departments/research",
    "https://threads.example/1",
    "Nov 30",
    "/history/change-1/undo",
  ])
    assert.ok(card.includes(words), words);
  const undone = changeCard(change({ undoneAt: "2026-11-30T16:00:00.000Z" }), { agents: undefined, timeZone: "UTC" });
  assert.match(undone, /You undid this/);
  assert.doesNotMatch(undone, /<form/);
  const badLink = change({ run: { id: "run-1", agent: "research", job: "", threadUrl: "javascript:alert(1)" } });
  assert.doesNotMatch(changeCard(badLink, { agents: undefined, timeZone: "UTC" }), /javascript:/);
});

const definitionState: DefinitionState = {
  description: "Finds sources.",
  prompt: "Work.",
  namespace: "research",
  tools: null,
  mode: "spawned",
  approval: "standard",
  routines: [],
  model: "",
  effort: "",
};
const definitionChange: DefinitionChange = {
  id: "def-1",
  at: "2026-12-02T11:00:00.000Z",
  name: "research",
  before: definitionState,
  after: { ...definitionState, description: "Finds sources. <img src=x>", mode: "inline" },
  via: "applied",
  source: "kit:laptop",
  agent: "research",
  runId: null,
  reason: "",
  undoneAt: null,
};

test("the history page states the choice, the trade-off and what happens to waiting proposals, without scripts", () => {
  const render = (mode: "approve" | "auto") =>
    historyPage({
      days: 7,
      changes: { ok: true, value: { changes: [change()], nextCursor: "next" } },
      definitions: { ok: true, value: { changes: [definitionChange], nextCursor: "older" } },
      mode: { ok: true, value: mode },
      agents: [],
      now: "2026-12-02T12:00:00.000Z",
      timeZone: "UTC",
    });
  for (const mode of ["approve", "auto"] as const) {
    assert.match(render(mode), /trade-off/);
    assert.match(render(mode), /until you notice it/);
    assert.doesNotMatch(render(mode), /<script/);
    assert.match(render(mode), /after=next/);
  }
  assert.match(render("approve"), /Proposals already waiting stay/);
  assert.match(render("approve"), /name="mode" value="auto"/);
  assert.match(render("auto"), /name="mode" value="approve"/);
  // Department changes have their own section: only what changed, as text, with their own Undo.
  const page = render("auto");
  assert.match(page, /Department changes/);
  assert.match(page, /Changed the research department/);
  assert.match(page, /What it does, before/);
  assert.doesNotMatch(page, /Its prompt, before/, "an unchanged field isn't shown as a change");
  assert.match(page, /How it runs<\/dt><dd>spawned → inline/);
  assert.match(page, /&#60;img src=x&#62;/);
  assert.doesNotMatch(page, /<img src=x>/);
  assert.match(page, /action="\/history\/departments\/def-1\/undo"/);
  assert.match(page, /Undoing puts the department back/);
  assert.match(page, /departments_after=older#department-changes/, "older department changes are a page away");
  // Paging or undoing in one list keeps the other where it was.
  const paged = historyPage({
    days: 7,
    changes: { ok: true, value: { changes: [change()], nextCursor: "next" } },
    definitions: { ok: true, value: { changes: [definitionChange], nextCursor: "older" } },
    cursors: { after: "m1", departmentsAfter: "d1" },
    mode: { ok: true, value: "auto" },
    agents: [],
    now: "2026-12-02T12:00:00.000Z",
    timeZone: "UTC",
  });
  assert.match(paged, /after=m1&#38;departments_after=older#department-changes/);
  assert.match(paged, /after=next&#38;departments_after=d1#changes/);
  assert.match(paged, /<input type="hidden" name="departments_after" value="d1">/);
  assert.match(paged, /<input type="hidden" name="after" value="m1">/);
  assert.match(
    historyPage({
      days: 1,
      changes: { ok: false, message: "Couldn't load." },
      definitions: { ok: true, value: { changes: [], nextCursor: null } },
      mode: { ok: true, value: "auto" },
      agents: [],
      now: "2026-12-02T12:00:00.000Z",
      timeZone: "UTC",
    }),
    /role="alert"/,
  );
});
