/**
 * Optional official `airalogy.knowledge` Domain Plugin (unified TypeScript, ADR-008).
 *
 * Owns isolated PostgreSQL schema `plugin_knowledge`, stores versioned research notes
 * with immutable revision history, pinned baseline rules, categories, and links to
 * records/snapshots via URI references (zero cross-schema foreign keys).
 */

import {
  definePlugin,
  projectEvidenceProvider,
  newUlidId,
  OperationError,
  utcNowIso,
  type OperationContext,
  type PluginDefinition,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";

const CATEGORIES = [
  "methodology",
  "observation",
  "literature",
  "sop",
  "troubleshooting",
  "decision",
] as const;

const MATURITIES = ["scratch", "draft", "curated"] as const;
const MATURITY_SET = new Set<string>(MATURITIES);
const FORBIDDEN_SCRATCH_EPISTEMIC = new Set(["empirical_fact", "protocol_rule"]);

const EPISTEMIC_STATUSES = [
  "empirical_fact",
  "suspended_hypothesis",
  "pending_retest",
  "refuted",
  "protocol_rule",
] as const;

const CLAIM_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["statement", "status"],
  properties: {
    statement: { type: "string", minLength: 1, maxLength: 600 },
    status: { enum: [...EPISTEMIC_STATUSES] },
    evidence: { type: "string", maxLength: 400 },
  },
};

const evidence = projectEvidenceProvider("knowledge", {
  knw: { title: "Note", table: "documents", column: "doc_id", collection: "notes" },
  note: { title: "Note", table: "documents", column: "doc_id", collection: "notes" },
});

export const PLUGIN_MANIFEST: Record<string, unknown> = {
  manifest_version: 1,
  id: "airalogy.knowledge",
  version: "2.2.0",
  name: "Research Knowledge Base",
  description:
    "Store, revise, pin, and search curated lab methodology notes, observations, troubleshooting guides, and derived sop-ref citations for protocols.",
  kind: "hybrid",
  layer: "domain",
  trust_tier: "official_isolated",
  engine: { host: ">=2.0.0,<3.0.0", spec: "1.0" },
  dependencies: {
    plugins: [{ id: "airalogy.core", version_range: "^1.0.0" }],
    ts_runtime: {
      execution_mode: "in_process_pure",
    },
  },
  permissions: {
    host_adapter: [
      "artifacts:read",
      "events:publish",
      "storage:plugin:read",
      "storage:plugin:write",
    ],
    contributed_domains: [
      {
        domain_id: "plugin:airalogy.knowledge",
        title: "Knowledge Base",
        description: "Search, contribute, revise, and archive project research notes and references.",
      },
    ],
  },
  storage: {
    postgres_schema: "plugin_knowledge",
    migrations_dir: "migrations",
    isolation: "schema_strict",
  },
  contributes: {
    types: [
      {
        type_uri: "airalogy.knowledge/sop-ref",
        type_version: 1,
        title: "SOP / Knowledge Note Reference",
        description:
          "Zero-JS searchable reference to a curated project Knowledge Base SOP or troubleshooting guide.",
        extends: "airalogy.core/entity-ref",
        preset_params: { entity_type: "knowledge.note" },
        density: "compact",
      },
    ],
    extensions: [
      ...evidence.extensions,
    {point:"airalogy.core/artifact-witnesses", id:"knowledge_materials",data:{list_operation:"knowledge.search",material_field:"materials",time_field:"recorded_at"}},
      {
        point: "airalogy.core/entity-providers",
        id: "knowledge_note",
        data: {
          entity_type: "knowledge.note",
          title: "Knowledge Notes",
          list_operation: "knowledge.search",
          items_path: "items",
          id_field: "note_id",
          label_field: "title",
          meta_field: "category",
          org_scoped: false,
        },
      },
      {
        point: "airalogy.core/project-pulse",
        id: "knowledge_pulse",
        data: {
          pulse_id: "knowledge",
          title: "Knowledge",
          unit_label: "notes",
          list_operation: "knowledge.search",
          items_path: "items",
          title_field: "title",
          meta_field: "category",
          menu_id: "project_knowledge",
          org_scoped: false,
          order: 10,
        },
      },
    ],
    routes: {
      web_routes: [
        {
          path: "/projects/:projectId/knowledge",
          entry_esm: "@airalogy/plugin-knowledge",
          contract: "dom-mount-v1",
          required_domain: "plugin:airalogy.knowledge",
        },
      ],
    },
    menus: [
      {
        id: "project_knowledge",
        slot: "project.sidebar",
        group: "research",
        label: "Knowledge",
        icon: "book-open",
        route_path: "/projects/:projectId/knowledge",
        order: 250,
      },
    ],
    commands: ["manifests/commands.json"],
  },
};

