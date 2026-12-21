/**
 * System-versioned relations for plugin tables. Versions belong to the host
 * schema. Neither DDL nor historical row images are exposed to plugin code.
 * Capture at the database boundary, including bulk SQL and CAS, in the same
 * transaction as the source write. All column values keep their native types.
 */
import { createHash } from "node:crypto";
import { OperationError, type WorldTime } from "@airalogy/plugin-sdk";
import type { ExtensionHost } from "@airalogy/extension-host";
import type { SqlExecutor, SqlDialect } from "../db.js";
import { trackPending, transactionStamp } from "./historyStore.js";

export function localProvider(plugin: import("@airalogy/plugin-sdk").PluginDefinition | undefined) {
  if (!plugin || plugin.sidecarProxy) return false;
  const caps = (plugin.manifest.permissions as { host_adapter?: string[] } | undefined)?.host_adapter ?? [];
  // External accounts, agent runtimes and credential providers aren't part of the research database.
  // A business plugin using an integration still gets local data history.
  // Its historical adapter has neither network credentials nor token issuance.
  return (
    plugin.manifest.layer !== "foundation" ||
    (!caps.includes("tokens:ephemeral:issue") && !caps.includes("secrets:project:read"))
  );
}

export function historicalPages(host: ExtensionHost, domains?: ReadonlySet<string>) {
  return host
    .activeWebRoutes()
    .filter(
      (route) =>
        route.menu_id &&
        localProvider(host.getPlugin(String(route.plugin_id))?.definition) &&
        (!domains || !route.required_domain || domains.has(String(route.required_domain))),
    )
    .map((route) => String(route.menu_id));
}

interface Field {
  name: string;
  key: number;
}
type Layout = { schema: string; table: string; fields: Field[] };
type Row = Record<string, unknown>;
const identifier = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const physical = (schema: string, table: string, dialect: SqlDialect) =>
  dialect === "postgresql" ? identifier(schema) + "." + identifier(table) : identifier(schema + "__" + table);
function archiveName(schema: string, table: string) {
  return (
    "core_pit_" +
    createHash("sha256")
      .update(schema + "." + table)
      .digest("hex")
      .slice(0, 32)
  );
}
function unavailable(): never {
  throw new OperationError("history_unavailable", "This data cannot be restored at the requested time.", {
    statusCode: 403,
  });
}
async function describe(tx: SqlExecutor, schema: string) {
  const tables = new Map<string, Field[]>();
  if (tx.dialect === "postgresql") {
    const rows = await tx.queryAll<{ name: string; col: string; pk: number }>(
      `SELECT c.relname AS name, a.attname AS col, CASE WHEN a.attnum=ANY(i.indkey) THEN 1 ELSE 0 END AS pk
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
    LEFT JOIN pg_index i ON i.indrelid=c.oid AND i.indisprimary
    WHERE n.nspname=:schema AND c.relkind IN ('r','p') AND NOT c.relispartition ORDER BY c.relname,a.attnum`,
      { schema },
    );
    for (const { name, col, pk } of rows) {
      if (!tables.has(name)) tables.set(name, []);
      tables.get(name)!.push({ name: col, key: Number(pk) });
    }
  } else {
    const prefix = schema + "__";
    const rows = await tx.queryAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND substr(name,1,:size)=:prefix",
      { size: prefix.length, prefix },
    );
    for (const { name } of rows) {
      const cols = await tx.queryAll<{ name: string; pk: number; hidden: number }>(
        "PRAGMA table_xinfo(" + identifier(name) + ")",
      );
      tables.set(
        name.slice(prefix.length),
        cols.filter((c) => c.hidden !== 1).map((c) => ({ name: c.name, key: Number(c.pk) })),
      );
    }
  }
  tables.delete("alembic_version");
  return tables;
}

