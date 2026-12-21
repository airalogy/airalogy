/**
 * Content-addressed ArtifactStore, AuditEventStore, schema-jailed ScopedPluginStorage,
 * CoreReadAdapter, SqlOperationStore, and AES-256-GCM ProjectSecretStore.
 */

import { notifyOperation } from "./events.js";
import { queryAt, type HistoricalScope } from "./core/pluginTime.js";
import { ACTIVE_ROLE_BY_EMAIL } from "./auth.js";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { basename, join } from "node:path";
import { sha256Jcs } from "@airalogy/spec";
import type { OperationStore, RequestScope } from "@airalogy/extension-host";
import {
  newUlidId,
  OperationError,
  utcNowIso,
  type ArtifactHostAPI,
  type ArtifactListParams,
  type ArtifactPutParams,
  type AuditEventEmitParams,
  type AuditEventHostAPI,
  type CoreReadHostAPI,
  type ExtensionRegistryAPI,
  type HostAdapter,
  type IsolatedPluginStorageAPI,
  type LoopbackMcpIssuerAPI,
  type PluginBridgeAPI,
  type PluginStorageTx,
  type ProjectSecretsReadAPI,
} from "@airalogy/plugin-sdk";
import {
  TypeRegistry,
  type PythonWorkerExecutor,
  type TsSandboxExecutor,
} from "@airalogy/protocol-kernel";
import { Database, PLUGIN_SCHEMA_RE, type SqlDialect } from "./db.js";

const SECRET_KEY_RE = /^[A-Z][A-Z0-9_]{1,63}$/;

export class LocalArtifactStore implements ArtifactHostAPI {
  private readonly db: Database;
  public readonly blobsDir: string;

  constructor(db: Database, storageDir: string, private readonly past?: HistoricalScope) {
    this.db = db;
    this.blobsDir = join(storageDir, "blobs");
    if (!past) mkdirSync(this.blobsDir, { recursive: true });
  }

  async putBytes(data: Uint8Array, params: ArtifactPutParams): Promise<Record<string, unknown>> {
    if (this.past) throw new OperationError("history_read_only", "Artifacts are read-only.", { statusCode: 403 });
    const hexDigest = createHash("sha256").update(data).digest("hex");
    const sha256Str = `sha256:${hexDigest}`;
    const relPath = `${hexDigest.slice(0, 2)}/${hexDigest}`;
    const absPath = join(this.blobsDir, relPath);
    mkdirSync(join(this.blobsDir, hexDigest.slice(0, 2)), { recursive: true });
    if (!existsSync(absPath)) {
      // Publish complete bytes before the SQL reference. A concurrent writer
      // can only publish the same content. Never unlink a shared blob on rollback.
      const temporary = absPath + "." + randomBytes(16).toString("hex") + ".tmp";
      try {
        writeFileSync(temporary, data, { flag: "wx" });
        renameSync(temporary, absPath);
      } finally {
        rmSync(temporary, { force: true });
      }
    }

    const artifactId = params.artifactId ?? newUlidId("art");
    const safeName = basename(params.filename || "artifact.bin") || "artifact.bin";
    await this.db.execute(
      `INSERT INTO core_artifacts
        (artifact_id, org_id, project_id, sha256, media_type, size_bytes, filename, storage_rel_path, uploaded_by, created_at)
       VALUES
        (:artifact_id, :org_id, :project_id, :sha256, :media_type, :size_bytes, :filename, :storage_rel_path, :uploaded_by, :created_at)`,
      {
        artifact_id: artifactId,
        org_id: params.orgId,
        project_id: params.projectId,
        sha256: sha256Str,
        media_type: params.mediaType,
        size_bytes: data.byteLength,
        filename: safeName,
        storage_rel_path: relPath,
        uploaded_by: params.uploadedBy,
        created_at: utcNowIso(),
      },
    );

    return {
      artifact_id: artifactId,
      sha256: sha256Str,
      media_type: params.mediaType,
      size_bytes: data.byteLength,
      filename: safeName,
      org_id: params.orgId,
      project_id: params.projectId,
    };
  }

