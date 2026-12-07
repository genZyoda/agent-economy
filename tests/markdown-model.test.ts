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

test("text that would make the lexer crawl is shown as plain text, and ordinary text is not", () => {
  const fill = (s: string) => s.repeat(Math.ceil(20_000 / s.length)).slice(0, 20_000);
  for (const src of [
    fill("a_b_"),
    fill("a*b*"),
    fill("- "),
    fill("> "),
    `${"*".repeat(9_000)}x${"*".repeat(9_000)}`,
    fill("**_~~"),
    Array.from({ length: 400 }, (_, i) => `${" ".repeat(i * 2)}- x`).join("\n"),
  ]) {
    assert.ok(tangled(src), src.slice(0, 20));
    assert.ok(briefBody(src).every((b) => b.kind === "paragraph"));
  }
  for (const src of [
    NIGHT,
    Array.from({ length: 10 }, () => "some_snake_case_identifier and another_one here ".repeat(40)).join("\n\n"),
    Array.from({ length: 10 }, () => "https://example.com/a_b_c www.example.com ".repeat(45)).join("\n\n"),
    "- a\n  - b\n    - c\n      - d\n        > e\n        > > f",
    "```\n" + "    indented code line with_underscores\n".repeat(50) + "```",
  ])
    assert.equal(tangled(src), false, src.slice(0, 30));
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

test("emphasis markers spread through short words, many paragraphs or underline rows are plain text, and stay fast", () => {
  const fill = (s: string) => s.repeat(Math.ceil(20_000 / s.length)).slice(0, 20_000);
  const slow = [
    fill("**a* "),
    fill("__a_ "),
    fill("a_*b "),
    fill("~~a~ "),
    (fill("**a* ").match(/.{1,80}/g) ?? []).join("\n"),
    (fill("**a* ").match(/.{1,400}/g) ?? []).join("\n\n"),
    fill("a\n-\n"),
  ];
  for (const src of slow) {
    assert.ok(tangled(src), JSON.stringify(src.slice(0, 12)));
    const started = performance.now();
    briefPreview(briefBody(src));
    assert.ok(performance.now() - started < 50, JSON.stringify(src.slice(0, 12)));
  }
  // A long list of bold names still reads as Markdown.
  const names = Array.from({ length: 90 }, (_, i) => `- **Name ${i}**: some words about it`).join("\n");
  assert.equal(tangled(names), false);
  assert.equal(briefBody(names)[0]?.kind, "list");
});
