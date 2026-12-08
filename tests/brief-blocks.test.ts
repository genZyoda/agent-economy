// Brief blocks: the chart and feed shapes a run publishes and every client
// draws its own way. Synthetic symbols and sources only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  BLOCK_LIMITS,
  BriefBlocksSchema,
  blocksMarkdown,
  feedTopics,
  lastMove,
  readBlocks,
  type ChartPoint,
} from "../worker/src/models/brief-blocks.ts";

const days = (n: number, start = 100): ChartPoint[] =>
  Array.from({ length: n }, (_, i) => {
    const c = start + i;
    return { t: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), o: c - 0.5, h: c + 1, l: c - 1, c };
  });

const chart = (extra: Record<string, unknown> = {}) => ({
  type: "chart",
  key: "watch",
  title: "Your watchlist",
  series: [
    { symbol: "AAA", name: "Example Index Fund", unit: "USD", source: { name: "Example Quotes" }, points: days(30) },
    { symbol: "BBB", source: { name: "Example Quotes" }, points: days(30, 50).map(({ t, c }) => ({ t, c })) },
  ],
  asOf: "2026-02-01T14:00:00.000Z",
  ...extra,
});

const feed = (extra: Record<string, unknown> = {}) => ({
  type: "feed",
  key: "context",
  title: "Context",
  items: [
    {
      key: "a1",
      title: "Rates [explained]",
      url: "https://example.com/a1",
      kind: "article",
      source: "Example Wire",
      topic: "markets",
      why: "Sets the tone for *risk* today.",
    },
    {
      key: "v1",
      title: "A talk",
      url: "https://video.example.com/v1",
      kind: "video",
      source: "Example Channel",
      topic: "software",
      why: "New model release.",
      minutes: 14,
    },
    {
      key: "p1",
      title: "A post",
      url: "https://social.example.com/p1",
      kind: "post",
      source: "@example",
      topic: "Markets",
      why: "A fund's take.",
    },
  ],
  ...extra,
});

test("brief blocks: a chart and a feed parse, with the range defaulting to 3M and annotations to none", () => {
  const blocks = BriefBlocksSchema.parse([chart(), feed()]);
  assert.equal(blocks.length, 2);
  const [c] = blocks;
  assert.equal(c?.type, "chart");
  if (c?.type === "chart") {
    assert.equal(c.range, "3M");
    assert.deepEqual(c.annotations, []);
    assert.equal(c.series[0]?.points.length, 30);
  }
});

test("brief blocks: bars go oldest first, one kind of time per symbol, candles all or nothing", () => {
  const backwards = chart({ series: [{ symbol: "AAA", source: { name: "x" }, points: days(5).reverse() }] });
  assert.equal(BriefBlocksSchema.safeParse([backwards]).success, false);
  const mixed = chart({
    series: [
      {
        symbol: "AAA",
        source: { name: "x" },
        points: [
          { t: "2026-01-01", c: 1 },
          { t: 1767312000, c: 2 },
        ],
      },
    ],
  });
  assert.equal(BriefBlocksSchema.safeParse([mixed]).success, false);
  const half = chart({
    series: [
      {
        symbol: "AAA",
        source: { name: "x" },
        points: [
          { t: "2026-01-01", c: 1, o: 1 },
          { t: "2026-01-02", c: 2 },
        ],
      },
    ],
  });
  assert.equal(BriefBlocksSchema.safeParse([half]).success, false);
  const twoKinds = chart({
    series: [
      { symbol: "AAA", source: { name: "x" }, points: days(3) },
      {
        symbol: "BBB",
        source: { name: "x" },
        points: [
          { t: 1767312000, c: 1 },
          { t: 1767312300, c: 2 },
        ],
      },
    ],
  });
  assert.equal(BriefBlocksSchema.safeParse([twoKinds]).success, false, "one kind of time per chart");
  const intraday = chart({
    series: [
      {
        symbol: "AAA",
        source: { name: "x" },
        points: [
          { t: 1767312000, c: 1 },
          { t: 1767312300, c: 2 },
        ],
      },
    ],
  });
  assert.equal(BriefBlocksSchema.safeParse([intraday]).success, true);
});

