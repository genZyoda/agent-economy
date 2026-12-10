// The brief's blocks in the app: what a range shows, compare mode, prices,
// the feed's filters, and a brief from the back office carrying blocks all the
// way to the reader. Synthetic symbols and sources only.
import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import {
  ago,
  barAt,
  changeOver,
  filterFeed,
  fmtPrice,
  fmtVolume,
  groupOf,
  groupsIn,
  hostOf,
  openingRange,
  percentFrom,
  rangesFor,
  rangeStart,
  styleOf,
  topicTone,
  TOPIC_TONES,
  youtubeId,
  previewImage,
  lengthLabel,
  sourceInitial,
} from "../../worker/src/models/block-view.ts";
import { demoBlocks, walk } from "../src/shared/demo-blocks.ts";
import { digestsFrom } from "../src/shared/digest.ts";
import { BriefSchema } from "../src/shared/sources.ts";
import { BriefBlocksSchema, type ChartPoint } from "../../worker/src/models/brief-blocks.ts";
import { mediaTarget } from "../src/shared/media.ts";

const NOW = new Date("2026-12-08T16:00:00Z");
const day = (s: string) => Date.parse(`${s}T00:00:00Z`) / 1000;

describe("chart ranges", () => {
  const bars = walk(NOW, 520, 100, 0.001, 0.02, 3);

  it("counts back from the last bar; YTD starts on 1 January; ALL is everything", () => {
    const last = day("2026-12-07");
    expect(rangeStart("1M", last)).toBe(last - 31 * 86_400);
    expect(rangeStart("YTD", last)).toBe(day("2026-01-01"));
    expect(rangeStart("ALL", last)).toBe(-Infinity);
  });

  it("offers only ranges that show more than one bar and differ from a longer one", () => {
    const offered = rangesFor(bars);
    expect(offered.includes("1D")).toBe(false);
    expect(offered.includes("3M")).toBe(true);
    expect(offered.at(-1)).toBe("ALL");
    expect(offered.includes("5Y")).toBe(false); // 520 bars is all of 5Y: the same as ALL
    const six = rangesFor(bars.slice(-30)); // six weeks of weekday bars
    expect(six.includes("1M") && six.includes("ALL") && !six.includes("3M")).toBe(true);
  });

  it("opens on the block's range when offered, else the nearest one", () => {
    expect(openingRange({ range: "3M" }, ["1M", "3M", "ALL"])).toBe("3M");
    expect(openingRange({ range: "5Y" }, ["1M", "3M", "1Y", "ALL"])).toBe("1Y");
  });

  it("draws candles when the bars have them, an area line otherwise or when asked", () => {
    const line: ChartPoint[] = bars.map(({ t, c }) => ({ t, c }));
    expect(styleOf({}, { points: bars })).toBe("candles");
    expect(styleOf({}, { points: line })).toBe("area");
    expect(styleOf({ style: "candles" }, { points: line })).toBe("area");
    expect(styleOf({ style: "line" }, { points: bars })).toBe("line");
  });
});

describe("compare mode and the legend", () => {
  const pts: ChartPoint[] = [
    { t: "2026-01-01", c: 50 },
    { t: "2026-01-02", c: 100 },
    { t: "2026-01-05", c: 110 },
    { t: "2026-01-06", c: 90 },
  ];

  it("lines symbols up as % change from the first bar in range", () => {
    expect(percentFrom(pts, day("2026-01-02")).map((p) => Math.round(p.v))).toEqual([0, 10, -10]);
    expect(percentFrom([{ t: "2026-01-01", c: 0 }], -Infinity)).toEqual([]);
  });

  it("says the change over the range, and the bar at or before a time", () => {
    expect(changeOver(pts, day("2026-01-02"))).toEqual({ change: -10, pct: -10 });
    expect(changeOver(pts.slice(-1), -Infinity)).toBe(undefined);
    expect(barAt(pts, day("2026-01-04"))?.c).toBe(100);
    expect(barAt(pts, day("2025-12-31"))).toBe(undefined);
  });

  it("formats prices and volume as traders read them", () => {
    expect(fmtPrice(86857.5612)).toBe("86,857.56");
    expect(fmtPrice(0.12345)).toBe("0.1235");
    expect(fmtVolume(4_012_345)).toBe("4.0M");
    expect(fmtVolume(950)).toBe("950");
  });
});

describe("the feed", () => {
  const blocks = demoBlocks(NOW);
  const feed = blocks.find((b) => b.type === "feed");
  const items = feed?.type === "feed" ? feed.items : [];

  it("filters by topic (any case) and by what you do with it", () => {
    expect(filterFeed(items, { topic: "VENTURE" }).map((i) => i.key)).toEqual(["c2", "c5"]);
    expect(filterFeed(items, { group: "watch" }).every((i) => i.kind === "video")).toBe(true);
    expect(filterFeed(items, { topic: "markets", group: "posts" })).toEqual([]);
    expect(filterFeed(items, {}).length).toBe(items.length);
  });

  it("groups kinds into read, watch, posts and listen, only those present", () => {
    expect(groupOf("newsletter")).toBe("read");
    expect(groupOf("podcast")).toBe("listen");
    expect(groupsIn(items).map((g) => `${g.id}:${g.count}`)).toEqual(["read:3", "watch:2", "posts:2", "listen:1"]);
  });

  it("names the site, the age, and a stable colour per topic", () => {
    expect(hostOf("https://www.example.com/a")).toBe("example.com");
    expect(hostOf("nope")).toBe("");
    expect(ago("2026-12-08T13:00:00Z", NOW)).toBe("3h ago");
    expect(ago("2026-12-07T10:00:00Z", NOW)).toBe("yesterday");
    expect(ago(undefined, NOW)).toBe("");
    expect(topicTone("Markets")).toBe(topicTone("markets"));
    expect(topicTone("venture") >= 0 && topicTone("venture") < TOPIC_TONES).toBe(true);
  });
});

