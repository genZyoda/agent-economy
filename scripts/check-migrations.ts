// Every migration must be exactly what Drizzle generates from its two schema
// snapshots (the first from an empty database), with nothing added, and once
// a migration has been released it is frozen: people have already applied it
// to their own databases.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { generateSQLiteMigration } from "drizzle-kit/api";
import { z } from "zod";

// Released migrations: [tag, SHA-256 of the SQL, SHA-256 of the snapshot].
// A migration is added here when a release that contains it is tagged
// (`npm run release -- prepare` adds them between the markers), and entries
// are never edited or removed afterwards.
const released: readonly (readonly [string, string, string])[] = [
  // released:begin
  [
    "0000_initial",
    "665c899906815c10482f73b67da53106f7b183f65da74c77a533ce929b9ca5d8",
    "a79c64a7d311f81d3f2111f72436f027f05deda055f2aae33ed377cf50b84acd",
  ],
  [
    "0001_owner_key_fingerprint",
    "56fd13b6d6802af4c02dfdfdd1ae554d42208261a5d54a3f0275270a7d9f57d5",
    "278cd8dcedc58459b919ace9df1647a82e5664e27b6b2ae80e45076911ec3a62",
  ],
  [
    "0002_starter_seeded",
    "87d3b9200ba978fb7c9f6b6e140b2a73186f62ebaccbfd72e8e80cb9eb55dcbd",
    "17423f9f72c48dc1ff31677398268045a0a319fc9adefd5bf8d3b22bcc489b54",
  ],
  [
    "0003_run_caller",
    "5d4d51552cc5b612fe16b4850dc5a969dd918fb7122e918676e994a96c6f2a0c",
    "74bb52f3a75cf7fb8142a34a6e84f072ccd998709fb5e2bc63c4204c93d041f0",
  ],
  // released:end
];

const Journal = z.object({
  dialect: z.literal("sqlite"),
  entries: z.array(
    z.object({ idx: z.number().int().nonnegative(), tag: z.string().regex(/^\d{4}_[a-zA-Z0-9_]+$/), breakpoints: z.boolean() }),
  ),
});
const SnapshotLink = z.object({ id: z.string().uuid(), prevId: z.string().uuid() });
const digest = (content: string) => createHash("sha256").update(content).digest("hex");

// What drizzle-kit diffs the first migration against: an empty SQLite schema.
const ORIGIN_ID = "00000000-0000-0000-0000-000000000000";
const emptySnapshot = {
  version: "6",
  dialect: "sqlite",
  id: ORIGIN_ID,
  prevId: ORIGIN_ID,
  tables: {},
  views: {},
  enums: {},
  _meta: { schemas: {}, tables: {}, columns: {} },
  internal: { indexes: {} },
};

export async function checkMigrations(root = "worker/migrations") {
  const { entries } = Journal.parse(JSON.parse(readFileSync(join(root, "meta/_journal.json"), "utf8")));
  assert.ok(entries.length >= released.length, "Do not remove released migrations");
  assert.ok(entries.length > 0, "Generate the initial migration with npm run db:generate -- --name initial");
  const expectedFiles = entries.map(({ tag }) => `${tag}.sql`).sort();
  assert.deepEqual(
    readdirSync(root).sort(),
    [...expectedFiles, "meta"].sort(),
    "Every migration must be generated and journaled by Drizzle",
  );
  const snapshots = entries.map(({ idx }) => `${String(idx).padStart(4, "0")}_snapshot.json`);
  assert.deepEqual(
    readdirSync(join(root, "meta")).sort(),
    [...snapshots, "_journal.json"].sort(),
    "Every migration needs one Drizzle snapshot",
  );
  let previous: unknown = emptySnapshot;
  for (const [index, entry] of entries.entries()) {
    assert.equal(entry.idx, index, "Do not reorder migrations");
    assert.ok(entry.tag.startsWith(`${String(index).padStart(4, "0")}_`), "Migration numbers must match the journal");
    const sql = readFileSync(join(root, `${entry.tag}.sql`), "utf8");
    const snapshotText = readFileSync(join(root, "meta", snapshots[index]), "utf8");
    // generateSQLiteMigration validates the complete snapshot with Drizzle's
    // own schema at the JSON boundary; this also checks the history links.
    const current: unknown = JSON.parse(snapshotText);
    const link = SnapshotLink.parse(current);
    const frozen = released[index];
    if (frozen) {
      assert.equal(entry.tag, frozen[0], "Do not replace released migrations");
      assert.equal(digest(sql), frozen[1], `${entry.tag}: do not edit released SQL`);
      assert.equal(digest(snapshotText), frozen[2], `${entry.tag}: do not edit released snapshots`);
    }
    assert.equal(link.prevId, SnapshotLink.parse(previous).id, `${entry.tag}: broken Drizzle snapshot chain`);
    const statements = await generateSQLiteMigration(previous, current);
    assert.ok(statements.length > 0, `${entry.tag}: custom/data-only migrations are forbidden; use a typed service and Drizzle repository`);
    const generated = statements.join(entry.breakpoints ? "--> statement-breakpoint\n" : "\n");
    assert.equal(sql, generated, `${entry.tag}: SQL must exactly match Drizzle output; regenerate with npm run db:generate`);
    previous = current;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await checkMigrations();
  console.log("Migrations match Drizzle output; released history is unchanged.");
}
