// Packages dist/ into an Apple-silicon (or Intel) "Life Alert.app" under
// out/, ad-hoc signed so macOS will run it. `--install` also quits a running
// copy, replaces ~/Applications/Life Alert.app and opens the new one, so the
// app you see is always the build you just made (`--no-open` leaves it
// closed). Your data in ~/Library/Application Support/Life Alert is kept. It is not notarized: the first open needs right-click > Open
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
const reopen = !process.argv.includes("--no-open");
const BUNDLE_ID = "dev.agent-economy.life-alert";

/** Whether a copy of the app is running, by its bundle id. */
const running = () => {
  try {
    return execFileSync("osascript", ["-e", `application id "${BUNDLE_ID}" is running`], { encoding: "utf8" }).trim() === "true";
  } catch {
    return false;
  }
};

/** Quits a running copy the way the menu's Quit does, so it saves what it holds, and waits up to 15 s for it to go. */
async function quitRunning() {
  if (!running()) return false;
  execFileSync("osascript", ["-e", `tell application id "${BUNDLE_ID}" to quit`]);
  for (let i = 0; i < 30 && running(); i++) await new Promise((r) => setTimeout(r, 500));
  if (running()) throw new Error(`${NAME} is still running; quit it from its menu, then run this again.`);
  return true;
}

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
  appBundleId: BUNDLE_ID,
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
  // Replacing the app under a running copy leaves the old build on screen until it is quit, so quit it first.
  const wasRunning = await quitRunning();
  rmSync(target, { recursive: true, force: true });
  cpSync(app, target, { recursive: true, verbatimSymlinks: true });
  console.log(`Installed ${target}`);
  for (const old of OLD_NAMES) {
    const was = join(dest, `${old}.app`);
    if (!existsSync(was)) continue;
    rmSync(was, { recursive: true, force: true });
    console.log(`Removed ${was} (renamed to ${NAME}; its settings move over on first open)`);
  }
  if (reopen) {
    execFileSync("open", [target]);
    console.log(`Opened ${target}${wasRunning ? " (the copy that was running was quit first)" : ""}`);
  } else if (wasRunning) console.log(`Quit the running copy; open ${target} when you're ready.`);
}
