// Synthetic chart and feed blocks for demo mode and screenshots: made-up
// symbols on a seeded random walk, made-up sources on example domains. Nothing
// here is market data or anyone's watchlist.
import type { BriefBlock, ChartPoint } from "../../../worker/src/models/brief-blocks.ts";

/** A small seeded generator, so the demo looks the same on every run. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Daily bars on weekdays, oldest first, ending on the weekday before `now`. */
export function walk(now: Date, days: number, start: number, drift: number, vol: number, seed: number): ChartPoint[] {
  const rand = seeded(seed);
  const dates: string[] = [];
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  while (dates.length < days) {
    d.setUTCDate(d.getUTCDate() - 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) dates.unshift(d.toISOString().slice(0, 10));
  }
  let c = start;
  return dates.map((t) => {
    const o = c * (1 + (rand() - 0.5) * vol * 0.4);
    c = Math.max(0.01, o * (1 + drift + (rand() - 0.5) * vol));
    const h = Math.max(o, c) * (1 + rand() * vol * 0.5);
    const l = Math.min(o, c) * (1 - rand() * vol * 0.5);
    const round = (n: number) => Math.round(n * 100) / 100;
    return { t, o: round(o), h: round(h), l: round(l), c: round(c), v: Math.round(2e6 + rand() * 8e6) };
  });
}

const DEMO_SOURCE = { name: "Demo data (synthetic)" };

export function demoBlocks(now: Date): BriefBlock[] {
  const acme = walk(now, 520, 410, 0.0006, 0.022, 7);
  const at = (back: number) => acme[acme.length - 1 - back]?.t ?? acme[0]?.t ?? "2026-01-01";
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
  return [
    {
      type: "chart",
      key: "watchlist",
      title: "Your watchlist",
      caption: "The symbols you asked to follow. Click a symbol or a range; scroll to zoom, drag to pan.",
      range: "3M",
      series: [
        { symbol: "ACME", name: "Acme 500 Index (demo)", unit: "USD", source: DEMO_SOURCE, points: acme },
        { symbol: "NOVA", name: "Nova Coin (demo)", unit: "USD", source: DEMO_SOURCE, points: walk(now, 520, 38_000, 0.0012, 0.045, 11) },
        { symbol: "ORBT", name: "Orbit Software (demo)", unit: "USD", source: DEMO_SOURCE, points: walk(now, 520, 92, 0.0009, 0.03, 23) },
        { symbol: "HALO", name: "Halo Bond Fund (demo)", unit: "USD", source: DEMO_SOURCE, points: walk(now, 520, 51, -0.0001, 0.008, 31) },
      ],
      annotations: [
        { t: at(41), symbol: "ACME", label: "Rate decision", tone: "info" },
        { t: at(12), symbol: "ACME", label: "Earnings beat", tone: "up" },
        { t: at(4), symbol: "ORBT", label: "Guidance cut", tone: "down" },
      ],
      asOf: hoursAgo(3),
    },
    {
      type: "feed",
      key: "context",
      title: "Context",
      caption: "What's moving markets, venture and software this morning, and why each one matters to you.",
      items: [
        {
          key: "c1",
          title: "Rate path in focus as inflation cools for a third month",
          url: "https://example.com/news/rates",
          kind: "article",
          source: "Example Wire",
          topic: "markets",
          why: "Sets the tone for the long-duration names on your watchlist.",
          publishedAt: hoursAgo(5),
          minutes: 6,
          symbols: ["ACME", "HALO"],
        },
        {
          key: "c2",
          title: "Inside a seed fund's 2027 thesis: agents as employees",
          url: "https://video.example.com/watch/seed-thesis",
          kind: "video",
          source: "Example Founders Channel",
          topic: "venture",
          why: "The same bet you're building on; useful framing for your pitch.",
          publishedAt: hoursAgo(20),
          minutes: 24,
        },
        {
          key: "c3",
          title: "A thread on why open-weight models keep closing the gap",
          url: "https://social.example.com/demo_analyst/status/1",
          kind: "post",
          source: "@demo_analyst",
          topic: "software",
          why: "Cheaper inference for your agents if it holds.",
          publishedAt: hoursAgo(2),
        },
        {
          key: "c4",
          title: "Orbit Software trims guidance; the stock gaps down",
          url: "https://example.com/news/orbit-guidance",
          kind: "article",
          source: "The Demo Ledger",
          topic: "markets",
          why: "On your watchlist: the down arrow on the chart.",
          publishedAt: hoursAgo(9),
          minutes: 4,
          symbols: ["ORBT"],
        },
        {
          key: "c5",
          title: "Series A rounds get smaller, faster and more AI-native",
          url: "https://blog.example.com/series-a-2027",
          kind: "blog",
          source: "Example Capital Blog",
          topic: "venture",
          why: "Benchmarks for what a first round looks like now.",
          publishedAt: hoursAgo(30),
          minutes: 9,
        },
        {
          key: "c6",
          title: "The weekly build: shipping software with a fleet of agents",
          url: "https://podcast.example.com/ep/112",
          kind: "podcast",
          source: "Example Build Podcast",
          topic: "software",
          why: "A team running the setup you're designing; their failure modes.",
          publishedAt: hoursAgo(26),
          minutes: 48,
        },
        {
          key: "c7",
          title: "Nova Coin breaks its range on record volume",
          url: "https://social.example.com/demo_desk/status/2",
          kind: "post",
          source: "@demo_desk",
          topic: "crypto",
          why: "Biggest mover on your watchlist overnight.",
          publishedAt: hoursAgo(1),
          symbols: ["NOVA"],
        },
        {
          key: "c8",
          title: "Explainer: what the new market-structure rules change",
          url: "https://video.example.com/watch/market-structure",
          kind: "video",
          source: "Example Markets Channel",
          topic: "crypto",
          why: "Context for the move in Nova Coin.",
          publishedAt: hoursAgo(14),
          minutes: 11,
        },
      ],
    },
  ];
}
