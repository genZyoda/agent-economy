// When the daily usage report goes: after a signed-in request to the Mirror
// (REST or MCP) has been answered, at most once a day per Worker instance,
// handed to the runtime with waitUntil so the response is never held up.
// Whether it goes at all, and where, is models/telemetry.ts's call.
import { OWNER_ID, type Env } from "../env.ts";
import { MCP_RESOURCE_PATH } from "../oauth/resources.ts";
import { telemetryGateway } from "../gateways/telemetry.ts";
import { telemetryTarget } from "../models/telemetry.ts";
import { reposFor } from "../repos.ts";
import { sendDailyReport } from "../services/telemetry.ts";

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
  const repos = reposFor(env)({ ownerId: OWNER_ID, method: "oauth", permissions: new Set() });
  ctx.waitUntil(sendDailyReport({ repos, gateway: telemetryGateway(url), now }).then(() => undefined));
}
