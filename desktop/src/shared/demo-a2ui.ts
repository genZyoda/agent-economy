// Synthetic A2UI views for demo mode, screenshots and tests: two owners, one
// template. One follows markets (movers, an interactive chart, a news feed
// filtered by topic, explainers, a watchlist table); the other asked for
// "meditation videos and birds chirping" (a timer whose length they choose,
// guided sessions, birdsong that plays in place). Made-up symbols on a seeded
// walk, made-up sources on example domains, pictures drawn here as SVG and
// birdsong synthesised here as a WAV: nothing loads from the network.
import type { A2uiBlock, A2uiComponent } from "../../../worker/src/models/a2ui.ts";
import { lastMove } from "../../../worker/src/models/brief-blocks.ts";
import { walk } from "./demo-blocks.ts";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** Base64 for bytes, without Buffer or btoa, so it runs in main, the renderer and tests alike. */
export function base64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0,
      b = bytes[i + 1] ?? 0,
      c = bytes[i + 2] ?? 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63] ?? "";
    out += B64[(n >> 12) & 63] ?? "";
    out += i + 1 < bytes.length ? (B64[(n >> 6) & 63] ?? "") : "=";
    out += i + 2 < bytes.length ? (B64[n & 63] ?? "") : "=";
  }
  return out;
}

const svgUri = (svg: string) => `data:image/svg+xml;base64,${base64(new TextEncoder().encode(svg))}`;

/** A synthetic thumbnail: a two-colour gradient with a soft shape and a glyph, so cards have a picture without a network. */
export function demoPicture(from: string, to: string, glyph: string, w = 640, h = 360): string {
  return svgUri(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/><circle cx="${w * 0.78}" cy="${h * 0.3}" r="${h * 0.42}" fill="#ffffff" fill-opacity="0.12"/><circle cx="${w * 0.18}" cy="${h * 0.95}" r="${h * 0.5}" fill="#000000" fill-opacity="0.12"/><text x="92%" y="88%" text-anchor="end" font-family="Georgia, serif" font-size="${h * 0.22}" fill="#ffffff" fill-opacity="0.85">${glyph}</text></svg>`,
  );
}

/** A bird picture: a simple silhouette on a branch at dawn, in the given colours. */
function birdPicture(sky: string, ground: string, bird: string): string {
  return svgUri(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky}"/><stop offset="1" stop-color="${ground}"/></linearGradient></defs><rect width="400" height="300" fill="url(#s)"/><circle cx="310" cy="80" r="38" fill="#fff6d8" fill-opacity="0.7"/><path d="M0 230 C120 200 220 250 400 215 L400 300 L0 300 Z" fill="#1f2a1c" fill-opacity="0.55"/><path d="M40 210 L330 175" stroke="#3b2a1d" stroke-width="7" stroke-linecap="round"/><ellipse cx="190" cy="168" rx="44" ry="30" fill="${bird}"/><circle cx="226" cy="146" r="19" fill="${bird}"/><path d="M243 145 L262 150 L243 154 Z" fill="#e8a33b"/><circle cx="231" cy="141" r="3.5" fill="#111"/><path d="M150 165 L108 150 L146 180 Z" fill="${bird}"/><path d="M180 196 L176 186 M200 196 L198 186" stroke="#3b2a1d" stroke-width="3"/></svg>`,
  );
}

/**
 * A short synthetic birdsong clip, as a WAV data address: a few rising and
 * falling chirps with a seeded rhythm. 8 kHz, 8-bit mono, about a second and a
 * half, so it is small enough to embed in a brief.
 */
export function birdsongWav(seed: number, seconds = 1.6): string {
  const rate = 8000;
  const n = Math.round(rate * seconds);
  let s = seed >>> 0;
  const rand = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const samples = new Float32Array(n);
  let t = 0.05;
  while (t < seconds - 0.15) {
    const len = 0.05 + rand() * 0.07,
      f0 = 2200 + rand() * 1400,
      f1 = f0 + (rand() - 0.3) * 2200;
    const start = Math.round(t * rate),
      count = Math.round(len * rate);
    let phase = 0;
    for (let i = 0; i < count && start + i < n; i++) {
      const p = i / count;
      phase += (2 * Math.PI * (f0 + (f1 - f0) * p)) / rate;
      const env = Math.sin(Math.PI * p) ** 2;
      samples[start + i] = (samples[start + i] ?? 0) + Math.sin(phase) * env * 0.6;
    }
    t += len + 0.03 + rand() * (rand() < 0.25 ? 0.35 : 0.08);
  }
  const bytes = new Uint8Array(44 + n);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, text: string) => [...text].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  ascii(0, "RIFF");
  view.setUint32(4, 36 + n, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  ascii(36, "data");
  view.setUint32(40, n, true);
  for (let i = 0; i < n; i++) bytes[44 + i] = Math.max(0, Math.min(255, Math.round(128 + (samples[i] ?? 0) * 127)));
  return `data:audio/wav;base64,${base64(bytes)}`;
}

