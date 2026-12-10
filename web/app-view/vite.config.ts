// Builds the owner view (MCP Apps) into one self-contained file,
// dist/web/mcp/owner-view.html: the script bundled from main.ts and the
// stylesheets inlined into a single page, because a chat client loads a view
// as one HTML string into its sandboxed frame, with no way to fetch files.
// It is the only page this project builds with an inline script, and it runs
// only in that frame (its metadata, models/app-views.ts, declares no outside
// origin). The Worker reads it from the front page's built files when a
// client asks for the view resource; it never serves it at a URL.
// `npm run build:web` runs this after the front page's build.
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { APP_VIEW_STYLE } from "../../worker/src/views/app-view-style.ts";
import { OWNER_STYLE } from "../../worker/src/views/owner-style.ts";
import { STYLE } from "../../worker/src/views/style.ts";

const FILE = "owner-view.html";

/** Text set inside a <script> or <style> element can't end it early. */
const contained = (code: string, tag: "script" | "style") => code.replace(new RegExp(`</${tag}`, "gi"), `<\\/${tag}`);

const page = (script: string) =>
  [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="dark light">',
    "<title>The Mirror</title>",
    `<style>${contained(`${STYLE}${OWNER_STYLE}${APP_VIEW_STYLE}`, "style")}</style>`,
    "</head>",
    "<body>",
    '<main id="view" class="av-main"></main>',
    `<script>${contained(script, "script")}</script>`,
    "</body>",
    "</html>",
  ].join("\n");

/** Folds the bundle into the page and writes only the page. */
const singleFile = (): Plugin => ({
  name: "owner-view-single-file",
  generateBundle(_options, bundle) {
    const chunks = Object.values(bundle).flatMap((file) => (file.type === "chunk" ? [file] : []));
    const entry = chunks.find((chunk) => chunk.isEntry);
    if (!entry || chunks.length !== 1) throw new Error("The owner view must bundle into one script.");
    for (const name of Object.keys(bundle)) delete bundle[name];
    this.emitFile({ type: "asset", fileName: FILE, source: page(entry.code) });
  },
});

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [singleFile()],
  build: {
    outDir: fileURLToPath(new URL("../../dist/web/mcp", import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    target: "es2022",
    reportCompressedSize: false,
    copyPublicDir: false,
    modulePreload: { polyfill: false },
    lib: {
      entry: fileURLToPath(new URL("main.ts", import.meta.url)),
      formats: ["iife"],
      name: "OwnerView",
      fileName: () => "owner-view.js",
    },
    rolldownOptions: {
      // The Worker reads Markdown with marked; the view only draws the blocks it sends, so marked's unused modules are left out.
      treeshake: { moduleSideEffects: (id) => !id.includes("/node_modules/marked/") },
    },
  },
});
