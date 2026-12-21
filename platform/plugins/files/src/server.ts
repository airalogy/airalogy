/**
 * Official L2 `airalogy.files` Domain Plugin — Raw Evidence Library, Triage & Extraction Queue.
 *
 * Owns isolated PostgreSQL schema `plugin_files` (`items` + `extractions`):
 * - Lazily indexes all SHA-256 `core_artifacts` uploaded to a project (via Files, Co-Pilot, Records, or Mail)
 * - Supports historical `captured_at` dates, `source_kind` classification, OCR transcription storage, and tags
 * - Persists provenance-backed Agent extraction proposals (`ext_*`) with mandatory confidence levels,
 *   evidence quotes, explicit `ambiguity_flag` annotations, and proposed actions
 * - Fail-closed anti-confused-deputy boundary: `airalogy.files` NEVER executes `proposed_actions` on behalf
 *   of callers; humans execute each action directly with their own session/grant and record the outcome.
 */

import { sha256Jcs } from "@airalogy/spec";
import {
  agentSkillSpec,
  commandsManifest,
  visibleAt,
  definePlugin,
  projectEvidenceProvider,
  extension,
  newUlidId,
  objSchema,
  officialManifest,
  OperationError,
  operationSpec,
  pluginDep,
  strSchema,
  utcNowIso,
  type OperationContext,
  type PluginDefinition,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";

const evidence = projectEvidenceProvider("files", {
  ext: { title: "Extraction", table: "extractions", column: "extraction_id" },
});

const PLUGIN_ID = "airalogy.files";
const RESOURCE_DOMAIN = `plugin:${PLUGIN_ID}`;

const SOURCE_KINDS = [
  "photo",
  "manuscript",
  "document",
  "dataset",
  "audio",
  "email_attachment",
  "other",
] as const;

const TRIAGE_STATUSES = [
  "inbox",
  "in_review",
  "extracted",
  "linked",
  "archived",
] as const;

const EXTRACTION_STATUSES = ["pending", "partial", "completed", "dismissed"] as const;
const CONFIDENCE_LEVELS = ["high", "medium", "low"] as const;

const ARTIFACT_ID_RE = /^art_[0-9a-hjkmnp-tv-z]{26}$/;
const SAFE_REF_RE = /^(?:art|msg|thd|knw|note|rec|snp|snap|stock|ext|mtg|ana|fund|claim|pay|lot|op|zon|zone|slot)_[0-9a-zA-Z_-]{4,64}$/;
const OP_SPEC_ID_RE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
const FORBIDDEN_ACTION_PREFIXES = [
  "org.",
  "tokens.",
  "plugins.",
  "approvals.",
  "secrets.",
  "access.",
  "capabilities.",
  "agents.",
];

const ISO_DATE_OR_DT_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?)?$/;

