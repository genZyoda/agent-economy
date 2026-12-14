// Operation factory, registry and guarded executor.
//
// Every private capability is declared once with `op.define(...)`. The
// declaration names its schemas, its access policy and how it is exposed over
// HTTP and/or MCP. Adapters read declarations from a registry; the business
// handler itself is kept inside the kit that defined it, so the only way to
// run it is `executeOperation`, which authenticates, authorizes and validates
// first.
import { z } from "zod";
import { AUTH_MODES, isPermission, isSessionOnly, opensWithAppPass, type AuthMode, type Permission } from "./permissions.ts";

export { AppError, type ErrorCode, type ErrorDetails } from "../errors.ts";
import { AppError } from "../errors.ts";
import { reportError } from "../observability.ts";
import { CHANGE_TOPICS, type ChangeTopic } from "../models/changes.ts";

// ---------------------------------------------------------------------------
// Callers

// A verified caller. Built only by authenticators from server-side state;
// never from caller-supplied owner IDs.
export interface Actor {
  readonly ownerId: string;
  readonly method: AuthMode;
  readonly permissions: ReadonlySet<Permission>;
  readonly clientId?: string;
  readonly consentId?: string;
}

export type Transport = "http" | "mcp";

// ---------------------------------------------------------------------------
// Declarations

export interface OwnerPolicy {
  readonly kind: "owner";
  readonly permissions: readonly [Permission, ...Permission[]];
  readonly http?: readonly AuthMode[];
  readonly mcp?: readonly "oauth"[];
}

export function ownerOnly(policy: Omit<OwnerPolicy, "kind">): OwnerPolicy {
  return { kind: "owner", ...policy };
}

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface HttpExposure<K extends string = string> {
  readonly method: HttpMethod;
  // OpenAPI-style template, for example /v1/mirror/memories/{id}
  readonly path: string;
  readonly params?: readonly K[];
  readonly query?: readonly K[];
  // Top-level JSON body fields.
  readonly body?: readonly K[];
  // Input fields read from request headers, e.g. { idempotencyKey: 'idempotency-key' }.
  readonly headers?: Partial<Record<K, string>>;
  readonly successStatus?: 200 | 201;
  /** Largest JSON body accepted, in bytes. Default 65 000; raise it only for operations that carry batches. */
  readonly maxBodyBytes?: number;
}

export interface McpExposure {
  readonly name: string;
  readonly title?: string;
  readonly readOnly: boolean;
  readonly destructive: boolean;
  readonly idempotent?: boolean;
  /** A tool the owner turns on for their deployment: listed and callable over MCP only when the adapter says it is on. */
  readonly optIn?: "agentDecisions";
  /**
   * The tool's result is one of the owner page's views: the adapter links it to the view resource (MCP Apps), so
   * clients that support the extension draw it in the conversation, and sends the output's `text` as its words.
   */
  readonly view?: "owner";
}

export type AnyObject = z.ZodObject<z.ZodRawShape>;

export interface HandlerContext<I, S> {
  readonly input: I;
  readonly actor: Actor;
  readonly repos: S;
}

export interface OperationSpec<I extends AnyObject, O extends z.ZodType, S> {
  readonly id: string;
  readonly description: string;
  readonly input: I;
  readonly output: O;
  readonly auth: OwnerPolicy;
  readonly http?: HttpExposure<Extract<keyof z.infer<I>, string>>;
  readonly mcp?: McpExposure;
  /**
   * What a write changes, as clients see it (models/changes.ts): after it succeeds, connected clients are told these
   * topics moved and reload only them. Every operation that needs more than read permission declares it; `[]` for a
   * write no client shows (a turn uploaded, a signal logged).
   */
  readonly changes?: readonly ChangeTopic[];
  readonly execute: (ctx: HandlerContext<z.infer<I>, S>) => Promise<z.infer<O>>;
}

