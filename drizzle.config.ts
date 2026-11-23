// drizzle-kit generates D1 migrations from worker/src/db/schema.ts:
//   npm run db:generate -- --name <what-changed>
// Wrangler applies them in order (npm run dev locally, npm run setup or
// npm run deploy on Cloudflare).
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./worker/src/db/schema.ts",
  out: "./worker/migrations",
});
