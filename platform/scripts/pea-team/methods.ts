import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { constants, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { sourceArchive } from "./registers.js";
import type { Context, Row } from "./session.js";
import { crew, type Scientist } from "./story.js";
import { observations } from "./observations.js";

const notebooks = [
  "01-passport",
  "02-plant",
  "03-pod",
  "04-seed",
  "05-reading",
  "06-family",
  "07-denominator",
  "08-handoff",
  "09-locus",
] as const;
type Notebook = (typeof notebooks)[number];
const examples = 22,
  operations = notebooks.length + examples + 2;
export const methodAdditions: Record<string, number> = {
  core_reference_datasets: 27,
  core_protocol_versions: notebooks.length,
  core_record_revisions: examples,
  plugin_workflows__workflow_definitions: 1,
  plugin_workflows__workflow_versions: 1,
  plugin_knowledge__documents: 1,
  core_operations: operations,
  core_audit_events: operations,
};
type RecordLink = { type_uri: "airalogy.core/record-ref"; record_id: string; revision: number };
type Source = { data: Record<string, string>; ref: RecordLink };
type FileLink = { type_uri: "airalogy.core/file-ref"; artifact_id: string; sha256: string; media_type: string };
export type Study = {
  file: (key: string) => FileLink;
  csv: ReturnType<typeof sourceArchive>["csv"];
  book: (key: string) => Source[];
  row: (key: string, title: string) => Source;
  run: (
    book: Notebook,
    who: Scientist,
    at: string,
    data: Row,
    checks: Record<string, string>,
    expected: Row,
  ) => Promise<RecordLink>;
};
const ref = (record_id: string, revision = 1): RecordLink => ({
  type_uri: "airalogy.core/record-ref",
  record_id,
  revision,
});
const protocol = (key: Notebook) => "pea.study-" + key;
const simulation =
  "教学演练。人员、时间、复读和签记均为虚构。标注“原表复读”的数值可按所附原件核对，模拟观察不进入论文统计。";

export async function playMethods(ctx: Context, dir: string, root: string, stage: string) {
  const {
    cmd,
    org,
    pid,
    handle: {
      runtime: { db },
    },
  } = ctx;
  const { csv, catalog } = sourceArchive(dir);
  const versions = await db.queryAll(
    "SELECT protocol_id,version FROM core_protocol_versions WHERE org_id=:org AND project_id=:pid",
    { org, pid },
  );
  const keys =
    "classic family field flower hits map passport pods release review start team-code team-custody team-dictionary team-expenses team-field0 team-field1 team-field2 team-field3 team-field4 team-field5 team-field6 team-gsa0 team-gsa1 team-gsa2 team-shift traits".split(
      " ",
    );
  const archives = new Map<string, Source[]>();
  for (const key of keys) {
    const protocol_id = "pea.g2p-" + key;
    assert(
      versions.some((v) => v.protocol_id === protocol_id && v.version === "1.0.0"),
      protocol_id,
    );
    assert.equal(versions.filter((v) => v.protocol_id === protocol_id).length, 1);
    await db.execute(
      "INSERT INTO core_reference_datasets(org_id,project_id,protocol_id) VALUES(:org,:pid,:protocol_id)",
      { org, pid, protocol_id },
    );
    archives.set(key, []);
  }
  const old = await db.queryAll(
    "SELECT protocol_id,record_id,revision,envelope_json FROM core_record_revisions WHERE org_id=:org AND project_id=:pid AND revision=1",
    { org, pid },
  );
  for (const item of old) {
    const key = String(item.protocol_id).replace(/^pea\.g2p-/, "");
    if (archives.has(key))
      archives
        .get(key)!
        .push({ data: JSON.parse(String(item.envelope_json)).data, ref: ref(String(item.record_id)) });
  }
  const book = (key: string) => {
    const rows = archives.get(key);
    assert(rows?.length, key);
    return rows;
  };
  const row = (key: string, prefix: string) => {
    const matches = book(key).filter((x) => x.data.title?.startsWith(prefix));
    assert.equal(matches.length, 1, key + " " + prefix);
    return matches[0]!;
  };
  const files = await db.queryAll(
    "SELECT artifact_id,sha256,media_type,filename,storage_rel_path FROM core_artifacts WHERE org_id=:org AND project_id=:pid",
    { org, pid },
  );
  const used = new Map<string, FileLink>();
  function file(key: string): FileLink {
    if (used.has(key)) return used.get(key)!;
    const item = catalog.find((x) => x.key === key);
    assert(item, key);
    const f = files.find((x) => x.sha256 === "sha256:" + item.sha256 && x.filename === basename(item.path));
    assert(
      f?.artifact_id &&
        f.storage_rel_path === item.sha256.slice(0, 2) + "/" + item.sha256 &&
        /^[0-9a-f]{64}$/.test(item.sha256),
      key,
    );
    const rel = join("storage", "blobs", String(f.storage_rel_path));
    const to = join(stage, rel);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(root, rel), to, constants.COPYFILE_EXCL);
    assert.equal(createHash("sha256").update(readFileSync(to)).digest("hex"), item.sha256, key);
    const link: FileLink = {
      type_uri: "airalogy.core/file-ref",
      artifact_id: String(f.artifact_id),
      sha256: String(f.sha256),
      media_type: String(f.media_type),
    };
    used.set(key, link);
    return link;
  }
  const guides = new Map<Notebook, { digest: string; title: string; steps: string[]; checks: string[] }>();
  const path = fileURLToPath(new URL("../../../kernel/examples/pea-genomics/", import.meta.url));
  // Newest first in the library. Equal timestamps are ordered by protocol ID.
  for (const key of [...notebooks].reverse()) {
    const files = Object.fromEntries(
      ["protocol.aimd", "protocol.toml"].map((name) => [name, readFileSync(join(path, key, name), "utf8")]),
    );
    const published = await cmd("host", "protocols.publish", { files });
    const installed = await db.queryOne(
      "SELECT ir_json,ir_digest FROM core_protocol_versions WHERE org_id=:org AND project_id=:pid AND protocol_id=:id AND version='1.0.0'",
      { org, pid, id: protocol(key) },
    );
    assert(installed && installed.ir_digest === published.ir_digest, key);
    const ir = JSON.parse(String(installed.ir_json));
    const ids = (items: { id: string }[]) => items.map((x) => x.id);
    guides.set(key, {
      title: ir.protocol.title,
      digest: String(installed.ir_digest),
      steps: ids(ir.fields.steps),
      checks: ids(ir.fields.checks),
    });
  }
  const logs: { key: Notebook; record_id: string; who: Scientist; kind: string; at: string; derived: Row }[] = [];
  const run: Study["run"] = async (key, who, at, data, notes, expected) => {
    const guide = guides.get(key)!;
    const kind = ["02-plant", "03-pod", "04-seed"].includes(key) ? "教学模拟" : "原表复读";
    assert.deepEqual(Object.keys(notes).sort(), [...guide.checks].sort(), key);
    const steps = Object.fromEntries(guide.steps.map((s) => [s, { checked: true }]));
    const checks = Object.fromEntries(guide.checks.map((s) => [s, { checked: true, annotation: notes[s] }]));
    const submitted = await cmd<{ record_ids: string[] }>(who, "records.import_batch", {
      protocol_id: protocol(key),
      protocol_version: "1.0.0",
      expected_ir_digest: guide.digest,
      format: "jsonl",
      lifecycle_state: "committed",
      capture_mode: "guided",
      performed_at: at,
      payload: JSON.stringify({ data: { kind, at, ...data }, steps, checks, comment: simulation }),
    });
    assert.equal(submitted.record_ids.length, 1);
    const record_id = submitted.record_ids[0]!;
    const history = await cmd<{
      chain_verified: boolean;
      revisions: { derived: Row; data: Row; audit: { created_by: string }; capture_mode: string }[];
    }>(who, "records.list_revisions", { record_id });
    assert(history.chain_verified && history.revisions.length === 1);
    const saved = history.revisions[0]!;
    assert.equal(saved.audit.created_by, crew[who].email);
    assert.equal(saved.capture_mode, "guided");
    for (const [field, value] of Object.entries(expected))
      assert.equal(saved.derived[field], value, key + " " + field);
    logs.push({ key, record_id, who, kind, at, derived: saved.derived });
    return ref(record_id);
  };
  await observations({ run, file, csv, book, row });
  assert.equal(logs.length, examples);
  assert.equal(new Set(logs.map((l) => l.key)).size, notebooks.length);
  const sequence: Notebook[] = ["01-passport", "02-plant", "03-pod", "04-seed"];
  await cmd("host", "workflows.publish", {
    title: "单个材料的表型观察 · 从原签到成熟籽粒",
    nodes: sequence.map((key, j) => ({
      kind: "protocol",
      id: "stage_" + j,
      title: guides.get(key)!.title,
      protocol_id: protocol(key),
      version: "1.0.0",
      ...(j ? { after: [{ from: "stage_" + (j - 1) }] } : {}),
    })),
  });
  await cmd("host", "knowledge.add_note", {
    title: "如何复核一条观察 · 操作方案与原表对照",
    category: "methodology",
    maturity: "curated",
    tags: ["操作方案", "复读", "教学模拟"],
    pinned: true,
    body: [
      simulation,
      "先在操作方案里读步骤，再从记录里选一条演练，沿文件或记录引用返回原格。历史资料保留旧版表格、报告和修订。",
      "材料线索｜从 JI1713 查 SZPS0415。再看 JI3636 和 JI3637，第二份表上的编号交叉。先查原卡，不能按行序交换。",
      "单株与托盘｜SIM 前缀是虚构练习。比较折断株的空读数、两期荚号不一致的处置、同一盘两次计数的待判格。不能把练习值写回材料护照。",
      "表型与区间｜在 Sheet1 回查 HL477，再看 S38 第 541 行的环境名。第 243 行没有标记，不用区间中点填补。",
      "家系与分母｜从 S20 第 74、75 行的同名标签查起。分别核对两版文字，以受评名单解释分母前，保留两次核算。",
      "数据交接｜按 CRR 查目录。目录提供的 MD5 不能证明本地文件完整。",
    ].join("\n\n"),
    linked_refs: notebooks.map((key) => logs.find((l) => l.key === key)!.record_id),
    artifact_ids: ["s1", "s13", "changes", "crosswalk"].map((k) => file(k).artifact_id),
    recorded_at: "2025-04-29T09:00:00Z",
  });
  return {
    session: "pea-methods-v1",
    summary: {
      guides: guides.size,
      referenceDatasets: archives.size,
      observations: logs.length,
      sourceFiles: used.size,
    },
    stats: {
      simulated: logs.filter((l) => l.kind === "教学模拟").length,
      readbacks: logs.filter((l) => l.kind === "原表复读").length,
    },
    notice: simulation,
    logs,
  };
}
