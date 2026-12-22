/**
 * Official L1 `airalogy.workflows` Foundation Plugin (ADR-007 + ADR-008).
 * Immutable project graphs, all-active joins, derived-type branching, and revision-pinned run receipts in `plugin_workflows`.
 */

import {
  agentSkillSpec,
  commandsManifest,
  visibleAt,
  definePlugin,
  extensionPoint,
  newUlidId,
  objSchema,
  officialManifest,
  OperationError,
  operationSpec,
  pluginDep,
  utcNowIso,
  type OperationContext,
  type OperationHandler,
  type PluginDefinition,
  type PluginSqlMigration,
} from "@airalogy/plugin-sdk";
import { sha256Jcs } from "@airalogy/spec";

const PLUGIN_ID = "airalogy.workflows";
const RESOURCE_DOMAIN = `plugin:${PLUGIN_ID}`;

function nonBlankStr(maxLength = 128, minLength = 1): Record<string, unknown> {
  return { type: "string", minLength, maxLength, pattern: "\\S" };
}

type ComparisonOp = "eq" | "ne" | "gt" | "ge" | "lt" | "le";

const COMPARE_OPS: Record<ComparisonOp, (a: unknown, b: unknown) => boolean> = {
  eq: (a, b) => a === b,
  ne: (a, b) => a !== b,
  gt: (a, b) => typeof a === "number" && typeof b === "number" && a > b,
  ge: (a, b) => typeof a === "number" && typeof b === "number" && a >= b,
  lt: (a, b) => typeof a === "number" && typeof b === "number" && a < b,
  le: (a, b) => typeof a === "number" && typeof b === "number" && a <= b,
};

const SCALAR_BIND_ROOTS = new Set([
  "airalogy.core/string",
  "airalogy.core/decimal",
  "airalogy.core/integer",
  "airalogy.core/boolean",
  "airalogy.core/enum",
]);

const KEY: Record<string, unknown> = { type: "string", pattern: "^[a-z][a-z0-9_-]{0,63}$" };

export const NODE_KIND_EXT_SCHEMA: Record<string, unknown> = objSchema(
  {
    kind: KEY,
    title: nonBlankStr(120),
    description: nonBlankStr(400),
    verify_operation: nonBlankStr(128),
    requires_note: { type: "boolean" },
    selector: objSchema(
      {
        field: KEY,
        label: nonBlankStr(80),
        list_operation: nonBlankStr(128),
        items_path: nonBlankStr(64),
        id_field: nonBlankStr(64),
        label_field: nonBlankStr(64),
        meta_field: nonBlankStr(64),
      },
      ["field", "label", "list_operation", "id_field", "label_field"],
    ),
  },
  ["kind", "title", "verify_operation"],
);

const EDGE: Record<string, unknown> = objSchema(
  {
    from: KEY,
    field: KEY,
    op: { enum: Object.keys(COMPARE_OPS) },
    value: { type: ["boolean", "string", "number"] },
    bindings: {
      type: "object",
      maxProperties: 128,
      propertyNames: KEY,
      additionalProperties: KEY,
    },
  },
  ["from"],
);

const NODE: Record<string, unknown> = objSchema(
  {
    id: KEY,
    title: nonBlankStr(255),
    kind: KEY,
    protocol_id: nonBlankStr(),
    version: nonBlankStr(64),
    after: { type: "array", maxItems: 64, items: EDGE },
  },
  ["id", "title", "kind"],
);