  async getMeta(artifactId: string): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne<{
      artifact_id: string;
      sha256: string;
      media_type: string;
      size_bytes: number;
      filename: string;
      org_id: string;
      project_id: string | null;
      uploaded_by: string;
      created_at: string;
    }>(
      "SELECT artifact_id, sha256, media_type, size_bytes, filename, org_id, project_id, uploaded_by, created_at FROM core_artifacts WHERE artifact_id = :id",
      { id: artifactId },
    );
    if (!row) return null;
    if (this.past && (row.org_id !== this.past.orgId || row.project_id !== this.past.projectId ||
        !(Date.parse(row.created_at) <= Date.parse(this.past.time.until)))) return null;
    return {
      artifact_id: row.artifact_id,
      sha256: row.sha256,
      media_type: row.media_type,
      size_bytes: Number(row.size_bytes),
      filename: row.filename,
      org_id: row.org_id,
      project_id: row.project_id ?? null,
      uploaded_by: row.uploaded_by,
      created_at: row.created_at,
    };
  }

  async list(params: ArtifactListParams): Promise<Array<Record<string, unknown>>> {
    const limit = Math.min(500, Math.max(1, Math.floor(params.limit ?? 100)));
    const offset = Math.max(0, Math.floor(params.offset ?? 0));
    const clauses: string[] = ["org_id = :org_id"];
    const sqlParams: Record<string, unknown> = { org_id: params.orgId, limit, offset };
    if (this.past) {
      if (params.orgId !== this.past.orgId || params.projectId !== this.past.projectId) return [];
      clauses.push("created_at <= :cutoff");
      if (!this.past.projectId) clauses.push("project_id IS NULL");
      sqlParams.cutoff = this.past.time.until;
    }
    if (params.projectId !== undefined && params.projectId !== null && params.projectId !== "") {
      clauses.push("project_id = :project_id");
      sqlParams.project_id = params.projectId;
    }
    if (params.mediaTypePrefix && params.mediaTypePrefix.trim()) {
      const cleanedPrefix = params.mediaTypePrefix.trim().toLowerCase().replace(/[%_\\]/g, "");
      if (cleanedPrefix) {
        clauses.push("LOWER(media_type) LIKE :media_prefix");
        sqlParams.media_prefix = `${cleanedPrefix}%`;
      }
    }
    const rows = await this.db.queryAll<{
      artifact_id: string;
      sha256: string;
      media_type: string;
      size_bytes: number;
      filename: string;
      org_id: string;
      project_id: string | null;
      uploaded_by: string;
      created_at: string;
    }>(
      `SELECT artifact_id, sha256, media_type, size_bytes, filename, org_id, project_id, uploaded_by, created_at
       FROM core_artifacts
       WHERE ${clauses.join(" AND ")}
       ORDER BY created_at DESC, artifact_id DESC
       LIMIT :limit OFFSET :offset`,
      sqlParams,
    );
    return rows.map((row) => ({
      artifact_id: row.artifact_id,
      sha256: row.sha256,
      media_type: row.media_type,
      size_bytes: Number(row.size_bytes),
      filename: row.filename,
      org_id: row.org_id,
      project_id: row.project_id ?? null,
      uploaded_by: row.uploaded_by,
      created_at: row.created_at,
    }));
  }

  async readBytes(artifactId: string): Promise<Uint8Array> {
    if (this.past && !(await this.getMeta(artifactId))) {
      throw new OperationError("artifact_not_found", "Artifact unavailable.", { statusCode: 404 });
    }
    const row = await this.db.queryOne<{ storage_rel_path: string; sha256: string }>(
      "SELECT storage_rel_path, sha256 FROM core_artifacts WHERE artifact_id = :id",
      { id: artifactId },
    );
    if (!row) {
      throw new OperationError("artifact_not_found", `Artifact '${artifactId}' not found.`, {
        statusCode: 404,
      });
    }
    const blobPath = join(this.blobsDir, row.storage_rel_path);
    const raw = new Uint8Array(readFileSync(blobPath));
    const actual = `sha256:${createHash("sha256").update(raw).digest("hex")}`;
    if (actual !== row.sha256) {
      throw new OperationError("artifact_corrupted", "Artifact SHA-256 verification failed.", {
        statusCode: 500,
      });
    }
    return raw;
  }
}

export class AuditEventStore implements AuditEventHostAPI {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async emit(params: AuditEventEmitParams): Promise<Record<string, unknown>> {
    const eventId = newUlidId("evt");
    const now = utcNowIso();
    await this.db.execute(
      `INSERT INTO core_audit_events
        (event_id, event_type, actor_id, resource_domain, org_id, project_id, operation_id, payload_json, created_at)
       VALUES
        (:event_id, :event_type, :actor_id, :resource_domain, :org_id, :project_id, :operation_id, :payload_json, :created_at)`,
      {
        event_id: eventId,
        event_type: params.eventType,
        actor_id: params.actorId,
        resource_domain: params.resourceDomain,
        org_id: params.orgId ?? null,
        project_id: params.projectId ?? null,
        operation_id: params.operationId ?? null,
        payload_json: JSON.stringify(params.payload),
        created_at: now,
      },
    );
    return { event_id: eventId, event_type: params.eventType, created_at: now };
  }
}

const STRING_LITERAL_RE = /'(?:''|[^'])*'/g;
const FORBIDDEN_RUNTIME_SQL_RE =
  /\b(?:ATTACH|DETACH|PRAGMA|COPY|GRANT|REVOKE|VACUUM|ALTER\s+SYSTEM|SET\s+ROLE|SET\s+SESSION)\b/i;
const FORBIDDEN_CATALOG_RE =
  /\b(?:sqlite_master|sqlite_schema|sqlite_temp_master|pg_catalog|information_schema|core_[a-zA-Z0-9_]*)\b|\bpublic\s*\./i;
const PLUGIN_IDENT_RE = /\b(plugin_[a-zA-Z0-9_]+)\b/gi;
const TABLE_TOKEN_RE = /\{\{table:([a-z][a-z0-9_]{0,62})\}\}/g;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function validateAndTranslatePluginRuntimeSql(
  pluginSchema: string,
  sql: string,
  dialect: SqlDialect,
): string {
  let raw = sql.trim();
  if (raw.endsWith(";")) {
    raw = raw.slice(0, -1).trim();
  }
  if (!raw) {
    throw new OperationError("invalid_plugin_sql", "Empty SQL statement.", { statusCode: 400 });
  }

  const skeleton = raw.replace(STRING_LITERAL_RE, "''");
  if (skeleton.includes(";")) {
    throw new OperationError(
      "storage_isolation_violation",
      `Multi-statement SQL is forbidden in isolated plugin storage (${pluginSchema}).`,
      { statusCode: 403 },
    );
  }
  if (FORBIDDEN_RUNTIME_SQL_RE.test(skeleton)) {
    throw new OperationError(
      "storage_isolation_violation",
      `Forbidden administrative SQL keyword in isolated plugin storage (${pluginSchema}).`,
      { statusCode: 403 },
    );
  }
  if (FORBIDDEN_CATALOG_RE.test(skeleton) || /'\s*(?:core_|sqlite_|pg_|plugin_)[a-z0-9_]+'/i.test(raw)) {
    throw new OperationError(
      "storage_isolation_violation",
      `Cross-schema access to core/system catalogs is forbidden (${pluginSchema}).`,
      { statusCode: 403 },
    );
  }

  const cleanedForIdent = skeleton.replace(TABLE_TOKEN_RE, " ");
  for (const m of cleanedForIdent.matchAll(PLUGIN_IDENT_RE)) {
    const ident = m[1]!.toLowerCase();
    if (ident !== pluginSchema && !ident.startsWith(`${pluginSchema}__`)) {
      throw new OperationError(
        "storage_isolation_violation",
        `Plugin schema '${pluginSchema}' cannot reference foreign plugin identifier '${ident}'.`,
        { statusCode: 403 },
      );
    }
  }

  let rendered = raw.replace(TABLE_TOKEN_RE, (_full, tname: string) =>
    dialect === "postgresql" ? `"${pluginSchema}"."${tname}"` : `"${pluginSchema}__${tname}"`,
  );
  if (dialect !== "postgresql") {
    const qualRe = new RegExp(
      `(?:"${escapeRegExp(pluginSchema)}"|${escapeRegExp(pluginSchema)})\\."?([a-zA-Z0-9_]+)"?`,
      "g",
    );
    rendered = rendered.replace(qualRe, `"${pluginSchema}__$1"`);
  }
  return rendered;
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: string })?.code ?? "";
  return (
    code === "23505" ||
    code === "SQLITE_CONSTRAINT_UNIQUE" ||
    code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
    /unique constraint|duplicate key/i.test(msg)
  );
}

