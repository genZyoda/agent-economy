// Bundles the app into dist/: the main process and preload as CommonJS for
// Electron, the renderer as one browser script, plus its HTML, CSS, fonts
// and icons. No network, no code generation beyond esbuild.
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, "renderer", "fonts"), { recursive: true });

// The Markdown reader is the Worker's (worker/src/models/markdown.ts), shared
// with the back office's pages. Its `marked` and `zod` are resolved here to
// this app's own copies (the ones its lockfile pins and its audit covers), so
// the bundle carries each library once. `marked` is named by its module file:
// a folder alias would take its "browser" build, a UMD file with no exports.
const own = (name: string) => join(root, "node_modules", name);
const common = {
  bundle: true,
  sourcemap: false,
  logLevel: "warning",
  legalComments: "none",
  target: "es2023",
  alias: { marked: join(own("marked"), "lib/marked.esm.js"), zod: own("zod") },
} as const;

await Promise.all([
  build({
    ...common,
    entryPoints: [join(root, "src/main/main.ts")],
    outfile: join(dist, "main.js"),
    platform: "node",
    format: "cjs",
    external: ["electron"],
  }),
  build({
    ...common,
    entryPoints: [join(root, "src/preload/preload.ts")],
    outfile: join(dist, "preload.js"),
    platform: "node",
    format: "cjs",
    external: ["electron"],
  }),
  build({
    ...common,
    entryPoints: [join(root, "src/renderer/app.ts")],
    outfile: join(dist, "renderer/app.js"),
    platform: "browser",
    format: "iife",
  }),
  build({
    ...common,
    entryPoints: [join(root, "src/renderer/arrival.ts")],
    outfile: join(dist, "renderer/arrival.js"),
    platform: "browser",
    format: "iife",
  }),
  build({
    ...common,
    entryPoints: [join(root, "src/renderer/companion.ts")],
    outfile: join(dist, "renderer/companion.js"),
    platform: "browser",
    format: "iife",
  }),
  build({
    ...common,
    entryPoints: [join(root, "src/renderer/quickadd.ts")],
    outfile: join(dist, "renderer/quickadd.js"),
    platform: "browser",
    format: "iife",
  }),
]);

for (const f of [
  "index.html",
  "quickadd.html",
  "arrival.html",
  "companion.html",
  "styles.css",
  "arrival.css",
  "companion.css",
  "tour-operator.png",
])
  cpSync(join(root, "src/renderer", f), join(dist, "renderer", f));
cpSync(join(root, "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"), join(dist, "renderer/fonts/inter.woff2"));
const NEWSREADER = join(root, "node_modules/@fontsource-variable/newsreader/files");
cpSync(join(NEWSREADER, "newsreader-latin-wght-normal.woff2"), join(dist, "renderer/fonts/newsreader.woff2"));
cpSync(join(NEWSREADER, "newsreader-latin-wght-italic.woff2"), join(dist, "renderer/fonts/newsreader-italic.woff2"));
cpSync(join(root, "assets"), join(dist, "assets"), { recursive: true });
// The standup's stylesheet and its department portraits (small WebP files, see src/shared/characters.ts).
cpSync(join(root, "src/renderer/standup.css"), join(dist, "renderer/standup.css"));
cpSync(join(root, "src/renderer/characters"), join(dist, "renderer/characters"), { recursive: true });
// Lightweight Charts is Apache-2.0: its licence travels with the app that bundles it.
mkdirSync(join(dist, "licenses"), { recursive: true });
cpSync(join(root, "node_modules/lightweight-charts/LICENSE"), join(dist, "licenses/lightweight-charts.txt"));
console.log("Built desktop/dist");
