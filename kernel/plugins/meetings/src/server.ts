/**
 * Optional official `airalogy.meetings` Domain Plugin (unified TypeScript, ADR-008).
 *
 * Owns isolated PostgreSQL schema `plugin_meetings`, supports historical/scheduled
 * `held_at` timestamps, structured attendees, decisions, checkable action items,
 * revisioned edits, SHA-256 verified slide/transcript attachments, and federated
 * projection onto `airalogy.timeline` and `airalogy.core/project-pulse`.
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

const ISO_DATE_OR_DT_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?)?$/;

const evidence = projectEvidenceProvider("meetings", {
  mtg: { title: "Meeting", table: "documents", column: "doc_id", collection: "meetings" },
});

export const PLUGIN_MANIFEST: Record<string, unknown> = {
  manifest_version: 1,
  id: "airalogy.meetings",
  version: "2.1.0",
  name: "Lab Meetings & Materials",
  description:
    "Manage lab meetings with structured dates, attendees, decisions, action items, revisions, and SHA-256 verified attachments.",
  kind: "domain",
  layer: "domain",
  trust_tier: "official_isolated",
  engine: { host: ">=2.0.0,<3.0.0", spec: "1.0" },
  dependencies: {
    plugins: [
      { id: "airalogy.core", version_range: "^1.0.0" },
      { id: "airalogy.timeline", version_range: "^2.0.0", optional: true },
    ],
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
        domain_id: "plugin:airalogy.meetings",
        title: "Meetings & Materials",
        description: "Read, create, update, and archive project meetings and attach slides/transcripts.",
      },
    ],
  },
  storage: {
    postgres_schema: "plugin_meetings",
    migrations_dir: "migrations",
    isolation: "schema_strict",
  },
  contributes: {
    extensions: [
      ...evidence.extensions,
    {point:"airalogy.core/artifact-witnesses", id:"meetings_materials",data:{list_operation:"meetings.list",material_field:"materials",time_field:"held_at"}},
      {
        point: "airalogy.core/entity-providers",
        id: "meetings_entry",
        data: {
          entity_type: "meetings.entry",
          title: "Lab Meetings",
          list_operation: "meetings.list",
          items_path: "items",
          id_field: "meeting_id",
          label_field: "title",
          meta_field: "held_at",
          org_scoped: false,
        },
      },
      {
        point: "airalogy.core/project-pulse",
        id: "meetings_pulse",
        data: {
          pulse_id: "meetings",
          title: "Meetings",
          unit_label: "meetings",
          list_operation: "meetings.list",
          items_path: "items",
          title_field: "title",
          meta_field: "held_at",
          menu_id: "project_meetings",
          org_scoped: false,
          order: 20,
        },
      },
      {
        point: "airalogy.timeline/sources",
        id: "lab_meetings",
        data: {
          source_id: "lab_meetings",
          title: "Lab Meetings",
          kind: "meeting",
          list_operation: "meetings.list",
          items_path: "items",
          id_field: "meeting_id",
          title_field: "title",
          date_field: "held_at",
          target_menu_id: "project_meetings",
        },
      },
    ],
    routes: {
      web_routes: [
        {
          path: "/projects/:projectId/meetings",
          entry_esm: "@airalogy/plugin-meetings",
          contract: "dom-mount-v1",
          required_domain: "plugin:airalogy.meetings",
        },
      ],
    },
    menus: [
      {
        id: "project_meetings",
        slot: "project.sidebar",
        group: "collaboration",
        label: "Meetings",
        icon: "presentation",
        route_path: "/projects/:projectId/meetings",
        order: 300,
      },
    ],
    commands: ["manifests/commands.json"],
  },
};

const ACTION_ITEM_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["text"],
  properties: {
    text: { type: "string", minLength: 1, maxLength: 400 },
    owner: { type: "string", maxLength: 120 },
    due_date: { type: "string", maxLength: 32 },
    done: { type: "boolean" },
  },
};

export const COMMAND_MANIFEST: Record<string, unknown> = {
  manifest_version: 1,
  plugin_id: "airalogy.meetings",
  operations: [
    evidence.spec,
    {
      id: "meetings.create",
      kind: "command",
      title: "Create Lab Meeting",
      description: "Create a structured lab meeting record with date, attendees, decisions, and action items.",
      target_level: "project",
      resource_domain: "plugin:airalogy.meetings",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "title"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1 },
          title: { type: "string", minLength: 1, maxLength: 200 },
          held_at: { type: "string", minLength: 10, maxLength: 40 },
          location: { type: "string", maxLength: 200 },
          attendees: { type: "array", maxItems: 50, items: { type: "string", maxLength: 120 } },
          summary: { type: "string", maxLength: 16000 },
          decisions: { type: "array", maxItems: 50, items: { type: "string", maxLength: 500 } },
          action_items: { type: "array", maxItems: 50, items: ACTION_ITEM_SCHEMA },
          linked_refs: { type: "array", maxItems: 50, items: { type: "string", maxLength: 160 } },
          artifact_ids: {
            type: "array",
            items: { type: "string", pattern: "^art_[0-9a-hjkmnp-tv-z]{26}$" },
          },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["meeting_id", "title", "materials"] },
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
      audit: { event_type: "meetings.created", record_payload_digest: true },
      error_codes: ["dangling_artifact", "insufficient_scope", "invalid_input"],
    },
    {
      id: "meetings.update",
      kind: "command",
      title: "Update Lab Meeting",
      description: "Revise meeting date, location, attendees, summary, decisions, action items, or attachments.",
      target_level: "project",
      resource_domain: "plugin:airalogy.meetings",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "meeting_id"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1 },
          meeting_id: { type: "string", minLength: 1, maxLength: 128 },
          title: { type: "string", minLength: 1, maxLength: 200 },
          held_at: { type: "string", minLength: 10, maxLength: 40 },
          location: { type: "string", maxLength: 200 },
          attendees: { type: "array", maxItems: 50, items: { type: "string", maxLength: 120 } },
          summary: { type: "string", maxLength: 16000 },
          decisions: { type: "array", maxItems: 50, items: { type: "string", maxLength: 500 } },
          action_items: { type: "array", maxItems: 50, items: ACTION_ITEM_SCHEMA },
          linked_refs: { type: "array", maxItems: 50, items: { type: "string", maxLength: 160 } },
          artifact_ids: {
            type: "array",
            items: { type: "string", pattern: "^art_[0-9a-hjkmnp-tv-z]{26}$" },
          },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["meeting_id", "title", "revision"] },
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
      audit: { event_type: "meetings.updated", record_payload_digest: true },
      error_codes: ["dangling_artifact", "insufficient_scope", "not_found", "invalid_input"],
    },
    {
      id: "meetings.archive",
      kind: "command",
      title: "Archive or Restore Lab Meeting",
      description: "Archive or restore a project lab meeting record.",
      target_level: "project",
      resource_domain: "plugin:airalogy.meetings",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "meeting_id"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1 },
          meeting_id: { type: "string", minLength: 1, maxLength: 128 },
          archived: { type: "boolean" },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["meeting_id", "archived"] },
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
      audit: { event_type: "meetings.archived", record_payload_digest: true },
      error_codes: ["insufficient_scope", "not_found"],
    },
    {
      id: "meetings.list",
      kind: "query",
      title: "List Lab Meetings",
      description: "List lab meetings recorded in a project.",
      target_level: "project",
      resource_domain: "plugin:airalogy.meetings",
      minimum_access: "read",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["project_id"],
        properties: {
          project_id: { type: "string", minLength: 1 },
          limit: { type: "integer", minimum: 1, maximum: 200 },
          include_archived: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["items"] },
      audit: { event_type: "meetings.listed", record_payload_digest: false },
      error_codes: ["insufficient_scope"],
    },
  ],
};

export const SQL_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_meetings_documents",
    statements: [
      `CREATE SCHEMA IF NOT EXISTS "plugin_meetings"`,
      `CREATE TABLE IF NOT EXISTS "plugin_meetings"."documents" (
    id VARCHAR(64) PRIMARY KEY,
    collection VARCHAR(64) NOT NULL,
    doc_id VARCHAR(128) NOT NULL,
    org_id VARCHAR(128),
    project_id VARCHAR(128),
    document_json TEXT NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    CONSTRAINT uq_plugin_meetings_docs_coll_id UNIQUE (collection, doc_id)
)`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_meetings_docs_proj"
    ON "plugin_meetings"."documents" (collection, project_id)`,
    ],
  },
];

function cleanStrings(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const val = String(item ?? "").trim();
    if (val && !seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  }
  return out;
}

function normalizeActionItems(raw: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const text = String(rec.text ?? "").trim();
    if (!text) continue;
    out.push({
      text,
      owner: typeof rec.owner === "string" ? rec.owner.trim() : "",
      due_date: typeof rec.due_date === "string" ? rec.due_date.trim() : "",
      done: Boolean(rec.done),
    });
  }
  return out;
}

function normalizeHeldAt(raw: unknown, fallbackIso: string): string {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallbackIso;
  const text = String(raw).trim();
  if (!ISO_DATE_OR_DT_RE.test(text)) {
    throw new OperationError(
      "invalid_input",
      "Meeting date must use YYYY-MM-DD or ISO date-time format (e.g. 1854-02-15 or 1854-02-15T10:00:00Z).",
      { statusCode: 422 },
    );
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return `${text}T09:00:00Z`;
  }
  const normalized = text.replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normalized)) {
    return `${normalized}:00Z`;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(normalized)) {
    return `${normalized}Z`;
  }
  return normalized;
}

async function resolveMaterials(
  ctx: OperationContext,
  artifactIdsRaw: unknown,
): Promise<Array<Record<string, unknown>>> {
  const materials: Array<Record<string, unknown>> = [];
  for (const aid of cleanStrings(artifactIdsRaw).sort()) {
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

function normalizeMeetingDoc(raw: Record<string, unknown>): Record<string, unknown> {
  return {
    ...raw,
    location: typeof raw.location === "string" ? raw.location : "",
    attendees: Array.isArray(raw.attendees) ? raw.attendees : [],
    decisions: Array.isArray(raw.decisions) ? raw.decisions : [],
    action_items: Array.isArray(raw.action_items) ? raw.action_items : [],
    linked_refs: Array.isArray(raw.linked_refs) ? raw.linked_refs : [],
    materials: Array.isArray(raw.materials) ? raw.materials : [],
    archived: Boolean(raw.archived),
    revision: typeof raw.revision === "number" && raw.revision >= 1 ? raw.revision : 1,
    updated_at: String(raw.updated_at ?? raw.created_at ?? ""),
  };
}

async function handleCreateMeeting(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const materials = await resolveMaterials(ctx, args.artifact_ids);
  const meetingId = newUlidId("mtg");
  const nowIso = utcNowIso();
  const projectId = String(args.project_id);
  const doc: Record<string, unknown> = {
    meeting_id: meetingId,
    project_id: projectId,
    title: String(args.title).trim(),
    held_at: normalizeHeldAt(args.held_at, nowIso),
    location: typeof args.location === "string" ? args.location.trim() : "",
    attendees: cleanStrings(args.attendees),
    summary: typeof args.summary === "string" ? args.summary : "",
    decisions: cleanStrings(args.decisions),
    action_items: normalizeActionItems(args.action_items),
    linked_refs: cleanStrings(args.linked_refs),
    materials,
    archived: false,
    revision: 1,
    created_by: ctx.actorId,
    updated_by: ctx.actorId,
    created_at: nowIso,
    updated_at: nowIso,
  };
  if (!ctx.dryRun) {
    await ctx.host.storage.putDocument("meetings", meetingId, doc, {
      expectedRevision: Number(doc.revision) - 1, orgId: ctx.orgId,
      projectId,
    });
  }
  return doc;
}

async function handleUpdateMeeting(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  const meetingId = String(args.meeting_id);
  const existing = await ctx.host.storage.getDocument("meetings", meetingId);
  if (!existing || String(existing.project_id) !== projectId) {
    throw new OperationError("not_found", `Meeting '${meetingId}' not found.`, {
      statusCode: 404,
    });
  }
  const prev = normalizeMeetingDoc(existing);
  const materials =
    args.artifact_ids !== undefined
      ? await resolveMaterials(ctx, args.artifact_ids)
      : (prev.materials as Array<Record<string, unknown>>);
  const nowIso = utcNowIso();
  const doc: Record<string, unknown> = {
    ...prev,
    title: typeof args.title === "string" ? args.title.trim() : prev.title,
    held_at:
      args.held_at !== undefined
        ? normalizeHeldAt(args.held_at, String(prev.held_at ?? nowIso))
        : prev.held_at,
    location: typeof args.location === "string" ? args.location.trim() : prev.location,
    attendees: args.attendees !== undefined ? cleanStrings(args.attendees) : prev.attendees,
    summary: typeof args.summary === "string" ? args.summary : prev.summary,
    decisions: args.decisions !== undefined ? cleanStrings(args.decisions) : prev.decisions,
    action_items:
      args.action_items !== undefined
        ? normalizeActionItems(args.action_items)
        : prev.action_items,
    linked_refs:
      args.linked_refs !== undefined ? cleanStrings(args.linked_refs) : prev.linked_refs,
    materials,
    revision: Number(prev.revision) + 1,
    updated_by: ctx.actorId,
    updated_at: nowIso,
  };
  if (!ctx.dryRun) {
    await ctx.host.storage.putDocument("meetings", meetingId, doc, {
      expectedRevision: Number(doc.revision) - 1, orgId: ctx.orgId,
      projectId,
    });
  }
  return doc;
}

async function handleArchiveMeeting(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  const meetingId = String(args.meeting_id);
  const existing = await ctx.host.storage.getDocument("meetings", meetingId);
  if (!existing || String(existing.project_id) !== projectId) {
    throw new OperationError("not_found", `Meeting '${meetingId}' not found.`, {
      statusCode: 404,
    });
  }
  const prev = normalizeMeetingDoc(existing);
  const nextArchived = args.archived !== undefined ? Boolean(args.archived) : true;
  const nowIso = utcNowIso();
  const doc: Record<string, unknown> = {
    ...prev,
    archived: nextArchived,
    revision: Number(prev.revision) + 1,
    updated_by: ctx.actorId,
    updated_at: nowIso,
  };
  if (!ctx.dryRun) {
    await ctx.host.storage.putDocument("meetings", meetingId, doc, {
      expectedRevision: Number(doc.revision) - 1, orgId: ctx.orgId,
      projectId,
    });
  }
  return doc;
}

async function handleListMeetings(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const limit = args.limit !== undefined && args.limit !== null ? Number(args.limit) : 100;
  const includeArchived = Boolean(args.include_archived);
  const rawItems = await ctx.host.storage.listDocuments("meetings", {projectId:String(args.project_id),limit});
  const items = rawItems
    .map(normalizeMeetingDoc)
    .filter((m) => includeArchived || !Boolean(m.archived))
    .sort((a, b) => String(b.held_at ?? "").localeCompare(String(a.held_at ?? "")));
  return { items };
}

export function createPlugin(): PluginDefinition {
  return definePlugin({
    occurrence: {documents:["document_json.held_at"]},
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    handlers: {
      ...evidence.handlers,
      "meetings.create": handleCreateMeeting,
      "meetings.update": handleUpdateMeeting,
      "meetings.archive": handleArchiveMeeting,
      "meetings.list": handleListMeetings,
    },
    sqlMigrations: SQL_MIGRATIONS,
  });
}

export const createMeetingsPlugin = createPlugin;
export default createPlugin;
