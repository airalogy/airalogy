/**
 * Asynchronous `remote-job` Assigner runtime engine with dynamic plugin dispatch,
 * AES-256-GCM secret injection, progress tracking, input redaction, and cancellation.
 */

import { buildGuardedJobArtifacts, type ExtensionHost } from "@airalogy/extension-host";
import {
  newUlidId,
  OperationError,
  utcNowIso,
  type LoopbackMcpIssuerAPI,
  type RemoteJobContext,
  type RemoteJobHandler,
} from "@airalogy/plugin-sdk";
import { sha256Jcs } from "@airalogy/spec";
import type { Database } from "./db.js";
import type { LocalArtifactStore, ProjectSecretStore } from "./storage.js";

async function handleEchoDelay(ctx: RemoteJobContext): Promise<Record<string, unknown>> {
  const steps = Math.max(1, Number(ctx.params.steps ?? 4));
  const delayMs = Math.max(1, Math.floor(Number(ctx.params.step_delay_seconds ?? 0.05) * 1000));
  for (let i = 1; i <= steps; i += 1) {
    if (ctx.signal?.aborted) throw new Error("Job cancelled");
    const pct = Math.floor((i / steps) * 90);
    await ctx.updateProgress(pct, `Diagnostic step ${i}/${steps}`);
    await new Promise((r) => setTimeout(r, delayMs));
  }
  const outputs = ctx.assignerNode.outputs as string[];
  return { [outputs[0]!]: `async_ok:${String(ctx.inputs.text ?? "done")}` };
}

export class RemoteJobManager {
  private readonly owner = newUlidId("runner");
  private sweep?: ReturnType<typeof setInterval>;
  private sweeping?: Promise<void>;
  private get nowMs() {
    return this.db.dialect === "postgresql"
      ? "CAST(extract(epoch FROM clock_timestamp()) * 1000 AS BIGINT)"
      : "CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)";
  }

  // The persisted input is intentionally redacted. Never restart a handler
  // automatically: the submitter must reconcile external effects first.
  async recoverInterrupted(): Promise<number> {
    const expired = `lease_owner IS NULL OR lease_until_ms IS NULL OR deadline_ms IS NULL
      OR lease_until_ms<=${this.nowMs} OR deadline_ms<=${this.nowMs}`;
    // Avoid taking a SQLite writer lock on each idle sweep.
    if (!await this.db.queryOne(`SELECT 1 FROM core_remote_jobs
      WHERE status IN ('queued','running') AND (${expired}) LIMIT 1`)) return 0;
    return this.interrupt(expired);
  }

  private interrupt(condition: string, params: Record<string, unknown> = {}) {
    return this.db.execute(
      `UPDATE core_remote_jobs SET status='failed', error_code='job_interrupted',
       status_message='Execution interrupted. Review external results before submitting again.',
       error_message='The worker stopped or its lease expired. The submitter must check external results and reauthorize any retry.',
       finished_at=:finished
       WHERE status IN ('queued','running') AND (${condition})`,
      { ...params, finished: new Date().toISOString() },
    );
  }

  async startRecovery() {
    if (this.sweep) return;
    await this.recoverInterrupted();
    this.sweep = setInterval(() => {
      if (this.sweeping) return;
      this.sweeping = this.recoverInterrupted().then(() => {}, () => {
        console.error("Could not reconcile interrupted jobs. Will retry.");
      }).finally(() => { this.sweeping = undefined; });
    }, 1500);
    this.sweep.unref();
  }
  private readonly db: Database;
  private readonly artifacts: LocalArtifactStore;
  private readonly host: ExtensionHost | null;
  private readonly secretStore: ProjectSecretStore | null;
  private readonly loopbackIssuer: LoopbackMcpIssuerAPI | null;
  private readonly controllers = new Map<string, AbortController>();
  private readonly pendingTasks = new Set<Promise<void>>();
  private readonly handlers = new Map<string, RemoteJobHandler>([
    ["airalogy.core/echo-delay", handleEchoDelay],
  ]);

  constructor(
    db: Database,
    artifacts: LocalArtifactStore,
    options?: {
      host?: ExtensionHost | null;
      secretStore?: ProjectSecretStore | null;
      loopbackIssuer?: LoopbackMcpIssuerAPI | null;
    },
  ) {
    this.db = db;
    this.artifacts = artifacts;
    this.host = options?.host ?? null;
    this.secretStore = options?.secretStore ?? null;
    this.loopbackIssuer = options?.loopbackIssuer ?? null;
  }

  registerHandler(jobType: string, handler: RemoteJobHandler): void {
    this.handlers.set(jobType, handler);
  }

