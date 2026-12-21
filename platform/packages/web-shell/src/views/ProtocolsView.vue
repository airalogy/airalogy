<script setup lang="ts">
import {worldTime} from "../world.js";
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import type { FallbackSpec, WidgetRegistry } from "@airalogy/plugin-sdk-web";
import {
  decideApproval,
  invokeCommand,
  saveNotebookRecord,
  type NotebookSubmitPayload,
  type PluginSummary,
  type ProtocolSummary,
  type RecordVerificationMap,
} from "../api.js";
import ProtocolAuthorPanel from "../components/protocols/ProtocolAuthorPanel.vue";
import ProtocolLibraryPanel, { type ProtocolGroup } from "../components/protocols/ProtocolLibraryPanel.vue";
import ProtocolReaderPanel from "../components/protocols/ProtocolReaderPanel.vue";
import UiConfirmModal from "../components/UiConfirmModal.vue";
import { captureClickOrigin, type PointOrigin } from "../components/motion/motionPresets.js";
import {
  draftScope,
  draftTitle,
  onExternalDraftUpdated,
  useProtocolDrafts,
  type Draft,
} from "../composables/useProtocolDrafts.js";
import { PROTOCOL_TEMPLATES } from "../templates.js";
import { collectPluginInsertOptions } from "../utils/aimdAuthoring.js";
import { buildDraftPreviewIr } from "../utils/isomorphicKernel.js";
import { humanizeTitle, lineageLabels, showTechDetails } from "../utils/humanize.js";
import {
  canonicalProtocolId,
  guideFiles,
  importProtocolToGuide,
  missingContent,
  newGuide,
  pluginIssue,
  pluginOptions,
  restoreOrImportGuide,
  type Guide,
} from "../utils/protocolBuilder.js";
import { usedProtocolComponents } from "../utils/protocolComponents.js";
import { recentEntryValues } from "../utils/notebookEntry.js";

import { useLanguage } from "../composables/useLanguage.js";

const language = useLanguage();
const t = (key: string) => language.value.t(key);
const props = withDefaults(
  defineProps<{
    orgId?: string;
    userId?: string;
    projectId: string;
    protocols: ProtocolSummary[];
    protocolRecordCounts?: Record<string, number>;
    initialProtocolId?: string;
    initialVersion?: string;
    initialProtocolTab?: "notebook" | "run" | "results" | "architecture";
    initialDraftId?: string;
    initialMode?: string;
    copilotAuthoring?: boolean;
    resetSeq?: number;
    registry: WidgetRegistry;
    registryRevision?: number;
    typeFallbacks: Record<string, FallbackSpec>;
    installedPlugins?: PluginSummary[];
    availableTypes?: Record<string, Record<string, unknown>>;
    availableBlocks?: Record<string, Record<string, unknown>>;
    canDelegate?: boolean;
  }>(),
  {
    orgId: "",
    protocolRecordCounts: () => ({}),
    resetSeq: 0,
    availableTypes: () => ({}),
    availableBlocks: () => ({}),
    canDelegate: false,
  },
);

