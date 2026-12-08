// Finds each integration's icon, dynamically, and keeps it as a data URI in
// the app's own folder. In order:
//   1. mcp: the server's own icons (serverInfo.icons from MCP initialize), for
//      servers in ~/.claude.json that answer initialize without credentials.
//      Claude.ai connectors are proxied, so their serverInfo never reaches
//      this machine.
//   2. directory: Anthropic's public connector directory, fetched whole and
//      matched by name here, so no integration name leaves the machine.
//   3. site: the icons the server's own website declares (<link rel=icon>,
//      apple-touch-icon, /favicon.ico), on its domain and the one above it,
//      or on the directory entry's or adapter's site.
// Then the renderer's built-in mark, then a letter. Everything fetched is
// https only, size-capped and checked by src/shared/icons.ts; the renderer
// gets data URIs and never loads anything remote. No credentials are ever
// sent: a server that needs sign-in just has no MCP icon.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  ADAPTER_SITES,
  appSlug,
  directoryEntries,
  httpsUrl,
  iconDataUri,
  iconLinks,
  mcpIconUrls,
  normalName,
  parentOrigin,
  publicHttps,
  type DirectoryEntry,
  type IconSource,
} from "../shared/icons.ts";

function readCache(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function writeCache(file: string, data: unknown): void {
  try {
    writeFileSync(`${file}.tmp`, JSON.stringify(data), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  } catch {
    // Not cached this time: found again on the next look.
  }
}

const DIRECTORY_URL = "https://claude.com/connectors";
const FOUND_TTL_MS = 7 * 86_400_000;
const MISSING_TTL_MS = 86_400_000;
const DIRECTORY_TTL_MS = 86_400_000;
const TIMEOUT_MS = 8_000;
const PAGE_MAX = 512 * 1024;
const DIRECTORY_MAX = 6 * 1024 * 1024;
const ICON_FETCH_MAX = 128 * 1024;
const HEADERS = { "User-Agent": "LifeJourney-icons/1" };

const Cached = z.object({
  icon: z.string().optional(),
  source: z.enum(["mcp", "directory", "site"]).optional(),
  checkedAt: z.number(),
});
const CacheFile = z.object({ icons: z.record(z.string(), Cached).default({}) });
type CacheEntry = z.infer<typeof Cached>;

export interface IconWanted {
  app: string;
  name: string;
  kind: "mcp" | "custom";
}

type Fetcher = typeof fetch;

const MAX_REDIRECTS = 3;

/**
 * Reads at most max bytes of a response from a public https host; undefined if it is bigger,
 * fails, or it or any redirect on the way leaves public https.
 */
async function fetchFinal(
  fetcher: Fetcher,
  url: string,
  max: number,
  init?: RequestInit,
): Promise<{ bytes: Uint8Array; url: string } | undefined> {
  try {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    let next: string | undefined = url;
    let res: Response | undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS && next; hop++) {
      if (!publicHttps(next)) return undefined;
      const r: Response = await fetcher(next, { ...init, redirect: "manual", signal, headers: { ...HEADERS, ...init?.headers } });
      if (r.status < 300 || r.status >= 400) {
        res = r;
        break;
      }
      const location = r.headers.get("location");
      await r.body?.cancel();
      next = location ? httpsUrl(location, next) : undefined;
    }
    const finalUrl = next;
    if (!res?.ok || !res.body || !finalUrl) {
      await res?.body?.cancel();
      return undefined;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
    const out = new Uint8Array(size);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return { bytes: out, url: finalUrl };
  } catch {
    return undefined;
  }
}

/** The body only, for callers that don't resolve anything against the final URL. */
const fetchCapped = async (fetcher: Fetcher, url: string, max: number, init?: RequestInit) =>
  (await fetchFinal(fetcher, url, max, init))?.bytes;

const text = (bytes: Uint8Array | undefined) => (bytes ? new TextDecoder("utf-8", { fatal: false }).decode(bytes) : "");

/** The http MCP servers configured on this machine, by the slug the kit gives them, with their origin. */
export function configuredServers(home = homedir()): Map<string, string> {
  const out = new Map<string, string>();
  const path = join(home, ".claude.json");
  if (!existsSync(path)) return out;
  try {
    const parsed = z
      .object({ mcpServers: z.record(z.string(), z.object({ url: z.string().optional() }).passthrough()).default({}) })
      .passthrough()
      .parse(JSON.parse(readFileSync(path, "utf8")));
    for (const [key, server] of Object.entries(parsed.mcpServers)) {
      const url = server.url ? httpsUrl(server.url) : undefined;
      if (url) out.set(appSlug(key), url);
    }
  } catch {
    // Unreadable or another shape: no MCP or site icons from it.
  }
  return out;
}

export class IconStore {
  private cache: Record<string, CacheEntry>;
  private directory: Map<string, DirectoryEntry> | undefined;
  private directoryAt = 0;
  private running: Promise<boolean> | undefined;

  private readonly file: string;
  private readonly fetcher: Fetcher;
  private readonly servers: () => Map<string, string>;

  constructor(
    file: string,
    fetcher: Fetcher = (input, init) => fetch(input, init),
    servers: () => Map<string, string> = () => configuredServers(),
  ) {
    this.file = file;
    this.fetcher = fetcher;
    this.servers = servers;
    this.cache = CacheFile.catch({ icons: {} }).parse(readCache(file)).icons;
  }

  /** The icon found for an app, if any, and where it came from. */
  get(app: string): { icon: string; source: IconSource } | undefined {
    const c = this.cache[app];
    return c?.icon && c.source ? { icon: c.icon, source: c.source } : undefined;
  }

  /** Looks up icons that are missing or old. Resolves whether anything new was found. One run at a time. */
  resolve(wanted: readonly IconWanted[], now = Date.now()): Promise<boolean> {
    if (this.running) return this.running;
    const stale = wanted.filter((w) => {
      const c = this.cache[w.app];
      return !c || now - c.checkedAt > (c.icon ? FOUND_TTL_MS : MISSING_TTL_MS);
    });
    if (!stale.length) return Promise.resolve(false);
    this.running = (async () => {
      let changed = false;
      const servers = this.servers();
      for (const w of stale) {
        const found = await this.find(w, servers.get(w.app), now);
        const was = this.cache[w.app];
        const before = was?.icon;
        // A lookup that finds nothing (offline, a timeout, a site that changed) keeps the icon it had.
        this.cache[w.app] = found
          ? { ...found, checkedAt: now }
          : { ...(was?.icon ? { icon: was.icon, source: was.source } : {}), checkedAt: now };
        if (this.cache[w.app]?.icon !== before) changed = true;
      }
      writeCache(this.file, { icons: this.cache });
      return changed;
    })().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async find(
    w: IconWanted,
    serverUrl: string | undefined,
    now: number,
  ): Promise<{ icon: string; source: "mcp" | "directory" | "site" } | undefined> {
    const sites: string[] = [];
    if (serverUrl) {
      const icon = await this.fromMcp(serverUrl);
      if (icon) return { icon, source: "mcp" };
      const origin = new URL(serverUrl).origin;
      sites.push(origin, ...[parentOrigin(origin)].flatMap((o) => (o ? [o] : [])));
    } else if (w.kind === "mcp") {
      const entry = (await this.directoryMap(now)).get(normalName(w.name));
      if (entry) {
        const icon = await this.image(entry.iconUrl);
        if (icon) return { icon, source: "directory" };
        sites.push(...entry.sites);
      }
    } else {
      const site = ADAPTER_SITES[w.app];
      if (site) sites.push(site);
    }
    for (const site of sites) {
      const icon = await this.fromSite(site);
      if (icon) return { icon, source: "site" };
    }
    return undefined;
  }

  /** MCP initialize without credentials; a server that wants sign-in answers 401 and has no icon from here. */
  private async fromMcp(url: string): Promise<string | undefined> {
    const body = text(
      await fetchCapped(this.fetcher, url, PAGE_MAX, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "life-journey-icons", version: "1" } },
        }),
      }),
    );
    if (!body) return undefined;
    // Plain JSON, or a server-sent event whose data line holds it.
    const json = body.trimStart().startsWith("{") ? body : (/^data:\s*(\{.*\})\s*$/m.exec(body)?.[1] ?? "");
    let result: unknown;
    try {
      const parsed: unknown = JSON.parse(json);
      result = typeof parsed === "object" && parsed !== null && "result" in parsed ? parsed.result : undefined;
    } catch {
      return undefined;
    }
    for (const src of mcpIconUrls(result)) {
      const icon = src.startsWith("data:") ? this.fromDataUri(src) : await this.image(src);
      if (icon) return icon;
    }
    return undefined;
  }

  private fromDataUri(src: string): string | undefined {
    const m = /^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/]+={0,2})$/.exec(src);
    if (!m?.[1]) return undefined;
    try {
      return iconDataUri(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0)));
    } catch {
      return undefined;
    }
  }

  private async image(url: string): Promise<string | undefined> {
    const bytes = await fetchCapped(this.fetcher, url, ICON_FETCH_MAX);
    return bytes ? iconDataUri(bytes) : undefined;
  }

  private async fromSite(origin: string): Promise<string | undefined> {
    // Links resolve against where the home page ended up after any redirect.
    const page = await fetchFinal(this.fetcher, `${origin}/`, PAGE_MAX);
    const base = page?.url ?? `${origin}/`;
    for (const url of [...iconLinks(text(page?.bytes), base), new URL("/favicon.ico", base).toString()]) {
      const icon = await this.image(url);
      if (icon) return icon;
    }
    return undefined;
  }

  private async directoryMap(now: number): Promise<Map<string, DirectoryEntry>> {
    if (this.directory && now - this.directoryAt < DIRECTORY_TTL_MS) return this.directory;
    const page = text(await fetchCapped(this.fetcher, DIRECTORY_URL, DIRECTORY_MAX));
    const parsed = directoryEntries(page);
    // Keep the last good copy if the page couldn't be read this time.
    if (parsed.size || !this.directory) this.directory = parsed;
    this.directoryAt = now;
    return this.directory;
  }
}
