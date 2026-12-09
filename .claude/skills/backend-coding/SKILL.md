---
name: backend-coding
description: Rules for the Cloudflare Worker back office in worker/. Use when adding or changing a route, operation, service, gateway, repository, model or view, when touching the owner key, sessions, OAuth or MCP, and when deciding which folder new server code belongs in.
---

# Backend coding

How the Worker (`worker/src`), the self-hosted back office, is organised and why. The layout is a
layered, ports-and-adapters design described with MVC's vocabulary:
controllers on the way in, gateways and repositories on the way out,
services between them, models at the centre. Sources are listed at the end;
repo-specific rules are marked.

## The layers, and the one rule between them

```
request ──▶ controllers ──▶ services ──▶ repositories ──▶ D1 (Drizzle)
                              │  ▲          gateways    ──▶ other systems
                              ▼  │
                             models  ◀── views (HTML from models; no I/O)
```

**Dependencies point inward.** A model imports nothing from the other layers.
A service imports models, repository and gateway interfaces, never Hono,
Drizzle, `fetch` or `cloudflare:workers`. A controller imports services and
the framework. Repositories and gateways import models and their own
technology. `tests/boundaries.test.ts` fails the build when this is broken.

| Layer        | Folder                                                                               | Answers                                                | Contains                                                                                                                                                                                                                                                          | Never contains                                                        |
| ------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Controllers  | `worker/src/controllers/`                                                            | How does a request get in and a response get out?      | Hono routes, MCP tools, the OAuth protocol endpoints, the pages' forms and the front page's shell and assets, status codes, headers, cookies. Thin: authenticate, parse, call services through the executor, render or serialise.                                 | Business rules, SQL, calls to other systems.                          |
| Services     | `worker/src/services/`                                                               | What can the application do?                           | One file per capability area. Each operation: schemas, policy, exposure, and a handler that orchestrates models, repositories and gateways.                                                                                                                       | Framework types, Drizzle, `fetch`, `env.DB`, Durable Object plumbing. |
| Models       | `worker/src/models/`                                                                 | What are the rules, whatever the transport or storage? | Record types, invariants, pure functions (context rendering, health metrics, how the approval page reads a proposal, token shapes).                                                                                                                               | Imports from any other layer; I/O of any kind.                        |
| Views        | `worker/src/views/`                                                                  | What does a page look like?                            | Functions from model data to escaped HTML strings: the login form, a department's page, `/history`, the shared shell and stylesheet. No scripts. (The front page is the React app in `web/`, fed by `models/front-page.ts`.)                                      | Imports from any layer but models; I/O; unescaped interpolation.      |
| Repositories | `worker/src/repositories/`                                                           | How is our own data stored and queried?                | Owner-scoped Drizzle queries behind a collection-like interface (`get`, `list`, `insert`, `replace`). `worker/src/repos.ts` builds the bundle a service receives.                                                                                                 | Business decisions; anything that isn't D1.                           |
| Gateways     | `worker/src/gateways/`                                                               | How do we talk to someone else's system?               | One file per external system. Today `cloudflare.ts` (the owner's own usage analytics, optional) and `telemetry.ts` (the anonymous daily usage report); the back office never calls a model. Translates our call into their API, their failure into an `AppError`. | Business decisions; knowledge of who is calling.                      |
| Framework    | `ops/`, `http/`, `auth/`, `oauth/`, `db/`, `env.ts`, `errors.ts`, `observability.ts` | Plumbing the layers share.                             | The operation registry and guarded executor, security headers and rate limits, the owner key and sessions, the OAuth server and token checks, the Drizzle schema and client, error codes, logging.                                                                | Capability-specific code.                                             |

**Service vs gateway vs repository, in one line each.** A service decides
what happens. A repository stores and finds our own records. A gateway
reaches another organisation's system. If a file contains `fetch(` to an
outside host it is a gateway; if it contains a Drizzle query it is a
repository; if it contains neither and decides something, it is a service or
a model (model if pure).

## Rules

