<script setup lang="ts">
import { computed, ref } from "vue";
import {
  ArrowLeft,
  Blocks,
  CheckSquare,
  Columns2,
  ListTree,
  Plus,
  Sparkles,
  Table2,
} from "@lucide/vue";
import { M as Motion } from "motion-v";
import type { FallbackSpec, WidgetRegistry } from "@airalogy/plugin-sdk-web";
import type { Draft } from "../../composables/useProtocolDrafts.js";
import { PROTOCOL_TEMPLATES } from "../../templates.js";
import {
  appendTomlSection,
  buildCheckSnippet,
  buildInputFieldSnippet,
  buildLayoutGridSnippet,
  buildPluginFenceSnippet,
  buildTableSnippet,
  ensureAimdVersion2InToml,
  hasLegacyAimdSyntax,
  type PluginInsertOption,
} from "../../utils/aimdAuthoring.js";
import { humanizeTitle, showTechDetails } from "../../utils/humanize.js";
import type { Guide, PluginOption } from "../../utils/protocolBuilder.js";
import AimdNotebookRenderer from "../AimdNotebookRenderer.vue";
import ProtocolBuilder from "../ProtocolBuilder.vue";
import UiSelect, { type UiSelectOption } from "../UiSelect.vue";
import LoadingButton from "../motion/LoadingButton.vue";
import SegmentedTabs from "../motion/SegmentedTabs.vue";
import { EASE_OUT_EXPO } from "../motion/motionPresets.js";

const props = defineProps<{
  orgId: string;
  projectId: string;
  guided: boolean;
  guide: Guide;
  revision: { base: string; draft: Guide } | null;
  recentValues?: Map<string, string[]>;
  selectedTemplateKey: string;
  draftFiles: Record<string, string>;
  builderOptions: PluginOption[];
  pluginInsertOptions: Array<PluginInsertOption & { provider?: string }>;
  guidance: string;
  currentDraft?: Draft;
  draftPending: boolean;
  draftFailed: boolean;
  warning?: string;
  showLivePreview: boolean;
  draftLiveIr: Record<string, any>;
  protocolDefaults: Record<string, { value: unknown; set: (value: unknown) => void }>;
  authorCompileError: string | null;
  previewResult: { operation_id?: string; bound_digest?: string; preview?: Record<string, unknown> } | null;
  modernizingAimd: boolean;
  submittingDry: boolean;
  submittingPub: boolean;
  registry: WidgetRegistry;
  registryRevision?: number;
  typeFallbacks: Record<string, FallbackSpec>;
  copilotAuthoring?: boolean;
}>();

const templateSelectOptions = computed<UiSelectOption[]>(() =>
  PROTOCOL_TEMPLATES.map((t) => ({
    value: t.key,
    label: humanizeTitle(t.label),
    subtitle: t.description,
    badge: `${Object.keys(t.files).length} files`,
  })),
);

const newFieldTypeOptions: UiSelectOption[] = [
  { value: "decimal", label: "Number (Decimal)" },
  { value: "integer", label: "Whole Number" },
  { value: "string", label: "Text" },
  { value: "boolean", label: "Yes / No" },
  { value: "file", label: "File Upload" },
];

