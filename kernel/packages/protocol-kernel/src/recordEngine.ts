/**
 * Instance-scoped AssignerRegistry, Record evaluator (expr-v1 + ts-sandbox + python-worker),
 * deep field/param validator, and RFC 8785 JCS dual SHA-256 sealer.
 * 100% pure zero-I/O TypeScript.
 */

import {
  canonicalizeJcs,
  computeRecordContentDigest,
  computeRecordRevisionDigest,
  computeStageDigest,
  sha256Jcs,
  validateRecordEnvelope,
  type CaptureMode,
  type ExprNode,
  type StageSealState,
  type ValidationIssue,
} from "@airalogy/spec";
import { evaluateExpr, ExprEvaluationError } from "./expr.js";
import { TypeRegistry, validateFieldValue } from "./types.js";

export class WorkerExecutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerExecutionError";
  }
}

export interface PythonWorkerExecuteParams {
  entrypoint: string;
  profile: Record<string, unknown>;
  inputs: Record<string, unknown>;
  timeoutMs: number;
  memoryMb: number;
}

export interface PythonWorkerExecutor {
  execute(params: PythonWorkerExecuteParams): Promise<Record<string, unknown>> | Record<string, unknown>;
}

export interface TsSandboxExecuteParams {
  assignerId: string;
  source: string;
  inputs: Record<string, unknown>;
  timeoutMs: number;
  memoryMb: number;
}

export interface TsSandboxExecutor {
  execute(params: TsSandboxExecuteParams): Promise<Record<string, unknown>> | Record<string, unknown>;
}

export type BlockValidatorFn = (
  payload: unknown,
  blockSpecPayload: Record<string, unknown>,
  path: string,
) => string[];

function jsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === undefined || b === undefined) return a === b;
  try {
    return canonicalizeJcs(a) === canonicalizeJcs(b);
  } catch {
    return false;
  }
}

function stripRowPrefix(path: string): string {
  return path.startsWith("row.") ? path.slice(4) : path;
}

export class AssignerRegistry {
  public readonly protocolId: string;
  public readonly protocolVersion: string;
  public readonly topologicalOrder: string[];
  private readonly nodesById: Map<string, Record<string, unknown>>;

  constructor(protocolIr: Record<string, unknown>) {
    const proto = protocolIr.protocol as Record<string, unknown>;
    this.protocolId = String(proto.id);
    this.protocolVersion = String(proto.version);
    const assigners = protocolIr.assigners as {
      nodes: Array<Record<string, unknown>>;
      topological_order: string[];
    };
    this.nodesById = new Map();
    for (const node of assigners.nodes) {
      this.nodesById.set(String(node.id), structuredClone(node));
    }
    this.topologicalOrder = [...assigners.topological_order];
  }

  get(assignerId: string): Record<string, unknown> {
    const node = this.nodesById.get(assignerId);
    if (!node) throw new Error(`Unknown assigner '${assignerId}'`);
    return node;
  }

  orderedNodes(): Array<Record<string, unknown>> {
    return this.topologicalOrder.map((aid) => this.get(aid));
  }
}

export interface RecordEngineOptions {
  workerExecutor?: PythonWorkerExecutor | null;
  tsSandboxExecutor?: TsSandboxExecutor | null;
  typeRegistry?: TypeRegistry | null;
  blockValidators?: Record<string, BlockValidatorFn> | null;
}

export class RecordEngine {
  public readonly ir: Record<string, unknown>;
  public readonly workerExecutor: PythonWorkerExecutor | null;
  public readonly tsSandboxExecutor: TsSandboxExecutor | null;
  public readonly typeRegistry: TypeRegistry | null;
  public readonly blockValidators: Record<string, BlockValidatorFn>;
  public readonly registry: AssignerRegistry;

  private readonly varsById: Map<string, Record<string, unknown>>;
  private readonly extBlocksById: Map<string, Record<string, unknown>>;
  private readonly tableCols: Map<string, Map<string, Record<string, unknown>>>;

  constructor(protocolIr: Record<string, unknown>, options?: RecordEngineOptions) {
    this.ir = protocolIr;
    this.workerExecutor = options?.workerExecutor ?? null;
    this.tsSandboxExecutor = options?.tsSandboxExecutor ?? null;
    this.typeRegistry = options?.typeRegistry ?? null;
    this.blockValidators = { ...(options?.blockValidators ?? {}) };
    this.registry = new AssignerRegistry(protocolIr);

    const fields = protocolIr.fields as {
      vars: Array<Record<string, unknown>>;
      extension_blocks?: Array<Record<string, unknown>>;
    };
    this.varsById = new Map();
    this.tableCols = new Map();
    for (const v of fields.vars) {
      const vid = String(v.id);
      this.varsById.set(vid, v);
      if (v.kind === "table") {
        const colMap = new Map<string, Record<string, unknown>>();
        for (const col of (v.columns as Array<Record<string, unknown>> | undefined) ?? []) {
          colMap.set(String(col.id), col);
        }
        this.tableCols.set(vid, colMap);
      }
    }
    this.extBlocksById = new Map();
    for (const b of fields.extension_blocks ?? []) {
      this.extBlocksById.set(String(b.id), b);
    }
  }

