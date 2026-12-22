/**
 * Official `airalogy.analysis` Domain Plugin (unified TypeScript, ADR-008).
 *
 * Dogfoods the exact public `@airalogy/plugin-sdk` contract: zero imports from internal
 * Host DB engines. Owns isolated storage schema `plugin_analysis`.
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
  type PreviewResult,
} from "@airalogy/plugin-sdk";
import { sha256Jcs } from "@airalogy/spec";

const evidence = projectEvidenceProvider("analysis", {
  ana: { title: "Analysis", table: "documents", column: "doc_id", collection: "analysis_runs" },
});

export const PLUGIN_MANIFEST: Record<string, unknown> = {
  manifest_version: 1,
  id: "airalogy.analysis",
  version: "1.2.0",
  name: "External Analysis Reports",
  description:
    "Persist, preview, approve, and read external analysis reports linked to immutable record snapshots and verified artifacts.",
  kind: "domain",
  layer: "domain",
  trust_tier: "official_isolated",
  engine: {
    host: ">=2.0.0,<3.0.0",
    spec: "1.0",
  },
  dependencies: {
    plugins: [
      { id: "airalogy.core", version_range: "^1.0.0" },
      { id: "airalogy.workflows", version_range: "^1.0.0", optional: true },
    ],
    ts_runtime: {
      execution_mode: "in_process_pure",
    },
  },
  permissions: {
    host_adapter: [
      "artifacts:read",
      "events:publish",
      "records:read",
      "snapshots:read",
      "storage:plugin:read",
      "storage:plugin:write",
    ],
    contributed_domains: [
      {
        domain_id: "plugin:airalogy.analysis",
        title: "Analysis Reports",
        description: "Read or persist external analysis reports and code/data attachments.",
      },
    ],
  },
  storage: {
    postgres_schema: "plugin_analysis",
    migrations_dir: "migrations",
    isolation: "schema_strict",
  },
  contributes: {
    routes: {
      web_routes: [
        {
          path: "/projects/:projectId/analysis",
          entry_esm: "@airalogy/plugin-analysis",
          contract: "dom-mount-v1",
          required_domain: "plugin:airalogy.analysis",
        },
      ],
    },
    menus: [
      {
        id: "project_analysis",
        slot: "project.sidebar",
        group: "research",
        label: "Analysis",
        icon: "chart-line",
        route_path: "/projects/:projectId/analysis",
        order: 200,
      },
    ],
    commands: ["manifests/commands.json"],
    extensions: [
      ...evidence.extensions,
    {point:"airalogy.core/artifact-witnesses", id:"analysis_materials",data:{list_operation:"analysis.list_reports",material_field:"attachments",time_field:"report_date"}},
      {
        point: "airalogy.workflows/node-kinds",
        id: "analysis",
        data: {
          kind: "analysis",
          title: "Snapshot analysis",
          description: "Verify a frozen project snapshot covering upstream protocol revisions.",
          verify_operation: "analysis.verify_workflow_step",
          requires_note: true,
          selector: {
            field: "snapshot_id",
            label: "Snapshot",
            list_operation: "records.list_snapshots",
            items_path: "items",
            id_field: "snapshot_id",
            label_field: "protocol_id",
            meta_field: "snapshot_id",
          },
        },
      },
      {
        point: "airalogy.core/entity-providers",
        id: "analysis_report",
        data: {
          entity_type: "analysis.report",
          title: "Analysis Reports",
          list_operation: "analysis.list_reports",
          items_path: "items",
          id_field: "analysis_run_id",
          label_field: "title",
          meta_field: "snapshot_id",
          org_scoped: false,
        },
      },
      {
        point: "airalogy.core/project-pulse",
        id: "analysis_pulse",
        data: {
          pulse_id: "analysis",
          title: "Analysis",
          unit_label: "reports",
          list_operation: "analysis.list_reports",
          items_path: "items",
          title_field: "title",
          meta_field: "snapshot_id",
          menu_id: "project_analysis",
          org_scoped: false,
          order: 25,
        },
      },
    ],
    agent_skills: [
      {
        id: "decision-support",
        title: "Cross-Study Scientific Decision Support",
        summary:
          "Aggregate cross-project records via org.query_records_warehouse, produce gate-by-gate pass/fail tables, and render clean Tufte-style SVG trend figures ready to save to Analysis Reports.",
        when_to_use:
          "Use when evaluating multi-batch or cross-project QC trends, release gates, specification drift, or generating formal executive decision briefs backed by Airalogy records.",
        recommended_operations: [
          "org.find_project",
          "org.query_records_warehouse",
          "records.list",
          "records.list_snapshots",
          "records.create_snapshot",
          "analysis.save_report",
        ],
        guidance_markdown: [
          "1. Call `org__query_records_warehouse` (read-only across authorized org projects) to pull latest committed records and automatic numeric `field_summaries` across batches/projects.",
          "2. Lead with a clear decision verdict (`PASS`, `CONDITIONAL`, or `FAIL`) followed by a compact Markdown Gate-by-Gate criteria table with numeric metrics and exact `protocol_id` / `record_id` / `snap_*` references inline.",
          "3. When trends or spec thresholds add clarity, include a crisp inline ```` ```svg ```` figure (explicit `viewBox=\"0 0 640 240\"`, high data-ink ratio, charcoal `#18181b` axis/text, teal `#0f766e` series line, emerald `#047857` / crimson `#b91c1c` pass/fail markers, dashed threshold lines, zero `<script>` or external URLs).",
          "4. Remind the researcher they can persist the brief and figures with one click via **Save as… → Save to Analysis Report** or **Save to Knowledge Note**.",
        ].join("\n"),
      },
    ],
  },
};

export const COMMAND_MANIFEST: Record<string, unknown> = {
  manifest_version: 1,
  plugin_id: "airalogy.analysis",
  operations: [
    evidence.spec,
    {
      id: "analysis.save_report",
      kind: "command",
      title: "Save External Analysis Report",
      description:
        "Persist an external analysis report linked to an immutable snapshot and verified SHA-256 artifact attachments.",
      target_level: "project",
      resource_domain: "plugin:airalogy.analysis",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "snapshot_id", "title", "markdown"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1 },
          snapshot_id: { type: "string", minLength: 1 },
          title: { type: "string", minLength: 1, maxLength: 200 },
          markdown: { type: "string", minLength: 1 },
          report_date: { type: ["string", "null"], maxLength: 32 },
          artifact_ids: {
            type: "array",
            items: { type: "string", pattern: "^art_[0-9a-hjkmnp-tv-z]{26}$" },
          },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: {
        type: "object",
        required: ["analysis_run_id", "content_digest", "attachments"],
        properties: {
          analysis_run_id: { type: "string" },
          content_digest: { type: "string" },
          attachments: { type: "array" },
        },
      },
      mutation_policy: {
        risk_level: "low",
        idempotency: {
          required: true,
          key_field: "request_key",
          ttl_seconds: 86400,
        },
        preview: {
          supported: true,
          produces_diff: false,
          bind_digest_kind: "payload_jcs_digest",
          ttl_seconds: 900,
        },
        direct_execution_allowed: true,
        approval_inbox_routing: "global_approval_inbox",
      },
      audit: {
        event_type: "analysis.report_saved",
        record_payload_digest: true,
      },
      error_codes: [
        "approval_required",
        "dangling_artifact",
        "insufficient_scope",
        "snapshot_not_found",
      ],
    },
    {
      id: "analysis.list_reports",
      kind: "query",
      title: "List External Analysis Reports",
      description: "List saved external analysis reports for a project.",
      target_level: "project",
      resource_domain: "plugin:airalogy.analysis",
      minimum_access: "read",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["project_id"],
        properties: {
          project_id: { type: "string", minLength: 1 },
          limit: { type: "integer", minimum: 1, maximum: 200 },
        },
      },
      output_schema: {
        type: "object",
        required: ["items"],
        properties: { items: { type: "array" } },
      },
      audit: {
        event_type: "analysis.reports_listed",
        record_payload_digest: false,
      },
      error_codes: ["insufficient_scope", "project_not_found"],
    },
    {
      id: "analysis.get_report",
      kind: "query",
      title: "Get External Analysis Report",
      description: "Read a single saved external analysis report and its verified attachment digests.",
      target_level: "project",
      resource_domain: "plugin:airalogy.analysis",
      minimum_access: "read",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["project_id", "analysis_run_id"],
        properties: {
          project_id: { type: "string", minLength: 1 },
          analysis_run_id: { type: "string", minLength: 1 },
        },
      },
      output_schema: {
        type: "object",
        required: ["analysis_run_id", "title", "markdown", "content_digest"],
        properties: {
          analysis_run_id: { type: "string" },
          title: { type: "string" },
          markdown: { type: "string" },
          content_digest: { type: "string" },
        },
      },
      audit: {
        event_type: "analysis.report_read",
        record_payload_digest: false,
      },
      error_codes: ["insufficient_scope", "report_not_found"],
    },
    {
      id: "analysis.verify_workflow_step",
      kind: "query",
      title: "Verify Snapshot Analysis Workflow Step",
      description:
        "Verify a frozen project snapshot covers upstream workflow revisions (called via workflows node-kinds extension).",
      target_level: "project",
      resource_domain: "plugin:airalogy.analysis",
      required_domain_reads: ["records"],
      minimum_access: "read",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["project_id", "step_params"],
        properties: {
          project_id: { type: "string", minLength: 1 },
          note: { type: "string" },
          source_records: { type: "array" },
          step_params: { type: "object" },
        },
      },
      output_schema: {
        type: "object",
        required: ["snapshot_id", "snapshot_digest"],
      },
      audit: {
        event_type: "analysis.workflow_step_verified",
        record_payload_digest: false,
      },
      error_codes: ["insufficient_scope", "invalid_input"],
    },
    {
      id: "analysis.create_blind_panel",
      kind: "command",
      title: "Create Blinded Review Panel",
      description:
        "Create a server-enforced blinded grading panel where true specimen labels and other raters' grades remain redacted until unblinded.",
      target_level: "project",
      resource_domain: "plugin:airalogy.analysis",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "title", "options", "items"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1 },
          title: { type: "string", minLength: 1, maxLength: 200 },
          description: { type: "string", maxLength: 1000 },
          protocol_ref: { type: "string", maxLength: 160 },
          created_date: { type: "string", maxLength: 32 },
          options: { type: "array", minItems: 2, maxItems: 16, items: { type: "string", minLength: 1, maxLength: 64 } },
          raters: { type: "array", maxItems: 20, items: { type: "string", maxLength: 160 } },
          items: {
            type: "array",
            minItems: 1,
            maxItems: 200,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["item_code", "true_label"],
              properties: {
                item_code: { type: "string", minLength: 1, maxLength: 48 },
                true_label: { type: "string", minLength: 1, maxLength: 200 },
                source_lot_id: { type: "string", maxLength: 128 },
                prompt: { type: "string", maxLength: 500 },
              },
            },
          },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["panel_id", "status"] },
      mutation_policy: {
        risk_level: "low",
        idempotency: { required: true, key_field: "request_key", ttl_seconds: 86400 },
        preview: { supported: true, produces_diff: false, bind_digest_kind: "payload_jcs_digest", ttl_seconds: 900 },
        direct_execution_allowed: true,
        approval_inbox_routing: "global_approval_inbox",
      },
      audit: { event_type: "analysis.blind_panel_created", record_payload_digest: true },
      error_codes: ["insufficient_scope", "invalid_input"],
    },
    {
      id: "analysis.submit_blind_grades",
      kind: "command",
      title: "Submit Independent Blind Grades",
      description: "Submit or update the signed-in rater's independent grades for an open blinded review panel.",
      target_level: "project",
      resource_domain: "plugin:airalogy.analysis",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "panel_id", "grades"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1 },
          panel_id: { type: "string", minLength: 1, maxLength: 64 },
          submitted_date: { type: "string", maxLength: 32 },
          grades: {
            type: "array",
            minItems: 1,
            maxItems: 200,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["item_code", "grade"],
              properties: {
                item_code: { type: "string", minLength: 1, maxLength: 48 },
                grade: { type: "string", minLength: 1, maxLength: 64 },
                note: { type: "string", maxLength: 400 },
              },
            },
          },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["panel_id", "graded_count"] },
      mutation_policy: {
        risk_level: "low",
        idempotency: { required: true, key_field: "request_key", ttl_seconds: 86400 },
        preview: { supported: true, produces_diff: false, bind_digest_kind: "payload_jcs_digest", ttl_seconds: 900 },
        direct_execution_allowed: true,
        approval_inbox_routing: "global_approval_inbox",
      },
      audit: { event_type: "analysis.blind_grades_submitted", record_payload_digest: true },
      error_codes: ["insufficient_scope", "invalid_input", "not_found"],
    },
    {
      id: "analysis.unblind_panel",
      kind: "command",
      title: "Unblind Review Panel & Compute Agreement",
      description: "Lock an open blinded panel (creator only), reveal true specimen labels, and compute dual-rater agreement and disagreements.",
      target_level: "project",
      resource_domain: "plugin:airalogy.analysis",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "panel_id"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1 },
          panel_id: { type: "string", minLength: 1, maxLength: 64 },
          unblinded_date: { type: "string", maxLength: 32 },
          note: { type: "string", maxLength: 500 },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["panel_id", "status"] },
      mutation_policy: {
        risk_level: "low",
        idempotency: { required: true, key_field: "request_key", ttl_seconds: 86400 },
        preview: { supported: true, produces_diff: false, bind_digest_kind: "payload_jcs_digest", ttl_seconds: 900 },
        direct_execution_allowed: true,
        approval_inbox_routing: "global_approval_inbox",
      },
      audit: { event_type: "analysis.blind_panel_unblinded", record_payload_digest: true },
      error_codes: ["insufficient_scope", "invalid_input", "not_found"],
    },
    {
      id: "analysis.list_blind_panels",
      kind: "query",
      title: "List Blinded Review Panels (Redacted While Open)",
      description: "List blinded review panels in a project. True labels are redacted for non-creators and peer grades are redacted for everyone until unblinded.",
      target_level: "project",
      resource_domain: "plugin:airalogy.analysis",
      minimum_access: "read",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["project_id"],
        properties: {
          project_id: { type: "string", minLength: 1 },
        },
      },
      output_schema: { type: "object", required: ["items"] },
      audit: { event_type: "analysis.blind_panels_listed", record_payload_digest: false },
      error_codes: ["insufficient_scope"],
    },
    {
      id: "analysis.save_trait_panel",
      kind: "command",
      title: "Save Structured Character / Trait Review Matrix",
      description: "Create or update a candidate character/trait selection panel with distribution sharpness, blind-agreement %, observation lag, and verdicts (core, side_branch, rejected, pending).",
      target_level: "project",
      resource_domain: "plugin:airalogy.analysis",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "title", "traits"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1 },
          panel_id: { type: "string", maxLength: 64 },
          title: { type: "string", minLength: 1, maxLength: 200 },
          description: { type: "string", maxLength: 1500 },
          reviewed_date: { type: "string", maxLength: 32 },
          traits: {
            type: "array",
            minItems: 1,
            maxItems: 200,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["code", "name", "distribution", "verdict"],
              properties: {
                code: { type: "string", minLength: 1, maxLength: 32 },
                name: { type: "string", minLength: 1, maxLength: 160 },
                category: { type: "string", maxLength: 80 },
                distribution: { enum: ["discrete_bimodal", "continuous_overlap", "unstable_mixed"] },
                state_a: { type: "string", maxLength: 120 },
                state_b: { type: "string", maxLength: 120 },
                overlap_pct: { type: "number", minimum: 0, maximum: 100 },
                rater_agreement_pct: { type: ["number", "null"], minimum: 0, maximum: 100 },
                observation_lag: { type: "string", maxLength: 80 },
                lag_seasons: { type: "integer", minimum: 0, maximum: 20 },
                parent_pair: { type: "string", maxLength: 160 },
                verdict: { enum: ["core", "side_branch", "rejected", "pending"] },
                rationale: { type: "string", maxLength: 600 },
              },
            },
          },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["panel_id", "total"] },
      mutation_policy: {
        risk_level: "low",
        idempotency: { required: true, key_field: "request_key", ttl_seconds: 86400 },
        preview: { supported: true, produces_diff: false, bind_digest_kind: "payload_jcs_digest", ttl_seconds: 900 },
        direct_execution_allowed: true,
        approval_inbox_routing: "global_approval_inbox",
      },
      audit: { event_type: "analysis.trait_panel_saved", record_payload_digest: true },
      error_codes: ["insufficient_scope", "invalid_input"],
    },
    {
      id: "analysis.update_trait_verdict",
      kind: "command",
      title: "Update Single Trait Verdict",
      description: "Update the verdict (core, side_branch, rejected, pending) and rationale of one candidate trait inside a review panel.",
      target_level: "project",
      resource_domain: "plugin:airalogy.analysis",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "panel_id", "code", "verdict"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1 },
          panel_id: { type: "string", minLength: 1, maxLength: 64 },
          code: { type: "string", minLength: 1, maxLength: 32 },
          verdict: { enum: ["core", "side_branch", "rejected", "pending"] },
          rationale: { type: "string", maxLength: 600 },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["panel_id", "code", "verdict"] },
      mutation_policy: {
        risk_level: "low",
        idempotency: { required: true, key_field: "request_key", ttl_seconds: 86400 },
        preview: { supported: true, produces_diff: false, bind_digest_kind: "payload_jcs_digest", ttl_seconds: 900 },
        direct_execution_allowed: true,
        approval_inbox_routing: "global_approval_inbox",
      },
      audit: { event_type: "analysis.trait_verdict_updated", record_payload_digest: true },
      error_codes: ["insufficient_scope", "not_found", "invalid_input"],
    },
    {
      id: "analysis.list_trait_panels",
      kind: "query",
      title: "List Trait Review Panels",
      description: "List all structured candidate character / trait review panels in a project.",
      target_level: "project",
      resource_domain: "plugin:airalogy.analysis",
      minimum_access: "read",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["project_id"],
        properties: {
          project_id: { type: "string", minLength: 1 },
        },
      },
      output_schema: { type: "object", required: ["items"] },
      audit: { event_type: "analysis.trait_panels_listed", record_payload_digest: false },
      error_codes: ["insufficient_scope"],
    },
  ],
};

export const SQL_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_analysis_documents",
    statements: [
      `CREATE SCHEMA IF NOT EXISTS "plugin_analysis"`,
      `CREATE TABLE IF NOT EXISTS "plugin_analysis"."documents" (
    id VARCHAR(64) PRIMARY KEY,
    collection VARCHAR(64) NOT NULL,
    doc_id VARCHAR(128) NOT NULL,
    org_id VARCHAR(128),
    project_id VARCHAR(128),
    document_json TEXT NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    updated_at VARCHAR(64) NOT NULL,
    CONSTRAINT uq_plugin_analysis_docs_coll_id UNIQUE (collection, doc_id)
)`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_analysis_docs_proj"
    ON "plugin_analysis"."documents" (collection, project_id)`,
    ],
  },
];

function lexSortUniqueStrings(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((v) => String(v)))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function validateReportInputs(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<{
  snapshot: Record<string, unknown>;
  attachments: Array<Record<string, unknown>>;
  digest: string;
}> {
  const projectId = String(args.project_id);
  const snapshotId = String(args.snapshot_id);
  const snapshot = await ctx.host.coreRead.getSnapshot(projectId, snapshotId);
  if (!snapshot) {
    throw new OperationError(
      "snapshot_not_found",
      `Snapshot '${snapshotId}' was not found in project '${projectId}'.`,
      { statusCode: 404 },
    );
  }

  const attachments: Array<Record<string, unknown>> = [];
  for (const aid of lexSortUniqueStrings(args.artifact_ids)) {
    const meta = await ctx.host.artifacts.getMeta(aid);
    if (!meta || meta.org_id !== ctx.orgId) {
      throw new OperationError(
        "dangling_artifact",
        `Attachment artifact '${aid}' does not exist in this organization.`,
        { statusCode: 400 },
      );
    }
    attachments.push({
      artifact_id: meta.artifact_id,
      filename: meta.filename,
      media_type: meta.media_type,
      size_bytes: meta.size_bytes,
      sha256: meta.sha256,
    });
  }

  const canonicalPayload = {
    project_id: projectId,
    snapshot_id: snapshotId,
    snapshot_digest: snapshot.snapshot_digest,
    title: args.title,
    markdown: args.markdown,
    attachments,
  };
  return { snapshot, attachments, digest: sha256Jcs(canonicalPayload) };
}

async function previewSaveReport(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<PreviewResult> {
  const { snapshot, attachments, digest } = await validateReportInputs(ctx, args);
  return {
    summary: `Save analysis report '${String(args.title)}' linked to snapshot ${String(snapshot.snapshot_id)}`,
    bound_digest: digest,
    details: {
      snapshot_id: snapshot.snapshot_id,
      snapshot_digest: snapshot.snapshot_digest,
      attachment_count: attachments.length,
      attachments,
    },
  };
}

async function handleSaveReport(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { snapshot, attachments, digest: contentDigest } = await validateReportInputs(ctx, args);
  const runId = newUlidId("ana");
  const nowIso = utcNowIso();
  const projectId = String(args.project_id);
  const reportDate =
    typeof args.report_date === "string" && args.report_date.trim() ? args.report_date.trim() : null;
  const doc: Record<string, unknown> = {
    analysis_run_id: runId,
    project_id: projectId,
    snapshot_id: snapshot.snapshot_id,
    snapshot_digest: snapshot.snapshot_digest,
    title: args.title,
    markdown: args.markdown,
    ...(reportDate ? { report_date: reportDate } : {}),
    attachments,
    content_digest: contentDigest,
    created_by: ctx.actorId,
    created_at: nowIso,
    operation_id: ctx.operationId,
  };
  await ctx.host.storage.putDocument("analysis_runs", runId, doc, {
    orgId: ctx.orgId,
    projectId,
  });
  return doc;
}

async function handleListReports(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const limit = args.limit !== undefined && args.limit !== null ? Number(args.limit) : 50;
  const items = await ctx.host.storage.listDocuments("analysis_runs", {
    projectId: String(args.project_id),
    limit,
  });
  return { items };
}

async function handleGetReport(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const doc = await ctx.host.storage.getDocument("analysis_runs", String(args.analysis_run_id));
  if (!doc || doc.project_id !== args.project_id) {
    throw new OperationError("report_not_found", "Analysis report not found.", {
      statusCode: 404,
    });
  }
  return doc;
}

async function handleVerifyWorkflowStep(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const stepParams =
    args.step_params && typeof args.step_params === "object" && !Array.isArray(args.step_params)
      ? (args.step_params as Record<string, unknown>)
      : {};
  const snapshotId = stepParams.snapshot_id;
  if (typeof snapshotId !== "string" || !snapshotId.trim()) {
    throw new OperationError("invalid_input", "Analysis step requires a snapshot_id.", {
      statusCode: 422,
    });
  }
  const snapshot = await ctx.host.coreRead.getSnapshot(String(args.project_id), snapshotId);
  if (!snapshot) {
    throw new OperationError("invalid_input", `Unknown snapshot '${snapshotId}'.`, {
      statusCode: 422,
    });
  }
  const snapshotItems = Array.isArray(snapshot.items)
    ? (snapshot.items as Array<Record<string, unknown>>)
    : [];
  const sourceRecords = Array.isArray(args.source_records) ? args.source_records : [];
  for (const rec of sourceRecords) {
    if (rec && typeof rec === "object" && !Array.isArray(rec)) {
      const digest = (rec as Record<string, unknown>).digest;
      if (digest) {
        if (!snapshotItems.some((item) => item.revision_digest === digest)) {
          throw new OperationError(
            "invalid_input",
            "Snapshot does not include the selected upstream revision.",
            { statusCode: 422 },
          );
        }
      }
    }
  }
  return {
    snapshot_id: snapshot.snapshot_id,
    snapshot_digest: snapshot.snapshot_digest,
    receipt: {
      snapshot_id: snapshot.snapshot_id,
      snapshot_digest: snapshot.snapshot_digest,
    },
  };
}

interface BlindItem {
  item_code: string;
  true_label: string;
  source_lot_id?: string | null;
  prompt?: string;
}

interface BlindGradeEntry {
  grade: string;
  note?: string;
}

interface BlindSubmission {
  rater: string;
  submitted_at: string;
  grades: Record<string, BlindGradeEntry>;
}

interface BlindPanelDoc {
  panel_id: string;
  project_id: string;
  title: string;
  description: string;
  protocol_ref?: string;
  status: "open" | "unblinded";
  options: string[];
  raters: string[];
  items: BlindItem[];
  submissions: Record<string, BlindSubmission>;
  created_by: string;
  created_at: string;
  unblinded_by?: string;
  unblinded_at?: string;
  unblind_note?: string;
}

function computeAgreementSummary(panel: BlindPanelDoc): Record<string, unknown> {
  const raters = Object.keys(panel.submissions).sort((a, b) => {
    if (a === panel.created_by) return -1;
    if (b === panel.created_by) return 1;
    return a.localeCompare(b);
  });
  const totalItems = panel.items.length;
  const r1 = raters[0];
  const r2 = raters[1];
  const matrix: Record<string, Record<string, number>> = {};
  for (const o1 of panel.options) {
    matrix[o1] = {};
    for (const o2 of panel.options) matrix[o1]![o2] = 0;
  }
  let pairedItems = 0;
  let exactAgreements = 0;
  let disagreements = 0;
  const discordantItems: Array<Record<string, unknown>> = [];

  for (const it of panel.items) {
    const gradesByRater: Record<string, BlindGradeEntry> = {};
    for (const r of raters) {
      const g = panel.submissions[r]?.grades[it.item_code];
      if (g) gradesByRater[r] = g;
    }
    const vals = Object.values(gradesByRater).map((g) => g.grade);
    if (vals.length >= 2) {
      pairedItems += 1;
      const allSame = vals.every((v) => v === vals[0]);
      if (allSame) {
        exactAgreements += 1;
      } else {
        disagreements += 1;
        discordantItems.push({
          item_code: it.item_code,
          true_label: it.true_label,
          source_lot_id: it.source_lot_id ?? null,
          prompt: it.prompt ?? "",
          grades: gradesByRater,
        });
      }
      if (r1 && r2) {
        const g1 = gradesByRater[r1]?.grade;
        const g2 = gradesByRater[r2]?.grade;
        if (g1 && g2 && matrix[g1] && g2 in matrix[g1]!) {
          matrix[g1]![g2] = (matrix[g1]![g2] ?? 0) + 1;
        }
      }
    }
  }
  const agreementPct = pairedItems > 0 ? Math.round((exactAgreements / pairedItems) * 1000) / 10 : null;
  return {
    total_items: totalItems,
    raters,
    primary_pair: r1 && r2 ? [r1, r2] : raters,
    paired_items: pairedItems,
    exact_agreements: exactAgreements,
    disagreements,
    agreement_pct: agreementPct,
    matrix,
    discordant_items: discordantItems,
  };
}

function projectBlindPanel(panel: BlindPanelDoc, actorId: string): Record<string, unknown> {
  const isCreator = panel.created_by === actorId;
  const isUnblinded = panel.status === "unblinded";
  const raterProgress = Object.values(panel.submissions)
    .map((s) => ({
      rater: s.rater,
      count: Object.keys(s.grades).length,
      submitted_at: s.submitted_at,
    }))
    .sort((a, b) => a.rater.localeCompare(b.rater));
  const myGrades = panel.submissions[actorId]?.grades ?? {};

  const items = panel.items.map((it) => ({
    item_code: it.item_code,
    prompt: it.prompt ?? "",
    // Fail-closed redaction: non-creators NEVER receive true labels while panel is open
    true_label: isUnblinded || isCreator ? it.true_label : null,
    source_lot_id: isUnblinded || isCreator ? (it.source_lot_id ?? null) : null,
  }));

  return {
    panel_id: panel.panel_id,
    project_id: panel.project_id,
    title: panel.title,
    description: panel.description,
    protocol_ref: panel.protocol_ref ?? null,
    status: panel.status,
    options: panel.options,
    raters: panel.raters,
    is_creator: isCreator,
    created_by: panel.created_by,
    created_at: panel.created_at,
    unblinded_by: panel.unblinded_by ?? null,
    unblinded_at: panel.unblinded_at ?? null,
    unblind_note: panel.unblind_note ?? null,
    items,
    my_grades: myGrades,
    rater_progress: raterProgress,
    // Fail-closed: NEVER expose peer grades or matrix before unblinding
    submissions: isUnblinded ? panel.submissions : null,
    summary: isUnblinded ? computeAgreementSummary(panel) : null,
  };
}

async function handleCreateBlindPanel(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  const title = String(args.title).trim();
  const options = [...new Set((args.options as string[]).map((o) => String(o).trim()).filter(Boolean))];
  if (options.length < 2) {
    throw new OperationError("invalid_input", "Provide at least 2 distinct grading options.", { statusCode: 422 });
  }
  const rawItems = args.items as Array<Record<string, unknown>>;
  const seen = new Set<string>();
  const items: BlindItem[] = [];
  for (const r of rawItems) {
    const code = String(r.item_code ?? "").trim();
    const label = String(r.true_label ?? "").trim();
    if (!code || !label) {
      throw new OperationError("invalid_input", "Each item requires item_code and true_label.", { statusCode: 422 });
    }
    if (seen.has(code)) {
      throw new OperationError("invalid_input", `Duplicate item_code '${code}'.`, { statusCode: 422 });
    }
    seen.add(code);
    items.push({
      item_code: code,
      true_label: label,
      ...(typeof r.source_lot_id === "string" && r.source_lot_id.trim() ? { source_lot_id: r.source_lot_id.trim() } : {}),
      ...(typeof r.prompt === "string" && r.prompt.trim() ? { prompt: r.prompt.trim() } : {}),
    });
  }
  const raters = Array.isArray(args.raters)
    ? [...new Set((args.raters as string[]).map((s) => String(s).trim()).filter(Boolean))]
    : [];
  if (!raters.includes(ctx.actorId)) raters.unshift(ctx.actorId);
  const panelId = newUlidId("blp");
  const nowIso = typeof args.created_date === "string" && args.created_date.trim()
    ? (args.created_date.trim().length === 10 ? `${args.created_date.trim()}T15:00:00Z` : args.created_date.trim())
    : utcNowIso();
  const doc: BlindPanelDoc = {
    panel_id: panelId,
    project_id: projectId,
    title,
    description: typeof args.description === "string" ? args.description.trim() : "",
    ...(typeof args.protocol_ref === "string" && args.protocol_ref.trim() ? { protocol_ref: args.protocol_ref.trim() } : {}),
    status: "open",
    options,
    raters,
    items,
    submissions: {},
    created_by: ctx.actorId,
    created_at: nowIso,
  };
  if (!ctx.dryRun) {
    await ctx.host.storage.putDocument("blind_panels", panelId, doc as unknown as Record<string, unknown>, {
      orgId: ctx.orgId,
      projectId,
    });
  }
  return projectBlindPanel(doc, ctx.actorId);
}

async function handleSubmitBlindGrades(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  const panelId = String(args.panel_id).trim();
  const raw = await ctx.host.storage.getDocument("blind_panels", panelId);
  if (!raw || raw.project_id !== projectId) {
    throw new OperationError("not_found", `Blind panel '${panelId}' not found.`, { statusCode: 404 });
  }
  const panel = raw as unknown as BlindPanelDoc;
  if (panel.status !== "open") {
    throw new OperationError("invalid_input", "Cannot submit grades after a panel has been unblinded.", { statusCode: 422 });
  }
  const validCodes = new Set(panel.items.map((i) => i.item_code));
  const validOptions = new Set(panel.options);
  const prev = panel.submissions[ctx.actorId]?.grades ?? {};
  const nextGrades: Record<string, BlindGradeEntry> = { ...prev };
  for (const g of args.grades as Array<Record<string, unknown>>) {
    const code = String(g.item_code ?? "").trim();
    const grade = String(g.grade ?? "").trim();
    if (!validCodes.has(code)) {
      throw new OperationError("invalid_input", `Unknown item_code '${code}'.`, { statusCode: 422 });
    }
    if (!validOptions.has(grade)) {
      throw new OperationError("invalid_input", `Invalid grade '${grade}'. Allowed: ${panel.options.join(", ")}.`, { statusCode: 422 });
    }
    const note = typeof g.note === "string" ? g.note.trim() : "";
    nextGrades[code] = { grade, ...(note ? { note } : {}) };
  }
  const submittedAt = typeof args.submitted_date === "string" && args.submitted_date.trim()
    ? (args.submitted_date.trim().length === 10 ? `${args.submitted_date.trim()}T16:00:00Z` : args.submitted_date.trim())
    : utcNowIso();
  panel.submissions[ctx.actorId] = {
    rater: ctx.actorId,
    submitted_at: submittedAt,
    grades: nextGrades,
  };
  if (!ctx.dryRun) {
    await ctx.host.storage.putDocument("blind_panels", panelId, panel as unknown as Record<string, unknown>, {
      orgId: ctx.orgId,
      projectId,
    });
  }
  return {
    panel_id: panelId,
    rater: ctx.actorId,
    graded_count: Object.keys(nextGrades).length,
    total_items: panel.items.length,
    panel: projectBlindPanel(panel, ctx.actorId),
  };
}

async function handleUnblindPanel(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  const panelId = String(args.panel_id).trim();
  const raw = await ctx.host.storage.getDocument("blind_panels", panelId);
  if (!raw || raw.project_id !== projectId) {
    throw new OperationError("not_found", `Blind panel '${panelId}' not found.`, { statusCode: 404 });
  }
  const panel = raw as unknown as BlindPanelDoc;
  if (panel.created_by !== ctx.actorId) {
    throw new OperationError("insufficient_scope", "Only the panel creator may unblind and reveal labels.", { statusCode: 403 });
  }
  if (panel.status === "open") {
    panel.status = "unblinded";
    panel.unblinded_by = ctx.actorId;
    panel.unblinded_at = typeof args.unblinded_date === "string" && args.unblinded_date.trim()
      ? (args.unblinded_date.trim().length === 10 ? `${args.unblinded_date.trim()}T17:00:00Z` : args.unblinded_date.trim())
      : utcNowIso();
    if (typeof args.note === "string" && args.note.trim()) {
      panel.unblind_note = args.note.trim();
    }
    if (!ctx.dryRun) {
      await ctx.host.storage.putDocument("blind_panels", panelId, panel as unknown as Record<string, unknown>, {
        orgId: ctx.orgId,
        projectId,
      });
    }
  }
  return projectBlindPanel(panel, ctx.actorId);
}

async function handleListBlindPanels(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const rawDocs = await ctx.host.storage.listDocuments("blind_panels", {
    projectId: String(args.project_id),
    limit: 50,
  });
  const items = rawDocs
    .map((d) => projectBlindPanel(d as unknown as BlindPanelDoc, ctx.actorId))
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
  return { items };
}

interface TraitCandidate {
  code: string;
  name: string;
  category: string;
  distribution: "discrete_bimodal" | "continuous_overlap" | "unstable_mixed";
  state_a: string;
  state_b: string;
  overlap_pct: number;
  rater_agreement_pct: number | null;
  observation_lag: string;
  lag_seasons: number;
  parent_pair: string;
  verdict: "core" | "side_branch" | "rejected" | "pending";
  rationale: string;
}

interface TraitPanelDoc {
  panel_id: string;
  project_id: string;
  title: string;
  description: string;
  reviewed_date: string;
  traits: TraitCandidate[];
  updated_by: string;
  updated_at: string;
}

function summarizeTraitPanel(doc: TraitPanelDoc): Record<string, unknown> {
  const traits = Array.isArray(doc.traits) ? doc.traits : [];
  return {
    ...doc,
    total: traits.length,
    core_count: traits.filter((t) => t.verdict === "core").length,
    side_branch_count: traits.filter((t) => t.verdict === "side_branch").length,
    rejected_count: traits.filter((t) => t.verdict === "rejected").length,
    pending_count: traits.filter((t) => t.verdict === "pending").length,
  };
}

async function handleSaveTraitPanel(ctx: OperationContext, args: Record<string, unknown>) {
  const projectId = String(args.project_id);
  const existingId = typeof args.panel_id === "string" && args.panel_id.trim() ? args.panel_id.trim() : "";
  const panelId = existingId || newUlidId("trp");
  const rawTraits = args.traits as Array<Record<string, unknown>>;
  const seen = new Set<string>();
  const traits: TraitCandidate[] = [];
  for (const r of rawTraits) {
    const code = String(r.code ?? "").trim();
    const name = String(r.name ?? "").trim();
    if (!code || !name) {
      throw new OperationError("invalid_input", "Each trait requires code and name.", { statusCode: 422 });
    }
    if (seen.has(code)) {
      throw new OperationError("invalid_input", `Duplicate trait code '${code}'.`, { statusCode: 422 });
    }
    seen.add(code);
    traits.push({
      code,
      name,
      category: String(r.category ?? "").trim(),
      distribution: String(r.distribution) as TraitCandidate["distribution"],
      state_a: String(r.state_a ?? "").trim(),
      state_b: String(r.state_b ?? "").trim(),
      overlap_pct: r.overlap_pct != null ? Number(r.overlap_pct) : 0,
      rater_agreement_pct: r.rater_agreement_pct != null ? Number(r.rater_agreement_pct) : null,
      observation_lag: String(r.observation_lag ?? "").trim(),
      lag_seasons: r.lag_seasons != null ? Math.max(0, Math.floor(Number(r.lag_seasons))) : 0,
      parent_pair: String(r.parent_pair ?? "").trim(),
      verdict: String(r.verdict) as TraitCandidate["verdict"],
      rationale: String(r.rationale ?? "").trim(),
    });
  }
  const now = utcNowIso();
  const doc: TraitPanelDoc = {
    panel_id: panelId,
    project_id: projectId,
    title: String(args.title).trim(),
    description: String(args.description ?? "").trim(),
    reviewed_date:
      typeof args.reviewed_date === "string" && args.reviewed_date.trim()
        ? args.reviewed_date.trim()
        : now.slice(0, 10),
    traits,
    updated_by: ctx.actorId,
    updated_at: now,
  };
  if (!ctx.dryRun) {
    await ctx.host.storage.putDocument("trait_panels", panelId, doc as unknown as Record<string, unknown>, {
      orgId: ctx.orgId,
      projectId,
    });
  }
  return summarizeTraitPanel(doc);
}

async function handleUpdateTraitVerdict(ctx: OperationContext, args: Record<string, unknown>) {
  const projectId = String(args.project_id);
  const panelId = String(args.panel_id).trim();
  const code = String(args.code).trim();
  const raw = await ctx.host.storage.getDocument("trait_panels", panelId);
  if (!raw || raw.project_id !== projectId) {
    throw new OperationError("not_found", `Trait panel '${panelId}' not found.`, { statusCode: 404 });
  }
  const doc = raw as unknown as TraitPanelDoc;
  const target = doc.traits.find((t) => t.code === code);
  if (!target) {
    throw new OperationError("not_found", `Trait '${code}' not found in panel.`, { statusCode: 404 });
  }
  target.verdict = String(args.verdict) as TraitCandidate["verdict"];
  if (typeof args.rationale === "string") target.rationale = args.rationale.trim();
  doc.updated_by = ctx.actorId;
  doc.updated_at = utcNowIso();
  if (!ctx.dryRun) {
    await ctx.host.storage.putDocument("trait_panels", panelId, doc as unknown as Record<string, unknown>, {
      orgId: ctx.orgId,
      projectId,
    });
  }
  return { panel_id: panelId, code, verdict: target.verdict, panel: summarizeTraitPanel(doc) };
}

async function handleListTraitPanels(ctx: OperationContext, args: Record<string, unknown>) {
  const rawDocs = await ctx.host.storage.listDocuments("trait_panels", {
    projectId: String(args.project_id),
    limit: 50,
  });
  const items = rawDocs
    .map((d) => summarizeTraitPanel(d as unknown as TraitPanelDoc))
    .sort((a, b) => String(b.reviewed_date ?? "").localeCompare(String(a.reviewed_date ?? "")));
  return { items };
}

export function createPlugin(): PluginDefinition {
  return definePlugin({
    occurrence: {documents:["document_json.report_date"]},
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    handlers: {
      ...evidence.handlers,
      "analysis.save_report": handleSaveReport,
      "analysis.list_reports": handleListReports,
      "analysis.get_report": handleGetReport,
      "analysis.verify_workflow_step": handleVerifyWorkflowStep,
      "analysis.create_blind_panel": handleCreateBlindPanel,
      "analysis.submit_blind_grades": handleSubmitBlindGrades,
      "analysis.unblind_panel": handleUnblindPanel,
      "analysis.list_blind_panels": handleListBlindPanels,
      "analysis.save_trait_panel": handleSaveTraitPanel,
      "analysis.update_trait_verdict": handleUpdateTraitVerdict,
      "analysis.list_trait_panels": handleListTraitPanels,
    },
    previewHandlers: {
      "analysis.save_report": previewSaveReport,
    },
    sqlMigrations: SQL_MIGRATIONS,
  });
}

export const createAnalysisPlugin = createPlugin;
export default createPlugin;
