// Worker entry: security guard -> HTTP adapter (generated private REST
// routes, owner endpoints, OAuth protocol and consent routes, MCP, and the
// approval page, and signed webhooks from systems the owner connected).
import { alertAfter } from "./controllers/alerts.ts";
import { changeAnnouncer, mountChangeFeed } from "./controllers/change-feed.ts";
import { buildHttpApp } from "./controllers/http.ts";
import { mountAlertHealth } from "./controllers/health.ts";
import { mountHooks } from "./controllers/hooks.ts";
import { mountMcp } from "./controllers/mcp.ts";
import { mountOAuth } from "./controllers/oauth.ts";
import { mountPages } from "./controllers/pages.ts";
import { countFailureAfter, reportUsageAfter } from "./controllers/telemetry.ts";
import { accessTokenVerifier } from "./oauth/verify.ts";
import { registry } from "./services/index.ts";
import { reposFor } from "./repos.ts";
import { guard } from "./http/security.ts";
import { resolveEnv, type Bindings } from "./env.ts";

export const app = buildHttpApp({
  registry,
  deps: (env) => ({ verifyBearer: accessTokenVerifier(env), repos: reposFor(env), changed: changeAnnouncer(env, env.ctx) }),
  mounts: [mountOAuth, mountMcp(registry, reposFor), mountPages(registry, reposFor), mountHooks, mountAlertHealth, mountChangeFeed],
});

// The change feed's Durable Object class, which Cloudflare finds by this export (worker/wrangler.jsonc binds it as CHANGES).
export { ChangeFeedObject } from "./controllers/change-feed.ts";

export default {
  async fetch(req: Request, bindings: Bindings, ctx: ExecutionContext) {
    const env = resolveEnv(bindings, req);
    const answered = await guard(req, env, async (request) => {
      const response = await app.fetch(request, { ...env, ctx }, ctx);
      reportUsageAfter(request, response, env, ctx);
      return response;
    });
    countFailureAfter(req, answered, env, ctx);
    alertAfter(req, answered, env, ctx);
    return answered;
  },
} satisfies ExportedHandler<Bindings>;