// What adapters see: everything except the handler. I and O keep the exact
// input and output schemas, so callers can type every result.
export interface Operation<S, I extends AnyObject = AnyObject, O extends z.ZodType = z.ZodType> {
  readonly id: string;
  readonly description: string;
  readonly input: I;
  readonly output: O;
  readonly auth: OwnerPolicy;
  readonly http?: HttpExposure;
  readonly mcp?: McpExposure;
  readonly changes?: readonly ChangeTopic[];
  readonly __services?: S;
}

// Validates raw input against the operation's schema, then runs its handler.
// Built inside define(), where the input and output types are known.
type Runner<S> = (raw: unknown, actor: Actor, repos: S) => Promise<unknown>;

// The key under which kits and registries keep their runners. Not exported,
// so adapters cannot reach a handler except through executeOperation.
const RUNNER: unique symbol = Symbol("runner");

export interface OperationKit<S> {
  define<I extends AnyObject, O extends z.ZodType>(spec: OperationSpec<I, O, S>): Operation<S, I, O>;
  readonly [RUNNER]: (op: Operation<S>) => Runner<S> | undefined;
}

// Bind the repos type once so operation modules get full inference.
export function operationKit<S>(): OperationKit<S> {
  const runners = new WeakMap<object, Runner<S>>();
  return {
    define<I extends AnyObject, O extends z.ZodType>(spec: OperationSpec<I, O, S>): Operation<S, I, O> {
      const { execute, ...declaration } = spec;
      const op: Operation<S, I, O> = Object.freeze({ ...declaration });
      runners.set(op, async (raw, actor, repos) => {
        const parsed = spec.input.safeParse(raw);
        if (!parsed.success) throw new AppError("invalid_input", undefined, { issues: issuesOf(parsed.error) });
        return execute({ input: parsed.data, actor, repos });
      });
      return op;
    },
    [RUNNER]: (op) => runners.get(op),
  };
}

// ---------------------------------------------------------------------------
// Registry

export interface Registry<S> {
  readonly operations: readonly Operation<S>[];
  get(id: string): Operation<S> | undefined;
  has(op: Operation<S>): boolean;
  readonly [RUNNER]: (op: Operation<S>) => Runner<S> | undefined;
}

const ID_PATTERN = /^[a-z]+(\.[a-zA-Z]+)+$/;
const TOOL_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const PATH_PATTERN = /^\/[a-zA-Z0-9/_{}.-]*$/;

export class RegistryError extends Error {}

function fail(id: string, message: string): never {
  throw new RegistryError(`Operation ${id || "(unnamed)"}: ${message}`);
}

function pathParams(path: string) {
  return [...path.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]);
}

