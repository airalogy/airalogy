import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Scientist } from "./story.js";

export type Data = Record<string, string>;
export type Book = {
  key: string;
  title: string;
  day: string;
  author: Scientist;
  columns: Data;
  rows: Data[];
  question: string;
  files: string[];
};
export const bin = (i: number) =>
  String(1 + Math.floor(i / 96)).padStart(2, "0") +
  "-" +
  String.fromCharCode(65 + Math.floor((i % 96) / 12)) +
  String((i % 12) + 1).padStart(2, "0");
const labels = [
  "JIC_Un",
  "JIC_2020",
  "Shenzhen_2021",
  "Shenzhen_2022",
  "Harbin_2022",
  "Harbin_2023",
  "unassigned",
];
const seasons = [
  "旧藏 · 年份未定",
  "诺里奇 2020",
  "深圳 2021",
  "深圳 2022",
  "哈尔滨 2022",
  "哈尔滨 2023",
  "原表其他列 · 待对照",
];
const dates = ["2019-11-04", "2020-08-20", "2021-03-22", "2022-04-15", "2022-09-15", "2023-09-14", "2023-11-06"];
const columns = (i: number): string =>
  i > 26 ? columns(Math.floor((i - 1) / 26)) + columns(((i - 1) % 26) + 1) : String.fromCharCode(64 + i);
