// bun scripts/seed-mendel-lab.ts .airalogy-data
// Add missing local names to a previously seeded lab by appending --names-only.
// One-time, local SQLite import of the Pisum study and selected background notes.
// Run after building the workspace. No external services or agent requests.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { Database, type SqlExecutor } from "../apps/server/src/db.js";
import { newUlidId, utcNowIso } from "../packages/plugin-sdk/src/types.js";
import {
  computeProtocolIrDigest, computeRecordContentDigest, computeRecordRevisionDigest,
  sha256Jcs, validateRecordEnvelope,
} from "../packages/spec/dist/index.js";

const sourceOrg = "org_demo_lab";
const slug = "mendel-genetics";
const owner = "admin@demo.lab";
// The four people in the simulated 1854 kickoff. The administrator plays the abbot.
const memberNames = new Map([
  [owner, "Cyrill Napp（西里尔·纳普院长）"],
  ["mendel@st-thomas.brno", "Gregor Mendel（格雷戈尔·孟德尔）"],
  ["maresch@st-thomas.brno", "Joseph Maresch（园丁约瑟夫·马雷施）"],
  ["lindenthal@st-thomas.brno", "Joseph Lindenthal（约瑟夫·林登塔尔修士）"],
]);
const example = {
  source: "pisum_1854_1856_director_s_cut", slug: "pisum_study",
  name: "孟德尔豌豆实验（1854–1856）",
  description: "从 34 个豌豆品种中筛出 22 个稳定品系，追踪 1856 年的 42 次杂交和首批收获。",
  guide: [
    "### 为什么先筛选，再杂交？",
    "从 Knowledge 中的选材标准（Three Rules）、筛选计划（Screening Plan）和虫害观察（Field Pest Watch）读起。哪些性状稳定？怎样排除外来花粉的干扰？后代能否保持正常的育性？",
    "### 34 个品种中，为什么留下 22 个？",
    "打开 Analysis 中的两季筛选报告，沿数据快照回到 Records。找到 V14 的异常记录，在 Spatial Map 上对照 C-06 和 Q-01，再到 Protocols 比较两版筛选表，找出新增的观察项。",
    "### 42 次杂交是怎样记录的？",
    "在 Pedigree 查看正交和反交，在 Files 对照图稿，再读第二份阶段报告。对照 Records 中的杂交和收获记录，区分已经观察到的结果与仍需验证的推测。",
  ].join("\n\n"),
};
// The alternate simulation has different observations and verdicts. Only reuse its standalone methods.
const readingTitles = new Set([
  "Selection Criteria for Experimental Plants (Three Rules)",
  "Bouche 47-Variety Framework & 34-Variety Screening Plan",
  "Field Pest Watch: Bruchus pisi (Pea Weevil)",
]);

// Explicit allowlist. No agents, transfers, correspondence, pending actions, credentials or grants.
const tables: Array<[string, string[], string?]> = [
  ["core_project_principals", ["id"]],
  ["core_protocol_versions", ["id"]],
  ["core_artifacts", ["artifact_id"]],
  ["core_record_revisions", ["id", "record_id"], "lifecycle_state = 'committed'"],
  ["core_snapshots", ["snapshot_id"]],
  ["plugin_analysis__documents", ["id", "doc_id"], "collection IN ('analysis_runs', 'trait_panels')"],
  ["plugin_knowledge__documents", ["id", "doc_id"], "collection = 'notes'"],
  ["plugin_meetings__documents", ["id", "doc_id"]],
  ["plugin_inventory__stock_items", ["item_id"]],
  ["plugin_inventory__stock_events", ["event_id"]],
  ["plugin_measure__telemetry_series", ["series_id"]],
  ["plugin_measure__telemetry_readings", ["reading_id"]],
  ["plugin_spatial_layout__zones", ["zone_id"]],
  ["plugin_spatial_layout__slots", ["slot_id"]],
  ["plugin_pedigree__cross_plans", ["plan_id"]],
  ["plugin_pedigree__cross_events", ["cross_id"]],
  ["plugin_files__items", []],
  ["plugin_timeline__scheduled_runs", ["schedule_id"], "status = 'completed'"],
];