function validateOperation<S>(kit: OperationKit<S>, op: Operation<S>) {
  const id = op.id;
  if (!kit[RUNNER](op)) fail(id, "must be created with this registry's operationKit().define().");
  if (typeof id !== "string" || !ID_PATTERN.test(id)) fail(id, "needs a dotted id such as mirror.recall.");
  if (!op.description?.trim()) fail(id, "needs a description.");
  if (!(op.input instanceof z.ZodObject)) fail(id, "input must be a Zod object schema.");
  if (!(op.output instanceof z.ZodType)) fail(id, "output must be a Zod schema.");

  // Declarations can be forged from plain JavaScript, so check what TypeScript would guarantee.
  const auth: OwnerPolicy | undefined = op.auth;
  if (!auth || auth.kind !== "owner") fail(id, "must declare an owner access policy.");
  if (!Array.isArray(auth.permissions) || auth.permissions.length === 0) fail(id, "must require at least one permission.");
  for (const permission of auth.permissions) if (!isPermission(permission)) fail(id, `unknown permission "${String(permission)}".`);
  if (new Set(auth.permissions).size !== auth.permissions.length) fail(id, "lists a permission twice.");
  for (const mode of auth.http ?? [])
    if (!AUTH_MODES.some((known) => known === mode)) fail(id, `unknown HTTP auth mode "${String(mode)}".`);
  for (const mode of auth.mcp ?? []) if (mode !== "oauth") fail(id, "MCP accepts only OAuth access tokens.");
  if (!op.http && !op.mcp) fail(id, "is not exposed on any transport.");
  if (!!op.http !== !!auth.http?.length) fail(id, "HTTP exposure and HTTP auth modes must be declared together.");
  if (!!op.mcp !== !!auth.mcp?.length) fail(id, "MCP exposure and MCP auth modes must be declared together.");

  const sessionOnly = auth.permissions.some(isSessionOnly);
  if (sessionOnly && (auth.http?.includes("oauth") || op.mcp)) fail(id, "owner-only permissions are never available to assistants.");
  // The owner key opens only the owner endpoints, and those open with nothing else.
  const ownerKey = auth.http?.includes("owner_key") ?? false;
  if (ownerKey && (auth.http?.length !== 1 || op.mcp)) fail(id, "owner-key operations accept the owner key alone.");
  if (ownerKey !== auth.permissions.includes("owner:manage")) fail(id, "owner:manage and the owner key go together.");
  // The desktop app's pass opens only the owner's decisions and its own check, never anything session-only.
  if (auth.http?.includes("app_pass")) {
    if (!opensWithAppPass(id)) fail(id, "only the operations in APP_PASS_OPERATIONS accept the desktop app's pass.");
    if (sessionOnly) fail(id, "the desktop app's pass never opens owner-only permissions.");
  }

  const writes = auth.permissions.some((p) => !p.endsWith(":read"));
  const deletes = auth.permissions.some((p) => p.endsWith(":delete"));

  // Clients reload on what writes say they changed, so every write says it, and a read changes nothing.
  const changes: readonly unknown[] | undefined = op.changes;
  if (writes && !Array.isArray(changes)) fail(id, "is a write, so it must declare the topics it changes (changes: [...]).");
  if (!writes && changes?.length) fail(id, "is read-only, so it changes no topics.");
  for (const topic of changes ?? [])
    if (!CHANGE_TOPICS.some((known) => known === topic)) fail(id, `unknown change topic "${String(topic)}".`);
  if (changes && new Set(changes).size !== changes.length) fail(id, "lists a change topic twice.");

  if (op.http) {
    const http = op.http;
    if (!["GET", "POST", "PATCH", "PUT", "DELETE"].includes(http.method)) fail(id, `unsupported HTTP method ${http.method}.`);
    const keys = Object.keys(op.input.shape);
    if (!PATH_PATTERN.test(http.path)) fail(id, `invalid HTTP path ${http.path}.`);
    const declared = [...(http.params ?? [])].sort().join(",");
    if (pathParams(http.path).sort().join(",") !== declared) fail(id, `path ${http.path} must use exactly the declared params.`);
    const body = [...(http.body ?? [])];
    if (body.length && (http.method === "GET" || http.method === "DELETE")) fail(id, `${http.method} cannot carry a body.`);
    const headerKeys = Object.keys(http.headers ?? {});
    for (const name of Object.values(http.headers ?? {}))
      if (!/^[a-z0-9-]+$/.test(String(name))) fail(id, `header names must be lowercase: ${name}.`);
    const mapped = [...(http.params ?? []), ...(http.query ?? []), ...body, ...headerKeys];
    if (new Set(mapped).size !== mapped.length) fail(id, "maps one input field to two HTTP locations.");
    for (const key of mapped) if (!keys.includes(key)) fail(id, `maps unknown input field "${key}".`);
    for (const key of keys) if (!mapped.includes(key)) fail(id, `input field "${key}" has no HTTP location.`);
    if (http.method === "GET" && writes) fail(id, "GET operations must be read-only.");
  }

  if (op.mcp) {
    if (!TOOL_PATTERN.test(op.mcp.name)) fail(id, `invalid MCP tool name "${op.mcp.name}".`);
    if (op.mcp.readOnly && writes) fail(id, "is marked read-only but requires write or delete permission.");
    if (!op.mcp.readOnly && !writes) fail(id, "requires only read permission but is not marked read-only.");
    if (op.mcp.destructive !== deletes) fail(id, "destructive hint must match whether delete permission is required.");
  }
}

