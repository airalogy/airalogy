import { ref } from "vue";
import type { ResolvedRefSummary } from "@airalogy/spec";
import { formatFallbackText, type FallbackSpec } from "@airalogy/plugin-sdk-web";
import type { HandoffHumanContract, ProtocolSummary, PluginSummary } from "../api.js";

const STORAGE_KEY = "airalogy.showTechDetails";

function readInitialPref(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Global view-layer disclosure toggle:
 * - `false` (default): Scientist View — plain human language, zero raw UUIDs/hashes/snake_case/plugin namespaces.
 * - `true`: Technical / Audit Details — reveals protocol IDs, JCS SHA-256 digests, variable IDs, DAGs, and IR.
 */
export const showTechDetails = ref<boolean>(readInitialPref());

export function toggleTechDetails(next?: boolean): void {
  showTechDetails.value = typeof next === "boolean" ? next : !showTechDetails.value;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, showTechDetails.value ? "1" : "0");
    }
  } catch {
    // ignore storage errors in private mode / tests
  }
}

const UPPER_ACRONYMS = new Set(["qc", "pcr", "dna", "rna", "ph", "id", "csv", "ir", "ai", "uv", "llm", "mcp", "sop", "od"]);

export function humanizeIdentifier(raw: string): string {
  const leaf = raw.includes(".") ? raw.split(".").pop() ?? raw : raw;
  const cleaned = leaf.replace(/^(plugin:|airalogy:)/, "").replace(/[_-]+/g, " ").trim();
  if (!cleaned) return raw;
  return cleaned
    .split(/\s+/)
    .map((word) => {
      const low = word.toLowerCase();
      if (UPPER_ACRONYMS.has(low)) return low.toUpperCase();
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

/**
 * Strips developer/implementation parenthetical suffixes when in Scientist View
 * (e.g. "PCR Sample QC (Live expr-v1)" -> "PCR Sample QC",
 *       "Equilibration Timer (auditable JCS-sealed plugin)" -> "Equilibration Timer").
 */
export function humanizeTitle(raw: string, techMode = showTechDetails.value): string {
  const s = String(raw ?? "").trim();
  if (!s || techMode) return s;
  const stripped = s
    .replace(/\s*\((?:[^)]*(?:expr-v\d|jcs|sha-?256|var_table|file-?ref|worker|plugin|sealed|async|remote-job)[^)]*)\)\s*$/i, "")
    .trim();
  return stripped || s;
}

/**
 * Formats an IR field label/ID into readable text in Scientist View, converting bare `snake_case`
 * or `kebab-case` schema keys (e.g. `harvest_batch_code` -> `Harvest Batch Code`) when no human
 * display title was supplied, while leaving custom/multilingual titles and Technical Details intact.
 */
export function humanizeFieldLabel(raw: string, techMode = showTechDetails.value): string {
  const cleaned = humanizeTitle(raw, techMode);
  if (!cleaned || techMode) return cleaned;
  if (/^[a-z][a-z0-9]*(?:[_-][a-z0-9]+)+$/.test(cleaned)) {
    return humanizeIdentifier(cleaned);
  }
  return cleaned;
}

/** Prefer a distinguishing specimen or source label over a shared site or context value. */
export function lineageLabels(fields: Record<string, any>[], records: Record<string, any>[]) {
  const visible = fields.filter((f) => !f.security?.redact_external &&
    (!f.security?.classification || f.security.classification === "standard"));
  let fieldId: string | undefined;
  let distinct = 0;
  let longest = Infinity;
  for (const f of visible) {
    if (f.role !== "lineage" || f.type_uri !== "airalogy.core/string") continue;
    const values = new Set<string>();
    let width = 0;
    for (const r of records) {
      const value = r.data?.[f.id];
      if (typeof value !== "string" || !value.trim() || value.length > 36 || /[\r\n]/.test(value)) {
        values.clear();
        break;
      }
      width = Math.max(width, value.length);
      values.add(value.trim());
    }
    if (values.size && (values.size > distinct || (values.size === distinct && width < longest))) {
      fieldId = f.id;
      distinct = values.size;
      longest = width;
    }
  }
  // A repeated label can still identify different rows of a source register.
  const index = fieldId && distinct < records.length ? visible.find((f) =>
    f.role === "input" && f.type_uri === "airalogy.core/integer" &&
    records.every((r) => Number.isInteger(r.data?.[f.id])) &&
    new Set(records.map((r) => r.data[f.id])).size === records.length) : undefined;
  return {
    fieldId,
    title(data: Record<string, unknown>): string | undefined {
      if (!fieldId || !data[fieldId]) return undefined;
      return String(data[fieldId]).trim() + (index ? ` · ${index.label ?? index.id} ${data[index.id]}` : "");
    },
  };
}

/** Formats raw record IDs into compact Scientist View labels. */
export function humanizeRecordLabel(raw?: string | null, techMode = showTechDetails.value): string {
  const s = String(raw ?? "").trim();
  if (!s) return "Untitled run";
  if (techMode) return s;
  if (/^rec_[a-z0-9]{10,}$/i.test(s)) {
    return `Run #${s.slice(-6)}`;
  }
  return s;
}

/**
 * Removes raw RPC/compiler suffixes from approval preview summaries in Scientist View.
 */
export function humanizeApprovalSummary(raw?: string | null, techMode = showTechDetails.value): string {
  const s = String(raw ?? "").trim();
  if (!s) return "Pending write confirmation";
  if (techMode) return s;
  let out = s.replace(/\s*\(static compile passed[^)]*\)/gi, "").trim();
  const scrubOpaqueIds = (text: string): string =>
    text
      .replace(/\bbound digest\b/gi, "verified snapshot")
      .replace(/\bvoucher:[a-z0-9_:-]+\b/gi, "External Pass")
      .replace(/\brec_([a-z0-9]{10,})\b/gi, (_, id: string) => `Run #${id.slice(-6)}`)
      .replace(/\bop_([a-z0-9]{10,})\b/gi, (_, id: string) => `Request #${id.slice(-4)}`)
      .replace(/\bsnp_([a-z0-9]{10,})\b/gi, (_, id: string) => `Snapshot #${id.slice(-4)}`)
      .replace(/\brun_([a-z0-9]{10,})\b/gi, (_, id: string) => `Run #${id.slice(-4)}`)
      .replace(/\bclaim_([a-z0-9]{10,})\b/gi, (_, id: string) => `Claim #${id.slice(-4)}`)
      .replace(/\busr_([a-z0-9]{8,})\b/gi, (_, id: string) => `Member #${id.slice(-4)}`)
      .replace(/\bprj_([a-z0-9]{10,})\b/gi, (_, id: string) => `Project #${id.slice(-4)}`);

  const directMatch =
    /^(?:Direct execution|Preview|Verified auto-commit)\s*:\s*([a-z0-9_]+\.[a-z0-9_]+)(?:\s*[·—-]\s*(.*))?$/i.exec(out);
  if (directMatch?.[1]) {
    const base = humanizeEventType(directMatch[1]);
    const tail = directMatch[2]?.trim();
    return tail ? `${base} — ${scrubOpaqueIds(tail)}` : base;
  }
  const previewMatch = /^Preview\s+([a-z0-9_]+\.[a-z0-9_]+)$/i.exec(out);
  if (previewMatch?.[1]) {
    return humanizeEventType(previewMatch[1]);
  }
  out = scrubOpaqueIds(out);
  return out || s;
}

