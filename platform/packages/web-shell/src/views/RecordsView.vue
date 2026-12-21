<script setup lang="ts">
import {worldTime} from "../world.js";
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, provide, ref, watch } from "vue";
import { Download, FileArchive, GitBranch, GitCompare, PanelLeftOpen, PencilLine, ShieldCheck } from "@lucide/vue";
import { AnimatePresence, M as Motion } from "motion-v";
import type { ResolvedRefSummary } from "@airalogy/spec";
import type { FallbackSpec, WidgetRegistry } from "@airalogy/plugin-sdk-web";
import { RESOLVED_REFS_KEY } from "../composables/useArtifactManager.js";
import { useResizablePane } from "../composables/useResizablePane.js";
import {
  exportAiraUrl,
  importAiraApi,
  invokeCommand,
  saveNotebookRecord,
  type NotebookSubmitPayload,
  type ProtocolSummary,
  type RecordVerificationMap,
} from "../api.js";
import AimdNotebookRenderer from "../components/AimdNotebookRenderer.vue";
import PaneResizer from "../components/PaneResizer.vue";
import QuickRecordEntryBar from "../components/records/QuickRecordEntryBar.vue";
import RecordsProtocolRail, { type RecordProtocolGroup } from "../components/records/RecordsProtocolRail.vue";
import UiSelect, { type UiSelectOption } from "../components/UiSelect.vue";
import LoadingButton from "../components/motion/LoadingButton.vue";
import SegmentedTabs from "../components/motion/SegmentedTabs.vue";
import { useLanguage } from "../composables/useLanguage.js";
import { EASE_OUT_EXPO, SPRING_SNAPPY } from "../components/motion/motionPresets.js";
import { humanizeDateTime, humanizeTitle, showTechDetails } from "../utils/humanize.js";

const RiveVisual = defineAsyncComponent(() => import("../components/RiveVisual.vue"));
const RecordDiffPanel = defineAsyncComponent(() => import("../components/RecordDiffPanel.vue"));
const BatchSpreadsheetImport = defineAsyncComponent(() => import("../components/records/BatchSpreadsheetImport.vue"));
const RecordsAgGrid = defineAsyncComponent(() => import("../components/grid/RecordsAgGrid.vue"));

const drawerPane = useResizablePane({
  storageKey: "record-drawer",
  defaultWidth: 900,
  minWidth: 520,
  maxWidth: () => (typeof window !== "undefined" ? Math.round(window.innerWidth * 0.94) : 1200),
  direction: "left",
});

const props = withDefaults(
  defineProps<{
    orgId: string;
    projectId: string;
    protocols: ProtocolSummary[];
    protocolRecordCounts?: Record<string, number>;
    initialProtocolId?: string;
    initialVersion?: string;
    initialRecordId?: string;
    initialMode?: string;
    resetSeq?: number;
    registry: WidgetRegistry;
    registryRevision?: number;
    typeFallbacks: Record<string, FallbackSpec>;
    canDelegate?: boolean;
  }>(),
  { protocolRecordCounts: () => ({}), resetSeq: 0, canDelegate: false },
);

const emit = defineEmits<{
  (e: "changed"): void;
  (e: "delegate", protocolId: string | null, event: MouseEvent): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const subTab = ref<string>("table");
const language = useLanguage();
const t = (en: string, zh: string) => language.value.preferences.ui === "zh-CN" ? zh : en;
const tabDirection = ref<"view-forward" | "view-back">("view-forward");
const selectedProtocolRef = ref("");
const activeIr = ref<Record<string, any> | null>(null);
const records = ref<Array<Record<string, any>>>([]);
const recordVerifications = ref<RecordVerificationMap>({});
const resolvedRefs = ref<Record<string, ResolvedRefSummary>>({});
const snapshots = ref<Array<Record<string, any>>>([]);
provide(
  RESOLVED_REFS_KEY,
  computed(() => resolvedRefs.value),
);
let protocolLoadSeq = 0;

function formatProtocolRef(p: ProtocolSummary): string {
  return `${p.protocol_id}@${p.version}`;
}

const selectedProtocolParts = computed(() => {
  const raw = selectedProtocolRef.value;
  const atIdx = raw.indexOf("@");
  if (atIdx === -1) return { protocolId: raw, version: "" };
  return {
    protocolId: raw.slice(0, atIdx),
    version: raw.slice(atIdx + 1),
  };
});
const inspectedRecord = ref<Record<string, any> | null>(null);
const inspectedRevisions = ref<Array<Record<string, any>>>([]);
const inspectedChainVerified = ref(true);
const inspectedChainErrors = ref<string[]>([]);
const drawerMode = ref<"notebook" | "diff">("notebook");
const editingRecord = ref<Record<string, any> | null>(null);
const quickHandoffSeed = ref<{
  data: Record<string, any>;
  steps: Record<string, { checked: boolean; annotation?: string | null }>;
  checks: Record<string, { checked: boolean; annotation?: string | null }>;
} | null>(null);
const snapshotDiff = ref<Record<string, any> | null>(null);

const savingDraft = ref(false);
const savingCommit = ref(false);
const freezingSnapshot = ref(false);
const importingAira = ref(false);
const airaImportReport = ref<Record<string, any> | null>(null);
const focusModeRequested = ref(false);

const recordsRootEl = ref<HTMLElement | null>(null);
const recordsContainerWidth = ref(1200);
const railCollapsed = ref(false);
let rootRo: ResizeObserver | null = null;
let rootRoRaf: number | null = null;

function onRecordsEsc(ev: KeyboardEvent) {
  if (ev.key === "Escape" && inspectedRecord.value) inspectedRecord.value = null;
}
onMounted(() => {
  if (typeof window !== "undefined") window.addEventListener("keydown", onRecordsEsc);
  if (recordsRootEl.value) {
    recordsContainerWidth.value = recordsRootEl.value.clientWidth || 1200;
    if (typeof ResizeObserver !== "undefined") {
      rootRo = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect.width;
        if (!w || w <= 0 || w === recordsContainerWidth.value) return;
        if (rootRoRaf !== null) cancelAnimationFrame(rootRoRaf);
        rootRoRaf = requestAnimationFrame(() => {
          rootRoRaf = null;
          recordsContainerWidth.value = w;
        });
      });
      rootRo.observe(recordsRootEl.value);
    }
  }
});
onBeforeUnmount(() => {
  if (typeof window !== "undefined") window.removeEventListener("keydown", onRecordsEsc);
  if (rootRoRaf !== null) cancelAnimationFrame(rootRoRaf);
  rootRo?.disconnect();
});