export async function installPluginTime(tx: SqlExecutor, schema: string) {
  await tx.execute(`CREATE TABLE IF NOT EXISTS core_history_uncertain (
    archive TEXT NOT NULL, since TEXT NOT NULL, until_at TEXT NOT NULL,
    PRIMARY KEY(archive,since,until_at))`);
  await tx.execute(`CREATE TABLE IF NOT EXISTS core_plugin_timelines (
   owner_schema VARCHAR(128) NOT NULL, relation_name VARCHAR(128) NOT NULL, fields_json TEXT NOT NULL,
   PRIMARY KEY (owner_schema,relation_name))`);
  const prior = await tx.queryAll<{ relation_name: string; fields_json: string }>(
    "SELECT relation_name,fields_json FROM core_plugin_timelines WHERE owner_schema=:schema",
    { schema },
  );
  const installed = new Map(prior.map((row) => [row.relation_name, row.fields_json]));
  for (const [table, fields] of await describe(tx, schema)) {
    if (!fields.length || fields.some((c) => /^__airalogy_/i.test(c.name)))
      throw Error("Invalid temporal relation layout");
    const layout = { schema, table, fields };
    const previous = installed.get(table);
    await capture(tx, layout, previous ? (JSON.parse(previous) as Field[]) : null);
    if (previous !== JSON.stringify(fields))
      await tx.execute(
        `INSERT INTO core_plugin_timelines(owner_schema,relation_name,fields_json) VALUES (:schema,:table,:fields)
      ON CONFLICT(owner_schema,relation_name) DO UPDATE SET fields_json=excluded.fields_json`,
        { schema, table, fields: JSON.stringify(fields) },
      );
  }
}