const EVENT_TYPE_LABELS: Record<string, string> = {
  "capabilities.handoff_issued": "External Pass Created",
  "capabilities.jit_issued": "Temporary Access Granted",
  "projects.governance_updated": "Permissions Updated",
  "projects.principal_upserted": "Member or Agent Updated",
  "projects.principal_removed": "Member or Agent Removed",
  "projects.created": "Project Created",
  "project.created": "Project Created",
  "org.create_project": "Create Project",
  "finance.submit": "Submit Expense",
  "finance.approve": "Approve Expense",
  "finance.propose_fund": "Propose Fund",
  "protocols.published": "Protocol Published",
  "protocol.published": "Protocol Published",
  "records.batch_imported": "Records Saved",
  "record.batch_imported": "Records Saved",
  "records.revised": "Record Updated",
  "record.revised": "Record Updated",
  "records.snapshot_created": "Snapshot Frozen",
  "record.snapshot_created": "Snapshot Frozen",
  "tokens.created": "Access Key Created",
  "token.created": "Access Key Created",
  "tokens.revoked": "Access Key Revoked",
  "token.revoked": "Access Key Revoked",
  "approvals.approved": "Request Approved",
  "approval.approved": "Request Approved",
  "approvals.rejected": "Request Rejected",
  "approval.rejected": "Request Rejected",
  "approvals.executed": "Request Executed",
  "approval.executed": "Request Executed",
};

