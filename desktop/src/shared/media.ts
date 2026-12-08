// The rules for the one way pictures and sound reach a brief's A2UI view: the
// renderer asks for lj-media://m/?u=<https address>, and main fetches it
// (desktop/src/main/media.ts) only when these rules say so. The window's CSP
// names no remote origin; it loads media from the app's own scheme. Pure,
// with tests.

/** Pictures larger than this are refused: a brief's thumbnail never needs more. */
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/** The https address a media request asks for, or undefined when it isn't one main will fetch. */
export function mediaTarget(requestUrl: string): string | undefined {
  let req: URL;
  try {
    req = new URL(requestUrl);
  } catch {
    return undefined;
  }
  if (req.protocol !== "lj-media:" || req.hostname !== "m") return undefined;
  const raw = req.searchParams.get("u");
  if (!raw || raw.length > 2000 || /[\s"'<>\\]/.test(raw)) return undefined;
  try {
    const target = new URL(raw);
    if (target.protocol !== "https:" || !target.hostname || target.username || target.password) return undefined;
    // Nothing on this machine or the local network: a brief's media is on the web.
    if (isPrivateHost(target.hostname)) return undefined;
    return target.toString();
  } catch {
    return undefined;
  }
}

/** localhost, .local names and private, loopback and link-local addresses. */
export function isPrivateHost(host: string): boolean {
  // A name may end in a dot ("localhost."), which resolves the same.
  const h = host
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    (!h.includes(".") && !h.includes(":"))
  )
    return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (h.includes(":"))
    // Includes addresses that carry an IPv4 one inside (::a.b.c.d, ::ffff:, NAT64, 6to4) and multicast.
    return (
      h.startsWith("::") ||
      h.startsWith("fc") ||
      h.startsWith("fd") ||
      h.startsWith("fe80") ||
      h.startsWith("ff") ||
      h.startsWith("64:ff9b:") ||
      h.startsWith("2002:")
    );
  return false;
}

export type MediaClass = "image" | "stream";

/** What a response's Content-Type makes it: a picture (checked by its bytes), sound or video (streamed), or neither (refused). */
export function mediaClass(contentType: string | null): MediaClass | undefined {
  const t = (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (t.startsWith("image/")) return "image";
  if (t.startsWith("audio/") || t.startsWith("video/") || t === "application/ogg") return "stream";
  return undefined;
}

const starts = (b: Uint8Array, sig: readonly number[], at = 0) => sig.every((x, i) => b[at + i] === x);

/** A picture's real type from its first bytes (PNG, JPEG, GIF, WebP, AVIF, SVG), whatever the server said. */
export function sniffImage(b: Uint8Array): string | undefined {
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts(b, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts(b, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (starts(b, [0x66, 0x74, 0x79, 0x70], 4) && (starts(b, [0x61, 0x76, 0x69, 0x66], 8) || starts(b, [0x61, 0x76, 0x69, 0x73], 8)))
    return "image/avif";
  const head = new TextDecoder().decode(b.slice(0, 512)).trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "image/svg+xml";
  return undefined;
}

/** The response headers a streamed sound or video keeps: its type, length and byte range, nothing that sets state. */
export const STREAM_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges"] as const;

/** A Range request header main passes on: one byte range, nothing else. */
export function rangeHeader(raw: string | null): string | undefined {
  return raw && /^bytes=\d*-\d*$/.test(raw.trim()) ? raw.trim() : undefined;
}
