// Packages dist/ into an Apple-silicon (or Intel) "Life Alert.app" under
// out/, ad-hoc signed so macOS will run it. `--install` also copies it to
// ~/Applications. It is not notarized: the first open needs right-click > Open
// (see README). A locally built app carries no quarantine flag.
import { packager } from "@electron/packager";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const NAME = "Life Alert";
/** Earlier names of the app, removed from ~/Applications when this one is installed. */
const OLD_NAMES = ["Life Queue"];
const install = process.argv.includes("--install");

if (process.platform !== "darwin") {
  console.error("The desktop app is packaged for macOS only for now.");
  process.exit(1);
}
if (!existsSync(join(root, "dist", "main.js"))) {
  console.error("Run `npm run build` first.");
  process.exit(1);
}

const arch = process.arch === "arm64" ? "arm64" : "x64";
const [appDir] = await packager({
  dir: root,
  out: join(root, "out"),
  name: NAME,
  platform: "darwin",
  arch,
  overwrite: true,
  prune: false,
  asar: true,
  icon: join(root, "assets", "icon"),
  appBundleId: "dev.agent-economy.life-alert",
  appCategoryType: "public.app-category.productivity",
  // Only the built app goes in: no sources, tests, scripts or dependencies (esbuild bundled them).
  ignore: [/^\/(src|test|scripts|out|node_modules|assets\/src)(\/|$)/, /^\/(tsconfig\.json|README\.md|package-lock\.json)$/],
  extendInfo: { NSHumanReadableCopyright: "MIT licensed. Part of agent-economy." },
});
if (!appDir) throw new Error("Packaging produced nothing");
const app = join(appDir, `${NAME}.app`);
execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });
console.log(`Built ${app} (ad-hoc signed, ${arch})`);

if (install) {
  const dest = join(homedir(), "Applications");
  mkdirSync(dest, { recursive: true });
  const target = join(dest, `${NAME}.app`);
  rmSync(target, { recursive: true, force: true });
  cpSync(app, target, { recursive: true, verbatimSymlinks: true });
  console.log(`Installed ${target}`);
  for (const old of OLD_NAMES) {
    const was = join(dest, `${old}.app`);
    if (!existsSync(was)) continue;
    rmSync(was, { recursive: true, force: true });
    console.log(`Removed ${was} (renamed to ${NAME}; its settings move over on first open)`);
  }
}
