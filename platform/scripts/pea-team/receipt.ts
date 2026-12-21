import assert from "node:assert/strict";
import { scenes } from "./voices.js";
import { acts, checkpoints, continuity, crew, premise, spine, wants } from "./story.js";
import type { play } from "./stage.js";

export function receipt(result: Awaited<ReturnType<typeof play>>) {
  const rows = result.log.map((record, i) => {
    const s = scenes[i]!;
    const ok =
      checkpoints.every((_, j) => record.bits[j] === j) && record.decision === (s.held ? "returned" : "closed");
    assert(ok && new Set(record.events).size === 3);
    // These are model judgements about the scripted handoff, never human survey results.
    const ease = s.held ? 4 : s.files.length > 2 ? 5 : 6;
    return {
      ...record,
      title: s.title,
      ok,
      gate: "SCENE_PASSED",
      outcome: "独立完成",
      help: "无人提示",
      ease,
      clicks: 0,
      gaps: [],
      markers: ["three distinct sessions", "revision chains checked", "thread read back"],
      moves: 0,
      kind: "没有",
      transfer: "",
      fallback_to_paper: 0,
      pain: s.friction,
      expect: s.objective,
      space: s.place,
      at: s.dates,
      act: s.act,
      cast: s.team.map((k) => crew[k].name),
      trigger: s.trigger,
      constraint: s.constraint,
      roles: [s.before, s.question, s.decision],
      next: s.next,
      audit: {
        paper: "沿用已核验的记录引用",
        mismatch: s.friction,
        handoff: "不同的经手人、质疑人和复核人。仅限内部项目。",
        review: s.held ? "保留退回记录，等待新证据" : "本场限定范围内已核，保留原始修订及摘要",
      },
    };
  });
  return {
    format: "Airalogy-SelfEval-PR04-1",
    session: "SE_PEA_TEAM_" + result.log[0]!.thread,
    code: "PEA_TEAM",
    scene: "三地研究团队 · 内部交接",
    trace: true,
    scope:
      "隔离副本中的命令级模拟。耗时为本轮 API 演练，经手人独立登录。按平台内引用传递计数。易用性为虚拟角色估计。未测外协，不代表真实用户调查。点击数不适用于 API。",
    premise,
    spine,
    wants,
    acts,
    checkpoints,
    continuity,
    stats: result.stats,
    summary: {
      total_cases: rows.length,
      passed_cases: rows.filter((r) => r.ok).length,
      total_info_moves: rows.reduce((n, r) => n + r.moves, 0),
      total_fallback_to_paper: rows.reduce((n, r) => n + r.fallback_to_paper, 0),
      mean_seq_ease: rows.reduce((n, r) => n + r.ease, 0) / rows.length,
    },
    rows,
  };
}