export const COMMAND_MANIFEST: Record<string, unknown> = {
  manifest_version: 1,
  plugin_id: "airalogy.knowledge",
  operations: [
    evidence.spec,
    {
      id: "knowledge.add_note",
      kind: "command",
      title: "Add Knowledge Note",
      description: "Add a searchable, versioned research note linked optionally to record or snapshot URIs.",
      target_level: "project",
      resource_domain: "plugin:airalogy.knowledge",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "title", "body"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1 },
          title: { type: "string", minLength: 1, maxLength: 200 },
          body: { type: "string", minLength: 1, maxLength: 32000 },
          category: { enum: [...CATEGORIES] },
          maturity: { enum: [...MATURITIES] },
          epistemic_status: { anyOf: [{ enum: [...EPISTEMIC_STATUSES] }, { type: "null" }] },
          claims: { type: "array", maxItems: 40, items: CLAIM_SCHEMA },
          artifact_ids: {
            type: "array",
            maxItems: 20,
            items: { type: "string", pattern: "^art_[0-9a-hjkmnp-tv-z]{26}$" },
          },
          pinned: { type: "boolean" },
          recorded_at: { type: ["string", "null"], maxLength: 64 },
          captured_at: { type: ["string", "null"], maxLength: 64 },
          tags: { type: "array", items: { type: "string", maxLength: 64 } },
          linked_refs: { type: "array", items: { type: "string", maxLength: 160 } },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["note_id", "title"] },
      mutation_policy: {
        risk_level: "low",
        idempotency: { required: true, key_field: "request_key", ttl_seconds: 86400 },
        preview: {
          supported: true,
          produces_diff: false,
          bind_digest_kind: "payload_jcs_digest",
          ttl_seconds: 900,
        },
        direct_execution_allowed: true,
        approval_inbox_routing: "global_approval_inbox",
      },
      audit: { event_type: "knowledge.note_added", record_payload_digest: true },
      error_codes: [
        "dangling_artifact",
        "insufficient_scope",
        "schema_validation_failed",
        "scratch_cannot_be_empirical_fact",
      ],
    },
    {
      id: "knowledge.update_note",
      kind: "command",
      title: "Update Knowledge Note",
      description: "Revise an existing knowledge note while appending to its immutable revision history.",
      target_level: "project",
      resource_domain: "plugin:airalogy.knowledge",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "note_id"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1 },
          note_id: { type: "string", minLength: 1, maxLength: 128 },
          title: { type: "string", minLength: 1, maxLength: 200 },
          body: { type: "string", minLength: 1, maxLength: 32000 },
          category: { enum: [...CATEGORIES] },
          maturity: { enum: [...MATURITIES] },
          epistemic_status: { anyOf: [{ enum: [...EPISTEMIC_STATUSES] }, { type: "null" }] },
          claims: { type: "array", maxItems: 40, items: CLAIM_SCHEMA },
          artifact_ids: {
            type: "array",
            maxItems: 20,
            items: { type: "string", pattern: "^art_[0-9a-hjkmnp-tv-z]{26}$" },
          },
          pinned: { type: "boolean" },
          recorded_at: { type: ["string", "null"], maxLength: 64 },
          captured_at: { type: ["string", "null"], maxLength: 64 },
          tags: { type: "array", items: { type: "string", maxLength: 64 } },
          linked_refs: { type: "array", items: { type: "string", maxLength: 160 } },
          promoted_to_refs: { type: "array", items: { type: "string", maxLength: 160 } },
          change_note: { type: "string", maxLength: 300 },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["note_id", "title", "revision"] },
      mutation_policy: {
        risk_level: "low",
        idempotency: { required: true, key_field: "request_key", ttl_seconds: 86400 },
        preview: {
          supported: true,
          produces_diff: false,
          bind_digest_kind: "payload_jcs_digest",
          ttl_seconds: 900,
        },
        direct_execution_allowed: true,
        approval_inbox_routing: "global_approval_inbox",
      },
      audit: { event_type: "knowledge.note_updated", record_payload_digest: true },
      error_codes: [
        "dangling_artifact",
        "insufficient_scope",
        "not_found",
        "schema_validation_failed",
        "scratch_cannot_be_empirical_fact",
      ],
    },
    {
      id: "knowledge.archive_note",
      kind: "command",
      title: "Archive or Restore Knowledge Note",
      description: "Archive or restore a project knowledge note without destroying its revision audit trail.",
      target_level: "project",
      resource_domain: "plugin:airalogy.knowledge",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "note_id"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1 },
          note_id: { type: "string", minLength: 1, maxLength: 128 },
          archived: { type: "boolean" },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["note_id", "archived"] },
      mutation_policy: {
        risk_level: "low",
        idempotency: { required: true, key_field: "request_key", ttl_seconds: 86400 },
        preview: {
          supported: true,
          produces_diff: false,
          bind_digest_kind: "payload_jcs_digest",
          ttl_seconds: 900,
        },
        direct_execution_allowed: true,
        approval_inbox_routing: "global_approval_inbox",
      },
      audit: { event_type: "knowledge.note_archived", record_payload_digest: true },
      error_codes: ["insufficient_scope", "not_found"],
    },
    {
      id: "knowledge.search",
      kind: "query",
      title: "Search Knowledge Base",
      description: "Search project knowledge notes by keyword, category, or tag.",
      target_level: "project",
      resource_domain: "plugin:airalogy.knowledge",
      minimum_access: "read",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["project_id"],
        properties: {
          project_id: { type: "string", minLength: 1 },
          query: { type: "string" },
          tag: { type: "string" },
          category: { enum: [...CATEGORIES] },
          maturity: { enum: [...MATURITIES, "all"] },
          epistemic_status: { enum: [...EPISTEMIC_STATUSES] },
          include_scratch: { type: "boolean" },
          include_archived: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["items"] },
      audit: { event_type: "knowledge.searched", record_payload_digest: false },
      error_codes: ["insufficient_scope"],
    },
    {
      id: "knowledge.get_note",
      kind: "query",
      title: "Get Knowledge Note",
      description: "Retrieve a single knowledge note (including scratch or draft notes) by note_id.",
      target_level: "project",
      resource_domain: "plugin:airalogy.knowledge",
      minimum_access: "read",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["project_id", "note_id"],
        properties: {
          project_id: { type: "string", minLength: 1 },
          note_id: { type: "string", minLength: 1, maxLength: 128 },
        },
      },
      output_schema: { type: "object", required: ["note"] },
      audit: { event_type: "knowledge.note_read", record_payload_digest: false },
      error_codes: ["insufficient_scope", "not_found"],
    },
    {
      id: "knowledge.capture_scratch",
      kind: "command",
      title: "Capture Zero-Friction Scratch Jot",
      description:
        "Quickly record an unpolished scratch thought or benchtop observation with only project_id and body required. Title auto-derives from the first line if omitted.",
      target_level: "project",
      resource_domain: "plugin:airalogy.knowledge",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "body"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1 },
          body: { type: "string", minLength: 1, maxLength: 32000 },
          title: { type: "string", maxLength: 200 },
          category: { enum: [...CATEGORIES] },
          epistemic_status: { anyOf: [{ enum: [...EPISTEMIC_STATUSES] }, { type: "null" }] },
          claims: { type: "array", maxItems: 40, items: CLAIM_SCHEMA },
          artifact_ids: {
            type: "array",
            maxItems: 20,
            items: { type: "string", pattern: "^art_[0-9a-hjkmnp-tv-z]{26}$" },
          },
          linked_refs: { type: "array", items: { type: "string", maxLength: 160 } },
          tags: { type: "array", items: { type: "string", maxLength: 64 } },
          recorded_at: { type: ["string", "null"], maxLength: 64 },
          captured_at: { type: ["string", "null"], maxLength: 64 },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["note_id", "title", "maturity"] },
      mutation_policy: {
        risk_level: "low",
        idempotency: { required: true, key_field: "request_key", ttl_seconds: 86400 },
        preview: {
          supported: true,
          produces_diff: false,
          bind_digest_kind: "payload_jcs_digest",
          ttl_seconds: 900,
        },
        direct_execution_allowed: true,
        approval_inbox_routing: "global_approval_inbox",
      },
      audit: { event_type: "knowledge.scratch_captured", record_payload_digest: true },
      error_codes: [
        "dangling_artifact",
        "insufficient_scope",
        "scratch_cannot_be_empirical_fact",
      ],
    },
    {
      id: "knowledge.promote_scratch",
      kind: "command",
      title: "Promote Scratch or Draft Note",
      description:
        "Promote a scratch or draft note to draft or curated maturity (preserving bidirectional promoted_from_id / promoted_to_refs lineage and immutable revision history), or optionally record a linked downstream reference.",
      target_level: "project",
      resource_domain: "plugin:airalogy.knowledge",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "note_id"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1 },
          note_id: { type: "string", minLength: 1, maxLength: 128 },
          target_maturity: { enum: ["draft", "curated"] },
          create_copy: { type: "boolean" },
          title: { type: "string", minLength: 1, maxLength: 200 },
          body: { type: "string", minLength: 1, maxLength: 32000 },
          category: { enum: [...CATEGORIES] },
          epistemic_status: { anyOf: [{ enum: [...EPISTEMIC_STATUSES] }, { type: "null" }] },
          claims: { type: "array", maxItems: 40, items: CLAIM_SCHEMA },
          promoted_to_ref: { type: "string", maxLength: 160 },
          change_note: { type: "string", maxLength: 300 },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["note_id", "maturity", "revision"] },
      mutation_policy: {
        risk_level: "low",
        idempotency: { required: true, key_field: "request_key", ttl_seconds: 86400 },
        preview: {
          supported: true,
          produces_diff: false,
          bind_digest_kind: "payload_jcs_digest",
          ttl_seconds: 900,
        },
        direct_execution_allowed: true,
        approval_inbox_routing: "global_approval_inbox",
      },
      audit: { event_type: "knowledge.scratch_promoted", record_payload_digest: true },
      error_codes: [
        "insufficient_scope",
        "not_found",
        "scratch_cannot_be_empirical_fact",
      ],
    },
  ],
};

