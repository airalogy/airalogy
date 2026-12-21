/** Offline single-lab backup. Only restore trusted operator-created archives. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync,
  readFileSync, readdirSync, readSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { computeProtocolIrDigest, sha256Jcs } from "@airalogy/spec";
import { Database, type SqlExecutor } from "./db.js";
import { ProjectSecretStore } from "./storage.js";

type Options = { databaseUrl: string; storageDir: string; directory: string; keyFile?: string };
type FileEntry = { path: string; bytes: number; sha256: string };
type Manifest = {
  format: "airalogy-lab-v1";
  engine: "sqlite" | "postgresql";
  capturedAt: string;
  storageRoot: string;
  key: { mode: "environment" | "file"; fingerprint: string };
  files: FileEntry[];
  counts: { protocols: number; artifacts: number; snapshots: number; pending: number; staged: number; revisions: number };
};

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function inside(base: string, path: string) {
  const rel = relative(resolve(base), resolve(path));
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

function digest(file: string) {
  ensure(lstatSync(file).isFile(), "Expected a regular backup file");
  const fd = openSync(file, "r");
  const buf = Buffer.allocUnsafe(1024 * 1024);
  const hash = createHash("sha256");
  try {
    for (;;) {
      const bytes = readSync(fd, buf, 0, buf.length, null);
      if (!bytes) break;
      hash.update(buf.subarray(0, bytes));
    }
    return "sha256:" + hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

function inventory(root: string) {
  const entries: FileEntry[] = [];
  function walk(path: string) {
    const full = join(root, path);
    const st = lstatSync(full);
    if (st.isDirectory()) {
      for (const name of readdirSync(full).sort()) walk(join(path, name));
    } else {
      ensure(st.isFile(), "Symlinks and special files cannot be backed up");
      entries.push({ path, bytes: st.size, sha256: digest(full) });
    }
  }
  for (const name of ["blobs", "protocols", "staging"]) walk(name);
  return entries;
}

function copyTree(from: string, to: string, entries: FileEntry[]) {
  for (const name of ["blobs", "protocols", "staging"]) mkdirSync(join(to, name), { recursive: true, mode: 0o700 });
  for (const entry of entries) {
    const dest = join(to, entry.path);
    ensure(inside(to, dest), "Invalid storage path");
    mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
    copyFileSync(join(from, entry.path), dest, constants.COPYFILE_EXCL);
    ensure(digest(dest) === entry.sha256, "Storage changed during the copy");
  }
}

function recoveryKey(path: string) {
  const env = process.env.AIRALOGY_SECRET_KEY?.trim();
  const raw = env ? Buffer.from(env) : readFileSync(path);
  ensure(env || raw.length >= 32, "Invalid storage recovery key");
  const mode = env ? "environment" : "file";
  const fingerprint = createHash("sha256").update("airalogy-lab-v1/key/").update(raw).digest("hex");
  return { mode, fingerprint } as const;
}

function pgTool(url: string, file: string, restore: boolean) {
  const u = new URL(url);
  const cmd = restore ? "pg_restore" : "pg_dump";
  const args = restore ? ["--single-transaction", "--exit-on-error", "--dbname", decodeURIComponent(u.pathname.slice(1))] :
    ["--format=custom"];
  // Keep credentials off the command line. Stream directly to/from the file.
  const fd = openSync(file, restore ? "r" : "wx", 0o600);
  try {
    const proc = spawnSync(cmd, [...args, "--no-owner", "--no-acl"], {
      env: {
        PATH: process.env.PATH, PGHOST: u.hostname, PGPORT: u.port || "5432",
        PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password),
        PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
        PGSSLMODE: u.searchParams.get("sslmode") ?? process.env.PGSSLMODE,
      },
      stdio: restore ? [fd, "ignore", "pipe"] : ["ignore", fd, "pipe"],
    });
    if (proc.error) throw proc.error;
    ensure(proc.status === 0, cmd + " failed. " + String(proc.stderr).slice(0, 512));
  } finally {
    closeSync(fd);
  }
}

function sqlitePath(url: string) {
  return resolve(url.replace(/^sqlite(?:\+\w+)?:\/\//, ""));
}

async function validateReferences(db: SqlExecutor, root: string, files: FileEntry[], rebase?: string) {
  const byPath = new Map(files.map(f => [f.path, f.sha256]));
  const protocols = await db.queryAll("SELECT id,source_bundle_dir,ir_json,ir_digest FROM core_protocol_versions");
  for (const row of protocols) {
    const source = String(row.source_bundle_dir);
    ensure(isAbsolute(source) && inside(join(root, "protocols"), source), "Protocol source outside lab storage");
    const rel = relative(root, source);
    for (const name of ["protocol.aimd", "protocol.toml"])
      ensure(byPath.has(join(rel, name)), "Missing published source " + row.id);
    ensure(computeProtocolIrDigest(JSON.parse(String(row.ir_json))) === row.ir_digest, "Incorrect protocol IR");
    if (rebase) await db.execute("UPDATE core_protocol_versions SET source_bundle_dir=:dir WHERE id=:id",
      { dir: join(rebase, rel), id: row.id });
  }
  const artifacts = await db.queryAll("SELECT storage_rel_path,sha256 FROM core_artifacts");
  for (const row of artifacts)
    ensure(byPath.get(join("blobs", String(row.storage_rel_path))) === row.sha256, "Missing or corrupt attachment");
  const pending = await db.queryAll(`SELECT operation_id,prepared_payload_json FROM core_operations
    WHERE status IN ('pending_approval','approved')`);
  let staged = 0;
  for (const row of pending) {
    const payload = JSON.parse(String(row.prepared_payload_json ?? "null"));
    for (const a of payload?.staged_artifacts ?? []) {
      ensure(typeof a.sha256 === "string" &&
        byPath.get(join("staging", String(row.operation_id), a.artifact_id)) === a.sha256, "Missing staged evidence");
      staged++;
    }
  }
  const snapshots = await db.queryAll("SELECT project_id,protocol_id,items_json,snapshot_digest FROM core_snapshots");
  for (const r of snapshots) {
    const items = JSON.parse(String(r.items_json));
    ensure(sha256Jcs({ project_id: r.project_id, protocol_id: r.protocol_id, items }) === r.snapshot_digest,
      "Incorrect snapshot digest");
  }
  const revisions = Number((await db.queryOne("SELECT count(*) AS n FROM core_record_revisions"))!.n);
  return { protocols: protocols.length, artifacts: artifacts.length, snapshots: snapshots.length, pending: pending.length, staged, revisions };
}

function databaseFile(dir: string) {
  const path = join(dir, "database.dump");
  return { path: "database.dump", bytes: lstatSync(path).size, sha256: digest(path) };
}

export function verifyLabBackup(directory: string): Manifest {
  const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8")) as Manifest;
  ensure(manifest.format === "airalogy-lab-v1" && isAbsolute(manifest.storageRoot), "Unknown backup format");
  const actual = [databaseFile(directory), ...inventory(directory)];
  ensure(sha256Jcs(actual) === sha256Jcs(manifest.files), "Incomplete or corrupt backup");
  return manifest;
}

export async function createLabBackup(options: Options) {
  const { databaseUrl, directory, keyFile } = options;
  const root = resolve(options.storageDir);
  const db = new Database(databaseUrl);
  const keyPath = join(root, ".secret_master.key");
  const key = recoveryKey(keyPath);
  ensure(!inside(root, directory), "Choose a destination outside lab storage");
  if (key.mode === "file")
    ensure(keyFile && !inside(directory, keyFile) && !inside(root, keyFile), "Provide a separate recovery key destination");
  if (db.dialect === "sqlite") ensure(existsSync(sqlitePath(databaseUrl)), "Missing SQLite database");
  mkdirSync(directory, { mode: 0o700 });
  let createdKey = false;
  try {
    const manifest = await db.transaction(async tx => {
      if (tx.dialect === "postgresql") {
        const tables = await tx.queryAll<{ name: string }>(`SELECT quote_ident(schemaname)||'.'||quote_ident(tablename) AS name
          FROM pg_tables WHERE schemaname='public' OR schemaname ~ '^plugin_' ORDER BY 1`);
        ensure(tables.length, "Empty lab database");
        await tx.execute("LOCK TABLE " + tables.map(t => t.name).join(",") + " IN SHARE MODE NOWAIT");
      }
      await new ProjectSecretStore(db, root).verifyStoredSecrets();
      const capturedAt = new Date().toISOString();
      const dump = join(directory, "database.dump");
      if (tx.dialect === "postgresql") pgTool(databaseUrl, dump, false);
      else {
        // The outer connection holds BEGIN IMMEDIATE. VACUUM INTO uses a
        // separate reader so it includes committed WAL pages.
        const reader = new Database(databaseUrl);
        try { await reader.execute("VACUUM INTO :file", { file: dump }); }
        finally { await reader.close(); }
      }
      const files = inventory(root);
      const counts = await validateReferences(tx, root, files);
      copyTree(root, directory, files);
      return { format: "airalogy-lab-v1", engine: tx.dialect, capturedAt, storageRoot: root, key, counts,
        files: [databaseFile(directory), ...files] } satisfies Manifest;
    });
    if (key.mode === "file") {
      copyFileSync(keyPath, keyFile!, constants.COPYFILE_EXCL);
      createdKey = true;
      chmodSync(keyFile!, 0o600);
      ensure(recoveryKey(keyFile!).fingerprint === key.fingerprint, "Recovery key changed");
    }
    writeFileSync(join(directory, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    return verifyLabBackup(directory);
  } catch (error) {
    if (createdKey) rmSync(keyFile!, { force: true });
    rmSync(directory, { recursive: true, force: true });
    throw error;
  } finally { await db.close(); }
}

export async function restoreLabBackup(options: Options) {
  const started = Date.now();
  const { directory, databaseUrl, keyFile } = options;
  const root = resolve(options.storageDir);
  const manifest = verifyLabBackup(directory);
  const db = new Database(databaseUrl);
  ensure(db.dialect === manifest.engine, "Database engine mismatch");
  ensure(!existsSync(root) && !inside(directory, root), "Restore requires a new storage directory");
  ensure(manifest.key.mode === "environment" ? process.env.AIRALOGY_SECRET_KEY?.trim() : keyFile,
    "Wrong recovery key. Supply the original key using the same method as the source lab.");
  const key = recoveryKey(keyFile ?? "");
  ensure(key.mode === manifest.key.mode && key.fingerprint === manifest.key.fingerprint, "Wrong recovery key");
  const dump = join(directory, "database.dump");
  try {
    if (db.dialect === "postgresql") {
      ensure(!await db.queryOne(`SELECT 1 FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
        WHERE n.nspname NOT IN ('information_schema','pg_catalog') AND n.nspname NOT LIKE 'pg_%' LIMIT 1`),
        "Restore requires an empty database");
    } else {
      const path = sqlitePath(databaseUrl);
      ensure(!existsSync(path) && !existsSync(path + "-wal") && !existsSync(path + "-shm"), "SQLite target exists");
      mkdirSync(dirname(path), { recursive: true });
    }
    mkdirSync(dirname(root), { recursive: true, mode: 0o700 });
    mkdirSync(root, { mode: 0o700 });
    copyTree(directory, root, manifest.files.slice(1));
    if (key.mode === "file") {
      copyFileSync(keyFile!, join(root, ".secret_master.key"), constants.COPYFILE_EXCL);
      chmodSync(join(root, ".secret_master.key"), 0o600);
    }
    if (db.dialect === "postgresql") pgTool(databaseUrl, dump, true);
    else copyFileSync(dump, sqlitePath(databaseUrl), constants.COPYFILE_EXCL);
    const counts = await db.transaction(async tx => {
      await new ProjectSecretStore(db, root).verifyStoredSecrets();
      const result = await validateReferences(tx, manifest.storageRoot, inventory(root), root);
      ensure(sha256Jcs(result) === sha256Jcs(manifest.counts), "Restored inventory differs from backup");
      return result;
    });
    return { counts, capturedAt: manifest.capturedAt, restoreMs: Date.now() - started };
  } finally { await db.close(); }
}
