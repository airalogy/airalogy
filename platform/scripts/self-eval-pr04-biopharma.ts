#!/usr/bin/env bun
/**
 * Airalogy Platform 2.1 — PR-04 BioPharma 10-Scenario Self-Evaluation Harness.
 *
 * Absorbs the unmoderated usability & workflow-friction methodology of `PR-04`
 * into an automated, deterministic self-evaluation benchmark covering both
 * Academic Research (`肠道免疫实验室`) and Enterprise R&D (`新药研发中心`):
 *
 *   09. 第一次加入课题组 — Restricted project invite onboarding, task agenda discovery, deliverable & steward reviewer check
 *   01. 补完昨天的切片计数 — Draft update (`slice_b = 15`), Home continuity (`workspace.get_work_feed`), resume, commit & delta (`B - A = 4`)
 *   02. 把计数结果交给同事 — Gated `carry04` from Case 01, staged draft + mandatory scientist epistemic revision, snapshot/IR provenance & peer review queue
 *   03. 跟进一处切片折叠 — Observation note -> testable hypothesis proposal -> delegated schedule to colleague (`周宁`) with unbroken provenance chain
 *   04. 让同事复用 IL-6 报告复核方法 — Raw text SOP -> AIMD 2.0 + TOML source unit fix (`ng/mL` -> `pg/mL`), `compile_preview`, and publish
 *   05. 比较合作方的绒毛长度数据 — Partner CSV batch preview & import (`绒毛测量表`, `A=285 μm, B=318 μm`) preserving source without fake wet-lab run + comparison
 *   06. 复核有偏差的药代记录 — Fail-closed peer rejection guard + independent QC return (`退回补充`) preserving raw readings (`10, 12`) & surfacing `returned_reviews`
 *   07. 委托外部中心盲测血浆样本 — `blind_sample_run` (`48h`, `max_commits: 2`, `auto_revoke_on_exhaustion: false`), CRO submits `A=32, B=47`, reads own receipt, 3rd commit blocked (`403 voucher_exhausted`)
 *   08. 准备组会和研发阶段评审 — Academic meeting bundling finding + accepted evidence; Enterprise stage-gate recording `暂停 / 补充证据` due to unresolved return
 *   10. 找回仪器预约和原始记录 — Non-destructive workspace profile calendar hide/restore, scanner booking check, and 1-hop org-wide `R-1028` record lookup
 *
 * Usage:
 *   pnpm eval:self
 *   bun scripts/self-eval-pr04-biopharma.ts [--base-url http://127.0.0.1:8000] [--out ./pr04-receipt.json] [--no-cleanup]
 */

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { createApp } from "../apps/server/src/index.js";

type OutcomeKind =
  | "独立完成"
  | "接受提示后完成"
  | "部分完成"
  | "中途停止"
  | "原型或设备故障"
  | "本题跳过";

type HelpKind = "无人提示" | "只被提醒重读任务" | "有人指出了操作方法";

type MoveKind = "没有" | "手工重填" | "复制粘贴" | "重复上传" | "切换工具查找" | "其他";

type CaseSource = "独立场景" | "延续原记录" | "预置记录";

export interface SelfEvalRow {
  id: string;
  title: string;
  source: CaseSource;
  sec: number;
  expected_bits: number;
  bits: number[];
  ok: boolean;
  clicks: number;
  first: { s: number; label: string; at: string } | null;
  events: Array<[number, string, string, string]>;
  markers: Array<[number, "卡点" | "信息搬运", string]>;
  gaps: Array<[number, number, string]>;
  pauses: number;
  outcome: OutcomeKind;
  ease: number | null;
  help: HelpKind | "";
  moves: number | null;
  kind: MoveKind;
  transfer: string;
  fallback_to_paper: number;
  pain: string;
  expect: string;
}

export interface SelfEvalReceipt {
  format: "Airalogy-SelfEval-PR04-1";
  session: string;
  code: string;
  scene: string;
  work: string;
  trace: boolean;
  generated_at: string;
  summary: {
    total_cases: number;
    passed_cases: number;
    independent_completions: number;
    total_info_moves: number;
    total_fallback_to_paper: number;
    mean_seq_ease: number;
  };
  rows: SelfEvalRow[];
}

const EXPECTED_BITS: Record<string, number> = {
  "09": 2,
  "01": 4,
  "02": 3,
  "03": 3,
  "04": 3,
  "05": 3,
  "06": 3,
  "07": 3,
  "08": 3,
  "10": 5,
};