export const SQL_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_files_items_and_extractions",
    statements: [
      `CREATE SCHEMA IF NOT EXISTS "plugin_files"`,
      `CREATE TABLE IF NOT EXISTS "plugin_files"."items" (
        artifact_id VARCHAR(64) PRIMARY KEY,
        org_id VARCHAR(128) NOT NULL,
        project_id VARCHAR(128) NOT NULL,
        source_kind VARCHAR(32) NOT NULL DEFAULT 'other',
        caption TEXT NOT NULL DEFAULT '',
        captured_at VARCHAR(64),
        triage_status VARCHAR(32) NOT NULL DEFAULT 'inbox',
        ocr_text TEXT NOT NULL DEFAULT '',
        ocr_model VARCHAR(160) NOT NULL DEFAULT '',
        ocr_updated_at VARCHAR(64),
        tags_json TEXT NOT NULL DEFAULT '[]',
        linked_refs_json TEXT NOT NULL DEFAULT '[]',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_files_items_proj"
        ON "plugin_files"."items" (org_id, project_id, triage_status, captured_at)`,
      `CREATE TABLE IF NOT EXISTS "plugin_files"."extractions" (
        extraction_id VARCHAR(64) PRIMARY KEY,
        org_id VARCHAR(128) NOT NULL,
        project_id VARCHAR(128) NOT NULL,
        title VARCHAR(200) NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        status VARCHAR(32) NOT NULL DEFAULT 'pending',
        created_by VARCHAR(160) NOT NULL,
        agent_run_id VARCHAR(128),
        source_refs_json TEXT NOT NULL DEFAULT '[]',
        findings_json TEXT NOT NULL DEFAULT '[]',
        proposed_actions_json TEXT NOT NULL DEFAULT '[]',
        created_at VARCHAR(64) NOT NULL,
        updated_at VARCHAR(64) NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_files_ext_proj"
        ON "plugin_files"."extractions" (org_id, project_id, status, created_at)`,
    ],
  },
];

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "files",
  name: "Files & Raw Evidence",
  description:
    "Project-scoped raw artifact library (photos, manuscripts, PDFs, datasets, audio), OCR triage queue, and persistent provenance-backed AI extraction proposals.",
  version: "1.0.0",
  kind: "domain",
  layer: "domain",
  trustTier: "official_isolated",
  deps: [
    pluginDep("airalogy.core", { versionRange: "^1.0.0" }),
    pluginDep("airalogy.timeline", { versionRange: "^2.0.0", optional: true }),
  ],
  hostCaps: [
    "plugins:invoke",
    "artifacts:read",
    "artifacts:write",
    "projects:read",
    "events:publish",
    "storage:plugin:read",
    "storage:plugin:write",
  ],
  domains: [
    {
      domain_id: RESOURCE_DOMAIN,
      title: "Files & Raw Evidence",
      description: "Browse, classify, transcribe, link, and triage project source files and AI extraction proposals.",
    },
  ],
  postgresSchema: "plugin_files",
  migrationsDir: "migrations",
  extensions: [
    ...evidence.extensions,
    extension("airalogy.core/entity-providers", "files_item", {
      entity_type: "files.item",
      title: "Project Files & Evidence",
      list_operation: "files.list",
      items_path: "items",
      id_field: "artifact_id",
      label_field: "filename",
      meta_field: "source_kind",
      org_scoped: false,
    }),
    extension("airalogy.core/entity-providers", "files_extraction", {
      entity_type: "files.extraction",
      title: "Extraction Proposals",
      list_operation: "files.list_extractions",
      items_path: "items",
      id_field: "extraction_id",
      label_field: "title",
      meta_field: "status",
      org_scoped: false,
    }),
    extension("airalogy.core/project-pulse", "files_pulse", {
      pulse_id: "files",
      title: "Files Inbox",
      unit_label: "inbox",
      list_operation: "files.list_inbox",
      items_path: "items",
      title_field: "filename",
      meta_field: "source_kind",
      menu_id: "project_files",
      org_scoped: false,
      order: 8,
    }),
    extension("airalogy.timeline/sources", "files_artifacts", {
      source_id: "files_artifacts",
      title: "Source Artifacts",
      kind: "milestone",
      list_operation: "files.list",
      items_path: "items",
      id_field: "artifact_id",
      title_field: "display_title",
      date_field: "captured_at",
      meta_field: "source_kind",
      status_field: "triage_status",
      target_menu_id: "project_files",
    }),
  ],
  menus: [
    {
      id: "project_files",
      slot: "project.sidebar",
      group: "research",
      label: "Files",
      icon: "folder-open",
      route_path: "/projects/:projectId/files",
      order: 240,
    },
  ],
  webRoutes: [
    {
      path: "/projects/:projectId/files",
      entry_esm: "@airalogy/plugin-files",
      contract: "dom-mount-v1",
      required_domain: RESOURCE_DOMAIN,
    },
  ],
  agentSkills: [
    agentSkillSpec({
      id: "raw_evidence_triage",
      title: "Raw Evidence Inspection & Provenance-Backed Extraction",
      summary:
        "Inspect uploaded project photos, manuscripts, PDFs, CSVs, and attachments, cross-check against structured records, flag ambiguities honestly, and stage structured extraction proposals for human review.",
      whenToUse:
        "Use when triaging raw laboratory files, transcribing handwritten pages or invoices, reconciling CSV datasets, or preparing structured writes from unstructured source evidence.",
      recommendedOperations: [
        "files.list",
        "files.list_inbox",
        "artifacts.inspect",
        "llm.inspect_artifact",
        "files.stage_extraction",
        "files.list_extractions",
      ],
      guidanceMarkdown: [
        "1. Discover raw files with `files__list` or `artifacts__list`, and inspect each relevant file with `artifacts__inspect` (or `llm__inspect_artifact` for OCR/vision on scanned images and image-only PDFs).",
        "2. Cross-check extracted figures against existing structured records, inventory lots, measurements, and correspondence threads before proposing any mutation.",
        "3. Never fabricate illegible digits or silently resolve contradictions. Mark smudged values, mixed units, or conflicting sources with `confidence: \"low\"` and an explicit `ambiguity_flag`.",
        "4. Stage multi-action drafts with `files__stage_extraction`, citing exact `art_*` / `msg_*` / `knw_*` IDs in `source_refs` and `evidence_quote` / `region` per finding. Humans execute each proposed action under their own authority.",
      ].join("\n"),
    }),
  ],
  hasCommands: true,
});

const FINDING_SCHEMA: Record<string, unknown> = objSchema(
  {
    statement: strSchema(1000),
    confidence: { enum: [...CONFIDENCE_LEVELS] },
    evidence_ref: strSchema(160, 0),
    evidence_quote: strSchema(1000, 0),
    region: strSchema(200, 0),
    ambiguity_flag: strSchema(500, 0),
    field_hint: strSchema(160, 0),
    extracted_value: {},
  },
  ["statement", "confidence"],
);

const PROPOSED_ACTION_SCHEMA: Record<string, unknown> = objSchema(
  {
    action_id: strSchema(64, 0),
    label: strSchema(200),
    operation_spec_id: { type: "string", pattern: "^[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*$", maxLength: 160 },
    payload: { type: "object" },
    rationale: strSchema(600, 0),
  },
  ["label", "operation_spec_id", "payload"],
);

