// The front page as React draws it, rendered on Node: the key states (nothing
// waiting, several proposals, a run asking a question, a hostile record), every
// agent-written string shown as text, every button where the owner expects it.
// Clicking (in place, no reload, no scroll) is checked by hand in a browser
// against `wrangler dev`; what each button says in each state is checked in
// tests/approval-model.test.ts, and the requests the buttons send in
// tests/integration/front-page.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { frontPageView, type FrontPageInput } from "../../worker/src/models/front-page.ts";
import { HUES } from "../../worker/src/models/approval.ts";
import type { AgentDefinition, Exchange } from "../../worker/src/models/mirror.ts";
import { STYLE } from "../../worker/src/views/style.ts";
import { brief, department, empty, item, NOW, run } from "../../tests/support/front-page-fixtures.ts";
import { Edition } from "../src/front-page.tsx";
import { keepSettled } from "../src/settled.ts";

const render = (input: FrontPageInput, settled: ReadonlySet<string> = new Set()) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <Edition view={frontPageView(input)} settled={settled} chooseLog={() => {}} />
    </QueryClientProvider>,
  );

test("an empty inbox: the masthead, a quiet lead and both empty states", () => {
  const html = render(empty);
  assert.match(html, /<h1 class="nameplate">The Mirror<\/h1>/);
  assert.match(html, /<span class="dateline">Monday, November 30, 2026<\/span>/);
  assert.match(html, /<h2 id="lead" class="headline">Nothing needs you today<\/h2>/);
  assert.match(html, /Nothing is waiting on you\./);
  assert.match(html, /No proposals to decide\./);
  assert.match(html, /<form action="\/logout" method="post">/);
  assert.doesNotMatch(html, /class="jump"/);
  assert.doesNotMatch(html, /<script/i);
});

test("several inbox items each read in plain words, with Approve and Reject and the internals behind a toggle", () => {
  const html = render({
    ...empty,
    inbox: {
      ok: true,
      value: [
        item(
          "i-1",
          "memory",
          { type: "preference", body: "Short <b>replies</b>, please." },
          { source: 'assistant:kit:laptop — "mirror-cli"' },
        ),
        item("i-2", "recommendation", { text: "Cite sources." }, { namespace: "research", agent: "research" }),
        item("i-3", "agent", { name: "sales", description: "Finds customers." }, { namespace: "sales", source: "owner" }),
      ],
    },
  });
  assert.match(html, /Inbox<span class="muted"> \(3\)<\/span>/);
  assert.match(html, /<h2 id="lead" class="headline">3 proposals wait for your yes or no<\/h2>/);
  assert.match(html, /<a href="#inbox">Decide 3 proposals<\/a>/);
  assert.match(
    html,
    /<h3 id="inbox-i-1">Remember about you<\/h3><div class="body"><div class="md quote"><p>Short &lt;b&gt;replies&lt;\/b&gt;, please\.<\/p><\/div>/,
  );
  assert.match(html, /<h3 id="inbox-i-2">Add a standing rule for the research department<\/h3>/);
  assert.match(html, /<h3 id="inbox-i-3">Add the sales department<\/h3>/);
  assert.match(html, /From an agent on laptop/);
  assert.match(html, /From the research department on synthetic-laptop/);
  assert.match(html, /From you/);
  assert.equal(html.match(/<button type="button" class="approve"[^>]*>Approve/g)?.length, 3);
  assert.equal(html.match(/<button type="button" class="reject"[^>]*>Reject/g)?.length, 3);
  // The caller string and the item id show only inside the details toggle.
  const outside = html.replace(/<details class="more">[\s\S]*?<\/details>/g, "");
  assert.doesNotMatch(outside, /mirror-cli|assistant:kit|i-1<|i-2</);
  assert.match(html, /<dt>Proposed by<\/dt><dd>assistant:kit:laptop — &quot;mirror-cli&quot;<\/dd>/);
  assert.match(html, /<dt>Item<\/dt><dd>i-1<\/dd>/);
  assert.doesNotMatch(html, /<script|<b>/i);
});

