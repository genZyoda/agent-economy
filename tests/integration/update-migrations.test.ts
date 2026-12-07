// An update brings a database several migrations behind to the latest schema
// before the new Worker goes live. A copy of the repository's Worker config and
// migrations is set up with only the first migrations, applied to a real
// local D1 by Wrangler; then the rest "arrive" (as a pulled release would bring
// them) and `npm run update`'s stage 2 runs against it. The only substitution:
// Wrangler's `--remote` becomes `--local --persist-to <temp>`, and the deploy
// itself is recorded instead of run, so nothing leaves the machine.
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { spawnRunner, type CommandRunner } from "../../scripts/setup/runner.ts";
import { LOCAL_CONFIG, TEMPLATE_CONFIG, fillConfig, localConfigText, parseJsonc } from "../../scripts/setup/wrangler-config.ts";
import { runAfterPull } from "../../scripts/update/run.ts";

const ROOT = resolve(import.meta.dirname, "..", "..");
const Journal = z.object({ entries: z.array(z.object({ idx: z.number(), tag: z.string() })) });

test("an update applies every pending migration to a database several behind, then deploys", { timeout: 180_000 }, async (t) => {
  const repo = mkdtempSync(join(tmpdir(), "ae-update-migrations-"));
  const persist = join(repo, ".d1");
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  mkdirSync(join(repo, "worker", "migrations", "meta"), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
  cpSync(join(ROOT, "package.json"), join(repo, "package.json"));
  cpSync(join(ROOT, TEMPLATE_CONFIG), join(repo, TEMPLATE_CONFIG));
  const ids = { databaseId: "5e1f0d2c-0000-4000-8000-000000000001", kvId: "5e1f0d2c000040008000000000000002" };
  writeFileSync(join(repo, LOCAL_CONFIG), localConfigText(fillConfig(parseJsonc(readFileSync(join(ROOT, TEMPLATE_CONFIG), "utf8")), ids)));

  const source = join(ROOT, "worker", "migrations");
  const journal = Journal.parse(JSON.parse(readFileSync(join(source, "meta", "_journal.json"), "utf8")));
  const behind = 4;
  assert.ok(journal.entries.length > behind, "enough migrations to start several behind");
  /** Puts the first `count` migrations (files, snapshots and journal) in the copy, as a clone at that release would have. */
  const checkout = (count: number) => {
    const entries = journal.entries.slice(0, count);
    for (const { idx, tag } of entries) {
      cpSync(join(source, `${tag}.sql`), join(repo, "worker", "migrations", `${tag}.sql`));
      const snapshot = `${String(idx).padStart(4, "0")}_snapshot.json`;
      cpSync(join(source, "meta", snapshot), join(repo, "worker", "migrations", "meta", snapshot));
    }
    const full: unknown = JSON.parse(readFileSync(join(source, "meta", "_journal.json"), "utf8"));
    const object = z.record(z.string(), z.unknown()).parse(full);
    writeFileSync(join(repo, "worker", "migrations", "meta", "_journal.json"), JSON.stringify({ ...object, entries }, null, 2));
  };

  const calls: string[] = [];
  const run: CommandRunner = async (command) => {
    const args = command.args.flatMap((arg) => (arg === "--remote" ? ["--local", "--persist-to", persist] : [arg]));
    calls.push(args.join(" "));
    if (args[0] === "wrangler" && args[1] === "deploy") return { code: 0, stdout: "", stderr: "" };
    return spawnRunner({ ...command, args });
  };
  const wranglerList = async () =>
    run({
      command: "npx",
      args: ["wrangler", "d1", "migrations", "list", "agent-economy", "--remote", "--config", LOCAL_CONFIG],
      cwd: repo,
      env: { CI: "1" },
    });

  // The copy as it was a few releases ago, with its database on that schema.
  checkout(journal.entries.length - behind);
  const old = await run({
    command: "npx",
    args: ["wrangler", "d1", "migrations", "apply", "agent-economy", "--remote", "--config", LOCAL_CONFIG],
    cwd: repo,
    env: { CI: "1" },
  });
  assert.equal(old.code, 0, old.stderr);

  // The release arrives with the newer migrations; the database hasn't seen them.
  checkout(journal.entries.length);
  const pending = await wranglerList();
  for (const { tag } of journal.entries.slice(-behind)) assert.match(pending.stdout, new RegExp(tag), `${tag} pending before the update`);

  const lines: string[] = [];
  const home = join(repo, "home");
  mkdirSync(home);
  const ok = await runAfterPull(
    { from: "0.0.0", desktop: false, yes: true },
    {
      run,
      prompt: { ask: async () => "", askSecret: async () => "" },
      log: (line) => lines.push(line),
      repoDir: repo,
      home,
      platform: "linux",
      env: { CI: "1" },
      interactive: false,
      node: process.execPath,
      backOfficeVersion: async () => "0.0.0",
    },
  );
  assert.equal(ok, true, lines.join("\n"));
  const migrate = calls.findIndex((c) => c.startsWith("wrangler d1 migrations apply agent-economy --local"));
  const deploy = calls.findIndex((c) => c.startsWith("wrangler deploy"));
  assert.ok(migrate >= 0 && deploy > migrate, "migrations applied before the deploy");

  const after = await wranglerList();
  assert.equal(after.code, 0, after.stderr);
  assert.match(after.stdout, /No migrations to apply/, "the database is on the latest schema");
  assert.equal(readdirSync(join(repo, "worker", "migrations")).filter((f) => f.endsWith(".sql")).length, journal.entries.length);
});