export const COMMAND_MANIFEST: Record<string, unknown> = commandsManifest(PLUGIN_ID, [
    evidence.spec,
  operationSpec({
    id: "files.list",
    kind: "query",
    title: "List Project Files & Evidence",
    description:
      "List all SHA-256 artifacts in a project merged with their classification, caption, historical captured_at date, triage status, OCR text, tags, and linked references.",
    domain: RESOURCE_DOMAIN,
    requiredDomainReads: ["records"],
    inputSchema: objSchema(
      {
        project_id: strSchema(128),
        source_kind: { enum: [...SOURCE_KINDS] },
        triage_status: { enum: [...TRIAGE_STATUSES] },
        query: strSchema(200, 0),
        tag: strSchema(64, 0),
        sort_by: { enum: ["captured_at", "created_at"] },
        limit: { type: "integer", minimum: 1, maximum: 500 },
        offset: { type: "integer", minimum: 0, maximum: 10000 },
      },
      ["project_id"],
    ),
    outputSchema: { type: "object", required: ["items", "counts"] },
    eventType: "files.listed",
    recordPayloadDigest: false,
  }),
  operationSpec({
    id: "files.list_inbox",
    kind: "query",
    title: "List Untriaged Project Files (Inbox)",
    description: "List project artifacts currently waiting in triage status 'inbox'.",
    domain: RESOURCE_DOMAIN,
    requiredDomainReads: ["records"],
    inputSchema: objSchema(
      {
        project_id: strSchema(128),
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      ["project_id"],
    ),
    outputSchema: { type: "object", required: ["items"] },
    eventType: "files.inbox_listed",
    recordPayloadDigest: false,
  }),
  operationSpec({
    id: "files.get_item",
    kind: "query",
    title: "Get File Evidence Details",
    description: "Retrieve merged artifact metadata, OCR text, tags, links, and associated extraction proposals for a single artifact.",
    domain: RESOURCE_DOMAIN,
    requiredDomainReads: ["records"],
    inputSchema: objSchema(
      {
        project_id: strSchema(128),
        artifact_id: { type: "string", pattern: "^art_[0-9a-hjkmnp-tv-z]{26}$" },
      },
      ["project_id", "artifact_id"],
    ),
    outputSchema: { type: "object", required: ["item", "extractions"] },
    eventType: "files.item_read",
    recordPayloadDigest: false,
  }),
  operationSpec({
    id: "files.update_item",
    kind: "command",
    title: "Update File Metadata, OCR, or Triage Status",
    description: "Create or update the index metadata (source kind, caption, captured_at, triage status, OCR text, tags, linked refs) for a project artifact.",
    domain: RESOURCE_DOMAIN,
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: strSchema(128, 4),
        project_id: strSchema(128),
        artifact_id: { type: "string", pattern: "^art_[0-9a-hjkmnp-tv-z]{26}$" },
        source_kind: { enum: [...SOURCE_KINDS] },
        caption: strSchema(2000, 0),
        captured_at: { type: ["string", "null"], maxLength: 64 },
        triage_status: { enum: [...TRIAGE_STATUSES] },
        ocr_text: strSchema(200000, 0),
        ocr_model: strSchema(160, 0),
        tags: { type: "array", maxItems: 30, items: strSchema(64) },
        linked_refs: { type: "array", maxItems: 50, items: strSchema(160) },
        metadata: { type: "object" },
        dry_run: { type: "boolean" },
      },
      ["request_key", "project_id", "artifact_id"],
    ),
    outputSchema: { type: "object", required: ["item"] },
    eventType: "files.item_updated",
    errorCodes: ["artifact_not_found", "insufficient_scope", "invalid_input"],
  }),
  operationSpec({
    id: "files.stage_extraction",
    kind: "command",
    title: "Stage Provenance-Backed Extraction Proposal",
    description:
      "Persist an AI-generated or researcher-drafted extraction proposal (ext_*) with source_refs, findings (confidence, evidence_quote, ambiguity_flag), and allowlisted proposed_actions for human review and execution.",
    domain: RESOURCE_DOMAIN,
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: strSchema(128, 4),
        project_id: strSchema(128),
        title: strSchema(200),
        summary: strSchema(4000, 0),
        agent_run_id: { type: ["string", "null"], maxLength: 128 },
        source_refs: { type: "array", minItems: 1, maxItems: 40, items: strSchema(160) },
        findings: { type: "array", minItems: 1, maxItems: 100, items: FINDING_SCHEMA },
        proposed_actions: { type: "array", maxItems: 50, items: PROPOSED_ACTION_SCHEMA },
        dry_run: { type: "boolean" },
      },
      ["request_key", "project_id", "title", "source_refs", "findings"],
    ),
    outputSchema: { type: "object", required: ["extraction_id", "status", "extraction"] },
    eventType: "files.extraction_staged",
    errorCodes: [
      "invalid_source_ref",
      "forbidden_proposed_action",
      "insufficient_scope",
      "invalid_input",
    ],
  }),
  operationSpec({
    id: "files.list_extractions",
    kind: "query",
    title: "List Extraction Proposals",
    description: "List persistent AI extraction proposals in a project, optionally filtered by status or source artifact.",
    domain: RESOURCE_DOMAIN,
    inputSchema: objSchema(
      {
        project_id: strSchema(128),
        status: { enum: [...EXTRACTION_STATUSES] },
        artifact_id: { type: "string", pattern: "^art_[0-9a-hjkmnp-tv-z]{26}$" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      ["project_id"],
    ),
    outputSchema: { type: "object", required: ["items"] },
    eventType: "files.extractions_listed",
    recordPayloadDigest: false,
  }),
  operationSpec({
    id: "files.get_extraction",
    kind: "query",
    title: "Get Extraction Proposal",
    description: "Retrieve a single persistent extraction proposal (ext_*) by ID.",
    domain: RESOURCE_DOMAIN,
    inputSchema: objSchema(
      {
        project_id: strSchema(128),
        extraction_id: strSchema(64),
      },
      ["project_id", "extraction_id"],
    ),
    outputSchema: { type: "object", required: ["extraction"] },
    eventType: "files.extraction_read",
    recordPayloadDigest: false,
  }),
  operationSpec({
    id: "files.record_action_outcome",
    kind: "command",
    title: "Record Outcome of a Proposed Extraction Action",
    description:
      "Record the operation_id and result status after a human executes, queues for approval, or dismisses a proposed action on an extraction proposal.",
    domain: RESOURCE_DOMAIN,
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: strSchema(128, 4),
        project_id: strSchema(128),
        extraction_id: strSchema(64),
        action_id: strSchema(64),
        outcome: { enum: ["executed", "pending_approval", "dismissed"] },
        operation_id: { type: ["string", "null"], maxLength: 64 },
        result_id: { type: ["string", "null"], maxLength: 128 },
        note: strSchema(500, 0),
        dry_run: { type: "boolean" },
      },
      ["request_key", "project_id", "extraction_id", "action_id", "outcome"],
    ),
    outputSchema: { type: "object", required: ["extraction_id", "status", "extraction"] },
    eventType: "files.extraction_action_recorded",
  }),
  operationSpec({
    id: "files.update_extraction_status",
    kind: "command",
    title: "Update Extraction Proposal Status",
    description: "Update the overall status of an extraction proposal (pending, partial, completed, dismissed).",
    domain: RESOURCE_DOMAIN,
    riskLevel: "low",
    inputSchema: objSchema(
      {
        request_key: strSchema(128, 4),
        project_id: strSchema(128),
        extraction_id: strSchema(64),
        status: { enum: [...EXTRACTION_STATUSES] },
        dry_run: { type: "boolean" },
      },
      ["request_key", "project_id", "extraction_id", "status"],
    ),
    outputSchema: { type: "object", required: ["extraction_id", "status", "extraction"] },
    eventType: "files.extraction_status_updated",
  }),
]);

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function cleanUniqueStrings(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((v) => String(v ?? "").trim()).filter(Boolean))];
}

