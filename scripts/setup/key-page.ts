// The owner key's own channel when an agent runs setup (`--agent`): a one-time
// page served on this machine only (127.0.0.1, a random unguessable path) that
// opens in the person's browser. It shows a newly made owner key until the
// person says they saved it, or takes their key when this machine joins. Either
// way the key goes between the person and setup's memory, never through the
// agent's transcript and never to disk. The page's address goes only to the
// browser opener, not to setup's output.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export interface KeyPage {
  /** Shows a new owner key; resolves once the person presses "I saved it". */
  show(key: string): Promise<void>;
  /** Asks for the person's owner key; resolves with what they entered. */
  ask(): Promise<string>;
}

/** The person didn't finish on the page in time (or the browser couldn't open). Nothing was sent anywhere. */
export class KeyPageStopped extends Error {
  readonly reason: "timeout" | "no-browser";
  constructor(reason: "timeout" | "no-browser", message: string) {
    super(message);
    this.name = "KeyPageStopped";
    this.reason = reason;
  }
}

const HEADERS: Record<string, string> = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "cache-control": "no-store",
  // Not no-referrer: under it browsers post the page's own forms with `Origin: null`, and the check below would refuse
  // them. same-origin still sends nothing to any other site (the page links nowhere).
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};
const MAX_BODY = 4096;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (value: string) => value.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;color:#1a1a1a;background:#fafaf8}
code{display:block;font:18px/1.4 ui-monospace,monospace;padding:1rem;background:#fff;border:1px solid #ccc;border-radius:6px;word-break:break-all;user-select:all}
button{font:inherit;padding:.5rem 1rem;margin-top:1rem;cursor:pointer}input{font:inherit;width:100%;padding:.5rem;box-sizing:border-box}
@media (prefers-color-scheme:dark){body{color:#eee;background:#161616}code{background:#222;border-color:#444}}
</style></head><body><main>${body}</main></body></html>`;
}

const showPage = (key: string, path: string) =>
  page(
    "Your owner key",
    `<h1>Your agent-economy owner key</h1>
<p>Save it in your password manager now. It is shown only here: setup never writes it to disk and never shows it to the agent that is running setup.</p>
<code>${esc(key)}</code>
<p>It signs you in to your approval page, where you approve what your agents propose. Lost it? Run <kbd>npm run setup -- --reset-owner-key</kbd> for a new one.</p>
<form method="post" action="${esc(path)}/saved"><button type="submit">I saved it. Continue setup</button></form>`,
  );

const askPage = (path: string, message = "") =>
  page(
    "Connect this machine",
    `<h1>Connect this machine to your back office</h1>
${message ? `<p><strong>${esc(message)}</strong></p>` : ""}
<p>Paste your owner key from your password manager. It goes straight to setup on this machine, which uses it once to connect and keeps it only in memory; the agent running setup never sees it.</p>
<form method="post" action="${esc(path)}/key"><label>Owner key <input type="password" name="key" autocomplete="current-password" required autofocus></label>
<button type="submit">Connect</button></form>`,
  );

const donePage = (text: string) => page("Done", `<h1>Done</h1><p>${esc(text)} You can close this tab and go back to your agent.</p>`);

function readBody(request: IncomingMessage): Promise<string | undefined> {
  return new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        resolve(undefined);
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", () => resolve(undefined));
  });
}

const sameText = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/**
 * Serves one page until the person finishes on it (resolves with what `finish` returns) or the time runs out. `render`
 * draws the GET page; `act` handles a POST to `<path>/<action>` and returns either a value to finish with, or the HTML
 * to show again.
 */
async function serveOnce<T>({
  open,
  timeoutMs,
  render,
  act,
}: {
  open: (url: string) => Promise<boolean>;
  timeoutMs: number;
  render: (path: string) => string;
  act: (action: string, form: URLSearchParams, path: string) => { done: T; html: string } | { html: string };
}): Promise<T> {
  const secret = randomBytes(24).toString("base64url");
  const path = `/${secret}`;
  let settle: { resolve: (value: T) => void; reject: (error: Error) => void } | undefined;
  const result = new Promise<T>((resolve, reject) => (settle = { resolve, reject }));
  let origin = "";
  const reply = (response: ServerResponse, status: number, html: string) => {
    response.writeHead(status, HEADERS);
    response.end(html);
  };
  /** Whether a POST came from this page itself: its origin, or (a browser that sends `Origin: null`) a same-origin fetch. */
  const fromThisPage = (request: IncomingMessage) => {
    const given = request.headers.origin;
    if (given === origin) return true;
    return (given === undefined || given === "null") && request.headers["sec-fetch-site"] === "same-origin";
  };
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    {
      let url: URL;
      try {
        url = new URL(request.url ?? "/", origin);
      } catch {
        return reply(response, 400, page("Bad request", "<p>Bad request.</p>"));
      }
      const [, given = "", action = ""] = url.pathname.split("/");
      if (!sameText(`/${given}`, path)) return reply(response, 404, page("Not found", "<p>Not found.</p>"));
      if (request.method === "GET" && !action) return reply(response, 200, render(path));
      if (request.method !== "POST" || !action) return reply(response, 405, page("Not allowed", "<p>Not allowed.</p>"));
      // A form on another site can't post here: the browser names that site as the origin (or as cross-site).
      if (!fromThisPage(request)) return reply(response, 403, page("Forbidden", "<p>Forbidden.</p>"));
      const body = await readBody(request);
      if (body === undefined) return reply(response, 413, page("Too large", "<p>Too large.</p>"));
      const outcome = act(action, new URLSearchParams(body), path);
      reply(response, 200, outcome.html);
      if ("done" in outcome) settle?.resolve(outcome.done);
    }
  };
  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) reply(response, 500, page("Error", "<p>Something went wrong.</p>"));
      else response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  origin = `http://127.0.0.1:${port}`;
  const timer = setTimeout(
    () =>
      settle?.reject(
        new KeyPageStopped("timeout", `Nobody finished on the owner-key page within ${Math.round(timeoutMs / 60_000)} minutes.`),
      ),
    timeoutMs,
  );
  try {
    if (!(await open(`${origin}${path}`)))
      throw new KeyPageStopped("no-browser", "Setup couldn't open a browser on this machine for the owner key.");
    return await result;
  } finally {
    clearTimeout(timer);
    server.closeAllConnections();
    server.close();
  }
}

/** The key page, opening in the person's browser with `open`. */
export function browserKeyPage({ open, timeoutMs }: { open: (url: string) => Promise<boolean>; timeoutMs: number }): KeyPage {
  return {
    show: (key) =>
      serveOnce<void>({
        open,
        timeoutMs,
        render: (path) => showPage(key, path),
        act: (action, _form, path) =>
          action === "saved" ? { done: undefined, html: donePage("Setup is carrying on.") } : { html: showPage(key, path) },
      }),
    ask: () =>
      serveOnce<string>({
        open,
        timeoutMs,
        render: (path) => askPage(path),
        act: (action, form, path) => {
          const key = action === "key" ? (form.get("key") ?? "").trim() : "";
          return key
            ? { done: key, html: donePage("Setup has your key and is connecting this machine.") }
            : { html: askPage(path, "Enter your owner key.") };
        },
      }),
  };
}
