import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Context, Row } from "./session.js";
import { crew, type Scientist } from "./story.js";
import { facilitiesStory } from "./facilitiesStory.js";

const sites = [
  ["Norwich Research Park", "诺里奇", 52.63, 1.3, "Europe/London", "种质档案与测序协作"],
  ["深圳研究站", "深圳", 22.54, 114.06, "Asia/Shanghai", "样本登记、外协交付与数据复核"],
  ["哈尔滨研究站", "哈尔滨", 45.76, 126.64, "Asia/Shanghai", "田间台账与成像协作"],
] as const;
const rooms = [
  [0, "John Innes Centre", "一楼 · 荚样登记室", "norwich"],
  [0, "Earlham Institute", "一楼 · 服务收件台", "norwich"],
  [1, "综合楼", "2F · 登记与领用室", "bench"],
  [1, "BGI · 服务中心", "1F · 交付窗口", "ops"],
  [1, "共享平台", "3F · 定量室", "bench"],
  [2, "田间站", "1F · 档案室", "field"],
  [2, "成像楼", "2F · 电镜与光学室", "field"],
] as const;
// Page locators refer to lines of the archived, hashed PMC plain text.
// These are simulated purchasing and custody documents, never bench instructions.
const equipment = [
  [3, "DNBSEQ", "service", 218, "2021-11-08", "图谱交付单"],
  [1, "Illumina HiSeq4000", "service", 332, "2024-02-27", "荚样组别与返回文件核对"],
  [6, "Leica TCS SP8", "partner", 318, "2024-03-09", "荚壁图像索引"],
  [6, "Leica EM TP", "partner", 320, "2024-03-09", "切片档案归还"],
  [6, "Leica UC7", "partner", 320, "2024-03-09", "切片编号复核"],
  [4, "CFX384", "local", 338, "2024-04-16", "表达资料版次核对"],
  [3, "Illumina NovaSeq X Plus", "service", 344, "2024-04-05", "花序证据目录"],
] as const;
const lots = [
  [0, "Spectrum Plant Total RNA Kit", "Sigma-Aldrich", 332, "2024-02-27", "荚色分组"],
  [2, "FastPure Universal Plant Total RNA Isolation Kit", "Vazyme Biotech", 330, "2024-02-27", "转录组回件"],
  [2, "Trizol", "", 330, "2024-02-27", "转录组回件"],
  [6, "GUS Staining Kit", "Coolaber Biotech", 308, "2024-03-20", "荚形图像"],
  [6, "GUS Gene Quantitative Detection Kit", "Coolaber Biotech", 308, "2024-03-20", "荚形读数"],
  [4, "FastPure Plant Total RNA Isolation Kit", "Vazyme Biotech", 338, "2024-04-16", "表达资料"],
  [
    4,
    "All-in-One First-Strand cDNA Synthesis SuperMix for qPCR",
    "TransGen Biotech",
    338,
    "2024-04-16",
    "表达资料",
  ],
  [4, "Green qPCR SuperMix", "TransGen Biotech", 338, "2024-04-16", "表达资料"],
  [4, "HiScript III First Strand cDNA Synthesis Kit", "Vazyme Biotech", 340, "2024-04-05", "花序复核"],
  [4, "Taq Pro Universal SYBR qPCR Master Mix", "Vazyme Biotech", 340, "2024-04-05", "花序复核"],
] as const;
const routes = [
  [0, 2, "种质旧签影印件", "2020-08-20", "对照 I 列与档案袋号"],
  [2, 5, "田间签收册 · 北站联", "2022-09-12", "哈尔滨 J 列复写联少一位编号"],
  [0, 1, "荚样分组交接箱", "2024-02-27", "原分组表随箱交接"],
  [6, 2, "荚壁成像归档盘", "2024-03-09", "原图和裁切图分目录交付"],
] as const;
const studies = [
  ["2019-03-11", "种质库旧签复核", "诺里奇", ["archives", "norwich", "host"]],
  [
    "2021-03-22",
    "跨站点登记与测序交付",
    "诺里奇 · 深圳",
    ["archives", "norwich", "host", "bench", "ops", "compute"],
  ],
  [
    "2022-09-12",
    "田间复核与影像归档",
    "诺里奇 · 深圳 · 哈尔滨",
    ["archives", "norwich", "host", "bench", "ops", "compute", "field", "stats"],
  ],
  [
    "2024-05-31",
    "投稿及独立复核",
    "诺里奇 · 深圳 · 哈尔滨",
    ["archives", "norwich", "host", "bench", "ops", "compute", "field", "stats", "audit"],
  ],
] as const;
const n = sites.length + rooms.length + equipment.length * 3 + 2 + routes.length * 3 + 2;
export const resourceAdditions: Record<string, number> = {
  plugin_facilities__events: n,
  plugin_inventory__stock_items: lots.length,
  plugin_inventory__stock_events: lots.length * 2,
  core_history_frames: studies.length,
  core_operations: n + lots.length * 2,
  core_audit_events: n + lots.length * 2,
};
const at = (date: string, hour = 20, offset = 0) =>
  new Date(Date.parse(date + "T00:00:00Z") + 3600000 * (hour + offset * 24)).toISOString();
