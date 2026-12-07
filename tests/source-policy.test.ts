import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  checkRepositorySources,
  javascriptConfigs,
  repositorySourceFiles,
  sourceFileProblems,
  suppressesTypeChecking,
} from "../scripts/source-policy.ts";

test("source extensions and strict coverage apply in new directories and at the repository root", () => {
  const forbidden = [
    "new-folder/helper.mjs",
    "public/widget.js",
    "root.cjs",
    "tools/component.jsx",
    "tools/alternate.mts",
    "tools/alternate.cts",
    "new-folder/eslint.config.mjs",
    "helper.JS",
  ];
  assert.equal(sourceFileProblems(forbidden, new Set()).length, forbidden.length);
  assert.equal(sourceFileProblems(["new-folder/helper.ts"], new Set()).length, 1);
  assert.deepEqual(
    sourceFileProblems(["new-folder/helper.ts", "new-folder/screen.tsx"], new Set(["new-folder/helper.ts", "new-folder/screen.tsx"])),
    [],
  );
  assert.deepEqual(Object.keys(javascriptConfigs).sort(), ["eslint.config.mjs"]);
  assert.deepEqual(sourceFileProblems(Object.keys(javascriptConfigs), new Set()), []);
});

test("Git inventory sees tracked ignored source and new folders while excluding generated ignored files", () => {
  const root = mkdtempSync(join(tmpdir(), "source-policy-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
    writeFileSync(join(root, ".gitignore"), "generated/\ntracked.js\n", { mode: 0o600 });
    mkdirSync(join(root, "generated"));
    mkdirSync(join(root, "new-folder"));
    writeFileSync(join(root, "generated", "build.js"), "", { mode: 0o600 });
    writeFileSync(join(root, "tracked.js"), "", { mode: 0o600 });
    writeFileSync(join(root, "new-folder", "helper.mjs"), "", { mode: 0o600 });
    writeFileSync(join(root, "new-folder", "helper.ts"), "", { mode: 0o600 });
    execFileSync("git", ["add", "-f", "--", "tracked.js"], { cwd: root });
    assert.deepEqual(repositorySourceFiles(root), ["new-folder/helper.mjs", "new-folder/helper.ts", "tracked.js"]);
    for (const config of ["tsconfig.json", "worker/tsconfig.json", "tests/tsconfig.json", "web/tsconfig.json", "desktop/tsconfig.json"]) {
      const path = join(root, config);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        JSON.stringify({
          compilerOptions: { strict: true, noEmit: true },
          files: [relative(dirname(path), join(root, "new-folder/helper.ts"))],
        }),
        { mode: 0o600 },
      );
    }
    const problems = checkRepositorySources(root);
    assert.equal(problems.length, 2);
    assert.ok(problems.some((problem) => problem.startsWith("new-folder/helper.mjs:")));
    assert.ok(problems.some((problem) => problem.startsWith("tracked.js:")));
    const cli = spawnSync(process.execPath, ["--experimental-strip-types", resolve("scripts/check-source.ts")], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(cli.status, 1, "the command CI runs refuses unsupported source");
    assert.match(cli.stderr, /new-folder\/helper\.mjs/);
    assert.match(cli.stderr, /tracked\.js/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("suppression detection reads comments rather than quoted examples", () => {
  assert.equal(suppressesTypeChecking("// @ts-nocheck\nconst x = 1;"), true);
  assert.equal(suppressesTypeChecking("/* @ts-ignore */\nconst x = 1;"), true);
  assert.equal(suppressesTypeChecking('const example = "// @ts-nocheck";'), false);
  assert.equal(suppressesTypeChecking("const x = 1;"), false);
  assert.equal(suppressesTypeChecking("const text = `value ${1}// @ts-ignore`;"), false);
});
