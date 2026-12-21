export type CopilotPermissionMode = "read-only" | "workspace-write" | "full-access";
export type CopilotReasoningEffort = "auto" | "off" | "low" | "high" | "max";

export type CopilotApprovalDecision = "approved" | "executed" | "rejected" | "failed" | "expired";

export interface CopilotVisualCueHint {
  kind: "highlight" | "navigate" | "suggest_values";
  tone: "info" | "warning" | "error";
  message: string;
  target_ref?: string | null;
  target_label?: string | null;
  suggested_values?: Record<string, unknown> | null;
}

export interface CopilotStageTarget {
  follow?: { run_id: string; seq: number };
  view_id: string;
  project_id?: string | null;
  protocol_id?: string | null;
  protocol_version?: string | null;
  record_id?: string | null;
  draft_id?: string | null;
  evidence_ref?: string | null;
  mode?: string | null;
  deep_link: string;
  label: string;
  cue?: CopilotVisualCueHint | null;
}

export interface CopilotApprovalPreviewRow {
  resource: string;
  action: "create" | "update" | "import" | "execute";
  count: number;
  examples: string;
}

export interface CopilotApprovalPreview {
  headline: string;
  irreversible_note?: string | null;
  bound_digest?: string | null;
  rows: CopilotApprovalPreviewRow[];
}

export interface CopilotAttachmentItem {
  artifact_id: string;
  filename: string;
  size_bytes: number;
  media_type: string;
}

export interface CopilotSkillItem {
  turn_operation?: string;
  key: string;
  id: string;
  plugin_id: string;
  plugin_name: string;
  title: string;
  summary: string;
  when_to_use?: string;
  recommended_operations?: string[];
}

export interface CopilotMentionCandidate {
  ref_id: string;
  kind: "artifact" | "mail" | "note";
  label: string;
  subtitle: string;
  media_type?: string;
  size_bytes?: number;
}

export type CopilotActionCardKind =
  | "handoff_voucher"
  | "batch_import"
  | "research_draft"
  | "extraction_proposal";

export interface CopilotActionCardPayload {
  kind: CopilotActionCardKind;
  title: string;
  payload: Record<string, unknown>;
}

export interface CopilotActivityEvent {
  source_kind?: "web" | "attachment";
  seq: number;
  timestamp: string;
  tool_name: string;
  operation_id: string;
  status: "running" | "executed" | "pending_approval" | "error";
  summary: string;
  approval_operation_id?: string | null;
  approval_preview?: CopilotApprovalPreview | null;
  stage_target?: CopilotStageTarget | null;
  draft_files?: Record<string, string> | null;
  action_card?: CopilotActionCardPayload | null;
}

export interface DetectedDriverInfo {
  plugin_id: string;
  driver_id: string;
  job_type: string;
  name: string;
  short_name: string;
  binary: string;
  env_binary_var: string;
  protocol: string;
  supports_mcp: boolean;
  priority: number;
  description: string;
  installed: boolean;
  resolved_path: string | null;
  version: string | null;
  web_console_url: string | null;
}