| Rule                                      | Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every route is a declaration (repo)       | Private JSON capabilities are `op.define({...})` in `services/`: schemas, policy, HTTP and/or MCP exposure, from which routes, OpenAPI and MCP tools are generated. Adapter-owned routes (OAuth protocol, MCP transport, the approval page and login, `/v1/health`) are mounted by their controller and listed in `tests/boundaries.test.ts`. `app.get` and friends never appear outside `controllers/`.                                                                                                                                                                       |
| Controllers are thin                      | A controller authenticates, checks origin where required, parses the request into typed input, runs operations through `executeOperation` (never a repository directly), and turns the result or `AppError` into a response or a view. If it branches on business state, that branch belongs in the service or a model.                                                                                                                                                                                                                                                        |
| Validate at the boundary, trust inside    | Zod parses every request body, query and external response once, at the controller or gateway. Inside services and models the types are real; no re-validation, no `unknown`.                                                                                                                                                                                                                                                                                                                                                                                                  |
| Authorise every object, every time        | The owner comes from the verified actor, never from input (OWASP API1). Repositories take `ownerId` in their constructor and filter every query by it. Property-level rules (what a caller may change) live in models.                                                                                                                                                                                                                                                                                                                                                         |
| Policy is declared, not sprinkled         | Permissions and accepted credentials are on the declaration (`ownerOnly({...})`); the executor enforces them before the handler runs (OWASP API5). A handler never checks `actor.permissions` itself. Credentials are `session` (the approval page), `oauth` (connector tokens and kit tokens) and `owner_key` (only with `owner:manage`, only on `/v1/owner/*`). Deciding is `session` only, except `decide_inbox` and `answer_run` (`oauth` over MCP, only where the owner turned on `AGENT_DECISIONS`) and Life Journey's pass (`app_pass`, only on `APP_PASS_OPERATIONS`). |
| Errors are `AppError`s                    | One code table in `errors.ts`; each code owns its status and default message. Gateways map foreign failures to codes (`unavailable`, `rate_limited`, `forbidden`); controllers never invent status codes.                                                                                                                                                                                                                                                                                                                                                                      |
| Gateways own the outside world            | Base URLs, auth headers, retries, response shapes and limits for an external system live in its gateway. A gateway takes `fetch` as an injectable parameter so tests can answer for the remote side. Adding one needs a reason: the back office stores, serves and counts; it does not think.                                                                                                                                                                                                                                                                                  |
| Never trust what comes back (OWASP API10) | A gateway parses the external response with Zod, caps its size, and treats it as data. It never forwards foreign error text to the browser unmodified.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Outbound URLs are policy (OWASP API7)     | The outbound fetches are the OAuth library resolving a connector's client metadata URL (only after the owner signed in or for an already-approved client) and the Cloudflare gateway's fixed analytics endpoint (only when the owner stored its token). The Worker runs with `global_fetch_strictly_public`. Any new user-supplied address needs a URL policy model, checked on every redirect.                                                                                                                                                                                |
| Bound every resource (OWASP API4)         | Every list has a `limit`; every body has a size cap; every external call has a timeout; every table the Mirror writes has a maximum (`MIRROR_LIMITS`); rate limits sit in front of credential checks (owner key, login, OAuth) and the private API.                                                                                                                                                                                                                                                                                                                            |
| Idempotent writes                         | Mutations accept an idempotency key where a client may retry; version checks (`expectedVersion`) make lost updates impossible. Concurrency conflicts are `conflict`, with the current version in `details`.                                                                                                                                                                                                                                                                                                                                                                    |
| Repositories speak Drizzle only           | No hand-written SQL queries, seeds, backfills, fixtures, or migrations. Use typed Drizzle builders; schema migrations must exactly match Drizzle's generated output. See the database workflow below.                                                                                                                                                                                                                                                                                                                                                                          |
| Models are pure and tested                | Context rendering, metrics, keyword search, proposal reading, cadence and time labels: pure functions with unit tests in `tests/`. Services call them; they never reimplement them inline.                                                                                                                                                                                                                                                                                                                                                                                     |
| Long work happens in the engines          | The back office has no crons or queues. Work that takes thought (the gardener, routines) runs in the user's engines on their own schedule and reports back through operations.                                                                                                                                                                                                                                                                                                                                                                                                 |
| Secrets stay in bindings                  | `OWNER_KEY_HASH` comes from `env` (set by `wrangler secret put` during setup), never from code, config files or logs. Credentials are stored only as hashes and compared in constant time. A missing secret is an `unavailable` error that says to run setup.                                                                                                                                                                                                                                                                                                                  |
| Tests run the real Worker (repo)          | API tests start the Worker in Miniflare with isolated D1 and KV and a synthetic owner key, and answer outbound `fetch` from the test. No mocks of our own layers; the external side is the only thing faked.                                                                                                                                                                                                                                                                                                                                                                   |
| Log for the next reader                   | `reportError` logs the error's name and where it happened to the user's own Workers Logs, never request bodies, memory text or credentials; `observability.ts` owns what is recorded. No `console.log` in request paths.                                                                                                                                                                                                                                                                                                                                                       |
| Escape every interpolation (repo)         | Views build HTML from strings that agents, connectors and OAuth client registrations chose. Every value goes through `escapeHtml`; server pages send a CSP without `script-src` and `frame-ancestors 'none'`. The React front page renders the same strings as React text only (never `dangerouslySetInnerHTML`), under `script-src 'self'` plus Trusted Types.                                                                                                                                                                                                                |

