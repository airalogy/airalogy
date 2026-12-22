/**
 * Official L2 `airalogy.pedigree` Domain Plugin (unified TypeScript, ADR-008).
 *
 * Universal biparental lineage and reciprocal cross-design engine for plant
 * hybridization, animal breeding, yeast mating, and cell-line cloning:
 * - Isolated relational schema `plugin_pedigree` (`cross_plans`, `cross_events`)
 * - Biparental provenance (`maternal ♀ × paternal ♂`) + self/backcross/clone/isolation
 * - Reciprocal symmetry tracking (`A♀×B♂` vs `B♀×A♂`) with live gap counts
 * - Deterministic traceable tag generation (`TAG-01-F-001`, `TAG-01-R-001`)
 * - Optional fail-closed parent purity gate via `inventory.verify_purity_gate`
 * - QC review workflow (`pending` / `approved` / `rejected`) with flag provenance
 */

import {
  definePlugin,
  newUlidId,
  OperationError,
  utcNowIso,
  type OperationContext,
  type PluginDefinition,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";

const DERIVATION_KINDS = ["cross", "reciprocal", "self", "backcross", "clone", "isolation"] as const;
const DIRECTIONS = ["forward", "reciprocal", "self"] as const;
const PLAN_STATUSES = ["planned", "active", "completed"] as const;
const QC_STATUSES = ["pending", "approved", "rejected"] as const;

const MUTATION_POLICY = {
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
};

const PLAN_INPUT_PROPS: Record<string, unknown> = {
  code: { type: "string", maxLength: 32 },
  title: { type: "string", minLength: 1, maxLength: 180 },
  factor_label: { type: "string", maxLength: 180 },
  parent_a_label: { type: "string", minLength: 1, maxLength: 160 },
  parent_a_lot_ref: { type: ["string", "null"], maxLength: 128 },
  parent_b_label: { type: "string", minLength: 1, maxLength: 160 },
  parent_b_lot_ref: { type: ["string", "null"], maxLength: 128 },
  parent_plants_count: { type: "integer", minimum: 0, maximum: 100000 },
  target_forward: { type: "integer", minimum: 0, maximum: 100000 },
  target_reciprocal: { type: "integer", minimum: 0, maximum: 100000 },
  generation: { type: "string", maxLength: 32 },
  observation_window: { type: "string", maxLength: 80 },
  season: { type: "string", maxLength: 64 },
  status: { enum: [...PLAN_STATUSES] },
  notes: { type: "string", maxLength: 1500 },
};

const CROSS_INPUT_PROPS: Record<string, unknown> = {
  plan_id: { type: "string", minLength: 1, maxLength: 64 },
  tag_code: { type: "string", maxLength: 48 },
  derivation_kind: { enum: [...DERIVATION_KINDS] },
  direction: { enum: [...DIRECTIONS] },
  maternal_label: { type: "string", maxLength: 160 },
  maternal_lot_ref: { type: ["string", "null"], maxLength: 128 },
  paternal_label: { type: "string", maxLength: 160 },
  paternal_lot_ref: { type: ["string", "null"], maxLength: 128 },
  generation: { type: "string", maxLength: 32 },
  performed_by: { type: "string", maxLength: 160 },
  performed_at: { type: ["string", "null"], maxLength: 64 },
  qc_status: { enum: [...QC_STATUSES] },
  qc_flags: { type: "array", maxItems: 20, items: { type: "string", maxLength: 80 } },
  require_review: { type: "boolean" },
  record_ref: { type: ["string", "null"], maxLength: 128 },
  progeny_lot_ref: { type: ["string", "null"], maxLength: 128 },
  notes: { type: "string", maxLength: 1000 },
};

export const PLUGIN_MANIFEST: Record<string, unknown> = {
  manifest_version: 1,
  id: "airalogy.pedigree",
  version: "1.0.0",
  name: "Pedigree & Cross Design",
  description:
    "Universal biparental lineage, reciprocal cross-design matrix, traceable tag generation, and QC audit for breeding, crossing, and cloning workflows.",
  kind: "domain",
  layer: "domain",
  trust_tier: "official_isolated",
  engine: { host: ">=2.0.0,<3.0.0", spec: "1.0" },
  dependencies: {
    plugins: [
      { id: "airalogy.core", version_range: "^1.0.0" },
      { id: "airalogy.inventory", version_range: "^1.0.0", optional: true },
    ],
    ts_runtime: { execution_mode: "in_process_pure" },
  },
  permissions: {
    host_adapter: ["events:publish", "org:read", "plugins:invoke", "storage:plugin:read", "storage:plugin:write"],
    contributed_domains: [
      {
        domain_id: "plugin:airalogy.pedigree",
        title: "Pedigree & Cross Design",
        description: "Manage biparental cross plans, reciprocal symmetry quotas, tagged cross events, and QC reviews.",
      },
    ],
  },
  storage: {
    postgres_schema: "plugin_pedigree",
    migrations_dir: "migrations",
    isolation: "schema_strict",
  },
  contributes: {
    extensions: [
      {
        point: "airalogy.core/entity-providers",
        id: "pedigree_cross",
        data: {
          entity_type: "pedigree.cross",
          title: "Pedigree Crosses",
          list_operation: "pedigree.list",
          items_path: "crosses",
          id_field: "cross_id",
          label_field: "tag_code",
          meta_field: "qc_status",
          org_scoped: false,
        },
      },
      {
        point: "airalogy.core/project-pulse",
        id: "pedigree_pulse",
        data: {
          pulse_id: "pedigree",
          title: "Pedigree",
          unit_label: "crosses",
          list_operation: "pedigree.list",
          items_path: "crosses",
          title_field: "tag_code",
          meta_field: "qc_status",
          menu_id: "project_pedigree",
          org_scoped: false,
          order: 18,
        },
      },
    ],
    routes: {
      web_routes: [
        {
          path: "/projects/:projectId/pedigree",
          entry_esm: "@airalogy/plugin-pedigree",
          contract: "dom-mount-v1",
          required_domain: "plugin:airalogy.pedigree",
        },
      ],
    },
    menus: [
      {
        id: "project_pedigree",
        slot: "project.sidebar",
        group: "research",
        label: "Pedigree",
        icon: "git-branch",
        route_path: "/projects/:projectId/pedigree",
        order: 270,
      },
    ],
    commands: ["manifests/commands.json"],
  },
};

export const COMMAND_MANIFEST: Record<string, unknown> = {
  manifest_version: 1,
  plugin_id: "airalogy.pedigree",
  operations: [
    {
      id: "pedigree.list",
      kind: "query",
      title: "List Cross Plans & Biparental Cross Events",
      description: "Return all cross plans (with live forward/reciprocal symmetry counts), tagged cross events, and project summary.",
      target_level: "project",
      resource_domain: "plugin:airalogy.pedigree",
      minimum_access: "read",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["project_id"],
        properties: {
          project_id: { type: "string", minLength: 1, maxLength: 128 },
          plan_id: { type: "string", maxLength: 64 },
        },
      },
      output_schema: { type: "object", required: ["plans", "crosses", "summary"] },
      audit: { event_type: "pedigree.listed", record_payload_digest: false },
      error_codes: ["insufficient_scope"],
    },
    {
      id: "pedigree.create_plan",
      kind: "command",
      title: "Create Biparental / Reciprocal Cross Plan",
      description: "Define a paired cross design with forward and reciprocal quotas, optional parent lot purity gate, and observation window.",
      target_level: "project",
      resource_domain: "plugin:airalogy.pedigree",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "title", "parent_a_label", "parent_b_label"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1, maxLength: 128 },
          ...PLAN_INPUT_PROPS,
          require_verified_pure: { type: "boolean" },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["plan_id", "code"] },
      mutation_policy: MUTATION_POLICY,
      audit: { event_type: "pedigree.plan_created", record_payload_digest: true },
      error_codes: ["insufficient_scope", "invalid_input"],
    },
    {
      id: "pedigree.batch_create_plans",
      kind: "command",
      title: "Batch Create Cross Plans",
      description: "Atomically create up to 50 biparental cross plans with optional parent purity verification.",
      target_level: "project",
      resource_domain: "plugin:airalogy.pedigree",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "plans"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1, maxLength: 128 },
          require_verified_pure: { type: "boolean" },
          plans: {
            type: "array",
            minItems: 1,
            maxItems: 50,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["title", "parent_a_label", "parent_b_label"],
              properties: PLAN_INPUT_PROPS,
            },
          },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["created_count", "plans"] },
      mutation_policy: MUTATION_POLICY,
      audit: { event_type: "pedigree.plans_batch_created", record_payload_digest: true },
      error_codes: ["insufficient_scope", "invalid_input"],
    },
    {
      id: "pedigree.update_plan",
      kind: "command",
      title: "Update Cross Plan",
      description: "Update cross plan status, quotas, or notes.",
      target_level: "project",
      resource_domain: "plugin:airalogy.pedigree",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "plan_id"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1, maxLength: 128 },
          plan_id: { type: "string", minLength: 1, maxLength: 64 },
          status: { enum: [...PLAN_STATUSES] },
          target_forward: { type: "integer", minimum: 0, maximum: 100000 },
          target_reciprocal: { type: "integer", minimum: 0, maximum: 100000 },
          notes: { type: "string", maxLength: 1500 },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["plan_id", "status"] },
      mutation_policy: MUTATION_POLICY,
      audit: { event_type: "pedigree.plan_updated", record_payload_digest: true },
      error_codes: ["insufficient_scope", "not_found", "invalid_input"],
    },
    {
      id: "pedigree.record_cross",
      kind: "command",
      title: "Record Biparental Cross / Mating Event",
      description: "Log an individual tagged cross (maternal × paternal), auto-generating a unique traceable tag code if omitted.",
      target_level: "project",
      resource_domain: "plugin:airalogy.pedigree",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "plan_id"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1, maxLength: 128 },
          ...CROSS_INPUT_PROPS,
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["cross_id", "tag_code", "qc_status"] },
      mutation_policy: MUTATION_POLICY,
      audit: { event_type: "pedigree.cross_recorded", record_payload_digest: true },
      error_codes: ["insufficient_scope", "not_found", "invalid_input"],
    },
    {
      id: "pedigree.batch_record_crosses",
      kind: "command",
      title: "Batch Record Cross Events",
      description: "Atomically log up to 200 tagged cross events.",
      target_level: "project",
      resource_domain: "plugin:airalogy.pedigree",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "crosses"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1, maxLength: 128 },
          crosses: {
            type: "array",
            minItems: 1,
            maxItems: 200,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["plan_id"],
              properties: CROSS_INPUT_PROPS,
            },
          },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["recorded_count", "crosses"] },
      mutation_policy: MUTATION_POLICY,
      audit: { event_type: "pedigree.crosses_batch_recorded", record_payload_digest: true },
      error_codes: ["insufficient_scope", "not_found", "invalid_input"],
    },
    {
      id: "pedigree.review_cross",
      kind: "command",
      title: "Review / Audit Cross Event QC",
      description: "Approve or reject a pending tagged cross event with optional progeny lot link and audit note.",
      target_level: "project",
      resource_domain: "plugin:airalogy.pedigree",
      minimum_access: "write_review",
      input_schema: {
        type: "object",
        additionalProperties: false,
        required: ["request_key", "project_id", "cross_id", "qc_status"],
        properties: {
          request_key: { type: "string", minLength: 4, maxLength: 128 },
          project_id: { type: "string", minLength: 1, maxLength: 128 },
          cross_id: { type: "string", minLength: 1, maxLength: 64 },
          qc_status: { enum: ["approved", "rejected"] },
          review_note: { type: "string", maxLength: 1000 },
          reviewed_at: { type: ["string", "null"], maxLength: 64 },
          progeny_lot_ref: { type: ["string", "null"], maxLength: 128 },
          dry_run: { type: "boolean" },
        },
      },
      output_schema: { type: "object", required: ["cross_id", "qc_status"] },
      mutation_policy: MUTATION_POLICY,
      audit: { event_type: "pedigree.cross_reviewed", record_payload_digest: true },
      error_codes: ["insufficient_scope", "not_found", "invalid_input"],
    },
  ],
};

