import {
  Ajv2020 as Ajv2020Class,
  type ErrorObject,
  type Options as AjvOptions,
  type ValidateFunction,
} from "ajv/dist/2020.js";
import addFormatsPlugin, { type FormatsPlugin } from "ajv-formats";
import {
  SHA256_DIGEST_RE,
  computeProtocolIrDigest,
  computeRecordContentDigest,
  computeRecordRevisionDigest,
  computeStageDigest,
} from "./jcs.js";
import { EMBEDDED_SCHEMAS } from "./schemas.generated.js";
import { checkGuardSatisfied, extractExprRefs } from "./expr.js";
import type { CheckField, ContractName, ValidationIssue } from "./types.js";

// Normalize CJS/ESM interop under NodeNext
type Ajv2020Ctor = new (opts?: AjvOptions) => Ajv2020Class;
const Ajv2020: Ajv2020Ctor =
  (Ajv2020Class as unknown as { default?: Ajv2020Ctor }).default ?? Ajv2020Class;
const addFormats: FormatsPlugin =
  (addFormatsPlugin as unknown as { default?: FormatsPlugin }).default ??
  (addFormatsPlugin as unknown as FormatsPlugin);

const validatorCache = new Map<ContractName, ValidateFunction>();
let tokenGrantValidatorCache: ValidateFunction | null = null;

function createAjv(): Ajv2020Class {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
  });
  addFormats(ajv);
  return ajv;
}

export function loadSchema(contractName: ContractName): Record<string, unknown> {
  return EMBEDDED_SCHEMAS[contractName];
}

export function getValidator(contractName: ContractName): ValidateFunction {
  const cached = validatorCache.get(contractName);
  if (cached) {
    return cached;
  }
  const ajv = createAjv();
  const fn = ajv.compile(loadSchema(contractName));
  validatorCache.set(contractName, fn);
  return fn;
}