const DEMO_SOURCE = { name: "Demo data (synthetic)" };
const text = (id: string, t: string, variant?: "h1" | "h2" | "h3" | "h4" | "h5" | "body" | "caption"): A2uiComponent =>
  variant ? { id, component: "Text", text: t, variant } : { id, component: "Text", text: t };

/** The markets owner's view: movers, the chart, news they filter by topic, explainers and their watchlist as a table. */
export function marketsView(now: Date): A2uiBlock {
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
  const series = [
    { symbol: "ACME", name: "Acme 500 Index (demo)", unit: "USD", source: DEMO_SOURCE, points: walk(now, 400, 410, 0.0006, 0.022, 7) },
    { symbol: "NOVA", name: "Nova Coin (demo)", unit: "USD", source: DEMO_SOURCE, points: walk(now, 400, 38_000, 0.0012, 0.045, 11) },
    { symbol: "ORBT", name: "Orbit Software (demo)", unit: "USD", source: DEMO_SOURCE, points: walk(now, 400, 92, 0.0009, 0.03, 23) },
    { symbol: "HALO", name: "Halo Bond Fund (demo)", unit: "USD", source: DEMO_SOURCE, points: walk(now, 400, 51, -0.0001, 0.008, 31) },
  ];
  const acme = series[0]?.points ?? [];
  const at = (back: number) => acme[acme.length - 1 - back]?.t ?? acme[0]?.t ?? "2026-01-01";
  const monthPct = (pts: readonly { c: number }[]) => {
    const last = pts.at(-1)?.c,
      first = pts.at(-22)?.c;
    return last !== undefined && first ? ((last - first) / first) * 100 : 0;
  };
  const movers = series
    .map((s) => ({
      symbol: s.symbol,
      name: s.name.replace(" (demo)", ""),
      price: lastMove(s)?.last ?? 0,
      pct: Math.round((lastMove(s)?.pct ?? 0) * 100) / 100,
    }))
    .sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
  const table = series.map((s) => ({
    symbol: s.symbol,
    name: s.name.replace(" (demo)", ""),
    last: lastMove(s)?.last ?? null,
    day: Math.round((lastMove(s)?.pct ?? 0) * 100) / 100,
    month: Math.round(monthPct(s.points) * 100) / 100,
    link: `https://example.com/quote/${s.symbol.toLowerCase()}`,
  }));
  const news = [
    {
      kind: "article",
      title: "Rate path in focus as inflation cools for a third month",
      url: "https://example.com/news/rates",
      source: "Example Wire",
      topic: "markets",
      why: "Sets the tone for the long-duration names on your watchlist.",
      publishedAt: hoursAgo(5),
      minutes: 6,
      imageUrl: demoPicture("#1f3b73", "#5a8dee", "%"),
    },
    {
      kind: "post",
      title: "Nova Coin breaks its range on record volume",
      url: "https://social.example.com/demo_desk/status/2",
      source: "@demo_desk",
      topic: "crypto",
      why: "Biggest mover on your watchlist overnight.",
      publishedAt: hoursAgo(1),
      imageUrl: demoPicture("#5b2a86", "#f08bd8", "◆"),
    },
    {
      kind: "article",
      title: "Orbit Software trims guidance; the stock gaps down",
      url: "https://example.com/news/orbit-guidance",
      source: "The Demo Ledger",
      topic: "markets",
      why: "On your watchlist: the down arrow on the chart.",
      publishedAt: hoursAgo(9),
      minutes: 4,
      imageUrl: demoPicture("#7a2f1d", "#ef6a5a", "↘"),
    },
    {
      kind: "video",
      title: "Explainer: what the new market-structure rules change",
      url: "https://video.example.com/watch/market-structure",
      source: "Example Markets Channel",
      topic: "crypto",
      why: "Context for the move in Nova Coin.",
      publishedAt: hoursAgo(14),
      minutes: 11,
      imageUrl: demoPicture("#0f4c45", "#3fbf9f", "▶"),
    },
    {
      kind: "blog",
      title: "Series A rounds get smaller, faster and more AI-native",
      url: "https://blog.example.com/series-a-2027",
      source: "Example Capital Blog",
      topic: "venture",
      why: "Benchmarks for what a first round looks like now.",
      publishedAt: hoursAgo(30),
      minutes: 9,
      imageUrl: demoPicture("#7a5a12", "#f0c25a", "✦"),
    },
  ];
  const components: A2uiComponent[] = [
    { id: "root", component: "Column", children: ["movers-h", "movers", "chart", "tabs"] },
    text("movers-h", "Biggest movers since yesterday's close", "h4"),
    { id: "movers", component: "Row", children: { path: "/movers", componentId: "mover" } },
    {
      id: "mover",
      component: "Stat",
      label: { "@path": "symbol" },
      value: { "@path": "price" },
      delta: { "@path": "pct" },
      caption: { "@path": "name" },
      symbol: { "@path": "symbol" },
      weight: 1,
    },
    {
      id: "chart",
      component: "Chart",
      title: "Your watchlist",
      caption: "Click a mover above or a symbol here; scroll to zoom, drag to pan.",
      range: "3M",
      series,
      annotations: [
        { t: at(41), symbol: "ACME", label: "Rate decision", tone: "info" },
        { t: at(12), symbol: "ACME", label: "Earnings beat", tone: "up" },
        { t: at(4), symbol: "ORBT", label: "Guidance cut", tone: "down" },
      ],
      asOf: hoursAgo(3),
    },
    {
      id: "tabs",
      component: "Tabs",
      tabs: [
        { title: "News and context", child: "news" },
        { title: "Explainers", child: "explainers" },
        { title: "Watchlist table", child: "table" },
      ],
    },
    { id: "news", component: "Column", children: ["topic", "news-list"] },
    {
      id: "topic",
      component: "ChoicePicker",
      displayStyle: "chips",
      options: [
        { label: "Everything", value: "" },
        { label: "Markets", value: "markets" },
        { label: "Crypto", value: "crypto" },
        { label: "Venture", value: "venture" },
      ],
      value: { "@path": "/topic" },
    },
    {
      id: "news-list",
      component: "List",
      children: { path: "/news", componentId: "news-card", match: { field: "topic", value: { "@path": "/topic" } } },
    },
    {
      id: "news-card",
      component: "MediaCard",
      kind: { "@path": "kind" },
      title: { "@path": "title" },
      url: { "@path": "url" },
      source: { "@path": "source" },
      topic: { "@path": "topic" },
      why: { "@path": "why" },
      imageUrl: { "@path": "imageUrl" },
      publishedAt: { "@path": "publishedAt" },
      minutes: { "@path": "minutes" },
    },
    { id: "explainers", component: "Row", children: ["ex1", "ex2"] },
    { id: "ex1", component: "Card", child: "ex1-c", weight: 1 },
    { id: "ex1-c", component: "Column", children: ["ex1-h", "ex1-t", "ex1-b"] },
    text("ex1-h", "Why a cooler inflation print lifts long-duration names", "h4"),
    text(
      "ex1-t",
      "Lower expected rates raise what future earnings are worth today, and the further out a company's profits sit, the more its price moves. That is why ORBT and ACME tend to rally together on soft prints.",
    ),
    {
      id: "ex1-b",
      component: "Button",
      variant: "borderless",
      child: "ex1-bl",
      action: { functionCall: { call: "openUrl", args: { url: "https://example.com/learn/duration" } } },
    },
    text("ex1-bl", "Read the primer"),
    { id: "ex2", component: "Card", child: "ex2-c", weight: 1 },
    { id: "ex2-c", component: "Column", children: ["ex2-h", "ex2-t", "ex2-b"] },
    text("ex2-h", 'What "breaking its range on volume" means', "h4"),
    text(
      "ex2-t",
      "A price leaving the band it held for weeks, on far more trading than usual, suggests new buyers rather than a thin move. It can still fail; the annotation marks where it started.",
    ),
    {
      id: "ex2-b",
      component: "Button",
      variant: "borderless",
      child: "ex2-bl",
      action: { functionCall: { call: "setValue", args: { path: "/topic", value: "crypto" } } },
    },
    text("ex2-bl", "Filter the news to crypto"),
    {
      id: "table",
      component: "Table",
      caption: "Sorted however you like: click a header.",
      columns: [
        { key: "symbol", label: "Symbol" },
        { key: "name", label: "Name" },
        { key: "last", label: "Last", format: "price" },
        { key: "day", label: "1D", format: "signedPercent" },
        { key: "month", label: "1M", format: "signedPercent" },
        { key: "link", label: "Quote", format: "link" },
      ],
      rows: { "@path": "/watchlist" },
    },
  ];
  return {
    type: "a2ui",
    key: "markets",
    title: "Markets this morning",
    caption: "Composed for you from your watchlist: what moved, the chart, and the news and explainers behind it.",
    surface: {
      version: "1.0",
      createSurface: { surfaceId: "markets", components, dataModel: { topic: [""], movers, news, watchlist: table } },
    },
  };
}

