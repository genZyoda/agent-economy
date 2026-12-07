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

const common = { bundle: true, sourcemap: false, logLevel: "warning", legalComments: "none", target: "es2023" } as const;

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

for (const f of ["index.html", "quickadd.html", "arrival.html", "companion.html", "styles.css", "arrival.css", "companion.css"])
  cpSync(join(root, "src/renderer", f), join(dist, "renderer", f));
cpSync(join(root, "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"), join(dist, "renderer/fonts/inter.woff2"));
const NEWSREADER = join(root, "node_modules/@fontsource-variable/newsreader/files");
cpSync(join(NEWSREADER, "newsreader-latin-wght-normal.woff2"), join(dist, "renderer/fonts/newsreader.woff2"));
cpSync(join(NEWSREADER, "newsreader-latin-wght-italic.woff2"), join(dist, "renderer/fonts/newsreader-italic.woff2"));
cpSync(join(root, "assets"), join(dist, "assets"), { recursive: true });
console.log("Built desktop/dist");
