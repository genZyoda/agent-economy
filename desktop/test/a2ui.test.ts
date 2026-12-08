// A2UI views in the app: two owners from one template (a markets owner, and
// one who asked for meditation videos and birds chirping) checked by the back
// office's schema and drawn by the same renderer; bindings, templates and
// filters; tables; media modes; escaping; and the media path's rules.
// Synthetic data only.
import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import {
  audioMode,
  clock,
  formatCell,
  initialState,
  posterFor,
  reachable,
  sortRows,
  surfaceHtml,
  templateItems,
  videoMode,
  youtubeId,
  type A2uiContext,
  type A2uiState,
} from "../src/shared/a2ui-view.ts";
import { base64, birdsongWav, marketsView, meditationView } from "../src/shared/demo-a2ui.ts";
import { demoBriefs, demoDigests } from "../src/shared/demo.ts";
import { isPrivateHost, mediaClass, mediaTarget, rangeHeader, sniffImage } from "../src/shared/media.ts";
import { bodyRepeats, BriefBlocksSchema, readBlocks } from "../../worker/src/models/brief-blocks.ts";
import { A2uiBlockSchema, writePath, type A2uiBlock, type CreateSurface } from "../../worker/src/models/a2ui.ts";

const NOW = new Date("2026-12-08T16:00:00Z");

const ctx = (over: Partial<A2uiContext> = {}): A2uiContext => ({
  now: NOW,
  mediaSrc: (u) => (u.startsWith("data:") ? u : `lj-media://m/?u=${encodeURIComponent(u)}`),
  embed: (comp) => `<div data-embed="${comp.component}:${comp.id}"></div>`,
  timer: (_id, seconds) => ({ remaining: seconds, running: false }),
  chartSymbols: new Set(["acme", "nova", "orbt", "halo"]),
  ...over,
});
const draw = (b: A2uiBlock, st?: A2uiState, c = ctx()) =>
  surfaceHtml(b.surface.createSurface, st ?? initialState(b.surface.createSurface), c);
const surface = (components: unknown[], dataModel?: Record<string, unknown>): unknown => ({
  type: "a2ui",
  key: "v",
  title: "A view",
  surface: { version: "1.0", createSurface: { surfaceId: "s", components, ...(dataModel ? { dataModel } : {}) } },
});

