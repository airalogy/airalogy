/**
 * Autonomous per-plugin SQL migration runner, cross-schema FK linter, and dialect translator.
 */

import { installPluginTime, localProvider } from "./core/pluginTime.js";
import type { ExtensionHost } from "@airalogy/extension-host";
import type { PluginDefinition } from "@airalogy/plugin-sdk";
import { Database, PLUGIN_SCHEMA_RE, type SqlDialect } from "./db.js";

const CROSS_SCHEMA_FK_RE =
  /REFERENCES\s+(?:"?([a-zA-Z0-9_]+)"?\.)?"?([a-zA-Z0-9_]+)"?/gi;
const CORE_OR_PUBLIC_DDL_RE =
  /\b(?:CREATE|ALTER|DROP|TRUNCATE)\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|VIEW|SCHEMA)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:"?(public|core)"?\.|"?core_[a-z0-9_]+"?)/gi;
const SCHEMA_QUALIFIED_DDL_RE =
  /\b(?:CREATE|ALTER|DROP|TRUNCATE)\s+(?:TABLE|VIEW|SCHEMA)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?"?(plugin_[a-zA-Z0-9_]+)"?(?:\.|\b)/gi;
const CREATE_SCHEMA_STMT_RE =
  /^\s*CREATE\s+SCHEMA\s+(?:IF\s+NOT\s+EXISTS\s+)?"?[a-zA-Z0-9_]+"?\s*$/i;

export function lintPluginMigrationSql(pluginSchema: string, sqlText: string): string[] {
  if (!PLUGIN_SCHEMA_RE.test(pluginSchema)) {
    return [`Illegal plugin schema name '${pluginSchema}'; must match ^plugin_[a-z][a-z0-9_]+$`];
  }

  const violations: string[] = [];
  for (const match of sqlText.matchAll(CORE_OR_PUBLIC_DDL_RE)) {
    violations.push(
      `Plugin '${pluginSchema}' migration attempts forbidden DDL against core/public schema: '${match[0]}'`,
    );
  }
  for (const match of sqlText.matchAll(SCHEMA_QUALIFIED_DDL_RE)) {
    const targetSchema = match[1]!.toLowerCase();
    if (targetSchema !== pluginSchema) {
      violations.push(
        `Plugin '${pluginSchema}' migration attempts forbidden cross-schema DDL against '${targetSchema}'`,
      );
    }
  }
  for (const match of sqlText.matchAll(CROSS_SCHEMA_FK_RE)) {
    const targetSchema = (match[1] ?? "").toLowerCase();
    const targetTable = match[2]!.toLowerCase();
    if (targetSchema && targetSchema !== pluginSchema) {
      violations.push(
        `Forbidden cross-schema foreign key in '${pluginSchema}': REFERENCES ${targetSchema}.${targetTable}`,
      );
    } else if (!targetSchema && targetTable.startsWith("core_")) {
      violations.push(
        `Forbidden foreign key to core table in '${pluginSchema}': REFERENCES ${targetTable}`,
      );
    }
  }
  return violations;
}

