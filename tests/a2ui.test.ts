// A2UI views in a brief: the schema the back office checks a surface with,
// the data model's paths, and the view as text for the approval page.
// Synthetic surfaces only.
import assert from "node:assert/strict";
import test from "node:test";
import { a2uiMarkdown, A2uiBlockSchema, readPath, surfaceIssues, writePath, type CreateSurface } from "../worker/src/models/a2ui.ts";
import { blocksMarkdown, bodyRepeats, BriefBlocksSchema } from "../worker/src/models/brief-blocks.ts";

const view = (components: unknown[], dataModel?: Record<string, unknown>) => ({
  type: "a2ui",
  key: "v",
  title: "A view",
  surface: { version: "1.0", createSurface: { surfaceId: "s", components, ...(dataModel ? { dataModel } : {}) } },
});

const markets = view(
  [
    { id: "root", component: "Column", children: ["h", "m", "news"] },
    { id: "h", component: "Text", text: "Markets", variant: "h2" },
    { id: "m", component: "Stat", label: "ACME", value: 412.5, delta: 1.2, symbol: "ACME" },
    {
      id: "news",
      component: "List",
      children: { path: "/news", componentId: "card", match: { field: "topic", value: { "@path": "/topic" } } },
    },
    { id: "card", component: "MediaCard", kind: "article", title: { "@path": "title" }, url: { "@path": "url" }, why: { "@path": "why" } },
  ],
  { topic: [""], news: [{ title: "Rates cool", url: "https://example.com/rates", why: "Sets the tone [for] you", topic: "markets" }] },
);

test("a markets view and a birdsong view from the same template both pass", () => {
  const calm = view([
    { id: "root", component: "Row", children: ["t", "a"] },
    { id: "t", component: "Timer", seconds: 300 },
    { id: "a", component: "AudioPlayer", url: "https://example.com/wren.mp3", description: "Wren" },
  ]);
  assert.equal(BriefBlocksSchema.safeParse([markets, { ...calm, key: "calm" }]).success, true);
});

test("the tree needs a root, real children, no cycles and a sane depth", () => {
  const parse = (components: unknown[]) => A2uiBlockSchema.safeParse(view(components));
  assert.equal(parse([{ id: "x", component: "Text", text: "a" }]).success, false);
  assert.equal(parse([{ id: "root", component: "Card", child: "ghost" }]).success, false);
  assert.equal(
    parse([
      { id: "root", component: "Card", child: "a" },
      { id: "a", component: "Card", child: "root" },
    ]).success,
    false,
  );
  const deep = Array.from({ length: 30 }, (_, i) => ({ id: i ? `c${i}` : "root", component: "Card", child: `c${i + 1}` }));
  assert.equal(parse([...deep, { id: "c30", component: "Text", text: "deep" }]).success, false);
  const s = A2uiBlockSchema.parse(view([{ id: "root", component: "Text", text: "ok" }])).surface.createSurface satisfies CreateSurface;
  assert.deepEqual(surfaceIssues(s), []);
});

test("bindings read absolute and relative paths; writes never reach the prototype", () => {
  const data = { a: { b: [{ c: 1 }] }, "x/y": 2 };
  assert.equal(readPath(data, "/a/b/0/c"), 1);
  assert.equal(readPath(data, "/x~1y"), 2);
  assert.equal(readPath(data, "c", { c: 3 }), 3);
  assert.equal(readPath(data, "/nope"), undefined);
  assert.deepEqual(writePath({}, "/constructor/prototype/x", 1), {});
  assert.equal(Object.prototype.hasOwnProperty.call({}, "x"), false);
});

