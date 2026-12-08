// When an outage alert goes: after any answer with a server error, if the
// owner set ALERT_WEBHOOK_URL, handed to the runtime with waitUntil so the
// response is never held up. It never touches D1, so it still goes out while
// the database is down. A repeat of the same failure within the window is
// dropped in this Worker instance's memory and, where the Cache API works
// (a custom domain; it does nothing on workers.dev), in the data centre's
// cache. Other instances may still send the same window once each; the alert's
// id is the same, so the receiver drops the repeats, which other instances there share. What the alert says is
// models/alerts.ts's call.
import type { Env } from "../env.ts";
import { alertGateway } from "../gateways/alerts.ts";
import { ALERT_SIGNATURE_HEADER, ALERT_WINDOW_MS, alertTarget, outageAlert } from "../models/alerts.ts";
import { d1LimitSeenWithin } from "../observability.ts";

/** Alert windows this instance already sent, pruned as they pass. */
const sent = new Map<string, number>();

/** The cache key standing for one sent alert window; never fetched, only stored and matched. */
const cacheKey = (id: string) => `https://outage-alerts.invalid/${encodeURIComponent(id)}`;

async function sentInDataCentre(id: string): Promise<boolean> {
  try {
    if (typeof caches === "undefined") return false;
    const cache = caches.default;
    if (await cache.match(cacheKey(id))) return true;
    const ttl = Math.ceil(ALERT_WINDOW_MS / 1000);
    await cache.put(cacheKey(id), new Response("1", { headers: { "cache-control": `max-age=${ttl}` } }));
    return false;
  } catch {
    // No cache here (local dev): the instance's own memory still keeps it to one per window.
    return false;
  }
}

/** Never throws: an alert that can't be built or sent must not turn the answer into an exception. */
export function alertAfter(request: Request, response: Response, env: Env, ctx: ExecutionContext) {
  try {
    sendAlert(request, response, env, ctx);
  } catch {
    // Dropped: alerting about a failure must never cause another.
  }
}

function sendAlert(request: Request, response: Response, env: Env, ctx: ExecutionContext) {
  const url = alertTarget(env.ALERT_WEBHOOK_URL);
  if (!url) return;
  const now = new Date();
  const alert = outageAlert({
    path: new URL(request.url).pathname,
    status: response.status,
    d1Limit: response.status === 503 && d1LimitSeenWithin(60_000, now.getTime()),
    origin: env.ORIGIN,
    now,
  });
  if (!alert) return;
  for (const [id, at] of sent) if (now.getTime() - at > ALERT_WINDOW_MS) sent.delete(id);
  if (sent.has(alert.id)) return;
  sent.set(alert.id, now.getTime());
  const gateway = alertGateway(url, env.ALERT_WEBHOOK_SECRET?.trim() || undefined, ALERT_SIGNATURE_HEADER);
  ctx.waitUntil(
    sentInDataCentre(alert.id).then(async (already) => {
      if (!already) await gateway.send(alert);
    }),
  );
}
