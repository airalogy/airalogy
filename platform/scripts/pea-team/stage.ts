import assert from "node:assert/strict";
import { basename } from "node:path";
import { chapters, protocolId } from "../pea-journey/chapters.js";
import { type Book, registers } from "./registers.js";
import { at, freeze, importRegisters, notice, publish, type Pin, type Library } from "./books.js";
import { type Context } from "./session.js";
import { scenes, letters } from "./voices.js";
import { crew, acts, checkpoints, premise, spine, wants, continuity, type Scientist } from "./story.js";
import { operations } from "./operations.js";

type Step = {
  entry_id: string;
  thread_id: string;
  actor_id: string;
  author: string;
  state: string;
  previous_id: string | null;
  references: (Pin & { digest: string })[];
  materials: unknown[];
};
type SceneLog = {
  id: string;
  thread: string;
  decision: string;
  source: string;
  refs: Pin[];
  bits: number[];
  sec: number;
  first: { s: number; at: string; label: string };
  events: string[];
};
const purpose = ["接件", "提出疑点", "复核交接"];
const idOf = (s: string) => "交接 " + s;
export async function play(ctx: Context, dir: string) {
  const {
    cmd,
    pid,
    org,
    handle: {
      runtime: { db },
    },
  } = ctx;
  const data = registers(dir);
  const fileRows = await db.queryAll(
    "SELECT artifact_id,filename,sha256 FROM core_artifacts WHERE org_id=:org AND project_id=:pid",
    { org, pid },
  );
  const materials = new Map<string, string>();
  for (const file of data.catalog) {
    const row = fileRows.find((r) => r.filename === basename(file.path) && r.sha256 === "sha256:" + file.sha256);
    assert(row?.artifact_id, file.key);
    materials.set(file.key, String(row.artifact_id));
  }
  const assets = (keys: string[]) =>
    keys.map((k) => {
      const f = materials.get(k);
      assert(f, k);
      return f;
    });
  const original = await db.queryAll(
    "SELECT protocol_id,record_id,revision,envelope_json FROM core_record_revisions WHERE org_id=:org AND project_id=:pid",
    { org, pid },
  );
  const pins = new Map<string, Pin>();
  const guides = chapters(dir);
  for (const g of guides) {
    const lookup = new Map(g.rows.map((r, i) => [r.title, i]));
    for (const r of original.filter((o) => o.protocol_id === protocolId(g.key))) {
      const env = JSON.parse(String(r.envelope_json));
      const index = lookup.get(env.data.title);
      if (index === undefined || !(r.revision === 1 || (g.revision?.index === index && r.revision === 2)))
        continue;
      const { date: _, ...expected } = r.revision === 1 ? g.rows[index]! : g.revision!.data;
      assert.deepEqual(env.data, expected);
      const key =
        g.key + ":" + (g.key === "passport" ? env.data.accession : index) + (r.revision === 2 ? "v2" : "");
      assert(!pins.has(key), key);
      pins.set(key, { record_id: String(r.record_id), revision: Number(r.revision) });
    }
  }
  const anchor = (key: string) => {
    const pin = pins.get(key);
    assert(pin, key);
    return pin;
  };
  for (const s of scenes) {
    anchor(s.source);
    assets(s.files);
  }
  assert.equal(anchor("flower:2v2").record_id, anchor("flower:2").record_id);
  const library: Library = new Map();
  await importRegisters(ctx, data.books, materials, library);
  await operations(ctx, data, library, materials);
  const take = (book: string, index: number | string = 0) => {
    const { pins, book: b } = library.get(book)!;
    const p =
      pins[typeof index === "string" ? b.rows.findIndex((r) => r.ji === index || r.sample === index) : index];
    assert(p, book + " " + index);
    return p;
  };
  const examples: Record<string, Pin[]> = {
    "03": [take("expenses", 1)],
    "04": [take("field0", "JI1713")],
    "05": [take("field1", "JI1713")],
    "06": [take("field2", "JI1713")],
    "07": [take("expenses", 5)],
    "08": [take("field3", "JI1713")],
    "09": [anchor("passport:JI1713")],
    "10": [take("field4", "JI1713")],
    "11": [take("field5", "JI1713")],
    "12": [take("dictionary")],
    "13": [
      take("custody", "JI3636"),
      take("custody", "JI3637"),
      anchor("passport:JI3637"),
      take("field6", "JI1713"),
    ],
    "15": [anchor("classic:0"), anchor("classic:1"), anchor("classic:2")],
    "16": [anchor("pods:0")],
    "17": [anchor("pods:2")],
    "18": [anchor("family:72"), anchor("family:299"), anchor("family:300")],
    "19": [anchor("passport:JI1713"), anchor("flower:0")],
    "20": [anchor("flower:2"), anchor("flower:3")],
    "21": [anchor("hits:240")],
    "23": [anchor("review:1")],
    "24": [anchor("review:3"), anchor("review:4")],
    "25": [anchor("review:6")],
    "26": [take("code", 8), take("gsa0", "JI1713")],
    "27": [take("gsa1"), take("gsa2"), take("gsa0", "JI1713")],
    "28": [anchor("flower:2v2"), anchor("release:5")],
  };
  const log: SceneLog[] = [];
  const logBook: Book = {
    key: "shift",
    title: "19 · 值班簿与独立复核（模拟）",
    author: "audit",
    day: "2025-04-23",
    question:
      "依次保留交班、同事质疑和复核结论。日期按教学情境。每次依据固定到指定记录版本，待查范围延续到下一届。",
    columns: {
      title: "值班条目",
      member: "签记",
      site: "地点",
      when: "情境时间",
      trigger: "为什么接手",
      detail: "当班原话",
      next: "交给谁",
      status: "处理范围",
      source: "性质",
    },
    rows: [],
    files: ["changes", "reviewindex"],
  };
  const insert = await publish(ctx, logBook);
  let carry: Pin | undefined;
  async function valid(who: Scientist, pin: Pin) {
    const history = await cmd<{
      chain_verified: boolean;
      revisions: { revision: number; integrity: { revision_digest: string }; audit: { created_by: string } }[];
    }>(who, "records.list_revisions", { record_id: pin.record_id });
    assert(history.chain_verified, "Unverified chain");
    const rev = history.revisions.find((r) => r.revision === pin.revision);
    assert(rev);
    return rev;
  }
  for (const [i, s] of scenes.entries()) {
    const start = performance.now(),
      bits: number[] = [],
      events: string[] = [],
      refs: Pin[] = [];
    const source = carry ? "延续原记录" : "独立场景";
    if (carry) {
      assert.deepEqual(log.at(-1)?.bits, [0, 1, 2, 3]);
      await valid(s.team[0], carry);
    }
    const text = [s.before, s.question, s.decision],
      tasks = [crew[s.team[1]].name + " · " + s.constraint, crew[s.team[2]].name + " · " + s.objective, s.next];
    let entry: Step | undefined;
    const title = s.id + " · " + s.title;
    let first = 0;
    for (const j of [0, 1, 2] as const) {
      const who = s.team[j],
        iso = s.dates[j],
        status = j === 0 ? "接件" : j === 1 ? "请复核" : s.held ? "待补证据" : "本项已核";
      const row = {
        title: title + " · " + purpose[j]!,
        member: crew[who].name,
        site: s.place,
        when: iso,
        trigger: s.trigger,
        detail: text[j]!,
        next: tasks[j]!,
        status,
        source: "教学模拟 · 角色发言，非原作者引语",
      };
      logBook.rows.push(row);
      const pin = (await insert(who, new Date(iso).toISOString().replace(".000Z", "Z"), [row]))[0]!;
      if (!j) first = (performance.now() - start) / 1000;
      refs.push(pin);
      const proof = await valid(who, pin);
      assert.equal(proof.audit.created_by, crew[who].email);
      const previous = entry?.entry_id;
      const linked =
        j === 0
          ? [pin, ...(carry ? [carry] : [])]
          : j === 1
            ? [pin]
            : [pin, anchor(s.source), ...(examples[s.id] ?? [])];
      const state = j < 2 ? "open" : s.held ? "returned" : "closed";
      entry = await cmd<Step>(who, "journal.append", {
        ...(previous ? { previous_id: previous } : { title, section: s.act, site: s.place, simulation: true }),
        occurred_at: iso,
        state,
        body: (j === 0 ? s.trigger + "。\n\n" : "") + text[j],
        next_step: tasks[j],
        records: linked,
        artifact_ids: j === 2 ? assets(s.files) : [],
      });
      assert(entry.actor_id === crew[who].email && entry.author.startsWith(crew[who].name));
      assert.equal(entry.previous_id, previous ?? null);
      assert.equal(entry.state, state);
      assert.equal(entry.references[0]!.digest, proof.integrity.revision_digest);
      assert.equal(entry.references.length, linked.length);
      assert.equal(entry.materials.length, j === 2 ? s.files.length : 0);
      events.push(entry.entry_id);
      assert.equal(bits.length, j);
      bits.push(j);
    }
    const check = await cmd<{ items: Step[] }>(s.team[2], "journal.list", { thread_id: entry!.thread_id });
    assert.deepEqual(
      check.items.map((e) => e.entry_id),
      events,
    );
    assert.equal(new Set(check.items.map((e) => e.actor_id)).size, 3);
    assert.equal(check.items.at(-1)!.state, s.held ? "returned" : "closed");
    for (const ref of check.items.flatMap((e) => e.references)) {
      assert.equal((await valid(s.team[2], ref)).integrity.revision_digest, ref.digest);
    }
    bits.push(3);
    assert.deepEqual(
      bits,
      checkpoints.map((_, j) => j),
    );
    log.push({
      id: s.id,
      thread: entry!.thread_id,
      source,
      refs,
      bits,
      events,
      decision: entry!.state,
      sec: (performance.now() - start) / 1000,
      first: { s: first, at: "Records", label: "签记录入" },
    });
    carry = refs[2];
    console.log("SCENE_PASSED", s.id, s.title, entry!.state);
  }
  assert.deepEqual(
    log.filter((l) => l.decision === "returned").map((l) => l.id),
    continuity.threads,
  );
  await freeze(
    ctx,
    logBook,
    log.flatMap((l) => l.refs),
    materials,
    "本册 28 场，21 场在限定范围内交接，七场明确留置。发表不解除留置。",
    library,
  );
  await collaborate(ctx, log, library, assets);
  return { log, stats: data.stats };
}
async function collaborate(ctx: Context, log: SceneLog[], library: Library, assets: (keys: string[]) => string[]) {
  const { cmd } = ctx;
  const address = (role: Scientist) => crew[role].name + " <" + crew[role].email + ">";
  for (const [i, s] of scenes.entries()) {
    const report = log[i]!,
      signatures = report.refs.map((p) => p.record_id);
    if (letters[s.id]) {
      let thread_id: string | undefined;
      for (const j of [0, 1] as const) {
        const iso = new Date(Date.parse(s.dates[j]) + 18 * 60000).toISOString().replace(".000Z", "Z");
        const letter = await cmd<{ thread_id: string }>(s.team[j], "correspondence.record_inbound", {
          direction: "internal",
          subject: idOf(s.id) + " · " + s.title,
          thread_id,
          from_addr: address(s.team[j]),
          to_addrs: [address(s.team[j + 1]!)],
          body_text:
            crew[s.team[j + 1]!].name +
            "，\n\n" +
            letters[s.id]![j] +
            "\n\n" +
            crew[s.team[j]].name +
            " · " +
            s.place +
            "\n〔虚构的内部交接，未发送〕",
          linked_refs: signatures.slice(0, j + 1),
          sent_at: iso,
          received_at: iso,
        });
        thread_id = letter.thread_id;
      }
    }
    if (
      ["03", "05", "07", "09", "11", "13", "17", "18", "20", "21", "23", "24", "25", "26", "27", "28"].includes(
        s.id,
      )
    ) {
      const pending = i === 27 ? scenes.filter((a) => a.held) : [s];
      const held_at = new Date(Date.parse(s.dates[2]) + 42 * 60000).toISOString().replace(".000Z", "Z");
      await cmd(s.team[2], "meetings.create", {
        title: (s.held ? "留置复盘" : "交班复盘") + " · " + s.title,
        location: s.place + " · 教学模拟",
        held_at,
        attendees: [
          ...new Set([
            ...s.team,
            ...(i === 27 ? (Object.keys(crew).filter((k) => k !== "mendel") as Scientist[]) : []),
          ]),
        ].map((k) => crew[k].name),
        summary: s.constraint + "。" + s.question + "\n\n" + notice,
        decisions: [s.decision],
        action_items: pending.map((a) => ({ owner: crew[a.team[0]].name, text: a.next, done: false })),
        linked_refs: pending.flatMap((a) => log[Number(a.id) - 1]!.refs.map((p) => p.record_id)),
        artifact_ids: assets(s.files.slice(0, 2)),
      });
    }
  }
  for (const act of acts) {
    const parts = scenes.filter((s) => s.act === act),
      indices = parts.map((s) => Number(s.id) - 1);
    const { workflow_id, version } = await cmd("host", "workflows.publish", {
      title: act + " · 交班签记归档",
      nodes: parts.map((s, j) => ({
        kind: "protocol",
        id: "entry_" + s.id,
        title: s.id + " · " + s.title + (s.held ? "（仅归档退回单）" : ""),
        protocol_id: protocolId("team-shift"),
        version: "1.0.0",
        ...(j ? { after: [{ from: "entry_" + parts[j - 1]!.id }] } : {}),
      })),
    });
    const { run_id } = await cmd("host", "workflows.start", {
      workflow_id,
      version,
      label: "教学模拟 · 仅验签记齐备，科学疑点独立留置",
    });
    for (const i of indices)
      await cmd("host", "workflows.complete", {
        run_id,
        node_id: "entry_" + scenes[i]!.id,
        record_id: log[i]!.refs[2]!.record_id,
        note: scenes[i]!.decision,
      });
    await cmd("archives", "knowledge.add_note", {
      title: act + " · 交接索引",
      category: "methodology",
      maturity: "curated",
      tags: ["团队日志", "教学复原"],
      body:
        parts
          .map(
            (s) =>
              "### " +
              s.id +
              " · " +
              s.title +
              "\n" +
              s.trigger +
              "。" +
              s.decision +
              "\n" +
              (s.held ? "待补 · " : "下一步 · ") +
              s.next,
          )
          .join("\n\n") +
        "\n\n" +
        notice,
      linked_refs: indices.map((i) => log[i]!.refs[2]!.record_id),
      recorded_at: parts.at(-1)!.dates[2],
    });
  }
  const end = at("2025-04-23");
  const notes: [string, string, string[]][] = [
    [
      "从零开始 · 九位同事的交接簿",
      [
        premise,
        "从 Team Journal（团队日志）第一场读起。先读发起人的签记，猜一猜下一位会拒绝什么，再展开质疑与复核。每场底部可以调出当时的记录版本和今天能查到的原件。",
        ...Object.entries(crew).map(([k, v]) => v.name + " · " + v.title + "\n" + wants[k as keyof typeof crew]),
        "01–12 册保留论文证据。13–19 册从实物、环境、运行和预算追到值班签名。档案里的原件供今天回看，不代表当时已公开。",
      ].join("\n\n"),
      ["shift", "custody", "dictionary"],
    ],
    [
      "复核交接 · 七张还不能撤掉的签",
      scenes
        .filter((s) => s.held)
        .map((s) => s.id + " · " + s.title + "\n" + s.decision + "\n" + s.next)
        .join("\n\n") +
        "\n\n今天重读定稿，S37 有 79 项，S38 有 865 行，8 个简称未逐字匹配。早期版本的数量另记。门户另有十个表头待对照，详见 14.7 和 15 册。",
      ["shift", "field6", "dictionary"],
    ],
    [
      "接班练习 · 从冷库走到布尔诺",
      spine.join("\n\n") +
        "\n\n试查 JI1713、SZPS0415 和 CRR1021306。种质、分子样本、测序运行和 F2 个体各有自己的编号。杜若给下一届留的问题是，能不能只凭 S20 找出那 32 株？",
      ["custody", "gsa0", "field5", "code"],
    ],
  ];
  for (const [i, [title, body, books]] of notes.entries())
    await cmd("host", "knowledge.add_note", {
      title,
      body: body + "\n\n" + notice,
      category: "methodology",
      maturity: "curated",
      tags: ["团队日志", "教学复原"],
      pinned: i === 0,
      linked_refs: [
        ...books.map((k) => library.get(k)!.report),
        ...log.filter((l) => l.decision === "returned").map((l) => l.refs[2]!.record_id),
      ],
      artifact_ids: assets(
        i === 0 ? ["paper", "s1"] : i === 1 ? ["s7", "family", "changes"] : ["crosswalk", "ed7"],
      ),
      recorded_at: end,
    });
  const agenda = await cmd<{ federated_events: { source_id: string }[] }>("archives", "timeline.get_agenda", {});
  assert.equal(agenda.federated_events.filter((e) => e.source_id === "journal").length, 84);
}