function formatSchemaErrors(errors: ErrorObject[] | null | undefined): ValidationIssue[] {
  if (!errors || errors.length === 0) {
    return [];
  }
  return errors.map((err) => ({
    code: "schema_violation",
    path: err.instancePath ? err.instancePath.replace(/^\//, "").replaceAll("/", ".") : "$",
    message: err.message ?? "Schema validation failed",
  }));
}

function isSortedUnique(values: string[]): boolean {
  for (let i = 1; i < values.length; i += 1) {
    if (values[i - 1]! >= values[i]!) {
      return false;
    }
  }
  return true;
}

export function validateTokenGrant(grant: unknown): ValidationIssue[] {
  if (!tokenGrantValidatorCache) {
    const rootSchema = loadSchema("command_manifest");
    const ajv = createAjv();
    tokenGrantValidatorCache = ajv.compile({
      $schema: rootSchema.$schema as string,
      $defs: rootSchema.$defs,
      $ref: "#/$defs/token_grant_envelope",
    });
  }
  const validator = tokenGrantValidatorCache;
  const ok = validator(grant);
  return ok ? [] : formatSchemaErrors(validator.errors);
}

export function validateProtocolIr(ir: Record<string, unknown>): ValidationIssue[] {
  const validate = getValidator("protocol_ir");
  if (!validate(ir)) {
    return formatSchemaErrors(validate.errors);
  }

  const issues: ValidationIssue[] = [];
  const requires = ir.requires as {
    types: Array<{ type_uri: string }>;
    blocks: Array<{ block_uri: string }>;
    utilities?: Array<{ utility_uri: string }>;
    capabilities: string[];
    runtime_profiles: Record<string, unknown>;
  };

  if (!isSortedUnique(requires.types.map((t) => t.type_uri))) {
    issues.push({
      code: "unsorted_or_duplicate_requires_types",
      path: "requires.types",
      message: "requires.types must be strictly sorted and unique by type_uri.",
    });
  }
  if (!isSortedUnique(requires.blocks.map((b) => b.block_uri))) {
    issues.push({
      code: "unsorted_or_duplicate_requires_blocks",
      path: "requires.blocks",
      message: "requires.blocks must be strictly sorted and unique by block_uri.",
    });
  }
  if (requires.utilities && !isSortedUnique(requires.utilities.map((u) => u.utility_uri))) {
    issues.push({
      code: "unsorted_or_duplicate_requires_utilities",
      path: "requires.utilities",
      message: "requires.utilities must be strictly sorted and unique by utility_uri.",
    });
  }
  if (!isSortedUnique(requires.capabilities)) {
    issues.push({
      code: "unsorted_requires_capabilities",
      path: "requires.capabilities",
      message: "requires.capabilities must be lexicographically sorted.",
    });
  }

  const stages = (ir.stages as Array<{
    id: string;
    ordinal: number;
    schedule?: { anchor: string; anchor_stage_id?: string };
  }> | undefined) ?? [];
  const stageIds = new Set<string>();
  stages.forEach((stage, idx) => {
    if (stageIds.has(stage.id)) {
      issues.push({
        code: "duplicate_stage_id",
        path: `stages.${idx}.id`,
        message: `Duplicate stage identifier '${stage.id}'.`,
      });
    }
    stageIds.add(stage.id);
  });
  stages.forEach((stage, idx) => {
    if (stage.schedule?.anchor === "stage_sealed") {
      const anchorId = stage.schedule.anchor_stage_id;
      if (!anchorId || !stageIds.has(anchorId)) {
        issues.push({
          code: "unknown_stage_anchor",
          path: `stages.${idx}.schedule.anchor_stage_id`,
          message: `Stage '${stage.id}' references unknown anchor_stage_id '${String(anchorId ?? "")}'.`,
        });
      } else if (anchorId === stage.id) {
        issues.push({
          code: "self_stage_anchor_forbidden",
          path: `stages.${idx}.schedule.anchor_stage_id`,
          message: `Stage '${stage.id}' cannot anchor its schedule to itself.`,
        });
      }
    }
  });

  const fields = ir.fields as Record<
    string,
    Array<{ id: string; kind?: string; checkable?: boolean; required_check?: boolean; stage_id?: string }>
  >;
  for (const section of ["vars", "steps", "checks", "extension_blocks", "utilities"] as const) {
    const seen = new Set<string>();
    const items = fields[section] ?? [];
    for (let i = 0; i < items.length; i += 1) {
      const fid = items[i]!.id;
      if (seen.has(fid)) {
        issues.push({
          code: "duplicate_field_id",
          path: `fields.${section}.${i}.id`,
          message: `Duplicate identifier '${fid}' in fields.${section}.`,
        });
      }
      seen.add(fid);
      if (stageIds.size > 0 && items[i]!.stage_id && !stageIds.has(items[i]!.stage_id!)) {
        issues.push({
          code: "unknown_field_stage_id",
          path: `fields.${section}.${i}.stage_id`,
          message: `Field '${fid}' references undeclared stage_id '${items[i]!.stage_id!}'.`,
        });
      }
    }
  }

  (fields.steps ?? []).forEach((step, idx) => {
    if (step.required_check && !step.checkable) {
      issues.push({
        code: "contradictory_step_check_flags",
        path: `fields.steps.${idx}`,
        message: `Step '${step.id}' cannot set required_check=true when checkable=false.`,
      });
    }
  });

  const assigners = ir.assigners as {
    nodes: Array<{
      id: string;
      scope: "record" | "row";
      table_id?: string;
      inputs: string[];
      outputs: string[];
      runtime: { kind: string; profile?: string };
    }>;
    edges: Array<{ source: string; target: string; assigner_id: string }>;
    topological_order: string[];
  };

  // Sign-offs only inspect direct inputs in their own stage. Derived values can
  // be stale while editing and must not be trusted to authorize a commit.
  const outputs = new Set(assigners.nodes.flatMap((n) => n.outputs));
  const inputById = new Map((fields.vars ?? []).map((v) => [v.id, v]));
  for (const check of (fields.checks ?? []) as CheckField[]) {
    if (!check.guard) continue;
    const refs = extractExprRefs(check.guard.condition);
    if (!check.required || !refs.length || refs.some((id) => {
      const input = inputById.get(id);
      return !input || outputs.has(id) || input.kind === "table" || input.stage_id !== check.stage_id;
    })) {
      issues.push({
        code: "invalid_check_guard",
        path: `fields.checks.${check.id}.guard`,
        message: "A guarded check must be required and reference direct, non-table inputs from its own stage.",
      });
    }
  }

  const nodeIds = assigners.nodes.map((n) => n.id);
  if (!isSortedUnique(nodeIds)) {
    issues.push({
      code: "unsorted_assigner_nodes",
      path: "assigners.nodes",
      message: "assigners.nodes must be uniquely sorted by id.",
    });
  }

  const tableIds = new Set(
    (fields.vars ?? []).filter((v) => v.kind === "table").map((v) => v.id),
  );
  const profiles = new Set(Object.keys(requires.runtime_profiles));

  assigners.nodes.forEach((node, idx) => {
    if (!isSortedUnique(node.inputs)) {
      issues.push({
        code: "unsorted_assigner_inputs",
        path: `assigners.nodes.${idx}.inputs`,
        message: `Assigner '${node.id}' inputs must be lexicographically sorted.`,
      });
    }
    if (!isSortedUnique(node.outputs)) {
      issues.push({
        code: "unsorted_assigner_outputs",
        path: `assigners.nodes.${idx}.outputs`,
        message: `Assigner '${node.id}' outputs must be lexicographically sorted.`,
      });
    }
    if (node.scope === "row" && (!node.table_id || !tableIds.has(node.table_id))) {
      issues.push({
        code: "unknown_assigner_table",
        path: `assigners.nodes.${idx}.table_id`,
        message: `Row assigner references unknown table '${String(node.table_id)}'.`,
      });
    }
    if (node.runtime.kind === "python-worker" && (!node.runtime.profile || !profiles.has(node.runtime.profile))) {
      issues.push({
        code: "unknown_runtime_profile",
        path: `assigners.nodes.${idx}.runtime.profile`,
        message: `Python worker references undeclared runtime profile '${String(node.runtime.profile)}'.`,
      });
    }
  });

  const edgeTuples = assigners.edges.map((e) => [e.source, e.target, e.assigner_id] as const);
  for (let i = 1; i < edgeTuples.length; i += 1) {
    const prev = edgeTuples[i - 1]!;
    const curr = edgeTuples[i]!;
    const cmp =
      prev[0] !== curr[0]
        ? prev[0] < curr[0] ? -1 : 1
        : prev[1] !== curr[1]
          ? prev[1] < curr[1] ? -1 : 1
          : prev[2] < curr[2] ? -1 : prev[2] > curr[2] ? 1 : 0;
    if (cmp >= 0) {
      issues.push({
        code: "unsorted_assigner_edges",
        path: "assigners.edges",
        message: "assigners.edges must be strictly sorted and unique by (source, target, assigner_id).",
      });
      break;
    }
  }

  const topo = assigners.topological_order;
  const nodeIdSet = new Set(nodeIds);
  if (topo.length !== nodeIds.length || new Set(topo).size !== nodeIds.length || topo.some((id) => !nodeIdSet.has(id))) {
    issues.push({
      code: "invalid_topological_order",
      path: "assigners.topological_order",
      message: "topological_order must contain every assigner node exactly once.",
    });
  } else {
    const outputToAssigner = new Map<string, string>();
    for (const node of assigners.nodes) {
      for (const outPath of node.outputs) {
        const canonicalOut =
          node.scope === "row" && outPath.startsWith("row.")
            ? `${node.table_id}[*].${outPath.slice(4)}`
            : outPath;
        outputToAssigner.set(canonicalOut, node.id);
      }
    }
    const pos = new Map(topo.map((id, idx) => [id, idx]));
    for (const edge of assigners.edges) {
      const producer = outputToAssigner.get(edge.source);
      if (producer !== undefined && pos.get(producer)! >= pos.get(edge.assigner_id)!) {
        issues.push({
          code: "dag_order_violation",
          path: "assigners.topological_order",
          message: `Assigner '${producer}' must precede consumer '${edge.assigner_id}' in topological_order.`,
        });
      }
    }
  }

  const expectedDigest = computeProtocolIrDigest(ir);
  if (ir.ir_digest !== expectedDigest) {
    issues.push({
      code: "ir_digest_mismatch",
      path: "ir_digest",
      message: `Expected ir_digest ${expectedDigest}, got ${String(ir.ir_digest)}.`,
    });
  }

  return issues;
}

export function validateRecordEnvelope(
  record: Record<string, unknown>,
  protocolIr?: Record<string, unknown>,
): ValidationIssue[] {
  const validate = getValidator("record_envelope");
  if (!validate(record)) {
    return formatSchemaErrors(validate.errors);
  }

  const issues: ValidationIssue[] = [];
  const artifacts = record.artifacts as Array<{ artifact_id: string; sha256: string }>;
  if (!isSortedUnique(artifacts.map((a) => a.artifact_id))) {
    issues.push({
      code: "unsorted_or_duplicate_artifacts",
      path: "artifacts",
      message: "artifacts must be uniquely sorted by artifact_id.",
    });
  }

  const integrity = record.integrity as { content_digest: string; revision_digest: string };
  if (!SHA256_DIGEST_RE.test(integrity.content_digest)) {
    issues.push({
      code: "invalid_content_digest_format",
      path: "integrity.content_digest",
      message: "content_digest must match ^sha256:[0-9a-f]{64}$.",
    });
  } else {
    const expectedContent = computeRecordContentDigest(record);
    if (integrity.content_digest !== expectedContent) {
      issues.push({
        code: "content_digest_mismatch",
        path: "integrity.content_digest",
        message: `Expected content_digest ${expectedContent}, got ${integrity.content_digest}.`,
      });
    }
  }

  if (!SHA256_DIGEST_RE.test(integrity.revision_digest)) {
    issues.push({
      code: "invalid_revision_digest_format",
      path: "integrity.revision_digest",
      message: "revision_digest must match ^sha256:[0-9a-f]{64}$.",
    });
  } else {
    const expectedRevision = computeRecordRevisionDigest(record, integrity.content_digest);
    if (integrity.revision_digest !== expectedRevision) {
      issues.push({
        code: "revision_digest_mismatch",
        path: "integrity.revision_digest",
        message: `Expected revision_digest ${expectedRevision}, got ${integrity.revision_digest}.`,
      });
    }
  }

  const revision = record.revision as number;
  const audit = record.audit as { parent_revision_digest: string | null };
  if (revision === 1 && audit.parent_revision_digest !== null) {
    issues.push({
      code: "unexpected_parent_revision",
      path: "audit.parent_revision_digest",
      message: "Revision 1 must have parent_revision_digest=null.",
    });
  }
  if (revision > 1 && audit.parent_revision_digest === null) {
    issues.push({
      code: "missing_parent_revision",
      path: "audit.parent_revision_digest",
      message: "Revisions > 1 must reference parent_revision_digest.",
    });
  }

  if (protocolIr) {
    const pref = record.protocol_ref as { id: string; version: string; ir_digest: string };
    const proto = protocolIr.protocol as { id: string; version: string };
    if (pref.id !== proto.id || pref.version !== proto.version || pref.ir_digest !== protocolIr.ir_digest) {
      issues.push({
        code: "protocol_ref_mismatch",
        path: "protocol_ref",
        message: "Record protocol_ref does not match target Protocol IR.",
      });
    }

    const irFields = protocolIr.fields as {
      vars: Array<{
        id: string;
        kind: string;
        type_uri: string;
        required: boolean;
        columns?: Array<{ id: string; type_uri: string; required: boolean }>;
      }>;
      steps: Array<{ id: string; required_check: boolean }>;
      checks: CheckField[];
    };

    const declaredSteps = new Map(irFields.steps.map((s) => [s.id, s]));
    const steps = record.steps as Record<string, { checked: boolean | null }>;
    for (const stepId of Object.keys(steps)) {
      if (!declaredSteps.has(stepId)) {
        issues.push({
          code: "unknown_step_id",
          path: `steps.${stepId}`,
          message: `Step '${stepId}' is not declared in Protocol IR.`,
        });
      }
    }

    const declaredChecks = new Map(irFields.checks.map((c) => [c.id, c]));
    const checks = record.checks as Record<string, { checked: boolean | null }>;
    for (const checkId of Object.keys(checks)) {
      if (!declaredChecks.has(checkId)) {
        issues.push({
          code: "unknown_check_id",
          path: `checks.${checkId}`,
          message: `Check '${checkId}' is not declared in Protocol IR.`,
        });
      }
    }

    const assigners = protocolIr.assigners as {
      nodes: Array<{ scope: string; table_id?: string; trigger_mode: string; outputs: string[] }>;
    };
    const autoReadonlyTop = new Set<string>();
    const autoReadonlyRow = new Map<string, Set<string>>();
    for (const node of assigners.nodes) {
      if (node.trigger_mode === "auto_readonly") {
        if (node.scope === "record") {
          for (const out of node.outputs) autoReadonlyTop.add(out);
        } else if (node.table_id) {
          const set = autoReadonlyRow.get(node.table_id) ?? new Set<string>();
          for (const out of node.outputs) set.add(out.replace(/^row\./, ""));
          autoReadonlyRow.set(node.table_id, set);
        }
      }
    }

    const artifactIndex = new Map(artifacts.map((a) => [a.artifact_id, a]));
    const checkFileRef = (val: unknown, typeUri: string, loc: string) => {
      const isFileRef =
        typeUri === "airalogy.core/file-ref" ||
        (typeof val === "object" && val !== null && (val as Record<string, unknown>).type_uri === "airalogy.core/file-ref");
      if (isFileRef && val !== null && val !== undefined) {
        const obj = val as Record<string, unknown>;
        const aid = typeof obj === "object" ? obj.artifact_id : undefined;
        if (typeof aid !== "string" || !artifactIndex.has(aid)) {
          issues.push({
            code: "dangling_file_ref",
            path: loc,
            message: "FileRef artifact_id must be registered in record.artifacts.",
          });
        } else if (obj.sha256 !== artifactIndex.get(aid)!.sha256) {
          issues.push({
            code: "file_ref_digest_mismatch",
            path: loc,
            message: "FileRef sha256 does not match registered artifact sha256.",
          });
        }
      }
    };

    const data = record.data as Record<string, unknown>;
    const isCommitted = record.lifecycle_state === "committed";
    const isInProgress = record.lifecycle_state === "in_progress";
    const captureMode = (record.capture_mode as string | undefined) ?? "guided";
    const enforceProcedural = captureMode === "guided";
    const irStages = (protocolIr.stages as Array<{ id: string }> | undefined) ?? [];
    const defaultStageId = irStages[0]?.id ?? "main";
    const stageStates = (record.stage_states as Record<string, { status: string; stage_digest?: string | null }> | undefined) ?? {};
    const sealedStageIds = new Set<string>(
      Object.entries(stageStates)
        .filter(([, st]) => st.status === "sealed")
        .map(([sid]) => sid),
    );
    const stageRequired = (stageId?: string): boolean => {
      if (isCommitted) return true;
      if (isInProgress && sealedStageIds.size > 0) {
        return sealedStageIds.has(stageId ?? defaultStageId);
      }
      return false;
    };

    if (irStages.length > 0) {
      const declaredStageIds = new Set(irStages.map((s) => s.id));
      for (const [sid, st] of Object.entries(stageStates)) {
        if (!declaredStageIds.has(sid)) {
          issues.push({
            code: "unknown_stage_id",
            path: `stage_states.${sid}`,
            message: `Stage '${sid}' is not declared in Protocol IR stages.`,
          });
        } else if (st.status === "sealed" && st.stage_digest) {
          const expectedStageDigest = computeStageDigest(record, sid, protocolIr);
          if (st.stage_digest !== expectedStageDigest) {
            issues.push({
              code: "stage_digest_mismatch",
              path: `stage_states.${sid}.stage_digest`,
              message: `Expected stage_digest ${expectedStageDigest} for stage '${sid}', got ${st.stage_digest}.`,
            });
          }
        }
      }
    }

    for (const varSpec of irFields.vars as Array<{
      id: string;
      kind: string;
      type_uri: string;
      required: boolean;
      stage_id?: string;
      columns?: Array<{ id: string; type_uri: string; required: boolean }>;
    }>) {
      const mustHave = stageRequired(varSpec.stage_id);
      if (varSpec.kind === "table") {
        const rows = data[varSpec.id];
        if (rows === undefined || rows === null) {
          if (mustHave && varSpec.required) {
            issues.push({
              code: "missing_required_var",
              path: `data.${varSpec.id}`,
              message: `Committed/sealed record missing required table '${varSpec.id}'.`,
            });
          }
          continue;
        }
        if (!Array.isArray(rows)) {
          issues.push({
            code: "invalid_table_value",
            path: `data.${varSpec.id}`,
            message: `Table field '${varSpec.id}' must be an array of row objects.`,
          });
          continue;
        }
        const seenRows = new Set<string>();
        const roCols = autoReadonlyRow.get(varSpec.id) ?? new Set<string>();
        rows.forEach((row, ridx) => {
          if (!row || typeof row !== "object" || typeof (row as Record<string, unknown>)._row_id !== "string" || !(row as Record<string, unknown>)._row_id) {
            issues.push({
              code: "missing_row_id",
              path: `data.${varSpec.id}.${ridx}`,
              message: "Every table row must include a non-empty string _row_id.",
            });
            return;
          }
          const rowObj = row as Record<string, unknown>;
          const rid = rowObj._row_id as string;
          if (seenRows.has(rid)) {
            issues.push({
              code: "duplicate_row_id",
              path: `data.${varSpec.id}.${ridx}._row_id`,
              message: `Duplicate _row_id '${rid}' in table '${varSpec.id}'.`,
            });
          }
          seenRows.add(rid);
          for (const col of varSpec.columns ?? []) {
            if (roCols.has(col.id)) continue;
            if (col.id in rowObj) {
              checkFileRef(rowObj[col.id], col.type_uri, `data.${varSpec.id}[${rid}].${col.id}`);
            } else if (mustHave && col.required) {
              issues.push({
                code: "missing_required_column",
                path: `data.${varSpec.id}[${rid}].${col.id}`,
                message: `Committed row missing required column '${col.id}'.`,
              });
            }
          }
        });
      } else {
        if (autoReadonlyTop.has(varSpec.id)) continue;
        if (varSpec.id in data) {
          checkFileRef(data[varSpec.id], varSpec.type_uri, `data.${varSpec.id}`);
        } else if (mustHave && varSpec.required) {
          issues.push({
            code: "missing_required_var",
            path: `data.${varSpec.id}`,
            message: `Committed/sealed record missing required variable '${varSpec.id}'.`,
          });
        }
      }
    }

    if (isCommitted || isInProgress) {
      // Batch import and retrospective capture may omit the human tick but
      // must still satisfy the same data constraints as a guided submission.
      for (const [id, check] of declaredChecks) {
        if (check.guard && stageRequired(check.stage_id) && !checkGuardSatisfied(check.guard.condition, data)) {
          issues.push({ code: "check_guard_failed", path: `checks.${id}`, message: check.guard.message });
        }
      }
      if (enforceProcedural) {
        for (const [stepId, spec] of declaredSteps as Map<string, { id: string; required_check: boolean; stage_id?: string }>) {
          if (stageRequired(spec.stage_id) && spec.required_check && steps[stepId]?.checked !== true) {
            issues.push({
              code: "required_step_unchecked",
              path: `steps.${stepId}`,
              message: `Required step '${stepId}' must be checked in committed/sealed state.`,
            });
          }
        }
        for (const [checkId, spec] of declaredChecks as Map<string, { id: string; required: boolean; stage_id?: string }>) {
          if (stageRequired(spec.stage_id) && spec.required && checks[checkId]?.checked !== true) {
            issues.push({
              code: "required_check_unchecked",
              path: `checks.${checkId}`,
              message: `Required check '${checkId}' must be checked in committed/sealed state.`,
            });
          }
        }
      }
      if (isCommitted) {
        const provenance = record.provenance as Record<string, { stale: boolean }>;
        for (const [provPath, prov] of Object.entries(provenance)) {
          if (prov.stale) {
            issues.push({
              code: "stale_provenance_in_committed",
              path: `provenance.${provPath}`,
              message: `Committed record cannot contain stale provenance at '${provPath}'.`,
            });
          }
        }
      }
    }
  }

  return issues;
}

export function validatePluginManifest(manifest: Record<string, unknown>): ValidationIssue[] {
  const validate = getValidator("plugin_manifest");
  if (!validate(manifest)) {
    return formatSchemaErrors(validate.errors);
  }

  const issues: ValidationIssue[] = [];
  const pluginId = manifest.id as string;
  const expectedPrefix = `${pluginId}/`;
  const dependencies = (manifest.dependencies ?? {}) as {
    plugins?: Array<{ id: string; version_range: string; optional?: boolean }>;
  };
  const depMap = new Map<string, boolean>();
  (dependencies.plugins ?? []).forEach((dep, idx) => {
    if (dep.id === pluginId) {
      issues.push({
        code: "self_plugin_dependency_forbidden",
        path: `dependencies.plugins.${idx}.id`,
        message: `Plugin '${pluginId}' cannot depend on itself.`,
      });
    } else if (depMap.has(dep.id)) {
      issues.push({
        code: "duplicate_plugin_dependency",
        path: `dependencies.plugins.${idx}.id`,
        message: `Duplicate plugin dependency '${dep.id}'.`,
      });
    } else {
      depMap.set(dep.id, Boolean(dep.optional));
    }
  });

  const extPoints = (manifest.extension_points ?? []) as Array<{ id: string }>;
  const seenExtPoints = new Set<string>();
  extPoints.forEach((ep, idx) => {
    if (!ep.id.startsWith(expectedPrefix)) {
      issues.push({
        code: "extension_point_namespace_mismatch",
        path: `extension_points.${idx}.id`,
        message: `Extension point '${ep.id}' must start with '${expectedPrefix}'.`,
      });
    }
    if (seenExtPoints.has(ep.id)) {
      issues.push({
        code: "duplicate_extension_point_id",
        path: `extension_points.${idx}.id`,
        message: `Duplicate extension point '${ep.id}'.`,
      });
    }
    seenExtPoints.add(ep.id);
  });

  const contributes = (manifest.contributes ?? {}) as {
    types?: Array<{ type_uri: string; extends?: string }>;
    utilities?: Array<{ utility_uri: string }>;
    aimd_blocks?: Array<{ block_uri: string }>;
    extensions?: Array<{ point: string; id: string; data: Record<string, unknown> }>;
    routes?: { api_prefix?: string };
  };

  (contributes.types ?? []).forEach((t, idx) => {
    if (!t.type_uri.startsWith(expectedPrefix)) {
      issues.push({
        code: "type_uri_namespace_mismatch",
        path: `contributes.types.${idx}.type_uri`,
        message: `Type URI '${t.type_uri}' must start with '${expectedPrefix}'.`,
      });
    }
    if (t.extends !== undefined) {
      if (t.extends === t.type_uri) {
        issues.push({
          code: "self_type_inheritance_forbidden",
          path: `contributes.types.${idx}.extends`,
          message: `Type '${t.type_uri}' cannot extend itself.`,
        });
      } else {
        const parentOwner = t.extends.split("/", 1)[0]!;
        if (parentOwner !== pluginId && parentOwner !== "airalogy.core") {
          if (!depMap.has(parentOwner) || depMap.get(parentOwner) === true) {
            issues.push({
              code: "missing_hard_type_dependency",
              path: `contributes.types.${idx}.extends`,
              message: `Type '${t.type_uri}' extends '${t.extends}', which requires a non-optional dependency on '${parentOwner}' in dependencies.plugins.`,
            });
          }
        }
      }
    }
  });

  const seenExtContribs = new Set<string>();
  (contributes.extensions ?? []).forEach((ext, idx) => {
    const key = `${ext.point}::${ext.id}`;
    if (seenExtContribs.has(key)) {
      issues.push({
        code: "duplicate_extension_contribution",
        path: `contributes.extensions.${idx}`,
        message: `Duplicate extension contribution ('${ext.point}', '${ext.id}').`,
      });
    }
    seenExtContribs.add(key);
    const pointOwner = ext.point.split("/", 1)[0]!;
    if (pointOwner !== pluginId && pointOwner !== "airalogy.core" && !depMap.has(pointOwner)) {
      issues.push({
        code: "undeclared_extension_point_dependency",
        path: `contributes.extensions.${idx}.point`,
        message: `Extension contribution targeting '${ext.point}' requires '${pointOwner}' to be declared in dependencies.plugins (hard or optional).`,
      });
    }
  });

  const seenUtilities = new Set<string>();
  (contributes.utilities ?? []).forEach((u, idx) => {
    if (!u.utility_uri.startsWith(expectedPrefix)) {
      issues.push({
        code: "utility_uri_namespace_mismatch",
        path: `contributes.utilities.${idx}.utility_uri`,
        message: `Utility URI '${u.utility_uri}' must start with '${expectedPrefix}'.`,
      });
    }
    if (seenUtilities.has(u.utility_uri)) {
      issues.push({
        code: "duplicate_utility_uri",
        path: `contributes.utilities.${idx}.utility_uri`,
        message: `Duplicate utility URI '${u.utility_uri}'.`,
      });
    }
    seenUtilities.add(u.utility_uri);
  });

  (contributes.aimd_blocks ?? []).forEach((b, idx) => {
    if (!b.block_uri.startsWith(expectedPrefix)) {
      issues.push({
        code: "block_uri_namespace_mismatch",
        path: `contributes.aimd_blocks.${idx}.block_uri`,
        message: `Block URI '${b.block_uri}' must start with '${expectedPrefix}'.`,
      });
    }
  });

  const apiPrefix = contributes.routes?.api_prefix;
  if (apiPrefix !== undefined && apiPrefix !== `/api/plugins/${pluginId}`) {
    issues.push({
      code: "route_prefix_mismatch",
      path: "contributes.routes.api_prefix",
      message: `api_prefix must equal '/api/plugins/${pluginId}'.`,
    });
  }

  const permissions = manifest.permissions as {
    contributed_domains?: Array<{ domain_id: string }>;
  };
  (permissions.contributed_domains ?? []).forEach((dom, idx) => {
    if (dom.domain_id !== `plugin:${pluginId}`) {
      issues.push({
        code: "contributed_domain_mismatch",
        path: `permissions.contributed_domains.${idx}.domain_id`,
        message: `domain_id must equal 'plugin:${pluginId}'.`,
      });
    }
  });

  return issues;
}

export function validateCommandManifest(manifest: Record<string, unknown>): ValidationIssue[] {
  const validate = getValidator("command_manifest");
  if (!validate(manifest)) {
    return formatSchemaErrors(validate.errors);
  }

  const issues: ValidationIssue[] = [];
  const pluginId = manifest.plugin_id as string;
  const operations = manifest.operations as Array<{ id: string; resource_domain: string }>;
  const seen = new Set<string>();

  operations.forEach((op, idx) => {
    if (seen.has(op.id)) {
      issues.push({
        code: "duplicate_operation_id",
        path: `operations.${idx}.id`,
        message: `Duplicate operation id '${op.id}'.`,
      });
    }
    seen.add(op.id);

    if (pluginId !== "airalogy.core" && op.resource_domain !== `plugin:${pluginId}`) {
      issues.push({
        code: "plugin_domain_scope_mismatch",
        path: `operations.${idx}.resource_domain`,
        message: `Plugin '${pluginId}' operations must target resource_domain 'plugin:${pluginId}'.`,
      });
    }
  });

  return issues;
}