type Row = Record<string, unknown>;
async function insert(tx: SqlExecutor, table: string, row: Row) {
  const fields = Object.keys(row);
  assert(fields.every((k) => /^[a-z_][a-z_0-9]*$/.test(k)));
  await tx.execute(`INSERT INTO ${table} (${fields.join(",")}) VALUES (${fields.map(k => ":" + k).join(",")})`, row);
}

const root = process.argv[2];
assert(root, "Pass the directory containing airalogy2.db and storage/");
const dbFile = resolve(root, "airalogy2.db");
const storage = resolve(root, "storage");
assert(existsSync(dbFile) && existsSync(join(storage, "protocols")), "Missing source data");
const db = new Database(dbFile);
const createdDirs: string[] = [];
const now = utcNowIso();
const orgId = newUlidId("org");
const members = new Map<string, string>();

async function fillMemberNames(tx: SqlExecutor) {
  const lab = await tx.queryOne("SELECT id FROM core_organizations WHERE slug = :slug", { slug });
  assert(lab && lab.id !== sourceOrg, "Missing Mendel teaching lab");
  let memberships = 0;
  let principals = 0;
  for (const [email, name] of memberNames) {
    const member = await tx.queryOne(
      `SELECT u.user_id, u.display_name, m.member_name FROM core_org_memberships m
       JOIN core_users u ON u.user_id = m.user_id
       WHERE m.org_id = :org AND u.email = :email AND u.org_id = :source`,
      { org: lab.id, email, source: sourceOrg },
    );
    assert(member, "Missing teaching member " + email);
    if (member.member_name != null) continue;
    const params = { org: lab.id, uid: member.user_id, name };
    memberships += await tx.execute(
      `UPDATE core_org_memberships SET member_name = :name
       WHERE org_id = :org AND user_id = :uid AND member_name IS NULL`, params,
    );
    principals += await tx.execute(
      `UPDATE core_project_principals SET display_name = :name
       WHERE org_id = :org AND principal_id = :uid AND principal_kind = 'human'
         AND project_id IN (SELECT id FROM core_projects WHERE org_id = :org AND slug = :slug)
         AND display_name IN (:email, :original)`,
      { ...params, slug: example.slug, email, original: member.display_name },
    );
  }
  return { memberships, principals };
}

