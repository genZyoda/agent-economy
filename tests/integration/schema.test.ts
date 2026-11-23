// The Drizzle schema (worker/src/db/schema.ts) must describe the database the
// migrations actually build. Every query in the Worker relies on it.
import test from "node:test";
import assert from "node:assert/strict";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { Table, eq, getTableName, getTableColumns } from "drizzle-orm";
import { schema, startWorker } from "../support/worker-harness.ts";

test("every table and column in the Drizzle schema exists in the migrated database", async () => {
  const w = await startWorker();
  try {
    const tables = Object.values(schema).filter((value) => value instanceof Table);
    assert.ok(tables.length >= 12, "expected every table to be exported from schema.ts");
    for (const table of tables) {
      // SQLite reads an unknown column in a SELECT as a text literal, so the
      // check is an UPDATE that names every column but matches no row: it
      // fails if the database lacks any of them, and changes nothing.
      const { columns } = getTableConfig(table);
      const keys = Object.keys(getTableColumns(table));
      assert.equal(keys.length, columns.length);
      await w.db
        .update(table)
        .set(Object.fromEntries(keys.map((key) => [key, null])))
        .where(eq(columns[0], "__no_such_row__"))
        .catch((error) => assert.fail(`${getTableName(table)} doesn't match the migrations: ${error.cause?.message ?? error.message}`));
    }
  } finally {
    await w.dispose();
  }
});

test("a fresh database has no owner until the owner key is first used, then exactly one", async () => {
  const w = await startWorker();
  try {
    assert.deepEqual(await w.db.select().from(schema.owners), []);
    await w.ownerCookie();
    await w.ownerCookie();
    const owners = await w.db.select({ id: schema.owners.id }).from(schema.owners);
    assert.deepEqual(owners, [{ id: "owner" }]);
  } finally {
    await w.dispose();
  }
});