test("the approval page reads a view as its text and links, Markdown escaped", () => {
  const md = blocksMarkdown(BriefBlocksSchema.parse([markets]));
  assert.match(md, /### A view/);
  assert.match(md, /\*\*Markets\*\*/);
  assert.match(md, /- ACME: 412\.5 \(\+1\.20%\)/);
  assert.match(md, /- \[Rates cool\]\(https:\/\/example\.com\/rates\): Sets the tone \\\[for\\\] you/);
  assert.match(md, /Open the desktop app for the interactive view/);
  const parsed = A2uiBlockSchema.parse(markets);
  assert.equal(a2uiMarkdown(parsed.surface.createSurface).includes("<"), false);
});

test("a small view can't make checking or reading it slow", () => {
  // Nested templates over one long array, each adding nothing: reading it as text stops on one budget.
  const nested: unknown[] = [];
  for (let i = 0; i < 6; i++)
    nested.push({ id: i === 0 ? "root" : `r${i}`, component: "Row", children: { path: "/a", componentId: `r${i + 1}` } });
  nested.push({ id: "r6", component: "Text", text: { "@path": "/missing" } });
  const templated = BriefBlocksSchema.safeParse([view(nested, { a: Array(200).fill(0) })]);
  assert.ok(templated.success);
  let t = Date.now();
  blocksMarkdown(templated.data);
  assert.ok(Date.now() - t < 500, "reading nested templates stays quick");

  // The same child named again and again: refused, and checking it doesn't walk every path.
  const fanned: unknown[] = [];
  for (let i = 0; i < 12; i++) fanned.push({ id: i === 0 ? "root" : `r${i}`, component: "Row", children: Array(20).fill(`r${i + 1}`) });
  fanned.push({ id: "r12", component: "Divider" });
  t = Date.now();
  const repeated = BriefBlocksSchema.safeParse([view(fanned)]);
  assert.ok(Date.now() - t < 500, "checking a shared-child tree stays quick");
  assert.equal(repeated.success, false);
  assert.match(JSON.stringify(repeated.error?.issues), /the same child twice/);

  // Children shared by different parents (no repeats in one list) are fine, and checked once each.
  const shared: unknown[] = [];
  for (let i = 0; i < 20; i++)
    shared.push(
      { id: i === 0 ? "root" : `r${i}`, component: "Row", children: [`a${i}`, `b${i}`] },
      { id: `a${i}`, component: "Column", children: [`r${i + 1}`] },
      { id: `b${i}`, component: "Column", children: [`r${i + 1}`] },
    );
  shared.push({ id: "r20", component: "Divider" });
  t = Date.now();
  const diamonds = BriefBlocksSchema.safeParse([view(shared)]);
  assert.ok(Date.now() - t < 500, "a diamond-shaped tree is checked once per component");
  assert.equal(diamonds.success, false, "40 levels is deeper than the limit");
  assert.match(JSON.stringify(diamonds.error?.issues), /deeper than/);
});

test("a long value can't swell a view, and writes never replace an array", () => {
  const long = "x".repeat(5000);
  const big = BriefBlocksSchema.safeParse([view([{ id: "root", component: "Text", text: { "@path": "/t" } }], { t: long })]);
  assert.equal(big.success, false);
  assert.match(JSON.stringify(big.error?.issues), /longer than 4000/);
  const deep = BriefBlocksSchema.safeParse([view([{ id: "root", component: "Divider" }], { a: [[[[[[[[[["x"]]]]]]]]]] })]);
  assert.equal(deep.success, false);

  // The longest strings allowed, repeated by two templates over long arrays: the text stays bounded.
  const repeat: unknown[] = [
    { id: "root", component: "Column", children: { path: "/a", componentId: "inner" } },
    { id: "inner", component: "Column", children: { path: "/a", componentId: "t" } },
    { id: "t", component: "Text", text: { "@path": "/s" } },
  ];
  const ok = BriefBlocksSchema.safeParse([view(repeat, { a: Array(200).fill(0), s: "y".repeat(4000) })]);
  assert.ok(ok.success);
  const t = Date.now();
  assert.ok(blocksMarkdown(ok.data).length < 30_000);
  assert.ok(Date.now() - t < 500);

  const data = { news: [{ x: 1 }], n: 3 };
  assert.deepEqual(writePath(data, "/news/0/x", 2), data, "a step through an array is refused");
  assert.deepEqual(writePath(data, "/n/x", 2), data, "a step through a plain value is refused");
  assert.deepEqual(writePath(data, "/m/x", 2), { ...data, m: { x: 2 } });

  const relative = BriefBlocksSchema.safeParse([
    view(
      [
        { id: "root", component: "List", children: { path: "/rows", componentId: "f" } },
        { id: "f", component: "TextField", label: "Note", value: { "@path": "note" } },
      ],
      { rows: [{ note: "" }] },
    ),
  ]);
  assert.equal(relative.success, false);
  assert.match(JSON.stringify(relative.error?.issues), /relative path/);
});

test("a brief's body doesn't repeat what its views carry", () => {
  const parsed = BriefBlocksSchema.parse([markets]);
  assert.deepEqual(bodyRepeats("## What's moving\nRates are cooling; the view has the stories.", parsed), []);
  assert.deepEqual(bodyRepeats("## Markets\n- [Rates cool](https://example.com/rates) and more", parsed), ["https://example.com/rates"]);
  assert.deepEqual(bodyRepeats("Bare too: https://example.com/rates/.", parsed), ["https://example.com/rates"]);
  assert.deepEqual(bodyRepeats("Elsewhere: [x](https://example.com/other)", parsed), []);
});
