// bun scripts/seed-pea-letters.ts .airalogy-data
// Build in a disposable local app, then install only the new lab in one SQLite transaction.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createApp, hashPassword, type ServerAppHandle } from "../apps/server/src/index.js";
import { Database, type SqlExecutor } from "../apps/server/src/db.js";
import { newUlidId, utcNowIso } from "../packages/plugin-sdk/src/types.js";
import {
  guides,
  lab,
  letters,
  newRows,
  notes,
  oldRows,
  people,
  project,
  reports,
  type Author,
} from "./pea-letters/story.js";

type Row = Record<string, unknown>;
const org = newUlidId("org");
const now = utcNowIso();
const by = people.host.email;
const nameOf = (key: Author) =>
  key === "mendel" ? people[key].name : people[key].name + "（" + people[key].title + "）";

async function identities(db: SqlExecutor) {
  const ids: string[] = [];
  for (const email of [by, people.mendel.email]) {
    const row = await db.queryOne(
      `SELECT u.user_id, m.role FROM core_org_memberships m JOIN core_users u ON u.user_id=m.user_id
       JOIN core_organizations o ON o.id=m.org_id WHERE o.slug='mendel-genetics'
       AND u.email=:email AND u.disabled_at IS NULL AND m.disabled_at IS NULL`,
      { email },
    );
    assert(
      row && typeof row.user_id === "string" && row.role === (email === by ? "admin" : "researcher"),
      "Expected the existing Mendel teaching lab and its two active accounts.",
    );
    ids.push(row.user_id);
  }
  return { host: ids[0]!, mendel: ids[1]! };
}

function bundle(g: (typeof guides)[number]) {
  const fields = Object.entries(g.fields).map(([key, label]) => {
    const integer = key.endsWith("_count") || key === "total";
    return (
      "[fields." +
      key +
      "]\nlabel = " +
      JSON.stringify(label) +
      (integer ? '\ntype = "integer"\n[fields.' + key + ".params]\nmin = 0" : "")
    );
  });
  const calc =
    g.id === guides[0]!.id
      ? `
[[assigners]]
id = "sum_counts"
scope = "record"
trigger_mode = "auto_readonly"
outputs = ["total"]
runtime = "expr-v1"
expr = "first_count + second_count"
`
      : "";
  return {
    "protocol.aimd": "# " + g.title + "\n\n" + g.text + "\n",
    "protocol.toml": `[protocol]
id = "${g.id}"
version = "1.0.0"
aimd_version = "2.0"
title = "${g.title}"

${fields.join("\n\n")}
${calc}`,
  };
}

function csv(rows: (string | number)[][]) {
  return (
    "\uFEFF" +
    rows
      .map((row) => row.map((v) => (typeof v === "number" ? v : '"' + v.replaceAll('"', '""') + '"')).join(","))
      .join("\r\n") +
    "\r\n"
  );
}