test("brief blocks: keys, symbols and annotations must line up; links must be http(s)", () => {
  assert.equal(BriefBlocksSchema.safeParse([chart(), chart()]).success, false, "two blocks with one key");
  const twice = chart({ series: [chart().series[0], chart().series[0]] });
  assert.equal(BriefBlocksSchema.safeParse([twice]).success, false, "one symbol twice");
  const stray = chart({ annotations: [{ t: "2026-01-03", symbol: "ZZZ", label: "Earnings" }] });
  assert.equal(BriefBlocksSchema.safeParse([stray]).success, false, "annotation on a symbol the chart lacks");
  const ok = chart({ annotations: [{ t: "2026-01-03", symbol: "BBB", label: "Earnings", tone: "up" }] });
  assert.equal(BriefBlocksSchema.safeParse([ok]).success, true);
  for (const t of ["2026-99-99", "2026-02-30"]) {
    assert.equal(BriefBlocksSchema.safeParse([chart({ annotations: [{ t, label: "Bad day" }] })]).success, false, t);
  }
  for (const url of ["javascript:alert(1)", "file:///etc/passwd", "https://example.com/a b"]) {
    const bad = feed({ items: [{ ...feed().items[0], url }] });
    assert.equal(BriefBlocksSchema.safeParse([bad]).success, false, url);
  }
  const dupItems = feed({ items: [feed().items[0], feed().items[0]] });
  assert.equal(BriefBlocksSchema.safeParse([dupItems]).success, false);
  const unknownKind = feed({ items: [{ ...feed().items[0], kind: "hologram" }] });
  assert.equal(BriefBlocksSchema.safeParse([unknownKind]).success, false);
});

test("brief blocks: limits on blocks, bars and total size", () => {
  const many = Array.from({ length: BLOCK_LIMITS.blocks + 1 }, (_, i) => feed({ key: `f${i}` }));
  assert.equal(BriefBlocksSchema.safeParse(many).success, false);
  const long = chart({ series: [{ symbol: "AAA", source: { name: "x" }, points: days(BLOCK_LIMITS.points + 1) }] });
  assert.equal(BriefBlocksSchema.safeParse([long]).success, false);
  const heavy = Array.from({ length: 8 }, (_, i) =>
    chart({
      key: `c${i}`,
      series: Array.from({ length: 8 }, (_, j) => ({ symbol: `S${j}`, source: { name: "x" }, points: days(1000, 10_000.123456) })),
    }),
  );
  const res = BriefBlocksSchema.safeParse(heavy);
  assert.equal(res.success, false);
  assert.match(JSON.stringify(res.error?.issues), /kB/);
});

test("readBlocks keeps what still parses and drops the rest, never throwing", () => {
  assert.deepEqual(readBlocks(null), []);
  assert.deepEqual(readBlocks("nope"), []);
  const kept = readBlocks([feed(), { type: "hologram", key: "x" }, chart({ title: "" })]);
  assert.deepEqual(
    kept.map((b) => b.key),
    ["context"],
  );
});

test("feedTopics counts topics case-insensitively, most first, keeping the first spelling", () => {
  const parsed = BriefBlocksSchema.parse([feed()]);
  const f = parsed[0];
  assert.equal(f?.type, "feed");
  if (f?.type !== "feed") return;
  assert.deepEqual(feedTopics(f.items), [
    { topic: "markets", count: 2 },
    { topic: "software", count: 1 },
  ]);
});

test("lastMove is the last close against the bar before", () => {
  const m = lastMove({
    points: [
      { t: "2026-01-01", c: 100 },
      { t: "2026-01-02", c: 102 },
    ],
  });
  assert.deepEqual(m, { last: 102, change: 2, pct: 2 });
  assert.equal(lastMove({ points: [] }), undefined);
});

test("blocksMarkdown: a feed link's brackets and parentheses can't end the link early; small prices keep their digits", () => {
  const url = "https://example.com/x](https://example.org/y)(z";
  const md = blocksMarkdown(BriefBlocksSchema.parse([feed({ items: [{ ...feed().items[0], url }] })]));
  assert.match(md, /\(https:\/\/example\.com\/x%5D%28https:\/\/example\.org\/y%29%28z\)/);
  const tiny = chart({
    series: [
      {
        symbol: "TINY",
        source: { name: "x" },
        points: [
          { t: "2026-01-01", c: 0.0021 },
          { t: "2026-01-02", c: 0.0023 },
        ],
      },
    ],
  });
  assert.match(blocksMarkdown(BriefBlocksSchema.parse([tiny])), /TINY\*\* 0\.00230000/);
});

test("blocksMarkdown: charts as last closes, feeds as links, with Markdown in their text escaped", () => {
  const md = blocksMarkdown(BriefBlocksSchema.parse([chart(), feed()]));
  assert.match(md, /### Your watchlist/);
  assert.match(md, /- \*\*AAA\*\* \(Example Index Fund\) 129\.00 · \+0\.78%/);
  assert.match(md, /\[Rates \\\[explained\\\]\]\(https:\/\/example\.com\/a1\)/);
  assert.match(md, /Sets the tone for \\\*risk\\\* today\./);
});
