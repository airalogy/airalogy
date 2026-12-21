<script setup lang="ts">
import { choiceFilter, matchesServiceKey } from "@airalogy/plugin-sdk-web";
import ServiceKeyInput from "./ServiceKeyInput.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  ArrowDown,
  ArrowUpRight,
  BookOpen,
  BookmarkPlus,
  Bot,
  Check,
  ChevronDown,
  Columns2,
  Compass,
  Copy,
  CornerUpLeft,
  Database,
  Eye,
  EyeOff,
  FileCode2,
  FileSpreadsheet,
  FlaskConical,
  History,
  KeyRound,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  PanelLeftOpen,
  PanelRightOpen,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  TrendingUp,
  Square,
  Volume2,
  X,
} from "@lucide/vue";
import {
  decideApproval,
  fetchApprovals,
  fetchArtifactMeta,
  fetchContainerContext,
  invokeCommand,
  uploadArtifactApi,
  type PluginSummary,
  type ProtocolSummary,
} from "../api.js";
import { extractSanitizedSvgFigures } from "../utils/sanitizeSvg.js";
import {
  draftScope,
  draftTitle,
  upsertExternalProtocolDraft,
} from "../composables/useProtocolDrafts.js";
import "../styles/copilot.css";
import CopilotApprovalCard from "./copilot/CopilotApprovalCard.vue";
import CopilotBatchImportCard from "./copilot/CopilotBatchImportCard.vue";
import { useReplySpeech } from "./copilot/useReplySpeech.js";
import CopilotComposer from "./copilot/CopilotComposer.vue";
import CopilotExtractionCard from "./copilot/CopilotExtractionCard.vue";
import CopilotHandoffVoucherCard from "./copilot/CopilotHandoffVoucherCard.vue";
import CopilotMarkdown from "./copilot/CopilotMarkdown.vue";
import CopilotProcessGroup from "./copilot/CopilotProcessGroup.vue";
import CopilotProtocolDraftCard, {
  extractProtocolDraftFromMessage,
  extractStreamingProtocolDraft,
  type ExtractedProtocolDraft,
} from "./copilot/CopilotProtocolDraftCard.vue";
import CopilotResearchDraftCard from "./copilot/CopilotResearchDraftCard.vue";
import CopilotThreadSidebar from "./copilot/CopilotThreadSidebar.vue";
import CopilotTurnRail from "./copilot/CopilotTurnRail.vue";
import { vCopilotPopover } from "./copilot/popover.js";
import {
  copyTextToClipboard,
  formatBytesCompact,
  formatClockTime,
  formatDurationCompact,
  formatRelativeCompactTime,
  groupThreadsByDate,
  type AgentsOverviewResponse,
  type ChatMessageItem,
  type CopilotActivityEvent,
  type CopilotApprovalDecision,
  type CopilotAttachmentItem,
  type CopilotMentionCandidate,
  type CopilotPermissionMode,
  type CopilotReasoningEffort,
  type CopilotSkillItem,
  type CopilotStageTarget,
  type CopilotVisualCueHint,
  type DetectedDriverInfo,
  type ThreadSummaryItem,
  type TurnNavigatorItem,
} from "./copilot/types.js";

export type {
  CopilotActivityEvent,
  CopilotStageTarget,
  CopilotVisualCueHint,
  DetectedDriverInfo,
};

const props = defineProps<{
  layoutMode: "center" | "docked";
  orgId: string;
  allowResearch?: boolean;
  canManageAi?: boolean;
  userId?: string;
  projectId: string;
  projectName: string;
  activeStageView: string;
  protocols: ProtocolSummary[];
  plugins: PluginSummary[];
  followStageEnabled: boolean;
  humanFocus?: import("../utils/followTargets.js").HumanFocus;
  approvalsSyncVersion?: number;
  gatewaySyncVersion?: number;
  queuedPrompt?: {
    id: number;
    text: string;
    autoSend?: boolean;
    artifactIds?: string[];
    refs?: string[];
  } | null;
}>();

const emit = defineEmits<{
  (e: "update:followStageEnabled", val: boolean): void;
  (e: "stageTarget", target: CopilotStageTarget, source: "auto" | "manual"): void;
  (e: "expandCenter"): void;
  (e: "dockSide"): void;
  (e: "closeDock"): void;
  (e: "openGatewayConfig"): void;
  (e: "openSharing", protocolId: string | null): void;
  (e: "workspaceMutated"): void;
  (e: "runningChange", running: boolean): void;
  (e: "followRun", id: string): void;
  (e: "clearFocus"): void;
  (e: "authoringChange", authoring: boolean): void;
  (e: "queuedPromptConsumed", id: number): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const stageEl = ref<HTMLElement | null>(null);
const composerRef = ref<InstanceType<typeof CopilotComposer> | null>(null);
const messagesScrollEl = ref<HTMLElement | null>(null);

const drivers = ref<DetectedDriverInfo[]>([]);
const selectedDriverId = ref<string>("deepseek-harness");
const permissionMode = ref<CopilotPermissionMode>("workspace-write");
const selectedModel = ref<string>("");
const reasoningEffort = ref<CopilotReasoningEffort>("auto");
const quickDeepseekKey = ref<string>("");
const quickDeepseekModel = ref<string>("deepseek-flash");
const connectingDeepseek = ref<boolean>(false);
const switchingProvider = ref<boolean>(false);
const quickConnectError = ref<string>("");
const gatewayBinding = ref<AgentsOverviewResponse["gateway_binding"]>({
  configured: false,
  backend_id: "unconfigured",
  backend_title: "Unconfigured",
  source: "unconfigured",
  base_url: null,
  default_model: null,
  available_models: [],
  model_groups: [],
  providers: [],
  quick_connect: null,
});
const dshConsole = ref<{ available: boolean; console_url: string }>({
  available: false,
  console_url: "",
});

const threads = ref<ThreadSummaryItem[]>([]);
const activeThreadId = ref<string>("");
const messages = ref<ChatMessageItem[]>([]);
const activeRunId = ref<string | null>(null);
const liveStageTarget = ref<CopilotStageTarget | null>(null);

const promptInput = ref<string>("");
const researchTools = computed(() => props.allowResearch && gatewayBinding.value.configured
  ? gatewayBinding.value.research_tools : null);
const voiceScope = computed(() => JSON.stringify([
  props.orgId, props.userId, props.projectId, activeThreadId.value, researchTools.value?.operation,
]));
const { readingId, waiting: loadingSpeech, speechError, toggleReading, stopReading } =
  useReplySpeech(researchTools, () => props.orgId, voiceScope);
const attachLiveScreen = ref<boolean>(true);
const pinnedProtocolId = ref<string>("");
const skillCatalog = ref<CopilotSkillItem[]>([]);
const containerSkills = computed(() => skillCatalog.value.filter(
  sk => !sk.turn_operation || sk.turn_operation === researchTools.value?.agent_operation,
));
const selectedSkillKey = ref<string>("");
const pendingAttachments = ref<CopilotAttachmentItem[]>([]);
const uploadingAttachments = ref<boolean>(false);
const mentionCandidates = ref<CopilotMentionCandidate[]>([]);
const loadingMentions = ref<boolean>(false);
let mentionSearchTimer: ReturnType<typeof setTimeout> | null = null;
let mentionSearchSeq = 0;
const saveMenuMessageId = ref<string | null>(null);
const savingAssetMessageId = ref<string | null>(null);
const showDriverMenu = ref<boolean>(false);
const showThreadMenu = ref<boolean>(false);
const driverTrigger = ref<HTMLButtonElement | null>(null);
const threadTrigger = ref<HTMLButtonElement | null>(null);
const dockedThreadSearch = ref<string>("");
const railOpen = ref<boolean>(false);
const railUserToggled = ref<boolean>(false);
const wideColumn = ref<boolean>(false);
const loadingOverview = ref<boolean>(false);
const sending = ref<boolean>(false);
const cancelling = ref<boolean>(false);
const approvalDecisions = ref<Record<string, CopilotApprovalDecision>>({});
const decidingTicketId = ref<string | null>(null);
let lastSyncedApprovalOpsSig = "";
let approvalSyncInFlight = false;
const copiedMessageId = ref<string | null>(null);
const isNearBottom = ref<boolean>(true);
const activeTurnMessageId = ref<string | null>(null);
const liveClockNow = ref<number>(Date.now());
const runStartedAtMs = ref<number | null>(null);

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let clockTimer: ReturnType<typeof setInterval> | null = null;
let copiedMsgTimer: ReturnType<typeof setTimeout> | null = null;
let pollInFlight = false;
const processedSeqByRun = new Map<string, number>();

const pluginIconMap = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {};
  for (const p of props.plugins) {
    if (p.icon) out[p.id] = p.icon;
  }
  return out;
});

const selectedDriver = computed<DetectedDriverInfo | null>(() => {
  if (drivers.value.length === 0) return null;
  return (
    drivers.value.find((d) => d.driver_id === selectedDriverId.value) ??
    drivers.value.find((d) => d.driver_id === "deepseek-harness") ??
    drivers.value[0] ??
    null
  );
});

const activeThread = computed<ThreadSummaryItem | null>(
  () => threads.value.find((t) => t.thread_id === activeThreadId.value) ?? null,
);

const isRunning = computed<boolean>(() => Boolean(activeRunId.value) || sending.value);
const phase = computed<"hero" | "active">(() => (messages.value.length === 0 ? "hero" : "active"));

watch([activeRunId, attachLiveScreen], ([id, sharing]) => {
  emit("followRun", sharing ? id ?? "" : "");
});
onBeforeUnmount(() => emit("followRun", ""));

watch(isRunning, (val) => {
  emit("runningChange", val);
  if (val) {
    if (runStartedAtMs.value === null) runStartedAtMs.value = Date.now();
    startClockTimer();
  } else {
    runStartedAtMs.value = null;
    stopClockTimer();
  }
});

const uniqueProtocols = computed<ProtocolSummary[]>(() => {
  const seen = new Set<string>();
  const out: ProtocolSummary[] = [];
  for (const p of props.protocols) {
    if (seen.has(p.protocol_id)) continue;
    seen.add(p.protocol_id);
    out.push(p);
  }
  return out;
});

const hasAnalysisPlugin = computed<boolean>(
  () =>
    props.plugins.length === 0 ||
    props.plugins.some((p) => p.id === "airalogy.analysis" && p.enabled),
);

const hasKnowledgePlugin = computed<boolean>(
  () =>
    props.plugins.length === 0 ||
    props.plugins.some((p) => p.id === "airalogy.knowledge" && p.enabled),
);

const hasMeetingsPlugin = computed<boolean>(
  () =>
    props.plugins.length === 0 ||
    props.plugins.some((p) => p.id === "airalogy.meetings" && p.enabled),
);

const hasFilesPlugin = computed<boolean>(
  () =>
    props.plugins.length === 0 ||
    props.plugins.some((p) => p.id === "airalogy.files" && p.enabled),
);

const hasCorrespondencePlugin = computed<boolean>(
  () =>
    props.plugins.length === 0 ||
    props.plugins.some((p) => p.id === "airalogy.correspondence" && p.enabled),
);

const canSaveAssets = computed<boolean>(
  () => Boolean(props.projectId) && (hasAnalysisPlugin.value || hasKnowledgePlugin.value),
);

const filteredDockedThreads = computed(() => {
  if (!dockedThreadSearch.value.trim()) return threads.value;
  const match = choiceFilter(dockedThreadSearch.value);
  return threads.value.filter((t) => match(t.title));
});

const groupedDockedThreads = computed(() => groupThreadsByDate(filteredDockedThreads.value));

const latestAssistantMessageId = computed<string | null>(() => {
  for (let i = messages.value.length - 1; i >= 0; i--) {
    if (messages.value[i]?.role === "assistant") return messages.value[i]!.message_id;
  }
  return null;
});

const turnCount = computed<number>(
  () => messages.value.filter((m) => m.role === "user").length,
);