export const SQL_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_knowledge_documents",
    statements: [
      `CREATE SCHEMA IF NOT EXISTS "plugin_knowledge"`,
      `CREATE TABLE IF NOT EXISTS "plugin_knowledge"."documents" (
    id VARCHAR(64) PRIMARY KEY,
    collection VARCHAR(64) NOT NULL,
    doc_id VARCHAR(128) NOT NULL,
    org_id VARCHAR(128),
    project_id VARCHAR(128),
    document_json TEXT NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    CONSTRAINT uq_plugin_knowledge_docs_coll_id UNIQUE (collection, doc_id)
)`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_knowledge_docs_proj"
    ON "plugin_knowledge"."documents" (collection, project_id)`,
    ],
  },
];

function lexSortUniqueStrings(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((v) => String(v).trim()).filter(Boolean))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
}

const EPISTEMIC_SET = new Set<string>(EPISTEMIC_STATUSES);

function normalizeEpistemicStatus(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const val = raw.trim().toLowerCase();
  return EPISTEMIC_SET.has(val) ? val : null;
}

function normalizeClaims(raw: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const item of raw.slice(0, 40)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const statement = String(rec.statement ?? "").trim();
    if (!statement) continue;
    const status = normalizeEpistemicStatus(rec.status) ?? "empirical_fact";
    const evidence = typeof rec.evidence === "string" ? rec.evidence.trim() : "";
    out.push({ statement, status, ...(evidence ? { evidence } : {}) });
  }
  return out;
}

async function resolveMaterials(
  ctx: OperationContext,
  artifactIdsRaw: unknown,
): Promise<Array<Record<string, unknown>>> {
  const materials: Array<Record<string, unknown>> = [];
  for (const aid of lexSortUniqueStrings(artifactIdsRaw)) {
    const meta = await ctx.host.artifacts.getMeta(aid);
    if (!meta || meta.org_id !== ctx.orgId) {
      throw new OperationError("dangling_artifact", `Artifact '${aid}' not found.`, {
        statusCode: 400,
      });
    }
    materials.push({
      artifact_id: meta.artifact_id,
      filename: meta.filename,
      media_type: meta.media_type,
      sha256: meta.sha256,
    });
  }
  return materials;
}

function normalizeMaturity(raw: unknown): "scratch" | "draft" | "curated" {
  if (typeof raw === "string") {
    const val = raw.trim().toLowerCase();
    if (MATURITY_SET.has(val)) return val as "scratch" | "draft" | "curated";
  }
  return "curated";
}

function assertMaturityEpistemicInvariant(
  maturity: "scratch" | "draft" | "curated",
  epistemicStatus: string | null,
  claims: Array<Record<string, unknown>>,
): void {
  if (maturity !== "scratch") return;
  if (epistemicStatus && FORBIDDEN_SCRATCH_EPISTEMIC.has(epistemicStatus)) {
    throw new OperationError(
      "scratch_cannot_be_empirical_fact",
      `Scratch notes cannot set epistemic_status='${epistemicStatus}'. Promote the note to 'draft' or 'curated' first.`,
      { statusCode: 422, details: { maturity, epistemic_status: epistemicStatus } },
    );
  }
  for (const cl of claims) {
    const st = typeof cl.status === "string" ? cl.status : "";
    if (FORBIDDEN_SCRATCH_EPISTEMIC.has(st)) {
      throw new OperationError(
        "scratch_cannot_be_empirical_fact",
        `Scratch notes cannot contain claims marked '${st}'. Promote the note to 'draft' or 'curated' first.`,
        { statusCode: 422, details: { maturity, claim_status: st } },
      );
    }
  }
}

function deriveScratchTitle(rawTitle: unknown, body: string): string {
  if (typeof rawTitle === "string" && rawTitle.trim()) {
    return rawTitle.trim().slice(0, 200);
  }
  const firstLine = body
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s#>*`-]+/, "").trim())
    .find(Boolean);
  if (!firstLine) return "Quick jot";
  return firstLine.length > 60 ? `${firstLine.slice(0, 59).trimEnd()}…` : firstLine;
}

