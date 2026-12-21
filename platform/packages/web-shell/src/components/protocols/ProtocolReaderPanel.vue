<script setup lang="ts">
import {worldTime} from "../../world.js";
import { useLanguage } from "../../composables/useLanguage.js";
import { computed, defineAsyncComponent, ref, watch } from "vue";
import {
  ArrowLeft,
  ArrowRight,
  Blocks,
  ChevronDown,
  Download,
  FileCode2,
  GitCompare,
  MoreHorizontal,
  PencilLine,
  Sparkles,
} from "@lucide/vue";
import type { FallbackSpec, WidgetRegistry } from "@airalogy/plugin-sdk-web";
import { exportAiraUrl, type NotebookSubmitPayload, type RecordVerificationMap } from "../../api.js";
import { humanizeDateTime, humanizeTitle, showTechDetails } from "../../utils/humanize.js";
import { recentEntryValues } from "../../utils/notebookEntry.js";
import type { ComponentUsage } from "../../utils/protocolComponents.js";
import AimdNotebookRenderer from "../AimdNotebookRenderer.vue";
import UiSelect, { type UiSelectOption } from "../UiSelect.vue";
import ProtocolArchitecturePanel from "./ProtocolArchitecturePanel.vue";
import type { ProtocolGroup } from "./ProtocolLibraryPanel.vue";

const RiveVisual = defineAsyncComponent(() => import("../RiveVisual.vue"));
const RecordDiffPanel = defineAsyncComponent(() => import("../RecordDiffPanel.vue"));

export type ReaderTabId = "notebook" | "run" | "results" | "architecture";

const language = useLanguage();
const t = (key: string) => language.value.t(key);
const props = defineProps<{
  orgId: string;
  projectId: string;
  groupedProtocols: ProtocolGroup[];
  activeGroup: ProtocolGroup | null;
  activeProtocolId: string;
  activeVersion: string;
  inspectorTab: ReaderTabId;
  readerTabs: Array<{ id: ReaderTabId; label: string; badge?: number; testId?: string }>;
  preparingEdit: boolean;
  loadingIr: boolean;
  inspectedIr: Record<string, any> | null;
  usedComponents: ComponentUsage[];
  editingRecord: Record<string, any> | null;
  savingDraft: boolean;
  savingCommit: boolean;
  protocolRecords: Array<Record<string, any>>;
  selectedRecord: Record<string, any> | null;
  selectedRecordId: string;
  resultsSubView: "notebook" | "diff";
  recordVerifications: RecordVerificationMap;
  selectedRevisions: Array<Record<string, any>>;
  selectedChainVerified: boolean;
  selectedChainErrors: string[];
  recordLabel: (rec: Record<string, any>) => string;
  registry: WidgetRegistry;
  registryRevision?: number;
  typeFallbacks: Record<string, FallbackSpec>;
}>();