export function humanizeEventType(eventType: string): string {
  const clean = String(eventType ?? "").trim();
  if (EVENT_TYPE_LABELS[clean]) return EVENT_TYPE_LABELS[clean]!;
  const leaf = clean.includes(".") ? clean.split(".").pop() ?? clean : clean;
  return humanizeIdentifier(leaf);
}

const CORE_DOMAIN_LABELS: Record<string, string> = {
  org: "Workspace",
  protocols: "Protocols",
  records: "Lab Records",
  approvals: "Approvals",
  tokens: "Access Keys",
  plugins: "Plugin manager",
  jobs: "Background Tasks",
};

export function humanizeDomain(domain: string, plugins?: PluginSummary[]): string {
  const clean = domain.replace(/^plugin:/, "").trim();
  if (CORE_DOMAIN_LABELS[clean]) return CORE_DOMAIN_LABELS[clean]!;
  if (plugins?.length) {
    const matched = plugins.find((p) => p.id === clean);
    if (matched?.name) {
      return matched.name
        .replace(/\s*\([^)]*\)\s*/g, " ")
        .replace(/\s+(?:Plugin|Integration)$/i, "")
        .trim();
    }
  }
  return humanizeIdentifier(clean);
}

const CORE_MODULE_DESCRIPTIONS: Record<string, string> = {
  project_protocols: "Lab guides, interactive runs & results",
  project_records: "Data spreadsheets, history & snapshots",
  project_tools: "Active benchtop instruments, shortcuts & usage log",
};

export function humanizeModuleSubtitle(
  menuId: string,
  pluginId: string,
  plugins?: PluginSummary[],
): string {
  if (CORE_MODULE_DESCRIPTIONS[menuId]) return CORE_MODULE_DESCRIPTIONS[menuId]!;
  const CURATED_SUBTITLES: Record<string, string> = {
    project_analysis: "Statistical reports linked to frozen record snapshots",
    project_knowledge: "SOP troubleshooting notes, protocols & lab references",
    project_meetings: "Group meeting notes, decisions & slide attachments",
    project_inventory: "Reagent lots, storage locations, reservations & transfers",
    project_finance: "Research funds, reimbursements, approvals & reconciliation",
    project_workflows: "Multi-step SOP pipelines, conditional branches & run tracking",
    acme_ph_calibrations: "2-point buffer slope logs for benchtop pH meters",
    project_legacy_import: "Convert v0.6 archives into native Airalogy 2.0 protocols",
  };
  if (CURATED_SUBTITLES[menuId]) return CURATED_SUBTITLES[menuId]!;
  const matched = plugins?.find((p) => p.id === pluginId);
  if (matched?.description) {
    const cleaned = matched.description
      .replace(/\s*\([^)]*schema[^)]*\)/gi, "")
      .replace(/\bplugin_[a-z0-9_]+\b/gi, "isolated storage")
      .split(/[.;]/)[0]
      ?.trim() ?? matched.description;
    return cleaned.length > 64 ? `${cleaned.slice(0, 63)}…` : cleaned;
  }
  return "Enabled project workspace module";
}