test("a run that needs a decision leads the page with its question and an answer box", () => {
  const asking = run("run-1", {
    agent: "cto",
    status: "needs_decision",
    needsDecision: "Approve the <merge>?",
    summary: "Opened the pull request.",
    threadUrl: "https://example.com/pr/1",
    updatedAt: "2026-11-30T12:00:00.000Z",
  });
  const html = render({ ...empty, runs: { ok: true, value: [asking] }, recentRuns: { ok: true, value: [asking, run("run-2")] } });
  assert.match(html, /<h2 id="lead" class="headline">One question is waiting on your answer<\/h2>/);
  assert.match(html, /<a href="#needs-you">Answer the question<\/a>/);
  assert.match(html, /Needs you<span class="muted"> \(1\)<\/span>/);
  assert.match(html, /<span class="kicker">The cto department asks<\/span>/);
  assert.match(html, /<h3 id="run-run-1">Approve the &lt;merge&gt;\?<\/h3>/);
  assert.match(html, /<textarea name="decision"[^>]*required=""/);
  assert.match(html, /<a href="https:\/\/example\.com\/pr\/1" rel="noreferrer noopener">Open the thread<\/a>/);
  assert.match(html, /<h2 id="this-week">This week<span class="muted"> \(2\)/);
  assert.match(html, /This week your departments ran 2 jobs: 1 done, 1 waiting on your answer\./);
  assert.doesNotMatch(html, /<script/i);
});

test("a settled card stays where it was after the data moves on", () => {
  const first = item("i-1", "recommendation", { text: "One." });
  const second = item("i-2", "recommendation", { text: "Two." });
  const third = item("i-3", "recommendation", { text: "Three." });
  assert.deepEqual(
    keepSettled([first, second, third], [first, third], new Set(["i-2"])).map((i) => i.id),
    ["i-1", "i-2", "i-3"],
  );
  assert.deepEqual(
    keepSettled([first, second], [second], new Set(["i-1"])).map((i) => i.id),
    ["i-1", "i-2"],
    "the first one stays first",
  );
  assert.deepEqual(
    keepSettled([first, second], [second], new Set()).map((i) => i.id),
    ["i-2"],
    "only what the owner settled here is kept",
  );
  assert.deepEqual(
    keepSettled([first], [first, second], new Set(["i-1"])).map((i) => i.id),
    ["i-1", "i-2"],
  );
});

const hostileDepartment: AgentDefinition = {
  ...department("research"),
  description: "<script>Finds things",
  prompt: "<img src=x onerror=alert(1)>",
  routines: [{ name: "weekly", cadenceHours: 168, prompt: "<b>review</b>" }],
};
const hostileExchange: Exchange = {
  id: 'x"1',
  from: "writing",
  to: "research",
  question: "<script>What do we know?",
  answer: "<img src=x>",
  status: "answered",
  runId: "",
  threadUrl: "javascript:alert(1)",
  createdAt: NOW,
  answeredAt: NOW,
  updatedAt: NOW,
};