async function capture(tx: SqlExecutor, { schema, table, fields }: Layout, previous: Field[] | null) {
  const pg = tx.dialect === "postgresql";
  const source = physical(schema, table, tx.dialect),
    archive = archiveName(schema, table);
  const columns = fields.map((c) => identifier(c.name)).join(",");
  const stamp = transactionStamp(tx);
  const prefix = (ref: string) => fields.map((c) => ref + "." + identifier(c.name)).join(",");
  const keys = fields.filter((c) => c.key);
  const identity = keys.map((c) => identifier(c.name)).join(",");
  // Keyless relations are multisets. Close exactly one matching version, even for duplicate tuples.
  const match = (alias: "OLD" | "NEW") =>
    (keys.length ? keys : fields)
      .map((c) => identifier(c.name) + (pg ? " IS NOT DISTINCT FROM " : " IS ") + alias + "." + identifier(c.name))
      .join(" AND ");
  const names = columns + ",__airalogy_from,__airalogy_first";
  const queued = pg ? "" : trackPending(archive);
  if (!previous) {
    await tx.execute(`CREATE TABLE ${archive} AS SELECT ${columns}, CAST(NULL AS TEXT) AS __airalogy_from,
      CAST(NULL AS TEXT) AS __airalogy_until, CAST(NULL AS INTEGER) AS __airalogy_first,
      CAST(NULL AS BIGINT) AS __airalogy_seq FROM ${source} WHERE 1=0`);
    await tx.execute(`INSERT INTO ${archive} (${names}) SELECT ${columns},${stamp},1 FROM ${source}`);
    if (!pg) await tx.execute(queued);
    if (keys.length)
      await tx.execute(
        `CREATE INDEX ${archive}_open ON ${archive} (${keys.map((c) => identifier(c.name)).join(",")}) WHERE __airalogy_until IS NULL`,
      );
    await tx.execute(`CREATE INDEX ${archive}_period ON ${archive} (__airalogy_from,__airalogy_until)`);
  } else {
    const ordered = pg
      ? await tx.queryOne("SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass(:table) AND attname='__airalogy_seq'", { table: archive })
      : await tx.queryOne(`SELECT 1 FROM pragma_table_info('${archive}') WHERE name='__airalogy_seq'`);
    if (!ordered) {
      // Old transaction-start timestamps cannot be reconstructed. Retain
      // original evidence and reject reads only in ambiguous intervals.
      await tx.execute(`ALTER TABLE ${archive} ADD COLUMN __airalogy_seq BIGINT`);
      const overlap = identity ? `UNION ALL
       SELECT lo,CASE WHEN hi<prev THEN hi ELSE prev END FROM (
         SELECT __airalogy_from AS lo,coalesce(__airalogy_until,'~') AS hi,
           max(coalesce(__airalogy_until,'~')) OVER (PARTITION BY ${identity}
             ORDER BY __airalogy_from ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prev
         FROM ${archive} WHERE __airalogy_until IS NULL OR __airalogy_from<__airalogy_until
       ) periods WHERE lo<prev` : "";
      await tx.execute(`INSERT INTO core_history_uncertain(archive,since,until_at)
        SELECT DISTINCT '${archive}',lo,hi FROM (
          SELECT __airalogy_until AS lo,__airalogy_from AS hi FROM ${archive}
          WHERE __airalogy_until<__airalogy_from ${overlap}
        ) gaps WHERE lo<hi ON CONFLICT DO NOTHING`);
    }
    // A newly added column cannot be read from today's row for an earlier date.
    for (const field of fields.filter((c) => !previous.some((f) => f.name === c.name))) {
      const type = pg
        ? (await tx.queryOne<{ type: string }>(
            "SELECT format_type(atttypid,atttypmod) AS type FROM pg_attribute WHERE attrelid=to_regclass(:source) AND attname=:name",
            { source, name: field.name },
          ))!.type
        : "";
      await tx.execute("ALTER TABLE " + archive + " ADD COLUMN " + identifier(field.name) + " " + type);
    }
    if (JSON.stringify(previous) !== JSON.stringify(fields)) {
      if (!pg) await tx.execute(queued);
      await tx.execute(`UPDATE ${archive} SET __airalogy_until=${stamp} WHERE __airalogy_until IS NULL`);
      await tx.execute(`INSERT INTO ${archive} (${names}) SELECT ${columns},${stamp},0 FROM ${source}`);
    }
  }
  await tx.execute(`CREATE INDEX IF NOT EXISTS ${archive}_seq ON ${archive} (__airalogy_seq)`);
  if (!pg) await tx.execute(`CREATE INDEX IF NOT EXISTS ${archive}_end ON ${archive} (__airalogy_until)
    WHERE __airalogy_until='@pending'`);
  // Index the entire identity history too. A delete and recreation under
  // the same id must not retroactively displace the original observation.
  if (keys.length)
    await tx.execute(
      `CREATE INDEX IF NOT EXISTS ${archive}_identity ON ${archive} (${keys.map((c) => identifier(c.name)).join(",")})`,
    );
  const id = pg
    ? "ctid"
    : ["rowid", "_rowid_", "oid"].find((id) => !fields.some((f) => f.name.toLowerCase() === id));
  if (!id) throw Error("No row identifier available to capture plugin updates");
  const close = `UPDATE ${archive} SET __airalogy_until=${stamp}
   WHERE ${id}=(SELECT ${id} FROM ${archive} WHERE __airalogy_until IS NULL AND ${match("OLD")} LIMIT 1)`;
  const isNew = keys.length
    ? `CASE WHEN EXISTS (SELECT 1 FROM ${archive} WHERE ${match("NEW")}) THEN 0 ELSE 1 END`
    : "1";
  const seq = pg ? "nextval('core_history_version_seq')" : `(SELECT coalesce(max(__airalogy_seq),0)+1 FROM ${archive})`;
  const append = (first: number) =>
    `INSERT INTO ${archive} (${names},__airalogy_seq) VALUES (${prefix("NEW")},${stamp},${first ? isNew : 0},${seq})`;
  if (pg) {
    await tx.execute(`CREATE OR REPLACE FUNCTION ${archive}_capture() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       IF TG_OP <> 'INSERT' THEN
         ${close};
         IF NOT FOUND THEN RAISE EXCEPTION 'Missing open history version'; END IF;
       END IF;
       IF TG_OP = 'INSERT' THEN ${append(1)};
       ELSIF TG_OP = 'UPDATE' THEN ${append(0)}; END IF;
       RETURN NULL;
     END; $$`);
    await tx.execute(`DROP TRIGGER IF EXISTS ${archive}_track ON ${source}`);
    await tx.execute(`CREATE CONSTRAINT TRIGGER ${archive}_track AFTER INSERT OR UPDATE OR DELETE ON ${source}
     DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${archive}_capture()`);
  } else {
    for (const op of ["insert", "update", "delete"]) {
      const trigger = archive + "_" + op;
      await tx.execute("DROP TRIGGER IF EXISTS " + trigger);
      await tx.execute(`CREATE TRIGGER ${trigger} AFTER ${op} ON ${source} BEGIN
       ${queued}
       ${op === "insert" ? "" : close + "; SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'Missing open history version') END;"}
       ${op === "delete" ? "" : append(op === "insert" ? 1 : 0) + ";"} END`);
    }
  }
}

