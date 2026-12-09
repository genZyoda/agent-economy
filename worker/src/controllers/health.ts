// The alert health signal at GET /v1/health/alerts, for a monitor the owner
// runs (their own fleet view, say). It is off until ALERTS_HEALTH_TOKEN is
// stored with `wrangler secret put`; until then the route answers 404 as if it
// weren't there. The monitor sends that token as a bearer token: it opens
// this one read and nothing else. The answer is the model's: yes/no, fixed
// words, a count and times.
import type { OpenAPIHono } from "@hono/zod-openapi";
import { OWNER_ID } from "../env.ts";
import { AppError } from "../errors.ts";
import { validBearerSecret } from "../auth/hook-signature.ts";
import { alertTarget } from "../models/alerts.ts";
import { reportError } from "../observability.ts";
import { alertStateRepo } from "../repositories/alert-state.ts";
import { reposFor } from "../repos.ts";
import { readAlertHealth } from "../services/alert-health.ts";
import type { AppEnv } from "./http.ts";

export const ALERT_HEALTH_PATH = "/v1/health/alerts";

export function mountAlertHealth(app: OpenAPIHono<AppEnv>) {
  app.get(ALERT_HEALTH_PATH, async (c) => {
    try {
      const token = c.env.ALERTS_HEALTH_TOKEN?.trim();
      if (!token) return new AppError("not_found").toResponse();
      if (!(await validBearerSecret(token, c.req.header("authorization") ?? null))) return new AppError("unauthenticated").toResponse();
      const health = await readAlertHealth({
        sentryConfigured: Boolean(c.env.SENTRY_WEBHOOK_SECRET?.trim()),
        outageConfigured: alertTarget(c.env.ALERT_WEBHOOK_URL) !== null,
        state: alertStateRepo(c.env.OAUTH_KV),
        runs: () => reposFor(c.env)({ ownerId: OWNER_ID, method: "oauth", permissions: new Set(["mirror:read"]) }).mirror.runs,
        now: new Date(),
      });
      return c.json(health);
    } catch (error) {
      return reportError(error, "alert health").toResponse();
    }
  });
}