export function createRegistry<S>(kit: OperationKit<S>, operations: readonly Operation<S>[]): Registry<S> {
  const ids = new Set<string>();
  const routes = new Set<string>();
  const tools = new Set<string>();
  for (const op of operations) {
    validateOperation(kit, op);
    if (ids.has(op.id)) fail(op.id, "duplicate operation id.");
    ids.add(op.id);
    if (op.http) {
      const key = `${op.http.method} ${op.http.path.replace(/\{[^}]+\}/g, "{}")}`;
      if (routes.has(key)) fail(op.id, `duplicate HTTP route ${key}.`);
      routes.add(key);
    }
    if (op.mcp) {
      if (tools.has(op.mcp.name)) fail(op.id, `duplicate MCP tool ${op.mcp.name}.`);
      tools.add(op.mcp.name);
    }
  }
  const list = Object.freeze([...operations]);
  const byId = new Map(list.map((op) => [op.id, op]));
  const has = (op: Operation<S>) => byId.get(op.id) === op;
  return Object.freeze({
    operations: list,
    get: (id: string) => byId.get(id),
    has,
    [RUNNER]: (op: Operation<S>) => (has(op) ? kit[RUNNER](op) : undefined),
  });
}

// ---------------------------------------------------------------------------
// Guarded execution

export function acceptedModes<S>(op: Operation<S>, transport: Transport): readonly AuthMode[] {
  return (transport === "http" ? op.auth.http : op.auth.mcp) ?? [];
}

export function missingPermissions<S>(op: Operation<S>, actor: Actor): Permission[] {
  return op.auth.permissions.filter((p) => !actor.permissions.has(p));
}

// Whether an actor could call this operation at all (used to filter MCP tools/list).
export function isPermitted<S>(op: Operation<S>, actor: Actor, transport: Transport): boolean {
  return acceptedModes(op, transport).includes(actor.method) && missingPermissions(op, actor).length === 0;
}

function issuesOf(error: z.ZodError) {
  return error.issues.slice(0, 20).map((issue) => ({ path: issue.path.join(".") || "(root)", message: issue.message }));
}

export interface ExecuteOptions<S> {
  readonly actor: Actor | null;
  readonly transport: Transport;
  readonly input: unknown;
  readonly repos: (actor: Actor) => S;
  /** Told the topics a write changed, once it succeeded and its output checked out. Never awaited; it must not throw. */
  readonly changed?: (topics: readonly ChangeTopic[]) => void;
}

/** Runs an operation: authenticate, authorize, validate input, run, validate output. */
export async function executeOperation<S, I extends AnyObject, O extends z.ZodType>(
  registry: Registry<S>,
  op: Operation<S, I, O>,
  options: ExecuteOptions<S>,
): Promise<z.output<O>> {
  const run = registry[RUNNER](op);
  if (!run) throw new AppError("internal", "Operation is not registered.");
  const { actor, transport } = options;
  // 1. Authentication
  if (!actor) throw new AppError("unauthenticated");
  // 2. Credential type accepted for this transport
  if (!acceptedModes(op, transport).includes(actor.method)) {
    throw new AppError("forbidden", "These credentials cannot be used for this operation.");
  }
  // 3. Permissions
  const missing = missingPermissions(op, actor);
  if (missing.length) {
    throw new AppError("insufficient_scope", undefined, {
      requiredPermissions: [...op.auth.permissions],
    });
  }
  // 4. Input validation and 5. business logic, with owner-scoped repos only
  let result: unknown;
  try {
    result = await run(options.input, actor, options.repos(actor));
  } catch (error) {
    // Logged by name only; D1's daily-limit refusal becomes its 503, anything else `internal`.
    throw reportError(error, `operation ${op.id}`);
  }
  // 6. Output validation
  const output = op.output.safeParse(result);
  if (!output.success) {
    console.error(
      `operation ${op.id} produced invalid output`,
      issuesOf(output.error).map((i) => i.path),
    );
    throw new AppError("internal");
  }
  if (op.changes?.length) options.changed?.(op.changes);
  return output.data;
}
