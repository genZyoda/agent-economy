// Browser sign-in for a native app (RFC 8252): discover the authorization
// server from the resource's metadata, register this app (dynamic client
// registration), open the system browser with PKCE, and catch the redirect
// on a loopback port that lives only for the sign-in. The owner approves on
// the service's own consent page; this app never sees a password or key.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { z } from "zod";

const ResourceMetadata = z.object({ resource: z.string(), authorization_servers: z.array(z.string()).min(1) });
const ServerMetadata = z.object({
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  registration_endpoint: z.string().optional(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
});
const Registration = z.object({ client_id: z.string() });
const TokenResponse = z.object({
  access_token: z.string().min(1),
  token_type: z.string(),
  expires_in: z.number().optional(),
  scope: z.string().optional(),
});

export interface Grant {
  accessToken: string;
  /** Epoch ms, or null when the server didn't say. */
  expiresAt: number | null;
  scopes: string[];
  resource: string;
}

export interface SignInOptions {
  /** The protected REST resource, e.g. https://api.example.com/v1. */
  resource: string;
  scopes: string[];
  clientName: string;
  openBrowser: (url: string) => Promise<void>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const b64url = (buf: Buffer) => buf.toString("base64url");

const FETCH_TIMEOUT_MS = 15_000;

/**
 * Endpoints from server metadata are only trusted as web addresses: https, or
 * plain http on this machine (local development). Anything else, including
 * custom schemes the browser would hand to another app, stops sign-in.
 */
export function webEndpoint(raw: string): URL {
  const u = new URL(raw);
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  if (u.protocol === "https:" || (u.protocol === "http:" && local)) return u;
  throw new Error(`The server gave an address that isn't a web address (${u.protocol}); not signing in.`);
}

async function getJson<T>(f: typeof fetch, url: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const res = await f(url, {
    ...init,
    headers: { Accept: "application/json", ...init?.headers },
    redirect: "error",
    // A hung server must not leave sign-in waiting forever.
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${new URL(url).pathname} answered ${res.status}`);
  const parsed = schema.safeParse(await res.json());
  if (!parsed.success) throw new Error(`${new URL(url).pathname} sent an unexpected answer`);
  return parsed.data;
}

export async function discover(resource: string, f: typeof fetch = fetch) {
  const r = new URL(resource);
  const meta = await getJson(f, `${r.origin}/.well-known/oauth-protected-resource${r.pathname.replace(/\/$/, "")}`, ResourceMetadata);
  // RFC 9728 §3.3: the metadata must be for the resource we asked about.
  if (meta.resource.replace(/\/$/, "") !== resource.replace(/\/$/, ""))
    throw new Error("The server described a different resource; not signing in.");
  const issuer = meta.authorization_servers[0] ?? r.origin;
  const server = await getJson(f, `${new URL(issuer).origin}/.well-known/oauth-authorization-server`, ServerMetadata);
  for (const endpoint of [server.authorization_endpoint, server.token_endpoint, server.registration_endpoint ?? server.token_endpoint])
    webEndpoint(endpoint);
  return { resource: meta.resource, server };
}

/** Listens on 127.0.0.1 with an OS-chosen port until one redirect arrives. */
function loopback(state: string, timeoutMs: number): Promise<{ redirectUri: string; code: Promise<string>; close: () => void }> {
  return new Promise((resolveStart, rejectStart) => {
    let settle: { ok: (code: string) => void; fail: (e: Error) => void } | undefined;
    const code = new Promise<string>((ok, fail) => (settle = { ok, fail }));
    const page = (title: string, text: string) =>
      `<!doctype html><meta charset="utf-8"><title>Life Journey</title><body style="font:16px -apple-system,sans-serif;background:#0b1530;color:#eef3ff;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h1 style="font-size:24px">${title}</h1><p>${text}</p></div>`;
    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const headers = {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      };
      if (url.searchParams.get("state") !== state) {
        res.writeHead(400, headers).end(page("This sign-in link has expired", "Start again from Life Journey."));
        return;
      }
      const error = url.searchParams.get("error");
      const got = url.searchParams.get("code");
      if (error || !got) {
        res.writeHead(200, headers).end(page("Not connected", "You can close this tab."));
        settle?.fail(new Error(error === "access_denied" ? "You declined the connection." : "The sign-in didn't finish."));
      } else {
        res.writeHead(200, headers).end(page("Connected", "You can close this tab and go back to Life Journey."));
        settle?.ok(got);
      }
    });
    const timer = setTimeout(() => settle?.fail(new Error("The sign-in timed out. Try again.")), timeoutMs);
    const close = () => {
      clearTimeout(timer);
      server.close();
    };
    code.then(close, close);
    server.on("error", rejectStart);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") return rejectStart(new Error("No loopback port"));
      resolveStart({ redirectUri: `http://127.0.0.1:${addr.port}/callback`, code, close });
    });
  });
}

export async function signIn(opts: SignInOptions): Promise<Grant> {
  const f = opts.fetchImpl ?? fetch;
  const { resource, server } = await discover(opts.resource, f);
  if (server.code_challenge_methods_supported && !server.code_challenge_methods_supported.includes("S256"))
    throw new Error("This service doesn't support PKCE sign-in.");
  if (!server.registration_endpoint) throw new Error("This service doesn't let apps register.");

  const state = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const lb = await loopback(state, opts.timeoutMs ?? 5 * 60_000);
  try {
    const { client_id } = await getJson(f, server.registration_endpoint, Registration, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: opts.clientName,
        redirect_uris: [lb.redirectUri],
        grant_types: ["authorization_code"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    });
    const auth = webEndpoint(server.authorization_endpoint);
    auth.search = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: lb.redirectUri,
      scope: opts.scopes.join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource,
    }).toString();
    await opts.openBrowser(auth.toString());
    const code = await lb.code;
    const token = await getJson(f, server.token_endpoint, TokenResponse, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: lb.redirectUri,
        client_id,
        code_verifier: verifier,
        resource,
      }).toString(),
    });
    if (token.token_type.toLowerCase() !== "bearer") throw new Error("Unexpected token type");
    return {
      accessToken: token.access_token,
      expiresAt: token.expires_in ? Date.now() + token.expires_in * 1000 : null,
      scopes: (token.scope ?? opts.scopes.join(" ")).split(/\s+/).filter(Boolean),
      resource,
    };
  } finally {
    lb.close();
  }
}