export function splitSqlStatements(sqlText: string): string[] {
  const cleanedLines = sqlText
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"));
  const joined = cleanedLines.join("\n");

  const statements: string[] = [];
  let buf = "";
  let inQuote: string | null = null;
  let i = 0;

  while (i < joined.length) {
    const ch = joined[i]!;
    if (inQuote !== null) {
      buf += ch;
      if (ch === inQuote) {
        if (i + 1 < joined.length && joined[i + 1] === inQuote) {
          buf += joined[i + 1]!;
          i += 2;
          continue;
        }
        inQuote = null;
      }
    } else if (ch === "'" || ch === '"') {
      inQuote = ch;
      buf += ch;
    } else if (ch === ";") {
      const stmt = buf.trim();
      if (stmt) statements.push(stmt);
      buf = "";
    } else {
      buf += ch;
    }
    i += 1;
  }

  const tail = buf.trim();
  if (tail) statements.push(tail);
  return statements;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function translatePluginSqlForDialect(
  pluginSchema: string,
  stmt: string,
  dialect: SqlDialect,
): string | null {
  const rendered = stmt.replaceAll("{{schema}}", `"${pluginSchema}"`).trim();
  if (!rendered) return null;
  if (dialect === "postgresql") return rendered;
  if (CREATE_SCHEMA_STMT_RE.test(rendered)) return null;
  const qualRe = new RegExp(
    `(?:"${escapeRegExp(pluginSchema)}"|${escapeRegExp(pluginSchema)})\\."?([a-zA-Z0-9_]+)"?`,
    "g",
  );
  return rendered.replace(qualRe, `"${pluginSchema}__$1"`);
}

function defaultDocumentsMigration(pluginSchema: string): [string, string] {
  return [
    "0001_plugin_docs",
    `CREATE TABLE IF NOT EXISTS "${pluginSchema}"."documents" (
  id VARCHAR(64) PRIMARY KEY,
  collection VARCHAR(64) NOT NULL,
  doc_id VARCHAR(128) NOT NULL,
  org_id VARCHAR(128),
  project_id VARCHAR(128),
  document_json TEXT NOT NULL,
  created_at VARCHAR(64) NOT NULL,
  updated_at VARCHAR(64) NOT NULL,
  CONSTRAINT uq_${pluginSchema}_docs_coll_id UNIQUE (collection, doc_id)
);
CREATE INDEX IF NOT EXISTS "ix_${pluginSchema}_docs_proj"
ON "${pluginSchema}"."documents" (collection, project_id);`,
  ];
}

export function discoverPluginMigrations(pluginDef: PluginDefinition): Array<[string, string]> {
  if (pluginDef.sqlMigrations && pluginDef.sqlMigrations.length > 0) {
    return [...pluginDef.sqlMigrations]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((m) => [m.id, m.statements.join(";\n")]);
  }
  return [];
}

export async function applyPluginMigrations(
  db: Database,
  pluginSchema: string,
  migrations: Array<[string, string]>,
  versioned = true,
): Promise<string[]> {
  if (!PLUGIN_SCHEMA_RE.test(pluginSchema)) {
    throw new Error(`Illegal plugin schema name '${pluginSchema}'`);
  }

  for (const [versionNum, sqlText] of migrations) {
    const issues = lintPluginMigrationSql(pluginSchema, sqlText);
    if (issues.length > 0) {
      throw new Error(
        `Migration '${versionNum}' for '${pluginSchema}' failed security lint: ${issues.join("; ")}`,
      );
    }
  }

  const dialect = db.dialect;
  const versionTable =
    dialect === "postgresql"
      ? `"${pluginSchema}"."alembic_version"`
      : `"${pluginSchema}__alembic_version"`;

  const appliedNow: string[] = [];
  await db.transaction(async (tx) => {
    if (dialect === "postgresql") {
      await tx.execute(`CREATE SCHEMA IF NOT EXISTS "${pluginSchema}"`);
    }
    await tx.execute(
      `CREATE TABLE IF NOT EXISTS ${versionTable} (version_num VARCHAR(64) PRIMARY KEY)`,
    );
    const existingRows = await tx.queryAll<{ version_num: string }>(
      `SELECT version_num FROM ${versionTable}`,
    );
    const existingVersions = new Set(existingRows.map((r) => String(r.version_num)));

    for (const [versionNum, sqlText] of migrations) {
      if (existingVersions.has(versionNum)) continue;
      for (const rawStmt of splitSqlStatements(sqlText)) {
        const translated = translatePluginSqlForDialect(pluginSchema, rawStmt, dialect);
        if (translated) {
          await tx.execute(translated);
        }
      }
      await tx.execute(`INSERT INTO ${versionTable} (version_num) VALUES (:ver)`, {
        ver: versionNum,
      });
      existingVersions.add(versionNum);
      appliedNow.push(versionNum);
    }
    if (versioned) await installPluginTime(tx, pluginSchema);
  });

  return appliedNow;
}

export async function provisionPluginSchema(
  db: Database,
  pluginSchema: string,
  migrations?: Array<[string, string]>,
): Promise<string[]> {
  const effective = migrations ?? [defaultDocumentsMigration(pluginSchema)];
  return applyPluginMigrations(db, pluginSchema, effective);
}

export async function runPluginSchemaMigrations(
  db: Database,
  host: ExtensionHost,
): Promise<Record<string, string[]>> {
  const report: Record<string, string[]> = {};
  for (const item of host.listPlugins()) {
    const pid = String(item.id);
    const pluginSchema = item.storage_schema as string | null | undefined;
    if (!pluginSchema) continue;
    const reg = host.getPlugin(pid);
    if (!reg) continue;
    let migrations = discoverPluginMigrations(reg.definition);
    if (migrations.length === 0) {
      migrations = [defaultDocumentsMigration(pluginSchema)];
    }
    report[pid] = await applyPluginMigrations(db, pluginSchema, migrations, localProvider(reg.definition));
  }
  return report;
}
