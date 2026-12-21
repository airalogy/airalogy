import type { RecordEvaluationState } from "./useRecordEvaluation.js";
import type { RunContext, RunSessionState } from "./useRunSession.js";

export interface PreparedNotebookSubmitPayload {
  lifecycleState: "draft" | "in_progress" | "committed";
  captureMode?: "guided" | "retrospective" | "batch_import";
  sealStageId?: string | null;
  runContext: RunContext;
  data: Record<string, any>;
  derived: Record<string, any>;
  provenance: Record<string, any>;
  artifacts: Array<Record<string, any>>;
  steps: Record<string, { checked: boolean; annotation: string | null }>;
  checks: Record<string, { checked: boolean; annotation: string | null }>;
  extensionData: Record<string, any>;
  comment: string | null;
}

export function useRecordSubmission(session: RunSessionState, evaluation: RecordEvaluationState) {
  const {
    runContext,
    irVars,
    autoReadonlyTopIds,
    autoReadonlyRowCols,
    formData,
    formSteps,
    formChecks,
    formExtensionData,
    formComment,
    userOverridden,
    overrideProvenance,
    workerDerived,
    workerProvenance,
    workerArtifacts,
  } = session;

  /**
   * Build normalized record `data` payload:
   * - Excludes `auto_readonly` derived fields
   * - Strips unfilled `null` / `""` non-nullable table cells so `Save Draft` never fails with 422 on
   *   auto-created `min_rows` rows while `Commit` still fails closed on `missing_required_column`.
   */
  function buildCleanData(): Record<string, any> {
    const cleanData: Record<string, any> = {};
    for (const v of irVars.value) {
      if (autoReadonlyTopIds.value.has(v.id)) continue;
      const val = formData[v.id];
      if (v.kind === "table") {
        if (!Array.isArray(val)) continue;
        const roCols = autoReadonlyRowCols.value.get(String(v.id)) ?? new Set<string>();
        const colsById = new Map(((v.columns ?? []) as Array<Record<string, any>>).map((c) => [String(c.id), c]));
        cleanData[v.id] = val.map((rawRow, idx) => {
          const cleanRow: Record<string, any> = {
            _row_id:
              rawRow && typeof rawRow._row_id === "string" && rawRow._row_id.trim()
                ? rawRow._row_id
                : `row_${String(idx + 1).padStart(2, "0")}`,
          };
          for (const [colId, colSpec] of colsById.entries()) {
            if (roCols.has(colId)) continue;
            const cellVal = rawRow?.[colId];
            if (cellVal === undefined || cellVal === null) continue;
            if (cellVal === "" && colSpec.type_uri !== "airalogy.core/string") continue;
            if (cellVal === "" && colSpec.required !== false) continue;
            cleanRow[colId] = cellVal;
          }
          return cleanRow;
        });
        continue;
      }

      if (val !== undefined && val !== null && val !== "") {
        cleanData[v.id] = val;
      }
    }
    return cleanData;
  }

  /**
   * Merge assigner/worker provenance with canonical `user_override` provenance (with fresh RFC 8785
   * JCS `input_digest` bound to the submitted data + derived context) so manual overrides on
   * `auto_initial` or `manual (allow_override=true)` fields are NEVER clobbered by the backend.
   */
  function buildMergedProvenance(cleanData?: Record<string, any>): Record<string, any> {
    const dataForCtx = cleanData ?? buildCleanData();
    const evalCtx = evaluation.buildEvalContext(dataForCtx, {
      ...evaluation.liveDerived.value,
      ...workerDerived.value,
    });
    const merged: Record<string, any> = { ...workerProvenance.value };

    for (const [targetPath, isOverridden] of Object.entries(userOverridden)) {
      if (!isOverridden) continue;
      const existing = overrideProvenance[targetPath];
      const topInfo = evaluation.overridableByOutput.value.get(targetPath);
      if (topInfo) {
        merged[targetPath] = {
          source: "user_override",
          assigner_id: String(topInfo.node.id),
          execution_id: existing?.execution_id ?? null,
          input_digest: evaluation.computeAssignerInputDigest(topInfo.node, evalCtx),
          stale: false,
        };
        continue;
      }

      const rowMatch = targetPath.match(/^([a-z][a-z0-9_]{0,63})\[([^\]]+)\]\.([a-z][a-z0-9_]{0,63})$/);
      if (rowMatch) {
        const [, tableId, rowId, colId] = rowMatch;
        const node = tableId && colId ? evaluation.overridableRowColByTable.value.get(tableId)?.get(colId) : undefined;
        if (node && tableId) {
          const rows = Array.isArray(dataForCtx[tableId]) ? (dataForCtx[tableId] as Array<Record<string, any>>) : [];
          const row = rows.find((r) => r && r._row_id === rowId);
          merged[targetPath] = {
            source: "user_override",
            assigner_id: String(node.id),
            execution_id: existing?.execution_id ?? null,
            input_digest: evaluation.computeAssignerInputDigest(node, evalCtx, row),
            stale: false,
          };
          continue;
        }
      }

      if (existing) {
        merged[targetPath] = { ...existing, source: "user_override", stale: false };
      }
    }

    return merged;
  }

  function buildSubmitPayload(
    lifecycleState: "draft" | "in_progress" | "committed",
    options?: { captureMode?: "guided" | "retrospective" | "batch_import"; sealStageId?: string | null },
  ): PreparedNotebookSubmitPayload {
    const cleanData = buildCleanData();
    return {
      lifecycleState,
      ...(options?.captureMode ? { captureMode: options.captureMode } : {}),
      ...(options?.sealStageId ? { sealStageId: options.sealStageId } : {}),
      runContext: { ...runContext.value },
      data: cleanData,
      derived: { ...workerDerived.value },
      provenance: buildMergedProvenance(cleanData),
      artifacts: [...workerArtifacts.value],
      steps: Object.fromEntries(
        Object.entries(formSteps).map(([k, s]) => [k, { checked: s.checked, annotation: s.annotation || null }]),
      ),
      checks: Object.fromEntries(
        Object.entries(formChecks).map(([k, c]) => [k, { checked: c.checked, annotation: c.annotation || null }]),
      ),
      extensionData: Object.fromEntries(
        Object.entries(formExtensionData).filter(([, v]) => v !== undefined && v !== null),
      ),
      comment: formComment.value || null,
    };
  }

  return {
    buildCleanData,
    buildMergedProvenance,
    buildSubmitPayload,
  };
}

export type RecordSubmissionState = ReturnType<typeof useRecordSubmission>;
