import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { IconStore } from "../src/main/icons.ts";
import {
  ICON_DATA_URI,
  directoryEntries,
  iconDataUri,
  iconLinks,
  mcpIconUrls,
  parentOrigin,
  publicHttps,
  safeSvg,
  sniffImage,
} from "../src/shared/icons.ts";
import { expect } from "./expect.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const bytes = (s: string) => new TextEncoder().encode(s);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0h1v1z" fill="url(#g)"/></svg>';

describe("icon checks", () => {
  it("know an image by its bytes, not by what the server says", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(bytes(`<?xml version="1.0"?>${SVG}`))).toBe("image/svg+xml");
    expect(sniffImage(bytes("<html><body>not an icon</body></html>"))).toBe(undefined);
  });

  it("let a plain SVG through and stop one that could run or load anything", () => {
    expect(safeSvg(SVG)).toBe(true);
    for (const bad of [
      "<svg><script>alert(1)</script></svg>",
      '<svg onload="alert(1)"></svg>',
      '<svg><image href="https://example.com/x.png"/></svg>',
      '<svg><use xlink:href="https://example.com/a.svg#b"/></svg>',
      "<svg><foreignObject></foreignObject></svg>",
      '<svg><rect style="fill:url(https://example.com/x)"/></svg>',
      '<!DOCTYPE svg [<!ENTITY x "y">]><svg></svg>',
      '<svg><a href="javascript:alert(1)"></a></svg>',
    ])
      expect(safeSvg(bad)).toBe(false);
  });

  it("make a data URI only for an image this app will show", () => {
    expect(iconDataUri(PNG)).toMatch(ICON_DATA_URI);
    expect(iconDataUri(bytes(SVG))).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(iconDataUri(bytes("<svg><script>1</script></svg>"))).toBe(undefined);
    expect(iconDataUri(new Uint8Array(0))).toBe(undefined);
    expect(iconDataUri(new Uint8Array(200 * 1024).fill(0x89))).toBe(undefined);
  });

  it("rank a page's icons, apple-touch and SVG first, https only", () => {
    const html = `<head>
      <link rel="icon" href="/favicon-16.png" sizes="16x16">
      <link rel="apple-touch-icon" href="/touch.png" sizes="180x180">
      <link rel="icon" type="image/svg+xml" href="/icon.svg">
      <link rel="mask-icon" href="/mask.svg">
      <link rel="icon" href="http://example.com/insecure.png">
      <link rel="stylesheet" href="/site.css">
    </head>`;
    expect(iconLinks(html, "https://example.com/")).toEqual([
      "https://example.com/touch.png",
      "https://example.com/icon.svg",
      "https://example.com/favicon-16.png",
    ]);
  });

  it("read serverInfo.icons from an MCP initialize result", () => {
    const result = {
      serverInfo: {
        name: "example",
        icons: [
          { src: "http://example.com/a.png" },
          { src: "https://example.com/b.png" },
          { src: "data:image/png;base64,AAAA" },
          { nope: 1 },
        ],
      },
    };
    expect(mcpIconUrls(result)).toEqual(["https://example.com/b.png", "data:image/png;base64,AAAA"]);
    expect(mcpIconUrls({ serverInfo: { name: "x" } })).toEqual([]);
    expect(mcpIconUrls("nonsense")).toEqual([]);
  });

  it("read the directory's escaped entries and match them by name", () => {
    const page =
      'self.__next_f.push([1,"{\\"title\\":\\"Example Notes\\",\\"slug\\":\\"example-notes\\",\\"oneLiner\\":\\"Notes\\",' +
      '\\"iconUrl\\":\\"https:\\/\\/assets.example.com\\/notes.svg\\",\\"serverUrl\\":\\"https:\\/\\/mcp.example.com\\/mcp\\",' +
      '\\"authorUrl\\":\\"https:\\/\\/example.com\\/about\\"},{\\"title\\":\\"No Icon\\",\\"slug\\":\\"no-icon\\"}"])';
    const entries = directoryEntries(page);
    expect(entries.get("examplenotes")).toEqual({
      iconUrl: "https://assets.example.com/notes.svg",
      sites: ["https://mcp.example.com", "https://example.com"],
    });
    expect(entries.has("noicon")).toBe(false);
  });

  it("fetch only from public https hosts", () => {
    expect(publicHttps("https://example.com/icon.png")).toBe(true);
    for (const bad of [
      "http://example.com/icon.png",
      "https://localhost/icon.png",
      "https://127.0.0.1/icon.png",
      "https://192.168.1.10/icon.png",
      "https://[::1]/icon.png",
      "https://printer.local/icon.png",
      "https://intranet/icon.png",
      "https://user:pw@example.com/icon.png",
      "not a url",
    ])
      expect(publicHttps(bad)).toBe(false);
  });

  it("go one domain up, but not past the registrable one", () => {
    expect(parentOrigin("https://mcp.example.com")).toBe("https://example.com");
    expect(parentOrigin("https://example.com")).toBe(undefined);
    expect(parentOrigin("https://notes.vercel.app")).toBe(undefined);
    expect(parentOrigin("https://a.b.github.io")).toBe(undefined);
    expect(parentOrigin("https://example.co.uk")).toBe(undefined);
  });
});

