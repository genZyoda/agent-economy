import { readFile } from "node:fs/promises";
import type { LoadHook, ResolveHook } from "node:module";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

export const resolve: ResolveHook = async (specifier, context, next) => {
  if (specifier === "cloudflare:workers") return { url: new URL("./cloudflare-workers-stub.ts", import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
};

// Node strips TypeScript types but doesn't compile JSX, so the front page's components (web/src/*.tsx) and their
// tests are compiled here, the way Vite compiles them for the browser.
export const load: LoadHook = async (url, context, next) => {
  if (!url.startsWith("file:") || !url.endsWith(".tsx")) return next(url, context);
  const source = await readFile(fileURLToPath(url), "utf8");
  const { code } = await transform(source, { loader: "tsx", jsx: "automatic", format: "esm", sourcefile: fileURLToPath(url) });
  return { format: "module", source: code, shortCircuit: true };
};