function normalizeNote(raw: Record<string, unknown>): Record<string, unknown> {
  const recordedAt =
    typeof raw.recorded_at === "string" && raw.recorded_at.trim() ? raw.recorded_at.trim() : null;
  const capturedAt =
    typeof raw.captured_at === "string" && raw.captured_at.trim()
      ? raw.captured_at.trim()
      : recordedAt;
  return {
    ...raw,
    category: typeof raw.category === "string" && raw.category ? raw.category : "methodology",
    maturity: normalizeMaturity(raw.maturity),
    promoted_from_id:
      typeof raw.promoted_from_id === "string" && raw.promoted_from_id.trim()
        ? raw.promoted_from_id.trim()
        : null,
    promoted_to_refs: Array.isArray(raw.promoted_to_refs) ? raw.promoted_to_refs : [],
    epistemic_status: normalizeEpistemicStatus(raw.epistemic_status),
    claims: normalizeClaims(raw.claims),
    materials: Array.isArray(raw.materials) ? raw.materials : [],
    pinned: Boolean(raw.pinned),
    archived: Boolean(raw.archived),
    recorded_at: recordedAt,
    captured_at: capturedAt,
    revision: typeof raw.revision === "number" && raw.revision >= 1 ? raw.revision : 1,
    updated_at: String(raw.updated_at ?? raw.created_at ?? ""),
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    linked_refs: Array.isArray(raw.linked_refs) ? raw.linked_refs : [],
    history: Array.isArray(raw.history) ? raw.history : [],
  };
}

