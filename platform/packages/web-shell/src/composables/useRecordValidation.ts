import { computed, type ComputedRef } from "vue";
import { checkGuardSatisfied } from "@airalogy/spec/expr";
import {
  SHA256_DIGEST_RE,
  computeRecordContentDigest,
  computeRecordRevisionDigest,
} from "@airalogy/spec/jcs";
import type { RiveVisualState } from "../components/RiveVisual.vue";
import type { NotebookNode } from "../utils/aimdNotebook.js";
import { isVerdictField, type RecordEvaluationState } from "./useRecordEvaluation.js";
import type { RunSessionState } from "./useRunSession.js";

export type RecordLifecycleDimension = "preview" | "entry" | "draft" | "committed" | "voided";
export type DataIntegrityDimension = "verified" | "failed" | "unverified";

export function isScalarOrObjectValidForCommit(spec: Record<string, any>, val: unknown): boolean {
  const typeUri = String(spec.type_uri ?? "");
  const params = (spec.params ?? {}) as Record<string, any>;

  if (typeUri === "airalogy.core/boolean") {
    return typeof val === "boolean";
  }

  if (typeUri === "airalogy.core/decimal" || typeUri === "airalogy.core/integer") {
    if (typeof val !== "number" || !Number.isFinite(val)) return false;
    if (typeUri === "airalogy.core/integer" && !Number.isInteger(val)) return false;
    if (typeof params.min === "number" && val < params.min) return false;
    if (typeof params.max === "number" && val > params.max) return false;
    return true;
  }

  if (
    typeUri === "airalogy.core/string" ||
    typeUri === "airalogy.core/datetime" ||
    typeUri === "airalogy.core/enum"
  ) {
    if (typeof val !== "string" || val.trim().length === 0) return false;
    if (typeof params.min_length === "number" && val.length < params.min_length) return false;
    if (typeof params.max_length === "number" && val.length > params.max_length) return false;
    if (typeof params.pattern === "string" && params.pattern.length > 0) {
      try {
        if (!new RegExp(`^(?:${params.pattern})$`).test(val)) return false;
      } catch {
        // ignore invalid regex
      }
    }
    const allowed = Array.isArray(params.values)
      ? params.values
      : Array.isArray(params.enum)
        ? params.enum
        : null;
    if (allowed && !allowed.includes(val)) return false;
    return true;
  }

  if (typeUri === "airalogy.core/file-ref") {
    return Boolean(
      val &&
        typeof val === "object" &&
        !Array.isArray(val) &&
        typeof (val as Record<string, unknown>).artifact_id === "string" &&
        String((val as Record<string, unknown>).artifact_id).length > 0,
    );
  }

  if (val && typeof val === "object" && !Array.isArray(val)) {
    return Object.keys(val).length > 0;
  }

  return val !== null && val !== undefined && val !== "";
}

function hasFullVerifiableEnvelope(rec: Record<string, any> | null | undefined): rec is Record<string, any> {
  if (!rec || typeof rec !== "object") return false;
  return (
    typeof rec.envelope_version === "string" &&
    typeof rec.record_id === "string" &&
    typeof rec.revision === "number" &&
    Boolean(rec.protocol_ref && typeof rec.protocol_ref === "object") &&
    typeof rec.lifecycle_state === "string" &&
    Boolean(rec.data && typeof rec.data === "object") &&
    Boolean(rec.steps && typeof rec.steps === "object") &&
    Boolean(rec.checks && typeof rec.checks === "object") &&
    Boolean(rec.derived && typeof rec.derived === "object") &&
    Boolean(rec.extension_data && typeof rec.extension_data === "object") &&
    Array.isArray(rec.artifacts) &&
    Boolean(rec.provenance && typeof rec.provenance === "object") &&
    Boolean(rec.audit && typeof rec.audit === "object") &&
    Boolean(rec.integrity && typeof rec.integrity === "object")
  );
}