test("everything an agent, connector or client wrote shows as text, never as markup or a script link", () => {
  const html = render({
    ...empty,
    inbox: {
      ok: true,
      value: [{ ...item('x"><script>', "recommendation", { text: "<img src=x onerror=alert(1)>" }), reason: "</p><script>" }],
    },
    runs: { ok: false, message: "Couldn't load runs. <b>" },
    departments: { ok: true, value: [hostileDepartment, department("<b>odd")] },
    exchanges: { ok: true, value: [hostileExchange] },
    connections: {
      ok: true,
      value: [
        {
          id: 'k"1',
          clientName: "<script>Kit on laptop",
          redirectHost: "",
          resource: "kit",
          scopes: ["mirror:read"],
          createdAt: NOW,
          lastUsedAt: null,
          expiresAt: null,
        },
      ],
    },
    memoryLog: {
      ok: true,
      value: [
        {
          id: "l1",
          at: NOW,
          op: "missed",
          sessionId: "<s>",
          agent: "<script>a",
          memoryIds: ["<m>"],
          query: "<img src=x>",
          outcome: "</li>",
          reason: "<script>why",
          runId: null,
          namespaces: ["<ns>"],
          harness: "",
          repo: "",
          source: "",
          traffic: "",
          contextChars: null,
        },
      ],
    },
    logOp: "missed",
    briefs: {
      ok: true,
      value: [
        {
          id: "b1",
          runId: "r",
          agent: "writing",
          kind: "digest",
          title: "<script>news",
          body: "<img src=x>",
          items: [{ key: "k", title: "<b>Story", url: "javascript:alert(1)", source: { type: "news", name: "<i>site" } }],
          blocks: [],
          createdAt: NOW,
        },
      ],
    },
  });
  assert.doesNotMatch(html, /<script|<img|<b>|<i>|<\/li><\/li>|javascript:/i);
  assert.match(html, /&lt;script&gt;Kit on laptop/);
  assert.match(html, /Couldn&#x27;t load runs\. &lt;b&gt;/);
  assert.match(html, /id="inbox-x&quot;&gt;&lt;script&gt;"/);
  assert.match(html, /&lt;img src=x&gt;/);
  assert.match(html, /<option value="missed" selected="">/);
  assert.match(html, /href="\/departments\/research"/);
  assert.match(html, /href="\/departments\/%3Cb%3Eodd"/);
  assert.match(html, /<strong>&lt;b&gt;Story<\/strong>/, "an item whose address isn't http(s) is shown without a link");
});

test("the harbour links every department, escaped, with no script or outside image", () => {
  const html = render({
    ...empty,
    departments: { ok: true, value: [department("research"), department("<b>odd")] },
    recentRuns: { ok: true, value: [run("1", { startedAt: NOW }), run("2", { startedAt: NOW })] },
  });
  const scene = html.slice(html.indexOf('<div class="harbour sky-day">'), html.indexOf('<nav class="index"'));
  assert.match(scene, /<a href="\/departments\/research">/);
  assert.match(scene, /<strong>research<\/strong><span>2 runs<\/span>/);
  assert.match(scene, /<strong>&lt;b&gt;odd<\/strong>/);
  // Each house is drawn once, on the quay: its two runs this week light two windows.
  assert.equal(scene.match(/class="lit"/g)?.length, 2);
  assert.doesNotMatch(html, /<script|<img|<image|<b>|url\((?!#)/i);
  assert.match(render({ ...empty, departments: { ok: false, message: "Couldn't load." } }), /<div class="town"><\/div>/);
});

test("white text is readable on every department colour, and on the lighthouse's, the setting's and the ledger's", () => {
  const colours = [...STYLE.matchAll(/--hue:#([0-9a-f]{6})/g)].map((match) => match[1] ?? "");
  assert.equal([...STYLE.matchAll(/\.hue-\d\{--hue:/g)].length, HUES);
  assert.equal(colours.length, HUES + 4);
  for (const colour of colours) {
    const [r = 0, g = 0, b = 0] = [0, 2, 4].map((at) => {
      const channel = parseInt(colour.slice(at, at + 2), 16) / 255;
      return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    assert.ok(1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 4.5, `#${colour}`);
  }
});

test("a brief shows the reactions the owner already chose, pressed and ticked", () => {
  const html = render({
    ...empty,
    briefs: { ok: true, value: [brief("b-1", { items: [{ key: "x", title: "Rates" }] })] },
    reactions: [
      { id: "r1", briefId: "b-1", itemKey: "x", reaction: "less", note: "", memoryId: null, createdAt: NOW },
      { id: "r2", briefId: "b-1", itemKey: null, reaction: "saved", note: "", memoryId: null, createdAt: NOW },
    ],
  });
  assert.match(html, /aria-pressed="true">Less like this ✓<span class="visually-hidden">: Rates<\/span>/);
  assert.match(html, /aria-pressed="false">More like this<span class="visually-hidden">: Rates<\/span>/);
  assert.match(html, /aria-pressed="true">Save ✓<span class="visually-hidden">: Brief b-1<\/span>/);
  assert.equal(html.match(/aria-pressed="true"/g)?.length, 2);
});

test("a proposal card names its memory and links to the thread that proposed it", () => {
  const proposed = (id: string, memoryId: string, runId: string | null) =>
    item(
      id,
      "pin",
      { memoryId, pinned: false, expectedVersion: 1, body: id === "p1" ? "Rule about <design> taste." : "Rule about the weather." },
      { runId },
    );
  const html = render({
    ...empty,
    inbox: { ok: true, value: [proposed("p1", "m-a", "run-1"), proposed("p2", "m-b", "run-2")] },
    proposalThreads: new Map([["run-1", "t3-thread://v2/env-1/mcp:thread-1"]]),
  });
  assert.match(html, /<h3 id="inbox-p1">[^<]+<span class="subject">“Rule about &lt;design&gt; taste\.”<\/span><\/h3>/);
  assert.match(html, /<h3 id="inbox-p2">[^<]+<span class="subject">“Rule about the weather\.”<\/span><\/h3>/);
  const first = html.slice(html.indexOf('id="inbox-p1"'), html.indexOf('id="inbox-p2"'));
  assert.match(first, /href="t3code:\/\/threads\/env-1\/mcp%3Athread-1"/);
  const second = html.slice(html.indexOf('id="inbox-p2"'));
  assert.doesNotMatch(second.slice(0, second.indexOf("</article>")), /t3code:/);
});

test("a question asked again on a run it was answered on is a new card, and a failed mode read claims neither mode", () => {
  const asked = (updatedAt: string) => ({
    ok: true as const,
    value: [run("q", { status: "needs_decision", needsDecision: "Ship it?", updatedAt })],
  });
  // The settled set holds the run: the old answer stays only while the data still has that version.
  const first = render({ ...empty, runs: asked(NOW) }, new Set(["q"]));
  const again = render({ ...empty, runs: asked("2026-11-30T16:00:00.000Z") }, new Set(["q"]));
  assert.match(first, /Send answer/);
  assert.match(again, /Send answer/);
  const unknown = render({ ...empty, memory: { mode: null, changes: { ok: true, value: [] }, cut: false } });
  assert.match(unknown, /Couldn&#x27;t read whether memory changes wait for you/);
  assert.doesNotMatch(unknown, /apply without waiting for you/);
});

test("the page never writes HTML from data, and never runs code it didn't ship", () => {
  for (const file of readdirSync("web/src")) {
    const source = readFileSync(`web/src/${file}`, "utf8");
    assert.doesNotMatch(
      source,
      /dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/,
      file,
    );
    assert.doesNotMatch(source, /style=\{/, `${file}: inline styles are refused by the page's CSP; use the stylesheet`);
  }
});

test("a brief's Markdown is drawn: headings, bold, lists and links by their label, a long one previewed without raw markers", () => {
  const body = [
    "## Needs you",
    "",
    "**Questions from agents**",
    "",
    "- [PR 39](https://github.com/example/repo/pull/39) is green.",
    "",
    "Page: https://claude.ai/artifact/abc",
    "",
    "<b>raw</b> [bad](javascript:alert(1))",
  ].join("\n");
  const short = render({ ...empty, briefs: { ok: true, value: [brief("b-1", { title: "Night brief", body })] } });
  assert.match(
    short,
    /<div class="md small"><h4>Needs you<\/h4><p><strong>Questions from agents<\/strong><\/p><ul><li><a href="https:\/\/github.com\/example\/repo\/pull\/39" rel="noreferrer noopener">PR 39<\/a> is green\.<\/li><\/ul>/,
  );
  assert.match(
    short,
    /<p>Page: <a href="https:\/\/claude.ai\/artifact\/abc" rel="noreferrer noopener">https:\/\/claude.ai\/artifact\/abc<\/a><\/p>/,
  );
  assert.match(short, /<p>&lt;b&gt;raw&lt;\/b&gt; bad<\/p>/);
  assert.doesNotMatch(short, /##|\*\*|\]\(|javascript:|<b>/);
  assert.doesNotMatch(short, /Read it all/);

  const long = render({
    ...empty,
    briefs: {
      ok: true,
      value: [brief("b-2", { body: `${body}\n\n${"More words with [a link](https://example.com/l) and **bold** here. ".repeat(12)}` })],
    },
  });
  assert.match(long, /<div class="md small preview"><h4>Needs you<\/h4>/);
  assert.match(long, /<details><summary>Read it all<\/summary><div class="md small"><h4>Needs you<\/h4>/);
  assert.match(long, /…<\/p><\/div><details>/, "the preview ends with an ellipsis before the toggle");
  assert.doesNotMatch(long, /##|\*\*|\]\(|javascript:|<b>/);
});

test("a brief nested thousands deep still leaves the front page drawn", () => {
  const html = render({
    ...empty,
    briefs: { ok: true, value: [brief("deep", { body: `${"> ".repeat(9_000)}x` }), brief("lists", { body: `${"- ".repeat(9_000)}y` })] },
  });
  assert.match(html, /<h2 id="briefs">Today&#x27;s briefs<\/h2>/);
  assert.match(html, /id="brief-deep"/);
  assert.match(html, /id="brief-lists"/);
});

test("Markdown is drawn wherever an agent's words show: a proposal, its reason, a question, a summary, an exchange, a department and the log", () => {
  const rule =
    "## Remember on feedback\n\nSave it **right away**:\n\n- A request is a `job`.\n- See [the guide](https://example.com/guide).";
  const html = render({
    ...empty,
    inbox: { ok: true, value: [item("i-1", "memory", { type: "rule", body: rule }, { reason: "You said it **twice**." })] },
    runs: {
      ok: true,
      value: [
        run("r-1", {
          status: "needs_decision",
          needsDecision: "**Merge** `PR 14`?\n\n1. It is green.\n2. Review passed.",
          summary: "Opened the *pull request*.\n\n- ran `npm test`",
        }),
      ],
    },
    departments: { ok: true, value: [{ ...department("research"), description: "Finds **things** fast." }] },
    exchanges: {
      ok: true,
      value: [
        {
          ...hostileExchange,
          question: "What do we **know**?",
          answer: "1. `alpha`\n2. [beta](https://example.com/beta) <b>raw</b>",
        },
      ],
    },
    memoryLog: {
      ok: true,
      value: [
        {
          id: "l-1",
          at: NOW,
          op: "missed",
          sessionId: "",
          agent: "research",
          memoryIds: [],
          query: "",
          outcome: "",
          reason: "Should have saved **the rule**.",
          runId: null,
          namespaces: [],
          harness: "",
          repo: "",
          source: "",
          traffic: "",
          contextChars: null,
        },
      ],
    },
  });
  // The proposal, faithfully: the link's address shows beside its label.
  assert.match(
    html,
    /<div class="md quote"><h4>Remember on feedback<\/h4><p>Save it <strong>right away<\/strong>:<\/p><ul><li>A request is a <code>job<\/code>\.<\/li>/,
  );
  assert.match(html, /<a href="https:\/\/example.com\/guide" rel="noreferrer noopener">the guide<\/a> \(https:\/\/example.com\/guide\)/);
  assert.match(html, /<span class="label">Why<\/span><div class="md"><p>You said it <strong>twice<\/strong>\.<\/p><\/div>/);
  // The question's first paragraph is the card's heading; the rest sits under it.
  assert.match(html, /<h3 id="run-r-1"><strong>Merge<\/strong> <code>PR 14<\/code>\?<\/h3>/);
  assert.match(html, /<div class="md ask-more"><ol><li>It is green\.<\/li><li>Review passed\.<\/li><\/ol><\/div>/);
  assert.match(
    html,
    /<div class="md muted"><p>Opened the <em>pull request<\/em>\.<\/p><ul><li>ran <code>npm test<\/code><\/li><\/ul><\/div>/,
  );
  assert.match(html, /<p>Finds <strong>things<\/strong> fast\.<\/p>/);
  assert.match(html, /<p>What do we <strong>know<\/strong>\?<\/p>/);
  assert.match(
    html,
    /<ol><li><code>alpha<\/code><\/li><li><a href="https:\/\/example.com\/beta" rel="noreferrer noopener">beta<\/a> &lt;b&gt;raw&lt;\/b&gt;<\/li><\/ol>/,
  );
  assert.match(html, /<p>Should have saved <strong>the rule<\/strong>\.<\/p>/);
  assert.doesNotMatch(html, /\*\*|## |\]\(|<b>/);
});