async function handleAddNote(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const materials = await resolveMaterials(ctx, args.artifact_ids);
  const noteId = newUlidId("knw");
  const nowIso = utcNowIso();
  const projectId = String(args.project_id);
  const category = typeof args.category === "string" ? args.category : "methodology";
  const maturity = normalizeMaturity(args.maturity);
  const epistemicStatus = normalizeEpistemicStatus(args.epistemic_status);
  const claims = normalizeClaims(args.claims);
  assertMaturityEpistemicInvariant(maturity, epistemicStatus, claims);
  const recordedAt =
    typeof args.recorded_at === "string" && args.recorded_at.trim() ? args.recorded_at.trim() : null;
  const capturedAt =
    typeof args.captured_at === "string" && args.captured_at.trim()
      ? args.captured_at.trim()
      : recordedAt;
  const doc: Record<string, unknown> = {
    note_id: noteId,
    project_id: projectId,
    title: String(args.title).trim(),
    body: String(args.body),
    category,
    maturity,
    promoted_from_id: null,
    promoted_to_refs: [],
    epistemic_status: epistemicStatus,
    claims,
    materials,
    pinned: Boolean(args.pinned),
    archived: false,
    ...(recordedAt ? { recorded_at: recordedAt } : {}),
    ...(capturedAt ? { captured_at: capturedAt } : {}),
    revision: 1,
    tags: lexSortUniqueStrings(args.tags),
    linked_refs: lexSortUniqueStrings(args.linked_refs),
    created_by: ctx.actorId,
    updated_by: ctx.actorId,
    created_at: nowIso,
    updated_at: nowIso,
    history: [{ revision: 1, action: "created", at: nowIso, by: ctx.actorId, note: "" }],
  };
  if (!ctx.dryRun) {
    await ctx.host.storage.putDocument("notes", noteId, doc, {
      expectedRevision: Number(doc.revision) - 1, orgId: ctx.orgId,
      projectId,
    });
  }
  return doc;
}

