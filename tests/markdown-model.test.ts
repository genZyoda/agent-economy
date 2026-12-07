// A brief's Markdown read into blocks the page draws as text: headings, bold,
// lists and links by their label, bare addresses made links, raw HTML kept as
// text, only safe addresses linked, and previews cut on the Markdown's
// structure (never inside a link or a `**`).
import test from "node:test";
import assert from "node:assert/strict";
import { BRIEF_BODY_PREVIEW, briefBody, briefLinkHref, briefPreview } from "../worker/src/models/approval.ts";
import {
  clipBlocks,
  markdownPlain,
  MAX_DEPTH,
  MdBlockSchema,
  tangled,
  type MdBlock,
  type MdInline,
} from "../worker/src/models/markdown.ts";

const NIGHT = [
  "## Needs you",
  "",
  "**Questions from agents**",
  "",
  "- [CTO · open-source-ready](https://github.com/example/repo/pull/39) waits on a naming choice.",
  "- [PR 39](https://github.com/example/repo/pull/39) is green and ready.",
  "",
  "Page: https://claude.ai/artifact/00000000-0000-0000-0000-000000000000",
].join("\n");

/** Every link in some blocks, as [label, href]. */
function links(blocks: readonly MdBlock[]): [string, string][] {
  const out: [string, string][] = [];
  const words = (nodes: readonly MdInline[]): string =>
    nodes.map((n) => (n.kind === "text" || n.kind === "code" ? n.text : n.kind === "break" ? " " : words(n.children))).join("");
  const walk = (nodes: readonly MdInline[]) => {
    for (const n of nodes) {
      if (n.kind === "link") out.push([words(n.children), n.href]);
      if (n.kind === "strong" || n.kind === "em" || n.kind === "del" || n.kind === "link") walk(n.children);
    }
  };
  const visit = (b: MdBlock) => {
    if (b.kind === "heading" || b.kind === "paragraph") walk(b.children);
    if (b.kind === "list") b.items.forEach((item) => item.blocks.forEach(visit));
    if (b.kind === "quote") b.blocks.forEach(visit);
    if (b.kind === "table") [b.header, ...b.rows].forEach((row) => row.forEach(walk));
  };
  blocks.forEach(visit);
  return out;
}

test("a night brief reads as headings, bold, a list and links by their label, with the bare address made a link", () => {
  const blocks = briefBody(NIGHT);
  assert.deepEqual(blocks[0], { kind: "heading", level: "major", children: [{ kind: "text", text: "Needs you" }] });
  assert.deepEqual(blocks[1], {
    kind: "paragraph",
    children: [{ kind: "strong", children: [{ kind: "text", text: "Questions from agents" }] }],
  });
  assert.equal(blocks[2]?.kind, "list");
  assert.deepEqual(links(blocks), [
    ["CTO · open-source-ready", "https://github.com/example/repo/pull/39"],
    ["PR 39", "https://github.com/example/repo/pull/39"],
    ["https://claude.ai/artifact/00000000-0000-0000-0000-000000000000", "https://claude.ai/artifact/00000000-0000-0000-0000-000000000000"],
  ]);
  const plain = markdownPlain(blocks);
  assert.doesNotMatch(plain, /##|\*\*|\]\(/);
  assert.match(plain, /^Needs you Questions from agents CTO · open-source-ready waits/);
  // What the page parses is what the model makes.
  assert.deepEqual(MdBlockSchema.array().parse(blocks), blocks);
});

test("raw HTML stays text, and only http(s) and T3 thread links are links", () => {
  const blocks = briefBody(
    [
      "<script>alert(1)</script>",
      "",
      "Hi <b>there</b> <img src=x onerror=alert(1)>",
      "",
      "[bad](javascript:alert(1)) [data](data:text/html,hi) [ok](https://example.com) [thread](t3-thread://v2/env/thread-1)",
      "",
      "![alt words](https://example.com/x.png)",
    ].join("\n"),
  );
  const plain = markdownPlain(blocks);
  assert.match(plain, /<script>alert\(1\)<\/script>/);
  assert.match(plain, /Hi <b>there<\/b> <img src=x onerror=alert\(1\)>/);
  assert.match(plain, /bad data ok thread/);
  assert.match(plain, /alt words/);
  assert.deepEqual(links(blocks), [
    ["ok", "https://example.com"],
    ["thread", "t3code://threads/env/thread-1"],
  ]);
  assert.equal(briefLinkHref("javascript:alert(1)"), null);
  assert.equal(briefLinkHref("  https://example.com"), null);
});

test("code, quotes, rules, ordered and task lists, and tables come through as their own blocks", () => {
  const blocks = briefBody(
    [
      "```",
      "**not bold** <b>",
      "```",
      "",
      "> quoted *words*",
      "",
      "---",
      "",
      "3. three",
      "4. four",
      "",
      "- [x] done",
      "- [ ] to do",
      "",
      "| a | b |",
      "|---|---|",
      "| `1` | 2 |",
    ].join("\n"),
  );
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ["code", "quote", "rule", "list", "list", "table"],
  );
  assert.deepEqual(blocks[0], { kind: "code", text: "**not bold** <b>" });
  const ordered = blocks[3];
  assert.ok(ordered?.kind === "list" && ordered.ordered && ordered.start === 3);
  const tasks = blocks[4];
  assert.ok(tasks?.kind === "list");
  assert.deepEqual(
    tasks.items.map((item) => item.checked),
    [true, false],
  );
  const table = blocks[5];
  assert.ok(table?.kind === "table");
  assert.deepEqual(table.rows[0]?.[0], [{ kind: "code", text: "1" }]);
});

