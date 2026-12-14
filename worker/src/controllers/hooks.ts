// Webhooks from systems the owner connected. Today one: Sentry's issue webhook
// at POST /v1/hooks/sentry, from an internal integration the owner made in
// their own Sentry organisation. It is off until SENTRY_WEBHOOK_SECRET (the
// integration's client secret) is stored with `wrangler secret put`; until
// then the route answers 404 as if it weren't there. A delivery counts only
// with a valid signature over its exact body; then the model reads it and the
// service files a run. The answer says only what happened, never what the
// delivery contained.
import type { OpenAPIHono } from "@hono/zod-openapi";
import { OWNER_ID } from "../env.ts";
import { AppError } from "../errors.ts";
import { validHookSignature } from "../auth/hook-signature.ts";
import { readBounded } from "../http/body.ts";
import { MAX_HOOK_BYTES, SENTRY_CALLER, SentryIssueHook, sentryReport } from "../models/error-reports.ts";
import { reportError } from "../observability.ts";
import { reposFor } from "../repos.ts";
import { alertStateRepo } from "../repositories/alert-state.ts";
import { fileErrorReport } from "../services/error-reports.ts";
import type { AppEnv } from "./http.ts";
import { changeAnnouncer } from "./change-feed.ts";

export const SENTRY_HOOK_PATH = "/v1/hooks/sentry";

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

export function mountHooks(app: OpenAPIHono<AppEnv>) {
  app.post(SENTRY_HOOK_PATH, async (c) => {
    try {
      const secret = c.env.SENTRY_WEBHOOK_SECRET?.trim();
      if (!secret) return new AppError("not_found").toResponse();
      const body = await readBounded(c.req.raw, MAX_HOOK_BYTES);
      if (body === null) return new AppError("payload_too_large").toResponse();
      if (!(await validHookSignature(secret, body, c.req.header("sentry-hook-signature") ?? null)))
        return new AppError("unauthenticated", "The delivery's signature doesn't match.").toResponse();
      // For the alert health signal: a signed delivery arrived, whatever it turns out to be.
      c.executionCtx.waitUntil(alertStateRepo(c.env.OAUTH_KV).mark("sentry", new Date()));
      // Installation and other resources are acknowledged and ignored; only issues file runs.
      if (c.req.header("sentry-hook-resource") !== "issue") return c.json({ ok: true, outcome: "ignored" });
      const hook = SentryIssueHook.safeParse(parseJson(body));
      if (!hook.success) return AppError.invalid("That isn't an issue delivery this back office reads.").toResponse();
      const report = sentryReport(hook.data);
      if (!report) return c.json({ ok: true, outcome: "ignored" });
      const repos = reposFor(c.env)({
        ownerId: OWNER_ID,
        method: "oauth",
        permissions: new Set(["mirror:write"]),
        clientId: SENTRY_CALLER,
      });
      const filed = await fileErrorReport(repos, report, SENTRY_CALLER, new Date());
      changeAnnouncer(c.env, c.executionCtx)(["runs"]);
      return c.json({ ok: true, ...filed });
    } catch (error) {
      return reportError(error, "sentry hook").toResponse();
    }
  });
}