const SUB_TAB_ORDER = ["table", "new", "batch"];
const subTabs = computed(() => [
  { id: "table", label: "Records Table", badge: records.value.length },
  {
    id: "new",
    label: editingRecord.value
      ? `Editing rev ${editingRecord.value.revision} → rev ${Number(editingRecord.value.revision) + 1}`
      : "+ New Record Notebook",
    testId: "tab-new-record",
  },
  { id: "batch", label: activeProtocolGroup.value?.latest.reference_only ? t("Snapshots", "快照") : "Batch Import & Snapshots", badge: snapshots.value.length },
].filter((tab) => tab.id !== "new" || !activeProtocolGroup.value?.latest.reference_only || editingRecord.value));

function switchSubTab(next: string) {
  if(worldTime&&next!=="table")return;
  const prevIdx = SUB_TAB_ORDER.indexOf(subTab.value);
  const nextIdx = SUB_TAB_ORDER.indexOf(next);
  tabDirection.value = nextIdx >= prevIdx ? "view-forward" : "view-back";
  subTab.value = next;
}

async function openRecordDrawer(rec: Record<string, any>, initialMode: "notebook" | "diff" = "notebook") {
  inspectedRecord.value = rec;
  drawerMode.value = initialMode;
  inspectedRevisions.value = [rec];
  inspectedChainVerified.value = true;
  inspectedChainErrors.value = [];
  if (!props.projectId) return;
  try {
    const res = await invokeCommand<{
      revisions: Array<Record<string, any>>;
      chain_verified: boolean;
      chain_errors: string[];
    }>("records.list_revisions", {
      project_id: props.projectId,
      record_id: rec.record_id,
    });
    if (res.result && inspectedRecord.value?.record_id === rec.record_id) {
      inspectedRevisions.value = res.result.revisions;
      inspectedChainVerified.value = res.result.chain_verified;
      inspectedChainErrors.value = res.result.chain_errors ?? [];
      const latest = res.result.revisions[res.result.revisions.length - 1];
      if (latest) inspectedRecord.value = latest;
    }
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  }
}

function startResumeOrRevise(rec: Record<string, any>) {
  editingRecord.value = rec;
  quickHandoffSeed.value = null;
  inspectedRecord.value = null;
  switchSubTab("new");
}

function startFreshRecord() {
  editingRecord.value = null;
  quickHandoffSeed.value = null;
  switchSubTab("new");
}

const irVars = computed(() => (activeIr.value?.fields?.vars ?? []) as Array<Record<string, any>>);
const irAssigners = computed(() => (activeIr.value?.assigners?.nodes ?? []) as Array<Record<string, any>>);

const autoReadonlyTopIds = computed(() => {
  const s = new Set<string>();
  for (const n of irAssigners.value) {
    if (
      n.scope === "record" &&
      (n.trigger_mode === "auto_readonly" || (n.trigger_mode === "manual" && !n.allow_override))
    ) {
      for (const o of n.outputs) s.add(o);
    }
  }
  return s;
});

async function loadSelectedProtocol() {
  const { protocolId, version } = selectedProtocolParts.value;
  const targetProjectId = props.projectId;
  if (!targetProjectId || !protocolId) {
    activeIr.value = null;
    records.value = [];
    recordVerifications.value = {};
    resolvedRefs.value = {};
    snapshots.value = [];
    return;
  }
  const seq = ++protocolLoadSeq;
  const [protoRes, recRes, snapRes] = await Promise.all([
    invokeCommand<{ ir: Record<string, any> }>("protocols.get", {
      project_id: targetProjectId,
      protocol_id: protocolId,
      ...(version ? { version } : {}),
    }),
    invokeCommand<{
      items: Array<Record<string, any>>;
      verification?: RecordVerificationMap;
      resolved_refs?: Record<string, ResolvedRefSummary>;
    }>("records.list", {
      project_id: targetProjectId,
      protocol_id: protocolId,
      ...(version ? { protocol_version: version } : {}),
    }),
    worldTime ? {result:{items:[]}} : invokeCommand<{ items: Array<Record<string, any>> }>("records.list_snapshots", {
      project_id: targetProjectId,
      protocol_id: protocolId,
    }).catch(() => ({ status: "ok" as const, result: { items: [] } })),
  ]);
  if (seq !== protocolLoadSeq || props.projectId !== targetProjectId) return;
  activeIr.value = protoRes.result?.ir ?? null;
  records.value = recRes.result?.items ?? [];
  recordVerifications.value = recRes.result?.verification ?? {};
  resolvedRefs.value = recRes.result?.resolved_refs ?? {};
  snapshots.value = snapRes.result?.items ?? [];
  if (props.initialMode === "batch" && !props.initialRecordId) {
    switchSubTab("batch");
  }
  if (props.initialRecordId && (!inspectedRecord.value || inspectedRecord.value.record_id !== props.initialRecordId)) {
    const matchedRec = records.value.find((r) => r.record_id === props.initialRecordId);
    if (matchedRec) {
      if (props.initialMode === "revise" || props.initialMode === "focus") {
        focusModeRequested.value = props.initialMode === "focus";
        startResumeOrRevise(matchedRec);
      } else {
        const mode = props.initialMode === "diff" ? "diff" : "notebook";
        void openRecordDrawer(matchedRec, mode);
      }
    }
  }
}