## Database workflow: no hand-written SQL

1. **Queries and data changes:** use typed Drizzle builders in repositories.
   Services orchestrate content setup and backfills; make them idempotent.
   Test fixtures also use Drizzle. Never use D1 `prepare`, raw database
   `exec`, `sql.raw`, or SQL templates to bypass the query builder.
2. **Schema changes:** edit `worker/src/db/schema.ts`, then run
   `npm run db:generate -- --name descriptive_name`. Commit the generated
   SQL, snapshot, and journal together. Never use `--custom`, hand-create a
   migration, or edit/append statements to generated SQL. A content update
   is a typed data operation, not a schema migration.
3. **Narrow existing allowances:** `db/operators.ts` holds parameterized
   expression helpers, and schema CHECK constraints use Drizzle's `sql`
   tag. Neither permits hand-written queries. The existing test migration
   runner may execute checked-in migration files, not authored query text.
4. **Verification:** run `npm run db:check` and `npm test`. The checker
   regenerates every migration, from `0000` on, from its two snapshots and
   requires an exact match. Released migrations are listed with their
   hashes in `scripts/check-migrations.ts` and frozen: users have applied
   them to their own databases. Never edit or remove an entry or weaken the
   guard to accommodate a new migration. Generated table rebuilds may
   contain data-copy statements; they still must exactly match Drizzle.

These rules cover application code, scripts, tests, seeds, and migrations.
Cursor Bugbot applies the same policy in `.cursor/BUGBOT.md`.

## Where does this new thing go?

1. A new way to call us (a webhook, a new transport, a new page route): `controllers/`.
2. A new thing the owner or an assistant can do: `services/` with `op.define`.
3. A rule about data that holds regardless of transport: `models/`.
4. A new page or part of one: `views/`, from model data, escaped; on the front page, a view-model field in `models/front-page.ts` and a component in `web/src/`.
5. A new table or query: `repositories/`, through the Drizzle schema.
6. A new third-party API: `gateways/`, one file, injectable `fetch` (and a reason).
7. Something several of the above share (auth, errors, env): the framework files.

## Review checklist

1. A route or MCP tool registered outside `controllers/`.
2. `fetch(` outside `gateways/` (or `auth/`, `oauth/` framework files).
3. A service importing Hono, Drizzle, `db/`, `cloudflare:workers` or reading `env.DB`.
4. A model importing from any other layer.
5. A query without an owner filter, or an owner id taken from input.
6. A handler checking permissions by hand instead of declaring them.
7. External JSON used without a Zod parse, or foreign error text forwarded as is.
8. A list without `limit`, a body without a size cap, a call without a timeout, a job without a maximum.
9. A new status code or error shape invented in a controller.
10. A secret, credential or Cloudflare resource id in code, config or a log line.
11. A path that lets anything but the approval-page session decide inbox items or answer runs (except the owner-enabled `decide_inbox` and `answer_run` MCP tools, on the owner's explicit instruction, and Life Journey's pass, on `APP_PASS_OPERATIONS` only), an `app_pass` operation outside that list or one that mints, connects or changes settings, undo a memory change or change the memory mode, or lets the owner key open more than `/v1/owner/*`.
12. An unescaped value in a view, a server page that loads or allows scripts, or on the front page: raw HTML from data, an inline script or style, a script from anywhere but `/assets/`, or a CSP looser than `APP_CSP`.
13. Hand-written SQL, a custom/data-only migration, manually edited generated
    SQL, an edited released migration, or a new SQL exception. Reject these;
    use the database workflow above and verify `npm run db:check`.

Sources: Fowler, _Patterns of Enterprise Application Architecture_
(Service Layer, Repository, Gateway); Cockburn, Hexagonal Architecture
(ports and adapters, dependencies point inward); OWASP API Security Top 10
(2023); Hono docs, Best Practices; Cloudflare Workers best practices.