const fingerprint = (s: Buffer) => createHash("sha256").update(s).digest("hex");
export function sourceArchive(dir: string) {
  const catalog = JSON.parse(readFileSync(join(dir, "derived/app-files.json"), "utf8")) as {
    key: string;
    path: string;
    sha256: string;
  }[];
  function file(key: string) {
    const item = catalog.find((f) => f.key === key)!;
    assert(item && !item.path.includes("..") && /^[a-zA-Z0-9]/.test(item.path));
    const path = join(dir, item.path);
    assert.equal(fingerprint(readFileSync(path)), item.sha256, key);
    return path;
  }
  // These archived CSVs use quoted fields throughout. Reject changes to that dialect.
  function csv(key: string) {
    const lines = readFileSync(file(key), "utf8")
      .replace(/^\uFEFF/, "")
      .trimEnd()
      .split(/\r?\n/);
    const parsed = lines.map((line) => {
      const row = Array.from(line.matchAll(/"((?:[^"]|"")*)"/g), (m) => m[1]!.replaceAll('""', '"'));
      assert.equal(row.map((v) => '"' + v.replaceAll('"', '""') + '"').join(","), line);
      return row;
    });
    const keys = parsed.shift()!;
    return parsed.map((row) => {
      assert.equal(keys.length, row.length);
      return Object.fromEntries(keys.map((k, i) => [k, row[i]!])) as Data;
    });
  }
  return { catalog, file, csv };
}
export function registers(dir: string) {
  const { file, csv, catalog } = sourceArchive(dir);
  const books: Book[] = [];
  const order = csv("accessions"),
    raw = csv("s7");
  assert.equal(order.length, 697);
  assert.equal(raw.length, 697);
  const stored = order.map((item, i) => {
    const number = item.code!,
      ji = item.accession!;
    const match = raw.filter((r) => r.AGIS === number);
    assert.equal(match.length, 1);
    const ref = match[0]!;
    return {
      title: ji + " · " + number,
      ji,
      number,
      bin: bin(i),
      label: item.name || "（原表空白）",
      source: item.source!,
      check: "S7 " + ref.row + " · " + ref.JI,
      fate: ref.JI === ji ? "双号相符" : "暂停连接，待独立原始卡",
      unit: "教学模拟 · 1 袋，库位按护照次序分配",
    };
  });
  assert.equal(stored.filter((s) => s.fate.startsWith("暂停")).length, 2);
  books.push({
    key: "custody",
    title: "13 · 两地签收与留样复点",
    author: "archives",
    day: "2023-12-11",
    question:
      "先读袋上的两个原号，再找 S7 的对应行。有分歧时保留原袋和两张签。最后一栏为教学模拟，库位不代表真实设施。",
    columns: {
      title: "双签",
      ji: "JIC 护照",
      number: "AGIS 原号",
      bin: "模拟架位",
      label: "原名",
      source: "来源",
      check: "表型表原行",
      fate: "核查决定",
      unit: "登记口径",
    },
    rows: stored,
    files: ["accessions", "s7", "s1"],
  });
  // This is a narrow reader for the archived two-header table. Reject unsupported cells and formulas.
  const workbook = file("phenotypes");
  const xml = (name: string) =>
    execFileSync("unzip", ["-p", workbook, "xl/" + name + ".xml"], { maxBuffer: 12 * 1024 * 1024 }).toString();
  const strings = [...xml("sharedStrings").matchAll(/<si>(.*?)<\/si>/gs)].map((m) =>
    m[1]!
      .replace(/<[^>]*>/g, "")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&"),
  );
  const sheet = xml("worksheets/sheet1");
  assert(sheet.includes('ref="A1:IH708"') && !/<f\b/.test(sheet));
  const positions = Array.from({ length: 242 }, (_, i) => columns(i + 1));
  const rows = [...sheet.matchAll(/<row r="(\d+)"[^>]*>(.*?)<\/row>/gs)].map(([_, n, inner], i) => {
    assert.equal(Number(n), i + 1);
    const out = Array<string>(242).fill("");
    const seen = new Set<string>();
    for (const [, c, r, attr, value] of inner!.matchAll(
      /<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|><v>([^<]*)<\/v><\/c>)/g,
    )) {
      assert(r === n && positions.includes(c!) && !seen.has(c!));
      seen.add(c!);
      const text = attr!.includes('t="s"') ? strings[Number(value)] : (value ?? "");
      assert(typeof text === "string");
      out[positions.indexOf(c!)] = text;
    }
    assert.equal(seen.size, inner!.match(/<c /g)?.length);
    return out;
  });
  assert.equal(rows.length, 708);
  const [abbrev, headers, ...observations] = rows;
  assert.equal(new Set(observations.map((r) => r[0])).size, 706);
  const fields = headers!
    .map((label, i) => ({
      label,
      abbr: abbrev![i]!,
      column: positions[i]!,
      i,
      group: labels.slice(0, -1).find((g) => label.includes("_" + g)) ?? "unassigned",
    }))
    .slice(1);
  assert.equal(fields.filter((f) => f.group === "unassigned").length, 10);
  const stats = { cells: 0, blank: 0, na: 0, values: 0 };
  for (const [i, g] of labels.entries()) {
    const subset = fields.filter((f) => f.group === g);
    const measured = observations.map((r, j) => {
      const list = subset.map((f) => r[f.i]!);
      const blank = list.filter((v) => !v).length,
        na = list.filter((v) => v === "NA").length;
      const n = list.length - blank - na;
      stats.cells += list.length;
      stats.na += na;
      stats.blank += blank;
      stats.values += n;
      return {
        title: r[0] + " · " + seasons[i],
        ji: r[0]!,
        source: "Sheet1 · " + (j + 3),
        n: String(n),
        na: String(na),
        blank: String(blank),
        readings: subset
          .map((f) => f.column + (j + 3) + " · " + f.label + " = " + (r[f.i] || "〔空白〕"))
          .join("\n"),
      };
    });
    books.push({
      key: "field" + i,
      title: "14." + (i + 1) + " · 观察簿 · " + seasons[i],
      day: dates[i]!,
      author: i < 2 ? "norwich" : i === 6 ? "compute" : "field",
      columns: {
        title: "材料与环境",
        ji: "原表材料名",
        source: "原表位置",
        n: "原值数",
        na: "NA 数",
        blank: "空格数",
        readings: "单元格 · 第二行表头与原值",
      },
      question:
        "逐行保存 MendelPea 门户原件里的 " +
        subset.length +
        " 列。空白与 NA 分列。日期是虚构汇入日。" +
        (i === 6 ? "这些表头无法按 S37 六组名称逐字归类，保留年份与原拼写。" : "缩写和原列见 15 册。"),
      rows: measured,
      files: ["phenotypes", "traits"],
    });
  }
  assert.equal(stats.cells, 706 * 241);
  books.push({
    key: "dictionary",
    title: "15 · 拆读两行表头",
    day: "2023-11-06",
    author: "compute",
    columns: { title: "列与原名", abbr: "第一行", label: "第二行", group: "对应组", source: "来源" },
    question: "按原列地址保留同名观测。不能按字面对应 S37 的列继续待核，不擅自替换其他年份。",
    rows: fields.map((f) => ({
      title: f.column + " · " + f.label,
      abbr: f.abbr,
      label: f.label,
      group: seasons[labels.indexOf(f.group)]!,
      source: "Sheet1 " + f.column + "1–" + f.column + "2",
    })),
    files: ["phenotypes", "traits"],
  });
  const statsByRun = new Map(csv("metrics").map((r) => [r.CRR, r]));
  const paths = new Map<string, Data[]>();
  for (const f of csv("crosswalk")) {
    const group = paths.get(f.Run!) ?? [];
    assert(/^[0-9a-f]{32}$/i.test(f["MD5 (NGDC)"]!) && f.HTTPS!.endsWith("/" + f.Run + "/" + f.File));
    group.push(f);
    paths.set(f.Run!, group);
  }
  const runs = csv("runs").map((r) => {
    const files = paths.get(r.CRR!)!,
      stat = statsByRun.get(r.CRR!)!,
      first = files[0]!;
    assert(
      files.length === Number(r.read_files) &&
        files.every(
          (f) => f.Dataset === r.CRA && f.BioSample === first.BioSample && f.Experiment === first.Experiment,
        ),
    );
    assert.equal(stat.CRA, r.CRA);
    assert.equal(stat.url, r.statistics);
    assert.equal(
      files.reduce((n, f) => n + Number(f.Bytes), 0),
      Number(r.bytes),
    );
    return {
      title: first["Sample name"] + " · " + r.CRR,
      sample: first["Sample name"]!,
      accession: first.BioSample!,
      experiment: first.Experiment!,
      run: r.CRR!,
      batch: r.CRA!,
      spots: stat.spot_count!,
      bases: stat.base_count!,
      gc: stat.GC!,
      bytes: r.bytes!,
      links: files.map((f) => f.HTTPS + " · " + f.Bytes + " B · MD5 " + f["MD5 (NGDC)"]).join("\n"),
      verification: "仅核公开目录及统计 XML，原始读段未在本机复算",
    };
  });
  assert.deepEqual(
    [paths.size, runs.length, statsByRun.size, runs.reduce((n, r) => n + Number(r.bytes), 0)],
    [1034, 1034, 1034, 62859828884181],
  );
  const release = [
    ["CRA014669", "全基因组", "2025-03-01"],
    ["CRA023374", "其他测序", "2025-03-02"],
    ["CRA023375", "转录组", "2025-03-30"],
  ] as const;
  for (const [i, [batch, label, day]] of release.entries()) {
    const rows = runs.filter((r) => r.batch === batch);
    assert.equal(rows.length, [742, 17, 275][i]);
    books.push({
      key: "gsa" + i,
      title: "16." + (i + 1) + " · " + label + "运行交接 · " + batch,
      author: "bench",
      day,
      rows,
      columns: {
        title: "样本与运行",
        sample: "原样本名",
        accession: "BioSample",
        experiment: "实验号",
        run: "运行号",
        batch: "数据集",
        spots: "Spots",
        bases: "碱基数",
        gc: "GC",
        bytes: "字节数",
        links: "逐文件来源和官方校验值",
        verification: "核验范围",
      },
      question: "从样本追到运行和每个读段文件。每行一个运行，按实际文件数核账。日期采用数据集公开日。",
      files: ["crosswalk", "metrics", "runs"],
    });
  }
  const names = execFileSync("unzip", ["-Z1", file("code")])
    .toString()
    .trim()
    .split("\n")
    .filter((f) => !f.endsWith("/") && f.split("/").length > 2);
  const commit = readFileSync(file("commits"), "utf8").split("\t")[0]!;
  assert(commit.startsWith("a5e902e"));
  const modules = [...new Set(names.map((n) => n.split("/")[1]!))].sort();
  assert.equal(modules.length, 9);
  books.push({
    key: "code",
    title: "18 · 计算交接与代码清单",
    author: "compute",
    day: "2025-03-06",
    question: "逐目录核对归档代码，分开记录版本、输入线索和复算范围。源码快照不能证明被论文实际使用。",
    columns: {
      title: "分析目录",
      commit: "提交",
      members: "归档文件",
      handoff: "移交时复查",
      boundary: "验收边界",
    },
    rows: modules.map((title, i) => ({
      title,
      commit,
      members: names
        .filter((n) => n.split("/")[1] === title)
        .map((n) => n.split("/").slice(2).join("/"))
        .join("\n"),
      handoff: [
        "样本号和参考组装",
        "矩阵版本和材料次序",
        "结构分组与降维图例",
        "性状范围和统计阈值",
        "图例与单倍型编码",
        "拷贝数矩阵来源",
        "单倍型分组与单标记结果",
        "家系及两个混池的区别",
        "组织来源和样本号",
      ][i]!,
      boundary: "仅核目录与 Git 历史。未复跑。软件环境与实际运行提交待核。",
    })),
    files: ["code", "bundle", "commits"],
  });
  return { catalog, books, stored, stats };
}
