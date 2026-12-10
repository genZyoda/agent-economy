// The owner view a chat client draws (web/app-view/): every word is text,
// links open only through the model's viewHref, and the answer box shows only
// where the owner turned on AGENT_DECISIONS; otherwise each question links to
// the owner's page. The view's source never writes HTML or runs strings.
// Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { briefApp, needsYouApp, NO_BRIEF, ON_YOUR_PAGE, todayApp } from "../../worker/src/models/app-views.ts";
import { drawView } from "../app-view/draw.ts";
import { serialize, type Kid } from "../app-view/tree.ts";
import { answerOutcome, decideOutcome, UNCONFIRMED } from "../app-view/outcome.ts";
import { brief, empty, item, run } from "../../tests/support/front-page-fixtures.ts";

const ORIGIN = "https://mirror.example.com";
const hostile = "Ship it? <script>alert(1)</script> <img src=x onerror=alert(2)> [click](javascript:alert(3))";
const asking = run("q1", { agent: "cto", status: "needs_decision", needsDecision: hostile, updatedAt: "2026-11-30T14:30:00.000Z" });
const needs = (decisions: boolean) => needsYouApp({ ...empty, runs: { ok: true, value: [asking] } }, { origin: ORIGIN, decisions });

/** Every element of a drawn tree. */
function* elements(node: Kid): Generator<Exclude<Kid, string>> {
  if (typeof node === "string") return;
  yield node;
  for (const kid of node.kids) yield* elements(kid);
}

test("agent text is drawn as text: markup in it stays words, and its links open nothing the model didn't check", () => {
  const tree = drawView(needs(false));
  const html = serialize(tree);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script|<img/);
  assert.match(html, /&lt;img src=x onerror=alert\(2\)&gt;/);
  assert.doesNotMatch(html, /javascript:/);
  for (const el of elements(tree)) {
    for (const name of Object.keys(el.attrs)) assert.doesNotMatch(name, /^on|^style$|^srcdoc$/i, `${el.tag} carries ${name}`);
    if (el.open !== null)
      assert.ok(el.open.startsWith(`${ORIGIN}/`) || /^https:\/\//.test(el.open) || el.open.startsWith("t3code://"), el.open);
  }
});

test("read-only by default: a question links to the owner's page, with no answer box", () => {
  const tree = drawView(needs(false));
  const html = serialize(tree);
  assert.match(html, new RegExp(ON_YOUR_PAGE));
  assert.doesNotMatch(html, /<textarea|data-action/);
  assert.ok([...elements(tree)].some((el) => el.open === `${ORIGIN}/`));
});

test("where the owner turned on AGENT_DECISIONS, a question carries an answer box that sends through answer_run", () => {
  const tree = drawView(needs(true));
  const actions = [...elements(tree)].flatMap((el) => (el.action ? [el.action] : []));
  assert.deepEqual(actions, [{ kind: "answer", id: "q1", updatedAt: "2026-11-30T14:30:00.000Z", agent: "cto" }]);
  assert.match(serialize(tree), /<textarea name="answer"/);
});

test("proposals waiting on More are a link to the owner's page, never a button", () => {
  const view = needsYouApp(
    { ...empty, inbox: { ok: true, value: [item("i1", "memory", { type: "rule", body: "A synthetic rule." })] } },
    { origin: ORIGIN, decisions: true },
  );
  const tree = drawView(view);
  assert.ok([...elements(tree)].some((el) => el.open === `${ORIGIN}/more#inbox`));
  assert.ok(![...elements(tree)].some((el) => el.action));
});

test("today lists what was done, and sends memory changes and Undo to the history page", () => {
  const finished = run("d1", { status: "done", summary: "Merged the parser.", finishedAt: "2026-11-30T13:00:00.000Z" });
  const tree = drawView(todayApp({ ...empty, recentRuns: { ok: true, value: [finished] } }, { origin: ORIGIN, decisions: true }));
  const html = serialize(tree);
  assert.match(html, /Merged the parser\./);
  assert.ok([...elements(tree)].some((el) => el.open === `${ORIGIN}/history`));
  assert.ok(![...elements(tree)].some((el) => el.action), "Undo is never a button in the view");
});

test("a brief reads as the owner page sets it: greeting, lead, sections; and none says so", () => {
  const body = "The lead.\n\n## Markets\n\nQuiet day with **one** move.";
  const one = brief("m", { runId: "rm", title: "Morning brief", body });
  const view = briefApp(
    { ...empty, briefs: { ok: true, value: [one] }, recentRuns: { ok: true, value: [run("rm", { job: "morning-brief" })] } },
    { origin: ORIGIN, decisions: false },
    NO_BRIEF.morning,
  );
  const html = serialize(drawView(view));
  assert.match(html, /Good morning\./);
  assert.match(html, /<h4 class="op-bs-h">Markets<\/h4>/);
  assert.match(html, /Quiet day with <strong>one<\/strong> move\./);
  assert.match(
    serialize(drawView(briefApp({ ...empty }, { origin: ORIGIN, decisions: false }, NO_BRIEF.evening))),
    /No evening brief has come in yet\./,
  );
});

test("the view's source never writes HTML from data or runs strings as code", () => {
  for (const file of readdirSync("web/app-view")) {
    if (file === "vite.config.ts") continue;
    const source = readFileSync(`web/app-view/${file}`, "utf8");
    assert.doesNotMatch(
      source,
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment|\beval\(|new Function|\.style\b/,
      file,
    );
  }
  const mount = readFileSync("web/app-view/mount.ts", "utf8");
  assert.match(mount, /SAFE_ATTRIBUTE\.test\(name\)/, "mount sets only the allowed attributes");
});

test("a press counts as saved only when the tool's result shows that item answered or decided", () => {
  const json = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
  assert.deepEqual(answerOutcome({ structuredContent: { run: { id: "r1" } } }, "r1"), { saved: true });
  assert.deepEqual(answerOutcome(json({ run: { id: "r1" } }), "r1"), { saved: true }, "read from the JSON text too");
  assert.deepEqual(answerOutcome({}, "r1"), { saved: false, message: UNCONFIRMED }, "a missing result is not saved");
  assert.deepEqual(answerOutcome({ structuredContent: { run: { id: "other" } } }, "r1"), { saved: false, message: UNCONFIRMED });
  assert.deepEqual(answerOutcome({ isError: true, ...json({ error: { message: "The run changed." } }) }, "r1"), {
    saved: false,
    message: "The run changed.",
  });
  const decided = { decided: [{ id: "i1" }], failed: [], remaining: [] };
  assert.deepEqual(decideOutcome({ structuredContent: decided }, "i1"), { saved: true });
  assert.deepEqual(decideOutcome(json(decided), "i1"), { saved: true });
  assert.deepEqual(decideOutcome({ content: [{ type: "text", text: "not json" }] }, "i1"), { saved: false, message: UNCONFIRMED });
  assert.deepEqual(decideOutcome({ structuredContent: { decided: [], failed: [{ id: "i1", message: "Already decided." }] } }, "i1"), {
    saved: false,
    message: "Already decided.",
  });
  assert.deepEqual(decideOutcome({ structuredContent: { decided: [], failed: [], remaining: ["i1"] } }, "i1"), {
    saved: false,
    message: UNCONFIRMED,
  });
});
