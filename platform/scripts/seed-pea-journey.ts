// bun scripts/seed-pea-journey.ts .airalogy-data [archive-directory]
// Stage an independent retrospective project. No writes to existing user or lab rows.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { createApp, hashPassword, type ServerAppHandle } from "../apps/server/src/index.js";
import { Database, type SqlExecutor } from "../apps/server/src/db.js";
import { newUlidId, utcNowIso } from "../packages/plugin-sdk/src/types.js";

import { people, lab, type Author } from "./pea-letters/story.js";
import { chapters, project, protocolId, type Chapter } from "./pea-journey/chapters.js";
import { reading, threads, meetings, provenance, pedigrees } from "./pea-journey/lab.js";

type Row = Record<string, unknown>;
type Person = { id: string; name: string; role: string };
type FileInfo = { key: string; path: string; caption: string; sha256: string };
const now = utcNowIso(),
  by = people.host.email;
const orgSlug = lab.slug;
const prefix = newUlidId("g2p");
const root = resolve(process.argv[2] || "");
const archive = resolve(process.argv[3] || join(root, "archives/mendel-pea-2025"));
const catalog = JSON.parse(readFileSync(join(archive, "derived/app-files.json"), "utf8")) as FileInfo[];
const guides = chapters(archive);

async function identities(db: SqlExecutor, org: string) {
  const users = {} as Record<Author, Person>;
  for (const key of Object.keys(people) as Author[]) {
    const row = await db.queryOne(
      "SELECT u.user_id, COALESCE(m.member_name,u.display_name) AS member, m.role FROM core_org_memberships m JOIN core_users u ON m.user_id=u.user_id WHERE m.org_id=:org AND u.email=:email AND m.disabled_at IS NULL AND u.disabled_at IS NULL",
      { org, email: people[key].email },
    );
    assert(
      row &&
        typeof row.user_id === "string" &&
        typeof row.member === "string" &&
        typeof row.role === "string" &&
        row.role === (key === "host" ? "admin" : key === "mendel" ? "viewer" : "researcher"),
      "Expected the active teaching team in the pea genomics lab",
    );
    users[key] = { id: row.user_id, name: row.member, role: row.role };
  }
  return users;
}

