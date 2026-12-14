// The change feed, so clients stop asking "what's new?" on a timer.
//
// One Durable Object per copy (ChangeFeedObject) keeps a version per topic
// (models/changes.ts). After a write succeeds, the executor tells it which
// topics the write declared, and it sends the new versions to every connected
// socket; each client reloads only the topics that moved. The sockets
// hibernate, so an idle client costs nothing, and the client's keepalive ping
// is answered without waking the object. The versions say only that something
// changed, never what.
//
// GET /v1/changes, with the approval page's session or an assistant or app
// token that may read the Mirror: as a WebSocket upgrade, the socket (it sends
// the versions at once, then after every write); otherwise the versions as
// JSON, for a client catching up on launch, wake or focus.
import type { OpenAPIHono } from "@hono/zod-openapi";
import { DurableObject } from "cloudflare:workers";
import type { Bindings } from "../env.ts";
import { AppError } from "../errors.ts";
import { resolveHttpCredentials } from "../auth/credentials.ts";
import { changeFeed, FEED_PATHS } from "../gateways/change-feed.ts";
import { BumpSchema, ChangeVersionsSchema, bumped, type ChangeTopic, type ChangeVersions } from "../models/changes.ts";
import { accessTokenVerifier } from "../oauth/verify.ts";
import { REST_RESOURCE_PATH, restResource } from "../oauth/resources.ts";
import type { AuthMode, Permission } from "../ops/permissions.ts";
import { reportError } from "../observability.ts";
import { errorResponse, type AppEnv } from "./http.ts";

export const CHANGES_PATH = "/v1/changes";

/** Who may listen: the approval page and any token that may read the Mirror. Never the owner key or the app's pass. */
const LISTENERS: readonly AuthMode[] = ["session", "oauth"];
const NEEDS: Permission = "mirror:read";

/** The keepalive a client sends, and the answer it gets without waking the object. */
export const PING = "ping";
export const PONG = "pong";

/** At most this many sockets at once; one more is refused, so a client stuck reconnecting can't pile them up. */
export const MAX_SOCKETS = 64;

const VERSIONS_KEY = "versions";

/** This copy's change feed. Exported from the Worker's entry, bound as CHANGES in worker/wrangler.jsonc. */
export class ChangeFeedObject extends DurableObject<Bindings> {
  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  private async current(): Promise<ChangeVersions> {
    const parsed = ChangeVersionsSchema.safeParse(await this.ctx.storage.get(VERSIONS_KEY));
    return parsed.success ? parsed.data : {};
  }

  override async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === FEED_PATHS.bump && request.method === "POST") {
      const body = BumpSchema.safeParse(await request.json().catch(() => null));
      if (!body.success) return new Response(null, { status: 400 });
      // Storage calls hold the object's input gate, so two bumps never interleave between this read and write.
      const versions = bumped(await this.current(), body.data.topics);
      await this.ctx.storage.put(VERSIONS_KEY, versions);
      const message = JSON.stringify({ versions });
      for (const socket of this.ctx.getWebSockets()) {
        try {
          socket.send(message);
        } catch {
          // A socket closing as we send: it reconnects and reads the versions then.
        }
      }
      return new Response(null, { status: 204 });
    }
    if (path === FEED_PATHS.versions && request.method === "GET") return Response.json(await this.current());
    if (path === FEED_PATHS.connect && request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return new Response(null, { status: 429 });
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      pair[1].send(JSON.stringify({ versions: await this.current() }));
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    return new Response(null, { status: 404 });
  }

  /** Clients only listen; anything they send but the keepalive is ignored. */
  override webSocketMessage(): void {}

  override webSocketClose(socket: WebSocket): void {
    try {
      socket.close(1000, "closed");
    } catch {
      // Already closed.
    }
  }
}

/**
 * What a controller hands the executor as `changed`: tells the feed which topics a write changed, after the response,
 * without holding it up. A copy deployed without the feed does nothing; a failure is logged and never fails the write.
 */
export function changeAnnouncer(env: Pick<Bindings, "CHANGES">, ctx: Pick<ExecutionContext, "waitUntil">) {
  return (topics: readonly ChangeTopic[]): void => {
    const feed = changeFeed(env.CHANGES);
    if (!feed || !topics.length) return;
    ctx.waitUntil(feed.bump(topics).catch((error: unknown) => void reportError(error, "change-feed.bump")));
  };
}

export function mountChangeFeed(app: OpenAPIHono<AppEnv>) {
  app.get(CHANGES_PATH, async (c) => {
    const where = { env: c.env, resourcePath: REST_RESOURCE_PATH };
    try {
      const result = await resolveHttpCredentials(c.req.raw, c.env, restResource(c.env), accessTokenVerifier(c.env));
      if (result.kind === "error") return errorResponse(result.error, where);
      const actor = result.kind === "actor" ? result.actor : null;
      if (!actor) return errorResponse(new AppError("unauthenticated"), where);
      if (!LISTENERS.includes(actor.method)) return errorResponse(AppError.forbidden("These credentials can't follow changes."), where);
      if (!actor.permissions.has(NEEDS))
        return errorResponse(new AppError("insufficient_scope", undefined, { requiredPermissions: [NEEDS] }), { ...where, actor });
      // A copy deployed before the feed existed answers as if the route weren't there, so clients fall back the same way.
      const feed = changeFeed(c.env.CHANGES);
      if (!feed) return new AppError("not_found").toResponse();
      if (c.req.header("upgrade")?.toLowerCase() === "websocket") {
        const answer = await feed.connect();
        return answer.status === 429 ? new AppError("rate_limited").toResponse({ "Retry-After": "60" }) : answer;
      }
      return c.json({ versions: await feed.versions() });
    } catch (error) {
      return reportError(error, "change-feed").toResponse();
    }
  });
}