  private buildEvalContext(record: Record<string, unknown>): Record<string, unknown> {
    const ctx = structuredClone((record.data as Record<string, unknown> | undefined) ?? {});
    const derived = (record.derived as Record<string, unknown> | undefined) ?? {};
    for (const [key, val] of Object.entries(derived)) {
      const varSpec = this.varsById.get(key);
      if (varSpec?.kind === "table" && val && typeof val === "object" && !Array.isArray(val)) {
        const rows = ctx[key];
        const derivedTable = val as Record<string, unknown>;
        if (Array.isArray(rows)) {
          for (const row of rows) {
            if (row && typeof row === "object") {
              const rowObj = row as Record<string, unknown>;
              const rid = String(rowObj._row_id ?? "");
              const drow = derivedTable[rid];
              if (drow && typeof drow === "object") {
                Object.assign(rowObj, drow);
              }
            }
          }
        }
      } else {
        ctx[key] = val;
      }
    }
    return ctx;
  }

  private resolveInputs(
    inputPaths: string[],
    ctx: Record<string, unknown>,
    row?: Record<string, unknown> | null,
  ): [Record<string, unknown>, boolean] {
    const resolved: Record<string, unknown> = {};
    let missingAny = false;
    for (const path of inputPaths) {
      if (path.startsWith("row.")) {
        const colKey = path.slice(4);
        const val = row ? (row[colKey] ?? null) : null;
        resolved[path] = val;
        if (val === null || val === undefined) missingAny = true;
      } else if (path.includes("[*].")) {
        const idx = path.indexOf("[*].");
        const tableId = path.slice(0, idx);
        const colId = path.slice(idx + 4);
        const rows = ctx[tableId];
        resolved[path] = Array.isArray(rows)
          ? rows.map((r) =>
              r && typeof r === "object" ? ((r as Record<string, unknown>)[colId] ?? null) : null,
            )
          : [];
      } else {
        const val = ctx[path] ?? null;
        resolved[path] = val;
        if (val === null || val === undefined) missingAny = true;
      }
    }
    return [resolved, missingAny];
  }

  private normalizeWorkerOutputs(
    node: Record<string, unknown>,
    rawOutputs: unknown,
    runtimeLabel: string,
  ): Record<string, unknown> {
    if (!rawOutputs || typeof rawOutputs !== "object" || Array.isArray(rawOutputs)) {
      throw new WorkerExecutionError(
        `${runtimeLabel} '${String(node.id)}' must return an object, got ${typeof rawOutputs}`,
      );
    }
    const raw = rawOutputs as Record<string, unknown>;
    const normalized: Record<string, unknown> = {};
    const scope = String(node.scope);
    for (const outPath of node.outputs as string[]) {
      const bare = scope === "row" ? stripRowPrefix(outPath) : outPath;
      if (outPath in raw) {
        normalized[outPath] = raw[outPath];
      } else if (bare in raw) {
        normalized[outPath] = raw[bare];
      } else {
        throw new WorkerExecutionError(
          `${runtimeLabel} '${String(node.id)}' omitted declared output '${outPath}'`,
        );
      }
    }
    return normalized;
  }

  private runNodeExprSync(
    node: Record<string, unknown>,
    ctx: Record<string, unknown>,
    inputsMap: Record<string, unknown>,
    row?: Record<string, unknown> | null,
  ): [Record<string, unknown>, string] {
    const rt = node.runtime as Record<string, unknown>;
    const outputsAst = rt.outputs_ast as Record<string, ExprNode>;
    const outputs: Record<string, unknown> = {};
    for (const outPath of node.outputs as string[]) {
      outputs[outPath] = evaluateExpr(outputsAst[outPath]!, ctx, row ?? undefined);
    }
    const execId = `expr_${sha256Jcs({ id: node.id, in: inputsMap }).slice(7, 23)}`;
    return [outputs, execId];
  }

