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
  [
    "0004_departments_memory_log_exchanges",
    "d4af6d07ddb016f4ecb9437e20efac72d2378174788ceadf8615bacf87b828ab",
    "1f8ee4f61bd57985ff43c7a7d1aef02d50ce51de8152fd2fee413ff076e38cda",
  ],
  [
    "0005_memory_log_run_id",
    "dcc379685f20f11c3ade98dc14ed89127243f40b2dc325c4376564f2f488e384",
    "5ace974818cfa99c1a149c4701e645f3d1f2ddc6d000cfc3634e882b198c9a89",
  ],
  [
    "0006_briefs_reactions_run_usage",
    "db6782bee62746d9b78a567b1b4d6f57ae3917096d0073a1b7a22a901832c95e",
    "e299572c048bc6676059f1e242f4584187e8fdad7ce743ffbb9962857c5f06d4",
  ],
  [
    "0007_memory_changes_and_mode",
    "16c1a364bc03dcd6e21893bc902d19f37f38d930507d3d191da0f36567c7c9a1",
    "b4b071508cf6e418a073e0f1ead8f5e887386437d87364864e09d3561a6a2895",
  ],
  [
    "0008_run_cache_tokens_and_department_model",
    "be31d0747a444128d12d9d6fabc98b361de3ee99f3af0a0b7e9f7b88d8d07272",
    "2e3d79c204cc47aab762dc8516289a112506edfebd449f094caee3502cf274aa",
  ],
  [
    "0009_memory_log_namespaces",
    "811c7420561c9d06819ea98fea15bfe622a7c7216bda2ac7390cb0ee767a42d2",
    "f6710bc50bc09bdee279850b40ffb6af0b18e7135b15b4f31f51a1d340a12ece",
  ],
  [
    "0010_memory_type_episode",
    "f9fd7b4c155e19b895d5860e242084be66a4d8cd296efc0806c20c91fcee98e8",
    "e47ef0a13322799802ebeca8b03ea81e8568a1b05be7401682b078138f2bea9f",
  ],
  [
    "0011_spend_usage_and_costs",
    "6b99d8dc017e776cfad01abc5fe0b57038198c2d102ff1183cae2980be56088b",
    "fbe3122e321e6dba3fc3129c1ea0214375f3d165c213c9b6a1af03a69928e7ba",
  ],
  [
    "0012_queue_briefs",
    "6b56db1ef96a8127a9359ab8b7cdd8ebd5d894fbddbc45acbb4dfeba93a3504c",
    "9b7923872b934db9e11f43dd520a2a1012d075871f0216c1295e1bcd59aac2e2",
  ],
  [
    "0013_memory_log_answer_op",
    "a590e470f4b02824e2f1448cdb4f2bf8cb2ce566b2faa782747bb27e434456e7",
    "7f0275c5dd03e6a09dfd19b2ab39e3c8594905f472e85aff79e8d0aa5574c54e",
  ],
  [
    "0014_integrations",
    "8c8b071940df87f358e9f801e6888ac265fac0b3d2b1c5a206cb5bf8d7033c0d",
    "1086c314fc71cd68c0e7bcf62fce2cc21133660c3aacd84e92ae2e8fd872d832",
  ],
  [
    "0015_hidden_integrations",
    "635fd2ba839358113635d343d6d2d4ab1a21b910ae6ba8c1368c64c5ff51d8b3",
    "cb2ff6acccba8bf291676a8dc2a04d952b1a01a272c3f337c2e3d5770502957a",
  ],
  [
    "0016_telemetry_failures",
    "f56d1d90039492fe5616e59af87b82237f3b314894a69db3073f75cf66f8e763",
    "02dd97e3d30f7898d4bd5412fb4af84173380423551109d1f4b62e4953c10834",
  ],
  [
    "0017_injection_context",
    "05f3921d88daea7ff835ed20921e1fa66767946a87d9d0cc4ad32085b542278c",
    "474afbf1fce1bc4e2581138238451b3ed4930901885b84569954e940b9d101bd",
  ],
  [
    "0018_brief_blocks",
    "84eb2722dd54505ca2c204b0f4b138eb2a25b82b221d13f889660df25f3dd38f",
    "c5f5736bd9cd4de2cd9e17a3d3d986be5ba6580138f92c989885c2fbd710441e",
  ],
  [
    "0019_app_passes",
    "252a0eb21989941260d62f49734faf05226dd0934360525e88ae9bfdb6a4bd79",
    "892022bf2677ea08934c124d3dd061fb33751db0787d614db9c12c365e162333",
  ],
  [
    "0020_kit_tokens_rest_only",
    "008462aa9386b03f8eeb58459f70252ca846b9eddc4e9937f9c598512a35fb02",
    "c0890a624618853d3355bf200754b8bbbc3ebb41a0fc72744a5b6aafe561c194",
  ],
  [
    "0021_memory_auto_default_definition_history",
    "1fc8ce7d8de1a215259a6acb5a8dcfcdd22938cc5cf1ff9b526ae2dfda67be41",
    "ef570170f4f3af4f287386e21dfcd2b94ccb9c8e2b9a4894d95ca4244a4dade1",
  ],
  [
    "0022_log_briefs",
    "3b85eb4a8d503ec28273a844a4d7f22dfe9bce2255693bbdaf8c78552a47b7aa",
    "dad57f00c5502ae5b09e6a8ab284eb34301dff0bedc7060bc4f1e0a3f140b61a",
  ],
  [
    "0023_runs_read_indexes",
    "b5397ad46b1bc10fc2283127734c30f2c2e5eb75a38ab432558373f6149f574a",
    "cd64a572014421368390cb2d4f191c34be2dc1aea3dfc17fcc3254ad68189a40",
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
