/**
 * Thin Platform Core dual-dialect async database layer (PostgreSQL 16 + SQLite).
 *
 * Supports:
 * - PostgreSQL 16 (`pg.Pool`) with native `plugin_<slug>` schema isolation
 * - SQLite (`bun:sqlite` under Bun; `node:sqlite` under Node 22+) with zero native addon builds
 * - Named parameter binding (`:param_name`) safely compiled to `$1` (PG) or `?` (SQLite)
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { finishHistory, installHistory } from "./core/historyStore.js";

export const PLUGIN_SCHEMA_RE = /^plugin_[a-z][a-z0-9_]{1,55}$/;

export type SqlDialect = "postgresql" | "sqlite";

export interface SqlExecutor {
  readonly dialect: SqlDialect;
  queryAll<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: Record<string, unknown>,
  ): Promise<T[]>;
  queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: Record<string, unknown>,
  ): Promise<T | null>;
  execute(sql: string, params?: Record<string, unknown>): Promise<number>;
}

interface SqliteStatementLike {
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes?: number | bigint };
}

interface SqliteDbLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

// bun:sqlite's run().changes includes writes performed by triggers. Revision
// guards compare the number of source rows only. Read it synchronously on
// this same connection before another statement can run.
function executeSqlite(db: SqliteDbLike, text: string, values: unknown[]) {
  const result = db.prepare(text).run(...values);
  if (!result.changes || !/^\s*(?:INSERT|UPDATE|DELETE|REPLACE|WITH)\b/i.test(text)) return 0;
  const [row] = db.prepare("SELECT changes() AS affected").all() as { affected: number | bigint }[];
  return Number(row!.affected);
}

/**
 * Compile named `:param` placeholders into positional `$1, $2` (PG) or `?` (SQLite),
 * skipping single-quoted SQL literals and PostgreSQL `::type` casts.
 */