export class ScopedPluginStorage implements IsolatedPluginStorageAPI {
  private readonly db: Database;
  public readonly pluginSchema: string;

  constructor(db: Database, pluginSchema: string, private readonly past?: HistoricalScope) {
    if (!PLUGIN_SCHEMA_RE.test(pluginSchema)) {
      throw new Error(`Invalid plugin schema '${pluginSchema}'`);
    }
    this.db = db;
    this.pluginSchema = pluginSchema;
  }

  async queryRows(
    sql: string,
    params?: Record<string, unknown>,
  ): Promise<Array<Record<string, unknown>>> {
    const safeSql = validateAndTranslatePluginRuntimeSql(
      this.pluginSchema,
      sql,
      this.db.dialect,
    );
    if (this.past) return queryAt(this.db, this.pluginSchema, this.past, safeSql, params);
    return this.db.queryAll(safeSql, params);
  }

  async executeSql(sql: string, params?: Record<string, unknown>): Promise<number> {
    if (this.past) throw new OperationError("history_read_only", "Historical data is read-only.", { statusCode: 403 });
    const safeSql = validateAndTranslatePluginRuntimeSql(
      this.pluginSchema,
      sql,
      this.db.dialect,
    );
    try {
      return await this.db.execute(safeSql, params);
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new OperationError(
          "revision_conflict",
          "Concurrent write conflict. Refresh and retry.",
          { statusCode: 409 },
        );
      }
      throw err;
    }
  }

  async transaction<T>(fn: (tx: PluginStorageTx) => Promise<T>): Promise<T> {
    if (this.past) return fn({ queryRows: this.queryRows.bind(this), executeSql: this.executeSql.bind(this) });
    try {
      return await this.db.transaction(async (sqlTx) => {
        const wrapped: PluginStorageTx = {
          queryRows: async (sql, params) => {
            const safeSql = validateAndTranslatePluginRuntimeSql(
              this.pluginSchema,
              sql,
              sqlTx.dialect,
            );
            return sqlTx.queryAll(safeSql, params);
          },
          executeSql: async (sql, params) => {
            const safeSql = validateAndTranslatePluginRuntimeSql(
              this.pluginSchema,
              sql,
              sqlTx.dialect,
            );
            return sqlTx.execute(safeSql, params);
          },
        };
        return fn(wrapped);
      });
    } catch (err) {
      if (err instanceof OperationError) throw err;
      if (isUniqueConstraintError(err)) {
        throw new OperationError(
          "revision_conflict",
          "Concurrent update conflict. Refresh and retry.",
          { statusCode: 409 },
        );
      }
      throw err;
    }
  }

  async putDocument(
    collection: string,
    docId: string,
    document: Record<string, unknown>,
    scope?: { orgId?: string | null; projectId?: string | null; expectedRevision?: number },
  ): Promise<Record<string, unknown>> {
    if (scope?.expectedRevision !== undefined) {
      if (!scope.orgId || !scope.projectId || document.revision !== scope.expectedRevision + 1)
        throw new OperationError("invalid_input", "Expected the next project document revision.", { statusCode: 422 });
      await this.compareAndSet(collection, docId, document, {
        orgId: scope.orgId, projectId: scope.projectId, expectedRevision: scope.expectedRevision,
      });
      return document;
    }
    const now = utcNowIso();
    await this.executeSql(
      `INSERT INTO {{table:documents}}
        (id, collection, doc_id, org_id, project_id, document_json, created_at, updated_at)
       VALUES
        (:id, :collection, :doc_id, :org_id, :project_id, :document_json, :created_at, :updated_at)
       ON CONFLICT (collection, doc_id) DO UPDATE
       SET document_json = EXCLUDED.document_json, updated_at = EXCLUDED.updated_at`,
      {
        id: newUlidId("pdoc"),
        collection,
        doc_id: docId,
        org_id: scope?.orgId ?? null,
        project_id: scope?.projectId ?? null,
        document_json: JSON.stringify(document),
        created_at: now,
        updated_at: now,
      },
    );
    return document;
  }

  async compareAndSet(
    collection: string,
    docId: string,
    document: Record<string, unknown>,
    options: { expectedRevision: number; orgId: string; projectId: string | null },
  ): Promise<void> {
    if (document.revision !== options.expectedRevision + 1) {
      throw new Error("Expected a single revision increment");
    }
    const ts = utcNowIso();
    const body = JSON.stringify(document);
    const conflict = new OperationError(
      "revision_conflict",
      "Changes detected. Refresh and retry.",
      { statusCode: 409 },
    );

    await this.transaction(async (tx) => {
      if (options.expectedRevision === 0) {
        const inserted = await tx.executeSql(
          `INSERT INTO {{table:documents}}
            (id, collection, doc_id, org_id, project_id, document_json, created_at, updated_at)
           VALUES (:id, :collection, :doc_id, :org, :project, :body, :ts, :ts)
           ON CONFLICT (collection, doc_id) DO NOTHING`,
          {
            id: newUlidId("pdoc"),
            collection,
            doc_id: docId,
            org: options.orgId,
            project: options.projectId,
            body,
            ts,
          },
        );
        if (inserted !== 1) throw conflict;
      } else {
        const projClause =
          options.projectId === null ? "project_id IS NULL" : "project_id = :project";
        const rows = await tx.queryRows(
          `SELECT document_json FROM {{table:documents}}
           WHERE collection = :collection AND doc_id = :doc_id AND org_id = :org AND ${projClause}`,
          {
            collection,
            doc_id: docId,
            org: options.orgId,
            project: options.projectId,
          },
        );
        if (rows.length === 0) throw conflict;
        const curr = JSON.parse(String(rows[0]!.document_json)) as Record<string, unknown>;
        if (curr.revision !== options.expectedRevision) throw conflict;
        const updated = await tx.executeSql(
          `UPDATE {{table:documents}} SET document_json = :body, updated_at = :ts
           WHERE collection = :collection AND doc_id = :doc_id AND org_id = :org AND ${projClause}
           AND document_json = :old`,
          {
            collection,
            doc_id: docId,
            org: options.orgId,
            project: options.projectId,
            body,
            ts,
            old: rows[0]!.document_json,
          },
        );
        if (updated !== 1) throw conflict;
      }
    });
  }

  async getDocument(collection: string, docId: string): Promise<Record<string, unknown> | null> {
    const rows = await this.queryRows(
      "SELECT document_json FROM {{table:documents}} WHERE collection = :collection AND doc_id = :doc_id",
      { collection, doc_id: docId },
    );
    if (rows.length === 0) return null;
    return JSON.parse(String(rows[0]!.document_json)) as Record<string, unknown>;
  }

  async listDocuments(
    collection: string,
    options?: { projectId?: string | null; limit?: number },
  ): Promise<Array<Record<string, unknown>>> {
    const limit = options?.limit ?? 100;
    const rows =
      options?.projectId !== undefined && options.projectId !== null
        ? await this.queryRows(
            `SELECT document_json FROM {{table:documents}}
             WHERE collection = :collection AND project_id = :project_id
             ORDER BY created_at DESC LIMIT :limit`,
            { collection, project_id: options.projectId, limit },
          )
        : await this.queryRows(
            `SELECT document_json FROM {{table:documents}}
             WHERE collection = :collection
             ORDER BY created_at DESC LIMIT :limit`,
            { collection, limit },
          );
    return rows.map((r) => JSON.parse(String(r.document_json)) as Record<string, unknown>);
  }
}

