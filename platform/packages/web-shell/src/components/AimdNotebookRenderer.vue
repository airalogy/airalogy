<script setup lang="ts">
import { computed, defineAsyncComponent, inject, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import {
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CloudCog,
  Cpu,
  FileUp,
  GitBranch,
  GripVertical,
  Maximize2,
  MessageSquarePlus,
  Mic,
  MicOff,
  Minimize2,
  Pause,
  Pin,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Timer,
  Trash2,
  Wrench,
  X,
  Zap,
} from "@lucide/vue";
import type { FallbackSpec, WidgetRegistry } from "@airalogy/plugin-sdk-web";
import { useArtifactManager } from "../composables/useArtifactManager.js";
import { useAssignerExecution } from "../composables/useAssignerExecution.js";
import { BENCHTOP_UTILITIES_KEY } from "../composables/useBenchtopUtilities.js";
import { isVerdictField, useRecordEvaluation } from "../composables/useRecordEvaluation.js";
import { useRecordSubmission, type PreparedNotebookSubmitPayload } from "../composables/useRecordSubmission.js";
import { useRecordValidation } from "../composables/useRecordValidation.js";
import { useLanguage } from "../composables/useLanguage.js";
import { localTimeInput, notebookTime } from "../utils/notebookTime.js";
import { useRunSession, type EditingRevisionRef } from "../composables/useRunSession.js";
import { buildNotebookDocument, parseMarkdownReport } from "../utils/aimdNotebook.js";
import { entryGroup, type EntryGroup } from "../utils/notebookEntry.js";
import {
  humanizeFieldList,
  humanizeIdentifier,
  humanizeTitle,
  showTechDetails,
  toggleTechDetails,
} from "../utils/humanize.js";
import InlineFlow from "./InlineFlow.vue";
import NotebookEntryList from "./NotebookEntryList.vue";
import NotebookWidgetCell from "./NotebookWidgetCell.vue";
import RichSpans from "./RichSpans.vue";
import UtilityMountHost from "./UtilityMountHost.vue";
import WidgetSlot from "./WidgetSlot.vue";
import UiSelect from "./UiSelect.vue";
import LoadingButton from "./motion/LoadingButton.vue";
import RollingNumber from "./motion/RollingNumber.vue";

const RiveVisual = defineAsyncComponent(() => import("./RiveVisual.vue"));
const VarTableAgGrid = defineAsyncComponent(() => import("./grid/VarTableAgGrid.vue"));
const language = useLanguage();
const t = (key: string) => language.value.t(key);

const props = withDefaults(
  defineProps<{
    protocolIr: Record<string, any>;
    authorSource?: object;
    mode?: "preview" | "entry" | "archive";
    registry: WidgetRegistry;
    registryRevision?: number;
    typeFallbacks: Record<string, FallbackSpec>;
    orgId?: string;
    projectId?: string;
    initialData?: Record<string, any>;
    recentValues?: Map<string, string[]>;
    initialSteps?: Record<string, { checked: boolean; annotation?: string | null; completed_at?: string | null }>;
    initialChecks?: Record<string, { checked: boolean; annotation?: string | null }>;
    initialDerived?: Record<string, any>;
    initialProvenance?: Record<string, any>;
    initialArtifacts?: Array<Record<string, any>>;
    initialExtensionData?: Record<string, any>;
    blockFallbacks?: Record<string, FallbackSpec>;
    editingRevision?: EditingRevisionRef | null;
    recordMeta?: Record<string, any> | null;
    integrityVerified?: boolean | null;
    chainVerified?: boolean | null;
    savingDraft?: boolean;
    savingCommit?: boolean;
    compact?: boolean;
    hideHeaderCta?: boolean;
    initialFocusMode?: boolean;
    protocolDefaults?: Record<string, { value: unknown; set: (value: unknown) => void }>;
  }>(),
  {
    mode: "preview",
    registryRevision: 0,
    integrityVerified: undefined,
    chainVerified: undefined,
    savingDraft: false,
    savingCommit: false,
    compact: false,
    hideHeaderCta: false,
    initialFocusMode: false,
  },
);

const emit = defineEmits<{
  (e: "submit", payload: PreparedNotebookSubmitPayload): void;
  (e: "startRecord"): void;
  (e: "cancelEdit"): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const benchUtilities = inject(BENCHTOP_UTILITIES_KEY, null);
const stagesById = computed(() => {
  const m = new Map<string, Record<string, any>>();
  for (const s of (props.protocolIr?.stages as Array<Record<string, any>> | undefined) ?? []) {
    m.set(String(s.id), s);
  }
  return m;
});
const utilitiesById = computed(() => {
  const m = new Map<string, Record<string, any>>();
  for (const u of (props.protocolIr?.fields?.utilities as Array<Record<string, any>> | undefined) ?? []) {
    m.set(String(u.id), u);
  }
  return m;
});

function formatStageOffset(sched?: Record<string, any>): string {
  if (!sched) return "";
  const secs = Number(sched.offset_seconds ?? 0);
  const days = Math.round(secs / 86_400);
  const hrs = Math.round(secs / 3600);
  const dur =
    secs >= 86_400 ? `+${days}d` : secs >= 3600 ? `+${hrs}h` : secs > 0 ? `+${Math.round(secs / 60)}m` : "T0";
  return sched.anchor_stage_id ? `${dur} after ${sched.anchor_stage_id}` : dur;
}

// 1. Pinned 4-Tuple Run Context & Isolated Form Session
const session = useRunSession({
  protocolIr: () => props.protocolIr,
  authorSource: () => props.authorSource,
  mode: () => props.mode,
  projectId: () => props.projectId,
  initialData: () => props.initialData,
  initialSteps: () => props.initialSteps,
  initialChecks: () => props.initialChecks,
  initialDerived: () => props.initialDerived,
  initialProvenance: () => props.initialProvenance,
  initialArtifacts: () => props.initialArtifacts,
  initialExtensionData: () => props.initialExtensionData,
  editingRevision: () => props.editingRevision,
  recordMeta: () => props.recordMeta,
});

const {
  isReadonly,
  irVars,
  irSteps,
  irChecks,
  irAssigners,
  varsById,
  stepsById,
  checksById,
  extBlocksById,
  autoReadonlyTopIds,
  autoReadonlyRowCols,
  formData,
  formSteps,
  formChecks,
  formExtensionData,
  expandedNotes,
  expandedCheckNotes,
  reportEditMode,
  formComment,
  workerDerived,
} = session;

const notebookDoc = computed(() => {
  void props.registryRevision;
  return buildNotebookDocument(props.protocolIr, {
    getDensity: (uri, v) => props.registry.getDensity(uri, v),
  });
});
const notebookNodes = computed(() => notebookDoc.value.nodes);
const entryLists = computed(() => {
  const lists = new Map<number, EntryGroup>();
  if (isReadonly.value || props.compact) return lists;
  notebookNodes.value.forEach((node, i) => {
    const group = entryGroup(node, varsById.value, autoReadonlyTopIds.value, props.recentValues);
    if (group) lists.set(i, group);
  });
  return lists;
});

// 2. Live Formula Evaluation & User Override Provenance Tracking
const evaluation = useRecordEvaluation(session, {
  mode: () => props.mode,
  initialDerived: () => props.initialDerived,
});

const {
  pythonWorkerNodes,
  remoteJobNodes,
  liveDerived,
  markFieldOverridden,
  markRowCellOverridden,
  resolvedDerivedValue,
  mergedTableDerived,
  missingInputsFor,
  derivedState,
  formatMetricVal,
  standbyTooltip,
  assayKpis,
} = evaluation;

// 3. Artifact Uploads, Widget Host Adapter & Numbered Figure Plates
const artifacts = useArtifactManager(session, evaluation, {
  mode: () => props.mode,
  orgId: () => props.orgId,
  projectId: () => props.projectId,
  initialDerived: () => props.initialDerived,
  notebookNodes,
  notify: (level, msg) => emit("notify", level, msg),
});

const {
  lightboxIndex,
  widgetHostAdapter,
  artifactUrlFor,
  resolvedFileArtifact,
  figureCatalog,
  openLightboxByField,
  activeLightboxFigure,
  scrollToFirstFigure,
  mediaCardMeta,
  onFileUpload,
  onFileDrop,
  clearFileField,
} = artifacts;

// 4. Canonical Payload Normalization & Provenance Merging
const submission = useRecordSubmission(session, evaluation);

// 5. Python Worker & Async Remote Job Execution
const execution = useAssignerExecution(session, evaluation, submission, {
  editingRevision: () => props.editingRevision,
  notify: (level, msg) => emit("notify", level, msg),
});

const {
  runningWorker,
  activeRemoteJob,
  runPythonWorkers,
  submitRemoteJob,
  cancelActiveRemoteJob,
} = execution;

// 6. Kernel-Aligned Run Readiness & 4 Orthogonal Status Dimensions
const validation = useRecordValidation(session, evaluation, {
  mode: () => props.mode,
  notebookNodes,
  isComputing: () => execution.isComputing(),
  recordMeta: () => props.recordMeta,
  integrityVerified: () => props.integrityVerified,
  chainVerified: () => props.chainVerified,
});

const {
  contradictorySteps,
  guardFailures,
  runReadiness,
  sectionReadinessByStepId,
  isTocStepComplete,
  lifecycleStatus,
  integrityStatus,
  overallAssayState,
  showRailStatusDial,
} = validation;

function usesCompactWidget(col: Record<string, any>): boolean {
  const uri = String(col.type_uri ?? "");
  return (
    uri === "airalogy.core/enum" ||
    uri === "airalogy.core/boolean" ||
    uri === "airalogy.core/file-ref" ||
    uri === "airalogy.core/entity-ref" ||
    uri === "airalogy.core/record-ref" ||
    uri === "airalogy.core/json-object" ||
    !uri.startsWith("airalogy.core/")
  );
}

const leadParagraphIndex = computed(() => {
  const nodes = notebookDoc.value.nodes;
  for (let i = 0; i < Math.min(nodes.length, 3); i++) {
    const n = nodes[i];
    if (n?.kind === "paragraph" && n.segments.every((s) => s.kind === "spans")) {
      return i;
    }
  }
  return -1;
});

const showReadoutStrip = computed(() => {
  if (props.compact) return false;
  if (props.mode === "archive") return true;
  if (props.mode === "entry") {
    return (
      Object.keys(workerDerived.value).length > 0 ||
      assayKpis.value.some((k) => k.state !== "standby") ||
      figureCatalog.value.viewable.length > 0
    );
  }
  return false;
});

const copiedReportId = ref<string | null>(null);
const draggingTableId = ref<string | null>(null);
const draggingRowId = ref<string | null>(null);

const tableModeOverride = reactive<Record<string, "grid" | "form">>({});
const isBrowserRuntime =
  typeof window !== "undefined" &&
  typeof navigator !== "undefined" &&
  !/HappyDOM|jsdom/i.test(navigator.userAgent);

function useAgGridForTable(tableField: Record<string, any>): boolean {
  const ov = tableModeOverride[tableField.id];
  if (ov) return ov === "grid";
  if (!isBrowserRuntime || props.compact) return false;
  const hasPluginCol = (tableField.columns ?? []).some((c: any) => !String(c.type_uri ?? "").startsWith("airalogy.core/"));
  return !hasPluginCol;
}

function gridCellMeta(item: { refId: string; label: string; unitText?: string }) {
  const v = varsById.value.get(item.refId);
  const derived = autoReadonlyTopIds.value.has(item.refId);
  const st = derived ? derivedState(item.refId) : "";
  const val = derived ? resolvedDerivedValue(item.refId) : formData[item.refId];
  const typeUri = String(v?.type_uri ?? "");
  const options = !derived && !v?.security?.redact_external && typeUri === "airalogy.core/enum"
    ? props.registry.getEnumValues(typeUri, v)?.map((value) => ({ value, label: value }))
    : undefined;
  if (options && v?.required === false) options.unshift({ value: "", label: t("Clear selection") });
  return {
    v,
    options,
    derived,
    st,
    val,
    isVerdict: isVerdictField(v),
    unit: item.unitText || v?.params?.unit || "",
    typeUri,
    redact: Boolean(v?.security?.redact_external),
    restricted: v?.security?.classification === "restricted",
    inputType: v?.security?.redact_external
      ? "password"
      : typeUri === "airalogy.core/decimal" || typeUri === "airalogy.core/integer"
        ? "number"
        : typeUri === "airalogy.core/datetime" ? "datetime-local" : "text",
  };
}

function onInlineInput(fieldId: string, rawVal: string, typeUri: string) {
  if (typeUri === "airalogy.core/decimal" || typeUri === "airalogy.core/integer") {
    // Keep fractional input invalid for integer fields instead of silently truncating it.
    formData[fieldId] = rawVal === "" ? null : Number(rawVal);
  } else {
    formData[fieldId] = rawVal;
  }
  if (unconfirmedVoice[fieldId]) delete unconfirmedVoice[fieldId];
  markFieldOverridden(fieldId);
}

function onBoolChange(fieldId: string, checked: boolean) {
  formData[fieldId] = checked;
  markFieldOverridden(fieldId);
}

function onWidgetUpdate(fieldId: string, val: any) {
  formData[fieldId] = val;
  markFieldOverridden(fieldId);
}

function widgetModelValue(refId: string): unknown {
  return varsById.value.get(refId)?.type_uri === "airalogy.core/file-ref"
    ? resolvedFileArtifact(refId)
    : formData[refId];
}

function updateGridCell(tableId: string, rowId: string, colId: string, val: any) {
  const rows = (formData[tableId] ?? []) as Array<Record<string, any>>;
  const target = rows.find((r) => r._row_id === rowId);
  if (target) {
    target[colId] = val;
    markRowCellOverridden(tableId, rowId, colId);
  }
}

function onTableCellInput(tableId: string, row: Record<string, any>, col: Record<string, any>, rawVal: string) {
  if (col.type_uri === "airalogy.core/decimal") {
    row[col.id] = rawVal === "" ? null : Number(rawVal);
  } else if (col.type_uri === "airalogy.core/integer") {
    row[col.id] = rawVal === "" ? null : parseInt(rawVal, 10);
  } else {
    row[col.id] = rawVal;
  }
  markRowCellOverridden(tableId, String(row._row_id), String(col.id));
}

function onTableWidgetUpdate(tableId: string, row: Record<string, any>, colId: string, val: any) {
  row[colId] = val;
  markRowCellOverridden(tableId, String(row._row_id), colId);
}

function reorderGridRows(tableId: string, orderedIds: string[]) {
  const rows = (formData[tableId] ?? []) as Array<Record<string, any>>;
  const byId = new Map(rows.map((r) => [String(r._row_id), r]));
  const next = orderedIds.map((id) => byId.get(id)).filter(Boolean) as Array<Record<string, any>>;
  if (next.length === rows.length) formData[tableId] = next;
}

function addTableRow(tableField: Record<string, any>) {
  const rows = (formData[tableField.id] ?? []) as Array<Record<string, any>>;
  const nextIdx = rows.length + 1;
  const rowId = `row_${String(nextIdx).padStart(2, "0")}_${Date.now().toString(36).slice(-2)}`;
  rows.push(session.makeEmptyTableRow(tableField, rowId));
  formData[tableField.id] = rows;
}

function removeTableRow(tableId: string, idx: number) {
  const rows = (formData[tableId] ?? []) as Array<Record<string, any>>;
  rows.splice(idx, 1);
}

function onRowDragStart(tableId: string, rowId: string, ev: DragEvent) {
  draggingTableId.value = tableId;
  draggingRowId.value = rowId;
  if (ev.dataTransfer) {
    ev.dataTransfer.effectAllowed = "move";
    ev.dataTransfer.setData("text/plain", rowId);
  }
}

function onRowDragOver(tableId: string, targetIdx: number) {
  if (draggingTableId.value !== tableId || !draggingRowId.value) return;
  const rows = (formData[tableId] ?? []) as Array<Record<string, any>>;
  const fromIdx = rows.findIndex((r) => r._row_id === draggingRowId.value);
  if (fromIdx === -1 || fromIdx === targetIdx) return;
  const [moved] = rows.splice(fromIdx, 1);
  if (moved) rows.splice(targetIdx, 0, moved);
}

function onRowDragEnd() {
  draggingTableId.value = null;
  draggingRowId.value = null;
}

function isStandaloneDocumentVar(segments: Array<{ kind: string; refId?: string }>): string | null {
  if (segments.length !== 1 || segments[0]?.kind !== "inline_var" || !segments[0].refId) return null;
  const fid = segments[0].refId;
  const v = varsById.value.get(fid);
  if (!v || v.type_uri !== "airalogy.core/string") return null;
  if (fid === "report" || fid.endsWith("_report") || fid.endsWith("_notes")) {
    return fid;
  }
  const val = String(formData[fid] ?? resolvedDerivedValue(fid) ?? "");
  if (isReadonly.value && (val.includes("\n") || val.length > 140)) {
    return fid;
  }
  return null;
}

function reportContent(fid: string): string {
  return String(formData[fid] ?? resolvedDerivedValue(fid) ?? "");
}

function shouldRenderMarkdownReport(fid: string): boolean {
  const txt = reportContent(fid).trim();
  if (isReadonly.value) return true;
  if (autoReadonlyTopIds.value.has(fid)) return true;
  if (!txt) return false;
  return Boolean(reportEditMode[fid]);
}

async function copyMarkdownReport(fid: string) {
  const txt = reportContent(fid);
  if (!txt || typeof navigator === "undefined" || !navigator.clipboard) return;
  try {
    await navigator.clipboard.writeText(txt);
    copiedReportId.value = fid;
    setTimeout(() => {
      if (copiedReportId.value === fid) copiedReportId.value = null;
    }, 1800);
  } catch {
    // ignore clipboard rejection
  }
}

const showGuardFailures = ref(false);
function emitSubmit(lifecycleState: "draft" | "committed") {
  if (lifecycleState === "committed" && guardFailures.value.size) {
    showGuardFailures.value = true;
    const [id, message] = guardFailures.value.entries().next().value!;
    emit("notify", "error", message);
    notebookRootEl.value?.querySelector(`[data-check-id="${CSS.escape(id)}"]`)?.scrollIntoView?.({ block: "center" });
    return;
  }
  if (lifecycleState === "committed" && unconfirmedVoiceCount.value > 0) {
    emit(
      "notify",
      "error",
      `Confirm ${unconfirmedVoiceCount.value} voice draft field${unconfirmedVoiceCount.value === 1 ? "" : "s"} before committing.`,
    );
    return;
  }
  emit("submit", submission.buildSubmitPayload(lifecycleState));
}

// Benchtop Focus Mode & Progressive-Enhancement Voice Dictation
interface FocusStageSlice {
  key: string;
  stageId: string | null;
  ordinal: number;
  title: string;
  startIdx: number;
  endIdx: number;
}

const notebookRootEl = ref<HTMLElement | null>(null);
const focusMode = ref(Boolean(props.initialFocusMode && props.mode === "entry"));
const activeStageIdx = ref(0);
const sealedStageKeys = reactive<Record<string, boolean>>({});

watch(
  () => props.initialFocusMode,
  (next) => {
    if (next && props.mode === "entry") {
      focusMode.value = true;
      activeStageIdx.value = 0;
    }
  },
);

const focusStages = computed<FocusStageSlice[]>(() => {
  const nodes = notebookDoc.value.nodes as Array<Record<string, any>>;
  if (nodes.length === 0) return [];
  const stageMarkers: Array<{ idx: number; key: string; stageId: string | null; ordinal: number; title: string }> = [];
  nodes.forEach((n, idx) => {
    if (n.kind === "stage") {
      const st = stagesById.value.get(String(n.refId));
      if (st) {
        stageMarkers.push({
          idx,
          key: `stage:${st.id}`,
          stageId: String(st.id),
          ordinal: Number(st.ordinal ?? stageMarkers.length + 1),
          title: String(st.title ?? st.id),
        });
      }
    }
  });
  if (stageMarkers.length === 0) {
    nodes.forEach((n, idx) => {
      if (n.kind === "heading_step") {
        const st = stepsById.value.get(String(n.refId));
        if (st) {
          stageMarkers.push({
            idx,
            key: `step:${st.id}`,
            stageId: null,
            ordinal: stageMarkers.length + 1,
            title: String(st.title ?? st.label ?? st.id),
          });
        }
      }
    });
  }
  if (stageMarkers.length === 0) {
    return [
      {
        key: "all",
        stageId: null,
        ordinal: 1,
        title: String(props.protocolIr?.protocol?.title ?? "Lab Entry"),
        startIdx: 0,
        endIdx: nodes.length,
      },
    ];
  }
  return stageMarkers.map((m, i) => ({
    key: m.key,
    stageId: m.stageId,
    ordinal: m.ordinal,
    title: m.title,
    startIdx: m.idx,
    endIdx: i + 1 < stageMarkers.length ? stageMarkers[i + 1]!.idx : nodes.length,
  }));
});

const visibleNotebookNodes = computed(() => {
  const nodes = notebookDoc.value.nodes;
  if (!focusMode.value || props.mode !== "entry" || focusStages.value.length <= 1) {
    return nodes.map((node, nIdx) => ({ node, nIdx }));
  }
  const safeIdx = Math.min(Math.max(0, activeStageIdx.value), focusStages.value.length - 1);
  const current = focusStages.value[safeIdx]!;
  const preambleEnd = focusStages.value[0]!.startIdx;
  const out: Array<{ node: (typeof nodes)[number]; nIdx: number }> = [];
  for (let i = 0; i < nodes.length; i += 1) {
    if (i < preambleEnd || (i >= current.startIdx && i < current.endIdx)) {
      out.push({ node: nodes[i]!, nIdx: i });
    }
  }
  return out;
});

const currentFocusStage = computed<FocusStageSlice | null>(() => {
  if (focusStages.value.length === 0) return null;
  const safeIdx = Math.min(Math.max(0, activeStageIdx.value), focusStages.value.length - 1);
  return focusStages.value[safeIdx] ?? null;
});

const isLastFocusStage = computed(
  () => focusStages.value.length <= 1 || activeStageIdx.value >= focusStages.value.length - 1,
);

function selectFocusStage(idx: number) {
  activeStageIdx.value = Math.min(Math.max(0, idx), Math.max(0, focusStages.value.length - 1));
  notebookRootEl.value?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function advanceOrSealFocusStage() {
  if (unconfirmedVoiceCount.value > 0) {
    emit(
      "notify",
      "error",
      `Confirm ${unconfirmedVoiceCount.value} voice draft field${unconfirmedVoiceCount.value === 1 ? "" : "s"} before sealing this stage.`,
    );
    return;
  }
  const stage = currentFocusStage.value;
  if (stage) sealedStageKeys[stage.key] = true;
  if (!isLastFocusStage.value) {
    selectFocusStage(activeStageIdx.value + 1);
  } else {
    emitSubmit("committed");
  }
}

// Lightweight inline benchtop stopwatch
const timerRunning = ref(false);
const timerSeconds = ref(0);
let timerHandle: ReturnType<typeof setInterval> | null = null;

const formattedTimer = computed(() => {
  const mins = Math.floor(timerSeconds.value / 60);
  const secs = timerSeconds.value % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
});

function toggleTimer() {
  if (timerRunning.value) {
    if (timerHandle) clearInterval(timerHandle);
    timerHandle = null;
    timerRunning.value = false;
  } else {
    timerRunning.value = true;
    timerHandle = setInterval(() => {
      timerSeconds.value += 1;
    }, 1000);
  }
}

function resetTimer() {
  if (timerHandle) clearInterval(timerHandle);
  timerHandle = null;
  timerRunning.value = false;
  timerSeconds.value = 0;
}

// Progressive-enhancement Web Speech API dictation (requires explicit confirmation before sealing/committing)
function getSpeechRecognitionCtor(): (new () => any) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const voiceSupported = computed(() => Boolean(getSpeechRecognitionCtor()));
const activeVoiceField = ref<string | null>(null);
const unconfirmedVoice = reactive<Record<string, boolean>>({});
const unconfirmedVoiceCount = computed(() => Object.values(unconfirmedVoice).filter(Boolean).length);
let activeRecognition: any = null;

function stopVoiceDictation() {
  if (activeRecognition) {
    try {
      activeRecognition.stop();
    } catch {
      // ignore already-stopped recognition
    }
    activeRecognition = null;
  }
  activeVoiceField.value = null;
}

function toggleVoiceDictation(fieldKey: string, readCurrent: () => string, applyValue: (next: string) => void) {
  if (activeVoiceField.value === fieldKey) {
    stopVoiceDictation();
    return;
  }
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) return;
  stopVoiceDictation();
  try {
    const rec = new Ctor();
    rec.lang = typeof navigator !== "undefined" && navigator.language ? navigator.language : "en-US";
    rec.interimResults = false;
    rec.continuous = false;
    rec.onresult = (event: any) => {
      const transcript = String(event?.results?.[0]?.[0]?.transcript ?? "").trim();
      if (!transcript) return;
      const prev = readCurrent().trim();
      applyValue(prev ? `${prev} ${transcript}` : transcript);
      unconfirmedVoice[fieldKey] = true;
    };
    rec.onerror = () => {
      activeVoiceField.value = null;
      activeRecognition = null;
    };
    rec.onend = () => {
      if (activeVoiceField.value === fieldKey) activeVoiceField.value = null;
      activeRecognition = null;
    };
    activeRecognition = rec;
    activeVoiceField.value = fieldKey;
    rec.start();
  } catch {
    activeVoiceField.value = null;
    activeRecognition = null;
  }
}

function confirmVoiceField(fieldKey: string) {
  delete unconfirmedVoice[fieldKey];
}

function onFocusKeydown(event: KeyboardEvent) {
  if (!focusMode.value || props.mode !== "entry") return;
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    advanceOrSealFocusStage();
  }
}

onMounted(() => {
  if (typeof window !== "undefined") window.addEventListener("keydown", onFocusKeydown);
});

onBeforeUnmount(() => {
  if (typeof window !== "undefined") window.removeEventListener("keydown", onFocusKeydown);
  if (timerHandle) clearInterval(timerHandle);
  stopVoiceDictation();
});

function rangeHint(refId: string): string {
  const p = varsById.value.get(refId)?.params;
  if (!p) return "";
  if (p.min !== undefined && p.max !== undefined) return `${p.min}–${p.max}`;
  if (p.min !== undefined) return `≥ ${p.min}`;
  if (p.max !== undefined) return `≤ ${p.max}`;
  return "";
}

function fieldPlaceholder(refId: string): string {
  const v = varsById.value.get(refId);
  const label = String(v?.label ?? "").trim();
  if (/^e\.g\./i.test(label)) return label;
  const rh = rangeHint(refId);
  if (rh) return rh;
  if (v?.type_uri === "airalogy.core/datetime") return "YYYY-MM-DDTHH:MM:SSZ";
  if (v?.type_uri === "airalogy.core/decimal") return "0.00";
  if (v?.type_uri === "airalogy.core/integer") return "0";
  return "—";
}

function scrollToSection(anchorId: string) {
  if (typeof document === "undefined") return;
  const el = document.getElementById(anchorId);
  el?.scrollIntoView({ behavior: "smooth", block: "start" });
}
</script>

<template>
  <div
    ref="notebookRootEl"
    class="eln-shell"
    :class="[`mode-${mode}`, { 'eln-compact': compact, 'is-focus-mode': focusMode && mode === 'entry' }]"
    data-testid="aimd-notebook-renderer"
  >
    <!-- Right Tufte Scientific Margin Rail (Outline + Formula Provenance + JCS Colophon) -->
    <aside
      v-if="!compact && !(focusMode && mode === 'entry') && (notebookDoc.toc.length > 0 || irAssigners.length > 0 || showRailStatusDial)"
      class="eln-toc"
    >
      <template v-if="notebookDoc.toc.length > 0">
        <div class="eln-toc-label">{{ t('Contents') }}</div>
        <button
          v-for="item in notebookDoc.toc"
          :key="item.anchorId"
          type="button"
          class="eln-toc-link"
          :class="[`level-${item.level}`, item.stepId && isTocStepComplete(item.stepId) ? 'is-step-done' : '']"
          :data-toc-step-id="item.stepId || undefined"
          @click="scrollToSection(item.anchorId)"
        >
          <span
            v-if="item.stepId"
            class="eln-toc-step-dot"
            :class="{
              checked: isTocStepComplete(item.stepId),
              structural: stepsById.get(item.stepId)?.checkable === false,
            }"
          >
            <Check v-if="isTocStepComplete(item.stepId)" :size="10" :stroke-width="3" />
          </span>
          <span class="eln-toc-text">{{ item.text }}</span>
        </button>
      </template>

      <div v-if="mode !== 'preview' && runReadiness.total > 0" class="eln-toc-progress" data-testid="run-readiness-rail">
        <div class="row-actions" style="justify-content: space-between; font-size: 11px; margin-bottom: 5px">
          <span class="muted">{{ t('Run Readiness') }}</span>
          <strong class="mono tabular"><RollingNumber :value="runReadiness.done" />/{{ runReadiness.total }}</strong>
        </div>
        <div class="eln-progress-track">
          <div
            class="eln-progress-fill"
            :class="{ 'is-complete': runReadiness.complete }"
            :style="{ width: `${runReadiness.pct}%` }"
          />
        </div>
        <div class="eln-readiness-meta">
          <span v-if="runReadiness.inputsTotal > 0">{{ t('Inputs') }} {{ runReadiness.inputsDone }}/{{ runReadiness.inputsTotal }}</span>
          <span v-if="runReadiness.inputsTotal > 0 && runReadiness.signoffsTotal > 0">·</span>
          <span v-if="runReadiness.signoffsTotal > 0">{{ t('Sign-offs') }} {{ runReadiness.signoffsDone }}/{{ runReadiness.signoffsTotal }}</span>
        </div>
      </div>

      <!-- Live Braun / Rive State-Machine Assay Status Instrument (strictly shown ONLY when protocol has verdict rules or assigners) -->
      <div v-if="showRailStatusDial" class="eln-rail-section">
        <RiveVisual
          variant="status"
          src="assay-status.riv"
          :state="overallAssayState"
          :size="36"
        />
      </div>

      <!-- Tufte Sidenote: Humanized Auto-Calculations (or Technical DAG when Tech Details ON) -->
      <div v-if="irAssigners.length > 0" class="eln-rail-section" data-testid="tufte-assigner-rail">
        <div class="eln-toc-label">{{ showTechDetails ? "Computation DAG" : t("Auto-Calculations") }}</div>
        <div v-for="node in irAssigners" :key="node.id" class="eln-dag-note">
          <div class="eln-dag-head">
            <span class="eln-dag-id" :class="{ mono: showTechDetails }">
              {{ showTechDetails ? node.id : (node.outputs?.length === 1 ? humanizeFieldList(node.outputs, varsById) : humanizeIdentifier(node.id)) }}
            </span>
            <span class="eln-dag-kind mono">
              {{ showTechDetails ? node.runtime?.kind : (node.runtime?.kind === "expr-v1" ? t("live") : t("compute")) }}
            </span>
          </div>
          <div class="eln-dag-flow" :class="{ mono: showTechDetails }">
            {{ humanizeFieldList((node.inputs ?? []).slice(0, 3), varsById) || "Inputs" }}
            <span v-if="(node.inputs ?? []).length > 3">+{{ node.inputs.length - 3 }}</span>
            <template v-if="showTechDetails || node.outputs?.length !== 1">
              →
              <strong>{{ humanizeFieldList((node.outputs ?? []).slice(0, 2), varsById) }}</strong>
              <span v-if="(node.outputs ?? []).length > 2">+{{ node.outputs.length - 2 }}</span>
            </template>
          </div>
        </div>
      </div>

      <!-- Integrity Colophon (Cryptographically verified JCS + Revision Chain status) -->
      <div class="eln-rail-section eln-rail-colophon">
        <div class="eln-toc-label">{{ showTechDetails ? "JCS Seal" : t("Integrity") }}</div>
        <div v-if="showTechDetails" class="mono eln-colophon-hash" :title="String(recordMeta?.integrity?.content_digest || protocolIr.ir_digest || '')">
          {{ String(recordMeta?.integrity?.content_digest || protocolIr.ir_digest || "draft").slice(0, 20) }}…
        </div>
        <div v-else-if="mode === 'archive' && integrityStatus === 'verified'" class="eln-verified-human">
          <ShieldCheck :size="13" style="color: var(--success); flex-shrink: 0" />
          <span>{{ t('Verified · Tamper-proof') }}</span>
        </div>
        <div v-else-if="mode === 'archive' && integrityStatus === 'failed'" class="eln-verified-human">
          <ShieldAlert :size="13" style="color: var(--danger); flex-shrink: 0" />
          <span>{{ t('Integrity check failed') }}</span>
        </div>
        <div v-else-if="mode === 'archive'" class="eln-verified-human muted">
          <span>{{ lifecycleStatus === "draft" ? "Draft · Unsealed" : "Digest unverified" }}</span>
        </div>
        <div v-else class="eln-verified-human">
          <ShieldCheck :size="13" style="color: var(--text-muted); flex-shrink: 0" />
          <span>{{ t('Signature ready on commit') }}</span>
        </div>
      </div>
    </aside>

    <!-- Main Electronic Lab Notebook Paper Sheet -->
    <article class="eln-paper" :class="`mode-${mode}`">
      <!-- Precision Journal Masthead -->
      <header class="eln-masthead">
        <div class="eln-masthead-row">
          <div class="eln-masthead-meta">
            <span class="eln-mode-tag" :class="`is-${mode}`">
              {{
                mode === "entry"
                  ? t("ACTIVE RUN")
                  : mode === "archive"
                    ? lifecycleStatus === "committed"
                      ? t("COMMITTED RECORD")
                      : lifecycleStatus === "voided"
                        ? t("VOIDED RECORD")
                        : t("DRAFT RECORD")
                    : t("PROTOCOL GUIDE")
              }}
            </span>
            <template v-if="showTechDetails">
              <span class="mono eln-masthead-id">{{ protocolIr.protocol?.id }}</span>
              <span class="eln-prop-sep">/</span>
              <span class="mono">v{{ protocolIr.protocol?.version }}</span>
              <span class="eln-prop-sep">·</span>
              <span class="mono muted">{{ irVars.length }} vars</span>
              <template v-for="wn in pythonWorkerNodes" :key="`w-${wn.id}`">
                <span class="eln-prop-chip is-worker" :title="`Isolated uv worker profile: ${wn.runtime.profile}`">
                  <Cpu :size="11" /> {{ wn.id }}
                </span>
              </template>
              <template v-for="rn in remoteJobNodes" :key="`r-${rn.id}`">
                <span class="eln-prop-chip is-remote" :title="`Async remote-job queue: ${rn.runtime.queue}`">
                  <CloudCog :size="11" /> {{ rn.id }}
                </span>
              </template>
              <template v-if="recordMeta?.record_id">
                <span class="eln-prop-sep">·</span>
                <span class="mono muted">{{ String(recordMeta.record_id).slice(0, 14) }}…</span>
              </template>
            </template>
            <template v-else>
              <span class="muted" style="font-size: 12px">{{ t('Version') }} {{ protocolIr.protocol?.version }}</span>
              <span v-if="recordMeta?.revision" class="eln-prop-sep">·</span>
              <span v-if="recordMeta?.revision" class="muted" style="font-size: 12px">{{ t('Revision') }} {{ recordMeta.revision }}</span>
            </template>
            <span
              v-if="recordMeta?.lifecycle_state"
              class="badge"
              :class="recordMeta.lifecycle_state === 'committed' ? 'badge-success' : 'badge-warn'"
            >
              {{
                showTechDetails
                  ? recordMeta.lifecycle_state
                  : recordMeta.lifecycle_state === "committed"
                    ? t("Committed")
                    : recordMeta.lifecycle_state === "voided"
                      ? t("Voided")
                      : t("Draft")
              }}
            </span>
          </div>

          <div class="row-actions" style="gap: 8px">
            <button
              v-if="mode === 'entry' && !compact"
              type="button"
              class="btn btn-sm"
              :class="focusMode ? 'btn-primary' : 'btn-secondary'"
              data-testid="notebook-focus-toggle"
              @click="focusMode = !focusMode"
            >
              <Minimize2 v-if="focusMode" :size="13" />
              <Maximize2 v-else :size="13" />
              <span>{{ focusMode ? t("Exit Focus") : t("Focus Mode") }}</span>
            </button>
            <span v-if="mode === 'preview' && !compact" class="eln-sandbox-hint" title="Try typing values to test formulas — nothing is saved until you start a Run">
              {{ t("Sandbox Preview · Try values freely") }}
            </span>
            <button
              v-if="mode === 'preview' && !compact && !hideHeaderCta"
              type="button"
              class="btn btn-braun btn-sm"
              data-testid="notebook-start-record-btn"
              @click="emit('startRecord')"
            >
              <Sparkles :size="13" />
              <span>{{ t("Start Run") }} →</span>
            </button>
          </div>
        </div>

        <div
          v-if="contradictorySteps.length > 0"
          class="eln-revision-banner"
          style="border-color: var(--danger); color: var(--danger)"
          data-testid="contradictory-step-warning"
        >
          <span>
            Protocol definition error: step {{ contradictorySteps.map((s) => s.id).join(", ") }} declares
            <code>required_check=true</code> with <code>checkable=false</code> and cannot be confirmed.
          </span>
        </div>

        <!-- Revision Lineage Banner when resuming a Draft or revising an existing Record -->
        <div v-if="mode === 'entry' && editingRevision" class="eln-revision-banner" data-testid="editing-revision-banner">
          <div class="row-actions">
            <GitBranch :size="14" />
            <strong>
              {{
                editingRevision.lifecycle_state === "draft"
                  ? `Resuming Draft rev ${editingRevision.revision} → rev ${editingRevision.revision + 1}`
                  : editingRevision.lifecycle_state === "in_progress"
                    ? `Continuing Multi-Stage Run rev ${editingRevision.revision} → rev ${editingRevision.revision + 1}`
                    : `Revising Committed rev ${editingRevision.revision} → rev ${editingRevision.revision + 1}`
              }}
            </strong>
            <code v-if="showTechDetails" class="digest-chip">parent: {{ editingRevision.revision_digest.slice(0, 22) }}…</code>
            <span v-else class="muted" style="font-size: 12px">Previous revision preserved in history</span>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" @click="emit('cancelEdit')">
            Cancel Revision
          </button>
        </div>

        <!-- Unified Braun Compute Bar (ONLY in active Entry mode where workers execute) -->
        <div
          v-if="mode === 'entry' && !compact && (pythonWorkerNodes.length > 0 || remoteJobNodes.length > 0)"
          class="eln-compute-strip"
          data-testid="notebook-worker-bar"
        >
          <div class="row-actions" style="gap: 8px">
            <LoadingButton
              v-if="pythonWorkerNodes.length > 0"
              variant="primary"
              size="sm"
              :loading="runningWorker"
              test-id="run-python-worker-btn"
              @click="runPythonWorkers"
            >
              <Cpu :size="13" />
              <span>Run {{ pythonWorkerNodes.map((n) => n.id).join(", ") }}</span>
            </LoadingButton>

            <template v-if="remoteJobNodes.length > 0">
              <button
                v-for="rnode in remoteJobNodes"
                :key="rnode.id"
                type="button"
                class="btn btn-secondary btn-sm"
                :disabled="activeRemoteJob?.status === 'queued' || activeRemoteJob?.status === 'running'"
                :data-testid="`run-remote-job-${rnode.id}`"
                @click="submitRemoteJob(rnode)"
              >
                <CloudCog :size="13" />
                <span>Run {{ rnode.id }} (Async)</span>
              </button>
              <button
                v-if="activeRemoteJob && (activeRemoteJob.status === 'queued' || activeRemoteJob.status === 'running')"
                type="button"
                class="btn btn-danger btn-sm"
                data-testid="cancel-remote-job-btn"
                @click="cancelActiveRemoteJob"
              >
                <Square :size="11" />
                <span>Cancel</span>
              </button>
            </template>
          </div>

          <span class="mono muted" style="font-size: 11.5px">
            {{
              [
                ...pythonWorkerNodes.map((n) => `uv:${n.runtime.profile}`),
                ...remoteJobNodes.map((n) => `queue:${n.runtime.queue}`),
              ].join(" · ")
            }}
          </span>

          <div v-if="activeRemoteJob" class="eln-job-progress" data-testid="remote-job-status">
            <div class="row-actions" style="justify-content: space-between; font-size: 12px; margin-bottom: 5px">
              <span>
                <strong class="mono">{{ activeRemoteJob.job_id }}</strong> ·
                <span
                  class="badge"
                  :class="
                    activeRemoteJob.status === 'succeeded'
                      ? 'badge-success'
                      : activeRemoteJob.status === 'failed' || activeRemoteJob.status === 'cancelled'
                        ? 'badge-danger'
                        : 'badge-warm'
                  "
                >
                  {{ activeRemoteJob.status }}
                </span>
                <span class="muted" style="margin-left: 6px">{{ activeRemoteJob.status_message }}</span>
              </span>
              <strong class="mono tabular">{{ activeRemoteJob.progress_pct }}%</strong>
            </div>
            <div class="eln-progress-track">
              <div class="eln-progress-fill" :style="{ width: `${activeRemoteJob.progress_pct}%` }" />
            </div>
          </div>
        </div>
      </header>

      <!-- Result-First Executive Assay Readout Strip (shown in Archive or Computed Entry mode) -->
      <section v-if="showReadoutStrip" class="eln-readout-strip" data-testid="executive-assay-readout">
        <div class="eln-readout-top">
          <div class="row-actions" style="gap: 8px">
            <span class="eln-readout-eyebrow">ASSAY READOUT</span>
            <span v-if="runReadiness.total > 0" class="mono muted" style="font-size: 11.5px">
              {{ t('Readiness') }} {{ runReadiness.done }}/{{ runReadiness.total }}
            </span>
            <button
              v-if="figureCatalog.viewable.length > 0"
              type="button"
              class="eln-fig-jump-pill mono"
              @click="scrollToFirstFigure"
            >
              {{ figureCatalog.viewable.length }} Figure{{ figureCatalog.viewable.length === 1 ? "" : "s" }} ↓
            </button>
          </div>
          <code v-if="showTechDetails && recordMeta?.integrity?.content_digest" class="digest-chip">
            <ShieldCheck v-if="integrityStatus === 'verified'" :size="12" style="color: var(--success)" />
            <ShieldAlert v-else-if="integrityStatus === 'failed'" :size="12" style="color: var(--danger)" />
            {{ String(recordMeta.integrity.content_digest).slice(0, 22) }}…
          </code>
          <span v-else-if="integrityStatus === 'verified'" class="eln-verified-human">
            <ShieldCheck :size="13" style="color: var(--success)" />
            <span>Tamper-proof signature verified</span>
          </span>
          <span v-else-if="integrityStatus === 'failed'" class="eln-verified-human" style="color: var(--danger)">
            <ShieldAlert :size="13" style="color: var(--danger)" />
            <span>Signature verification failed</span>
          </span>
          <span v-else-if="mode === 'archive' && lifecycleStatus === 'draft'" class="badge badge-warn">
            Draft snapshot
          </span>
        </div>

        <div v-if="assayKpis.length > 0" class="eln-kpi-grid">
          <div
            v-for="kpi in assayKpis"
            :key="kpi.id"
            class="eln-kpi-cell"
            :class="`is-${kpi.state}`"
          >
            <div class="eln-kpi-label">{{ kpi.label }}</div>
            <div class="eln-kpi-value mono tabular">
              <span>{{ kpi.state === "standby" ? "STANDBY" : formatMetricVal(kpi.value, kpi.fieldSpec) }}</span>
              <span v-if="kpi.unit && kpi.state !== 'standby'" class="eln-kpi-unit">{{ kpi.unit }}</span>
            </div>
          </div>
        </div>
      </section>

      <!-- Benchtop Focus Mode Stage Progress Rail -->
      <nav
        v-if="focusMode && mode === 'entry' && focusStages.length > 1"
        class="eln-focus-rail"
        aria-label="Protocol stages"
        data-testid="focus-stage-rail"
      >
        <button
          v-for="(st, sIdx) in focusStages"
          :key="st.key"
          type="button"
          class="eln-focus-step"
          :class="{
            'is-active': sIdx === activeStageIdx,
            'is-sealed': Boolean(sealedStageKeys[st.key]),
          }"
          @click="selectFocusStage(sIdx)"
        >
          <span class="eln-focus-step-num tabular">
            <CheckCircle2 v-if="sealedStageKeys[st.key]" :size="13" />
            <template v-else>{{ String(st.ordinal).padStart(2, "0") }}</template>
          </span>
          <span class="eln-focus-step-title">{{ st.title }}</span>
        </button>
      </nav>

      <!-- Flowing AIMD Document Body -->
      <div class="eln-body">
        <template v-for="{ node, nIdx } in visibleNotebookNodes" :key="nIdx">
          <!-- Headings -->
          <h1 v-if="node.kind === 'heading' && node.level === 1" :id="node.anchorId" class="eln-h1">
            {{ node.text }}
          </h1>
          <h2 v-else-if="node.kind === 'heading' && node.level === 2" :id="node.anchorId" class="eln-h2">
            {{ node.text }}
          </h2>
          <h3 v-else-if="node.kind === 'heading' && node.level === 3" :id="node.anchorId" class="eln-h3">
            {{ node.text }}
          </h3>

          <!-- Heading-Attached Step (ADR-002 + ADR-004: Structural Phase Anchor, De-conflicted from QC Checkboxes) -->
          <div
            v-else-if="node.kind === 'heading_step' && stepsById.get(node.refId)"
            :id="node.anchorId"
            class="eln-heading-step"
            :class="[
              `level-${node.level}`,
              {
                completed: isTocStepComplete(node.refId),
                'is-structural': stepsById.get(node.refId)?.checkable === false,
              },
            ]"
            :data-step-id="node.refId" :data-follow-label="node.text"
          >
            <div class="eln-heading-step-bar">
              <component :is="`h${node.level}`" class="eln-heading-step-title">
                <span class="eln-step-num tabular">STEP {{ String(stepsById.get(node.refId)?.ordinal).padStart(2, "0") }}</span>
                <span>{{ node.text }}</span>
              </component>

              <div class="eln-heading-step-actions">
                <!-- Structural step (AIMD 2.0 default): honest section completion pill derived from inputs/checks inside -->
                <span
                  v-if="
                    stepsById.get(node.refId)?.checkable === false &&
                    mode !== 'preview' &&
                    (sectionReadinessByStepId.get(node.refId)?.total ?? 0) > 0
                  "
                  class="eln-section-pill tabular"
                  :class="{ 'is-complete': sectionReadinessByStepId.get(node.refId)?.complete }"
                  data-testid="step-section-readiness"
                >
                  <Check v-if="sectionReadinessByStepId.get(node.refId)?.complete" :size="11" :stroke-width="3" />
                  <span>
                    {{ sectionReadinessByStepId.get(node.refId)?.done }}/{{ sectionReadinessByStepId.get(node.refId)?.total }}
                  </span>
                </span>

                <!-- Explicit milestone confirmation (`{#step:... required}` or `check=true` or AIMD 1.0 heading step) -->
                <button
                  v-else-if="stepsById.get(node.refId)?.checkable !== false"
                  type="button"
                  class="eln-step-checkbox eln-step-milestone"
                  :class="{
                    checked: formSteps[node.refId]?.checked,
                    'is-required': stepsById.get(node.refId)?.required_check,
                  }"
                  :disabled="isReadonly"
                  :aria-label="`Toggle step ${node.text}`"
                  @click="!isReadonly && (formSteps[node.refId]!.checked = !formSteps[node.refId]!.checked)"
                >
                  <Check v-if="formSteps[node.refId]?.checked" :size="12" :stroke-width="2.8" />
                  <span>
                    {{
                      formSteps[node.refId]?.checked
                        ? t("Confirmed")
                        : stepsById.get(node.refId)?.required_check
                          ? t("Confirm Step")
                          : t("Mark Done")
                    }}
                  </span>
                </button>

                <button
                  v-if="!isReadonly"
                  type="button"
                  class="icon-btn hover-reveal"
                  title="Add bench observation note"
                  @click="expandedNotes[node.refId] = !expandedNotes[node.refId]"
                >
                  <MessageSquarePlus :size="13" />
                </button>
              </div>
            </div>

            <div
              v-if="expandedNotes[node.refId] || (isReadonly && formSteps[node.refId]?.annotation)"
              class="eln-heading-step-note"
            >
              <p v-if="isReadonly" class="eln-step-note-readonly">
                Observation: {{ formSteps[node.refId]?.annotation }}
              </p>
              <div
                v-else
                class="eln-ag-wrap"
                :data-replicated="formSteps[node.refId]?.annotation || 'Record bench observation, reagent lot, or deviation...'"
              >
                <textarea
                  v-model="formSteps[node.refId]!.annotation"
                  rows="2"
                  class="textarea eln-note-textarea"
                  placeholder="Record bench observation, reagent lot, or deviation..."
                />
              </div>
            </div>
          </div>

          <!-- Collapsible <details> Protocol README / Background Disclosure -->
          <details v-else-if="node.kind === 'details'" class="eln-details">
            <summary class="eln-details-summary">{{ node.summary }}</summary>
            <div v-if="node.items.length > 0" class="eln-details-body">
              <template v-for="(di, dIdx) in node.items" :key="dIdx">
                <h4 v-if="di.kind === 'subheading'" class="eln-details-sub">
                  <RichSpans :spans="di.spans" />
                </h4>
                <div v-else-if="di.kind === 'bullet'" class="eln-details-bullet">
                  <span class="eln-details-dot">•</span>
                  <span><RichSpans :spans="di.spans" /></span>
                </div>
                <p v-else class="eln-details-p"><RichSpans :spans="di.spans" /></p>
              </template>
            </div>
          </details>

          <!-- Callout Box (Nature Protocols CRITICAL / NOTE style) -->
          <aside v-else-if="node.kind === 'callout'" class="eln-callout">
            <template v-for="(seg, sIdx) in node.segments" :key="sIdx">
              <RichSpans v-if="seg.kind === 'spans'" :spans="seg.spans" />
              <span v-else class="eln-inline-var-wrap">
                <strong class="mono tabular">{{ formData[seg.refId] ?? resolvedDerivedValue(seg.refId) ?? "—" }}</strong>
              </span>
            </template>
          </aside>

          <!-- Standalone Long-Text / Structured Markdown Report Field Card -->
          <template v-else-if="node.kind === 'paragraph' && isStandaloneDocumentVar(node.segments)">
            <section
              v-for="rid in [isStandaloneDocumentVar(node.segments)!]"
              :key="rid"
              class="eln-report-box"
              :data-field-id="rid" :data-follow-label="varsById.get(rid)?.label"
            >
              <div class="eln-embed-header">
                <div class="row-actions" style="gap: 8px">
                  <strong>{{ humanizeTitle(String(varsById.get(rid)?.label || rid)) }}</strong>
                  <span v-if="showTechDetails" class="mono muted" style="font-size: 11px">{{ rid }}</span>
                  <span class="badge badge-info">Scientific Report</span>
                </div>
                <div class="row-actions" style="gap: 6px">
                  <button v-if="reportContent(rid)" type="button" class="btn btn-secondary btn-sm" @click="copyMarkdownReport(rid)">
                    {{ copiedReportId === rid ? "Copied" : "Copy MD" }}
                  </button>
                  <button
                    v-if="!isReadonly && !autoReadonlyTopIds.has(rid) && reportContent(rid)"
                    type="button"
                    class="btn btn-secondary btn-sm"
                    @click="reportEditMode[rid] = !reportEditMode[rid]"
                  >
                    {{ reportEditMode[rid] ? "Edit Markdown" : "Render Preview" }}
                  </button>
                </div>
              </div>

              <div v-if="shouldRenderMarkdownReport(rid)" class="eln-report-rendered">
                <template v-if="reportContent(rid).trim()">
                  <template v-for="(rb, rbIdx) in parseMarkdownReport(reportContent(rid))" :key="rbIdx">
                    <component :is="`h${rb.level + 1}`" v-if="rb.kind === 'heading'" class="eln-report-h" :class="`level-${rb.level}`">
                      <RichSpans :spans="rb.spans" />
                    </component>
                    <p v-else-if="rb.kind === 'paragraph'" class="eln-report-p"><RichSpans :spans="rb.spans" /></p>
                    <ul v-else-if="rb.kind === 'bullet_list'" class="eln-report-ul">
                      <li v-for="(li, liIdx) in rb.items" :key="liIdx"><RichSpans :spans="li" /></li>
                    </ul>
                    <ol v-else-if="rb.kind === 'ordered_list'" class="eln-report-ul" :start="rb.start">
                      <li v-for="(li, liIdx) in rb.items" :key="liIdx"><RichSpans :spans="li" /></li>
                    </ol>
                    <ul v-else-if="rb.kind === 'task_list'" class="eln-report-ul">
                      <li v-for="(ti, tiIdx) in rb.items" :key="tiIdx">
                        <input type="checkbox" :checked="ti.checked" disabled />
                        <RichSpans :spans="ti.spans" />
                      </li>
                    </ul>
                    <blockquote v-else-if="rb.kind === 'blockquote'" class="eln-report-quote"><RichSpans :spans="rb.spans" /></blockquote>
                    <div v-else-if="rb.kind === 'table'" class="data-table-wrap eln-report-table-wrap">
                      <table class="data-table eln-report-table">
                        <thead><tr><th v-for="(h, hIdx) in rb.headers" :key="hIdx"><RichSpans :spans="h" /></th></tr></thead>
                        <tbody>
                          <tr v-for="(row, rIdx) in rb.rows" :key="rIdx">
                            <td v-for="(cell, cIdx) in row" :key="cIdx"><RichSpans :spans="cell" /></td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                    <pre v-else-if="rb.kind === 'code'" class="code-block"><code>{{ rb.code }}</code></pre>
                    <hr v-else-if="rb.kind === 'hr'" class="eln-report-hr" />
                  </template>
                </template>
                <div v-else class="eln-media-placeholder">
                  No report generated yet. Run the async report job or switch to Run mode to author.
                </div>
              </div>

              <textarea
                v-else
                class="textarea"
                rows="12"
                :value="reportContent(rid)"
                placeholder="Run async remote job or enter structured Markdown report..."
                :data-testid="`inline-var-${rid}`"
                @input="onInlineInput(rid, ($event.target as HTMLTextAreaElement).value, 'airalogy.core/string')"
              />
            </section>
          </template>

          <NotebookEntryList
            v-else-if="entryLists.has(nIdx)"
            v-slot="{ row }"
            :group="entryLists.get(nIdx)!"
            :form-data="formData"
            :recent-values="recentValues"
            :field-placeholder="fieldPlaceholder"
            @inline-input="onInlineInput"
          >
            <InlineFlow
              :segments="[row.segment]"
              :vars-by-id="varsById"
              :auto-readonly-top-ids="autoReadonlyTopIds"
              :is-readonly="isReadonly"
              :form-data="formData"
              :registry="registry"
              :derived-state="derivedState"
              :resolved-derived-value="resolvedDerivedValue"
              :missing-inputs-for="missingInputsFor"
              :standby-tooltip="standbyTooltip"
              :field-placeholder="fieldPlaceholder"
              @inline-input="onInlineInput"
              @bool-change="onBoolChange"
            />
          </NotebookEntryList>

          <!-- Flowing Paragraph (Lead Abstract + Inline Braun Variable Slots) -->
          <p
            v-else-if="node.kind === 'paragraph'"
            class="eln-paragraph"
            :class="{ 'eln-lead-paragraph': nIdx === leadParagraphIndex }"
          >
            <InlineFlow
              :segments="node.segments"
              :vars-by-id="varsById"
              :auto-readonly-top-ids="autoReadonlyTopIds"
              :is-readonly="isReadonly"
              :form-data="formData"
              :registry="registry"
              :derived-state="derivedState"
              :resolved-derived-value="resolvedDerivedValue"
              :missing-inputs-for="missingInputsFor"
              :standby-tooltip="standbyTooltip"
              :field-placeholder="fieldPlaceholder"
              @inline-input="onInlineInput"
              @bool-change="onBoolChange"
            />
          </p>

          <!-- Preserve mixed Markdown lists and archived records. -->
          <ul v-else-if="node.kind === 'bullet_list'" class="eln-list">
            <li v-for="(itemSegs, iIdx) in node.items" :key="iIdx" class="eln-list-item">
              <InlineFlow
                :segments="itemSegs"
                :vars-by-id="varsById"
                :auto-readonly-top-ids="autoReadonlyTopIds"
                :is-readonly="isReadonly"
                :form-data="formData"
                :registry="registry"
                :show-missing-hint="true"
                :derived-state="derivedState"
                :resolved-derived-value="resolvedDerivedValue"
                :missing-inputs-for="missingInputsFor"
                :standby-tooltip="standbyTooltip"
                :field-placeholder="fieldPlaceholder"
                @inline-input="onInlineInput"
                @bool-change="onBoolChange"
              />
            </li>
          </ul>

          <!-- Code Fence Block -->
          <pre v-else-if="node.kind === 'code_block'" class="code-block"><code>{{ node.code }}</code></pre>

          <!-- Structured ELN Parameter Grid -->
          <div v-else-if="node.kind === 'field_grid'" class="eln-field-grid">
            <template v-for="item in node.items" :key="item.refId">
              <div
                v-for="cm in [gridCellMeta(item)]"
                :key="item.refId"
                class="eln-field-cell"
                :class="{
                  'is-archive': isReadonly,
                  'is-derived': cm.derived,
                  'is-standby': cm.st === 'standby',
                  'is-stale': cm.st === 'stale',
                  'is-pass': cm.st === 'pass',
                  'is-fail': cm.st === 'fail',
                }"
                :data-field-id="item.refId" :data-follow-label="item.label" :data-private="cm.restricted ? '' : undefined"
              >
                <div class="eln-field-head">
                  <label class="eln-field-label" :title="item.refId">{{ item.label }}</label>
                  <span v-if="cm.derived" class="badge" :class="cm.st === 'stale' ? 'badge-warn' : 'badge-neutral'" style="font-size: 10.5px; padding: 1px 6px">
                    <Zap :size="10" /> {{ cm.st === "stale" ? t("stale") : t("derived") }}
                  </span>
                  <span v-else-if="cm.restricted" class="badge badge-danger" style="font-size: 10.5px; padding: 1px 6px">
                    restricted
                  </span>
                </div>

                <div v-if="cm.derived" class="eln-field-value-box is-derived">
                  <strong class="mono tabular">
                    <template v-if="cm.st === 'standby'">STANDBY</template>
                    <template v-else-if="cm.st === 'stale'">↻ Re-run worker</template>
                    <template v-else-if="typeof cm.val === 'boolean'">
                      {{ cm.isVerdict ? (cm.val ? "PASS (true)" : "FAIL (false)") : String(cm.val) }}
                    </template>
                    <template v-else>{{ cm.val ?? "Computed on run" }}</template>
                  </strong>
                  <span v-if="cm.unit" class="eln-field-unit">{{ cm.unit }}</span>
                </div>

                <div v-else-if="isReadonly" class="eln-field-value-box is-engraved">
                  <strong class="mono tabular">{{ cm.redact && cm.val ? "••••••••" : (cm.val ?? "—") }}</strong>
                  <span v-if="cm.unit" class="eln-field-unit">{{ cm.unit }}</span>
                </div>

                <UiSelect
                  v-else-if="cm.options?.length"
                  :model-value="cm.val"
                  :options="cm.options"
                  :placeholder="t('Select…')"
                  :aria-label="item.label"
                  :test-id="`inline-var-${item.refId}`"
                  @update:model-value="onInlineInput(item.refId, String($event), cm.typeUri)"
                />
                <div v-else class="eln-field-input-wrap" :class="{ 'is-autotext': cm.typeUri === 'airalogy.core/string' && !cm.redact }">
                  <label v-if="cm.typeUri === 'airalogy.core/boolean'" style="display: inline-flex; align-items: center; gap: 8px; padding: 6px 2px; cursor: pointer">
                    <input type="checkbox" :checked="Boolean(cm.val)" @change="onBoolChange(item.refId, ($event.target as HTMLInputElement).checked)" />
                    <span class="mono">{{ cm.val ? "true" : "false" }}</span>
                  </label>
                  <div
                    v-else-if="cm.typeUri === 'airalogy.core/string' && !cm.redact"
                    class="eln-ag-wrap"
                    :data-replicated="String(cm.val ?? '') || fieldPlaceholder(item.refId)"
                  >
                    <textarea
                      rows="1"
                      class="eln-grid-input eln-grid-autotext"
                      :value="cm.val ?? ''"
                      :placeholder="fieldPlaceholder(item.refId)"
                      :aria-label="item.label"
                      :data-testid="`inline-var-${item.refId}`"
                      @input="onInlineInput(item.refId, ($event.target as HTMLTextAreaElement).value, cm.typeUri)"
                    />
                  </div>
                  <input
                    v-else
                    class="eln-grid-input tabular"
                    :type="cm.inputType"
                    :step="cm.inputType === 'datetime-local' || cm.typeUri === 'airalogy.core/integer' ? 1 : 'any'"
                    :title="cm.inputType === 'datetime-local' ? t('Local time') : undefined"
                    :value="cm.inputType === 'datetime-local' ? localTimeInput(cm.val) : cm.val ?? ''"
                    :placeholder="fieldPlaceholder(item.refId)"
                    :aria-label="item.label"
                    :data-testid="`inline-var-${item.refId}`"
                    @input="onInlineInput(item.refId, cm.inputType === 'datetime-local' ? notebookTime(($event.target as HTMLInputElement).value) : ($event.target as HTMLInputElement).value, cm.typeUri)"
                  />
                  <button
                    v-if="focusMode && mode === 'entry' && voiceSupported && cm.typeUri === 'airalogy.core/string' && !cm.redact"
                    type="button"
                    class="eln-voice-btn"
                    :class="{ 'is-listening': activeVoiceField === item.refId }"
                    :title="activeVoiceField === item.refId ? 'Stop dictation' : 'Dictate note'"
                    :aria-label="activeVoiceField === item.refId ? `Stop dictation for ${item.label}` : `Dictate ${item.label}`"
                    :data-testid="`voice-btn-${item.refId}`"
                    @click="toggleVoiceDictation(item.refId, () => String(formData[item.refId] ?? ''), (next) => { formData[item.refId] = next; markFieldOverridden(item.refId); })"
                  >
                    <MicOff v-if="activeVoiceField === item.refId" :size="13" />
                    <Mic v-else :size="13" />
                  </button>
                  <span v-if="cm.unit" class="eln-field-unit">{{ cm.unit }}</span>
                </div>
                <div v-if="unconfirmedVoice[item.refId]" class="eln-voice-badge" :data-testid="`voice-draft-${item.refId}`">
                  <span>Voice draft · confirm before sealing</span>
                  <button type="button" class="eln-voice-confirm" @click="confirmVoiceField(item.refId)">
                    Confirm
                  </button>
                </div>
              </div>
            </template>
          </div>

          <!-- Numbered Scientific Figure Plates Gallery (`FIG. 01`, `FIG. 02`, ... + Lightbox) -->
          <div v-else-if="node.kind === 'media_grid'" class="eln-media-grid">
            <template v-for="m in node.items" :key="m.refId">
              <figure
                v-for="mc in [mediaCardMeta(m)]"
                :key="m.refId"
                class="eln-media-card"
                :data-field-id="m.refId" :data-follow-label="varsById.get(m.refId)?.label"
                @dragover.prevent
                @drop="!isReadonly && !mc.derived ? onFileDrop(m.refId, $event) : undefined"
              >
                <figcaption class="eln-embed-header" style="margin-bottom: 8px">
                  <div class="row-actions" style="gap: 7px; min-width: 0">
                    <span v-if="mc.figNo" class="eln-fig-badge mono">FIG. {{ mc.figNo }}</span>
                    <div style="min-width: 0">
                      <strong style="font-size: 13px; display: block; overflow-wrap: anywhere">{{ humanizeTitle(String(mc.title)) }}</strong>
                      <div v-if="showTechDetails" class="mono muted" style="font-size: 11px">{{ m.refId }}</div>
                    </div>
                  </div>
                  <span class="badge" :class="mc.derived ? 'badge-warm' : 'badge-info'">{{ mc.badge }}</span>
                </figcaption>

                <div v-if="mc.art" style="margin-bottom: 8px">
                  <button v-if="mc.isImg" type="button" class="eln-figure-btn" title="Click to inspect full-resolution figure" @click="openLightboxByField(m.refId)">
                    <img :src="mc.url" :alt="mc.filename || mc.title" class="eln-figure-img" />
                  </button>
                  <div class="row-actions" style="justify-content: space-between; margin-top: 8px; flex-wrap: wrap; gap: 6px">
                    <div style="min-width: 0; flex: 1">
                      <strong v-if="mc.filename" style="font-size: 12.5px; display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap" :title="mc.filename">
                        {{ mc.filename }}
                      </strong>
                      <span class="muted" style="font-size: 11.5px">
                        {{ [mc.sizeText, mc.isSandbox ? "Sandbox preview" : `${mc.digest}…`].filter(Boolean).join(" · ") }}
                      </span>
                    </div>
                    <div class="row-actions" style="gap: 4px; flex-wrap: wrap">
                      <button v-if="mc.isImg" type="button" class="btn btn-secondary btn-sm" @click="openLightboxByField(m.refId)">Zoom</button>
                      <a :href="mc.url" :download="mc.filename || m.refId" target="_blank" class="btn btn-secondary btn-sm" style="text-decoration: none">Download</a>
                      <button
                        v-if="!isReadonly && !mc.derived"
                        type="button"
                        class="btn btn-secondary btn-sm"
                        @click="clearFileField(m.refId)"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                </div>
                <div v-else-if="isReadonly || mc.derived" class="eln-media-placeholder">
                  {{ mc.derived ? "Generated automatically by Python worker" : "No artifact attached" }}
                </div>

                <label v-if="!isReadonly && !mc.derived" class="eln-upload-dropzone" style="width: 100%; justify-content: center">
                  <FileUp :size="14" />
                  <span>{{ mc.art ? "Replace file or drop here" : "Drop image or file here — or click to browse" }}</span>
                  <input type="file" style="display: none" :data-testid="`file-upload-${m.refId}`" @change="onFileUpload(m.refId, $event)" />
                </label>
              </figure>
            </template>
          </div>

          <!-- Auto-Composed 12-Column Responsive Compact Widget Form Grid -->
          <div v-else-if="node.kind === 'widget_grid'" class="eln-widget-grid" data-testid="eln-widget-grid">
            <template v-for="wItem in node.items" :key="wItem.refId">
              <NotebookWidgetCell
                v-if="varsById.get(wItem.refId)"
                :ref-id="wItem.refId"
                :var-def="varsById.get(wItem.refId)!"
                :caption="wItem.caption"
                :span="wItem.span"
                variant="cell"
                :auto-readonly="autoReadonlyTopIds.has(wItem.refId)"
                :is-readonly="isReadonly"
                :mode="mode"
                :model-value="widgetModelValue(wItem.refId)"
                :protocol-default="protocolDefaults?.[wItem.refId]"
                :fallback="typeFallbacks[varsById.get(wItem.refId)?.type_uri]"
                :registry="registry"
                :registry-revision="registryRevision"
                :host="widgetHostAdapter"
                @update="(val) => onWidgetUpdate(wItem.refId, val)"
              />
            </template>
          </div>

          <!-- Explicit AIMD 2.0 `::: grid cols=N` Multi-Column Container -->
          <div
            v-else-if="node.kind === 'layout_grid'"
            class="eln-layout-grid"
            :style="{ '--layout-cols': String(node.cols) }"
            data-testid="eln-layout-grid"
          >
            <template v-for="(child, cIdx) in node.nodes" :key="cIdx">
              <div v-if="child.kind === 'widget_grid'" class="eln-layout-grid-flatten">
                <template v-for="wItem in child.items" :key="wItem.refId">
                  <NotebookWidgetCell
                    v-if="varsById.get(wItem.refId)"
                    :ref-id="wItem.refId"
                    :var-def="varsById.get(wItem.refId)!"
                    :caption="wItem.caption"
                    variant="cell"
                    :auto-readonly="autoReadonlyTopIds.has(wItem.refId)"
                    :is-readonly="isReadonly"
                    :mode="mode"
                    :model-value="widgetModelValue(wItem.refId)"
                    :protocol-default="protocolDefaults?.[wItem.refId]"
                    :fallback="typeFallbacks[varsById.get(wItem.refId)?.type_uri]"
                    :registry="registry"
                    :registry-revision="registryRevision"
                    :host="widgetHostAdapter"
                    @update="(val) => onWidgetUpdate(wItem.refId, val)"
                  />
                </template>
              </div>
              <NotebookWidgetCell
                v-else-if="child.kind === 'rich_var' && varsById.get(child.refId)"
                :ref-id="child.refId"
                :var-def="varsById.get(child.refId)!"
                :caption="child.caption"
                variant="cell"
                :auto-readonly="autoReadonlyTopIds.has(child.refId)"
                :is-readonly="isReadonly"
                :mode="mode"
                :model-value="widgetModelValue(child.refId)"
                :protocol-default="protocolDefaults?.[child.refId]"
                :fallback="typeFallbacks[varsById.get(child.refId)?.type_uri]"
                :registry="registry"
                :registry-revision="registryRevision"
                :host="widgetHostAdapter"
                @update="(val) => onWidgetUpdate(child.refId, val)"
              />
              <p v-else-if="child.kind === 'paragraph'" class="eln-paragraph eln-layout-grid-full">
                <InlineFlow
                  :segments="child.segments"
                  :vars-by-id="varsById"
                  :auto-readonly-top-ids="autoReadonlyTopIds"
                  :is-readonly="isReadonly"
                  :form-data="formData"
                  :registry="registry"
                  :derived-state="derivedState"
                  :resolved-derived-value="resolvedDerivedValue"
                  :missing-inputs-for="missingInputsFor"
                  :standby-tooltip="standbyTooltip"
                  :field-placeholder="fieldPlaceholder"
                  @inline-input="onInlineInput"
                  @bool-change="onBoolChange"
                />
              </p>
            </template>
          </div>

          <!-- Explicit AIMD 2.0 `::: card title="..."` Section Container -->
          <section v-else-if="node.kind === 'layout_card'" class="eln-layout-card" data-testid="eln-layout-card">
            <div v-if="node.title" class="eln-layout-card-head">
              <strong>{{ node.title }}</strong>
            </div>
            <div class="eln-layout-card-body">
              <template v-for="(child, cIdx) in node.nodes" :key="cIdx">
                <p v-if="child.kind === 'paragraph'" class="eln-paragraph">
                  <InlineFlow
                    :segments="child.segments"
                    :vars-by-id="varsById"
                    :auto-readonly-top-ids="autoReadonlyTopIds"
                    :is-readonly="isReadonly"
                    :form-data="formData"
                    :registry="registry"
                    :derived-state="derivedState"
                    :resolved-derived-value="resolvedDerivedValue"
                    :missing-inputs-for="missingInputsFor"
                    :standby-tooltip="standbyTooltip"
                    :field-placeholder="fieldPlaceholder"
                    @inline-input="onInlineInput"
                    @bool-change="onBoolChange"
                  />
                </p>
                <div v-else-if="child.kind === 'widget_grid'" class="eln-widget-grid">
                  <template v-for="wItem in child.items" :key="wItem.refId">
                    <NotebookWidgetCell
                      v-if="varsById.get(wItem.refId)"
                      :ref-id="wItem.refId"
                      :var-def="varsById.get(wItem.refId)!"
                      :caption="wItem.caption"
                      :span="wItem.span"
                      variant="cell"
                      :auto-readonly="autoReadonlyTopIds.has(wItem.refId)"
                      :is-readonly="isReadonly"
                      :mode="mode"
                      :model-value="widgetModelValue(wItem.refId)"
                      :protocol-default="protocolDefaults?.[wItem.refId]"
                      :fallback="typeFallbacks[varsById.get(wItem.refId)?.type_uri]"
                      :registry="registry"
                      :registry-revision="registryRevision"
                      :host="widgetHostAdapter"
                      @update="(val) => onWidgetUpdate(wItem.refId, val)"
                    />
                  </template>
                </div>
                <NotebookWidgetCell
                  v-else-if="child.kind === 'rich_var' && varsById.get(child.refId)"
                  :ref-id="child.refId"
                  :var-def="varsById.get(child.refId)!"
                  :caption="child.caption"
                  variant="panel"
                  :auto-readonly="autoReadonlyTopIds.has(child.refId)"
                  :is-readonly="isReadonly"
                  :mode="mode"
                  :model-value="widgetModelValue(child.refId)"
                  :protocol-default="protocolDefaults?.[child.refId]"
                  :fallback="typeFallbacks[varsById.get(child.refId)?.type_uri]"
                  :registry="registry"
                  :registry-revision="registryRevision"
                  :host="widgetHostAdapter"
                  @update="(val) => onWidgetUpdate(child.refId, val)"
                />
              </template>
            </div>
          </section>

          <!-- Explicit AIMD 2.0 `::: callout tone="..."` Container -->
          <aside
            v-else-if="node.kind === 'layout_callout'"
            class="eln-callout"
            :class="`tone-${node.tone}`"
            data-testid="eln-layout-callout"
          >
            <div v-if="node.title" style="font-weight: 650; margin-bottom: 4px">{{ node.title }}</div>
            <template v-for="(child, cIdx) in node.nodes" :key="cIdx">
              <p v-if="child.kind === 'paragraph'" class="eln-paragraph" style="margin: 4px 0">
                <InlineFlow
                  :segments="child.segments"
                  :vars-by-id="varsById"
                  :auto-readonly-top-ids="autoReadonlyTopIds"
                  :is-readonly="isReadonly"
                  :form-data="formData"
                  :registry="registry"
                  :derived-state="derivedState"
                  :resolved-derived-value="resolvedDerivedValue"
                  :missing-inputs-for="missingInputsFor"
                  :standby-tooltip="standbyTooltip"
                  :field-placeholder="fieldPlaceholder"
                  @inline-input="onInlineInput"
                  @bool-change="onBoolChange"
                />
              </p>
            </template>
          </aside>

          <!-- Rich Embedded Variable Card (FileRef or Full-Panel Isomorphic Shadow DOM Type Plugin) -->
          <NotebookWidgetCell
            v-else-if="node.kind === 'rich_var' && varsById.get(node.refId)"
            :ref-id="node.refId"
            :var-def="varsById.get(node.refId)!"
            :caption="node.caption"
            :fig-no="figureCatalog.numByField.get(node.refId)"
            variant="panel"
            :auto-readonly="autoReadonlyTopIds.has(node.refId)"
            :is-readonly="isReadonly"
            :mode="mode"
            :model-value="widgetModelValue(node.refId)"
            :protocol-default="protocolDefaults?.[node.refId]"
            :fallback="typeFallbacks[varsById.get(node.refId)?.type_uri]"
            :registry="registry"
            :registry-revision="registryRevision"
            :host="widgetHostAdapter"
            @update="(val) => onWidgetUpdate(node.refId, val)"
          />

          <!-- Embedded Reagent / Reaction Table (`var_table_slot`) — Powered by AG Grid Spreadsheet! -->
          <section
            v-else-if="node.kind === 'var_table' && varsById.get(node.refId)"
            class="eln-embed-card"
            :data-field-id="node.refId" :data-follow-label="varsById.get(node.refId)?.label"
          >
            <div class="eln-embed-header">
              <div class="row-actions" style="gap: 8px">
                <strong>{{ humanizeTitle(String(varsById.get(node.refId)?.label || node.refId)) }}</strong>
                <span class="muted tabular" style="font-size: 12px">
                  {{ (formData[node.refId] || []).length }} row{{ (formData[node.refId] || []).length === 1 ? "" : "s" }}
                </span>
              </div>
              <div class="row-actions" style="gap: 6px">
                <span v-if="autoReadonlyRowCols.get(node.refId)?.size" class="badge badge-warm">
                  <Cpu :size="12" /> Auto-calculated
                </span>
                <button
                  v-if="isBrowserRuntime && !compact"
                  type="button"
                  class="btn btn-secondary btn-sm"
                  @click="tableModeOverride[node.refId] = useAgGridForTable(varsById.get(node.refId)!) ? 'form' : 'grid'"
                >
                  {{ useAgGridForTable(varsById.get(node.refId)!) ? "Simple Table" : "AG Grid" }}
                </button>
              </div>
            </div>

            <VarTableAgGrid
              v-if="useAgGridForTable(varsById.get(node.refId)!)"
              :table-id="node.refId"
              :columns="varsById.get(node.refId)?.columns ?? []"
              :rows="formData[node.refId] || []"
              :readonly="isReadonly"
              :derived-cols="autoReadonlyRowCols.get(node.refId) ?? new Set()"
              :derived-row-values="mergedTableDerived(node.refId)"
              :type-fallbacks="typeFallbacks"
              :registry="registry"
              @update-cell="(rid, cid, val) => updateGridCell(node.refId, rid, cid, val)"
              @reorder-rows="(ids) => reorderGridRows(node.refId, ids)"
              @add-row="addTableRow(varsById.get(node.refId)!)"
              @remove-row="(idx) => removeTableRow(node.refId, idx)"
            />

            <template v-else>
              <div class="data-table-wrap eln-var-table-wrap">
                <table class="data-table eln-var-table">
                  <thead>
                    <tr>
                      <th v-if="!isReadonly" style="width: 34px"></th>
                      <th :style="{ width: showTechDetails ? '104px' : '42px' }">{{ showTechDetails ? "_row_id" : "#" }}</th>
                      <th
                        v-for="col in varsById.get(node.refId)?.columns"
                        :key="col.id"
                        :class="{ 'col-derived': autoReadonlyRowCols.get(node.refId)?.has(col.id) }"
                      >
                        {{ humanizeTitle(String(col.label || humanizeIdentifier(col.id))) }}
                        <span v-if="autoReadonlyRowCols.get(node.refId)?.has(col.id)" class="badge badge-warm" style="margin-left: 4px">
                          calc
                        </span>
                      </th>
                      <th v-if="!isReadonly" style="width: 48px"></th>
                    </tr>
                  </thead>
                  <TransitionGroup tag="tbody" name="list-flow">
                    <tr
                      v-for="(row, ridx) in (formData[node.refId] || [])"
                      :key="row._row_id"
                      :draggable="!isReadonly"
                      class="drag-row"
                      :class="{
                        'is-dragging': draggingTableId === node.refId && draggingRowId === row._row_id,
                        'is-placeholder': draggingTableId === node.refId && draggingRowId === row._row_id,
                      }"
                      @dragstart="onRowDragStart(node.refId, row._row_id, $event)"
                      @dragover.prevent="onRowDragOver(node.refId, ridx)"
                      @dragend="onRowDragEnd"
                    >
                      <td v-if="!isReadonly">
                        <span class="drag-handle" title="Drag to reorder row">
                          <GripVertical :size="14" />
                        </span>
                      </td>
                      <td class="mono muted tabular">{{ showTechDetails ? row._row_id : String(ridx + 1).padStart(2, "0") }}</td>
                      <td
                        v-for="col in varsById.get(node.refId)?.columns"
                        :key="col.id"
                        :class="{ 'col-derived': autoReadonlyRowCols.get(node.refId)?.has(col.id) }"
                      >
                        <template v-if="autoReadonlyRowCols.get(node.refId)?.has(col.id)">
                          <strong class="mono tabular">
                            {{
                              workerDerived?.[node.refId]?.[row._row_id]?.[col.id] ??
                              liveDerived?.[node.refId]?.[row._row_id]?.[col.id] ??
                              initialDerived?.[node.refId]?.[row._row_id]?.[col.id] ??
                              "—"
                            }}
                          </strong>
                        </template>
                        <template v-else-if="usesCompactWidget(col)">
                          <WidgetSlot
                            :registry="registry"
                            :registry-revision="registryRevision"
                            :type-uri="col.type_uri"
                            mode="compact"
                            :readonly="isReadonly"
                            :model-value="row[col.id]"
                            :params="col.params ?? {}"
                            :fallback="typeFallbacks[col.type_uri]"
                            :host="widgetHostAdapter"
                            @update:model-value="(val) => onTableWidgetUpdate(node.refId, row, col.id, val)"
                          />
                        </template>
                        <template v-else-if="isReadonly">
                          <span class="mono tabular" style="white-space: pre-wrap; overflow-wrap: anywhere" :title="String(row[col.id] ?? '')">
                            {{ row[col.id] ?? "—" }}
                          </span>
                        </template>
                        <input
                          v-else-if="col.type_uri === 'airalogy.core/decimal' || col.type_uri === 'airalogy.core/integer'"
                          :value="row[col.id] ?? ''"
                          type="number"
                          step="any"
                          class="input eln-table-input tabular"
                          :title="String(row[col.id] ?? '')"
                          :data-testid="`table-cell-${node.refId}-${row._row_id}-${col.id}`" :data-follow-ref="`cell:${node.refId}:${row._row_id}:${col.id}`"
                          @input="onTableCellInput(node.refId, row, col, ($event.target as HTMLInputElement).value)"
                        />
                        <input
                          v-else
                          :value="row[col.id] ?? ''"
                          type="text"
                          class="input eln-table-input eln-table-input-str"
                          :title="String(row[col.id] ?? '')"
                          :data-testid="`table-cell-${node.refId}-${row._row_id}-${col.id}`" :data-follow-ref="`cell:${node.refId}:${row._row_id}:${col.id}`"
                          @input="onTableCellInput(node.refId, row, col, ($event.target as HTMLInputElement).value)"
                        />
                      </td>
                      <td v-if="!isReadonly">
                        <button
                          type="button"
                          class="btn btn-danger btn-sm hover-reveal"
                          title="Remove row"
                          @click="removeTableRow(node.refId, ridx)"
                        >
                          <Trash2 :size="13" />
                        </button>
                      </td>
                    </tr>
                  </TransitionGroup>
                </table>
              </div>

              <div v-if="!isReadonly" style="margin-top: 8px; display: flex; justify-content: space-between; align-items: center">
                <button type="button" class="btn btn-secondary btn-sm" @click="addTableRow(varsById.get(node.refId)!)">
                  + Add Row
                </button>
                <span class="muted" style="font-size: 12px">Drag handle to reorder rows</span>
              </div>
            </template>
          </section>

          <!-- Numbered Benchtop Step Card (`step_slot`) -->
          <section
            v-else-if="node.kind === 'step' && stepsById.get(node.refId)"
            class="eln-step-card"
            :class="{ completed: formSteps[node.refId]?.checked }"
            :data-step-id="node.refId" :data-follow-label="stepsById.get(node.refId)?.title"
          >
            <div class="eln-step-main">
              <button
                v-if="stepsById.get(node.refId)?.checkable !== false"
                type="button"
                class="eln-step-checkbox"
                :class="{ checked: formSteps[node.refId]?.checked }"
                :disabled="isReadonly"
                @click="!isReadonly && (formSteps[node.refId]!.checked = !formSteps[node.refId]!.checked)"
              >
                <Check v-if="formSteps[node.refId]?.checked" :size="13" :stroke-width="2.6" />
              </button>

              <div style="flex: 1; min-width: 0">
                <div class="row-actions" style="justify-content: space-between; gap: 8px">
                  <div class="row-actions" style="gap: 8px">
                    <span class="eln-step-num tabular">
                      STEP {{ String(stepsById.get(node.refId)?.ordinal).padStart(2, "0") }}
                    </span>
                    <strong class="eln-step-title">{{ stepsById.get(node.refId)?.title }}</strong>
                    <span v-if="stepsById.get(node.refId)?.required_check" class="badge badge-warn">Required</span>
                  </div>

                  <button
                    v-if="!isReadonly"
                    type="button"
                    class="btn btn-secondary btn-sm hover-reveal"
                    title="Add bench observation note"
                    @click="expandedNotes[node.refId] = !expandedNotes[node.refId]"
                  >
                    <MessageSquarePlus :size="13" />
                    <span>Note</span>
                  </button>
                </div>

                <div v-if="expandedNotes[node.refId] || (isReadonly && formSteps[node.refId]?.annotation)" style="margin-top: 8px">
                  <p v-if="isReadonly" class="eln-step-note-readonly">
                    Observation: {{ formSteps[node.refId]?.annotation }}
                  </p>
                  <div
                    v-else
                    class="eln-ag-wrap"
                    :data-replicated="formSteps[node.refId]?.annotation || 'Record bench observation, reagent lot, or deviation...'"
                  >
                    <textarea
                      v-model="formSteps[node.refId]!.annotation"
                      rows="2"
                      class="textarea eln-note-textarea"
                      placeholder="Record bench observation, reagent lot, or deviation..."
                    />
                  </div>
                </div>
              </div>
            </div>
          </section>

          <!-- Verification Check Strip (`check_slot` — Single Custom Braun Checkbox + Optional Annotation) -->
          <section
            v-else-if="node.kind === 'check' && checksById.get(node.refId)"
            class="eln-check-strip"
            :class="{
              checked: formChecks[node.refId]?.checked && !guardFailures.has(node.refId),
              'is-preview-locked': mode === 'preview',
            }"
            :data-check-id="node.refId"
          >
            <div class="eln-check-main">
              <label class="eln-check-label" :class="{ 'is-disabled': isReadonly || mode === 'preview' }">
                <input
                  v-model="formChecks[node.refId]!.checked"
                  type="checkbox"
                  class="sr-only-check"
                  :disabled="isReadonly || mode === 'preview'"
                />
                <span
                  class="eln-check-box"
                  :class="{
                    checked: formChecks[node.refId]?.checked,
                    'is-disabled': isReadonly || mode === 'preview',
                  }"
                >
                  <Check v-if="formChecks[node.refId]?.checked" :size="12" :stroke-width="3" />
                </span>
                <span class="eln-check-text">{{ checksById.get(node.refId)?.title }}</span>
              </label>

              <div class="row-actions" style="gap: 6px; flex-shrink: 0">
                <span v-if="mode === 'preview'" class="eln-check-preview-hint">{{ t('Sign-off in Run') }}</span>
                <span
                  v-if="checksById.get(node.refId)?.required"
                  class="badge"
                  :class="formChecks[node.refId]?.checked && !guardFailures.has(node.refId) ? 'badge-success' : 'badge-warn'"
                >
                  {{ formChecks[node.refId]?.checked && !guardFailures.has(node.refId) ? t("Signed") : t("QC Gate") }}
                </span>
                <button
                  v-if="!isReadonly && mode === 'entry'"
                  type="button"
                  class="icon-btn hover-reveal"
                  title="Add QC verification note"
                  @click="expandedCheckNotes[node.refId] = !expandedCheckNotes[node.refId]"
                >
                  <MessageSquarePlus :size="13" />
                </button>
              </div>
            </div>

            <p
              v-if="mode === 'entry' && (showGuardFailures || formChecks[node.refId]?.checked) && guardFailures.has(node.refId)"
              role="alert"
              style="color: var(--danger); margin: 8px 0 0; font-size: 13px"
            >{{ guardFailures.get(node.refId) }}</p>
            <div
              v-if="expandedCheckNotes[node.refId] || (isReadonly && formChecks[node.refId]?.annotation)"
              class="eln-check-note"
            >
              <p v-if="isReadonly" class="eln-step-note-readonly">
                {{ t("Note") }} · {{ formChecks[node.refId]?.annotation }}
              </p>
              <div
                v-else
                class="eln-ag-wrap"
                :data-replicated="formChecks[node.refId]?.annotation || 'Add QC calibration reading or deviation note...'"
              >
                <textarea
                  v-model="formChecks[node.refId]!.annotation"
                  rows="2"
                  class="textarea eln-note-textarea"
                  placeholder="Add QC calibration reading or deviation note..."
                />
              </div>
            </div>
          </section>

          <!-- Temporal Stage Section Divider (`stage_slot`) -->
          <section
            v-else-if="node.kind === 'stage' && stagesById.get(node.refId)"
            :id="node.anchorId"
            class="eln-stage-banner"
            :data-stage-id="node.refId"
          >
            <div class="eln-stage-left">
              <span class="eln-stage-ordinal tabular">
                STAGE {{ String(stagesById.get(node.refId)?.ordinal ?? 1).padStart(2, "0") }}
              </span>
              <h2 class="eln-stage-title">{{ stagesById.get(node.refId)?.title }}</h2>
            </div>
            <span
              v-if="stagesById.get(node.refId)?.schedule"
              class="eln-stage-offset tabular"
            >
              <CalendarClock :size="12" />
              {{ formatStageOffset(stagesById.get(node.refId)?.schedule) }}
            </span>
          </section>

          <!-- Ephemeral Benchtop Utility Cue (`utility_slot` — never persisted in record.data) -->
          <section
            v-else-if="node.kind === 'utility' && utilitiesById.get(node.refId)"
            class="eln-utility-cue"
            :data-utility-slot-id="node.refId"
          >
            <div class="eln-utility-head">
              <div class="eln-utility-meta">
                <Wrench :size="13" />
                <strong>{{ utilitiesById.get(node.refId)?.title }}</strong>
                <span class="eln-utility-tag">Benchtop Tool · Non-Blocking</span>
              </div>
              <button
                v-if="benchUtilities"
                type="button"
                class="btn btn-secondary btn-sm"
                title="Float this instrument on your benchtop while scrolling"
                @click="
                  benchUtilities.openUtility(
                    String(utilitiesById.get(node.refId)?.utility_uri),
                    utilitiesById.get(node.refId)?.preset_config ?? {},
                    String(utilitiesById.get(node.refId)?.title ?? node.refId),
                    utilitiesById.get(node.refId)?.stage_id ?? null,
                  )
                "
              >
                <Wrench :size="12" />
                Float on Bench
              </button>
            </div>
            <UtilityMountHost
              v-if="benchUtilities"
              :registry="benchUtilities.registry"
              :utility-uri="String(utilitiesById.get(node.refId)?.utility_uri)"
              :instance-id="`nb_${node.refId}`"
              :title="String(utilitiesById.get(node.refId)?.title ?? node.refId)"
              :config="utilitiesById.get(node.refId)?.preset_config ?? {}"
              surface="protocol"
              :stage-id="utilitiesById.get(node.refId)?.stage_id ?? null"
            />
          </section>

          <!-- Plugin Extension Block Slot (`extension_block`) -->
          <section
            v-else-if="node.kind === 'extension_block' && extBlocksById.get(node.refId)"
            class="eln-embed-card"
            :data-extension-block-id="node.refId"
          >
            <div class="eln-embed-header">
              <strong>{{ node.refId }}</strong>
              <span class="badge badge-info mono">{{ extBlocksById.get(node.refId)?.block_uri }}</span>
            </div>
            <WidgetSlot
              :registry="registry"
              :registry-revision="registryRevision"
              :type-uri="extBlocksById.get(node.refId)!.block_uri"
              :mode="isReadonly ? 'readonly' : 'editor'"
              :readonly="isReadonly"
              :model-value="formExtensionData[node.refId]"
              :params="extBlocksById.get(node.refId)?.payload ?? extBlocksById.get(node.refId)?.config ?? {}"
              :fallback="blockFallbacks?.[extBlocksById.get(node.refId)!.block_uri] ?? typeFallbacks[extBlocksById.get(node.refId)!.block_uri]"
              :host="widgetHostAdapter"
              @update:model-value="(val) => (formExtensionData[node.refId] = val)"
            />
          </section>
        </template>
      </div>

      <!-- Sticky Benchtop Focus Action Bar -->
      <div
        v-if="focusMode && mode === 'entry'"
        class="eln-focus-bar"
        data-testid="focus-action-bar"
      >
        <div class="eln-focus-bar-left">
          <div class="eln-focus-timer">
            <Timer :size="14" />
            <span class="mono tabular">{{ formattedTimer }}</span>
            <button
              type="button"
              class="eln-focus-icon-btn"
              :title="timerRunning ? 'Pause timer' : 'Start timer'"
              @click="toggleTimer"
            >
              <Pause v-if="timerRunning" :size="12" />
              <Play v-else :size="12" />
            </button>
            <button
              v-if="timerSeconds > 0"
              type="button"
              class="eln-focus-icon-btn"
              title="Reset timer"
              @click="resetTimer"
            >
              <RotateCcw :size="12" />
            </button>
          </div>
          <span v-if="unconfirmedVoiceCount > 0" class="eln-focus-voice-warn" data-testid="focus-voice-gate">
            {{ unconfirmedVoiceCount }} voice draft{{ unconfirmedVoiceCount === 1 ? "" : "s" }} to confirm
          </span>
        </div>

        <div class="eln-focus-bar-right">
          <button
            v-if="focusStages.length > 1 && activeStageIdx > 0"
            type="button"
            class="btn btn-secondary btn-sm"
            @click="selectFocusStage(activeStageIdx - 1)"
          >
            <ChevronLeft :size="13" />
            <span>Previous</span>
          </button>
          <LoadingButton
            variant="secondary"
            size="sm"
            :loading="savingDraft"
            :disabled="savingCommit"
            @click="emitSubmit('draft')"
          >
            Save Draft
          </LoadingButton>
          <LoadingButton
            variant="primary"
            size="sm"
            :loading="isLastFocusStage && savingCommit"
            :disabled="savingDraft || unconfirmedVoiceCount > 0 || (isLastFocusStage && contradictorySteps.length > 0)"
            test-id="focus-seal-next-btn"
            @click="advanceOrSealFocusStage"
          >
            <span>{{ isLastFocusStage ? "Commit & Sign (⌘↵)" : "Seal Stage & Next (⌘↵)" }}</span>
          </LoadingButton>
        </div>
      </div>

      <!-- Entry Sign-Off Footer -->
      <footer v-if="mode === 'entry' && (!focusMode || isLastFocusStage)" class="eln-signoff-footer">
        <div class="field-row" style="margin-bottom: 12px">
          <div class="row-actions" style="justify-content: space-between; margin-bottom: 4px">
            <label class="field-label" style="margin: 0">{{ t('Notebook Sign-off Comment (optional)') }}</label>
            <button
              v-if="focusMode && voiceSupported"
              type="button"
              class="eln-voice-btn"
              :class="{ 'is-listening': activeVoiceField === '__comment__' }"
              data-testid="voice-btn-comment"
              @click="toggleVoiceDictation('__comment__', () => String(formComment ?? ''), (next) => { formComment = next; })"
            >
              <MicOff v-if="activeVoiceField === '__comment__'" :size="13" />
              <Mic v-else :size="13" />
              <span>{{ activeVoiceField === "__comment__" ? "Stop" : "Dictate" }}</span>
            </button>
          </div>
          <div
            class="eln-ag-wrap"
            :data-replicated="formComment || 'e.g. Verified observation, control condition met, or anomaly noted'"
          >
            <textarea
              v-model="formComment"
              rows="1"
              class="textarea eln-note-textarea"
              placeholder="e.g. Verified observation, control condition met, or anomaly noted"
              @input="confirmVoiceField('__comment__')"
            />
          </div>
          <div v-if="unconfirmedVoice.__comment__" class="eln-voice-badge" data-testid="voice-draft-comment">
            <span>Voice draft · confirm before committing</span>
            <button type="button" class="eln-voice-confirm" @click="confirmVoiceField('__comment__')">
              Confirm
            </button>
          </div>
        </div>
        <div class="row-actions" style="justify-content: space-between">
          <span class="muted" style="font-size: 12px">
            {{
              unconfirmedVoiceCount > 0
                ? `Confirm ${unconfirmedVoiceCount} dictated field${unconfirmedVoiceCount === 1 ? "" : "s"} before committing.`
                : showTechDetails
                  ? "Commit seals canonical RFC 8785 JCS SHA-256 content + revision chain digests."
                  : t("Committing seals a permanent, tamper-evident revision in your project notebook.")
            }}
          </span>
          <div class="row-actions">
            <LoadingButton
              variant="secondary"
              :loading="savingDraft"
              :disabled="savingCommit"
              test-id="save-draft-btn"
              @click="emitSubmit('draft')"
            >
              {{ editingRevision ? `Save Draft (rev ${editingRevision.revision + 1})` : t("Save Draft") }}
            </LoadingButton>
            <LoadingButton
              variant="primary"
              :loading="savingCommit"
              :disabled="savingDraft || contradictorySteps.length > 0 || unconfirmedVoiceCount > 0"
              test-id="commit-record-btn"
              @click="emitSubmit('committed')"
            >
              <ShieldCheck :size="14" />
              <span>
                {{
                  editingRevision
                    ? showTechDetails
                      ? `Commit rev ${editingRevision.revision + 1} (JCS SHA-256)`
                      : `Commit rev ${editingRevision.revision + 1}`
                    : showTechDetails
                      ? "Commit & Sign (JCS SHA-256)"
                      : t("Commit & Sign Record")
                }}
              </span>
            </LoadingButton>
          </div>
        </div>
      </footer>

      <!-- Archival Footer (strictly distinguishes Lifecycle vs Cryptographic Integrity) -->
      <footer v-else-if="mode === 'archive' && recordMeta" class="eln-archive-seal">
        <div class="row-actions" style="justify-content: space-between">
          <div v-if="lifecycleStatus === 'draft'" class="row-actions" style="gap: 8px">
            <strong>Uncommitted Draft Snapshot</strong>
            <span class="muted" style="font-size: 12px">Draft state — resume and commit to seal final record</span>
          </div>
          <div v-else-if="integrityStatus === 'failed'" class="row-actions" style="gap: 8px">
            <ShieldAlert :size="16" style="color: var(--danger)" />
            <strong>Integrity Verification Failed</strong>
            <span class="muted" style="font-size: 12px">Digest or revision chain mismatch detected</span>
          </div>
          <div v-else-if="lifecycleStatus === 'committed' && integrityStatus === 'verified'" class="row-actions" style="gap: 8px">
            <ShieldCheck :size="16" style="color: var(--success)" />
            <strong>{{ showTechDetails ? "Tamper-Evident RFC 8785 JCS Integrity Seal" : "Verified Experimental Record" }}</strong>
            <span v-if="!showTechDetails" class="muted" style="font-size: 12px">Protected against tampering</span>
          </div>
          <div v-else class="row-actions" style="gap: 8px">
            <strong>{{ lifecycleStatus === "voided" ? "Voided Experimental Record" : "Committed Experimental Record" }}</strong>
            <span v-if="!showTechDetails" class="muted" style="font-size: 12px">Envelope signature unverified</span>
          </div>

          <button
            v-if="!showTechDetails && recordMeta.integrity?.content_digest"
            type="button"
            class="btn btn-secondary btn-sm"
            @click="toggleTechDetails(true)"
          >
            Inspect Signature
          </button>
        </div>
        <div v-if="showTechDetails" class="grid-2" style="gap: 8px; margin-top: 10px">
          <div>
            <div class="muted" style="font-size: 11.5px">Portable Content Digest</div>
            <code class="digest-chip">{{ recordMeta.integrity?.content_digest }}</code>
          </div>
          <div>
            <div class="muted" style="font-size: 11.5px">Revision Chain Digest</div>
            <code class="digest-chip">{{ recordMeta.integrity?.revision_digest }}</code>
          </div>
        </div>
      </footer>

      <!-- Preview Digest Colophon -->
      <footer v-else-if="showTechDetails" class="eln-archive-seal">
        <div class="row-actions" style="justify-content: space-between">
          <span class="muted" style="font-size: 12px">Immutable Protocol IR Digest</span>
          <code class="digest-chip">{{ protocolIr.ir_digest }}</code>
        </div>
      </footer>
    </article>

    <!-- Braun Darkroom Scientific Figure Lightbox -->
    <Teleport to="body">
      <div
        v-if="activeLightboxFigure"
        class="eln-lightbox-backdrop"
        data-testid="figure-lightbox"
        @click.self="lightboxIndex = null"
      >
        <div class="eln-lightbox-shell">
          <div class="eln-lightbox-header">
            <div class="row-actions" style="gap: 10px">
              <span class="eln-fig-badge mono">FIG. {{ activeLightboxFigure.figNo }}</span>
              <strong>{{ activeLightboxFigure.caption }}</strong>
              <span class="mono muted" style="font-size: 11.5px">{{ activeLightboxFigure.refId }}</span>
            </div>
            <div class="row-actions" style="gap: 6px">
              <span class="mono muted" style="font-size: 11.5px">
                {{ (lightboxIndex ?? 0) + 1 }} / {{ figureCatalog.viewable.length }}
              </span>
              <button
                v-if="figureCatalog.viewable.length > 1"
                type="button"
                class="icon-btn"
                title="Previous figure (←)"
                @click="lightboxIndex = ((lightboxIndex ?? 0) - 1 + figureCatalog.viewable.length) % figureCatalog.viewable.length"
              >
                <ChevronLeft :size="15" />
              </button>
              <button
                v-if="figureCatalog.viewable.length > 1"
                type="button"
                class="icon-btn"
                title="Next figure (→)"
                @click="lightboxIndex = ((lightboxIndex ?? 0) + 1) % figureCatalog.viewable.length"
              >
                <ChevronRight :size="15" />
              </button>
              <button type="button" class="icon-btn" title="Close (Esc)" @click="lightboxIndex = null">
                <X :size="15" />
              </button>
            </div>
          </div>

          <div class="eln-lightbox-stage">
            <img
              :src="artifactUrlFor(String(activeLightboxFigure.artifact?.artifact_id ?? ''))"
              :alt="activeLightboxFigure.caption"
              class="eln-lightbox-img"
            />
          </div>

          <div class="eln-lightbox-footer">
            <div style="min-width: 0">
              <strong v-if="activeLightboxFigure.artifact?.filename" style="font-size: 12.5px; margin-right: 8px">
                {{ activeLightboxFigure.artifact.filename }}
              </strong>
              <code class="digest-chip">{{ activeLightboxFigure.artifact?.sha256 || activeLightboxFigure.artifact?.artifact_id }}</code>
            </div>
            <a
              :href="artifactUrlFor(String(activeLightboxFigure.artifact?.artifact_id ?? ''))"
              :download="activeLightboxFigure.artifact?.filename || activeLightboxFigure.refId"
              target="_blank"
              class="btn btn-secondary btn-sm"
              style="text-decoration: none"
            >
              Download Full Resolution
            </a>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.eln-stage-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 22px 0 12px;
  padding: 10px 0 8px;
  border-top: 2px solid var(--text-primary);
  border-bottom: 1px solid var(--border-subtle);
}
.eln-stage-left {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}
.eln-stage-ordinal {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--braun-orange);
  flex-shrink: 0;
}
.eln-stage-title {
  margin: 0;
  font-family: var(--font-editorial);
  font-size: 18px;
  font-weight: 600;
  color: var(--text-primary);
}
.eln-stage-offset {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--paper-anodized);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 560;
  flex-shrink: 0;
}
.eln-utility-cue {
  margin: 12px 0;
  padding: 10px 12px;
  border-radius: var(--radius-control);
  background: var(--paper-warm);
  border: 1px dashed var(--border-strong);
}
.eln-utility-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.eln-utility-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--text-primary);
}
.eln-utility-tag {
  font-size: 11px;
  color: var(--text-muted);
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--paper-anodized);
}
.eln-shell.is-focus-mode {
  grid-template-columns: minmax(0, 780px);
  justify-content: center;
}
.eln-focus-rail {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  padding: 10px 0 12px;
  margin-bottom: 10px;
  border-bottom: 1px solid var(--border-subtle);
}
.eln-focus-step {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
.eln-focus-step.is-active {
  background: var(--text-primary);
  border-color: var(--text-primary);
  color: var(--bg-surface);
}
.eln-focus-step.is-sealed:not(.is-active) {
  border-color: rgba(4, 120, 87, 0.35);
  color: #047857;
  background: rgba(4, 120, 87, 0.05);
}
.eln-focus-step-num {
  display: inline-flex;
  align-items: center;
  font-family: var(--font-mono);
  font-size: 11px;
}
.eln-focus-step-title {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.eln-focus-bar {
  position: sticky;
  bottom: 12px;
  z-index: 20;
  margin-top: 22px;
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.eln-focus-bar-left,
.eln-focus-bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.eln-focus-timer {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--paper-warm);
  border: 1px solid var(--border-subtle);
  font-size: 12.5px;
  color: var(--text-primary);
}
.eln-focus-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-primary);
  cursor: pointer;
}
.eln-focus-voice-warn {
  font-size: 12px;
  font-weight: 500;
  color: #b45309;
}
.eln-voice-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 7px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 11.5px;
  cursor: pointer;
  flex-shrink: 0;
}
.eln-voice-btn.is-listening {
  border-color: var(--braun-orange);
  color: var(--braun-orange);
  background: rgba(234, 88, 12, 0.06);
}
.eln-voice-badge {
  margin-top: 5px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  color: #b45309;
  background: rgba(180, 83, 9, 0.08);
  border: 1px solid rgba(180, 83, 9, 0.28);
}
.eln-voice-confirm {
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid rgba(180, 83, 9, 0.4);
  background: var(--bg-surface);
  color: #92400e;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
</style>