  private resolveHandlerWithOwner(jobType: string): {
    handler: RemoteJobHandler | null;
    ownerPluginId: string;
    ownerManifest: Record<string, unknown> | null;
  } {
    if (this.host) {
      const active = this.host.activeJobHandlersWithOwners();
      const found = active.get(jobType);
      if (found) {
        return {
          handler: found.handler,
          ownerPluginId: found.pluginId,
          ownerManifest: found.manifest,
        };
      }
    }
    return {
      handler: this.handlers.get(jobType) ?? null,
      ownerPluginId: "airalogy.core",
      ownerManifest: null,
    };
  }

  private static rowToDict(row: Record<string, unknown>): Record<string, unknown> {
    return {
      job_id: row.job_id,
      org_id: row.org_id,
      project_id: row.project_id,
      protocol_id: row.protocol_id,
      protocol_version: row.protocol_version,
      record_id: row.record_id ?? null,
      assigner_id: row.assigner_id,
      queue: row.queue,
      job_type: row.job_type,
      status: row.status,
      progress_pct: Number(row.progress_pct ?? 0),
      status_message: row.status_message ?? "",
      input_digest: row.input_digest,
      outputs: row.outputs_json ? JSON.parse(String(row.outputs_json)) : null,
      artifacts: JSON.parse(String(row.artifacts_json || "[]")),
      error_message: row.error_message ?? null,
      error_code: row.error_code ?? null,
      recovery_owner: row.error_code === "job_interrupted" ? row.created_by : null,
      created_by: row.created_by,
      created_at: row.created_at,
      started_at: row.started_at ?? null,
      finished_at: row.finished_at ?? null,
    };
  }