const emit = defineEmits<{
  (e: "published", protocolId: string): void;
  (e: "changed"): void;
  (e: "openRecords", protocolId: string): void;
  (e: "delegateProtocol", protocolId: string, event: MouseEvent): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const viewMode = ref<"library" | "reader" | "author">("library");
const transitionDir = ref<"view-forward" | "view-back">("view-forward");

// Authoring workbench state
const showLivePreview = ref(true);
const selectedTemplateKey = ref("pcr_qc");
const sourceFiles = ref<Record<string, string>>({ ...PROTOCOL_TEMPLATES[0]!.files });
const guided = ref(true);
const blankGuide = ref(newGuide());
const revision = ref<{ base: string; draft: Guide; baseIr?: Record<string, any> } | null>(null);
const guide = computed(() => revision.value?.draft ?? blankGuide.value);
const preparingEdit = ref(false);
let editSeq = 0;

const pluginInsertOptions = computed(() => {
  const names = new Map(props.installedPlugins?.map((p) => [p.id, humanizeTitle(p.name)]));
  return collectPluginInsertOptions(props.availableTypes, props.availableBlocks).map((option) => ({
    ...option,
    provider: names.get(option.namespace),
  }));
});
const builderOptions = computed(() =>
  pluginOptions(pluginInsertOptions.value, props.availableTypes, props.availableBlocks),
);
const guidance = computed(() =>
  guided.value ? missingContent(guide.value) || pluginIssue(guide.value, builderOptions.value) : "",
);
const draftFiles = computed({
  get: () => (guided.value ? guideFiles(guide.value) : sourceFiles.value),
  set: (files) => {
    sourceFiles.value = files;
  },
});

const previewResult = ref<{ operation_id?: string; bound_digest?: string; preview?: Record<string, unknown> } | null>(
  null,
);
const submittingDry = ref(false);
const submittingPub = ref(false);
const modernizingAimd = ref(false);
const authorCompiledIr = ref<Record<string, any> | null>(null);
const authorCompileError = ref<string | null>(null);
let compilePreviewTimer: ReturnType<typeof setTimeout> | null = null;
let compilePreviewSeq = 0;

onBeforeUnmount(() => {
  if (compilePreviewTimer !== null) {
    clearTimeout(compilePreviewTimer);
    compilePreviewTimer = null;
  }
});

async function refreshAuthorCompilePreview() {
  if (viewMode.value !== "author" || !showLivePreview.value || !props.projectId) return;
  const seq = ++compilePreviewSeq;
  try {
    const res = await invokeCommand<{ ir: Record<string, any>; ir_digest: string }>("protocols.compile_preview", {
      project_id: props.projectId,
      files: draftFiles.value,
    });
    if (seq !== compilePreviewSeq) return;
    if (res.result?.ir) {
      authorCompiledIr.value = res.result.ir;
      authorCompileError.value = null;
    }
  } catch (err) {
    if (seq === compilePreviewSeq) {
      authorCompiledIr.value = null;
      authorCompileError.value = err instanceof Error ? err.message : String(err);
    }
  }
}

watch(
  () => [
    viewMode.value,
    showLivePreview.value,
    props.projectId,
    draftFiles.value["protocol.aimd"],
    draftFiles.value["protocol.toml"],
  ],
  () => {
    compilePreviewSeq++;
    authorCompileError.value = null;
    if (viewMode.value !== "author" || !showLivePreview.value) return;
    if (compilePreviewTimer !== null) clearTimeout(compilePreviewTimer);
    compilePreviewTimer = setTimeout(() => {
      compilePreviewTimer = null;
      void refreshAuthorCompilePreview();
    }, 160);
  },
  { immediate: true },
);

const draftLiveIr = computed(
  () =>
    authorCompiledIr.value ??
    buildDraftPreviewIr(draftFiles.value["protocol.aimd"] ?? "", draftFiles.value["protocol.toml"] ?? ""),
);

const protocolDefaults = computed(() => {
  const controls: Record<string, { value: unknown; set: (value: unknown) => void }> = {};
  if (!guided.value) return controls;
  for (const step of guide.value.steps) {
    for (const { id, plugin } of step.entries) {
      if (plugin?.kind !== "type") continue;
      controls[id] = {
        value: plugin.defaultValue,
        set(value) {
          plugin.defaultValue = value === undefined ? undefined : JSON.parse(JSON.stringify(value));
        },
      };
    }
  }
  return controls;
});

async function onModernizeAimd() {
  if (modernizingAimd.value) return;
  if (!props.projectId) {
    emit("notify", "error", "Select or create a project before running compiler-verified AIMD 2.0 migration.");
    return;
  }
  modernizingAimd.value = true;
  try {
    const res = await invokeCommand<{
      aimd: string;
      toml: string;
      converted_count: number;
      semantic_verified: boolean;
    }>("protocols.modernize_aimd", {
      project_id: props.projectId,
      files: draftFiles.value,
    });
    if (!res.result || res.result.converted_count === 0) {
      emit("notify", "info", "Protocol already uses AIMD 2.0 Markdown-native syntax.");
      return;
    }
    draftFiles.value = {
      ...draftFiles.value,
      "protocol.aimd": res.result.aimd,
      "protocol.toml": res.result.toml,
    };
    previewResult.value = null;
    authorCompileError.value = null;
    void refreshAuthorCompilePreview();
    emit(
      "notify",
      "success",
      `Modernized ${res.result.converted_count} legacy directive${res.result.converted_count === 1 ? "" : "s"} to AIMD 2.0 with verified Protocol IR semantic equivalence.`,
    );
  } catch (err) {
    emit(
      "notify",
      "error",
      err instanceof Error ? err.message : "Blocked automatic AIMD 2.0 migration due to semantic drift.",
    );
  } finally {
    modernizingAimd.value = false;
  }
}

// Unified Protocol Workbench state
const activeProtocolId = ref("");
const activeVersion = ref("");
const inspectedIr = ref<Record<string, any> | null>(null);
const loadingIr = ref(false);
const inspectorTab = ref<"notebook" | "run" | "results" | "architecture">("notebook");

const protocolRecords = ref<Array<Record<string, any>>>([]);
const recordVerifications = ref<RecordVerificationMap>({});
const selectedRecordId = ref("");
const selectedRevisions = ref<Array<Record<string, any>>>([]);
const selectedChainVerified = ref(true);
const selectedChainErrors = ref<string[]>([]);
const resultsSubView = ref<"notebook" | "diff">("notebook");
const editingRecord = ref<Record<string, any> | null>(null);
const savingDraft = ref(false);
const savingCommit = ref(false);
let detailLoadSeq = 0;

type HistorySource = {
  ir: Record<string, any>;
  records: Array<Record<string, any>>;
  verification: RecordVerificationMap;
};
const historySource = shallowRef<HistorySource | null>(null);
const authorRecentValues = computed(() => {
  const source = historySource.value;
  return source && revision.value
    ? recentEntryValues(source.ir, source.records, source.verification, revision.value.draft)
    : new Map<string, string[]>();
});

async function fetchProtocolRecords(project_id: string, protocol_id: string, protocol_version: string) {
  const { result } = await invokeCommand<{
    items: Array<Record<string, any>>; verification?: RecordVerificationMap;
  }>("records.list", { project_id, protocol_id, protocol_version });
  return { records: result?.items ?? [], verification: result?.verification ?? {} };
}

const historyDigest = computed(() => {
  const rev = revision.value;
  if (!rev) return undefined;
  const id = canonicalProtocolId(rev.draft);
  return props.protocols.find(p => p.protocol_id === id && p.version === rev.base)?.ir_digest;
});

// Keep the published snapshot out of the draft and never mix candidates between projects or revisions.
watch(
  [revision, () => props.projectId, historyDigest, () => props.userId, () => props.orgId],
  async ([rev, project_id, digest], _, onCleanup) => {
    historySource.value = null;
    if (!rev || !project_id || !digest) return;
    const protocol_id = canonicalProtocolId(rev.draft);
    const version = rev.base;
    let cancelled = false;
    onCleanup(() => { cancelled = true; });
    try {
      const [ir, snapshot] = await Promise.all([
        rev.baseIr ?? invokeCommand<{ ir: Record<string, any> }>("protocols.get", {
          project_id, protocol_id, version,
        }).then(res => res.result?.ir),
        fetchProtocolRecords(project_id, protocol_id, version),
      ]);
      if (!cancelled && ir?.protocol?.id === protocol_id && ir.protocol.version === version && ir.ir_digest === digest) {
        historySource.value = { ir, ...snapshot };
      }
    } catch {
      // A missing records permission or offline preview must not prevent editing.
    }
  },
);

const groupedProtocols = computed<ProtocolGroup[]>(() => {
  const map = new Map<string, ProtocolSummary[]>();
  for (const p of props.protocols) {
    const arr = map.get(p.protocol_id) ?? [];
    arr.push(p);
    map.set(p.protocol_id, arr);
  }
  return Array.from(map.entries()).map(([protocol_id, versions]) => ({
    protocol_id,
    latest: versions[0]!,
    versions,
  }));
});

const hasShowcaseProtocol = computed(() =>
  props.protocols.some((p) => p.protocol_id === "lab.all-plugin-showcase"),
);
const guideGroups = computed(() => groupedProtocols.value.filter((g) => !g.latest.reference_only));
const publishingShowcase = ref(false);

async function publishShowcaseProtocol() {
  if (!props.projectId || publishingShowcase.value) return;
  const tpl = PROTOCOL_TEMPLATES.find((t) => t.key === "all_plugin_showcase");
  if (!tpl) return;
  publishingShowcase.value = true;
  try {
    const res = await invokeCommand<{ protocol_id: string; version: string }>("protocols.publish", {
      request_key: `web_showcase_${Date.now()}`,
      project_id: props.projectId,
      files: tpl.files,
    });
    if (res.status === "pending_approval") {
      emit("notify", "info", "All-Plugin Showcase Protocol queued in Approval Inbox.");
      emit("changed");
      return;
    }
    emit("notify", "success", "Published All-Plugin Showcase Protocol (lab.all-plugin-showcase@1.0.0).");
    emit("published", res.result?.protocol_id ?? "lab.all-plugin-showcase");
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    publishingShowcase.value = false;
  }
}

const activeGroup = computed(
  () => groupedProtocols.value.find((g) => g.protocol_id === activeProtocolId.value) ?? null,
);
const selectedRecord = computed(
  () =>
    protocolRecords.value.find((r) => r.record_id === selectedRecordId.value) ??
    protocolRecords.value[0] ??
    null,
);
const usedComponents = computed(() =>
  usedProtocolComponents(inspectedIr.value?.fields, pluginInsertOptions.value, props.installedPlugins ?? []),
);
const irVars = computed(() => ((inspectedIr.value?.fields as any)?.vars ?? []) as Array<Record<string, any>>);

const readerTabs = computed<
  Array<{ id: "notebook" | "run" | "results" | "architecture"; label: string; badge?: number; testId?: string }>
>(() => {
  const tabs: Array<{ id: "notebook" | "run" | "results" | "architecture"; label: string; badge?: number; testId?: string }> = [
    { id: "notebook", label: t("Guide"), testId: "proto-tab-notebook" },
    {
      id: "run",
      label: editingRecord.value ? `${t("Revise")} (v${Number(editingRecord.value.revision) + 1})` : t("Run"),
      testId: "proto-tab-run",
    },
    { id: "results", label: t("Results"), badge: protocolRecords.value.length, testId: "proto-tab-results" },
  ];
  if (showTechDetails.value || inspectorTab.value === "architecture") {
    tabs.push({ id: "architecture", label: "Architecture", badge: irVars.value.length, testId: "proto-tab-schema" });
  }
  return worldTime?tabs.filter(tab=>tab.id!=="run"):tabs;
});

function formatRecordSummaryString(raw: string): string {
  return raw.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
}

const runLabels = computed(() => lineageLabels(irVars.value, protocolRecords.value));
function recordLabel(rec: Record<string, any>): string {
  const data = (rec.data ?? {}) as Record<string, any>;
  const identity = runLabels.value.title(data);
  if (identity) return identity;
  for (const v of irVars.value) {
    if (v.type_uri !== "airalogy.core/string" || v.security?.redact_external || v.security?.classification === "restricted") continue;
    const val = data[v.id];
    if (typeof val === "string" && val.trim()) {
      return formatRecordSummaryString(val);
    }
  }
  for (const v of irVars.value) {
    if (v.type_uri === "airalogy.core/datetime" || v.security?.redact_external || v.security?.classification === "restricted") continue;
    const val = data[v.id];
    if (typeof val === "string" && val.trim()) {
      return formatRecordSummaryString(val);
    }
  }
  return `Run #${String(rec.record_id ?? "").slice(-6)}`;
}

function cancelPreparingEdit() {
  editSeq++;
  preparingEdit.value = false;
}

function goLibrary() {
  cancelPreparingEdit();
  revision.value = null;
  transitionDir.value = "view-back";
  viewMode.value = "library";
}

watch(
  draftFiles,
  () => {
    previewResult.value = null;
  },
  { deep: true },
);

const draftStore = useProtocolDrafts(draftScope(props.orgId, props.projectId, props.userId), () =>
  guided.value
    ? { kind: "builder", guide: guide.value, base: revision.value?.base }
    : { kind: "source", files: sourceFiles.value, template: selectedTemplateKey.value },
);
const { drafts, current, pending, failed, warning } = draftStore;

function persist(force = false) {
  if (draftStore.save(force)) return true;
  emit("notify", "error", "Draft not saved. Check this browser’s storage before leaving.");
  return false;
}

interface PendingConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  tone: "danger" | "primary";
  origin: PointOrigin | null;
  onConfirm: () => void;
}
const pendingConfirm = ref<PendingConfirmState | null>(null);