describe("two owners, one template", () => {
  const markets = marketsView(NOW);
  const calm = meditationView();

  it("both views pass the back office's own schema, together in one brief, under its size limit", () => {
    expect(A2uiBlockSchema.safeParse(markets).success).toBe(true);
    expect(A2uiBlockSchema.safeParse(calm).success).toBe(true);
    const both = BriefBlocksSchema.safeParse([markets, calm]);
    expect(both.success).toBe(true);
  });

  it("the markets view draws movers that jump to the chart, the chart, filterable news and a sortable table", () => {
    const html = draw(markets);
    expect(html).toMatch(/data-embed="Chart:chart"/);
    expect((html.match(/class="a2-stat is-jump/g) ?? []).length).toBe(4);
    expect(html).toMatch(/data-ct-jump="(ACME|NOVA|ORBT|HALO)"/);
    expect(html).toMatch(/role="tab" aria-selected="true"[^>]*>News and context</);
    expect((html.match(/class="a2-media /g) ?? []).length).toBe(5);
    expect(html).toMatch(/data-a2-choice="\/topic"[^>]*data-a2-val=""[^>]*aria-pressed="true"/);
  });

  it("choosing a topic narrows the news to it; the explainers' button sets the same filter", () => {
    const s = markets.surface.createSurface;
    const st = initialState(s);
    const crypto = { ...st, data: writePath(st.data, "/topic", ["crypto"]) };
    expect((draw(markets, crypto).match(/class="a2-media /g) ?? []).length).toBe(2);
    const explainers = { ...st, tabs: { tabs: 1 } };
    expect(draw(markets, explainers)).toMatch(/data-a2-set="\/topic" data-a2-val="&quot;crypto&quot;"/);
    const table = draw(markets, { ...st, tabs: { tabs: 2 } });
    expect(table).toMatch(/<table class="a2-table">/);
    expect(table).toMatch(/data-a2-sort="table" data-a2-col="day"/);
  });

  it("the meditation view draws a timer whose length the owner picks, guided videos that open in the browser, and birdsong that plays in place", () => {
    const html = draw(calm);
    expect(html).toMatch(/data-a2-timer="t10"/);
    expect(html).toMatch(/10:00/);
    const st = initialState(calm.surface.createSurface);
    const twenty = draw(calm, { ...st, data: writePath(st.data, "/minutes", ["20"]) });
    expect(twenty).toMatch(/data-a2-timer="t20"/);
    expect(twenty).toMatch(/20:00/);
    expect((html.match(/class="a2-video is-link/g) ?? []).length).toBe(3);
    expect(html).toMatch(/data-open="https:\/\/video\.example\.com\/watch\/body-scan"/);
    expect((html.match(/<audio controls preload="none" src="data:audio\/wav;base64,/g) ?? []).length).toBe(3);
    expect((html.match(/<img class="a2-img/g) ?? []).length).toBe(3);
  });

  it("the demo carries both: markets and the feed in the morning brief, birdsong in the night brief", () => {
    const [morning, night] = demoDigests(NOW);
    expect(morning?.blocks.map((b) => b.type)).toEqual(["a2ui", "feed"]);
    expect(night?.blocks.map((b) => b.type)).toEqual(["a2ui"]);
  });

  it("with views, the body keeps only the narrative: no repeated links, no prose Markets, Reading or Listen", () => {
    for (const brief of demoBriefs(NOW).filter((d) => d.blocks.length)) {
      expect(bodyRepeats(brief.body, brief.blocks)).toEqual([]);
      const headings = [...brief.body.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
      for (const old of ["Markets", "Reading", "Listen"]) expect(headings.includes(old)).toBe(false);
    }
  });

  it("a running timer shows what's left", () => {
    const html = draw(calm, undefined, ctx({ timer: () => ({ remaining: 125, running: true }) }));
    expect(html).toMatch(/is-running/);
    expect(html).toMatch(/2:05/);
    expect(html).toMatch(/data-a2-timer-act="pause"/);
  });
});

describe("the schema guards the tree", () => {
  const text = (id: string, t = "Hi") => ({ id, component: "Text", text: t });
  const ok = (v: unknown) => A2uiBlockSchema.safeParse(v).success;

  it("needs a root, unique ids and children that exist", () => {
    expect(ok(surface([text("root")]))).toBe(true);
    expect(ok(surface([text("top")]))).toBe(false);
    expect(ok(surface([text("root"), text("root")]))).toBe(false);
    expect(ok(surface([{ id: "root", component: "Column", children: ["nope"] }]))).toBe(false);
  });

  it("refuses a component inside itself", () => {
    expect(
      ok(
        surface([
          { id: "root", component: "Column", children: ["a"] },
          { id: "a", component: "Card", child: "root" },
        ]),
      ),
    ).toBe(false);
  });

  it("refuses unknown components and properties, and events no one is listening for", () => {
    expect(ok(surface([{ id: "root", component: "Script", src: "x" }]))).toBe(false);
    expect(ok(surface([{ id: "root", component: "Text", text: "x", html: "<b>x</b>" }]))).toBe(false);
    const button = (action: unknown) => surface([{ id: "root", component: "Button", child: "l", action }, text("l")]);
    expect(ok(button({ event: { name: "buy", context: {} } }))).toBe(false);
    expect(ok(button({ functionCall: { call: "placeOrder", args: {} } }))).toBe(false);
    expect(ok(button({ functionCall: { call: "openUrl", args: { url: "javascript:alert(1)" } } }))).toBe(false);
    expect(ok(button({ functionCall: { call: "openUrl", args: { url: "https://example.com/a" } } }))).toBe(true);
    expect(ok(button({ functionCall: { call: "setValue", args: { path: "/view", value: "news" } } }))).toBe(true);
  });

  it("pictures load only from https or a small embedded picture", () => {
    const img = (url: string) => surface([{ id: "root", component: "Image", url }]);
    expect(ok(img("https://example.com/a.png"))).toBe(true);
    expect(ok(img("http://example.com/a.png"))).toBe(false);
    expect(ok(img("file:///etc/passwd"))).toBe(false);
    expect(ok(img("data:text/html;base64,PHNjcmlwdD4="))).toBe(false);
    expect(ok(img(`data:image/png;base64,${"A".repeat(200_000)}`))).toBe(false);
  });

  it("brief components need this app's catalog; at most four charts", () => {
    const basic = {
      type: "a2ui",
      key: "v",
      title: "t",
      surface: {
        version: "1.0",
        createSurface: {
          surfaceId: "s",
          catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
          components: [{ id: "root", component: "Timer", seconds: 60 }],
        },
      },
    };
    expect(ok(basic)).toBe(false);
    const chart = (id: string) => ({
      id,
      component: "Chart",
      series: [
        {
          symbol: "X",
          source: { name: "Demo" },
          points: [
            { t: "2026-01-01", c: 1 },
            { t: "2026-01-02", c: 2 },
          ],
        },
      ],
      asOf: "2026-01-02T00:00:00Z",
    });
    const five = ["a", "b", "c", "d", "e"];
    expect(ok(surface([{ id: "root", component: "Column", children: five }, ...five.map(chart)]))).toBe(false);
  });

  it("an older app drops a view it can't read and keeps the rest", () => {
    expect(readBlocks([meditationView(), { type: "a2ui", key: "x", title: "t", surface: { version: "9.9" } }]).map((b) => b.key)).toEqual([
      "calm",
    ]);
  });
});

describe("drawing", () => {
  it("escapes everything an agent wrote, in text, attributes and bound data", () => {
    const evil = `"><img src=x onerror=alert(1)>`;
    const v = A2uiBlockSchema.parse(
      surface(
        [
          { id: "root", component: "Column", children: ["t", "l"] },
          { id: "t", component: "Text", text: evil, variant: "h2" },
          { id: "l", component: "List", children: { path: "/items", componentId: "card" } },
          { id: "card", component: "MediaCard", kind: "article", title: { "@path": "title" }, url: { "@path": "url" } },
        ],
        {
          items: [
            { title: evil, url: "https://example.com/a" },
            { title: "no link", url: "javascript:alert(1)" },
          ],
        },
      ),
    );
    const html = draw(v);
    expect(html.includes("<img src=x")).toBe(false);
    expect(html).toMatch(/&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;/);
    expect(html.includes("javascript:")).toBe(false);
    expect((html.match(/class="a2-media /g) ?? []).length).toBe(1);
  });

  it("templates repeat over an array, match a field case-insensitively, and an empty value keeps every item", () => {
    const list = { path: "/xs", componentId: "x", match: { field: "tag", value: { "@path": "/want" } } };
    const data = { xs: [{ tag: "Birds" }, { tag: "music" }, { tag: ["birds", "sea"] }], want: ["birds"] };
    expect(templateItems(list, data)).toHaveLength(2);
    expect(templateItems(list, { ...data, want: [""] })).toHaveLength(3);
    expect(templateItems({ path: "/missing", componentId: "x" }, data)).toHaveLength(0);
  });

  it("a bound picture that isn't a safe address is left out, not drawn", () => {
    const v = A2uiBlockSchema.parse(
      surface([{ id: "root", component: "Image", url: { "@path": "/pic" } }], { pic: "javascript:alert(1)" }),
    );
    expect(draw(v)).toBe("");
  });

  it("unbound inputs keep their own value; setValue state survives", () => {
    const s: CreateSurface = A2uiBlockSchema.parse(surface([{ id: "root", component: "CheckBox", label: "Done", value: true }])).surface
      .createSurface;
    expect(initialState(s).data).toEqual({ $local: { root: true } });
    expect(writePath({ a: { b: 1 } }, "/a/c", 2)).toEqual({ a: { b: 1, c: 2 } });
    expect(writePath({}, "/__proto__/x", 1)).toEqual({});
  });

  it("every component the markets view lists is reachable from its root", () => {
    const s = marketsView(NOW).surface.createSurface;
    const seen = reachable(s);
    expect(s.components.filter((c) => !seen.has(c.id)).map((c) => c.id)).toEqual([]);
  });
});

describe("tables, clocks and media", () => {
  it("sorts numbers by value and text by locale, empty cells last", () => {
    const rows = [
      { v: 3, n: "b" },
      { v: null, n: "" },
      { v: -1, n: "a10" },
      { v: 10, n: "a2" },
    ];
    const field = (key: string) => (r: unknown) =>
      typeof r === "object" && r !== null ? Object.entries(r).find(([k]) => k === key)?.[1] : undefined;
    expect(sortRows(rows, "v", 1).map(field("v"))).toEqual([-1, 3, 10, null]);
    expect(sortRows(rows, "v", -1).map(field("v"))).toEqual([10, 3, -1, null]);
    expect(sortRows(rows, "n", 1).map(field("n"))).toEqual(["a2", "a10", "b", ""]);
  });

  it("formats cells by column", () => {
    expect(formatCell(1.234, "signedPercent")).toBe("+1.23%");
    expect(formatCell(-2, "signed")).toBe("−2.00");
    expect(formatCell(41234.5, "price")).toBe("41,234.50");
    expect(formatCell(null, "price")).toBe("–");
  });

  it("clocks read as m:ss, h:mm:ss past an hour", () => {
    expect(clock(600)).toBe("10:00");
    expect(clock(4.2)).toBe("0:05");
    expect(clock(3725)).toBe("1:02:05");
  });

  it("video pages open in the browser with YouTube's own poster; files play in place", () => {
    expect(youtubeId("https://www.youtube.com/watch?v=abcDEF12345")).toBe("abcDEF12345");
    expect(youtubeId("https://youtu.be/abcDEF12345?t=3")).toBe("abcDEF12345");
    expect(youtubeId("https://example.com/watch?v=abcDEF12345")).toBe(undefined);
    expect(videoMode("https://www.youtube.com/watch?v=abcDEF12345")).toBe("open");
    expect(videoMode("https://cdn.example.com/clip.mp4")).toBe("play");
    expect(posterFor("https://youtu.be/abcDEF12345", undefined)).toBe("https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg");
    expect(audioMode("https://cdn.example.com/robin.mp3")).toBe("play");
    expect(audioMode("https://open.spotify.com/episode/1")).toBe("open");
  });

  it("the synthesized birdsong is a real WAV and base64 matches the platform's", () => {
    const wav = birdsongWav(3);
    expect(wav.startsWith("data:audio/wav;base64,UklGR")).toBe(true);
    expect(base64(new TextEncoder().encode("birds!?"))).toBe(Buffer.from("birds!?").toString("base64"));
  });
});

describe("the media path", () => {
  const ask = (u: string) => `lj-media://m/?u=${encodeURIComponent(u)}`;
  it("fetches only https addresses on the web", () => {
    expect(mediaTarget(ask("https://cdn.example.com/a.jpg"))).toBe("https://cdn.example.com/a.jpg");
    expect(mediaTarget(ask("http://cdn.example.com/a.jpg"))).toBe(undefined);
    expect(mediaTarget(ask("https://localhost/a.jpg"))).toBe(undefined);
    expect(mediaTarget(ask("https://192.168.1.4/a.jpg"))).toBe(undefined);
    expect(mediaTarget(ask("https://user:pw@example.com/a.jpg"))).toBe(undefined);
    expect(mediaTarget("lj-media://other/?u=https%3A%2F%2Fexample.com")).toBe(undefined);
    expect(isPrivateHost("printer.local")).toBe(true);
    expect(isPrivateHost("example.com")).toBe(false);
    for (const h of ["[::7f00:1]", "[64:ff9b::a00:1]", "[2002:a00:1::]", "198.18.0.1", "224.0.0.1", "[ff02::1]"])
      expect(isPrivateHost(h)).toBe(true);
    expect(isPrivateHost("[2606:4700::1]")).toBe(false);
    for (const h of ["localhost.", "x.localhost.", "printer.local."]) expect(isPrivateHost(h)).toBe(true);
    expect(mediaTarget(`lj-media://m/?u=${encodeURIComponent("https://localhost./a.png")}`)).toBe(undefined);
  });

  it("the longest values, repeated by templates, draw a bounded page", () => {
    const parsed = A2uiBlockSchema.parse({
      type: "a2ui",
      key: "big",
      title: "Big",
      surface: {
        version: "1.0",
        createSurface: {
          surfaceId: "s",
          components: [
            { id: "root", component: "Column", children: { path: "/a", componentId: "inner" } },
            { id: "inner", component: "Column", children: { path: "/a", componentId: "t" } },
            { id: "t", component: "Text", text: { "@path": "/s" } },
          ],
          dataModel: { a: Array(200).fill(0), s: "y".repeat(4000) },
        },
      },
    });
    const s = parsed.surface.createSurface;
    expect(surfaceHtml(s, initialState(s), ctx()).length < 1_000_000).toBe(true);
  });

  it("a repeated data: picture or a repeated table is bounded too, not just text", () => {
    const nested = (leaf: Record<string, unknown>, extra: Record<string, unknown>) => {
      const s = A2uiBlockSchema.parse({
        type: "a2ui",
        key: "rep",
        title: "Repeated",
        surface: {
          version: "1.0",
          createSurface: {
            surfaceId: "s",
            components: [
              { id: "root", component: "Column", children: { path: "/a", componentId: "r1" } },
              { id: "r1", component: "Column", children: { path: "/b", componentId: "t" } },
              { id: "t", ...leaf },
            ],
            dataModel: { a: Array(200).fill(0), b: Array(20).fill(0), ...extra },
          },
        },
      }).surface.createSurface;
      return surfaceHtml(s, initialState(s), ctx()).length;
    };
    expect(
      nested({ component: "Image", url: { "@path": "/pic" } }, { pic: `data:image/png;base64,${"A".repeat(100_000)}` }) < 1_000_000,
    ).toBe(true);
    const columns = Array.from({ length: 12 }, (_, i) => ({ key: `c${i}`, label: "C" }));
    const rows = Array.from({ length: 200 }, () => Object.fromEntries(columns.map((c) => [c.key, "y".repeat(10)])));
    expect(nested({ component: "Table", columns, rows: { "@path": "/rows" } }, { rows }) < 1_000_000).toBe(true);
  });

  it("nested tabs with long bound titles stay within the limit", () => {
    const depth = 23;
    const components = Array.from({ length: depth }, (_, i) => ({
      id: i === 0 ? "root" : `t${i}`,
      component: "Tabs",
      tabs: Array.from({ length: 12 }, () => ({ title: { "@path": "/s" }, child: i === depth - 1 ? "leaf" : `t${i + 1}` })),
    }));
    const s = A2uiBlockSchema.parse({
      type: "a2ui",
      key: "tabs",
      title: "Tabs",
      surface: {
        version: "1.0",
        createSurface: {
          surfaceId: "s",
          components: [...components, { id: "leaf", component: "Text", text: "x" }],
          dataModel: { s: '"'.repeat(4000) },
        },
      },
    }).surface.createSurface;
    expect(surfaceHtml(s, initialState(s), ctx()).length <= 420_000).toBe(true);
  });

  it("a parent's own markup counts too: repeated buttons with long addresses stay bounded", () => {
    const s = A2uiBlockSchema.parse({
      type: "a2ui",
      key: "btn",
      title: "Buttons",
      surface: {
        version: "1.0",
        createSurface: {
          surfaceId: "s",
          components: [
            { id: "root", component: "Column", children: { path: "/a", componentId: "r1" } },
            { id: "r1", component: "Row", children: { path: "/b", componentId: "go" } },
            {
              id: "go",
              component: "Button",
              child: "l",
              action: { functionCall: { call: "openUrl", args: { url: `https://example.com/?${"a&".repeat(900)}` } } },
            },
            { id: "l", component: "Text", text: "x" },
          ],
          dataModel: { a: Array(200).fill(0), b: Array(10).fill(0) },
        },
      },
    }).surface.createSurface;
    const html = surfaceHtml(s, initialState(s), ctx());
    expect(html.length < 500_000).toBe(true);
    // Cut short, not blank: the buttons that fit are still there.
    expect(html.includes('data-open="https://example.com/')).toBe(true);
  });

  it("a picture must be a picture by its bytes; sound and video must say they are", () => {
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("image/png");
    expect(sniffImage(new TextEncoder().encode("<html><script>"))).toBe(undefined);
    expect(sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe("image/svg+xml");
    expect(mediaClass("image/jpeg")).toBe("image");
    expect(mediaClass("audio/mpeg; charset=x")).toBe("stream");
    expect(mediaClass("text/html")).toBe(undefined);
    expect(rangeHeader("bytes=0-")).toBe("bytes=0-");
    expect(rangeHeader("bytes=0-1, 5-6")).toBe(undefined);
  });
});
