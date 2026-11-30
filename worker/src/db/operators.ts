// The two query expressions Drizzle has no builder for, kept in one place.
// Both use Drizzle's parameterised `sql` tag with typed column references,
// so user input is always bound, never concatenated.
import { sql, type AnyColumn, type SQL } from "drizzle-orm";

/** Case-insensitive "contains" match. `%` and `_` in the search text are matched literally. */
export function contains(column: AnyColumn, text: string): SQL {
  const pattern = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return sql`${column} LIKE ${pattern} ESCAPE '\\'`;
}

/** Orders a text column ignoring upper/lower case. */
export const caseless = (column: AnyColumn): SQL => sql`${column} COLLATE NOCASE`;
