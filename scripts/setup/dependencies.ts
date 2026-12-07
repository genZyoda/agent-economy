// Whether this clone's npm dependencies need installing. A release can add
// dependencies (the front page's build tools, for example), and a clone that
// deployed before already has wrangler, so checking for wrangler alone would
// skip the install and the deploy's build would fail. Every package that
// package.json names has to be in node_modules. Setup runs before anything is
// installed, so this reads package.json with no npm dependencies of its own.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The keys of one dependency map in package.json, or none when it is missing or malformed. */
function namesIn(manifest: unknown, field: string): string[] {
  if (typeof manifest !== "object" || manifest === null || !(field in manifest)) return [];
  const map: unknown = Reflect.get(manifest, field);
  return typeof map === "object" && map !== null ? Object.keys(map) : [];
}

/** The packages package.json names that node_modules lacks, plus wrangler when its command is missing. Empty when nothing needs installing. */
export function missingDependencies(repoDir: string): string[] {
  const missing = new Set<string>();
  if (!existsSync(join(repoDir, "node_modules", ".bin", "wrangler"))) missing.add("wrangler");
  const manifestPath = join(repoDir, "package.json");
  if (!existsSync(manifestPath)) return [...missing];
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return [...missing];
  }
  for (const name of [...namesIn(manifest, "dependencies"), ...namesIn(manifest, "devDependencies")]) {
    if (!existsSync(join(repoDir, "node_modules", name, "package.json"))) missing.add(name);
  }
  return [...missing];
}