const turnNavigatorItems = computed<TurnNavigatorItem[]>(() => {
  const items: TurnNavigatorItem[] = [];
  let idx = 0;
  for (let i = 0; i < messages.value.length; i++) {
    const msg = messages.value[i];
    if (!msg || msg.role !== "user") continue;
    idx += 1;
    const nextAsst = messages.value[i + 1]?.role === "assistant" ? messages.value[i + 1] : null;
    const promptPreview = msg.content_markdown.replace(/\s+/g, " ").trim().slice(0, 72);
    const responsePreview = (nextAsst?.content_markdown ?? "")
      .replace(/[#>*`[\]]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
    items.push({
      index: idx,
      messageId: msg.message_id,
      promptPreview,
      responsePreview,
      running: nextAsst?.status === "running",
    });
  }
  return items;
});

const starterPrompts = [
  {
    icon: "compass" as const,
    title: "Design next study",
    subtitle: "Draft objectives, controls, and checkpoints grounded in current project records",
    prompt:
      "Review our current project records and protocols, then stage a concise study design draft for the next experimental phase with controls, variables, and expected deliverables.",
  },
  {
    icon: "flask" as const,
    title: "Draft or convert protocol",
    subtitle: "Generate AIMD 2.0 + TOML and preview live in the Protocol Editor",
    prompt:
      "Draft an executable AIMD 2.0 protocol with typed variables, units, stages, and QC checks, then open it for preview and sign-off.",
  },
  {
    icon: "eye" as const,
    title: "Delegate blind sample run",
    subtitle: "Preview a scoped, time-limited external pass before issuing a share link",
    prompt:
      "Prepare a blind sample submission pass preview for an external partner on the primary protocol (4 submissions, 48 hours, blind isolation) so I can review the boundaries before issuing.",
  },
  {
    icon: "chart" as const,
    title: "Synthesize & report",
    subtitle: "Summarize recent verified records with citations into a lab meeting draft",
    prompt:
      "Summarize recent committed records (including any anomalies or exclusions) with record references, and stage a lab meeting review draft I can inspect and save.",
  },
];

const installedDrivers = computed<DetectedDriverInfo[]>(() =>
  drivers.value.filter((d) => d.installed),
);
const uninstalledDrivers = computed<DetectedDriverInfo[]>(() =>
  drivers.value.filter((d) => !d.installed),
);

const effectiveSelectedModel = computed<string>(
  () => selectedModel.value.trim() || gatewayBinding.value.default_model?.trim() || "",
);

function formatUsageSummary(msg: ChatMessageItem): string {
  const usage = msg.context?.usage as Record<string, unknown> | undefined;
  if (!usage || typeof usage !== "object") return "";
  const inp = Number(usage.input_tokens ?? usage.inputTokens ?? 0);
  const out = Number(usage.output_tokens ?? usage.outputTokens ?? 0);
  const cached = Number(usage.cache_read_tokens ?? usage.cacheReadTokens ?? 0);
  if (!inp && !out) return "";
  const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  const cachePct = inp > 0 && cached > 0 ? ` (${Math.min(100, Math.round((cached / inp) * 100))}% cached)` : "";
  return `${fmt(inp)} in${cachePct} · ${fmt(out)} out`;
}

const quickConnectProvider = computed(() => props.canManageAi === false ? null : gatewayBinding.value.quick_connect ?? null);
const quickConnectModelChoices = computed(() => {
  const qc = quickConnectProvider.value;
  if (qc && qc.catalog_models.length > 0) return qc.catalog_models;
  return [
    { id: "deepseek-flash", label: "Flash" },
    { id: "deepseek-v4-pro", label: "V4 Pro" },
  ];
});

async function connectDeepSeekInline(verify = true) {
  const qc = quickConnectProvider.value;
  if (!qc) {
    emit("openGatewayConfig");
    return;
  }
  const key = quickDeepseekKey.value.trim();
  if (!matchesServiceKey(key, "sk-")) {
    quickConnectError.value = `Please paste your ${qc.title} API key (sk-...).`;
    return;
  }
  connectingDeepseek.value = true;
  quickConnectError.value = "";
  try {
    const chosenModel = quickDeepseekModel.value || qc.default_model || "deepseek-flash";
    await invokeCommand(qc.operation, {
      request_key: `copilot_qc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      api_key: key,
      default_model: chosenModel,
      verify,
    });
    quickDeepseekKey.value = "";
    selectedModel.value = chosenModel;
    emit(
      "notify",
      "success",
      verify
        ? `${qc.title} API verified and connected (${chosenModel}).`
        : `${qc.title} API key saved — Co-Pilot is ready.`,
    );
    emit("workspaceMutated");
    await loadAgentsOverview(true);
  } catch (err) {
    quickConnectError.value = err instanceof Error ? err.message : String(err);
  } finally {
    connectingDeepseek.value = false;
  }
}

async function switchGatewayProvider(backendId: string) {
  const clean = backendId.trim();
  if (!clean || switchingProvider.value || clean === gatewayBinding.value.backend_id) return;
  switchingProvider.value = true;
  try {
    await invokeCommand("ai_gateway.configure", {
      request_key: `rk_copilot_provider_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      active_backend: clean,
      default_model: "",
    });
    selectedModel.value = "";
    await loadAgentsOverview(true);
    emit("workspaceMutated");
    const activeTitle = gatewayBinding.value.backend_title || clean;
    const activeMod = gatewayBinding.value.default_model;
    emit(
      "notify",
      "success",
      activeMod
        ? `Switched AI provider to ${activeTitle} (${activeMod}).`
        : `Switched AI provider to ${activeTitle}.`,
    );
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    switchingProvider.value = false;
  }
}

function driverAvatar(driver: DetectedDriverInfo | null | undefined): string | null {
  if (!driver) return null;
  return pluginIconMap.value[driver.plugin_id] ?? null;
}

function driverById(driverId: string): DetectedDriverInfo | null {
  return drivers.value.find((d) => d.driver_id === driverId) ?? null;
}

function startClockTimer() {
  if (clockTimer !== null) return;
  liveClockNow.value = Date.now();
  clockTimer = setInterval(() => {
    liveClockNow.value = Date.now();
  }, 120);
}

function stopClockTimer() {
  if (clockTimer !== null) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
}

function liveElapsedLabel(msg: ChatMessageItem): string {
  const fromCreated = msg.created_at ? liveClockNow.value - new Date(msg.created_at).getTime() : 0;
  const fromStart = runStartedAtMs.value ? liveClockNow.value - runStartedAtMs.value : 0;
  const bestMs = Math.max(msg.duration_ms || 0, fromStart, fromCreated > 0 && fromCreated < 3_600_000 ? fromCreated : 0);
  if (bestMs < 200) return "0.2s";
  return formatDurationCompact(bestMs);
}

function mapTicketStatusToDecision(status: unknown): CopilotApprovalDecision | null {
  switch (String(status ?? "").toLowerCase()) {
    case "executed":
      return "executed";
    case "approved":
      return "approved";
    case "rejected":
      return "rejected";
    case "failed":
      return "failed";
    case "expired":
      return "expired";
    default:
      return null;
  }
}

function collectApprovalOperationIds(msgs: ReadonlyArray<ChatMessageItem>): string[] {
  const ids = new Set<string>();
  for (const msg of msgs) {
    for (const act of msg.activities ?? []) {
      if (act.approval_operation_id) {
        ids.add(act.approval_operation_id);
      }
    }
  }
  return [...ids].sort();
}

async function syncApprovalDecisionsForMessages(
  msgs: ReadonlyArray<ChatMessageItem>,
  force = false,
): Promise<void> {
  const opIds = collectApprovalOperationIds(msgs);
  if (opIds.length === 0) {
    lastSyncedApprovalOpsSig = "";
    return;
  }
  const sig = opIds.join(",");
  if (!force && sig === lastSyncedApprovalOpsSig) return;
  if (approvalSyncInFlight && !force) return;

  approvalSyncInFlight = true;
  try {
    const tickets = await fetchApprovals("all");
    const opIdSet = new Set(opIds);
    const next: Record<string, CopilotApprovalDecision> = { ...approvalDecisions.value };
    let changed = false;

    for (const ticket of tickets) {
      const opId = ticket.operation_id;
      if (!opId || !opIdSet.has(opId)) continue;
      const mapped = mapTicketStatusToDecision(ticket.status);
      if (mapped) {
        if (next[opId] !== mapped) {
          next[opId] = mapped;
          changed = true;
        }
      } else if (opId in next) {
        delete next[opId];
        changed = true;
      }
    }
    if (changed) {
      approvalDecisions.value = next;
    }
    lastSyncedApprovalOpsSig = sig;
  } catch {
    // non-fatal; keep existing local state if approvals endpoint is temporarily unavailable
  } finally {
    approvalSyncInFlight = false;
  }
}

function approvalActivitiesFor(msg: ChatMessageItem): CopilotActivityEvent[] {
  return (msg.activities ?? []).filter(
    (act) => act.status === "pending_approval" && Boolean(act.approval_operation_id),
  );
}

function actionCardActivitiesFor(msg: ChatMessageItem): CopilotActivityEvent[] {
  const latestByKind = new Map<string, CopilotActivityEvent>();
  for (const act of msg.activities ?? []) {
    if (act.status === "executed" && act.action_card?.kind && act.action_card.payload) {
      latestByKind.set(act.action_card.kind, act);
    }
  }
  return [...latestByKind.values()].sort((a, b) => a.seq - b.seq);
}

function hasPendingApprovalsFor(msg: ChatMessageItem): boolean {
  return approvalActivitiesFor(msg).some(
    (act) => !approvalDecisions.value[act.approval_operation_id!],
  );
}

function hasPendingProtocolPublishFor(msg: ChatMessageItem): boolean {
  if (queuedDraftMsgIds.value.has(msg.message_id)) return true;
  return (msg.activities ?? []).some(
    (act) =>
      act.operation_id === "protocols.publish" &&
      act.status === "pending_approval" &&
      Boolean(act.approval_operation_id) &&
      !approvalDecisions.value[act.approval_operation_id!],
  );
}

function messageAttachments(msg: ChatMessageItem): CopilotAttachmentItem[] {
  const raw = msg.context?.attachments;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is CopilotAttachmentItem =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as { artifact_id?: unknown }).artifact_id === "string" &&
      typeof (item as { filename?: unknown }).filename === "string",
  );
}

function messageSkillLabel(msg: ChatMessageItem): string {
  const title = msg.context?.skill_title;
  if (typeof title === "string" && title.trim()) return title.trim();
  const id = msg.context?.skill_id;
  if (typeof id === "string" && id.trim()) return id.trim();
  return "";
}

interface SourcePillItem {
  key: string;
  label: string;
  target: CopilotStageTarget | null;
}

const expandedSourceMsgIds = ref<Record<string, boolean>>({});

function toggleExpandedSources(messageId: string) {
  expandedSourceMsgIds.value = {
    ...expandedSourceMsgIds.value,
    [messageId]: !expandedSourceMsgIds.value[messageId],
  };
}

function visibleSourcesForMessage(msg: ChatMessageItem): {
  items: SourcePillItem[];
  hiddenCount: number;
  expanded: boolean;
} {
  const all = sourcesForMessage(msg);
  const limit = props.layoutMode === "docked" ? 3 : 5;
  const expanded = Boolean(expandedSourceMsgIds.value[msg.message_id]);
  if (expanded || all.length <= limit) {
    return { items: all, hiddenCount: 0, expanded };
  }
  return { items: all.slice(0, limit), hiddenCount: all.length - limit, expanded: false };
}

function sourcesForMessage(msg: ChatMessageItem): SourcePillItem[] {
  const acts = (msg.activities ?? []).filter((a) => a.status !== "error");
  if (acts.length === 0) return [];
  const buckets = new Map<string, { count: number; target: CopilotStageTarget | null; label: string }>();

  for (const act of acts) {
    const op = act.operation_id || act.tool_name;
    let key = "tool";
    let baseLabel = "Platform tools";
    if (act.source_kind) {
      key = act.source_kind;
      baseLabel = key === "web" ? "Web sources" : "Attachments";
    } else if (op === "org.query_records_warehouse") {
      key = "warehouse";
      baseLabel = "Cross-study warehouse";
    } else if (op.startsWith("protocols.")) {
      key = "protocols";
      baseLabel = "Protocols";
    } else if (op.startsWith("records.") || op.startsWith("jobs.")) {
      key = "records";
      baseLabel = "Lab records";
    } else if (op.startsWith("ui.")) {
      key = "visual";
      baseLabel = "Visual Lens";
    } else if (op === "run_code") {
      key = "sandbox";
      baseLabel = "Sandbox script";
    } else if (op === "get_container_context" || op === "find_tools") {
      key = "skills";
      baseLabel = "Container skills";
    } else {
      key = `op:${op.split(".")[0]}`;
      baseLabel = op.split(".")[0] || "Plugin";
    }

    const existing = buckets.get(key);
    if (existing) {
      existing.count += 1;
      if (act.stage_target) existing.target = act.stage_target;
    } else {
      buckets.set(key, {
        count: 1,
        target: act.stage_target ?? null,
        label: baseLabel,
      });
    }
  }

  return [...buckets.entries()].map(([key, info]) => ({
    key,
    label: info.count > 1 ? `${info.label} (${info.count})` : info.label,
    target: info.target,
  }));
}

async function loadContainerSkills() {
  try {
    const ctx = await fetchContainerContext();
    skillCatalog.value = (ctx.skills ?? []).map((s) => ({
      turn_operation: s.turn_operation,
      key: `${s.plugin_id}/${s.id}`,
      id: s.id,
      plugin_id: s.plugin_id,
      plugin_name: s.plugin_name,
      title: s.title,
      summary: s.summary,
      when_to_use: s.when_to_use,
      recommended_operations: s.recommended_operations,
    }));
  } catch {
    // Non-critical if container context endpoint is unavailable in isolated unit tests
  }
}

async function onAttachFiles(files: File[]) {
  if (!props.projectId || files.length === 0 || uploadingAttachments.value) return;
  const remaining = Math.max(0, 10 - pendingAttachments.value.length);
  if (remaining === 0) {
    emit("notify", "error", "Maximum 10 benchtop files can be attached to one message.");
    return;
  }
  const batch = files.slice(0, remaining);
  if (files.length > remaining) {
    emit("notify", "info", `Only the first ${remaining} file(s) were added (max 10 per message).`);
  }
  uploadingAttachments.value = true;
  try {
    for (const file of batch) {
      const meta = await uploadArtifactApi(file, props.orgId, props.projectId);
      if (!pendingAttachments.value.some((a) => a.artifact_id === meta.artifact_id)) {
        pendingAttachments.value = [
          ...pendingAttachments.value,
          {
            artifact_id: meta.artifact_id,
            filename: meta.filename || file.name,
            size_bytes: meta.size_bytes ?? file.size,
            media_type: meta.media_type || file.type || "application/octet-stream",
          },
        ];
      }
    }
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    uploadingAttachments.value = false;
  }
}

function onRemoveAttachment(artifactId: string) {
  pendingAttachments.value = pendingAttachments.value.filter((a) => a.artifact_id !== artifactId);
}