export class CoreReadAdapter implements CoreReadHostAPI {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async getRole(orgId: string, actorId: string): Promise<string | null> {
    const row = await this.db.queryOne<{ role: string }>(
      ACTIVE_ROLE_BY_EMAIL,
      { org_id: orgId, email: actorId },
    );
    return row ? String(row.role) : null;
  }

  async getProtocol(
    projectId: string,
    protocolId: string,
    version: string,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne<{ ir_json: string }>(
      `SELECT ir_json FROM core_protocol_versions
       WHERE project_id = :project_id AND protocol_id = :protocol_id AND version = :version`,
      { project_id: projectId, protocol_id: protocolId, version },
    );
    return row ? (JSON.parse(row.ir_json) as Record<string, unknown>) : null;
  }

  async getRecord(
    projectId: string,
    recordId: string,
    revision?: number | null,
  ): Promise<Record<string, unknown> | null> {
    const row =
      revision !== undefined && revision !== null
        ? await this.db.queryOne<{
            record_id: string;
            revision: number;
            revision_digest: string;
            protocol_id: string;
            protocol_version: string;
            lifecycle_state: string;
            envelope_json: string;
          }>(
            `SELECT record_id, revision, revision_digest, protocol_id, protocol_version, lifecycle_state, envelope_json
             FROM core_record_revisions
             WHERE project_id = :project_id AND record_id = :record_id AND revision = :rev
             LIMIT 1`,
            { project_id: projectId, record_id: recordId, rev: revision },
          )
        : await this.db.queryOne<{
            record_id: string;
            revision: number;
            revision_digest: string;
            protocol_id: string;
            protocol_version: string;
            lifecycle_state: string;
            envelope_json: string;
          }>(
            `SELECT record_id, revision, revision_digest, protocol_id, protocol_version, lifecycle_state, envelope_json
             FROM core_record_revisions
             WHERE project_id = :project_id AND record_id = :record_id
             ORDER BY revision DESC LIMIT 1`,
            { project_id: projectId, record_id: recordId },
          );
    if (!row) return null;
    const env = JSON.parse(row.envelope_json) as Record<string, unknown>;
    return {
      record_id: row.record_id,
      revision: Number(row.revision),
      digest: row.revision_digest,
      protocol_id: row.protocol_id,
      version: row.protocol_version,
      ir_digest: (env.protocol_ref as Record<string, unknown>).ir_digest,
      state: row.lifecycle_state,
      data: env.data,
      derived: env.derived ?? {},
    };
  }

  async getProject(projectId: string): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne<{
      id: string;
      org_id: string;
      slug: string;
      name: string;
      description: string;
      direct_risk_ceiling: string;
      created_at: string;
    }>("SELECT * FROM core_projects WHERE id = :id", { id: projectId });
    return row ?? null;
  }

  async getSnapshot(projectId: string, snapshotId: string): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne<{
      snapshot_id: string;
      org_id: string;
      project_id: string;
      protocol_id: string;
      snapshot_digest: string;
      items_json: string;
      created_by: string;
      created_at: string;
    }>("SELECT * FROM core_snapshots WHERE snapshot_id = :sid AND project_id = :pid", {
      sid: snapshotId,
      pid: projectId,
    });
    if (!row) return null;
    return {
      snapshot_id: row.snapshot_id,
      org_id: row.org_id,
      project_id: row.project_id,
      protocol_id: row.protocol_id,
      snapshot_digest: row.snapshot_digest,
      items: JSON.parse(row.items_json),
      created_by: row.created_by,
      created_at: row.created_at,
    };
  }
}

