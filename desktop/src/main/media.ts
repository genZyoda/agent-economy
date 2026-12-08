// Pictures and sound for a brief's A2UI view. The window's CSP names no
// remote origin: media loads from the app's own lj-media: scheme, and this is
// the one place that fetches it. Only https addresses on the web, GET only,
// from a session of its own that keeps no cookies on disk and sends none, no
// referrer, every redirect checked again; a picture must be a picture by its
// first bytes, sound and video must say they are, and nothing else comes back.
import { protocol, session, type Session } from "electron";
import { MAX_IMAGE_BYTES, mediaClass, mediaTarget, rangeHeader, sniffImage, STREAM_HEADERS } from "../shared/media.ts";

export const MEDIA_SCHEME = "lj-media";

/** Before the app is ready: the scheme can stream (seeking in a sound) and counts as secure, nothing more. */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true } }]);
}

const refuse = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });

function mediaSession(): Session {
  const s = session.fromPartition("lj-media", { cache: true });
  s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  s.setPermissionCheckHandler(() => false);
  s.setUserAgent(
    s
      .getUserAgent()
      .replace(/\s(?:Electron|Life[^\s/]*|agent-economy[^\s/]*)\/\S+/gi, "")
      .trim(),
  );
  // Every request this session makes, redirects included, stays on https and the web.
  s.webRequest.onBeforeRequest((details, cb) =>
    cb({ cancel: details.method !== "GET" || !mediaTarget(`${MEDIA_SCHEME}://m/?u=${encodeURIComponent(details.url)}`) }),
  );
  s.webRequest.onBeforeSendHeaders((details, cb) => {
    const headers = { ...details.requestHeaders };
    for (const k of Object.keys(headers)) if (/^(cookie|referer|origin)$/i.test(k)) delete headers[k];
    cb({ requestHeaders: headers });
  });
  s.webRequest.onHeadersReceived((details, cb) => {
    const headers = { ...details.responseHeaders };
    for (const k of Object.keys(headers)) if (/^set-cookie2?$/i.test(k)) delete headers[k];
    cb({ responseHeaders: headers });
  });
  return s;
}

/** Serves lj-media: in the windows' session. `blocked` is agent test mode's note of a refused request; then nothing is fetched. */
export function handleMedia(target: Session, blocked?: (url: string) => void): void {
  const fetcher = mediaSession();
  target.protocol.handle(MEDIA_SCHEME, async (req) => {
    if (req.method !== "GET") return refuse(405);
    const url = mediaTarget(req.url);
    if (!url) return refuse(400);
    if (blocked) {
      blocked(url);
      return refuse(403);
    }
    const range = rangeHeader(req.headers.get("range"));
    let res: Response;
    // One deadline: for a picture, the whole download; for sound and video, until the headers arrive.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 20_000);
    try {
      res = await fetcher.fetch(url, {
        method: "GET",
        credentials: "omit",
        redirect: "follow",
        referrerPolicy: "no-referrer",
        headers: range ? { range } : {},
        signal: abort.signal,
      });
    } catch {
      clearTimeout(timer);
      return refuse(502);
    }
    if (!res.ok || !res.body) {
      clearTimeout(timer);
      return refuse(res.status === 404 ? 404 : 502);
    }
    const kind = mediaClass(res.headers.get("content-type"));
    // A picture is read whole within the same deadline (the abort ends a body that stalls); sound
    // and video stream on past it, with a byte cap.
    if (kind !== "image") clearTimeout(timer);
    if (kind === "image") {
      const declared = Number(res.headers.get("content-length") ?? 0);
      if (declared > MAX_IMAGE_BYTES) {
        clearTimeout(timer);
        await res.body.cancel().catch(() => undefined);
        return refuse(413);
      }
      const bytes = await readCapped(res, MAX_IMAGE_BYTES).catch(() => undefined);
      clearTimeout(timer);
      const type = bytes ? sniffImage(bytes) : undefined;
      if (!bytes || !type) return refuse(415);
      return new Response(bytes, {
        status: 200,
        headers: { "content-type": type, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" },
      });
    }
    if (kind === "stream") {
      const headers = new Headers({ "x-content-type-options": "nosniff" });
      for (const h of STREAM_HEADERS) {
        const v = res.headers.get(h);
        if (v) headers.set(h, v);
      }
      return new Response(res.body.pipeThrough(capped(MAX_STREAM_BYTES)), { status: res.status === 206 ? 206 : 200, headers });
    }
    await res.body.cancel().catch(() => undefined);
    return refuse(415);
  });
}

/** Sound or video passed on as it arrives, cut off once it grows past the cap. */
const MAX_STREAM_BYTES = 512 * 1024 * 1024;
function capped(cap: number): TransformStream<Uint8Array, Uint8Array> {
  let seen = 0;
  return new TransformStream({
    transform(chunk, ctl) {
      seen += chunk.byteLength;
      if (seen > cap) ctl.error(new Error("media too large"));
      else ctl.enqueue(chunk);
    },
  });
}

/** The whole body, unless it grows past the cap: then nothing. */
async function readCapped(res: Response, cap: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const reader = res.body?.getReader();
  if (!reader) return undefined;
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    parts.push(value);
  }
  const out = new Uint8Array(new ArrayBuffer(size));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}