export interface ThreadSummaryItem {
  thread_id: string;
  project_id: string;
  title: string;
  driver_id: string;
  permission_mode: CopilotPermissionMode;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface ChatMessageItem {
  message_id: string;
  thread_id: string;
  project_id: string;
  role: "user" | "assistant";
  driver_id: string;
  model: string;
  run_id: string | null;
  status: "running" | "succeeded" | "failed" | "timed_out" | "cancelled";
  content_markdown: string;
  streaming_markdown?: string;
  thinking_preview?: string | null;
  active_tool?: string | null;
  activities: CopilotActivityEvent[];
  latest_stage_target?: CopilotStageTarget | null;
  context?: Record<string, unknown>;
  error_message?: string | null;
  duration_ms: number;
  created_by: string;
  created_at: string;
}

export interface CopilotModelItem {
  id: string;
  label?: string;
  badge?: string;
}

export interface CopilotModelGroup {
  provider_id: string;
  provider_title: string;
  models: CopilotModelItem[];
}

export interface CopilotGatewayProvider {
  backend_id: string;
  title: string;
  category?: "vendor_api" | "gateway_sidecar" | "custom";
  ready: boolean;
  active: boolean;
  default_model?: string;
  plugin_id?: string | null;
  route_hash?: string;
}

export interface CopilotQuickConnectProvider {
  backend_id: string;
  title: string;
  plugin_id: string | null;
  operation: string;
  docs_url: string | null;
  route_hash: string;
  default_model: string;
  catalog_models: Array<{ id: string; label: string; badge?: string }>;
}

export type ResearchAction = "web" | "search" | "fetch" | "ocr" | "document" | "asr" | "tts";
export interface ResearchTools {
  agent_operation?: string;
  operation: string;
  rates: Record<ResearchAction, string>;
}

export interface AgentsOverviewResponse {
  project_id: string;
  drivers: DetectedDriverInfo[];
  installed_count: number;
  project_config: {
    default_driver: string;
    permission_mode: CopilotPermissionMode;
    timeout_ms: number;
    default_model: string;
  };
  gateway_binding: {
    configured: boolean;
    backend_id?: string;
    backend_title?: string;
    source: string;
    base_url: string | null;
    default_model: string | null;
    available_models?: string[];
    model_groups?: CopilotModelGroup[];
    providers?: CopilotGatewayProvider[];
    quick_connect?: CopilotQuickConnectProvider | null;
    research_tools?: ResearchTools | null;
  };
  dsh_web_console: {
    available: boolean;
    console_url: string;
  };
}

export interface CopilotSlashCommand {
  command: string;
  label: string;
  description: string;
  prompt: string;
  icon: "compass" | "eye" | "file" | "table" | "shield" | "chart" | "upload";
}

export interface ThreadDateGroup {
  key: "today" | "yesterday" | "week" | "older";
  label: string;
  items: ThreadSummaryItem[];
}

export interface TurnNavigatorItem {
  index: number;
  messageId: string;
  promptPreview: string;
  responsePreview: string;
  running: boolean;
}

export const COPILOT_SLASH_COMMANDS: CopilotSlashCommand[] = [
  {
    command: "/trends",
    label: "Cross-Study Trends",
    description: "Query cross-project records warehouse, build a Gate-by-Gate table and SVG trend chart",
    prompt:
      "Query org.query_records_warehouse across authorized projects in this organization, evaluate key metrics against release criteria in a Gate-by-Gate Markdown table, cite exact protocol_id and record_id references inline, and render a clean Tufte-style inline ```svg trend chart.",
    icon: "chart",
  },
  {
    command: "/ingest",
    label: "Structure Attached Files",
    description: "Parse staged benchtop files in inputs/artifacts/ and propose structured records for approval",
    prompt:
      "Inspect all attached benchtop files staged under inputs/artifacts/, map columns and units to the matching project protocol, summarize any anomalies, and prepare a guarded batch import or protocol update for approval.",
    icon: "upload",
  },
  {
    command: "/protocols",
    label: "Browse Protocols",
    description: "List published AIMD protocols and open the primary SOP structure",
    prompt: "List all published protocols in the current project and open the primary protocol to explain its variables and steps.",
    icon: "file",
  },
  {
    command: "/records",
    label: "Review Lab Records",
    description: "Inspect recent experimental runs, key measurements, and QC status",
    prompt: "Retrieve the latest lab records in this project and summarize key measurements, QC status, and any anomalies.",
    icon: "table",
  },
  {
    command: "/inspect",
    label: "Inspect Current View",
    description: "Use Visual Lens to check active fields and highlight required or flagged items",
    prompt: "Inspect the current workspace page via Visual Lens and highlight any required fields, validation warnings, or notable elements.",
    icon: "eye",
  },
  {
    command: "/draft",
    label: "Draft New Protocol",
    description: "Author an AIMD 2.0 + TOML SOP draft and queue it in Approval Inbox",
    prompt: "Draft a standard PCR amplification QC protocol with reaction temperature, cycle count variables, and QC checks, then submit it to the Approval Inbox for review.",
    icon: "compass",
  },
  {
    command: "/approvals",
    label: "Audit Pending Approvals",
    description: "Review queued write operations in Approval Inbox and assess impact",
    prompt: "Check the current Approval Inbox queue and summarize pending write operations, potential risks, and recommended actions.",
    icon: "shield",
  },
];

const TOOL_LABELS: Record<string, { verb: string; category: "protocol" | "record" | "visual" | "approval" | "search" | "tool" }> = {
  protocols__list: { verb: "List protocols", category: "protocol" },
  protocols__get: { verb: "Read protocol", category: "protocol" },
  protocols__publish: { verb: "Publish protocol", category: "protocol" },
  protocols__compile: { verb: "Compile AIMD", category: "protocol" },
  records__list: { verb: "List records", category: "record" },
  records__get: { verb: "Read record", category: "record" },
  records__create: { verb: "Create record", category: "record" },
  records__submit: { verb: "Submit record", category: "record" },
  records__diff: { verb: "Diff records", category: "record" },
  ui__capture: { verb: "Capture visual context", category: "visual" },
  ui__highlight: { verb: "Highlight UI element", category: "visual" },
  ui__navigate: { verb: "Navigate workspace", category: "visual" },
  ui__suggest_values: { verb: "Suggest field values", category: "visual" },
  org__find_project: { verb: "Search projects", category: "search" },
  org__query_records_warehouse: { verb: "Query cross-study warehouse", category: "record" },
  analysis__save_report: { verb: "Save analysis report", category: "record" },
  analysis__list_reports: { verb: "List analysis reports", category: "record" },
  knowledge__add_note: { verb: "Save knowledge note", category: "protocol" },
  knowledge__search: { verb: "Search knowledge base", category: "search" },
  knowledge__capture_scratch: { verb: "Capture scratch jot", category: "protocol" },
  knowledge__promote_scratch: { verb: "Promote scratch note", category: "protocol" },
  artifacts__list: { verb: "List project artifacts", category: "search" },
  artifacts__get_meta: { verb: "Read artifact metadata", category: "search" },
  artifacts__inspect: { verb: "Inspect project artifact", category: "visual" },
  files__list: { verb: "Browse project files", category: "search" },
  files__stage_extraction: { verb: "Stage extraction proposal", category: "record" },
  correspondence__list_threads: { verb: "List mail threads", category: "search" },
  correspondence__get_thread: { verb: "Read mail thread", category: "search" },
  correspondence__draft_reply: { verb: "Draft correspondence", category: "tool" },
  correspondence__send_message: { verb: "Send correspondence", category: "approval" },
  llm__inspect_artifact: { verb: "Transcribe artifact (vision)", category: "visual" },
  approvals__list: { verb: "Check approval inbox", category: "approval" },
  approvals__refresh_preview: { verb: "Refresh expired preview", category: "approval" },
  find_tools: { verb: "Discover tools", category: "search" },
  get_container_context: { verb: "Load container skills", category: "search" },
  run_code: { verb: "Run sandbox script", category: "tool" },
};

export function describeToolActivity(toolName: string): {
  verb: string;
  category: "protocol" | "record" | "visual" | "approval" | "search" | "tool";
} {
  const normalized = toolName.trim().replace(/\./g, "__");
  const known = TOOL_LABELS[normalized];
  if (known) return known;
  if (normalized.includes("protocol")) return { verb: formatRawToolName(toolName), category: "protocol" };
  if (normalized.includes("record") || normalized.includes("snapshot")) return { verb: formatRawToolName(toolName), category: "record" };
  if (normalized.startsWith("ui__") || normalized.includes("visual")) return { verb: formatRawToolName(toolName), category: "visual" };
  if (normalized.includes("approv")) return { verb: formatRawToolName(toolName), category: "approval" };
  if (normalized.includes("search") || normalized.includes("list") || normalized.includes("find")) {
    return { verb: formatRawToolName(toolName), category: "search" };
  }
  return { verb: formatRawToolName(toolName), category: "tool" };
}

function formatRawToolName(toolName: string): string {
  return toolName
    .replace(/__/g, " · ")
    .replace(/_/g, " ")
    .trim();
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDurationCompact(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export function formatClockTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatRelativeCompactTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const diffMs = Date.now() - d.getTime();
  if (diffMs < 60_000) return "now";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function groupThreadsByDate(threads: ThreadSummaryItem[]): ThreadDateGroup[] {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const startOfWeek = startOfToday - 6 * 86_400_000;

  const buckets: Record<ThreadDateGroup["key"], ThreadSummaryItem[]> = {
    today: [],
    yesterday: [],
    week: [],
    older: [],
  };

  for (const thr of threads) {
    const ts = new Date(thr.updated_at || thr.created_at).getTime();
    if (Number.isNaN(ts) || ts >= startOfToday) {
      buckets.today.push(thr);
    } else if (ts >= startOfYesterday) {
      buckets.yesterday.push(thr);
    } else if (ts >= startOfWeek) {
      buckets.week.push(thr);
    } else {
      buckets.older.push(thr);
    }
  }

  const ordered: Array<{ key: ThreadDateGroup["key"]; label: string }> = [
    { key: "today", label: "Today" },
    { key: "yesterday", label: "Yesterday" },
    { key: "week", label: "Last 7 days" },
    { key: "older", label: "Older" },
  ];

  return ordered
    .filter((entry) => buckets[entry.key].length > 0)
    .map((entry) => ({
      key: entry.key,
      label: entry.label,
      items: buckets[entry.key],
    }));
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof document !== "undefined") {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    }
  } catch {
    // Ignore
  }
  return false;
}