/** The other owner's view, from the same template: "meditation videos and birds chirping". */
export function meditationView(): A2uiBlock {
  const birds = [
    {
      name: "Garden robin",
      note: "A bright, tumbling warble, loudest just before dawn.",
      sky: "#f6b26b",
      ground: "#7a9a6b",
      bird: "#8a4b2d",
      seed: 3,
    },
    {
      name: "Song thrush",
      note: "Repeats each phrase two or three times, like it is practising.",
      sky: "#9fc5e8",
      ground: "#5d7f5a",
      bird: "#6b5643",
      seed: 9,
    },
    {
      name: "Wren",
      note: "Tiny bird, enormous voice: fast trills that end in a rattle.",
      sky: "#d5a6bd",
      ground: "#6f8f62",
      bird: "#7a5b3e",
      seed: 17,
    },
  ];
  const birdCards = birds.flatMap((b, i): A2uiComponent[] => [
    { id: `bird${i}`, component: "Card", child: `bird${i}-c`, weight: 1 },
    { id: `bird${i}-c`, component: "Column", children: [`bird${i}-img`, `bird${i}-h`, `bird${i}-t`, `bird${i}-a`] },
    {
      id: `bird${i}-img`,
      component: "Image",
      url: birdPicture(b.sky, b.ground, b.bird),
      description: `A ${b.name.toLowerCase()} on a branch at dawn (illustration)`,
      variant: "mediumFeature",
    },
    text(`bird${i}-h`, b.name, "h4"),
    text(`bird${i}-t`, b.note, "caption"),
    { id: `bird${i}-a`, component: "AudioPlayer", url: birdsongWav(b.seed), description: `${b.name} (synthetic)` },
  ]);
  const video = (id: string, title: string, slug: string, from: string, to: string, glyph: string): A2uiComponent => ({
    id,
    component: "Video",
    url: `https://video.example.com/watch/${slug}`,
    posterUrl: demoPicture(from, to, glyph),
    title,
    weight: 1,
  });
  const timer = (id: string, minutes: number): A2uiComponent => ({
    id,
    component: "Timer",
    seconds: minutes * 60,
    label: `${minutes} minutes, eyes closed`,
  });
  const components: A2uiComponent[] = [
    { id: "root", component: "Column", children: ["intro", "sit", "guided-h", "guided", "birds-h", "birds"] },
    text("intro", "A quiet start: pick a length, press start, and let the birds do the rest."),
    { id: "sit", component: "Card", child: "sit-c" },
    { id: "sit-c", component: "Row", align: "center", children: ["sit-l", "len-switch"] },
    { id: "sit-l", component: "Column", weight: 1, children: ["sit-h", "len"] },
    text("sit-h", "Sit for", "h3"),
    {
      id: "len",
      component: "ChoicePicker",
      displayStyle: "chips",
      options: [
        { label: "5 min", value: "5" },
        { label: "10 min", value: "10" },
        { label: "20 min", value: "20" },
      ],
      value: { "@path": "/minutes" },
    },
    {
      id: "len-switch",
      component: "Switch",
      value: { "@path": "/minutes/0" },
      cases: [
        { when: "5", child: "t5" },
        { when: "10", child: "t10" },
        { when: "20", child: "t20" },
      ],
      fallback: "t10",
      weight: 1,
    },
    timer("t5", 5),
    timer("t10", 10),
    timer("t20", 20),
    text("guided-h", "Guided sessions", "h3"),
    { id: "guided", component: "Row", children: ["v1", "v2", "v3"] },
    video("v1", "Ten-minute body scan for the morning", "body-scan", "#264653", "#2a9d8f", "◯"),
    video("v2", "Breathing with the tide: a 4-7-8 practice", "tide-breath", "#1d3557", "#457b9d", "∿"),
    video("v3", "Walking meditation in a forest at dawn", "forest-walk", "#283618", "#606c38", "❦"),
    text("birds-h", "Birds to listen for", "h3"),
    { id: "birds", component: "Row", children: birds.map((_, i) => `bird${i}`) },
    ...birdCards,
  ];
  return {
    type: "a2ui",
    key: "calm",
    title: "Meditation and birdsong",
    caption: "Composed from what you asked for: meditation videos and birds chirping.",
    surface: { version: "1.0", createSurface: { surfaceId: "calm", components, dataModel: { minutes: ["10"] } } },
  };
}