function closeConfirm() {
  pendingConfirm.value = null;
}

function acceptConfirm() {
  const action = pendingConfirm.value?.onConfirm;
  pendingConfirm.value = null;
  action?.();
}

function leaveAuthor() {
  if (!persist()) {
    pendingConfirm.value = {
      title: "Leave without saving?",
      message: "Saving to browser storage failed. Leave the editor and discard unsaved changes?",
      confirmLabel: "Discard & Leave",
      cancelLabel: "Stay",
      tone: "danger",
      origin: null,
      onConfirm: () => {
        draftStore.stop();
        goLibrary();
      },
    };
    return;
  }
  draftStore.stop();
  goLibrary();
}

function finishAuthoring(published?: Draft) {
  draftStore.stop();
  if (published) draftStore.remove(published);
  goLibrary();
}

function enterEditor(draft?: Draft) {
  cancelPreparingEdit();
  previewResult.value = null;
  authorCompiledIr.value = null;
  guided.value = draft?.content.kind !== "source";
  transitionDir.value = "view-forward";
  viewMode.value = "author";
  draftStore.begin(draft);
}

function resetAuthor() {
  revision.value = null;
  blankGuide.value = newGuide();
  selectedTemplateKey.value = PROTOCOL_TEMPLATES[0]!.key;
  sourceFiles.value = { ...PROTOCOL_TEMPLATES[0]!.files };
}