/**
 * Kernel-aligned Run Readiness + 4 Orthogonal Scientific Status Dimensions:
 *   1. Record Lifecycle (`draft` / `committed` / `voided` / `entry` / `preview`)
 *   2. Data Integrity (`verified` / `failed` / `unverified` via JCS SHA-256 + chain check)
 *   3. Run Readiness (Kernel commit validation rules for inputs, table cells, and required sign-offs)
 *   4. Quality Verdict (ONLY from fields explicitly declaring `params.role = "verdict"` / `verdict = true`)
 */
export function useRecordValidation(
  session: RunSessionState,
  evaluation: RecordEvaluationState,
  options: {
    mode: () => "preview" | "entry" | "archive";
    notebookNodes: ComputedRef<NotebookNode[]>;
    isComputing: () => boolean;
    recordMeta: () => Record<string, any> | null | undefined;
    integrityVerified: () => boolean | null | undefined;
    chainVerified: () => boolean | null | undefined;
  },
) {
  const {
    irVars,
    irSteps,
    irChecks,
    irAssigners,
    varsById,
    stepsById,
    checksById,
    autoReadonlyTopIds,
    autoReadonlyRowCols,
    formData,
    formSteps,
    formChecks,
    workerProvenance,
  } = session;

  function isVarFilled(v: Record<string, any>): boolean {
    const val = formData[v.id];
    if (v.kind === "table") {
      if (!Array.isArray(val)) return false;
      const minRows = typeof v.min_rows === "number" ? v.min_rows : v.required !== false ? 1 : 0;
      if (val.length < minRows) return false;
      if (typeof v.max_rows === "number" && val.length > v.max_rows) return false;
      const roCols = autoReadonlyRowCols.value.get(String(v.id)) ?? new Set<string>();
      for (const row of val) {
        if (!row || typeof row !== "object" || typeof row._row_id !== "string" || !row._row_id.trim()) {
          return false;
        }
        for (const col of v.columns ?? []) {
          if (roCols.has(col.id)) continue;
          const cellVal = row[col.id];
          const isEmpty = cellVal === null || cellVal === undefined || cellVal === "";
          if (isEmpty) {
            if (col.required !== false) return false;
            continue;
          }
          if (!isScalarOrObjectValidForCommit(col, cellVal)) return false;
        }
      }
      return true;
    }
    return isScalarOrObjectValidForCommit(v, val);
  }

  // Contradictory steps (`{#step:s required check=false}`) cannot be confirmed in UI yet block commit
  const contradictorySteps = computed(() =>
    irSteps.value.filter((s) => s.checkable === false && s.required_check === true),
  );

  const hasStaleProvenance = computed(() => {
    for (const out of autoReadonlyTopIds.value) {
      if (evaluation.isFieldStale(out)) return true;
    }
    for (const prov of Object.values(workerProvenance.value ?? {})) {
      if (prov && typeof prov === "object" && prov.stale === true) return true;
    }
    return false;
  });

  const guardFailures = computed(() => {
    const failures = new Map<string, string>();
    // Empty edit controls are omitted by buildCleanData on submission.
    const inputs = Object.fromEntries(Object.entries(formData).filter(([, v]) => v !== ""));
    for (const c of irChecks.value) {
      if (c.guard && !checkGuardSatisfied(c.guard.condition, inputs)) failures.set(c.id, c.guard.message);
    }
    return failures;
  });

  const runReadiness = computed(() => {
    const requiredInputs = irVars.value.filter((v) => v.required !== false && !autoReadonlyTopIds.value.has(v.id));
    const inputsTotal = requiredInputs.length;
    const inputsDone = requiredInputs.filter((v) => isVarFilled(v)).length;

    // Count ONLY required checks (`c.required === true`), never optional checks!
    const reqChecks = irChecks.value.filter((c) => c.required === true);
    const reqCheckableSteps = irSteps.value.filter((s) => s.checkable !== false && s.required_check === true);
    const impossibleStepsCount = contradictorySteps.value.length;

    const signoffsTotal = reqChecks.length + reqCheckableSteps.length + impossibleStepsCount;
    const signoffsDone =
      reqChecks.filter((c) => formChecks[c.id]?.checked === true && !guardFailures.value.has(c.id)).length +
      reqCheckableSteps.filter((s) => formSteps[s.id]?.checked === true).length;

    const total = inputsTotal + signoffsTotal;
    const done = inputsDone + signoffsDone;
    const pct = total > 0 ? Math.round((done / total) * 100) : 100;
    const complete =
      impossibleStepsCount === 0 &&
      !hasStaleProvenance.value &&
      (total > 0 ? done === total : true);

    return {
      inputsTotal,
      inputsDone,
      signoffsTotal,
      signoffsDone,
      total,
      done,
      pct,
      hasStaleProvenance: hasStaleProvenance.value,
      hasContradictorySteps: impossibleStepsCount > 0,
      complete,
    };
  });

  const sectionReadinessByStepId = computed(() => {
    const buckets = new Map<string, { varIds: Set<string>; checkIds: Set<string> }>();
    const stack: Array<{ id: string; level: number }> = [];

    const registerVar = (refId: string) => {
      const top = stack[stack.length - 1];
      if (!top) return;
      const v = varsById.value.get(refId);
      if (!v || v.required === false || autoReadonlyTopIds.value.has(refId)) return;
      buckets.get(top.id)?.varIds.add(refId);
    };

    const registerCheck = (refId: string) => {
      const top = stack[stack.length - 1];
      if (!top) return;
      const c = checksById.value.get(refId);
      // Only required checks gate section commit readiness
      if (!c || c.required !== true) return;
      buckets.get(top.id)?.checkIds.add(refId);
    };

    const visitNodes = (list: NotebookNode[]) => {
      for (const node of list) {
        if (node.kind === "heading" || node.kind === "heading_step") {
          while (stack.length > 0 && stack[stack.length - 1]!.level >= node.level) {
            stack.pop();
          }
          if (node.kind === "heading_step") {
            stack.push({ id: node.refId, level: node.level });
            buckets.set(node.refId, { varIds: new Set(), checkIds: new Set() });
          }
          continue;
        }
        if (node.kind === "layout_grid" || node.kind === "layout_card" || node.kind === "layout_callout") {
          visitNodes(node.nodes);
          continue;
        }
        if (stack.length === 0) continue;
        if (node.kind === "paragraph") {
          for (const seg of node.segments) {
            if (seg.kind === "inline_var") registerVar(seg.refId);
          }
        } else if (node.kind === "bullet_list") {
          for (const item of node.items) {
            for (const seg of item) {
              if (seg.kind === "inline_var") registerVar(seg.refId);
            }
          }
        } else if (node.kind === "field_grid" || node.kind === "widget_grid") {
          for (const item of node.items) registerVar(item.refId);
        } else if (node.kind === "rich_var" || node.kind === "var_table") {
          registerVar(node.refId);
        } else if (node.kind === "media_grid") {
          for (const m of node.items) registerVar(m.refId);
        } else if (node.kind === "check") {
          registerCheck(node.refId);
        }
      }
    };
    visitNodes(options.notebookNodes.value);

    const out = new Map<string, { total: number; done: number; complete: boolean }>();
    for (const [stepId, b] of buckets.entries()) {
      let total = 0;
      let done = 0;
      for (const vid of b.varIds) {
        const v = varsById.value.get(vid);
        if (!v) continue;
        total++;
        if (isVarFilled(v)) done++;
      }
      for (const cid of b.checkIds) {
        total++;
        if (formChecks[cid]?.checked && !guardFailures.value.has(cid)) done++;
      }
      out.set(stepId, { total, done, complete: total > 0 && done === total });
    }
    return out;
  });

  function isTocStepComplete(stepId: string): boolean {
    const step = stepsById.value.get(stepId);
    if (!step) return false;
    if (step.checkable !== false) {
      return Boolean(formSteps[stepId]?.checked);
    }
    return options.mode() !== "preview" && Boolean(sectionReadinessByStepId.value.get(stepId)?.complete);
  }

  // Dimension 1: Record Lifecycle
  const lifecycleStatus = computed<RecordLifecycleDimension>(() => {
    const mode = options.mode();
    if (mode === "preview") return "preview";
    if (mode === "entry") return "entry";
    const ls = String(options.recordMeta()?.lifecycle_state ?? "draft");
    if (ls === "committed") return "committed";
    if (ls === "voided") return "voided";
    return "draft";
  });

  // Dimension 2: Data Integrity (Cryptographic JCS SHA-256 + Revision Chain verification, never string presence!)
  const integrityStatus = computed<DataIntegrityDimension>(() => {
    const explicitIntegrity = options.integrityVerified();
    const explicitChain = options.chainVerified();
    if (explicitIntegrity === false || explicitChain === false) return "failed";
    if (explicitIntegrity === true) return "verified";

    const meta = options.recordMeta();
    if (!meta) return "unverified";
    const contentDigest = meta.integrity?.content_digest;
    const revisionDigest = meta.integrity?.revision_digest;
    if (
      typeof contentDigest !== "string" ||
      typeof revisionDigest !== "string" ||
      !SHA256_DIGEST_RE.test(contentDigest) ||
      !SHA256_DIGEST_RE.test(revisionDigest)
    ) {
      return "unverified";
    }

    if (!hasFullVerifiableEnvelope(meta)) {
      return "unverified";
    }

    try {
      const expectedContent = computeRecordContentDigest(meta);
      if (expectedContent !== contentDigest) return "failed";
      const expectedRevision = computeRecordRevisionDigest(meta, contentDigest);
      if (expectedRevision !== revisionDigest) return "failed";
      return "verified";
    } catch {
      return "failed";
    }
  });

  // Dimension 4: Experimental Quality Verdict (strictly opt-in via verdict fields)
  const verdictVars = computed(() => irVars.value.filter((v) => isVerdictField(v)));
  const hasVerdictRules = computed(() => verdictVars.value.length > 0);

  const overallAssayState = computed<RiveVisualState>(() => {
    if (options.isComputing()) {
      return "running";
    }
    const kpiStates = evaluation.assayKpis.value.map((k) => k.state);
    if (kpiStates.includes("stale") || hasStaleProvenance.value) return "stale";

    if (hasVerdictRules.value) {
      let anyStandby = false;
      let anyPass = false;
      for (const v of verdictVars.value) {
        if (autoReadonlyTopIds.value.has(v.id)) {
          const st = evaluation.derivedState(v.id);
          if (st === "fail") return "fail";
          if (st === "stale") return "stale";
          if (st === "pass") anyPass = true;
          else anyStandby = true;
        } else {
          const val = formData[v.id];
          if (val === false) return "fail";
          if (val === true) anyPass = true;
          else anyStandby = true;
        }
      }
      if (!anyStandby && anyPass) return "pass";
      return "standby";
    }

    // Protocol has NO quality verdict rules — NEVER claim "QC Passed" ("pass")!
    if (kpiStates.includes("value")) {
      return "computed";
    }
    return "standby";
  });

  const showRailStatusDial = computed(() => hasVerdictRules.value || irAssigners.value.length > 0);

  return {
    isVarFilled,
    guardFailures,
    contradictorySteps,
    runReadiness,
    sectionReadinessByStepId,
    isTocStepComplete,
    lifecycleStatus,
    integrityStatus,
    verdictVars,
    hasVerdictRules,
    overallAssayState,
    showRailStatusDial,
  };
}

export type RecordValidationState = ReturnType<typeof useRecordValidation>;
