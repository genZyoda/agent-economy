import type { ResolveHook } from "node:module";
export const resolve: ResolveHook = async (specifier, context, next) => {
  if (specifier === "cloudflare:workers") return { url: new URL("./cloudflare-workers-stub.ts", import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
};