function goAuthor() {
  resetAuthor();
  enterEditor();
}

function resume(draft: Draft) {
  resetAuthor();
  const content = JSON.parse(JSON.stringify(draft.content)) as Draft["content"];
  if (content.kind === "source") {
    sourceFiles.value = content.files;
    selectedTemplateKey.value = content.template;
    const previewIr = buildDraftPreviewIr(
      content.files["protocol.aimd"] ?? "",
      content.files["protocol.toml"] ?? "",
    );
    if (!previewIr._compile_error && (content.files["protocol.aimd"] ?? "").trim()) {
      try {
        blankGuide.value = importProtocolToGuide(previewIr, content.files);
        enterEditor({
          ...draft,
          content: { kind: "builder", guide: blankGuide.value },
        });
        return;
      } catch {
        // Keep in AIMD Source tab when syntax is mid-edit / incomplete
      }
    }
  } else if (content.base) {
    revision.value = { base: content.base, draft: content.guide };
  } else {
    blankGuide.value = content.guide;
  }
  enterEditor(draft);
}

function computeNextProtocolVersion(protocolId: string, baseVersion: string): string {
  const existingVers = new Set(
    props.protocols.filter((p) => p.protocol_id === protocolId).map((p) => p.version),
  );
  const parts = baseVersion.split(".");
  const major = Number.parseInt(parts[0] ?? "1", 10) || 1;
  let minor = (Number.parseInt(parts[1] ?? "0", 10) || 0) + 1;
  while (existingVers.has(`${major}.${minor}.0`)) {
    minor += 1;
  }
  return `${major}.${minor}.0`;
}