async function handleUpdateNote(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  const noteId = String(args.note_id);
  const existing = await ctx.host.storage.getDocument("notes", noteId);
  if (!existing || String(existing.project_id) !== projectId) {
    throw new OperationError("not_found", `Knowledge note '${noteId}' not found.`, {
      statusCode: 404,
    });
  }
  const prev = normalizeNote(existing);
  const materials =
    args.artifact_ids !== undefined
      ? await resolveMaterials(ctx, args.artifact_ids)
      : (prev.materials as Array<Record<string, unknown>>);
  const nowIso = utcNowIso();
  const nextRevision = Number(prev.revision) + 1;
  const prevHistory = Array.isArray(prev.history)
    ? (prev.history as Array<Record<string, unknown>>)
    : [];
  const nextMaturity =
    args.maturity !== undefined ? normalizeMaturity(args.maturity) : normalizeMaturity(prev.maturity);
  const nextEpistemic =
    args.epistemic_status !== undefined
      ? normalizeEpistemicStatus(args.epistemic_status)
      : (prev.epistemic_status as string | null) ?? null;
  const nextClaims =
    args.claims !== undefined
      ? normalizeClaims(args.claims)
      : (prev.claims as Array<Record<string, unknown>>);
  assertMaturityEpistemicInvariant(nextMaturity, nextEpistemic, nextClaims);
  const doc: Record<string, unknown> = {
    ...prev,
    title: typeof args.title === "string" ? args.title.trim() : prev.title,
    body: typeof args.body === "string" ? args.body : prev.body,
    category: typeof args.category === "string" ? args.category : prev.category,
    maturity: nextMaturity,
    epistemic_status: nextEpistemic,
    claims: nextClaims,
    materials,
    pinned: args.pinned !== undefined ? Boolean(args.pinned) : Boolean(prev.pinned),
    recorded_at:
      args.recorded_at !== undefined
        ? typeof args.recorded_at === "string" && args.recorded_at.trim()
          ? args.recorded_at.trim()
          : null
        : prev.recorded_at ?? null,
    captured_at:
      args.captured_at !== undefined
        ? typeof args.captured_at === "string" && args.captured_at.trim()
          ? args.captured_at.trim()
          : null
        : prev.captured_at ?? prev.recorded_at ?? null,
    tags: args.tags !== undefined ? lexSortUniqueStrings(args.tags) : prev.tags,
    linked_refs:
      args.linked_refs !== undefined ? lexSortUniqueStrings(args.linked_refs) : prev.linked_refs,
    promoted_to_refs:
      args.promoted_to_refs !== undefined
        ? lexSortUniqueStrings(args.promoted_to_refs)
        : prev.promoted_to_refs,
    revision: nextRevision,
    updated_by: ctx.actorId,
    updated_at: nowIso,
    history: [
      ...prevHistory,
      {
        revision: nextRevision,
        action: "updated",
        at: nowIso,
        by: ctx.actorId,
        note: typeof args.change_note === "string" ? args.change_note.trim() : "",
        previous_title: prev.title,
      },
    ],
  };
  if (!ctx.dryRun) {
    await ctx.host.storage.putDocument("notes", noteId, doc, {
      expectedRevision: Number(doc.revision) - 1, orgId: ctx.orgId,
      projectId,
    });
  }
  return doc;
}

async function handleArchiveNote(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  const noteId = String(args.note_id);
  const existing = await ctx.host.storage.getDocument("notes", noteId);
  if (!existing || String(existing.project_id) !== projectId) {
    throw new OperationError("not_found", `Knowledge note '${noteId}' not found.`, {
      statusCode: 404,
    });
  }
  const prev = normalizeNote(existing);
  const nextArchived = args.archived !== undefined ? Boolean(args.archived) : true;
  const nowIso = utcNowIso();
  const nextRevision = Number(prev.revision) + 1;
  const prevHistory = Array.isArray(prev.history)
    ? (prev.history as Array<Record<string, unknown>>)
    : [];
  const doc: Record<string, unknown> = {
    ...prev,
    archived: nextArchived,
    pinned: nextArchived ? false : Boolean(prev.pinned),
    revision: nextRevision,
    updated_by: ctx.actorId,
    updated_at: nowIso,
    history: [
      ...prevHistory,
      {
        revision: nextRevision,
        action: nextArchived ? "archived" : "restored",
        at: nowIso,
        by: ctx.actorId,
        note: "",
      },
    ],
  };
  if (!ctx.dryRun) {
    await ctx.host.storage.putDocument("notes", noteId, doc, {
      expectedRevision: Number(doc.revision) - 1, orgId: ctx.orgId,
      projectId,
    });
  }
  return doc;
}

async function handleSearch(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const allNotes = await ctx.host.storage.listDocuments("notes", { projectId: String(args.project_id), limit: 200 });
  const q = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
  const tag = typeof args.tag === "string" ? args.tag.trim().toLowerCase() : "";
  const category = typeof args.category === "string" ? args.category.trim().toLowerCase() : "";
  const epistemicFilter = normalizeEpistemicStatus(args.epistemic_status) ?? "";
  const maturityFilter = typeof args.maturity === "string" ? args.maturity.trim().toLowerCase() : "";
  const includeScratch = Boolean(args.include_scratch);
  const includeArchived = Boolean(args.include_archived);

  const normalized = allNotes.map(normalizeNote);
  const activeOnly = normalized.filter((n) => !Boolean(n.archived));
  const counts = {
    curated: activeOnly.filter((n) => n.maturity === "curated").length,
    draft: activeOnly.filter((n) => n.maturity === "draft").length,
    scratch: activeOnly.filter((n) => n.maturity === "scratch").length,
    all: activeOnly.length,
  };

  const matched = normalized
    .filter((n) => {
      if (!includeArchived && Boolean(n.archived)) return false;
      const noteMat = String(n.maturity ?? "curated");
      if (maturityFilter && maturityFilter !== "all") {
        if (noteMat !== maturityFilter) return false;
      } else if (maturityFilter !== "all" && !includeScratch) {
        if (noteMat === "scratch") return false;
      }
      const title = String(n.title ?? "").toLowerCase();
      const body = String(n.body ?? "").toLowerCase();
      const noteCat = String(n.category ?? "").toLowerCase();
      const noteEp = String(n.epistemic_status ?? "").toLowerCase();
      const claimText = Array.isArray(n.claims)
        ? (n.claims as Array<Record<string, unknown>>)
            .map((c) => `${String(c.statement ?? "")} ${String(c.evidence ?? "")}`)
            .join(" ")
            .toLowerCase()
        : "";
      const tags = Array.isArray(n.tags)
        ? (n.tags as unknown[]).map((t) => String(t).toLowerCase())
        : [];
      const matchesQ =
        !q ||
        title.includes(q) ||
        body.includes(q) ||
        claimText.includes(q) ||
        tags.some((t) => t.includes(q));
      const matchesTag = !tag || tags.includes(tag);
      const matchesCat = !category || noteCat === category;
      const matchesEp =
        !epistemicFilter ||
        noteEp === epistemicFilter ||
        (Array.isArray(n.claims) &&
          (n.claims as Array<Record<string, unknown>>).some(
            (c) => String(c.status ?? "").toLowerCase() === epistemicFilter,
          ));
      return matchesQ && matchesTag && matchesCat && matchesEp;
    })
    .sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      return String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? ""));
    });

  return { items: matched, counts };
}