function bundle(g: Chapter) {
  const field = Object.entries(g.columns);
  return {
    "protocol.aimd":
      [
        "# " + g.title,
        g.question,
        ...field.map(([key, label]) => label + "　{{" + key + "}}"),
        "---",
        provenance,
      ].join("\n\n") + "\n",
    "protocol.toml":
      [
        "[protocol]",
        'id = "' + protocolId(g.key) + '"',
        'version = "1.0.0"',
        'aimd_version = "2.0"',
        "title = " + JSON.stringify(g.title),
        ...field.map(
          ([key, label]) =>
            "\n[fields." +
            key +
            "]\nlabel = " +
            JSON.stringify(label) +
            (key === "matches" ? '\ntype = "integer"' : ""),
        ),
      ].join("\n") + "\n",
  };
}
const types: Record<string, string> = {
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".zip": "application/zip",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".pdf": "application/pdf",
  ".xml": "application/xml",
  ".jpg": "image/jpeg",
  ".bib": "text/plain",
  ".bundle": "application/octet-stream",
};
const courses = [
  { title: "第一幕 · 材料从哪里来", keys: ["start", "field", "passport", "map"] },
  { title: "第二幕 · 从一粒种子到 32 株例外", keys: ["classic", "pods", "family", "flower"] },
  { title: "第三幕 · 写给下一位读者", keys: ["traits", "hits", "review", "release"] },
];
const stamp = (day: string, hour = 8) => day + "T" + String(hour).padStart(2, "0") + ":00:00Z";
async function build(handle: ServerAppHandle, org: string, shared: Record<Author, Person>) {
  const { app, runtime } = handle;
  const { auth, db } = runtime;
  // Only the isolated staging database gets this temporary administrator login.
  const password = randomUUID();
  await db.execute(
    `INSERT INTO core_users (user_id,org_id,email,display_name,role,password_hash,created_at)
    VALUES (:id,:org,:email,:name,'admin',:hash,:now)`,
    { id: shared.host.id, org, email: by, name: shared.host.name, hash: hashPassword(password), now },
  );
  await auth.migrateMemberships();
  const login = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: by, password }),
  });
  assert(login.ok, "Temporary app login failed");
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  let seq = 0;
  let pid = "";
  async function command<T extends Row = Row>(operation: string, args: Row): Promise<T> {
    const payload = { request_key: prefix + "_" + ++seq, ...(pid ? { project_id: pid } : {}), ...args };
    const res = await app.request("/api/commands/" + operation, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = (await res.json()) as { status: string; result?: T; error?: unknown };
    assert(
      res.ok && body.status === "executed" && body.result,
      operation + " " + res.status + " " + JSON.stringify(body.error ?? body).slice(0, 1200),
    );
    return body.result;
  }
  pid = (await command<{ project_id: string }>("org.create_project", project)).project_id;
  assert(pid);
  await db.execute(
    "UPDATE core_project_principals SET display_name=:name WHERE project_id=:pid AND principal_id=:id",
    { name: shared.host.name, pid, id: shared.host.id },
  );

  for (const key of ["archives", "stats", "mendel"] as const) {
    const id = shared[key].id;
    await db.execute(
      `INSERT INTO core_project_principals (id,org_id,project_id,principal_id,principal_kind,display_name,
      stewardship,lineage_root,can_attest_facts_json,domain_overrides_json,direct_risk_ceiling,added_by,created_at)
      VALUES (:ppr,:org,:pid,:id,'human',:name,'participant',:line,'[]','{}',:ceiling,:by,:now)`,
      {
        ppr: newUlidId("ppr"),
        org,
        pid,
        id,
        name: shared[key].name,
        line: "lin_user_" + id,
        ceiling: key === "mendel" ? "none" : "low",
        by,
        now,
      },
    );
  }

  const sets: Record<string, { focus: string; snap: string; report: string }> = {};
  let total = 0;
  for (const g of guides) {
    const protocol_id = protocolId(g.key);
    const published = await command("protocols.publish", { files: bundle(g) });
    assert(published.ir_digest);
    const ids: string[] = [];
    for (let offset = 0; offset < g.rows.length; offset += 150) {
      const batch = g.rows.slice(offset, offset + 150);
      const payload = batch
        .map(({ date, ...data }) => {
          assert.deepEqual(Object.keys(data).sort(), Object.keys(g.columns).sort());
          return JSON.stringify({ data, performed_at: stamp(String(date ?? g.day)) });
        })
        .join("\n");
      const imported: { record_ids: string[] } = await command<{ record_ids: string[] }>("records.import_batch", {
        protocol_id,
        format: "jsonl",
        expected_ir_digest: published.ir_digest,
        lifecycle_state: "committed",
        capture_mode: "retrospective",
        performed_at: stamp(g.day),
        payload,
      });
      assert.equal(imported.record_ids.length, batch.length);
      ids.push(...imported.record_ids);
    }
    if (g.revision) {
      const { index, day, data, comment } = g.revision;
      const record_id = ids[index];
      assert(record_id);
      const previous = await db.queryOne(
        "SELECT revision_digest FROM core_record_revisions WHERE project_id=:pid AND record_id=:record_id AND revision=1",
        { pid, record_id },
      );
      assert(previous?.revision_digest);
      const revised = await command<{ record: { revision: number } }>("records.revise", {
        record_id,
        expected_ir_digest: published.ir_digest,
        expected_parent_revision_digest: previous.revision_digest,
        lifecycle_state: "committed",
        capture_mode: "retrospective",
        performed_at: stamp(day),
        data,
        comment,
      });
      assert.equal(revised.record.revision, 2);
      total++;
    }
    const { snapshot_id: snap } = await command<{ snapshot_id: string }>("records.create_snapshot", {
      protocol_id,
    });
    const items = await db.queryOne(
      "SELECT items_json FROM core_snapshots WHERE snapshot_id=:snap AND project_id=:pid",
      { snap, pid },
    );
    assert.equal(JSON.parse(String(items?.items_json)).length, ids.length);
    assert(ids[g.focus]);
    sets[g.key] = { snap, focus: ids[g.focus]!, report: "" };
    total += ids.length;
  }

  const assets: Record<string, string> = {};
  for (const f of catalog) {
    assert(!assets[f.key] && /^[\w./ -]+$/.test(f.path) && !f.path.includes("..") && !f.path.startsWith("/"));
    const bytes = readFileSync(join(archive, f.path));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), f.sha256, f.path);
    const ext = extname(f.path);
    const file = await runtime.artifacts.putBytes(bytes, {
      orgId: org,
      projectId: pid,
      filename: basename(f.path),
      mediaType: types[ext]!,
      uploadedBy: by,
    });
    assert(typeof file.artifact_id === "string" && file.sha256 === "sha256:" + f.sha256);
    assets[f.key] = file.artifact_id;
    const refs = guides.filter((g) => g.files.includes(f.key)).map((g) => sets[g.key]!.snap);
    await command("files.update_item", {
      artifact_id: file.artifact_id,
      caption: f.caption,
      triage_status: "linked",
      tags: ["MendelPeaG2P", f.path.split("/")[0]],
      source_kind:
        f.key === "paper"
          ? "manuscript"
          : ext === ".jpg"
            ? "photo"
            : [".xlsx", ".csv", ".tsv"].includes(ext)
              ? "dataset"
              : "document",
      linked_refs: refs.length ? refs : [sets.release!.snap],
    });
  }
  const files = (keys: string[]) =>
    keys.map((k) => {
      assert(assets[k], k);
      return assets[k]!;
    });
  const refs = (keys: string[]) => keys.flatMap((k) => [sets[k]!.focus, sets[k]!.report]);
  for (const [i, g] of guides.entries()) {
    const markdown = [
      g.question,
      ...g.discussion,
      "### 查回原件",
      ...g.files.map((k) => "• " + catalog.find((f) => f.key === k)!.caption),
      "本册快照共 " + g.rows.length + " 条记录。" + provenance,
    ].join("\n\n");
    const report = await command<{ analysis_run_id: string }>("analysis.save_report", {
      snapshot_id: sets[g.key]!.snap,
      title: String(i + 1).padStart(2, "0") + " · " + g.finding,
      markdown,
      report_date: g.day,
      artifact_ids: files(g.files),
    });
    assert(report.analysis_run_id);
    sets[g.key]!.report = report.analysis_run_id;
  }
  for (const note of reading) {
    await command("knowledge.add_note", {
      title: note.title,
      category: note.category,
      pinned: note.pinned ?? false,
      body: [...note.text, provenance].join("\n\n"),
      tags: ["教学复原", "论文精读"],
      maturity: "curated",
      linked_refs: refs(note.keys),
      artifact_ids: files(note.files),
      recorded_at: stamp("2025-04-23", note.pinned ? 14 : 13),
    });
  }
  for (const { subject, chapters: keys, messages } of threads) {
    let thread_id: string | undefined;
    for (const [i, [day, sender, recipient, body]] of messages.entries()) {
      const address = (k: Author) => people[k].name + " <" + people[k].email + ">";
      const sent_at = stamp(day, 7 + i);
      const msg = await command<{ thread_id: string }>("correspondence.record_inbound", {
        direction: "internal",
        thread_id,
        subject,
        sent_at,
        received_at: sent_at,
        from_addr: address(sender),
        to_addrs: [address(recipient)],
        body_text: body + "\n\n〔教学虚构 · 实验室内部通信〕",
        linked_refs: refs(keys),
      });
      thread_id = msg.thread_id;
    }
  }
  for (const [day, title, place, summary, decisions, keys] of meetings) {
    await command("meetings.create", {
      title,
      held_at: stamp(day),
      location: place + " · 虚拟研究组",
      attendees: [people.host.name, people.archives.name, people.stats.name],
      summary: summary + "\n\n" + provenance,
      decisions,
      linked_refs: refs(keys),
      artifact_ids: files([...new Set(keys.flatMap((k) => guides.find((g) => g.key === k)!.files.slice(0, 2)))]),
    });
  }
  for (const [code, title, a, b, generation, notes, key] of pedigrees) {
    await command("pedigree.create_plan", {
      code,
      title,
      parent_a_label: a,
      parent_b_label: b,
      generation,
      factor_label: title.split(" · ")[0],
      status: "completed",
      target_forward: 0,
      target_reciprocal: 0,
      notes:
        notes + " 仅据公开材料回顾性登记家系，顺序按表题，不推断授粉方向。教学复原。关联记录 " + sets[key]!.focus,
    });
  }
  for (const course of courses) {
    const nodes: Row[] = [];
    for (const [i, key] of course.keys.entries()) {
      const g = guides.find((t) => t.key === key)!;
      nodes.push(
        {
          kind: "protocol",
          id: key,
          title: g.title,
          protocol_id: protocolId(key),
          version: "1.0.0",
          ...(i ? { after: [{ from: course.keys[i - 1] + "_read" }] } : {}),
        },
        { kind: "analysis", id: key + "_read", title: g.finding, after: [{ from: key }] },
      );
    }
    const wf = await command("workflows.publish", { title: course.title, nodes });
    const run = await command("workflows.start", {
      workflow_id: wf.workflow_id,
      version: wf.version,
      label: "教学复原 · " + course.title,
    });
    for (const key of course.keys) {
      const { snap, focus } = sets[key]!;
      await command("workflows.complete", { run_id: run.run_id, node_id: key, record_id: focus });
      await command("workflows.complete", {
        run_id: run.run_id,
        node_id: key + "_read",
        snapshot_id: snap,
        note: guides.find((g) => g.key === key)!.discussion.at(-1),
      });
    }
  }
  const counts = {
    core_projects: 1,
    core_project_principals: 4,
    core_protocol_versions: guides.length,
    core_record_revisions: total,
    core_snapshots: guides.length,
    core_artifacts: catalog.length,
    plugin_files__items: catalog.length,
    plugin_knowledge__documents: reading.length,
    plugin_analysis__documents: guides.length,
    plugin_correspondence__threads: threads.length,
    plugin_correspondence__messages: threads.reduce((s, t) => s + t.messages.length, 0),
    plugin_meetings__documents: meetings.length,
    plugin_pedigree__cross_plans: pedigrees.length,
    plugin_workflows__workflow_definitions: courses.length,
    plugin_workflows__workflow_versions: courses.length,
    plugin_workflows__workflow_runs: courses.length,
    core_operations: seq,
    core_audit_events: seq,
  };
  return { pid, counts };
}