  private async runNodeRuntime(
    node: Record<string, unknown>,
    ctx: Record<string, unknown>,
    inputsMap: Record<string, unknown>,
    row?: Record<string, unknown> | null,
  ): Promise<[Record<string, unknown>, string]> {
    const rt = node.runtime as Record<string, unknown>;
    const kind = String(rt.kind);
    if (kind === "expr-v1") {
      return this.runNodeExprSync(node, ctx, inputsMap, row);
    }

    if (kind === "ts-sandbox") {
      if (!this.tsSandboxExecutor) {
        throw new WorkerExecutionError(
          `Assigner '${String(node.id)}' requires a TsSandboxExecutor`,
        );
      }
      const rawOutputs = await this.tsSandboxExecutor.execute({
        assignerId: String(node.id),
        source: String(rt.source),
        inputs: inputsMap,
        timeoutMs: Number(rt.timeout_ms ?? 3000),
        memoryMb: Number(rt.memory_mb ?? 64),
      });
      const normalized = this.normalizeWorkerOutputs(node, rawOutputs, "TS sandbox assigner");
      const execId = `tssb_${sha256Jcs({ id: node.id, in: inputsMap }).slice(7, 23)}`;
      return [normalized, execId];
    }

    if (kind === "python-worker") {
      if (!this.workerExecutor) {
        throw new WorkerExecutionError(
          `Assigner '${String(node.id)}' requires a PythonWorkerExecutor`,
        );
      }
      const profiles = (this.ir.requires as Record<string, unknown>).runtime_profiles as Record<
        string,
        Record<string, unknown>
      >;
      const profile = profiles[String(rt.profile)]!;
      const rawOutputs = await this.workerExecutor.execute({
        entrypoint: String(rt.entrypoint),
        profile,
        inputs: inputsMap,
        timeoutMs: Number(rt.timeout_ms),
        memoryMb: Number(rt.memory_mb),
      });
      const normalized = this.normalizeWorkerOutputs(node, rawOutputs, "Python worker");
      const execId = `pywk_${sha256Jcs({ id: node.id, in: inputsMap }).slice(7, 23)}`;
      return [normalized, execId];
    }

    throw new WorkerExecutionError(`Runtime kind '${kind}' is asynchronous and cannot execute inline`);
  }

  private validateAssignerOutput(
    node: Record<string, unknown>,
    outPath: string,
    value: unknown,
    loc: string,
  ): void {
    let fieldSpec: Record<string, unknown> | undefined;
    if (node.scope === "row") {
      const colId = stripRowPrefix(outPath);
      fieldSpec = this.tableCols.get(String(node.table_id))?.get(colId);
    } else {
      fieldSpec = this.varsById.get(outPath);
    }
    if (!fieldSpec) return;
    const errs = validateFieldValue(value, fieldSpec, loc, { registry: this.typeRegistry });
    if (errs.length > 0) {
      throw new WorkerExecutionError(
        `Assigner '${String(node.id)}' returned value violating protocol schema: ${errs.join("; ")}`,
      );
    }
  }

  private static normalizeOverrideProvenance(
    prev: Record<string, unknown>,
    assignerId: string,
    inputDigest: string,
  ): Record<string, unknown> {
    const prevDigest = prev.input_digest;
    const effectiveDigest =
      typeof prevDigest === "string" && prevDigest ? prevDigest : inputDigest;
    return {
      source: "user_override",
      assigner_id: assignerId,
      execution_id: prev.execution_id ?? null,
      input_digest: effectiveDigest,
      stale: effectiveDigest !== inputDigest,
    };
  }

  private applyOutputsForRecord(
    updated: Record<string, unknown>,
    node: Record<string, unknown>,
    outputs: Record<string, unknown>,
    execId: string,
    inputDigest: string,
  ): void {
    const mode = String(node.trigger_mode);
    const allowOverride = Boolean(node.allow_override);
    const data = updated.data as Record<string, unknown>;
    const derived = updated.derived as Record<string, unknown>;
    const provenance = updated.provenance as Record<string, Record<string, unknown>>;

    for (const [outPath, value] of Object.entries(outputs)) {
      this.validateAssignerOutput(node, outPath, value, outPath);
      if (mode === "auto_readonly" || (mode === "manual" && !allowOverride)) {
        derived[outPath] = value;
        provenance[outPath] = {
          source: "assigner",
          assigner_id: node.id,
          execution_id: execId,
          input_digest: inputDigest,
          stale: false,
        };
      } else {
        const prev = provenance[outPath];
        if (prev && prev.source === "user_override") {
          provenance[outPath] = RecordEngine.normalizeOverrideProvenance(
            prev,
            String(node.id),
            inputDigest,
          );
        } else {
          data[outPath] = value;
          provenance[outPath] = {
            source: "assigner",
            assigner_id: node.id,
            execution_id: execId,
            input_digest: inputDigest,
            stale: false,
          };
        }
      }
    }
  }

