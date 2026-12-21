import type { SqlExecutor } from "../db.js";

// Only these public descriptors enter history. Never snapshot credentials, permissions
// JSON, files or record envelopes. Triggers commit/roll back with the originating edit.
const catalog = [
  ["core_organizations", "lab", "id", "id", null, ["name", "slug"]],
  ["core_org_memberships", "member", "org_id", "user_id", null, ["member_name", "role", "disabled_at"]],
  [
    "core_projects",
    "project",
    "org_id",
    "id",
    "id",
    ["name", "slug", "description", "visibility", "metadata_json"],
  ],
  [
    "core_project_principals",
    "principal",
    "org_id",
    "principal_id",
    "project_id",
    ["display_name", "stewardship", "principal_kind"],
  ],
] as const;

export function transactionStamp(tx: SqlExecutor) {
  return tx.dialect === "postgresql"
    ? "core_history_now()"
    : `coalesce((SELECT stamp FROM core_transaction_time WHERE id=1),strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
}

// Envelopes (including signed audit timestamps) are immutable. Only the host's
// ingestion index uses the transaction's publication time.
const indexed = {
  core_record_revisions: "id",
  core_protocol_versions: "id",
  core_artifacts: "artifact_id",
  core_snapshots: "snapshot_id",
} as const;

/** Called on the write connection immediately before SQLite COMMIT. */
export function finishHistory(db: { exec(sql: string): void; prepare(sql: string): { all(): unknown[] } }) {
  db.exec(`UPDATE core_transaction_time SET stamp=strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
  const stamp = "(SELECT stamp FROM core_transaction_time WHERE id=1)";
  const touched = db.prepare("SELECT DISTINCT name FROM core_history_pending").all() as { name: string }[];
  for (const { name } of touched) {
    if (/^core_pit_[a-f0-9]{32}$/.test(name)) {
      for (const field of ["__airalogy_from", "__airalogy_until"])
        db.exec(`UPDATE ${name} SET ${field}=${stamp} WHERE ${field}='@pending'`);
    } else if (name === "core_history_frames") {
      db.exec(`UPDATE core_history_frames SET occurred_at=${stamp}, logged_at=${stamp}
        WHERE seq IN (SELECT entity FROM core_history_pending WHERE name='core_history_frames')`);
    } else if (Object.hasOwn(indexed, name)) {
      db.exec(`UPDATE ${name} SET created_at=${stamp} WHERE ${indexed[name as keyof typeof indexed]}
        IN (SELECT entity FROM core_history_pending WHERE name='${name}')`);
    } else throw Error("Unknown history relation");
  }
  db.exec("DELETE FROM core_history_pending; DELETE FROM core_transaction_time WHERE id=1");
}

export function trackPending(name: string, entity = "''") {
  return `INSERT INTO core_history_pending(name,entity) SELECT '${name}',${entity}
    WHERE EXISTS(SELECT 1 FROM core_transaction_time WHERE id=1) ON CONFLICT DO NOTHING;`;
}

async function installClock(tx: SqlExecutor) {
  const pg = tx.dialect === "postgresql";
  if (pg) {
    // PostgreSQL queues all version transitions until constraint checking.
    // Take the short clock lock only then. All deferred triggers on this
    // transaction share a single instant, regardless of BEGIN order.
    await tx.execute("CREATE TABLE IF NOT EXISTS core_history_clock(id INTEGER PRIMARY KEY, stamp TEXT NOT NULL)");
    await tx.execute("INSERT INTO core_history_clock VALUES (1,'') ON CONFLICT DO NOTHING");
    await tx.execute(`CREATE OR REPLACE FUNCTION core_history_now() RETURNS text LANGUAGE plpgsql AS $$
      DECLARE observed text := current_setting('airalogy.observed_at',true);
      BEGIN
        IF coalesce(observed,'')='' THEN
          PERFORM 1 FROM core_history_clock WHERE id=1 FOR UPDATE;
          UPDATE core_history_clock SET stamp=greatest(stamp,
            to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
            WHERE id=1 RETURNING stamp INTO observed;
          PERFORM set_config('airalogy.observed_at',observed,true);
        END IF;
        RETURN observed;
      END; $$`);
    await tx.execute("CREATE SEQUENCE IF NOT EXISTS core_history_version_seq");
  } else {
    await tx.execute(`CREATE TABLE IF NOT EXISTS core_history_pending(
      name TEXT NOT NULL,entity TEXT NOT NULL,PRIMARY KEY(name,entity))`);
  }
  await tx.execute(`CREATE TABLE IF NOT EXISTS core_revision_order(
     seq ${pg ? "BIGSERIAL" : "INTEGER"} PRIMARY KEY, revision_id TEXT NOT NULL UNIQUE
     REFERENCES core_record_revisions(id) ON DELETE CASCADE)`);
  for (const [table, key] of Object.entries(indexed)) {
    const name = "observe_" + table;
    const order = table === "core_record_revisions"
      ? "INSERT INTO core_revision_order(revision_id) VALUES (NEW.id);" : "";
    await tx.execute(`DROP TRIGGER IF EXISTS ${name}${pg ? " ON " + table : ""}`);
    if (pg) {
      await tx.execute(`CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          UPDATE ${table} SET created_at=core_history_now() WHERE ${key}=NEW.${key};
          ${order}
          RETURN NULL;
        END; $$`);
      await tx.execute(`CREATE CONSTRAINT TRIGGER ${name} AFTER INSERT ON ${table}
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${name}()`);
    } else {
      await tx.execute(`CREATE TRIGGER ${name} AFTER INSERT ON ${table} BEGIN
        ${trackPending(table, "NEW." + key)}
        UPDATE ${table} SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE ${key}=NEW.${key} AND NOT EXISTS(SELECT 1 FROM core_transaction_time WHERE id=1);
        ${order}
      END`);
    }
  }
}