export function compileNamedSql(
  sql: string,
  params: Record<string, unknown> | undefined,
  dialect: SqlDialect,
): { text: string; values: unknown[] } {
  const p = params ?? {};
  const values: unknown[] = [];
  let out = "";
  let i = 0;
  let inSingle = false;
  let inDouble = false;

  while (i < sql.length) {
    const ch = sql[i]!;
    if (inSingle) {
      out += ch;
      if (ch === "'") {
        if (sql[i + 1] === "'") {
          out += "'";
          i += 2;
          continue;
        }
        inSingle = false;
      }
      i += 1;
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === '"') {
        if (sql[i + 1] === '"') {
          out += '"';
          i += 2;
          continue;
        }
        inDouble = false;
      }
      i += 1;
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === ":") {
      // Skip PostgreSQL `::cast` operator
      if (sql[i + 1] === ":") {
        out += "::";
        i += 2;
        continue;
      }
      const match = /^:([a-zA-Z_][a-zA-Z0-9_]*)/.exec(sql.slice(i));
      if (match) {
        const key = match[1]!;
        let val = Object.prototype.hasOwnProperty.call(p, key) ? p[key] : null;
        if (val === undefined) val = null;
        if (dialect === "sqlite" && typeof val === "boolean") {
          val = val ? 1 : 0;
        }
        values.push(val);
        out += dialect === "postgresql" ? `$${values.length}` : "?";
        i += match[0].length;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return { text: out, values };
}

function normalizeRow<T extends Record<string, unknown>>(row: unknown): T {
  return Object.assign({}, row) as T;
}

const CORE_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS core_organizations (
    id VARCHAR(128) PRIMARY KEY,
    slug VARCHAR(128) NOT NULL UNIQUE,
    name VARCHAR(200) NOT NULL,
    example_intro TEXT,
    created_at VARCHAR(64) NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS core_account_links (
    digest VARCHAR(80) PRIMARY KEY,
    purpose VARCHAR(24) NOT NULL,
    email VARCHAR(200) NOT NULL,
    org_id VARCHAR(128),
    role VARCHAR(32),
    created_by VARCHAR(200) NOT NULL,
    expires_at VARCHAR(64) NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ix_core_links_email ON core_account_links (email, purpose)`,
  `CREATE TABLE IF NOT EXISTS core_users (
    user_id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    email VARCHAR(200) NOT NULL UNIQUE,
    display_name VARCHAR(160) NOT NULL,
    role VARCHAR(32) NOT NULL DEFAULT 'researcher',
    password_hash VARCHAR(256) NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    disabled_at VARCHAR(64)
  )`,
  `CREATE INDEX IF NOT EXISTS ix_core_users_org ON core_users (org_id)`,
  `CREATE TABLE IF NOT EXISTS core_language_preferences (
    user_id VARCHAR(64) PRIMARY KEY REFERENCES core_users(user_id) ON DELETE CASCADE,
    preferences_json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS core_account_credentials (
    id VARCHAR(64) PRIMARY KEY,
    user_id VARCHAR(64) NOT NULL REFERENCES core_users(user_id) ON DELETE CASCADE,
    plugin_id VARCHAR(160) NOT NULL,
    provider VARCHAR(120) NOT NULL,
    ciphertext TEXT NOT NULL,
    masked_preview VARCHAR(32) NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    UNIQUE (user_id, plugin_id)
  )`,
  `CREATE TABLE IF NOT EXISTS core_org_memberships (
    org_id VARCHAR(128) NOT NULL,
    user_id VARCHAR(64) NOT NULL,
    role VARCHAR(32) NOT NULL CHECK (role IN ('admin', 'researcher', 'viewer')),
    created_at VARCHAR(64) NOT NULL,
    disabled_at VARCHAR(64),
    member_name VARCHAR(160),
    PRIMARY KEY (org_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS ix_core_org_memberships_user ON core_org_memberships (user_id)`,
  `CREATE TABLE IF NOT EXISTS core_sessions (
    session_id VARCHAR(64) PRIMARY KEY,
    user_id VARCHAR(64) NOT NULL,
    org_id VARCHAR(128) NOT NULL,
    token_sha256 VARCHAR(80) NOT NULL UNIQUE,
    created_at VARCHAR(64) NOT NULL,
    expires_at VARCHAR(64) NOT NULL,
    revoked_at VARCHAR(64)
  )`,
  `CREATE INDEX IF NOT EXISTS ix_core_sessions_user ON core_sessions (user_id)`,
  `CREATE TABLE IF NOT EXISTS core_projects (
    id VARCHAR(128) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    slug VARCHAR(128) NOT NULL,
    name VARCHAR(200) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    direct_risk_ceiling VARCHAR(32) NOT NULL DEFAULT 'medium',
    visibility VARCHAR(32) NOT NULL DEFAULT 'open',
    restricted_protocols_json TEXT NOT NULL DEFAULT '[]',
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at VARCHAR(64) NOT NULL,
    CONSTRAINT uq_core_projects_org_slug UNIQUE (org_id, slug)
  )`,
  `CREATE INDEX IF NOT EXISTS ix_core_projects_org ON core_projects (org_id)`,
  `CREATE TABLE IF NOT EXISTS core_project_principals (
    id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    principal_id VARCHAR(160) NOT NULL,
    principal_kind VARCHAR(32) NOT NULL DEFAULT 'human',
    display_name VARCHAR(160) NOT NULL DEFAULT '',
    stewardship VARCHAR(32) NOT NULL DEFAULT 'participant',
    lineage_root VARCHAR(128) NOT NULL,
    can_attest_facts_json TEXT NOT NULL DEFAULT '[]',
    domain_overrides_json TEXT NOT NULL DEFAULT '{}',
    direct_risk_ceiling VARCHAR(32) NOT NULL DEFAULT 'medium',
    added_by VARCHAR(160) NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    CONSTRAINT uq_core_proj_principal UNIQUE (project_id, principal_id)
  )`,
  `CREATE INDEX IF NOT EXISTS ix_core_proj_principals_proj ON core_project_principals (project_id)`,
  `CREATE INDEX IF NOT EXISTS ix_core_proj_principals_org_prin ON core_project_principals (org_id, principal_id)`,
  `CREATE TABLE IF NOT EXISTS core_scoped_tokens (
    token_id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    name VARCHAR(160) NOT NULL,
    secret_sha256 VARCHAR(80) NOT NULL UNIQUE,
    grant_json TEXT NOT NULL,
    voucher_kind VARCHAR(32) NOT NULL DEFAULT 'api_token',
    commits_used INTEGER NOT NULL DEFAULT 0,
    created_by VARCHAR(160) NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    revoked_at VARCHAR(64)
  )`,
  `CREATE INDEX IF NOT EXISTS ix_core_tokens_org ON core_scoped_tokens (org_id)`,
  `CREATE TABLE IF NOT EXISTS core_artifacts (
    artifact_id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128),
    sha256 VARCHAR(80) NOT NULL,
    media_type VARCHAR(128) NOT NULL,
    size_bytes INTEGER NOT NULL,
    filename VARCHAR(255) NOT NULL,
    storage_rel_path VARCHAR(512) NOT NULL,
    uploaded_by VARCHAR(160) NOT NULL,
    created_at VARCHAR(64) NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ix_core_artifacts_org ON core_artifacts (org_id)`,
  `CREATE INDEX IF NOT EXISTS ix_core_artifacts_proj ON core_artifacts (org_id, project_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS core_protocol_versions (
    id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    protocol_id VARCHAR(128) NOT NULL,
    version VARCHAR(64) NOT NULL,
    ir_digest VARCHAR(80) NOT NULL,
    ir_json TEXT NOT NULL,
    source_bundle_dir VARCHAR(512) NOT NULL,
    published_by VARCHAR(160) NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    CONSTRAINT uq_core_protocol_ver UNIQUE (project_id, protocol_id, version)
  )`,
  `CREATE INDEX IF NOT EXISTS ix_core_proto_proj ON core_protocol_versions (project_id, protocol_id)`,
  // A reference dataset keeps its published schema, snapshots and revision
  // links, but is not offered as a guide for starting new experiments.
  `CREATE TABLE IF NOT EXISTS core_reference_datasets (
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    protocol_id VARCHAR(128) NOT NULL,
    PRIMARY KEY (org_id, project_id, protocol_id),
    FOREIGN KEY (project_id) REFERENCES core_projects(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS core_record_revisions (
    id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    protocol_id VARCHAR(128) NOT NULL,
    protocol_version VARCHAR(64) NOT NULL,
    record_id VARCHAR(64) NOT NULL,
    revision INTEGER NOT NULL,
    lifecycle_state VARCHAR(32) NOT NULL,
    content_digest VARCHAR(80) NOT NULL,
    revision_digest VARCHAR(80) NOT NULL,
    parent_revision_digest VARCHAR(80),
    envelope_json TEXT NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    CONSTRAINT uq_core_record_rev UNIQUE (project_id, record_id, revision)
  )`,
  `CREATE INDEX IF NOT EXISTS ix_core_rec_proj_proto ON core_record_revisions (project_id, protocol_id)`,
  `CREATE INDEX IF NOT EXISTS ix_core_rec_id ON core_record_revisions (record_id)`,
  `CREATE TABLE IF NOT EXISTS core_snapshots (
    snapshot_id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    protocol_id VARCHAR(128) NOT NULL,
    snapshot_digest VARCHAR(80) NOT NULL,
    items_json TEXT NOT NULL,
    created_by VARCHAR(160) NOT NULL,
    created_at VARCHAR(64) NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS core_auth_limits (
    bucket VARCHAR(64) PRIMARY KEY, hits INTEGER NOT NULL, expires_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS core_replica_config (
    id INTEGER PRIMARY KEY CHECK(id=1), fingerprint TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS core_workspace_streams (
    org_id VARCHAR(128) PRIMARY KEY, seq BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS core_workspace_events (
    org_id VARCHAR(128) NOT NULL, seq BIGINT NOT NULL, message TEXT NOT NULL,
    PRIMARY KEY (org_id,seq)
  )`,
  `CREATE TABLE IF NOT EXISTS core_plugin_generation (
    id INTEGER PRIMARY KEY CHECK(id=1), revision BIGINT NOT NULL
  )`,
  `INSERT INTO core_plugin_generation(id,revision) VALUES (1,0) ON CONFLICT(id) DO NOTHING`,
  `CREATE TABLE IF NOT EXISTS core_operations (
    operation_id VARCHAR(64) PRIMARY KEY,
    operation_spec_id VARCHAR(160) NOT NULL,
    plugin_id VARCHAR(128) NOT NULL,
    resource_domain VARCHAR(140) NOT NULL,
    risk_level VARCHAR(32) NOT NULL,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128),
    actor_id VARCHAR(160) NOT NULL,
    source_channel VARCHAR(32) NOT NULL,
    request_key VARCHAR(160),
    status VARCHAR(32) NOT NULL,
    bound_digest VARCHAR(80) NOT NULL,
    preview_summary TEXT NOT NULL DEFAULT '',
    preview_diff_json TEXT NOT NULL DEFAULT '{}',
    preview_details_json TEXT NOT NULL DEFAULT '{}',
    prepared_payload_json TEXT,
    input_payload_json TEXT NOT NULL DEFAULT '{}',
    result_payload_json TEXT,
    created_at VARCHAR(64) NOT NULL,
    expires_at VARCHAR(64) NOT NULL,
    decided_by VARCHAR(160),
    decided_at VARCHAR(64),
    decision_note TEXT,
    executed_at VARCHAR(64)
  )`,
  `CREATE INDEX IF NOT EXISTS ix_core_ops_status ON core_operations (status)`,
  `CREATE INDEX IF NOT EXISTS ix_core_ops_idem ON core_operations (org_id, operation_spec_id, request_key)`,
  // One claim per caller + command scope. Its row and the ticket it points
  // to become visible in the same transaction, including pending approvals.
  `CREATE TABLE IF NOT EXISTS core_operation_claims (
    scope_digest VARCHAR(80) PRIMARY KEY,
    input_digest VARCHAR(80) NOT NULL,
    operation_id VARCHAR(64) NOT NULL UNIQUE REFERENCES core_operations(operation_id)
      ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
  )`,
  `CREATE TABLE IF NOT EXISTS core_audit_events (
    event_id VARCHAR(64) PRIMARY KEY,
    event_type VARCHAR(160) NOT NULL,
    actor_id VARCHAR(160) NOT NULL,
    resource_domain VARCHAR(140) NOT NULL,
    org_id VARCHAR(128),
    project_id VARCHAR(128),
    operation_id VARCHAR(64),
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at VARCHAR(64) NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ix_core_audit_org ON core_audit_events (org_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS plugin_isolated_documents (
    id VARCHAR(64) PRIMARY KEY,
    plugin_schema VARCHAR(64) NOT NULL,
    collection VARCHAR(64) NOT NULL,
    doc_id VARCHAR(128) NOT NULL,
    org_id VARCHAR(128),
    project_id VARCHAR(128),
    document_json TEXT NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    CONSTRAINT uq_plugin_iso_doc UNIQUE (plugin_schema, collection, doc_id)
  )`,
  `CREATE TABLE IF NOT EXISTS core_remote_jobs (
    job_id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    protocol_id VARCHAR(128) NOT NULL,
    protocol_version VARCHAR(64) NOT NULL,
    record_id VARCHAR(64),
    assigner_id VARCHAR(128) NOT NULL,
    queue VARCHAR(64) NOT NULL,
    job_type VARCHAR(160) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'queued',
    progress_pct INTEGER NOT NULL DEFAULT 0,
    status_message TEXT NOT NULL DEFAULT '',
    input_digest VARCHAR(80) NOT NULL,
    redacted_inputs_json TEXT NOT NULL DEFAULT '{}',
    outputs_json TEXT,
    artifacts_json TEXT NOT NULL DEFAULT '[]',
    error_message TEXT,
    created_by VARCHAR(160) NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    started_at VARCHAR(64),
    finished_at VARCHAR(64)
  )`,
  `CREATE TABLE IF NOT EXISTS core_project_secrets (
    id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    secret_key VARCHAR(128) NOT NULL,
    ciphertext TEXT NOT NULL,
    masked_preview VARCHAR(64) NOT NULL,
    updated_by VARCHAR(160) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    CONSTRAINT uq_core_project_secret UNIQUE (project_id, secret_key)
  )`,
  `CREATE TABLE IF NOT EXISTS core_plugin_states (
    plugin_id VARCHAR(128) PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    updated_by VARCHAR(160) NOT NULL DEFAULT 'system',
    updated_at VARCHAR(64) NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS core_org_plugin_states (
    org_id VARCHAR(128) NOT NULL,
    plugin_id VARCHAR(128) NOT NULL,
    enabled BOOLEAN NOT NULL,
    updated_by VARCHAR(160) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    PRIMARY KEY (org_id, plugin_id)
  )`,
  `CREATE TABLE IF NOT EXISTS core_visual_snapshots (
    snapshot_id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128),
    session_id VARCHAR(64),
    source VARCHAR(32) NOT NULL,
    view_id VARCHAR(128) NOT NULL,
    title VARCHAR(255) NOT NULL,
    url TEXT NOT NULL,
    pinned BOOLEAN NOT NULL DEFAULT FALSE,
    page_json TEXT NOT NULL,
    diagnostics_json TEXT NOT NULL,
    elements_json TEXT NOT NULL,
    markdown_wireframe TEXT NOT NULL,
    svg_artifact_id VARCHAR(64),
    png_artifact_id VARCHAR(64),
    created_by VARCHAR(160) NOT NULL,
    created_at VARCHAR(64) NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ix_core_visual_org_time ON core_visual_snapshots (org_id, created_at)`,
];

function parseSqlitePath(databaseUrl: string): string {
  if (databaseUrl === ":memory:") return ":memory:";
  const stripped = databaseUrl.replace(/^sqlite(?:\+[a-z0-9_]+)?:\/\//i, "");
  if (stripped === "/:memory:" || stripped === ":memory:") return ":memory:";
  return stripped;
}

function normalizePgUrl(databaseUrl: string): string {
  return databaseUrl.replace(/^postgresql\+asyncpg:\/\//i, "postgresql://");
}

async function openSqliteDriver(filename: string): Promise<SqliteDbLike> {
  if (filename !== ":memory:") {
    mkdirSync(dirname(filename), { recursive: true });
  }
  if (typeof (globalThis as Record<string, unknown>).Bun !== "undefined") {
    const modName = "bun:sqlite";
    const bunSqlite = (await import(/* @vite-ignore */ modName)) as {
      Database: new (path: string, opts?: Record<string, unknown>) => {
        exec(sql: string): void;
        prepare(sql: string): SqliteStatementLike;
        close(): void;
      };
    };
    const db = new bunSqlite.Database(filename, { create: true });
    if (filename !== ":memory:") {
      db.exec("PRAGMA journal_mode = WAL;");
    }
    db.exec("PRAGMA busy_timeout = 30000; PRAGMA recursive_triggers = ON;");
    return db;
  }
  const nodeModName = "node:sqlite";
  const nodeSqlite = (await import(/* @vite-ignore */ nodeModName)) as {
    DatabaseSync: new (path: string) => SqliteDbLike;
  };
  const db = new nodeSqlite.DatabaseSync(filename);
  if (filename !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA busy_timeout = 30000; PRAGMA recursive_triggers = ON;");
  return db;
}

type Effect = () => void | Promise<void>;

interface TransactionScope {
  client?: pg.PoolClient;
  active: boolean;
  failed: boolean;
  committed: Effect[];
  rolledBack: Effect[];
}

export class Database implements SqlExecutor {
  public readonly databaseUrl: string;
  public readonly dialect: SqlDialect;
  private pgPool: pg.Pool | null = null;
  private sqliteDb: SqliteDbLike | null = null;
  private sqliteTxQueue: Promise<void> = Promise.resolve();
  private readonly transactions = new AsyncLocalStorage<TransactionScope>();
  private sqliteWriter?: TransactionScope;
  private initialized = false;

  constructor(databaseUrl: string) {
    this.databaseUrl = databaseUrl;
    if (/^postgres(?:ql)?(?:\+[a-z0-9_]+)?:\/\//i.test(databaseUrl)) {
      this.dialect = "postgresql";
    } else {
      this.dialect = "sqlite";
    }
  }

  private async ensureConnected(): Promise<void> {
    if (this.dialect === "postgresql") {
      if (!this.pgPool) {
        this.pgPool = new pg.Pool({ connectionString: normalizePgUrl(this.databaseUrl) });
      }
      return;
    }
    if (!this.sqliteDb) {
      this.sqliteDb = await openSqliteDriver(parseSqlitePath(this.databaseUrl));
    }
  }

  /** Serialize first boot, trigger installation and plugin migrations across
   * processes. A dedicated session holds the lock across migration commits. */
  async startupLock<T>(fn: () => Promise<T>): Promise<T> {
    if (this.dialect !== "postgresql") return fn();
    await this.ensureConnected();
    const client = await this.pgPool!.connect();
    try {
      await client.query("SELECT pg_advisory_lock(18992021,1)");
      return await fn();
    } finally {
      // Closing the dedicated session releases the lock even on migration failure.
      client.release(true);
    }
  }

  async init(): Promise<void> {
    await this.ensureConnected();
    if (this.initialized) return;
    await this.transaction(async (tx) => {
      // SQLite serializes writers. Share one timestamp across all triggers
      // in a transaction, including changes to several plugins and core tables.
      if (tx.dialect === "sqlite") {
        await tx.execute("CREATE TABLE IF NOT EXISTS core_transaction_time (id INTEGER PRIMARY KEY CHECK(id=1), stamp TEXT NOT NULL)");
      }
      for (const ddl of CORE_DDL_STATEMENTS) {
        await tx.execute(ddl);
      }
    });
    // Idempotent additive column migrations for existing databases (ADR-009 ACVG)
    const additiveColumns: Array<{ table: string; column: string; ddl: string }> = [
      { table: "core_remote_jobs", column: "lease_owner", ddl: "VARCHAR(64)" },
      { table: "core_remote_jobs", column: "lease_until_ms", ddl: "BIGINT" },
      { table: "core_remote_jobs", column: "deadline_ms", ddl: "BIGINT" },
      { table: "core_remote_jobs", column: "error_code", ddl: "VARCHAR(64)" },
      { table: "core_scoped_tokens", column: "web_user_id", ddl: "VARCHAR(64)" },
      { table: "core_organizations", column: "example_intro", ddl: "TEXT" },
      { table: "core_org_memberships", column: "member_name", ddl: "VARCHAR(160)" },
      { table: "core_projects", column: "visibility", ddl: "VARCHAR(32) NOT NULL DEFAULT 'open'" },
      {
        table: "core_projects",
        column: "restricted_protocols_json",
        ddl: "TEXT NOT NULL DEFAULT '[]'",
      },
      {
        table: "core_projects",
        column: "metadata_json",
        ddl: "TEXT NOT NULL DEFAULT '{}'",
      },
      {
        table: "core_scoped_tokens",
        column: "voucher_kind",
        ddl: "VARCHAR(32) NOT NULL DEFAULT 'api_token'",
      },
      {
        table: "core_scoped_tokens",
        column: "commits_used",
        ddl: "INTEGER NOT NULL DEFAULT 0",
      },
    ];
    for (const col of additiveColumns) {
      try {
        if (this.dialect === "postgresql") {
          await this.execute(
            `ALTER TABLE ${col.table} ADD COLUMN IF NOT EXISTS ${col.column} ${col.ddl}`,
          );
        } else {
          const pragmaRows = await this.queryAll<{ name: string }>(
            `PRAGMA table_info(${col.table})`,
          );
          if (!pragmaRows.some((r) => r.name === col.column)) {
            await this.execute(`ALTER TABLE ${col.table} ADD COLUMN ${col.column} ${col.ddl}`);
          }
        }
      } catch {
        // Ignore if already migrated concurrently
      }
    }
    await this.execute(`CREATE INDEX IF NOT EXISTS ix_live_job_leases ON core_remote_jobs (lease_until_ms)
      WHERE status IN ('queued','running')`);
    await this.transaction(installHistory);
    this.initialized = true;
  }

  async queryAll<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: Record<string, unknown>,
  ): Promise<T[]> {
    await this.ensureConnected();
    const { text, values } = compileNamedSql(sql, params, this.dialect);
    if (this.dialect === "postgresql") {
      const res = await (this.currentTransaction()?.client ?? this.pgPool!).query(text, values);
      return res.rows.map((r) => normalizeRow<T>(r));
    }
    // The SQLite connection is shared. A different request must never read
    // a partially populated history or see a version that later rolls back.
    while (this.sqliteWriter && this.currentTransaction() !== this.sqliteWriter) await this.sqliteTxQueue;
    const stmt = this.sqliteDb!.prepare(text);
    const rows = stmt.all(...values);
    return rows.map((r) => normalizeRow<T>(r));
  }

  async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: Record<string, unknown>,
  ): Promise<T | null> {
    const rows = await this.queryAll<T>(sql, params);
    return rows.length > 0 ? rows[0]! : null;
  }

  async execute(sql: string, params?: Record<string, unknown>): Promise<number> {
    await this.ensureConnected();
    const { text, values } = compileNamedSql(sql, params, this.dialect);
    if (this.dialect === "postgresql") {
      const res = await (this.currentTransaction()?.client ?? this.pgPool!).query(text, values);
      return Number(res.rowCount ?? 0);
    }
    while (this.sqliteWriter && this.currentTransaction() !== this.sqliteWriter) await this.sqliteTxQueue;
    return executeSqlite(this.sqliteDb!, text, values);
  }

  private currentTransaction(): TransactionScope | undefined {
    const scope = this.transactions.getStore();
    // A detached async continuation must never use a released pool client.
    return scope?.active ? scope : undefined;
  }

  afterCommit(effect: Effect): void {
    const scope = this.currentTransaction();
    if (scope) scope.committed.push(effect);
    else void effect();
  }

  afterRollback(effect: Effect): void {
    const scope = this.currentTransaction();
    if (!scope) throw new Error("Rollback hook requires a transaction.");
    scope.rolledBack.push(effect);
  }

  // All adapters share this Database. Bind their calls (including nested
  // plugin transactions) to the outer command, never a second pool client.
  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    const outer = this.currentTransaction();
    if (outer) {
      try {
        return await fn(this);
      } catch (error) {
        outer.failed = true;
        throw error;
      }
    }
    await this.ensureConnected();
    const scope: TransactionScope = { active: true, failed: false, committed: [], rolledBack: [] };
    const run = () => this.transactions.run(scope, async () => {
      const result = await fn(this);
      if (scope.failed) throw new Error("A nested transaction failed.");
      return result;
    });
    let committed = false;
    let rolledBack = false;
    let release: (() => void) | undefined;
    try {
      if (this.dialect === "postgresql") {
        const client = scope.client = await this.pgPool!.connect();
        await client.query("BEGIN");
        try {
          const result = await run();
          scope.active = false;
          const end = await client.query("COMMIT");
          if (end.command !== "COMMIT") {
            rolledBack = true;
            throw new Error("PostgreSQL aborted the transaction.");
          }
          committed = true;
          return result;
        } catch (error) {
          // A lost COMMIT response has an unknown outcome. Never delete a
          // bundle that a committed row might already reference.
          if (scope.active) {
            scope.active = false;
            await client.query("ROLLBACK");
            rolledBack = true;
          }
          throw error;
        }
      }

      const prev = this.sqliteTxQueue;
      this.sqliteTxQueue = new Promise<void>((resolve) => { release = resolve; });
      await prev;
      const db = this.sqliteDb!;
      // Both SQLite drivers are synchronous. Blocking for a second handle
      // on this event loop would also prevent the first one from committing.
      const deadline = Date.now() + 30_000;
      for (;;) {
        try {
          db.exec("PRAGMA busy_timeout = 0");
          db.exec("BEGIN IMMEDIATE");
          break;
        } catch (error) {
          if (Date.now() >= deadline || !(error instanceof Error) || !/locked|busy/i.test(error.message)) {
            throw error;
          }
        } finally {
          db.exec("PRAGMA busy_timeout = 30000");
        }
        await delay(10);
      }
      this.sqliteWriter = scope;
      try {
        if (this.initialized) {
          db.exec("INSERT INTO core_transaction_time VALUES (1,'@pending')");
        }
        const result = await run();
        scope.active = false;
        if (this.initialized) finishHistory(db);
        db.exec("COMMIT");
        committed = true;
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        rolledBack = true;
        throw error;
      } finally {
        this.sqliteWriter = undefined;
      }
    } finally {
      scope.active = false;
      // Discard a connection if BEGIN, COMMIT or ROLLBACK lost its reply.
      scope.client?.release(!committed && !rolledBack);
      release?.();
      // Post-commit cleanup/dispatch cannot turn a successful commit into
      // a retryable failure. Run it only after returning the connection.
      for (const effect of committed ? scope.committed : rolledBack ? scope.rolledBack : []) {
        try {
          await effect();
        } catch (error) {
          console.error("Transaction follow-up failed", error);
        }
      }
    }
  }

  async ensurePostgresPluginSchema(schemaName: string): Promise<void> {
    if (!PLUGIN_SCHEMA_RE.test(schemaName)) {
      throw new Error(
        `Illegal plugin schema name '${schemaName}'; must match ^plugin_[a-z][a-z0-9_]+$`,
      );
    }
    if (this.dialect === "postgresql") {
      await this.execute(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
    }
  }

  async close(): Promise<void> {
    if (this.pgPool) {
      await this.pgPool.end();
      this.pgPool = null;
    }
    if (this.sqliteDb) {
      this.sqliteDb.close();
      this.sqliteDb = null;
    }
  }
}