function inferSourceKind(mediaType: string, filename: string): (typeof SOURCE_KINDS)[number] {
  const mt = mediaType.split(";")[0]!.trim().toLowerCase();
  const lower = filename.toLowerCase();
  if (mt.startsWith("image/")) {
    if (/(scan|manuscript|sketch|folio|ledger|tally|sheet)/.test(lower)) return "manuscript";
    return "photo";
  }
  if (mt.startsWith("audio/")) return "audio";
  if (mt === "text/csv" || mt === "text/tab-separated-values" || /\.(csv|tsv|jsonl|ndjson|xlsx|xls)$/.test(lower)) {
    return "dataset";
  }
  if (mt === "application/pdf" || /\.(pdf|eml|md|txt|doc|docx)$/.test(lower)) {
    return "document";
  }
  return "other";
}

function normalizeCapturedAt(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  if (!ISO_DATE_OR_DT_RE.test(text)) {
    throw new OperationError(
      "invalid_input",
      "captured_at must use YYYY-MM-DD or ISO-8601 date-time format.",
      { statusCode: 422 },
    );
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return `${text}T00:00:00Z`;
  const normalized = text.replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normalized)) return `${normalized}:00Z`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(normalized)) return `${normalized}Z`;
  return normalized;
}

function mergeArtifactWithRow(
  meta: Record<string, unknown>,
  row?: Record<string, unknown>,
): Record<string, unknown> {
  const filename = String(meta.filename ?? "");
  const mediaType = String(meta.media_type ?? "application/octet-stream");
  const sourceKind = row?.source_kind
    ? String(row.source_kind)
    : inferSourceKind(mediaType, filename);
  const caption = row ? String(row.caption ?? "") : "";
  const capturedAt = row?.captured_at ? String(row.captured_at) : null;
  const triageStatus = row?.triage_status ? String(row.triage_status) : "inbox";
  const ocrText = row ? String(row.ocr_text ?? "") : "";
  const ocrModel = row ? String(row.ocr_model ?? "") : "";
  const ocrUpdatedAt = row?.ocr_updated_at ? String(row.ocr_updated_at) : null;
  const tags = row ? parseJsonSafe<string[]>(row.tags_json, []) : [];
  const linkedRefs = row ? parseJsonSafe<string[]>(row.linked_refs_json, []) : [];
  const metadata = row ? parseJsonSafe<Record<string, unknown>>(row.metadata_json, {}) : {};
  const createdAt = String(row?.created_at ?? meta.created_at ?? "");
  const updatedAt = String(row?.updated_at ?? meta.created_at ?? "");
  return {
    artifact_id: String(meta.artifact_id),
    org_id: String(meta.org_id),
    project_id: meta.project_id ?? null,
    filename,
    display_title: caption.trim() ? caption.trim().slice(0, 120) : filename,
    media_type: mediaType,
    size_bytes: Number(meta.size_bytes ?? 0),
    sha256: String(meta.sha256 ?? ""),
    uploaded_by: String(meta.uploaded_by ?? ""),
    source_kind: sourceKind,
    caption,
    captured_at: capturedAt,
    triage_status: triageStatus,
    ocr_text: ocrText,
    ocr_model: ocrModel,
    ocr_updated_at: ocrUpdatedAt,
    tags,
    linked_refs: linkedRefs,
    metadata,
    indexed: Boolean(row),
    created_at: createdAt,
    updated_at: updatedAt,
  };
}