const ACTOR_LABELS: Record<string, string> = {
  user_lab_admin: "Lab Admin",
  "admin@demo.lab": "Lab Admin",
  user_lab_viewer: "Lab Viewer",
  "viewer@demo.lab": "Lab Viewer",
  system: "System",
  anonymous: "Guest Researcher",
};

export function humanizeActor(actorId?: string, techMode = showTechDetails.value): string {
  const raw = String(actorId ?? "").trim();
  if (!raw) return "—";
  if (techMode) return raw;
  if (ACTOR_LABELS[raw]) return ACTOR_LABELS[raw]!;
  if (raw.startsWith("user_")) return humanizeIdentifier(raw.slice(5));
  if (/^usr_[a-z0-9]{8,}$/i.test(raw)) return `Member #${raw.slice(-4)}`;
  if (/^voucher:/i.test(raw) || /^tok_[a-z0-9]{8,}$/i.test(raw)) return "External Pass";
  if (/^(?:agent:|agt_)/i.test(raw)) return "AI Agent";
  return raw;
}

export function humanizeApprovalStatus(status?: string): string {
  switch (status) {
    case "pending_approval":
      return "Pending Review";
    case "approved":
      return "Approved";
    case "executed":
      return "Executed";
    case "rejected":
      return "Rejected";
    case "failed":
      return "Failed";
    default:
      return humanizeIdentifier(String(status ?? ""));
  }
}

export function humanizeRiskLevel(risk?: string): string {
  switch (risk) {
    case "high":
      return "High Impact";
    case "medium":
      return "Standard Review";
    case "low":
      return "Low Impact";
    default:
      return humanizeIdentifier(String(risk ?? "standard"));
  }
}

export type ApprovalPolicyLevel = "none" | "low" | "medium" | "high";
export type ProjectVisibilityLevel = "open" | "restricted";

export interface PolicyOptionItem<T extends string = string> {
  value: T;
  label: string;
  subtitle: string;
}

export const PROJECT_VISIBILITY_OPTIONS: PolicyOptionItem<ProjectVisibilityLevel>[] = [
  {
    value: "open",
    label: "Open to Lab",
    subtitle: "All workspace members can view this project and submit work under its approval policy",
  },
  {
    value: "restricted",
    label: "Private (Invited Only)",
    subtitle: "Visible only to project members, assigned agents, and active external passes",
  },
];

export const APPROVAL_POLICY_OPTIONS: PolicyOptionItem<ApprovalPolicyLevel>[] = [
  {
    value: "none",
    label: "Strict — Review All Changes",
    subtitle: "Every record, protocol, or setting update waits in Approval Inbox before applying",
  },
  {
    value: "low",
    label: "Guarded — Review SOPs & Records",
    subtitle: "Minor prep & snapshots save directly; protocols and lab records require approval",
  },
  {
    value: "medium",
    label: "Standard — Recommended",
    subtitle: "Routine lab records and protocols save directly; high-impact actions require approval",
  },
  {
    value: "high",
    label: "Autonomous — Direct Execution",
    subtitle: "Authorized members and AI agents execute directly without waiting for review",
  },
];

export interface ApprovalPolicyPreviewRow {
  area: string;
  examples: string;
  mode: "direct" | "approval";
  label: string;
}

