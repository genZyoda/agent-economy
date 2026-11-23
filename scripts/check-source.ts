import { checkRepositorySources } from "./source-policy.ts";

const problems = checkRepositorySources();
if (problems.length) {
  for (const problem of problems) console.error(problem);
  process.exitCode = 1;
} else {
  console.log("Source policy passed: canonical TypeScript files, strict coverage, and exact tool-config exceptions.");
}