async function build(handle: ServerAppHandle, shared: Awaited<ReturnType<typeof identities>>) {
  const { app, runtime } = handle;
  const { db, auth } = runtime;
  // Only the isolated staging database gets this temporary administrator login.
  const password = randomUUID();
  await db.execute(
    `INSERT INTO core_users (user_id,org_id,email,display_name,role,password_hash,created_at)
    VALUES (:id,:org,:email,:name,'admin',:hash,:now)`,
    { id: shared.host, org, email: by, name: nameOf("host"), hash: hashPassword(password), now },
  );
  await auth.migrateMemberships();
  await db.execute("UPDATE core_organizations SET slug=:slug,example_intro=:intro WHERE id=:org", {
    slug: lab.slug,
    intro: lab.intro,
    org,
  });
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
    const payload = { request_key: org + "_" + ++seq, ...(pid ? { project_id: pid } : {}), ...args };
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
    { name: nameOf("host"), pid, id: shared.host },
  );
  await db.execute("UPDATE core_org_memberships SET member_name=:name WHERE user_id=:id AND org_id=:org", {
    name: nameOf("host"),
    id: shared.host,
    org,
  });
  for (const key of ["archives", "stats", "mendel"] as const) {
    const id =
      key === "mendel"
        ? shared.mendel
        : (
            await auth.createUserByAdmin({
              email: people[key].email,
              displayName: nameOf(key),
              role: "researcher",
              password: randomUUID(),
            })
          ).user_id;
    if (key === "mendel") {
      await db.execute(
        `INSERT INTO core_org_memberships (org_id,user_id,role,member_name,created_at)
        VALUES (:org,:id,'viewer',:name,:now)`,
        { org, id, name: nameOf(key), now },
      );
    }
    await db.execute(
      `INSERT INTO core_project_principals (id,org_id,project_id,principal_id,principal_kind,display_name,
      stewardship,lineage_root,can_attest_facts_json,domain_overrides_json,direct_risk_ceiling,added_by,created_at)
      VALUES (:ppr,:org,:pid,:id,'human',:name,'participant',:line,'[]','{}',:ceiling,:by,:now)`,
      {
        ppr: newUlidId("ppr"),
        org,
        pid,
        id,
        name: nameOf(key),
        line: "lin_user_" + id,
        ceiling: key === "mendel" ? "none" : "low",
        by,
        now,
      },
    );
  }

  const data = [
    csv([
      ["试验", "单位", "第一类", "数量一", "第二类", "数量二", "合计", "孟德尔论文英译本"],
      ...oldRows.map((r) => [
        r.title,
        r.unit,
        r.first,
        r.first_count,
        r.second,
        r.second_count,
        r.first_count + r.second_count,
        r.source,
      ]),
    ]),
    csv([
      ["证据卡", "材料或图表", "关键读数", "论文报告", "解释边界", "Feng 等 2025 公开全文"],
      ...newRows.map((r) => [r.title, r.scope, r.finding, r.observation, r.limit, r.source]),
    ]),
  ];
  const sets: { ids: string[]; snap: string; file: string; report: string }[] = [];
  for (const [i, guide] of guides.entries()) {
    const protocol_id = guide.id;
    const published = await command("protocols.publish", { files: bundle(guide) });
    assert(published.ir_digest);
    const day = ["24", "27", "28"][i]!;
    const imported = await command<{ record_ids: string[] }>("records.import_batch", {
      protocol_id,
      format: "jsonl",
      expected_ir_digest: published.ir_digest,
      lifecycle_state: "committed",
      capture_mode: "retrospective",
      performed_at: "2025-04-" + day + "T08:00:00Z",
      payload: guide.rows.map((row) => JSON.stringify({ data: row })).join("\n"),
    });
    assert.equal(imported.record_ids.length, guide.rows.length);
    const report = reports[i];
    if (!report) continue;
    const { snapshot_id: snap } = await command<{ snapshot_id: string }>("records.create_snapshot", {
      protocol_id,
    });
    const file = await runtime.artifacts.putBytes(new TextEncoder().encode(data[i]!), {
      filename: i === 0 ? "mendel-1866-counts.csv" : "feng-2025-evidence.csv",
      mediaType: "text/csv",
      orgId: org,
      projectId: pid,
      uploadedBy: by,
    });
    assert(typeof file.artifact_id === "string");
    await command("files.update_item", {
      artifact_id: file.artifact_id,
      source_kind: "dataset",
      triage_status: "linked",
      caption: i === 0 ? "孟德尔七项公开计数 · 注意粒和株的区别" : "Feng 等（2025）六张证据卡 · 论文摘要整理",
      captured_at: report.date + "T08:00:00Z",
      tags: ["课堂整理", i === 0 ? "1866" : "2025"],
      linked_refs: [snap],
    });
    const saved = await command<{ analysis_run_id: string }>("analysis.save_report", {
      snapshot_id: snap,
      title: report.title,
      markdown: report.markdown,
      report_date: report.date,
      artifact_ids: [file.artifact_id],
    });
    sets.push({ ids: imported.record_ids, snap, file: file.artifact_id, report: saved.analysis_run_id });
  }
  const [old, modern] = [sets[0]!, sets[1]!];
  const note = async (
    title: string,
    body: string,
    category: string,
    tags: string[],
    refs: string[],
    pinned = false,
  ) =>
    (
      await command<{ note_id: string }>("knowledge.add_note", {
        title,
        body,
        category,
        tags,
        pinned,
        maturity: "curated",
        linked_refs: refs,
        recorded_at: "2025-04-28T08:00:00Z",
      })
    ).note_id;
  const bibliography = await note(
    "论文与数据出处",
    notes.sources,
    "literature",
    ["原文", "种质资源"],
    [old.file, modern.file],
  );
  const archive = await note(
    "C-06 的三株与论文里的 32 株",
    notes.archive,
    "observation",
    ["V14", "档案辨读"],
    [old.snap, modern.snap],
  );
  const pods = await note(
    "七对性状对照表 · 荚色、荚形与花的位置",
    notes.pods,
    "literature",
    ["Gp", "P", "V", "Fa"],
    [bibliography, modern.report],
  );
  const guide = await note(
    "从这里开始 · 给孟德尔的回信",
    notes.opening,
    "methodology",
    ["导读", "教学虚构"],
    [archive, pods, bibliography, old.report, modern.report],
    true,
  );

  const links = {
    archive: [archive, old.snap],
    pods: [pods, modern.report],
    flowers: [guide, old.report, modern.report],
  };
  for (const thread of letters) {
    let threadId: string | undefined;
    for (const [sent_at, from, to, text] of thread.messages) {
      const result = await command<{ thread_id: string }>("correspondence.record_inbound", {
        direction: "internal",
        thread_id: threadId,
        subject: thread.subject,
        sent_at,
        received_at: sent_at,
        from_addr: people[from].name + " <" + people[from].email + ">",
        to_addrs: [people[to].name + " <" + people[to].email + ">"],
        body_text: text + "\n\n〔教学虚构 · 跨时空通信，日期为课堂编排〕",
        linked_refs: links[thread.refs],
      });
      threadId = result.thread_id;
    }
  }
  for (const meeting of [
    {
      title: "谁在数种子，谁在数植株？",
      held_at: "2025-04-24T06:00:00Z",
      summary:
        "杜若把七项试验抄在一张长纸上。林砚准备写总计，才发现头两行的单位变了。大家又把豆荚和子叶的两种黄色分开。",
      decisions: ["保留原始计数单位，取消跨行总计。", "C-06 的标签沿用旧项目编号。"],
      linked_refs: [archive, old.report],
    },
    {
      title: "32 株例外应该记在哪一栏？",
      held_at: "2025-04-28T06:00:00Z",
      summary:
        "沈知遥读了布尔诺的回信。林砚解释了 397 的范围，杜若提议给轻微的茎顶变化留一栏。学生可以打开 Protocols 的第三份表续写。",
      decisions: [
        "把 8.06% 标为该组合在受评群体中的占比。",
        "Mfa 保留为修饰位点，不在标签上填入未经确认的基因名。",
      ],
      linked_refs: [modern.report, guide],
    },
  ])
    await command("meetings.create", {
      ...meeting,
      attendees: ["沈知遥", "林砚", "杜若"],
      location: "深圳 · 读书课（虚构）",
    });

  const steps = [
    {
      id: "history",
      title: "抄录第六项的两个数",
      kind: "protocol",
      protocol_id: guides[0]!.id,
      version: "1.0.0",
    },
    {
      id: "exception",
      title: "找出 32 株所在的家系",
      kind: "protocol",
      protocol_id: guides[1]!.id,
      version: "1.0.0",
    },
    { id: "verify", title: "核对现代论文摘记的快照", kind: "analysis", after: [{ from: "exception" }] },
    {
      id: "letter",
      title: "在回信中区分观察和推断",
      kind: "protocol",
      protocol_id: guides[2]!.id,
      version: "1.0.0",
      after: [{ from: "history" }, { from: "verify" }],
    },
  ];
  const wf = await command("workflows.publish", { title: "两张计数表，一封回信", nodes: steps });
  const run = await command("workflows.start", {
    workflow_id: wf.workflow_id,
    version: wf.version,
    label: "课堂示范 · 核对分母",
  });
  const student = await db.queryOne(
    "SELECT record_id FROM core_record_revisions WHERE project_id=:pid AND protocol_id=:id",
    { pid, id: guides[2]!.id },
  );
  for (const args of [
    { node_id: "history", record_id: old.ids[5] },
    { node_id: "exception", record_id: modern.ids[4] },
    { node_id: "verify", snapshot_id: modern.snap, note: "397 是整个受评群体。32 是其中一种不一致的组合。" },
    { node_id: "letter", record_id: student?.record_id },
  ])
    await command("workflows.complete", { run_id: run.run_id, ...args });
  return pid;
}

