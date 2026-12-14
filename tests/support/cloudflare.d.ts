// Node tooling reaches Worker modules (schemas, services) that mention
// Cloudflare binding types. Node builds don't load Cloudflare's global types
// (they clash with the DOM's), so these aliases borrow just those names.
type D1Database = import("@cloudflare/workers-types").D1Database;
type D1Result<T = unknown> = import("@cloudflare/workers-types").D1Result<T>;
type KVNamespace = import("@cloudflare/workers-types").KVNamespace;
type RateLimit = import("@cloudflare/workers-types").RateLimit;
type ExecutionContext = import("@cloudflare/workers-types").ExecutionContext;
type Fetcher = import("@cloudflare/workers-types").Fetcher;
type DurableObjectNamespace = import("@cloudflare/workers-types").DurableObjectNamespace;