test("a long brief's preview is cut on its structure: never inside a link or bold, ending with an ellipsis", () => {
  const long = `${NIGHT}\n\n${"A paragraph with **bold words that run on** and [a link label](https://example.com/a) in it. ".repeat(8)}`;
  const body = briefBody(long);
  const preview = briefPreview(body);
  assert.ok(preview);
  const plain = markdownPlain(preview);
  assert.ok(plain.length <= BRIEF_BODY_PREVIEW + 1, `${plain.length}`);
  assert.ok(plain.endsWith("…"));
  assert.doesNotMatch(plain, /\*\*|\]\(|\[/);
  // Every link kept whole, with its label and address.
  for (const [label, href] of links(preview))
    assert.ok(
      [
        "https://example.com/a",
        "https://github.com/example/repo/pull/39",
        "https://claude.ai/artifact/00000000-0000-0000-0000-000000000000",
      ].includes(href),
      label,
    );
  // It starts as the body does.
  assert.deepEqual(preview.slice(0, 2), body.slice(0, 2));
  assert.equal(briefPreview(briefBody(NIGHT)), null, "a short brief shows whole");
});

test("a preview never stops inside a link even when the budget lands in its label", () => {
  const label = "a very long link label that keeps on going well past the budget";
  const blocks = briefBody(`Start here then [${label}](https://example.com/x) and after.`);
  for (let budget = 30; budget < 80; budget += 3) {
    const clipped = clipBlocks(blocks, budget);
    assert.ok(clipped);
    for (const [shown] of links(clipped)) assert.equal(shown, label, `budget ${budget}`);
    assert.ok(markdownPlain(clipped).endsWith("…"));
  }
});

test("a preview cuts a list after whole items and ends its last one with an ellipsis", () => {
  const blocks = briefBody(Array.from({ length: 30 }, (_, i) => `- item number ${i} with a few words`).join("\n"));
  const preview = clipBlocks(blocks, 120);
  assert.ok(preview);
  const list = preview[0];
  assert.ok(list?.kind === "list");
  assert.ok(list.items.length < 30 && list.items.length > 2);
  assert.ok(markdownPlain(preview).endsWith("…"));
});

test("a preview that stops after a quote, a list or code still ends with an ellipsis", () => {
  const filler = "x".repeat(10);
  for (const first of ["> a quoted line of words here", "- one item\n- two items", "```\ncode here\n```", "| a |\n|---|\n| b |"]) {
    const blocks = briefBody(`${first}\n\n${filler} ${"word ".repeat(80)}`);
    const budget = markdownPlain(blocks.slice(0, 1)).length + 10;
    const preview = clipBlocks(blocks, budget);
    assert.ok(preview);
    assert.ok(markdownPlain(preview).endsWith("…"), first);
    assert.doesNotMatch(markdownPlain(preview), /[.,]…$/, first);
  }
});

test("deeply nested Markdown never overflows the stack: past the cap it reads as text", () => {
  const LIMIT = 20_000;
  for (const marker of ["- ", "> ", "1. ", "* > "]) {
    const src = `${marker.repeat(Math.floor((LIMIT - 1) / marker.length))}x`.slice(0, LIMIT);
    const blocks = briefBody(src);
    assert.ok(blocks.length > 0, marker);
    assert.match(markdownPlain(blocks), /x/, marker);
    // The page parses what the model makes, at whatever depth it made.
    MdBlockSchema.array().parse(blocks);
    briefPreview(blocks);
  }
  const emphasis = `${"*".repeat(9_000)}x${"*".repeat(9_000)}`;
  const blocks = briefBody(emphasis);
  assert.match(markdownPlain(blocks), /x/);
  MdBlockSchema.array().parse(blocks);
  const depth = (b: MdBlock): number =>
    b.kind === "quote"
      ? 1 + Math.max(0, ...b.blocks.map(depth))
      : b.kind === "list"
        ? 1 + Math.max(0, ...b.items.flatMap((i) => i.blocks.map(depth)))
        : 0;
  assert.ok(Math.max(...briefBody("> ".repeat(5_000) + "x").map(depth)) <= MAX_DEPTH + 1);
});

test("a preview of a brief that opens with code, a quote or a table shows its start, not just an ellipsis", () => {
  const code = briefBody(`\`\`\`\n${Array.from({ length: 40 }, (_, i) => `line ${i} of the code`).join("\n")}\n\`\`\``);
  const codePreview = clipBlocks(code, 120) ?? [];
  assert.equal(codePreview[0]?.kind, "code");
  assert.match(markdownPlain(codePreview), /^line 0 of the code .*…$/);

  const quote = briefBody(`> ${"quoted words ".repeat(40)}`);
  const quotePreview = clipBlocks(quote, 120) ?? [];
  assert.equal(quotePreview[0]?.kind, "quote");
  assert.match(markdownPlain(quotePreview), /^quoted words .*…$/);

  const table = briefBody(`| a | b |\n|---|---|\n${"| cell words | more cell words |\n".repeat(30)}`);
  const tablePreview = clipBlocks(table, 120) ?? [];
  assert.match(markdownPlain(tablePreview), /^a b cell words .*…$/);
});

test("a cut preview drops the stop before its ellipsis, even inside bold", () => {
  for (const src of [
    `A sentence that ends here. [${"long link label ".repeat(10)}](https://example.com/l)`,
    `**A bold sentence that ends here.** [${"long link label ".repeat(10)}](https://example.com/l)`,
  ]) {
    const preview = clipBlocks(briefBody(src), 60) ?? [];
    assert.match(markdownPlain(preview), /ends here…$/, src.slice(0, 20));
  }
});

test("text that would make the lexer crawl stays fast, however its lines and paragraphs are split", () => {
  const fill = (unit: string) => unit.repeat(Math.ceil(20_000 / unit.length)).slice(0, 20_000);
  const chunks = (unit: string, size: number, join: string) => (fill(unit).match(new RegExp(`[\\s\\S]{1,${size}}`, "g")) ?? []).join(join);
  const slow = [
    fill("**a* "),
    fill("__a_ "),
    fill("a_*b "),
    fill("~~a~ "),
    fill("a_b_"),
    `${"*".repeat(9_000)}x${"*".repeat(9_000)}`,
    fill("**_~~"),
    chunks("**a* ", 80, "\n"),
    chunks("a_*b ", 400, "\n\n"),
    chunks("a_*b ", 2000, "\n\u3000\n"),
    chunks("a_*b ", 2000, "\n\u00a0\n"),
    chunks("a_*b ", 2000, "\n\f\n"),
    fill("- **a* "),
    fill("| **a* | _b_ |\n"),
    fill("a\n-\n"),
    fill("a\r\n-\r\n"),
    fill("a\r-\r"),
    fill("- "),
    fill("> "),
    Array.from({ length: 400 }, (_, i) => `${" ".repeat(i * 2)}- x`).join("\n"),
    `- a\n${"b\n".repeat(9_998)}`,
    `1. a\n${"b\n".repeat(9_998)}`,
    `- - - - - - - - a\n${"b\n".repeat(9_990)}`,
    `${"[a](".repeat(4_900)})`,
    "\u3000\n".repeat(10_000),
    "\u00a0\n".repeat(10_000),
    `http://a.b/${")".repeat(19_880)}`,
    `http://a.b/${".,;:!?".repeat(3_300)}`,
    fill("www.a("),
    `${"*!"}${"!.".repeat(40)}`.repeat(240),
  ];
  for (const src of slow) {
    briefBody(src);
    const started = performance.now();
    briefPreview(briefBody(src));
    const took = performance.now() - started;
    assert.ok(took < 100, `${JSON.stringify(src.slice(0, 12))} took ${took.toFixed(1)} ms`);
  }
});

test("realistic heavy briefs still read as Markdown: bold lists, tables, code and link digests", () => {
  const names = Array.from({ length: 110 }, (_, i) => `- **Name ${i}**: some words about it`).join("\n");
  assert.equal(briefBody(names)[0]?.kind, "list");
  assert.deepEqual(
    (() => {
      const list = briefBody(names)[0];
      return list?.kind === "list" ? list.items[109]?.blocks[0] : null;
    })(),
    {
      kind: "paragraph",
      children: [
        { kind: "strong", children: [{ kind: "text", text: "Name 109" }] },
        { kind: "text", text: ": some words about it" },
      ],
    },
  );
  const table = `| Name | Note |\n|---|---|\n${Array.from({ length: 120 }, (_, i) => `| **row_${i}** | _fine_ |`).join("\n")}`;
  const t = briefBody(table)[0];
  assert.ok(t?.kind === "table" && t.rows.length === 120 && t.rows[119]?.[0]?.[0]?.kind === "strong");
  const code = `\`\`\`python\n${Array.from({ length: 80 }, (_, i) => `def fn_${i}(**kw_args): return __name__  # *x*`).join("\n")}\n\`\`\``;
  assert.equal(briefBody(code)[0]?.kind, "code");
  const digest = Array.from({ length: 60 }, (_, i) => `- [Story ${i}](https://example.com/a_story_with_${i}_parts) via _site_`).join("\n");
  assert.equal(links(briefBody(digest)).length, 60);
  for (const src of [NIGHT, names, table, code, digest]) assert.equal(tangled(src), false);
});

test("past the part read as Markdown, a long body's rest is kept as plain paragraphs", () => {
  const head = Array.from({ length: 200 }, (_, i) => `- **item ${i}** with [a link](https://example.com/${i})`).join("\n");
  const tail = Array.from({ length: 300 }, (_, i) => `Later paragraph ${i} with **raw** marks.`).join("\n\n");
  const blocks = briefBody(`${head}\n\n${tail}`);
  assert.equal(blocks[0]?.kind, "list");
  const last = blocks.at(-1);
  assert.deepEqual(last, { kind: "paragraph", children: [{ kind: "text", text: "Later paragraph 299 with **raw** marks." }] });
  assert.match(markdownPlain(blocks), /Later paragraph 0 /);
});

test("the part read as Markdown never ends inside a fenced or indented code block", () => {
  const intro = Array.from({ length: 150 }, (_, i) => `Paragraph ${i} of the intro with a few words.`).join("\n\n");
  const fence = `\`\`\`ts\n${Array.from({ length: 200 }, (_, i) => (i % 10 === 5 ? "" : `const line${i} = ${i};`)).join("\n")}\n\`\`\``;
  const blocks = briefBody(`${intro}\n\n${fence}\n\nAfter the code.`);
  // The fence is never split: either whole as code, or (past the limit) wholly in the plain tail.
  const codes = blocks.filter((b) => b.kind === "code");
  assert.ok(
    codes.every((b) => b.kind === "code" && b.text.startsWith("const line0") && b.text.includes("const line199")),
    "no partial code block",
  );
  assert.equal(blocks[0]?.kind, "paragraph");

  const indented = `${intro}\n\n${Array.from({ length: 400 }, (_, i) => (i % 7 === 3 ? "" : `    indented code ${i}`)).join("\n")}`;
  const parts = briefBody(indented);
  assert.ok(
    parts.every((b) => b.kind !== "code" || b.text.startsWith("indented code 0")),
    "indented code is not cut into a second block",
  );
});

test("a preview whose first word is longer than its budget shows the start of that word", () => {
  const url = `https://example.com/${"a".repeat(600)}`;
  const preview = clipBlocks(briefBody(`${url} and more words after it.`), 120) ?? [];
  const plain = markdownPlain(preview);
  assert.ok(plain.startsWith("https://example.com/aaa"), plain.slice(0, 40));
  assert.ok(plain.endsWith("…") && plain.length > 60);
  const word = clipBlocks(briefBody(`${"x".repeat(500)} tail`), 100) ?? [];
  assert.match(markdownPlain(word), /^x{50,}…$/);
});

test("code from the first line past the limit, and fences read as marked reads them, are never cut inside", () => {
  const lines = (n: number, make: (i: number) => string) => Array.from({ length: n }, (_, i) => make(i)).join("\n");
  // A fence or indented code opening on line 1 and running past the limit: the whole body is plain text.
  for (const src of [`\`\`\`\n${lines(500, (i) => `l${i}`)}\n\`\`\`\nafter **b**`, lines(450, (i) => `    code ${i}`)]) {
    const blocks = briefBody(src);
    assert.ok(
      blocks.every((b) => b.kind === "paragraph"),
      "no partial code block",
    );
  }
  // A backtick in a backtick fence's info string makes it a paragraph, not a fence: the list after it is still read.
  const notFence = briefBody(`Intro\n\n\`\`\`a\`b\n\n${lines(450, (i) => `- item ${i} **b**`)}`);
  const list = notFence.find((b) => b.kind === "list");
  assert.ok(list?.kind === "list" && list.items.length > 300);
  // A mixed line doesn't close a fence: the cut lands before the real block, not inside it.
  const mixed = `${lines(150, (i) => `Para ${i}.`).replace(/\n/g, "\n\n")}\n\n\`\`\`\n${lines(60, (i) => (i === 20 ? "```~~" : `c${i}`))}\n${lines(200, () => "")}${lines(150, (i) => `x${i}`)}`;
  const parts = briefBody(mixed);
  assert.ok(
    parts.every((b) => b.kind !== "code" || b.text.startsWith("c0")),
    "a code block, if any, starts at its start",
  );
});

test("a short opening line before one huge line is still read as Markdown", () => {
  const blocks = briefBody(`## Heading\n${"w".repeat(13_000)}`);
  assert.deepEqual(blocks[0], { kind: "heading", level: "major", children: [{ kind: "text", text: "Heading" }] });
  assert.equal(blocks[1]?.kind, "paragraph");
  const after = briefBody(`**Intro**\n\n${"w ".repeat(7_000)}`);
  assert.equal(after[0]?.kind, "paragraph");
  assert.deepEqual(after[0]?.kind === "paragraph" ? after[0].children[0] : null, {
    kind: "strong",
    children: [{ kind: "text", text: "Intro" }],
  });
});

test("where the walk stops is never inside indented code, even before a blank line", () => {
  const lines = (n: number, make: (i: number) => string) => Array.from({ length: n }, (_, i) => make(i)).join("\n");
  for (const src of [
    `${lines(400, (i) => `    c${i}`)}\n\n${lines(50, (i) => `    d${i}`)}`,
    `Intro\n\n${lines(398, (i) => `    c${i}`)}\n\n${lines(50, (i) => `    d${i}`)}`,
    `${lines(400, (i) => `\tc${i}`)}\n\n${lines(50, (i) => `\td${i}`)}`,
  ]) {
    const blocks = briefBody(src);
    assert.ok(
      blocks.every((b) => b.kind !== "code"),
      `no partial code block: ${blocks.map((b) => b.kind).join(",")}`,
    );
  }
});