  private applyOutputsForRow(
    updated: Record<string, unknown>,
    node: Record<string, unknown>,
    tableId: string,
    row: Record<string, unknown>,
    rid: string,
    outputs: Record<string, unknown>,
    execId: string,
    inputDigest: string,
  ): void {
    const mode = String(node.trigger_mode);
    const allowOverride = Boolean(node.allow_override);
    const derived = updated.derived as Record<string, Record<string, Record<string, unknown>>>;
    const provenance = updated.provenance as Record<string, Record<string, unknown>>;

    for (const [outPath, value] of Object.entries(outputs)) {
      const colId = stripRowPrefix(outPath);
      const provKey = `${tableId}[${rid}].${colId}`;
      this.validateAssignerOutput(node, outPath, value, provKey);
      if (mode === "auto_readonly" || (mode === "manual" && !allowOverride)) {
        if (!derived[tableId]) derived[tableId] = {};
        if (!derived[tableId]![rid]) derived[tableId]![rid] = {};
        derived[tableId]![rid]![colId] = value;
        provenance[provKey] = {
          source: "assigner",
          assigner_id: node.id,
          execution_id: execId,
          input_digest: inputDigest,
          stale: false,
        };
      } else {
        const prev = provenance[provKey];
        if (prev && prev.source === "user_override") {
          provenance[provKey] = RecordEngine.normalizeOverrideProvenance(
            prev,
            String(node.id),
            inputDigest,
          );
        } else {
          row[colId] = value;
          provenance[provKey] = {
            source: "assigner",
            assigner_id: node.id,
            execution_id: execId,
            input_digest: inputDigest,
            stale: false,
          };
        }
      }
    }
  }

  /**
   * Pure synchronous evaluation of all inline `expr-v1` Assigners (0ms browser/offline reactivity).
   */
  evaluateExprAssignersSync(
    record: Record<string, unknown>,
    options?: { includeManual?: boolean },
  ): Record<string, unknown> {
    const includeManual = options?.includeManual ?? false;
    const updated = structuredClone(record);
    if (!updated.data) updated.data = {};
    if (!updated.derived) updated.derived = {};
    if (!updated.provenance) updated.provenance = {};
    const provenance = updated.provenance as Record<string, Record<string, unknown>>;

    for (const node of this.registry.orderedNodes()) {
      const mode = String(node.trigger_mode);
      if (mode === "manual" && !includeManual) continue;
      if ((node.runtime as Record<string, unknown>).kind !== "expr-v1") continue;

      const ctx = this.buildEvalContext(updated);
      const outputs = node.outputs as string[];
      if (node.scope === "record") {
        const [inputsMap, missingAny] = this.resolveInputs(node.inputs as string[], ctx);
        const inputDigest = sha256Jcs(inputsMap);
        if (missingAny) {
          for (const outPath of outputs) {
            const prev = provenance[outPath];
            if (prev && prev.source === "user_override") {
              provenance[outPath] = RecordEngine.normalizeOverrideProvenance(
                prev,
                String(node.id),
                inputDigest,
              );
            } else {
              provenance[outPath] = {
                source: prev && "source" in prev ? prev.source : "assigner",
                assigner_id: node.id,
                execution_id: prev ? (prev.execution_id ?? null) : null,
                input_digest: prev ? (prev.input_digest ?? null) : null,
                stale: true,
              };
            }
          }
          continue;
        }
        if (mode === "auto_initial" || (mode === "manual" && node.allow_override)) {
          if (outputs.every((out) => provenance[out]?.source === "user_override")) {
            for (const out of outputs) {
              provenance[out] = RecordEngine.normalizeOverrideProvenance(
                provenance[out]!,
                String(node.id),
                inputDigest,
              );
            }
            continue;
          }
        }
        const [res, execId] = this.runNodeExprSync(node, ctx, inputsMap);
        this.applyOutputsForRecord(updated, node, res, execId, inputDigest);
      } else {
        const tableId = String(node.table_id);
        const rows = (updated.data as Record<string, unknown>)[tableId];
        if (!Array.isArray(rows)) continue;
        for (const rawRow of rows) {
          if (!rawRow || typeof rawRow !== "object") continue;
          const row = rawRow as Record<string, unknown>;
          if (typeof row._row_id !== "string") continue;
          const rid = row._row_id;
          const mergedRow: Record<string, unknown> = { ...row };
          const existingDerivedRow = (
            (updated.derived as Record<string, Record<string, Record<string, unknown>>>)[tableId] ??
            {}
          )[rid];
          if (existingDerivedRow) Object.assign(mergedRow, existingDerivedRow);

          const [inputsMap, missingAny] = this.resolveInputs(
            node.inputs as string[],
            ctx,
            mergedRow,
          );
          const inputDigest = sha256Jcs(inputsMap);
          if (missingAny) {
            for (const outPath of outputs) {
              const provKey = `${tableId}[${rid}].${stripRowPrefix(outPath)}`;
              const prev = provenance[provKey];
              if (prev && prev.source === "user_override") {
                provenance[provKey] = RecordEngine.normalizeOverrideProvenance(
                  prev,
                  String(node.id),
                  inputDigest,
                );
              } else {
                provenance[provKey] = {
                  source: prev && "source" in prev ? prev.source : "assigner",
                  assigner_id: node.id,
                  execution_id: prev ? (prev.execution_id ?? null) : null,
                  input_digest: prev ? (prev.input_digest ?? null) : null,
                  stale: true,
                };
              }
            }
            continue;
          }
          if (mode === "auto_initial" || (mode === "manual" && node.allow_override)) {
            if (
              outputs.every(
                (out) =>
                  provenance[`${tableId}[${rid}].${stripRowPrefix(out)}`]?.source ===
                  "user_override",
              )
            ) {
              for (const out of outputs) {
                const provKey = `${tableId}[${rid}].${stripRowPrefix(out)}`;
                provenance[provKey] = RecordEngine.normalizeOverrideProvenance(
                  provenance[provKey]!,
                  String(node.id),
                  inputDigest,
                );
              }
              continue;
            }
          }
          const [res, execId] = this.runNodeExprSync(node, ctx, inputsMap, mergedRow);
          this.applyOutputsForRow(updated, node, tableId, row, rid, res, execId, inputDigest);
        }
      }
    }
    return updated;
  }