type E = { entry_id: string; entity_id: string; state: string; room_id?: string; mode?: string; serial?: string };
export async function playResources(ctx: Context, dir: string) {
  const {
    cmd,
    pid,
    org,
    handle: {
      runtime: { db },
    },
  } = ctx;
  const text = readFileSync(join(dir, "paper/PMC12221995.1.txt"));
  const hash = createHash("sha256").update(text).digest("hex");
  assert.equal(hash, "6257527d2fd1d88f11f43eb22c35e6a2485c38617c51f2bdab06978532b5d4e3");
  const lines = text.toString().split("\n");
  const paper = await db.queryOne(
    "SELECT artifact_id FROM core_artifacts WHERE org_id=:org AND project_id=:pid AND sha256=:hash",
    { org, pid, hash: "sha256:" + hash },
  );
  assert(paper);
  const artifact_id = paper.artifact_id;
  function source(name: string, line: number) {
    assert(lines[line - 1]?.includes(name), name + " missing in archived Methods");
    return { artifact_id, source: "PMC12221995 · Methods · L" + line };
  }
  const pin = async (date: string) => {
    const rows = await db.queryAll(
      `SELECT record_id,revision FROM core_record_revisions WHERE project_id=:pid AND org_id=:org AND protocol_id IN ('pea.g2p-field','pea.g2p-map','pea.g2p-pods','pea.g2p-flower') AND lifecycle_state='committed' AND substr(json_extract(envelope_json,'$.performed_at'),1,10)=:date`,
      { pid, org, date },
    );
    assert.equal(rows.length, 1, date);
    return rows[0]!;
  };
  const post = (who: Scientist, when: string, note: string, values: Row) =>
    cmd<E>(who, "facilities.append", { occurred_at: when, note, ...values });
  const locations: E[] = [],
    spaces: E[] = [];
  for (const [i, [name, city, latitude, longitude, timezone, note]] of sites.entries()) {
    locations.push(
      await post("ops", at(["2019-03-11", "2020-08-01", "2022-03-01"][i]!, 9), note, {
        kind: "site",
        name,
        city,
        latitude,
        longitude,
        timezone,
        simulation: true,
      }),
    );
  }
  for (const [site, building, name, who] of rooms)
    spaces.push(
      await post(
        who,
        at(["2019-03-11", "2020-08-01", "2022-03-01"][site]!, 10),
        "登记与交接由" + crew[who].name + "负责。",
        { kind: "room", name, building, site_id: locations[site]!.entity_id, simulation: true },
      ),
    );
  for (const [i, [room, name, mode, line, day, note]] of equipment.entries()) {
    const who = rooms[room]![3];
    let e = await post(who, at(day, 9, -20), "登记设备与服务联系人。", {
      kind: "equipment",
      name,
      mode,
      room_id: spaces[room]!.entity_id,
      serial: "SIM-EQ-0" + (i + 1),
      contact: crew[who].name,
      simulation: true,
      ...source(name, line),
    });
    if (i === 2) {
      e = await post(who, at(day, 10, -10), "维护工单未关闭，改约下周。", {
        previous_id: e.entry_id,
        state: "service",
      });
      e = await post(who, at(day, 10, -4), "收到服务回单，恢复预约。", {
        previous_id: e.entry_id,
        state: "available",
      });
    }
    e = await post(who, at(day, 10, -2), note + " · 已确认共享时段。", {
      previous_id: e.entry_id,
      state: "booked",
    });
    await post(who, at(day, 21), note + " · 交付资料已归档。", {
      previous_id: e.entry_id,
      state: "available",
      ...(await pin(day)),
    });
  }
  const registered = await cmd<{ equipment: E[] }>("ops", "facilities.list", {});
  const first = [
    locations.length === 3,
    registered.equipment.every((e) => spaces.some((s) => s.entity_id === e.room_id)),
    registered.equipment.filter((e) => e.mode === "service" && e.serial).length === 3,
  ];
  assert(first.every(Boolean));
  const trail: string[] = [];
  for (const [i, [from, to, name, day, note]] of routes.entries()) {
    const sender = rooms[from]![3],
      recipient = rooms[to]![3];
    let e = await post(sender, at(day), note, {
      kind: "shipment",
      name,
      carrier: i === 2 ? "园区交接" : "项目专递",
      tracking: "SIM-PKG-0" + (i + 1),
      origin_id: spaces[from]!.entity_id,
      destination_id: spaces[to]!.entity_id,
      simulation: true,
      ...(await pin(day)),
    });
    for (const [offset, state, body, who] of [
      [1, "in_transit", "清点后移交，保留寄件联。", sender],
      ...(i === 1
        ? ([
            [1.25, "held", "复写联缺一位，暂缓接收，回查 J 列。", recipient],
            [3, "in_transit", "对照出库联确认编号，保留原件与更正单。", sender],
          ] as const)
        : []),
      [5, "received", "收件人核对交接编号后签收。", recipient],
    ] as const) {
      e = await post(who, at(day, 9, offset), body, { previous_id: e.entry_id, state });
      if (i === 1) trail.push(e.state);
    }
  }
  const second = ["in_transit", "held", "in_transit", "received"].map((v, i) => v === trail[i]);
  assert(second.every(Boolean));
  for (const [i, [room, name, supplier, line, day, purpose]] of lots.entries()) {
    const who = rooms[room]![3];
    const { item } = await cmd<{ item: { item_id: string } }>("ops", "inventory.create", {
      name,
      supplier,
      category: "reagent",
      location: rooms[room]![1] + " · " + rooms[room]![2],
      unit: "包装",
      lot: "SIM-R-" + String(i + 1).padStart(3, "0"),
      minimum: 1,
      quantity: 2 + (i % 3),
      occurred_at: at(day, 8, -15),
      metadata: { room_id: spaces[room]!.entity_id, purpose, simulation: true, ...source(name, line) },
      note: "教学模拟 · 按包装入账",
    });
    await cmd(who, "inventory.consume", {
      quantity: 1,
      item_id: item.item_id,
      occurred_at: at(day),
      record_id: (await pin(day)).record_id,
      note: "教学模拟 · " + purpose + " · 核销领料单",
    });
  }
  const logged = new Date().toISOString();
  for (const [day, name, location, team] of studies)
    await db.execute(
      `INSERT INTO core_history_frames (org_id,project_id,kind,entity_id,action,occurred_at,logged_at,document_json)
 VALUES (:org,:pid,'study',:pid,'simulation',:at,:logged,:doc)`,
      {
        org,
        pid,
        at: at(day, 8),
        logged,
        doc: JSON.stringify({ name, location, team: team.map((k) => crew[k].name) }),
      },
    );
  const stock = await cmd<{ items: { item_id: string; on_hand: string }[]; events: Row[] }>(
    "ops",
    "inventory.lots",
    { category: "reagent" },
  );
  const ids = new Set(stock.items.map((s) => s.item_id));
  const events = await cmd<{ events: (E & { occurred_at: string; tracking: string })[] }>(
    "audit",
    "facilities.list",
    {},
  );
  const cutoff = at("2022-09-13", 23);
  const snap = await cmd<{
    summary: { total: number };
    frames: Row[];
    streams: { title: string; items: Row[]; available: boolean }[];
  }>("host", "history.inspect", { until: cutoff, include_sources: true });
  assert(
    snap.streams.length >= 3 && snap.streams.every((s) => s.available),
    JSON.stringify(snap.streams.map((s) => [s.title, s.available, s.items.length])),
  );
  assert(snap.streams.some((s) => s.items.some((i) => i.state === "held")));
  const third = [
    ids.size === lots.length,
    stock.events.filter((e) => e.action === "consume" && e.record_id && e.digest && ids.has(String(e.item_id)))
      .length === lots.length,
    stock.items.every((item, i) => Number(item.on_hand) === 1 + (i % 3)),
    snap.summary.total > 0 &&
      snap.frames.length === 3 &&
      events.events.filter((e) => e.tracking === "SIM-PKG-02" && e.occurred_at <= cutoff).at(-1)?.state === "held",
  ];
  assert(third.every(Boolean));
  const stats = [first, second, third].map((bits, i) => ({
    scene: facilitiesStory.scenes[i]!.id,
    bits: bits.map(Number),
    ok: bits.every(Boolean),
  }));
  return {
    session: "pea-facilities",
    story: facilitiesStory,
    summary: {
      sites: locations.length,
      rooms: spaces.length,
      equipment: registered.equipment.length,
      shipments: routes.length,
      reagents: ids.size,
      cutoff,
      records: snap.summary.total,
    },
    stats,
  };
}
