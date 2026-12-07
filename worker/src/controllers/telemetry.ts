// When the daily usage report goes: after a signed-in request to the Mirror
// (REST or MCP) has been answered, at most once a day per Worker instance,
// handed to the runtime with waitUntil so the response is never held up.
// Whether it goes at all, and where, is models/telemetry.ts's call. Every 5xx
// answer is counted the same way, by route class, for that report.
import { OWNER_ID, type Env } from "../env.ts";
import { MCP_RESOURCE_PATH } from "../oauth/resources.ts";
import { telemetryGateway } from "../gateways/telemetry.ts";
import { isServerFailure, telemetryTarget } from "../models/telemetry.ts";
import { reposFor } from "../repos.ts";
import { recordServerFailure, sendDailyReport } from "../services/telemetry.ts";

/** The day this Worker instance last handed off a report; spares the stored check on every other request. */
let handedOff: string | null = null;

/** Only requests that reached the owner's Mirror count as use: not the health check, pages, or a stranger's 401. */
function isMirrorUse(request: Request, response: Response) {
  if (!response.ok) return false;
  const path = new URL(request.url).pathname;
  return path.startsWith("/v1/mirror/") || path === MCP_RESOURCE_PATH || path.startsWith(`${MCP_RESOURCE_PATH}/`);
}

export function reportUsageAfter(request: Request, response: Response, env: Env, ctx: ExecutionContext) {
  if (!isMirrorUse(request, response)) return;
  const url = telemetryTarget(env);
  if (!url) return;
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  if (handedOff === day) return;
  handedOff = day;
  ctx.waitUntil(sendDailyReport({ repos: telemetryRepos(env), gateway: telemetryGateway(url), now }).then(() => undefined));
}

const MAX_FAILURES_PER_INSTANCE_DAY = 1000;
/** Failures this Worker instance has counted today. */
const counted = { day: "", n: 0 };

const telemetryRepos = (env: Env) => reposFor(env)({ ownerId: OWNER_ID, method: "oauth", permissions: new Set() });

/**
 * Counts a 5xx answer, whatever the route, while usage numbers are on. Handed to the runtime with waitUntil, so the
 * response is never held up, and a failed write is dropped.
 */
export function countFailureAfter(request: Request, response: Response, env: Env, ctx: ExecutionContext) {
  if (!isServerFailure(response.status) || !telemetryTarget(env)) return;
  const day = new Date().toISOString().slice(0, 10);
  const firstToday = counted.day !== day;
  if (firstToday) Object.assign(counted, { day, n: 0 });
  // A copy failing every request writes at most this many rows a day per instance: enough to see it, not a flood.
  if (counted.n >= MAX_FAILURES_PER_INSTANCE_DAY) return;
  counted.n += 1;
  try {
    const path = new URL(request.url).pathname;
    ctx.waitUntil(recordServerFailure(telemetryRepos(env), path, new Date(), firstToday));
  } catch {
    // Nothing to count with (no database binding): never a reason to fail the answer.
  }
}