async function editProtocol(protocolId: string, version: string) {
  if (preparingEdit.value || !props.projectId) return;
  const existing = drafts.value.find(
    ({ content }) =>
      content.kind === "builder" &&
      content.base === version &&
      canonicalProtocolId(content.guide) === protocolId,
  );
  if (existing) return resume(existing);
  const seq = ++editSeq;
  const project_id = props.projectId;
  preparingEdit.value = true;
  try {
    const res = await invokeCommand<{
      ir: Record<string, any>;
      ir_digest: string;
      files?: Record<string, string>;
    }>("protocols.get", {
      project_id,
      protocol_id: protocolId,
      version,
    });
    if (seq !== editSeq || !res.result) return;
    const isNativeGuide = !res.result.files && /^lab\.guide-[a-f0-9]+$/.test(protocolId);
    const draft = restoreOrImportGuide(res.result.ir, res.result.files);
    if (isNativeGuide) {
      const check = await invokeCommand<{ ir_digest: string }>("protocols.compile_preview", {
        project_id,
        files: guideFiles(draft),
      });
      if (seq !== editSeq) return;
      if (check.result?.ir_digest !== res.result.ir_digest) {
        throw new Error("This form cannot preserve all published content. The original is unchanged.");
      }
    }
    draft.version = computeNextProtocolVersion(protocolId, version);
    revision.value = { base: version, draft, baseIr: res.result.ir };
    sourceFiles.value = guideFiles(draft);
    enterEditor();
  } catch (err) {
    if (seq === editSeq) emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    if (seq === editSeq) preparingEdit.value = false;
  }
}

function switchEditor(targetGuided?: boolean) {
  const nextGuided = targetGuided !== undefined ? targetGuided : !guided.value;
  if (nextGuided === guided.value) return;
  authorCompiledIr.value = null;

  if (!nextGuided) {
    // Visual Canvas -> AIMD Source: synchronize live canvas into AIMD + TOML
    sourceFiles.value = guideFiles(guide.value);
    guided.value = false;
    return;
  }

  // AIMD Source -> Visual Canvas: parse edited AIMD + TOML back onto the Visual Canvas
  const aimd = sourceFiles.value["protocol.aimd"] ?? "";
  const toml = sourceFiles.value["protocol.toml"] ?? "";
  const previewIr = buildDraftPreviewIr(aimd, toml);
  if (previewIr._compile_error) {
    emit(
      "notify",
      "error",
      `Fix the AIMD/TOML compiler issue before returning to Visual Canvas: ${previewIr._compile_error}`,
    );
    return;
  }
  const imported = importProtocolToGuide(previewIr, sourceFiles.value);
  if (revision.value) {
    imported.protocolId = revision.value.draft.protocolId;
    imported.id = revision.value.draft.id;
    imported.version = revision.value.draft.version;
    revision.value = { ...revision.value, draft: imported };
  } else {
    blankGuide.value = imported;
  }
  guided.value = true;
}

function deleteDraft(draft: Draft, ev?: MouseEvent) {
  pendingConfirm.value = {
    title: "Delete local draft?",
    message: `Remove “${draftTitle(draft)}” from this browser? Published protocols will stay unchanged.`,
    confirmLabel: "Delete Draft",
    cancelLabel: "Cancel",
    tone: "danger",
    origin: ev ? captureClickOrigin(ev) : null,
    onConfirm: () => {
      draftStore.remove(draft);
    },
  };
}

function applyTemplate(key: string) {
  if (!persist()) return;
  selectedTemplateKey.value = key;
  const tpl = PROTOCOL_TEMPLATES.find((t) => t.key === key) ?? PROTOCOL_TEMPLATES[0]!;
  authorCompiledIr.value = null;
  sourceFiles.value = { ...tpl.files };
  const previewIr = buildDraftPreviewIr(tpl.files["protocol.aimd"] ?? "", tpl.files["protocol.toml"] ?? "");
  if (!previewIr._compile_error) {
    const imported = importProtocolToGuide(previewIr, tpl.files);
    // Give starter template a fresh editable ID if this project already published the template ID
    if (imported.protocolId && props.protocols.some((p) => p.protocol_id === imported.protocolId)) {
      delete imported.protocolId;
      imported.id = newGuide().id;
    }
    blankGuide.value = imported;
  }
  previewResult.value = null;
  draftStore.begin();
}

async function openProtocol(
  protocolId: string,
  version?: string,
  initialTab: "notebook" | "run" | "results" | "architecture" = "notebook",
) {
  cancelPreparingEdit();
  const group = groupedProtocols.value.find((g) => g.protocol_id === protocolId);
  if (!group) return;
  if (group.latest.reference_only) {
    emit("openRecords", version ? `${protocolId}@${version}` : protocolId);
    return;
  }
  const targetVer = version ?? group.latest.version;
  activeProtocolId.value = protocolId;
  activeVersion.value = targetVer;
  editingRecord.value = null;
  inspectorTab.value = initialTab;
  resultsSubView.value = "notebook";
  if (viewMode.value !== "reader") {
    transitionDir.value = "view-forward";
    viewMode.value = "reader";
  }
  await loadProtocolDetail(protocolId, targetVer);
}

function isUntouchedBlankGuide(g: Guide): boolean {
  if (g.title.trim() || g.summary.trim()) return false;
  if (g.steps.length !== 1) return false;
  const s = g.steps[0];
  return !s || (!s.title.trim() && !s.instructions.trim() && s.entries.length === 0);
}