  /**
   * Full asynchronous evaluation of all eligible Assigner nodes (`expr-v1`, `ts-sandbox`, `python-worker`).
   */
  async evaluateAssigners(
    record: Record<string, unknown>,
    options?: { includeManual?: boolean },
  ): Promise<Record<string, unknown>> {
    const includeManual = options?.includeManual ?? false;
    const updated = structuredClone(record);
    if (!updated.data) updated.data = {};
    if (!updated.derived) updated.derived = {};
    if (!updated.provenance) updated.provenance = {};
    const provenance = updated.provenance as Record<string, Record<string, unknown>>;

    for (const node of this.registry.orderedNodes()) {
      const mode = String(node.trigger_mode);
      if (mode === "manual" && !includeManual) continue;
      if ((node.runtime as Record<string, unknown>).kind === "remote-job") continue;

      const ctx = this.buildEvalContext(updated);
      const outputs = node.outputs as string[];
      if (node.scope === "record") {
        const [inputsMap, missingAny] = this.resolveInputs(node.inputs as string[], ctx);
        const inputDigest = sha256Jcs(inputsMap);
        if (missingAny) {
          for (const outPath of outputs) {
            const prev = provenance[outPath];
            if (prev && prev.source === "user_override") {
              provenance[outPath] = RecordEngine.normalizeOverrideProvenance(
                prev,
                String(node.id),
                inputDigest,
              );
            } else {
              provenance[outPath] = {
                source: prev && "source" in prev ? prev.source : "assigner",
                assigner_id: node.id,
                execution_id: prev ? (prev.execution_id ?? null) : null,
                input_digest: prev ? (prev.input_digest ?? null) : null,
                stale: true,
              };
            }
          }
          continue;
        }
        if (mode === "auto_initial" || (mode === "manual" && node.allow_override)) {
          if (outputs.every((out) => provenance[out]?.source === "user_override")) {
            for (const out of outputs) {
              provenance[out] = RecordEngine.normalizeOverrideProvenance(
                provenance[out]!,
                String(node.id),
                inputDigest,
              );
            }
            continue;
          }
        }
        const [res, execId] = await this.runNodeRuntime(node, ctx, inputsMap);
        this.applyOutputsForRecord(updated, node, res, execId, inputDigest);
      } else {
        const tableId = String(node.table_id);
        const rows = (updated.data as Record<string, unknown>)[tableId];
        if (!Array.isArray(rows)) continue;
        for (const rawRow of rows) {
          if (!rawRow || typeof rawRow !== "object") continue;
          const row = rawRow as Record<string, unknown>;
          if (typeof row._row_id !== "string") continue;
          const rid = row._row_id;
          const mergedRow: Record<string, unknown> = { ...row };
          const existingDerivedRow = (
            (updated.derived as Record<string, Record<string, Record<string, unknown>>>)[tableId] ??
            {}
          )[rid];
          if (existingDerivedRow) Object.assign(mergedRow, existingDerivedRow);

          const [inputsMap, missingAny] = this.resolveInputs(
            node.inputs as string[],
            ctx,
            mergedRow,
          );
          const inputDigest = sha256Jcs(inputsMap);
          if (missingAny) {
            for (const outPath of outputs) {
              const provKey = `${tableId}[${rid}].${stripRowPrefix(outPath)}`;
              const prev = provenance[provKey];
              if (prev && prev.source === "user_override") {
                provenance[provKey] = RecordEngine.normalizeOverrideProvenance(
                  prev,
                  String(node.id),
                  inputDigest,
                );
              } else {
                provenance[provKey] = {
                  source: prev && "source" in prev ? prev.source : "assigner",
                  assigner_id: node.id,
                  execution_id: prev ? (prev.execution_id ?? null) : null,
                  input_digest: prev ? (prev.input_digest ?? null) : null,
                  stale: true,
                };
              }
            }
            continue;
          }
          if (mode === "auto_initial" || (mode === "manual" && node.allow_override)) {
            if (
              outputs.every(
                (out) =>
                  provenance[`${tableId}[${rid}].${stripRowPrefix(out)}`]?.source ===
                  "user_override",
              )
            ) {
              for (const out of outputs) {
                const provKey = `${tableId}[${rid}].${stripRowPrefix(out)}`;
                provenance[provKey] = RecordEngine.normalizeOverrideProvenance(
                  provenance[provKey]!,
                  String(node.id),
                  inputDigest,
                );
              }
              continue;
            }
          }
          const [res, execId] = await this.runNodeRuntime(node, ctx, inputsMap, mergedRow);
          this.applyOutputsForRow(updated, node, tableId, row, rid, res, execId, inputDigest);
        }
      }
    }
    return updated;
  }

