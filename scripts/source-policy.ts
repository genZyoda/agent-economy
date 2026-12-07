import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const sourceExtension = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const typedExtension = /\.tsx?$/;
const configs = ["tsconfig.json", "worker/tsconfig.json", "tests/tsconfig.json", "web/tsconfig.json", "desktop/tsconfig.json"];

// Exact existing tool entrypoints, not exceptions for directories or suffixes.
export const javascriptConfigs = {
  "eslint.config.mjs": "ESLint's native ESM configuration",
} as const;

/** Git includes tracked files even when ignored, and new non-ignored files in any directory. */
export function repositorySourceFiles(root = process.cwd()): string[] {
  const paths = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((path) => sourceExtension.test(path) && existsSync(join(root, path)));
  return [...new Set(paths)].sort();
}

export function sourceFileProblems(paths: readonly string[], covered: ReadonlySet<string>): string[] {
  return paths.flatMap((path) => {
    if (!sourceExtension.test(path) || Object.hasOwn(javascriptConfigs, path)) return [];
    if (!typedExtension.test(path)) return [`${path}: use .ts or .tsx; new JavaScript and alternate module extensions are not allowed`];
    return covered.has(path) ? [] : [`${path}: source is outside every strict TypeScript configuration`];
  });
}

/** Inspect actual comments so quoted examples cannot disable checking or trigger false positives. */
export function suppressesTypeChecking(code: string, fileName = "source.ts"): boolean {
  const source = ts.createSourceFile(
    fileName,
    code,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  let suppressed = false;
  const visit = (node: ts.Node) => {
    const ranges = [...(ts.getLeadingCommentRanges(code, node.pos) ?? []), ...(ts.getTrailingCommentRanges(code, node.end) ?? [])];
    if (ranges.some((range) => /@ts-(?:nocheck|ignore)\b/.test(code.slice(range.pos, range.end)))) suppressed = true;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return suppressed;
}

export function checkRepositorySources(root = process.cwd()): string[] {
  const covered = new Set<string>();
  const problems: string[] = [];
  for (const file of configs) {
    const path = resolve(root, file);
    const loaded = ts.readConfigFile(path, ts.sys.readFile);
    if (loaded.error) {
      problems.push(`${file}: ${ts.flattenDiagnosticMessageText(loaded.error.messageText, " ")}`);
      continue;
    }
    const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, dirname(path));
    for (const error of parsed.errors) problems.push(`${file}: ${ts.flattenDiagnosticMessageText(error.messageText, " ")}`);
    if (parsed.options.strict !== true || parsed.options.noEmit !== true) problems.push(`${file}: strict and noEmit must remain enabled`);
    for (const name of parsed.fileNames) covered.add(relative(root, name).replaceAll("\\", "/"));
  }
  const sources = repositorySourceFiles(root);
  problems.push(...sourceFileProblems(sources, covered));
  for (const path of sources) {
    if (typedExtension.test(path) && suppressesTypeChecking(readFileSync(join(root, path), "utf8"), path))
      problems.push(`${path}: do not suppress TypeScript diagnostics`);
  }
  return problems;
}
