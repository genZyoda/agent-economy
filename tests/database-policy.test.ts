// Synthetic source text exercises the guard; none of this SQL is executed.
import assert from "node:assert/strict";
import test from "node:test";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { checkMigrations } from "../scripts/check-migrations.ts";
import { rawSqlProblems } from "../scripts/sql-policy.ts";

test("the committed migrations match Drizzle output and released history", async () => {
  await checkMigrations();
});

test("the SQL guard rejects raw queries, aliases, templates, and test-fixture queries", () => {
  for (const source of [
    'db.prepare("SELECT * FROM mirror_memories")',
    'db["prepare"](query)',
    "db.exec(query)",
    "let LINE = /x/; LINE = db; LINE.exec(query)",
    "const d1 = env.DB; d1.exec(query)",
    "(db).exec(query)",
    "sql.raw(query)",
    "sql`select ${column}`",
    'import { sql as query } from "drizzle-orm"; query`select 1`',
    "orm.sql`select 1`",
    'const seed = "UPDATE mirror_memories SET title = ?"',
    'const seed = "ALTER TABLE mirror_memories ADD x text"',
  ])
    assert.ok(rawSqlProblems(source).length > 0, source);
  for (const source of [
    "db.insert(mirrorMemories).values(records).onConflictDoNothing()",
    "db.select().from(mirrorMemories).where(eq(mirrorMemories.ownerId, owner))",
    '/name="handle"/.exec(html)',
    '// db.prepare("SELECT * FROM mirror_memories")',
    "const LINE = /^key: (.+)$/; LINE.exec(text)",
  ])
    assert.deepEqual(rawSqlProblems(source), [], source);
  assert.deepEqual(rawSqlProblems("d1.exec(statements)", { migrationRunner: true }), []);
  assert.ok(rawSqlProblems('d1.exec("DELETE FROM mirror_memories")', { migrationRunner: true }).length > 0);
  assert.deepEqual(rawSqlProblems("sql`${column} COLLATE NOCASE`", { expressions: true }), []);
  assert.ok(rawSqlProblems('const query = "SELECT * FROM mirror_memories"', { expressions: true }).length > 0);
});

test("migration validation rejects appended SQL, custom migrations, unlisted files and broken chains", async () => {
  const temp = mkdtempSync(join(tmpdir(), "migration-policy-"));
  try {
    for (const scenario of ["append", "custom", "unlisted", "edited-snapshot"] as const) {
      const root = join(temp, scenario);
      cpSync("worker/migrations", root, { recursive: true });
      const journalFile = join(root, "meta/_journal.json");
      const journal = z
        .object({ entries: z.array(z.object({ idx: z.number(), tag: z.string(), breakpoints: z.boolean() })) })
        .passthrough()
        .parse(JSON.parse(readFileSync(journalFile, "utf8")));
      const last = journal.entries[journal.entries.length - 1];
      if (!last) throw new Error("No migrations to test against");
      const lastSnapshot = join(root, `meta/${String(last.idx).padStart(4, "0")}_snapshot.json`);
      if (scenario === "append") {
        appendFileSync(join(root, `${last.tag}.sql`), "\nDELETE FROM mirror_memories;");
      } else if (scenario === "unlisted") {
        writeFileSync(join(root, "0099_unlisted.sql"), "DELETE FROM mirror_memories;");
      } else if (scenario === "edited-snapshot") {
        const snapshot = z
          .object({ id: z.uuid(), prevId: z.string() })
          .passthrough()
          .parse(JSON.parse(readFileSync(lastSnapshot, "utf8")));
        writeFileSync(lastSnapshot, JSON.stringify({ ...snapshot, prevId: "00000000-0000-4000-8000-000000000001" }));
      } else {
        const next = last.idx + 1;
        const tag = `${String(next).padStart(4, "0")}_custom`;
        journal.entries.push({ idx: next, tag, breakpoints: true });
        writeFileSync(journalFile, JSON.stringify(journal));
        const snapshot = z
          .object({ id: z.uuid(), prevId: z.string() })
          .passthrough()
          .parse(JSON.parse(readFileSync(lastSnapshot, "utf8")));
        writeFileSync(
          join(root, `meta/${String(next).padStart(4, "0")}_snapshot.json`),
          JSON.stringify({ ...snapshot, prevId: snapshot.id, id: "00000000-0000-4000-8000-000000000099" }),
        );
        writeFileSync(join(root, `${tag}.sql`), "DELETE FROM mirror_memories;");
      }
      await assert.rejects(checkMigrations(root), /Drizzle|released|generated|custom|chain/, scenario);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
