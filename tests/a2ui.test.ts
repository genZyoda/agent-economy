// A2UI views in a brief: the schema the back office checks a surface with,
// the data model's paths, and the view as text for the approval page.
// Synthetic surfaces only.
import assert from "node:assert/strict";
import test from "node:test";
import { a2uiMarkdown, A2uiBlockSchema, readPath, surfaceIssues, writePath, type CreateSurface } from "../worker/src/models/a2ui.ts";
import { blocksMarkdown, BriefBlocksSchema } from "../worker/src/models/brief-blocks.ts";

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
