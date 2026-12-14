// HTTP controller: the only module that builds the Hono app, and every JSON
// route is a declaration. Private JSON routes are generated from the
// operation registry; the OAuth, MCP and approval-page adapters mount their
// own routes through `mounts`.
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { Context, MiddlewareHandler } from "hono";
import { executeOperation, type Actor, type HttpMethod, type Operation, type Registry } from "../ops/core.ts";
import { AppError, errorResponses } from "../errors.ts";
import { resolveHttpCredentials, type BearerVerifier } from "../auth/credentials.ts";
import type { Env } from "../env.ts";
import { REST_RESOURCE_PATH, resourceMetadataUrl, restResource } from "../oauth/resources.ts";
import { OAUTH_SCOPES, PERMISSION_LABELS } from "../ops/permissions.ts";
import { reportError, unhandledFailure } from "../observability.ts";
import { readBounded } from "../http/body.ts";
import { VERSION } from "../version.ts";
import type { ChangeTopic } from "../models/changes.ts";

/** The resolved bindings plus Cloudflare's execution context for this request. */
export interface RequestBindings extends Env {
  readonly ctx: ExecutionContext;
}

export type AppEnv = { Bindings: RequestBindings; Variables: { actor: Actor | null } };

// ---------------------------------------------------------------------------
// Errors

export interface ErrorContext {
  env: Env;
  actor?: Actor | null;
  resourcePath: string;
}

/** An AppError as a response, adding the RFC 6750 WWW-Authenticate challenge for auth failures. */
export function errorResponse(error: AppError, ctx: ErrorContext): Response {
  const metadata = `resource_metadata="${resourceMetadataUrl(ctx.env, ctx.resourcePath)}"`;
  const challenge =
    error.code === "invalid_token"
      ? `Bearer error="invalid_token", ${metadata}`
      : error.code === "unauthenticated"
        ? `Bearer ${metadata}`
        : error.code === "insufficient_scope" && ctx.actor?.method === "oauth"
          ? `Bearer error="insufficient_scope", scope="${(error.details?.requiredPermissions ?? []).join(" ")}", ${metadata}`
          : undefined;
  return error.toResponse(challenge ? { "WWW-Authenticate": challenge } : {});
}

// ---------------------------------------------------------------------------
// App construction

export interface HttpDeps<S> {
  verifyBearer: BearerVerifier;
  repos: (actor: Actor) => S;
  /** Told the topics a write changed (the change feed), once it succeeded. */
  changed?: (topics: readonly ChangeTopic[]) => void;
}

export interface HttpAdapterOptions<S> {
  registry: Registry<S>;
  deps: (env: RequestBindings) => HttpDeps<S>;
  // Extra adapter-owned routes (OAuth, MCP, the approval page). Each is mounted by its adapter.
  mounts?: readonly ((app: OpenAPIHono<AppEnv>) => void)[];
}

const toHonoPath = (path: string) => path.replaceAll(/\{([^}]+)\}/g, ":$1");

/** A schema for just these input fields (for one part of the request: path, query or body). */
function pickSchema<S>(op: Operation<S>, keys: readonly string[] | undefined) {
  if (!keys?.length) return undefined;
  return z.object(Object.fromEntries(keys.map((key) => [key, op.input.shape[key]])));
}

function securityFor<S>(op: Operation<S>): Record<string, string[]>[] {
  return (op.auth.http ?? []).map((mode): Record<string, string[]> =>
    mode === "session"
      ? { sessionCookie: [] }
      : mode === "owner_key"
        ? { ownerKey: [] }
        : mode === "app_pass"
          ? { appPass: [] }
          : { oauth2: [...op.auth.permissions] },
  );
}

const ROUTE_METHOD = { GET: "get", POST: "post", PATCH: "patch", PUT: "put", DELETE: "delete" } as const satisfies Record<
  HttpMethod,
  string
>;

const MAX_BODY_BYTES = 65000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Only the declared fields of one request part, so nothing undeclared reaches the executor. */
const only = (values: Record<string, string | undefined>, keys: readonly string[] | undefined) =>
  Object.fromEntries((keys ?? []).filter((key) => values[key] !== undefined).map((key) => [key, values[key]]));

