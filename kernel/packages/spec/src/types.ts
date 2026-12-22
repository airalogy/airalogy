export type ContractName =
  | "protocol_ir"
  | "record_envelope"
  | "plugin_manifest"
  | "command_manifest";

export interface ValidationIssue {
  code: string;
  path: string;
  message: string;
}

export type AccessLevel = "none" | "read" | "write_review" | "write_verified" | "write_direct";
export type RiskLevel = "low" | "medium" | "high" | "critical";
export type ActorKind =
  | "human"
  | "handoff_guest"
  | "instrument"
  | "external_agent"
  | "in_container_agent"
  | "system";
export type ProjectVisibility = "open" | "restricted";
export type ProjectStewardship = "steward" | "participant";

export interface ResourceConstraints {
  protocol_ids?: string[];
  operation_allowlist?: string[];
  isolation_mode?: "none" | "self_submitted_only";
  pinned_batch_id?: string | null;
}

export interface CapabilityLifecycle {
  max_commits?: number;
  auto_revoke_on_exhaustion?: boolean;
}

export interface CommitObligations {
  requires_independent_attestation?: boolean;
  attestation_scope?: string;
  required_fact_checks?: string[];
  require_evidence_refs?: boolean;
}

export interface VerificationSignal {
  code: string;
  severity: "warning" | "escalation";
  field?: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface PrepareVerificationReport {
  schema_valid: boolean;
  qc_warnings?: VerificationSignal[];
  provenance_overrides?: string[];
  breaking_compat_changes?: string[];
  custom_signals?: VerificationSignal[];
  protocol_tags?: string[];
}

export interface FactAttestation {
  verdict: "verified" | "rejected";
  summary: string;
  evidence_refs?: Array<{
    kind: "record" | "artifact" | "protocol" | "snapshot" | "check" | "external";
    id: string;
    digest?: string;
    note?: string;
  }>;
  checked_signals?: string[];
  principal_id?: string;
  actor_kind?: ActorKind | string;
  lineage_root?: string;
  attested_at?: string;
  bound_digest?: string;
  attestation_digest?: string;
}

export interface BoundaryExplanation {
  code: string;
  reason: string;
  operation_id?: string;
  resource_domain?: string;
  project_id?: string | null;
  protocol_id?: string | null;
  required_access?: string;
  granted_access?: string;
  jit_requestable?: boolean;
  suggested_action?: string;
  missing_obligations?: string[];
}

export interface CommitGateRule {
  id?: string;
  title: string;
  description?: string;
  operations?: string[];
  domains?: string[];
  risk_levels?: RiskLevel[];
  signal_codes?: string[];
  protocol_tags?: string[];
  require_independent_attestation?: boolean;
  required_attestation_scope?: string;
  require_evidence_refs?: boolean;
  /** Optional legal-statute gate (e.g. FDA 21 CFR Part 11 / IRB) — never hardcoded in Core. */
  require_natural_person_legal_sig?: boolean;
}
export type LifecycleState = "draft" | "in_progress" | "committed" | "voided";
export type CaptureMode = "guided" | "retrospective" | "batch_import";
export type VarRole = "context" | "lineage" | "input" | "observation" | "verdict";
export type UtilityCategory = "timing" | "calculation" | "conversion" | "training" | "reference";
export type WidgetMode = "editor" | "compact" | "readonly" | "diff";
export type WidgetIntent = "edit" | "view" | "diff";
export type WidgetDensity = "cell" | "inline" | "panel";
export type WidgetLayoutDensity = "inline" | "compact" | "panel";
export type PluginLayer = "core" | "foundation" | "domain" | "pack" | "compat";

export interface WidgetFootprint {
  default_span?: 3 | 4 | 6 | 8 | 12;
  min_span?: 3 | 4 | 6 | 12;
  single_line_edit?: boolean;
}

export interface StageSchedule {
  anchor: "protocol_start" | "stage_sealed";
  anchor_stage_id?: string;
  offset_seconds: number;
  window_before_seconds?: number;
  window_after_seconds?: number;
  auto_calendar_event?: boolean;
}

export interface ProtocolStage {
  id: string;
  ordinal: number;
  title: string;
  description?: string;
  schedule?: StageSchedule;
}

export interface UtilitySlot {
  id: string;
  utility_uri: string;
  utility_version: number;
  title: string;
  description?: string;
  stage_id?: string;
  preset_config: Record<string, unknown>;
  telemetry_binding?: "none" | "optional_stamp";
}

export interface TableColumnField {
  id: string;
  title?: string;
  label?: string;
  description?: string;
  type_uri: string;
  type_version: number;
  required: boolean;
  nullable: boolean;
  default?: unknown;
  params: Record<string, unknown>;
  security?: { classification: "standard" | "sensitive" | "restricted"; redact_external: boolean };
}

export interface FieldUiHints {
  span?: 3 | 4 | 6 | 8 | 12;
  density?: "inline" | "compact" | "panel";
  widget?: "auto" | "pills" | "select" | "combobox";
}

export interface ScalarOrObjectVarField {
  id: string;
  kind: "scalar" | "object";
  title?: string;
  label?: string;
  description?: string;
  role?: VarRole;
  stage_id?: string;
  type_uri: string;
  type_version: number;
  required: boolean;
  nullable: boolean;
  default?: unknown;
  params: Record<string, unknown>;
  security?: { classification: "standard" | "sensitive" | "restricted"; redact_external: boolean };
  ui?: FieldUiHints;
}

export interface TableVarField {
  id: string;
  kind: "table";
  title?: string;
  label?: string;
  description?: string;
  role?: VarRole;
  stage_id?: string;
  type_uri: "airalogy.core/table";
  type_version: number;
  required: boolean;
  nullable: boolean;
  row_id_field: "_row_id";
  min_rows?: number;
  max_rows?: number;
  params: Record<string, unknown>;
  columns: TableColumnField[];
  security?: { classification: "standard" | "sensitive" | "restricted"; redact_external: boolean };
}

export type VarField = ScalarOrObjectVarField | TableVarField;

export interface StepField {
  id: string;
  stage_id?: string;
  parent_id?: string | null;
  ordinal: number;
  title: string;
  checkable: boolean;
  required_check: boolean;
  allow_annotation: boolean;
  heading_level?: number | null;
  source_syntax?: "heading" | "inline_directive";
}

export interface CheckField {
  id: string;
  stage_id?: string;
  title: string;
  required: boolean;
  guard?: { condition: import("./expr.js").ExprNode; message: string };
  allow_annotation: boolean;
}

export interface ExtensionBlockField {
  id: string;
  block_uri: string;
  block_version: number;
  payload: Record<string, unknown>;
}

export interface ProtocolIrDocument {
  ir_version: "1.0" | "2.0";
  protocol: {
    id: string;
    version: string;
    kind: string;
    title: string;
    description?: string;
    authors?: Array<{ name: string; email?: string; orcid?: string }>;
    license?: string;
  };
  stages?: ProtocolStage[];
  requires: {
    engine: string;
    types: Array<{ type_uri: string; version_range: string }>;
    blocks: Array<{ block_uri: string; version_range: string }>;
    utilities?: Array<{ utility_uri: string; version_range: string }>;
    capabilities: string[];
    runtime_profiles: Record<string, Record<string, unknown>>;
  };
  document: {
    blocks: Array<Record<string, unknown>>;
  };
  fields: {
    vars: VarField[];
    steps: StepField[];
    checks: CheckField[];
    extension_blocks: ExtensionBlockField[];
    utilities?: UtilitySlot[];
  };
  assigners: {
    nodes: Array<Record<string, unknown>>;
    edges: Array<{ source: string; target: string; assigner_id: string }>;
    topological_order: string[];
  };
  exports: Record<string, unknown>;
  ir_digest: string;
}

export interface StageSealState {
  status: "pending" | "active" | "sealed";
  stage_digest?: string | null;
  sealed_at?: string | null;
  sealed_by?: string | null;
  scheduled_due_at?: string | null;
  window_start_at?: string | null;
  window_end_at?: string | null;
}

export interface TelemetryEntry {
  id: string;
  utility_uri: string;
  stage_id?: string | null;
  label: string;
  payload: Record<string, unknown>;
  recorded_at: string;
}

export interface RecordEnvelopeDocument {
  envelope_version: 1 | 2;
  record_id: string;
  revision: number;
  lifecycle_state: LifecycleState;
  capture_mode?: CaptureMode;
  performed_at?: string | null;
  stage_states?: Record<string, StageSealState>;
  telemetry?: TelemetryEntry[];
  protocol_ref: {
    id: string;
    version: string;
    ir_digest: string;
  };
  data: Record<string, unknown>;
  steps: Record<string, { checked: boolean | null; annotation?: string | null; completed_at?: string | null; completed_by?: string | null }>;
  checks: Record<string, { checked: boolean | null; annotation?: string | null; checked_at?: string | null }>;
  derived: Record<string, unknown>;
  extension_data: Record<string, Record<string, unknown>>;
  provenance: Record<string, Record<string, unknown>>;
  artifacts: Array<{ artifact_id: string; sha256: string; media_type: string; size_bytes: number; filename: string }>;
  audit: {
    parent_revision_digest: string | null;
    created_at: string;
    created_by: string;
    source_channel: "web" | "mcp" | "cli" | "import";
    operation_id?: string | null;
    comment?: string | null;
  };
  integrity: {
    canonicalization: "rfc8785-jcs";
    content_digest: string;
    revision_digest: string;
  };
}

export interface UtilityContribution {
  utility_uri: string;
  utility_version: number;
  title: string;
  description?: string;
  icon?: string;
  category: UtilityCategory;
  entry_esm: string;
  contract: "utility-mount-v1";
  css_isolation: "scoped" | "shadow-dom";
  config_schema: Record<string, unknown>;
  telemetry_schema?: Record<string, unknown>;
  pinnable: boolean;
  multi_instance: boolean;
  topbar_pill_capable: boolean;
}

export interface CompileDiagnostic {
  severity: "error" | "warning" | "hint";
  code: string;
  path: string;
  message: string;
  suggestion?: string;
}

export interface ResolvedRefSummary {
  key: string;
  kind: "entity" | "record";
  label: string;
  code?: string;
  meta?: string;
  entity_type?: string;
  entity_type_title?: string;
  protocol_id?: string;
  protocol_title?: string;
  status?: string;
  verdict?: string;
}

/** Resolve canonical human-readable display title across IR nodes (var, column, step, check, stage, utility). */
export function resolveIrTitle(node: { title?: string | null; label?: string | null; id?: string | null }): string {
  const t = typeof node.title === "string" ? node.title.trim() : "";
  if (t) return t;
  const l = typeof node.label === "string" ? node.label.trim() : "";
  if (l) return l;
  return String(node.id ?? "");
}

export interface PluginDependencySpec {
  id: string;
  version_range: string;
  optional?: boolean;
}

export interface ExtensionPointDeclaration {
  id: string;
  title: string;
  description?: string;
  schema: Record<string, unknown>;
}

export interface ActiveExtensionEntry<TData = Record<string, unknown>> {
  point: string;
  id: string;
  plugin_id: string;
  data: TData;
}

export interface WidgetMountContext<TValue = unknown, TParams = Record<string, unknown>> {
  mode: WidgetMode;
  intent?: WidgetIntent;
  density?: WidgetDensity;
  value: TValue;
  params: TParams;
  disabled: boolean;
  readonly: boolean;
  onChange?: (next: TValue) => void;
}

export interface WidgetMountHandle<TValue = unknown, TParams = Record<string, unknown>> {
  update(nextContext: WidgetMountContext<TValue, TParams>): void;
  unmount(): void;
}
