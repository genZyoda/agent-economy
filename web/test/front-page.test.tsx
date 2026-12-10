// The owner page and its More page as React draws them, rendered on Node: the
// key states (nothing waiting, a run asking a question, the queue's lines, a
// brief with a chart, proposals on More, a hostile record), every
// agent-written string shown as text, every button where the owner expects
// it. Clicking (in place, no reload, no scroll) is checked by hand in a
// browser against `wrangler dev`; what each button says in each state is
// checked in tests/approval-model.test.ts, and the requests the buttons send
// in tests/integration/front-page.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { frontPageView, type FrontPageInput } from "../../worker/src/models/front-page.ts";
import { morePageView, type MorePageInput } from "../../worker/src/models/more-page.ts";
import { HUES } from "../../worker/src/models/approval.ts";
import type { AgentDefinition, Exchange } from "../../worker/src/models/mirror.ts";
import { STYLE } from "../../worker/src/views/style.ts";
import { brief, department, empty, emptyMore, item, NOW, run } from "../../tests/support/front-page-fixtures.ts";
import { Edition } from "../src/front-page.tsx";
import { MoreEdition } from "../src/more-page.tsx";
import { keepSettled } from "../src/settled.ts";

const render = (input: FrontPageInput, settled: ReadonlySet<string> = new Set()) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <Edition view={frontPageView(input)} settled={settled} />
    </QueryClientProvider>,
  );

const renderMore = (input: MorePageInput, settled: ReadonlySet<string> = new Set()) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MoreEdition view={morePageView(input)} settled={settled} chooseLog={() => {}} />
    </QueryClientProvider>,
  );

test("nothing waiting: the bar, a quiet headline and the three sections' empty states, with the way to More", () => {
  const html = render(empty);
  assert.match(html, /<a class="nameplate" href="\/">The Mirror<\/a>/);
  assert.match(html, /<span class="dateline">Monday, November 30, 2026<\/span>/);
  assert.match(html, /<h2 class="op-headline">Nothing needs you right now<\/h2>/);
  assert.match(html, /<h2 id="needs-you">Needs you<\/h2>/);
  assert.match(html, /<h2 id="done">Done in the last 24 hours<\/h2>/);
  assert.match(html, /<h2 id="briefs">/);
  assert.equal(html.match(/class="op-empty"/g)?.length, 3);
  assert.match(html, /<a href="\/more#inbox">Proposals<\/a>/);
  assert.match(html, /<form action="\/logout" method="post">/);
  // Nothing from the old front page: no proposals, no approval framing, no memory switch.
  assert.doesNotMatch(html, /class="approve"|class="reject"|memory-mode|Approve|Reject/);
  assert.doesNotMatch(html, /<script/i);
});

test("a run that needs a decision leads Needs you with its question and an answer box", () => {
  const asking = run("run-1", {
    agent: "cto",
    status: "needs_decision",
    needsDecision: "Approve the <merge>?",
    summary: "Opened the pull request.",
    threadUrl: "https://example.com/pr/1",
    updatedAt: "2026-11-30T12:00:00.000Z",
  });
  const html = render({ ...empty, runs: { ok: true, value: [asking] } });
  assert.match(html, /<h2 class="op-headline">One thing needs you<\/h2>/);
  assert.match(html, /<h3 id="run-run-1">Approve the &lt;merge&gt;\?<\/h3>/);
  assert.match(html, /<textarea name="decision"[^>]*required=""/);
  assert.match(html, /<a href="https:\/\/example\.com\/pr\/1" rel="noreferrer noopener">Open the thread<\/a>/);
  assert.doesNotMatch(html, /<script/i);
});