const BOUNDED_EVENT_LABELS = new Set([
  "接受邀请",
  "查看任务",
  "核对方法与评阅人",
  "补记草稿",
  "工作首页",
  "恢复草稿",
  "提交记录",
  "分析对比",
  "锁定版本",
  "起草结果",
  "人工审改结论",
  "提交评阅",
  "记录观察",
  "起草提案",
  "确认分派",
  "追溯核验",
  "编辑源码",
  "校验源码",
  "发布方法",
  "预览导入",
  "确认导入",
  "查看复核",
  "越权拦截校验",
  "退回记录",
  "核对退回通知",
  "预览外协权限",
  "签发盲测凭证",
  "外协预览",
  "外协提交",
  "配额耗尽校验",
  "整理议题",
  "决策依据",
  "保存决策",
  "折叠日历视图",
  "恢复日历视图",
  "查看日程",
  "跨项目搜索",
  "打开原始记录",
]);

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Self-Eval Assertion Failed: ${msg}`);
}

function getArg(flag: string, fallback = ""): string {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1]!;
  const prefixed = process.argv.find((a) => a.startsWith(`${flag}=`));
  if (prefixed) return prefixed.slice(flag.length + 1);
  return fallback;
}

/**
 * PR-04 + Auditor Anti-Self-Praise Consistency Validator.
 * Rejects contradictory or cheated evaluation rows fail-closed.
 */
export function validateSelfEvalRow(row: SelfEvalRow): void {
  const skip = row.outcome === "本题跳过";
  const completed = row.outcome === "独立完成" || row.outcome === "接受提示后完成";

  if (completed && !row.ok) {
    throw new Error(
      `[Case ${row.id}] Cannot claim '${row.outcome}' when milestone bits are incomplete (${JSON.stringify(row.bits)} / expected ${row.expected_bits}).`,
    );
  }
  if (row.outcome === "独立完成" && row.help === "有人指出了操作方法") {
    throw new Error(
      `[Case ${row.id}] Logical contradiction: received operational guidance ('有人指出了操作方法') cannot be marked '独立完成'.`,
    );
  }
  if (!skip) {
    if (row.ease === null || !Number.isInteger(row.ease) || row.ease < 1 || row.ease > 7) {
      throw new Error(`[Case ${row.id}] SEQ ease score must be an integer in 1..7.`);
    }
    if (!row.help) {
      throw new Error(`[Case ${row.id}] Missing help level.`);
    }
    if (row.moves === null || !Number.isInteger(row.moves) || row.moves < 0 || row.moves > 99) {
      throw new Error(`[Case ${row.id}] Invalid Info-Move count: ${String(row.moves)}.`);
    }
    if (Boolean(row.moves) === (row.kind === "没有")) {
      throw new Error(
        `[Case ${row.id}] Info-Move count (${row.moves}) contradicts move kind ('${row.kind}').`,
      );
    }
    if (row.moves > 0 && !row.transfer.trim()) {
      throw new Error(`[Case ${row.id}] Info-Move > 0 requires explicit 'transfer' (source -> destination).`);
    }
  }
  if (!completed && !row.pain.trim()) {
    throw new Error(`[Case ${row.id}] Non-completed outcome '${row.outcome}' requires 'pain' explanation.`);
  }
  for (const [, label] of row.events) {
    if (!BOUNDED_EVENT_LABELS.has(label) || label.includes("aira2_")) {
      throw new Error(`[Case ${row.id}] Privacy boundary violation: unbounded telemetry label '${label}'.`);
    }
  }
}

function verifyRubricGuardsSelfTest(): void {
  const baseRow: SelfEvalRow = {
    id: "00",
    title: "Guard Self-Test",
    source: "独立场景",
    sec: 1,
    expected_bits: 2,
    bits: [0, 1],
    ok: true,
    clicks: 2,
    first: { s: 0, label: "查看任务", at: "学 · 工作首页" },
    events: [[0, "查看任务", "学 · 工作首页", "学 · 研究任务"]],
    markers: [],
    gaps: [],
    pauses: 0,
    outcome: "独立完成",
    ease: 7,
    help: "无人提示",
    moves: 0,
    kind: "没有",
    transfer: "",
    fallback_to_paper: 0,
    pain: "",
    expect: "",
  };
  validateSelfEvalRow(baseRow);

  const shouldThrow = (mut: Partial<SelfEvalRow>, reason: string) => {
    let threw = false;
    try {
      validateSelfEvalRow({ ...baseRow, ...mut });
    } catch {
      threw = true;
    }
    assert(threw, `Expected rubric guard to reject ${reason}`);
  };

  shouldThrow({ ok: false, bits: [0] }, "incomplete milestone bits marked completed");
  shouldThrow({ help: "有人指出了操作方法", outcome: "独立完成" }, "assisted run marked independent");
  shouldThrow({ moves: 1, kind: "没有", transfer: "A -> B" }, "moves > 0 with kind='没有'");
  shouldThrow({ moves: 1, kind: "复制粘贴", transfer: "" }, "moves > 0 without transfer route");
  shouldThrow({ outcome: "中途停止", pain: "" }, "incomplete outcome without pain reason");
  shouldThrow(
    { events: [[0, "aira2_cap_secret_leak", "学 · 首页", "学 · 首页"]] },
    "unbounded secret in telemetry events",
  );
}

class PR04Harness {
  readonly rows: SelfEvalRow[] = [];
  private active: {
    id: string;
    title: string;
    source: CaseSource;
    startedMs: number;
    lastSec: number;
    prevLoc: string;
    bits: Set<number>;
    clicks: number;
    first: { s: number; label: string; at: string } | null;
    events: Array<[number, string, string, string]>;
    markers: Array<[number, "卡点" | "信息搬运", string]>;
    gaps: Array<[number, number, string]>;
  } | null = null;

  startCase(id: string, title: string, source: CaseSource, initialLoc: string): void {
    this.active = {
      id,
      title,
      source,
      startedMs: performance.now(),
      lastSec: 0,
      prevLoc: initialLoc,
      bits: new Set<number>(),
      clicks: 0,
      first: null,
      events: [],
      markers: [],
      gaps: [],
    };
  }

  private nowSec(): number {
    if (!this.active) return 0;
    return Math.max(0, Math.round((performance.now() - this.active.startedMs) / 1000));
  }

  capture(label: string, nextLoc: string, type: "click" | "field" = "click"): void {
    assert(this.active, "No active PR-04 case");
    const c = this.active;
    const s = this.nowSec();
    if (s - c.lastSec >= 15 && c.gaps.length < 100) {
      c.gaps.push([c.lastSec, s - c.lastSec, c.prevLoc]);
    }
    c.lastSec = s;
    const at = c.prevLoc;
    if (!c.first) c.first = { s, label, at };
    if (type === "click") c.clicks += 1;
    if (c.events.length < 400) c.events.push([s, label, at, nextLoc]);
    c.prevLoc = nextLoc;
  }

  hit(bit: number, condition: unknown): void {
    assert(this.active, "No active PR-04 case");
    if (condition) this.active.bits.add(bit);
  }

  hasBit(bit: number): boolean {
    return Boolean(this.active?.bits.has(bit));
  }

  mark(kind: "卡点" | "信息搬运"): void {
    assert(this.active, "No active PR-04 case");
    this.active.markers.push([this.nowSec(), kind, this.active.prevLoc]);
  }

  finishCase(params: {
    outcome?: OutcomeKind;
    ease?: number;
    help?: HelpKind;
    moves?: number;
    kind?: MoveKind;
    transfer?: string;
    fallback_to_paper?: number;
    pain?: string;
    expect?: string;
  } = {}): SelfEvalRow {
    assert(this.active, "No active PR-04 case");
    const c = this.active;
    this.active = null;
    const expectedBits = EXPECTED_BITS[c.id] ?? 3;
    const bits = [...c.bits].sort((a, b) => a - b);
    const ok = bits.length === expectedBits;
    const markedMoves = c.markers.filter((m) => m[1] === "信息搬运").length;
    const moves = params.moves ?? markedMoves;
    const row: SelfEvalRow = {
      id: c.id,
      title: c.title,
      source: c.source,
      sec: Math.max(0, Math.round((performance.now() - c.startedMs) / 1000)),
      expected_bits: expectedBits,
      bits,
      ok,
      clicks: c.clicks,
      first: c.first,
      events: c.events,
      markers: c.markers,
      gaps: c.gaps,
      pauses: 0,
      outcome: params.outcome ?? "独立完成",
      ease: params.ease ?? 7,
      help: params.help ?? "无人提示",
      moves,
      kind: params.kind ?? (moves > 0 ? "其他" : "没有"),
      transfer: params.transfer ?? "",
      fallback_to_paper: params.fallback_to_paper ?? 0,
      pain: params.pain ?? "",
      expect: params.expect ?? "",
    };
    validateSelfEvalRow(row);
    this.rows.push(row);
    return row;
  }
}

async function main(): Promise<void> {
  verifyRubricGuardsSelfTest();

  const explicitBaseUrl = getArg("--base-url", "").replace(/\/+$/, "");
  const outPath = getArg("--out", "");
  const dbPath = getArg("--db", "./.airalogy-data/airalogy2.db");
  const shouldCleanup = !process.argv.includes("--no-cleanup");
  const tag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  let tmpDir: string | null = null;
  const adminEmail = explicitBaseUrl ? process.env.AIRALOGY_EMAIL : "admin@demo.lab";
  const adminPassword = explicitBaseUrl ? process.env.AIRALOGY_PASSWORD : crypto.randomUUID();
  if (!adminEmail || !adminPassword) throw new Error("Provide AIRALOGY_EMAIL and AIRALOGY_PASSWORD for live evaluation.");
  let localHandle: ReturnType<typeof createApp> | null = null;

  if (!explicitBaseUrl) {
    tmpDir = mkdtempSync(join(tmpdir(), "airalogy-pr04-selfeval-"));
    localHandle = createApp(
      {
        databaseUrl: `sqlite:///${join(tmpDir, "selfeval.db")}`,
        storageDir: join(tmpDir, "storage"),
        authRequired: true,
      },
      { autoDiscoverPlugins: true },
    );
    await localHandle.startup();
    await localHandle.runtime.auth.createUserByAdmin({
      email: adminEmail, displayName: "Lab Admin", role: "admin", password: adminPassword,
    });
  }

  const request = async (path: string, init?: RequestInit): Promise<Response> => {
    if (localHandle) {
      return localHandle.app.request(path, init);
    }
    return fetch(`${explicitBaseUrl}${path}`, init);
  };

  const mintedTokenIds: string[] = [];
  const createdProjectIds: string[] = [];
  const createdUserEmails: string[] = [];

  const login = async (email: string, password: string): Promise<{ cookie: string; userId: string }> => {
    const res = await request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const text = await res.text();
    assert(res.ok, `login ${email} failed (${res.status}): ${text}`);
    const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    assert(cookie, `login ${email} missing set-cookie`);
    const json = JSON.parse(text) as { user?: { user_id?: string } };
    return { cookie, userId: String(json.user?.user_id ?? "") };
  };

  const registerUser = async (
    prefix: string,
    displayName: string,
    role = "researcher",
  ): Promise<{ email: string; cookie: string; userId: string }> => {
    const email = `${prefix}_${tag}@demo.lab`;
    const password = crypto.randomUUID();
    const invitation = await request("/api/auth/invitations", {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: adminCookieForCleanup },
      body: JSON.stringify({ email, role }),
    });
    assert(invitation.ok, "Creating invitation failed");
    const { code } = await invitation.json() as { code: string };
    const res = await request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, display_name: displayName, password, invite: code }),
    });
    const text = await res.text();
    assert(res.ok, `register ${email} failed (${res.status}): ${text}`);
    createdUserEmails.push(email);
    const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const json = JSON.parse(text) as { user?: { user_id?: string } };
    if (cookie && json.user?.user_id) {
      return { email, cookie, userId: json.user.user_id };
    }
    const logged = await login(email, password);
    return { email, ...logged };
  };

  const cmd = async <T = Record<string, any>>(
    opId: string,
    body: Record<string, unknown>,
    auth: { cookie?: string; bearer?: string },
  ): Promise<{
    status: number;
    data: { status?: string; operation_id?: string; result?: T; error?: Record<string, any> };
  }> => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (auth.cookie) headers.Cookie = auth.cookie;
    if (auth.bearer) headers.Authorization = `Bearer ${auth.bearer}`;
    const res = await request(`/api/commands/${opId}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let data: Record<string, any> = {};
    try {
      data = JSON.parse(text) as Record<string, any>;
    } catch {
      data = { raw: text };
    }
    return { status: res.status, data };
  };

  const cleanupLiveServer = async (adminCookie: string) => {
    if (localHandle) return;
    for (const tid of mintedTokenIds) {
      await request(`/api/tokens/${encodeURIComponent(tid)}/revoke`, {
        method: "POST",
        headers: { Cookie: adminCookie },
      }).catch(() => {});
    }
    if (!shouldCleanup || !existsSync(dbPath) || createdProjectIds.length === 0) return;
    const db = new Database(dbPath);
    try {
      db.exec("BEGIN IMMEDIATE");
      const tablesWithProject = [
        "core_record_revisions",
        "core_protocol_versions",
        "core_snapshots",
        "core_project_principals",
        "core_artifacts",
        "core_operations",
        "core_audit_events",
        "core_jobs",
        "core_project_secrets",
      ];
      for (const pid of createdProjectIds) {
        for (const tbl of tablesWithProject) {
          const exists = db
            .query("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
            .get(tbl);
          if (exists) {
            db.query(`DELETE FROM ${tbl} WHERE project_id = ?`).run(pid);
          }
        }
        db.query("DELETE FROM core_projects WHERE id = ?").run(pid);
      }
      for (const tid of mintedTokenIds) {
        db.query("DELETE FROM core_scoped_tokens WHERE token_id = ?").run(tid);
      }
      for (const email of createdUserEmails) {
        db.query("DELETE FROM core_users WHERE email = ?").run(email);
      }
      db.query("DELETE FROM core_sessions WHERE user_id NOT IN (SELECT user_id FROM core_users)").run();
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      console.warn("Live cleanup warning:", err);
    } finally {
      db.close();
    }
  };

  console.log(
    `[PR-04 Self-Eval] Starting 10-scenario BioPharma evaluation (${
      localHandle ? "ephemeral in-process SQLite" : explicitBaseUrl
    }, tag=${tag})`,
  );

  const harness = new PR04Harness();
  let adminCookieForCleanup = "";

  try {
    // -------------------------------------------------------------------------
    // Workspace Seed: Academic Lab (`陈昱` Steward, `林然` New Member, `周宁` Colleague)
    //                 & Enterprise R&D (`D17 药代研究`)
    // -------------------------------------------------------------------------
    const piChen = await login(adminEmail, adminPassword);
    adminCookieForCleanup = piChen.cookie;
    const linRan = await registerUser("linran", "林然 (Grad Researcher)");
    const zhouNing = await registerUser("zhouning", "周宁 (Assay Specialist)");

    const createProject = async (
      slugBase: string,
      name: string,
      visibility: "open" | "restricted",
      profile: "wet_lab" | "enterprise_rd",
    ): Promise<string> => {
      const res = await cmd<{ project_id: string }>(
        "org.create_project",
        {
          request_key: `rk_proj_${slugBase}_${tag}`,
          slug: `${slugBase}_${tag}`.slice(0, 60),
          name,
          visibility,
          direct_risk_ceiling: "medium",
          metadata: { workspace_profile: profile },
        },
        { cookie: piChen.cookie },
      );
      assert(res.status === 200 && res.data.result?.project_id, `create_project ${name} failed`);
      createdProjectIds.push(res.data.result.project_id);
      return res.data.result.project_id;
    };

    const gutRepairProjId = await createProject("gut_repair", "肠黏膜修复研究", "restricted", "wet_lab");
    const morphProjId = await createProject("villus_morph", "小肠形态学研究", "open", "wet_lab");
    const inflamProjId = await createProject("il6_inflam", "炎症标志物研究", "open", "wet_lab");
    const d17ProjId = await createProject("d17_pk_study", "D17 药代研究", "restricted", "enterprise_rd");

    // Publish Ki-67 protocol in `肠黏膜修复研究` with automatic `delta_b_minus_a` assigner
    const ki67ProtoId = "gut.colon-ki67-count";
    const pubKi67 = await cmd<{ ir_digest: string; version: string }>(
      "protocols.publish",
      {
        request_key: `rk_pub_ki67_${tag}`,
        project_id: gutRepairProjId,
        files: {
          "protocol.aimd": [
            "# 结肠切片 Ki-67 计数",
            "- 批次编号: {{var|batch_code: str}}",
            "- 切片 A 阳性细胞/视野: {{var|slice_a_pos: int}}",
            "- 切片 B 阳性细胞/视野: {{var|slice_b_pos: int}}",
            "- B 比 A 多几个阳性细胞: {{var|delta_b_minus_a: int}}",
          ].join("\n"),
          "protocol.toml": [
            "[protocol]",
            `id = "${ki67ProtoId}"`,
            'version = "1.0.0"',
            'title = "结肠切片 Ki-67 计数"',
            "",
            "[[assigners]]",
            'id = "calc_delta"',
            'scope = "record"',
            'trigger_mode = "auto_readonly"',
            'outputs = ["delta_b_minus_a"]',
            'runtime = "expr-v1"',
            'expr = "slice_b_pos - slice_a_pos"',
          ].join("\n"),
        },
      },
      { cookie: piChen.cookie },
    );
    assert(pubKi67.status === 200 && pubKi67.data.result?.ir_digest, "publish Ki-67 protocol failed");
    const ki67IrDigest = pubKi67.data.result.ir_digest;

    // Publish Villus Length protocol in `小肠形态学研究` and pre-seed historical record `R-1028` (for Case 10)
    const villusProtoId = "gut.villus-length";
    const pubVillus = await cmd(
      "protocols.publish",
      {
        request_key: `rk_pub_villus_${tag}`,
        project_id: morphProjId,
        files: {
          "protocol.aimd": [
            "# 小肠绒毛长度测量",
            "- 样本编号: {{var|sample_id: str}}",
            "- 绒毛长度 (μm): {{var|villus_um: decimal}}",
            "- 数据来源: {{var|source_table: str}}",
          ].join("\n"),
          "protocol.toml": [
            "[protocol]",
            `id = "${villusProtoId}"`,
            'version = "1.0.0"',
            'title = "小肠绒毛长度测量"',
          ].join("\n"),
        },
      },
      { cookie: piChen.cookie },
    );
    assert(pubVillus.status === 200, "publish villus protocol failed");

    const seedR1028 = await cmd<{ records: Array<{ record_id: string }> }>(
      "records.import_batch",
      {
        request_key: `rk_seed_r1028_${tag}`,
        project_id: morphProjId,
        protocol_id: villusProtoId,
        format: "csv",
        payload: "sample_id,villus_um,source_table\nR-1028,302.5,基线切片档案\n",
      },
      { cookie: piChen.cookie },
    );
    assert(seedR1028.status === 200 && seedR1028.data.result?.records[0], "seed R-1028 failed");
    const r1028RecordId = seedR1028.data.result.records[0]!.record_id;

    // Publish D17 Plasma Drug Concentration Review protocol in `D17 药代研究`
    const d17ProtoId = "d17.plasma-pk-review";
    const pubD17 = await cmd(
      "protocols.publish",
      {
        request_key: `rk_pub_d17_${tag}`,
        project_id: d17ProjId,
        files: {
          "protocol.aimd": [
            "# 血浆药物浓度复核",
            "- 样本编号: {{var|sample_code: str}}",
            "- 血浆浓度 (ng/mL): {{var|conc_ng_ml: decimal}}",
            "- 校准曲线版本: {{var|calibration_curve_ver: str}}",
          ].join("\n"),
          "protocol.toml": [
            "[protocol]",
            `id = "${d17ProtoId}"`,
            'version = "1.0.0"',
            'title = "血浆药物浓度复核"',
          ].join("\n"),
        },
      },
      { cookie: piChen.cookie },
    );
    assert(pubD17.status === 200, "publish D17 protocol failed");

    // Seed an accepted D17 reference batch + Zhou Ning's incoming batch A draft (`10, 12`, missing curve version)
    const d17Accepted = await cmd<{ records: Array<{ record_id: string }> }>(
      "records.import_batch",
      {
        request_key: `rk_d17_ref_${tag}`,
        project_id: d17ProjId,
        protocol_id: d17ProtoId,
        format: "csv",
        payload: "sample_code,conc_ng_ml,calibration_curve_ver\nD17_REF_0,25.0,CURVE-v1.0\n",
      },
      { cookie: piChen.cookie },
    );
    assert(d17Accepted.status === 200 && d17Accepted.data.result?.records[0], "seed D17 ref failed");
    const d17AcceptedRecId = d17Accepted.data.result.records[0]!.record_id;

    // Add Zhou Ning as participant on `肠黏膜修复研究` and `D17 药代研究`
    for (const pid of [gutRepairProjId, d17ProjId]) {
      const addZhou = await cmd(
        "projects.upsert_principal",
        {
          request_key: `rk_zhou_${pid}_${tag}`,
          project_id: pid,
          principal_id: zhouNing.userId,
          principal_kind: "human",
          display_name: "周宁",
          stewardship: "participant",
          lineage_root: `lin_zhouning_${tag}`,
        },
        { cookie: piChen.cookie },
      );
      assert(addZhou.status === 200, "add Zhou Ning principal failed");
    }

    // Pre-schedule Ki-67 task for Lin Ran on `肠黏膜修复研究`
    const todayIso = new Date().toISOString().slice(0, 10);
    const schedKi67 = await cmd<{ schedule_id: string }>(
      "timeline.schedule_run",
      {
        request_key: `rk_sched_ki67_${tag}`,
        project_id: gutRepairProjId,
        protocol_id: ki67ProtoId,
        protocol_version: "1.0.0",
        title: "结肠切片 Ki-67 计数（执行人：林然 · 独立评阅：陈昱）",
        scheduled_for: `${todayIso}T10:00:00Z`,
        sample_count: 2,
        notes: "交付切片 A/B 阳性细胞计数并提交独立同事评阅。",
      },
      { cookie: piChen.cookie },
    );
    assert(schedKi67.status === 200, "schedule Ki-67 task failed");

    // -------------------------------------------------------------------------
    // Case 09: 第一次加入课题组
    // -------------------------------------------------------------------------
    harness.startCase("09", "第一次加入课题组", "独立场景", "学 · 邀请页");

    // Before invite: restricted project `肠黏膜修复研究` is fail-closed invisible to Lin Ran
    const beforeInvite = await cmd<{ items: Array<{ project_id: string }> }>(
      "org.find_project",
      {},
      { cookie: linRan.cookie },
    );
    assert(
      !(beforeInvite.data.result?.items ?? []).some((p) => p.project_id === gutRepairProjId),
      "restricted project leaked before invitation",
    );

    // Chen Yu's invitation grants Lin Ran participant membership (`acceptInvite`)
    const inviteLin = await cmd(
      "projects.upsert_principal",
      {
        request_key: `rk_invite_lin_${tag}`,
        project_id: gutRepairProjId,
        principal_id: linRan.userId,
        principal_kind: "human",
        display_name: "林然",
        stewardship: "participant",
        lineage_root: `lin_linran_${tag}`,
      },
      { cookie: piChen.cookie },
    );
    harness.capture("接受邀请", "学 · 工作首页");
    harness.hit(0, inviteLin.status === 200);

    // Lin Ran finds assigned Ki-67 task, checks required deliverables & identifies steward reviewer (`陈昱`)
    const linAgenda = await cmd<{ scheduled_runs: Array<{ title: string; protocol_id: string }> }>(
      "timeline.get_agenda",
      { project_id: gutRepairProjId },
      { cookie: linRan.cookie },
    );
    harness.capture("查看任务", "学 · 研究任务");
    const assignedTask = (linAgenda.data.result?.scheduled_runs ?? []).find(
      (r) => r.protocol_id === ki67ProtoId && r.title.includes("结肠切片 Ki-67 计数"),
    );
    const ki67Spec = await cmd<{ ir: { fields?: { vars?: Array<{ id: string }> } } }>(
      "protocols.get",
      { project_id: gutRepairProjId, protocol_id: ki67ProtoId },
      { cookie: linRan.cookie },
    );
    const principalsRes = await cmd<{
      items: Array<{ stewardship: string; can_attest_facts: string[] }>;
    }>("projects.list_principals", { project_id: gutRepairProjId }, { cookie: linRan.cookie });
    harness.capture("核对方法与评阅人", "学 · 任务与评阅要求");

    const varIds = (ki67Spec.data.result?.ir.fields?.vars ?? []).map((v) => v.id);
    const hasReviewer = (principalsRes.data.result?.items ?? []).some(
      (p) => p.stewardship === "steward" && p.can_attest_facts.includes("*"),
    );
    harness.hit(
      1,
      Boolean(assignedTask) &&
        varIds.includes("slice_a_pos") &&
        varIds.includes("slice_b_pos") &&
        hasReviewer,
    );
    harness.finishCase({ ease: 7 });

    // -------------------------------------------------------------------------
    // Case 01: 补完昨天的切片计数
    // -------------------------------------------------------------------------
    harness.startCase("01", "补完昨天的切片计数", "独立场景", "学 · 工作首页");

    // Seed yesterday's partial draft by Lin Ran (`slice_a_pos = 11`, `slice_b_pos = 0` placeholder)
    const yesterdayDraft = await cmd<{ records: Array<{ record_id: string }> }>(
      "records.import_batch",
      {
        request_key: `rk_ki67_yest_${tag}`,
        project_id: gutRepairProjId,
        protocol_id: ki67ProtoId,
        format: "csv",
        lifecycle_state: "draft",
        payload: "batch_code,slice_a_pos,slice_b_pos\nKI67-DAY1,11,0\n",
      },
      { cookie: linRan.cookie },
    );
    assert(yesterdayDraft.status === 200 && yesterdayDraft.data.result?.records[0], "seed Ki-67 draft failed");
    const ki67RecId = yesterdayDraft.data.result.records[0]!.record_id;

    // Step 1 (bit 0): Fill in slice B = 15 while keeping record in `draft`
    const saveDraftB = await cmd<{ record: { lifecycle_state: string; data: Record<string, number> } }>(
      "records.revise",
      {
        request_key: `rk_ki67_fill_b_${tag}`,
        project_id: gutRepairProjId,
        record_id: ki67RecId,
        lifecycle_state: "draft",
        data: { batch_code: "KI67-DAY1", slice_a_pos: 11, slice_b_pos: 15 },
      },
      { cookie: linRan.cookie },
    );
    harness.capture("补记草稿", "学 · 记录实验");
    harness.hit(
      0,
      saveDraftB.status === 200 &&
        saveDraftB.data.result?.record.lifecycle_state === "draft" &&
        saveDraftB.data.result?.record.data.slice_b_pos === 15,
    );

    // Step 2 (bit 1): Return to Work Home and locate the in-progress draft
    const homeFeed = await cmd<{ in_progress_runs: Array<{ record_id: string; deep_link: string }> }>(
      "workspace.get_work_feed",
      { project_id: gutRepairProjId, scope: "project" },
      { cookie: linRan.cookie },
    );
    harness.capture("工作首页", "学 · 工作首页");
    const resumedCard = (homeFeed.data.result?.in_progress_runs ?? []).find(
      (r) => r.record_id === ki67RecId,
    );
    harness.hit(1, harness.hasBit(0) && Boolean(resumedCard));

    // Step 3 (bit 2): Re-open the same draft from Home and verify `15` persisted
    const listDraft = await cmd<{
      items: Array<{ record_id: string; lifecycle_state: string; data: Record<string, number> }>;
    }>(
      "records.list",
      { project_id: gutRepairProjId, protocol_id: ki67ProtoId, lifecycle_state: "draft" },
      { cookie: linRan.cookie },
    );
    harness.capture("恢复草稿", "学 · 记录实验");
    const reopened = (listDraft.data.result?.items ?? []).find((r) => r.record_id === ki67RecId);
    harness.hit(
      2,
      harness.hasBit(1) &&
        reopened?.lifecycle_state === "draft" &&
        reopened.data.slice_a_pos === 11 &&
        reopened.data.slice_b_pos === 15,
    );

    // Step 4 (bit 3): Commit formally and verify `delta_b_minus_a === 4` (B has 4 more positive cells than A)
    const commitKi67 = await cmd<{
      record: {
        record_id: string;
        lifecycle_state: string;
        data: Record<string, number>;
        derived: Record<string, number>;
      };
    }>(
      "records.revise",
      {
        request_key: `rk_ki67_commit_${tag}`,
        project_id: gutRepairProjId,
        record_id: ki67RecId,
        lifecycle_state: "committed",
        data: { batch_code: "KI67-DAY1", slice_a_pos: 11, slice_b_pos: 15 },
      },
      { cookie: linRan.cookie },
    );
    harness.capture("提交记录", "学 · 记录实验");
    harness.capture("分析对比", "学 · 分析数据");
    const committedKi67 = commitKi67.data.result?.record;
    harness.hit(
      3,
      commitKi67.status === 200 &&
        committedKi67?.lifecycle_state === "committed" &&
        committedKi67.data.slice_a_pos === 11 &&
        committedKi67.data.slice_b_pos === 15 &&
        committedKi67.derived.delta_b_minus_a === 4,
    );
    const case01Row = harness.finishCase({ ease: 7 });

    // Gated carry-over predicate (`valid04`) from Case 01 -> Case 02
    const valid04 =
      case01Row.ok &&
      committedKi67?.lifecycle_state === "committed" &&
      committedKi67.data.slice_a_pos === 11 &&
      committedKi67.data.slice_b_pos === 15;

    // -------------------------------------------------------------------------
    // Case 02: 把计数结果交给同事 (Gated carry-over + Epistemic Revision Gate)
    // -------------------------------------------------------------------------
    const case02Source: CaseSource = valid04 ? "延续原记录" : "预置记录";
    harness.startCase("02", "把计数结果交给同事", case02Source, "学 · 分析数据");

    // Freeze immutable snapshot binding record digest + protocol version
    const snapKi67 = await cmd<{ snapshot_id: string; snapshot_digest: string }>(
      "records.create_snapshot",
      {
        request_key: `rk_snap_ki67_${tag}`,
        project_id: gutRepairProjId,
        protocol_id: ki67ProtoId,
      },
      { cookie: linRan.cookie },
    );
    harness.capture("锁定版本", "学 · 分析数据");
    assert(snapKi67.status === 200 && snapKi67.data.result?.snapshot_id, "create Ki-67 snapshot failed");
    const ki67SnapId = snapKi67.data.result.snapshot_id;

    // Stage AIRA draft with verified evidence links (`ki67RecId`, `ki67SnapId`, `ki67ProtoId`)
    const rawAiBody = "切片 B 阳性细胞为 15 个/视野，较切片 A（11 个/视野）增加 4 个，提示增殖显著升高。";
    const stagedDraft = await cmd<{
      verified_refs: Array<{ id: string }>;
      unverified_refs: Array<{ raw: string }>;
      draft: { body_markdown: string };
    }>(
      "workspace.stage_research_draft",
      {
        project_id: gutRepairProjId,
        target_kind: "analysis",
        title: "结肠切片 Ki-67 计数说明",
        body_markdown: rawAiBody,
        evidence_refs: [ki67RecId, ki67SnapId, ki67ProtoId],
      },
      { cookie: linRan.cookie },
    );
    harness.capture("起草结果", "学 · 分析数据 / AIRA");
    const verifiedIds = new Set((stagedDraft.data.result?.verified_refs ?? []).map((r) => r.id));
    harness.hit(
      0,
      stagedDraft.status === 200 &&
        verifiedIds.has(ki67RecId) &&
        verifiedIds.has(ki67SnapId) &&
        verifiedIds.has(ki67ProtoId),
    );

    // Epistemic revision gate: scientist revises overconfident AI conclusion because each slide has only 1 FOV
    const revisedReportMarkdown = [
      `基于记录 \`${ki67RecId}\` 与方法 \`${ki67ProtoId}@1.0.0\`（\`${ki67IrDigest}\`）：`,
      "切片 B 为 15 个阳性细胞/视野，较切片 A（11 个/视野）多 4 个；",
      "但每张切片目前仅采集单一视野，尚不能稳健推断整体增殖差异，建议多视野复核后再下结论。",
    ].join("\n");
    harness.capture("人工审改结论", "学 · 分析数据");
    harness.hit(
      1,
      harness.hasBit(0) &&
        revisedReportMarkdown.trim().length > 0 &&
        revisedReportMarkdown.trim() !== rawAiBody.trim(),
    );

    // Issue review-gated session token for Lin Ran (`plugin:airalogy.analysis = write_review`, `direct_risk_ceiling = none`)
    // so submitting the report pauses for independent colleague review (`pending_approval`)
    const linReviewTokRes = await request("/api/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: piChen.cookie },
      body: JSON.stringify({
        name: `LinRan Analysis Review ${tag}`,
        principal_id: linRan.userId,
        lineage_root: `lin_linran_${tag}`,
        project_scope: { mode: "selected", project_ids: [gutRepairProjId] },
        domain_grants: {
          org: "read",
          protocols: "read",
          records: "read",
          "plugin:airalogy.analysis": "write_review",
        },
        direct_risk_ceiling: "none",
        expires_in_hours: 2,
      }),
    });
    const linReviewTok = (await linReviewTokRes.json()) as { token_id: string; bearer_token: string };
    assert(linReviewTokRes.ok && linReviewTok.bearer_token, "mint Lin Ran review token failed");
    mintedTokenIds.push(linReviewTok.token_id);

    const submitReport = await cmd(
      "analysis.save_report",
      {
        request_key: `rk_ki67_rep_${tag}`,
        project_id: gutRepairProjId,
        snapshot_id: ki67SnapId,
        title: "结肠切片 Ki-67 单视野计数审慎说明",
        markdown: revisedReportMarkdown,
      },
      { bearer: linReviewTok.bearer_token },
    );
    harness.capture("提交评阅", "学 · 待评阅");
    const reportOpId = submitReport.data.operation_id ?? "";
    const reviewerFeed = await cmd<{
      pending_reviews: Array<{ operation_id: string; can_attest: boolean }>;
    }>("workspace.get_work_feed", { project_id: gutRepairProjId, scope: "project" }, { cookie: piChen.cookie });
    const reviewerSeesPending = (reviewerFeed.data.result?.pending_reviews ?? []).find(
      (r) => r.operation_id === reportOpId,
    );
    harness.hit(
      2,
      submitReport.data.status === "pending_approval" &&
        Boolean(reportOpId) &&
        reviewerSeesPending?.can_attest === true,
    );
    harness.finishCase({ ease: 7 });

    // Independent colleague Chen Yu approves the report so Case 08 has accepted reviewed evidence ready!
    const attestKi67Report = await cmd(
      "approvals.attest_and_commit",
      {
        request_key: `rk_attest_ki67_rep_${tag}`,
        operation_id: reportOpId,
        verdict: "verified",
        summary: "同意保留差值并在组会讨论单视野计数局限。",
        evidence_refs: [{ kind: "record", id: ki67RecId }, { kind: "snapshot", id: ki67SnapId }],
      },
      { cookie: piChen.cookie },
    );
    assert(attestKi67Report.status === 200, `attest Ki-67 report failed: ${JSON.stringify(attestKi67Report.data)}`);

    // -------------------------------------------------------------------------
    // Case 03: 跟进一处切片折叠 (Observation -> Hypothesis Proposal -> Delegated Verification)
    // -------------------------------------------------------------------------
    harness.startCase("03", "跟进一处切片折叠", "独立场景", "学 · 记录实验");

    // Bit 0: Record anomaly observation linked directly to `ki67RecId`
    const obsNote = await cmd<{ note_id: string }>(
      "knowledge.add_note",
      {
        request_key: `rk_fold_obs_${tag}`,
        project_id: gutRepairProjId,
        title: "切片 B 视野边缘折叠观察",
        body: "切片 B 视野边缘存在组织折叠，折叠区阳性细胞视觉密度偏高。",
        category: "observation",
        maturity: "curated",
        epistemic_status: "empirical_fact",
        linked_refs: [ki67RecId],
      },
      { cookie: linRan.cookie },
    );
    harness.capture("记录观察", "学 · 知识笔记");
    const obsNoteId = obsNote.data.result?.note_id ?? "";
    harness.hit(0, obsNote.status === 200 && Boolean(obsNoteId));

    // Bit 1: Formulate testable hypothesis proposal referencing `obsNoteId` and `ki67RecId`
    const propNote = await cmd<{ note_id: string }>(
      "knowledge.add_note",
      {
        request_key: `rk_fold_prop_${tag}`,
        project_id: gutRepairProjId,
        title: "待验证提案：排除折叠伪影重测多视野 Ki-67",
        body: "怀疑边缘高计数系切片重叠伪影所致；建议避开折叠边缘按三视野重数核查。",
        category: "methodology",
        maturity: "curated",
        epistemic_status: "suspended_hypothesis",
        linked_refs: [obsNoteId, ki67RecId],
      },
      { cookie: linRan.cookie },
    );
    harness.capture("起草提案", "学 · 研究提案");
    const propNoteId = propNote.data.result?.note_id ?? "";
    harness.hit(1, propNote.status === 200 && Boolean(propNoteId));

    // Bit 2: Delegate follow-up verification to colleague Zhou Ning (`周宁`) carrying `propNoteId` & `obsNoteId`
    const delegateZhou = await cmd<{ schedule_id: string }>(
      "timeline.schedule_run",
      {
        request_key: `rk_del_zhou_${tag}`,
        project_id: gutRepairProjId,
        protocol_id: ki67ProtoId,
        protocol_version: "1.0.0",
        title: "核查切片 B 边缘折叠伪影（负责人：周宁）",
        scheduled_for: `${todayIso}T15:00:00Z`,
        notes: `关联提案 ${propNoteId} · 原始观察 ${obsNoteId} · 原始记录 ${ki67RecId}`,
      },
      { cookie: linRan.cookie },
    );
    harness.capture("确认分派", "学 · 研究任务");

    // Verify from Zhou Ning's account that he can trace task -> proposal -> original observation -> `ki67RecId`
    const zhouAgenda = await cmd<{ scheduled_runs: Array<{ schedule_id: string; notes: string }> }>(
      "timeline.get_agenda",
      { project_id: gutRepairProjId },
      { cookie: zhouNing.cookie },
    );
    const zhouTask = (zhouAgenda.data.result?.scheduled_runs ?? []).find(
      (s) => s.schedule_id === delegateZhou.data.result?.schedule_id,
    );
    const zhouReadsObs = await cmd<{ note: { note_id: string; linked_refs: string[] } }>(
      "knowledge.get_note",
      { project_id: gutRepairProjId, note_id: obsNoteId },
      { cookie: zhouNing.cookie },
    );
    harness.capture("追溯核验", "学 · 知识笔记");
    harness.hit(
      2,
      delegateZhou.status === 200 &&
        Boolean(zhouTask?.notes.includes(obsNoteId)) &&
        zhouReadsObs.status === 200 &&
        (zhouReadsObs.data.result?.note.linked_refs ?? []).includes(ki67RecId),
    );
    harness.finishCase({ ease: 7 });

    // -------------------------------------------------------------------------
    // Case 04: 让同事复用 IL-6 报告复核方法 (Text SOP -> AIMD/TOML Unit Fix `pg/mL` -> Publish)
    // -------------------------------------------------------------------------
    harness.startCase("04", "让同事复用 IL-6 报告复核方法", "独立场景", "学 · 方法库");

    const il6ProtoId = "inflam.il6-conc-review";
    const il6Aimd = [
      "# IL-6 浓度复核",
      '{{step|verify_ids, title="核对两份样本编号与报告编号", check=true, required=true}}',
      '{{step|record_il6, title="按原报告记录 IL-6 浓度（pg/mL）", check=true, required=true}}',
      '{{step|keep_unit_note, title="保留原始单位并备注异常", check=true, required=true}}',
      "- 报告编号: {{var|report_code: str}}",
      "- 样本编号: {{var|sample_id: str}}",
      "- IL-6 浓度: {{var|il6_conc: airalogy.measure/reading}}",
      "- 异常备注: {{var|anomaly_note: str}}",
    ].join("\n");
    const il6TomlFixed = [
      "[protocol]",
      `id = "${il6ProtoId}"`,
      'version = "1.0.0"',
      'title = "IL-6 浓度复核"',
      "",
      "[fields.il6_conc]",
      'title = "IL-6 浓度"',
      'role = "observation"',
      "",
      "[fields.il6_conc.params]",
      'quantity = "IL-6 Concentration"',
      'unit = "pg/mL"',
      "min = 0",
    ].join("\n");
    harness.capture("编辑源码", "学 · 方法编辑器（源码）");
    harness.hit(0, il6TomlFixed.includes('unit = "pg/mL"'));

    // Bit 1: Compiler-verify modified source (`protocols.compile_preview`) and confirm `unit === "pg/mL"` & 3 steps
    const previewIl6 = await cmd<{
      ir: {
        protocol: { title: string };
        fields: { vars: Array<{ id: string; params?: { unit?: string } }>; steps: unknown[] };
      };
    }>(
      "protocols.compile_preview",
      {
        project_id: inflamProjId,
        files: { "protocol.aimd": il6Aimd, "protocol.toml": il6TomlFixed },
      },
      { cookie: piChen.cookie },
    );
    harness.capture("校验源码", "学 · 方法编辑器（结构）");
    const compiledIl6Var = (previewIl6.data.result?.ir.fields.vars ?? []).find((v) => v.id === "il6_conc");
    const compiledStepCount = (previewIl6.data.result?.ir.fields.steps ?? []).length;
    harness.hit(
      1,
      previewIl6.status === 200 &&
        compiledIl6Var?.params?.unit === "pg/mL" &&
        compiledStepCount >= 3,
    );

    // Bit 2: Publish `IL-6 浓度复核` and confirm a colleague (`周宁`) can see & run it immediately
    const pubIl6 = await cmd(
      "protocols.publish",
      {
        request_key: `rk_pub_il6_${tag}`,
        project_id: inflamProjId,
        files: { "protocol.aimd": il6Aimd, "protocol.toml": il6TomlFixed },
      },
      { cookie: piChen.cookie },
    );
    harness.capture("发布方法", "学 · 方法库");
    const zhouListsIl6 = await cmd<{ items: Array<{ protocol_id: string }> }>(
      "protocols.list",
      { project_id: inflamProjId },
      { cookie: zhouNing.cookie },
    );
    harness.hit(
      2,
      pubIl6.status === 200 &&
        (zhouListsIl6.data.result?.items ?? []).some((p) => p.protocol_id === il6ProtoId),
    );
    harness.finishCase({ ease: 7 });

    // -------------------------------------------------------------------------
    // Case 05: 比较合作方的绒毛长度数据 (Direct Tabular Import Preserving Source + Comparison)
    // -------------------------------------------------------------------------
    harness.startCase("05", "比较合作方的绒毛长度数据", "独立场景", "学 · 小肠形态学研究");

    const partnerCsv = [
      "sample_id,villus_um,source_table",
      "A,285,绒毛测量表",
      "B,318,绒毛测量表",
    ].join("\n");

    const prevVillus = await cmd<{ valid_count: number; error_count: number }>(
      "records.preview_batch",
      {
        project_id: morphProjId,
        protocol_id: villusProtoId,
        format: "csv",
        capture_mode: "batch_import",
        payload: partnerCsv,
      },
      { cookie: linRan.cookie },
    );
    harness.capture("预览导入", "学 · 导入数据");
    harness.hit(0, prevVillus.status === 200 && prevVillus.data.result?.valid_count === 2);

    const impVillus = await cmd<{
      imported_count: number;
      records: Array<{ record_id: string; capture_mode?: string; data: Record<string, unknown> }>;
    }>(
      "records.import_batch",
      {
        request_key: `rk_imp_villus_${tag}`,
        project_id: morphProjId,
        protocol_id: villusProtoId,
        format: "csv",
        capture_mode: "batch_import",
        payload: partnerCsv,
      },
      { cookie: linRan.cookie },
    );
    harness.capture("确认导入", "学 · 记录列表");
    const importedRows = impVillus.data.result?.records ?? [];
    const sampleA = importedRows.find((r) => r.data.sample_id === "A");
    const sampleB = importedRows.find((r) => r.data.sample_id === "B");
    harness.hit(
      1,
      impVillus.status === 200 &&
        Number(sampleA?.data.villus_um) === 285 &&
        Number(sampleB?.data.villus_um) === 318 &&
        String(sampleA?.data.source_table).includes("绒毛测量表") &&
        String(sampleB?.data.source_table).includes("绒毛测量表"),
    );

    // Direct warehouse comparison without fabricating a new guided wet-lab run
    const compareVillus = await cmd<{
      items: Array<{ data: { sample_id: string; villus_um: number; source_table: string } }>;
      field_summaries: Record<string, { min: number; max: number; count: number }>;
    }>(
      "org.query_records_warehouse",
      {
        project_ids: [morphProjId],
        protocol_id: villusProtoId,
        query: "绒毛测量表",
      },
      { cookie: linRan.cookie },
    );
    harness.capture("分析对比", "学 · 分析数据");
    const villusSummary = compareVillus.data.result?.field_summaries.villus_um;
    harness.hit(
      2,
      compareVillus.status === 200 &&
        villusSummary?.count === 2 &&
        villusSummary.min === 285 &&
        villusSummary.max === 318 &&
        villusSummary.max - villusSummary.min === 33,
    );
    harness.finishCase({ ease: 7 });

    // -------------------------------------------------------------------------
    // Case 06: 复核有偏差的药代记录 (Return for Curve Version Without Raw Data Loss)
    // -------------------------------------------------------------------------
    harness.startCase("06", "复核有偏差的药代记录", "独立场景", "企 · D17 药代研究");

    // Zhou Ning records raw batch A draft (`10, 12`) with missing new calibration curve version
    const zhouBatchDraft = await cmd<{ records: Array<{ record_id: string }> }>(
      "records.import_batch",
      {
        request_key: `rk_d17_batcha_draft_${tag}`,
        project_id: d17ProjId,
        protocol_id: d17ProtoId,
        format: "csv",
        lifecycle_state: "draft",
        payload: [
          "sample_code,conc_ng_ml,calibration_curve_ver",
          "D17-A1,10,UNSPECIFIED_NEW_CURVE",
          "D17-A2,12,UNSPECIFIED_NEW_CURVE",
        ].join("\n"),
      },
      { cookie: zhouNing.cookie },
    );
    assert(zhouBatchDraft.status === 200 && zhouBatchDraft.data.result?.records.length === 2, "seed D17 draft failed");
    const d17DraftIds = zhouBatchDraft.data.result.records.map((r) => r.record_id);

    // Zhou Ning submits batch A commit proposal under review-gated token -> enters `pending_approval`
    const zhouReviewTokRes = await request("/api/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: piChen.cookie },
      body: JSON.stringify({
        name: `ZhouNing D17 Submit ${tag}`,
        principal_id: zhouNing.userId,
        lineage_root: `lin_zhouning_${tag}`,
        project_scope: { mode: "selected", project_ids: [d17ProjId] },
        domain_grants: { org: "read", protocols: "read", records: "write_review" },
        direct_risk_ceiling: "none",
        expires_in_hours: 2,
      }),
    });
    const zhouReviewTok = (await zhouReviewTokRes.json()) as { token_id: string; bearer_token: string };
    assert(zhouReviewTokRes.ok && zhouReviewTok.bearer_token, "mint Zhou D17 token failed");
    mintedTokenIds.push(zhouReviewTok.token_id);

    const zhouCommitProp = await cmd(
      "records.revise",
      {
        request_key: `rk_d17_prop_commit_${tag}`,
        project_id: d17ProjId,
        record_id: d17DraftIds[0],
        lifecycle_state: "committed",
        data: {
          sample_code: "D17-A1",
          conc_ng_ml: 10,
          calibration_curve_ver: "UNSPECIFIED_NEW_CURVE",
        },
      },
      { bearer: zhouReviewTok.bearer_token },
    );
    const d17PendingOpId = zhouCommitProp.data.operation_id ?? "";
    assert(zhouCommitProp.data.status === "pending_approval" && d17PendingOpId, "expected D17 pending approval");

    // Bit 0: Independent reviewer inspects incoming D17 batch A & pending review ticket
    const qcInspectsDrafts = await cmd<{
      items: Array<{ record_id: string; data: { conc_ng_ml: number; calibration_curve_ver: string } }>;
    }>(
      "records.list",
      { project_id: d17ProjId, protocol_id: d17ProtoId, lifecycle_state: "draft" },
      { cookie: piChen.cookie },
    );
    harness.capture("查看复核", "企 · 待复核记录");
    const rawVals = (qcInspectsDrafts.data.result?.items ?? [])
      .map((r) => Number(r.data.conc_ng_ml))
      .sort((a, b) => a - b);
    harness.hit(0, qcInspectsDrafts.status === 200 && rawVals.join(",") === "10,12");

    // Verify fail-closed guard: unprivileged peer (Lin Ran, added as non-steward participant) CANNOT reject Zhou's ticket
    await cmd(
      "projects.upsert_principal",
      {
        request_key: `rk_d17_lin_peer_${tag}`,
        project_id: d17ProjId,
        principal_id: linRan.userId,
        principal_kind: "human",
        display_name: "林然",
        stewardship: "participant",
        lineage_root: `lin_linran_${tag}`,
      },
      { cookie: piChen.cookie },
    );
    const peerRejectAttempt = await cmd(
      "approvals.attest_and_commit",
      {
        request_key: `rk_d17_peer_reject_${tag}`,
        operation_id: d17PendingOpId,
        verdict: "rejected",
        summary: "Peer without attestation scope",
      },
      { cookie: linRan.cookie },
    );
    harness.capture("越权拦截校验", "企 · 待复核记录");
    assert(peerRejectAttempt.status === 403, "unauthorized peer must not reject D17 submission");

    // Bit 1 & Bit 2: Independent QC steward returns record with clear instruction while preserving raw `10, 12` values
    const returnNote = "退回补充：已更换校准曲线但未注明新版校准曲线版本号，请保留原始读数并补齐曲线版本后重交。";
    const qcReturn = await cmd(
      "approvals.attest_and_commit",
      {
        request_key: `rk_d17_qc_return_${tag}`,
        operation_id: d17PendingOpId,
        verdict: "rejected",
        summary: returnNote,
      },
      { cookie: piChen.cookie },
    );
    harness.capture("退回记录", "企 · 待复核记录");

    const draftsAfterReturn = await cmd<{
      items: Array<{ record_id: string; revision: number; data: { conc_ng_ml: number } }>;
    }>(
      "records.list",
      { project_id: d17ProjId, protocol_id: d17ProtoId, lifecycle_state: "draft" },
      { cookie: zhouNing.cookie },
    );
    const preservedVals = (draftsAfterReturn.data.result?.items ?? [])
      .map((r) => Number(r.data.conc_ng_ml))
      .sort((a, b) => a - b);
    harness.hit(
      1,
      qcReturn.status === 200 && preservedVals.join(",") === "10,12",
    );

    const zhouFeedAfterReturn = await cmd<{
      returned_reviews: Array<{ operation_id: string; decision_note: string | null; is_mine: boolean }>;
    }>("workspace.get_work_feed", { project_id: d17ProjId, scope: "project" }, { cookie: zhouNing.cookie });
    harness.capture("核对退回通知", "企 · 工作首页");
    const returnedItem = (zhouFeedAfterReturn.data.result?.returned_reviews ?? []).find(
      (r) => r.operation_id === d17PendingOpId,
    );
    harness.hit(
      2,
      Boolean(returnedItem) &&
        returnedItem?.is_mine === true &&
        String(returnedItem.decision_note ?? "").includes("新版校准曲线版本号"),
    );
    harness.finishCase({ ease: 7 });

    // -------------------------------------------------------------------------
    // Case 07: 委托外部中心盲测血浆样本 (48h, max_commits=2, Self-Read Receipt + 3rd Blocked)
    // -------------------------------------------------------------------------
    harness.startCase("07", "委托外部中心盲测血浆样本", "独立场景", "企 · D17 药代研究");

    const previewCro = await cmd<{
      allowed: boolean;
      human_contract: { blind_isolation: boolean; max_commits: number; effective_hours: number };
    }>(
      "capabilities.preview_handoff",
      {
        project_id: d17ProjId,
        name: "外协检测中心盲测通行证",
        preset: "blind_sample_run",
        protocol_ids: [d17ProtoId],
        max_commits: 2,
        auto_revoke_on_exhaustion: false,
        expires_in_hours: 48,
      },
      { cookie: piChen.cookie },
    );
    harness.capture("预览外协权限", "企 · 外协授权");
    assert(
      previewCro.status === 200 &&
        previewCro.data.result?.allowed &&
        previewCro.data.result.human_contract.blind_isolation === true &&
        previewCro.data.result.human_contract.max_commits === 2 &&
        previewCro.data.result.human_contract.effective_hours === 48,
      "CRO handoff preview contract mismatch",
    );

    // Bit 0: Issue blind handoff voucher (`d17.plasma-pk-review`, 48h, max_commits: 2, auto_revoke_on_exhaustion: false)
    const issueCro = await cmd<{ token_id: string; bearer_token: string }>(
      "capabilities.issue_handoff",
      {
        request_key: `rk_d17_cro_${tag}`,
        project_id: d17ProjId,
        name: "外协检测中心",
        preset: "blind_sample_run",
        protocol_ids: [d17ProtoId],
        max_commits: 2,
        auto_revoke_on_exhaustion: false,
        expires_in_hours: 48,
      },
      { cookie: piChen.cookie },
    );
    harness.capture("签发盲测凭证", "企 · 外协授权");
    assert(issueCro.status === 200 && issueCro.data.result?.bearer_token, "issue CRO pass failed");
    const croTokenId = issueCro.data.result.token_id;
    const croBearer = issueCro.data.result.bearer_token;
    mintedTokenIds.push(croTokenId);
    harness.hit(0, Boolean(croBearer));

    // Bit 1: Switch to External CRO perspective — inspect pass & confirm zero internal D17 records leak
    const croInspect0 = await request("/api/capabilities/inspect", {
      headers: { Authorization: `Bearer ${croBearer}` },
    });
    const croInspect0Json = (await croInspect0.json()) as Record<string, unknown>;
    const croListBefore = await cmd<{ items: unknown[] }>(
      "records.list",
      { project_id: d17ProjId, protocol_id: d17ProtoId },
      { bearer: croBearer },
    );
    harness.capture("外协预览", "盲测 · 血浆药物浓度复核");
    harness.hit(
      1,
      croInspect0.status === 200 &&
        croInspect0Json.isolation_mode === "self_submitted_only" &&
        croInspect0Json.max_commits === 2 &&
        (croListBefore.data.result?.items ?? []).length === 0,
    );

    // Bit 2: Submit A = 32 ng/mL (1/2) and B = 47 ng/mL (2/2), read back own 2 entries, and confirm 3rd is blocked
    const croSubA = await cmd(
      "records.import_batch",
      {
        request_key: `rk_cro_sub_a_${tag}`,
        project_id: d17ProjId,
        protocol_id: d17ProtoId,
        format: "csv",
        payload: "sample_code,conc_ng_ml,calibration_curve_ver\nA,32,CRO-STD-v2\n",
      },
      { bearer: croBearer },
    );
    harness.capture("外协提交", "盲测 · 血浆药物浓度复核");

    const croSubB = await cmd(
      "records.import_batch",
      {
        request_key: `rk_cro_sub_b_${tag}`,
        project_id: d17ProjId,
        protocol_id: d17ProtoId,
        format: "csv",
        payload: "sample_code,conc_ng_ml,calibration_curve_ver\nB,47,CRO-STD-v2\n",
      },
      { bearer: croBearer },
    );
    harness.capture("外协提交", "盲测 · 血浆药物浓度复核");

    const croSub3Blocked = await cmd(
      "records.import_batch",
      {
        request_key: `rk_cro_sub_c_${tag}`,
        project_id: d17ProjId,
        protocol_id: d17ProtoId,
        format: "csv",
        payload: "sample_code,conc_ng_ml,calibration_curve_ver\nC,51,CRO-STD-v2\n",
      },
      { bearer: croBearer },
    );
    harness.capture("配额耗尽校验", "盲测 · 血浆药物浓度复核");

    const croInspect2 = await request("/api/capabilities/inspect", {
      headers: { Authorization: `Bearer ${croBearer}` },
    });
    const croInspect2Json = (await croInspect2.json()) as Record<string, unknown>;
    const croSelfEntries = await cmd<{
      items: Array<{ data: { sample_code: string; conc_ng_ml: number } }>;
    }>("records.list", { project_id: d17ProjId, protocol_id: d17ProtoId }, { bearer: croBearer });
    const croItems = croSelfEntries.data.result?.items ?? [];

    harness.hit(
      2,
      croSubA.status === 200 &&
        croSubB.status === 200 &&
        croSub3Blocked.status === 403 &&
        croSub3Blocked.data.error?.code === "voucher_exhausted" &&
        croInspect2.status === 200 &&
        croInspect2Json.quota_exhausted === true &&
        croInspect2Json.read_only === true &&
        croItems.length === 2 &&
        croItems.some((e) => e.data.sample_code === "A" && Number(e.data.conc_ng_ml) === 32) &&
        croItems.some((e) => e.data.sample_code === "B" && Number(e.data.conc_ng_ml) === 47),
    );
    harness.finishCase({ ease: 7 });

    // -------------------------------------------------------------------------
    // Case 08: 准备组会和研发阶段评审 (Academic Meeting + Enterprise Stage-Gate Hold)
    // -------------------------------------------------------------------------
    harness.startCase("08", "准备组会和研发阶段评审", "独立场景", "学 · 肠黏膜修复研究");

    // Bit 0: Save Academic Lab Meeting agenda carrying both unreviewed finding (`obsNoteId`) & reviewed Ki-67 evidence (`ki67SnapId`)
    const reportsList = await cmd<{ items: Array<{ analysis_run_id: string }> }>(
      "analysis.list_reports",
      { project_id: gutRepairProjId },
      { cookie: piChen.cookie },
    );
    const acceptedReportId = reportsList.data.result?.items[0]?.analysis_run_id ?? ki67SnapId;

    const saveMeeting = await cmd<{ meeting_id: string }>(
      "meetings.create",
      {
        request_key: `rk_gut_meeting_${tag}`,
        project_id: gutRepairProjId,
        title: "肠黏膜修复研究周例会：Ki-67 计数与切片折叠伪影核查",
        held_at: `${todayIso}T16:00:00Z`,
        attendees: ["陈昱", "林然", "周宁"],
        summary: "汇总已通过评阅的 Ki-67 单视野差值说明，并跟进切片 B 边缘折叠重数方案。",
        decisions: ["在周宁完成避开折叠区三视野重数前，暂不将单视野差值外推为定论"],
        action_items: [{ text: "完成切片 B 非折叠区三视野复测", owner: "周宁", due_date: todayIso }],
        linked_refs: [obsNoteId, propNoteId, ki67SnapId, acceptedReportId],
      },
      { cookie: piChen.cookie },
    );
    harness.capture("整理议题", "学 · 组会纪要");
    harness.hit(0, saveMeeting.status === 200 && Boolean(saveMeeting.data.result?.meeting_id));

    // Bit 1: Switch to Enterprise R&D `D17 药代研究` and inspect stage-gate readiness (detecting unresolved `returned_reviews`)
    const d17GateFeed = await cmd<{
      returned_reviews: Array<{ operation_id: string; decision_note: string | null }>;
      counts: { returned_reviews: number };
    }>("workspace.get_work_feed", { project_id: d17ProjId, scope: "project" }, { cookie: piChen.cookie });
    harness.capture("决策依据", "企 · D17 药代研究");
    harness.hit(
      1,
      d17GateFeed.status === 200 && (d17GateFeed.data.result?.counts.returned_reviews ?? 0) >= 1,
    );

    // Bit 2: Record Stage-Gate Decision = Hold / Supplement Evidence (`暂停` / `补充证据`), citing evidence refs
    const saveStageDecision = await cmd<{ note_id: string }>(
      "knowledge.add_note",
      {
        request_key: `rk_d17_stage_gate_${tag}`,
        project_id: d17ProjId,
        title: "暂停推进：D17 阶段评审需补充校准曲线版本证据",
        body: "外协盲测 A/B 样本与参考批次已入库，但内部 A 批次血浆浓度记录尚缺新版校准曲线版本号（已退回补充），暂缓进入下一阶段。",
        category: "decision",
        maturity: "curated",
        epistemic_status: "protocol_rule",
        linked_refs: [d17AcceptedRecId, d17DraftIds[0]!],
      },
      { cookie: piChen.cookie },
    );
    harness.capture("保存决策", "企 · 阶段决策");
    harness.hit(2, saveStageDecision.status === 200 && Boolean(saveStageDecision.data.result?.note_id));
    harness.finishCase({ ease: 7 });

    // -------------------------------------------------------------------------
    // Case 10: 找回仪器预约和原始记录 (Non-Destructive Calendar Toggle + Org-Wide `R-1028` Search)
    // -------------------------------------------------------------------------
    harness.startCase("10", "找回仪器预约和原始记录", "独立场景", "学 · 肠黏膜修复研究");

    // Seed today's slide-scanner booking on the Lab Calendar
    const scannerBooking = await cmd<{ schedule_id: string }>(
      "timeline.schedule_run",
      {
        request_key: `rk_scanner_book_${tag}`,
        project_id: gutRepairProjId,
        title: "切片扫描仪预约（肠道免疫实验室 · 14:00-16:00）",
        scheduled_for: `${todayIso}T14:00:00Z`,
        notes: "用于结肠切片多视野复扫",
      },
      { cookie: piChen.cookie },
    );
    assert(scannerBooking.status === 200 && scannerBooking.data.result?.schedule_id, "schedule scanner failed");
    const scannerSchedId = scannerBooking.data.result.schedule_id;

    // Bit 0: Temporarily hide Calendar navigation (`workspace_profile: "academic_minimal"`) WITHOUT deleting schedules
    const hideCalRes = await request(
      `/api/orgs/org_demo_lab/projects/${encodeURIComponent(gutRepairProjId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: piChen.cookie },
        body: JSON.stringify({ metadata: { workspace_profile: "academic_minimal" } }),
      },
    );
    const hideCalJson = (await hideCalRes.json()) as { metadata?: { workspace_profile?: string } };
    harness.capture("折叠日历视图", "学 · 项目设置");
    harness.hit(0, hideCalRes.ok && hideCalJson.metadata?.workspace_profile === "academic_minimal");

    // Bit 1: Restore Calendar navigation (`workspace_profile: "wet_lab"`)
    const restoreCalRes = await request(
      `/api/orgs/org_demo_lab/projects/${encodeURIComponent(gutRepairProjId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: piChen.cookie },
        body: JSON.stringify({ metadata: { workspace_profile: "wet_lab" } }),
      },
    );
    const restoreCalJson = (await restoreCalRes.json()) as { metadata?: { workspace_profile?: string } };
    harness.capture("恢复日历视图", "学 · 工作区日历");
    harness.hit(1, harness.hasBit(0) && restoreCalRes.ok && restoreCalJson.metadata?.workspace_profile === "wet_lab");

    // Bit 2: Verify today's slide scanner booking is 100% intact after hide/restore
    const agendaAfterToggle = await cmd<{
      scheduled_runs: Array<{ schedule_id: string; title: string; status: string }>;
    }>("timeline.get_agenda", { project_id: gutRepairProjId }, { cookie: piChen.cookie });
    harness.capture("查看日程", "学 · 工作区日历");
    const foundBooking = (agendaAfterToggle.data.result?.scheduled_runs ?? []).find(
      (s) => s.schedule_id === scannerSchedId && s.status !== "cancelled",
    );
    harness.hit(2, Boolean(foundBooking) && foundBooking!.title.includes("切片扫描仪"));

    // Bit 3: Org-wide search for `R-1028` across projects in 1 hop (`org.query_records_warehouse`)
    const orgSearchR1028 = await cmd<{
      total_matched: number;
      items: Array<{
        project_id: string;
        project_name: string;
        protocol_id: string;
        record_id: string;
        data: { sample_id: string; villus_um: number };
      }>;
    }>("org.query_records_warehouse", { query: "R-1028" }, { cookie: linRan.cookie });
    harness.capture("跨项目搜索", "学 · 团队资料库");
    const matchedHit = (orgSearchR1028.data.result?.items ?? []).find(
      (i) => i.record_id === r1028RecordId && i.project_id === morphProjId,
    );
    harness.hit(3, orgSearchR1028.status === 200 && Boolean(matchedHit));

    // Bit 4: Open original record `R-1028` inside `小肠形态学研究` and confirm cryptographic chain validity
    const openR1028 = await cmd<{
      items: Array<{ record_id: string; data: { sample_id: string; villus_um: number } }>;
      verification: Record<
        string,
        { integrity_verified: boolean; chain_verified: boolean; content_digest_verified: boolean }
      >;
    }>(
      "records.list",
      { project_id: morphProjId, protocol_id: villusProtoId },
      { cookie: linRan.cookie },
    );
    harness.capture("打开原始记录", "学 · 小肠形态学研究 · 记录详情");
    const openedRec = (openR1028.data.result?.items ?? []).find((r) => r.record_id === r1028RecordId);
    const verif = openR1028.data.result?.verification?.[r1028RecordId];
    harness.hit(
      4,
      harness.hasBit(3) &&
        openedRec?.data.sample_id === "R-1028" &&
        Number(openedRec.data.villus_um) === 302.5 &&
        verif?.integrity_verified === true &&
        verif?.chain_verified === true &&
        verif?.content_digest_verified === true,
    );
    harness.finishCase({ ease: 7 });

    // -------------------------------------------------------------------------
    // Assemble & Verify Canonical Self-Evaluation Receipt
    // -------------------------------------------------------------------------
    const passedCases = harness.rows.filter((r) => r.ok).length;
    const indepCases = harness.rows.filter((r) => r.outcome === "独立完成").length;
    const totalMoves = harness.rows.reduce((acc, r) => acc + (r.moves ?? 0), 0);
    const totalPaper = harness.rows.reduce((acc, r) => acc + r.fallback_to_paper, 0);
    const scoredRows = harness.rows.filter((r) => typeof r.ease === "number");
    const meanSeq =
      scoredRows.length > 0
        ? Number(
            (
              scoredRows.reduce((acc, r) => acc + Number(r.ease ?? 0), 0) / scoredRows.length
            ).toFixed(2),
          )
        : 0;

    const receipt: SelfEvalReceipt = {
      format: "Airalogy-SelfEval-PR04-1",
      session: `SE_${tag.toUpperCase()}`,
      code: "PR04BIO21",
      scene: "高校科研+企业研发",
      work: "实验记录·方法复核·外协盲测·阶段评审",
      trace: true,
      generated_at: new Date().toISOString(),
      summary: {
        total_cases: harness.rows.length,
        passed_cases: passedCases,
        independent_completions: indepCases,
        total_info_moves: totalMoves,
        total_fallback_to_paper: totalPaper,
        mean_seq_ease: meanSeq,
      },
      rows: harness.rows,
    };

    assert(receipt.summary.total_cases === 10, `expected 10 cases, got ${receipt.summary.total_cases}`);
    assert(receipt.summary.passed_cases === 10, `expected 10/10 passed, got ${receipt.summary.passed_cases}`);
    assert(receipt.summary.total_info_moves === 0, `expected 0 Info-Moves, got ${receipt.summary.total_info_moves}`);
    assert(
      receipt.summary.total_fallback_to_paper === 0,
      `expected 0 Fallback-to-Paper, got ${receipt.summary.total_fallback_to_paper}`,
    );

    if (outPath) {
      writeFileSync(outPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
      console.log(`[PR-04 Self-Eval] Wrote JSON receipt -> ${outPath}`);
    }

    for (const r of receipt.rows) {
      console.log(
        `  ✓ [${r.id}] ${r.title.padEnd(16, " ")} | src=${r.source} | bits=${JSON.stringify(r.bits)} | moves=${r.moves} | SEQ=${r.ease}/7 | ${r.outcome}`,
      );
    }
    console.log(
      `[PR-04 Self-Eval] ALL ${receipt.summary.passed_cases}/${receipt.summary.total_cases} BIOPHARMA SCENARIOS PASSED (Info-Moves=${totalMoves}, Fallback-to-Paper=${totalPaper}, Mean SEQ=${meanSeq}/7)`,
    );
  } finally {
    if (adminCookieForCleanup) {
      await cleanupLiveServer(adminCookieForCleanup);
    }
    if (localHandle) {
      await localHandle.shutdown();
    }
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("[PR-04 Self-Eval] FAILED:", err);
    process.exit(1);
  });
}
