// Request gatekeeping shared by every route: configuration sanity, host and
// Origin policy, rate limits, and response hardening headers.
import type { Env } from "../env.ts";
import { AppError } from "../errors.ts";
import { unhandledFailure } from "../observability.ts";
import { readBounded } from "./body.ts";

export function validConfig(env: Env) {
  const origin = new URL(env.ORIGIN);
  const local = origin.protocol === "http:" && ["localhost", "127.0.0.1"].includes(origin.hostname);
  if (origin.origin !== env.ORIGIN || !(local || origin.protocol === "https:")) throw new Error("Invalid origin");
}

export type RouteClass = "protocol" | "mcp" | "authorize" | "page";

// OAuth discovery/token/registration endpoints are called by connector
// clients (sometimes from browsers) and use no cookies. /mcp is called by
// native clients without an Origin. Everything else is this Worker's own
// pages and API, whose browser requests come from this Worker's own origin.
export function routeClass(path: string): RouteClass {
  if (path.startsWith("/.well-known/") || path === "/oauth/token" || path === "/oauth/register") return "protocol";
  if (path === "/mcp" || path.startsWith("/mcp/")) return "mcp";
  if (path === "/authorize") return "authorize";
  return "page";
}

export function originAllowed(env: Env, cls: RouteClass, origin: string | null) {
  if (origin === null) return true;
  if (cls === "protocol") return true;
  return origin === env.ORIGIN;
}

// Credentials are guessed only where they're checked: the login form, the
// owner endpoints, connector registration, token exchange and the consent
// page are limited per visitor IP. The private API and MCP share one budget.
async function rateLimited(req: Request, env: Env) {
  const path = routedPath(new URL(req.url).pathname);
  if ((path.startsWith("/v1/") || path === "/mcp") && path !== "/v1/health" && env.PRIVATE_RATE_LIMITER) {
    const ip = req.headers.get("cf-connecting-ip") ?? "unknown";
    if (!(await env.PRIVATE_RATE_LIMITER.limit({ key: `${ip}:/private` })).success) return true;
  }
  const key = rateLimitKey(req);
  if (!key || !env.AUTH_RATE_LIMITER) return false;
  return !(await env.AUTH_RATE_LIMITER.limit({ key })).success;
}

export function rateLimitKey(req: Request): string | null {
  const path = routedPath(new URL(req.url).pathname);
  const ip = req.headers.get("cf-connecting-ip") ?? "unknown";
  // Every owner-key check shares one budget, whichever endpoint it arrives at.
  const ownerKey = /^Owner\s/i.test(req.headers.get("authorization") ?? "");
  if (path.startsWith("/v1/owner/") || ownerKey || (path === "/login" && req.method === "POST")) return `${ip}:owner-key`;
  if (path.startsWith("/login/")) return `${ip}:/login/link`;
  const limited = path === "/oauth/register" || path === "/oauth/token" || path === "/authorize";
  if (!limited) return null;
  return `${ip}:${path}`;
}

/** The path as the router sees it: percent-escapes decoded, so `/%6fauth/token` can't slip past a limit meant for `/oauth/token`. */
function routedPath(pathname: string): string {
  try {
    return decodeURI(pathname);
  } catch {
    return pathname;
  }
}

// OAuth clients read OAuth-shaped errors, so the protocol endpoints answer a
// rate limit in that shape; everything else uses the API's own error body.
function rateLimitedResponse(path: string): Response {
  const retry = { "Retry-After": "60" };
  if (path !== "/oauth/token" && path !== "/oauth/register") return new AppError("rate_limited").toResponse(retry);
  const body = { error: "temporarily_unavailable", error_description: "Too many requests. Try again in a minute." };
  return Response.json(body, { status: 429, headers: { ...retry, "Cache-Control": "no-store" } });
}

export async function guard(req: Request, env: Env, next: (request: Request) => Promise<Response>): Promise<Response> {
  let response: Response;
  const origin = req.headers.get("origin");
  const path = routedPath(new URL(req.url).pathname);
  const cls = routeClass(path);
  try {
    validConfig(env);
    if (new URL(req.url).origin !== env.ORIGIN) response = new AppError("forbidden", "Unexpected host.").toResponse();
    else if (!originAllowed(env, cls, origin)) response = new AppError("forbidden", "Forbidden origin.").toResponse();
    else if (req.method === "OPTIONS" && cls !== "protocol" && cls !== "mcp") response = new Response(null, { status: 204 });
    else if (await rateLimited(req, env)) response = rateLimitedResponse(path);
    else {
      // OAuth registration and exchange are anonymous, and the login form is
      // too. Bound streamed bodies before anything parses them, even without
      // Content-Length.
      const bounded = cls === "protocol" || cls === "authorize" || (cls === "page" && !path.startsWith("/v1/"));
      const body = req.body && bounded ? await readBounded(req, 65_000) : undefined;
      response = body === null ? new AppError("payload_too_large").toResponse() : await next(body ? new Request(req, { body }) : req);
    }
  } catch (error) {
    response = unhandledFailure(error, "guard").toResponse();
  }
  const headers = new Headers(response.headers);
  // The front page's hashed script and stylesheet never change under their names; everything else is never cached.
  if (!(path.startsWith("/assets/") && response.ok && req.method === "GET")) headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "no-referrer");
  headers.append("Vary", "Origin, Cookie, Authorization");
  // A WebSocket handshake (the change feed) keeps its socket; a 101 can't be rebuilt from a body.
  if (response.webSocket) return new Response(null, { status: 101, webSocket: response.webSocket, headers });
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