async function copyProject(tx: SqlExecutor) {
  const project = await tx.queryOne("SELECT * FROM core_projects WHERE org_id = :org AND slug = :slug", {
    org: sourceOrg, slug: example.source,
  });
  assert(project, "Missing " + example.source);
  const projectId = newUlidId("proj");
  const remap = new Map([[sourceOrg, orgId], [String(project.id), projectId]]);
  const sets = new Map<string, Row[]>();
  const readingIds: string[] = [];
  for (const [table, fields, filter] of tables) {
    const rows = await tx.queryAll(
      `SELECT * FROM ${table} WHERE org_id = :org AND project_id = :project${filter ? " AND " + filter : ""} ORDER BY 1`,
      { org: sourceOrg, project: project.id },
    );
    if (table === "plugin_knowledge__documents") {
      const notes = await tx.queryAll(
        `SELECT d.* FROM plugin_knowledge__documents d JOIN core_projects p ON p.id = d.project_id
         WHERE p.org_id = :org AND d.org_id = :org AND p.slug = :slug AND d.collection = 'notes'`,
        { org: sourceOrg, slug: "pisum_1854_1856_pure_line_screening" },
      );
      const selected = new Set<string>();
      for (const note of notes) {
        const doc = JSON.parse(String(note.document_json));
        if (!readingTitles.has(doc.title) || doc.archived) continue;
        assert(!selected.has(doc.title), "Duplicate teaching note: " + doc.title);
        assert(doc.category === "methodology" && !doc.linked_refs?.length);
        assert(doc.project_id === note.project_id && doc.note_id === note.doc_id);
        selected.add(doc.title);
        readingIds.push(String(note.doc_id));
        rows.push({ ...note, project_id: project.id, document_json: JSON.stringify({ ...doc, project_id: project.id }) });
      }
      assert.equal(selected.size, readingTitles.size, "Missing background notes for the teaching guide");
    }
    sets.set(table, rows);
    for (const row of rows) {
      for (const field of fields) {
        const old = String(row[field]);
        assert(/^[a-z]+_[a-z0-9]{26}$/.test(old), "Unexpected ID in " + table);
        if (!remap.has(old)) remap.set(old, newUlidId(old.split("_")[0]));
      }
    }
  }
  const rewrite = (value: string) => value.replace(/org_demo_lab|[a-z]+_[a-z0-9]{26}|sha256:[a-f0-9]{64}/g,
    key => remap.get(key) ?? key);
  await insert(tx, "core_projects", {
    id: projectId, org_id: orgId, name: example.name, slug: example.slug, description: example.description,
    created_at: now, visibility: "open", direct_risk_ceiling: "medium", restricted_protocols_json: "[]",
    metadata_json: JSON.stringify({
      start_date: "1854-01-28", target_end_date: "1856-05-15",
      location: "St. Thomas’s Abbey, Brünn", workspace_profile: "wet_lab",
    }),
  });
  const bundleRoot = join(storage, "protocols", projectId);
  mkdirSync(bundleRoot);
  createdDirs.push(bundleRoot);
  const records = new Map<string, Row>();
  const snapshots = new Map<string, string>();
  let reports = 0;
  for (const [table, rows] of sets) {
    for (const src of rows) {
      const row: Row = Object.fromEntries(Object.entries(src).map(([key, v]) =>
        [key, typeof v === "string" ? rewrite(v) : v]));
      assert(row.org_id === orgId && row.project_id === projectId);
      if (table === "core_project_principals") {
        const name = members.get(String(row.principal_id));
        assert(name, "Unexpected principal in sample project");
        row.display_name = name;
      } else if (table === "core_protocol_versions") {
        assert.equal(computeProtocolIrDigest(JSON.parse(String(src.ir_json))), src.ir_digest);
        assert.equal(src.ir_json, row.ir_json);
        const id = String(src.protocol_id);
        const version = String(src.version);
        assert(/^pisum\.[a-z0-9-]+$/.test(id) && /^\d+\.\d+\.\d+$/.test(version));
        const dir = join(bundleRoot, id, version);
        mkdirSync(dir, { recursive: true });
        const current = join(storage, "protocols", String(src.id));
        const source = src.source_bundle_dir === current ? current : join(storage, "protocols", String(project.id), id, version);
        for (const file of ["protocol.aimd", "protocol.toml"]) {
          copyFileSync(join(source, file), join(dir, file));
        }
        row.source_bundle_dir = dir;
      } else if (table === "core_artifacts") {
        const rel = String(src.storage_rel_path);
        assert(/^[a-f0-9]{2}\/[a-f0-9]{64}$/.test(rel));
        const bytes = readFileSync(join(storage, "blobs", rel));
        assert.equal(bytes.length, src.size_bytes);
        assert.equal("sha256:" + createHash("sha256").update(bytes).digest("hex"), src.sha256);
      } else if (table === "core_record_revisions") {
        const original = JSON.parse(String(src.envelope_json));
        assert.deepEqual(validateRecordEnvelope(original), []);
        assert.equal(original.integrity.content_digest, src.content_digest);
        assert.equal(original.integrity.revision_digest, src.revision_digest);
        const env = JSON.parse(String(row.envelope_json));
        // Import the committed state as a fresh root, without the source lab's draft history.
        assert(!records.has(env.record_id), "Multiple committed revisions require an explicit snapshot selection");
        env.revision = 1;
        env.audit = { ...env.audit, operation_id: null, source_channel: "import", parent_revision_digest: null,
          comment: "Mendel teaching collection · imported from committed revision " + src.revision };
        const content = computeRecordContentDigest(env);
        const revision = computeRecordRevisionDigest(env, content);
        env.integrity = { ...env.integrity, content_digest: content, revision_digest: revision };
        assert.deepEqual(validateRecordEnvelope(env), []);
        remap.set(String(src.content_digest), content);
        remap.set(String(src.revision_digest), revision);
        records.set(env.record_id, { record_id: env.record_id, revision: 1, content_digest: content, revision_digest: revision });
        Object.assign(row, records.get(env.record_id), { parent_revision_digest: null, envelope_json: JSON.stringify(env) });
      } else if (table === "core_snapshots") {
        const original = JSON.parse(String(src.items_json)) as Row[];
        assert.equal(sha256Jcs({ project_id: project.id, protocol_id: src.protocol_id, items: original }), src.snapshot_digest);
        const items = original.map(item => {
          const rec = records.get(rewrite(String(item.record_id)));
          assert(rec && rec.revision_digest === rewrite(String(item.revision_digest)));
          return rec;
        });
        row.items_json = JSON.stringify(items);
        const digest = sha256Jcs({ project_id: projectId, protocol_id: row.protocol_id, items });
        row.snapshot_digest = digest;
        remap.set(String(src.snapshot_digest), digest);
        snapshots.set(String(row.snapshot_id), digest);
      } else if (table === "plugin_analysis__documents" && src.collection === "analysis_runs") {
        const doc = JSON.parse(String(row.document_json));
        const { project_id, snapshot_id, snapshot_digest, title, markdown, attachments } = doc;
        assert.equal(snapshots.get(snapshot_id), snapshot_digest);
        doc.content_digest = sha256Jcs({ project_id, snapshot_id, snapshot_digest, title, markdown, attachments });
        doc.operation_id = null;
        row.document_json = JSON.stringify(doc);
        reports++;
      }
      assert(!/(?:aira2_|#pass=|Bearer\s|\bsk-[a-zA-Z0-9]{16,})/i.test(JSON.stringify(row)), "Review private reference in " + table);
      await insert(tx, table, row);
    }
  }

  const noteId = newUlidId("knw");
  const doc = {
    note_id: noteId, project_id: projectId, title: "导读 · " + example.name,
    body: example.guide + "\n\n本实验室是历史情境的教学模拟。日期、人物及数据用于演示科研记录管理，不作为历史原始档案引用。",
    category: "methodology", maturity: "curated", pinned: true, archived: false, revision: 1,
    tags: ["导读"], linked_refs: [...readingIds.map(rewrite), ...snapshots.keys()], claims: [], materials: [],
    created_by: owner, updated_by: owner, created_at: now, updated_at: now,
    history: [{ revision: 1, action: "created", at: now, by: owner, note: "" }],
  };
  await insert(tx, "plugin_knowledge__documents", {
    id: newUlidId("pdoc"), collection: "notes", doc_id: noteId, org_id: orgId, project_id: projectId,
    document_json: JSON.stringify(doc), created_at: now, updated_at: now,
  });
  const summary = { project: example.name, records: records.size, reports, snapshots: snapshots.size,
    files: sets.get("core_artifacts")?.length, versions: sets.get("core_protocol_versions")?.length };
  await insert(tx, "core_audit_events", {
    event_id: newUlidId("evt"), org_id: orgId, project_id: projectId, event_type: "project.example_imported",
    actor_id: owner, resource_domain: "projects", operation_id: null, payload_json: JSON.stringify(summary), created_at: now,
  });
  return summary;
}

try {
  await db.init();
  const result = await db.transaction(async tx => {
    if (process.argv.includes("--names-only")) return fillMemberNames(tx);
    if (await tx.queryOne("SELECT id FROM core_organizations WHERE slug = :slug", { slug })) {
      return "Mendel lab already present. No projects changed.";
    }
    await insert(tx, "core_organizations", {
      id: orgId, slug, name: "Mendel Genetics Lab", created_at: now,
      example_intro: "布尔诺圣托马斯修道院的豌豆实验教学模拟。打开 Knowledge 中的置顶导读，从纯系筛选读到首批杂交与收获。",
    });
    for (const [email, name] of memberNames) {
      const user = await tx.queryOne("SELECT user_id, role FROM core_users WHERE email = :email AND org_id = :org AND disabled_at IS NULL",
        { email, org: sourceOrg });
      const role = email === owner ? "admin" : "researcher";
      assert(user && user.role === role, "Missing demo " + role);
      members.set(String(user.user_id), name);
      await insert(tx, "core_org_memberships", { org_id: orgId, user_id: user.user_id, role, member_name: name, created_at: now });
    }
    return copyProject(tx);
  });
  console.log(result);
} catch (error) {
  for (const dir of createdDirs) rmSync(dir, { recursive: true, force: true });
  throw error;
} finally {
  await db.close();
}