export function getApprovalPolicyMatrix(ceiling?: string): ApprovalPolicyPreviewRow[] {
  const level = (ceiling ?? "medium") as ApprovalPolicyLevel;
  const allowLow = level === "low" || level === "medium" || level === "high";
  const allowMedium = level === "medium" || level === "high";
  const allowHigh = level === "high";
  return [
    {
      area: "Prep & Snapshots",
      examples: "Drafts, snapshots, calendar runs",
      mode: allowLow ? "direct" : "approval",
      label: allowLow ? "Direct" : "Needs approval",
    },
    {
      area: "Protocols & Records",
      examples: "Lab runs, edits, publishing SOPs",
      mode: allowMedium ? "direct" : "approval",
      label: allowMedium ? "Direct" : "Needs approval",
    },
    {
      area: "High-Impact Changes",
      examples: "Finance, destructive or sensitive ops",
      mode: allowHigh ? "direct" : "approval",
      label: allowHigh ? "Direct" : "Needs approval",
    },
  ];
}

export function humanizeVisibility(visibility?: string): string {
  return visibility === "restricted" ? "Private" : "Open to Lab";
}

export function humanizeRiskCeiling(ceiling?: string): string {
  switch (ceiling) {
    case "none":
      return "Strict Review";
    case "low":
      return "Guarded";
    case "medium":
      return "Standard";
    case "high":
      return "Autonomous";
    default:
      return "Standard";
  }
}

export function humanizePrincipalKind(kind?: string): string {
  switch (kind) {
    case "human":
      return "Lab Member";
    case "external_agent":
      return "External AI Agent";
    case "in_container_agent":
      return "Workspace AI Agent";
    case "instrument":
      return "Lab Instrument";
    case "handoff_guest":
      return "External Guest";
    default:
      return humanizeIdentifier(String(kind ?? "member"));
  }
}

export function humanizeStewardshipRole(stewardship?: string): string {
  return stewardship === "steward" ? "Manager" : "Member";
}

export function humanizeVoucherKind(kind?: string): string {
  switch (kind) {
    case "handoff":
      return "External Pass";
    case "agent_principal":
      return "Agent / Instrument Key";
    case "jit":
      return "Short-Lived Key";
    case "api_token":
    default:
      return "Access Key";
  }
}

export function humanizeHandoffPreset(preset?: string): string {
  switch (preset) {
    case "blind_sample_run":
      return "Blind Sample Submission";
    case "co_author_propose":
      return "Collaborator Proposal";
    case "peer_review_readonly":
      return "Read-Only Review";
    default:
      return "Custom External Pass";
  }
}

export function humanizeExpiry(iso?: string | null): string {
  if (!iso) return "No expiration";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffMs = ts - Date.now();
  if (diffMs <= 0) return "Expired";
  const hours = Math.round(diffMs / 3_600_000);
  if (hours < 2) {
    const mins = Math.max(1, Math.round(diffMs / 60_000));
    return `Expires in ${mins}m`;
  }
  if (hours < 48) return `Expires in ${hours}h`;
  const days = Math.round(hours / 24);
  return `Expires in ${days}d`;
}

const ESCALATION_REASON_LABELS: Record<string, string> = {
  exceeds_direct_risk_ceiling: "Exceeds project auto-save threshold",
  risk_exceeds_ceiling: "Exceeds project auto-save threshold",
  write_review_policy: "Caller policy requires human review",
  write_review: "Caller policy requires human review",
  manual_review_required: "Project policy requires manual approval",
  unattested_high_risk: "High-impact action requires manager sign-off",
  validation_warning: "Record has validation warnings to verify",
  anomalous_measurement: "Out-of-range reading flagged for verification",
  cross_lineage_required: "Independent reviewer required",
  missing_required_fields: "Missing required fields",
};