function onSearchMentions(query: string) {
  const pid = props.projectId;
  if (!pid) {
    mentionCandidates.value = [];
    loadingMentions.value = false;
    return;
  }
  if (mentionSearchTimer) clearTimeout(mentionSearchTimer);
  const seq = ++mentionSearchSeq;
  loadingMentions.value = true;
  mentionSearchTimer = setTimeout(async () => {
    const q = query.trim();
    const qLower = q.toLowerCase();
    try {
      const [filesRes, mailRes, notesRes] = await Promise.all([
        hasFilesPlugin.value
          ? invokeCommand<{ items?: Array<Record<string, unknown>> }>("files.list", {
              project_id: pid,
              ...(q ? { query: q } : {}),
              limit: 8,
            }).catch(() => ({ result: undefined }))
          : Promise.resolve({ result: undefined }),
        hasCorrespondencePlugin.value
          ? invokeCommand<{ items?: Array<Record<string, unknown>> }>(
              q ? "correspondence.search" : "correspondence.list_threads",
              q ? { project_id: pid, query: q, limit: 6 } : { project_id: pid, limit: 6 },
            ).catch(() => ({ result: undefined }))
          : Promise.resolve({ result: undefined }),
        hasKnowledgePlugin.value
          ? invokeCommand<{ items?: Array<Record<string, unknown>> }>("knowledge.search", {
              project_id: pid,
              maturity: "all",
              ...(q ? { query: q } : {}),
            }).catch(() => ({ result: undefined }))
          : Promise.resolve({ result: undefined }),
      ]);
      if (seq !== mentionSearchSeq) return;
      const out: CopilotMentionCandidate[] = [];
      for (const f of filesRes.result?.items ?? []) {
        const aid = String(f.artifact_id ?? "");
        const fname = String(f.filename ?? aid);
        if (!aid) continue;
        out.push({
          ref_id: aid,
          kind: "artifact",
          label: fname,
          subtitle: [
            f.source_kind ? String(f.source_kind) : "file",
            f.caption ? String(f.caption).slice(0, 60) : "",
          ]
            .filter(Boolean)
            .join(" · "),
          media_type: typeof f.media_type === "string" ? f.media_type : undefined,
          size_bytes: typeof f.size_bytes === "number" ? f.size_bytes : undefined,
        });
      }
      for (const m of mailRes.result?.items ?? []) {
        const refId = String(m.thread_id ?? m.message_id ?? "");
        const subj = String(m.subject ?? refId);
        if (!refId) continue;
        if (qLower && !subj.toLowerCase().includes(qLower) && !refId.toLowerCase().includes(qLower)) {
          continue;
        }
        const dateRaw =
          typeof m.last_message_at === "string" && m.last_message_at
            ? m.last_message_at
            : typeof m.sent_at === "string" && m.sent_at
              ? m.sent_at
              : "";
        out.push({
          ref_id: refId,
          kind: "mail",
          label: subj,
          subtitle: ["Correspondence", dateRaw ? dateRaw.slice(0, 10) : ""].filter(Boolean).join(" · "),
        });
      }
      for (const n of (notesRes.result?.items ?? []).slice(0, 6)) {
        const nid = String(n.note_id ?? n.id ?? "");
        const ntitle = String(n.title ?? nid);
        if (!nid) continue;
        out.push({
          ref_id: nid,
          kind: "note",
          label: ntitle,
          subtitle: [
            "Knowledge",
            typeof n.maturity === "string" ? n.maturity : "curated",
          ].join(" · "),
        });
      }
      mentionCandidates.value = out.slice(0, 12);
    } finally {
      if (seq === mentionSearchSeq) loadingMentions.value = false;
    }
  }, 180);
}

function onSelectMention(item: CopilotMentionCandidate) {
  if (item.kind !== "artifact") return;
  if (pendingAttachments.value.some((a) => a.artifact_id === item.ref_id)) return;
  pendingAttachments.value = [
    ...pendingAttachments.value,
    {
      artifact_id: item.ref_id,
      filename: item.label,
      size_bytes: item.size_bytes ?? 0,
      media_type: item.media_type ?? "application/octet-stream",
    },
  ];
}

onBeforeUnmount(() => {
  if (mentionSearchTimer) {
    clearTimeout(mentionSearchTimer);
    mentionSearchTimer = null;
  }
});

function extractReportTitle(markdown: string, fallback: string): string {
  const headingMatch = /^#{1,3}\s+(.+)$/m.exec(markdown);
  const raw = headingMatch?.[1]?.replace(/[*`[\]]/g, "").trim() || fallback;
  return raw.slice(0, 140) || "Co-Pilot Decision Brief";
}

function extractLinkedRefs(markdown: string): string[] {
  const refs = new Set<string>();
  const ulidMatches =
    markdown.match(/\b(?:rec|snap|snp|art|msg|thd|knw|stock|ext)_[0-9a-hjkmnp-tv-z]{26}\b/g) ?? [];
  for (const id of ulidMatches) refs.add(id);
  for (const proto of uniqueProtocols.value) {
    if (proto.protocol_id && markdown.includes(proto.protocol_id)) {
      refs.add(proto.version ? `${proto.protocol_id}@${proto.version}` : proto.protocol_id);
    }
  }
  return [...refs].slice(0, 20);
}

async function saveMessageToKnowledge(msg: ChatMessageItem) {
  if (!props.projectId || !msg.content_markdown.trim() || savingAssetMessageId.value) return;
  saveMenuMessageId.value = null;
  savingAssetMessageId.value = msg.message_id;
  try {
    const title = extractReportTitle(msg.content_markdown, activeThread.value?.title || "Co-Pilot Brief");
    const linkedRefs = extractLinkedRefs(msg.content_markdown);
    const res = await invokeCommand<{ note_id?: string }>("knowledge.add_note", {
      request_key: `copilot_note_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      project_id: props.projectId,
      title,
      body: msg.content_markdown,
      tags: ["copilot", "decision-support"],
      ...(linkedRefs.length > 0 ? { linked_refs: linkedRefs } : {}),
    });
    emit("workspaceMutated");
    if (res.status === "pending_approval") {
      emit("notify", "info", "Knowledge note submitted to Approval Inbox for review.");
    } else {
      emit("notify", "success", `Saved "${title}" to Knowledge Notes.`);
      onManualStageTarget({
        view_id: "project_knowledge",
        project_id: props.projectId,
        deep_link: `#knowledge?project=${encodeURIComponent(props.projectId)}`,
        label: "Knowledge Notes",
      });
    }
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    savingAssetMessageId.value = null;
  }
}