export type HistoricalScope = {
  time: WorldTime;
  orgId: string;
  projectId: string | null;
  /** Optional business dates for retrospectively imported events, never used by the platform clock. */
  occurrence?: import("@airalogy/plugin-sdk").PluginDefinition["occurrence"];
};

function relationAt(layout: Layout, scope: HistoricalScope, dialect: SqlDialect) {
  const { schema, table, fields } = layout;
  const names = new Set(fields.map((f) => f.name));
  const where: string[] = [];
  const archive = archiveName(schema, table);
  if (names.has("org_id")) where.push("org_id=:__airalogy_org");
  if (names.has("project_id") && scope.projectId)
    where.push("(project_id IS NULL OR project_id=:__airalogy_project)");
  const event = scope.time.clock === "effective" ? scope.occurrence?.[table] : undefined;
  const until = ":__airalogy_until";
  let begins = "__airalogy_from <= " + until;
  if (scope.time.clock === "effective") {
    // Ordinary tables use their observed time. An immutable event can predate
    // ingestion. A later edit never inherits the timestamp of the original.
    const paths =
      event === "derived"
        ? []
        : [
            "occurred_at",
            "document_json.occurred_at",
            ...(event ?? ["performed_at", "document_json.performed_at"]),
          ];
    const dates: string[] = [];
    for (const path of paths) {
      if (!/^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/.test(path)) return unavailable();
      const [column, key] = path.split(".");
      if (!names.has(column!)) continue;
      const c = identifier(column!);
      dates.push(
        !key
          ? c
          : dialect === "sqlite"
            ? `CASE WHEN json_valid(${c}) THEN json_extract(${c}, '$.${key}') END`
            : `(${c}::json ->> '${key}')`,
      );
    }
    if (dates.length) {
      const date = "coalesce(" + dates.join(",") + ",__airalogy_from)";
      const occurred =
        dialect === "sqlite"
          ? "julianday(" + date + ")<=julianday(" + until + ")"
          : "CAST(" + date + " AS timestamptz)<=CAST(" + until + " AS timestamptz)";
      // A migrated document may already be a later revision. Its event date
      // is not evidence that this edited text existed when the event occurred.
      const original =
        names.has("document_json") && names.has("collection")
          ? dialect === "sqlite"
            ? " AND CASE WHEN json_valid(document_json) THEN coalesce(CAST(json_extract(document_json,'$.revision') AS TEXT),'1')='1' ELSE 0 END"
            : " AND coalesce(document_json::json->>'revision','1')='1'"
          : "";
      begins = "CASE WHEN __airalogy_first=1" + original + " THEN " + occurred + " ELSE " + begins + " END";
    }
    // Derived evidence (for instance a graph pinned to immutable record revisions)
    // can be imported long after the events. Only the initial observation may be
    // used as earlier evidence, never subsequent edits.
    if (event === "derived") begins = "(" + begins + " OR __airalogy_first=1)";
  }
  where.push(begins, "(__airalogy_until IS NULL OR __airalogy_until>" + until + ")");
  return (
    "SELECT " +
    fields.map((f) => identifier(f.name)).join(",") +
    " FROM " +
    archive +
    " WHERE " +
    where.join(" AND ")
  );
}