export function humanizeEscalationReason(reason: string, techMode = showTechDetails.value): string {
  const clean = String(reason ?? "").trim();
  if (!clean || techMode) return clean;
  if (ESCALATION_REASON_LABELS[clean]) return ESCALATION_REASON_LABELS[clean]!;
  if (clean.includes(":")) {
    const [prefix, rest] = clean.split(":", 2);
    const mapped = ESCALATION_REASON_LABELS[prefix?.trim() ?? ""];
    const trimmedRest = rest?.trim() ?? "";
    if (mapped && trimmedRest) {
      const cmp = /^([a-z]+)>([a-z]+)$/i.exec(trimmedRest);
      if (cmp?.[1] && cmp[2]) {
        const left = humanizeRiskLevel(cmp[1].toLowerCase());
        const right = cmp[2].toLowerCase() === "none" ? "No Auto-Save" : humanizeRiskLevel(cmp[2].toLowerCase());
        return `${mapped} (${left} > ${right})`;
      }
      return `${mapped} (${trimmedRest})`;
    }
  }
  return humanizeIdentifier(clean);
}

export function humanizeFieldList(
  fieldIds: string[],
  varsById: Map<string, Record<string, any>>,
  techMode = showTechDetails.value,
): string {
  return fieldIds
    .map((id) => {
      if (techMode) return id;
      const v = varsById.get(id);
      return v?.label ? humanizeTitle(String(v.label), false) : humanizeIdentifier(id);
    })
    .join(", ");
}

export function humanizeTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(11, 19);
  return d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