async function handleGetNote(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  const noteId = String(args.note_id);
  const existing = await ctx.host.storage.getDocument("notes", noteId);
  if (!existing || String(existing.project_id) !== projectId) {
    throw new OperationError("not_found", `Knowledge note '${noteId}' not found.`, {
      statusCode: 404,
    });
  }
  const note = normalizeNote(existing);
  return { note, ...note };
}

async function handleCaptureScratch(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const body = String(args.body ?? "");
  const title = deriveScratchTitle(args.title, body);
  const epistemicStatus = normalizeEpistemicStatus(args.epistemic_status);
  const claims = normalizeClaims(args.claims);
  assertMaturityEpistemicInvariant("scratch", epistemicStatus, claims);
  const materials = await resolveMaterials(ctx, args.artifact_ids);
  const noteId = newUlidId("knw");
  const nowIso = utcNowIso();
  const projectId = String(args.project_id);
  const recordedAt =
    typeof args.recorded_at === "string" && args.recorded_at.trim() ? args.recorded_at.trim() : null;
  const capturedAt =
    typeof args.captured_at === "string" && args.captured_at.trim()
      ? args.captured_at.trim()
      : recordedAt ?? nowIso;

  const doc: Record<string, unknown> = {
    note_id: noteId,
    project_id: projectId,
    title,
    body,
    category: typeof args.category === "string" ? args.category : "observation",
    maturity: "scratch",
    promoted_from_id: null,
    promoted_to_refs: [],
    epistemic_status: epistemicStatus,
    claims,
    materials,
    pinned: false,
    archived: false,
    ...(recordedAt ? { recorded_at: recordedAt } : {}),
    captured_at: capturedAt,
    revision: 1,
    tags: lexSortUniqueStrings(args.tags),
    linked_refs: lexSortUniqueStrings(args.linked_refs),
    created_by: ctx.actorId,
    updated_by: ctx.actorId,
    created_at: nowIso,
    updated_at: nowIso,
    history: [{ revision: 1, action: "scratch_captured", at: nowIso, by: ctx.actorId, note: "" }],
  };
  if (!ctx.dryRun) {
    await ctx.host.storage.putDocument("notes", noteId, doc, {
      expectedRevision: Number(doc.revision) - 1, orgId: ctx.orgId,
      projectId,
    });
  }
  return doc;
}