// No existing lab rows, login sessions, settings, tokens or secrets are migrated.
const counts = {
  core_organizations: 1,
  core_users: 2,
  core_org_memberships: 4,
  core_projects: 1,
  core_project_principals: 4,
  core_protocol_versions: guides.length,
  core_record_revisions: guides.reduce((n, g) => n + g.rows.length, 0),
  core_snapshots: reports.length,
  core_artifacts: reports.length,
  plugin_files__items: reports.length,
  plugin_knowledge__documents: Object.keys(notes).length,
  plugin_analysis__documents: reports.length,
  plugin_correspondence__threads: letters.length,
  plugin_correspondence__messages: letters.reduce((n, t) => n + t.messages.length, 0),
  plugin_meetings__documents: 2,
  plugin_workflows__workflow_definitions: 1,
  plugin_workflows__workflow_versions: 1,
  plugin_workflows__workflow_runs: 1,
  core_operations: 33,
  core_audit_events: 33,
};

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
      assert.deepEqual(await identities(tx), shared);
      assert(
        !(await tx.queryOne("SELECT id FROM core_organizations WHERE slug=:slug OR id=:org", {
          slug: lab.slug,
          org,
        })),
      );
      for (const [table, expected] of Object.entries(counts)) {
        const scope = table === "core_organizations" ? "id=:org" : "org_id=:org";
        const skip = table === "core_users" ? " AND user_id<>:admin" : "";
        const rows = await staged.queryAll("SELECT * FROM " + table + " WHERE " + scope + skip, {
          org,
          admin: shared.host,
        });
        assert.equal(rows.length, expected, table);
        for (const row of rows) {
          if (row.project_id != null) assert.equal(row.project_id, pid);
          if (table === "core_users") {
            assert(
              [people.archives.email, people.stats.email].includes(String(row.email)) &&
                row.role === "researcher",
            );
          }
          if (table === "core_operations") assert.equal(row.status, "executed");
          if (table === "plugin_correspondence__messages") assert.equal(row.direction, "internal");
          if (table === "plugin_workflows__workflow_runs") assert.equal(row.status, "completed");
          if (table === "core_record_revisions") assert.equal(row.lifecycle_state, "committed");
          if (table === "core_protocol_versions") {
            const guide = guides.find((g) => g.id === row.protocol_id);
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
        event_type: "org.teaching_example_imported",
        resource_domain: "org",
        org_id: org,
        project_id: pid,
        actor_id: by,
        created_at: utcNowIso(),
        payload_json: JSON.stringify({ slug: lab.slug, project: project.name, simulated: true, counts }),
      });
    });
  } catch (error) {
    for (const path of created) rmSync(path, { force: true });
    throw error;
  }
}

async function seed(root: string) {
  const path = join(root, "airalogy2.db");
  assert(existsSync(path) && existsSync(join(root, "storage")), "Expected existing SQLite workspace");
  const target = new Database(path);
  try {
    const existing = await target.queryOne("SELECT id FROM core_organizations WHERE slug=:slug", {
      slug: lab.slug,
    });
    if (existing) return { existing: existing.id, changed: false };
    const shared = await identities(target);
    const stage = mkdtempSync(join(tmpdir(), "airalogy-pea-letters-"));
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
        const pid = await build(handle, shared);
        await install(root, target, stage, handle.runtime.db, pid, shared);
        return { org, pid, changed: true, counts };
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
assert(process.argv.length === 3 && process.argv[2], "Pass the existing workspace data directory");
console.log(await seed(resolve(process.argv[2])));
