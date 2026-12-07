// Rebuilds assets/*.png and assets/icon.icns from the SVGs in assets/src
// with the macOS tools sips and iconutil. Run it after changing an SVG; the
// generated files are committed so a build needs no image tools.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const assets = join(dirname(fileURLToPath(import.meta.url)), "..", "assets");
const png = (svg: string, size: number, out: string) =>
  execFileSync("sips", ["-s", "format", "png", "-z", String(size), String(size), join(assets, "src", svg), "--out", out], {
    stdio: "ignore",
  });

png("tray.svg", 22, join(assets, "trayTemplate.png"));
png("tray.svg", 44, join(assets, "trayTemplate@2x.png"));

const set = join(assets, "icon.iconset");
rmSync(set, { recursive: true, force: true });
mkdirSync(set);
for (const size of [16, 32, 128, 256, 512]) {
  png("icon.svg", size, join(set, `icon_${size}x${size}.png`));
  png("icon.svg", size * 2, join(set, `icon_${size}x${size}@2x.png`));
}
execFileSync("iconutil", ["-c", "icns", set, "-o", join(assets, "icon.icns")]);
rmSync(set, { recursive: true, force: true });
console.log("Icons rebuilt in desktop/assets");