async function saveMessageToAnalysis(
  msg: ChatMessageItem,
  override?: { title?: string; markdown?: string; figures?: Array<{ title: string; svg: string; index: number }> },
) {
  if (!props.projectId || savingAssetMessageId.value) return;
  const markdown = (override?.markdown ?? msg.content_markdown).trim();
  if (!markdown) return;
  saveMenuMessageId.value = null;
  savingAssetMessageId.value = msg.message_id;
  try {
    const snapRes = await invokeCommand<{ items?: Array<{ snapshot_id: string }> }>(
      "records.list_snapshots",
      { project_id: props.projectId },
    );
    let snapshotId = snapRes.result?.items?.[0]?.snapshot_id ?? "";
    if (!snapshotId) {
      const targetProtoId = pinnedProtocolId.value || uniqueProtocols.value[0]?.protocol_id || "";
      if (!targetProtoId) {
        emit(
          "notify",
          "error",
          "No published protocol or record snapshot exists yet. Freeze a snapshot first or save to Knowledge Notes.",
        );
        return;
      }
      const created = await invokeCommand<{ snapshot_id?: string }>("records.create_snapshot", {
        request_key: `copilot_snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        project_id: props.projectId,
        protocol_id: targetProtoId,
      });
      if (created.status === "pending_approval" || !created.result?.snapshot_id) {
        emit(
          "notify",
          "info",
          "Snapshot creation requires approval first. Approve it in Approval Inbox, then retry Save to Analysis.",
        );
        emit("workspaceMutated");
        return;
      }
      snapshotId = created.result.snapshot_id;
    }

    const figures = override?.figures ?? extractSanitizedSvgFigures(markdown);
    const artifactIds: string[] = [];
    for (const fig of figures) {
      const slug = fig.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40) || `figure-${fig.index}`;
      const file = new File([fig.svg], `${slug}.svg`, { type: "image/svg+xml" });
      const uploaded = await uploadArtifactApi(file, props.orgId, props.projectId);
      artifactIds.push(uploaded.artifact_id);
    }

    const title = override?.title || extractReportTitle(markdown, activeThread.value?.title || "Co-Pilot Analysis Report");
    const saveRes = await invokeCommand<{ analysis_run_id?: string }>("analysis.save_report", {
      request_key: `copilot_analysis_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      project_id: props.projectId,
      snapshot_id: snapshotId,
      title,
      markdown,
      ...(artifactIds.length > 0 ? { artifact_ids: artifactIds } : {}),
    });

    emit("workspaceMutated");
    if (saveRes.status === "pending_approval") {
      emit("notify", "info", "Analysis report submitted to Approval Inbox for review.");
    } else {
      emit(
        "notify",
        "success",
        `Saved "${title}" to Analysis Reports${artifactIds.length ? ` with ${artifactIds.length} SVG figure(s)` : ""}.`,
      );
      onManualStageTarget({
        view_id: "project_analysis",
        project_id: props.projectId,
        deep_link: `#analysis?project=${encodeURIComponent(props.projectId)}`,
        label: "Analysis Reports",
      });
    }
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    savingAssetMessageId.value = null;
  }
}

function onSaveFigureToAnalysis(
  msg: ChatMessageItem,
  figure: { svg: string; title: string; index: number },
) {
  void saveMessageToAnalysis(msg, {
    title: figure.title,
    markdown: `# ${figure.title}\n\nGenerated in Airalogy Co-Pilot.\n\n\`\`\`svg\n${figure.svg}\n\`\`\``,
    figures: [figure],
  });
}

function precedingUserPromptFor(msgIndex: number): string | null {
  for (let i = msgIndex - 1; i >= 0; i--) {
    const m = messages.value[i];
    if (m?.role === "user" && m.content_markdown.trim()) {
      return m.content_markdown;
    }
  }
  return null;
}

function scrollToBottom(force = false) {
  if (!force && !isNearBottom.value) return;
  void nextTick(() => {
    const el = messagesScrollEl.value;
    if (el) {
      el.scrollTop = el.scrollHeight;
      isNearBottom.value = true;
    }
  });
}

function onMessagesScroll() {
  const el = messagesScrollEl.value;
  if (!el) return;
  const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
  isNearBottom.value = distanceToBottom <= 96;

  // Update active turn highlight for TurnNavigator
  const turns = turnNavigatorItems.value;
  if (turns.length >= 2) {
    const threshold = el.scrollTop + Math.min(180, el.clientHeight * 0.35);
    let bestId = turns[0]!.messageId;
    for (const t of turns) {
      const node = el.querySelector<HTMLElement>(`[data-turn-id="${t.messageId}"]`);
      if (node && node.offsetTop <= threshold) {
        bestId = t.messageId;
      }
    }
    activeTurnMessageId.value = bestId;
  }
}

function scrollToTurn(messageId: string) {
  const el = messagesScrollEl.value;
  if (!el) return;
  const node = el.querySelector<HTMLElement>(`[data-turn-id="${messageId}"]`);
  if (!node) return;
  activeTurnMessageId.value = messageId;
  el.scrollTo({
    top: Math.max(0, node.offsetTop - 20),
    behavior: "smooth",
  });
}

function clearPollTimer() {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function scheduleNextPoll(delayMs = 420) {
  clearPollTimer();
  if (!activeThreadId.value || !props.projectId) return;
  pollTimer = setTimeout(() => {
    void pollActiveThread();
  }, delayMs);
}

async function loadAgentsOverview(forceRefresh = false) {
  if (!props.projectId) {
    drivers.value = [];
    threads.value = [];
    messages.value = [];
    activeThreadId.value = "";
    activeRunId.value = null;
    return;
  }
  loadingOverview.value = true;
  try {
    const [ovRes, thrRes] = await Promise.all([
      invokeCommand<AgentsOverviewResponse>("agents.list", {
        project_id: props.projectId,
        refresh: forceRefresh,
      }),
      invokeCommand<{ items: ThreadSummaryItem[] }>("agents.list_threads", {
        project_id: props.projectId,
        limit: 30,
      }),
    ]);

    const ov = ovRes.result;
    if (ov) {
      drivers.value = ov.drivers ?? [];
      gatewayBinding.value = ov.gateway_binding ?? {
        configured: false,
        backend_id: "unconfigured",
        backend_title: "Unconfigured",
        source: "unconfigured",
        base_url: null,
        default_model: null,
        available_models: [],
        providers: [],
      };
      const availModels = gatewayBinding.value.available_models ?? [];
      if (
        !selectedModel.value ||
        (availModels.length > 0 && !availModels.includes(selectedModel.value))
      ) {
        selectedModel.value = gatewayBinding.value.default_model || availModels[0] || "";
      }
      dshConsole.value = ov.dsh_web_console ?? { available: false, console_url: "" };

      const cfgDriver = ov.project_config?.default_driver;
      if (cfgDriver && cfgDriver !== "auto" && drivers.value.some((d) => d.driver_id === cfgDriver)) {
        selectedDriverId.value = cfgDriver;
      } else if (drivers.value.some((d) => d.driver_id === "deepseek-harness")) {
        selectedDriverId.value = "deepseek-harness";
      } else if (drivers.value.length > 0) {
        selectedDriverId.value = drivers.value[0]!.driver_id;
      }
    }

    threads.value = thrRes.result?.items ?? [];
    if (!railUserToggled.value) {
      railOpen.value = threads.value.length > 0;
    }
    if (
      activeThreadId.value &&
      threads.value.some((t) => t.thread_id === activeThreadId.value)
    ) {
      await loadThreadDetail(activeThreadId.value, false);
    } else if (threads.value.length > 0) {
      activeThreadId.value = threads.value[0]!.thread_id;
      await loadThreadDetail(activeThreadId.value, true);
    } else {
      activeThreadId.value = "";
      messages.value = [];
      activeRunId.value = null;
    }
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    loadingOverview.value = false;
  }
}

const authoringRunIds = new Set<string>();
const draftIdByRun = new Map<string, string>();
const lastDraftSigByRun = new Map<string, string>();
let pendingAuthoringIntent = false;

const CN_AUTHOR_VERB_TO_NOUN_RE =
  /(?:\u65b0\u5efa|\u521b\u5efa|\u8d77\u8349|\u8bbe\u8ba1|\u64b0\u5199|\u7f16\u5199|\u751f\u6210|\u5199\u4e00[\u4efd\u4e2a\u7bc7]|\u505a\u4e00[\u4efd\u4e2a\u7bc7])[\s\S]{0,36}(?:protocol|aimd|sop|\u5b9e\u9a8c\u65b9\u6848|\u79d1\u7814\u65b9\u6848|\u6807\u51c6\u64cd\u4f5c\u6d41\u7a0b|\u65b9\u6848)/i;
const CN_NOUN_TO_AUTHOR_VERB_RE =
  /(?:protocol|aimd|\u5b9e\u9a8c\u65b9\u6848)[\s\S]{0,18}(?:\u600e\u4e48\u5efa|\u5982\u4f55\u65b0\u5efa|\u5e2e\u6211\u5efa|\u5e2e\u6211\u5199|\u5e2e\u6211\u8d77\u8349)/i;

function isProtocolAuthoringPrompt(promptText: string, skillKey?: string): boolean {
  if (skillKey && /protocol-authoring/i.test(skillKey)) return true;
  const p = promptText.trim();
  if (!p) return false;
  if (CN_AUTHOR_VERB_TO_NOUN_RE.test(p) || CN_NOUN_TO_AUTHOR_VERB_RE.test(p)) {
    return true;
  }
  return /\b(?:create|draft|author|write|design|build|generate)\b[^.!?\n]{0,44}\b(?:protocol|aimd|sop)\b/i.test(p);
}

function syncLiveDraftToEditor(
  runKey: string,
  files: Record<string, string>,
  shouldAutoFocus: boolean,
): CopilotStageTarget | null {
  if (!props.projectId) return null;
  const aimd = (files["protocol.aimd"] ?? "").trim();
  if (!aimd) return null;
  const toml = (files["protocol.toml"] ?? "").trim();
  const sig = `${aimd.length}:${toml.length}:${aimd.slice(0, 120)}:${aimd.slice(-120)}:${toml.slice(-120)}`;
  const scope = draftScope(props.orgId, props.projectId, props.userId);
  const stableId =
    draftIdByRun.get(runKey) ?? `copilot_${runKey.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 36)}`;
  draftIdByRun.set(runKey, stableId);

  let title = aimd.match(/^#\s+(.+)$/m)?.[1]?.trim() || "Live Draft";
  if (lastDraftSigByRun.get(runKey) !== sig) {
    lastDraftSigByRun.set(runKey, sig);
    const staged = upsertExternalProtocolDraft(scope, files, { draftId: stableId });
    title = draftTitle(staged);
  }

  const target: CopilotStageTarget = {
    view_id: "project_protocols",
    project_id: props.projectId,
    draft_id: stableId,
    mode: "author",
    deep_link: `#protocols?project=${encodeURIComponent(props.projectId)}&mode=author`,
    label: `Protocol Editor · ${title}`,
  };
  liveStageTarget.value = target;
  if (shouldAutoFocus && props.followStageEnabled) {
    emit("stageTarget", target, "auto");
  }
  return target;
}

function processIncomingActivities(msgs: ChatMessageItem[], isInitialLoad: boolean) {
  let sawMutationOrApproval = false;
  for (const msg of msgs) {
    const runKey = msg.run_id || msg.message_id;
    if (!runKey) continue;

    if (Array.isArray(msg.activities) && msg.activities.length > 0) {
      const prevSeq =
        processedSeqByRun.get(runKey) ?? (isInitialLoad && msg.status !== "running" ? 999_999 : 0);
      let maxSeq = prevSeq;
      for (const act of msg.activities) {
        if (act.seq <= prevSeq) continue;
        if (act.seq > maxSeq) maxSeq = act.seq;
        if (["ui.get_active_page", "ui.get_snapshot", "ui.follow_view"].includes(act.operation_id)) continue;
        const readOnly = act.operation_id?.startsWith("ui.") ||
          /^(protocols|records)\.(get|list|list_revisions|list_snapshots|compare_revisions)$/.test(act.operation_id);
        if (act.status === "pending_approval" || (act.status === "executed" && !readOnly)) {
          sawMutationOrApproval = true;
        }

        if (
          act.draft_files ||
          act.operation_id === "protocols.compile_preview" ||
          act.stage_target?.mode === "author"
        ) {
          authoringRunIds.add(runKey);
          if (msg.status === "running") emit("authoringChange", true);
        }

        if (act.draft_files && act.draft_files["protocol.aimd"]) {
          const editorTarget = syncLiveDraftToEditor(runKey, act.draft_files, !isInitialLoad);
          if (editorTarget) {
            act.stage_target = editorTarget;
          }
          continue;
        }

        if (act.stage_target) {
          // Only the executed cue can be acknowledged. A running tool may still fail.
          if (act.operation_id === "ui.send_cue" && act.status !== "executed") continue;
          // Keep stage calmly inside Protocol Editor while background context lookups (e.g. protocols.list) run during authoring
          const isGenericReadDuringAuthoring =
            authoringRunIds.has(runKey) &&
            act.status !== "pending_approval" &&
            act.stage_target.mode !== "author" &&
            (act.operation_id === "protocols.list" ||
              act.operation_id === "protocols.get" ||
              act.operation_id === "find_tools");
          if (isGenericReadDuringAuthoring) {
            continue;
          }
          liveStageTarget.value = act.stage_target;
          if (!isInitialLoad && props.followStageEnabled) {
            emit("stageTarget", act.stage_target, "auto");
          }
        }
      }
      processedSeqByRun.set(runKey, maxSeq);
    }

    // Also stream live AIMD/TOML blocks directly into Protocol Editor during or right at end of generation
    if (!isInitialLoad && msg.role === "assistant" && msg.content_markdown) {
      const extracted =
        msg.status === "running"
          ? extractStreamingProtocolDraft(msg.content_markdown)
          : extractProtocolDraftFromMessage(msg)?.files ?? null;
      if (extracted && extracted["protocol.aimd"]) {
        authoringRunIds.add(runKey);
        if (msg.status === "running") emit("authoringChange", true);
        syncLiveDraftToEditor(runKey, extracted, true);
      }
    }
  }
  if (sawMutationOrApproval) {
    emit("workspaceMutated");
  }
}

async function loadThreadDetail(threadId: string, isInitialLoad = false) {
  if (!props.projectId || !threadId) return;
  const res = await invokeCommand<{
    thread: ThreadSummaryItem;
    messages: ChatMessageItem[];
    active_run_id: string | null;
    latest_stage_target: CopilotStageTarget | null;
  }>("agents.get_thread", {
    project_id: props.projectId,
    thread_id: threadId,
  });
  const payload = res.result;
  if (!payload) return;

  const prevCount = messages.value.length;
  const wasRunning = Boolean(activeRunId.value);
  const nextMessages = payload.messages ?? [];
  if (isInitialLoad) {
    await syncApprovalDecisionsForMessages(nextMessages, true);
  }
  messages.value = nextMessages;
  activeRunId.value = payload.active_run_id ?? null;
  if (!isInitialLoad) {
    void syncApprovalDecisionsForMessages(nextMessages, false);
  }

  if (
    payload.thread?.driver_id &&
    drivers.value.some((d) => d.driver_id === payload.thread.driver_id)
  ) {
    selectedDriverId.value = payload.thread.driver_id;
  }
  if (payload.latest_stage_target) {
    const keepAuthorTarget =
      liveStageTarget.value?.mode === "author" &&
      payload.latest_stage_target.view_id !== "approvals";
    if (keepAuthorTarget) {
      if (payload.latest_stage_target.mode === "author" && !liveStageTarget.value?.draft_id) {
        liveStageTarget.value = payload.latest_stage_target;
      }
    } else {
      liveStageTarget.value = payload.latest_stage_target;
    }
  }

  processIncomingActivities(messages.value, isInitialLoad);

  if (messages.value.length !== prevCount || activeRunId.value) {
    scrollToBottom(isInitialLoad);
  }

  if (activeRunId.value) {
    if (authoringRunIds.has(activeRunId.value)) {
      emit("authoringChange", true);
    }
    scheduleNextPoll(420);
  } else {
    clearPollTimer();
    repairingDraftMsgId.value = null;
    emit("authoringChange", false);
    if (wasRunning) {
      emit("workspaceMutated");
      const thrRes = await invokeCommand<{ items: ThreadSummaryItem[] }>("agents.list_threads", {
        project_id: props.projectId,
        limit: 30,
      }).catch(() => null);
      if (thrRes?.result?.items) {
        threads.value = thrRes.result.items;
      }
    }
  }
}

async function pollActiveThread() {
  if (pollInFlight || !activeThreadId.value || !props.projectId) return;
  pollInFlight = true;
  try {
    await loadThreadDetail(activeThreadId.value, false);
  } catch {
    clearPollTimer();
  } finally {
    pollInFlight = false;
  }
}

function startNewThread() {
  clearPollTimer();
  activeThreadId.value = "";
  messages.value = [];
  lastSyncedApprovalOpsSig = "";
  activeRunId.value = null;
  repairingDraftMsgId.value = null;
  liveStageTarget.value = null;
  showThreadMenu.value = false;
  isNearBottom.value = true;
  activeTurnMessageId.value = null;
  void nextTick(() => composerRef.value?.focus());
}

async function selectThread(threadId: string) {
  showThreadMenu.value = false;
  dockedThreadSearch.value = "";
  if (threadId === activeThreadId.value) return;
  clearPollTimer();
  repairingDraftMsgId.value = null;
  lastSyncedApprovalOpsSig = "";
  activeThreadId.value = threadId;
  isNearBottom.value = true;
  await loadThreadDetail(threadId, true);
}

async function removeThread(threadId: string) {
  if (!props.projectId) return;
  try {
    await invokeCommand("agents.delete_thread", {
      request_key: `del_thr_${Date.now()}`,
      project_id: props.projectId,
      thread_id: threadId,
    });
    threads.value = threads.value.filter((t) => t.thread_id !== threadId);
    if (activeThreadId.value === threadId) {
      if (threads.value.length > 0) {
        activeThreadId.value = threads.value[0]!.thread_id;
        await loadThreadDetail(activeThreadId.value, true);
      } else {
        startNewThread();
      }
    }
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  }
}

function selectDriver(driverId: string) {
  selectedDriverId.value = driverId;
  showDriverMenu.value = false;
}

function openDriverPicker() {
  showThreadMenu.value = false;
  showDriverMenu.value = true;
}

function captureCurrentPageContext(): Record<string, unknown> {
  const ctx: Record<string, unknown> = {};
  if (props.activeStageView && props.activeStageView !== "agent_chat") {
    ctx.view_id = props.activeStageView;
  }
  if (props.followStageEnabled && attachLiveScreen.value && props.humanFocus?.view_id === props.activeStageView) {
    ctx.human_focus = props.humanFocus;
  }
  if (pinnedProtocolId.value) {
    const matched = props.protocols.find((p) => p.protocol_id === pinnedProtocolId.value);
    ctx.protocol_id = pinnedProtocolId.value;
    if (matched?.version) ctx.protocol_version = matched.version;
  }
  if (attachLiveScreen.value && typeof window !== "undefined" && window.__AIRALOGY_VISUAL__) {
    try {
      const snap = window.__AIRALOGY_VISUAL__.capture();
      if (snap.page.view_id && snap.page.view_id !== "agent_chat") {
        ctx.view_id = snap.page.view_id;
        ctx.deep_link = snap.page.deep_link;
        if (!ctx.protocol_id && snap.page.protocol_id) {
          ctx.protocol_id = snap.page.protocol_id;
          if (snap.page.protocol_version) ctx.protocol_version = snap.page.protocol_version;
        }
        if (snap.page.record_id) ctx.record_id = snap.page.record_id;
        ctx.visual_wireframe = snap.markdown_wireframe.slice(0, 5000);
      }
    } catch {
      // Non-critical visual capture
    }
  }
  return ctx;
}

async function consumeQueuedPrompt(qp: {
  id: number;
  text: string;
  autoSend?: boolean;
  artifactIds?: string[];
  refs?: string[];
}) {
  if (Array.isArray(qp.artifactIds) && qp.artifactIds.length > 0) {
    const existing = new Set(pendingAttachments.value.map((a) => a.artifact_id));
    const fetched = await Promise.all(
      qp.artifactIds
        .filter((aid) => Boolean(aid) && !existing.has(aid))
        .map((aid) => fetchArtifactMeta(aid).catch(() => null)),
    );
    const additions: CopilotAttachmentItem[] = [];
    for (const meta of fetched) {
      if (!meta || existing.has(meta.artifact_id)) continue;
      existing.add(meta.artifact_id);
      additions.push({
        artifact_id: meta.artifact_id,
        filename: meta.filename,
        size_bytes: meta.size_bytes,
        media_type: meta.media_type,
      });
    }
    if (additions.length > 0) {
      pendingAttachments.value = [...pendingAttachments.value, ...additions];
    }
  }
  let nextText = qp.text ?? "";
  if (Array.isArray(qp.refs) && qp.refs.length > 0) {
    const missing = qp.refs.filter((r) => Boolean(r) && !nextText.includes(r));
    if (missing.length > 0) {
      nextText = nextText ? `${nextText.trimEnd()}\n\nReferences: ${missing.join(", ")}` : missing.join(" ");
    }
  }
  if (qp.autoSend === false) {
    promptInput.value = nextText;
    void nextTick(() => composerRef.value?.focus());
  } else {
    void sendPrompt(nextText);
  }
}

const consumedQueuedPromptIds = new Set<number>();
watch(
  () => [props.queuedPrompt?.id, props.projectId, isRunning.value] as const,
  ([qid, pid, running]) => {
    const qp = props.queuedPrompt;
    if (!qp || !qid || !pid || running || consumedQueuedPromptIds.has(qid)) return;
    consumedQueuedPromptIds.add(qid);
    emit("queuedPromptConsumed", qid);
    void consumeQueuedPrompt(qp);
  },
  { immediate: true, flush: "post" },
);

async function sendPrompt(overridePrompt?: string) {
  const text = (overridePrompt ?? promptInput.value).trim();
  if (!text || !props.projectId || isRunning.value) return;

  const driver = selectedDriver.value;
  const attachedSnapshot = [...pendingAttachments.value];
  const chosenSkillObj = containerSkills.value.find((s) => s.key === selectedSkillKey.value) ?? null;
  const chosenSkillKey = chosenSkillObj?.key ?? "";
  const authoringIntent = isProtocolAuthoringPrompt(text, chosenSkillKey);
  pendingAuthoringIntent = authoringIntent;

  if (authoringIntent && props.projectId) {
    emit("authoringChange", true);
    const earlyTarget: CopilotStageTarget = {
      view_id: "project_protocols",
      project_id: props.projectId,
      mode: "author",
      deep_link: `#protocols?project=${encodeURIComponent(props.projectId)}&mode=author`,
      label: "Protocol Editor · Drafting…",
    };
    liveStageTarget.value = earlyTarget;
    if (props.followStageEnabled) {
      emit("stageTarget", earlyTarget, "auto");
    }
  }

  promptInput.value = "";
  pendingAttachments.value = [];
  sending.value = true;
  runStartedAtMs.value = Date.now();

  const tempUserMsgId = `optimistic_user_${Date.now()}`;
  const tempAsstMsgId = `optimistic_asst_${Date.now()}`;
  const nowIso = new Date().toISOString();
  messages.value = [
    ...messages.value,
    {
      message_id: tempUserMsgId,
      thread_id: activeThreadId.value || "pending",
      project_id: props.projectId,
      role: "user",
      driver_id: driver?.driver_id ?? selectedDriverId.value,
      model: effectiveSelectedModel.value,
      run_id: null,
      status: "succeeded",
      content_markdown: text,
      activities: [],
      context: {
        ...(attachedSnapshot.length > 0 ? { attachments: attachedSnapshot } : {}),
        ...(chosenSkillKey ? { skill_id: chosenSkillKey } : {}),
        ...(chosenSkillObj ? { skill_title: chosenSkillObj.title } : {}),
      },
      duration_ms: 0,
      created_by: "you",
      created_at: nowIso,
    },
    {
      message_id: tempAsstMsgId,
      thread_id: activeThreadId.value || "pending",
      project_id: props.projectId,
      role: "assistant",
      driver_id: driver?.driver_id ?? selectedDriverId.value,
      model: effectiveSelectedModel.value,
      run_id: "launching",
      status: "running",
      content_markdown: "",
      activities: [],
      duration_ms: 0,
      created_by: "agent",
      created_at: nowIso,
    },
  ];
  scrollToBottom(true);

  try {
    const pageContext = captureCurrentPageContext();
    const res = await invokeCommand<{
      thread_id: string;
      title: string;
      run_id: string;
      driver_id: string;
      status: string;
    }>("agents.send_message", {
      request_key: `chat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      project_id: props.projectId,
      ...(activeThreadId.value ? { thread_id: activeThreadId.value } : {}),
      driver_id: driver?.driver_id ?? selectedDriverId.value,
      permission_mode: permissionMode.value,
      ...(effectiveSelectedModel.value ? { model: effectiveSelectedModel.value } : {}),
      ...(reasoningEffort.value !== "auto" ? { reasoning_effort: reasoningEffort.value } : {}),
      prompt: text,
      ...(attachedSnapshot.length > 0
        ? { artifact_ids: attachedSnapshot.map((a) => a.artifact_id) }
        : {}),
      ...(chosenSkillKey ? { skill_id: chosenSkillKey } : {}),
      page_context: pageContext,
    });

    const out = res.result;
    if (out?.thread_id) {
      activeThreadId.value = out.thread_id;
      activeRunId.value = out.run_id ?? null;
      if (pendingAuthoringIntent && out.run_id) {
        authoringRunIds.add(out.run_id);
      }
      pendingAuthoringIntent = false;
      if (!threads.value.some((t) => t.thread_id === out.thread_id)) {
        threads.value = [
          {
            thread_id: out.thread_id,
            project_id: props.projectId,
            title: out.title || text.slice(0, 72),
            driver_id: out.driver_id || selectedDriverId.value,
            permission_mode: permissionMode.value,
            created_by: "you",
            created_at: nowIso,
            updated_at: nowIso,
          },
          ...threads.value,
        ];
      }
      await loadThreadDetail(out.thread_id, false);
    } else {
      repairingDraftMsgId.value = null;
    }
  } catch (err) {
    pendingAuthoringIntent = false;
    repairingDraftMsgId.value = null;
    emit("authoringChange", false);
    messages.value = messages.value.filter(
      (m) => m.message_id !== tempUserMsgId && m.message_id !== tempAsstMsgId,
    );
    promptInput.value = text;
    pendingAttachments.value = attachedSnapshot;
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    sending.value = false;
  }
}

async function cancelActiveRun() {
  if (!activeRunId.value || !props.projectId || cancelling.value) return;
  cancelling.value = true;
  try {
    await invokeCommand("agents.cancel_run", {
      request_key: `cancel_${Date.now()}`,
      project_id: props.projectId,
      run_id: activeRunId.value,
    });
    await pollActiveThread();
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    cancelling.value = false;
  }
}

async function onQuickApprove(operationId: string) {
  if (decidingTicketId.value) return;
  decidingTicketId.value = operationId;
  try {
    await decideApproval(operationId, "approve-and-execute");
    approvalDecisions.value = {
      ...approvalDecisions.value,
      [operationId]: "executed",
    };
    emit("notify", "success", "Request approved and applied.");
    emit("workspaceMutated");
  } catch (err) {
    await syncApprovalDecisionsForMessages(messages.value, true);
    const resolved = approvalDecisions.value[operationId];
    if (resolved) {
      emit("notify", "info", `This request was already ${resolved}.`);
      emit("workspaceMutated");
    } else {
      emit("notify", "error", err instanceof Error ? err.message : String(err));
    }
  } finally {
    decidingTicketId.value = null;
  }
}

async function onQuickReject(operationId: string) {
  if (decidingTicketId.value) return;
  decidingTicketId.value = operationId;
  try {
    await decideApproval(operationId, "reject");
    approvalDecisions.value = {
      ...approvalDecisions.value,
      [operationId]: "rejected",
    };
    emit("notify", "info", "Request rejected.");
    emit("workspaceMutated");
  } catch (err) {
    await syncApprovalDecisionsForMessages(messages.value, true);
    const resolved = approvalDecisions.value[operationId];
    if (resolved) {
      emit("notify", "info", `This request was already ${resolved}.`);
      emit("workspaceMutated");
    } else {
      emit("notify", "error", err instanceof Error ? err.message : String(err));
    }
  } finally {
    decidingTicketId.value = null;
  }
}

async function onCopyMessage(messageId: string, content: string) {
  const ok = await copyTextToClipboard(content);
  if (!ok) return;
  copiedMessageId.value = messageId;
  if (copiedMsgTimer) clearTimeout(copiedMsgTimer);
  copiedMsgTimer = setTimeout(() => {
    copiedMessageId.value = null;
    copiedMsgTimer = null;
  }, 1800);
}

function onReusePrompt(content: string) {
  promptInput.value = content;
  void nextTick(() => composerRef.value?.focus());
}

const publishingDraftMsgId = ref<string | null>(null);
const repairingDraftMsgId = ref<string | null>(null);
const queuedDraftMsgIds = ref<Set<string>>(new Set());

const protocolDraftsByMsgId = computed<Map<string, ExtractedProtocolDraft>>(() => {
  const map = new Map<string, ExtractedProtocolDraft>();
  for (const msg of messages.value) {
    if (msg.role !== "assistant" || msg.status === "running") continue;
    const draft = extractProtocolDraftFromMessage(msg);
    if (draft) map.set(msg.message_id, draft);
  }
  return map;
});

function openDraftInProtocolEditor(files: Record<string, string>, runKey?: string | null) {
  if (!props.projectId) {
    emit("notify", "error", "Select a project first to open the Protocol Editor.");
    return;
  }
  const scope = draftScope(props.orgId, props.projectId, props.userId);
  const existingDraftId = runKey ? draftIdByRun.get(runKey) : undefined;
  const staged = upsertExternalProtocolDraft(scope, files, { draftId: existingDraftId });
  if (runKey) draftIdByRun.set(runKey, staged.id);
  emit("notify", "info", "Loaded draft into Protocol Editor.");
  onManualStageTarget({
    view_id: "project_protocols",
    project_id: props.projectId,
    draft_id: staged.id,
    mode: "author",
    deep_link: `#protocols?project=${encodeURIComponent(props.projectId)}&mode=author`,
    label: `Protocol Editor · ${draftTitle(staged)}`,
  });
}

function openPublishedProtocol(payload: { protocolId: string; version: string }) {
  if (!props.projectId) return;
  onManualStageTarget({
    view_id: "project_protocols",
    project_id: props.projectId,
    protocol_id: payload.protocolId,
    protocol_version: payload.version,
    deep_link: `#protocols?project=${encodeURIComponent(props.projectId)}&protocol=${encodeURIComponent(payload.protocolId)}&version=${encodeURIComponent(payload.version)}`,
    label: `Protocol · ${payload.protocolId}@${payload.version}`,
  });
}

async function queueDraftForApproval(msg: ChatMessageItem, files: Record<string, string>) {
  if (!props.projectId || publishingDraftMsgId.value) return;
  publishingDraftMsgId.value = msg.message_id;
  try {
    const res = await invokeCommand<{ protocol_id?: string; version?: string }>("protocols.publish", {
      request_key: `copilot_proto_${Date.now()}`,
      project_id: props.projectId,
      files,
    });
    emit("workspaceMutated");
    if (res.status === "pending_approval") {
      queuedDraftMsgIds.value = new Set([...queuedDraftMsgIds.value, msg.message_id]);
      emit("notify", "info", "Protocol draft submitted to Approval Inbox for review.");
      onManualStageTarget({
        view_id: "approvals",
        project_id: props.projectId,
        deep_link: "#approvals",
        label: "Approval Inbox",
      });
    } else {
      const pid = res.result?.protocol_id;
      emit("notify", "success", `Published protocol ${pid ?? ""}`.trim());
      if (pid) {
        onManualStageTarget({
          view_id: "project_protocols",
          project_id: props.projectId,
          protocol_id: pid,
          protocol_version: res.result?.version ?? null,
          deep_link: `#protocols?project=${encodeURIComponent(props.projectId)}&protocol=${encodeURIComponent(pid)}`,
          label: `Protocol · ${pid}`,
        });
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/already published/i.test(message)) {
      emit("workspaceMutated");
      emit("notify", "info", message);
    } else {
      emit("notify", "error", message);
    }
  } finally {
    publishingDraftMsgId.value = null;
  }
}

function onRequestDraftRepair(
  msgId: string,
  payload: { files: Record<string, string>; compileError: string },
) {
  if (isRunning.value) return;
  repairingDraftMsgId.value = msgId;
  const aimd = (payload.files["protocol.aimd"] ?? "").trim();
  const toml = (payload.files["protocol.toml"] ?? "").trim();
  const repairPrompt = [
    `Fix the AIMD 2.0 protocol draft below so it compiles cleanly (current compiler error: \`${payload.compileError}\`).`,
    `Call the native MCP tool \`protocols__compile_preview\` (\`mcp__airalogy__protocols__compile_preview\`) directly for \`project_id: "${props.projectId}"\` on your repaired files (do not write bash/python scripts), then reply concisely summarizing the fixes.`,
    aimd ? `\n\`\`\`aimd\n${aimd}\n\`\`\`` : "",
    toml ? `\n\`\`\`toml\n${toml}\n\`\`\`` : "",
  ]
    .filter(Boolean)
    .join("\n");
  void sendPrompt(repairPrompt);
}

function onManualStageTarget(target: CopilotStageTarget) {
  liveStageTarget.value = target;
  emit("stageTarget", target, "manual");
}

function onDocumentPointerDown(ev: MouseEvent) {
  const target = ev.target as HTMLElement | null;
  if (!target) return;
  if (showDriverMenu.value && !target.closest(".driver-picker-wrap")) {
    showDriverMenu.value = false;
  }
  if (showThreadMenu.value && !target.closest(".thread-picker-wrap")) {
    showThreadMenu.value = false;
  }
  if (saveMenuMessageId.value && !target.closest(".dsh-save-wrap")) {
    saveMenuMessageId.value = null;
  }
}

function onWindowKeydown(ev: KeyboardEvent) {
  if (!ev.isComposing && ev.key === "Escape") {
    if (showDriverMenu.value) driverTrigger.value?.focus();
    if (showThreadMenu.value) threadTrigger.value?.focus();
    showDriverMenu.value = false;
    showThreadMenu.value = false;
    saveMenuMessageId.value = null;
  }
}

watch(
  () => props.approvalsSyncVersion,
  () => {
    void syncApprovalDecisionsForMessages(messages.value, true);
  },
);

watch(
  () => props.gatewaySyncVersion,
  () => {
    if (props.projectId) {
      void loadAgentsOverview(true);
    }
  },
);

watch(
  () => [props.projectId, props.plugins.filter((p) => p.enabled).length] as const,
  () => {
    clearPollTimer();
    lastSyncedApprovalOpsSig = "";
    queuedDraftMsgIds.value = new Set();
    pendingAttachments.value = [];
    void loadAgentsOverview(false);
    void loadContainerSkills();
  },
);

onMounted(() => {
  void loadAgentsOverview(false);
  void loadContainerSkills();
  if (typeof document !== "undefined") {
    document.addEventListener("pointerdown", onDocumentPointerDown);
    window.addEventListener("keydown", onWindowKeydown);
  }
});

onBeforeUnmount(() => {
  clearPollTimer();
  stopClockTimer();
  if (copiedMsgTimer) clearTimeout(copiedMsgTimer);
  if (typeof document !== "undefined") {
    document.removeEventListener("pointerdown", onDocumentPointerDown);
    window.removeEventListener("keydown", onWindowKeydown);
  }
});
</script>

<template>
  <section
    ref="stageEl"
    class="agent-copilot-stage dsh-stage"
    :class="[
      `is-${layoutMode}`,
      `phase-${phase}`,
      { 'is-running': isRunning, 'is-wide': wideColumn && layoutMode === 'center' },
    ]"
    :data-testid="`agent-copilot-stage-${layoutMode}`"
    :data-selected-driver="selectedDriver?.driver_id ?? selectedDriverId"
    :data-phase="phase"
  >
    <slot v-if="layoutMode === 'docked'" name="dock-resizer" />
    <!-- Top Control Bar (DSH ConversationHeader: borderless in hero phase, subtle rule in active) -->
    <header
      class="copilot-topbar dsh-topbar"
      :class="{ 'is-hero-blank': phase === 'hero' && layoutMode === 'center' }"
    >
      <div class="copilot-topbar-left">
        <!-- Expand Thread Sidebar button when collapsed in Center mode -->
        <button
          v-if="layoutMode === 'center' && !railOpen && projectId"
          type="button"
          class="copilot-icon-action"
          title="Show thread sidebar"
          data-testid="copilot-expand-rail-btn"
          @click="
            railUserToggled = true;
            railOpen = true;
          "
        >
          <PanelLeftOpen :size="14" />
        </button>

        <!-- Replaceable Agent Base Dropdown (Default: DeepSeek Harness / dsh) -->
        <div class="driver-picker-wrap">
          <button
            ref="driverTrigger"
            type="button"
            class="driver-picker-btn"
            data-testid="copilot-driver-selector"
            :aria-expanded="showDriverMenu"
            :aria-label="layoutMode === 'docked' ? 'Co-Pilot options' : undefined"
            :title="
              layoutMode === 'docked'
                ? `${selectedDriver?.name ?? 'Co-Pilot'} · ${followStageEnabled ? 'Following view' : 'Follow paused'}`
                : selectedDriver
                ? `${selectedDriver.name} (${selectedDriver.binary})`
                : 'Select External Agent Base'
            "
            @click="
              showThreadMenu = false;
              showDriverMenu = !showDriverMenu;
            "
          >
            <img
              v-if="driverAvatar(selectedDriver)"
              :src="driverAvatar(selectedDriver)!"
              alt=""
              class="driver-avatar-img"
              data-testid="copilot-selected-driver-avatar"
            />
            <Bot v-else :size="15" />
            <span class="driver-picker-name">
              {{
                layoutMode === "docked"
                  ? "Co-Pilot"
                  : selectedDriver?.name ?? "DeepSeek Harness"
              }}
            </span>
            <span
              v-if="layoutMode === 'center'"
              class="driver-health-dot"
              :class="selectedDriver?.installed ? 'is-ready' : 'is-missing'"
              :title="
                selectedDriver?.installed
                  ? `Installed (${selectedDriver.version ?? selectedDriver.binary})`
                  : 'CLI binary not detected on server'
              "
            />
            <ChevronDown :size="13" class="dsh-chevron-muted" />
          </button>

          <div
            v-if="showDriverMenu"
            v-copilot-popover="{ width: 296 }"
            class="copilot-popover driver-menu"
            data-testid="copilot-driver-menu"
          >
            <template v-if="layoutMode === 'docked'">
              <button
                type="button"
                class="copilot-option-row"
                role="switch"
                aria-label="Follow view"
                :aria-checked="followStageEnabled"
                data-testid="copilot-follow-toggle"
                title="Follow agent navigation and highlights in the workspace"
                @click="emit('update:followStageEnabled', !followStageEnabled)"
              >
                <Eye v-if="followStageEnabled" :size="15" />
                <EyeOff v-else :size="15" />
                Follow view
                <span class="dsh-switch-track" :class="{ 'is-on': followStageEnabled }">
                  <span class="dsh-switch-thumb" />
                </span>
              </button>
              <a
                v-if="dshConsole.available && dshConsole.console_url"
                :href="dshConsole.console_url"
                target="_blank"
                rel="noopener noreferrer"
                class="copilot-option-row"
                data-testid="copilot-dsh-console-link"
              >
                <ArrowUpRight :size="15" /> Open Harness console
              </a>
            </template>
            <div class="copilot-popover-header">
              <span>{{ layoutMode === 'docked' ? 'Agent' : 'External Agent Providers' }}</span>
              <button v-if="layoutMode === 'center'" type="button" aria-label="Close agent menu" class="copilot-mini-close" @click="showDriverMenu = false">
                <X :size="12" />
              </button>
            </div>
            <button
              v-for="drv in installedDrivers"
              :key="drv.driver_id"
              type="button"
              class="driver-menu-option"
              :class="{ active: drv.driver_id === selectedDriver?.driver_id }"
              :data-testid="`driver-option-${drv.driver_id}`"
              @click="selectDriver(drv.driver_id)"
            >
              <img
                v-if="driverAvatar(drv)"
                :src="driverAvatar(drv)!"
                alt=""
                class="driver-avatar-img"
              />
              <Bot v-else :size="15" />
              <div class="driver-option-body">
                <div class="driver-option-title">
                  <strong>{{ drv.name }}</strong>
                  <span v-if="drv.driver_id === 'deepseek-harness'" class="driver-default-tag">
                    Default
                  </span>
                </div>
                <div class="driver-option-sub">
                  <code>{{ drv.binary }}</code>
                  <span v-if="drv.version"> · {{ drv.version }}</span>
                  <span> · Ready</span>
                </div>
              </div>
              <Check v-if="drv.driver_id === selectedDriver?.driver_id" :size="14" class="dsh-check-accent" />
            </button>
            <details
              v-if="uninstalledDrivers.length > 0"
              class="driver-uninstalled-details"
              :open="installedDrivers.length === 0"
            >
              <summary>Other CLIs ({{ uninstalledDrivers.length }} not installed)</summary>
              <button
                v-for="drv in uninstalledDrivers"
                :key="drv.driver_id"
                type="button"
                class="driver-menu-option"
                :class="{ active: drv.driver_id === selectedDriver?.driver_id }"
                :data-testid="`driver-option-${drv.driver_id}`"
                @click="selectDriver(drv.driver_id)"
              >
                <img
                  v-if="driverAvatar(drv)"
                  :src="driverAvatar(drv)!"
                  alt=""
                  class="driver-avatar-img"
                />
                <Bot v-else :size="15" />
                <div class="driver-option-body">
                  <div class="driver-option-title">
                    <strong>{{ drv.name }}</strong>
                  </div>
                  <div class="driver-option-sub">
                    <code>{{ drv.binary }}</code>
                    <span> · Not installed</span>
                  </div>
                </div>
                <Check v-if="drv.driver_id === selectedDriver?.driver_id" :size="14" class="dsh-check-accent" />
              </button>
            </details>
            <div v-if="drivers.length === 0" class="copilot-popover-empty">
              No enabled external agent plugins detected. Enable one in Plugin Manager.
            </div>
          </div>
        </div>

        <!-- Active Thread Breadcrumb (Center Active Mode, DSH .crumbs style) -->
        <div
          v-if="layoutMode === 'center' && phase === 'active' && activeThread"
          class="dsh-header-crumbs"
        >
          <span class="dsh-crumb-sep">/</span>
          <span class="dsh-crumb-current" :title="activeThread.title">
            {{ activeThread.title }}
          </span>
        </div>

      </div>

      <div class="copilot-topbar-right">
        <div v-if="layoutMode === 'docked'" class="thread-picker-wrap">
          <button
            ref="threadTrigger"
            type="button"
            class="copilot-icon-action"
            aria-label="Conversation history"
            data-testid="copilot-thread-selector"
            :aria-expanded="showThreadMenu"
            :title="`Switch thread · Current: ${activeThread?.title || 'New thread'}`"
            @click="
              showDriverMenu = false;
              showThreadMenu = !showThreadMenu;
            "
          >
            <History :size="16" />
          </button>
          <div
            v-if="showThreadMenu"
            v-copilot-popover="{ width: 296, align: 'right' }"
            class="copilot-popover thread-menu"
            data-testid="copilot-thread-menu"
          >
            <div class="copilot-popover-header">
              <span>Conversation history ({{ threads.length }})</span>
            </div>
            <div v-if="threads.length > 4" class="dsh-popover-search-wrap">
              <Search :size="12" />
              <input
                v-model="dockedThreadSearch"
                type="text"
                class="dsh-popover-search"
                aria-label="Filter threads"
                placeholder="Filter threads…"
              />
            </div>
            <div v-if="groupedDockedThreads.length === 0" class="copilot-popover-empty">
              {{ dockedThreadSearch.trim() ? "No matching threads" : "No saved threads yet" }}
            </div>
            <template v-for="group in groupedDockedThreads" :key="group.key">
              <div class="dsh-popover-group-label">{{ group.label }}</div>
              <div
                v-for="thr in group.items"
                :key="thr.thread_id"
                class="thread-menu-row"
                :class="{ active: thr.thread_id === activeThreadId }"
              >
                <button
                  type="button"
                  class="thread-menu-title"
                  :title="thr.thread_id === activeThreadId ? `${thr.title} · ${turnCount} turn${turnCount === 1 ? '' : 's'}` : thr.title"
                  :aria-current="thr.thread_id === activeThreadId ? 'true' : undefined"
                  @click="selectThread(thr.thread_id)"
                >{{ thr.title }}</button>
                <span class="thread-menu-time tabular">{{ formatRelativeCompactTime(thr.updated_at) }}</span>
                <button
                  type="button"
                  class="thread-delete-btn"
                  title="Delete thread"
                  @click.stop="removeThread(thr.thread_id)"
                >
                  <Trash2 :size="12" />
                </button>
              </div>
            </template>
          </div>
        </div>
        <!-- Follow Stage Toggle -->
        <button
          v-if="layoutMode === 'center'"
          type="button"
          class="copilot-follow-btn"
          :aria-pressed="followStageEnabled"
          :class="{ 'is-following': followStageEnabled }"
          data-testid="copilot-follow-toggle"
          :title="
            followStageEnabled
              ? 'Follow Co-Pilot and share the field you select. Option/Alt-click to point without opening.'
              : 'Auto-follow paused (click any activity step to jump manually)'
          "
          @click="emit('update:followStageEnabled', !followStageEnabled)"
        >
          <Eye v-if="followStageEnabled" :size="13" />
          <EyeOff v-else :size="13" />
          <span>{{ followStageEnabled ? "Follow View" : "Follow Paused" }}</span>
        </button>

        <!-- Reading Column Width Toggle (Center Active Mode) -->
        <button
          v-if="layoutMode === 'center' && phase === 'active'"
          type="button"
          class="copilot-icon-action"
          :class="{ 'is-active': wideColumn }"
          :title="wideColumn ? 'Switch to standard reading measure' : 'Switch to wide reading measure'"
          data-testid="copilot-width-toggle"
          @click="wideColumn = !wideColumn"
        >
          <Columns2 :size="14" />
        </button>

        <!-- Native DSH Web Console Link (when configured) -->
        <a
          v-if="layoutMode === 'center' && dshConsole.available && dshConsole.console_url"
          :href="dshConsole.console_url"
          target="_blank"
          rel="noopener noreferrer"
          class="copilot-icon-action"
          data-testid="copilot-dsh-console-link"
          title="Open native DeepSeek Harness Web Console in new tab"
        >
          <ArrowUpRight :size="14" />
        </a>

        <button
          v-if="layoutMode !== 'center' || !railOpen"
          type="button"
          class="copilot-icon-action"
          title="Start new thread"
          data-testid="copilot-new-thread-btn"
          @click="startNewThread"
        >
          <MessageSquarePlus :size="layoutMode === 'docked' ? 16 : 14" />
        </button>

        <!-- Spatial Mode Morph Controls: Center <-> Docked -->
        <button
          v-if="layoutMode === 'center'"
          type="button"
          class="copilot-icon-action"
          title="Dock to right rail alongside the main workbench"
          data-testid="copilot-dock-side-btn"
          @click="emit('dockSide')"
        >
          <PanelRightOpen :size="14" />
        </button>
        <template v-else>
          <button
            type="button"
            class="copilot-icon-action"
            title="Expand to full centered conversation"
            data-testid="copilot-expand-center-btn"
            @click="emit('expandCenter')"
          >
            <Maximize2 :size="15" />
          </button>
          <button
            type="button"
            class="copilot-icon-action"
            title="Close right Co-Pilot panel"
            data-testid="copilot-close-dock-btn"
            @click="emit('closeDock')"
          >
            <X :size="17" />
          </button>
        </template>
      </div>
    </header>

    <!-- Live Active Stage Banner when Docked Alongside Airalogy Views -->
    <div
      v-if="layoutMode === 'docked' && liveStageTarget"
      class="copilot-live-stage-bar"
      data-testid="copilot-live-stage-bar"
    >
      <Compass :size="13" class="stage-compass-icon" />
      <span class="stage-bar-text" :title="liveStageTarget.cue?.message || liveStageTarget.label" aria-live="polite">
        <template v-if="liveStageTarget.cue">{{ liveStageTarget.cue.message }}</template>
        <strong v-else>{{ liveStageTarget.label }}</strong>
      </span>
      <button
        type="button"
        class="stage-bar-jump"
        @click="onManualStageTarget(liveStageTarget)"
      >
        Focus View
      </button>
    </div>

    <!-- Empty Project State -->
    <div v-if="!projectId" class="copilot-empty-project">
      <div class="dsh-empty-icon-ring">
        <Sparkles :size="22" />
      </div>
      <h3>Select or create a research project first</h3>
      <p>External agents run inside a project-scoped sandbox with encrypted gateway routing to inspect and draft protocols and records.</p>
    </div>

    <div v-else class="copilot-body">
      <!-- DSH-inspired Collapsible Session Sidebar (Center Mode) -->
      <CopilotThreadSidebar
        v-if="layoutMode === 'center' && railOpen"
        :project-name="projectName"
        :threads="threads"
        :active-thread-id="activeThreadId"
        :running-thread-id="activeRunId ? activeThreadId : null"
        :selected-driver-short-name="selectedDriver?.short_name ?? 'DSH'"
        :driver-by-id="driverById"
        :driver-avatar="driverAvatar"
        @new-thread="startNewThread"
        @select-thread="selectThread"
        @delete-thread="removeThread"
        @collapse="
          railUserToggled = true;
          railOpen = false;
        "
      />

      <!-- Main Conversation Column -->
      <div class="copilot-chat-column">
        <!-- Plugin-Driven Inline 1-Key Quick-Connect (discovers enabled vendor provider plugin dynamically) -->
        <div
          v-if="!gatewayBinding.configured && quickConnectProvider"
          class="deepseek-quick-connect"
          data-testid="copilot-gateway-warning"
        >
          <div class="deepseek-qc-head">
            <div class="deepseek-qc-title">
              <KeyRound :size="15" />
              <strong>Connect {{ quickConnectProvider.title }} API</strong>
            </div>
            <a
              v-if="quickConnectProvider.docs_url"
              :href="quickConnectProvider.docs_url"
              target="_blank"
              rel="noopener noreferrer"
              class="deepseek-qc-link"
            >
              Get API key ↗
            </a>
          </div>
          <p class="deepseek-qc-desc">
            Use a {{ quickConnectProvider.title }} API key to connect this lab. Choose a saved key in AI settings.
          </p>
          <form class="deepseek-qc-form" @submit.prevent="connectDeepSeekInline(true)">
            <ServiceKeyInput
              v-model="quickDeepseekKey"
              :aria-label="quickConnectProvider.title + ' API key'"
              class="input deepseek-qc-input"
              :placeholder="`Paste ${quickConnectProvider.title} API Key (sk-…)`"
              data-testid="copilot-deepseek-key-input"
              :disabled="connectingDeepseek"
            />
            <div
              class="deepseek-qc-model-seg"
              role="radiogroup"
              :aria-label="`Default ${quickConnectProvider.title} model`"
            >
              <button
                v-for="m in quickConnectModelChoices.slice(0, 3)"
                :key="m.id"
                type="button"
                class="deepseek-qc-seg-btn"
                :class="{ active: quickDeepseekModel === m.id }"
                @click="quickDeepseekModel = m.id"
              >
                {{ m.label.replace(/^DeepSeek-V4(?:\.1)?-/, "") }}
              </button>
            </div>
            <button
              type="submit"
              class="btn btn-primary btn-sm"
              data-testid="copilot-deepseek-connect-btn"
              :disabled="connectingDeepseek || !quickDeepseekKey.trim()"
            >
              <Loader2 v-if="connectingDeepseek" :size="13" class="copilot-spin" />
              <span>{{ connectingDeepseek ? "Verifying…" : "Verify & Connect" }}</span>
            </button>
          </form>
          <div v-if="quickConnectError" class="deepseek-qc-error">{{ quickConnectError }}</div>
          <div class="deepseek-qc-foot">
            <button
              type="button"
              class="dsh-mini-link"
              :disabled="connectingDeepseek || !quickDeepseekKey.trim()"
              @click="connectDeepSeekInline(false)"
            >
              Save key without network check
            </button>
            <span>·</span>
            <button type="button" class="dsh-mini-link" @click="emit('openGatewayConfig')">
              Open AI settings →
            </button>
          </div>
        </div>
        <div
          v-else-if="!gatewayBinding.configured"
          class="copilot-alert is-warn"
          data-testid="copilot-gateway-warning"
        >
          <div class="copilot-alert-copy">
            <strong>No AI Provider Configured</strong>
            <span>
              {{ canManageAi === false ? "Ask your lab admin to connect a provider." : "Connect a provider for this lab in AI settings." }}
            </span>
          </div>
          <button type="button" class="btn btn-primary btn-sm" @click="emit('openGatewayConfig')">
            Open AI settings →
          </button>
        </div>
        <div
          v-else-if="selectedDriver && !selectedDriver.installed"
          class="copilot-alert is-info"
          data-testid="copilot-binary-warning"
        >
          <div class="copilot-alert-copy">
            <strong>{{ selectedDriver.name }} CLI not detected (<code>{{ selectedDriver.binary }}</code>)</strong>
            <span>
              Install with <code>npm i -g @deepseek-ai/dsh</code> (or set
              <code>{{ selectedDriver.env_binary_var }}</code>) on the server host.
            </span>
          </div>
        </div>

        <!-- ================================================================
             HERO PHASE (Center Mode + Empty Thread): DSH Centered Focal Stack
             ================================================================ -->
        <div
          v-if="phase === 'hero' && layoutMode === 'center'"
          class="dsh-hero-stage"
          data-testid="copilot-welcome"
        >
          <div class="dsh-hero-stack">
            <!-- Quiet Editorial Headline -->
            <div class="dsh-hero-headline">
              <span class="dsh-hero-brand-mark" aria-hidden="true">
                <img
                  v-if="driverAvatar(selectedDriver)"
                  :src="driverAvatar(selectedDriver)!"
                  alt=""
                  class="dsh-hero-avatar"
                />
                <Bot v-else :size="20" />
              </span>
              <h2 class="editorial-title dsh-hero-title">
                How can I help with {{ projectName || "this project" }}?
              </h2>
              <p v-if="uniqueProtocols.length > 0" class="dsh-hero-subtitle tabular">
                {{ uniqueProtocols.length }} protocol{{ uniqueProtocols.length === 1 ? "" : "s" }} in workspace
              </p>
            </div>

            <!-- Centered Floating Elevated Composer Card -->
            <CopilotComposer
              ref="composerRef"
              v-model="promptInput"
              :voice="researchTools"
              :org-id="orgId"
              :voice-scope="voiceScope"
              @dictating="stopReading"
              v-model:permission-mode="permissionMode"
              v-model:attach-live-screen="attachLiveScreen"
              v-model:pinned-protocol-id="pinnedProtocolId"
              v-model:selected-skill-key="selectedSkillKey"
              v-model:selected-model="selectedModel"
              v-model:reasoning-effort="reasoningEffort"
              phase="hero"
              :layout-mode="layoutMode"
              :protocols="uniqueProtocols"
              :attachments="pendingAttachments"
              :uploading-attachments="uploadingAttachments"
              :mention-candidates="mentionCandidates"
              :loading-mentions="loadingMentions"
              :skills="containerSkills"
              :selected-driver="selectedDriver"
              :driver-avatar-url="driverAvatar(selectedDriver)"
              :gateway-model="gatewayBinding.default_model"
              :available-models="gatewayBinding.available_models"
              :model-groups="gatewayBinding.model_groups"
              :gateway-backend-id="gatewayBinding.backend_id"
              :gateway-backend-title="gatewayBinding.backend_title"
              :gateway-providers="gatewayBinding.providers"
              :switching-provider="switchingProvider"
              :is-running="isRunning"
              :has-active-run="Boolean(activeRunId)"
              :cancelling="cancelling"
              :sending="sending"
              :turn-count="turnCount"
              :follow-stage-enabled="followStageEnabled"
              :focus-label="humanFocus?.view_id === activeStageView ? humanFocus.label || 'Selected item' : undefined"
              @clear-focus="emit('clearFocus')"
              @attach-files="onAttachFiles"
              @remove-attachment="onRemoveAttachment"
              @search-mentions="onSearchMentions"
              @select-mention="onSelectMention"
              @send="sendPrompt()"
              @stop="cancelActiveRun"
              @open-driver-picker="openDriverPicker"
              @switch-provider="switchGatewayProvider"
              @open-gateway-config="emit('openGatewayConfig')"
            />

            <!-- Lightweight Single-Row Starter Chips below composer -->
            <div class="dsh-starter-pills">
              <button
                v-for="(item, idx) in starterPrompts"
                :key="idx"
                type="button"
                class="dsh-starter-pill"
                :title="item.subtitle"
                :data-testid="`copilot-starter-${idx}`"
                @click="sendPrompt(item.prompt)"
              >
                <TrendingUp v-if="item.icon === 'chart'" :size="14" class="dsh-starter-pill-icon" />
                <Compass v-else-if="item.icon === 'compass'" :size="14" class="dsh-starter-pill-icon" />
                <Eye v-else-if="item.icon === 'eye'" :size="14" class="dsh-starter-pill-icon" />
                <FlaskConical v-else :size="14" class="dsh-starter-pill-icon" />
                <span>{{ item.title }}</span>
              </button>
            </div>
          </div>
        </div>

        <!-- ================================================================
             ACTIVE PHASE (or Docked Mode): Transcript + Sticky Faded Composer
             ================================================================ -->
        <div v-else class="dsh-active-stage">
          <!-- Left-Edge Floating Turn Navigator Rail (Center Active Mode with >= 2 turns) -->
          <CopilotTurnRail
            v-if="layoutMode === 'center' && turnNavigatorItems.length >= 2"
            :turns="turnNavigatorItems"
            :active-message-id="activeTurnMessageId"
            @select-turn="scrollToTurn"
          />

          <!-- Transcript Scroller -->
          <div
            ref="messagesScrollEl"
            class="copilot-messages dsh-transcript-scroll"
            data-testid="copilot-messages-list"
            @scroll="onMessagesScroll"
          >
            <div class="dsh-transcript-column">
              <!-- Compact Welcome in Docked Empty State -->
              <div
                v-if="messages.length === 0"
                class="dsh-docked-welcome"
                data-testid="copilot-welcome"
              >
                <h3 class="editorial-title dsh-docked-heading">
                  {{ projectName || "How can I help?" }}
                </h3>
                <div class="dsh-docked-starters">
                  <button
                    v-for="(item, idx) in starterPrompts"
                    :key="idx"
                    type="button"
                    class="dsh-starter-row"
                    :data-testid="`copilot-starter-${idx}`"
                    :title="item.subtitle"
                    @click="sendPrompt(item.prompt)"
                  >
                    <TrendingUp v-if="item.icon === 'chart'" :size="16" />
                    <Compass v-else-if="item.icon === 'compass'" :size="16" />
                    <Eye v-else-if="item.icon === 'eye'" :size="16" />
                    <FlaskConical v-else :size="16" />
                    {{ item.title }}
                  </button>
                </div>
              </div>

              <!-- Conversation Turns -->
              <article
                v-for="(msg, msgIdx) in messages"
                :key="msg.message_id"
                class="copilot-msg dsh-flow-row"
                :class="[`role-${msg.role}`, `status-${msg.status}`]"
                :data-testid="`copilot-msg-${msg.role}`"
                :data-turn-id="msg.role === 'user' ? msg.message_id : undefined"
              >
                <!-- USER MESSAGE: DSH soft bluish-tinted pill + hover actions -->
                <template v-if="msg.role === 'user'">
                  <div class="dsh-user-row">
                    <div class="dsh-user-stack">
                      <div class="dsh-user-bubble">
                        <p class="dsh-user-text">{{ msg.content_markdown }}</p>
                        <div
                          v-if="
                            (msg.context && (msg.context.view_id || msg.context.protocol_id)) ||
                            messageAttachments(msg).length > 0 ||
                            messageSkillLabel(msg)
                          "
                          class="dsh-user-ctx-tags"
                        >
                          <span v-if="msg.context?.view_id" class="dsh-ctx-pill">
                            <Eye :size="10" />
                            <span>{{ msg.context.view_id }}</span>
                          </span>
                          <span v-if="msg.context?.protocol_id" class="dsh-ctx-pill">
                            <FileCode2 :size="10" />
                            <span>{{ msg.context.protocol_id }}</span>
                          </span>
                          <span v-if="messageSkillLabel(msg)" class="dsh-ctx-pill is-skill">
                            <Sparkles :size="10" />
                            <span>{{ messageSkillLabel(msg) }}</span>
                          </span>
                          <span
                            v-for="att in messageAttachments(msg)"
                            :key="att.artifact_id"
                            class="dsh-ctx-pill is-file"
                            data-testid="copilot-msg-attachment"
                          >
                            <FileSpreadsheet :size="10" />
                            <span>{{ att.filename }}</span>
                            <span class="tabular">{{ formatBytesCompact(att.size_bytes) }}</span>
                          </span>
                        </div>
                      </div>

                      <!-- DSH MessageIconActions for user message (hover reveal) -->
                      <div class="dsh-msg-actions is-user is-hover-reveal">
                        <span v-if="msg.created_at" class="dsh-msg-clock tabular">
                          {{ formatClockTime(msg.created_at) }}
                        </span>
                        <button
                          type="button"
                          class="dsh-icon-action-btn"
                          :title="copiedMessageId === msg.message_id ? 'Copied' : 'Copy message'"
                          @click="onCopyMessage(msg.message_id, msg.content_markdown)"
                        >
                          <Check v-if="copiedMessageId === msg.message_id" :size="13" />
                          <Copy v-else :size="13" />
                        </button>
                        <button
                          type="button"
                          class="dsh-icon-action-btn"
                          title="Edit in composer"
                          :disabled="isRunning"
                          @click="onReusePrompt(msg.content_markdown)"
                        >
                          <CornerUpLeft :size="13" />
                        </button>
                      </div>
                    </div>
                  </div>
                </template>

                <!-- ASSISTANT TURN: Cardless editorial flow (DSH AssistantMarkdown + ProcessGroup) -->
                <template v-else>
                  <div class="dsh-assistant-turn">
                    <!-- Quiet Attribution Strip -->
                    <div class="dsh-assistant-byline">
                      <img
                        v-if="driverAvatar(driverById(msg.driver_id) ?? selectedDriver)"
                        :src="driverAvatar(driverById(msg.driver_id) ?? selectedDriver)!"
                        alt=""
                        class="dsh-byline-avatar"
                      />
                      <Bot v-else :size="14" />
                      <strong class="dsh-byline-name">
                        {{ (driverById(msg.driver_id) ?? selectedDriver)?.short_name ?? "DSH" }}
                      </strong>
                      <span v-if="msg.model" class="dsh-byline-model mono">{{ msg.model }}</span>
                      <span
                        v-if="msg.status !== 'running' && formatUsageSummary(msg)"
                        class="dsh-byline-usage tabular"
                      >
                        {{ formatUsageSummary(msg) }}
                      </span>
                    </div>

                    <!-- DSH Collapsible Turn Process Group (MCP tool activities) -->
                    <CopilotProcessGroup
                      v-if="msg.activities && msg.activities.length > 0"
                      :activities="msg.activities"
                      :running="msg.status === 'running'"
                      :duration-ms="msg.duration_ms"
                      :default-open="
                        msg.status === 'running' ||
                        msg.message_id === latestAssistantMessageId ||
                        hasPendingApprovalsFor(msg)
                      "
                      @stage-target="onManualStageTarget"
                    />

                    <!-- DSH Elevated Inline Approval Cards (always visible, never buried) -->
                    <CopilotApprovalCard
                      v-for="act in approvalActivitiesFor(msg)"
                      :key="`appr-${act.seq}-${act.approval_operation_id}`"
                      :activity="act"
                      :decision="approvalDecisions[act.approval_operation_id!] ?? null"
                      :busy="decidingTicketId === act.approval_operation_id"
                      @approve="onQuickApprove"
                      @reject="onQuickReject"
                      @inspect-stage="onManualStageTarget"
                    />

                    <!-- Cardless Editorial Markdown Response (Inline Ref Pills + Safe SVG Figures) -->
                    <CopilotMarkdown
                      v-if="msg.content_markdown"
                      :source="msg.content_markdown"
                      :protocols="uniqueProtocols"
                      :project-id="projectId"
                      :can-save-assets="hasAnalysisPlugin && Boolean(projectId)"
                      @stage-target="onManualStageTarget"
                      @save-figure="onSaveFigureToAnalysis(msg, $event)"
                    />

                    <!-- Interactive 1-Click Protocol Draft -> Workbench Card -->
                    <CopilotProtocolDraftCard
                      v-if="protocolDraftsByMsgId.get(msg.message_id)"
                      :files="protocolDraftsByMsgId.get(msg.message_id)!.files"
                      :project-id="projectId"
                      :from-compiler-activity="protocolDraftsByMsgId.get(msg.message_id)!.fromCompilerActivity"
                      :can-publish="(permissionMode === 'workspace-write' || permissionMode === 'full-access') && Boolean(projectId)"
                      :publishing="publishingDraftMsgId === msg.message_id"
                      :repair-busy="repairingDraftMsgId === msg.message_id"
                      :repair-disabled="isRunning"
                      :published-protocols="protocols"
                      :pending-publish-approval="hasPendingProtocolPublishFor(msg)"
                      @open-editor="(files) => openDraftInProtocolEditor(files, msg.run_id ?? msg.message_id)"
                      @open-published="openPublishedProtocol"
                      @queue-publish="(files) => queueDraftForApproval(msg, files)"
                      @fix-draft="(payload) => onRequestDraftRepair(msg.message_id, payload)"
                    />

                    <!-- Deterministic Server-Projected Embedded UI Action Cards (State 3) -->
                    <template
                      v-for="act in actionCardActivitiesFor(msg)"
                      :key="`ac-${act.seq}-${act.action_card!.kind}`"
                    >
                      <CopilotHandoffVoucherCard
                        v-if="act.action_card!.kind === 'handoff_voucher'"
                        :project-id="projectId"
                        :protocols="protocols"
                        :payload="act.action_card!.payload"
                        :can-issue="permissionMode !== 'read-only'"
                        @workspace-mutated="emit('workspaceMutated')"
                        @open-sharing="(pid) => emit('openSharing', pid)"
                        @notify="(lvl, text) => emit('notify', lvl, text)"
                      />
                      <CopilotBatchImportCard
                        v-else-if="act.action_card!.kind === 'batch_import'"
                        :project-id="projectId"
                        :payload="act.action_card!.payload"
                        @workspace-mutated="emit('workspaceMutated')"
                        @stage-target="onManualStageTarget"
                        @notify="(lvl, text) => emit('notify', lvl, text)"
                      />
                      <CopilotResearchDraftCard
                        v-else-if="act.action_card!.kind === 'research_draft'"
                        :project-id="projectId"
                        :payload="act.action_card!.payload"
                        :has-knowledge-plugin="hasKnowledgePlugin"
                        :has-meetings-plugin="hasMeetingsPlugin"
                        :has-analysis-plugin="hasAnalysisPlugin"
                        @workspace-mutated="emit('workspaceMutated')"
                        @stage-target="onManualStageTarget"
                        @notify="(lvl, text) => emit('notify', lvl, text)"
                      />
                      <CopilotExtractionCard
                        v-else-if="act.action_card!.kind === 'extraction_proposal'"
                        :project-id="projectId"
                        :payload="act.action_card!.payload"
                        @workspace-mutated="emit('workspaceMutated')"
                        @stage-target="onManualStageTarget"
                        @notify="(lvl, text) => emit('notify', lvl, text)"
                      />
                    </template>

                    <!-- Quiet Sources Provenance Strip -->
                    <div
                      v-if="msg.status !== 'running' && sourcesForMessage(msg).length > 0"
                      class="dsh-sources-bar"
                      data-testid="copilot-sources-bar"
                    >
                      <span class="dsh-sources-label">Sources</span>
                      <button
                        v-for="src in visibleSourcesForMessage(msg).items"
                        :key="src.key"
                        type="button"
                        class="dsh-source-pill"
                        :disabled="!src.target"
                        @click="src.target && onManualStageTarget(src.target)"
                      >
                        <Database v-if="src.key === 'warehouse'" :size="11" />
                        <FileCode2 v-else-if="src.key === 'protocols'" :size="11" />
                        <Eye v-else-if="src.key === 'visual'" :size="11" />
                        <TrendingUp v-else-if="src.key === 'records'" :size="11" />
                        <Sparkles v-else :size="11" />
                        <span>{{ src.label }}</span>
                      </button>
                      <button
                        v-if="visibleSourcesForMessage(msg).hiddenCount > 0 || visibleSourcesForMessage(msg).expanded"
                        type="button"
                        class="dsh-source-pill"
                        data-testid="copilot-sources-toggle"
                        @click="toggleExpandedSources(msg.message_id)"
                      >
                        <span>
                          {{
                            visibleSourcesForMessage(msg).expanded
                              ? "Show less"
                              : `+${visibleSourcesForMessage(msg).hiddenCount} more`
                          }}
                        </span>
                      </button>
                    </div>

                    <!-- Interrupted Pill (DSH .stopped) -->
                    <span v-if="msg.status === 'cancelled'" class="dsh-stopped-tag">
                      Stopped by user
                    </span>

                    <!-- DSH RunningStatus Tail (hairline divider + live pulse + shimmer + elapsed clock) -->
                    <div
                      v-if="msg.status === 'running'"
                      class="dsh-running-tail"
                      :class="{ 'has-output-above': Boolean(msg.content_markdown || msg.activities?.length) }"
                      data-testid="copilot-thinking-indicator"
                    >
                      <div class="dsh-running-divider" aria-hidden="true" />
                      <div class="dsh-running-content">
                        <span class="dsh-running-orbit" aria-hidden="true">
                          <span class="dsh-running-orbit-dot" />
                        </span>
                        <span class="dsh-running-label dsh-shimmer-text">
                          <template v-if="msg.active_tool">
                            Calling {{ msg.active_tool }}…
                          </template>
                          <template v-else>
                            {{
                              (driverById(msg.driver_id) ?? selectedDriver)?.short_name ?? "DSH"
                            }}
                            running in sandbox and calling Airalogy tools…
                          </template>
                        </span>
                        <span class="dsh-running-clock tabular">
                          {{ liveElapsedLabel(msg) }}
                        </span>
                      </div>
                      <div v-if="msg.thinking_preview" class="dsh-running-thinking">
                        {{ msg.thinking_preview.slice(-220) }}
                      </div>
                    </div>

                    <!-- Error Row (DSH .turnErrorRow) -->
                    <div
                      v-if="msg.error_message && msg.status !== 'running'"
                      class="dsh-turn-error"
                    >
                      <span class="dsh-turn-error-dot" aria-hidden="true" />
                      <div class="dsh-turn-error-copy">
                        <span class="dsh-turn-error-title">Run Interrupted</span>
                        <span class="dsh-turn-error-msg">{{ msg.error_message }}</span>
                      </div>
                    </div>

                    <!-- DSH MessageIconActions Footer (always shown on latest turn, hover on older) -->
                    <div
                      v-if="msg.status !== 'running'"
                      class="dsh-msg-actions is-assistant"
                      :class="{ 'is-hover-reveal': msg.message_id !== latestAssistantMessageId && readingId !== msg.message_id && speechError?.id !== msg.message_id }"
                    >
                      <button
                        v-if="msg.content_markdown"
                        type="button"
                        class="dsh-icon-action-btn"
                        :title="copiedMessageId === msg.message_id ? 'Copied Markdown' : 'Copy reply'"
                        data-testid="copilot-copy-reply-btn"
                        @click="onCopyMessage(msg.message_id, msg.content_markdown)"
                      >
                        <Check v-if="copiedMessageId === msg.message_id" :size="14" />
                        <Copy v-else :size="14" />
                      </button>

                      <button
                        v-if="researchTools && msg.content_markdown && msg.status === 'succeeded'"
                        type="button"
                        class="dsh-icon-action-btn"
                        :title="readingId === msg.message_id ? 'Stop reading' : 'Read aloud · ' + researchTools.rates.tts"
                        :aria-label="readingId === msg.message_id ? 'Stop reading' : 'Read aloud'"
                        :aria-pressed="readingId === msg.message_id"
                        data-testid="copilot-read-aloud"
                        @click="toggleReading(msg.message_id, msg.content_markdown)"
                      >
                        <Loader2 v-if="readingId === msg.message_id && loadingSpeech" :size="14" class="copilot-spin" />
                        <Square v-else-if="readingId === msg.message_id" :size="12" fill="currentColor" />
                        <Volume2 v-else :size="14" />
                      </button>
                      <span v-if="speechError?.id === msg.message_id" role="status" class="dsh-voice-status">
                        {{ speechError.message }}
                      </span>

                      <button
                        v-if="precedingUserPromptFor(msgIdx)"
                        type="button"
                        class="dsh-icon-action-btn"
                        title="Regenerate reply"
                        :disabled="isRunning"
                        data-testid="copilot-retry-btn"
                        @click="sendPrompt(precedingUserPromptFor(msgIdx)!)"
                      >
                        <RotateCcw :size="14" />
                      </button>

                      <button
                        v-if="
                          msg.latest_stage_target &&
                          (msg.latest_stage_target.view_id !== 'approvals' || hasPendingApprovalsFor(msg))
                        "
                        type="button"
                        class="dsh-action-stage-pill"
                        :title="`Focus workbench on ${msg.latest_stage_target.label}`"
                        @click="onManualStageTarget(msg.latest_stage_target)"
                      >
                        <Compass :size="12" />
                        <span>{{ msg.latest_stage_target.label }}</span>
                        <ArrowUpRight :size="11" />
                      </button>

                      <!-- Save as… Formal Lab Asset Popover (Analysis Report / Knowledge Note) -->
                      <div
                        v-if="msg.content_markdown && canSaveAssets"
                        class="dsh-save-wrap"
                      >
                        <button
                          type="button"
                          class="dsh-save-trigger-btn"
                          :disabled="savingAssetMessageId === msg.message_id"
                          :aria-expanded="saveMenuMessageId === msg.message_id"
                          data-testid="copilot-save-as-btn"
                          @click="
                            saveMenuMessageId =
                              saveMenuMessageId === msg.message_id ? null : msg.message_id
                          "
                        >
                          <Loader2
                            v-if="savingAssetMessageId === msg.message_id"
                            :size="12"
                            class="copilot-spin"
                          />
                          <BookmarkPlus v-else :size="12" />
                          <span>{{ savingAssetMessageId === msg.message_id ? "Saving…" : "Save as" }}</span>
                          <ChevronDown :size="11" />
                        </button>

                        <div
                          v-if="saveMenuMessageId === msg.message_id"
                          v-copilot-popover="{ width: 272, align: 'right' }"
                          class="dsh-save-menu"
                          data-testid="copilot-save-as-menu"
                        >
                          <button
                            v-if="hasAnalysisPlugin"
                            type="button"
                            class="dsh-save-option"
                            data-testid="copilot-save-analysis-btn"
                            @click="saveMessageToAnalysis(msg)"
                          >
                            <TrendingUp :size="13" />
                            <span>
                              <strong>Save to Analysis Report</strong>
                              <small>Link to frozen snapshot &amp; attach inline SVG figures</small>
                            </span>
                          </button>
                          <button
                            v-if="hasKnowledgePlugin"
                            type="button"
                            class="dsh-save-option"
                            data-testid="copilot-save-knowledge-btn"
                            @click="saveMessageToKnowledge(msg)"
                          >
                            <BookOpen :size="13" />
                            <span>
                              <strong>Save to Knowledge Note</strong>
                              <small>Index brief &amp; cited protocol/record refs in project wiki</small>
                            </span>
                          </button>
                        </div>
                      </div>

                      <span class="dsh-end-meta tabular">
                        <template v-if="msg.duration_ms > 0">
                          {{ formatDurationCompact(msg.duration_ms) }}
                        </template>
                        <template v-if="msg.duration_ms > 0 && msg.created_at"> · </template>
                        <template v-if="msg.created_at">
                          {{ formatClockTime(msg.created_at) }}
                        </template>
                      </span>
                    </div>
                  </div>
                </template>
              </article>
            </div>
          </div>

          <!-- Floating Scroll-to-Bottom Button (DSH .toBottomSlot) -->
          <div v-if="!isNearBottom && messages.length > 0" class="dsh-to-bottom-slot">
            <button
              type="button"
              class="dsh-to-bottom-btn"
              :class="{ 'is-streaming': isRunning }"
              title="Scroll to bottom"
              data-testid="copilot-scroll-bottom-btn"
              @click="scrollToBottom(true)"
            >
              <ArrowDown :size="16" />
              <span v-if="isRunning" class="dsh-to-bottom-pulse" aria-hidden="true" />
            </button>
          </div>

          <!-- Sticky Bottom Composer Seat with DSH 36px top gradient fade mask -->
          <footer class="dsh-composer-seat">
            <CopilotComposer
              ref="composerRef"
              v-model="promptInput"
              :voice="researchTools"
              :org-id="orgId"
              :voice-scope="voiceScope"
              @dictating="stopReading"
              v-model:permission-mode="permissionMode"
              v-model:attach-live-screen="attachLiveScreen"
              v-model:pinned-protocol-id="pinnedProtocolId"
              v-model:selected-skill-key="selectedSkillKey"
              v-model:selected-model="selectedModel"
              v-model:reasoning-effort="reasoningEffort"
              phase="active"
              :layout-mode="layoutMode"
              :protocols="uniqueProtocols"
              :attachments="pendingAttachments"
              :uploading-attachments="uploadingAttachments"
              :mention-candidates="mentionCandidates"
              :loading-mentions="loadingMentions"
              :skills="containerSkills"
              :selected-driver="selectedDriver"
              :driver-avatar-url="driverAvatar(selectedDriver)"
              :gateway-model="gatewayBinding.default_model"
              :available-models="gatewayBinding.available_models"
              :model-groups="gatewayBinding.model_groups"
              :gateway-backend-id="gatewayBinding.backend_id"
              :gateway-backend-title="gatewayBinding.backend_title"
              :gateway-providers="gatewayBinding.providers"
              :switching-provider="switchingProvider"
              :is-running="isRunning"
              :has-active-run="Boolean(activeRunId)"
              :cancelling="cancelling"
              :sending="sending"
              :turn-count="turnCount"
              :follow-stage-enabled="followStageEnabled"
              :focus-label="humanFocus?.view_id === activeStageView ? humanFocus.label || 'Selected item' : undefined"
              @clear-focus="emit('clearFocus')"
              @attach-files="onAttachFiles"
              @remove-attachment="onRemoveAttachment"
              @search-mentions="onSearchMentions"
              @select-mention="onSelectMention"
              @send="sendPrompt()"
              @stop="cancelActiveRun"
              @open-driver-picker="openDriverPicker"
              @switch-provider="switchGatewayProvider"
              @open-gateway-config="emit('openGatewayConfig')"
            />
          </footer>
        </div>
      </div>
    </div>
  </section>
</template>