const emit = defineEmits<{
  (e: "leave"): void;
  (e: "switchEditor", targetGuided?: boolean): void;
  (e: "applyTemplate", key: string): void;
  (e: "toggleLivePreview"): void;
  (e: "persistCheckpoint"): void;
  (e: "updateFiles", files: Record<string, string>): void;
  (e: "clearPreviewResult"): void;
  (e: "modernizeAimd"): void;
  (e: "publish", dryRun: boolean): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const activeFileTab = ref("protocol.aimd");
const guidedView = ref<"canvas" | "sandbox">("canvas");
const outlineDrawerOpen = ref(false);
const editorTextareaEl = ref<HTMLTextAreaElement | null>(null);

function selectStudioTab(tab: "canvas" | "sandbox" | "source") {
  outlineDrawerOpen.value = false;
  if (tab === "source") {
    if (props.guided) emit("switchEditor", false);
    return;
  }
  guidedView.value = tab;
  if (!props.guided) {
    emit("switchEditor", true);
  }
}

const insertFieldOpen = ref(false);
const insertPluginOpen = ref(false);
const slashPaletteOpen = ref(false);
const newFieldLabel = ref("");
const newFieldType = ref<"decimal" | "integer" | "string" | "boolean" | "file">("decimal");
const newFieldUnit = ref("");
const newFieldRequired = ref(true);

const draftTime = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

const fileTabs = computed(() =>
  Object.keys(props.draftFiles).map((fname) => ({
    id: fname,
    label: fname,
  })),
);

const canModernizeAimd = computed(() => hasLegacyAimdSyntax(props.draftFiles["protocol.aimd"] ?? ""));

function onSourceTextareaInput(ev: Event) {
  const val = (ev.target as HTMLTextAreaElement).value;
  emit("updateFiles", { ...props.draftFiles, [activeFileTab.value]: val });
  emit("clearPreviewResult");
}

function insertAimdAtCursor(
  snippet: string,
  isBlock = false,
  replaceSlash = false,
  tomlPatch?: (toml: string) => string,
) {
  const current = props.draftFiles["protocol.aimd"] ?? "";
  const ta = editorTextareaEl.value;
  let start = ta ? ta.selectionStart : current.length;
  const end = ta ? ta.selectionEnd : current.length;
  if (replaceSlash && start > 0 && current[start - 1] === "/") {
    start -= 1;
  }
  const before = current.slice(0, start);
  const after = current.slice(end);
  const prefix =
    before.length === 0
      ? ""
      : isBlock
        ? before.endsWith("\n\n")
          ? ""
          : before.endsWith("\n")
            ? "\n"
            : "\n\n"
        : before.endsWith("\n")
          ? ""
          : "\n";
  const suffix =
    after.length === 0
      ? "\n"
      : isBlock
        ? after.startsWith("\n\n")
          ? ""
          : after.startsWith("\n")
            ? "\n"
            : "\n\n"
        : after.startsWith("\n")
          ? ""
          : "\n";

  const nextAimd = `${before}${prefix}${snippet}${suffix}${after}`;
  let nextToml = ensureAimdVersion2InToml(props.draftFiles["protocol.toml"] ?? "");
  if (tomlPatch) {
    nextToml = tomlPatch(nextToml);
  }
  emit("updateFiles", { ...props.draftFiles, "protocol.aimd": nextAimd, "protocol.toml": nextToml });
  emit("clearPreviewResult");
  slashPaletteOpen.value = false;
}

function submitInsertInputField() {
  const existingAimd = props.draftFiles["protocol.aimd"] ?? "";
  const existingToml = props.draftFiles["protocol.toml"] ?? "";
  const built = buildInputFieldSnippet({
    label: newFieldLabel.value || "Measurement",
    type: newFieldType.value,
    unit: newFieldUnit.value,
    required: newFieldRequired.value,
    existingAimd,
    existingToml,
  });
  insertAimdAtCursor(built.aimdSnippet, false, false, (t) =>
    built.tomlAppend ? appendTomlSection(t, built.tomlAppend) : t,
  );
  newFieldLabel.value = "";
  newFieldUnit.value = "";
  insertFieldOpen.value = false;
}

function insertQuickCheck(replaceSlash = false) {
  const existingAimd = props.draftFiles["protocol.aimd"] ?? "";
  insertAimdAtCursor(buildCheckSnippet(existingAimd).aimdSnippet, false, replaceSlash);
}

function insertQuickTable(replaceSlash = false) {
  const existingAimd = props.draftFiles["protocol.aimd"] ?? "";
  insertAimdAtCursor(buildTableSnippet(existingAimd).aimdSnippet, true, replaceSlash);
}

function insertQuickGrid(replaceSlash = false) {
  insertAimdAtCursor(buildLayoutGridSnippet(2).aimdSnippet, true, replaceSlash);
}

function insertPluginBlock(opt: PluginInsertOption, replaceSlash = false) {
  const existingAimd = props.draftFiles["protocol.aimd"] ?? "";
  insertAimdAtCursor(buildPluginFenceSnippet(opt, existingAimd).aimdSnippet, true, replaceSlash);
  insertPluginOpen.value = false;
}

function onAimdEditorKeyup(ev: KeyboardEvent) {
  if (activeFileTab.value !== "protocol.aimd") return;
  if (ev.key === "Escape") {
    slashPaletteOpen.value = false;
    return;
  }
  const ta = ev.target as HTMLTextAreaElement;
  const beforeCursor = ta.value.slice(0, ta.selectionStart);
  const currentLine = beforeCursor.split("\n").pop() ?? "";
  slashPaletteOpen.value = currentLine === "/";
}
</script>

<template>
  <section class="proto-author-stage" data-testid="protocol-author-panel" :inert="submittingPub || submittingDry">
    <!-- Flush Sticky Single-Row Studio Action Bar (mirrors ProtocolReaderPanel) -->
    <div class="proto-studio-bar">
      <div class="proto-studio-left">
        <button
          type="button"
          class="proto-back-link"
          :disabled="submittingPub"
          @click="emit('leave')"
        >
          <ArrowLeft :size="13" />
          <span>Protocols</span>
        </button>
        <span class="proto-nav-sep" aria-hidden="true">/</span>
        <strong class="studio-mode-title">{{ revision ? "Edit Protocol" : "New Protocol" }}</strong>
        <span v-if="revision" class="studio-ver-pill tabular">
          v{{ revision.base }} → v{{ guide.version }}
        </span>
        <span v-if="copilotAuthoring" class="studio-copilot-pill" data-testid="copilot-live-authoring-pill">
          <i class="studio-copilot-dot" />
          <span>Co-Pilot drafting live…</span>
        </span>
        <span v-else class="studio-autosave tabular" role="status" :class="{ 'is-error': draftFailed }">
          <i class="draft-dot" :class="{ 'is-error': draftFailed, 'is-saving': draftPending }" />
          <span>
            {{
              draftFailed
                ? "Save failed"
                : draftPending
                  ? "Saving…"
                  : currentDraft
                    ? "Saved " + draftTime(currentDraft.saved)
                    : "Auto-save ready"
            }}
          </span>
        </span>
        <button
          v-if="draftFailed || !currentDraft"
          type="button"
          class="studio-save-link"
          :disabled="submittingPub || submittingDry"
          @click="emit('persistCheckpoint')"
        >
          Save checkpoint
        </button>
      </div>

      <nav class="proto-reader-tabs" role="tablist" aria-label="Editor view">
        <button
          type="button"
          class="proto-tab-btn"
          :class="{ active: guided && guidedView === 'canvas' }"
          data-testid="author-tab-canvas"
          @click="selectStudioTab('canvas')"
        >
          Visual Canvas
        </button>
        <button
          type="button"
          class="proto-tab-btn"
          :class="{ active: guided && guidedView === 'sandbox' }"
          data-testid="author-tab-sandbox"
          @click="selectStudioTab('sandbox')"
        >
          Sandbox Run
        </button>
        <button
          type="button"
          class="proto-tab-btn"
          :class="{ active: !guided }"
          data-testid="author-tab-source"
          :disabled="submittingPub || submittingDry"
          @click="selectStudioTab('source')"
        >
          AIMD Source
        </button>
      </nav>

      <div class="proto-studio-right">
        <UiSelect
          v-if="!revision"
          style="width: auto; min-width: 156px; max-width: 210px"
          :model-value="selectedTemplateKey"
          :options="templateSelectOptions"
          variant="subtle"
          size="sm"
          :min-menu-width="290"
          aria-label="Load starter template"
          test-id="protocol-template-select"
          @update:model-value="
            (val) => {
              activeFileTab = 'protocol.aimd';
              emit('applyTemplate', String(val));
            }
          "
        />

        <button
          v-if="guided && guidedView === 'canvas'"
          type="button"
          class="btn btn-secondary btn-sm studio-outline-toggle"
          :class="{ 'is-active-tool': outlineDrawerOpen }"
          title="Toggle document outline"
          @click="outlineDrawerOpen = !outlineDrawerOpen"
        >
          <ListTree :size="13" />
          <span>Outline</span>
        </button>

        <button
          v-if="!guided"
          type="button"
          class="btn btn-secondary btn-sm"
          @click="emit('toggleLivePreview')"
        >
          <Columns2 :size="13" />
          <span>{{ showLivePreview ? "Hide Preview" : "Preview" }}</span>
        </button>

        <LoadingButton
          v-if="!guided"
          variant="secondary"
          :loading="submittingDry"
          :disabled="submittingPub"
          test-id="preview-compile-btn"
          @click="emit('publish', true)"
        >
          Validate
        </LoadingButton>

        <LoadingButton
          variant="primary"
          :loading="submittingPub"
          :disabled="submittingDry || !!guidance || (guided && !!authorCompileError)"
          test-id="publish-protocol-btn"
          @click="emit('publish', false)"
        >
          <Sparkles :size="14" />
          <span>{{ previewResult ? "Approve & Publish" : revision ? `Publish v${guide.version}` : "Publish Protocol" }}</span>
        </LoadingButton>
      </div>
    </div>

    <!-- Quiet Guidance / Warning / Compiler Status Strip -->
    <div v-if="warning || guidance || (guided && authorCompileError)" class="studio-status-row">
      <span v-if="warning" class="studio-warn-text" role="alert">{{ warning }}</span>
      <span v-if="guidance" class="muted" aria-live="polite">{{ guidance }}</span>
      <span
        v-if="guided && authorCompileError"
        class="studio-error-banner"
        data-testid="author-compile-error"
      >
        <strong>Compiler validation:</strong> {{ authorCompileError }}
      </span>
    </div>

    <!-- 1. VISUAL CANVAS & SANDBOX RUN -->
    <template v-if="guided">
      <ProtocolBuilder
        v-if="guidedView === 'canvas'"
        :model-value="guide"
        :org-id="orgId"
        :project-id="projectId"
        :plugins="builderOptions"
        :registry="registry"
        :registry-revision="registryRevision"
        :type-fallbacks="typeFallbacks"
        :outline-open="outlineDrawerOpen"
        :inert="submittingPub"
        @close-outline="outlineDrawerOpen = false"
        :draft-live-ir="draftLiveIr"
        :recent-values="recentValues"
        :history-version="revision?.base"
        @notify="(lv, msg) => emit('notify', lv, msg)"
      />
      <div v-else class="author-sandbox-wrap" data-testid="author-live-notebook-preview">
        <AimdNotebookRenderer
          :protocol-ir="draftLiveIr"
          :author-source="guide"
          :recent-values="recentValues"
          :protocol-defaults="protocolDefaults"
          mode="preview"
          :project-id="projectId"
          :org-id="orgId"
          :compact="false"
          :hide-header-cta="true"
          :registry="registry"
          :registry-revision="registryRevision"
          :type-fallbacks="typeFallbacks"
        />
      </div>
    </template>

    <!-- 2. UNIFIED AIMD SOURCE & LIVE PREVIEW -->
    <div v-else class="source-studio-grid" :class="{ 'has-preview': showLivePreview }">
      <div class="source-editor-pane">
        <div class="source-toolbar-row">
          <SegmentedTabs v-model="activeFileTab" :tabs="fileTabs" layout-id="protocols-file-tabs" />

          <div v-if="activeFileTab === 'protocol.aimd'" class="source-insert-tools" data-testid="aimd-insert-toolbar">
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              :class="{ 'is-active-tool': insertFieldOpen }"
              data-testid="insert-field-btn"
              @click="
                insertFieldOpen = !insertFieldOpen;
                insertPluginOpen = false;
              "
            >
              <Plus :size="12" />
              <span>Field</span>
            </button>

            <button type="button" class="btn btn-secondary btn-sm" data-testid="insert-check-btn" @click="insertQuickCheck()">
              <CheckSquare :size="12" />
              <span>Check</span>
            </button>

            <button type="button" class="btn btn-secondary btn-sm" data-testid="insert-table-btn" @click="insertQuickTable()">
              <Table2 :size="12" />
              <span>Table</span>
            </button>

            <button type="button" class="btn btn-secondary btn-sm" data-testid="insert-grid-btn" @click="insertQuickGrid()">
              <Columns2 :size="12" />
              <span>Grid</span>
            </button>

            <div class="author-plugin-dropdown-wrap">
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                :class="{ 'is-active-tool': insertPluginOpen }"
                data-testid="insert-plugin-btn"
                @click="
                  insertPluginOpen = !insertPluginOpen;
                  insertFieldOpen = false;
                "
              >
                <Blocks :size="12" />
                <span>Component ({{ pluginInsertOptions.length }})</span>
              </button>

              <div v-if="insertPluginOpen" class="author-plugin-menu" data-testid="insert-plugin-menu">
                <strong class="picker-title">Protocol components</strong>
                <div v-if="pluginInsertOptions.length === 0" class="muted" style="padding: 8px 10px; font-size: 12px">
                  No components available. Check Plugin manager for plugins that provide fields or blocks.
                </div>
                <button
                  v-for="opt in pluginInsertOptions"
                  :key="`${opt.kind}:${opt.uri}`"
                  type="button"
                  class="author-plugin-option"
                  :data-testid="`insert-plugin-opt-${opt.defaultSlug}`"
                  @click="insertPluginBlock(opt)"
                >
                  <div style="min-width: 0">
                    <div class="author-plugin-title">{{ opt.title }}</div>
                    <div v-if="opt.provider || showTechDetails" class="muted" style="font-size: 11px">
                      {{ showTechDetails ? opt.uri : opt.provider }}
                    </div>
                  </div>
                  <span class="badge badge-neutral" style="font-size: 10px">
                    {{ opt.kind === "block" ? "Block" : "Field" }}
                  </span>
                </button>
              </div>
            </div>

            <button
              v-if="canModernizeAimd"
              type="button"
              class="btn btn-braun btn-sm"
              :disabled="modernizingAimd"
              data-testid="modernize-aimd-btn"
              @click="emit('modernizeAimd')"
            >
              <Sparkles :size="12" />
              <span>{{ modernizingAimd ? "Verifying IR…" : "Modernize" }}</span>
            </button>
          </div>
        </div>

        <div v-if="activeFileTab === 'protocol.aimd' && insertFieldOpen" class="author-field-popover" data-testid="insert-field-popover">
          <div class="author-field-grid">
            <input
              v-model="newFieldLabel"
              type="text"
              class="input"
              placeholder="Field label (e.g. Incubation Temp)"
              data-testid="new-field-label-input"
              @keyup.enter="submitInsertInputField()"
            />
            <UiSelect
              :model-value="newFieldType"
              :options="newFieldTypeOptions"
              size="sm"
              :min-menu-width="180"
              aria-label="Field type"
              test-id="new-field-type-select"
              @update:model-value="(v) => (newFieldType = v as 'decimal' | 'integer' | 'string' | 'boolean' | 'file')"
            />
            <input
              v-model="newFieldUnit"
              type="text"
              class="input"
              placeholder="Unit (optional, e.g. uL)"
              data-testid="new-field-unit-input"
              @keyup.enter="submitInsertInputField()"
            />
            <label class="author-req-toggle">
              <input v-model="newFieldRequired" type="checkbox" />
              <span>Required</span>
            </label>
          </div>
          <div class="row-actions" style="justify-content: flex-end; gap: 6px; margin-top: 8px">
            <button type="button" class="btn btn-secondary btn-sm" @click="insertFieldOpen = false">Cancel</button>
            <button type="button" class="btn btn-primary btn-sm" data-testid="confirm-insert-field-btn" @click="submitInsertInputField()">
              Insert Field
            </button>
          </div>
        </div>

        <div v-if="activeFileTab === 'protocol.aimd' && slashPaletteOpen" class="author-slash-bar" data-testid="aimd-slash-palette">
          <span class="muted" style="font-size: 11.5px; font-weight: 600">Insert at /:</span>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            @click="
              slashPaletteOpen = false;
              insertFieldOpen = true;
            "
          >
            Input Field
          </button>
          <button type="button" class="btn btn-secondary btn-sm" @click="insertQuickCheck(true)">Sign-off Check</button>
          <button type="button" class="btn btn-secondary btn-sm" @click="insertQuickTable(true)">Data Table</button>
          <button type="button" class="btn btn-secondary btn-sm" @click="insertQuickGrid(true)">2-Col Grid</button>
          <span v-if="pluginInsertOptions.length" class="muted">Components</span>
          <button
            v-for="opt in pluginInsertOptions"
            :key="opt.kind + opt.uri"
            type="button"
            class="btn btn-secondary btn-sm"
            @click="insertPluginBlock(opt, true)"
          >
            {{ opt.title }}
          </button>
        </div>

        <textarea
          ref="editorTextareaEl"
          :value="draftFiles[activeFileTab] ?? ''"
          class="textarea code-textarea source-code-box"
          rows="24"
          :data-testid="`editor-${activeFileTab}`"
          @input="onSourceTextareaInput"
          @keyup="onAimdEditorKeyup"
        />
      </div>

      <div v-if="showLivePreview" class="author-preview-sticky" data-testid="author-live-notebook-preview">
        <div
          v-if="authorCompileError"
          class="studio-error-banner"
          style="position: sticky; top: 0; z-index: 6; margin-bottom: 10px"
          data-testid="author-compile-error"
        >
          <strong>Compiler validation:</strong> {{ authorCompileError }}
        </div>
        <AimdNotebookRenderer
          :protocol-ir="draftLiveIr"
          :protocol-defaults="protocolDefaults"
          mode="preview"
          :project-id="projectId"
          :org-id="orgId"
          :compact="true"
          :hide-header-cta="true"
          :registry="registry"
          :registry-revision="registryRevision"
          :type-fallbacks="typeFallbacks"
        />
      </div>
    </div>

    <Motion
      v-if="previewResult"
      as="div"
      class="card"
      style="margin-top: 14px; background: var(--bg-subtle)"
      :initial="{ opacity: 0, y: 10, scale: 0.985 }"
      :animate="{ opacity: 1, y: 0, scale: 1 }"
      :transition="{ duration: 0.3, ease: EASE_OUT_EXPO }"
    >
      <div class="card-header">
        <h3>Validation Preview Passed</h3>
        <span class="badge badge-success">Ready to Publish</span>
      </div>
      <p>{{ previewResult.preview?.summary }}</p>
      <code v-if="showTechDetails" class="digest-chip">{{ previewResult.bound_digest }}</code>
      <pre v-if="showTechDetails" class="code-block">{{ JSON.stringify(previewResult.preview?.diff, null, 2) }}</pre>
    </Motion>
  </section>
</template>

<style scoped>
.proto-author-stage {
  container: author-stage / inline-size;
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
}

.proto-studio-bar {
  position: sticky;
  top: 48px;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 14px;
  padding: 10px 0;
  background: rgba(252, 252, 251, 0.92);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--border-subtle);
}

