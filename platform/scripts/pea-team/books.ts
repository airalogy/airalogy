import assert from "node:assert/strict";
import { type Book, type Data } from "./registers.js";
import { type Context } from "./session.js";
import { protocolId } from "../pea-journey/chapters.js";
import { crew, type Scientist } from "./story.js";

export const notice = "教学复原 · 现场签记、人物、经费、设施和内部日历均为模拟。公开数据保留原始出处。";
export const at = (day: string) => day + "T08:00:00Z";
export type Pin = { record_id: string; revision: number };
type Shelf = { book: Book; pins: Pin[]; snap: string; report: string };
export type Library = Map<string, Shelf>;
const id = (key: string) => protocolId("team-" + key);
export async function publish(ctx: Context, b: Book) {
  const fields = Object.entries(b.columns);
  const files = {
    "protocol.aimd":
      ["# " + b.title, b.question, ...fields.map(([k, v]) => v + "　{{" + k + "}}"), "---", notice].join("\n\n") +
      "\n",
    "protocol.toml":
      [
        "[protocol]",
        'id = "' + id(b.key) + '"',
        'version = "1.0.0"',
        'aimd_version = "2.0"',
        "title = " + JSON.stringify(b.title),
        ...fields.map(([k, v]) => "\n[fields." + k + "]\nlabel = " + JSON.stringify(v)),
      ].join("\n") + "\n",
  };
  const pub = await ctx.cmd("host", "protocols.publish", { files });
  assert(pub.ir_digest);
  return async (who: Scientist, iso: string, rows: Data[]): Promise<Pin[]> => {
    const payload = rows
      .map((data) => {
        assert.deepEqual(Object.keys(data).sort(), Object.keys(b.columns).sort());
        return JSON.stringify({ data, performed_at: iso });
      })
      .join("\n");
    const result = await ctx.cmd<{ record_ids: string[] }>(who, "records.import_batch", {
      protocol_id: id(b.key),
      format: "jsonl",
      payload,
      expected_ir_digest: pub.ir_digest,
      lifecycle_state: "committed",
      capture_mode: "retrospective",
      performed_at: iso,
    });
    assert.equal(rows.length, result.record_ids.length);
    return result.record_ids.map((record_id) => ({ record_id, revision: 1 }));
  };
}
export async function freeze(
  ctx: Context,
  b: Book,
  pins: Pin[],
  assets: Map<string, string>,
  body: string,
  library: Library,
) {
  const { snapshot_id: snap } = await ctx.cmd<{ snapshot_id: string }>("host", "records.create_snapshot", {
    protocol_id: id(b.key),
  });
  const row = await ctx.handle.runtime.db.queryOne(
    "SELECT items_json FROM core_snapshots WHERE project_id=:pid AND snapshot_id=:snap",
    { pid: ctx.pid, snap },
  );
  const frozen = JSON.parse(String(row?.items_json)) as Pin[];
  assert.deepEqual(frozen.map((f) => f.record_id).sort(), pins.map((f) => f.record_id).sort());
  const report = await ctx.cmd<{ analysis_run_id: string }>(b.author, "analysis.save_report", {
    snapshot_id: snap,
    title: b.title,
    report_date: b.day,
    artifact_ids: b.files.map((k) => assets.get(k)!),
    markdown: [b.question, body, crew[b.author].name + " · " + pins.length + " 条。" + notice].join("\n\n"),
  });
  library.set(b.key, { book: b, pins, snap, report: report.analysis_run_id });
}
export async function importRegisters(ctx: Context, books: Book[], assets: Map<string, string>, library: Library) {
  for (const b of books) {
    const insert = await publish(ctx, b),
      pins: Pin[] = [];
    for (let start = 0; start < b.rows.length; start += 120)
      pins.push(...(await insert(b.author, at(b.day), b.rows.slice(start, start + 120))));
    const total = (key: string) => b.rows.reduce((n, r) => n + Number(r[key]), 0);
    const report = b.key.startsWith("field")
      ? "按原始单元格计，有值 " +
        total("n") +
        "，显式 NA " +
        total("na") +
        "，空白 " +
        total("blank") +
        "。同一材料在其他环境下另有一页。"
      : b.key.startsWith("gsa")
        ? "运行清单共 " + total("bytes") + " 字节，文件数按运行逐个汇总。未在本机重算原始测序数据。"
        : b.key === "custody"
          ? "双号一致 695 份。SZPS0003 与 SZPS0004 的关联保持冻结。"
          : "按工作表保留 241 列。其中 10 列与 S37 六组环境标签无法直接对应。";
    await freeze(ctx, b, pins, assets, report, library);
    console.log(b.key, pins.length);
  }
}
