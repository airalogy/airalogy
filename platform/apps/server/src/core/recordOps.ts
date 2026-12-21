/**
 * Record envelope, assigner evaluation, revision chain, and snapshot operations for `airalogy.core`.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ExtensionHost } from "@airalogy/extension-host";
import {
  newUlidId,
  OperationError,
  utcNowIso,
  type CleanupHandler,
  type CommitHandler,
  type OperationContext,
  type OperationHandler,
  type PrepareHandler,
  type PrepareResult,
} from "@airalogy/plugin-sdk";
import {
  diffRecordEnvelopes,
  RecordEngine,
  verifyRevisionChain,
  WorkerExecutionError,
} from "@airalogy/protocol-kernel";
import { PythonWorkerBridge, type ArtifactStagingBridge } from "@airalogy/sandbox";
import {
  computeRecordContentDigest,
  computeRecordRevisionDigest,
  sha256Jcs,
  type CaptureMode,
  type PrepareVerificationReport,
  type ResolvedRefSummary,
  type VerificationSignal,
} from "@airalogy/spec";
import { parseBatchRows } from "./batchRows.js";
import { visibleAt } from "@airalogy/plugin-sdk";
import { revisionClock } from "./revisionIndex.js";
import { hiddenProtocols } from "./world.js";
import type { Database } from "../db.js";
import { verifyProtocolContext, type ProtocolLookupFn, type ProtocolVersionRow } from "./protocolOps.js";
import { fileReferences, hydrateFileRefs } from "./references.js";

interface ProducedArtifact {
  artifact_id: string;
  filename: string;
  media_type: string;
  data: Uint8Array;
  sha256: string;
  size_bytes: number;
}

class InMemoryArtifactStagingBridge implements ArtifactStagingBridge {
  private readonly inputBlobs: Map<string, Uint8Array>;
  public readonly produced: ProducedArtifact[] = [];

  constructor(inputBlobs: Map<string, Uint8Array>) {
    this.inputBlobs = new Map(inputBlobs);
  }

  async readBytes(artifactId: string): Promise<Uint8Array> {
    const bytes = this.inputBlobs.get(artifactId);
    if (!bytes) {
      throw new WorkerExecutionError(
        `Artifact '${artifactId}' was not pre-staged from declared inputs.`,
      );
    }
    return bytes;
  }

  async stageOutputBytes(params: {
    filename: string;
    data: Uint8Array;
    mediaType: string;
    sha256: string;
  }): Promise<Record<string, unknown>> {
    const artifactId = newUlidId("art");
    const safeName = basename(params.filename || "artifact.bin") || "artifact.bin";
    this.produced.push({
      artifact_id: artifactId,
      filename: safeName,
      media_type: params.mediaType,
      data: params.data,
      sha256: params.sha256,
      size_bytes: params.data.byteLength,
    });
    return {
      type_uri: "airalogy.core/file-ref",
      artifact_id: artifactId,
      media_type: params.mediaType,
      sha256: params.sha256,
    };
  }
}

/** Extract deterministic empirical verification signals from sealed record envelopes for ACVG (ADR-009). */
function extractRecordVerificationReport(
  envelopes: ReadonlyArray<Record<string, unknown>>,
  ir: Record<string, unknown>,
): PrepareVerificationReport {
  const qcWarnings: VerificationSignal[] = [];
  const provenanceOverrides: string[] = [];

  const rawFields = ir.fields;
  const fieldSpecs: Array<Record<string, unknown>> = [];
  if (Array.isArray(rawFields)) {
    for (const f of rawFields) {
      if (f && typeof f === "object") fieldSpecs.push(f as Record<string, unknown>);
    }
  } else if (rawFields && typeof rawFields === "object") {
    const vars = (rawFields as Record<string, unknown>).vars;
    if (Array.isArray(vars)) {
      for (const f of vars) {
        if (f && typeof f === "object") fieldSpecs.push(f as Record<string, unknown>);
      }
    }
  }
  const qcFieldIds = new Set<string>();
  for (const f of fieldSpecs) {
    const fieldId = String(f.id ?? f.name ?? "");
    const params = (f.params as Record<string, unknown> | undefined) ?? {};
    if (
      fieldId &&
      (params.role === "qc" || params.verdict === true || /^qc_?pass(?:ed)?$/i.test(fieldId))
    ) {
      qcFieldIds.add(fieldId);
    }
  }

  for (let idx = 0; idx < envelopes.length; idx += 1) {
    const env = envelopes[idx]!;
    const recLabel = String(env.record_id ?? `row_${idx + 1}`);
    const data = (env.data as Record<string, unknown> | undefined) ?? {};
    const derived = (env.derived as Record<string, unknown> | undefined) ?? {};
    const checks = (env.checks as Record<string, unknown> | undefined) ?? {};
    const prov = (env.provenance as Record<string, unknown> | undefined) ?? {};

    // 1. Failed checks
    for (const [checkId, checkVal] of Object.entries(checks)) {
      if (checkVal === false) {
        qcWarnings.push({
          code: "check_failed",
          severity: "escalation",
          field: checkId,
          message: `Check '${checkId}' failed on record '${recLabel}'.`,
        });
      } else if (checkVal && typeof checkVal === "object" && !Array.isArray(checkVal)) {
        const obj = checkVal as Record<string, unknown>;
        if (obj.passed === false || obj.checked === false || obj.verdict === false) {
          qcWarnings.push({
            code: "check_failed",
            severity: "escalation",
            field: checkId,
            message: `Check '${checkId}' did not pass on record '${recLabel}'.`,
          });
        }
      }
    }

    // 2. QC boolean verdict fields (`qc_pass`, `qc_passed`, or fields with params.role='qc')
    for (const fieldId of qcFieldIds) {
      const val = fieldId in derived ? derived[fieldId] : data[fieldId];
      if (val === false) {
        qcWarnings.push({
          code: "qc_verdict_failed",
          severity: "escalation",
          field: fieldId,
          message: `QC field '${fieldId}' evaluated to false on record '${recLabel}'.`,
        });
      }
    }

    // 3. Manual overrides of deterministic Assigner suggestions (`provenance`)
    for (const [fieldId, pVal] of Object.entries(prov)) {
      if (pVal && typeof pVal === "object" && !Array.isArray(pVal)) {
        const rec = pVal as Record<string, unknown>;
        if (
          rec.source === "user_override" ||
          rec.source === "manual_override" ||
          rec.overridden === true
        ) {
          provenanceOverrides.push(`${recLabel}.${fieldId}`);
        }
      }
    }
  }

  const protoMeta = (ir.protocol as Record<string, unknown> | undefined) ?? {};
  const rawTags = [
    ...(Array.isArray(protoMeta.tags) ? (protoMeta.tags as unknown[]).map(String) : []),
    ...(Array.isArray(protoMeta.compliance_tags)
      ? (protoMeta.compliance_tags as unknown[]).map(String)
      : []),
  ];

  return {
    schema_valid: true,
    ...(qcWarnings.length > 0 ? { qc_warnings: qcWarnings } : {}),
    ...(provenanceOverrides.length > 0 ? { provenance_overrides: provenanceOverrides } : {}),
    ...(rawTags.length > 0 ? { protocol_tags: [...new Set(rawTags)] } : {}),
  };
}

