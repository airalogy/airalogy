import assert from "node:assert/strict";
import { type Context } from "./session.js";
import { at, freeze, publish, type Library } from "./books.js";
import type { Book, registers } from "./registers.js";

const costs: [string, string, string, number, number, string][] = [
  ["2019-03-14", "标签印制", "耐水双行标签", 1000, 0.35, "保留 303 张备签，原签和替签分开"],
  ["2019-05-10", "种质保管", "96 格收纳架", 8, 168, "盘点 768 格，备用位不计为种质"],
  ["2019-05-14", "种质保管", "模拟留样袋", 800, 0.6, "留样与发料分账"],
  ["2020-03-16", "诺里奇", "田间夹板", 12, 32, "雨后单独复核脱落的签"],
  ["2020-11-25", "深圳", "观察标牌", 800, 0.42, "子叶和未熟荚用不同栏"],
  ["2021-04-05", "样本交接", "条码卷", 18, 65, "按卷领用，零头回库"],
  ["2021-11-08", "计算组", "冷存储月度额度", 24, 460, "教学用预算，不代表真实云账单"],
  ["2022-04-12", "哈尔滨", "现场耗材箱", 6, 182, "分站点记账"],
  ["2023-04-06", "哈尔滨", "便携读签器", 2, 870, "一台备用，记录借还"],
  ["2023-10-10", "计算组", "索引归档盘", 4, 720, "索引与原始读段分开"],
  ["2024-03-18", "家系组", "双联复核单", 500, 0.5, "保留重名行号"],
  ["2024-05-17", "投稿", "图样打样", 12, 28, "色盲可辨性复看"],
  ["2025-03-10", "数据托管", "交接用移动盘", 2, 560, "保存两份公开目录"],
];
export async function operations(
  ctx: Context,
  { stored }: ReturnType<typeof registers>,
  library: Library,
  assets: Map<string, string>,
) {
  const { cmd } = ctx;
  const custody = library.get("custody")!;
  const inStock: string[] = [];
  for (let n = 0; n < 8; n++) {
    const base = n * 96,
      part = stored.slice(base, base + 96);
    const { items } = await cmd<{ items: { item_id: string; lot: string }[] }>("ops", "inventory.import_lots", {
      on_duplicate: "reject",
      occurred_at: at("2019-05-20"),
      items: part.map((s) => ({
        name: s.ji + " · " + s.label,
        lot: s.number,
        unit: "袋",
        location: "教学库 " + s.bin,
        category: "seed_lot",
        quantity: 1,
        status_tag: "trial",
        supplier: "教学模拟 · 以 S1 护照为据",
        metadata: { simulated: true, label: s.ji, source: s.source },
      })),
    });
    assert.equal(items.length, part.length);
    const { zone_id } = await cmd("ops", "spatial.create_zone", {
      name: "留样架 " + String(n + 1).padStart(2, "0") + " · 教学库",
      zone_kind: "freezer",
      rows: 8,
      cols: 12,
      unit_label: "袋",
      notes: "模拟库位 · 从 A01 横向排列。待核表示编号关系待核，不推断种子本身有问题。",
    });
    assert(zone_id);
    const slots = part.map((s, j) => {
      const item = items.find((t) => t.lot === s.number)!;
      inStock.push(item.item_id);
      return {
        row_idx: Math.floor(j / 12),
        col_idx: j % 12,
        code: s.bin,
        label: s.ji + " · " + s.number,
        lot_ref: item.item_id,
        record_ref: custody.pins[base + j]!.record_id,
        status: s.fate.startsWith("暂停") ? "quarantine" : "active",
        item_count: 1,
        note: s.check + " · " + s.fate + " · 模拟架位",
      };
    });
    await cmd("ops", "spatial.batch_upsert_slots", { zone_id, slots });
    for (const slot of slots.filter((t) => t.status === "quarantine")) {
      await cmd("archives", "inventory.update_lot", {
        item_id: slot.lot_ref,
        status_tag: "quarantined",
        occurred_at: at("2023-12-11"),
        note: slot.note,
      });
    }
  }
  assert.equal(new Set(inStock).size, 697);
  const roll = await cmd<{ item: { item_id: string } }>("ops", "inventory.create", {
    name: "教学模拟 · 条码卷",
    unit: "卷",
    lot: "SIM-LBL-21",
    location: "签收台",
    category: "consumable",
    quantity: 18,
    occurred_at: at("2021-04-05"),
  });
  const item_id = roll.item.item_id;
  for (const [day, quantity, key] of [
    ["2021-04-06", 5, "field1"],
    ["2022-04-14", 4, "field2"],
    ["2023-04-17", 4, "field4"],
  ] as const) {
    await cmd("ops", "inventory.consume", {
      item_id,
      quantity,
      record_id: library.get(key)!.pins[0]!.record_id,
      occurred_at: at(day),
      note: "教学模拟 · 重印前核对上一季表头",
    });
    if (key === "field2")
      await cmd("ops", "inventory.receive", {
        item_id,
        quantity: 1,
        occurred_at: at("2022-04-15"),
        note: "教学模拟 · 未开封的一卷退回签收台",
      });
  }
  const b: Book = {
    key: "expenses",
    title: "17 · 领料与预算结算（教学模拟）",
    author: "ops",
    day: "2025-03-10",
    files: [],
    question: "模拟项目专账。按教学预算 30,000 元逐次扣减。采购日为模拟合同日期，不进实验室实际财务总账。",
    columns: {
      title: "模拟支出",
      day: "登记日",
      group: "经手组",
      n: "数量",
      price: "单价（元）",
      cost: "小计（元）",
      rest: "可用（元）",
      memo: "验收与交接",
    },
    rows: [],
  };
  let cents = 3000000;
  for (const [day, group, title, count, price, memo] of costs) {
    const sum = Math.round(count * price * 100);
    cents -= sum;
    assert(cents >= 0);
    b.rows.push({
      title: "模拟 · " + title,
      day,
      group,
      n: String(count),
      price: price.toFixed(2),
      cost: (sum / 100).toFixed(2),
      rest: (cents / 100).toFixed(2),
      memo,
    });
  }
  const insert = await publish(ctx, b),
    pins = [];
  for (const r of b.rows) pins.push(...(await insert("ops", at(r.day!), [r])));
  await freeze(
    ctx,
    b,
    pins,
    assets,
    "模拟预算结余 " + (cents / 100).toFixed(2) + " 元。条码卷领用 13 卷，退回 1 卷，未开封结余 6 卷。",
    library,
  );
  const { series_id } = await cmd("ops", "measure.create_series", {
    name: "教学库 · 开门复点演练（模拟）",
    location: "模拟冷库",
    parameter: "temperature",
    display_unit: "°C",
    schedule_slots: ["09:00", "17:00"],
    high_threshold: 7,
    low_threshold: 2,
    notes: "模拟读数，仅训练交接。请对照 5 月 18 日下午复点和回温后的复查。",
  });
  const values = [3.8, 4.2, 4, 4.3, 4.1, 4.2, 4, 7.6, 4.4, 3.7, 4, 4.1, 4.2, 4.1];
  await cmd("ops", "measure.import_readings", {
    series_id,
    readings: values.map((raw_value, i) => ({
      recorded_at: "2019-05-" + (15 + Math.floor(i / 2)) + (i % 2 ? "T09:00:00Z" : "T01:00:00Z"),
      slot_label: i % 2 ? "17:00" : "09:00",
      raw_unit: "°C",
      raw_value,
      note:
        "模拟 · " +
        (i === 7
          ? "开门复点后读数偏高，暂停发料，安排复查"
          : i === 8
            ? "复查回到区间，继续保留前一笔"
            : "值班巡检"),
    })),
  });
}