const EMPTY_EXTENSIONS: ExtensionRegistryAPI = { list: () => [] };
const UNAVAILABLE_BRIDGE: PluginBridgeAPI = {
  query: async (opId) => {
    throw new OperationError(
      "plugin_bridge_unavailable",
      `Plugin bridge unavailable for '${opId}'.`,
      { statusCode: 500 },
    );
  },
  execute: async (opId) => {
    throw new OperationError(
      "plugin_bridge_unavailable",
      `Plugin bridge unavailable for '${opId}'.`,
      { statusCode: 500 },
    );
  },
};

export class HostAdapterImpl implements HostAdapter {
  public readonly artifacts: LocalArtifactStore;
  public readonly events: AuditEventStore;
  public readonly storage: ScopedPluginStorage;
  public readonly coreRead: CoreReadHostAPI;
  public readonly worker: PythonWorkerExecutor;
  public readonly tsSandbox: TsSandboxExecutor | null;
  public readonly extensions: ExtensionRegistryAPI;
  public readonly plugins: PluginBridgeAPI = UNAVAILABLE_BRIDGE;
  public readonly projectSecrets: ProjectSecretsReadAPI | null;
  public readonly loopbackMcp: LoopbackMcpIssuerAPI | null;
  private readonly typeRegistryGetter?: () => TypeRegistry;

  constructor(opts: {
    artifacts: LocalArtifactStore;
    events: AuditEventStore;
    storage: ScopedPluginStorage;
    coreRead: CoreReadHostAPI;
    worker: PythonWorkerExecutor;
    tsSandbox?: TsSandboxExecutor | null;
    typeRegistryGetter?: () => TypeRegistry;
    extensionsView?: ExtensionRegistryAPI;
    projectSecrets?: ProjectSecretsReadAPI | null;
    loopbackMcp?: LoopbackMcpIssuerAPI | null;
  }) {
    this.artifacts = opts.artifacts;
    this.events = opts.events;
    this.storage = opts.storage;
    this.coreRead = opts.coreRead;
    this.worker = opts.worker;
    this.tsSandbox = opts.tsSandbox ?? null;
    this.typeRegistryGetter = opts.typeRegistryGetter;
    this.extensions = opts.extensionsView ?? EMPTY_EXTENSIONS;
    this.projectSecrets = opts.projectSecrets ?? null;
    this.loopbackMcp = opts.loopbackMcp ?? null;
  }

  get typeRegistry(): TypeRegistry {
    return this.typeRegistryGetter ? this.typeRegistryGetter() : new TypeRegistry();
  }
}

// Never persist a capability returned once to the issuer (including nested agent grants).
function persistedResult(payload: unknown): string {
  return JSON.stringify(payload, (field, value: unknown) => {
    if (typeof value === "string" && (
      (field === "bearer_token" && value.startsWith("aira2_")) ||
      (field === "deep_link" && /[?&]pass=/.test(value))
    )) return undefined;
    return value;
  });
}

export class SqlOperationStore implements OperationStore {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  private static rowToDict(row: Record<string, unknown>): Record<string, unknown> {
    return {
      operation_id: row.operation_id,
      operation_spec_id: row.operation_spec_id,
      plugin_id: row.plugin_id,
      resource_domain: row.resource_domain,
      risk_level: row.risk_level,
      org_id: row.org_id,
      project_id: row.project_id ?? null,
      actor_id: row.actor_id,
      source_channel: row.source_channel,
      request_key: row.request_key ?? null,
      status: row.status,
      bound_digest: row.bound_digest,
      preview_summary: row.preview_summary,
      preview_diff: JSON.parse(String(row.preview_diff_json || "{}")),
      preview_details: JSON.parse(String(row.preview_details_json || "{}")),
      prepared_payload: row.prepared_payload_json
        ? JSON.parse(String(row.prepared_payload_json))
        : null,
      input_payload: JSON.parse(String(row.input_payload_json || "{}")),
      result_payload: row.result_payload_json
        ? JSON.parse(String(row.result_payload_json))
        : null,
      created_at: row.created_at,
      expires_at: row.expires_at,
      decided_by: row.decided_by ?? null,
      decided_at: row.decided_at ?? null,
      decision_note: row.decision_note ?? null,
      executed_at: row.executed_at ?? null,
    };
  }

  async redactIssuedCredentials(): Promise<void> {
    const rows = await this.db.queryAll<{ operation_id: string; result_payload_json: string }>(
      `SELECT operation_id, result_payload_json FROM core_operations
       WHERE operation_spec_id IN ('capabilities.issue_handoff', 'capabilities.request_jit', 'projects.upsert_principal')
         AND (result_payload_json LIKE '%"bearer_token"%' OR result_payload_json LIKE '%pass=%')`,
    );
    for (const row of rows) {
      const safe = persistedResult(JSON.parse(row.result_payload_json));
      await this.db.execute("UPDATE core_operations SET result_payload_json = :safe WHERE operation_id = :id AND result_payload_json = :old",
        { id: row.operation_id, safe, old: row.result_payload_json });
    }
  }

  transaction<T>(run: () => Promise<T>): Promise<T> {
    return this.db.transaction(run);
  }

  afterCommit(effect: () => void | Promise<void>): void {
    this.db.afterCommit(effect);
  }

  async claimRequest(scope: RequestScope, inputDigest: string, operationId: string): Promise<boolean> {
    const inserted = await this.db.execute(
      `INSERT INTO core_operation_claims (scope_digest, input_digest, operation_id)
       VALUES (:scope, :digest, :id) ON CONFLICT (scope_digest) DO NOTHING`,
      { scope: sha256Jcs(scope), digest: inputDigest, id: operationId },
    );
    return inserted === 1;
  }