const WORKFLOWS_MIGRATIONS: ReadonlyArray<PluginSqlMigration> = [
  {
    id: "0001_workflows_relational",
    statements: [
      `CREATE SCHEMA IF NOT EXISTS "plugin_workflows"`,
      `CREATE TABLE IF NOT EXISTS "plugin_workflows"."workflow_definitions" (
    workflow_id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    def_order INTEGER NOT NULL,
    latest_version INTEGER NOT NULL,
    created_at VARCHAR(64) NOT NULL
)`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_workflows_defs_proj"
    ON "plugin_workflows"."workflow_definitions" (org_id, project_id, def_order)`,
      `CREATE TABLE IF NOT EXISTS "plugin_workflows"."workflow_versions" (
    workflow_id VARCHAR(64) NOT NULL REFERENCES "plugin_workflows"."workflow_definitions"(workflow_id),
    version INTEGER NOT NULL,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    title VARCHAR(255) NOT NULL,
    digest VARCHAR(80) NOT NULL,
    nodes_json TEXT NOT NULL,
    published_by VARCHAR(160) NOT NULL,
    published_at VARCHAR(64) NOT NULL,
    PRIMARY KEY (workflow_id, version)
)`,
      `CREATE TABLE IF NOT EXISTS "plugin_workflows"."workflow_runs" (
    run_id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(128) NOT NULL,
    project_id VARCHAR(128) NOT NULL,
    run_order INTEGER NOT NULL,
    workflow_id VARCHAR(64) NOT NULL REFERENCES "plugin_workflows"."workflow_definitions"(workflow_id),
    version INTEGER NOT NULL,
    digest VARCHAR(80) NOT NULL,
    title VARCHAR(255) NOT NULL,
    status VARCHAR(32) NOT NULL,
    started_at VARCHAR(64) NOT NULL,
    started_by VARCHAR(160) NOT NULL,
    finished_at VARCHAR(64),
    cancelled_by VARCHAR(160),
    cancel_reason TEXT,
    steps_json TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
)`,
      `CREATE INDEX IF NOT EXISTS "ix_plugin_workflows_runs_proj"
    ON "plugin_workflows"."workflow_runs" (org_id, project_id, run_order)`,
    ],
  },
];

interface WorkflowEdge {
  from: string;
  field?: string;
  op?: ComparisonOp;
  value?: boolean | string | number;
  bindings?: Record<string, string>;
}

interface WorkflowNode {
  id: string;
  title: string;
  kind: string;
  protocol_id?: string;
  version?: string;
  digest?: string;
  after?: WorkflowEdge[];
}

interface WorkflowVersionDoc {
  version: number;
  title: string;
  nodes: WorkflowNode[];
  by: string;
  at: string;
  digest: string;
}

interface StepState {
  status: string;
  sources?: string[];
  selected?: string[];
  at?: string;
  by?: string;
  note?: string;
  resume_after?: string;
  suspend_reason?: string;
  suspended_by?: string;
  suspended_at?: string;
  resumed_at?: string;
  resumed_by?: string;
  record?: { record_id: string; revision: number; digest: string };
  snapshot_id?: string;
  snapshot_digest?: string;
  artifact?: Record<string, unknown>;
  [key: string]: unknown;
}

interface WorkflowRunDoc {
  run_id: string;
  workflow_id: string;
  version: number;
  digest: string;
  title: string;
  status: string;
  at: string;
  by: string;
  steps: Record<string, StepState>;
  finished_at?: string;
  cancelled_by?: string;
  reason?: string;
  [key: string]: unknown;
}

function requireCondition(condition: unknown, message: string, forbidden = false): asserts condition {
  if (!condition) {
    throw new OperationError(
      forbidden ? "insufficient_scope" : "invalid_input",
      message,
      { statusCode: forbidden ? 403 : 422 },
    );
  }
}

async function ensureProject(ctx: OperationContext, projectId: string): Promise<void> {
  const project = await ctx.host.coreRead.getProject(projectId);
  requireCondition(project && project.org_id === ctx.orgId, "Project unavailable.", true);
}

function rowToVersion(row: Record<string, unknown>): WorkflowVersionDoc {
  return {
    version: Number(row.version),
    title: String(row.title),
    nodes: JSON.parse(String(row.nodes_json)) as WorkflowNode[],
    by: String(row.published_by),
    at: String(row.published_at),
    digest: String(row.digest),
  };
}

function rowToRun(row: Record<string, unknown>): WorkflowRunDoc {
  const run: WorkflowRunDoc = {
    run_id: String(row.run_id),
    workflow_id: String(row.workflow_id),
    version: Number(row.version),
    digest: String(row.digest),
    title: String(row.title),
    status: String(row.status),
    at: String(row.started_at),
    by: String(row.started_by),
    steps: JSON.parse(String(row.steps_json)) as Record<string, StepState>,
  };
  if (row.finished_at !== null && row.finished_at !== undefined) {
    run.finished_at = String(row.finished_at);
  }
  if (row.cancelled_by !== null && row.cancelled_by !== undefined) {
    run.cancelled_by = String(row.cancelled_by);
  }
  if (row.cancel_reason !== null && row.cancel_reason !== undefined) {
    run.reason = String(row.cancel_reason);
  }
  return run;
}

function activeExtNodeKinds(ctx: OperationContext): Map<string, Record<string, unknown>> {
  const kinds = new Map<string, Record<string, unknown>>();
  for (const ext of ctx.host.extensions.list("airalogy.workflows/node-kinds")) {
    const kind = String(ext.data.kind);
    if (kind !== "manual" && kind !== "protocol") {
      kinds.set(kind, { ...ext.data, plugin_id: ext.plugin_id });
    }
  }
  return kinds;
}

/**
 * Deterministic topological sort matching Python's `graphlib.TopologicalSorter(graph).static_order()`.
 * `graph` maps each node ID to the list of predecessor node IDs that must execute before it.
 */
function topologicalOrder(graph: Map<string, string[]>): string[] {
  const inDegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const nodeId of graph.keys()) {
    inDegree.set(nodeId, 0);
    children.set(nodeId, []);
  }
  for (const [nodeId, parents] of graph.entries()) {
    inDegree.set(nodeId, parents.length);
    for (const parent of parents) {
      children.get(parent)?.push(nodeId);
    }
  }

  const ready: string[] = [];
  for (const [nodeId, deg] of inDegree.entries()) {
    if (deg === 0) ready.push(nodeId);
  }

  const ordered: string[] = [];
  while (ready.length > 0) {
    const current = ready.shift()!;
    ordered.push(current);
    for (const child of children.get(current) ?? []) {
      const nextDeg = (inDegree.get(child) ?? 0) - 1;
      inDegree.set(child, nextDeg);
      if (nextDeg === 0) {
        ready.push(child);
      }
    }
  }

  if (ordered.length !== graph.size) {
    throw new OperationError("invalid_input", "Circular workflow dependency.", { statusCode: 422 });
  }
  return ordered;
}

function refreshRun(version: WorkflowVersionDoc, run: WorkflowRunDoc): void {
  const states = run.steps;
  for (const node of version.nodes) {
    const step = states[node.id]!;
    if (step.status !== "waiting") continue;
    const parents = node.after ?? [];
    if (
      parents.some((e) => {
        const ps = states[e.from]?.status;
        return ps === "waiting" || ps === "ready" || ps === "suspended";
      })
    ) {
      continue;
    }
    const active = parents.filter((e) => (states[e.from]?.selected ?? []).includes(node.id));
    step.status = active.length > 0 || parents.length === 0 ? "ready" : "skipped";
    step.sources = active.map((e) => e.from);
  }
  if (Object.values(states).every((s) => s.status === "completed" || s.status === "skipped")) {
    run.status = "completed";
    run.finished_at = utcNowIso();
  }
}

async function workflowAt(
  ctx: OperationContext,
  definitions: Array<{ id: string; versions: WorkflowVersionDoc[] }>,
  runs: WorkflowRunDoc[],
) {
  const time = ctx.asOf!;
  const firstUse = new Map<WorkflowVersionDoc, string>();
  const visible: WorkflowRunDoc[] = [];
  for (const run of runs) {
    const plan = definitions
      .find((d) => d.id === run.workflow_id)
      ?.versions.find((v) => v.version === run.version);
    if (!plan) continue;
    // Rebuild readiness from the original edges and eligible receipts. An
    // immutable, pinned record can date a retrospective completion.
    const receipts = run.steps;
    run.steps = Object.fromEntries(plan.nodes.map((node) => [node.id, { status: "waiting" }]));
    const completions = new Map<string, StepState>();
    for (const [id, receipt] of Object.entries(receipts)) {
      if (receipt.status !== "completed") continue;
      let at = receipt.at;
      if (receipt.record && time.clock === "effective") {
        try {
          const out = await ctx.host.plugins.query("records.list_revisions", {
            project_id: ctx.projectId,
            record_id: receipt.record.record_id,
          });
          const image = (out.revisions as Array<Record<string, unknown>>).find(
            (r) =>
              r.revision === receipt.record!.revision &&
              (r.integrity as Record<string, unknown>)?.revision_digest === receipt.record!.digest,
          );
          if (!image) continue;
          if (typeof image.performed_at === "string") at = image.performed_at;
        } catch {
          continue;
        }
      }
      if (!visibleAt(time, null, at)) continue;
      const step: StepState = { ...receipt, at };
      if (!visibleAt(time, null, step.suspended_at)) {
        delete step.suspended_at;
        delete step.suspended_by;
        delete step.suspend_reason;
        delete step.resume_after;
      }
      if (!visibleAt(time, null, step.resumed_at)) {
        delete step.resumed_at;
        delete step.resumed_by;
      }
      completions.set(id, step);
    }
    const cancelled = run.status === "cancelled" && visibleAt(time, null, run.finished_at);
    const cancelledAt = run.finished_at;
    run.status = "running";
    delete run.finished_at;
    if (!cancelled) {
      delete run.cancelled_by;
      delete run.reason;
    }
    const times: string[] = [];
    let changed;
    do {
      refreshRun(plan, run);
      changed = false;
      for (const [id, state] of Object.entries(run.steps)) {
        if (state.status !== "ready") continue;
        const step = completions.get(id);
        if (step) {
          run.steps[id] = step;
          times.push(step.at!);
          changed = true;
          continue;
        }
        const receipt = receipts[id];
        if (receipt && visibleAt(time, null, receipt.suspended_at) && !visibleAt(time, null, receipt.resumed_at))
          run.steps[id] = {
            ...state,
            status: "suspended",
            suspended_at: receipt.suspended_at,
            suspend_reason: receipt.suspend_reason,
            suspended_by: receipt.suspended_by,
            resume_after: receipt.resume_after,
          };
      }
    } while (changed);
    times.sort((a, b) => Date.parse(a) - Date.parse(b));
    if (!visibleAt(time, null, run.at)) {
      if (!times.length) continue;
      run.at = times[0]!;
      run.reconstructed = true;
    }
    if (cancelled) {
      run.status = "cancelled";
      run.finished_at = cancelledAt;
    } else if (String(run.status) === "completed") run.finished_at = times.at(-1) ?? run.at;
    if (!firstUse.has(plan) || Date.parse(run.at) < Date.parse(firstUse.get(plan)!)) firstUse.set(plan, run.at);
    visible.push(run);
  }
  for (const d of definitions) {
    d.versions = d.versions.filter((v) => visibleAt(time, null, v.at) || firstUse.has(v));
    for (const v of d.versions) if (!visibleAt(time, null, v.at)) v.at = firstUse.get(v)!;
  }
  return { definitions: definitions.filter((d) => d.versions.length), runs: visible };
}

async function overview(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const scope = { org_id: ctx.orgId, project_id: ctx.projectId };

  const defRows = await ctx.host.storage.queryRows(
    "SELECT workflow_id FROM {{table:workflow_definitions}} " +
      "WHERE org_id = :org_id AND project_id = :project_id ORDER BY def_order ASC",
    scope,
  );
  const verRows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:workflow_versions}} " +
      "WHERE org_id = :org_id AND project_id = :project_id ORDER BY version ASC",
    scope,
  );
  const versionsByWid = new Map<string, WorkflowVersionDoc[]>();
  for (const vr of verRows) {
    const wid = String(vr.workflow_id);
    const list = versionsByWid.get(wid) ?? [];
    list.push(rowToVersion(vr));
    versionsByWid.set(wid, list);
  }

  const definitions = defRows.map((dr) => {
    const wid = String(dr.workflow_id);
    return { id: wid, versions: versionsByWid.get(wid) ?? [] };
  });

  const runRows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:workflow_runs}} " +
      "WHERE org_id = :org_id AND project_id = :project_id ORDER BY run_order DESC",
    scope,
  );
  const extKinds = [...activeExtNodeKinds(ctx).values()];
  if(ctx.asOf?.clock === "effective")return {...await workflowAt(ctx,definitions,runRows.map(rowToRun)),node_kinds:extKinds};

  return {
    definitions,
    runs: runRows.map(rowToRun),
    node_kinds: extKinds,
  };
}

async function publish(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);

  const extKinds = activeExtNodeKinds(ctx);
  const allowedKinds = new Set<string>(["manual", "protocol", ...extKinds.keys()]);
  const typeReg = ctx.host.typeRegistry;

  const rawNodes = args.nodes as WorkflowNode[];
  const nodesMap = new Map<string, WorkflowNode>();
  for (const n of rawNodes) {
    nodesMap.set(n.id, { ...n });
  }
  requireCondition(nodesMap.size === rawNodes.length, "Node IDs must be unique.");

  const fields = new Map<string, Record<string, string>>();
  const graph = new Map<string, string[]>();
  let totalEdges = 0;

  for (const [name, node] of nodesMap.entries()) {
    requireCondition(
      allowedKinds.has(node.kind),
      `Unknown or disabled workflow node kind '${node.kind}'.`,
    );
    const nodeFields: Record<string, string> = {};
    if (node.kind === "protocol") {
      requireCondition(
        Boolean(node.protocol_id && node.version),
        "Choose a published protocol version.",
      );
      const ir = await ctx.host.coreRead.getProtocol(
        ctx.projectId!,
        node.protocol_id!,
        node.version!,
      );
      requireCondition(ir, "This protocol version does not exist in this project.");
      node.digest = String(ir.ir_digest);
      const irVars =
        ((ir.fields as Record<string, unknown> | undefined)?.vars as Array<
          Record<string, unknown>
        >) ?? [];
      for (const v of irVars) {
        nodeFields[String(v.id)] = String(v.type_uri);
      }
    } else {
      requireCondition(
        node.protocol_id === undefined && node.version === undefined,
        "Unexpected protocol reference.",
      );
    }
    fields.set(name, nodeFields);

    const parents = (node.after ?? []).map((e) => e.from);
    const parentSet = new Set(parents);
    requireCondition(
      parents.every((p) => nodesMap.has(p)) && parents.length === parentSet.size,
      "Unknown or duplicate dependency.",
    );
    graph.set(name, parents);
    totalEdges += parents.length;
  }

  requireCondition(totalEdges <= 256, "Too many dependencies.");
  const order = topologicalOrder(graph);

  for (const [name, node] of nodesMap.entries()) {
    const targets = new Set<string>();
    const nodeFields = fields.get(name)!;
    for (const edge of node.after ?? []) {
      const source = fields.get(edge.from)!;
      const hasAnyCond =
        edge.field !== undefined || edge.op !== undefined || edge.value !== undefined;
      if (hasAnyCond) {
        requireCondition(
          edge.field !== undefined &&
            edge.op !== undefined &&
            edge.value !== undefined &&
            edge.field in source,
          "Invalid condition.",
        );
        const uri = source[edge.field]!;
        const rootUri = typeReg ? typeReg.rootTypeUri(uri) : uri;
        const numeric =
          rootUri === "airalogy.core/decimal" || rootUri === "airalogy.core/integer";
        const val = edge.value;
        const validNumeric = numeric && typeof val === "number" && Number.isFinite(val);
        const validEqNe =
          (edge.op === "eq" || edge.op === "ne") &&
          ((rootUri === "airalogy.core/boolean" && typeof val === "boolean") ||
            ((rootUri === "airalogy.core/string" || rootUri === "airalogy.core/enum") &&
              typeof val === "string"));
        requireCondition(validNumeric || validEqNe, "Check the comparison and field type.");
      }

      if (edge.bindings) {
        for (const [src, dest] of Object.entries(edge.bindings)) {
          const srcUri = source[src];
          const dstUri = nodeFields[dest];
          const srcRoot = srcUri && typeReg ? typeReg.rootTypeUri(srcUri) : srcUri;
          const dstRoot = dstUri && typeReg ? typeReg.rootTypeUri(dstUri) : dstUri;
          const compatible =
            srcUri !== undefined &&
            dstUri !== undefined &&
            (srcUri === dstUri ||
              (srcRoot !== undefined && srcRoot === dstRoot && SCALAR_BIND_ROOTS.has(srcRoot)));
          requireCondition(
            src in source && compatible && !targets.has(dest),
            "Bindings need unique targets and matching types.",
          );
          targets.add(dest);
        }
      }
    }
  }

  const hasWorkflowId = typeof args.workflow_id === "string" && args.workflow_id.length > 0;
  const key = hasWorkflowId ? String(args.workflow_id) : newUlidId("flow");
  const baseVersion = args.base_version !== undefined ? Number(args.base_version) : 0;
  const ts = utcNowIso();
  const scope = { org_id: ctx.orgId, project_id: ctx.projectId };

  let versionDoc!: WorkflowVersionDoc;

  await ctx.host.storage.transaction(async (tx) => {
    let nextVer: number;
    if (hasWorkflowId) {
      const existing = await tx.queryRows(
        "SELECT latest_version FROM {{table:workflow_definitions}} " +
          "WHERE org_id = :org_id AND project_id = :project_id AND workflow_id = :wid",
        { ...scope, wid: key },
      );
      requireCondition(existing.length > 0, "Unknown workflow.");
      const currentVer = Number(existing[0]!.latest_version);
      requireCondition(
        baseVersion === currentVer,
        "The workflow changed. Refresh before publishing.",
      );
      nextVer = currentVer + 1;
      const updated = await tx.executeSql(
        "UPDATE {{table:workflow_definitions}} SET latest_version = :next_ver " +
          "WHERE org_id = :org_id AND project_id = :project_id AND workflow_id = :wid AND latest_version = :base_ver",
        { ...scope, wid: key, next_ver: nextVer, base_ver: baseVersion },
      );
      if (updated !== 1) {
        throw new OperationError(
          "revision_conflict",
          "The workflow changed. Refresh before publishing.",
          { statusCode: 409 },
        );
      }
    } else {
      requireCondition(baseVersion === 0, "The workflow changed. Refresh before publishing.");
      nextVer = 1;
      const ordRows = await tx.queryRows(
        "SELECT COALESCE(MAX(def_order), 0) AS max_ord FROM {{table:workflow_definitions}} " +
          "WHERE org_id = :org_id AND project_id = :project_id",
        scope,
      );
      await tx.executeSql(
        "INSERT INTO {{table:workflow_definitions}} " +
          "(workflow_id, org_id, project_id, def_order, latest_version, created_at) " +
          "VALUES (:wid, :org_id, :project_id, :def_order, 1, :created_at)",
        {
          ...scope,
          wid: key,
          def_order: Number(ordRows[0]?.max_ord ?? 0) + 1,
          created_at: ts,
        },
      );
    }

    const orderedNodes = order.map((k) => nodesMap.get(k)!);
    const unsignedDoc = {
      version: nextVer,
      title: String(args.title),
      nodes: orderedNodes,
      by: ctx.actorId,
      at: ts,
    };
    const digest = sha256Jcs(unsignedDoc);
    versionDoc = { ...unsignedDoc, digest };

    await tx.executeSql(
      "INSERT INTO {{table:workflow_versions}} " +
        "(workflow_id, version, org_id, project_id, title, digest, nodes_json, published_by, published_at) " +
        "VALUES (:wid, :version, :org_id, :project_id, :title, :digest, :nodes_json, :published_by, :published_at)",
      {
        ...scope,
        wid: key,
        version: nextVer,
        title: versionDoc.title,
        digest: versionDoc.digest,
        nodes_json: JSON.stringify(orderedNodes),
        published_by: ctx.actorId,
        published_at: ts,
      },
    );
  });

  return { workflow_id: key, ...versionDoc };
}

async function startRun(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const scope = { org_id: ctx.orgId, project_id: ctx.projectId };

  const verRows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:workflow_versions}} " +
      "WHERE org_id = :org_id AND project_id = :project_id AND workflow_id = :wid AND version = :ver",
    { ...scope, wid: String(args.workflow_id), ver: Number(args.version) },
  );
  requireCondition(verRows.length > 0, "Unknown workflow version.");
  const version = rowToVersion(verRows[0]!);

  const steps: Record<string, StepState> = {};
  for (const n of version.nodes) {
    steps[n.id] = { status: "waiting" };
  }
  const labelSuffix = typeof args.label === "string" && args.label.trim() ? ` — ${args.label.trim()}` : "";
  const run: WorkflowRunDoc = {
    run_id: newUlidId("run"),
    workflow_id: String(args.workflow_id),
    version: version.version,
    digest: version.digest,
    title: `${version.title}${labelSuffix}`.slice(0, 255),
    status: "running",
    at: utcNowIso(),
    by: ctx.actorId,
    steps,
  };
  refreshRun(version, run);

  await ctx.host.storage.transaction(async (tx) => {
    const ordRows = await tx.queryRows(
      "SELECT COALESCE(MAX(run_order), 0) AS max_ord FROM {{table:workflow_runs}} " +
        "WHERE org_id = :org_id AND project_id = :project_id",
      scope,
    );
    await tx.executeSql(
      "INSERT INTO {{table:workflow_runs}} " +
        "(run_id, org_id, project_id, run_order, workflow_id, version, digest, title, status, " +
        "started_at, started_by, finished_at, cancelled_by, cancel_reason, steps_json, revision) " +
        "VALUES (:run_id, :org_id, :project_id, :run_order, :workflow_id, :version, :digest, :title, :status, " +
        ":started_at, :started_by, :finished_at, NULL, NULL, :steps_json, 1)",
      {
        ...scope,
        run_id: run.run_id,
        run_order: Number(ordRows[0]?.max_ord ?? 0) + 1,
        workflow_id: run.workflow_id,
        version: run.version,
        digest: run.digest,
        title: run.title,
        status: run.status,
        started_at: run.at,
        started_by: run.by,
        finished_at: run.finished_at ?? null,
        steps_json: JSON.stringify(run.steps),
      },
    );
  });

  return run;
}

async function updateRun(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const scope = { org_id: ctx.orgId, project_id: ctx.projectId };

  const runRows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:workflow_runs}} " +
      "WHERE org_id = :org_id AND project_id = :project_id AND run_id = :run_id",
    { ...scope, run_id: String(args.run_id) },
  );
  requireCondition(runRows.length > 0 && runRows[0]!.status === "running", "Run is not active.");
  const expectedRev = Number(runRows[0]!.revision);
  const run = rowToRun(runRows[0]!);
  const conflict = new OperationError(
    "revision_conflict",
    "Changes detected. Refresh and retry.",
    { statusCode: 409 },
  );

  if (args.node_id === undefined) {
    run.status = "cancelled";
    run.cancelled_by = ctx.actorId;
    run.reason = String(args.note);
    run.finished_at = utcNowIso();
    const updated = await ctx.host.storage.executeSql(
      "UPDATE {{table:workflow_runs}} SET " +
        "status = 'cancelled', cancelled_by = :cancelled_by, cancel_reason = :reason, " +
        "finished_at = :finished_at, revision = revision + 1 " +
        "WHERE org_id = :org_id AND project_id = :project_id AND run_id = :run_id AND revision = :expected_rev",
      {
        ...scope,
        run_id: run.run_id,
        cancelled_by: run.cancelled_by,
        reason: run.reason,
        finished_at: run.finished_at,
        expected_rev: expectedRev,
      },
    );
    if (updated !== 1) {
      throw conflict;
    }
    return run;
  }

  const verRows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:workflow_versions}} " +
      "WHERE org_id = :org_id AND project_id = :project_id AND workflow_id = :wid AND version = :ver",
    { ...scope, wid: run.workflow_id, ver: run.version },
  );
  requireCondition(verRows.length > 0, "Unknown workflow version.");
  const version = rowToVersion(verRows[0]!);

  const name = String(args.node_id);
  const step = run.steps[name];
  requireCondition(step && step.status === "ready", "This step is not ready.");
  const node = version.nodes.find((n) => n.id === name);
  requireCondition(node, "Unknown workflow step.");

  let data: Record<string, unknown> = {};
  if (node.kind === "protocol") {
    requireCondition(typeof args.record_id === "string" && args.record_id, "Choose a committed record.");
    const revArg = args.revision !== undefined ? Number(args.revision) : null;
    const record = await ctx.host.coreRead.getRecord(ctx.projectId!, args.record_id, revArg);
    requireCondition(
      record &&
        record.state === "committed" &&
        record.protocol_id === node.protocol_id &&
        record.version === node.version,
      "Record must match this protocol version.",
    );
    requireCondition(record.ir_digest === node.digest, "Protocol digest mismatch.");

    data = {
      ...((record.data as Record<string, unknown> | undefined) ?? {}),
      ...((record.derived as Record<string, unknown> | undefined) ?? {}),
    };

    for (const edge of node.after ?? []) {
      if (!(step.sources ?? []).includes(edge.from) || !edge.bindings) continue;
      const receipt = run.steps[edge.from]?.record;
      requireCondition(receipt, "Source revision unavailable.");
      const parent = await ctx.host.coreRead.getRecord(
        ctx.projectId!,
        receipt.record_id,
        receipt.revision,
      );
      requireCondition(parent && parent.digest === receipt.digest, "Source revision unavailable.");
      const values: Record<string, unknown> = {
        ...((parent.data as Record<string, unknown> | undefined) ?? {}),
        ...((parent.derived as Record<string, unknown> | undefined) ?? {}),
      };
      for (const [src, dest] of Object.entries(edge.bindings)) {
        requireCondition(
          src in values && dest in data && sha256Jcs(values[src]) === sha256Jcs(data[dest]),
          "Bound inputs differ from their source revision.",
        );
      }
    }
    step.record = {
      record_id: String(record.record_id),
      revision: Number(record.revision),
      digest: String(record.digest),
    };
  } else if (node.kind === "manual") {
    requireCondition(typeof args.note === "string" && args.note.length > 0, "Enter a completion note.");
  } else {
    const extKinds = activeExtNodeKinds(ctx);
    const extSpec = extKinds.get(node.kind);
    requireCondition(
      extSpec !== undefined,
      `Plugin providing workflow node kind '${node.kind}' is disabled or missing.`,
    );
    if (extSpec.requires_note) {
      requireCondition(
        typeof args.note === "string" && args.note.length > 0,
        "Enter findings or a completion note.",
      );
    }
    const sourceRecords = (step.sources ?? [])
      .map((src) => run.steps[src]?.record)
      .filter((r): r is NonNullable<StepState["record"]> => Boolean(r));
    const stepParams: Record<string, unknown> = {
      ...((args.step_params as Record<string, unknown> | undefined) ?? {}),
    };
    if (typeof args.snapshot_id === "string" && args.snapshot_id && !("snapshot_id" in stepParams)) {
      stepParams.snapshot_id = args.snapshot_id;
    }
    const verifyPayload: Record<string, unknown> = {
      project_id: ctx.projectId,
      source_records: sourceRecords,
      note: typeof args.note === "string" ? args.note : "",
      step_params: stepParams,
    };
    const receipt = await ctx.host.plugins.query(String(extSpec.verify_operation), verifyPayload);
    if (receipt.receipt && typeof receipt.receipt === "object" && !Array.isArray(receipt.receipt)) {
      Object.assign(step, receipt.receipt as Record<string, unknown>);
    }
    if (typeof receipt.snapshot_id === "string" && receipt.snapshot_id) {
      step.snapshot_id = receipt.snapshot_id;
    }
    if (typeof receipt.snapshot_digest === "string" && receipt.snapshot_digest) {
      step.snapshot_digest = receipt.snapshot_digest;
    }
  }

  if (typeof args.artifact_id === "string" && args.artifact_id) {
    const artifact = await ctx.host.artifacts.getMeta(args.artifact_id);
    requireCondition(
      artifact && artifact.project_id === ctx.projectId && artifact.org_id === ctx.orgId,
      "Attachment unavailable.",
    );
    step.artifact = artifact;
  }

  const selected: string[] = [];
  for (const child of version.nodes) {
    for (const edge of child.after ?? []) {
      if (edge.from !== name) continue;
      if (edge.field !== undefined && edge.op !== undefined) {
        const value = data[edge.field];
        requireCondition(value !== null && value !== undefined, "Condition field missing.");
        if (!COMPARE_OPS[edge.op](value, edge.value)) {
          continue;
        }
      }
      selected.push(child.id);
    }
  }

  step.status = "completed";
  step.at = utcNowIso();
  step.by = ctx.actorId;
  step.note = typeof args.note === "string" ? args.note : "";
  step.selected = selected;
  refreshRun(version, run);

  const updated = await ctx.host.storage.executeSql(
    "UPDATE {{table:workflow_runs}} SET " +
      "status = :status, finished_at = :finished_at, steps_json = :steps_json, revision = revision + 1 " +
      "WHERE org_id = :org_id AND project_id = :project_id AND run_id = :run_id AND revision = :expected_rev",
    {
      ...scope,
      run_id: run.run_id,
      status: run.status,
      finished_at: run.finished_at ?? null,
      steps_json: JSON.stringify(run.steps),
      expected_rev: expectedRev,
    },
  );
  if (updated !== 1) {
    throw conflict;
  }

  return run;
}

async function suspendOrResumeStep(
  ctx: OperationContext,
  args: Record<string, unknown>,
  mode: "suspend" | "resume",
): Promise<Record<string, unknown>> {
  const projectId = String(args.project_id);
  await ensureProject(ctx, projectId);
  const scope = { org_id: ctx.orgId, project_id: ctx.projectId };
  const runRows = await ctx.host.storage.queryRows(
    "SELECT * FROM {{table:workflow_runs}} WHERE org_id = :org_id AND project_id = :project_id AND run_id = :run_id",
    { ...scope, run_id: String(args.run_id) },
  );
  requireCondition(runRows.length > 0 && runRows[0]!.status === "running", "Run is not active.");
  const expectedRev = Number(runRows[0]!.revision);
  const run = rowToRun(runRows[0]!);
  const nodeId = String(args.node_id);
  const step = run.steps[nodeId];
  requireCondition(step !== undefined, "Unknown workflow step.");
  const ts = utcNowIso();

  if (mode === "suspend") {
    requireCondition(step.status === "ready", "Only a ready step can be suspended.");
    step.status = "suspended";
    step.suspend_reason = String(args.reason ?? "").trim();
    if (typeof args.resume_after === "string" && args.resume_after.trim()) {
      step.resume_after = args.resume_after.trim();
    } else {
      delete step.resume_after;
    }
    step.suspended_by = ctx.actorId;
    step.suspended_at = ts;
    if (typeof args.note === "string" && args.note.trim()) step.note = args.note.trim();
  } else {
    requireCondition(step.status === "suspended", "Only a suspended step can be resumed.");
    step.status = "ready";
    step.resumed_at = ts;
    step.resumed_by = ctx.actorId;
    if (typeof args.note === "string" && args.note.trim()) step.note = args.note.trim();
  }

  if (!ctx.dryRun) {
    const updated = await ctx.host.storage.executeSql(
      "UPDATE {{table:workflow_runs}} SET steps_json = :steps_json, revision = revision + 1 " +
        "WHERE org_id = :org_id AND project_id = :project_id AND run_id = :run_id AND revision = :expected_rev",
      {
        ...scope,
        run_id: run.run_id,
        steps_json: JSON.stringify(run.steps),
        expected_rev: expectedRev,
      },
    );
    if (updated !== 1) {
      throw new OperationError("revision_conflict", "Changes detected. Refresh and retry.", { statusCode: 409 });
    }
  }
  return run;
}

function buildWorkflowOp(
  action: string,
  title: string,
  properties: Record<string, unknown>,
  required: string[],
  query = false,
): Record<string, unknown> {
  const baseFields: Record<string, unknown> = { project_id: nonBlankStr() };
  if (!query) {
    baseFields.request_key = nonBlankStr(128, 4);
  }
  const allProps: Record<string, unknown> = {
    ...baseFields,
    ...properties,
    ...(query ? {} : { dry_run: { type: "boolean" } }),
  };
  return operationSpec({
    id: `workflows.${action}`,
    kind: query ? "query" : "command",
    title,
    description: title,
    domain: RESOURCE_DOMAIN,
    targetLevel: "project",
    minimumAccess: query ? "read" : "write_review",
    requiredDomainReads: ["protocols", "records"],
    inputSchema: objSchema(allProps, [...Object.keys(baseFields), ...required]),
    outputSchema: { type: "object" },
    riskLevel: "low",
    directExecutionAllowed: true,
    previewSupported: true,
    producesDiff: false,
    bindDigestKind: "payload_jcs_digest",
    eventType: `workflows.${action}`,
    recordPayloadDigest: !query,
    errorCodes: ["insufficient_scope", "invalid_input", "revision_conflict"],
  });
}

export function createPlugin(): PluginDefinition {
  const versionSchema: Record<string, unknown> = { type: "integer", minimum: 1 };

  const ops: Array<[Record<string, unknown>, OperationHandler]> = [
    [buildWorkflowOp("list", "List versioned workflows and runs", {}, [], true), overview],
    [
      buildWorkflowOp(
        "publish",
        "Publish immutable workflow",
        {
          title: nonBlankStr(),
          workflow_id: nonBlankStr(),
          base_version: versionSchema,
          nodes: { type: "array", minItems: 1, maxItems: 64, items: NODE },
        },
        ["title", "nodes"],
      ),
      publish,
    ],
    [
      buildWorkflowOp(
        "start",
        "Start pinned workflow",
        {
          workflow_id: nonBlankStr(),
          version: versionSchema,
          label: { type: "string", maxLength: 120 },
        },
        ["workflow_id", "version"],
      ),
      startRun,
    ],
    [
      buildWorkflowOp(
        "complete",
        "Confirm a workflow step",
        {
          run_id: nonBlankStr(),
          node_id: KEY,
          record_id: nonBlankStr(),
          revision: versionSchema,
          note: nonBlankStr(4000),
          snapshot_id: nonBlankStr(),
          step_params: { type: "object" },
          artifact_id: nonBlankStr(),
        },
        ["run_id", "node_id"],
      ),
      updateRun,
    ],
    [
      buildWorkflowOp(
        "cancel",
        "Cancel active run",
        { run_id: nonBlankStr(), note: nonBlankStr(500) },
        ["run_id", "note"],
      ),
      updateRun,
    ],
    [
      buildWorkflowOp(
        "suspend",
        "Suspend a ready workflow step across seasons or waiting windows",
        {
          run_id: nonBlankStr(),
          node_id: KEY,
          reason: nonBlankStr(500),
          resume_after: { type: "string", maxLength: 40 },
          note: { type: "string", maxLength: 1000 },
        },
        ["run_id", "node_id", "reason"],
      ),
      (ctx, args) => suspendOrResumeStep(ctx, args, "suspend"),
    ],
    [
      buildWorkflowOp(
        "resume",
        "Resume a suspended workflow step",
        {
          run_id: nonBlankStr(),
          node_id: KEY,
          note: { type: "string", maxLength: 1000 },
        },
        ["run_id", "node_id"],
      ),
      (ctx, args) => suspendOrResumeStep(ctx, args, "resume"),
    ],
  ];

  const description =
    "L1 orchestration foundation for versioned project DAGs, derived-type branching, and extensible plugin node kinds.";

  const manifest = officialManifest({
    slug: "workflows",
    name: "Workflows",
    description,
    version: "1.1.0",
    kind: "domain",
    layer: "foundation",
    trustTier: "official_isolated",
    deps: [pluginDep("airalogy.core")],
    hostCaps: [
      "storage:plugin:read",
      "storage:plugin:write",
      "org:read",
      "records:read",
      "protocols:read",
      "snapshots:read",
      "artifacts:read",
      "plugins:invoke",
    ],
    domains: [
      {
        domain_id: RESOURCE_DOMAIN,
        title: "Workflows",
        description,
      },
    ],
    postgresSchema: "plugin_workflows",
    migrationsDir: "migrations",
    extensionPoints: [
      extensionPoint(
        "airalogy.workflows/node-kinds",
        "Workflow Step Node Kinds",
        NODE_KIND_EXT_SCHEMA,
        "Register custom domain step kinds verified via sandboxed ctx.host.plugins.query.",
      ),
    ],
    menus: [
      {
        id: "project_workflows",
        slot: "project.sidebar",
        group: "collaboration",
        label: "Workflows",
        icon: "workflow",
        route_path: "/projects/:projectId/workflows",
        order: 330,
      },
    ],
    webRoutes: [
      {
        path: "/projects/:projectId/workflows",
        entry_esm: "@airalogy/plugin-workflows",
        contract: "dom-mount-v1",
        required_domain: RESOURCE_DOMAIN,
      },
    ],
    hasCommands: true,
    agentSkills: [
      agentSkillSpec({
        id: "dag_workflow_orchestration",
        title: "Project DAG Workflows & Conditional Branching",
        summary:
          "Build immutable multi-step project workflow graphs linking protocols, inventory lot checks, and derived-value conditional edges.",
        whenToUse:
          "Use when chaining multiple protocols or approval gates into an auditable project DAG with pass/fail branching based on committed record values.",
        recommendedOperations: ["workflows.list", "workflows.create", "workflows.start_run"],
        guidanceMarkdown:
          "Workflow edges evaluate committed record scalar/derived fields (`eq`, `ne`, `gt`, `ge`, `lt`, `le`). Custom node kinds contributed to `airalogy.workflows/node-kinds` (such as `inventory_check`) verify preconditions via the sandboxed inter-plugin bridge.",
      }),
    ],
  });

  const handlers: Record<string, OperationHandler> = {};
  for (const [spec, handler] of ops) {
    handlers[String(spec.id)] = handler;
  }

  return definePlugin({
    occurrence: {workflow_definitions:"derived",workflow_versions:"derived",workflow_runs:"derived"},
    manifest,
    commandManifest: commandsManifest(
      PLUGIN_ID,
      ops.map(([spec]) => spec),
    ),
    handlers,
    sqlMigrations: WORKFLOWS_MIGRATIONS,
  });
}

export default createPlugin;
