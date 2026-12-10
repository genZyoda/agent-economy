// Builds the front page (web/) into dist/web: one hashed script and one
// hashed stylesheet under /assets/, and the shell index.html the Worker
// serves at `/` with its Content-Security-Policy. Wrangler runs this before
// every `wrangler dev`, deploy and dry run (worker/wrangler.jsonc, "build"),
// so `npm run setup` and `npm run deploy` need no extra step.
//
// The stylesheet is the one the server-rendered pages inline
// (worker/src/views/style.ts) and the owner page's own (owner-style.ts), served here as a file so the page's CSP can
// refuse inline styles.
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { OWNER_STYLE } from "../worker/src/views/owner-style.ts";
import { STYLE } from "../worker/src/views/style.ts";

const STYLESHEET = "virtual:page.css";
const RESOLVED = "\0virtual:page.css";

/** `import "virtual:page.css"` gives the page the shared stylesheet as a CSS module. */
const sharedStylesheet = (): Plugin => ({
  name: "shared-stylesheet",
  resolveId: (id) => (id === STYLESHEET ? RESOLVED : undefined),
  load: (id) => (id === RESOLVED ? `${STYLE}${OWNER_STYLE}` : undefined),
});

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "/",
  plugins: [sharedStylesheet()],
  oxc: { jsx: { runtime: "automatic" } },
  build: {
    outDir: fileURLToPath(new URL("../dist/web", import.meta.url)),
    emptyOutDir: true,
    assetsDir: "assets",
    // No inlined data: URLs and no module preload polyfill: the CSP allows this origin's files and nothing else.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    sourcemap: false,
    target: "es2022",
    reportCompressedSize: false,
    rolldownOptions: {
      // The Worker reads a brief's Markdown with marked; the page only draws the blocks it sends. marked's modules
      // have no side effects, so what the page doesn't call is left out of its bundle.
      treeshake: { moduleSideEffects: (id) => !id.includes("/node_modules/marked/") },
      // React libraries mark their modules "use client" for server-component bundlers; a browser bundle has no use for it.
      onLog: (level, log, handler) => (log.code === "MODULE_LEVEL_DIRECTIVE" ? undefined : handler(level, log)),
    },
  },
});
