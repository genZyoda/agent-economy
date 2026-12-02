// npm run llms:txt   rewrite the repository's llms.txt from worker/src/views/llms-txt.ts,
// the same text the Worker serves at /llms.txt, with a placeholder address.
import { writeFileSync } from "node:fs";
import { llmsTxt } from "../worker/src/views/llms-txt.ts";

writeFileSync("llms.txt", llmsTxt());
console.log("Wrote llms.txt");