export const SQL_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_pedigree_relational",
    statements: [
      `CREATE SCHEMA IF NOT EXISTS "plugin_pedigree"`,
      `CREATE TABLE IF NOT EXISTS "plugin_pedigree"."cross_plans" (
        plan_id VARCHAR(64) PRIMARY KEY,
        org_id VARCHAR(128) NOT NULL,
        project_id VARCHAR(128) NOT NULL,
        code VARCHAR(32) NOT NULL,
        title VARCHAR(180) NOT NULL,
        factor_label VARCHAR(180) NOT NULL DEFAULT '',
        parent_a_label VARCHAR(160) NOT NULL,
        parent_a_lot_ref VARCHAR(128),
        parent_b_label VARCHAR(160) NOT NULL,
        parent_b_lot_ref VARCHAR(128),
        parent_plants_count INTEGER NOT NULL DEFAULT 0,
        target_forward INTEGER NOT NULL DEFAULT 0,
        target_reciprocal INTEGER NOT NULL DEFAULT 0,
        generation VARCHAR(32) NOT NULL DEFAULT 'F1',
        observation_window VARCHAR(80) NOT NULL DEFAULT '',
        season VARCHAR(64) NOT NULL DEFAULT '',
        status VARCHAR(24) NOT NULL DEFAULT 'active',
        notes TEXT NOT NULL DEFAULT '',
        created_by VARCHAR(160) NOT NULL,
        created_at VARCHAR(64) NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_pedigree_plans_proj"
        ON "plugin_pedigree"."cross_plans" (org_id, project_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS "plugin_pedigree"."cross_events" (
        cross_id VARCHAR(64) PRIMARY KEY,
        plan_id VARCHAR(64) NOT NULL,
        org_id VARCHAR(128) NOT NULL,
        project_id VARCHAR(128) NOT NULL,
        tag_code VARCHAR(48) NOT NULL,
        derivation_kind VARCHAR(24) NOT NULL DEFAULT 'cross',
        direction VARCHAR(24) NOT NULL DEFAULT 'forward',
        maternal_label VARCHAR(160) NOT NULL,
        maternal_lot_ref VARCHAR(128),
        paternal_label VARCHAR(160) NOT NULL,
        paternal_lot_ref VARCHAR(128),
        generation VARCHAR(32) NOT NULL DEFAULT 'F1',
        performed_by VARCHAR(160) NOT NULL,
        performed_at VARCHAR(64) NOT NULL,
        qc_status VARCHAR(24) NOT NULL DEFAULT 'pending',
        qc_flags_json TEXT NOT NULL DEFAULT '[]',
        reviewed_by VARCHAR(160),
        reviewed_at VARCHAR(64),
        review_note TEXT NOT NULL DEFAULT '',
        record_ref VARCHAR(128),
        progeny_lot_ref VARCHAR(128),
        notes TEXT NOT NULL DEFAULT '',
        created_at VARCHAR(64) NOT NULL,
        CONSTRAINT uq_plugin_pedigree_tag UNIQUE (project_id, tag_code)
      )`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_pedigree_crosses_plan"
        ON "plugin_pedigree"."cross_events" (org_id, project_id, plan_id)`,
    ],
  },
];

function optStr(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t : null;
}

function parseFlags(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((x) => String(x)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

async function ensureProject(ctx: OperationContext, projectId: string): Promise<void> {
  const proj = await ctx.host.coreRead.getProject(projectId);
  if (!proj || proj.org_id !== ctx.orgId) {
    throw new OperationError("insufficient_scope", "Project not found in active organization.", {
      statusCode: 403,
    });
  }
}

async function verifyParentPurityIfRequested(
  ctx: OperationContext,
  projectId: string,
  requirePure: boolean,
  refs: Array<string | null>,
): Promise<void> {
  if (!requirePure) return;
  for (const ref of refs) {
    if (!ref) {
      throw new OperationError("invalid_input", "Parent lot reference is required when require_verified_pure is enabled.", {
        statusCode: 422,
      });
    }
    try {
      await ctx.host.plugins.query("inventory.verify_purity_gate", {
        project_id: projectId,
        step_params: { item_id: ref },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new OperationError("invalid_input", msg || `Parent lot '${ref}' failed purity gate.`, {
        statusCode: 422,
      });
    }
  }
}

interface PlanRow {
  plan_id: string;
  org_id: string;
  project_id: string;
  code: string;
  title: string;
  factor_label: string;
  parent_a_label: string;
  parent_a_lot_ref: string | null;
  parent_b_label: string;
  parent_b_lot_ref: string | null;
  parent_plants_count: number;
  target_forward: number;
  target_reciprocal: number;
  generation: string;
  observation_window: string;
  season: string;
  status: string;
  notes: string;
  created_by: string;
  created_at: string;
}

function mapPlan(r: Record<string, unknown>): PlanRow {
  return {
    plan_id: String(r.plan_id),
    org_id: String(r.org_id),
    project_id: String(r.project_id),
    code: String(r.code),
    title: String(r.title),
    factor_label: String(r.factor_label ?? ""),
    parent_a_label: String(r.parent_a_label),
    parent_a_lot_ref: r.parent_a_lot_ref ? String(r.parent_a_lot_ref) : null,
    parent_b_label: String(r.parent_b_label),
    parent_b_lot_ref: r.parent_b_lot_ref ? String(r.parent_b_lot_ref) : null,
    parent_plants_count: Number(r.parent_plants_count ?? 0),
    target_forward: Number(r.target_forward ?? 0),
    target_reciprocal: Number(r.target_reciprocal ?? 0),
    generation: String(r.generation ?? "F1"),
    observation_window: String(r.observation_window ?? ""),
    season: String(r.season ?? ""),
    status: String(r.status ?? "active"),
    notes: String(r.notes ?? ""),
    created_by: String(r.created_by ?? ""),
    created_at: String(r.created_at ?? ""),
  };
}

function mapCross(r: Record<string, unknown>) {
  return {
    cross_id: String(r.cross_id),
    plan_id: String(r.plan_id),
    tag_code: String(r.tag_code),
    derivation_kind: String(r.derivation_kind ?? "cross"),
    direction: String(r.direction ?? "forward"),
    maternal_label: String(r.maternal_label),
    maternal_lot_ref: r.maternal_lot_ref ? String(r.maternal_lot_ref) : null,
    paternal_label: String(r.paternal_label),
    paternal_lot_ref: r.paternal_lot_ref ? String(r.paternal_lot_ref) : null,
    generation: String(r.generation ?? "F1"),
    performed_by: String(r.performed_by),
    performed_at: String(r.performed_at),
    qc_status: String(r.qc_status ?? "pending"),
    qc_flags: parseFlags(r.qc_flags_json),
    reviewed_by: r.reviewed_by ? String(r.reviewed_by) : null,
    reviewed_at: r.reviewed_at ? String(r.reviewed_at) : null,
    review_note: String(r.review_note ?? ""),
    record_ref: r.record_ref ? String(r.record_ref) : null,
    progeny_lot_ref: r.progeny_lot_ref ? String(r.progeny_lot_ref) : null,
    notes: String(r.notes ?? ""),
    created_at: String(r.created_at ?? ""),
  };
}

async function handleList(ctx: OperationContext, args: Record<string, unknown>) {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const planFilter = optStr(args.plan_id);

  const planRows = (
    await ctx.host.storage.queryRows(
      `SELECT * FROM {{table:cross_plans}}
       WHERE org_id = :org_id AND project_id = :pid
       ORDER BY code ASC, created_at ASC`,
      { org_id: ctx.orgId, pid: projectId },
    )
  ).map(mapPlan);

  const crossRows = (
    await ctx.host.storage.queryRows(
      planFilter
        ? `SELECT * FROM {{table:cross_events}}
           WHERE org_id = :org_id AND project_id = :pid AND plan_id = :plan_id
           ORDER BY performed_at DESC, tag_code ASC`
        : `SELECT * FROM {{table:cross_events}}
           WHERE org_id = :org_id AND project_id = :pid
           ORDER BY performed_at DESC, tag_code ASC`,
      planFilter
        ? { org_id: ctx.orgId, pid: projectId, plan_id: planFilter }
        : { org_id: ctx.orgId, pid: projectId },
    )
  ).map(mapCross);

  const byPlan = new Map<string, ReturnType<typeof mapCross>[]>();
  for (const c of crossRows) {
    const arr = byPlan.get(c.plan_id) ?? [];
    arr.push(c);
    byPlan.set(c.plan_id, arr);
  }

  let totalParentPlants = 0;
  let totalTarget = 0;
  let totalTargetFwd = 0;
  let totalTargetRec = 0;
  let balancedPlans = 0;
  let asymmetricPlans = 0;

  const enrichedPlans = planRows.map((p) => {
    const evs = byPlan.get(p.plan_id) ?? [];
    const loggedFwd = evs.filter((e) => e.direction === "forward").length;
    const loggedRec = evs.filter((e) => e.direction === "reciprocal").length;
    const loggedSelf = evs.filter((e) => e.direction === "self").length;
    const appFwd = evs.filter((e) => e.direction === "forward" && e.qc_status === "approved").length;
    const appRec = evs.filter((e) => e.direction === "reciprocal" && e.qc_status === "approved").length;
    const appSelf = evs.filter((e) => e.direction === "self" && e.qc_status === "approved").length;
    const rejTotal = evs.filter((e) => e.qc_status === "rejected").length;
    const pendTotal = evs.filter((e) => e.qc_status === "pending").length;
    const targetTotal = p.target_forward + p.target_reciprocal;
    const delta = appFwd - appRec;
    let symmetryStatus: "unstarted" | "balanced" | "missing_reciprocal" | "missing_forward" | "incomplete" = "unstarted";
    if (p.target_reciprocal === 0) {
      symmetryStatus = appFwd + appSelf === 0 ? "unstarted" : appFwd + appSelf >= targetTotal ? "balanced" : "incomplete";
    } else if (evs.length === 0) {
      symmetryStatus = "unstarted";
    } else if (appFwd > 0 && appRec === 0) {
      symmetryStatus = "missing_reciprocal";
      asymmetricPlans += 1;
    } else if (appRec > 0 && appFwd === 0) {
      symmetryStatus = "missing_forward";
      asymmetricPlans += 1;
    } else if (appFwd === appRec && appFwd > 0) {
      symmetryStatus = "balanced";
      balancedPlans += 1;
    } else if (appFwd > appRec) {
      symmetryStatus = "missing_reciprocal";
      asymmetricPlans += 1;
    } else if (appRec > appFwd) {
      symmetryStatus = "missing_forward";
      asymmetricPlans += 1;
    } else {
      symmetryStatus = "incomplete";
    }

    totalParentPlants += p.parent_plants_count;
    totalTarget += targetTotal;
    totalTargetFwd += p.target_forward;
    totalTargetRec += p.target_reciprocal;

    return {
      ...p,
      target_total: targetTotal,
      logged_forward: loggedFwd,
      logged_reciprocal: loggedRec,
      logged_self: loggedSelf,
      logged_total: evs.length,
      approved_forward: appFwd,
      approved_reciprocal: appRec,
      approved_self: appSelf,
      approved_total: appFwd + appRec + appSelf,
      rejected_total: rejTotal,
      pending_total: pendTotal,
      symmetry_delta: delta,
      symmetry_status: symmetryStatus,
      reciprocal_gap: p.target_reciprocal > 0 ? Math.abs(delta) : 0,
    };
  });

  const totalApproved = crossRows.filter((c) => c.qc_status === "approved").length;
  const totalRejected = crossRows.filter((c) => c.qc_status === "rejected").length;
  const totalPending = crossRows.filter((c) => c.qc_status === "pending").length;
  const totalFlagged = crossRows.filter((c) => c.qc_flags.length > 0).length;

  return {
    plans: enrichedPlans,
    crosses: crossRows,
    summary: {
      plan_count: planRows.length,
      total_parent_plants: totalParentPlants,
      total_target_crosses: totalTarget,
      total_target_forward: totalTargetFwd,
      total_target_reciprocal: totalTargetRec,
      total_logged: crossRows.length,
      total_approved: totalApproved,
      total_rejected: totalRejected,
      total_pending: totalPending,
      total_flagged: totalFlagged,
      balanced_plans: balancedPlans,
      asymmetric_plans: asymmetricPlans,
    },
  };
}

async function insertPlan(
  ctx: OperationContext,
  projectId: string,
  input: Record<string, unknown>,
  seqIndex: number,
  requirePure: boolean,
): Promise<{ plan_id: string; code: string; title: string }> {
  const parentALot = optStr(input.parent_a_lot_ref);
  const parentBLot = optStr(input.parent_b_lot_ref);
  await verifyParentPurityIfRequested(ctx, projectId, requirePure, [parentALot, parentBLot]);

  const planId = newUlidId("crp");
  const code = optStr(input.code) ?? `EXP-${String(seqIndex).padStart(2, "0")}`;
  const title = String(input.title).trim();
  const now = utcNowIso();

  if (!ctx.dryRun) {
    await ctx.host.storage.executeSql(
      `INSERT INTO {{table:cross_plans}}
        (plan_id, org_id, project_id, code, title, factor_label, parent_a_label, parent_a_lot_ref,
         parent_b_label, parent_b_lot_ref, parent_plants_count, target_forward, target_reciprocal,
         generation, observation_window, season, status, notes, created_by, created_at)
       VALUES
        (:plan_id, :org_id, :project_id, :code, :title, :factor_label, :parent_a_label, :parent_a_lot_ref,
         :parent_b_label, :parent_b_lot_ref, :parent_plants_count, :target_forward, :target_reciprocal,
         :generation, :observation_window, :season, :status, :notes, :created_by, :created_at)`,
      {
        plan_id: planId,
        org_id: ctx.orgId,
        project_id: projectId,
        code,
        title,
        factor_label: String(input.factor_label ?? "").trim(),
        parent_a_label: String(input.parent_a_label).trim(),
        parent_a_lot_ref: parentALot,
        parent_b_label: String(input.parent_b_label).trim(),
        parent_b_lot_ref: parentBLot,
        parent_plants_count: Math.max(0, Math.floor(Number(input.parent_plants_count ?? 0))),
        target_forward: Math.max(0, Math.floor(Number(input.target_forward ?? 0))),
        target_reciprocal: Math.max(0, Math.floor(Number(input.target_reciprocal ?? 0))),
        generation: String(input.generation ?? "F1").trim() || "F1",
        observation_window: String(input.observation_window ?? "").trim(),
        season: String(input.season ?? "").trim(),
        status: String(input.status ?? "active"),
        notes: String(input.notes ?? "").trim(),
        created_by: ctx.actorId,
        created_at: now,
      },
    );
  }
  return { plan_id: planId, code, title };
}

async function handleCreatePlan(ctx: OperationContext, args: Record<string, unknown>) {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const cntRows = await ctx.host.storage.queryRows(
    "SELECT COUNT(*) AS c FROM {{table:cross_plans}} WHERE org_id = :org_id AND project_id = :pid",
    { org_id: ctx.orgId, pid: projectId },
  );
  const nextSeq = Number(cntRows[0]?.c ?? 0) + 1;
  return insertPlan(ctx, projectId, args, nextSeq, Boolean(args.require_verified_pure));
}

async function handleBatchCreatePlans(ctx: OperationContext, args: Record<string, unknown>) {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const items = args.plans as Array<Record<string, unknown>>;
  const requirePure = Boolean(args.require_verified_pure);
  const cntRows = await ctx.host.storage.queryRows(
    "SELECT COUNT(*) AS c FROM {{table:cross_plans}} WHERE org_id = :org_id AND project_id = :pid",
    { org_id: ctx.orgId, pid: projectId },
  );
  let nextSeq = Number(cntRows[0]?.c ?? 0) + 1;
  // Fail-closed: validate purity on ALL plans before inserting any
  for (const it of items) {
    await verifyParentPurityIfRequested(ctx, projectId, requirePure, [
      optStr(it.parent_a_lot_ref),
      optStr(it.parent_b_lot_ref),
    ]);
  }
  const created: Array<{ plan_id: string; code: string; title: string }> = [];
  for (const it of items) {
    created.push(await insertPlan(ctx, projectId, it, nextSeq++, false));
  }
  return { created_count: created.length, plans: created };
}

async function handleUpdatePlan(ctx: OperationContext, args: Record<string, unknown>) {
  const projectId = String(args.project_id);
  const planId = String(args.plan_id);
  await ensureProject(ctx, projectId);
  const rows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:cross_plans}} WHERE org_id = :org_id AND project_id = :pid AND plan_id = :plan_id",
    { org_id: ctx.orgId, pid: projectId, plan_id: planId },
  );
  if (!rows[0]) {
    throw new OperationError("not_found", `Cross plan '${planId}' not found.`, { statusCode: 404 });
  }
  const cur = mapPlan(rows[0]);
  const nextStatus = args.status !== undefined ? String(args.status) : cur.status;
  const nextFwd = args.target_forward !== undefined ? Math.max(0, Math.floor(Number(args.target_forward))) : cur.target_forward;
  const nextRec = args.target_reciprocal !== undefined ? Math.max(0, Math.floor(Number(args.target_reciprocal))) : cur.target_reciprocal;
  const nextNotes = args.notes !== undefined ? String(args.notes).trim() : cur.notes;
  if (!ctx.dryRun) {
    await ctx.host.storage.executeSql(
      `UPDATE {{table:cross_plans}}
       SET status = :status, target_forward = :fwd, target_reciprocal = :rec, notes = :notes
       WHERE org_id = :org_id AND project_id = :pid AND plan_id = :plan_id`,
      { status: nextStatus, fwd: nextFwd, rec: nextRec, notes: nextNotes, org_id: ctx.orgId, pid: projectId, plan_id: planId },
    );
  }
  return { plan_id: planId, status: nextStatus, target_forward: nextFwd, target_reciprocal: nextRec };
}

async function handleRecordCrosses(
  ctx: OperationContext,
  projectId: string,
  entries: Array<Record<string, unknown>>,
) {
  const planRows = (
    await ctx.host.storage.queryRows(
      "SELECT * FROM {{table:cross_plans}} WHERE org_id = :org_id AND project_id = :pid",
      { org_id: ctx.orgId, pid: projectId },
    )
  ).map(mapPlan);
  const planById = new Map(planRows.map((p) => [p.plan_id, p]));

  const existingTags = new Set(
    (
      await ctx.host.storage.queryRows(
        "SELECT tag_code FROM {{table:cross_events}} WHERE project_id = :pid",
        { pid: projectId },
      )
    ).map((r) => String(r.tag_code)),
  );
  const seqByKey = new Map<string, number>();
  for (const t of existingTags) {
    const m = /^(.+)-(\d+)$/.exec(t);
    if (m) {
      const k = m[1]!;
      const n = Number(m[2]);
      if (n > (seqByKey.get(k) ?? 0)) seqByKey.set(k, n);
    }
  }

  const now = utcNowIso();
  const results: Array<{ cross_id: string; tag_code: string; qc_status: string; direction: string }> = [];

  for (const e of entries) {
    const planId = String(e.plan_id ?? "").trim();
    const plan = planById.get(planId);
    if (!plan) {
      throw new OperationError("not_found", `Unknown cross plan '${planId}'.`, { statusCode: 404 });
    }
    const direction = String(e.direction ?? (e.derivation_kind === "reciprocal" ? "reciprocal" : e.derivation_kind === "self" ? "self" : "forward"));
    const derivationKind = String(
      e.derivation_kind ?? (direction === "reciprocal" ? "reciprocal" : direction === "self" ? "self" : "cross"),
    );
    const defaultMat = direction === "reciprocal" ? plan.parent_b_label : plan.parent_a_label;
    const defaultMatLot = direction === "reciprocal" ? plan.parent_b_lot_ref : plan.parent_a_lot_ref;
    const defaultPat = direction === "reciprocal" ? plan.parent_a_label : direction === "self" ? plan.parent_a_label : plan.parent_b_label;
    const defaultPatLot = direction === "reciprocal" ? plan.parent_a_lot_ref : direction === "self" ? plan.parent_a_lot_ref : plan.parent_b_lot_ref;

    const dirGlyph = direction === "reciprocal" ? "R" : direction === "self" ? "S" : "F";
    let tagCode = optStr(e.tag_code);
    if (!tagCode) {
      const prefix = `${plan.code}-${dirGlyph}`;
      let nextN = (seqByKey.get(prefix) ?? 0) + 1;
      while (existingTags.has(`${prefix}-${String(nextN).padStart(3, "0")}`)) nextN += 1;
      tagCode = `${prefix}-${String(nextN).padStart(3, "0")}`;
      seqByKey.set(prefix, nextN);
    }
    if (existingTags.has(tagCode)) {
      throw new OperationError("invalid_input", `Duplicate cross tag_code '${tagCode}'.`, { statusCode: 422 });
    }
    existingTags.add(tagCode);

    const flags = Array.isArray(e.qc_flags)
      ? [...new Set((e.qc_flags as unknown[]).map((x) => String(x ?? "").trim()).filter(Boolean))]
      : [];
    const qcStatus =
      typeof e.qc_status === "string"
        ? e.qc_status
        : e.require_review || flags.length > 0
          ? "pending"
          : "approved";
    const crossId = newUlidId("crx");
    const performedAt = optStr(e.performed_at) ?? now;
    const performedBy = optStr(e.performed_by) ?? ctx.actorId;
    const generation = optStr(e.generation) ?? plan.generation;

    if (!ctx.dryRun) {
      await ctx.host.storage.executeSql(
        `INSERT INTO {{table:cross_events}}
          (cross_id, plan_id, org_id, project_id, tag_code, derivation_kind, direction,
           maternal_label, maternal_lot_ref, paternal_label, paternal_lot_ref, generation,
           performed_by, performed_at, qc_status, qc_flags_json, reviewed_by, reviewed_at,
           review_note, record_ref, progeny_lot_ref, notes, created_at)
         VALUES
          (:cross_id, :plan_id, :org_id, :project_id, :tag_code, :derivation_kind, :direction,
           :maternal_label, :maternal_lot_ref, :paternal_label, :paternal_lot_ref, :generation,
           :performed_by, :performed_at, :qc_status, :qc_flags_json, NULL, NULL,
           '', :record_ref, :progeny_lot_ref, :notes, :created_at)`,
        {
          cross_id: crossId,
          plan_id: planId,
          org_id: ctx.orgId,
          project_id: projectId,
          tag_code: tagCode,
          derivation_kind: derivationKind,
          direction,
          maternal_label: optStr(e.maternal_label) ?? defaultMat,
          maternal_lot_ref: e.maternal_lot_ref !== undefined ? optStr(e.maternal_lot_ref) : defaultMatLot,
          paternal_label: optStr(e.paternal_label) ?? defaultPat,
          paternal_lot_ref: e.paternal_lot_ref !== undefined ? optStr(e.paternal_lot_ref) : defaultPatLot,
          generation,
          performed_by: performedBy,
          performed_at: performedAt,
          qc_status: qcStatus,
          qc_flags_json: JSON.stringify(flags),
          record_ref: optStr(e.record_ref),
          progeny_lot_ref: optStr(e.progeny_lot_ref),
          notes: String(e.notes ?? "").trim(),
          created_at: now,
        },
      );
    }
    results.push({ cross_id: crossId, tag_code: tagCode, qc_status: qcStatus, direction });
  }
  return results;
}

async function handleReviewCross(ctx: OperationContext, args: Record<string, unknown>) {
  const projectId = String(args.project_id);
  const crossId = String(args.cross_id);
  await ensureProject(ctx, projectId);
  const rows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:cross_events}} WHERE org_id = :org_id AND project_id = :pid AND cross_id = :cid",
    { org_id: ctx.orgId, pid: projectId, cid: crossId },
  );
  if (!rows[0]) {
    throw new OperationError("not_found", `Cross event '${crossId}' not found.`, { statusCode: 404 });
  }
  const nextStatus = String(args.qc_status);
  const reviewedAt = optStr(args.reviewed_at) ?? utcNowIso();
  const reviewNote = String(args.review_note ?? "").trim();
  const progenyLot = args.progeny_lot_ref !== undefined ? optStr(args.progeny_lot_ref) : (rows[0].progeny_lot_ref ? String(rows[0].progeny_lot_ref) : null);

  if (!ctx.dryRun) {
    await ctx.host.storage.executeSql(
      `UPDATE {{table:cross_events}}
       SET qc_status = :st, reviewed_by = :by, reviewed_at = :at, review_note = :note, progeny_lot_ref = :progeny
       WHERE org_id = :org_id AND project_id = :pid AND cross_id = :cid`,
      {
        st: nextStatus,
        by: ctx.actorId,
        at: reviewedAt,
        note: reviewNote,
        progeny: progenyLot,
        org_id: ctx.orgId,
        pid: projectId,
        cid: crossId,
      },
    );
  }
  return { cross_id: crossId, tag_code: String(rows[0].tag_code), qc_status: nextStatus, reviewed_by: ctx.actorId };
}

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    sqlMigrations: SQL_MIGRATIONS,
    handlers: {
      "pedigree.list": handleList,
      "pedigree.create_plan": handleCreatePlan,
      "pedigree.batch_create_plans": handleBatchCreatePlans,
      "pedigree.update_plan": handleUpdatePlan,
      "pedigree.record_cross": async (ctx, args) => {
        const projectId = String(args.project_id);
        await ensureProject(ctx, projectId);
        const [one] = await handleRecordCrosses(ctx, projectId, [args]);
        return one!;
      },
      "pedigree.batch_record_crosses": async (ctx, args) => {
        const projectId = String(args.project_id);
        await ensureProject(ctx, projectId);
        const created = await handleRecordCrosses(ctx, projectId, args.crosses as Array<Record<string, unknown>>);
        return { recorded_count: created.length, crosses: created };
      },
      "pedigree.review_cross": handleReviewCross,
    },
  });
}

export const createPedigreePlugin = createPlugin;
export default createPlugin;