async function handlePromoteScratch(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  const noteId = String(args.note_id);
  const existing = await ctx.host.storage.getDocument("notes", noteId);
  if (!existing || String(existing.project_id) !== projectId) {
    throw new OperationError("not_found", `Knowledge note '${noteId}' not found.`, {
      statusCode: 404,
    });
  }
  const prev = normalizeNote(existing);
  const prevMaturity = normalizeMaturity(prev.maturity);
  const targetMaturity: "draft" | "curated" =
    args.target_maturity === "draft" || args.target_maturity === "curated"
      ? args.target_maturity
      : prevMaturity === "scratch"
        ? "draft"
        : "curated";
  const nextEpistemic =
    args.epistemic_status !== undefined
      ? normalizeEpistemicStatus(args.epistemic_status)
      : (prev.epistemic_status as string | null) ?? null;
  const nextClaims =
    args.claims !== undefined
      ? normalizeClaims(args.claims)
      : (prev.claims as Array<Record<string, unknown>>);
  assertMaturityEpistemicInvariant(targetMaturity, nextEpistemic, nextClaims);

  const nowIso = utcNowIso();
  const extraRef =
    typeof args.promoted_to_ref === "string" && args.promoted_to_ref.trim()
      ? args.promoted_to_ref.trim()
      : null;

  if (Boolean(args.create_copy)) {
    const newNoteId = newUlidId("knw");
    const newDoc: Record<string, unknown> = {
      ...prev,
      note_id: newNoteId,
      title: typeof args.title === "string" ? args.title.trim() : prev.title,
      body: typeof args.body === "string" ? args.body : prev.body,
      category: typeof args.category === "string" ? args.category : prev.category,
      maturity: targetMaturity,
      promoted_from_id: noteId,
      // A copy comes into existence at promotion, even if it cites an older observation.
      occurred_at: nowIso,
      promoted_to_refs: extraRef ? [extraRef] : [],
      epistemic_status: nextEpistemic,
      claims: nextClaims,
      revision: 1,
      created_by: ctx.actorId,
      updated_by: ctx.actorId,
      created_at: nowIso,
      updated_at: nowIso,
      history: [
        {
          revision: 1,
          action: "promoted_copy",
          from_maturity: prevMaturity,
          to_maturity: targetMaturity,
          promoted_from_id: noteId,
          at: nowIso,
          by: ctx.actorId,
          note: typeof args.change_note === "string" ? args.change_note.trim() : "",
        },
      ],
    };
    const updatedSourceRefs = lexSortUniqueStrings([
      ...(prev.promoted_to_refs as string[]),
      newNoteId,
      ...(extraRef ? [extraRef] : []),
    ]);
    const updatedSource: Record<string, unknown> = {
      ...prev,
      promoted_to_refs: updatedSourceRefs,
      revision: Number(prev.revision) + 1,
      history: [
        ...(Array.isArray(prev.history) ? prev.history : []),
        { revision: Number(prev.revision) + 1, action: "linked_copy", at: nowIso, by: ctx.actorId, note: "" },
      ],
      updated_at: nowIso,
      updated_by: ctx.actorId,
    };
    if (!ctx.dryRun) {
      await ctx.host.storage.putDocument("notes", newNoteId, newDoc, {
        expectedRevision: Number(newDoc.revision) - 1, orgId: ctx.orgId,
        projectId,
      });
      await ctx.host.storage.putDocument("notes", noteId, updatedSource, {
        expectedRevision: Number(updatedSource.revision) - 1, orgId: ctx.orgId,
        projectId,
      });
    }
    return newDoc;
  }

  const nextRevision = Number(prev.revision) + 1;
  const prevHistory = Array.isArray(prev.history)
    ? (prev.history as Array<Record<string, unknown>>)
    : [];
  const nextPromotedTo = extraRef
    ? lexSortUniqueStrings([...(prev.promoted_to_refs as string[]), extraRef])
    : (prev.promoted_to_refs as string[]);
  const doc: Record<string, unknown> = {
    ...prev,
    title: typeof args.title === "string" ? args.title.trim() : prev.title,
    body: typeof args.body === "string" ? args.body : prev.body,
    category: typeof args.category === "string" ? args.category : prev.category,
    maturity: targetMaturity,
    promoted_from_id: prev.promoted_from_id ?? (prevMaturity === "scratch" ? noteId : null),
    promoted_to_refs: nextPromotedTo,
    linked_refs: extraRef
      ? lexSortUniqueStrings([...(prev.linked_refs as string[]), extraRef])
      : prev.linked_refs,
    epistemic_status: nextEpistemic,
    claims: nextClaims,
    revision: nextRevision,
    updated_by: ctx.actorId,
    updated_at: nowIso,
    history: [
      ...prevHistory,
      {
        revision: nextRevision,
        action: "promoted",
        from_maturity: prevMaturity,
        to_maturity: targetMaturity,
        at: nowIso,
        by: ctx.actorId,
        note: typeof args.change_note === "string" ? args.change_note.trim() : "",
      },
    ],
  };
  if (!ctx.dryRun) {
    await ctx.host.storage.putDocument("notes", noteId, doc, {
      expectedRevision: Number(doc.revision) - 1, orgId: ctx.orgId,
      projectId,
    });
  }
  return doc;
}

export function createPlugin(): PluginDefinition {
  return definePlugin({
    occurrence: {documents:["document_json.recorded_at","document_json.captured_at"]},
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    handlers: {
      ...evidence.handlers,
      "knowledge.add_note": handleAddNote,
      "knowledge.update_note": handleUpdateNote,
      "knowledge.archive_note": handleArchiveNote,
      "knowledge.search": handleSearch,
      "knowledge.get_note": handleGetNote,
      "knowledge.capture_scratch": handleCaptureScratch,
      "knowledge.promote_scratch": handlePromoteScratch,
    },
    sqlMigrations: SQL_MIGRATIONS,
  });
}

export const createKnowledgePlugin = createPlugin;
export default createPlugin;