describe("a brief with blocks, from the back office to the reader", () => {
  it("the demo blocks are valid blocks", () => {
    expect(BriefBlocksSchema.safeParse(demoBlocks(NOW)).success).toBe(true);
  });

  it("keeps the blocks that parse, drops the rest, and an old back office's brief has none", () => {
    const wire = BriefSchema.parse({
      id: "b1",
      runId: "r1",
      agent: "routine",
      kind: "note",
      title: "Morning brief",
      body: "## Today\n\nA quiet day.",
      items: [],
      blocks: [...demoBlocks(NOW), { type: "hologram", key: "x" }],
      createdAt: "2026-12-08T16:00:00.000Z",
    });
    const old = BriefSchema.parse({
      id: "b0",
      runId: "r0",
      agent: "routine",
      kind: "note",
      title: "Night brief",
      body: "## Check-in\n\nHi",
      createdAt: "2026-12-07T05:00:00.000Z",
    });
    const [d, n] = digestsFrom([wire, old], new Map([["r1", { job: "morning-brief" }]]));
    expect(d?.blocks.map((b) => b.type)).toEqual(["chart", "feed"]);
    expect(n?.blocks).toEqual([]);
  });

  it("a brief that is only blocks still opens", () => {
    const only = {
      id: "b2",
      runId: "r2",
      title: "Morning brief",
      body: "",
      items: [],
      blocks: demoBlocks(NOW),
      createdAt: "2026-12-08T16:00:00.000Z",
    };
    expect(digestsFrom([only], new Map()).length).toBe(1);
  });
});

describe("feed card pictures", () => {
  it("finds a YouTube id in every address shape, and nothing elsewhere", () => {
    expect(youtubeId("https://www.youtube.com/watch?v=abcDEF12345&t=3")).toBe("abcDEF12345");
    expect(youtubeId("https://youtu.be/abcDEF12345?si=x")).toBe("abcDEF12345");
    expect(youtubeId("https://m.youtube.com/shorts/abcDEF12345")).toBe("abcDEF12345");
    expect(youtubeId("https://www.youtube.com/live/abcDEF12345")).toBe("abcDEF12345");
    expect(youtubeId("https://video.example.com/watch?v=abcDEF12345")).toBe(undefined);
    expect(youtubeId("https://www.youtube.com/watch?v=<script>")).toBe(undefined);
    expect(youtubeId("not a url")).toBe(undefined);
  });

  it("uses the brief's picture first, then a YouTube thumbnail, else none", () => {
    expect(previewImage({ url: "https://youtu.be/abcDEF12345", image: "https://img.example.com/a.jpg" })).toBe(
      "https://img.example.com/a.jpg",
    );
    expect(previewImage({ url: "https://youtu.be/abcDEF12345" })).toBe("https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg");
    expect(previewImage({ url: "https://example.com/news/rates" })).toBe(undefined);
  });

  it("a card's picture goes through main's media fetcher, which takes only https on the web", () => {
    const src = (u: string) => `lj-media://m/?u=${encodeURIComponent(u)}`;
    expect(mediaTarget(src("https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg"))).toBe("https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg");
    expect(mediaTarget(src("http://img.example.com/a.jpg"))).toBe(undefined);
    expect(mediaTarget(src("https://localhost/a.jpg"))).toBe(undefined);
    expect(mediaTarget(src("https://192.168.1.4/a.jpg"))).toBe(undefined);
    expect(mediaTarget(src("https://localhost./a.jpg"))).toBe(undefined);
    expect(mediaTarget(src("https://x.localhost./a.jpg"))).toBe(undefined);
    expect(mediaTarget(src("https://printer.local./a.jpg"))).toBe(undefined);
  });

  it("labels length and draws an initial when there is no picture", () => {
    expect(lengthLabel(undefined)).toBe("");
    expect(lengthLabel(8)).toBe("8 min");
    expect(lengthLabel(72)).toBe("1:12 h");
    expect(sourceInitial("@demo_desk")).toBe("D");
    expect(sourceInitial("9to5 Example")).toBe("9");
  });

  it("a feed item's picture must be https, and old items without one still parse", () => {
    const item = { key: "a", title: "T", url: "https://example.com/a", kind: "article", source: "S", topic: "t", why: "w" };
    const feed = (extra: object) => [{ type: "feed", key: "f", title: "F", items: [{ ...item, ...extra }] }];
    expect(BriefBlocksSchema.safeParse(feed({})).success).toBe(true);
    expect(BriefBlocksSchema.safeParse(feed({ image: "https://img.example.com/a.jpg" })).success).toBe(true);
    expect(BriefBlocksSchema.safeParse(feed({ image: "http://img.example.com/a.jpg" })).success).toBe(false);
    expect(BriefBlocksSchema.safeParse(feed({ image: `https://img.example.com/${"a".repeat(1000)}.jpg` })).success).toBe(false);
  });
});