export function buildRecordAndSnapshotOperations(params: {
  db: Database;
  stagingRoot: string;
  host: ExtensionHost;
  getLatestProtocolRow: ProtocolLookupFn;
}): {
  handlers: Record<string, OperationHandler>;
  prepareHandlers: Record<string, PrepareHandler>;
  commitHandlers: Record<string, CommitHandler>;
  cleanupHandlers: Record<string, CleanupHandler>;
} {
  const { db, stagingRoot, host, getLatestProtocolRow } = params;

  const cleanupOperationStaging = (operationId: string): void => {
    const opDir = join(stagingRoot, operationId);
    if (existsSync(opDir)) {
      rmSync(opDir, { recursive: true, force: true });
    }
  };

  const stageBridgeOutputs = (
    operationId: string,
    bridge: InMemoryArtifactStagingBridge,
    artifactEntries: Map<string, Record<string, unknown>>,
  ): Array<Record<string, unknown>> => {
    const staged: Array<Record<string, unknown>> = [];
    const opDir = join(stagingRoot, operationId);
    mkdirSync(opDir, { recursive: true });
    for (const item of bridge.produced) {
      writeFileSync(join(opDir, item.artifact_id), item.data);
      const metaEntry: Record<string, unknown> = {
        artifact_id: item.artifact_id,
        sha256: item.sha256,
        media_type: item.media_type,
        size_bytes: item.size_bytes,
        filename: item.filename,
      };
      artifactEntries.set(item.artifact_id, metaEntry);
      staged.push(metaEntry);
    }
    return staged;
  };

  const promoteStagedOutputs = async (
    ctx: OperationContext,
    projectId: string,
    stagedItems: Array<Record<string, unknown>>,
  ): Promise<void> => {
    if (stagedItems.length === 0) return;
    const opDir = join(stagingRoot, ctx.operationId);
    for (const item of stagedItems) {
      const aid = String(item.artifact_id);
      const blobFile = join(opDir, aid);
      if (!existsSync(blobFile)) {
        throw new OperationError(
          "preview_digest_mismatch",
          `Staged artifact '${aid}' is missing from operation staging; please preview again.`,
          { statusCode: 409 },
        );
      }
      const rawBytes = new Uint8Array(readFileSync(blobFile));
      const actualSha = `sha256:${createHash("sha256").update(rawBytes).digest("hex")}`;
      if (actualSha !== item.sha256) {
        throw new OperationError(
          "preview_digest_mismatch",
          `Staged artifact '${aid}' failed SHA-256 verification.`,
          { statusCode: 409 },
        );
      }
      const existing = await ctx.host.artifacts.getMeta(aid);
      if (!existing) {
        await ctx.host.artifacts.putBytes(rawBytes, {
          filename: String(item.filename),
          mediaType: String(item.media_type),
          orgId: ctx.orgId,
          projectId,
          uploadedBy: ctx.actorId,
          artifactId: aid,
        });
      }
    }
    // Keep approved bytes available if the journal, audit or quota write fails.
    db.afterCommit(() => cleanupOperationStaging(ctx.operationId));
  };

  const persistStagedOutputs = async (
    ctx: OperationContext,
    projectId: string,
    bridge: InMemoryArtifactStagingBridge,
    artifactEntries: Map<string, Record<string, unknown>>,
  ): Promise<void> => {
    for (const item of bridge.produced) {
      const meta = await ctx.host.artifacts.putBytes(item.data, {
        filename: item.filename,
        mediaType: item.media_type,
        orgId: ctx.orgId,
        projectId,
        uploadedBy: ctx.actorId,
        artifactId: item.artifact_id,
      });
      artifactEntries.set(String(meta.artifact_id), {
        artifact_id: meta.artifact_id,
        sha256: meta.sha256,
        media_type: meta.media_type,
        size_bytes: meta.size_bytes,
        filename: meta.filename,
      });
    }
  };

  const sortArtifacts = (map: Map<string, Record<string, unknown>>): Array<Record<string, unknown>> =>
    [...map.values()].sort((a, b) => String(a.artifact_id).localeCompare(String(b.artifact_id)));

  const batchContext = async (ctx: OperationContext, args: Record<string, unknown>) => {
    const projectId = String(args.project_id);
    const protoRow = await getLatestProtocolRow(
      projectId,
      String(args.protocol_id),
      typeof args.protocol_version === "string" ? args.protocol_version : null,
    );
    if (!protoRow || protoRow.org_id !== ctx.orgId) {
      throw new OperationError("protocol_not_found", "Target protocol version not found.", {
        statusCode: 404,
      });
    }
    verifyProtocolContext(protoRow, args.expected_ir_digest);

    const ir = JSON.parse(protoRow.ir_json) as Record<string, unknown>;
    const fmt = String(args.format);
    const payloadText = String(args.payload);
    const lifecycleState = String(args.lifecycle_state ?? "committed");
    const includeManual = Boolean(args.include_manual ?? false);
    const activeTypes = host.activeTypeRegistry();

    const nowIso = utcNowIso();
    const performedTime = (entry: Record<string, unknown>) => {
      const rawPerformedAt = entry.performed_at ?? args.performed_at;
      const performedAt =
        typeof rawPerformedAt === "string" && rawPerformedAt.trim()
          ? /^\d{4}-\d{2}-\d{2}$/.test(rawPerformedAt.trim())
            ? `${rawPerformedAt.trim()}T09:00:00Z`
            : rawPerformedAt.trim()
          : null;
      return performedAt;
    };

    const evaluate = async (entry: Record<string, unknown>, rowIndex: number, performedAt: string | null) => {
      const dataObj = { ...((entry.data as Record<string, unknown>) ?? {}) };
      const derivedObj = { ...((entry.derived as Record<string, unknown>) ?? {}) };
      const artifactEntries = new Map<string, Record<string, unknown>>();
      for (const a of (entry.artifacts as Array<Record<string, unknown>> | undefined) ?? []) {
        if (a && typeof a.artifact_id === "string") artifactEntries.set(a.artifact_id, a);
      }

      const inputBlobs = await hydrateFileRefs(ctx, ir, [dataObj, derivedObj], artifactEntries, {
        rowLabel: `Row ${rowIndex}`,
        preloadBlobs: true,
      });

      const bridge = new InMemoryArtifactStagingBridge(inputBlobs);
      const workerExecutor = new PythonWorkerBridge({
        protocolDir: protoRow.source_bundle_dir,
        artifactBridge: bridge,
      });
      const engine = new RecordEngine(ir, {
        workerExecutor,
        tsSandboxExecutor: ctx.host.tsSandbox ?? null,
        typeRegistry: activeTypes,
        blockValidators: host.activeBlockValidators(),
      });

      const captureMode =
        (entry.capture_mode as CaptureMode | undefined) ??
        (args.capture_mode as CaptureMode | undefined) ??
        (fmt === "csv" ? "batch_import" : undefined);
      const sealStageId =
        typeof entry.seal_stage_id === "string" && entry.seal_stage_id.trim()
          ? entry.seal_stage_id.trim()
          : typeof args.seal_stage_id === "string" && args.seal_stage_id.trim()
            ? args.seal_stage_id.trim()
            : null;
      const isV2Record =
        ir.ir_version === "2.0" ||
        captureMode !== undefined ||
        sealStageId !== null ||
        performedAt !== null ||
        entry.stage_states !== undefined ||
        entry.telemetry !== undefined;

      const envelope: Record<string, unknown> = {
        envelope_version: isV2Record ? 2 : 1,
        record_id: String(entry.record_id || newUlidId("rec")),
        revision: 1,
        lifecycle_state: String(entry.lifecycle_state || lifecycleState),
        ...(captureMode ? { capture_mode: captureMode } : {}),
        ...(performedAt ? { performed_at: performedAt } : {}),
        ...(entry.stage_states && typeof entry.stage_states === "object"
          ? { stage_states: entry.stage_states }
          : {}),
        ...(Array.isArray(entry.telemetry) ? { telemetry: entry.telemetry } : {}),
        protocol_ref: {
          id: protoRow.protocol_id,
          version: protoRow.version,
          ir_digest: protoRow.ir_digest,
        },
        data: dataObj,
        steps: { ...((entry.steps as Record<string, unknown>) ?? {}) },
        checks: { ...((entry.checks as Record<string, unknown>) ?? {}) },
        derived: derivedObj,
        extension_data: { ...((entry.extension_data as Record<string, unknown>) ?? {}) },
        provenance: { ...((entry.provenance as Record<string, unknown>) ?? {}) },
        artifacts: sortArtifacts(artifactEntries),
        audit: {
          parent_revision_digest: null,
          created_at: nowIso,
          created_by: ctx.actorId,
          source_channel: ctx.sourceChannel,
          operation_id: ctx.operationId,
          comment: entry.comment ?? null,
        },
        integrity: {
          canonicalization: "rfc8785-jcs",
          content_digest: `sha256:${"0".repeat(64)}`,
          revision_digest: `sha256:${"0".repeat(64)}`,
        },
      };

      let evaluated: Record<string, unknown>;
      try {
        evaluated = await engine.evaluateAssigners(envelope, { includeManual });
      } catch (err) {
        throw new OperationError(
          "worker_execution_failed",
          err instanceof Error ? err.message : String(err),
          { statusCode: 422 },
        );
      }

      if (bridge.produced.length > 0) {
        for (const { data, ...meta } of bridge.produced) artifactEntries.set(meta.artifact_id, meta);
        evaluated.artifacts = sortArtifacts(artifactEntries);
      }

      let sealed: Record<string, unknown>;
      try {
        sealed = sealStageId
          ? engine.sealStage(evaluated, sealStageId, {
              actor: ctx.actorId,
              sealedAt: nowIso,
              captureMode: captureMode ?? "guided",
            })
          : engine.sealRecord(evaluated);
      } catch (error) {
        throw new OperationError("record_validation_failed", error instanceof Error ? error.message : String(error), { statusCode: 422 });
      }
      const issues = engine.validateRecord(sealed);
      return { sealed, issues, bridge, artifactEntries };
    };
    return {
      protoRow, ir, fmt, evaluate, performedTime,
      parse: () => parseBatchRows(fmt, payloadText, ir, protoRow, activeTypes),
    };
  };

  const prepareBatchEnvelopes = async (
    ctx: OperationContext,
    args: Record<string, unknown>,
  ): Promise<{
    protoRow: ProtocolVersionRow;
    ir: Record<string, unknown>;
    envelopes: Array<Record<string, unknown>>;
    stagedArtifacts: Array<Record<string, unknown>>;
  }> => {
    const { protoRow, ir, parse, evaluate, performedTime } = await batchContext(ctx, args);
    const entries = parse().map(item => {
      if ("error" in item) throw item.error;
      return item;
    });
    const sealedEnvelopes: Array<Record<string, unknown>> = [];
    const stagedArtifacts: Array<Record<string, unknown>> = [];
    try {
      for (const { entry, rowIndex } of entries) {
        const { sealed, issues, bridge, artifactEntries } = await evaluate(entry, rowIndex, performedTime(entry));
        if (issues.length > 0) {
          throw new OperationError(
            "record_validation_failed",
            `Record #${rowIndex} failed validation: ${issues[0]!.path}: ${issues[0]!.message}`,
            {
              statusCode: 422,
              details: {
                issues: issues.map((i) => ({ code: i.code, path: i.path, message: i.message })),
              },
            },
          );
        }
        if (bridge.produced.length) stagedArtifacts.push(...stageBridgeOutputs(ctx.operationId, bridge, artifactEntries));
        sealedEnvelopes.push(sealed);
      }
    } catch (error) {
      cleanupOperationStaging(ctx.operationId);
      throw error;
    }
    return { protoRow, ir, envelopes: sealedEnvelopes, stagedArtifacts };
  };

  const listRecordsHandler: OperationHandler = async (ctx, args) => {
    const clauses = [
      "org_id = :org_id",
      "project_id = :pid",
      "protocol_id = :proto_id",
    ];
    const qParams: Record<string, unknown> = {
      org_id: ctx.orgId,
      pid: String(args.project_id),
      proto_id: String(args.protocol_id),
    };
    if (args.protocol_version) {
      clauses.push("protocol_version = :ver");
      qParams.ver = String(args.protocol_version);
    }
    if (ctx.asOf && (await hiddenProtocols(db, ctx)).has(String(args.protocol_id)))
      throw new OperationError("insufficient_scope", "Protocol unavailable.", { statusCode: 403 });
    if (ctx.asOf) {
      clauses.push(revisionClock(db, ctx.asOf.clock) + "<=:until");
      qParams.until = ctx.asOf.until;
    }
    const rows = await db.queryAll<{ record_id: string; envelope_json: string; created_at: string }>(
      `SELECT record_id, envelope_json,created_at FROM core_record_revisions r
       WHERE ${clauses.join(" AND ")} ORDER BY revision ASC`,
      qParams,
    );

    const revsByRecord = new Map<string, Array<Record<string, unknown>>>();
    for (const r of rows) {
      const env = JSON.parse(r.envelope_json) as Record<string, unknown>;
      if (!visibleAt(ctx.asOf, env.performed_at, r.created_at)) continue;
      const list = revsByRecord.get(r.record_id) ?? [];
      list.push(env);
      revsByRecord.set(r.record_id, list);
    }

    const lifecycleFilter = typeof args.lifecycle_state === "string" ? args.lifecycle_state : null;
    const items: Array<Record<string, unknown>> = [];
    const verification: Record<string, Record<string, unknown>> = {};

    const selfSubmittedOnly = ctx.resourceConstraints?.isolation_mode === "self_submitted_only";
    const allowedActorIds = new Set(
      [ctx.actorId, ctx.principalId].filter((x): x is string => typeof x === "string" && x.length > 0),
    );

    for (const rid of [...revsByRecord.keys()].sort()) {
      const revList = revsByRecord.get(rid)!;
      const latestEnv = revList[revList.length - 1]!;
      if (lifecycleFilter && latestEnv.lifecycle_state !== lifecycleFilter) continue;
      if (selfSubmittedOnly) {
        const firstAudit = (revList[0]?.audit as Record<string, unknown> | undefined) ?? {};
        const creator = String(firstAudit.created_by ?? "");
        if (!allowedActorIds.has(creator)) continue;
      }

      const { valid: chainOk, errors: chainErrs } = verifyRevisionChain(revList);
      let cOk = false;
      let rOk = false;
      try {
        const integrity = latestEnv.integrity as Record<string, unknown>;
        cOk = computeRecordContentDigest(latestEnv) === integrity.content_digest;
        rOk = computeRecordRevisionDigest(latestEnv) === integrity.revision_digest;
      } catch {
        cOk = false;
        rOk = false;
      }

      items.push(latestEnv);
      verification[rid] = {
        integrity_verified: Boolean(cOk && rOk && chainOk),
        content_digest_verified: cOk,
        revision_digest_verified: rOk,
        chain_verified: chainOk,
        chain_errors: chainErrs,
        revision_count: revList.length,
      };
    }

    /**
     * Read-Path Batch Reference Hydration (`resolved_refs`):
     * Resolves all `entity-ref` and `record-ref` foreign keys appearing across `items`
     * into human-readable titles/metadata in O(unique_entity_types + 1) queries.
     */
    const resolveRefsForItems = async (
      projectId: string,
      records: Array<Record<string, unknown>>,
    ): Promise<Record<string, ResolvedRefSummary>> => {
      const entityIdsByType = new Map<string, Set<string>>();
      const recordIds = new Set<string>();

      const collectVal = (val: unknown) => {
        if (!val || typeof val !== "object") return;
        if (Array.isArray(val)) {
          for (const entry of val) collectVal(entry);
          return;
        }
        const obj = val as Record<string, unknown>;
        if (
          obj.type_uri === "airalogy.core/entity-ref" &&
          typeof obj.entity_type === "string" &&
          typeof obj.entity_id === "string" &&
          obj.entity_id.trim()
        ) {
          const set = entityIdsByType.get(obj.entity_type) ?? new Set<string>();
          set.add(obj.entity_id.trim());
          entityIdsByType.set(obj.entity_type, set);
          return;
        }
        if (
          obj.type_uri === "airalogy.core/record-ref" &&
          typeof obj.record_id === "string" &&
          obj.record_id.trim()
        ) {
          recordIds.add(obj.record_id.trim());
          return;
        }
        for (const sub of Object.values(obj)) {
          if (sub && typeof sub === "object") collectVal(sub);
        }
      };

      for (const rec of records) {
        collectVal(rec.data);
      }

      const resolved: Record<string, ResolvedRefSummary> = {};

      // 1. Hydrate record-refs directly from core_record_revisions + core_protocol_versions
      if (recordIds.size > 0) {
        const refRows = await db.queryAll<{
          record_id: string;
          protocol_id: string;
          protocol_version: string;
          revision: number;
          lifecycle_state: string;
          envelope_json: string;
        }>(
          `SELECT record_id, protocol_id, protocol_version, revision, lifecycle_state, envelope_json
           FROM core_record_revisions
           WHERE org_id = :org_id AND project_id = :pid
           ORDER BY revision ASC`,
          { org_id: ctx.orgId, pid: projectId },
        );
        const latestByRid = new Map<string, (typeof refRows)[number]>();
        for (const row of refRows) {
          if (recordIds.has(row.record_id)) latestByRid.set(row.record_id, row);
        }
        const protoRows = await db.queryAll<{ protocol_id: string; version: string; ir_json: string }>(
          `SELECT protocol_id, version, ir_json FROM core_protocol_versions
           WHERE org_id = :org_id AND project_id = :pid`,
          { org_id: ctx.orgId, pid: projectId },
        );
        const protoTitleMap = new Map<string, string>();
        for (const p of protoRows) {
          try {
            const parsed = JSON.parse(p.ir_json) as { protocol?: { title?: string } };
            protoTitleMap.set(`${p.protocol_id}@${p.version}`, parsed.protocol?.title || p.protocol_id);
          } catch {
            protoTitleMap.set(`${p.protocol_id}@${p.version}`, p.protocol_id);
          }
        }
        for (const [rid, row] of latestByRid.entries()) {
          const env = JSON.parse(row.envelope_json) as {
            data?: Record<string, unknown>;
            derived?: Record<string, unknown>;
          };
          const firstScalar = Object.values(env.data ?? {}).find(
            (v) => typeof v === "string" && v.trim().length > 0 && v.length <= 80,
          );
          const verdictVal = Object.entries(env.derived ?? {}).find(
            ([k, v]) => typeof v === "boolean" || /pass|verdict|fit|result/i.test(k),
          )?.[1];
          const verdictStr =
            typeof verdictVal === "boolean" ? (verdictVal ? "PASS" : "FAIL") : verdictVal != null ? String(verdictVal) : undefined;
          const pTitle = protoTitleMap.get(`${row.protocol_id}@${row.protocol_version}`) ?? row.protocol_id;
          const summary: ResolvedRefSummary = {
            key: `record:${rid}`,
            kind: "record",
            label: firstScalar ? `${String(firstScalar)} · ${pTitle}` : pTitle,
            code: rid,
            meta: `v${row.revision}${verdictStr ? ` · ${verdictStr}` : ""}`,
            protocol_id: row.protocol_id,
            protocol_title: pTitle,
            status: row.lifecycle_state,
            ...(verdictStr ? { verdict: verdictStr } : {}),
          };
          resolved[`record:${rid}`] = summary;
          resolved[`record:${rid}@v${row.revision}`] = summary;
        }
      }

      // 2. Hydrate entity-refs via active airalogy.core/entity-providers
      if (entityIdsByType.size > 0 && ctx.host.plugins?.query) {
        const providers = (host.activeExtensionsByPoint()["airalogy.core/entity-providers"] ?? []) as Array<{
          data?: {
            entity_type?: string;
            title?: string;
            list_operation?: string;
            items_path?: string;
            id_field?: string;
            label_field?: string;
            meta_field?: string;
            org_scoped?: boolean;
          };
        }>;
        for (const [entityType, neededIds] of entityIdsByType.entries()) {
          const prov = providers.find((p) => p.data?.entity_type === entityType)?.data;
          if (!prov?.list_operation || !prov.id_field) continue;
          try {
            const res = (await ctx.host.plugins.query(
              prov.list_operation,
              prov.org_scoped ? {} : { project_id: projectId },
            )) as Record<string, unknown>;
            const listItems = (res[prov.items_path ?? "items"] as Array<Record<string, unknown>> | undefined) ?? [];
            for (const item of listItems) {
              const idVal = String(item[prov.id_field] ?? "").trim();
              const aliasIds = [
                idVal,
                typeof item.lot === "string" ? item.lot.trim() : "",
                typeof item.code === "string" ? item.code.trim() : "",
                typeof item.sku === "string" ? item.sku.trim() : "",
              ].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);
              const matched = aliasIds.filter((cand) => neededIds.has(cand));
              if (matched.length === 0) continue;
              const labelVal = String(item[prov.label_field ?? prov.id_field] ?? idVal).trim();
              const metaVal = prov.meta_field ? String(item[prov.meta_field] ?? "").trim() : "";
              for (const cand of matched) {
                const key = `entity:${entityType}:${cand}`;
                resolved[key] = {
                  key,
                  kind: "entity",
                  label: labelVal || cand,
                  code: cand,
                  ...(metaVal ? { meta: metaVal } : {}),
                  entity_type: entityType,
                  entity_type_title: prov.title || entityType,
                  ...(typeof item.status === "string" ? { status: item.status } : {}),
                };
              }
            }
          } catch {
            // fail-open for display hydration (storage remains fail-closed)
          }
        }
      }

      return resolved;
    };

    const resolved_refs = ctx.asOf ? {} : await resolveRefsForItems(String(args.project_id), items);
    return { items, verification, resolved_refs };
  };

  const prepareRevisionEnvelope = async (
    ctx: OperationContext,
    args: Record<string, unknown>,
  ): Promise<{
    protoRow: ProtocolVersionRow;
    ir: Record<string, unknown>;
    sealed: Record<string, unknown>;
    diffObj: Record<string, unknown>;
    stagedArtifacts: Array<Record<string, unknown>>;
  }> => {
    const projectId = String(args.project_id);
    const recordId = String(args.record_id);
    const parentRow = await db.queryOne<{
      protocol_id: string;
      protocol_version: string;
      revision: number;
      lifecycle_state: string;
      revision_digest: string;
      envelope_json: string;
    }>(
      `SELECT protocol_id, protocol_version, revision, lifecycle_state, revision_digest, envelope_json
       FROM core_record_revisions
       WHERE org_id = :org_id AND project_id = :pid AND record_id = :rid
       ORDER BY revision DESC LIMIT 1`,
      { org_id: ctx.orgId, pid: projectId, rid: recordId },
    );
    if (!parentRow) {
      throw new OperationError("record_not_found", `Record '${recordId}' not found in project.`, {
        statusCode: 404,
      });
    }

    const parentEnv = JSON.parse(parentRow.envelope_json) as Record<string, unknown>;
    const expectedParent = args.expected_parent_revision_digest;
    if (
      expectedParent !== undefined &&
      expectedParent !== null &&
      expectedParent !== parentRow.revision_digest
    ) {
      throw new OperationError(
        "revision_conflict",
        `Concurrent revision detected: expected parent ${String(expectedParent)}, latest is ${parentRow.revision_digest} (rev ${parentRow.revision}).`,
        {
          statusCode: 409,
          details: {
            latest_revision: Number(parentRow.revision),
            latest_revision_digest: parentRow.revision_digest,
          },
        },
      );
    }

    const protoRow = await getLatestProtocolRow(
      projectId,
      parentRow.protocol_id,
      parentRow.protocol_version,
    );
    if (!protoRow || protoRow.org_id !== ctx.orgId) {
      throw new OperationError(
        "protocol_not_found",
        "Pinned protocol version for record not found.",
        { statusCode: 404 },
      );
    }
    verifyProtocolContext(protoRow, args.expected_ir_digest);

    const ir = JSON.parse(protoRow.ir_json) as Record<string, unknown>;
    const dataObj = { ...(args.data as Record<string, unknown>) };
    const derivedObj = {
      ...((args.derived as Record<string, unknown>) ??
        (parentEnv.derived as Record<string, unknown>) ??
        {}),
    };
    const includeManual = Boolean(args.include_manual ?? false);

    const artifactEntries = new Map<string, Record<string, unknown>>();
    const seedArtifacts =
      (args.artifacts as Array<Record<string, unknown>> | undefined) ??
      (parentEnv.artifacts as Array<Record<string, unknown>> | undefined) ??
      [];
    for (const a of seedArtifacts) {
      if (a && typeof a.artifact_id === "string") artifactEntries.set(a.artifact_id, a);
    }

    const nextRev = Number(parentRow.revision) + 1;
    const inputBlobs = await hydrateFileRefs(ctx, ir, [dataObj, derivedObj], artifactEntries, {
      rowLabel: `Record ${recordId} rev ${nextRev}`,
      preloadBlobs: true,
    });

    const referencedIds = new Set<string>();
    for (const { ref } of fileReferences(ir, [dataObj, derivedObj], host.activeTypeRegistry())) {
      if (typeof ref.artifact_id === "string") referencedIds.add(ref.artifact_id);
    }
    const activeArtifacts = new Map<string, Record<string, unknown>>();
    for (const [aid, meta] of artifactEntries.entries()) {
      if (referencedIds.has(aid)) activeArtifacts.set(aid, meta);
    }

    const bridge = new InMemoryArtifactStagingBridge(inputBlobs);
    const workerExecutor = new PythonWorkerBridge({
      protocolDir: protoRow.source_bundle_dir,
      artifactBridge: bridge,
    });
    const engine = new RecordEngine(ir, {
      workerExecutor,
      tsSandboxExecutor: ctx.host.tsSandbox ?? null,
      typeRegistry: host.activeTypeRegistry(),
      blockValidators: host.activeBlockValidators(),
    });

    const revCaptureMode =
      (args.capture_mode as CaptureMode | undefined) ??
      (parentEnv.capture_mode as CaptureMode | undefined);
    const revSealStageId =
      typeof args.seal_stage_id === "string" && args.seal_stage_id.trim()
        ? args.seal_stage_id.trim()
        : null;
    const rawRevPerformedAt =
      args.performed_at !== undefined ? args.performed_at : parentEnv.performed_at;
    const revPerformedAt =
      typeof rawRevPerformedAt === "string" && rawRevPerformedAt.trim()
        ? /^\d{4}-\d{2}-\d{2}$/.test(rawRevPerformedAt.trim())
          ? `${rawRevPerformedAt.trim()}T09:00:00Z`
          : rawRevPerformedAt.trim()
        : null;
    const isV2Rev =
      parentEnv.envelope_version === 2 ||
      ir.ir_version === "2.0" ||
      revCaptureMode !== undefined ||
      revSealStageId !== null ||
      revPerformedAt !== null ||
      args.telemetry !== undefined;

    const envelope: Record<string, unknown> = {
      envelope_version: isV2Rev ? 2 : 1,
      record_id: recordId,
      revision: nextRev,
      lifecycle_state: String(args.lifecycle_state ?? parentRow.lifecycle_state),
      ...(revCaptureMode ? { capture_mode: revCaptureMode } : {}),
      ...(revPerformedAt ? { performed_at: revPerformedAt } : {}),
      ...(parentEnv.stage_states && typeof parentEnv.stage_states === "object"
        ? { stage_states: structuredClone(parentEnv.stage_states) }
        : {}),
      ...(Array.isArray(args.telemetry)
        ? { telemetry: args.telemetry }
        : Array.isArray(parentEnv.telemetry)
          ? { telemetry: structuredClone(parentEnv.telemetry) }
          : {}),
      protocol_ref: { ...(parentEnv.protocol_ref as Record<string, unknown>) },
      data: dataObj,
      steps: {
        ...((args.steps as Record<string, unknown>) ??
          (parentEnv.steps as Record<string, unknown>) ??
          {}),
      },
      checks: {
        ...((args.checks as Record<string, unknown>) ??
          (parentEnv.checks as Record<string, unknown>) ??
          {}),
      },
      derived: derivedObj,
      extension_data: {
        ...((args.extension_data as Record<string, unknown>) ??
          (parentEnv.extension_data as Record<string, unknown>) ??
          {}),
      },
      provenance: {
        ...((args.provenance as Record<string, unknown>) ??
          (parentEnv.provenance as Record<string, unknown>) ??
          {}),
      },
      artifacts: sortArtifacts(activeArtifacts),
      audit: {
        parent_revision_digest: parentRow.revision_digest,
        created_at: utcNowIso(),
        created_by: ctx.actorId,
        source_channel: ctx.sourceChannel,
        operation_id: ctx.operationId,
        comment: args.comment ?? null,
      },
      integrity: {
        canonicalization: "rfc8785-jcs",
        content_digest: `sha256:${"0".repeat(64)}`,
        revision_digest: `sha256:${"0".repeat(64)}`,
      },
    };

    let evaluated: Record<string, unknown>;
    try {
      evaluated = await engine.evaluateAssigners(envelope, { includeManual });
    } catch (err) {
      cleanupOperationStaging(ctx.operationId);
      throw new OperationError(
        "worker_execution_failed",
        err instanceof Error ? err.message : String(err),
        { statusCode: 422 },
      );
    }

    const stagedArtifacts: Array<Record<string, unknown>> = [];
    if (bridge.produced.length > 0) {
      stagedArtifacts.push(...stageBridgeOutputs(ctx.operationId, bridge, activeArtifacts));
      evaluated.artifacts = sortArtifacts(activeArtifacts);
    }

    const sealed = revSealStageId
      ? engine.sealStage(evaluated, revSealStageId, {
          actor: ctx.actorId,
          sealedAt: utcNowIso(),
          captureMode: revCaptureMode ?? "guided",
        })
      : engine.sealRecord(evaluated);
    const issues = engine.validateRecord(sealed);
    if (issues.length > 0) {
      cleanupOperationStaging(ctx.operationId);
      throw new OperationError(
        "record_validation_failed",
        `Revision ${nextRev} failed validation: ${issues[0]!.path}: ${issues[0]!.message}`,
        {
          statusCode: 422,
          details: {
            issues: issues.map((i) => ({ code: i.code, path: i.path, message: i.message })),
          },
        },
      );
    }

    const diffObj = diffRecordEnvelopes(parentEnv, sealed, ir);
    return { protoRow, ir, sealed, diffObj, stagedArtifacts };
  };

  const prepareCreateSnapshot: PrepareHandler = async (ctx, args): Promise<PrepareResult> => {
    const listed = await listRecordsHandler(ctx, {
      project_id: args.project_id,
      protocol_id: args.protocol_id,
      lifecycle_state: "committed",
    });
    const listItems = (listed.items as Array<Record<string, unknown>>) ?? [];
    const items = listItems.map((rec) => {
      const integrity = rec.integrity as Record<string, unknown>;
      return {
        record_id: rec.record_id,
        revision: rec.revision,
        content_digest: integrity.content_digest,
        revision_digest: integrity.revision_digest,
      };
    });
    const snapDigest = sha256Jcs({
      project_id: args.project_id,
      protocol_id: args.protocol_id,
      items,
    });
    return {
      summary: `Freeze snapshot of ${items.length} committed record(s) for ${String(args.protocol_id)}`,
      bound_digest: snapDigest,
      prepared_payload: {
        protocol_id: String(args.protocol_id),
        items,
        snapshot_digest: snapDigest,
      },
      details: { record_count: items.length, snapshot_digest: snapDigest },
    };
  };

  const handlers: Record<string, OperationHandler> = {
    "records.list": listRecordsHandler,

    "records.preview_batch": async (ctx, args) => {
      const { protoRow, ir, fmt, parse, evaluate, performedTime } = await batchContext(ctx, args);
      const protoMeta = (ir.protocol as Record<string, unknown> | undefined) ?? {};
      const protocolTitle =
        typeof protoMeta.title === "string" && protoMeta.title.trim()
          ? protoMeta.title.trim()
          : protoRow.protocol_id;
      const MAX_PREVIEW_ROWS = 200;

      type PreviewRow = {
        row_index: number;
        valid: boolean;
        label: string;
        performed_at: string | null;
        data_preview: Record<string, string | number | boolean | null>;
        errors: string[];
        warnings: string[];
      };

      const failTopLevel = (parseError: string) => ({
        protocol_id: protoRow.protocol_id,
        protocol_version: protoRow.version,
        protocol_title: protocolTitle,
        format: fmt,
        total_rows: 0,
        evaluated_rows: 0,
        truncated: false,
        valid_count: 0,
        warning_count: 0,
        error_count: 0,
        rows: [] as PreviewRow[],
        parse_error: parseError,
      });

      let parsedItems;
      try {
        parsedItems = parse();
      } catch (error) {
        if (!(error instanceof OperationError)) throw error;
        return failTopLevel(error.message);
      }
      const totalRows = parsedItems.length;
      const truncated = totalRows > MAX_PREVIEW_ROWS;
      const slice = parsedItems.slice(0, MAX_PREVIEW_ROWS);
      const previewRows: PreviewRow[] = [];
      let validCount = 0;
      let warningCount = 0;
      let errorCount = 0;

      const buildPreviewMeta = (
        rowIndex: number,
        dataObj: Record<string, unknown>,
      ): { label: string; dataPreview: Record<string, string | number | boolean | null> } => {
        const primary =
          dataObj.plot_location ??
          dataObj.sample_name ??
          dataObj.sample_id ??
          dataObj.title ??
          dataObj.name ??
          dataObj.subject_id ??
          dataObj.lot_id;
        const label =
          typeof primary === "string" && primary.trim()
            ? primary.trim().slice(0, 80)
            : typeof primary === "number"
              ? String(primary)
              : `Row ${rowIndex}`;
        const dataPreview: Record<string, string | number | boolean | null> = {};
        let kept = 0;
        for (const [k, v] of Object.entries(dataObj)) {
          if (kept >= 5) break;
          if (v === null || typeof v === "boolean" || typeof v === "number") {
            dataPreview[k] = v;
            kept += 1;
          } else if (typeof v === "string" && v.trim()) {
            dataPreview[k] = v.length > 64 ? `${v.slice(0, 61)}…` : v;
            kept += 1;
          }
        }
        return { label, dataPreview };
      };

      for (const item of slice) {
        if ("error" in item) {
          errorCount += 1;
          previewRows.push({
            row_index: item.rowIndex,
            valid: false,
            label: `Row ${item.rowIndex}`,
            performed_at: null,
            data_preview: {},
            errors: [item.error.message],
            warnings: [],
          });
          continue;
        }

        const entry = item.entry;
        const dataObj = { ...((entry.data as Record<string, unknown>) ?? {}) };
        const performedAt = performedTime(entry);
        const { label, dataPreview } = buildPreviewMeta(item.rowIndex, dataObj);

        try {
          const { sealed, issues } = await evaluate(entry, item.rowIndex, performedAt);
          const errors = issues.map((i) => `${i.path}: ${i.message}`);
          const verification = extractRecordVerificationReport([sealed], ir);
          const warnings = (verification.qc_warnings ?? []).map((w) => w.message);

          if (errors.length > 0) {
            errorCount += 1;
          } else {
            validCount += 1;
            if (warnings.length > 0) warningCount += 1;
          }
          previewRows.push({
            row_index: item.rowIndex,
            valid: errors.length === 0,
            label,
            performed_at: performedAt,
            data_preview: dataPreview,
            errors,
            warnings,
          });
        } catch (err) {
          errorCount += 1;
          previewRows.push({
            row_index: item.rowIndex,
            valid: false,
            label,
            performed_at: performedAt,
            data_preview: dataPreview,
            errors: [err instanceof Error ? err.message : String(err)],
            warnings: [],
          });
        }
      }

      return {
        protocol_id: protoRow.protocol_id,
        protocol_version: protoRow.version,
        protocol_title: protocolTitle,
        format: fmt,
        total_rows: totalRows,
        evaluated_rows: previewRows.length,
        truncated,
        valid_count: validCount,
        warning_count: warningCount,
        error_count: errorCount,
        rows: previewRows,
      };
    },

    "records.list_checkpoints": async (ctx, args) => {
      const projectId = String(args.project_id);
      const filterProtoId = typeof args.protocol_id === "string" && args.protocol_id.trim() ? args.protocol_id.trim() : null;
      const includeSealed = args.include_sealed !== false;

      const protoRows = await db.queryAll<{
        protocol_id: string;
        version: string;
        ir_json: string;
      }>(
        `SELECT protocol_id, version, ir_json FROM core_protocol_versions
         WHERE org_id = :org_id AND project_id = :pid`,
        { org_id: ctx.orgId, pid: projectId },
      );
      const irByKey = new Map<string, Record<string, unknown>>();
      for (const p of protoRows) {
        try {
          irByKey.set(`${p.protocol_id}@${p.version}`, JSON.parse(p.ir_json) as Record<string, unknown>);
        } catch {
          // ignore corrupt IR
        }
      }

      const recRows = await db.queryAll<{
        record_id: string;
        protocol_id: string;
        protocol_version: string;
        revision: number;
        lifecycle_state: string;
        envelope_json: string;
        created_at: string;
      }>(
        `SELECT record_id, protocol_id, protocol_version, revision, lifecycle_state, envelope_json, created_at
         FROM core_record_revisions
         WHERE org_id = :org_id AND project_id = :pid
         ORDER BY revision ASC`,
        { org_id: ctx.orgId, pid: projectId },
      );

      const latestByRecord = new Map<string, (typeof recRows)[number]>();
      const hidden = ctx.asOf ? await hiddenProtocols(db, ctx) : undefined;
      for (const r of recRows) {
        if (filterProtoId && r.protocol_id !== filterProtoId) continue;
        if (hidden?.has(r.protocol_id)) continue;
        if (ctx.asOf && !visibleAt(ctx.asOf, JSON.parse(r.envelope_json).performed_at, r.created_at)) continue;
        latestByRecord.set(r.record_id, r);
      }

      const nowMs = ctx.asOf ? Date.parse(ctx.asOf.until) : Date.now();
      const todayKey = new Date(nowMs).toISOString().slice(0, 10);
      const checkpoints: Array<Record<string, unknown>> = [];
      const cohorts: Array<Record<string, unknown>> = [];

      for (const row of latestByRecord.values()) {
        if (row.lifecycle_state === "voided") continue;
        const ir = irByKey.get(`${row.protocol_id}@${row.protocol_version}`);
        if (!ir) continue;
        const stages = (ir.stages as Array<{
          id: string;
          ordinal: number;
          title: string;
          schedule?: { anchor?: string; anchor_stage_id?: string; offset_seconds?: number };
        }> | undefined) ?? [];
        if (stages.length === 0) continue;

        const env = JSON.parse(row.envelope_json) as Record<string, unknown>;
        const data = (env.data as Record<string, unknown> | undefined) ?? {};
        const stageStates = (env.stage_states as Record<string, Record<string, unknown>> | undefined) ?? {};
        const protoTitle = String(((ir.protocol as Record<string, unknown> | undefined)?.title) ?? row.protocol_id);
        const irVars = (
          ((ir.fields as Record<string, unknown> | undefined)?.vars as Array<{
            id?: string;
            type_uri?: string;
          }>) ?? []
        );
        const enumVarIds = new Set(
          irVars
            .filter((v) => v.type_uri === "airalogy.core/enum" || v.type_uri === "enum")
            .map((v) => String(v.id ?? "")),
        );
        const stringEntries = Object.entries(data).filter(
          ([, v]) => typeof v === "string" && v.trim().length > 0 && v.length <= 80,
        ) as Array<[string, string]>;
        const preferredEntry =
          stringEntries.find(
            ([k]) =>
              !enumVarIds.has(k) &&
              /(?:plot|bed|sample|lot|subject|strain|vessel|batch|specimen|location|name|title|code|id)/i.test(
                k,
              ) &&
              !/note|comment|verdict|season/i.test(k),
          ) ??
          stringEntries.find(([k]) => !enumVarIds.has(k) && !/note|comment/i.test(k)) ??
          stringEntries[0];
        const secondaryEntry = stringEntries.find(
          ([k, v]) =>
            k !== preferredEntry?.[0] &&
            v.trim().length <= 36 &&
            /(?:season|cohort|group|batch|arm|phase)/i.test(k),
        );
        const recordLabel = preferredEntry
          ? secondaryEntry
            ? `${preferredEntry[1].trim()} · ${secondaryEntry[1].trim()}`
            : preferredEntry[1].trim()
          : row.record_id.slice(0, 12);

        let sealedCount = 0;
        const stageTrack: Array<Record<string, unknown>> = [];
        let cumulativeOffsetDays = 0;

        for (const st of stages) {
          const stState = stageStates[st.id];
          const offsetDays = Math.round(Number(st.schedule?.offset_seconds ?? 0) / 86_400);
          cumulativeOffsetDays += offsetDays;
          const isSealed = row.lifecycle_state === "committed" || stState?.status === "sealed";
          if (isSealed) sealedCount += 1;

          const dueAt = typeof stState?.scheduled_due_at === "string" ? stState.scheduled_due_at : null;
          const envPerformedAt =
            typeof env.performed_at === "string" && env.performed_at.trim()
              ? env.performed_at.trim()
              : null;
          const sealedAt = isSealed
            ? (envPerformedAt ??
              (typeof stState?.sealed_at === "string"
                ? stState.sealed_at
                : String((env.audit as Record<string, unknown> | undefined)?.created_at ?? row.created_at)))
            : typeof stState?.sealed_at === "string"
              ? stState.sealed_at
              : null;

          let status: "overdue" | "due_today" | "upcoming" | "sealed" | "pending" = "pending";
          if (isSealed) {
            status = "sealed";
          } else if (dueAt) {
            const dueMs = Date.parse(dueAt);
            const dueDay = dueAt.slice(0, 10);
            if (dueDay === todayKey) status = "due_today";
            else if (Number.isFinite(dueMs) && dueMs < nowMs) status = "overdue";
            else status = "upcoming";
          } else if (stState?.status === "active") {
            status = "due_today";
          }

          stageTrack.push({
            stage_id: st.id,
            ordinal: st.ordinal,
            title: st.title,
            status,
            offset_days: offsetDays,
            cumulative_day: cumulativeOffsetDays,
            due_at: dueAt,
            sealed_at: sealedAt,
          });

          if (!includeSealed && status === "sealed") continue;
          if (status === "pending" && !dueAt) continue;

          checkpoints.push({
            checkpoint_id: `${row.record_id}:${st.id}`,
            record_id: row.record_id,
            revision: row.revision,
            record_label: recordLabel,
            protocol_id: row.protocol_id,
            protocol_version: row.protocol_version,
            protocol_title: protoTitle,
            stage_id: st.id,
            stage_ordinal: st.ordinal,
            stage_title: st.title,
            total_stages: stages.length,
            status,
            due_at: dueAt,
            window_start_at: stState?.window_start_at ?? null,
            window_end_at: stState?.window_end_at ?? null,
            sealed_at: sealedAt,
            offset_days: offsetDays,
            lifecycle_state: row.lifecycle_state,
          });
        }

        cohorts.push({
          record_id: row.record_id,
          record_label: recordLabel,
          protocol_id: row.protocol_id,
          protocol_version: row.protocol_version,
          protocol_title: protoTitle,
          lifecycle_state: row.lifecycle_state,
          sealed_stages: sealedCount,
          total_stages: stages.length,
          created_at: ctx.asOf?.clock === "effective" ? env.performed_at || row.created_at : row.created_at,
          stages: stageTrack,
        });
      }

      checkpoints.sort((a, b) => {
        const order = { overdue: 0, due_today: 1, upcoming: 2, sealed: 3, pending: 4 };
        const oa = order[String(a.status) as keyof typeof order] ?? 9;
        const ob = order[String(b.status) as keyof typeof order] ?? 9;
        if (oa !== ob) return oa - ob;
        return String(a.due_at ?? a.sealed_at ?? "").localeCompare(String(b.due_at ?? b.sealed_at ?? ""));
      });

      return { checkpoints, cohorts };
    },

    "records.evaluate": async (ctx, args) => {
      const projectId = String(args.project_id);
      const protoRow = await getLatestProtocolRow(
        projectId,
        String(args.protocol_id),
        typeof args.protocol_version === "string" ? args.protocol_version : null,
      );
      if (!protoRow || protoRow.org_id !== ctx.orgId) {
        throw new OperationError("protocol_not_found", "Target protocol version not found.", {
          statusCode: 404,
        });
      }
      verifyProtocolContext(protoRow, args.expected_ir_digest);

      const ir = JSON.parse(protoRow.ir_json) as Record<string, unknown>;
      const dataObj = { ...((args.data as Record<string, unknown>) ?? {}) };
      const derivedObj = { ...((args.derived as Record<string, unknown>) ?? {}) };
      const includeManual = Boolean(args.include_manual ?? true);

      const artifactEntries = new Map<string, Record<string, unknown>>();
      const inputBlobs = await hydrateFileRefs(ctx, ir, [dataObj, derivedObj], artifactEntries, {
        rowLabel: "Draft record",
        preloadBlobs: true,
      });

      const bridge = new InMemoryArtifactStagingBridge(inputBlobs);
      const workerExecutor = new PythonWorkerBridge({
        protocolDir: protoRow.source_bundle_dir,
        artifactBridge: bridge,
      });
      const engine = new RecordEngine(ir, {
        workerExecutor,
        tsSandboxExecutor: ctx.host.tsSandbox ?? null,
        typeRegistry: host.activeTypeRegistry(),
        blockValidators: host.activeBlockValidators(),
      });

      const draftEnv: Record<string, unknown> = {
        data: dataObj,
        derived: derivedObj,
        provenance: { ...((args.provenance as Record<string, unknown>) ?? {}) },
        artifacts: sortArtifacts(artifactEntries),
      };

      let evaluated: Record<string, unknown>;
      try {
        evaluated = await engine.evaluateAssigners(draftEnv, { includeManual });
      } catch (err) {
        throw new OperationError(
          "worker_execution_failed",
          err instanceof Error ? err.message : String(err),
          { statusCode: 422 },
        );
      }

      if (bridge.produced.length > 0) {
        await persistStagedOutputs(ctx, projectId, bridge, artifactEntries);
      }

      const prov = (evaluated.provenance as Record<string, unknown>) ?? {};
      const executedIds = [
        ...new Set(
          Object.values(prov)
            .filter(
              (p): p is Record<string, unknown> =>
                Boolean(p) && typeof p === "object" && Boolean((p as Record<string, unknown>).assigner_id) && !(p as Record<string, unknown>).stale,
            )
            .map((p) => String(p.assigner_id)),
        ),
      ].sort();

      return {
        protocol_id: protoRow.protocol_id,
        protocol_version: protoRow.version,
        ir_digest: protoRow.ir_digest,
        data: evaluated.data ?? {},
        derived: evaluated.derived ?? {},
        provenance: prov,
        artifacts: sortArtifacts(artifactEntries),
        executed_assigners: executedIds,
      };
    },

    "records.list_revisions": async (ctx, args) => {
      let rows = await db.queryAll<{ envelope_json: string; created_at: string; protocol_id: string }>(
        `SELECT envelope_json,created_at,protocol_id FROM core_record_revisions
         WHERE org_id = :org_id AND project_id = :pid AND record_id = :rid
         ORDER BY revision ASC`,
        {
          org_id: ctx.orgId,
          pid: String(args.project_id),
          rid: String(args.record_id),
        },
      );
      if (ctx.asOf) {
        const hidden = await hiddenProtocols(db, ctx);
        rows = rows.filter(
          (r) =>
            !hidden.has(r.protocol_id) &&
            visibleAt(ctx.asOf, JSON.parse(r.envelope_json).performed_at, r.created_at),
        );
      }
      if (rows.length === 0) {
        throw new OperationError("record_not_found", `Record '${String(args.record_id)}' not found.`, {
          statusCode: 404,
        });
      }
      const envelopes = rows.map((r) => JSON.parse(r.envelope_json) as Record<string, unknown>);
      if (ctx.resourceConstraints?.isolation_mode === "self_submitted_only") {
        const creator = String(((envelopes[0]?.audit as Record<string, unknown> | undefined) ?? {}).created_by ?? "");
        if (creator !== ctx.actorId && creator !== ctx.principalId) {
          throw new OperationError("record_not_found", `Record '${String(args.record_id)}' not found.`, {
            statusCode: 404,
          });
        }
      }
      const { valid, errors } = verifyRevisionChain(envelopes);
      return {
        record_id: String(args.record_id),
        revisions: envelopes,
        chain_verified: valid,
        chain_errors: errors,
      };
    },

    "records.diff_revisions": async (ctx, args) => {
      const projectId = String(args.project_id);
      const recordId = String(args.record_id);
      const fromRev = Number(args.from_revision);
      const toRev = Number(args.to_revision);
      const rows = await db.queryAll<{
        revision: number;
        protocol_id: string;
        protocol_version: string;
        envelope_json: string;
      }>(
        `SELECT revision, protocol_id, protocol_version, envelope_json FROM core_record_revisions
         WHERE org_id = :org_id AND project_id = :pid AND record_id = :rid
           AND (revision = :from_rev OR revision = :to_rev)`,
        { org_id: ctx.orgId, pid: projectId, rid: recordId, from_rev: fromRev, to_rev: toRev },
      );
      const byRev = new Map(rows.map((r) => [Number(r.revision), r]));
      const fromRow = byRev.get(fromRev);
      const toRow = byRev.get(toRev);
      if (!fromRow || !toRow) {
        throw new OperationError(
          "record_not_found",
          `Requested revisions ${fromRev}..${toRev} not found for record '${recordId}'.`,
          { statusCode: 404 },
        );
      }
      const fromEnv = JSON.parse(fromRow.envelope_json) as Record<string, unknown>;
      const toEnv = JSON.parse(toRow.envelope_json) as Record<string, unknown>;
      const protoRow = await getLatestProtocolRow(
        projectId,
        toRow.protocol_id,
        toRow.protocol_version,
      );
      const ir = protoRow ? (JSON.parse(protoRow.ir_json) as Record<string, unknown>) : null;
      return diffRecordEnvelopes(fromEnv, toEnv, ir);
    },

    "records.list_snapshots": async (ctx, args) => {
      const clauses = ["org_id = :org_id", "project_id = :pid"];
      const qParams: Record<string, unknown> = {
        org_id: ctx.orgId,
        pid: String(args.project_id),
      };
      if (args.protocol_id) {
        clauses.push("protocol_id = :proto_id");
        qParams.proto_id = String(args.protocol_id);
      }
      const rows = await db.queryAll<{
        snapshot_id: string;
        protocol_id: string;
        snapshot_digest: string;
        items_json: string;
        created_by: string;
        created_at: string;
      }>(
        `SELECT * FROM core_snapshots WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC`,
        qParams,
      );
      return {
        items: rows.map((r) => ({
          snapshot_id: r.snapshot_id,
          protocol_id: r.protocol_id,
          snapshot_digest: r.snapshot_digest,
          record_count: (JSON.parse(r.items_json) as unknown[]).length,
          created_by: r.created_by,
          created_at: r.created_at,
        })),
      };
    },

    "records.snapshot_changes": async (ctx, args) => {
      const snap = await ctx.host.coreRead.getSnapshot(
        String(args.project_id),
        String(args.snapshot_id),
      );
      if (!snap) {
        throw new OperationError("snapshot_not_found", "Snapshot not found.", { statusCode: 404 });
      }
      const current = await listRecordsHandler(ctx, {
        project_id: args.project_id,
        protocol_id: snap.protocol_id,
        lifecycle_state: "committed",
      });
      const snapItems = (snap.items as Array<Record<string, unknown>>) ?? [];
      const curItems = (current.items as Array<Record<string, unknown>>) ?? [];
      const snapMap = new Map(snapItems.map((i) => [String(i.record_id), String(i.revision_digest)]));
      const curMap = new Map(
        curItems.map((rec) => [
          String(rec.record_id),
          String((rec.integrity as Record<string, unknown>).revision_digest),
        ]),
      );

      const added = [...curMap.keys()].filter((k) => !snapMap.has(k)).sort();
      const modified = [...curMap.keys()]
        .filter((k) => snapMap.has(k) && snapMap.get(k) !== curMap.get(k))
        .sort();
      const unchanged = [...curMap.keys()]
        .filter((k) => snapMap.has(k) && snapMap.get(k) === curMap.get(k))
        .sort();

      return {
        snapshot_id: snap.snapshot_id,
        snapshot_digest: snap.snapshot_digest,
        added,
        modified,
        unchanged,
      };
    },
  };

  const prepareHandlers: Record<string, PrepareHandler> = {
    "records.import_batch": async (ctx, args): Promise<PrepareResult> => {
      const { protoRow, ir, envelopes, stagedArtifacts } = await prepareBatchEnvelopes(ctx, args);
      const digests = envelopes.map((e) =>
        String((e.integrity as Record<string, unknown>).content_digest),
      );
      const batchDigest = sha256Jcs(digests);
      const proto = ir.protocol as Record<string, unknown>;
      const verification = extractRecordVerificationReport(envelopes, ir);
      return {
        summary: `Import ${envelopes.length} validated record(s) into ${String(proto.id)}@${String(proto.version)}`,
        bound_digest: batchDigest,
        prepared_payload: {
          protocol_id: protoRow.protocol_id,
          protocol_version: protoRow.version,
          ir_digest: protoRow.ir_digest,
          envelopes,
          staged_artifacts: stagedArtifacts,
        },
        details: {
          record_count: envelopes.length,
          protocol_version: protoRow.version,
          ir_digest: protoRow.ir_digest,
          content_digests: digests,
        },
        verification,
      };
    },

    "records.revise": async (ctx, args): Promise<PrepareResult> => {
      const { protoRow, ir, sealed, diffObj, stagedArtifacts } = await prepareRevisionEnvelope(ctx, args);
      const summaryObj = diffObj.summary as Record<string, unknown>;
      const integrity = sealed.integrity as Record<string, unknown>;
      const audit = sealed.audit as Record<string, unknown>;
      const verification = extractRecordVerificationReport([sealed], ir);
      return {
        summary: `Revise ${String(sealed.record_id)} to rev ${String(sealed.revision)} (${String(sealed.lifecycle_state)}); ${String(summaryObj.total_changes)} change(s)`,
        bound_digest: String(integrity.content_digest),
        prepared_payload: {
          protocol_id: protoRow.protocol_id,
          protocol_version: protoRow.version,
          ir_digest: protoRow.ir_digest,
          sealed,
          diff: diffObj,
          staged_artifacts: stagedArtifacts,
        },
        diff: diffObj,
        details: {
          revision: sealed.revision,
          parent_revision_digest: audit.parent_revision_digest,
        },
        verification,
      };
    },

    "records.create_snapshot": prepareCreateSnapshot,
  };

  const commitHandlers: Record<string, CommitHandler> = {
    "records.import_batch": async (ctx, args, prepared) => {
      const projectId = String(args.project_id);
      const envelopes = prepared.envelopes as Array<Record<string, unknown>> | undefined;
      if (!Array.isArray(envelopes) || envelopes.length === 0) {
        throw new OperationError("preview_digest_mismatch", "Missing prepared record envelopes.", {
          statusCode: 409,
        });
      }

      const contentDigests: string[] = [];
      for (const env of envelopes) {
        const cDig = computeRecordContentDigest(env);
        const rDig = computeRecordRevisionDigest(env, cDig);
        const integrity = (env.integrity as Record<string, unknown>) ?? {};
        if (cDig !== integrity.content_digest || rDig !== integrity.revision_digest) {
          throw new OperationError(
            "preview_digest_mismatch",
            "Prepared record envelope failed cryptographic digest verification.",
            { statusCode: 409 },
          );
        }
        contentDigests.push(cDig);
      }

      const recomputedBatch = sha256Jcs(contentDigests);
      const expectedBound = prepared._expected_bound_digest as string | undefined;
      if (expectedBound && recomputedBatch !== expectedBound) {
        throw new OperationError(
          "preview_digest_mismatch",
          "Prepared batch digest does not match bound approval digest.",
          {
            statusCode: 409,
            details: { expected_digest: expectedBound, actual_digest: recomputedBatch },
          },
        );
      }

      const protoRow = await getLatestProtocolRow(
        projectId,
        String(prepared.protocol_id),
        String(prepared.protocol_version),
      );
      if (!protoRow || protoRow.org_id !== ctx.orgId) {
        throw new OperationError("protocol_not_found", "Target protocol version not found.", {
          statusCode: 404,
        });
      }
      verifyProtocolContext(protoRow, prepared.ir_digest);

      await promoteStagedOutputs(
        ctx,
        projectId,
        (prepared.staged_artifacts as Array<Record<string, unknown>> | undefined) ?? [],
      );

      await db.transaction(async (tx) => {
        for (const env of envelopes) {
          const integrity = env.integrity as Record<string, unknown>;
          const audit = env.audit as Record<string, unknown>;
          await tx.execute(
            `INSERT INTO core_record_revisions
              (id, org_id, project_id, protocol_id, protocol_version, record_id, revision,
               lifecycle_state, content_digest, revision_digest, parent_revision_digest, envelope_json, created_at)
             VALUES
              (:id, :org_id, :project_id, :protocol_id, :protocol_version, :record_id, :revision,
               :lifecycle_state, :content_digest, :revision_digest, :parent_revision_digest, :envelope_json, :created_at)`,
            {
              id: newUlidId("rrev"),
              org_id: ctx.orgId,
              project_id: projectId,
              protocol_id: protoRow.protocol_id,
              protocol_version: protoRow.version,
              record_id: env.record_id,
              revision: env.revision,
              lifecycle_state: env.lifecycle_state,
              content_digest: integrity.content_digest,
              revision_digest: integrity.revision_digest,
              parent_revision_digest: audit.parent_revision_digest ?? null,
              envelope_json: JSON.stringify(env),
              created_at: utcNowIso(),
            },
          );
        }
      });

      return {
        imported_count: envelopes.length,
        record_ids: envelopes.map((e) => e.record_id),
        records: envelopes,
      };
    },

    "records.revise": async (ctx, args, prepared) => {
      const projectId = String(args.project_id);
      const sealed = prepared.sealed as Record<string, unknown> | undefined;
      const diffObj = (prepared.diff as Record<string, unknown>) ?? {};
      if (!sealed || typeof sealed !== "object") {
        throw new OperationError("preview_digest_mismatch", "Missing prepared revision envelope.", {
          statusCode: 409,
        });
      }
      const integrity = (sealed.integrity as Record<string, unknown>) ?? {};
      const audit = (sealed.audit as Record<string, unknown>) ?? {};
      const recomputedContent = computeRecordContentDigest(sealed);
      const recomputedRev = computeRecordRevisionDigest(sealed, recomputedContent);
      const expectedBound = prepared._expected_bound_digest as string | undefined;
      if (
        recomputedContent !== integrity.content_digest ||
        recomputedRev !== integrity.revision_digest ||
        (expectedBound && recomputedContent !== expectedBound)
      ) {
        throw new OperationError(
          "preview_digest_mismatch",
          "Prepared revision envelope failed cryptographic digest verification.",
          { statusCode: 409 },
        );
      }

      const latestParent = await db.queryOne<{ revision: number; revision_digest: string }>(
        `SELECT revision, revision_digest FROM core_record_revisions
         WHERE org_id = :org_id AND project_id = :pid AND record_id = :rid
         ORDER BY revision DESC LIMIT 1`,
        { org_id: ctx.orgId, pid: projectId, rid: String(sealed.record_id) },
      );
      if (!latestParent) {
        throw new OperationError("record_not_found", `Record '${String(sealed.record_id)}' not found.`, {
          statusCode: 404,
        });
      }
      if (latestParent.revision_digest !== audit.parent_revision_digest) {
        throw new OperationError(
          "revision_conflict",
          `Concurrent revision detected before commit: expected parent ${String(audit.parent_revision_digest)}, latest is ${latestParent.revision_digest} (rev ${latestParent.revision}).`,
          {
            statusCode: 409,
            details: {
              latest_revision: Number(latestParent.revision),
              latest_revision_digest: latestParent.revision_digest,
            },
          },
        );
      }

      await promoteStagedOutputs(
        ctx,
        projectId,
        (prepared.staged_artifacts as Array<Record<string, unknown>> | undefined) ?? [],
      );

      await db.execute(
        `INSERT INTO core_record_revisions
          (id, org_id, project_id, protocol_id, protocol_version, record_id, revision,
           lifecycle_state, content_digest, revision_digest, parent_revision_digest, envelope_json, created_at)
         VALUES
          (:id, :org_id, :project_id, :protocol_id, :protocol_version, :record_id, :revision,
           :lifecycle_state, :content_digest, :revision_digest, :parent_revision_digest, :envelope_json, :created_at)`,
        {
          id: newUlidId("rrev"),
          org_id: ctx.orgId,
          project_id: projectId,
          protocol_id: String(prepared.protocol_id),
          protocol_version: String(prepared.protocol_version),
          record_id: sealed.record_id,
          revision: sealed.revision,
          lifecycle_state: sealed.lifecycle_state,
          content_digest: integrity.content_digest,
          revision_digest: integrity.revision_digest,
          parent_revision_digest: audit.parent_revision_digest ?? null,
          envelope_json: JSON.stringify(sealed),
          created_at: utcNowIso(),
        },
      );

      return { record: sealed, diff: diffObj };
    },

    "records.create_snapshot": async (ctx, args, prepared) => {
      const current = await prepareCreateSnapshot(ctx, args);
      const expectedBound =
        (prepared._expected_bound_digest as string | undefined) ??
        (prepared.snapshot_digest as string | undefined);
      if (current.bound_digest !== expectedBound || prepared.snapshot_digest !== expectedBound ||
          prepared.protocol_id !== args.protocol_id || !Array.isArray(prepared.items) ||
          sha256Jcs({ project_id: args.project_id, protocol_id: args.protocol_id, items: prepared.items }) !== expectedBound) {
        throw new OperationError(
          "preview_digest_mismatch",
          "Committed records changed after snapshot preview; please preview again.",
          {
            statusCode: 409,
            details: { expected_digest: expectedBound, actual_digest: current.bound_digest },
          },
        );
      }
      const { items } = prepared;
      const snapDigest = current.bound_digest;
      const snapId = newUlidId("snp");
      await db.execute(
        `INSERT INTO core_snapshots
          (snapshot_id, org_id, project_id, protocol_id, snapshot_digest, items_json, created_by, created_at)
         VALUES
          (:snapshot_id, :org_id, :project_id, :protocol_id, :snapshot_digest, :items_json, :created_by, :created_at)`,
        {
          snapshot_id: snapId,
          org_id: ctx.orgId,
          project_id: String(args.project_id),
          protocol_id: String(args.protocol_id),
          snapshot_digest: snapDigest,
          items_json: JSON.stringify(items),
          created_by: ctx.actorId,
          created_at: utcNowIso(),
        },
      );
      return {
        snapshot_id: snapId,
        snapshot_digest: snapDigest,
        record_count: items.length,
        items,
      };
    },
  };

  const cleanupHandlers: Record<string, CleanupHandler> = {
    "records.import_batch": (operationId) => cleanupOperationStaging(operationId),
    "records.revise": (operationId) => cleanupOperationStaging(operationId),
  };

  return { handlers, prepareHandlers, commitHandlers, cleanupHandlers };
}
