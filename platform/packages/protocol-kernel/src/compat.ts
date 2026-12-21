/**
 * Deep Protocol IR schema compatibility checker (SemVer classifier).
 * 100% pure zero-I/O TypeScript.
 */

import { canonicalizeJcs } from "@airalogy/spec";

export type ImpactLevel = "compatible" | "migration_required" | "breaking";
export type BumpLevel = "patch" | "minor" | "major";

export interface CompatibilityChange {
  readonly impact: ImpactLevel;
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export interface CompatibilityReport {
  readonly classification: ImpactLevel;
  readonly suggested_bump: BumpLevel;
  readonly changes: CompatibilityChange[];
}

function jsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === undefined || b === undefined) return a === b;
  try {
    return canonicalizeJcs(a) === canonicalizeJcs(b);
  } catch {
    return false;
  }
}

function lexSort(values: Iterable<string>): string[] {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function isSubset<T>(sub: Set<T>, sup: Set<T>): boolean {
  for (const item of sub) {
    if (!sup.has(item)) return false;
  }
  return true;
}

function compareParams(
  oldParams: Record<string, unknown>,
  newParams: Record<string, unknown>,
  path: string,
  changes: CompatibilityChange[],
): void {
  for (const key of lexSort(new Set([...Object.keys(oldParams), ...Object.keys(newParams)]))) {
    const oldVal = oldParams[key];
    const newVal = newParams[key];
    if (jsonEqual(oldVal, newVal)) continue;

    if (key === "accept") {
      const oldSet = Array.isArray(oldVal) ? new Set(oldVal as string[]) : null;
      const newSet = Array.isArray(newVal) ? new Set(newVal as string[]) : null;
      if (newSet === null) {
        changes.push({
          impact: "compatible",
          code: "file_accept_relaxed",
          path: `${path}.params.accept`,
          message: "Removed media type restriction.",
        });
      } else if (oldSet === null || !isSubset(oldSet, newSet)) {
        const removed = oldSet
          ? lexSort([...oldSet].filter((x) => !newSet.has(x)))
          : ["<unrestricted>"];
        changes.push({
          impact: "breaking",
          code: "file_accept_narrowed",
          path: `${path}.params.accept`,
          message: `Accepted media types narrowed; previously allowed ${JSON.stringify(removed)} no longer accepted.`,
        });
      } else {
        changes.push({
          impact: "compatible",
          code: "file_accept_expanded",
          path: `${path}.params.accept`,
          message: "Expanded accepted media types.",
        });
      }
      continue;
    }

    if (key === "values") {
      const oldSet = Array.isArray(oldVal) ? new Set(oldVal) : null;
      const newSet = Array.isArray(newVal) ? new Set(newVal) : null;
      if (newSet === null || (oldSet !== null && isSubset(oldSet, newSet))) {
        changes.push({
          impact: "compatible",
          code: "enum_values_expanded",
          path: `${path}.params.values`,
          message: "Expanded allowed enum values.",
        });
      } else {
        changes.push({
          impact: "breaking",
          code: "enum_values_narrowed",
          path: `${path}.params.values`,
          message: "Removed previously valid enum values.",
        });
      }
      continue;
    }

    if (key === "min" || key === "min_length") {
      if (newVal === undefined || (oldVal !== undefined && Number(newVal) < Number(oldVal))) {
        changes.push({
          impact: "compatible",
          code: `param_${key}_relaxed`,
          path: `${path}.params.${key}`,
          message: `Relaxed lower bound ${key}.`,
        });
      } else {
        changes.push({
          impact: "breaking",
          code: `param_${key}_tightened`,
          path: `${path}.params.${key}`,
          message: `Tightened lower bound ${key}: ${String(oldVal)} -> ${String(newVal)}.`,
        });
      }
      continue;
    }

    if (key === "max" || key === "max_length" || key === "max_bytes") {
      if (newVal === undefined || (oldVal !== undefined && Number(newVal) > Number(oldVal))) {
        changes.push({
          impact: "compatible",
          code: `param_${key}_relaxed`,
          path: `${path}.params.${key}`,
          message: `Relaxed upper bound ${key}.`,
        });
      } else {
        changes.push({
          impact: "breaking",
          code: `param_${key}_tightened`,
          path: `${path}.params.${key}`,
          message: `Tightened upper bound ${key}: ${String(oldVal)} -> ${String(newVal)}.`,
        });
      }
      continue;
    }

    if (key === "pattern" || key === "language" || key === "unit") {
      if (newVal === undefined && key === "pattern") {
        changes.push({
          impact: "compatible",
          code: "param_pattern_removed",
          path: `${path}.params.pattern`,
          message: "Removed regex pattern constraint.",
        });
      } else {
        changes.push({
          impact: "breaking",
          code: `param_${key}_changed`,
          path: `${path}.params.${key}`,
          message: `Changed semantic parameter ${key}: ${JSON.stringify(oldVal)} -> ${JSON.stringify(newVal)}.`,
        });
      }
      continue;
    }

    changes.push({
      impact: "migration_required",
      code: "param_changed",
      path: `${path}.params.${key}`,
      message: `Parameter '${key}' changed: ${JSON.stringify(oldVal)} -> ${JSON.stringify(newVal)}.`,
    });
  }
}

function compareFieldSpec(
  oldF: Record<string, unknown>,
  newF: Record<string, unknown>,
  path: string,
  changes: CompatibilityChange[],
): void {
  if (oldF.kind !== newF.kind) {
    changes.push({
      impact: "breaking",
      code: "field_kind_changed",
      path,
      message: `Field kind changed: ${String(oldF.kind)} -> ${String(newF.kind)}.`,
    });
    return;
  }

  if (oldF.type_uri !== newF.type_uri) {
    changes.push({
      impact: "breaking",
      code: "type_uri_changed",
      path: `${path}.type_uri`,
      message: `Type URI changed: '${String(oldF.type_uri)}' -> '${String(newF.type_uri)}'.`,
    });
  }
  if (oldF.type_version !== newF.type_version) {
    changes.push({
      impact: "breaking",
      code: "type_version_changed",
      path: `${path}.type_version`,
      message: `Type version changed: ${String(oldF.type_version)} -> ${String(newF.type_version)}.`,
    });
  }

  if (oldF.nullable && !newF.nullable) {
    changes.push({
      impact: "breaking",
      code: "nullable_tightened",
      path: `${path}.nullable`,
      message: "Field changed from nullable to non-nullable.",
    });
  } else if (!oldF.nullable && newF.nullable) {
    changes.push({
      impact: "compatible",
      code: "nullable_relaxed",
      path: `${path}.nullable`,
      message: "Field changed from non-nullable to nullable.",
    });
  }

  if (!oldF.required && newF.required) {
    if ("default" in newF) {
      changes.push({
        impact: "migration_required",
        code: "required_tightened_with_default",
        path: `${path}.required`,
        message: "Optional field became required with default value; existing records need backfill.",
      });
    } else {
      changes.push({
        impact: "breaking",
        code: "required_tightened",
        path: `${path}.required`,
        message: "Optional field became required without default.",
      });
    }
  } else if (oldF.required && !newF.required) {
    changes.push({
      impact: "compatible",
      code: "required_relaxed",
      path: `${path}.required`,
      message: "Required field became optional.",
    });
  }

  compareParams(
    (oldF.params as Record<string, unknown> | undefined) ?? {},
    (newF.params as Record<string, unknown> | undefined) ?? {},
    path,
    changes,
  );

  if (oldF.kind === "table") {
    const oldMin = oldF.min_rows as number | undefined;
    const newMin = newF.min_rows as number | undefined;
    if (newMin !== undefined && (oldMin === undefined || newMin > oldMin)) {
      changes.push({
        impact: "breaking",
        code: "table_min_rows_tightened",
        path: `${path}.min_rows`,
        message: `min_rows tightened: ${String(oldMin)} -> ${String(newMin)}.`,
      });
    }
    const oldMax = oldF.max_rows as number | undefined;
    const newMax = newF.max_rows as number | undefined;
    if (newMax !== undefined && (oldMax === undefined || newMax < oldMax)) {
      changes.push({
        impact: "breaking",
        code: "table_max_rows_tightened",
        path: `${path}.max_rows`,
        message: `max_rows tightened: ${String(oldMax)} -> ${String(newMax)}.`,
      });
    }

    const oldCols = new Map(
      ((oldF.columns as Array<Record<string, unknown>>) ?? []).map((c) => [String(c.id), c]),
    );
    const newCols = new Map(
      ((newF.columns as Array<Record<string, unknown>>) ?? []).map((c) => [String(c.id), c]),
    );
    for (const colId of lexSort([...oldCols.keys()].filter((k) => !newCols.has(k)))) {
      changes.push({
        impact: "breaking",
        code: "table_column_removed",
        path: `${path}.columns.${colId}`,
        message: `Removed table column '${colId}'.`,
      });
    }
    for (const colId of lexSort([...newCols.keys()].filter((k) => !oldCols.has(k)))) {
      const col = newCols.get(colId)!;
      if (col.required && !("default" in col)) {
        changes.push({
          impact: "breaking",
          code: "table_required_column_added",
          path: `${path}.columns.${colId}`,
          message: `Added required column '${colId}' without default.`,
        });
      } else if (col.required) {
        changes.push({
          impact: "migration_required",
          code: "table_required_column_added_with_default",
          path: `${path}.columns.${colId}`,
          message: `Added required column '${colId}' with default.`,
        });
      } else {
        changes.push({
          impact: "compatible",
          code: "table_optional_column_added",
          path: `${path}.columns.${colId}`,
          message: `Added optional column '${colId}'.`,
        });
      }
    }
    for (const colId of lexSort([...oldCols.keys()].filter((k) => newCols.has(k)))) {
      compareFieldSpec(oldCols.get(colId)!, newCols.get(colId)!, `${path}.columns.${colId}`, changes);
    }
  }
}

export function checkIrCompatibility(
  oldIr: Record<string, unknown>,
  newIr: Record<string, unknown>,
): CompatibilityReport {
  const changes: CompatibilityChange[] = [];
  const oldProto = oldIr.protocol as Record<string, unknown>;
  const newProto = newIr.protocol as Record<string, unknown>;
  if (oldProto.kind !== newProto.kind) {
    changes.push({
      impact: "breaking",
      code: "protocol_kind_changed",
      path: "protocol.kind",
      message: `Protocol kind changed: '${String(oldProto.kind)}' -> '${String(newProto.kind)}'.`,
    });
  }

  const oldFields = oldIr.fields as Record<string, Array<Record<string, unknown>>>;
  const newFields = newIr.fields as Record<string, Array<Record<string, unknown>>>;

  // 1. Variables
  const oldVars = new Map((oldFields.vars ?? []).map((v) => [String(v.id), v]));
  const newVars = new Map((newFields.vars ?? []).map((v) => [String(v.id), v]));
  for (const vid of lexSort([...oldVars.keys()].filter((k) => !newVars.has(k)))) {
    changes.push({
      impact: "breaking",
      code: "var_removed",
      path: `fields.vars.${vid}`,
      message: `Removed variable '${vid}'.`,
    });
  }
  for (const vid of lexSort([...newVars.keys()].filter((k) => !oldVars.has(k)))) {
    const v = newVars.get(vid)!;
    if (v.required && !("default" in v)) {
      changes.push({
        impact: "breaking",
        code: "required_var_added",
        path: `fields.vars.${vid}`,
        message: `Added required variable '${vid}' without default.`,
      });
    } else if (v.required) {
      changes.push({
        impact: "migration_required",
        code: "required_var_added_with_default",
        path: `fields.vars.${vid}`,
        message: `Added required variable '${vid}' with default.`,
      });
    } else {
      changes.push({
        impact: "compatible",
        code: "optional_var_added",
        path: `fields.vars.${vid}`,
        message: `Added optional variable '${vid}'.`,
      });
    }
  }
  for (const vid of lexSort([...oldVars.keys()].filter((k) => newVars.has(k)))) {
    compareFieldSpec(oldVars.get(vid)!, newVars.get(vid)!, `fields.vars.${vid}`, changes);
  }

  // 2. Steps
  const oldSteps = new Map((oldFields.steps ?? []).map((s) => [String(s.id), s]));
  const newSteps = new Map((newFields.steps ?? []).map((s) => [String(s.id), s]));
  for (const sid of lexSort([...oldSteps.keys()].filter((k) => !newSteps.has(k)))) {
    changes.push({
      impact: "breaking",
      code: "step_removed",
      path: `fields.steps.${sid}`,
      message: `Removed step '${sid}'.`,
    });
  }
  for (const sid of lexSort([...newSteps.keys()].filter((k) => !oldSteps.has(k)))) {
    const st = newSteps.get(sid)!;
    changes.push({
      impact: st.required_check ? "breaking" : "compatible",
      code: "step_added",
      path: `fields.steps.${sid}`,
      message: `Added step '${sid}' (required_check=${String(st.required_check)}).`,
    });
  }
  for (const sid of lexSort([...oldSteps.keys()].filter((k) => newSteps.has(k)))) {
    const oSt = oldSteps.get(sid)!;
    const nSt = newSteps.get(sid)!;
    if (oSt.checkable && !nSt.checkable) {
      changes.push({
        impact: "breaking",
        code: "step_checkable_removed",
        path: `fields.steps.${sid}.checkable`,
        message: `Step '${sid}' changed checkable from true to false (drops step sign-off contract).`,
      });
    } else if (!oSt.checkable && nSt.checkable && !nSt.required_check) {
      changes.push({
        impact: "compatible",
        code: "step_checkable_added",
        path: `fields.steps.${sid}.checkable`,
        message: `Step '${sid}' became optionally checkable.`,
      });
    }
    if (!oSt.required_check && nSt.required_check) {
      changes.push({
        impact: "breaking",
        code: "step_check_required",
        path: `fields.steps.${sid}`,
        message: `Step '${sid}' became required_check=true.`,
      });
    } else if (oSt.required_check && !nSt.required_check) {
      changes.push({
        impact: "compatible",
        code: "step_check_relaxed",
        path: `fields.steps.${sid}.required_check`,
        message: `Step '${sid}' relaxed required_check from true to false.`,
      });
    }
  }

  // 3. Checks
  const oldChecks = new Map((oldFields.checks ?? []).map((c) => [String(c.id), c]));
  const newChecks = new Map((newFields.checks ?? []).map((c) => [String(c.id), c]));
  for (const cid of lexSort([...oldChecks.keys()].filter((k) => !newChecks.has(k)))) {
    changes.push({
      impact: "breaking",
      code: "check_removed",
      path: `fields.checks.${cid}`,
      message: `Removed check '${cid}'.`,
    });
  }
  for (const cid of lexSort([...newChecks.keys()].filter((k) => !oldChecks.has(k)))) {
    const ck = newChecks.get(cid)!;
    changes.push({
      impact: ck.required ? "breaking" : "compatible",
      code: "check_added",
      path: `fields.checks.${cid}`,
      message: `Added check '${cid}' (required=${String(ck.required)}).`,
    });
  }
  for (const cid of lexSort([...oldChecks.keys()].filter((k) => newChecks.has(k)))) {
    const oldGuard = oldChecks.get(cid)!.guard as { condition: unknown } | undefined;
    const newGuard = newChecks.get(cid)!.guard as { condition: unknown } | undefined;
    if (canonicalizeJcs(oldGuard?.condition ?? null) !== canonicalizeJcs(newGuard?.condition ?? null)) {
      changes.push({
        impact: newGuard ? "breaking" : "compatible",
        code: "check_guard_changed",
        path: `fields.checks.${cid}.guard`,
        message: `Sign-off condition changed for '${cid}'.`,
      });
    }
    if (!oldChecks.get(cid)!.required && newChecks.get(cid)!.required) {
      changes.push({
        impact: "breaking",
        code: "check_became_required",
        path: `fields.checks.${cid}`,
        message: `Check '${cid}' became required.`,
      });
    } else if (oldChecks.get(cid)!.required && !newChecks.get(cid)!.required) {
      changes.push({
        impact: "compatible",
        code: "check_relaxed",
        path: `fields.checks.${cid}.required`,
        message: `Check '${cid}' became optional.`,
      });
    }
  }

  // 3b. Extension Blocks
  const oldBlocks = new Map((oldFields.extension_blocks ?? []).map((b) => [String(b.id), b]));
  const newBlocks = new Map((newFields.extension_blocks ?? []).map((b) => [String(b.id), b]));
  for (const bid of lexSort([...oldBlocks.keys()].filter((k) => !newBlocks.has(k)))) {
    changes.push({
      impact: "breaking",
      code: "extension_block_removed",
      path: `fields.extension_blocks.${bid}`,
      message: `Removed extension block '${bid}'.`,
    });
  }
  for (const bid of lexSort([...newBlocks.keys()].filter((k) => !oldBlocks.has(k)))) {
    changes.push({
      impact: "migration_required",
      code: "extension_block_added",
      path: `fields.extension_blocks.${bid}`,
      message: `Added extension block '${bid}'.`,
    });
  }
  for (const bid of lexSort([...oldBlocks.keys()].filter((k) => newBlocks.has(k)))) {
    const ob = oldBlocks.get(bid)!;
    const nb = newBlocks.get(bid)!;
    if (ob.block_uri !== nb.block_uri || ob.block_version !== nb.block_version) {
      changes.push({
        impact: "breaking",
        code: "extension_block_changed",
        path: `fields.extension_blocks.${bid}`,
        message: `Extension block '${bid}' URI/version changed.`,
      });
    } else if (!jsonEqual(ob.payload, nb.payload)) {
      changes.push({
        impact: "migration_required",
        code: "extension_block_payload_changed",
        path: `fields.extension_blocks.${bid}.payload`,
        message: `Extension block '${bid}' payload configuration changed.`,
      });
    }
  }

  // 4. Assigners
  const oldAssigners = new Map(
    (((oldIr.assigners as Record<string, unknown>).nodes as Array<Record<string, unknown>>) ?? []).map(
      (n) => [String(n.id), n],
    ),
  );
  const newAssigners = new Map(
    (((newIr.assigners as Record<string, unknown>).nodes as Array<Record<string, unknown>>) ?? []).map(
      (n) => [String(n.id), n],
    ),
  );
  for (const aid of lexSort([...oldAssigners.keys()].filter((k) => !newAssigners.has(k)))) {
    const oldN = oldAssigners.get(aid)!;
    changes.push({
      impact: oldN.trigger_mode === "auto_readonly" ? "breaking" : "migration_required",
      code: "assigner_removed",
      path: `assigners.nodes.${aid}`,
      message: `Removed assigner '${aid}'.`,
    });
  }
  for (const aid of lexSort([...newAssigners.keys()].filter((k) => !oldAssigners.has(k)))) {
    const newN = newAssigners.get(aid)!;
    changes.push({
      impact: newN.trigger_mode === "auto_readonly" ? "breaking" : "migration_required",
      code: "assigner_added",
      path: `assigners.nodes.${aid}`,
      message: `Added assigner '${aid}'.`,
    });
  }
  for (const aid of lexSort([...oldAssigners.keys()].filter((k) => newAssigners.has(k)))) {
    const o = oldAssigners.get(aid)!;
    const n = newAssigners.get(aid)!;
    if (
      o.trigger_mode !== n.trigger_mode &&
      (o.trigger_mode === "auto_readonly" || n.trigger_mode === "auto_readonly")
    ) {
      changes.push({
        impact: "breaking",
        code: "assigner_storage_partition_changed",
        path: `assigners.nodes.${aid}.trigger_mode`,
        message: `Assigner '${aid}' switched between data and derived partition (${String(o.trigger_mode)} -> ${String(n.trigger_mode)}).`,
      });
    } else if (!jsonEqual(o, n)) {
      changes.push({
        impact: "migration_required",
        code: "assigner_definition_changed",
        path: `assigners.nodes.${aid}`,
        message: `Assigner '${aid}' logic or runtime changed; existing derived values may require recomputation.`,
      });
    }
  }

  // 5. Tabular Export Contract
  const oldTab = ((oldIr.exports as Record<string, unknown> | undefined)?.tabular_contract ??
    {}) as Record<string, unknown>;
  const newTab = ((newIr.exports as Record<string, unknown> | undefined)?.tabular_contract ??
    {}) as Record<string, unknown>;
  const oldCsv = Boolean(oldTab.csv_compatible);
  const newCsv = Boolean(newTab.csv_compatible);
  if (oldCsv && !newCsv) {
    changes.push({
      impact: "breaking",
      code: "tabular_csv_compatibility_lost",
      path: "exports.tabular_contract.csv_compatible",
      message: "Protocol lost CSV tabular export/import compatibility.",
    });
  } else if (!oldCsv && newCsv) {
    changes.push({
      impact: "compatible",
      code: "tabular_csv_compatibility_gained",
      path: "exports.tabular_contract.csv_compatible",
      message: "Protocol gained CSV tabular export/import compatibility.",
    });
  } else if (oldCsv && newCsv) {
    const oldTcols = new Map(
      ((oldTab.columns as Array<Record<string, unknown>> | undefined) ?? []).map((c) => [
        String(c.column_name),
        c,
      ]),
    );
    const newTcols = new Map(
      ((newTab.columns as Array<Record<string, unknown>> | undefined) ?? []).map((c) => [
        String(c.column_name),
        c,
      ]),
    );
    for (const cname of lexSort([...oldTcols.keys()].filter((k) => !newTcols.has(k)))) {
      changes.push({
        impact: "breaking",
        code: "tabular_column_removed",
        path: `exports.tabular_contract.columns.${cname}`,
        message: `Removed CSV tabular contract column '${cname}'.`,
      });
    }
    for (const cname of lexSort([...newTcols.keys()].filter((k) => !oldTcols.has(k)))) {
      const ncol = newTcols.get(cname)!;
      changes.push({
        impact: ncol.required ? "breaking" : "compatible",
        code: ncol.required ? "tabular_required_column_added" : "tabular_optional_column_added",
        path: `exports.tabular_contract.columns.${cname}`,
        message: `Added CSV tabular contract column '${cname}' (required=${String(ncol.required)}).`,
      });
    }
    for (const cname of lexSort([...oldTcols.keys()].filter((k) => newTcols.has(k)))) {
      const oc = oldTcols.get(cname)!;
      const nc = newTcols.get(cname)!;
      if (oc.target_path !== nc.target_path || oc.type_uri !== nc.type_uri) {
        changes.push({
          impact: "breaking",
          code: "tabular_column_changed",
          path: `exports.tabular_contract.columns.${cname}`,
          message: `CSV column '${cname}' changed target_path or type_uri.`,
        });
      } else if (!oc.required && nc.required) {
        changes.push({
          impact: "breaking",
          code: "tabular_column_required_tightened",
          path: `exports.tabular_contract.columns.${cname}`,
          message: `CSV column '${cname}' became required.`,
        });
      }
    }
  }

  if (changes.some((c) => c.impact === "breaking")) {
    return { classification: "breaking", suggested_bump: "major", changes };
  }
  if (changes.some((c) => c.impact === "migration_required")) {
    return { classification: "migration_required", suggested_bump: "minor", changes };
  }
  if (changes.length > 0) {
    return { classification: "compatible", suggested_bump: "minor", changes };
  }
  return { classification: "compatible", suggested_bump: "patch", changes: [] };
}