/** A fake network: each URL answers with what the map gives, and every request is recorded. */
function fakeNet(routes: Record<string, { status?: number; body: string | Uint8Array<ArrayBuffer>; location?: string }>) {
  const seen: { url: string; headers: Headers; method: string }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    seen.push({ url, headers: new Headers(init?.headers), method: init?.method ?? "GET" });
    const route = routes[url];
    const res = new Response(route?.body ?? "not found", {
      status: route?.status ?? (route ? 200 : 404),
      headers: route?.location ? { location: route.location } : {},
    });
    Object.defineProperty(res, "url", { value: url });
    return res;
  };
  return { fetcher, seen };
}

const tempFile = () => join(mkdtempSync(join(tmpdir(), "lj-icons-")), "icons.json");

describe("IconStore", () => {
  it("uses the server's own icon first and never sends credentials", async () => {
    const net = fakeNet({
      "https://mcp.example.com/mcp": {
        body: `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "n", icons: [{ src: "https://mcp.example.com/logo.svg" }] } } })}\n\n`,
      },
      "https://mcp.example.com/logo.svg": { body: SVG },
    });
    const store = new IconStore(tempFile(), net.fetcher, () => new Map([["example-notes", "https://mcp.example.com/mcp"]]));
    expect(await store.resolve([{ app: "example-notes", name: "Example Notes", kind: "mcp" }])).toBe(true);
    expect(store.get("example-notes")?.source).toBe("mcp");
    expect(net.seen.every((r) => !r.headers.has("authorization") && !r.headers.has("cookie"))).toBe(true);
  });

  it("falls through to the site when initialize wants sign-in", async () => {
    const net = fakeNet({
      "https://mcp.example.com/mcp": { status: 401, body: "" },
      "https://mcp.example.com/": { status: 404, body: "" },
      "https://example.com/": { body: '<link rel="icon" href="/favicon.png">' },
      "https://example.com/favicon.png": { body: PNG },
    });
    const store = new IconStore(tempFile(), net.fetcher, () => new Map([["example-notes", "https://mcp.example.com/mcp"]]));
    await store.resolve([{ app: "example-notes", name: "Example Notes", kind: "mcp" }]);
    expect(store.get("example-notes")?.source).toBe("site");
  });

  it("follows a redirect only while it stays on public https", async () => {
    const net = fakeNet({
      "https://example.com/": { status: 301, body: "", location: "https://www.example.com/" },
      "https://www.example.com/": { body: '<link rel="icon" href="/moved.png"><link rel="apple-touch-icon" href="/local.png">' },
      "https://www.example.com/local.png": { status: 302, body: "", location: "http://127.0.0.1:8080/secret" },
      "https://www.example.com/moved.png": { body: PNG },
    });
    const store = new IconStore(tempFile(), net.fetcher, () => new Map());
    await store.resolve([{ app: "x", name: "X", kind: "custom" }]);
    expect(store.get("x")).toBe(undefined); // x.com isn't on the fake network
    const site = new IconStore(tempFile(), net.fetcher, () => new Map([["example-notes", "https://example.com/mcp"]]));
    await site.resolve([{ app: "example-notes", name: "Example Notes", kind: "mcp" }]);
    expect(site.get("example-notes")?.source).toBe("site");
    expect(net.seen.some((r) => r.url.startsWith("http:"))).toBe(false);
  });

  it("keeps the icon it had when a later look finds nothing", async () => {
    const file = tempFile();
    const online = fakeNet({
      "https://example.com/": { body: '<link rel="icon" href="/i.png">' },
      "https://example.com/i.png": { body: PNG },
    });
    const servers = () => new Map([["example-notes", "https://example.com/mcp"]]);
    const store = new IconStore(file, online.fetcher, servers);
    const wanted = [{ app: "example-notes", name: "Example Notes", kind: "mcp" as const }];
    await store.resolve(wanted, 0);
    const icon = store.get("example-notes")?.icon;
    expect(typeof icon).toBe("string");
    const offline = new IconStore(file, fakeNet({}).fetcher, servers);
    expect(await offline.resolve(wanted, 8 * 86_400_000)).toBe(false);
    expect(offline.get("example-notes")?.icon).toBe(icon);
  });

  it("uses the public directory for a connector, then keeps what it found", async () => {
    const directory =
      '{"title":"Example Mail","slug":"example-mail","iconUrl":"https://assets.example.com/mail.svg","serverUrl":"https://mail.example.com/mcp"}';
    const net = fakeNet({
      "https://claude.com/connectors": { body: directory },
      "https://assets.example.com/mail.svg": { body: SVG },
    });
    const file = tempFile();
    const store = new IconStore(file, net.fetcher, () => new Map());
    await store.resolve([{ app: "example-mail", name: "claude.ai Example Mail", kind: "mcp" }]);
    expect(store.get("example-mail")?.source).toBe("directory");

    // A second store on the same file finds it cached and asks the network nothing.
    const again = fakeNet({});
    const cached = new IconStore(file, again.fetcher, () => new Map());
    expect(await cached.resolve([{ app: "example-mail", name: "claude.ai Example Mail", kind: "mcp" }])).toBe(false);
    expect(cached.get("example-mail")?.source).toBe("directory");
    expect(again.seen).toHaveLength(0);
  });

  it("leaves an unknown integration without an icon, for the built-in mark or its letter", async () => {
    const net = fakeNet({});
    const store = new IconStore(tempFile(), net.fetcher, () => new Map());
    expect(await store.resolve([{ app: "example-private", name: "Example Private", kind: "mcp" }])).toBe(false);
    expect(store.get("example-private")).toBe(undefined);
  });
});