export async function installHistory(tx: SqlExecutor) {
  const pg = tx.dialect === "postgresql";
  await installClock(tx);
  const now = transactionStamp(tx);
  await tx.execute(`CREATE TABLE IF NOT EXISTS core_history_frames (
   seq ${pg ? "BIGSERIAL" : "INTEGER"} PRIMARY KEY, org_id VARCHAR(128) NOT NULL, project_id VARCHAR(128),
   kind VARCHAR(30) NOT NULL, entity_id VARCHAR(160) NOT NULL, action VARCHAR(16) NOT NULL,
   occurred_at VARCHAR(40) NOT NULL, logged_at VARCHAR(40) NOT NULL, document_json TEXT NOT NULL)`);
  await tx.execute(
    "CREATE INDEX IF NOT EXISTS ix_core_history ON core_history_frames (org_id,project_id,kind,entity_id,seq)",
  );
  for (const [table, kind, org, id, project, fields] of catalog) {
    const columns =
      "core_history_frames (org_id,project_id,kind,entity_id,action,occurred_at,logged_at,document_json)";
    const values = (alias: string, action: string) => {
      const doc = fields.map((f) => `'${f}', ${alias}.${f}`).join(",");
      return `${alias}.${org},${project ? alias + "." + project : "NULL"},'${kind}',${alias}.${id},'${action}',${now},${now},${pg ? "json_build_object(" + doc + ")::text" : "json_object(" + doc + ")"}`;
    };
    const changed = fields.map((f) => `NEW.${f} ${pg ? "IS DISTINCT FROM" : "IS NOT"} OLD.${f}`).join(" OR ");
    const name = "capture_" + table;
    if (pg) {
      await tx.execute(`CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN INSERT INTO ${columns} VALUES (${values("OLD", "delete")});
      ELSIF TG_OP = 'INSERT' THEN INSERT INTO ${columns} VALUES (${values("NEW", "insert")});
      ELSIF ${changed} THEN INSERT INTO ${columns} VALUES (${values("NEW", "update")});
      END IF;
      RETURN NULL;
    END; $$`);
      await tx.execute(`DROP TRIGGER IF EXISTS ${name} ON ${table}`);
      await tx.execute(`CREATE CONSTRAINT TRIGGER ${name} AFTER INSERT OR UPDATE OR DELETE ON ${table}
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${name}()`);
    } else {
      for (const op of ["insert", "update", "delete"]) {
        await tx.execute(`DROP TRIGGER IF EXISTS ${name}_${op}`);
        await tx.execute(`CREATE TRIGGER ${name}_${op} AFTER ${op} ON ${table}
        ${op === "update" ? "WHEN " + changed : ""} BEGIN
        INSERT INTO ${columns} VALUES (${values(op === "delete" ? "OLD" : "NEW", op)});
        ${trackPending("core_history_frames", "last_insert_rowid()")} END`);
      }
    }
    // A migrated lab starts at the time of observation, never its original creation date.
    await tx.execute(`INSERT INTO ${columns} SELECT ${values("t", "baseline")} FROM ${table} t
     WHERE NOT EXISTS (SELECT 1 FROM core_history_frames h WHERE h.org_id=t.${org}
       AND h.project_id ${project ? "=t." + project : "IS NULL"} AND h.kind='${kind}' AND h.entity_id=t.${id})`);
  }
}