  async submit(params: {
    orgId: string;
    projectId: string;
    protocolIr: Record<string, unknown>;
    assignerNode: Record<string, unknown>;
    inputs: Record<string, unknown>;
    extraContext: Record<string, unknown>;
    recordId: string | null;
    createdBy: string;
    callerHopDepth?: number;
  }): Promise<Record<string, unknown>> {
    const rt = params.assignerNode.runtime as Record<string, unknown>;
    const jobType = String(rt.job_type);
    const { handler, ownerPluginId, ownerManifest } = this.resolveHandlerWithOwner(jobType);
    if (!handler) {
      throw new OperationError(
        "unsupported_job_type",
        `No enabled plugin or core remote-job handler registered for job_type '${jobType}'.`,
        { statusCode: 422 },
      );
    }

    const vars = ((params.protocolIr.fields as Record<string, unknown>)?.vars ?? []) as Array<
      Record<string, unknown>
    >;
    const redactedFields = new Set(
      vars
        .filter((v) => Boolean((v.security as Record<string, unknown> | undefined)?.redact_external))
        .map((v) => String(v.id)),
    );
    const safeInputs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params.inputs)) {
      safeInputs[k] =
        redactedFields.has(k) && v !== null && v !== undefined && v !== "" ? "••••••••" : v;
    }

    const inputDigest = sha256Jcs(safeInputs);
    const jobId = newUlidId("job");
    const timeoutMs = Math.max(1000, Number(rt.timeout_ms ?? 120_000));
    const proto = params.protocolIr.protocol as Record<string, unknown>;
    const now = utcNowIso();
    const record: Record<string, unknown> = {
      job_id: jobId,
      org_id: params.orgId,
      project_id: params.projectId,
      protocol_id: String(proto.id),
      protocol_version: String(proto.version),
      record_id: params.recordId,
      assigner_id: String(params.assignerNode.id),
      queue: String(rt.queue),
      job_type: jobType,
      status: "queued",
      progress_pct: 0,
      status_message: `Queued on '${String(rt.queue)}' (${jobType})`,
      input_digest: inputDigest,
      redacted_inputs_json: JSON.stringify(safeInputs),
      outputs_json: null,
      artifacts_json: "[]",
      error_message: null,
      created_by: params.createdBy,
      created_at: now,
      started_at: null,
      finished_at: null,
    };

    await this.db.execute(
      `INSERT INTO core_remote_jobs
        (job_id, org_id, project_id, protocol_id, protocol_version, record_id, assigner_id,
         queue, job_type, status, progress_pct, status_message, input_digest,
         redacted_inputs_json, outputs_json, artifacts_json, created_by, created_at, lease_owner, lease_until_ms, deadline_ms)
       VALUES
        (:job_id, :org_id, :project_id, :protocol_id, :protocol_version, :record_id, :assigner_id,
         :queue, :job_type, :status, :progress_pct, :status_message, :input_digest,
         :redacted_inputs_json, :outputs_json, :artifacts_json, :created_by, :created_at,
         :owner, ${this.nowMs}+15000, ${this.nowMs}+:timeout)`,
      { ...record, owner: this.owner, timeout: timeoutMs },
    );

    this.db.afterCommit(() => {
      const ac = new AbortController();
      this.controllers.set(jobId, ac);
      const heartbeat = setInterval(() => {
        void this.db.execute(
          `UPDATE core_remote_jobs SET lease_until_ms=${this.nowMs}+15000
           WHERE job_id=:id AND lease_owner=:owner AND status='running'
             AND lease_until_ms>${this.nowMs} AND deadline_ms>${this.nowMs}`,
          { id: jobId, owner: this.owner },
        ).then(n => { if (!n) ac.abort(); }, () => ac.abort());
      }, 5000);
      const task = this.runJob({
        jobId,
        orgId: params.orgId,
        projectId: params.projectId,
        protocolId: String(proto.id),
        protocolVersion: String(proto.version),
        recordId: params.recordId,
        assignerNode: params.assignerNode,
        handler,
        ownerPluginId,
        ownerManifest,
        inputs: { ...params.inputs },
        extraContext: { ...params.extraContext },
        callerHopDepth: params.callerHopDepth ?? 0,
        timeoutMs,
        signal: ac.signal,
      }).catch(async () => {
        await this.updateRow(jobId, { status: "failed", error_code: "job_setup_failed",
          error_message: "Unable to initialize the remote job.", finished_at: utcNowIso() });
      }).catch(() => console.error("Job finalization failed. Lease recovery will reconcile it.")).finally(() => {
        clearInterval(heartbeat);
        this.controllers.delete(jobId);
        this.pendingTasks.delete(task);
      });
      this.pendingTasks.add(task);
    });

    return RemoteJobManager.rowToDict(record);
  }

  private async updateRow(jobId: string, patch: Record<string, unknown>): Promise<number> {
    const sets = Object.keys(patch).map((k) => `${k} = :${k}`);
    const state = patch.status === "running" ? "queued" : "running";
    return this.db.execute(
      `UPDATE core_remote_jobs SET ${sets.join(", ")} WHERE job_id=:job_id AND lease_owner=:owner
         AND status=:state AND lease_until_ms>${this.nowMs}
         ${patch.status === "failed" ? "" : "AND deadline_ms>" + this.nowMs}`,
      { ...patch, job_id: jobId, owner: this.owner, state },
    );
  }

  private async runJob(params: {
    jobId: string;
    orgId: string;
    projectId: string;
    protocolId: string;
    protocolVersion: string;
    recordId: string | null;
    assignerNode: Record<string, unknown>;
    handler: RemoteJobHandler;
    ownerPluginId: string;
    ownerManifest: Record<string, unknown> | null;
    inputs: Record<string, unknown>;
    extraContext: Record<string, unknown>;
    callerHopDepth: number;
    timeoutMs: number;
    signal: AbortSignal;
  }): Promise<void> {
    const claimed = await this.updateRow(params.jobId, {
      status: "running",
      progress_pct: 5,
      status_message: "Starting asynchronous remote-job execution...",
      started_at: utcNowIso(),
    });
    if (!claimed || params.signal.aborted) return;

    const resolvedSecrets = this.secretStore
      ? await this.secretStore.resolveSecrets({
          orgId: params.orgId,
          projectId: params.projectId,
        })
      : {};
    if (params.signal.aborted) return;

    const guardedArtifacts = buildGuardedJobArtifacts(this.artifacts, {
      pluginId: params.ownerPluginId,
      pluginManifest: params.ownerManifest,
      orgId: params.orgId,
      projectId: params.projectId,
    });

    const ownerTrustTier = String(params.ownerManifest?.trust_tier ?? "third_party_worker");
    const ownerCaps =
      ((params.ownerManifest?.permissions as Record<string, unknown> | undefined)?.host_adapter as
        | string[]
        | undefined) ?? [];
    const canIssueLoopback =
      Boolean(this.loopbackIssuer) &&
      ownerTrustTier !== "third_party_worker" &&
      ownerCaps.includes("tokens:ephemeral:issue");

    const rt = params.assignerNode.runtime as Record<string, unknown>;
    const ctx: RemoteJobContext = {
      jobId: params.jobId,
      orgId: params.orgId,
      projectId: params.projectId,
      protocolId: params.protocolId,
      protocolVersion: params.protocolVersion,
      recordId: params.recordId,
      assignerId: String(params.assignerNode.id),
      assignerNode: params.assignerNode,
      inputs: params.inputs,
      extraContext: params.extraContext,
      params: { ...((rt.params as Record<string, unknown> | undefined) ?? {}) },
      secrets: resolvedSecrets,
      artifacts: guardedArtifacts,
      extensions: this.host ? this.host.extensionRegistryView() : null,
      loopbackMcp: canIssueLoopback ? this.loopbackIssuer : null,
      callerHopDepth: params.callerHopDepth,
      signal: params.signal,
      updateProgress: async (pct, msg) => {
        await this.updateRow(params.jobId, {
          progress_pct: Math.max(0, Math.min(99, Math.floor(pct))),
          status_message: msg,
        });
      },
    };

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const outputs = await Promise.race<Record<string, unknown>>([
        Promise.resolve(params.handler(ctx)),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Remote job timed out after ${params.timeoutMs}ms.`)),
            Math.max(params.timeoutMs, 1000),
          );
          params.signal.addEventListener("abort", () => reject(new Error("CANCELLED")), {
            once: true,
          });
        }),
      ]);
      if (params.signal.aborted) return;

      const declaredOutputs = params.assignerNode.outputs as string[];
      const missing = declaredOutputs.filter((o) => !(o in outputs));
      if (missing.length > 0) {
        throw new Error(`Remote job handler omitted declared outputs: ${JSON.stringify(missing)}`);
      }
      await this.updateRow(params.jobId, {
        status: "succeeded",
        progress_pct: 100,
        status_message: "Completed successfully.",
        outputs_json: JSON.stringify(outputs),
        finished_at: utcNowIso(),
      });
    } catch (err) {
      // User cancellation is persisted before abort. Lease loss or shutdown
      // must never be reported as a user action by this stale executor.
      if (params.signal.aborted) return;
      this.controllers.get(params.jobId)?.abort();
      const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      await this.updateRow(params.jobId, {
        status: "failed",
        error_message: msg,
        status_message: /timed out/i.test(msg) ? "Timed out." : "Failed.",
        finished_at: utcNowIso(),
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async getJob(orgId: string, jobId: string): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne(
      "SELECT * FROM core_remote_jobs WHERE job_id = :id AND org_id = :org_id",
      { id: jobId, org_id: orgId },
    );
    return row ? RemoteJobManager.rowToDict(row) : null;
  }

  async listJobs(params: {
    orgId: string;
    projectId: string;
    protocolId?: string | null;
    recordId?: string | null;
    limit?: number;
  }): Promise<Array<Record<string, unknown>>> {
    const clauses = ["org_id = :org_id", "project_id = :project_id"];
    const qParams: Record<string, unknown> = {
      org_id: params.orgId,
      project_id: params.projectId,
      limit: params.limit ?? 30,
    };
    if (params.protocolId) {
      clauses.push("protocol_id = :protocol_id");
      qParams.protocol_id = params.protocolId;
    }
    if (params.recordId) {
      clauses.push("record_id = :record_id");
      qParams.record_id = params.recordId;
    }
    const rows = await this.db.queryAll(
      `SELECT * FROM core_remote_jobs WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT :limit`,
      qParams,
    );
    return rows.map((r) => RemoteJobManager.rowToDict(r));
  }

  async cancelJob(orgId: string, jobId: string): Promise<Record<string, unknown>> {
    const row = await this.db.queryOne(
      "SELECT * FROM core_remote_jobs WHERE job_id = :id AND org_id = :org_id",
      { id: jobId, org_id: orgId },
    );
    if (!row) {
      throw new OperationError("job_not_found", `Remote job '${jobId}' not found.`, {
        statusCode: 404,
      });
    }
    const status = String(row.status);
    if (status === "succeeded" || status === "failed" || status === "cancelled") {
      return RemoteJobManager.rowToDict(row);
    }
    await this.db.execute(
      `UPDATE core_remote_jobs SET status='cancelled',status_message='Cancelled by user.',finished_at=:at
       WHERE job_id=:job AND org_id=:org AND status IN ('queued','running')`,
      { job: jobId, org: orgId, at: utcNowIso() },
    );
    this.db.afterCommit(() => this.controllers.get(jobId)?.abort());
    const updated = await this.getJob(orgId, jobId);
    return updated!;
  }

  async shutdown(): Promise<void> {
    clearInterval(this.sweep);
    await this.sweeping;
    try {
      if (this.controllers.size) await this.interrupt("lease_owner=:owner", { owner: this.owner });
    } finally {
      for (const ac of this.controllers.values()) ac.abort();
      await Promise.allSettled([...this.pendingTasks]);
      this.controllers.clear();
    }
  }
}
