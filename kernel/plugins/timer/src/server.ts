/**
 * Official `airalogy.timer` 5-in-1 Isomorphic Plugin (ADR-002 / ADR-008).
 *
 * Replaces hardcoded `timer_seconds` / `StepTimerPill.vue` in Platform Core with an
 * optional, auditable `airalogy.timer/countdown` type whose actual elapsed duration
 * and start/completion timestamps are persisted in `record.data` and sealed by
 * RFC 8785 JCS SHA-256.
 */

import {
  agentSkillSpec,
  definePlugin,
  officialManifest,
  pluginDep,
  utilitySpec,
  widgetDef,
  type PluginDefinition,
} from "@airalogy/plugin-sdk";
import type { CoreTypeDescriptor } from "@airalogy/protocol-kernel";

const TIMER_CELL_RE = /^(\d+)\s*s\s*\/\s*(\d+)\s*s$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:([Zz])|([+-])(\d{2}):?(\d{2}))?)?$/;

const TIMER_PARAM_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  properties: {
    default_target_seconds: { type: "integer", minimum: 1, maximum: 604800 },
    min_seconds: { type: "integer", minimum: 0 },
    max_seconds: { type: "integer", minimum: 1 },
    allow_overrun: { type: "boolean" },
  },
};

const TIMER_WIRE_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["type_uri", "target_seconds", "elapsed_seconds"],
  properties: {
    type_uri: { const: "airalogy.timer/countdown" },
    target_seconds: { type: "integer", minimum: 1 },
    elapsed_seconds: { type: "integer", minimum: 0 },
    started_at: { anyOf: [{ type: "string", format: "date-time" }, { type: "null" }] },
    completed_at: { anyOf: [{ type: "string", format: "date-time" }, { type: "null" }] },
  },
};

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "timer",
  name: "Airalogy Benchtop Timer",
  description:
    "Pinnable benchtop countdown timer & stopwatch utilities for the global Benchtop Utility Pool and protocol utility cues (zero record.data pollution).",
  version: "2.0.0",
  kind: "hybrid",
  layer: "foundation",
  trustTier: "official_isolated",
  deps: [pluginDep("airalogy.core")],
  hostCaps: [],
  utilities: [
    utilitySpec({
      utilityUri: "airalogy.timer/countdown",
      version: 1,
      title: "Countdown Timer",
      description:
        "Benchtop incubation or equilibration countdown with quick presets, live topbar pill, and optional run telemetry stamp.",
      icon: "timer",
      category: "timing",
      entryEsm: "@airalogy/plugin-timer",
      configSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          target_seconds: { type: "integer", minimum: 1, maximum: 86400 },
          label: { type: "string", maxLength: 120 },
        },
      },
      pinnable: true,
      multiInstance: true,
      topbarPillCapable: true,
    }),
    utilitySpec({
      utilityUri: "airalogy.timer/stopwatch",
      version: 1,
      title: "Bench Stopwatch",
      description: "Multi-lap benchtop stopwatch with live topbar pill and optional elapsed stamp.",
      icon: "clock",
      category: "timing",
      entryEsm: "@airalogy/plugin-timer",
      configSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          label: { type: "string", maxLength: 120 },
        },
      },
      pinnable: true,
      multiInstance: true,
      topbarPillCapable: true,
    }),
  ],
  agentSkills: [
    agentSkillSpec({
      id: "benchtop_timer_usage",
      title: "Benchtop Timers vs. Multi-Day Temporal Stages",
      summary:
        "Use ```utility airalogy.timer/countdown for short benchtop incubations (seconds to hours); use {#stage:... offset='7d'} for multi-day waiting periods.",
      whenToUse: "Whenever a protocol step involves timing, incubation, or waiting intervals.",
      aimdSnippets: [
        {
          title: "Embed a non-blocking 15-minute benchtop countdown",
          aimd: '```utility airalogy.timer/countdown id="lysis_timer" title="65°C Lysis Incubation"\ntarget_seconds = 900\n```',
        },
      ],
      guidanceMarkdown:
        "NEVER declare `airalogy.timer/countdown` inside persistent `fields.vars` (`record.data`). Short benchtop timers (seconds to ~4h) belong in ` ```utility airalogy.timer/countdown ` so researchers can run or pin them in the Benchtop Utility Pool without blocking Quick Log. Multi-day waiting periods (e.g. 7-day isolation, next-season harvest) MUST be modeled as temporal stages (`## Stage {#stage:unbagging after=\"pollination\" offset=\"7d\"}`) so they project automatically onto the Lab Calendar.",
    }),
  ],
  types: [
    {
      type_uri: "airalogy.timer/countdown",
      type_version: 1,
      title: "Auditable Countdown Timer",
      description:
        "Benchtop incubation or equilibration timer storing target_seconds, actual elapsed_seconds, and start/completion timestamps.",
      param_schema: TIMER_PARAM_SCHEMA,
      wire_value_schema: TIMER_WIRE_SCHEMA,
      validator: {
        entrypoint: "@airalogy/plugin-timer:validateCountdownTimer",
        execution_mode: "in_process_pure",
      },
      serializers: {
        mcp_policy: {
          readable: true,
          writable: true,
          max_inline_bytes: 2048,
        },
        tabular_codec: {
          supported: true,
          cell_format: "<elapsed_seconds>s/<target_seconds>s",
        },
      },
      widgets: widgetDef("@airalogy/plugin-timer", { density: "compact" }),
      fallback: {
        strategy: "text_template",
        template: "Timer {{elapsed_seconds}}s / {{target_seconds}}s",
      },
    },
  ],
});

