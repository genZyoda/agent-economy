// Integration icons, found dynamically and turned into a safe data URI. Pure
// rules only: main (src/main/icons.ts) does the fetching, the renderer only
// ever gets a data URI that passed iconDataUri here. Raster images are checked
// by their bytes; an SVG passes only when it has nothing active in it (no
// scripts, event handlers, foreign objects, external references or
// entities). The renderer shows it in an <img>, where an SVG can't run
// anything anyway.

/** Where an integration's icon came from, best first. */
export const ICON_SOURCES = ["mcp", "directory", "site", "built-in", "letter"] as const;
export type IconSource = (typeof ICON_SOURCES)[number];

export const ICON_MAX_BYTES = 96 * 1024;

/** A data URI this app made: what the renderer accepts and nothing else. */
export const ICON_DATA_URI = /^data:image\/(?:png|jpeg|gif|webp|x-icon|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;

type ImageType = "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/x-icon" | "image/svg+xml";

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0) => sig.every((v, i) => b[at + i] === v);

/** The image type from the bytes themselves, never from what the server said. */
export function sniffImage(bytes: Uint8Array): ImageType | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0x00])) return "image/x-icon";
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 512)).trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "image/svg+xml";
  return undefined;
}

const SVG_DENY = [
  /<\s*script/i,
  /<\s*foreignobject/i,
  /<\s*(?:iframe|embed|object|audio|video|animate|set|handler|listener)\b/i,
  /<!\s*(?:doctype|entity)/i,
  /\son[a-z]+\s*=/i,
  /javascript:/i,
  /data:(?!image\/(?:png|jpeg|gif|webp))/i,
  /(?:xlink:)?href\s*=\s*["']?(?!#)/i,
  /url\(\s*["']?(?!#)/i,
  /@import/i,
];

/** Whether an SVG has nothing active or external in it. */
export function safeSvg(text: string): boolean {
  return !SVG_DENY.some((re) => re.test(text));
}

/** A data URI for a fetched icon, or undefined when it isn't an image this app will show. */
export function iconDataUri(bytes: Uint8Array): string | undefined {
  if (!bytes.length || bytes.length > ICON_MAX_BYTES) return undefined;
  const type = sniffImage(bytes);
  if (!type) return undefined;
  if (type === "image/svg+xml" && !safeSvg(new TextDecoder("utf-8", { fatal: false }).decode(bytes))) return undefined;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const uri = `data:${type};base64,${btoa(binary)}`;
  return ICON_DATA_URI.test(uri) ? uri : undefined;
}

/** An https URL, resolved against base, or undefined. */
export function httpsUrl(href: string, base?: string): string | undefined {
  try {
    const url = new URL(href, base);
    return url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a URL is https on a public host: not localhost, a .local or .internal name, a bare
 * name, or an IP literal. Icons come from remote servers and pages, so they never reach into
 * this machine or its network.
 */
export function publicHttps(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") || host.startsWith("[")) return false;
  if (/^\d+(?:\.\d+){3}$/.test(host)) return false;
  return !/(?:^|\.)(?:localhost|local|internal|lan|home|arpa)$/.test(host);
}

const attr = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : undefined;
};

/** The icons a page declares in <link rel="…icon…">, biggest and sharpest first, as https URLs. */
export function iconLinks(html: string, pageUrl: string): string[] {
  const found: { url: string; score: number }[] = [];
  for (const m of html.slice(0, 512 * 1024).matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const rel = (attr(tag, "rel") ?? "").toLowerCase();
    if (!/\b(?:icon|apple-touch-icon(?:-precomposed)?)\b/.test(rel) || rel.includes("mask-icon")) continue;
    const url = httpsUrl(attr(tag, "href") ?? "", pageUrl);
    if (!url) continue;
    const size = Number((attr(tag, "sizes") ?? "").split(/[x\s]/i)[0]) || 0;
    const type = (attr(tag, "type") ?? "").toLowerCase();
    const score =
      (rel.includes("apple-touch-icon") ? 1000 : 0) + (type.includes("svg") || url.split("?")[0]?.endsWith(".svg") ? 500 : 0) + size;
    found.push({ url, score });
  }
  return [...new Set(found.sort((a, b) => b.score - a.score).map((f) => f.url))];
}

/** The icon URLs an MCP server gives in its initialize result (serverInfo.icons, from the 2025-11-25 spec), https first. */
export function mcpIconUrls(result: unknown): string[] {
  if (typeof result !== "object" || result === null || !("serverInfo" in result)) return [];
  const info = result.serverInfo;
  if (typeof info !== "object" || info === null || !("icons" in info) || !Array.isArray(info.icons)) return [];
  const out: string[] = [];
  for (const icon of info.icons) {
    if (typeof icon !== "object" || icon === null || !("src" in icon) || typeof icon.src !== "string") continue;
    const src = icon.src;
    if (src.startsWith("data:image/") || httpsUrl(src)) out.push(src);
  }
  return out;
}

/** A name as the directory and the harness both might spell it: lowercase letters and digits only. */
export const normalName = (name: string) =>
  name
    .toLowerCase()
    .replace(/^claude\.ai\s+/, "")
    .replace(/[^a-z0-9]+/g, "");

export interface DirectoryEntry {
  iconUrl: string;
  sites: string[];
}

/**
 * The public connector directory's entries by normalName, read from its page's embedded data: each entry's
 * title, its icon, and the sites (server and author) to fall back on. Matching happens on this machine; no
 * integration name is ever sent anywhere.
 */
export function directoryEntries(page: string): Map<string, DirectoryEntry> {
  const text = page
    .replace(/\\"/g, '"')
    .replace(/\\u0026/g, "&")
    .replace(/\\\//g, "/");
  const out = new Map<string, DirectoryEntry>();
  for (const m of text.matchAll(/"title":"([^"]{1,120})","slug":"[a-z0-9-]{1,120}"/g)) {
    const title = m[1] ?? "";
    const rest = text.slice(m.index, m.index + 1500);
    const end = rest.indexOf('"title":', 9);
    const entry = end > 0 ? rest.slice(0, end) : rest;
    const field = (name: string) => entry.match(new RegExp(`"${name}":"([^"]+)"`))?.[1];
    const iconUrl = httpsUrl(field("iconUrl") ?? "");
    if (!iconUrl) continue;
    const sites = [field("serverUrl"), field("authorUrl")].flatMap((u) => {
      const ok = u ? httpsUrl(u) : undefined;
      return ok ? [new URL(ok).origin] : [];
    });
    const key = normalName(title);
    if (key && !out.has(key)) out.set(key, { iconUrl, sites });
  }
  return out;
}

/**
 * Domains shared by many unrelated sites: one level up from an app hosted there is the host's own
 * site, whose logo isn't the app's.
 */
const SHARED_HOSTS = new Set([
  "vercel.app",
  "netlify.app",
  "onrender.com",
  "fly.dev",
  "github.io",
  "gitlab.io",
  "pages.dev",
  "workers.dev",
  "herokuapp.com",
  "railway.app",
  "up.railway.app",
  "deno.dev",
  "run.app",
  "a.run.app",
  "cloudfunctions.net",
  "azurewebsites.net",
  "azurecontainerapps.io",
  "amazonaws.com",
  "on.aws",
  "appspot.com",
  "web.app",
  "firebaseapp.com",
  "glitch.me",
  "replit.app",
  "repl.co",
  "ngrok.io",
  "ngrok-free.app",
  "ngrok.app",
  "trycloudflare.com",
  "supabase.co",
  "modal.run",
  "smithery.ai",
]);

/** A two-label name that is a country's public suffix (co.uk, com.au), never one site. */
const COUNTRY_SUFFIX = /^(?:co|com|net|org|gov|edu|ac|ne|or|go)\.[a-z]{2}$/;

/**
 * The domain one level up (icons.example.com → example.com), for an MCP host that has no page of
 * its own; undefined when that is a public suffix or a shared host (foo.vercel.app → vercel.app).
 */
export function parentOrigin(origin: string): string | undefined {
  try {
    const url = new URL(origin);
    const labels = url.hostname.split(".");
    if (labels.length < 3) return undefined;
    const parent = labels.slice(1).join(".");
    if (SHARED_HOSTS.has(parent) || COUNTRY_SUFFIX.test(parent) || [...SHARED_HOSTS].some((h) => parent.endsWith(`.${h}`)))
      return undefined;
    return `https://${parent}`;
  } catch {
    return undefined;
  }
}

/** Sites for integrations an adapter provides rather than an MCP server: where their icon lives. */
export const ADAPTER_SITES: Readonly<Record<string, string>> = { x: "https://x.com" };

/** The same slug the kit gives a server's name, so a folder can be matched to the server it came from. */
export function appSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const lettered = /^[a-z]/.test(slug) ? slug : `app-${slug}`;
  return lettered.slice(0, 32).replace(/-+$/g, "") || "app";
}