watch(
  () => props.projectId,
  (nextProj, prevProj) => {
    if (prevProj !== undefined && nextProj !== prevProj) {
      protocolLoadSeq += 1;
      editingRecord.value = null;
      inspectedRecord.value = null;
      activeIr.value = null;
      records.value = [];
      recordVerifications.value = {};
      snapshots.value = [];
      selectedProtocolRef.value = "";
    }
  },
);

watch(
  () => props.resetSeq,
  (next, prev) => {
    if (prev !== undefined && next !== prev) {
      inspectedRecord.value = null;
      editingRecord.value = null;
      quickHandoffSeed.value = null;
      if (subTab.value !== "table") switchSubTab("table");
    }
  },
);

watch(
  () => [props.protocols, props.initialProtocolId, props.initialVersion, props.protocolRecordCounts],
  () => {
    const validRefs = new Set(props.protocols.map(formatProtocolRef));
    if (props.initialProtocolId) {
      if (validRefs.has(props.initialProtocolId)) {
        selectedProtocolRef.value = props.initialProtocolId;
      } else {
        const matched = props.protocols.find((p) => p.protocol_id === props.initialProtocolId &&
          (!props.initialVersion || p.version === props.initialVersion));
        if (matched) selectedProtocolRef.value = formatProtocolRef(matched);
      }
    }
    if ((!selectedProtocolRef.value || !validRefs.has(selectedProtocolRef.value)) && props.protocols.length > 0) {
      const withRecords = props.protocols.find((p) => (props.protocolRecordCounts[p.protocol_id] ?? 0) > 0);
      selectedProtocolRef.value = formatProtocolRef(withRecords ?? props.protocols[0]!);
    } else if (
      !props.initialProtocolId &&
      selectedProtocolRef.value &&
      (props.protocolRecordCounts[selectedProtocolParts.value.protocolId] ?? 0) === 0
    ) {
      const withRecords = props.protocols.find((p) => (props.protocolRecordCounts[p.protocol_id] ?? 0) > 0);
      if (withRecords && records.value.length === 0) {
        selectedProtocolRef.value = formatProtocolRef(withRecords);
      }
    } else if (props.protocols.length === 0) {
      selectedProtocolRef.value = "";
    }
    void loadSelectedProtocol();
  },
  { immediate: true },
);

watch(selectedProtocolRef, () => {
  inspectedRecord.value = null;
  editingRecord.value = null;
  quickHandoffSeed.value = null;
  if (subTab.value === "new" && activeProtocolGroup.value?.latest.reference_only) switchSubTab("table");
  void loadSelectedProtocol();
});

watch(
  () => [props.initialRecordId, props.initialMode] as const,
  ([recId, modeRaw]) => {
    if (!recId) return;
    const matchedRec = records.value.find((r) => r.record_id === recId);
    if (matchedRec && (!inspectedRecord.value || inspectedRecord.value.record_id !== recId)) {
      if (modeRaw === "revise" || modeRaw === "focus") {
        focusModeRequested.value = modeRaw === "focus";
        startResumeOrRevise(matchedRec);
      } else {
        const mode = modeRaw === "diff" ? "diff" : "notebook";
        void openRecordDrawer(matchedRec, mode);
      }
    }
  },
);

async function onNotebookSubmit(payload: NotebookSubmitPayload) {
  if (!activeIr.value) return;
  const boundProtoId = String(activeIr.value.protocol?.id ?? selectedProtocolParts.value.protocolId);
  const boundVersion = String(activeIr.value.protocol?.version ?? selectedProtocolParts.value.version);
  const boundDigest = String(activeIr.value.ir_digest ?? "");
  if (payload.lifecycleState === "draft") savingDraft.value = true;
  else savingCommit.value = true;
  try {
    const outcome = await saveNotebookRecord({
      projectId: props.projectId,
      protocolId: boundProtoId,
      protocolVersion: boundVersion,
      irDigest: boundDigest,
      payload,
      editingRecord: editingRecord.value,
    });
    if (outcome.status === "pending_approval") {
      emit("notify", "info", outcome.message);
      emit("changed");
      return;
    }
    editingRecord.value = null;
    quickHandoffSeed.value = null;
    emit("notify", "success", outcome.message);
    await loadSelectedProtocol();
    emit("changed");
    switchSubTab("table");
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    savingDraft.value = false;
    savingCommit.value = false;
  }
}

