// Feature detection for WebMCP: the browser's model context, where the W3C
// draft puts it (`document.modelContext`), or where early builds did
// (`navigator.modelContext`). Read as outside data: only something with a
// `registerTool` function counts. Without one, the tools' bundle is never
// loaded.
import type { ModelContext } from "./webmcp.ts";

export function findModelContext(hosts: readonly object[] = [document, navigator]): ModelContext | null {
  for (const host of hosts) {
    const context: unknown = Reflect.get(host, "modelContext");
    if (typeof context !== "object" || context === null || !("registerTool" in context)) continue;
    const register = context.registerTool;
    if (typeof register !== "function") continue;
    return { registerTool: (tool, options): unknown => Reflect.apply(register, context, [tool, options]) };
  }
  return null;
}