// Build the relation before the plugin's WHERE, JOIN, GROUP BY, ORDER BY and LIMIT.
// No global connection state or temporary views are shared across concurrent tabs.
export async function queryAt(db: SqlExecutor, schema: string, scope: HistoricalScope, sql: string, params?: Row) {
  const relations = await db.queryAll<{ relation_name: string; fields_json: string }>(
    "SELECT relation_name,fields_json FROM core_plugin_timelines WHERE owner_schema=:schema",
    { schema },
  );
  const layouts = new Map(
    relations.map((row) => [
      row.relation_name,
      { schema, table: row.relation_name, fields: JSON.parse(row.fields_json) as Field[] },
    ]),
  );
  const ctes = new Map<string, string>();
  const archives = new Set<string>();
  const ref = (name: string) => {
    const layout = layouts.get(name);
    if (!layout) return unavailable();
    archives.add(archiveName(schema, name));
    const alias = identifier("__airalogy_view_" + name);
    if (!ctes.has(alias)) ctes.set(alias, alias + " AS (" + relationAt(layout, scope, db.dialect) + ")");
    return alias;
  };
  // Only already-jailed SQL reaches here. Accept table tokens after dialect
  // translation and explicit references to the same schema. Reject ambiguous
  // or unbound physical references instead of falling back to live relations.
  if (/(?:'|`|\[)\s*(?:plugin_|core_|sqlite_|pg_)|\b(?:from|join)\s*'/i.test(sql)) return unavailable();
  const stripped = sql.replace(/'(?:''|[^'])*'/g, "''");
  if (
    !/^\s*(?:SELECT|WITH)\b/i.test(stripped) ||
    /--|\/\*|\$\w*\$|\b(?:INSERT|UPDATE|DELETE|REPLACE|INTO|CREATE|DROP|ALTER|TRUNCATE|CALL|DO|EXECUTE|PRAGMA|ATTACH|nextval|setval|set_config|dblink|load_extension|main|temp|public|sqlite_\w+|pg_\w+|core_\w+|__airalogy_\w+)\b/i.test(
      stripped,
    )
  )
    return unavailable();
  const physicalRef =
    db.dialect === "sqlite" ? '"?' + schema + '__([a-z0-9_]+)"?' : '"?' + schema + '"?\\s*\\.\\s*"?([a-z0-9_]+)"?';
  const substituted = sql.replace(new RegExp("'(?:''|[^'])*'|" + physicalRef, "gi"), (raw, table: string) =>
    raw.startsWith("'") ? raw : ref(table.toLowerCase()),
  );
  const check = substituted.replace(/'(?:''|[^'])*'/g, "''");
  if (/\bplugin_\w+/i.test(check)) return unavailable();
  // SQL time expressions are part of the same request clock. Keep quoted
  // text and identifiers intact, including literal column labels.
  const timed = substituted.replace(
    /'(?:''|[^'])*'|"(?:""|[^"])*"|\b(current_date|current_timestamp|current_time)\b|\b(now|transaction_timestamp|statement_timestamp|clock_timestamp)\s*\(\s*\)|\b(date|time|datetime|julianday|unixepoch)\s*\(\s*'now'/gi,
    (raw, standard?: string, pgNow?: string, sqlite?: string) => {
      if (sqlite && db.dialect === "sqlite") return sqlite + "(:__airalogy_until";
      if (pgNow && db.dialect === "postgresql") return "CAST(:__airalogy_until AS timestamptz)";
      if (!standard) return raw;
      const unit = standard.toLowerCase().slice("current_".length);
      if (db.dialect === "sqlite") return (unit === "timestamp" ? "datetime" : unit) + "(:__airalogy_until)";
      const stamp = "CAST(:__airalogy_until AS timestamptz)";
      return unit === "timestamp" ? stamp : "CAST(" + stamp + " AS " + (unit === "time" ? "timetz" : "date") + ")";
    },
  );
  const head = /^\s*WITH\s+(RECURSIVE\s+)?/i.exec(timed);
  const query = ctes.size
    ? (head?.[1] ? "WITH RECURSIVE " : "WITH ") +
      [...ctes.values()].join(",") +
      (head ? ", " + timed.slice(head[0].length) : " " + timed)
    : timed;
  if (archives.size && await db.queryOne(
    `SELECT 1 FROM core_history_uncertain WHERE archive IN (${[...archives].map(a => "'" + a + "'").join(",")})
       AND since<=:t AND until_at>:t LIMIT 1`, { t: scope.time.until },
  )) throw new OperationError("history_uncertain", "Legacy versions overlap at this time.", { statusCode: 409 });
  return db.queryAll(query, {
    ...params,
    __airalogy_until: scope.time.until,
    __airalogy_org: scope.orgId,
    __airalogy_project: scope.projectId,
  });
}