const emit = defineEmits<{
  (e: "backToLibrary"): void;
  (e: "selectProtocol", protocolId: string): void;
  (e: "selectVersion", version: string): void;
  (e: "update:inspectorTab", tab: ReaderTabId): void;
  (e: "update:selectedRecordId", recordId: string): void;
  (e: "update:resultsSubView", subView: "notebook" | "diff"): void;
  (e: "editProtocol", protocolId: string, version: string): void;
  (e: "startFreshRun"): void;
  (e: "exitRun"): void;
  (e: "cancelEdit"): void;
  (e: "reviseRecord", rec: Record<string, any>): void;
  (e: "submitRun", payload: NotebookSubmitPayload): void;
  (e: "openRecords", protocolRef: string): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const overflowOpen = ref(false);
const componentsExpanded = ref(false);
const recentValues = computed(() => props.inspectedIr
  ? recentEntryValues(props.inspectedIr, props.protocolRecords, props.recordVerifications)
  : new Map<string, string[]>());

const unavailableComponentsCount = computed(
  () => props.usedComponents.filter((c) => !c.available).length,
);
const showComponentBadges = computed(
  () => componentsExpanded.value || showTechDetails.value || unavailableComponentsCount.value > 0,
);

watch(
  () => props.activeProtocolId,
  () => {
    componentsExpanded.value = false;
  },
);

watch(
  () => props.inspectorTab,
  () => {
    overflowOpen.value = false;
  },
);

const protocolOptions = computed<UiSelectOption[]>(() =>
  props.groupedProtocols.map((g) => {
    const updated = humanizeDateTime(g.latest.created_at);
    const verSummary = g.versions.length > 1 ? `${g.versions.length} versions` : "";
    return {
      value: g.protocol_id,
      label: humanizeTitle(g.latest.title),
      badge: `v${g.latest.version}`,
      subtitle: showTechDetails.value
        ? g.protocol_id
        : [verSummary, updated ? `Updated ${updated}` : ""].filter(Boolean).join(" · ") || undefined,
    };
  }),
);

const versionOptions = computed<UiSelectOption[]>(() =>
  (props.activeGroup?.versions ?? []).map((v, idx) => {
    const pub = humanizeDateTime(v.created_at);
    return {
      value: v.version,
      label: `v${v.version}`,
      mono: true,
      badge: idx === 0 ? "Latest" : undefined,
      badgeTone: idx === 0 ? "success" : undefined,
      subtitle: showTechDetails.value
        ? `${v.ir_digest.slice(0, 18)}…${pub ? ` · ${pub}` : ""}`
        : pub
          ? `Published ${pub}`
          : undefined,
    };
  }),
);

const recordOptions = computed<UiSelectOption[]>(() =>
  props.protocolRecords.map((rec, idx) => {
    const rawLbl = props.recordLabel(rec);
    const cleanLabel =
      !showTechDetails.value && /^rec_[a-z0-9]+/i.test(rawLbl) ? `Run #${idx + 1}` : rawLbl;
    const st = rec.lifecycle_state;
    const created = rec.performed_at ? String(rec.performed_at).replace("T", " ") : humanizeDateTime(rec.audit?.created_at);
    return {
      value: String(rec.record_id),
      label: cleanLabel,
      badge: st === "committed" ? t("Committed") : st === "voided" ? t("Voided") : t("Draft"),
      badgeTone: st === "committed" ? "success" : st === "voided" ? "warm" : "neutral",
      subtitle: `${t("Revision")} ${rec.revision}${created ? ` · ${created}` : ""}`,
    };
  }),
);
</script>

<template>
  <section class="proto-reader" data-testid="protocol-reader">
    <div class="proto-reader-bar" data-testid="protocol-reader-bar" data-follow-default data-follow-ref="section:protocol" data-follow-label="Protocol">
      <div class="proto-reader-nav">
        <button
          type="button"
          class="proto-back-link"
          data-testid="back-to-protocols-btn"
          @click="emit('backToLibrary')"
        >
          <ArrowLeft :size="13" />
          <span>{{ t('Protocols') }}</span>
        </button>
        <span class="proto-nav-sep" aria-hidden="true">/</span>

        <UiSelect
          class="proto-inline-select"
          :model-value="activeProtocolId"
          :options="protocolOptions"
          variant="subtle"
          size="sm"
          :min-menu-width="280"
          search-placeholder="Filter protocols…"
          aria-label="Switch protocol"
          test-id="reader-protocol-select"
          @update:model-value="(val) => emit('selectProtocol', String(val))"
        />

        <UiSelect
          v-if="activeGroup && (activeGroup.versions.length > 1 || showTechDetails)"
          class="proto-ver-select"
          :model-value="activeVersion"
          :options="versionOptions"
          variant="pill"
          size="sm"
          mono
          align="right"
          :min-menu-width="210"
          aria-label="Protocol version"
          test-id="reader-version-select"
          @update:model-value="(val) => emit('selectVersion', String(val))"
        />
      </div>

      <nav class="proto-reader-tabs" role="tablist">
        <button
          v-for="tab in readerTabs"
          :key="tab.id"
          type="button"
          class="proto-tab-btn"
          :class="{ active: inspectorTab === tab.id, 'is-run-tab': tab.id === 'run' }"
          :data-testid="tab.testId" :data-follow-ref="'tab:' + tab.id" :data-follow-label="tab.label"
          @click="emit('update:inspectorTab', tab.id)"
        >
          <span>{{ tab.label }}</span>
          <span v-if="tab.badge !== undefined" class="proto-tab-count tabular">{{ tab.badge }}</span>
        </button>
      </nav>

      <div v-if="!worldTime" class="row-actions" style="gap: 6px; flex-wrap: nowrap; position: relative">
        <button
          v-if="
            inspectorTab === 'notebook' &&
            activeGroup &&
            activeVersion === activeGroup.latest.version
          "
          type="button"
          class="btn btn-secondary btn-sm"
          data-testid="reader-edit-protocol-btn" data-follow-ref="action:edit" data-follow-label="Edit"
          :disabled="preparingEdit || loadingIr"
          @click="emit('editProtocol', activeProtocolId, activeVersion)"
        >
          <PencilLine :size="13" /> {{ t("Edit") }}
        </button>
        <button
          v-if="inspectedIr && inspectorTab !== 'run'"
          type="button"
          class="btn btn-braun btn-sm"
          data-testid="notebook-start-record-btn" data-follow-ref="action:start-run" data-follow-label="Start Run"
          @click="emit('startFreshRun')"
        >
          <Sparkles :size="13" />
          <span>{{ inspectorTab === "results" ? t("New Run") : t("Start Run") }}</span>
        </button>
        <button
          v-else-if="inspectedIr && inspectorTab === 'run'"
          type="button"
          class="btn btn-secondary btn-sm"
          @click="emit('exitRun')"
        >
          <span>{{ t('Exit Run') }}</span>
        </button>

        <button
          v-if="inspectedIr"
          type="button"
          class="proto-overflow-trigger"
          title="More protocol options"
          data-testid="proto-overflow-btn"
          @click="overflowOpen = !overflowOpen"
        >
          <MoreHorizontal :size="15" />
        </button>

        <div v-if="overflowOpen && inspectedIr" class="proto-overflow-menu" data-testid="proto-overflow-menu">
          <button
            v-if="activeGroup"
            type="button"
            class="proto-overflow-item"
            @click="
              overflowOpen = false;
              emit('editProtocol', activeProtocolId, activeGroup.latest.version);
            "
          >
            <PencilLine :size="13" />
            <span>Edit Protocol (Create New Version)</span>
          </button>
          <button
            type="button"
            class="proto-overflow-item"
            @click="
              overflowOpen = false;
              emit('update:inspectorTab', 'architecture');
            "
          >
            <FileCode2 :size="13" />
            <span>Technical Architecture & Schema</span>
          </button>
          <button
            type="button"
            class="proto-overflow-item"
            @click="
              overflowOpen = false;
              emit('openRecords', activeVersion ? `${activeProtocolId}@${activeVersion}` : activeProtocolId);
            "
          >
            <ArrowRight :size="13" />
            <span>All Records Spreadsheet & Snapshots</span>
          </button>
          <a
            :href="exportAiraUrl(projectId, inspectedIr.protocol.id, inspectedIr.protocol.version)"
            class="proto-overflow-item"
            style="text-decoration: none"
            data-testid="export-aira-btn"
            @click="overflowOpen = false"
          >
            <Download :size="13" />
            <span>Download Portable Archive (.aira)</span>
          </a>
        </div>
      </div>
    </div>

    <div v-if="loadingIr && !inspectedIr" class="card muted" style="text-align: center; padding: 36px">
      Loading lab guide…
    </div>

    <Transition v-else-if="inspectedIr" name="view-forward" mode="out-in">
      <div v-if="inspectorTab === 'notebook'" key="notebook">
        <div v-if="usedComponents.length" class="protocol-components-wrap" data-testid="protocol-components">
          <button
            type="button"
            class="protocol-components-toggle"
            :aria-expanded="showComponentBadges"
            @click="componentsExpanded = !componentsExpanded"
          >
            <Blocks :size="12" />
            <span>{{ usedComponents.length }} {{ usedComponents.length === 1 ? "component" : "components" }}</span>
            <span v-if="unavailableComponentsCount > 0" class="protocol-components-warn">
              · {{ unavailableComponentsCount }} unavailable
            </span>
            <ChevronDown :size="12" class="protocol-components-caret" :class="{ open: showComponentBadges }" />
          </button>
          <div v-if="showComponentBadges" class="protocol-components-list">
            <span
              v-for="component in usedComponents"
              :key="component.kind + component.uri"
              class="protocol-component-chip"
              :class="{ 'is-warn': !component.available }"
            >
              {{ component.title }}{{ component.count > 1 ? " × " + component.count : "" }}
              {{ component.available ? "" : " · Unavailable" }}
              <span v-if="showTechDetails" class="mono">{{ component.uri }}</span>
            </span>
          </div>
        </div>
        <AimdNotebookRenderer
          :protocol-ir="inspectedIr"
          mode="preview"
          :recent-values="recentValues"
          :project-id="projectId"
          :org-id="orgId"
          :hide-header-cta="true"
          :registry="registry"
          :registry-revision="registryRevision"
          :type-fallbacks="typeFallbacks"
          @start-record="emit('startFreshRun')"
          @notify="(l, m) => emit('notify', l, m)"
        />
      </div>

      <div v-else-if="inspectorTab === 'run'" key="run" data-testid="proto-in-place-run">
        <AimdNotebookRenderer
          :key="`${projectId}:${inspectedIr.protocol.id}:${inspectedIr.protocol.version}:${inspectedIr.ir_digest}:${editingRecord?.record_id ?? 'new'}:${editingRecord?.revision ?? 0}`"
          :protocol-ir="inspectedIr"
          mode="entry"
          :recent-values="recentValues"
          :org-id="orgId"
          :project-id="projectId"
          :registry="registry"
          :registry-revision="registryRevision"
          :type-fallbacks="typeFallbacks"
          :initial-data="editingRecord?.data"
          :initial-steps="editingRecord?.steps"
          :initial-checks="editingRecord?.checks"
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
          @submit="(p) => emit('submitRun', p)"
          @cancel-edit="emit('cancelEdit')"
          @notify="(l, m) => emit('notify', l, m)"
        />
      </div>

      <div v-else-if="inspectorTab === 'results'" key="results" data-testid="proto-results-panel">
        <div v-if="protocolRecords.length === 0" class="empty-state">
          <RiveVisual variant="empty-results" src="empty-bench.riv" />
          <h3>No runs recorded for {{ humanizeTitle(inspectedIr.protocol.title) }} yet</h3>
          <p>Start your first benchtop run to view automated assay readouts, figures, and verified reports.</p>
          <button v-if="!worldTime" type="button" class="btn btn-braun" @click="emit('startFreshRun')">
            <Sparkles :size="14" />
            <span>{{ t('Start First Run') }}</span>
          </button>
        </div>

        <template v-else-if="selectedRecord">
          <div class="proto-run-switcher">
            <div class="row-actions" style="gap: 8px; flex: 1; min-width: 0">
              <span class="muted" style="font-size: 12px; font-weight: 600">{{ t('Viewing run') }}</span>
              <UiSelect
                :model-value="selectedRecordId"
                :options="recordOptions"
                class="proto-inline-select"
                style="flex: 0 1 260px"
                variant="subtle"
                size="sm"
                :min-menu-width="280"
                search-placeholder="Filter runs…"
                aria-label="Select experimental run"
                test-id="results-record-select"
                @update:model-value="(val) => emit('update:selectedRecordId', String(val))"
              />
              <span class="muted tabular" style="font-size: 12px">
                {{ protocolRecords.findIndex((r) => r.record_id === selectedRecord?.record_id) + 1 }} of
                {{ protocolRecords.length }}
              </span>
            </div>

            <div class="row-actions" style="gap: 6px">
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                @click="emit('update:resultsSubView', resultsSubView === 'diff' ? 'notebook' : 'diff')"
              >
                <GitCompare :size="12" />
                <span>{{ resultsSubView === "diff" ? "Back to Report" : "Compare Revisions" }}</span>
              </button>
              <button v-if="!worldTime" type="button" class="btn btn-secondary btn-sm" @click="emit('reviseRecord', selectedRecord)">
                <PencilLine :size="12" />
                <span>{{ selectedRecord.lifecycle_state === "draft" ? t("Resume Draft") : t("Revise") }}</span>
              </button>
            </div>
          </div>

          <AimdNotebookRenderer
            v-if="resultsSubView === 'notebook'"
            :key="`archive:${projectId}:${inspectedIr.ir_digest}:${selectedRecord.record_id}:${selectedRecord.revision}`"
            :protocol-ir="inspectedIr"
            mode="archive"
            :org-id="orgId"
            :project-id="projectId"
            :registry="registry"
            :registry-revision="registryRevision"
            :type-fallbacks="typeFallbacks"
            :initial-data="selectedRecord.data"
            :initial-steps="selectedRecord.steps"
            :initial-checks="selectedRecord.checks"
            :initial-derived="selectedRecord.derived"
            :initial-provenance="selectedRecord.provenance"
            :initial-artifacts="selectedRecord.artifacts"
            :initial-extension-data="selectedRecord.extension_data"
            :record-meta="selectedRecord"
            :integrity-verified="recordVerifications[selectedRecord.record_id]?.integrity_verified"
            :chain-verified="recordVerifications[selectedRecord.record_id]?.chain_verified"
            @notify="(l, m) => emit('notify', l, m)"
          />

          <div v-else class="card">
            <RecordDiffPanel
              :project-id="projectId"
              :record-id="selectedRecord.record_id"
              :revisions="selectedRevisions"
              :chain-verified="selectedChainVerified"
              :chain-errors="selectedChainErrors"
              :protocol-ir="inspectedIr"
              :registry="registry"
              :registry-revision="registryRevision"
              :type-fallbacks="typeFallbacks"
            />
          </div>
        </template>
      </div>

      <ProtocolArchitecturePanel v-else key="architecture" :protocol-ir="inspectedIr" />
    </Transition>
  </section>
</template>

<style scoped>
.protocol-components-wrap {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  margin: -2px 0 8px;
}
.protocol-components-toggle {
  appearance: none;
  border: 0;
  background: transparent;
  padding: 2px 6px;
  margin-left: -6px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-muted);
  cursor: pointer;
  transition: color 140ms ease, background-color 140ms ease;
}
.protocol-components-toggle:hover {
  color: var(--text-primary);
  background: rgba(24, 24, 27, 0.045);
}
.protocol-components-warn {
  color: #b45309;
  font-weight: 600;
}
.protocol-components-caret {
  opacity: 0.7;
  transition: transform 160ms ease;
}
.protocol-components-caret.open {
  transform: rotate(180deg);
}
.protocol-components-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding-bottom: 2px;
}
.protocol-component-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 6px;
  background: rgba(24, 24, 27, 0.04);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  white-space: normal;
  overflow-wrap: anywhere;
}
.protocol-component-chip.is-warn {
  background: #fffbeb;
  color: #b45309;
}
</style>