  sealRecord(record: Record<string, unknown>): Record<string, unknown> {
    const sealed = structuredClone(record);
    const artifacts = ((sealed.artifacts as Array<Record<string, unknown>> | undefined) ?? []).sort(
      (a, b) => {
        const ka = String(a.artifact_id);
        const kb = String(b.artifact_id);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      },
    );
    sealed.artifacts = artifacts;
    const contentDigest = computeRecordContentDigest(sealed);
    const revisionDigest = computeRecordRevisionDigest(sealed, contentDigest);
    sealed.integrity = {
      canonicalization: "rfc8785-jcs",
      content_digest: contentDigest,
      revision_digest: revisionDigest,
    };
    return sealed;
  }

  /**
   * Cryptographically seal a single temporal stage of a multi-stage protocol record,
   * projecting scheduled_due_at / window bounds for all downstream stages anchored to `stageId`.
   * Transitions lifecycle_state to `committed` once all stages are sealed, or `in_progress` otherwise.
   */
  sealStage(
    record: Record<string, unknown>,
    stageId: string,
    options?: { actor?: string; sealedAt?: string; captureMode?: CaptureMode },
  ): Record<string, unknown> {
    const irStages = (this.ir.stages as Array<{
      id: string;
      ordinal: number;
      schedule?: {
        anchor: "protocol_start" | "stage_sealed";
        anchor_stage_id?: string;
        offset_seconds: number;
        window_before_seconds?: number;
        window_after_seconds?: number;
      };
    }> | undefined) ?? [];

    if (!irStages.some(stage => stage.id === stageId)) {
      throw new Error("Unknown protocol stage " + stageId);
    }
    const updated = structuredClone(record);
    updated.envelope_version = 2;
    if (options?.captureMode) {
      updated.capture_mode = options.captureMode;
    } else if (!updated.capture_mode) {
      updated.capture_mode = "guided";
    }

    const sealedAt = options?.sealedAt ?? new Date().toISOString();
    const sealedMs = Date.parse(sealedAt);
    const actor =
      options?.actor ??
      String((updated.audit as Record<string, unknown> | undefined)?.created_by ?? "researcher");

    const stageStates: Record<string, StageSealState> = {
      ...((updated.stage_states as Record<string, StageSealState> | undefined) ?? {}),
    };
    for (const st of irStages) {
      if (!stageStates[st.id]) {
        stageStates[st.id] = { status: "pending" };
      }
    }

    const stageDigest = computeStageDigest(updated, stageId, this.ir);
    stageStates[stageId] = {
      ...(stageStates[stageId] ?? { status: "sealed" }),
      status: "sealed",
      stage_digest: stageDigest,
      sealed_at: sealedAt,
      sealed_by: actor,
    };

    if (Number.isFinite(sealedMs)) {
      for (const st of irStages) {
        if (st.id === stageId || stageStates[st.id]?.status === "sealed") continue;
        const sched = st.schedule;
        if (sched && sched.anchor === "stage_sealed" && sched.anchor_stage_id === stageId) {
          const dueMs = sealedMs + sched.offset_seconds * 1000;
          const dueIso = new Date(dueMs).toISOString();
          const winBeforeMs = (sched.window_before_seconds ?? 0) * 1000;
          const winAfterMs = (sched.window_after_seconds ?? 0) * 1000;
          stageStates[st.id] = {
            ...(stageStates[st.id] ?? { status: "pending" }),
            status: "active",
            scheduled_due_at: dueIso,
            window_start_at: winBeforeMs > 0 ? new Date(dueMs - winBeforeMs).toISOString() : dueIso,
            window_end_at: winAfterMs > 0 ? new Date(dueMs + winAfterMs).toISOString() : dueIso,
          };
        }
      }
    }

    updated.stage_states = stageStates;
    const allSealed =
      irStages.length === 0 || irStages.every((st) => stageStates[st.id]?.status === "sealed");
    updated.lifecycle_state = allSealed ? "committed" : "in_progress";
    return this.sealRecord(updated);
  }