async function onQuickRecordSubmit(
  payload: NotebookSubmitPayload,
  onDone: (committed: boolean) => void,
) {
  if (!activeIr.value) {
    onDone(false);
    return;
  }
  const boundProtoId = String(activeIr.value.protocol?.id ?? selectedProtocolParts.value.protocolId);
  const boundVersion = String(activeIr.value.protocol?.version ?? selectedProtocolParts.value.version);
  const boundDigest = String(activeIr.value.ir_digest ?? "");
  if (payload.lifecycleState === "draft") savingDraft.value = true;
  else savingCommit.value = true;
  try {
    const outcome = await saveNotebookRecord({
      projectId: props.projectId,
      protocolId: boundProtoId,
      protocolVersion: boundVersion,
      irDigest: boundDigest,
      payload,
      editingRecord: null,
    });
    if (outcome.status === "pending_approval") {
      emit("notify", "info", outcome.message);
      emit("changed");
      onDone(true);
      return;
    }
    emit("notify", "success", outcome.message);
    await loadSelectedProtocol();
    emit("changed");
    onDone(true);
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
    onDone(false);
  } finally {
    savingDraft.value = false;
    savingCommit.value = false;
  }
}

function onQuickOpenNotebook(seed: {
  data: Record<string, any>;
  steps: Record<string, { checked: boolean; annotation?: string | null }>;
  checks: Record<string, { checked: boolean; annotation?: string | null }>;
}) {
  editingRecord.value = null;
  quickHandoffSeed.value = seed;
  switchSubTab("new");
}

async function onBatchImported() {
  await loadSelectedProtocol();
  emit("changed");
  switchSubTab("table");
}

async function createSnapshot() {
  const { protocolId } = selectedProtocolParts.value;
  if (!protocolId) return;
  freezingSnapshot.value = true;
  try {
    const res = await invokeCommand<{ snapshot_id: string; record_count: number }>("records.create_snapshot", {
      request_key: `web_snap_${Date.now()}`,
      project_id: props.projectId,
      protocol_id: protocolId,
    });
    if (res.status === "pending_approval") {
      emit(
        "notify",
        "info",
        showTechDetails.value
          ? `Snapshot creation queued for approval (${res.operation_id ?? "pending"}) — awaiting review in Approval Inbox.`
          : "Snapshot submitted to Approval Inbox for review.",
      );
      emit("changed");
      return;
    }
    emit(
      "notify",
      "success",
      showTechDetails.value
        ? `Created immutable snapshot ${res.result?.snapshot_id} (${res.result?.record_count} records).`
        : `Froze dataset snapshot (${res.result?.record_count ?? 0} records).`,
    );
    await loadSelectedProtocol();
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    freezingSnapshot.value = false;
  }
}

async function onImportAira(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || !props.projectId) return;
  importingAira.value = true;
  try {
    const res = await importAiraApi(props.projectId, file);
    airaImportReport.value = res;
    emit(
      "notify",
      "success",
      showTechDetails.value
        ? `Imported .aira archive: ${res.protocol_id}@${res.version} (${res.imported_records} record(s), verified JCS SHA-256).`
        : `Imported .aira archive (${res.imported_records} verified record(s)).`,
    );
    await loadSelectedProtocol();
    emit("changed");
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    importingAira.value = false;
    input.value = "";
  }
}

async function checkSnapshotChanges(snapshotId: string) {
  try {
    const res = await invokeCommand<Record<string, any>>("records.snapshot_changes", {
      project_id: props.projectId,
      snapshot_id: snapshotId,
    });
    snapshotDiff.value = res.result ?? null;
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  }
}


const protocolGroups = computed<RecordProtocolGroup[]>(() => {
  const byId = new Map<string, ProtocolSummary[]>();
  for (const p of props.protocols) {
    const arr = byId.get(p.protocol_id) ?? [];
    arr.push(p);
    byId.set(p.protocol_id, arr);
  }
  const groups: RecordProtocolGroup[] = [];
  for (const [protocol_id, versions] of byId.entries()) {
    const sortedVersions = [...versions].sort((a, b) =>
      String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")),
    );
    const latest = sortedVersions[0]!;
    groups.push({
      protocol_id,
      title: humanizeTitle(latest.title, showTechDetails.value),
      versions: sortedVersions,
      latest,
      recordCount: props.protocolRecordCounts[protocol_id] ?? 0,
    });
  }
  return groups.sort((a, b) => {
    if (!!a.latest.reference_only !== !!b.latest.reference_only) return a.latest.reference_only ? 1 : -1;
    if (a.latest.reference_only) return a.title.localeCompare(b.title, undefined, { numeric: true });
    if (b.recordCount !== a.recordCount) return b.recordCount - a.recordCount;
    return String(b.latest.created_at ?? "").localeCompare(String(a.latest.created_at ?? ""));
  });
});

const activeProtocolGroup = computed<RecordProtocolGroup | null>(() => {
  const pid = selectedProtocolParts.value.protocolId;
  if (!pid) return protocolGroups.value[0] ?? null;
  return protocolGroups.value.find((g) => g.protocol_id === pid) ?? protocolGroups.value[0] ?? null;
});

const guideGroups = computed(() => protocolGroups.value.filter((g) => !g.latest.reference_only));
const totalProjectRuns = computed(() => guideGroups.value.reduce((acc, g) => acc + g.recordCount, 0));
const referenceCount = computed(() => protocolGroups.value.reduce(
  (n, g) => n + (g.latest.reference_only ? g.recordCount : 0), 0));

const canShowProtocolRail = computed(
  () => protocolGroups.value.length > 1 && recordsContainerWidth.value >= 960,
);
const showProtocolRail = computed(
  () => canShowProtocolRail.value && !railCollapsed.value,
);

function selectProtocolGroup(group: RecordProtocolGroup) {
  if (selectedProtocolParts.value.protocolId === group.protocol_id) return;
  selectedProtocolRef.value = formatProtocolRef(group.latest);
}