function parseIsoDatetimeMs(raw: string): number | null {
  const m = ISO_DATETIME_RE.exec(raw);
  if (!m) return null;
  const year = Number.parseInt(m[1]!, 10);
  const month = Number.parseInt(m[2]!, 10);
  const day = Number.parseInt(m[3]!, 10);
  const hour = m[4] !== undefined ? Number.parseInt(m[4], 10) : 0;
  const minute = m[5] !== undefined ? Number.parseInt(m[5], 10) : 0;
  const second = m[6] !== undefined ? Number.parseInt(m[6], 10) : 0;
  const fracStr = m[7] ?? "";
  const ms = fracStr ? Number.parseFloat(`0.${fracStr}`) * 1000 : 0;

  if (month < 1 || month > 12) return null;
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > maxDay) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  let offsetMinutes = 0;
  if (m[9]) {
    const sign = m[9] === "+" ? 1 : -1;
    const offH = Number.parseInt(m[10]!, 10);
    const offM = Number.parseInt(m[11]!, 10);
    if (offH > 23 || offM > 59) return null;
    offsetMinutes = sign * (offH * 60 + offM);
  }

  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second) + ms - offsetMinutes * 60_000;
  return Number.isFinite(utcMs) ? utcMs : null;
}

function describeType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** Validate an auditable `airalogy.timer/countdown` payload. */
export function validateCountdownTimer(
  value: unknown,
  params: Record<string, unknown>,
  path: string,
): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [`${path}: expected countdown timer object, got ${describeType(value)}`];
  }

  const obj = value as Record<string, unknown>;
  const errors: string[] = [];

  if (obj.type_uri !== "airalogy.timer/countdown") {
    errors.push(`${path}: type_uri must be 'airalogy.timer/countdown'`);
  }

  const target = obj.target_seconds;
  const validTarget = typeof target === "number" && Number.isInteger(target) && target >= 1;
  if (!validTarget) {
    errors.push(`${path}: target_seconds must be an integer >= 1`);
  }

  const elapsed = obj.elapsed_seconds;
  if (typeof elapsed !== "number" || !Number.isInteger(elapsed) || elapsed < 0) {
    errors.push(`${path}: elapsed_seconds must be an integer >= 0`);
  } else {
    const minS = params.min_seconds;
    const maxS = params.max_seconds;
    if (minS !== undefined && minS !== null && elapsed < Math.trunc(Number(minS))) {
      errors.push(`${path}: elapsed_seconds ${elapsed} < min_seconds=${String(minS)}`);
    }
    if (maxS !== undefined && maxS !== null && elapsed > Math.trunc(Number(maxS))) {
      errors.push(`${path}: elapsed_seconds ${elapsed} > max_seconds=${String(maxS)}`);
    }
    if (params.allow_overrun === false && validTarget && elapsed > (target as number)) {
      errors.push(
        `${path}: elapsed_seconds ${elapsed} exceeds target_seconds=${String(target)} (overrun disallowed)`,
      );
    }
  }

  let startedMs: number | null = null;
  let completedMs: number | null = null;
  for (const tsKey of ["started_at", "completed_at"] as const) {
    const tsVal = obj[tsKey];
    if (tsVal === undefined || tsVal === null) continue;
    if (typeof tsVal !== "string") {
      errors.push(`${path}.${tsKey}: must be ISO-8601 datetime string or null`);
      continue;
    }
    const parsed = parseIsoDatetimeMs(tsVal);
    if (parsed === null) {
      errors.push(`${path}.${tsKey}: invalid ISO-8601 datetime '${tsVal}'`);
      continue;
    }
    if (tsKey === "started_at") {
      startedMs = parsed;
    } else {
      completedMs = parsed;
    }
  }

  if (startedMs !== null && completedMs !== null && completedMs < startedMs) {
    errors.push(`${path}: completed_at cannot precede started_at`);
  }

  return errors;
}

export function encodeCountdownTimer(value: unknown): string {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected countdown timer object");
  }
  const obj = value as Record<string, unknown>;
  const elapsed = Math.trunc(Number(obj.elapsed_seconds));
  const target = Math.trunc(Number(obj.target_seconds));
  if (!Number.isFinite(elapsed) || !Number.isFinite(target)) {
    throw new Error("Expected numeric elapsed_seconds and target_seconds");
  }
  return `${elapsed}s/${target}s`;
}

export function decodeCountdownTimer(raw: string): Record<string, unknown> {
  const m = TIMER_CELL_RE.exec(raw.trim());
  if (!m) {
    throw new Error(
      `Invalid countdown timer cell '${raw}'; expected '<elapsed_seconds>s/<target_seconds>s' (e.g. '62s/60s')`,
    );
  }
  return {
    type_uri: "airalogy.timer/countdown",
    elapsed_seconds: Number.parseInt(m[1]!, 10),
    target_seconds: Number.parseInt(m[2]!, 10),
  };
}

export function createPlugin(): PluginDefinition {
  const countdownDescriptor: CoreTypeDescriptor = {
    type_uri: "airalogy.timer/countdown",
    kind: "object",
    tabular_supported: true,
    format_hint: "<elapsed_seconds>s/<target_seconds>s",
    validator: validateCountdownTimer,
    tabular_encode: encodeCountdownTimer,
    tabular_decode: decodeCountdownTimer,
    wire_schema: TIMER_WIRE_SCHEMA,
    param_schema: TIMER_PARAM_SCHEMA,
    param_rules: [
      {
        rule: "numeric_order",
        min_field: "min_seconds",
        max_field: "max_seconds",
        message: "min_seconds cannot exceed max_seconds.",
      },
    ],
  };

  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    typeDescriptors: {
      "airalogy.timer/countdown": countdownDescriptor,
    },
  });
}

export const createTimerPlugin = createPlugin;
export default createPlugin;