function applyLiveExternalDraft(draft: Draft) {
  cancelPreparingEdit();
  previewResult.value = null;
  authorCompiledIr.value = null;
  revision.value = null;
  const content = JSON.parse(JSON.stringify(draft.content)) as Draft["content"];
  if (content.kind === "builder") {
    blankGuide.value = content.guide;
    guided.value = true;
  } else {
    sourceFiles.value = content.files;
    selectedTemplateKey.value = content.template;
    const previewIr = buildDraftPreviewIr(
      content.files["protocol.aimd"] ?? "",
      content.files["protocol.toml"] ?? "",
    );
    if (!previewIr._compile_error && (content.files["protocol.aimd"] ?? "").trim()) {
      try {
        blankGuide.value = importProtocolToGuide(previewIr, content.files);
        guided.value = true;
      } catch {
        guided.value = false;
      }
    } else {
      guided.value = false;
    }
  }
  if (viewMode.value !== "author") {
    transitionDir.value = "view-forward";
    viewMode.value = "author";
  }
  draftStore.begin(draft);
}

const stopExternalDraftSub = onExternalDraftUpdated(({ scope: updatedScope, draft: updatedDraft }) => {
  const myScope = draftScope(props.orgId, props.projectId, props.userId);
  if (updatedScope !== myScope) return;
  draftStore.refresh();
  const shouldApply =
    current.value?.id === updatedDraft.id ||
    props.initialDraftId === updatedDraft.id ||
    (props.copilotAuthoring && viewMode.value === "author" && !revision.value && isUntouchedBlankGuide(blankGuide.value));
  if (shouldApply) {
    applyLiveExternalDraft(updatedDraft);
  }
});

onBeforeUnmount(() => {
  stopExternalDraftSub();
});

watch(
  () => props.initialDraftId,
  (draftId) => {
    if (!draftId) return;
    draftStore.refresh();
    const found = drafts.value.find((d) => d.id === draftId);
    if (found) {
      applyLiveExternalDraft(found);
    }
  },
  { immediate: true },
);

watch(
  () => props.initialMode,
  (mode) => {
    if (mode === "author" && !props.initialDraftId && viewMode.value !== "author") {
      goAuthor();
    }
  },
  { immediate: true },
);

watch(
  () => [props.initialProtocolId, props.initialVersion, props.initialProtocolTab, groupedProtocols.value.length] as const,
  ([initProto, initVer, initTab]) => {
    if (props.initialDraftId || props.initialMode === "author") return;
    if (initProto && groupedProtocols.value.some((g) => g.protocol_id === initProto)) {
      const verChanged = Boolean(initVer && activeVersion.value !== initVer);
      const tabChanged = Boolean(initTab && inspectorTab.value !== initTab);
      if (activeProtocolId.value !== initProto || verChanged || tabChanged || viewMode.value !== "reader") {
        void openProtocol(initProto, initVer, initTab ?? "notebook");
      }
    }
  },
  { immediate: true },
);

async function loadProtocolDetail(protocolId: string, version: string) {
  const targetProjectId = props.projectId;
  const reqSeq = ++detailLoadSeq;
  loadingIr.value = true;
  try {
    const [protoRes, recRes] = await Promise.all([
      invokeCommand<{ ir: Record<string, any> }>("protocols.get", {
        project_id: targetProjectId,
        protocol_id: protocolId,
        version,
      }),
      fetchProtocolRecords(targetProjectId, protocolId, version).catch(() => ({ records: [], verification: {} })),
    ]);
    if (reqSeq !== detailLoadSeq || props.projectId !== targetProjectId) return;
    inspectedIr.value = protoRes.result?.ir ?? null;
    protocolRecords.value = recRes.records;
    recordVerifications.value = recRes.verification;
    if (protocolRecords.value.length > 0) {
      const keep = protocolRecords.value.find((r) => r.record_id === selectedRecordId.value);
      selectedRecordId.value = keep ? keep.record_id : protocolRecords.value[0]!.record_id;
    } else {
      selectedRecordId.value = "";
      selectedRevisions.value = [];
    }
  } catch (err) {
    if (reqSeq === detailLoadSeq) {
      emit("notify", "error", err instanceof Error ? err.message : String(err));
    }
  } finally {
    if (reqSeq === detailLoadSeq) {
      loadingIr.value = false;
    }
  }
}

async function loadRevisionsForSelected() {
  const rec = selectedRecord.value;
  if (!rec || !props.projectId) {
    selectedRevisions.value = [];
    return;
  }
  selectedRevisions.value = [rec];
  selectedChainVerified.value = true;
  selectedChainErrors.value = [];
  try {
    const res = await invokeCommand<{
      revisions: Array<Record<string, any>>;
      chain_verified: boolean;
      chain_errors: string[];
    }>("records.list_revisions", {
      project_id: props.projectId,
      record_id: rec.record_id,
    });
    if (res.result) {
      selectedRevisions.value = res.result.revisions;
      selectedChainVerified.value = res.result.chain_verified;
      selectedChainErrors.value = res.result.chain_errors ?? [];
    }
  } catch {
    // non-fatal
  }
}

watch(inspectorTab, () => {
  if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
});

watch(
  () => [selectedRecordId.value, inspectorTab.value, resultsSubView.value],
  ([, tab, sub]) => {
    if (tab === "results" && sub === "diff" && selectedRecord.value) {
      void loadRevisionsForSelected();
    }
  },
);