export function buildHttpApp<S>(options: HttpAdapterOptions<S>) {
  const app = new OpenAPIHono<AppEnv>();

  for (const op of options.registry.operations) {
    const http = op.http;
    if (!http) continue;
    const bodySchema = pickSchema(op, http.body);
    const params = pickSchema(op, http.params);
    const query = pickSchema(op, http.query);
    const headerMap = Object.entries(http.headers ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string");
    const headers = headerMap.length
      ? z.object(Object.fromEntries(headerMap.map(([key, name]) => [name, op.input.shape[key]])))
      : undefined;

    // Authentication and CSRF run before any parsing or business logic.
    const authenticate: MiddlewareHandler<AppEnv> = async (c, next) => {
      const deps = options.deps(c.env);
      const ctx: ErrorContext = { env: c.env, resourcePath: REST_RESOURCE_PATH };
      const result = await resolveHttpCredentials(c.req.raw, c.env, restResource(c.env), deps.verifyBearer);
      if (result.kind === "error") return errorResponse(result.error, ctx);
      const actor = result.kind === "actor" ? result.actor : null;
      if (!actor) return errorResponse(new AppError("unauthenticated"), ctx);
      if (actor.method === "session" && c.req.method !== "GET" && c.req.header("origin") !== c.env.ORIGIN) {
        return errorResponse(AppError.forbidden("Requests must come from the approval page."), { ...ctx, actor });
      }
      c.set("actor", actor);
      if (c.req.raw.body) {
        const body = await readBounded(c.req.raw, http.maxBodyBytes ?? MAX_BODY_BYTES);
        if (!body) return errorResponse(new AppError("payload_too_large"), { ...ctx, actor });
        c.req.raw = new Request(c.req.raw, { body });
      }
      await next();
    };

    // Documented from the declaration; the executor validates the input.
    app.openAPIRegistry.registerPath(
      createRoute({
        operationId: op.id,
        method: ROUTE_METHOD[http.method],
        path: http.path,
        summary: op.description,
        security: securityFor(op),
        request: {
          ...(params ? { params } : {}),
          ...(query ? { query } : {}),
          ...(headers ? { headers } : {}),
          ...(bodySchema ? { body: { required: true, content: { "application/json": { schema: bodySchema } } } } : {}),
        },
        responses: {
          [http.successStatus ?? 200]: { description: "Success", content: { "application/json": { schema: op.output } } },
          ...errorResponses,
        },
      }),
    );

    app.on(http.method, toHonoPath(http.path), authenticate, async (c: Context<AppEnv>) => {
      const actor = c.get("actor");
      const ctx: ErrorContext = { env: c.env, actor, resourcePath: REST_RESOURCE_PATH };
      try {
        const input: Record<string, unknown> = { ...only(c.req.param(), http.params), ...only(c.req.query(), http.query) };
        if (bodySchema) {
          if (!/^application\/json\b/i.test(c.req.header("content-type") ?? "")) throw new AppError("unsupported_media_type");
          let body: unknown;
          try {
            body = await c.req.json();
          } catch {
            throw AppError.invalid("The request body is not valid JSON.");
          }
          if (!isRecord(body)) throw AppError.invalid("The request body must be a JSON object.");
          for (const key of http.body ?? []) if (body[key] !== undefined) input[key] = body[key];
        }
        for (const [key, name] of headerMap) {
          const value = c.req.header(name);
          if (value !== undefined) input[key] = value;
        }
        const deps = options.deps(c.env);
        const output = await executeOperation(options.registry, op, {
          actor,
          transport: "http",
          input,
          repos: deps.repos,
          changed: deps.changed,
        });
        return c.body(JSON.stringify(output), http.successStatus ?? 200, { "Content-Type": "application/json" });
      } catch (error) {
        return errorResponse(reportError(error, `http.${op.id}`), ctx);
      }
    });
  }

  app.openAPIRegistry.registerComponent("securitySchemes", "sessionCookie", {
    type: "apiKey",
    in: "cookie",
    name: "ae_session",
    description:
      "Approval-page session (HttpOnly). HTTPS deployments use the __Host- prefixed name. Writes also require the Worker's Origin.",
  });
  app.openAPIRegistry.registerComponent("securitySchemes", "ownerKey", {
    type: "apiKey",
    in: "header",
    name: "Authorization",
    description: "Authorization: Owner <owner key>. Accepted only by the /v1/owner endpoints.",
  });

  app.openAPIRegistry.registerComponent("securitySchemes", "appPass", {
    type: "http",
    scheme: "bearer",
    description: "The desktop app's pass (aep_…). Accepted only by the owner's Approve, Deny and run answers, and its own check.",
  });

  // Liveness, version and the commit it was deployed from, for setup and the kit. Public and free of any data.
  app.get("/v1/health", (c) => {
    const commit = c.env.DEPLOYED_COMMIT;
    return c.json({ ok: true, name: "agent-economy", version: VERSION, ...(commit && /^[0-9a-f]{40}$/.test(commit) ? { commit } : {}) });
  });

  // The generated description of every private route. Owner session only.
  app.get("/v1/openapi.json", async (c) => {
    const result = await resolveHttpCredentials(c.req.raw, c.env, restResource(c.env), options.deps(c.env).verifyBearer);
    if (result.kind !== "actor" || result.actor.method !== "session") {
      return errorResponse(new AppError("unauthenticated"), { env: c.env, resourcePath: REST_RESOURCE_PATH });
    }
    return c.json(openApiDocument(app, c.env));
  });

  for (const mount of options.mounts ?? []) mount(app);

  app.notFound(() => new AppError("not_found").toResponse());
  app.onError((error) => {
    return unhandledFailure(error, "http.unhandled").toResponse();
  });
  return app;
}

export function openApiDocument(app: OpenAPIHono<AppEnv>, env: Pick<Env, "ORIGIN">) {
  const document = app.getOpenAPI31Document({
    openapi: "3.1.0",
    info: {
      title: "agent-economy back office",
      version: VERSION,
      description:
        "The Mirror: shared memory, an approval inbox and a runs queue for your agents. Every operation requires the owner session, a scoped OAuth access token, a kit token or (owner endpoints only) the owner key.",
    },
    servers: [{ url: env.ORIGIN }],
  });
  document.components ??= {};
  document.components.securitySchemes = {
    ...document.components.securitySchemes,
    oauth2: {
      type: "oauth2",
      flows: {
        authorizationCode: {
          authorizationUrl: `${env.ORIGIN}/authorize`,
          tokenUrl: `${env.ORIGIN}/oauth/token`,
          scopes: Object.fromEntries(OAUTH_SCOPES.map((scope) => [scope, PERMISSION_LABELS[scope]])),
        },
      },
    },
  };
  return document;
}