  async findRequest(scope: RequestScope) {
    // Older tickets have no claim. Honor their original caller, project
    // (including org-level NULL), and recorded input on upgrade.
    const project = scope.projectId === null ? "o.project_id IS NULL" : "o.project_id = :project";
    const rows = await this.db.queryAll(
      `SELECT o.*, c.input_digest FROM core_operations o
       LEFT JOIN core_operation_claims c ON c.operation_id = o.operation_id
       WHERE o.org_id = :org AND o.operation_spec_id = :spec AND o.request_key = :key
         AND o.actor_id = :actor AND ${project}
         AND (c.scope_digest = :scope OR c.scope_digest IS NULL)
       ORDER BY CASE WHEN c.input_digest IS NOT NULL THEN 0 WHEN o.status = 'executed' THEN 1 ELSE 2 END,
                o.created_at DESC, o.operation_id DESC`,
      {
        org: scope.orgId, project: scope.projectId, spec: scope.operationSpecId,
        key: scope.requestKey, actor: scope.actorId, scope: sha256Jcs(scope),
      },
    );
    for (const row of rows) {
      const ticket = SqlOperationStore.rowToDict(row);
      const details = ticket.preview_details as Record<string, unknown>;
      const provenance = details._provenance as Record<string, unknown> | undefined;
      if (!row.input_digest && String(provenance?.token_id ?? "") !== scope.tokenId) continue;
      return { ticket, inputDigest: String(row.input_digest ?? sha256Jcs(ticket.input_payload)) };
    }
    return null;
  }

  async saveOperation(record: Record<string, unknown>): Promise<Record<string, unknown>> {
    await this.db.execute(
      `INSERT INTO core_operations
        (operation_id, operation_spec_id, plugin_id, resource_domain, risk_level, org_id, project_id,
         actor_id, source_channel, request_key, status, bound_digest, preview_summary,
         preview_diff_json, preview_details_json, prepared_payload_json, input_payload_json,
         result_payload_json, created_at, expires_at, decided_by, decided_at, decision_note, executed_at)
       VALUES
        (:operation_id, :operation_spec_id, :plugin_id, :resource_domain, :risk_level, :org_id, :project_id,
         :actor_id, :source_channel, :request_key, :status, :bound_digest, :preview_summary,
         :preview_diff_json, :preview_details_json, :prepared_payload_json, :input_payload_json,
         :result_payload_json, :created_at, :expires_at, :decided_by, :decided_at, :decision_note, :executed_at)`,
      {
        operation_id: record.operation_id,
        operation_spec_id: record.operation_spec_id,
        plugin_id: record.plugin_id,
        resource_domain: record.resource_domain,
        risk_level: record.risk_level,
        org_id: record.org_id,
        project_id: record.project_id ?? null,
        actor_id: record.actor_id,
        source_channel: record.source_channel,
        request_key: record.request_key ?? null,
        status: record.status,
        bound_digest: record.bound_digest,
        preview_summary: record.preview_summary ?? "",
        preview_diff_json: JSON.stringify(record.preview_diff ?? {}),
        preview_details_json: JSON.stringify(record.preview_details ?? {}),
        prepared_payload_json:
          record.prepared_payload !== undefined && record.prepared_payload !== null
            ? JSON.stringify(record.prepared_payload)
            : null,
        input_payload_json: JSON.stringify(record.input_payload ?? {}),
        result_payload_json:
          record.result_payload !== undefined && record.result_payload !== null
            ? persistedResult(record.result_payload)
            : null,
        created_at: record.created_at,
        expires_at: record.expires_at,
        decided_by: record.decided_by ?? null,
        decided_at: record.decided_at ?? null,
        decision_note: record.decision_note ?? null,
        executed_at: record.executed_at ?? null,
      },
    );
    await notifyOperation(this.db, record);
    return record;
  }

  async getOperation(operationId: string, forUpdate = false): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne(
      "SELECT * FROM core_operations WHERE operation_id = :id" +
        (forUpdate && this.db.dialect === "postgresql" ? " FOR UPDATE" : ""),
      { id: operationId },
    );
    return row ? SqlOperationStore.rowToDict(row) : null;
  }

  async updateOperation(
    operationId: string,
    patch: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const sets: string[] = [];
    const params: Record<string, unknown> = { id: operationId };
    for (const key of [
      "status",
      "bound_digest",
      "preview_summary",
      "expires_at",
      "decided_by",
      "decided_at",
      "decision_note",
      "executed_at",
    ]) {
      if (key in patch) {
        sets.push(`${key} = :${key}`);
        params[key] = patch[key] ?? null;
      }
    }
    if ("preview_diff" in patch) {
      sets.push("preview_diff_json = :preview_diff_json");
      params.preview_diff_json = JSON.stringify(patch.preview_diff ?? {});
    }
    if ("result_payload" in patch) {
      sets.push("result_payload_json = :result_payload_json");
      params.result_payload_json =
        patch.result_payload !== null && patch.result_payload !== undefined
          ? persistedResult(patch.result_payload)
          : null;
    }
    if ("prepared_payload" in patch) {
      sets.push("prepared_payload_json = :prepared_payload_json");
      params.prepared_payload_json =
        patch.prepared_payload !== null && patch.prepared_payload !== undefined
          ? JSON.stringify(patch.prepared_payload)
          : null;
    }
    if ("preview_details" in patch) {
      sets.push("preview_details_json = :preview_details_json");
      params.preview_details_json = JSON.stringify(patch.preview_details ?? {});
    }
    if (sets.length > 0) {
      const changed = await this.db.execute(
        `UPDATE core_operations SET ${sets.join(", ")} WHERE operation_id = :id`,
        params,
      );
      if (changed === 0) {
        throw new OperationError("operation_not_found", `Operation '${operationId}' not found.`, {
          statusCode: 404,
        });
      }
    }
    const updated = await this.getOperation(operationId);
    if (!updated) {
      throw new OperationError("operation_not_found", `Operation '${operationId}' not found.`, {
        statusCode: 404,
      });
    }
    if ("status" in patch || "preview_details" in patch) await notifyOperation(this.db, updated, true);
    return updated;
  }

  async listOperations(filters?: {
    status?: string | null;
    orgId?: string | null;
    projectId?: string | null;
  }): Promise<Array<Record<string, unknown>>> {
    const clauses: string[] = [];
    const params: Record<string, unknown> = {};
    if (filters?.status) {
      clauses.push("status = :status");
      params.status = filters.status;
    }
    if (filters?.orgId) {
      clauses.push("org_id = :org_id");
      params.org_id = filters.orgId;
    }
    if (filters?.projectId) {
      clauses.push("project_id = :project_id");
      params.project_id = filters.projectId;
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = await this.db.queryAll(
      `SELECT * FROM core_operations ${where} ORDER BY created_at DESC`,
      params,
    );
    return rows.map((r) => SqlOperationStore.rowToDict(r));
  }
}

