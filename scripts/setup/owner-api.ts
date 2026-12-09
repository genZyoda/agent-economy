// The back office's owner endpoints, called with the owner key in the
// Authorization header. The key travels only in that header: it never
// appears in a URL, a body, a log line or an error message.
import { isRecord, parseJson } from "../../kit/lib/json.ts";

export class OwnerApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "OwnerApiError";
    this.status = status;
  }
}

async function call(
  api: string,
  path: string,
  { key, token, body, method = "POST" }: { key?: string; token?: string; body?: unknown; method?: string },
) {
  let response: Response;
  try {
    response = await fetch(`${api}${path}`, {
      method,
      headers: {
        Accept: "application/json",
        ...(key ? { Authorization: `Owner ${key}` } : token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? null : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw new OwnerApiError(0, `Could not reach ${api}${path} (${error instanceof Error ? error.message : String(error)})`);
  }
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text ? parseJson(text) : {};
  } catch {
    parsed = undefined;
  }
  if (!response.ok) {
    const error = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : {};
    const detail = typeof error.message === "string" ? error.message : `HTTP ${response.status}`;
    throw new OwnerApiError(response.status, `${method} ${path} failed: ${detail}`);
  }
  if (!isRecord(parsed)) throw new OwnerApiError(response.status, `${method} ${path} did not answer with JSON`);
  return parsed;
}

/** True when `api` is an agent-economy back office. */
export async function checkHealth(api: string) {
  try {
    const body = await call(api, "/v1/health", { method: "GET" });
    return body.ok === true && body.name === "agent-economy";
  } catch {
    return false;
  }
}

/**
 * The git commit the live back office was deployed from, as its health endpoint reports it. Undefined when it can't be
 * reached, isn't agent-economy, or was deployed before deploys stamped their commit.
 */
export async function liveCommit(api: string): Promise<string | undefined> {
  try {
    const body = await call(api, "/v1/health", { method: "GET" });
    return body.name === "agent-economy" && typeof body.commit === "string" && /^[0-9a-f]{40}$/.test(body.commit) ? body.commit : undefined;
  } catch {
    return undefined;
  }
}

/** Polls the health endpoint: a fresh workers.dev URL can take a little while to answer. */
export async function waitForHealth(api: string, { attempts = 30, delayMs = 2000 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await checkHealth(api)) return true;
    if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return false;
}

export interface KitToken {
  accessToken: string;
  expiresAt: number;
}

/** `restOnly` limits it to the /v1 REST API, so MCP refuses it: the desktop app's read token, never an engine's. */
export async function mintKitToken(api: string, key: string, label: string, { restOnly = false } = {}): Promise<KitToken> {
  const body = await call(api, "/v1/owner/kit-token", { key, body: restOnly ? { label, restOnly } : { label } });
  const expiresAt = typeof body.expiresAt === "string" || typeof body.expiresAt === "number" ? new Date(body.expiresAt).getTime() : NaN;
  if (typeof body.accessToken !== "string" || !body.accessToken || !Number.isFinite(expiresAt))
    throw new OwnerApiError(200, "The back office's kit-token answer was missing accessToken or expiresAt");
  return { accessToken: body.accessToken, expiresAt };
}

/** The desktop app's pass for one Mac: it can only Approve, Deny and answer runs. Minting it again for the label ends the old one. */
export async function mintAppPass(api: string, key: string, label: string): Promise<string> {
  const body = await call(api, "/v1/owner/app-pass", { key, body: { label } });
  if (typeof body.pass !== "string" || !/^aep_[A-Za-z0-9_-]{43}$/.test(body.pass))
    throw new OwnerApiError(200, "The back office's app-pass answer had no pass");
  return body.pass;
}

/** Whether the back office still takes this pass: true, false (revoked, re-issued or from an old owner key), or undefined when it couldn't say. */
export async function appPassWorks(api: string, pass: string): Promise<boolean | undefined> {
  try {
    await call(api, "/v1/app-pass", { token: pass, method: "GET" });
    return true;
  } catch (error) {
    if (error instanceof OwnerApiError && (error.status === 401 || error.status === 403 || error.status === 404)) return false;
    return undefined;
  }
}

export async function loginLink(api: string, key: string) {
  const body = await call(api, "/v1/owner/login-link", { key });
  if (typeof body.url !== "string") throw new OwnerApiError(200, "The back office's login-link answer had no url");
  return body.url;
}

/** Seeds the starter persona and departments. The back office creates them only in an empty Mirror and says what it did. */
export async function seed(api: string, key: string, payload: unknown) {
  const body = await call(api, "/v1/owner/seed", { key, body: payload });
  if (typeof body.seeded !== "boolean" || typeof body.message !== "string")
    throw new OwnerApiError(200, "The back office's seed answer was missing seeded or message");
  return { seeded: body.seeded, message: body.message };
}

/** Whether the Mirror already has its starter persona and departments, asked with this machine's kit token. */
export async function seedStatus(api: string, token: string) {
  const body = await call(api, "/v1/mirror/seed-status", { token, method: "GET" });
  if (typeof body.seeded !== "boolean") throw new OwnerApiError(200, "The back office's seed-status answer had no seeded");
  return body.seeded;
}