function extractionRowToDoc(row: Record<string, unknown>): Record<string, unknown> {
  return {
    extraction_id: String(row.extraction_id),
    org_id: String(row.org_id),
    project_id: String(row.project_id),
    title: String(row.title),
    summary: String(row.summary ?? ""),
    status: String(row.status ?? "pending"),
    created_by: String(row.created_by ?? ""),
    agent_run_id: row.agent_run_id ? String(row.agent_run_id) : null,
    source_refs: parseJsonSafe<string[]>(row.source_refs_json, []),
    findings: parseJsonSafe<Array<Record<string, unknown>>>(row.findings_json, []),
    proposed_actions: parseJsonSafe<Array<Record<string, unknown>>>(row.proposed_actions_json, []),
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

async function ensureProject(ctx: OperationContext, projectId: string): Promise<void> {
  const proj = await ctx.host.coreRead.getProject(projectId);
  if (!proj || proj.org_id !== ctx.orgId) {
    throw new OperationError("project_not_found", `Project '${projectId}' not found.`, {
      statusCode: 404,
    });
  }
}

async function verifyArtifactInProject(
  ctx: OperationContext,
  projectId: string,
  artifactId: string,
): Promise<Record<string, unknown>> {
  let meta: Record<string, unknown> | null = null;
  try {
    meta = await ctx.host.artifacts.getMeta(artifactId);
  } catch (err) {
    if (err instanceof OperationError && err.code === "insufficient_scope") {
      throw new OperationError(
        "invalid_source_ref",
        `Artifact '${artifactId}' belongs to another project or is outside caller scope.`,
        { statusCode: 403 },
      );
    }
    throw err;
  }
  if (!meta || meta.org_id !== ctx.orgId || meta.project_id !== projectId) {
    throw new OperationError(
      "invalid_source_ref",
      `Artifact '${artifactId}' does not exist in project '${projectId}'.`,
      { statusCode: 422, details: { artifact_id: artifactId } },
    );
  }
  return meta;
}

async function loadMergedItems(
  ctx: OperationContext,
  projectId: string,
): Promise<Array<Record<string, unknown>>> {
  if (ctx.asOf) {
    const result: Record<string, unknown>[] = [];
    const metadata = await ctx.host.storage.queryRows(
      "SELECT * FROM {{table:items}} WHERE org_id=:org AND project_id=:pid",
      { org: ctx.orgId, pid: projectId },
    );
    const available = new Map(
      metadata.filter((r) => visibleAt(ctx.asOf, null, r.updated_at)).map((r) => [r.artifact_id, r]),
    );
    for (let offset = 0; offset < 500; offset += 200) {
      const page = await ctx.host.plugins.query("artifacts.list", { project_id: projectId, limit: 200, offset });
      const rows = page.items as Record<string, unknown>[];
      for (const meta of rows) {
        const item = mergeArtifactWithRow(meta, available.get(meta.artifact_id));
        if (meta.observed_at) item.captured_at = meta.observed_at;
        result.push(item);
      }
      if (rows.length < 200) break;
    }
    return result;
  }
  const [artifacts, rows] = await Promise.all([
    ctx.host.artifacts.list({ orgId: ctx.orgId, projectId, limit: 500, offset: 0 }),
    ctx.host.storage.queryRows(
      `SELECT * FROM {{table:items}} WHERE org_id = :org_id AND project_id = :pid`,
      { org_id: ctx.orgId, pid: projectId },
    ),
  ]);
  const byId = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    byId.set(String(r.artifact_id), r);
  }
  return artifacts.map((meta) => mergeArtifactWithRow(meta, byId.get(String(meta.artifact_id))));
}

function validateProposedAction(
  action: Record<string, unknown>,
  projectId: string,
  index: number,
): Record<string, unknown> {
  const opId = String(action.operation_spec_id ?? "").trim();
  if (!OP_SPEC_ID_RE.test(opId)) {
    throw new OperationError(
      "forbidden_proposed_action",
      `Proposed action #${index + 1} has malformed operation_spec_id '${opId}'.`,
      { statusCode: 422 },
    );
  }
  for (const prefix of FORBIDDEN_ACTION_PREFIXES) {
    if (opId.startsWith(prefix)) {
      throw new OperationError(
        "forbidden_proposed_action",
        `Proposed action '${opId}' targets a restricted administrative namespace and cannot be staged in an extraction proposal.`,
        { statusCode: 422, details: { operation_spec_id: opId } },
      );
    }
  }
  const payload =
    action.payload && typeof action.payload === "object" && !Array.isArray(action.payload)
      ? structuredClone(action.payload as Record<string, unknown>)
      : {};
  if (typeof payload.project_id === "string" && payload.project_id.trim() && payload.project_id.trim() !== projectId) {
    throw new OperationError(
      "insufficient_scope",
      `Proposed action #${index + 1} cannot target a different project '${payload.project_id}'.`,
      { statusCode: 403 },
    );
  }
  const actionId =
    typeof action.action_id === "string" && action.action_id.trim()
      ? action.action_id.trim().slice(0, 64)
      : `act_${index + 1}`;
  return {
    action_id: actionId,
    label: String(action.label ?? opId).trim(),
    operation_spec_id: opId,
    payload,
    rationale: typeof action.rationale === "string" ? action.rationale.trim() : "",
    status: "pending",
    operation_id: null,
    result_id: null,
    note: "",
    decided_by: null,
    decided_at: null,
  };
}

function computeExtractionStatus(actions: Array<Record<string, unknown>>): string {
  if (actions.length === 0) return "pending";
  const statuses = actions.map((a) => String(a.status ?? "pending"));
  if (statuses.every((s) => s === "dismissed")) return "dismissed";
  if (statuses.every((s) => s === "executed" || s === "dismissed")) return "completed";
  if (statuses.every((s) => s === "pending")) return "pending";
  return "partial";
}

async function validateStageExtractionArgs(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<{
  projectId: string;
  title: string;
  summary: string;
  sourceRefs: string[];
  findings: Array<Record<string, unknown>>;
  proposedActions: Array<Record<string, unknown>>;
}> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const sourceRefs = cleanUniqueStrings(args.source_refs);
  if (sourceRefs.length === 0) {
    throw new OperationError("invalid_source_ref", "At least one source_ref is required.", {
      statusCode: 422,
    });
  }
  for (const ref of sourceRefs) {
    if (ref.startsWith("art_")) {
      if (!ARTIFACT_ID_RE.test(ref)) {
        throw new OperationError("invalid_source_ref", `Malformed artifact ID '${ref}'.`, {
          statusCode: 422,
        });
      }
      await verifyArtifactInProject(ctx, projectId, ref);
    } else if (!SAFE_REF_RE.test(ref)) {
      throw new OperationError(
        "invalid_source_ref",
        `Unsupported or malformed source_ref '${ref}'. Expected art_*, msg_*, thd_*, knw_*, rec_*, snp_*, stock_*, or ext_*.`,
        { statusCode: 422 },
      );
    }
  }

  const rawFindings = Array.isArray(args.findings)
    ? (args.findings as Array<Record<string, unknown>>)
    : [];
  const findings: Array<Record<string, unknown>> = [];
  for (const f of rawFindings) {
    const evRef = typeof f.evidence_ref === "string" ? f.evidence_ref.trim() : "";
    if (evRef) {
      if (evRef.startsWith("art_")) {
        if (!ARTIFACT_ID_RE.test(evRef)) {
          throw new OperationError("invalid_source_ref", `Malformed finding evidence_ref '${evRef}'.`, {
            statusCode: 422,
          });
        }
        await verifyArtifactInProject(ctx, projectId, evRef);
      } else if (!SAFE_REF_RE.test(evRef)) {
        throw new OperationError("invalid_source_ref", `Malformed finding evidence_ref '${evRef}'.`, {
          statusCode: 422,
        });
      }
    }
    findings.push({
      statement: String(f.statement ?? "").trim(),
      confidence: String(f.confidence ?? "medium"),
      evidence_ref: evRef || sourceRefs[0]!,
      evidence_quote: typeof f.evidence_quote === "string" ? f.evidence_quote.trim() : "",
      region: typeof f.region === "string" ? f.region.trim() : "",
      ambiguity_flag: typeof f.ambiguity_flag === "string" ? f.ambiguity_flag.trim() : "",
      field_hint: typeof f.field_hint === "string" ? f.field_hint.trim() : "",
      ...(f.extracted_value !== undefined ? { extracted_value: f.extracted_value } : {}),
    });
  }

  const rawActions = Array.isArray(args.proposed_actions)
    ? (args.proposed_actions as Array<Record<string, unknown>>)
    : [];
  const proposedActions = rawActions.map((act, idx) => validateProposedAction(act, projectId, idx));
  return {
    projectId,
    title: String(args.title).trim(),
    summary: typeof args.summary === "string" ? args.summary.trim() : "",
    sourceRefs,
    findings,
    proposedActions,
  };
}

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    sqlMigrations: SQL_MIGRATIONS,
    previewHandlers: {
      "files.stage_extraction": async (ctx, args) => {
        const validated = await validateStageExtractionArgs(ctx, args);
        return {
          summary: `Stage extraction "${validated.title}" (${validated.findings.length} finding(s), ${validated.proposedActions.length} proposed action(s))`,
          bound_digest: sha256Jcs({
            project_id: validated.projectId,
            title: validated.title,
            source_refs: validated.sourceRefs,
            findings_count: validated.findings.length,
            proposed_actions: validated.proposedActions.map((a) => ({
              action_id: a.action_id,
              operation_spec_id: a.operation_spec_id,
            })),
          }),
          details: {
            source_refs: validated.sourceRefs,
            findings_count: validated.findings.length,
            proposed_action_ops: validated.proposedActions.map((a) => a.operation_spec_id),
          },
        };
      },
    },
    handlers: {
      ...evidence.handlers,
      "files.list": async (ctx, args) => {
        const projectId = String(args.project_id);
        await ensureProject(ctx, projectId);
        const all = await loadMergedItems(ctx, projectId);

        const counts = {
          total: all.length,
          inbox: all.filter((i) => i.triage_status === "inbox").length,
          in_review: all.filter((i) => i.triage_status === "in_review").length,
          extracted: all.filter((i) => i.triage_status === "extracted").length,
          linked: all.filter((i) => i.triage_status === "linked").length,
          archived: all.filter((i) => i.triage_status === "archived").length,
        };

        const sourceKind = typeof args.source_kind === "string" ? args.source_kind : "";
        const triageStatus = typeof args.triage_status === "string" ? args.triage_status : "";
        const q = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
        const tag = typeof args.tag === "string" ? args.tag.trim().toLowerCase() : "";
        const sortBy = args.sort_by === "created_at" ? "created_at" : "captured_at";
        const limit = Math.min(500, Math.max(1, Number(args.limit ?? 200)));
        const offset = Math.max(0, Number(args.offset ?? 0));

        let filtered = all.filter((it) => {
          if (sourceKind && it.source_kind !== sourceKind) return false;
          if (triageStatus && it.triage_status !== triageStatus) return false;
          if (tag) {
            const tags = (it.tags as string[]).map((t) => t.toLowerCase());
            if (!tags.includes(tag)) return false;
          }
          if (q) {
            const hay = [
              String(it.filename),
              String(it.caption),
              String(it.ocr_text),
              String(it.artifact_id),
              ...(it.tags as string[]),
              ...(it.linked_refs as string[]),
            ]
              .join(" ")
              .toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });

        filtered.sort((a, b) => {
          if (sortBy === "captured_at") {
            const ka = String(a.captured_at ?? "");
            const kb = String(b.captured_at ?? "");
            if (ka && kb && ka !== kb) return ka.localeCompare(kb);
            if (ka && !kb) return -1;
            if (!ka && kb) return 1;
          }
          return String(b.created_at ?? "").localeCompare(String(a.created_at ?? ""));
        });

        return {
          items: filtered.slice(offset, offset + limit),
          total_matched: filtered.length,
          counts,
        };
      },

      "files.list_inbox": async (ctx, args) => {
        const projectId = String(args.project_id);
        await ensureProject(ctx, projectId);
        const limit = Math.min(200, Math.max(1, Number(args.limit ?? 100)));
        const all = await loadMergedItems(ctx, projectId);
        const inbox = all.filter((i) => i.triage_status === "inbox").slice(0, limit);
        return { items: inbox };
      },

      "files.get_item": async (ctx, args) => {
        const projectId = String(args.project_id);
        const artifactId = String(args.artifact_id);
        const meta = await ctx.host.artifacts.getMeta(artifactId);
        if (!meta || meta.org_id !== ctx.orgId || meta.project_id !== projectId) {
          throw new OperationError("artifact_not_found", `Artifact '${artifactId}' not found.`, {
            statusCode: 404,
          });
        }
        const rows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:items}} WHERE artifact_id = :aid AND org_id = :org_id AND project_id = :pid`,
          { aid: artifactId, org_id: ctx.orgId, pid: projectId },
        );
        const extRows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:extractions}} WHERE org_id = :org_id AND project_id = :pid ORDER BY created_at DESC LIMIT 100`,
          { org_id: ctx.orgId, pid: projectId },
        );
        const extractions = extRows
          .map(extractionRowToDoc)
          .filter((ext) => (ext.source_refs as string[]).includes(artifactId));
        return {
          item: mergeArtifactWithRow(meta, rows[0]),
          extractions,
        };
      },

      "files.update_item": async (ctx, args) => {
        const projectId = String(args.project_id);
        const artifactId = String(args.artifact_id);
        await ensureProject(ctx, projectId);
        const meta = await ctx.host.artifacts.getMeta(artifactId);
        if (!meta || meta.org_id !== ctx.orgId || meta.project_id !== projectId) {
          throw new OperationError("artifact_not_found", `Artifact '${artifactId}' not found.`, {
            statusCode: 404,
          });
        }
        const existingRows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:items}} WHERE artifact_id = :aid AND org_id = :org_id AND project_id = :pid`,
          { aid: artifactId, org_id: ctx.orgId, pid: projectId },
        );
        const prev = mergeArtifactWithRow(meta, existingRows[0]);
        const now = utcNowIso();

        const nextSourceKind =
          typeof args.source_kind === "string" ? args.source_kind : String(prev.source_kind);
        const nextCaption =
          args.caption !== undefined ? String(args.caption ?? "") : String(prev.caption);
        const nextCapturedAt =
          args.captured_at !== undefined
            ? normalizeCapturedAt(args.captured_at)
            : (prev.captured_at as string | null);
        const nextTriageStatus =
          typeof args.triage_status === "string" ? args.triage_status : String(prev.triage_status);
        const nextOcrText =
          args.ocr_text !== undefined ? String(args.ocr_text ?? "") : String(prev.ocr_text);
        const nextOcrModel =
          args.ocr_model !== undefined ? String(args.ocr_model ?? "") : String(prev.ocr_model);
        const nextOcrUpdatedAt =
          args.ocr_text !== undefined ? now : (prev.ocr_updated_at as string | null);
        const nextTags =
          args.tags !== undefined ? cleanUniqueStrings(args.tags) : (prev.tags as string[]);
        const nextLinkedRefs =
          args.linked_refs !== undefined
            ? cleanUniqueStrings(args.linked_refs)
            : (prev.linked_refs as string[]);
        const nextMetadata =
          args.metadata && typeof args.metadata === "object" && !Array.isArray(args.metadata)
            ? (args.metadata as Record<string, unknown>)
            : (prev.metadata as Record<string, unknown>);
        const createdAt = existingRows[0] ? String(existingRows[0].created_at) : now;

        const nextRow: Record<string, unknown> = {
          artifact_id: artifactId,
          org_id: ctx.orgId,
          project_id: projectId,
          source_kind: nextSourceKind,
          caption: nextCaption,
          captured_at: nextCapturedAt,
          triage_status: nextTriageStatus,
          ocr_text: nextOcrText,
          ocr_model: nextOcrModel,
          ocr_updated_at: nextOcrUpdatedAt,
          tags_json: JSON.stringify(nextTags),
          linked_refs_json: JSON.stringify(nextLinkedRefs),
          metadata_json: JSON.stringify(nextMetadata),
          created_at: createdAt,
          updated_at: now,
        };

        if (!ctx.dryRun) {
          await ctx.host.storage.executeSql(
            `INSERT INTO {{table:items}}
              (artifact_id, org_id, project_id, source_kind, caption, captured_at, triage_status,
               ocr_text, ocr_model, ocr_updated_at, tags_json, linked_refs_json, metadata_json, created_at, updated_at)
             VALUES
              (:artifact_id, :org_id, :project_id, :source_kind, :caption, :captured_at, :triage_status,
               :ocr_text, :ocr_model, :ocr_updated_at, :tags_json, :linked_refs_json, :metadata_json, :created_at, :updated_at)
             ON CONFLICT (artifact_id) DO UPDATE SET
               source_kind = EXCLUDED.source_kind,
               caption = EXCLUDED.caption,
               captured_at = EXCLUDED.captured_at,
               triage_status = EXCLUDED.triage_status,
               ocr_text = EXCLUDED.ocr_text,
               ocr_model = EXCLUDED.ocr_model,
               ocr_updated_at = EXCLUDED.ocr_updated_at,
               tags_json = EXCLUDED.tags_json,
               linked_refs_json = EXCLUDED.linked_refs_json,
               metadata_json = EXCLUDED.metadata_json,
               updated_at = EXCLUDED.updated_at`,
            nextRow,
          );
        }

        return { item: mergeArtifactWithRow(meta, nextRow) };
      },

      "files.stage_extraction": async (ctx, args) => {
        const { projectId, title, summary, sourceRefs, findings, proposedActions } =
          await validateStageExtractionArgs(ctx, args);

        const extractionId = newUlidId("ext");
        const now = utcNowIso();
        const agentRunId =
          typeof args.agent_run_id === "string" && args.agent_run_id.trim()
            ? args.agent_run_id.trim()
            : null;
        const row: Record<string, unknown> = {
          extraction_id: extractionId,
          org_id: ctx.orgId,
          project_id: projectId,
          title,
          summary,
          status: "pending",
          created_by: ctx.actorId,
          agent_run_id: agentRunId,
          source_refs_json: JSON.stringify(sourceRefs),
          findings_json: JSON.stringify(findings),
          proposed_actions_json: JSON.stringify(proposedActions),
          created_at: now,
          updated_at: now,
        };

        if (!ctx.dryRun) {
          await ctx.host.storage.executeSql(
            `INSERT INTO {{table:extractions}}
              (extraction_id, org_id, project_id, title, summary, status, created_by, agent_run_id,
               source_refs_json, findings_json, proposed_actions_json, created_at, updated_at)
             VALUES
              (:extraction_id, :org_id, :project_id, :title, :summary, :status, :created_by, :agent_run_id,
               :source_refs_json, :findings_json, :proposed_actions_json, :created_at, :updated_at)`,
            row,
          );
        }

        const extraction = extractionRowToDoc(row);
        return {
          extraction_id: extractionId,
          project_id: projectId,
          title: extraction.title,
          summary: extraction.summary,
          status: "pending",
          source_refs: sourceRefs,
          findings,
          proposed_actions: proposedActions,
          extraction,
        };
      },

      "files.list_extractions": async (ctx, args) => {
        const projectId = String(args.project_id);
        await ensureProject(ctx, projectId);
        const statusFilter = typeof args.status === "string" ? args.status : "";
        const artifactFilter = typeof args.artifact_id === "string" ? args.artifact_id : "";
        const limit = Math.min(200, Math.max(1, Number(args.limit ?? 100)));

        const rows = statusFilter
          ? await ctx.host.storage.queryRows(
              `SELECT * FROM {{table:extractions}}
               WHERE org_id = :org_id AND project_id = :pid AND status = :status
               ORDER BY created_at DESC LIMIT :limit`,
              { org_id: ctx.orgId, pid: projectId, status: statusFilter, limit },
            )
          : await ctx.host.storage.queryRows(
              `SELECT * FROM {{table:extractions}}
               WHERE org_id = :org_id AND project_id = :pid
               ORDER BY created_at DESC LIMIT :limit`,
              { org_id: ctx.orgId, pid: projectId, limit },
            );

        let items = rows.map(extractionRowToDoc);
        if (artifactFilter) {
          items = items.filter((e) => (e.source_refs as string[]).includes(artifactFilter));
        }
        return { items };
      },

      "files.get_extraction": async (ctx, args) => {
        const projectId = String(args.project_id);
        const extractionId = String(args.extraction_id);
        await ensureProject(ctx, projectId);
        const rows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:extractions}}
           WHERE extraction_id = :eid AND org_id = :org_id AND project_id = :pid`,
          { eid: extractionId, org_id: ctx.orgId, pid: projectId },
        );
        if (!rows[0]) {
          throw new OperationError("not_found", `Extraction '${extractionId}' not found.`, {
            statusCode: 404,
          });
        }
        const extraction = extractionRowToDoc(rows[0]);
        return { extraction, ...extraction };
      },

      "files.record_action_outcome": async (ctx, args) => {
        const projectId = String(args.project_id);
        const extractionId = String(args.extraction_id);
        const actionId = String(args.action_id);
        await ensureProject(ctx, projectId);
        const rows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:extractions}}
           WHERE extraction_id = :eid AND org_id = :org_id AND project_id = :pid`,
          { eid: extractionId, org_id: ctx.orgId, pid: projectId },
        );
        if (!rows[0]) {
          throw new OperationError("not_found", `Extraction '${extractionId}' not found.`, {
            statusCode: 404,
          });
        }
        const doc = extractionRowToDoc(rows[0]);
        const actions = structuredClone(doc.proposed_actions as Array<Record<string, unknown>>);
        const target = actions.find((a) => String(a.action_id) === actionId);
        if (!target) {
          throw new OperationError("not_found", `Action '${actionId}' not found on extraction '${extractionId}'.`, {
            statusCode: 404,
          });
        }
        const now = utcNowIso();
        target.status = String(args.outcome);
        if (args.operation_id !== undefined) target.operation_id = args.operation_id ?? null;
        if (args.result_id !== undefined) target.result_id = args.result_id ?? null;
        if (typeof args.note === "string") target.note = args.note.trim();
        target.decided_by = ctx.actorId;
        target.decided_at = now;

        const nextStatus = computeExtractionStatus(actions);
        if (!ctx.dryRun) {
          await ctx.host.storage.executeSql(
            `UPDATE {{table:extractions}}
             SET proposed_actions_json = :actions_json, status = :status, updated_at = :now
             WHERE extraction_id = :eid AND org_id = :org_id AND project_id = :pid`,
            {
              actions_json: JSON.stringify(actions),
              status: nextStatus,
              now,
              eid: extractionId,
              org_id: ctx.orgId,
              pid: projectId,
            },
          );
        }
        const updated = { ...doc, proposed_actions: actions, status: nextStatus, updated_at: now };
        return { extraction_id: extractionId, status: nextStatus, extraction: updated };
      },

      "files.update_extraction_status": async (ctx, args) => {
        const projectId = String(args.project_id);
        const extractionId = String(args.extraction_id);
        const nextStatus = String(args.status);
        await ensureProject(ctx, projectId);
        const rows = await ctx.host.storage.queryRows(
          `SELECT * FROM {{table:extractions}}
           WHERE extraction_id = :eid AND org_id = :org_id AND project_id = :pid`,
          { eid: extractionId, org_id: ctx.orgId, pid: projectId },
        );
        if (!rows[0]) {
          throw new OperationError("not_found", `Extraction '${extractionId}' not found.`, {
            statusCode: 404,
          });
        }
        const now = utcNowIso();
        if (!ctx.dryRun) {
          await ctx.host.storage.executeSql(
            `UPDATE {{table:extractions}}
             SET status = :status, updated_at = :now
             WHERE extraction_id = :eid AND org_id = :org_id AND project_id = :pid`,
            { status: nextStatus, now, eid: extractionId, org_id: ctx.orgId, pid: projectId },
          );
        }
        const updated = { ...extractionRowToDoc(rows[0]), status: nextStatus, updated_at: now };
        return { extraction_id: extractionId, status: nextStatus, extraction: updated };
      },
    },
  });
}

export { createPlugin as createFilesPlugin };
export default createPlugin;
