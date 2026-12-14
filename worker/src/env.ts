// Worker bindings and configuration. Secrets come from `worker/.dev.vars`
// locally and from Cloudflare secret storage when deployed; they are never
// committed. `npm run setup` creates the D1 database, the KV namespace and
// the OWNER_KEY_HASH secret in your own Cloudflare account.

/** What Cloudflare hands the Worker. */
export interface Bindings {
  DB: D1Database;
  OAUTH_KV: KVNamespace;
  /** SHA-256 (hex) of the owner key. The key itself is never stored anywhere. */
  OWNER_KEY_HASH?: string;
  /**
   * Optional: the one origin this Worker answers on, e.g. https://agents.example.com.
   * When unset, the origin of each request is used (your workers.dev or custom domain).
   */
  ORIGIN?: string;
  /** Optional IANA time zone for times on the approval page, e.g. Europe/Berlin. Default UTC. */
  TIME_ZONE?: string;
  /** Optional override, in seconds, for connector access-token lifetime. */
  OAUTH_ACCESS_TOKEN_TTL?: string;
  /** Optional Cloudflare rate limiter for the login form, owner-key and OAuth endpoints. Not set locally or in tests. */
  AUTH_RATE_LIMITER?: RateLimit;
  /** Optional rate limiter that bounds credential lookups and private requests before any D1/KV access. */
  PRIVATE_RATE_LIMITER?: RateLimit;
  /**
   * The front page's built files (web/, built into dist/web by `npm run build:web`, which wrangler runs before every
   * dev, deploy and dry run). Every request reaches the Worker first; it serves these itself, with their headers.
   */
  ASSETS?: Fetcher;
  /**
   * The change feed (controllers/change-feed.ts): one Durable Object that tells connected clients which topics a write
   * changed, so they reload only those instead of polling. Bound in worker/wrangler.jsonc; a copy without it works as
   * before, without pushes.
   */
  CHANGES?: DurableObjectNamespace;
  /**
   * Optional, for the spend page: a read-only Cloudflare API token with Account Analytics: Read, and the
   * account it reads. Set both with `wrangler secret put`; without them the page leaves Cloudflare usage out.
   */
  CF_ANALYTICS_TOKEN?: string;
  CF_ACCOUNT_ID?: string;
  /**
   * Optional: "off" stops the once-a-day anonymous usage report (models/telemetry.ts lists every field) and agent reports
   * (models/feedback.ts). On by default.
   * `AGENT_ECONOMY_TELEMETRY=off npm run deploy` sets it and later deploys keep it.
   */
  TELEMETRY?: string;
  /** Optional: send the usage report to this https address instead of the project's collector. */
  TELEMETRY_URL?: string;
  /**
   * Optional: the client secret of a Sentry internal integration whose issue webhook points at /v1/hooks/sentry. Set it
   * with `wrangler secret put SENTRY_WEBHOOK_SECRET`; without it that route doesn't exist. See "Error reports" in docs/alerts.md.
   */
  SENTRY_WEBHOOK_SECRET?: string;
  /**
   * Optional: an https address told at once, without touching D1, whenever this Worker answers with a server error
   * (D1's daily limit included), so an agent can start on it. Set it with `wrangler secret put ALERT_WEBHOOK_URL`; see
   * "Outage alerts" in docs/alerts.md. ALERT_WEBHOOK_SECRET, if set too, signs each alert (HMAC-SHA256 of the body).
   */
  ALERT_WEBHOOK_URL?: string;
  ALERT_WEBHOOK_SECRET?: string;
  /**
   * Optional: a token a monitor the owner runs sends as a bearer token to read GET /v1/health/alerts (whether each
   * alert path is set up and when it last worked). Set it with `wrangler secret put ALERTS_HEALTH_TOKEN`; without it
   * that route doesn't exist. See "Outage alerts" in docs/alerts.md.
   */
  ALERTS_HEALTH_TOKEN?: string;
  /**
   * Optional: "on" lets the owner's own assistant apply inbox decisions with the decide_inbox tool and answer runs with
   * answer_run, on the owner's explicit instruction in the conversation. Off by default; `AGENT_ECONOMY_AGENT_DECISIONS=on
   * npm run deploy` sets it and later deploys keep it.
   */
  AGENT_DECISIONS?: string;
  /**
   * Set by `npm run setup` and `npm run deploy` (wrangler's `--var`): the git commit this Worker was deployed from. The
   * health endpoint reports it, so the next deploy can refuse to replace it with a checkout that doesn't contain it.
   */
  DEPLOYED_COMMIT?: string;
}

/** The bindings plus the resolved origin, as every module below the entry point sees them. */
export interface Env extends Bindings {
  ORIGIN: string;
}

/** The single owner of a deployment. Repositories stay owner-scoped anyway. */
export const OWNER_ID = "owner";

/** The bindings with the origin resolved from configuration or, failing that, the request. */
export function resolveEnv(bindings: Bindings, request: Request): Env {
  return { ...bindings, ORIGIN: bindings.ORIGIN || new URL(request.url).origin };
}

/** Whether AGENT_DECISIONS turns agent-applied inbox decisions on: only an explicit "on" (or true, yes, 1) does. */
export const agentDecisionsOn = (value: string | undefined): boolean =>
  value !== undefined && ["on", "true", "yes", "1"].includes(value.trim().toLowerCase());