function startFreshRun() {
  editingRecord.value = null;
  inspectorTab.value = "run";
}

function reviseSelectedRecord(rec: Record<string, any>) {
  editingRecord.value = rec;
  inspectorTab.value = "run";
}

async function onWorkbenchSubmit(payload: NotebookSubmitPayload) {
  if (!inspectedIr.value || !props.projectId) return;
  const boundProtoId = String(inspectedIr.value.protocol?.id ?? activeProtocolId.value);
  const boundVersion = String(inspectedIr.value.protocol?.version ?? activeVersion.value);
  const boundDigest = String(inspectedIr.value.ir_digest ?? "");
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
    emit("notify", "success", outcome.message);
    await loadProtocolDetail(boundProtoId, boundVersion);
    if (outcome.recordId) {
      selectedRecordId.value = outcome.recordId;
    } else if (protocolRecords.value[0]) {
      selectedRecordId.value = protocolRecords.value[0].record_id;
    }
    resultsSubView.value = "notebook";
    inspectorTab.value = "results";
    emit("changed");
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    savingDraft.value = false;
    savingCommit.value = false;
  }
}

function selectProtocol(nextId: string) {
  void openProtocol(nextId, undefined, inspectorTab.value);
}

function selectVersion(nextVer: string) {
  activeVersion.value = nextVer;
  editingRecord.value = null;
  void loadProtocolDetail(activeProtocolId.value, nextVer);
}

watch(
  () => props.resetSeq,
  (next, prev) => {
    if (prev !== undefined && next !== prev) {
      if (viewMode.value === "author") leaveAuthor();
      else if (viewMode.value === "reader") goLibrary();
    }
  },
);

watch(
  () => props.projectId,
  (nextProj, prevProj) => {
    if (prevProj !== undefined && nextProj !== prevProj) {
      detailLoadSeq += 1;
      activeProtocolId.value = "";
      activeVersion.value = "";
      inspectedIr.value = null;
      protocolRecords.value = [];
      recordVerifications.value = {};
      selectedRecordId.value = "";
      selectedRevisions.value = [];
      editingRecord.value = null;
      previewResult.value = null;
      authorCompiledIr.value = null;
      cancelPreparingEdit();
      revision.value = null;
      blankGuide.value = newGuide();
      if (viewMode.value !== "library") {
        viewMode.value = "library";
      }
    }
  },
);

watch(
  () => props.protocols,
  (list) => {
    if (list.length === 0) {
      inspectedIr.value = null;
      activeProtocolId.value = "";
      activeVersion.value = "";
      protocolRecords.value = [];
      if (viewMode.value === "reader") viewMode.value = "library";
      return;
    }
    if (viewMode.value === "reader" && activeProtocolId.value) {
      const stillExists = list.find(
        (p) => p.protocol_id === activeProtocolId.value && p.version === activeVersion.value,
      );
      if (!stillExists) {
        const sameId = list.find((p) => p.protocol_id === activeProtocolId.value);
        if (sameId) void openProtocol(sameId.protocol_id, sameId.version, inspectorTab.value);
        else viewMode.value = "library";
      }
    }
  },
  { immediate: true },
);

async function runPublish(dryRun: boolean) {
  if (!props.projectId) {
    emit("notify", "error", "Select or create a project first.");
    return;
  }
  const saved = persist();
  const publishingDraft = saved ? current.value : undefined;
  if (dryRun) submittingDry.value = true;
  else submittingPub.value = true;
  try {
    if (!dryRun && previewResult.value?.operation_id) {
      const approved = await decideApproval(previewResult.value.operation_id, "approve-and-execute");
      if (!approved.result) throw new Error("Publication not confirmed. Your draft has been kept.");
      const result = (approved.result ?? {}) as { protocol_id?: string; version?: string };
      previewResult.value = null;
      finishAuthoring(publishingDraft);
      emit("notify", "success", `Approved & published ${result.protocol_id ?? "protocol"}@${result.version ?? ""}`);
      emit("published", result.protocol_id ?? "");
      return;
    }
    const res = await invokeCommand<{ protocol_id: string; version: string; ir_digest: string }>(
      "protocols.publish",
      {
        request_key: `web_proto_${Date.now()}`,
        project_id: props.projectId,
        files: draftFiles.value,
        dry_run: dryRun,
      },
    );
    if (dryRun || res.status === "pending_approval") {
      previewResult.value = {
        operation_id: res.operation_id,
        bound_digest: res.bound_digest,
        preview: res.preview,
      };
      emit(
        "notify",
        "info",
        dryRun
          ? "Static compile & compatibility preview succeeded. Queued in Approval Inbox."
          : "Protocol publish requires approval in this project. Queued in Approval Inbox.",
      );
      emit("changed");
    } else if (res.result) {
      previewResult.value = null;
      finishAuthoring(publishingDraft);
      emit("notify", "success", `Published ${res.result.protocol_id}@${res.result.version}`);
      emit("published", res.result.protocol_id);
    }
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    submittingDry.value = false;
    submittingPub.value = false;
  }
}
</script>