export class ProjectSecretStore {
  private readonly db: Database;
  private readonly masterKeys: readonly [Buffer, ...Buffer[]];

  constructor(db: Database, storageDir: string) {
    this.db = db;
    this.masterKeys = ProjectSecretStore.loadOrInitMasterKeys(storageDir);
  }

  /** Offline recovery check. A fingerprint alone cannot detect a wrong key
   * supplied at capture time. Never log or return the decrypted values. */
  async verifyStoredSecrets(): Promise<void> {
    for (const row of await this.db.queryAll<{ ciphertext: string }>(
      "SELECT ciphertext FROM core_project_secrets",
    )) this.decrypt(row.ciphertext);
    for (const row of await this.db.queryAll<{ id: string; user_id: string; plugin_id: string; ciphertext: string }>(
      "SELECT id,user_id,plugin_id,ciphertext FROM core_account_credentials",
    )) this.decrypt(row.ciphertext, JSON.stringify([row.user_id, row.plugin_id, row.id]));
  }

  private static loadOrInitMasterKeys(storageDir: string): [Buffer, ...Buffer[]] {
    const envKey = (process.env.AIRALOGY_SECRET_KEY ?? "").trim();
    if (envKey) {
      return [createHash("sha256").update(envKey, "utf8").digest()];
    }
    mkdirSync(storageDir, { recursive: true });
    const keyFile = join(storageDir, ".secret_master.key");
    if (existsSync(keyFile)) {
      const raw = readFileSync(keyFile);
      if (raw.byteLength < 32) {
        throw new OperationError("secret_corrupted", "Invalid secret key file.", { statusCode: 500 });
      }
      const current = createHash("sha256").update(raw).digest();
      // Older installations used the raw 32 bytes on the very first launch only.
      return raw.byteLength === 32 ? [current, raw] : [current];
    }
    const generated = randomBytes(32);
    writeFileSync(keyFile, generated, { mode: 0o600, flag: "wx" });
    return [createHash("sha256").update(generated).digest()];
  }

