import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema.ts";

/** A typed Drizzle client for the Worker's D1 database. */
export const database = (d1: D1Database) => drizzle(d1, { schema });
export type Database = ReturnType<typeof database>;
export { schema };