test("the queue's lines show under Needs you with their app and link; proposals point to More", () => {
  const html = render({
    ...empty,
    inbox: { ok: true, value: [item("p1", "memory", { type: "rule", body: "Be brief." })] },
    queue: {
      ok: true,
      value: brief("q", {
        kind: "queue",
        title: "Queue",
        body: "What waits.",
        items: [
          { key: "pr", title: "PR #7 is <ready>", app: "github", tier: "blocks", url: "https://example.com/pr/7" },
          { key: "bad", title: "A reply is owed", app: "gmail", tier: "waiting", url: "javascript:alert(1)" },
          { key: "done", title: "Pull requests merged", app: "github", tier: "fyi", count: 2 },
        ],
      }),
    },
  });
  assert.match(html, /PR #7 is &lt;ready&gt;/);
  assert.match(html, /href="https:\/\/example\.com\/pr\/7"/);
  assert.match(html, /A reply is owed/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /One proposal waits for your yes or no/);
  assert.match(html, /href="\/more#inbox"/);
  assert.match(html, /Pull requests merged \(2\)/, "a finished line is listed under Done");
  assert.doesNotMatch(html, /class="approve"/, "proposals are decided on More, not here");
});

test("Done lists the last day in one line each, and a persona change shows its words without opening", () => {
  const html = render({
    ...empty,
    recentRuns: { ok: true, value: [run("r1", { status: "done", finishedAt: NOW, summary: "Shipped **it**." })] },
    memory: {
      mode: "auto",
      cut: false,
      changes: {
        ok: true,
        value: [
          {
            id: "c1",
            at: NOW,
            memoryId: "m1",
            before: null,
            after: { namespace: "global", type: "persona", body: "You are <calm>.", pinned: true, deleted: false },
            via: "applied",
            source: "owner",
            agent: "",
            runId: null,
            reason: "",
            undoneAt: null,
            run: null,
          },
        ],
      },
    },
  });
  assert.equal(html.match(/<li class="op-done /g)?.length, 2);
  assert.doesNotMatch(html, /<details open/, "every row starts closed");
  assert.match(html, /You are &lt;calm&gt;\./);
  assert.match(html, />Undo</);
  assert.match(html, /<strong>it<\/strong>/);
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

test("More: several proposals each read in plain words, with Approve and Reject and the internals behind a toggle", () => {
  const html = renderMore({
    ...emptyMore,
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
  assert.match(html, /<a href="\/">← Back to what needs you<\/a>/);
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
  // The memory setting, in words, with the way to change it.
  assert.match(html, /Memory changes wait for your yes or no here\./);
  assert.match(html, /href="\/history#memory-mode"/);
  assert.doesNotMatch(html, /<script|<b>/i);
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
  const front = render({
    ...empty,
    runs: { ok: false, message: "Couldn't load runs. <b>" },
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
  assert.doesNotMatch(front, /<script|<img|<b>|<i>|javascript:/i);
  assert.match(front, /Couldn&#x27;t load runs\. &lt;b&gt;/);
  assert.match(front, /&lt;img src=x&gt;/);
  assert.match(front, /<strong>&lt;b&gt;Story<\/strong>/, "an item whose address isn't http(s) is shown without a link");

  const more = renderMore({
    ...emptyMore,
    inbox: {
      ok: true,
      value: [{ ...item('x"><script>', "recommendation", { text: "<img src=x onerror=alert(1)>" }), reason: "</p><script>" }],
    },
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
  });
  assert.doesNotMatch(more, /<script|<img|<b>|<i>|<\/li><\/li>|javascript:/i);
  assert.match(more, /&lt;script&gt;Kit on laptop/);
  assert.match(more, /id="inbox-x&quot;&gt;&lt;script&gt;"/);
  assert.match(more, /<option value="missed" selected="">/);
  assert.match(more, /href="\/departments\/research"/);
  assert.match(more, /href="\/departments\/%3Cb%3Eodd"/);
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

test("a brief reads as a lead, its sections with a jump to each, and a chart drawn as SVG from the Worker's points", () => {
  const html = render({
    ...empty,
    recentRuns: { ok: true, value: [run("r-m", { agent: "routine", job: "morning-brief" })] },
    briefs: {
      ok: true,
      value: [
        brief("m", {
          runId: "r-m",
          title: "Tuesday",
          body: "The short of it.\n\n## Markets\n\nQuiet day.\n\n## Work\n\nTwo merged.",
          blocks: [
            {
              type: "chart",
              key: "idx",
              title: "Index <today>",
              range: "3M",
              annotations: [],
              asOf: NOW,
              series: [
                {
                  symbol: "IDX",
                  source: { name: "Example data" },
                  points: [
                    { t: "2026-11-25", c: 100 },
                    { t: "2026-11-26", c: 101 },
                    { t: "2026-11-27", c: 100.5 },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    },
  });
  assert.match(html, /<span class="kicker">Morning brief · routine<\/span>/);
  assert.match(html, /<div class="md op-lead-text"><p>The short of it\.<\/p><\/div>/);
  assert.match(html, /<h4 class="op-bs-h">Markets<\/h4>/);
  assert.match(html, /<h4 class="op-bs-h">Work<\/h4>/);
  assert.match(html, /<a href="#brief-m-markets">Markets<\/a>/);
  assert.match(html, /<svg[^>]*role="img"/);
  assert.match(html, /<polyline[^>]*points="[\d. ,]+"/);
  assert.match(html, /Index &lt;today&gt;/);
  assert.doesNotMatch(html, /##|<script/);
});

test("a question asked again on a run it was answered on is a new card", () => {
  const asked = (updatedAt: string) => ({
    ok: true as const,
    value: [run("q", { status: "needs_decision", needsDecision: "Ship it?", updatedAt })],
  });
  // The settled set holds the run: the old answer stays only while the data still has that version.
  const first = render({ ...empty, runs: asked(NOW) }, new Set(["q"]));
  const again = render({ ...empty, runs: asked("2026-11-30T16:00:00.000Z") }, new Set(["q"]));
  assert.match(first, /Send answer/);
  assert.match(again, /Send answer/);
  const unknown = renderMore({ ...emptyMore, mode: null });
  assert.match(unknown, /Couldn&#x27;t read whether memory changes wait for you/);
  assert.doesNotMatch(unknown, /Memory changes apply at once/);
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
  // The WebMCP tools reach only the page's reads and three actions, each after the owner's press; never merging,
  // money, publishing, the memory setting, connections or tokens.
  const tools = readFileSync("web/src/webmcp.ts", "utf8");
  assert.doesNotMatch(tools, /revokeConnection|memory-mode|app-pass|\/v1\/owner|merge|spend|publish|token|react\(/i);
  assert.match(tools, /askOwner\(/, "acting tools go through the owner's confirmation");
});

test("a brief's Markdown is drawn: headings, bold, lists and links by their label, raw HTML as text", () => {
  const body = [
    "Lead line.",
    "",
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
  const html = render({ ...empty, briefs: { ok: true, value: [brief("b-1", { title: "Night brief", body })] } });
  assert.match(html, /<h4 class="op-bs-h">Needs you<\/h4>/);
  assert.match(
    html,
    /<p><strong>Questions from agents<\/strong><\/p><ul><li><a href="https:\/\/github.com\/example\/repo\/pull\/39" rel="noreferrer noopener">PR 39<\/a> is green\.<\/li><\/ul>/,
  );
  assert.match(
    html,
    /<p>Page: <a href="https:\/\/claude.ai\/artifact\/abc" rel="noreferrer noopener">https:\/\/claude.ai\/artifact\/abc<\/a><\/p>/,
  );
  assert.match(html, /<p>&lt;b&gt;raw&lt;\/b&gt; bad<\/p>/);
  assert.doesNotMatch(html, /##|\*\*|\]\(|javascript:|<b>/);
});

test("a brief nested thousands deep still leaves the page drawn", () => {
  const html = render({
    ...empty,
    briefs: { ok: true, value: [brief("deep", { body: `${"> ".repeat(9_000)}x` }), brief("lists", { body: `${"- ".repeat(9_000)}y` })] },
  });
  assert.match(html, /<h2 id="briefs">/);
  assert.match(html, /id="brief-deep"/);
  assert.match(html, /id="brief-lists"/);
});

test("Markdown is drawn wherever an agent's words show: a question, a summary, a proposal, its reason, an exchange, a department and the log", () => {
  const front = render({
    ...empty,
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
  });
  // The question's first paragraph is the card's heading; the rest sits under it.
  assert.match(front, /<h3 id="run-r-1"><strong>Merge<\/strong> <code>PR 14<\/code>\?<\/h3>/);
  assert.match(front, /<div class="md ask-more"><ol><li>It is green\.<\/li><li>Review passed\.<\/li><\/ol><\/div>/);
  assert.match(
    front,
    /<div class="md muted"><p>Opened the <em>pull request<\/em>\.<\/p><ul><li>ran <code>npm test<\/code><\/li><\/ul><\/div>/,
  );
  assert.doesNotMatch(front, /\*\*|## |\]\(|<b>/);

  const rule =
    "## Remember on feedback\n\nSave it **right away**:\n\n- A request is a `job`.\n- See [the guide](https://example.com/guide).";
  const more = renderMore({
    ...emptyMore,
    inbox: { ok: true, value: [item("i-1", "memory", { type: "rule", body: rule }, { reason: "You said it **twice**." })] },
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
    more,
    /<div class="md quote"><h4>Remember on feedback<\/h4><p>Save it <strong>right away<\/strong>:<\/p><ul><li>A request is a <code>job<\/code>\.<\/li>/,
  );
  assert.match(more, /<a href="https:\/\/example.com\/guide" rel="noreferrer noopener">the guide<\/a> \(https:\/\/example.com\/guide\)/);
  assert.match(more, /<span class="label">Why<\/span><div class="md"><p>You said it <strong>twice<\/strong>\.<\/p><\/div>/);
  assert.match(more, /<p>Finds <strong>things<\/strong> fast\.<\/p>/);
  assert.match(more, /<p>What do we <strong>know<\/strong>\?<\/p>/);
  assert.match(
    more,
    /<ol><li><code>alpha<\/code><\/li><li><a href="https:\/\/example.com\/beta" rel="noreferrer noopener">beta<\/a> &lt;b&gt;raw&lt;\/b&gt;<\/li><\/ol>/,
  );
  assert.match(more, /<p>Should have saved <strong>the rule<\/strong>\.<\/p>/);
  assert.doesNotMatch(more, /\*\*|## |\]\(|<b>/);
});

test("a section that couldn't load says so instead of its quiet empty sentence", () => {
  const html = render({
    ...empty,
    runs: { ok: false, message: "Couldn't load the questions waiting on you." },
    recentRuns: { ok: false, message: "Couldn't load what your departments finished." },
  });
  assert.match(html, /Couldn&#x27;t load all of it/);
  assert.match(html, /Part of this page couldn&#x27;t be loaded/);
  assert.doesNotMatch(html, /All quiet|Nothing needs you right now/);
  assert.equal(html.match(/class="op-empty"/g)?.length, 1, "only Briefs, which did load, says it is empty");
});
