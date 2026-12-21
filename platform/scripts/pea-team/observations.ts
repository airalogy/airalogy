import assert from "node:assert/strict";
import type { Study } from "./methods.js";

// Simulated sign-offs and dates. The three SIM series have no counterpart in the publication.
export async function observations({ run, book, row, csv, file }: Study) {
  const s7 = csv("s7");
  for (const [ji, minute] of [
    ["JI1713", "06"],
    ["JI3636", "17"],
    ["JI3637", "26"],
  ] as const) {
    const { data: c } = row("team-custody", ji + " · ");
    const passport = row("passport", ji + " · ");
    assert.equal(passport.data.code, c.number);
    const matching = s7.filter((r) => r.AGIS === c.number);
    assert.equal(matching.length, 1);
    const r = matching[0]!;
    assert.equal(c.check, "S7 " + r.row + " · " + r.JI);
    const ok = ji === r.JI;
    await run(
      "01-passport",
      "archives",
      "2025-04-24T08:" + minute + ":00Z",
      {
        primary: c.source,
        shelf: "模拟库位 " + c.bin,
        ji,
        agis: c.number,
        card: file("s1"),
        record: passport.ref,
        secondary: "S7 第 " + r.row + " 行",
        counter: "Anna Reed",
        read_agis: r.AGIS,
        read_ji: r.JI,
        list: file("s7"),
        action: ok
          ? "杜若登记两号，沿 Sheet1 第 477 行查收观测。"
          : "杜若单列 " + ji + "，S7 写作 " + r.JI + "。请 Anna Reed 按接收号调原卡，保留两个原值。",
      },
      {
        original: passport.data.title!,
        separate: ok ? "核对相符，登记在原库位。" : "暂停两表间的关联，不交换两张标签。",
      },
      { status: ok ? "双号相符，可登记" : "JI 号冲突，暂停关联" },
    );
  }
  const plot = { site: "教学圃北区（模拟）", plot: "B 区 03 行", phase: "盛花" };
  const plant = await run(
    "02-plant",
    "field",
    "2022-05-18T01:16:00Z",
    {
      ...plot,
      plant: "SIM-B03-07",
      colour: "紫",
      position: "叶腋分散",
      apex: "完整",
      condition: "直立可测",
      height_a: 82.4,
      agreement: "保留两读",
      height_b: 82.8,
      memo: "沿主茎找到第 7 株。许禾和周予安均从土面起读，差 0.4 cm。两处开放花分居相邻叶腋。",
    },
    {
      identity: "第三行，自西第 7 株。",
      repeat_height: "相差 0.4 cm。",
      units: "两人读同一把厘米尺，起点为株基土面。",
    },
    { follow: "花色与花位已判读" },
  );
  await run(
    "02-plant",
    "field",
    "2022-05-18T01:25:00Z",
    {
      ...plot,
      plant: "SIM-B03-08",
      colour: "白",
      position: "不确定",
      apex: "受损",
      condition: "顶端折断",
      agreement: "本次缺测",
      memo: "主茎顶端折断，侧枝压在相邻株上。左侧白花可见，原花位无法回溯。许禾复访时另起一条。",
    },
    {
      identity: "第三行第 8 株，沿折断主茎回查基部标签。",
      repeat_height: "复访时检查主茎，不据侧枝估算。",
      units: "无可用顶点，两格均缺测。",
    },
    { follow: "花部待复访" },
  );
  let paired;
  for (const match of [true, false]) {
    const young_id = match ? "SIM-B03-07-P1" : "SIM-B03-07-P2",
      ripe_id = match ? young_id : "SIM-B03-09-P2";
    const pod = await run(
      "03-pod",
      "field",
      match ? "2022-07-08T03:25:00Z" : "2022-07-08T03:40:00Z",
      {
        young_id,
        plant_record: plant,
        young_view: match ? "模拟观察簿 6 月 2 日第 8 页左" : "模拟观察簿 6 月 2 日第 8 页右",
        stage: "仍未成熟",
        colour: "绿色",
        ripe_id,
        ripe_view: match ? "模拟观察簿 7 月 8 日第 16 页上" : "模拟观察簿 7 月 8 日第 17 页下",
        shape: match ? "平滑外鼓" : "粒间缢缩",
        wall: "无资料",
        action: match
          ? "两期原签均为 07 株第一荚。只能判断外形，缺内壁观察。"
          : "两份观察的株号分别为 07 和 09，只有荚序相同。各自存放，许禾回查 07 株第二荚。",
      },
      { surface: young_id + " 荚面未转黄。", wall_source: "复读成熟标签 " + ripe_id + "，没有内壁图。" },
      { pair: match ? "两期可配对" : "编号不符，分开归档" },
    );
    if (match) paired = pod;
  }
  assert(paired);
  for (const [tray, shape, colour, note, minute] of [
    [
      "SIM-07-T1",
      "圆皱圆圆皱圆/圆圆皱圆圆圆/皱圆圆圆皱圆/圆圆圆皱皱圆",
      "黄黄黄绿黄绿/黄黄绿黄黄黄/绿黄黄黄黄黄/黄绿黄黄绿黄",
      "两轮均从 A1 开始，D6 结束，复点时没有待判格。",
      "10",
    ],
    [
      "SIM-09-T2",
      "皱圆圆皱圆圆/圆？皱圆圆皱/圆皱圆圆圆圆/皱圆圆圆圆圆",
      "黄绿黄黄黄黄/黄黄黄黄黄绿/黄黄黄？绿黄/绿黄黄绿黄？",
      "B2 种皮磨损。C4 受遮挡，D6 子叶偏色，二格留待复读。",
      "26",
    ],
  ] as const) {
    const count = (grid: string, v: string) => [...grid].filter((x) => x === v).length;
    for (const grid of [shape, colour])
      assert.deepEqual(
        grid.split("/").map((x) => x.length),
        [6, 6, 6, 6],
      );
    await run(
      "04-seed",
      "bench",
      "2022-07-11T08:" + minute + ":00Z",
      {
        tray,
        ...(tray === "SIM-07-T1" ? { pod_record: paired } : {}),
        extent: "A1 至 D6，每排六格，无空格",
        total: 24,
        round_n: count(shape, "圆"),
        wrinkled: count(shape, "皱"),
        shape_unknown: count(shape, "？"),
        yellow: count(colour, "黄"),
        green: count(colour, "绿"),
        colour_unknown: count(colour, "？"),
        memo: note + "\n按 A 到 D 排，斜杠换排，问号为待判。\n粒形 " + shape + "\n子叶 " + colour,
      },
      { frame_match: tray + " 两单均为 4 排，每排 6 格。", totals: note },
      {
        shape_delta: 0,
        colour_delta: 0,
        shape_n: shape.includes("？") ? 23 : 24,
        colour_n: colour.includes("？") ? 22 : 24,
        status: shape.includes("？") ? "账数一致，保留待判格" : "账数一致",
      },
    );
  }
  let podReading;
  for (const [sample, k, col, address, original, minute] of [
    ["JI1713", "team-field5", "HL", "HL477", "6.766666667", "03"],
    ["JI1423", "team-field6", "EN", "EN421", "〔空白〕", "21"],
    ["JI0064", "team-field5", "EZ", "EZ3", "NA", "38"],
  ] as const) {
    const line = row(k, sample + " · "),
      dictionary = row("team-dictionary", col + " · ");
    const heading = dictionary.data.label;
    const first = line.data.readings!.split("\n").find((s) => s.startsWith(address + " · "));
    assert.equal(first, address + " · " + heading + " = " + original);
    const blank = original === "〔空白〕",
      na = original === "NA";
    const entry = await run(
      "05-reading",
      "field",
      "2025-04-24T10:" + minute + ":00Z",
      {
        sample,
        sheet: "Sheet1",
        address,
        raw: file("phenotypes"),
        row: line.ref,
        abbrev: dictionary.data.abbr,
        heading,
        unit: "未注明",
        matched: blank ? "名称待核" : "逐项相符",
        value_type: blank ? "空白" : na ? "NA" : "数值",
        original,
        ...(blank || na ? {} : { reading: Number(original) }),
        definition: dictionary.ref,
        repeat: original,
        reader: "林砚",
        memo: blank
          ? "列名含 Mean，原始格没有内容。先保留原列，不补成 0。"
          : na
            ? "原格有两个字母 NA，保留原码，不给数值列赋值。"
            : "按原串保留小数位。列头未列单位，待许禾调回填表说明。",
      },
      {
        anchor: line.data.source + "，行首 " + sample + "，列 " + col,
        missing: "复读 " + address + " 得 " + original,
      },
      { status: blank ? "环境待核，保留原列" : na ? "保留缺失类别，排除于数值统计" : "原文一致，核实单位再汇总" },
    );
    if (col === "HL") podReading = entry;
  }
  assert(podReading);
  const family = "JI2822 × JI0816",
    people = csv("family");
  assert.equal(people.length, 405);
  assert.equal(book("family").length, people.length);
  let specimen;
  for (const [line, minute] of [
    [3, "12"],
    [74, "23"],
    [75, "34"],
    [163, "51"],
  ] as const) {
    const entry = row("family", "S20 · " + line + " · "),
      { label, b, gp, fa, p } = entry.data;
    const source = people.find((r) => r.title === entry.data.title)!;
    assert.deepEqual([label, b, gp, fa, p], [source.label, source.b, source.gp, source.fa, source.p]);
    const repeats = people.filter((x) => x.label === label).length;
    const memo =
      repeats > 1
        ? "第 74、75 行标签及四列均相同，按原行保存，不能认定为同株。"
        : fa === "-"
          ? "仅 B 列有值，另三列横杠照录。"
          : "逐列核对，Fa 列与复读相同。";
    const ref = await run(
      "06-family",
      "norwich",
      "2025-04-25T08:" + minute + ":00Z",
      {
        family,
        edition: "2025 · S20",
        line,
        plant: label,
        repeats,
        source: file("s13"),
        parent: entry.ref,
        b,
        gp,
        fa,
        p,
        peer: "陆宁",
        fa_again: source.fa,
        memo,
      },
      { label: "S20 检索 " + label + " 得 " + repeats + " 行。", unit: memo },
      {
        observed: line === 163 ? 1 : 4,
        resolution:
          repeats > 1 ? "标签重名，保留原行待核" : fa === "-" ? "花位缺测，不参与该列计数" : "两读相符，保留原码",
      },
    );
    if (line === 74) specimen = ref;
  }
  const n = (code: string) => people.filter((x) => x.fa === code).length;
  const d = n("D"),
    y = n("Y"),
    missing = n("-");
  assert.deepEqual([d, y, missing], [304, 94, 7]);
  const versions = csv("changes");
  assert(
    versions.some(
      (r) =>
        Object.values(r).some((s) => s.includes("405 行")) &&
        Object.values(r).includes("S19") &&
        Object.values(r).includes("S20"),
    ),
  );
  let previous;
  for (const assessed of [395, 397]) {
    const old = assessed === 395;
    assert(versions.some((r) => Object.values(r).includes("32 / " + assessed)));
    const locator = old
      ? "bioRxiv 2024 年版第 13 页，文中受评 F2"
      : "Nature 定稿 Flower position 小节，文中受评 F2";
    previous = await run(
      "07-denominator",
      "stats",
      old ? "2025-04-25T10:11:00Z" : "2025-04-25T10:44:00Z",
      {
        cohort: family + "，第 3–407 行，按行保留重名标签",
        edition: old ? "2024 · S19" : "2025 · S20",
        table: file(old ? "rs_tables" : "s13"),
        rows: people.length,
        d,
        y,
        missing,
        locator,
        cases: 32,
        assessed,
        paper: file(old ? "br" : "paper"),
        ...(old ? {} : { previous, specimen }),
        reason: old
          ? "两版补表的逐行比对显示四列一致。表中 398 行有值，比受评人数多 3，暂不能据此确定剔除了哪些行。"
          : "文字分母较前版增加 2，表中有值行数未变。请索取受评名单和纳入说明，不能用同名标签解释这 1 行差额。",
      },
      { row_total: "按版本对照表，逐行一致。304 + 94 + 7 = 405。", denominator: locator + "，32 / " + assessed },
      { valid: 398, balance: 0, gap: old ? 3 : 1, pct: old ? 8.1 : 8.06, decision: "计数范围不同，待查受评名单" },
    );
  }
  const paths = csv("crosswalk"),
    runs = csv("runs");
  for (const [key, title, minute] of [
    ["team-gsa0", "JI1713 · CRR1021306", "10"],
    ["team-gsa2", "3JI0074-8dpod-1 · CRR1660354", "41"],
  ] as const) {
    const entry = row(key, title),
      { batch, accession, run: id } = entry.data,
      items = paths.filter((x) => x.Run === id),
      summary = runs.find((x) => x.CRR === id);
    assert(summary && items.length && items.every((x) => x.BioSample === accession && x.Dataset === batch));
    assert.equal(new Set(items.map((x) => x.HTTPS)).size, items.length);
    const memo = items.map((x) => x.File + " · " + x.Bytes + " B").join("\n") + "\n逐项对照目录，未下载原始读段。";
    await run(
      "08-handoff",
      "bench",
      "2025-04-28T02:" + minute + ":00Z",
      {
        batch,
        sample: accession,
        run: id,
        back: items[0]!.BioSample,
        source: entry.ref,
        catalog: file("crosswalk"),
        summary: file("runs"),
        expected: Number(summary.read_files),
        counted: items.length,
        with_md5: items.filter((x) => /^[0-9a-f]{32}$/i.test(x["MD5 (NGDC)"]!)).length,
        bytes: Number(summary.bytes),
        sum_bytes: items.reduce((s, x) => s + Number(x.Bytes), 0),
        scope: "仅核目录",
        memo,
      },
      {
        sample: id + " 归于 " + accession,
        paths: items.length + " 条唯一路径。",
        local: "仅存公开清单，无本地读段校验日志。",
      },
      { delta: 0, decision: "目录相符，原始文件未验" },
    );
  }
  const code = row("team-code", "03.GWAS_pipeline");
  for (const line of [541, 243]) {
    const entry = row("hits", "S38 · " + line + " · "),
      hit = entry.data;
    const [chrom, left, right] = hit.interval!.split(" / "),
      start = Number(left),
      end = Number(right);
    const dict = book("team-dictionary").filter((r) => r.data.label === hit.environment);
    assert.equal(dict.length, 1);
    const match = /^(chr\d+)_(\d+)$/.exec(hit.marker!);
    if (match) assert(match[1] === chrom && Number(match[2]) >= start && Number(match[2]) <= end);
    else assert.equal(hit.marker, "原表空白");
    await run(
      "09-locus",
      "compute",
      line === 541 ? "2025-04-28T08:12:00Z" : "2025-04-28T08:49:00Z",
      {
        locator: hit.source,
        build: "ZW6",
        code_version: "公开归档 " + code.data.commit + "，未重跑，实际提交待核。",
        result: file("s13"),
        archive: entry.ref,
        code: code.ref,
        trait: hit.trait,
        dictionary: dict[0]!.data.abbr,
        env: hit.environment,
        found: "已对应",
        ...(line === 541 ? { column: podReading } : {}),
        chrom,
        start,
        end,
        target_build: "ZW6",
        marker: match ? "有标记" : "原表空白",
        prob: hit.reported,
        ...(match ? { marker_chr: match[1], position: Number(match[2]) } : {}),
        location: match ? "区间内" : "无标记",
        result_note: match
          ? "同为 ZW6 的 chr3。1,469,030 ≤ 2,458,720 ≤ 8,139,047。林砚复核图注和区间，保留关联证据。"
          : "原表的标记和 P 值均空白。仅转交区间，请林砚查标记原表。",
      },
      {
        position_check: match ? "标记在区间内。" : "不推断缺失坐标。",
        trait_name: dict[0]!.data.title!,
        evidence: "原件第 " + line + " 行，未作功能判断。",
      },
      {
        width: end - start + 1,

        review: match ? "可以核对同组装坐标" : "仅保留区间，不补标记",
      },
    );
  }
}