export function summarizePassAccess(
  grant: HandoffHumanContract | null | undefined,
  protocols: readonly Pick<ProtocolSummary, "protocol_id" | "title">[],
) {
  if (!grant) return null;
  const scope = grant.protocol_ids?.length
    ? grant.protocol_ids.map(id => protocols.find(p => p.protocol_id === id)?.title || "Selected protocol").join(", ")
    : "All protocols in this project";
  const visibility = grant.blind_isolation ? "They can see only their own submissions." : "They can view existing records.";
  let access = "They cannot view or change records.";
  if (grant.record_access === "read") {
    access = visibility + " They cannot submit or edit records.";
  } else if (["write_review", "write_direct", "write_verified"].includes(grant.record_access)) {
    const limit = grant.max_commits;
    const submit = limit == null ? "They can submit changes." : `They can make up to ${limit} submission${limit === 1 ? "" : "s"}.`;
    const review = grant.record_access === "write_review"
      ? "Your team must approve every change."
      : "Results that need review go to your inbox.";
    access = [visibility, submit, review].join(" ");
  }
  const end = new Date(grant.expires_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return { scope, access, end };
}

export const passCheckMessages = {
  scope: "Choose a protocol you can share.",
  access: "Choose a permission you can grant.",
  quota: "Check how many submissions you can allow.",
  ttl: "Choose a shorter duration.",
  isolation: "Check which records you can share.",
  delegation: "You cannot create passes for this project.",
  attenuation: "Ask a project manager to review your sharing permissions.",
};

export function humanizeDateTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace("T", " ");
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function humanizeAccessLevel(level?: string): string {
  switch (level) {
    case "none":
      return "No access";
    case "read":
      return "Read only";
    case "write_review":
      return "Submit for review";
    case "write_verified":
      return "Auto-save clean data";
    case "write_direct":
      return "Direct write";
    default:
      return humanizeIdentifier(String(level ?? ""));
  }
}

/**
 * Formats structured Airalogy field values (entity-ref, record-ref, file-ref, measure/reading,
 * DNA sequence, tabular `entity:<ns>:<id>` strings, etc.) into concise human-readable text
 * in Scientist View, preserving full technical notation when Technical Details mode is on.
 */
export function humanizeFieldValue(
  val: unknown,
  typeFallbacks: Record<string, FallbackSpec> = {},
  techMode = showTechDetails.value,
  resolvedRefs?: Record<string, ResolvedRefSummary>,
): string {
  if (val === null || val === undefined || val === "") return "—";
  if (typeof val === "boolean" && !techMode) return val ? "Yes" : "No";
  if (Array.isArray(val)) return `${val.length} ${val.length === 1 ? "row" : "rows"}`;

  if (typeof val === "string") {
    if (!techMode) {
      const trimmed = val.trim();
      const hydrated = resolvedRefs?.[trimmed];
      if (hydrated?.label) return hydrated.label;
      const entityMatch = /^entity:[^:\s]+:(.+)$/.exec(trimmed);
      if (entityMatch?.[1]) return entityMatch[1];
      const recordMatch = /^record:(.+)$/.exec(trimmed);
      if (recordMatch?.[1]) {
        const rid = recordMatch[1];
        return rid.length > 14 ? `#${rid.slice(-6)}` : rid;
      }
    }
    return val;
  }

  if (typeof val === "object") {
    const obj = val as Record<string, unknown>;
    const uri = typeof obj.type_uri === "string" ? obj.type_uri : "";

    if (!techMode) {
      if (uri === "airalogy.core/entity-ref" || typeof obj.entity_id === "string") {
        const et = typeof obj.entity_type === "string" ? obj.entity_type.trim() : "";
        const eid = typeof obj.entity_id === "string" ? obj.entity_id.trim() : "";
        const hydrated = et && eid ? resolvedRefs?.[`entity:${et}:${eid}`] : undefined;
        if (hydrated?.label) return hydrated.label;
        const label =
          (typeof obj.label === "string" && obj.label.trim()) ||
          (typeof obj.name === "string" && obj.name.trim()) ||
          (typeof obj.display_name === "string" && obj.display_name.trim()) ||
          eid;
        if (label) return label;
      }
      if (uri === "airalogy.core/record-ref" || typeof obj.record_id === "string") {
        const rid = String(obj.record_id ?? "").trim();
        const hydrated =
          rid && obj.revision != null
            ? resolvedRefs?.[`record:${rid}@v${String(obj.revision)}`] ?? resolvedRefs?.[`record:${rid}`]
            : rid
              ? resolvedRefs?.[`record:${rid}`]
              : undefined;
        if (hydrated?.label) return hydrated.label;
        const label =
          (typeof obj.label === "string" && obj.label.trim()) ||
          (typeof obj.title === "string" && obj.title.trim());
        if (label) return label;
        if (rid) {
          const rev = obj.revision != null ? ` v${String(obj.revision)}` : "";
          return `#${rid.length > 12 ? rid.slice(-6) : rid}${rev}`;
        }
      }
      if (uri === "airalogy.core/file-ref" || typeof obj.artifact_id === "string") {
        const fname = typeof obj.filename === "string" ? obj.filename.trim() : "";
        if (fname) return fname;
        const mime = typeof obj.media_type === "string" ? obj.media_type.trim() : "";
        return mime || "Attachment";
      }
      if (
        (uri === "airalogy.measure/reading" || typeof obj.value === "number") &&
        typeof obj.unit === "string" &&
        obj.unit.trim()
      ) {
        return `${String(obj.value)} ${obj.unit.trim()}`;
      }
      if (uri === "airalogy.bio/dna-sequence" && typeof obj.sequence === "string") {
        const topo = typeof obj.topology === "string" ? ` · ${obj.topology}` : "";
        return `${obj.sequence.length.toLocaleString()} bp${topo}`;
      }
      if (uri === "airalogy.code/code" && typeof obj.code === "string") {
        const lang = typeof obj.language === "string" && obj.language.trim() ? obj.language.trim() : "Code";
        const lineCount = obj.code ? obj.code.split("\n").length : 0;
        return `${lang} (${lineCount} ${lineCount === 1 ? "line" : "lines"})`;
      }
    }

    if (uri && typeFallbacks[uri]) {
      const rendered = formatFallbackText(obj, typeFallbacks[uri]);
      if (!techMode) {
        const cleanedEntity = /^entity:[^:\s]+:(.+)$/.exec(rendered.trim());
        if (cleanedEntity?.[1]) return cleanedEntity[1];
      }
      return rendered;
    }
    if (uri === "airalogy.core/file-ref") {
      return String(obj.filename ?? obj.media_type ?? "Attachment");
    }
    return JSON.stringify(obj);
  }

  return String(val);
}