  validateRecord(
    record: Record<string, unknown>,
    options?: { strictPlugins?: boolean },
  ): ValidationIssue[] {
    const strictPlugins = options?.strictPlugins ?? true;
    const issues = validateRecordEnvelope(record, this.ir);
    if (issues.length > 0) return issues;

    const data = record.data as Record<string, unknown>;
    const derived = record.derived as Record<string, unknown>;

    for (const [varId, spec] of this.varsById.entries()) {
      if (spec.kind === "table") {
        const rows = data[varId];
        if (Array.isArray(rows)) {
          if (record.lifecycle_state === "committed") {
            const minR = spec.min_rows as number | undefined;
            const maxR = spec.max_rows as number | undefined;
            if (minR !== undefined && rows.length < minR) {
              issues.push({
                code: "table_too_few_rows",
                path: `data.${varId}`,
                message: `Table '${varId}' has ${rows.length} rows, min_rows=${minR}.`,
              });
            }
            if (maxR !== undefined && rows.length > maxR) {
              issues.push({
                code: "table_too_many_rows",
                path: `data.${varId}`,
                message: `Table '${varId}' has ${rows.length} rows, max_rows=${maxR}.`,
              });
            }
          }
          const colSpecs = this.tableCols.get(varId)!;
          for (const rawRow of rows) {
            if (!rawRow || typeof rawRow !== "object") continue;
            const row = rawRow as Record<string, unknown>;
            if (typeof row._row_id !== "string") continue;
            const rid = row._row_id;
            for (const [colId, colVal] of Object.entries(row)) {
              if (colId === "_row_id") continue;
              const colSpec = colSpecs.get(colId);
              if (!colSpec) {
                issues.push({
                  code: "unknown_table_column",
                  path: `data.${varId}[${rid}].${colId}`,
                  message: `Unknown column '${colId}' in table '${varId}'.`,
                });
                continue;
              }
              for (const err of validateFieldValue(
                colVal,
                colSpec,
                `data.${varId}[${rid}].${colId}`,
                { registry: this.typeRegistry, strictPlugins },
              )) {
                issues.push({
                  code: "field_value_invalid",
                  path: `data.${varId}[${rid}].${colId}`,
                  message: err,
                });
              }
            }
          }
        }
        const derivedTable = derived[varId];
        if (derivedTable && typeof derivedTable === "object" && !Array.isArray(derivedTable)) {
          const colSpecs = this.tableCols.get(varId)!;
          for (const [rid, drow] of Object.entries(derivedTable as Record<string, unknown>)) {
            if (drow && typeof drow === "object" && !Array.isArray(drow)) {
              for (const [colId, colVal] of Object.entries(drow as Record<string, unknown>)) {
                const colSpec = colSpecs.get(colId);
                if (colSpec) {
                  for (const err of validateFieldValue(
                    colVal,
                    colSpec,
                    `derived.${varId}[${rid}].${colId}`,
                    { registry: this.typeRegistry, strictPlugins },
                  )) {
                    issues.push({
                      code: "derived_value_invalid",
                      path: `derived.${varId}[${rid}].${colId}`,
                      message: err,
                    });
                  }
                }
              }
            }
          }
        }
      } else {
        if (varId in data) {
          for (const err of validateFieldValue(data[varId], spec, `data.${varId}`, {
            registry: this.typeRegistry,
            strictPlugins,
          })) {
            issues.push({ code: "field_value_invalid", path: `data.${varId}`, message: err });
          }
        }
        if (varId in derived) {
          for (const err of validateFieldValue(derived[varId], spec, `derived.${varId}`, {
            registry: this.typeRegistry,
            strictPlugins,
          })) {
            issues.push({ code: "derived_value_invalid", path: `derived.${varId}`, message: err });
          }
        }
      }
    }

    const extData = record.extension_data;
    if (extData && typeof extData === "object" && !Array.isArray(extData)) {
      for (const [blockId, payload] of Object.entries(extData as Record<string, unknown>)) {
        const blockSpec = this.extBlocksById.get(blockId);
        if (!blockSpec) {
          issues.push({
            code: "unknown_extension_block",
            path: `extension_data.${blockId}`,
            message: `Extension block '${blockId}' is not declared in protocol fields.extension_blocks.`,
          });
          continue;
        }
        const blockUri = String(blockSpec.block_uri);
        const validator = this.blockValidators[blockUri];
        if (validator) {
          for (const err of validator(
            payload,
            { ...((blockSpec.payload as Record<string, unknown> | undefined) ?? {}) },
            `extension_data.${blockId}`,
          )) {
            issues.push({
              code: "extension_block_invalid",
              path: `extension_data.${blockId}`,
              message: err,
            });
          }
        } else if (strictPlugins) {
          issues.push({
            code: "missing_block_validator",
            path: `extension_data.${blockId}`,
            message: `Required extension block validator for '${blockUri}' is missing or disabled (fail-closed).`,
          });
        }
      }
    }

    if (record.lifecycle_state === "committed") {
      const ctx = this.buildEvalContext(record);
      const provenance = (record.provenance as Record<string, Record<string, unknown>>) ?? {};
      for (const node of this.registry.orderedNodes()) {
        if (node.trigger_mode !== "auto_readonly") continue;
        const rt = node.runtime as Record<string, unknown>;
        if (rt.kind === "remote-job") continue;
        if (node.scope === "record") {
          const [inputsMap, missingAny] = this.resolveInputs(node.inputs as string[], ctx);
          if (missingAny) continue;
          const expectedDigest = sha256Jcs(inputsMap);
          for (const outPath of node.outputs as string[]) {
            if (!(outPath in derived)) {
              issues.push({
                code: "missing_derived_output",
                path: `derived.${outPath}`,
                message: `Committed record missing auto_readonly derived output '${outPath}' from assigner '${String(node.id)}'.`,
              });
              continue;
            }
            const prov = provenance[outPath];
            if (!prov) {
              issues.push({
                code: "missing_derived_provenance",
                path: `provenance.${outPath}`,
                message: `Committed record missing provenance for derived output '${outPath}'.`,
              });
            } else if (prov.input_digest !== expectedDigest) {
              issues.push({
                code: "derived_input_digest_mismatch",
                path: `provenance.${outPath}`,
                message: `Provenance input_digest '${String(prov.input_digest)}' does not match current inputs '${expectedDigest}'.`,
              });
            }
            if (rt.kind === "expr-v1") {
              try {
                const expectedVal = evaluateExpr(
                  (rt.outputs_ast as Record<string, ExprNode>)[outPath]!,
                  ctx,
                );
                if (!jsonEqual(derived[outPath], expectedVal)) {
                  issues.push({
                    code: "derived_expr_mismatch",
                    path: `derived.${outPath}`,
                    message: `Committed derived.${outPath} (${JSON.stringify(derived[outPath])}) contradicts expr-v1 formula output (${JSON.stringify(expectedVal)}).`,
                  });
                }
              } catch (exc) {
                if (exc instanceof ExprEvaluationError) {
                  issues.push({
                    code: "derived_expr_eval_error",
                    path: `derived.${outPath}`,
                    message: `Failed to verify deterministic expr-v1 output '${outPath}': ${exc.message}`,
                  });
                } else {
                  throw exc;
                }
              }
            }
          }
        } else {
          const tableId = String(node.table_id);
          const rows = data[tableId];
          if (!Array.isArray(rows)) continue;
          const derivedTable = derived[tableId] as
            | Record<string, Record<string, unknown>>
            | undefined;
          for (const rawRow of rows) {
            if (!rawRow || typeof rawRow !== "object") continue;
            const row = rawRow as Record<string, unknown>;
            if (typeof row._row_id !== "string") continue;
            const rid = row._row_id;
            const mergedRow: Record<string, unknown> = { ...row };
            const drow = derivedTable?.[rid];
            if (drow && typeof drow === "object") Object.assign(mergedRow, drow);
            const [inputsMap, missingAny] = this.resolveInputs(
              node.inputs as string[],
              ctx,
              mergedRow,
            );
            if (missingAny) continue;
            const expectedDigest = sha256Jcs(inputsMap);
            for (const outPath of node.outputs as string[]) {
              const colId = stripRowPrefix(outPath);
              const provKey = `${tableId}[${rid}].${colId}`;
              if (!drow || !(colId in drow)) {
                issues.push({
                  code: "missing_derived_output",
                  path: `derived.${provKey}`,
                  message: `Committed row missing auto_readonly derived column '${colId}' from assigner '${String(node.id)}'.`,
                });
                continue;
              }
              const prov = provenance[provKey];
              if (!prov) {
                issues.push({
                  code: "missing_derived_provenance",
                  path: `provenance.${provKey}`,
                  message: `Committed row missing provenance for derived column '${provKey}'.`,
                });
              } else if (prov.input_digest !== expectedDigest) {
                issues.push({
                  code: "derived_input_digest_mismatch",
                  path: `provenance.${provKey}`,
                  message: `Provenance input_digest '${String(prov.input_digest)}' does not match current row inputs '${expectedDigest}'.`,
                });
              }
              if (rt.kind === "expr-v1") {
                try {
                  const expectedVal = evaluateExpr(
                    (rt.outputs_ast as Record<string, ExprNode>)[outPath]!,
                    ctx,
                    mergedRow,
                  );
                  if (!jsonEqual(drow[colId], expectedVal)) {
                    issues.push({
                      code: "derived_expr_mismatch",
                      path: `derived.${provKey}`,
                      message: `Committed derived.${provKey} (${JSON.stringify(drow[colId])}) contradicts expr-v1 formula output (${JSON.stringify(expectedVal)}).`,
                    });
                  }
                } catch (exc) {
                  if (exc instanceof ExprEvaluationError) {
                    issues.push({
                      code: "derived_expr_eval_error",
                      path: `derived.${provKey}`,
                      message: `Failed to verify row expr-v1 output '${provKey}': ${exc.message}`,
                    });
                  } else {
                    throw exc;
                  }
                }
              }
            }
          }
        }
      }
    }

    return issues;
  }
}