function selectProtocolById(val: string | number) {
  const pid = String(val);
  const group = protocolGroups.value.find((g) => g.protocol_id === pid);
  if (group) selectProtocolGroup(group);
}

const compactProtocolOptions = computed<UiSelectOption[]>(() =>
  protocolGroups.value.map((g) => {
    const verLabel = g.versions.length > 1 ? `${g.versions.length} versions` : `v${g.latest.version}`;
    const pub = humanizeDateTime(g.latest.created_at);
    return {
      value: g.protocol_id,
      label: g.title,
      badge: g.latest.reference_only ? `${g.recordCount} ${t("reference rows", "条资料")}` : `${g.recordCount} run${g.recordCount === 1 ? "" : "s"}`,
      badgeTone: g.recordCount > 0 ? "info" : "neutral",
      subtitle: showTechDetails.value
        ? `${g.protocol_id} · ${verLabel}`
        : pub
          ? `${verLabel} · ${pub}`
          : verLabel,
    };
  }),
);

const versionSelectOptions = computed<UiSelectOption[]>(() => {
  const group = activeProtocolGroup.value;
  if (!group) return [];
  return group.versions.map((v, idx) => ({
    value: formatProtocolRef(v),
    label: `v${v.version}`,
    badge: idx === 0 ? "Latest" : undefined,
    badgeTone: idx === 0 ? "success" : "neutral",
    subtitle: humanizeDateTime(v.created_at) || undefined,
    mono: true,
  }));
});
</script>