.proto-studio-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.studio-mode-title {
  font-size: 13.5px;
  font-weight: 640;
  color: var(--text-primary);
  white-space: nowrap;
}

.studio-copilot-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--accent);
  background: var(--accent-soft);
  border: 1px solid var(--border-subtle);
  white-space: nowrap;
}
.studio-copilot-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  animation: copilot-pulse 1.3s ease-in-out infinite;
}
@keyframes copilot-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.42; transform: scale(0.84); }
}

.studio-ver-pill {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--paper-anodized);
  color: var(--text-secondary);
  white-space: nowrap;
}

.studio-autosave {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--text-muted);
  padding-left: 4px;
  white-space: nowrap;
}
.studio-autosave.is-error {
  color: var(--danger);
}

.studio-save-link {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--accent-teal);
  font: inherit;
  font-size: 11.5px;
  font-weight: 560;
  padding: 2px 4px;
  cursor: pointer;
}
.studio-save-link:hover {
  text-decoration: underline;
}

.proto-studio-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}

.studio-outline-toggle {
  display: none;
}

.studio-status-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 12.5px;
}

.studio-warn-text {
  color: var(--warn);
  font-weight: 500;
}

.studio-error-banner {
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--danger);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
  line-height: 1.45;
}

.draft-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--success);
  display: inline-block;
}
.draft-dot.is-saving {
  background: var(--warn);
}
.draft-dot.is-error {
  background: var(--danger);
}

.picker-title {
  display: block;
  padding: 5px 9px;
  font-size: 12px;
  color: var(--text-secondary);
}

/* Unified AIMD Source Split View */
.source-studio-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}
.source-studio-grid.has-preview {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
}
.source-editor-pane {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.source-toolbar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.source-insert-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.source-code-box {
  min-height: calc(100vh - 240px);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}
.author-preview-sticky {
  position: sticky;
  top: 106px;
  max-height: calc(100vh - 124px);
  overflow-y: auto;
  padding-right: 2px;
  min-width: 0;
}

@container author-stage (max-width: 940px) {
  .studio-outline-toggle {
    display: inline-flex;
  }
  .source-studio-grid.has-preview {
    grid-template-columns: minmax(0, 1fr);
  }
  .author-preview-sticky {
    position: static;
    max-height: none;
  }
}

@media (max-width: 980px) {
  .studio-outline-toggle {
    display: inline-flex;
  }
  .source-studio-grid.has-preview {
    grid-template-columns: minmax(0, 1fr);
  }
  .author-preview-sticky {
    position: static;
    max-height: none;
  }
}
</style>
