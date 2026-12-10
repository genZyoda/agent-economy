// The shared screens (worker/src/models/screens.ts) and how a brief reads
// (worker/src/models/brief-view.ts): the rules both the owner page and the
// desktop app draw from. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { ChartBlockSchema, FeedBlockSchema } from "../worker/src/models/brief-blocks.ts";
import { briefReading, CHART_BOX, chartView, ChartViewSchema, feedView } from "../worker/src/models/brief-view.ts";
import { markdownPlain } from "../worker/src/models/markdown.ts";
import {
  briefSections,
  briefSlot,
  inLastDay,
  needsHeadline,
  OWNER_SECTIONS,
  ownerSection,
  rankNeeds,
  readingMinutes,
  sectionKey,
} from "../worker/src/models/screens.ts";
import { TOKENS, TOKENS_CSS } from "../worker/src/views/tokens.ts";

const NOW = "2026-11-30T15:00:00.000Z";

test("the owner page has three sections, in order, each with its empty words", () => {
  assert.deepEqual(
    OWNER_SECTIONS.map((s) => s.id),
    ["needs-you", "done", "briefs"],
  );
  for (const section of OWNER_SECTIONS) assert.ok(section.title && section.dek && section.empty, section.id);
  assert.equal(ownerSection("done").title, "Done in the last 24 hours");
  assert.equal(needsHeadline(0), "Nothing needs you right now");
  assert.equal(needsHeadline(1), "One thing needs you");
  assert.equal(needsHeadline(4), "4 things need you");
});

test("Needs you ranks by kind, then tier, then the longest waiting, with a stable tie-break", () => {
  const ranked = rankNeeds([
    { id: "more", kind: "proposals", since: "2026-11-29T00:00:00.000Z" },
    { id: "q-decision", kind: "queue", tier: "decision", since: "2026-11-28T00:00:00.000Z" },
    { id: "q-new", kind: "queue", tier: "waiting", since: "2026-11-30T10:00:00.000Z" },
    { id: "q-old", kind: "queue", tier: "waiting", since: "2026-11-30T08:00:00.000Z" },
    { id: "b", kind: "run", since: "" },
    { id: "a", kind: "run", since: "" },
  ]);
  assert.deepEqual(
    ranked.map((r) => r.id),
    ["a", "b", "q-old", "q-new", "q-decision", "more"],
  );
});

test("the last day is 24 hours back from now, and a missing or unreadable time is outside it", () => {
  assert.equal(inLastDay("2026-11-29T15:00:00.000Z", NOW), true);
  assert.equal(inLastDay("2026-11-29T14:59:59.000Z", NOW), false);
  assert.equal(inLastDay(null, NOW), false);
  assert.equal(inLastDay("not a time", NOW), false);
  assert.equal(inLastDay("2026-12-01T00:00:00.000Z", NOW), false, "a time far in the future isn't today's");
});

test("the day's two briefs are known by their job or title; sections are cut on '## ' outside code", () => {
  assert.equal(briefSlot("morning-brief", ""), "morning");
  assert.equal(briefSlot("evening-brief", ""), "night");
  assert.equal(briefSlot("", "Night brief: Tuesday"), "night");
  assert.equal(briefSlot("digest", "Reading"), undefined);
  assert.equal(sectionKey("What's **next**?"), "what-s-next");
  assert.equal(sectionKey("!!!"), "section");
  const sections = briefSections("# Title\n\n*by routine*\n\nLead.\n\n## One\n\nA.\n\n```\n## not a section\n```\n\n## Two\n\nB.");
  assert.deepEqual(
    sections.map((s) => s.heading),
    ["", "One", "Two"],
  );
  assert.match(sections[1]?.text ?? "", /## not a section/);
  assert.equal(readingMinutes(""), 1);
  assert.equal(readingMinutes("word ".repeat(690)), 3);
});

/** Forty daily bars from Oct 19 to Nov 27, rising 0.5 a day, with the last one dipping. */
const bars = Array.from({ length: 40 }, (_, i) => ({
  t: new Date(Date.UTC(2026, 9, 19 + i)).toISOString().slice(0, 10),
  c: i === 39 ? 110 : 100 + i * 0.5,
}));

const chart = ChartBlockSchema.parse({
  type: "chart",
  key: "idx",
  title: "Index",
  range: "1M",
  asOf: NOW,
  series: [
    {
      symbol: "AAA",
      source: { name: "Example data" },
      points: bars,
    },
  ],
});

test("a chart becomes SVG points inside its box, with its scale and change in words", () => {
  const view = chartView(chart);
  assert.ok(ChartViewSchema.safeParse(view).success);
  const [line] = view.series;
  const points = (line?.points ?? "").split(" ").map((pair) => pair.split(",").map(Number));
  assert.ok(points.length >= 28 && points.length <= 40, String(points.length));
  for (const [x = -1, y = -1] of points) {
    assert.ok(x >= 0 && x <= CHART_BOX.width && y >= 0 && y <= CHART_BOX.height, `${x},${y}`);
  }
  assert.equal(line?.tone, "up");
  assert.match(line?.change ?? "", /% over 1M$/);
  assert.match(view.range, /^1M · /);
  assert.equal(view.percent, false);
  assert.equal(view.sources, "Example data");
  // Two symbols are compared as % change from the range's start.
  const two = chartView(
    ChartBlockSchema.parse({
      ...chart,
      series: [...chart.series, { ...chart.series[0], symbol: "BBB", points: chart.series[0]?.points.map((p) => ({ ...p, c: p.c * 2 })) }],
    }),
  );
  assert.equal(two.percent, true);
  assert.deepEqual(
    two.series.map((s) => s.color),
    [0, 1],
  );
});

test("a feed keeps only http(s) links and never a picture, and a brief's reading has its lead, sections and minutes", () => {
  const feed = feedView(
    FeedBlockSchema.parse({
      type: "feed",
      key: "read",
      title: "Read",
      items: [
        {
          key: "a",
          title: "A story",
          url: "https://example.com/a",
          kind: "article",
          source: "Example Wire",
          topic: "markets",
          why: "It matters.",
          image: "https://example.com/a.jpg",
        },
      ],
    }),
    NOW,
  );
  assert.equal(feed.items[0]?.href, "https://example.com/a");
  assert.equal(feed.items[0]?.host, "example.com");
  assert.doesNotMatch(JSON.stringify(feed), /a\.jpg/, "the page's CSP has no img-src: pictures are left out");
  const reading = briefReading("The short of it.\n\n## Markets\n\nQuiet.", [chart], NOW);
  assert.equal(markdownPlain(reading.lead), "The short of it.");
  assert.deepEqual(
    reading.sections.map((s) => [s.key, s.heading]),
    [["markets", "Markets"]],
  );
  assert.equal(reading.visuals[0]?.kind, "chart");
  assert.equal(reading.minutes, 1);
});

test("the design tokens are one :root block both the page and the desktop app load", () => {
  assert.match(TOKENS_CSS, /^:root\{color-scheme:dark;/);
  for (const [name, value] of Object.entries(TOKENS)) {
    assert.ok(TOKENS_CSS.includes(`--${name}:${value};`) || TOKENS_CSS.endsWith(`--${name}:${value}}`), name);
    assert.doesNotMatch(value, /[;{}<>]/, name);
  }
});
