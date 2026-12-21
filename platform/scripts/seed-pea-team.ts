// bun scripts/seed-pea-team.ts .airalogy-data [archive-directory] [--methods | --resources] [--install]
// Add the team first. Run again with --methods to install the guided notebooks and archive views.
// Rehearse against a consistent private SQLite snapshot. Start the compiled server once
// for plugin migrations before installing. Existing experiments and users stay intact.
import assert from "node:assert/strict";
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, dirname } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../apps/server/src/index.js";
import { Database, type SqlExecutor } from "../apps/server/src/db.js";
import { newUlidId, utcNowIso } from "../packages/plugin-sdk/src/types.js";
import {
  computeRecordContentDigest,
  computeRecordRevisionDigest,
  computeProtocolIrDigest,
} from "../packages/spec/dist/index.js";
import { lab } from "./pea-letters/story.js";
import { project, protocolId } from "./pea-journey/chapters.js";
import { crew } from "./pea-team/story.js";
import { newcomers, rehearse, type Row } from "./pea-team/session.js";
import { play } from "./pea-team/stage.js";
import { receipt } from "./pea-team/receipt.js";

import { resourceAdditions, playResources } from "./pea-team/resources.js";
import { methodAdditions, playMethods } from "./pea-team/methods.js";

const teamAdditions: Record<string, number> = {
  core_users: 6,
  core_org_memberships: 6,
  core_project_principals: 6,
  core_protocol_versions: 15,
  core_record_revisions: 7020,
  core_snapshots: 15,
  plugin_analysis__documents: 15,
  plugin_inventory__stock_items: 698,
  plugin_inventory__stock_events: 704,
  plugin_knowledge__documents: 6,
  plugin_meetings__documents: 16,
  plugin_workflows__workflow_definitions: 3,
  plugin_workflows__workflow_versions: 3,
  plugin_workflows__workflow_runs: 3,
  plugin_spatial_layout__zones: 8,
  plugin_spatial_layout__slots: 697,
  plugin_measure__telemetry_series: 1,
  plugin_measure__telemetry_readings: 14,
  plugin_correspondence__threads: 20,
  plugin_correspondence__messages: 40,
  plugin_journal__entries: 84,
  core_operations: 418,
  core_audit_events: 418,
};
async function projectScope(db: SqlExecutor) {
  const row = await db.queryOne(
    `SELECT p.id,p.org_id,p.metadata_json FROM core_projects p JOIN core_organizations o ON o.id=p.org_id
  WHERE p.slug=:project AND o.slug=:org`,
    { project: project.slug, org: lab.slug },
  );
  assert(row && /^proj_[a-z0-9]+$/.test(String(row.id)), "Seed the original pea journey first.");
  const scope = { pid: String(row.id), org: String(row.org_id) };
  const actors = await db.queryAll(
    `SELECT p.principal_id,p.lineage_root,p.stewardship,m.role,u.email
  FROM core_project_principals p JOIN core_org_memberships m ON p.principal_id=m.user_id AND m.org_id=p.org_id
  JOIN core_users u ON u.user_id=p.principal_id WHERE p.project_id=:pid AND p.org_id=:org
  AND m.disabled_at IS NULL AND u.disabled_at IS NULL ORDER BY p.principal_id`,
    scope,
  );
  const old = await db.queryAll(
    "SELECT id,revision_digest FROM core_record_revisions WHERE project_id=:pid AND org_id=:org ORDER BY id",
    scope,
  );
  const versions = await db.queryAll(
    "SELECT protocol_id,version,ir_digest FROM core_protocol_versions WHERE project_id=:pid AND org_id=:org ORDER BY protocol_id,version",
    scope,
  );
  return { ...scope, versions, actors, old, metadata: String(row.metadata_json) };
}
async function add(tx: SqlExecutor, table: string, row: Row) {
  const keys = Object.keys(row);
  assert(keys.every((k) => /^[a-z][a-z0-9_]*$/.test(k)));
  assert.equal(
    await tx.execute(
      "INSERT INTO " + table + " (" + keys.join(",") + ") VALUES (" + keys.map((k) => ":" + k).join(",") + ")",
      row,
    ),
    1,
    table,
  );
}
async function main() {
  const resources = process.argv.includes("--resources");
  const methods = process.argv.includes("--methods"),
    additions = resources ? resourceAdditions : methods ? methodAdditions : teamAdditions,
    event = resources ? "project.pea_resources" : methods ? "project.pea_methods" : "project.team_reconstruction";
  assert(!(methods && resources), "Install methods and resources separately.");
  const args = process.argv.slice(2).filter((x) => x !== "--install" && x !== "--methods" && x !== "--resources"),
    install = process.argv.includes("--install");
  assert(args[0], "Pass an existing local data directory");
  const root = resolve(args[0]),
    file = join(root, "airalogy2.db"),
    dir = resolve(args[1] ?? join(root, "archives", "mendel-pea-2025"));
  assert(existsSync(file) && existsSync(join(root, "storage")), "Local lab not found.");
  const db = new Database(file),
    stage = mkdtempSync(join(tmpdir(), "pea-rehearsal-"));
  try {
    const initial = await projectScope(db),
      { pid, org } = initial;
    const marker = await db.queryOne(
      "SELECT event_id FROM core_audit_events WHERE org_id=:org AND project_id=:pid AND event_type=:event",
      { org, pid, event },
    );
    if (marker) return { changed: false, pid, alreadyInstalled: true };
    assert.equal(
      Boolean(
        await db.queryOne(
          "SELECT id FROM core_protocol_versions WHERE org_id=:org AND project_id=:pid AND protocol_id=:id",
          { org, pid, id: protocolId("team-shift") },
        ),
      ),
      methods || resources,
      "Install the team before adding methods or resources.",
    );
    if (install)
      assert(
        await db.queryOne("SELECT name FROM sqlite_master WHERE type='table' AND name=:name", {
          name: resources
            ? "plugin_facilities__events"
            : methods
              ? "core_reference_datasets"
              : "plugin_journal__entries",
        }),
        "Start the updated server first.",
      );
    const staged = join(stage, "copy.db");
    await db.execute("VACUUM INTO :staged", { staged });
    const app = createApp(
      { databaseUrl: staged, storageDir: join(stage, "storage"), defaultOrgId: org, authRequired: true },
      { autoDiscoverPlugins: true },
    );
    try {
      await app.startup();
      const temp = app.runtime.db;
      assert.deepEqual(await projectScope(temp), initial);
      const marks: Record<string, number> = {};
      for (const table of Object.keys(additions))
        marks[table] = Number((await temp.queryOne("SELECT COALESCE(MAX(rowid),0) AS high FROM " + table))!.high);
      const ctx = await rehearse(app, org, pid, methods || resources);
      const report = resources
        ? await playResources(ctx, dir)
        : methods
          ? await playMethods(ctx, dir, root, stage)
          : receipt(await play(ctx, dir));
      const people = new Set(newcomers.map((role) => ctx.accounts.get(role)!));
      const existing = new Set(Object.values(crew).map((p) => p.email));
      const changes = new Map<string, Row[]>();
      for (const [table, expected] of Object.entries(additions)) {
        const rows = await temp.queryAll("SELECT * FROM " + table + " WHERE rowid>:mark ORDER BY rowid", {
          mark: marks[table],
        });
        assert.equal(rows.length, expected, table);
        for (const r of rows) {
          if (table === "core_history_frames") {
            assert(r.kind === "study" && r.action === "simulation" && r.entity_id === pid);
            delete r.seq;
          }
          assert.equal(r.org_id, org, table);
          if (["core_users", "core_org_memberships"].includes(table)) {
            assert(people.has(String(r.user_id)) && r.role === "researcher");
            if (table === "core_users")
              assert(newcomers.some((k) => crew[k].email === r.email && ctx.accounts.get(k) === r.user_id));
          } else assert.equal(r.project_id, pid, table);
          if (table === "core_project_principals")
            assert(people.has(String(r.principal_id)) && r.stewardship === "participant");
          if (table === "core_operations") assert(r.status === "executed" && existing.has(String(r.actor_id)));
          if (table === "plugin_correspondence__messages") assert(r.direction === "internal");
          if (table === "core_protocol_versions") {
            assert(
              (methods ? /^pea\.study-0[1-9]-[a-z]+$/ : /^pea\.g2p-team-[a-z0-9]+$/).test(String(r.protocol_id)) &&
                r.version === "1.0.0",
            );
            assert.match(String(r.id), /^pver_[a-z0-9]{26}$/);
            const rel = join("storage", "protocols", String(r.id));
            assert.equal(r.source_bundle_dir, join(stage, rel));
            assert.equal(computeProtocolIrDigest(JSON.parse(String(r.ir_json))), r.ir_digest);
            r.source_bundle_dir = join(root, rel);
          }
          if (table === "core_record_revisions") {
            const e = JSON.parse(String(r.envelope_json));
            assert.equal(e.lifecycle_state, "committed");
            assert.equal(computeRecordContentDigest(e), r.content_digest);
            assert.equal(computeRecordRevisionDigest(e), r.revision_digest);
          }
          assert(!JSON.stringify(r).includes(stage), "Private path in " + table);
        }
        changes.set(table, rows);
      }
      const delivery = join(
        "simulations",
        resources ? "pea-resources" : methods ? "pea-methods" : "pea-team",
        "receipt.json",
      );
      mkdirSync(dirname(join(stage, delivery)), { recursive: true });
      writeFileSync(join(stage, delivery), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
      if (install) {
        const created: string[] = [];
        function copy(rel: string) {
          const dest = join(root, rel);
          mkdirSync(dirname(dest), { recursive: true });
          copyFileSync(join(stage, rel), dest, constants.COPYFILE_EXCL);
          created.push(dest);
          assert(readFileSync(dest).equals(readFileSync(join(stage, rel))));
        }
        try {
          await db.transaction(async (tx) => {
            assert.deepEqual(await projectScope(tx), initial, "The lab changed during rehearsal.");
            for (const [table, rows] of changes) {
              for (const row of rows) {
                if (table === "core_protocol_versions")
                  for (const f of ["protocol.aimd", "protocol.toml"])
                    copy(join("storage", "protocols", String(row.id), f));
                await add(tx, table, row);
              }
            }
            if (!methods && !resources) {
              const meta = JSON.parse(initial.metadata);
              meta.pinned_menu_ids = [...new Set(["project_journal", ...(meta.pinned_menu_ids ?? [])])];
              assert.equal(
                await tx.execute(
                  "UPDATE core_projects SET metadata_json=:meta WHERE id=:pid AND org_id=:org AND metadata_json=:before",
                  { meta: JSON.stringify(meta), pid, org, before: initial.metadata },
                ),
                1,
              );
            }
            copy(delivery);
            await add(tx, "core_audit_events", {
              event_id: newUlidId("evt"),
              event_type: event,
              resource_domain: "projects",
              org_id: org,
              project_id: pid,
              actor_id: crew.host.email,
              created_at: utcNowIso(),
              payload_json: JSON.stringify({ simulated: true, counts: additions, receipt: report.session }),
            });
            assert.deepEqual(await tx.queryAll("PRAGMA foreign_key_check"), []);
            assert.equal((await tx.queryOne("PRAGMA integrity_check"))?.integrity_check, "ok");
          });
        } catch (error) {
          for (const p of created) rmSync(p, { force: true });
          throw error;
        }
      }
      return { changed: install, pid, reviewed: ctx.reviewed(), summary: report.summary, cells: report.stats };
    } finally {
      await app.shutdown();
    }
  } finally {
    await db.close();
    rmSync(stage, { recursive: true, force: true });
  }
}
console.log(await main());
