/**
 * Portable native Airalogy 2.0 `.aira` archive export and fail-closed import (pure JS `fflate` ZIP).
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { ExtensionHost } from "@airalogy/extension-host";
import { newUlidId, OperationError, utcNowIso } from "@airalogy/plugin-sdk";
import {
  RecordEngine,
  verifyRevisionChain,
  type BlockValidatorFn,
  type TypeRegistry,
} from "@airalogy/protocol-kernel";
import {
  computeProtocolIrDigest,
  computeRecordContentDigest,
  sha256Jcs,
  validatePluginManifest,
  validateProtocolIr,
} from "@airalogy/spec";
import { insertProtocolVersion } from "./core/protocolOps.js";
import type { Database } from "./db.js";
import type { AuditEventStore, LocalArtifactStore } from "./storage.js";
import { buildProtocolAndRecordVisualSnapshot } from "./visual.js";

function walkFiles(rootDir: string): string[] {
  const out: string[] = [];
  if (!existsSync(rootDir)) return out;
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir).sort()) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) visit(full);
      else if (st.isFile()) out.push(full);
    }
  };
  visit(rootDir);
  return out;
}

function assertPureZeroCodePack(pack: Record<string, unknown>, sourceName: string): void {
  const issues = validatePluginManifest(pack);
  if (issues.length > 0) {
    throw new OperationError(
      "invalid_capsule_pack",
      `Capsule declarative pack '${sourceName}' failed manifest schema validation: ${issues[0]!.path}: ${issues[0]!.message}`,
      { statusCode: 422 },
    );
  }
  const contribs = (pack.contributes as Record<string, unknown> | undefined) ?? {};
  const hasExecutableSurface =
    pack.layer !== "pack" ||
    Boolean(pack.storage) ||
    Boolean((contribs.routes as Record<string, unknown> | undefined)?.web_routes) ||
    Boolean((contribs.routes as Record<string, unknown> | undefined)?.api_entrypoint) ||
    Boolean((contribs.commands as unknown[] | undefined)?.length) ||
    Boolean((contribs.jobs as unknown[] | undefined)?.length);
  if (hasExecutableSurface) {
    throw new OperationError(
      "invalid_capsule_pack",
      `Fail-closed: capsule pack '${String(pack.id ?? sourceName)}' must be a pure zero-code L3 declarative pack (no routes, storage, commands, or jobs).`,
      { statusCode: 422 },
    );
  }
}

export async function exportProtocolAira(params: {
  db: Database;
  artifacts: LocalArtifactStore;
  projectId: string;
  protocolId: string;
  version?: string | null;
  host?: ExtensionHost | null;
}): Promise<{ data: Uint8Array; filename: string }> {
  const protoRow = params.version
    ? await params.db.queryOne<{
        protocol_id: string;
        version: string;
        ir_digest: string;
        ir_json: string;
        source_bundle_dir: string;
      }>(
        `SELECT protocol_id, version, ir_digest, ir_json, source_bundle_dir
         FROM core_protocol_versions
         WHERE project_id = :pid AND protocol_id = :proto_id AND version = :ver
         ORDER BY created_at DESC LIMIT 1`,
        { pid: params.projectId, proto_id: params.protocolId, ver: params.version },
      )
    : await params.db.queryOne<{
        protocol_id: string;
        version: string;
        ir_digest: string;
        ir_json: string;
        source_bundle_dir: string;
      }>(
        `SELECT protocol_id, version, ir_digest, ir_json, source_bundle_dir
         FROM core_protocol_versions
         WHERE project_id = :pid AND protocol_id = :proto_id
         ORDER BY created_at DESC LIMIT 1`,
        { pid: params.projectId, proto_id: params.protocolId },
      );

  if (!protoRow) {
    throw new OperationError(
      "protocol_not_found",
      `Protocol '${params.protocolId}' was not found in project '${params.projectId}'.`,
      { statusCode: 404 },
    );
  }

  const recRows = await params.db.queryAll<{ envelope_json: string }>(
    `SELECT envelope_json FROM core_record_revisions
     WHERE project_id = :pid AND protocol_id = :proto_id AND protocol_version = :ver
     ORDER BY created_at ASC`,
    { pid: params.projectId, proto_id: params.protocolId, ver: protoRow.version },
  );

  const ir = JSON.parse(protoRow.ir_json) as Record<string, unknown>;
  const records = recRows.map((r) => JSON.parse(r.envelope_json) as Record<string, unknown>);

  const aidSet = new Set<string>();
  for (const rec of records) {
    for (const att of (rec.artifacts as Array<Record<string, unknown>> | undefined) ?? []) {
      if (att && typeof att.artifact_id === "string") aidSet.add(att.artifact_id);
    }
  }
  const artifactIds = [...aidSet].sort();

  const artifactIndex: Array<Record<string, unknown>> = [];
  const artifactBlobs = new Map<string, { filename: string; data: Uint8Array }>();
  for (const aid of artifactIds) {
    const meta = await params.artifacts.getMeta(aid);
    if (!meta) continue;
    const blob = await params.artifacts.readBytes(aid);
    const safeName = basename(String(meta.filename || "blob.bin")) || "blob.bin";
    artifactIndex.push({
      artifact_id: meta.artifact_id,
      filename: safeName,
      media_type: meta.media_type,
      size_bytes: meta.size_bytes,
      sha256: meta.sha256,
    });
    artifactBlobs.set(aid, { filename: safeName, data: blob });
  }

  const zipEntries: Record<string, Uint8Array> = {};
  if (protoRow.source_bundle_dir && existsSync(protoRow.source_bundle_dir)) {
    for (const absPath of walkFiles(protoRow.source_bundle_dir)) {
      const rel = relative(protoRow.source_bundle_dir, absPath).split("\\").join("/");
      zipEntries[`protocol/files/${rel}`] = new Uint8Array(readFileSync(absPath));
    }
  }

  const recordContentDigests = records.map(
    (rec) => String((rec.integrity as Record<string, unknown>).content_digest),
  );

  // Portable Container Capsule metadata (L3 zero-code packs, required plugins, remote-job bindings, visual preview)
  const reqTypes = (
    ((ir.requires as Record<string, unknown> | undefined)?.types as Array<Record<string, unknown>>) ?? []
  ).map((t) => String(t.type_uri));
  const assignerNodes =
    ((ir.assigners as { nodes?: Array<Record<string, unknown>> } | undefined)?.nodes ?? []);
  const remoteJobTypes = [
    ...new Set(
      assignerNodes
        .filter((n) => (n.runtime as Record<string, unknown> | undefined)?.kind === "remote-job")
        .map((n) => String((n.runtime as Record<string, unknown>).job_type ?? ""))
        .filter(Boolean),
    ),
  ].sort();

  const bundledPackIds: string[] = [];
  const requiredPluginIds = new Set<string>();
  if (params.host) {
    const activeTypes = params.host.activeTypeManifests();
    for (const uri of reqTypes) {
      const tm = activeTypes[uri];
      if (tm && typeof tm.plugin_id === "string" && tm.plugin_id !== "airalogy.core") {
        requiredPluginIds.add(tm.plugin_id);
      }
    }
    const activePacks = params.host.activeDeclarativePacks();
    for (const pack of activePacks) {
      const pid = String(pack.id ?? "");
      if (pid && requiredPluginIds.has(pid)) {
        bundledPackIds.push(pid);
        zipEntries[`capsule/declarative_packs/${pid}.manifest.json`] = strToU8(
          JSON.stringify(pack, null, 2),
        );
      }
    }
  }
  bundledPackIds.sort();

  const capsuleEnv: Record<string, unknown> = {
    capsule_schema: "airalogy.capsule.v2.1",
    protocol_id: protoRow.protocol_id,
    protocol_version: protoRow.version,
    required_type_uris: [...reqTypes].sort(),
    required_plugin_ids: [...requiredPluginIds].sort(),
    bundled_declarative_packs: bundledPackIds,
    remote_job_types: remoteJobTypes,
  };
  zipEntries["capsule/environment.json"] = strToU8(JSON.stringify(capsuleEnv, null, 2));

  const latestRecord = records.length > 0 ? records[records.length - 1]! : null;
  const visualSnap = buildProtocolAndRecordVisualSnapshot({
    ir,
    record: latestRecord,
    typeRegistry: params.host ? params.host.activeTypeRegistry() : undefined,
    projectId: params.projectId,
  });
  if (visualSnap.visual_media.svg_inline) {
    zipEntries["capsule/visual_preview.svg"] = strToU8(visualSnap.visual_media.svg_inline);
  }
  const agentGuide = [
    `# Airalogy Portable Container Capsule — ${protoRow.protocol_id}@${protoRow.version}`,
    "",
    `- **IR Digest**: \`${protoRow.ir_digest}\``,
    `- **Records**: ${records.length} · **Artifacts**: ${artifactIndex.length}`,
    `- **Required Plugins**: ${[...requiredPluginIds].sort().join(", ") || "airalogy.core only"}`,
    `- **Bundled L3 Zero-Code Packs**: ${bundledPackIds.join(", ") || "none"}`,
    `- **Remote-Job Bindings**: ${remoteJobTypes.join(", ") || "none"}`,
    "",
    "---",
    "",
    visualSnap.markdown_wireframe,
  ].join("\n");
  zipEntries["capsule/AGENT_GUIDE.md"] = strToU8(agentGuide);

  const manifest: Record<string, unknown> = {
    archive_version: 2,
    format: "airalogy.aira.v2",
    exported_at: utcNowIso(),
    protocol_id: protoRow.protocol_id,
    protocol_version: protoRow.version,
    ir_digest: protoRow.ir_digest,
    record_count: records.length,
    artifact_count: artifactIndex.length,
    record_content_digests: recordContentDigests,
    capsule_summary: {
      capsule_schema: "airalogy.capsule.v2.1",
      bundled_declarative_packs: bundledPackIds,
      required_plugin_ids: [...requiredPluginIds].sort(),
      remote_job_types: remoteJobTypes,
      has_visual_preview: Boolean(visualSnap.visual_media.svg_inline),
    },
  };
  manifest.archive_digest = sha256Jcs({
    protocol_id: manifest.protocol_id,
    protocol_version: manifest.protocol_version,
    ir_digest: manifest.ir_digest,
    record_content_digests: recordContentDigests,
    artifacts: artifactIndex,
  });

  zipEntries["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2));
  zipEntries["protocol/protocol.ir.json"] = strToU8(JSON.stringify(ir, null, 2));
  records.forEach((rec, idx) => {
    const recName = `${String(rec.record_id)}_r${String(rec.revision)}_${String(idx).padStart(4, "0")}.json`;
    zipEntries[`records/${recName}`] = strToU8(JSON.stringify(rec, null, 2));
  });
  zipEntries["artifacts/index.json"] = strToU8(JSON.stringify(artifactIndex, null, 2));
  for (const [aid, { filename, data }] of artifactBlobs.entries()) {
    zipEntries[`artifacts/${aid}/${filename}`] = data;
  }

  const zipped = zipSync(zipEntries, { level: 6 });
  const safeProto = protoRow.protocol_id.replaceAll("/", "_");
  return { data: zipped, filename: `${safeProto}@${protoRow.version}.aira` };
}

export async function importProtocolAira(params: {
  db: Database;
  artifacts: LocalArtifactStore;
  events: AuditEventStore;
  storageDir: string;
  projectId: string;
  orgId: string;
  actorId: string;
  archiveBytes: Uint8Array;
  typeRegistry?: TypeRegistry;
  blockValidators?: Record<string, BlockValidatorFn>;
  host?: ExtensionHost | null;
  allowAutoRegisterDeclarativePacks?: boolean;
}): Promise<Record<string, unknown>> {
  const proj = await params.db.queryOne("SELECT id FROM core_projects WHERE id = :id", {
    id: params.projectId,
  });
  if (!proj) {
    throw new OperationError("project_not_found", `Project '${params.projectId}' not found.`, {
      statusCode: 404,
    });
  }

  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(params.archiveBytes);
  } catch (err) {
    throw new OperationError(
      "invalid_aira_archive",
      `Not a valid ZIP/.aira archive: ${err instanceof Error ? err.message : String(err)}`,
      { statusCode: 422 },
    );
  }

  if (!files["manifest.json"] || !files["protocol/protocol.ir.json"]) {
    throw new OperationError(
      "invalid_aira_archive",
      "Archive is missing required manifest.json or protocol/protocol.ir.json.",
      { statusCode: 422 },
    );
  }

  const manifest = JSON.parse(strFromU8(files["manifest.json"]!)) as Record<string, unknown>;
  if (manifest.archive_version !== 2) {
    throw new OperationError(
      "unsupported_archive_version",
      `Expected native 2.0 archive_version=2, got ${JSON.stringify(manifest.archive_version)}.`,
      { statusCode: 422 },
    );
  }

  const ir = JSON.parse(strFromU8(files["protocol/protocol.ir.json"]!)) as Record<string, unknown>;
  const irIssues = validateProtocolIr(ir);
  if (irIssues.length > 0) {
    throw new OperationError(
      "invalid_protocol_ir",
      `Archive protocol.ir.json failed contract validation: ${irIssues[0]!.path}: ${irIssues[0]!.message}`,
      { statusCode: 422 },
    );
  }
  const recomputedIrDigest = computeProtocolIrDigest(ir);
  if (recomputedIrDigest !== ir.ir_digest || recomputedIrDigest !== manifest.ir_digest) {
    throw new OperationError(
      "ir_digest_mismatch",
      "Fail-closed: protocol IR digest does not match canonical RFC 8785 JCS SHA-256.",
      { statusCode: 422 },
    );
  }

  // 0. Validate & optionally auto-register bundled L3 zero-code declarative packs (fail-closed purity check)
  const importedDeclarativePacks: string[] = [];
  const packMembers = Object.keys(files)
    .filter((n) => n.startsWith("capsule/declarative_packs/") && n.endsWith(".manifest.json"))
    .sort();
  for (const member of packMembers) {
    const pack = JSON.parse(strFromU8(files[member]!)) as Record<string, unknown>;
    assertPureZeroCodePack(pack, member);
    const pid = String(pack.id);
    if (
      params.host &&
      params.allowAutoRegisterDeclarativePacks !== false &&
      !params.host.getPlugin(pid)
    ) {
      params.host.registerDeclarativePack(pack);
      importedDeclarativePacks.push(pid);
    }
  }
  const capsuleEnv = files["capsule/environment.json"]
    ? (JSON.parse(strFromU8(files["capsule/environment.json"]!)) as Record<string, unknown>)
    : null;
  const effectiveTypeRegistry =
    importedDeclarativePacks.length > 0 && params.host
      ? params.host.activeTypeRegistry()
      : params.typeRegistry;

  // 1. Verify all artifacts BEFORE persisting anything
  const artifactIndex = files["artifacts/index.json"]
    ? (JSON.parse(strFromU8(files["artifacts/index.json"]!)) as Array<Record<string, unknown>>)
    : [];
  const verifiedArtifacts: Array<{ entry: Record<string, unknown>; blob: Uint8Array }> = [];
  for (const entry of artifactIndex) {
    const aid = String(entry.artifact_id);
    const fname = basename(String(entry.filename || "blob.bin")) || "blob.bin";
    const member = `artifacts/${aid}/${fname}`;
    const rawBlob = files[member];
    if (!rawBlob) {
      throw new OperationError(
        "missing_archive_artifact",
        `Archive missing artifact payload '${member}'.`,
        { statusCode: 422 },
      );
    }
    const actualSha = `sha256:${createHash("sha256").update(rawBlob).digest("hex")}`;
    if (actualSha !== entry.sha256) {
      throw new OperationError(
        "artifact_sha256_mismatch",
        `Fail-closed: artifact '${aid}' SHA-256 mismatch.`,
        { statusCode: 422 },
      );
    }
    verifiedArtifacts.push({ entry, blob: rawBlob });
  }

  // 2. Verify all record envelopes + revision chains BEFORE persisting
  const recordMembers = Object.keys(files)
    .filter((n) => n.startsWith("records/") && n.endsWith(".json"))
    .sort();
  const verifiedRecords: Array<Record<string, unknown>> = [];
  const engine = new RecordEngine(ir, {
    typeRegistry: effectiveTypeRegistry,
    blockValidators: params.blockValidators,
  });

  for (const member of recordMembers) {
    const rec = JSON.parse(strFromU8(files[member]!)) as Record<string, unknown>;
    const issues = engine.validateRecord(rec);
    if (issues.length > 0) {
      throw new OperationError(
        "record_validation_failed",
        `Record '${member}' failed validation: ${issues[0]!.path}: ${issues[0]!.message}`,
        { statusCode: 422 },
      );
    }
    const recomputedContent = computeRecordContentDigest(rec);
    if (recomputedContent !== (rec.integrity as Record<string, unknown>).content_digest) {
      throw new OperationError(
        "content_digest_mismatch",
        `Fail-closed: record '${String(rec.record_id)}' content_digest tampered or corrupted.`,
        { statusCode: 422 },
      );
    }
    verifiedRecords.push(rec);
  }

  const recordsById = new Map<string, Array<Record<string, unknown>>>();
  for (const rec of verifiedRecords) {
    const rid = String(rec.record_id);
    const list = recordsById.get(rid) ?? [];
    list.push(rec);
    recordsById.set(rid, list);
  }
  for (const [rid, revList] of recordsById.entries()) {
    const { valid, errors } = verifyRevisionChain(revList);
    if (!valid) {
      throw new OperationError(
        "revision_chain_invalid",
        `Fail-closed: record '${rid}' revision chain verification failed: ${errors.join("; ")}`,
        { statusCode: 422 },
      );
    }
  }

  // 3. Verify archive digest
  const expectedArchiveDigest = sha256Jcs({
    protocol_id: manifest.protocol_id,
    protocol_version: manifest.protocol_version,
    ir_digest: manifest.ir_digest,
    record_content_digests: verifiedRecords.map(
      (r) => (r.integrity as Record<string, unknown>).content_digest,
    ),
    artifacts: artifactIndex,
  });
  if (manifest.archive_digest && manifest.archive_digest !== expectedArchiveDigest) {
    throw new OperationError(
      "archive_digest_mismatch",
      "Fail-closed: archive manifest digest verification failed.",
      { statusCode: 422 },
    );
  }

  // 4. Extract protocol source files safely
  const proto = ir.protocol as Record<string, unknown>;
  const protoId = String(proto.id);
  const protoVer = String(proto.version);
  const sources: Record<string, Uint8Array> = Object.create(null);
  for (const [member, content] of Object.entries(files)) {
    if (!member.startsWith("protocol/files/") || member.endsWith("/")) continue;
    sources[member.slice("protocol/files/".length)] = content;
  }

  // 5–7. Attach sources, portable artifacts, envelopes and audit atomically.
  let importedArtifacts = 0;
  let protocolCreated = false;
  let importedRecords = 0;
  let skippedRecords = 0;
  const preservedDigests: string[] = [];

  await params.db.transaction(async (tx) => {
    protocolCreated = await insertProtocolVersion(params.db, join(params.storageDir, "protocols"), {
      org_id: params.orgId, project_id: params.projectId, protocol_id: protoId, version: protoVer,
      ir_digest: recomputedIrDigest, ir_json: JSON.stringify(ir), published_by: params.actorId,
    }, sources);
    if (!protocolCreated) {
      const existingProto = await tx.queryOne<{ ir_digest: string }>(
        `SELECT ir_digest FROM core_protocol_versions
         WHERE org_id = :org AND project_id = :pid AND protocol_id = :proto_id AND version = :ver`,
        { org: params.orgId, pid: params.projectId, proto_id: protoId, ver: protoVer },
      );
      if (existingProto?.ir_digest !== recomputedIrDigest) {
        throw new OperationError(
          "protocol_version_conflict",
          `Project '${params.projectId}' already has ${protoId}@${protoVer} with a different ir_digest.`,
          { statusCode: 409 },
        );
      }
    }

    for (const { entry, blob } of verifiedArtifacts) {
      const oldAid = String(entry.artifact_id);
      const existingMeta = await params.artifacts.getMeta(oldAid);
      if (existingMeta) {
        if (existingMeta.sha256 !== entry.sha256) {
          throw new OperationError(
            "artifact_id_conflict",
            `Artifact '${oldAid}' already exists with a different SHA-256 digest.`,
            { statusCode: 409 },
          );
        }
      } else {
        await params.artifacts.putBytes(blob, {
          filename: String(entry.filename),
          mediaType: String(entry.media_type),
          orgId: params.orgId,
          projectId: params.projectId,
          uploadedBy: params.actorId,
          artifactId: oldAid,
        });
        importedArtifacts += 1;
      }
    }

    for (const rec of verifiedRecords) {
      const existingRec = await tx.queryOne<{ content_digest: string }>(
        `SELECT content_digest FROM core_record_revisions
         WHERE project_id = :pid AND record_id = :rid AND revision = :rev`,
        { pid: params.projectId, rid: rec.record_id, rev: rec.revision },
      );
      if (existingRec) {
        skippedRecords += 1;
        preservedDigests.push(existingRec.content_digest);
        continue;
      }
      const integrity = rec.integrity as Record<string, unknown>;
      const audit = rec.audit as Record<string, unknown>;
      await tx.execute(
        `INSERT INTO core_record_revisions
          (id, org_id, project_id, protocol_id, protocol_version, record_id, revision, lifecycle_state,
           content_digest, revision_digest, parent_revision_digest, envelope_json, created_at)
         VALUES
          (:id, :org_id, :project_id, :protocol_id, :protocol_version, :record_id, :revision, :lifecycle_state,
           :content_digest, :revision_digest, :parent_revision_digest, :envelope_json, :created_at)`,
        {
          id: newUlidId("rrv"),
          org_id: params.orgId,
          project_id: params.projectId,
          protocol_id: protoId,
          protocol_version: protoVer,
          record_id: rec.record_id,
          revision: rec.revision,
          lifecycle_state: rec.lifecycle_state,
          content_digest: integrity.content_digest,
          revision_digest: integrity.revision_digest,
          parent_revision_digest: audit.parent_revision_digest ?? null,
          envelope_json: JSON.stringify(rec),
          created_at: utcNowIso(),
        },
      );
      importedRecords += 1;
      preservedDigests.push(String(integrity.content_digest));
    }

    await params.events.emit({
      eventType: "archive.imported",
      actorId: params.actorId,
      resourceDomain: "records",
      orgId: params.orgId,
      projectId: params.projectId,
      payload: {
        protocol_id: protoId,
        version: protoVer,
        ir_digest: recomputedIrDigest,
        imported_records: importedRecords,
        skipped_records: skippedRecords,
        imported_artifacts: importedArtifacts,
      },
    });
  });

  return {
    protocol_id: protoId,
    version: protoVer,
    ir_digest: recomputedIrDigest,
    protocol_created: protocolCreated,
    imported_records: importedRecords,
    skipped_records: skippedRecords,
    imported_artifacts: importedArtifacts,
    preserved_content_digests: preservedDigests,
    imported_declarative_packs: importedDeclarativePacks,
    capsule_environment: capsuleEnv,
  };
}

/**
 * Pure offline inspector for `.aira` v2 / v2.1 Portable Container Capsules (used by `airalogy capsule inspect`).
 */