  private encrypt(plaintext: string, accountBinding?: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.masterKeys[0], iv);
    if (accountBinding) cipher.setAAD(Buffer.from(accountBinding));
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `gcm1:${iv.toString("base64url")}:${ct.toString("base64url")}:${tag.toString("base64url")}`;
  }

  private decrypt(token: string, accountBinding?: string): string {
    const parts = token.split(":");
    if (parts.length !== 4 || parts[0] !== "gcm1") {
      throw new OperationError("secret_corrupted", "Stored secret envelope is malformed.", {
        statusCode: 500,
      });
    }
    const iv = Buffer.from(parts[1]!, "base64url");
    const ct = Buffer.from(parts[2]!, "base64url");
    const tag = Buffer.from(parts[3]!, "base64url");
    if (iv.length === 12 && tag.length === 16) {
      for (const key of this.masterKeys) {
        try {
          const decipher = createDecipheriv("aes-256-gcm", key, iv);
          if (accountBinding) decipher.setAAD(Buffer.from(accountBinding));
          decipher.setAuthTag(tag);
          return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
        } catch {
          // Only authenticated plaintext is returned, including for legacy entries.
        }
      }
    }
    throw new OperationError("secret_corrupted", "Stored secret authentication check failed.", {
      statusCode: 500,
    });
  }

  private static maskValue(value: string): string {
    return value.length >= 12 ? `••••${value.slice(-4)}` : "••••••••";
  }

  // Personal keys never enter the project/org secret resolver. Changing owners or
  // provider bindings also invalidates the authenticated encryption envelope.
  async listAccountKeys(userId: string) {
    return this.db.queryAll(
      `SELECT id, plugin_id, provider, masked_preview, created_at FROM core_account_credentials
       WHERE user_id = :uid ORDER BY provider`, { uid: userId },
    );
  }

  async saveAccountKey(userId: string, pluginId: string, provider: string, key: string) {
    const item = {
      id: newUlidId("cred"), plugin_id: pluginId, provider,
      masked_preview: ProjectSecretStore.maskValue(key), created_at: utcNowIso(),
    };
    const ciphertext = this.encrypt(key, JSON.stringify([userId, pluginId, item.id]));
    const count = await this.db.execute(
      `INSERT INTO core_account_credentials (id, user_id, plugin_id, provider, ciphertext, masked_preview, created_at)
       VALUES (:id, :uid, :plugin_id, :provider, :ciphertext, :masked_preview, :created_at)
       ON CONFLICT (user_id, plugin_id) DO NOTHING`,
      { ...item, uid: userId, ciphertext },
    );
    if (!count) throw new OperationError("key_exists", "You already have a saved key. Remove it in Personal Settings before adding another.", { statusCode: 409 });
    return item;
  }

  async readAccountKey(userId: string, id: string, pluginId: string) {
    const row = await this.db.queryOne<{ ciphertext: string }>(
      "SELECT ciphertext FROM core_account_credentials WHERE user_id = :uid AND id = :id AND plugin_id = :plugin",
      { uid: userId, id, plugin: pluginId },
    );
    if (!row) throw new OperationError("key_missing", "Saved key not found.", { statusCode: 404 });
    return this.decrypt(row.ciphertext, JSON.stringify([userId, pluginId, id]));
  }

  async removeAccountKey(userId: string, id: string) {
    const count = await this.db.execute(
      "DELETE FROM core_account_credentials WHERE user_id = :uid AND id = :id", { uid: userId, id },
    );
    if (!count) throw new OperationError("key_missing", "Saved key not found.", { statusCode: 404 });
  }

  async setSecret(params: {
    orgId: string;
    projectId: string;
    secretKey: string;
    value: string;
    updatedBy: string;
  }): Promise<Record<string, unknown>> {
    const key = params.secretKey.trim();
    if (!SECRET_KEY_RE.test(key)) {
      throw new OperationError(
        "invalid_secret_key",
        `Secret key '${params.secretKey}' must match ^[A-Z][A-Z0-9_]{1,63}$ (e.g. LLM_API_KEY).`,
        { statusCode: 422 },
      );
    }
    const now = utcNowIso();
    const encrypted = this.encrypt(params.value);
    const masked = ProjectSecretStore.maskValue(params.value);

    await this.db.execute(
      `INSERT INTO core_project_secrets
        (id, org_id, project_id, secret_key, ciphertext, masked_preview, updated_by, updated_at)
       VALUES
        (:id, :org_id, :project_id, :secret_key, :ciphertext, :masked_preview, :updated_by, :updated_at)
       ON CONFLICT (project_id, secret_key) DO UPDATE
       SET ciphertext = EXCLUDED.ciphertext,
           masked_preview = EXCLUDED.masked_preview,
           updated_by = EXCLUDED.updated_by,
           updated_at = EXCLUDED.updated_at`,
      {
        id: newUlidId("sec"),
        org_id: params.orgId,
        project_id: params.projectId,
        secret_key: key,
        ciphertext: encrypted,
        masked_preview: masked,
        updated_by: params.updatedBy,
        updated_at: now,
      },
    );

    return {
      project_id: params.projectId,
      secret_key: key,
      masked_preview: masked,
      updated_by: params.updatedBy,
      updated_at: now,
    };
  }

  async listKeys(params: { orgId: string; projectId: string }): Promise<Array<Record<string, unknown>>> {
    return this.db.queryAll(
      `SELECT secret_key, masked_preview, updated_by, updated_at
       FROM core_project_secrets
       WHERE org_id = :org_id AND project_id = :project_id
       ORDER BY secret_key ASC`,
      { org_id: params.orgId, project_id: params.projectId },
    );
  }

  async deleteSecret(params: {
    orgId: string;
    projectId: string;
    secretKey: string;
  }): Promise<boolean> {
    const deleted = await this.db.execute(
      `DELETE FROM core_project_secrets
       WHERE org_id = :org_id AND project_id = :project_id AND secret_key = :secret_key`,
      {
        org_id: params.orgId,
        project_id: params.projectId,
        secret_key: params.secretKey.trim(),
      },
    );
    return deleted > 0;
  }

  static orgScopeKey(orgId: string): string {
    return `__org__:${orgId}`;
  }

  async setOrgSecret(params: {
    orgId: string;
    secretKey: string;
    value: string;
    updatedBy: string;
  }): Promise<Record<string, unknown>> {
    const res = await this.setSecret({
      orgId: params.orgId,
      projectId: ProjectSecretStore.orgScopeKey(params.orgId),
      secretKey: params.secretKey,
      value: params.value,
      updatedBy: params.updatedBy,
    });
    return {
      org_id: params.orgId,
      secret_key: res.secret_key,
      masked_preview: res.masked_preview,
      updated_by: res.updated_by,
      updated_at: res.updated_at,
    };
  }

  async listOrgKeys(params: { orgId: string }): Promise<Array<Record<string, unknown>>> {
    return this.listKeys({
      orgId: params.orgId,
      projectId: ProjectSecretStore.orgScopeKey(params.orgId),
    });
  }

  async deleteOrgSecret(params: { orgId: string; secretKey: string }): Promise<boolean> {
    return this.deleteSecret({
      orgId: params.orgId,
      projectId: ProjectSecretStore.orgScopeKey(params.orgId),
      secretKey: params.secretKey,
    });
  }

  async resolveOrgSecrets(params: { orgId: string }): Promise<Record<string, string>> {
    const scopeId = ProjectSecretStore.orgScopeKey(params.orgId);
    const rows = await this.db.queryAll<{ secret_key: string; ciphertext: string }>(
      `SELECT secret_key, ciphertext FROM core_project_secrets
       WHERE org_id = :org_id AND project_id = :project_id`,
      { org_id: params.orgId, project_id: scopeId },
    );
    const out: Record<string, string> = {};
    for (const r of rows) {
      out[r.secret_key] = this.decrypt(r.ciphertext);
    }
    return out;
  }

  async resolveSecrets(params: {
    orgId: string;
    projectId?: string | null;
  }): Promise<Record<string, string>> {
    const out = await this.resolveOrgSecrets({ orgId: params.orgId });
    const pid = typeof params.projectId === "string" ? params.projectId.trim() : "";
    if (!pid || pid.startsWith("__org__:")) {
      return out;
    }
    const rows = await this.db.queryAll<{ secret_key: string; ciphertext: string }>(
      `SELECT secret_key, ciphertext FROM core_project_secrets
       WHERE org_id = :org_id AND project_id = :project_id`,
      { org_id: params.orgId, project_id: pid },
    );
    for (const r of rows) {
      out[r.secret_key] = this.decrypt(r.ciphertext);
    }
    return out;
  }
}