<template>
  <div
    ref="recordsRootEl"
    :data-aira-protocol-id="selectedProtocolParts.protocolId || undefined"
    :data-aira-protocol-version="selectedProtocolParts.version || undefined"
    :data-aira-record-id="inspectedRecord?.record_id || editingRecord?.record_id || undefined"
    :data-aira-sub-mode="inspectedRecord ? drawerMode : subTab"
    :data-follow-revision="inspectedRecord?.revision"
    :data-follow-ready="!selectedProtocolRef || (activeIr?.protocol?.id === selectedProtocolParts.protocolId && activeIr?.protocol?.version === selectedProtocolParts.version)"
  >
    <div class="page-header">
      <div>
        <h1 class="editorial-title">{{ t("Lab Records", "实验记录") }}</h1>
        <p v-if="activeProtocolGroup?.latest.reference_only">{{ t("Reference dataset · Browse source rows and revision history.", "历史资料 · 可查阅原始行和修订历史。") }}</p>
        <p v-else-if="worldTime">{{ t("Records and revisions at the selected time.", "查看这一刻的实验记录与修订。") }}</p>
        <p v-else>{{ t("Browse verified experimental runs, log new data rapidly, or freeze immutable snapshots.", "查看实验记录、登记新数据或保存快照。") }}</p>
      </div>
      <div v-if="protocolGroups.length > 0" class="records-header-telemetry tabular">
        <span>{{ guideGroups.length }} {{ t(guideGroups.length === 1 ? "protocol" : "protocols", "套方案") }}</span>
        <span aria-hidden="true">·</span>
        <span>{{ totalProjectRuns }} {{ t(totalProjectRuns === 1 ? "run" : "runs", "条实验记录") }}</span>
        <span v-if="referenceCount">· {{ referenceCount }} {{ t("reference rows", "条历史资料") }}</span>
      </div>
    </div>

    <div v-if="protocols.length === 0" class="empty-state">
      <RiveVisual variant="empty-records" src="empty-bench.riv" />
      <h3>No protocols published yet</h3>
      <p v-if="!worldTime">Publish a protocol in Protocols (or load the PCR Demo from Overview) before recording data.</p>
    </div>

    <div v-else class="records-workspace-split" :class="{ 'has-rail': showProtocolRail }">
      <RecordsProtocolRail
        v-if="showProtocolRail"
        :groups="protocolGroups"
        :active-protocol-id="selectedProtocolParts.protocolId"
        @select="selectProtocolGroup"
        @collapse="railCollapsed = true"
      />

      <div class="records-dataset-stage">
        <div class="records-dataset-bar" data-testid="records-dataset-bar">
          <div class="records-dataset-identity" data-follow-default data-follow-ref="section:dataset" data-follow-label="Dataset">
            <button
              v-if="canShowProtocolRail && railCollapsed"
              type="button"
              class="btn btn-secondary btn-sm"
              title="Show protocol list sidebar"
              data-testid="records-rail-expand-btn"
              @click="railCollapsed = false"
            >
              <PanelLeftOpen :size="13" />
              <span>Protocols</span>
            </button>

            <UiSelect
              v-if="!showProtocolRail && protocolGroups.length > 1"
              :model-value="selectedProtocolParts.protocolId"
              :options="compactProtocolOptions"
              class="records-proto-select"
              variant="subtle"
              :searchable="true"
              :min-menu-width="340"
              search-placeholder="Search protocols…"
              aria-label="Select protocol dataset"
              test-id="records-protocol-select"
              @update:model-value="selectProtocolById"
            />

            <h2 v-else class="records-dataset-title" :title="activeProtocolGroup?.title">
              {{ activeProtocolGroup?.title || (activeIr ? humanizeTitle(activeIr.protocol.title) : "") }}
            </h2>

            <UiSelect
              v-if="activeProtocolGroup && activeProtocolGroup.versions.length > 1"
              v-model="selectedProtocolRef"
              :options="versionSelectOptions"
              size="sm"
              variant="subtle"
              search-placeholder="Filter versions…"
              :min-menu-width="170"
              aria-label="Select protocol version"
              test-id="records-version-select"
            />
            <span
              v-else-if="selectedProtocolParts.version"
              class="records-ver-tag mono tabular"
            >
              v{{ selectedProtocolParts.version }}
            </span>
          </div>

          <div class="row-actions" style="flex-shrink: 0; gap: 6px">
            <button
              v-if="canDelegate && selectedProtocolParts.protocolId && !activeProtocolGroup?.latest.reference_only"
              type="button"
              class="btn btn-secondary btn-sm"
              style="white-space: nowrap"
              data-testid="records-delegate-btn"
              title="Share a scoped external pass for this protocol"
              @click="emit('delegate', selectedProtocolParts.protocolId, $event)"
            >
              Share Pass
            </button>
            <button
              v-if="!worldTime && !activeProtocolGroup?.latest.reference_only"
              type="button"
              class="btn btn-braun btn-sm"
              style="white-space: nowrap"
              data-testid="new-record-tab-btn" data-follow-ref="action:new-run" data-follow-label="New Run"
              @click="startFreshRecord"
            >
              + New Run
            </button>
          </div>
        </div>

        <template v-if="activeIr">
      <SegmentedTabs v-if="!worldTime"
        :model-value="subTab"
        :tabs="subTabs"
        layout-id="records-sub-tabs"
        @update:model-value="switchSubTab"
      />

      <Transition :name="tabDirection" mode="out-in">
        <!-- Tab 1: Quick Log Strip + Adaptive AG Grid / Narrow-Screen Cards -->
        <section v-if="subTab === 'table'" key="table">
          <QuickRecordEntryBar
            v-if="!worldTime && !activeProtocolGroup?.latest.reference_only"
            :key="`${projectId}:${activeIr.protocol.id}:${activeIr.protocol.version}:${activeIr.ir_digest}`"
            :protocol-ir="activeIr"
            :org-id="orgId"
            :project-id="projectId"
            :registry="registry"
            :registry-revision="registryRevision"
            :type-fallbacks="typeFallbacks"
            :saving-draft="savingDraft"
            :saving-commit="savingCommit"
            :default-expanded="false"
            @submit="onQuickRecordSubmit"
            @open-notebook="onQuickOpenNotebook"
            @notify="(l, m) => emit('notify', l, m)"
          />

          <div v-if="records.length === 0" class="empty-state">
            <RiveVisual variant="empty-records" src="empty-bench.riv" />
            <h3>No records for {{ humanizeTitle(activeIr.protocol.title) }} yet</h3>
            <template v-if="!worldTime && !activeProtocolGroup?.latest.reference_only">
              <p>Log your first run directly in Quick Log above, or open the full protocol notebook.</p>
              <button type="button" class="btn btn-braun" @click="switchSubTab('new')">+ Open Full Notebook</button>
            </template>
          </div>

          <RecordsAgGrid
            v-else
            :records="records"
            :ir-vars="irVars"
            :auto-readonly-top-ids="autoReadonlyTopIds"
            :type-fallbacks="typeFallbacks"
            :resolved-refs="resolvedRefs"
            @open="(rec) => openRecordDrawer(rec, 'notebook')"
            @revise="startResumeOrRevise"
            @diff="(rec) => openRecordDrawer(rec, 'diff')"
          />
        </section>

        <!-- Tab 2: Living AIMD Lab Notebook Entry / Draft Resume / Revise Sheet -->
        <section v-else-if="subTab === 'new'" key="new" data-testid="new-record-form">
          <AimdNotebookRenderer
            :key="`${projectId}:${activeIr.protocol.id}:${activeIr.protocol.version}:${activeIr.ir_digest}:${editingRecord?.record_id ?? 'new'}:${editingRecord?.revision ?? 0}`"
            :protocol-ir="activeIr"
            mode="entry"
            :org-id="orgId"
            :project-id="projectId"
            :registry="registry"
            :registry-revision="registryRevision"
            :type-fallbacks="typeFallbacks"
            :initial-data="editingRecord?.data ?? quickHandoffSeed?.data"
            :initial-steps="editingRecord?.steps ?? quickHandoffSeed?.steps"
            :initial-checks="editingRecord?.checks ?? quickHandoffSeed?.checks"
            :initial-derived="editingRecord?.derived"
            :initial-provenance="editingRecord?.provenance"
            :initial-artifacts="editingRecord?.artifacts"
            :initial-extension-data="editingRecord?.extension_data"
            :editing-revision="
              editingRecord
                ? {
                    record_id: editingRecord.record_id,
                    revision: Number(editingRecord.revision),
                    lifecycle_state: editingRecord.lifecycle_state,
                    revision_digest: String(editingRecord.integrity?.revision_digest ?? ''),
                  }
                : null
            "
            :saving-draft="savingDraft"
            :saving-commit="savingCommit"
            :initial-focus-mode="focusModeRequested"
            @submit="onNotebookSubmit"
            @cancel-edit="
              editingRecord = null;
              quickHandoffSeed = null;
              focusModeRequested = false;
              switchSubTab('table');
            "
            @notify="(l, m) => emit('notify', l, m)"
          />
        </section>

        <!-- Tab 3: Batch Import & Immutable Snapshots -->
        <div v-else key="batch" class="batch-snapshots-grid">
          <BatchSpreadsheetImport
            v-if="!worldTime && !activeProtocolGroup?.latest.reference_only"
            :project-id="projectId"
            :active-ir="activeIr"
            @imported="onBatchImported"
            @notify="(l, m) => emit('notify', l, m)"
          />

          <section class="card">
            <div class="card-header">
              <h3>Immutable Snapshots</h3>
              <LoadingButton variant="primary" size="sm" :loading="freezingSnapshot" @click="createSnapshot">
                + Freeze Snapshot
              </LoadingButton>
            </div>
            <div v-if="snapshots.length === 0" class="muted">No frozen snapshots for this protocol yet.</div>
            <div v-for="(sn, idx) in snapshots" :key="sn.snapshot_id" class="card" style="padding: 12px 14px">
              <div class="row-actions" style="justify-content: space-between; margin-bottom: 6px">
                <div>
                  <strong>Snapshot #{{ idx + 1 }}</strong>
                  <span v-if="showTechDetails" class="mono muted" style="font-size: 11.5px; margin-left: 8px">{{ sn.snapshot_id }}</span>
                </div>
                <div class="row-actions" style="gap: 6px">
                  <span class="badge badge-info">{{ sn.record_count }} record{{ sn.record_count === 1 ? "" : "s" }}</span>
                  <span class="badge badge-success">Verified</span>
                </div>
              </div>
              <details v-if="showTechDetails" style="margin: 6px 0 8px">
                <summary class="muted" style="font-size: 12px; cursor: pointer">JCS SHA-256 Digest</summary>
                <code class="digest-chip" style="margin-top: 6px; word-break: break-all">{{ sn.snapshot_digest }}</code>
              </details>
              <details v-else style="margin: 4px 0 10px">
                <summary class="muted" style="font-size: 12px; cursor: pointer">View integrity proof</summary>
                <div class="mono muted" style="font-size: 11.5px; margin-top: 6px; word-break: break-all">
                  <div>ID: {{ sn.snapshot_id }}</div>
                  <div>Digest: {{ sn.snapshot_digest }}</div>
                </div>
              </details>
              <div>
                <button type="button" class="btn btn-secondary btn-sm" @click="checkSnapshotChanges(sn.snapshot_id)">
                  Check Changes Since Snapshot
                </button>
              </div>
            </div>
            <pre v-if="snapshotDiff" class="code-block">{{ JSON.stringify(snapshotDiff, null, 2) }}</pre>
          </section>

          <!-- Portable Native 2.0 `.aira` Archive Export & Fail-Closed Import -->
          <section class="card" style="grid-column: 1 / -1" data-testid="aira-archive-panel">
            <div class="card-header">
              <div class="row-actions">
                <FileArchive :size="16" />
                <h3>{{ showTechDetails ? "Portable `.aira` Archive (JCS SHA-256 Verified)" : "Portable Lab Archive (.aira)" }}</h3>
              </div>
              <a
                :href="exportAiraUrl(projectId, selectedProtocolParts.protocolId, selectedProtocolParts.version || undefined)"
                class="btn btn-secondary btn-sm"
                style="text-decoration: none"
                data-testid="records-export-aira-btn"
              >
                <Download :size="13" />
                <span>Download Current Protocol .aira</span>
              </a>
            </div>
            <p class="muted" style="margin-top: 0">
              {{
                showTechDetails
                  ? "Export protocol source, compiled IR, records, and SHA-256 artifacts into a portable .aira bundle, or import one here with fail-closed SHA-256 and RFC 8785 JCS verification."
                  : "Export this protocol, its records, and attachments as a verified .aira bundle, or import a bundle from another lab."
              }}
            </p>
            <div class="row-actions">
              <label class="eln-upload-dropzone">
                <FileArchive :size="15" />
                <span>{{ importingAira ? "Verifying & importing..." : "Upload an .aira archive to import" }}</span>
                <input
                  type="file"
                  accept=".aira,.zip"
                  style="display: none"
                  :disabled="importingAira"
                  data-testid="import-aira-file-input"
                  @change="onImportAira"
                />
              </label>
            </div>
            <pre v-if="airaImportReport" class="code-block">{{ JSON.stringify(airaImportReport, null, 2) }}</pre>
          </section>
        </div>
      </Transition>
        </template>
      </div>
    </div>

    <!-- Archival Signed Lab Notebook Drawer -->
    <Teleport to="body">
      <AnimatePresence>
        <Motion
          v-if="inspectedRecord && activeIr"
          key="record-drawer-backdrop"
          as="div"
          class="drawer-backdrop"
          :initial="{ opacity: 0 }"
          :animate="{ opacity: 1 }"
          :exit="{ opacity: 0 }"
          :transition="{ duration: 0.2, ease: EASE_OUT_EXPO }"
          @click.self="inspectedRecord = null"
        >
          <Motion
            key="record-drawer-panel"
            as="div"
            class="drawer-panel drawer-panel-wide"
            :data-follow-record="inspectedRecord.record_id"
            :data-aira-protocol-id="selectedProtocolParts.protocolId"
            :data-aira-protocol-version="selectedProtocolParts.version"
            :data-aira-record-id="inspectedRecord.record_id"
            :style="{ '--record-drawer-w': `${drawerPane.width.value}px` }"
            :initial="{ x: 72, opacity: 0.4 }"
            :animate="{ x: 0, opacity: 1 }"
            :exit="{ x: 72, opacity: 0 }"
            :transition="SPRING_SNAPPY"
          >
            <PaneResizer
              edge="left"
              label="Resize record detail drawer"
              :dragging="drawerPane.dragging.value"
              :width="drawerPane.width.value"
              :min-width="drawerPane.minWidth"
              :max-width="drawerPane.maxWidth.value"
              test-id="resizer-record-drawer"
              @pointerdown="drawerPane.onPointerDown"
              @dblclick="drawerPane.reset"
              @keydown="drawerPane.onKeydown"
            />
            <div class="card-header" style="margin-bottom: 12px">
              <div>
                <h3 style="margin: 0" data-follow-default data-follow-ref="section:archive" data-follow-label="Record details">Signed Lab Notebook Archive</h3>
                <div class="row-actions" style="margin-top: 4px; gap: 6px">
                  <span v-if="showTechDetails" class="mono muted">{{ inspectedRecord.record_id }} · rev {{ inspectedRecord.revision }}</span>
                  <span v-else class="muted" style="font-size: 12.5px">Revision {{ inspectedRecord.revision }}</span>
                  <span v-if="inspectedChainVerified" class="badge badge-success">
                    <ShieldCheck :size="11" /> Chain Verified
                  </span>
                </div>
              </div>
              <div class="row-actions">
                <button
                  type="button"
                  class="btn btn-primary btn-sm"
                  v-if="!worldTime" data-testid="drawer-revise-btn"
                  @click="startResumeOrRevise(inspectedRevisions[inspectedRevisions.length - 1] ?? inspectedRecord)"
                >
                  <GitBranch :size="13" />
                  <span>
                    {{
                      (inspectedRevisions[inspectedRevisions.length - 1] ?? inspectedRecord).lifecycle_state === "draft"
                        ? "Resume Draft"
                        : (inspectedRevisions[inspectedRevisions.length - 1] ?? inspectedRecord).lifecycle_state === "in_progress"
                          ? "Continue Stage"
                          : `Revise (rev ${Number((inspectedRevisions[inspectedRevisions.length - 1] ?? inspectedRecord).revision) + 1})`
                    }}
                  </span>
                </button>
                <button type="button" class="btn btn-secondary btn-sm" @click="inspectedRecord = null">Close (Esc)</button>
              </div>
            </div>

            <!-- Revision Switcher + Mode Toggle (Notebook vs Diff) -->
            <div class="drawer-rev-bar" data-testid="drawer-revision-bar">
              <div class="row-actions" style="gap: 5px">
                <button
                  v-for="rev in inspectedRevisions"
                  :key="rev.revision"
                  type="button"
                  class="btn btn-sm"
                  :class="inspectedRecord.revision === rev.revision && drawerMode === 'notebook' ? 'btn-primary' : 'btn-secondary'"
                  @click="
                    inspectedRecord = rev;
                    drawerMode = 'notebook';
                  "
                >
                  v{{ rev.revision }} ({{ rev.lifecycle_state }})
                </button>
              </div>
              <div class="row-actions" style="gap: 6px">
                <button
                  type="button"
                  class="btn btn-sm"
                  :class="drawerMode === 'notebook' ? 'btn-primary' : 'btn-secondary'"
                  @click="drawerMode = 'notebook'"
                >
                  Notebook
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  :class="drawerMode === 'diff' ? 'btn-primary' : 'btn-secondary'"
                  data-testid="drawer-diff-tab-btn"
                  @click="drawerMode = 'diff'"
                >
                  <GitCompare :size="13" />
                  <span>History & Diff ({{ inspectedRevisions.length }})</span>
                </button>
              </div>
            </div>

            <RecordDiffPanel
              v-if="drawerMode === 'diff'"
              :project-id="projectId"
              :record-id="inspectedRecord.record_id"
              :revisions="inspectedRevisions"
              :chain-verified="inspectedChainVerified"
              :chain-errors="inspectedChainErrors"
              :protocol-ir="activeIr"
              :registry="registry"
              :registry-revision="registryRevision"
              :type-fallbacks="typeFallbacks"
            />

            <AimdNotebookRenderer
              v-else
              :key="`drawer:${projectId}:${activeIr.ir_digest}:${inspectedRecord.record_id}:${inspectedRecord.revision}`"
              :protocol-ir="activeIr"
              mode="archive"
              :compact="true"
              :registry="registry"
              :registry-revision="registryRevision"
              :type-fallbacks="typeFallbacks"
              :initial-data="inspectedRecord.data"
              :initial-steps="inspectedRecord.steps"
              :initial-checks="inspectedRecord.checks"
              :initial-derived="inspectedRecord.derived"
              :initial-provenance="inspectedRecord.provenance"
              :initial-artifacts="inspectedRecord.artifacts"
              :initial-extension-data="inspectedRecord.extension_data"
              :record-meta="inspectedRecord"
              :integrity-verified="recordVerifications[inspectedRecord.record_id]?.integrity_verified"
              :chain-verified="inspectedChainVerified"
            />
          </Motion>
        </Motion>
      </AnimatePresence>
    </Teleport>
  </div>
</template>

<style scoped>
.records-header-telemetry {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  color: var(--text-muted);
  padding: 5px 11px;
  border-radius: 999px;
  background: var(--paper-anodized);
  border: 1px solid var(--border-subtle);
  white-space: nowrap;
}

.records-workspace-split {
  display: flex;
  align-items: flex-start;
  gap: 20px;
  min-width: 0;
}

.records-dataset-stage {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.records-dataset-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-bottom: 12px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--border-subtle);
}

.records-dataset-identity {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
  flex: 1 1 auto;
}

.records-dataset-title {
  margin: 0;
  font-family: var(--font-editorial);
  font-size: 19px;
  font-weight: 500;
  letter-spacing: -0.015em;
  color: var(--text-primary);
  line-height: 1.3;
  min-width: 0;
}

.records-ver-tag {
  font-size: 11.5px;
  font-weight: 560;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--paper-anodized);
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.batch-snapshots-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 0.85fr);
  gap: 16px;
  align-items: start;
}

@media (max-width: 960px) {
  .batch-snapshots-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
