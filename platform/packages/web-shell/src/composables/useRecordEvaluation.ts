import { computed, watch } from "vue";
import { evaluateExpr, type ExprNode } from "@airalogy/spec/expr";
import { sha256Jcs } from "@airalogy/spec/jcs";
import { humanizeFieldList, humanizeTitle, showTechDetails } from "../utils/humanize.js";
import type { RunSessionState } from "./useRunSession.js";

export type DerivedState = "standby" | "stale" | "pass" | "fail" | "value";

/**
 * Only boolean fields explicitly marked as protocol verdict rules (`params.role = "verdict"` or
 * `params.verdict = true`) carry `PASS / FAIL` quality semantics. Ordinary booleans stay `true / false`.
 */
export function isVerdictField(v: Record<string, any> | undefined | null): boolean {
  if (!v || v.type_uri !== "airalogy.core/boolean") return false;
  const params = v.params as Record<string, unknown> | undefined;
  return params?.role === "verdict" || params?.verdict === true;
}

function collectExprRefs(node: unknown, out: Set<string>) {
  if (!node || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  if (obj.op === "ref" && typeof obj.path === "string" && !obj.path.startsWith("row.")) {
    out.add(obj.path.split(".")[0]!);
  }
  for (const val of Object.values(obj)) {
    if (Array.isArray(val)) val.forEach((v) => collectExprRefs(v, out));
    else if (val && typeof val === "object") collectExprRefs(val, out);
  }
}

export function useRecordEvaluation(
  session: RunSessionState,
  options: {
    mode: () => "preview" | "entry" | "archive";
    initialDerived: () => Record<string, any> | undefined;
  },
) {
  const {
    isReadonly,
    irVars,
    irAssigners,
    irTopo,
    varsById,
    autoReadonlyTopIds,
    formData,
    userOverridden,
    overrideProvenance,
    workerDerived,
    workerProvenance,
    computedInputSnapshots,
  } = session;

  const assignerByOutput = computed(() => {
    const map = new Map<string, { node: Record<string, any>; deps: string[] }>();
    for (const n of irAssigners.value) {
      if (n.scope !== "record") continue;
      for (const out of n.outputs ?? []) {
        const deps = new Set<string>(Array.isArray(n.inputs) ? n.inputs : []);
        if (deps.size === 0 && n.runtime?.outputs_ast?.[out]) {
          collectExprRefs(n.runtime.outputs_ast[out], deps);
        }
        map.set(String(out), { node: n, deps: Array.from(deps) });
      }
    }
    return map;
  });

  const overridableByOutput = computed(() => {
    const map = new Map<string, { node: Record<string, any>; deps: string[] }>();
    for (const [out, info] of assignerByOutput.value.entries()) {
      const mode = info.node.trigger_mode;
      if (mode === "auto_initial" || (mode === "manual" && info.node.allow_override)) {
        map.set(out, info);
      }
    }
    return map;
  });

  const overridableRowColByTable = computed(() => {
    const map = new Map<string, Map<string, Record<string, any>>>();
    for (const n of irAssigners.value) {
      if (
        n.scope === "row" &&
        n.table_id &&
        (n.trigger_mode === "auto_initial" || (n.trigger_mode === "manual" && n.allow_override))
      ) {
        const colMap = map.get(String(n.table_id)) ?? new Map<string, Record<string, any>>();
        for (const out of n.outputs ?? []) {
          colMap.set(String(out).replace(/^row\./, ""), n);
        }
        map.set(String(n.table_id), colMap);
      }
    }
    return map;
  });

  const pythonWorkerNodes = computed(() =>
    irAssigners.value.filter((n) => n.scope === "record" && n.runtime?.kind === "python-worker"),
  );

  const remoteJobNodes = computed(() =>
    irAssigners.value.filter((n) => n.scope === "record" && n.runtime?.kind === "remote-job"),
  );

  const autoInitialTopIds = computed(() => {
    const s = new Set<string>();
    for (const n of irAssigners.value) {
      if (n.scope === "record" && n.trigger_mode === "auto_initial") {
        for (const o of n.outputs ?? []) s.add(String(o));
      }
    }
    return s;
  });

  const autoInitialRowCols = computed(() => {
    const map = new Map<string, Set<string>>();
    for (const n of irAssigners.value) {
      if (n.scope === "row" && n.trigger_mode === "auto_initial" && n.table_id) {
        const set = map.get(String(n.table_id)) ?? new Set<string>();
        for (const o of n.outputs ?? []) set.add(String(o).replace(/^row\./, ""));
        map.set(String(n.table_id), set);
      }
    }
    return map;
  });

  function buildEvalContext(
    dataSource: Record<string, any>,
    derivedSource: Record<string, any>,
  ): Record<string, any> {
    const ctx: Record<string, any> = { ...dataSource };
    for (const [k, v] of Object.entries(derivedSource)) {
      if (Array.isArray(dataSource[k]) && v && typeof v === "object" && !Array.isArray(v)) {
        ctx[k] = (dataSource[k] as Array<Record<string, any>>).map((row) => ({
          ...row,
          ...((v as Record<string, Record<string, any>>)[row._row_id] ?? {}),
        }));
      } else {
        ctx[k] = v;
      }
    }
    return ctx;
  }

  /**
   * Canonical RFC 8785 JCS SHA-256 input digest matching Python `RecordEngine._resolve_inputs`.
   */
  function computeAssignerInputDigest(
    node: Record<string, any>,
    ctxOverrides?: Record<string, any>,
    row?: Record<string, any>,
  ): string {
    const ctx = ctxOverrides ?? buildEvalContext(formData, { ...liveDerived.value, ...workerDerived.value });
    const inputsMap: Record<string, any> = {};
    for (const path of (node.inputs ?? []) as string[]) {
      if (path.startsWith("row.")) {
        const colKey = path.slice(4);
        inputsMap[path] = row && row[colKey] !== undefined ? row[colKey] : null;
      } else if (path.includes("[*].")) {
        const [tableId, colId] = path.split("[*].");
        const rows = tableId ? ctx[tableId] : undefined;
        inputsMap[path] = Array.isArray(rows)
          ? rows.map((r) => (r && typeof r === "object" && colId && r[colId] !== undefined ? r[colId] : null))
          : [];
      } else {
        inputsMap[path] = ctx[path] !== undefined ? ctx[path] : null;
      }
    }
    return sha256Jcs(inputsMap);
  }

  // Live cross-language expr-v1 evaluation (record-scoped AND row-scoped)
  const liveEvalBundle = computed<{
    derived: Record<string, any>;
    autoInitialRecord: Record<string, any>;
    autoInitialRows: Record<string, Record<string, Record<string, any>>>;
  }>(() => {
    const initDerived = options.initialDerived();
    if (options.mode() === "archive" && initDerived) {
      return { derived: initDerived, autoInitialRecord: {}, autoInitialRows: {} };
    }
    const derived: Record<string, any> = {};
    const autoInitialRecord: Record<string, any> = {};
    const autoInitialRows: Record<string, Record<string, Record<string, any>>> = {};
    const byId = new Map(irAssigners.value.map((n) => [String(n.id), n]));

    for (const aid of irTopo.value) {
      const node = byId.get(aid);
      if (!node || node.runtime?.kind !== "expr-v1" || !node.runtime.outputs_ast) {
        continue;
      }
      if (node.scope === "record") {
        const ctx = buildEvalContext({ ...formData, ...autoInitialRecord }, derived);
        const inputsMissing = ((node.inputs ?? []) as string[]).some((inp) => {
          const val = ctx[inp];
          return val === null || val === undefined || val === "";
        });
        for (const out of node.outputs ?? []) {
          const ast = node.runtime.outputs_ast[out] as ExprNode | undefined;
          if (!ast) continue;
          if (node.trigger_mode === "auto_initial") {
            if (userOverridden[out]) {
              // Keep user's overridden formData[out] in downstream context (matches Python RecordEngine)
              continue;
            }
            if (inputsMissing) continue;
            try {
              autoInitialRecord[out] = evaluateExpr(ast, ctx);
            } catch {
              // leave untouched on expression failure
            }
          } else {
            try {
              derived[out] = evaluateExpr(ast, ctx);
            } catch {
              derived[out] = null;
            }
          }
        }
      } else if (node.scope === "row" && node.table_id) {
        const tableId = String(node.table_id);
        const rows = Array.isArray(formData[tableId]) ? (formData[tableId] as Array<Record<string, any>>) : [];
        const tableDerived = (derived[tableId] ?? {}) as Record<string, Record<string, any>>;
        const tableSuggestions = (autoInitialRows[tableId] ?? {}) as Record<string, Record<string, any>>;
        const ctx = buildEvalContext({ ...formData, ...autoInitialRecord }, derived);

        for (const row of rows) {
          if (!row || typeof row._row_id !== "string") continue;
          const rid = row._row_id;
          const mergedRow = { ...row, ...(tableSuggestions[rid] ?? {}), ...(tableDerived[rid] ?? {}) };
          for (const out of node.outputs ?? []) {
            const ast = node.runtime.outputs_ast[out] as ExprNode | undefined;
            if (!ast) continue;
            const colId = String(out).replace(/^row\./, "");
            if (node.trigger_mode === "auto_initial") {
              const targetPath = `${tableId}[${rid}].${colId}`;
              if (userOverridden[targetPath]) continue;
              const rowInputsMissing = ((node.inputs ?? []) as string[]).some((inp) => {
                const v = inp.startsWith("row.") ? mergedRow[inp.slice(4)] : ctx[inp];
                return v === null || v === undefined || v === "";
              });
              if (rowInputsMissing) continue;
              tableSuggestions[rid] ??= {};
              try {
                tableSuggestions[rid][colId] = evaluateExpr(ast, ctx, mergedRow);
              } catch {
                // ignore
              }
            } else {
              tableDerived[rid] ??= {};
              try {
                tableDerived[rid][colId] = evaluateExpr(ast, ctx, mergedRow);
              } catch {
                tableDerived[rid][colId] = null;
              }
            }
          }
        }
        if (Object.keys(tableDerived).length > 0) derived[tableId] = tableDerived;
        if (Object.keys(tableSuggestions).length > 0) autoInitialRows[tableId] = tableSuggestions;
      }
    }
    return { derived, autoInitialRecord, autoInitialRows };
  });

  const liveDerived = computed(() => liveEvalBundle.value.derived);

  // Sync non-overridden auto_initial suggestions into formData
  watch(
    () => liveEvalBundle.value,
    (bundle) => {
      if (isReadonly.value) return;
      for (const fieldId of autoInitialTopIds.value) {
        const suggested = bundle.autoInitialRecord[fieldId];
        if (!userOverridden[fieldId] && suggested !== undefined && suggested !== null) {
          formData[fieldId] = suggested;
        }
      }
      for (const [tableId, rowMap] of Object.entries(bundle.autoInitialRows)) {
        const rows = Array.isArray(formData[tableId]) ? (formData[tableId] as Array<Record<string, any>>) : [];
        for (const row of rows) {
          if (!row || typeof row._row_id !== "string") continue;
          const cols = rowMap[row._row_id];
          if (!cols) continue;
          for (const [colId, val] of Object.entries(cols)) {
            const targetPath = `${tableId}[${row._row_id}].${colId}`;
            if (!userOverridden[targetPath] && val !== undefined && val !== null) {
              row[colId] = val;
            }
          }
        }
      }
    },
    { immediate: true, deep: true },
  );

  function markFieldOverridden(fieldId: string) {
    const info = overridableByOutput.value.get(fieldId);
    if (!info) return;
    userOverridden[fieldId] = true;
    overrideProvenance[fieldId] = {
      source: "user_override",
      assigner_id: String(info.node.id),
      execution_id: null,
      input_digest: computeAssignerInputDigest(info.node),
      stale: false,
    };
  }

  function markRowCellOverridden(tableId: string, rowId: string, colId: string) {
    const node = overridableRowColByTable.value.get(tableId)?.get(colId);
    if (!node) return;
    const rows = Array.isArray(formData[tableId]) ? (formData[tableId] as Array<Record<string, any>>) : [];
    const row = rows.find((r) => r && r._row_id === rowId);
    const targetPath = `${tableId}[${rowId}].${colId}`;
    userOverridden[targetPath] = true;
    overrideProvenance[targetPath] = {
      source: "user_override",
      assigner_id: String(node.id),
      execution_id: null,
      input_digest: computeAssignerInputDigest(node, undefined, row),
      stale: false,
    };
  }

  function resolvedDerivedValue(refId: string): any {
    if (workerDerived.value[refId] !== undefined) return workerDerived.value[refId];
    if (liveDerived.value[refId] !== undefined) return liveDerived.value[refId];
    const initDerived = options.initialDerived();
    if (initDerived && refId in initDerived) return initDerived[refId];
    return undefined;
  }

  function mergedTableDerived(tableId: string): Record<string, Record<string, any>> {
    const initDerived = options.initialDerived();
    return {
      ...(initDerived?.[tableId] ?? {}),
      ...(liveDerived.value?.[tableId] ?? {}),
      ...(workerDerived.value?.[tableId] ?? {}),
    };
  }

  function snapshotInputsForNode(node: Record<string, any>): string {
    const obj: Record<string, any> = {};
    for (const inp of (node.inputs ?? []) as string[]) {
      obj[inp] = formData[inp] ?? null;
    }
    return JSON.stringify(obj);
  }

  function isFieldStale(refId: string): boolean {
    if (isReadonly.value) return false;
    if (workerProvenance.value?.[refId]?.stale) return true;
    const info = assignerByOutput.value.get(refId);
    if (!info || info.node.runtime?.kind === "expr-v1") return false;
    const prevSnap = computedInputSnapshots.value[info.node.id];
    if (!prevSnap || workerDerived.value[refId] === undefined) return false;
    return prevSnap !== snapshotInputsForNode(info.node);
  }

  function missingInputsFor(refId: string): string[] {
    const initDerived = options.initialDerived();
    if (isReadonly.value && initDerived && refId in initDerived) return [];
    const info = assignerByOutput.value.get(refId);
    if (!info || info.node.runtime?.kind !== "expr-v1") return [];
    return info.deps.filter((dep) => {
      const v = formData[dep] ?? resolvedDerivedValue(dep);
      return v === null || v === undefined || v === "";
    });
  }

  function derivedState(refId: string): DerivedState {
    if (isFieldStale(refId)) return "stale";
    if (missingInputsFor(refId).length > 0) return "standby";
    const val = resolvedDerivedValue(refId);
    if (val === null || val === undefined || val === "") return "standby";
    const v = varsById.value.get(refId);
    if (typeof val === "boolean" && isVerdictField(v)) {
      return val ? "pass" : "fail";
    }
    return "value";
  }

  function formatMetricVal(val: unknown, fieldSpec?: Record<string, any>): string {
    if (typeof val === "boolean") {
      return isVerdictField(fieldSpec) ? (val ? "PASS" : "FAIL") : String(val);
    }
    if (typeof val === "number") return Number.isInteger(val) ? String(val) : Number(val.toFixed(3)).toString();
    return String(val ?? "—");
  }

  function standbyTooltip(refId: string): string {
    const missing = missingInputsFor(refId);
    if (missing.length > 0) return `Ready — enter ${humanizeFieldList(missing, varsById.value)}`;
    const info = assignerByOutput.value.get(refId);
    if (info?.node.runtime?.kind === "python-worker") return `Calculated automatically when you run computation`;
    return "Awaiting input values";
  }

  const assayKpis = computed(() => {
    const items: Array<{
      id: string;
      label: string;
      value: any;
      unit: string;
      state: DerivedState;
      fieldSpec: Record<string, any>;
    }> = [];
    for (const refId of autoReadonlyTopIds.value) {
      const v = varsById.value.get(refId);
      if (!v || v.kind === "table" || v.kind === "object" || v.type_uri === "airalogy.core/file-ref") continue;
      const val = resolvedDerivedValue(refId);
      if (typeof val === "string" && (val.length > 64 || val.includes("\n"))) continue;
      items.push({
        id: refId,
        label: humanizeTitle(String(v.label || refId), showTechDetails.value),
        value: val,
        unit: String(v.params?.unit ?? ""),
        state: derivedState(refId),
        fieldSpec: v,
      });
    }
    // kept irVars reference active for reactivity
    void irVars.value.length;
    return items;
  });

  return {
    assignerByOutput,
    overridableByOutput,
    overridableRowColByTable,
    pythonWorkerNodes,
    remoteJobNodes,
    autoInitialTopIds,
    autoInitialRowCols,
    liveDerived,
    buildEvalContext,
    computeAssignerInputDigest,
    markFieldOverridden,
    markRowCellOverridden,
    resolvedDerivedValue,
    mergedTableDerived,
    snapshotInputsForNode,
    isFieldStale,
    missingInputsFor,
    derivedState,
    formatMetricVal,
    standbyTooltip,
    assayKpis,
  };
}

export type RecordEvaluationState = ReturnType<typeof useRecordEvaluation>;
