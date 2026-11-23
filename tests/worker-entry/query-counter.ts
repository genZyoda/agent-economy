// A test-only entry point: the real Worker, with its D1 binding wrapped to
// count the statements each request prepares (every query Drizzle runs,
// batched ones included, is prepared once). The count comes back in a
// response header, so tests can hold a request to D1's per-request query
// limit (50 on the free plan). Bundled by tests/support/worker-harness.ts.
import worker from "../../worker/src/index.ts";
import type { Bindings } from "../../worker/src/env.ts";

// The header tests/support/worker-harness.ts reads (QUERY_COUNT_HEADER there).
const QUERY_COUNT_HEADER = "x-test-d1-queries";

/** `target`, calling `onPrepare` whenever a statement is prepared. */
function counting<T extends object>(target: T, onPrepare: () => void): T {
  return new Proxy(target, {
    get(object, property) {
      const value: unknown = Reflect.get(object, property);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (property === "prepare") onPrepare();
        return Reflect.apply(value, object, args);
      };
    },
  });
}

export default {
  async fetch(request: Request, bindings: Bindings, ctx: ExecutionContext) {
    let queries = 0;
    const response = await worker.fetch(request, { ...bindings, DB: counting(bindings.DB, () => queries++) }, ctx);
    const headers = new Headers(response.headers);
    headers.set(QUERY_COUNT_HEADER, String(queries));
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
} satisfies ExportedHandler<Bindings>;