<template>
  <div
    class="protocols-stage"
    :data-aira-protocol-id="viewMode === 'reader' && activeProtocolId ? activeProtocolId : undefined"
    :data-aira-protocol-version="viewMode === 'reader' && activeVersion ? activeVersion : undefined"
    :data-aira-sub-mode="viewMode"
    :data-follow-ready="viewMode !== 'reader' || !loadingIr"
  >
    <Transition :name="transitionDir" mode="out-in">
      <ProtocolLibraryPanel
        v-if="viewMode === 'library'"
        key="library"
        :project-id="projectId"
        :grouped-protocols="groupedProtocols"
        :protocol-record-counts="protocolRecordCounts"
        :has-showcase-protocol="hasShowcaseProtocol"
        :publishing-showcase="publishingShowcase"
        :preparing-edit="preparingEdit"
        :can-delegate="canDelegate"
        :drafts="worldTime ? [] : drafts"
        :warning="warning"
        @open-protocol="openProtocol"
        @edit-protocol="editProtocol"
        @delegate-protocol="(pid, ev) => emit('delegateProtocol', pid, ev)"
        @author-new="goAuthor"
        @publish-showcase="publishShowcaseProtocol"
        @resume-draft="resume"
        @delete-draft="deleteDraft"
      />

      <ProtocolReaderPanel
        v-else-if="viewMode === 'reader'"
        key="reader"
        :org-id="orgId"
        :project-id="projectId"
        :grouped-protocols="guideGroups"
        :active-group="activeGroup"
        :active-protocol-id="activeProtocolId"
        :active-version="activeVersion"
        :inspector-tab="inspectorTab"
        :reader-tabs="readerTabs"
        :preparing-edit="preparingEdit"
        :loading-ir="loadingIr"
        :inspected-ir="inspectedIr"
        :used-components="usedComponents"
        :editing-record="editingRecord"
        :saving-draft="savingDraft"
        :saving-commit="savingCommit"
        :protocol-records="protocolRecords"
        :selected-record="selectedRecord"
        :selected-record-id="selectedRecordId"
        :results-sub-view="resultsSubView"
        :record-verifications="recordVerifications"
        :selected-revisions="selectedRevisions"
        :selected-chain-verified="selectedChainVerified"
        :selected-chain-errors="selectedChainErrors"
        :record-label="recordLabel"
        :registry="registry"
        :registry-revision="registryRevision"
        :type-fallbacks="typeFallbacks"
        @back-to-library="goLibrary"
        @select-protocol="selectProtocol"
        @select-version="selectVersion"
        @update:inspector-tab="(t) => (inspectorTab = t)"
        @update:selected-record-id="(rid) => (selectedRecordId = rid)"
        @update:results-sub-view="(s) => (resultsSubView = s)"
        @edit-protocol="editProtocol"
        @start-fresh-run="startFreshRun"
        @exit-run="
          editingRecord = null;
          inspectorTab = 'notebook';
        "
        @cancel-edit="
          editingRecord = null;
          inspectorTab = 'results';
        "
        @revise-record="reviseSelectedRecord"
        @submit-run="onWorkbenchSubmit"
        @open-records="(p) => emit('openRecords', p)"
        @notify="(l, m) => emit('notify', l, m)"
      />

      <ProtocolAuthorPanel
        v-else
        key="author"
        :org-id="orgId"
        :project-id="projectId"
        :guided="guided"
        :guide="guide"
        :revision="revision"
        :recent-values="authorRecentValues"
        :selected-template-key="selectedTemplateKey"
        :draft-files="draftFiles"
        :builder-options="builderOptions"
        :plugin-insert-options="pluginInsertOptions"
        :guidance="guidance"
        :current-draft="current"
        :draft-pending="pending"
        :draft-failed="failed"
        :warning="warning"
        :show-live-preview="showLivePreview"
        :draft-live-ir="draftLiveIr"
        :protocol-defaults="protocolDefaults"
        :author-compile-error="authorCompileError"
        :preview-result="previewResult"
        :modernizing-aimd="modernizingAimd"
        :submitting-dry="submittingDry"
        :submitting-pub="submittingPub"
        :registry="registry"
        :registry-revision="registryRevision"
        :type-fallbacks="typeFallbacks"
        :copilot-authoring="copilotAuthoring"
        @leave="leaveAuthor"
        @switch-editor="switchEditor"
        @apply-template="applyTemplate"
        @toggle-live-preview="showLivePreview = !showLivePreview"
        @persist-checkpoint="persist(true)"
        @update-files="(files) => (draftFiles = files)"
        @clear-preview-result="previewResult = null"
        @modernize-aimd="onModernizeAimd"
        @publish="runPublish"
        @notify="(l, m) => emit('notify', l, m)"
      />
    </Transition>

    <UiConfirmModal
      :open="Boolean(pendingConfirm)"
      :origin="pendingConfirm?.origin ?? null"
      :title="pendingConfirm?.title ?? ''"
      :message="pendingConfirm?.message ?? ''"
      :confirm-label="pendingConfirm?.confirmLabel"
      :cancel-label="pendingConfirm?.cancelLabel"
      :tone="pendingConfirm?.tone ?? 'danger'"
      test-id="protocol-confirm-modal"
      @confirm="acceptConfirm"
      @cancel="closeConfirm"
    />
  </div>
</template>
