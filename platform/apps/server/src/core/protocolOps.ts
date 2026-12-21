/**
 * Protocol lifecycle operations (`protocols.*`) for `airalogy.core`.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { ExtensionHost } from "@airalogy/extension-host";
import {
  newUlidId,
  OperationError,
  utcNowIso,
  type CommitHandler,
  type OperationContext,
  type OperationHandler,
  type PrepareHandler,
  type PrepareResult,
} from "@airalogy/plugin-sdk";
import {
  checkIrCompatibility,
  compileProtocolSources,
  lintProtocolIr,
  migrateAimdToV2,
  ProtocolCompileError,
  ProtocolMigrationError,
} from "@airalogy/protocol-kernel";
import { computeProtocolIrDigest, sha256Jcs } from "@airalogy/spec";
import { projectVersions } from "./world.js";
import type { Database } from "../db.js";

export type ProtocolVersionRow = Record<string, unknown> & {
  id: string;
  org_id: string;
  project_id: string;
  protocol_id: string;
  version: string;
  ir_digest: string;
  ir_json: string;
  source_bundle_dir: string;
  published_by: string;
  created_at: string;
};

export type ProtocolLookupFn = (
  projectId: string,
  protocolId: string,
  version?: string | null,
) => Promise<ProtocolVersionRow | null>;

export function validateSafeSourceFiles(files: Record<string, string>): void {
  if (!("protocol.aimd" in files) || !("protocol.toml" in files)) {
    throw new OperationError(
      "invalid_source_bundle",
      "Protocol bundle must contain both 'protocol.aimd' and 'protocol.toml'.",
      { statusCode: 422 },
    );
  }
  for (const relPath of Object.keys(files)) {
    const parts = relPath.split(/[\\/]/);
    if (
      isAbsolute(relPath) ||
      parts.includes("..") ||
      relPath.startsWith(".") ||
      relPath.includes("/.")
    ) {
      throw new OperationError(
        "invalid_source_bundle",
        `Unsafe file path in protocol source bundle: '${relPath}'`,
        { statusCode: 422 },
      );
    }
  }
}

// Publish and archive import use the same uniqueness boundary. Insert the
// invisible row first. Only its owner writes an exclusive, immutable directory.
// Legacy rows keep their original paths, even if two slugs normalize alike.
export async function insertProtocolVersion(
  db: Database,
  protocolsRoot: string,
  row: Pick<ProtocolVersionRow, "org_id" | "project_id" | "protocol_id" | "version" | "ir_digest" | "ir_json" | "published_by">,
  files: Record<string, string | Uint8Array>,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const id = newUlidId("pver");
    const dir = resolve(protocolsRoot, id);
    const inserted = await tx.execute(
      `INSERT INTO core_protocol_versions
        (id, org_id, project_id, protocol_id, version, ir_digest, ir_json, source_bundle_dir, published_by, created_at)
       VALUES
        (:id, :org_id, :project_id, :protocol_id, :version, :ir_digest, :ir_json, :source_bundle_dir, :published_by, :created_at)
       ON CONFLICT (project_id, protocol_id, version) DO NOTHING`,
      { ...row, id, source_bundle_dir: dir, created_at: utcNowIso() },
    );
    if (!inserted) return false;
    mkdirSync(protocolsRoot, { recursive: true });
    mkdirSync(dir);
    db.afterRollback(() => rmSync(dir, { recursive: true, force: true }));
    for (const [path, content] of Object.entries(files)) {
      if (isAbsolute(path) || path.includes("\\") || path.split("/").some((p) => !p || p === "." || p === "..")) {
        throw new OperationError("invalid_source_bundle", "Invalid protocol file path.", { statusCode: 422 });
      }
      const target = join(dir, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, { flag: "wx" });
    }
    return true;
  });
}

export function readBundleFiles(bundleDir: string | undefined | null): Record<string, string> | undefined {
  if (!bundleDir || !existsSync(bundleDir)) return undefined;
  const root = resolve(bundleDir);
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const st = statSync(full);
        if (st.size <= 512 * 1024) {
          const rel = relative(root, full).replaceAll("\\", "/");
          out[rel] = readFileSync(full, "utf8");
        }
      }
    }
  };
  try {
    walk(root);
    return Object.keys(out).length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

export function verifyProtocolContext(
  protoRow: ProtocolVersionRow,
  expectedIrDigest?: unknown,
): void {
  if (expectedIrDigest !== undefined && expectedIrDigest !== null && protoRow.ir_digest !== String(expectedIrDigest)) {
    throw new OperationError(
      "protocol_context_mismatch",
      `Protocol context mismatch for ${protoRow.protocol_id}@${protoRow.version}: expected ir_digest ${String(expectedIrDigest)}, found ${protoRow.ir_digest}.`,
      {
        statusCode: 409,
        details: {
          protocol_id: protoRow.protocol_id,
          protocol_version: protoRow.version,
          expected_ir_digest: String(expectedIrDigest),
          actual_ir_digest: protoRow.ir_digest,
        },
      },
    );
  }
}

export function makeProtocolLookup(db: Database): ProtocolLookupFn {
  return async (projectId, protocolId, version) => {
    if (version !== undefined && version !== null) {
      return db.queryOne<ProtocolVersionRow>(
        `SELECT * FROM core_protocol_versions
         WHERE project_id = :pid AND protocol_id = :proto_id AND version = :ver
         ORDER BY created_at DESC LIMIT 1`,
        { pid: projectId, proto_id: protocolId, ver: version },
      );
    }
    return db.queryOne<ProtocolVersionRow>(
      `SELECT * FROM core_protocol_versions
       WHERE project_id = :pid AND protocol_id = :proto_id
       ORDER BY created_at DESC LIMIT 1`,
      { pid: projectId, proto_id: protocolId },
    );
  };
}

export function buildProtocolOperations(params: {
  db: Database;
  protocolsRoot: string;
  host: ExtensionHost;
  getLatestProtocolRow: ProtocolLookupFn;
}): {
  handlers: Record<string, OperationHandler>;
  prepareHandlers: Record<string, PrepareHandler>;
  commitHandlers: Record<string, CommitHandler>;
} {
  const { db, protocolsRoot, host, getLatestProtocolRow } = params;

  const makeEntrypointVerifier =
    (files: Record<string, string>) =>
    (entrypoint: string): void => {
      const [relPath, fnName] = entrypoint.split(":");
      if (!relPath || !fnName) {
        throw new ProtocolCompileError(`Invalid python-worker entrypoint '${entrypoint}'`);
      }
      const src = files[relPath];
      if (src === undefined) {
        throw new ProtocolCompileError(
          `Python worker script '${relPath}' referenced by '${entrypoint}' is missing from bundle`,
        );
      }
      const defRe = new RegExp(`^\\s*(?:async\\s+)?def\\s+${fnName}\\s*\\(`, "m");
      if (!defRe.test(src)) {
        throw new ProtocolCompileError(
          `Python worker function '${fnName}' not found in '${relPath}'`,
        );
      }
    };

  const compileFromArgs = (args: Record<string, unknown>): Record<string, unknown> => {
    const files = args.files as Record<string, string>;
    validateSafeSourceFiles(files);
    let ir: Record<string, unknown>;
    try {
      ir = compileProtocolSources(files["protocol.aimd"]!, files["protocol.toml"]!, {
        registry: host.activeTypeRegistry(),
        allowedBlockUris: new Set(Object.keys(host.activeAimdBlocks())),
        verifyPythonEntrypoint: makeEntrypointVerifier(files),
      });
    } catch (err) {
      if (err instanceof ProtocolCompileError || err instanceof Error) {
        throw new OperationError("protocol_compile_failed", err.message, { statusCode: 422 });
      }
      throw err;
    }
    host.verifyProtocolDependencies(ir, files["protocol.toml"]);
    return ir;
  };

  const handlers: Record<string, OperationHandler> = {
    "protocols.list": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const rows = await db.queryAll<ProtocolVersionRow & { reference_id: string | null }>(
        `SELECT v.*, d.protocol_id AS reference_id FROM core_protocol_versions v
         LEFT JOIN core_reference_datasets d USING (org_id, project_id, protocol_id)
         WHERE v.org_id = :org_id AND v.project_id = :pid
         ORDER BY CASE WHEN d.protocol_id IS NULL THEN 0 ELSE 1 END, v.created_at DESC, v.protocol_id`,
        { org_id: ctx.orgId, pid: String(args.project_id) },
      );
      return {
        items: (await projectVersions(db,ctx,rows)).map((r) => {
          const ir = JSON.parse(r.ir_json) as Record<string, unknown>;
          const proto = ir.protocol as Record<string, unknown>;
          const tab = ((ir.exports as Record<string, unknown>)?.tabular_contract ?? {}) as Record<
            string,
            unknown
          >;
          return {
            protocol_id: r.protocol_id,
            version: r.version,
            ir_digest: r.ir_digest,
            title: proto.title,
            ...(r.reference_id ? { reference_only: true } : {}),
            ...(proto.description ? { description: proto.description } : {}),
            csv_compatible: Boolean(tab.csv_compatible),
            published_by: r.published_by,
            created_at: r.created_at,
          };
        }),
      };
    },

    "protocols.get": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const row = ctx.asOf
        ? (
            await projectVersions(
              db,
              ctx,
              await db.queryAll<ProtocolVersionRow & { reference_id: null }>(
                "SELECT *, NULL AS reference_id FROM core_protocol_versions WHERE org_id=:org AND project_id=:pid AND protocol_id=:proto ORDER BY created_at DESC",
                { org: ctx.orgId, pid: ctx.projectId, proto: String(args.protocol_id) },
              ),
            )
          ).find((v) => !args.version || v.version === args.version)
        : await getLatestProtocolRow(
            String(args.project_id),
            String(args.protocol_id),
            typeof args.version === "string" ? args.version : null,
          );
      if (!row || row.org_id !== ctx.orgId) {
        throw new OperationError("protocol_not_found", "Protocol version not found.", {
          statusCode: 404,
        });
      }
      const files = readBundleFiles(row.source_bundle_dir);
      return {
        protocol_id: row.protocol_id,
        version: row.version,
        ir_digest: row.ir_digest,
        ir: JSON.parse(row.ir_json),
        ...(files ? { files } : {}),
        published_by: row.published_by,
        created_at: row.created_at,
      };
    },

    "protocols.compile_preview": async (ctx: OperationContext, args: Record<string, unknown>) => {
      const ir = compileFromArgs(args);
      const proto = ir.protocol as Record<string, unknown>;
      const prev = await getLatestProtocolRow(String(args.project_id), String(proto.id), null);
      const compat =
        prev && prev.org_id === ctx.orgId
          ? checkIrCompatibility(JSON.parse(prev.ir_json) as Record<string, unknown>, ir)
          : { classification: "compatible", suggested_bump: "minor", changes: [] };
      return {
        ir,
        ir_digest: ir.ir_digest,
        previous_version: prev && prev.org_id === ctx.orgId ? prev.version : null,
        compatibility: compat,
        diagnostics: lintProtocolIr(ir),
      };
    },

    "protocols.modernize_aimd": async (_ctx: OperationContext, args: Record<string, unknown>) => {
      const files = args.files as Record<string, string>;
      validateSafeSourceFiles(files);
      try {
        const res = migrateAimdToV2(files["protocol.aimd"]!, files["protocol.toml"]!, {
          registry: host.activeTypeRegistry(),
          verifyPythonEntrypoint: makeEntrypointVerifier(files),
        });
        return res as unknown as Record<string, unknown>;
      } catch (err) {
        if (err instanceof ProtocolMigrationError) {
          throw new OperationError("protocol_migration_blocked", err.message, {
            statusCode: 422,
            details: { diffs: err.diffs },
          });
        }
        throw new OperationError(
          "protocol_compile_failed",
          err instanceof Error ? err.message : String(err),
          { statusCode: 422 },
        );
      }
    },
  };

  const prepareHandlers: Record<string, PrepareHandler> = {
    "protocols.publish": async (_ctx: OperationContext, args: Record<string, unknown>): Promise<PrepareResult> => {
      const projectId = String(args.project_id);
      const ir = compileFromArgs(args);
      const proto = ir.protocol as Record<string, unknown>;
      const protoId = String(proto.id);
      const version = String(proto.version);

      const existing = await getLatestProtocolRow(projectId, protoId, version);
      if (existing) {
        throw new OperationError(
          "protocol_version_exists",
          `Protocol ${protoId}@${version} is already published and immutable.`,
          { statusCode: 409 },
        );
      }

      const prev = await getLatestProtocolRow(projectId, protoId, null);
      const compat = prev
        ? checkIrCompatibility(JSON.parse(prev.ir_json) as Record<string, unknown>, ir)
        : { classification: "compatible", suggested_bump: "minor", changes: [] };

      const assignerNodes = ((ir.assigners as Record<string, unknown>)?.nodes ?? []) as unknown[];
      const tab = ((ir.exports as Record<string, unknown>)?.tabular_contract ?? {}) as Record<
        string,
        unknown
      >;
      return {
        summary: `Publish ${protoId}@${version} (static compile passed, zero exec)`,
        bound_digest: String(ir.ir_digest),
        prepared_payload: { ir, files: { ...(args.files as Record<string, string>) } },
        diff: { previous_version: prev ? prev.version : null, compatibility: compat },
        details: {
          protocol_id: protoId,
          version,
          ir_digest: ir.ir_digest,
          assigner_count: assignerNodes.length,
          csv_compatible: Boolean(tab.csv_compatible),
        },
      };
    },
  };

  const commitHandlers: Record<string, CommitHandler> = {
    "protocols.publish": async (
      ctx: OperationContext,
      args: Record<string, unknown>,
      prepared: Record<string, unknown>,
    ) => {
      const projectId = String(args.project_id);
      const ir = prepared.ir as Record<string, unknown> | undefined;
      const files = (prepared.files ?? args.files) as Record<string, string>;
      if (!ir || typeof ir !== "object") {
        throw new OperationError("preview_digest_mismatch", "Missing prepared Protocol IR.", {
          statusCode: 409,
        });
      }
      const recomputedDigest = computeProtocolIrDigest(ir);
      const expectedBound = prepared._expected_bound_digest as string | undefined;
      if (
        recomputedDigest !== ir.ir_digest || (expectedBound && recomputedDigest !== expectedBound) ||
        !files || !args.files || sha256Jcs(files) !== sha256Jcs(args.files)
      ) {
        throw new OperationError(
          "preview_digest_mismatch",
          "Prepared protocol or sources do not match the reviewed publication.",
          { statusCode: 409 },
        );
      }
      host.verifyProtocolDependencies(ir, files?.["protocol.toml"]);

      const proto = ir.protocol as Record<string, unknown>;
      const protoId = String(proto.id);
      const version = String(proto.version);
      validateSafeSourceFiles(files);
      const created = await insertProtocolVersion(db, protocolsRoot, {
        org_id: ctx.orgId, project_id: projectId, protocol_id: protoId, version,
        ir_digest: recomputedDigest, ir_json: JSON.stringify(ir), published_by: ctx.actorId,
      }, files);
      if (!created) {
        throw new OperationError(
          "protocol_version_exists",
          `Protocol ${protoId}@${version} is already published and immutable.`,
          { statusCode: 409 },
        );
      }

      return {
        protocol_id: protoId,
        version,
        ir_digest: ir.ir_digest,
        ir,
      };
    },
  };

  return { handlers, prepareHandlers, commitHandlers };
}