async function insert(tx: SqlExecutor, table: string, row: Row) {
  const keys = Object.keys(row);
  assert(keys.every((k) => /^[a-z][a-z_0-9]*$/.test(k)));
  const values = keys.map((k) => ":" + k);
  assert.equal(await tx.execute(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${values.join(",")})`, row), 1);
}

async function install(
  root: string,
  db: Database,
  stage: string,
  staged: SqlExecutor,
  pid: string,
  shared: Awaited<ReturnType<typeof identities>>,
  org: string,
  counts: Record<string, number>,
) {
  const created: string[] = [];
  const copy = (relative: string) => {
    const src = join(stage, "storage", relative);
    const dest = join(root, "storage", relative);
    if (!existsSync(dest)) {
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(src, dest, constants.COPYFILE_EXCL);
      created.push(dest);
    }
    assert(readFileSync(src).equals(readFileSync(dest)), "Existing file differs: " + relative);
  };
  try {
    await db.transaction(async (tx) => {
      assert.deepEqual(await identities(tx, org), shared);

      assert(!(await existing(tx, org)), "Project already exists");
      for (const [table, expected] of Object.entries(counts)) {
        const rows = await staged.queryAll("SELECT * FROM " + table + " WHERE org_id=:org", { org });
        assert.equal(rows.length, expected, table);
        for (const row of rows) {
          if (table === "core_projects") assert.equal(row.id, pid);
          else if (row.project_id != null || !["core_operations", "core_audit_events"].includes(table))
            assert.equal(row.project_id, pid);
          if (table === "core_operations") assert.equal(row.status, "executed");
          if (table === "plugin_correspondence__messages") assert.equal(row.direction, "internal");
          if (table === "plugin_workflows__workflow_runs") assert.equal(row.status, "completed");
          if (table === "core_record_revisions") assert.equal(row.lifecycle_state, "committed");
          if (table === "core_protocol_versions") {
            const guide = guides.find((g) => protocolId(g.key) === row.protocol_id);
            assert(guide && row.version === "1.0.0");
            assert.match(String(row.id), /^pver_[a-z0-9]{26}$/);
            const dir = join("protocols", String(row.id));
            assert.equal(row.source_bundle_dir, join(stage, "storage", dir));
            for (const f of ["protocol.aimd", "protocol.toml"]) copy(join(dir, f));
            row.source_bundle_dir = join(root, "storage", dir);
          }
          if (table === "core_artifacts") {
            const path = String(row.storage_rel_path);
            assert(/^[a-f0-9]{2}\/[a-f0-9]{64}$/.test(path));
            const bytes = readFileSync(join(stage, "storage", "blobs", path));
            assert.equal(row.sha256, "sha256:" + createHash("sha256").update(bytes).digest("hex"));
            copy(join("blobs", path));
          }
          assert(!JSON.stringify(row).includes(stage), "Staging path found in " + table);
          await insert(tx, table, row);
        }
      }
      await insert(tx, "core_audit_events", {
        event_id: newUlidId("evt"),
        event_type: "project.historical_reconstruction",
        resource_domain: "projects",
        org_id: org,
        project_id: pid,
        actor_id: by,
        created_at: utcNowIso(),
        payload_json: JSON.stringify({ slug: project.slug, project: project.name, simulated: true, counts }),
      });
    });
  } catch (error) {
    for (const path of created) rmSync(path, { force: true });
    throw error;
  }
}

function existing(db: SqlExecutor, org: string) {
  return db.queryOne("SELECT id FROM core_projects WHERE org_id=:org AND slug=:slug", {
    org,
    slug: project.slug,
  });
}

async function seed() {
  const path = join(root, "airalogy2.db");
  assert(
    process.argv[2] && existsSync(path) && existsSync(join(root, "storage")),
    "Pass the existing workspace data directory",
  );
  const target = new Database(path);
  try {
    const labRow = await target.queryOne("SELECT id FROM core_organizations WHERE slug=:orgSlug", { orgSlug });
    assert(labRow && typeof labRow.id === "string", "Install the pea genomics teaching lab first");
    const org = labRow.id;
    const present = await existing(target, org);
    if (present) return { existing: present.id, changed: false };
    const shared = await identities(target, org);
    const stage = mkdtempSync(join(tmpdir(), "pea-study-"));
    try {
      const handle = createApp(
        {
          databaseUrl: join(stage, "temp.db"),
          storageDir: join(stage, "storage"),
          defaultOrgId: org,
          defaultOrgName: lab.name,
          authRequired: true,
        },
        { autoDiscoverPlugins: true },
      );
      try {
        await handle.startup();
        const { pid, counts } = await build(handle, org, shared);
        await install(root, target, stage, handle.runtime.db, pid, shared, org, counts);
        return { pid, org, changed: true, counts };
      } finally {
        await handle.shutdown();
      }
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  } finally {
    await target.close();
  }
}
console.log(await seed());