export function inspectAiraCapsule(archiveBytes: Uint8Array): {
  manifest: Record<string, unknown>;
  digest_verified: boolean;
  ir: Record<string, unknown>;
  record_count: number;
  artifact_count: number;
  capsule_environment: Record<string, unknown> | null;
  declarative_packs: Array<Record<string, unknown>>;
  visual_preview_svg: string | null;
  agent_guide_markdown: string;
} {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(archiveBytes);
  } catch (err) {
    throw new OperationError(
      "invalid_aira_archive",
      `Not a valid ZIP/.aira archive: ${err instanceof Error ? err.message : String(err)}`,
      { statusCode: 422 },
    );
  }
  if (!files["manifest.json"] || !files["protocol/protocol.ir.json"]) {
    throw new OperationError(
      "invalid_aira_archive",
      "Archive missing manifest.json or protocol/protocol.ir.json.",
      { statusCode: 422 },
    );
  }
  const manifest = JSON.parse(strFromU8(files["manifest.json"]!)) as Record<string, unknown>;
  const ir = JSON.parse(strFromU8(files["protocol/protocol.ir.json"]!)) as Record<string, unknown>;
  const artifactIndex = files["artifacts/index.json"]
    ? (JSON.parse(strFromU8(files["artifacts/index.json"]!)) as Array<Record<string, unknown>>)
    : [];
  const expectedArchiveDigest = sha256Jcs({
    protocol_id: manifest.protocol_id,
    protocol_version: manifest.protocol_version,
    ir_digest: manifest.ir_digest,
    record_content_digests: manifest.record_content_digests ?? [],
    artifacts: artifactIndex,
  });
  const digestVerified =
    expectedArchiveDigest === manifest.archive_digest &&
    computeProtocolIrDigest(ir) === manifest.ir_digest;

  const packMembers = Object.keys(files)
    .filter((n) => n.startsWith("capsule/declarative_packs/") && n.endsWith(".manifest.json"))
    .sort();
  const declarativePacks = packMembers.map((m) => {
    const pack = JSON.parse(strFromU8(files[m]!)) as Record<string, unknown>;
    assertPureZeroCodePack(pack, m);
    return pack;
  });

  const capsuleEnvironment = files["capsule/environment.json"]
    ? (JSON.parse(strFromU8(files["capsule/environment.json"]!)) as Record<string, unknown>)
    : null;
  const recordMembers = Object.keys(files)
    .filter((n) => n.startsWith("records/") && n.endsWith(".json"))
    .sort();
  const latestRec =
    recordMembers.length > 0
      ? (JSON.parse(strFromU8(files[recordMembers[recordMembers.length - 1]!]!)) as Record<
          string,
          unknown
        >)
      : null;

  let visualPreviewSvg = files["capsule/visual_preview.svg"]
    ? strFromU8(files["capsule/visual_preview.svg"]!)
    : null;
  let agentGuide = files["capsule/AGENT_GUIDE.md"]
    ? strFromU8(files["capsule/AGENT_GUIDE.md"]!)
    : null;

  if (!visualPreviewSvg || !agentGuide) {
    const snap = buildProtocolAndRecordVisualSnapshot({ ir, record: latestRec });
    visualPreviewSvg ??= snap.visual_media.svg_inline ?? null;
    agentGuide ??= snap.markdown_wireframe;
  }

  return {
    manifest,
    digest_verified: digestVerified,
    ir,
    record_count: recordMembers.length,
    artifact_count: artifactIndex.length,
    capsule_environment: capsuleEnvironment,
    declarative_packs: declarativePacks,
    visual_preview_svg: visualPreviewSvg,
    agent_guide_markdown: agentGuide,
  };
}
