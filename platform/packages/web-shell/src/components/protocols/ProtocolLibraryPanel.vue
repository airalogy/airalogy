<script setup lang="ts">
import {worldTime} from "../../world.js";
import { computed, defineAsyncComponent, ref } from "vue";
import { M as Motion } from "motion-v";
import { ArrowRight, KeyRound, PencilLine, Plus, Search, Sparkles, Trash2 } from "@lucide/vue";
import type { ProtocolSummary } from "../../api.js";
import { draftTitle, type Draft } from "../../composables/useProtocolDrafts.js";
import { humanizeTitle, showTechDetails } from "../../utils/humanize.js";
import { EASE_OUT_EXPO, staggerDelay } from "../motion/motionPresets.js";
import SegmentedTabs from "../motion/SegmentedTabs.vue";
import { useLanguage } from "../../composables/useLanguage.js";

const RiveVisual = defineAsyncComponent(() => import("../RiveVisual.vue"));

export interface ProtocolGroup {
  protocol_id: string;
  latest: ProtocolSummary;
  versions: ProtocolSummary[];
}

const props = withDefaults(
  defineProps<{
    projectId: string;
    groupedProtocols: ProtocolGroup[];
    protocolRecordCounts?: Record<string, number>;
    hasShowcaseProtocol?: boolean;
    publishingShowcase?: boolean;
    preparingEdit?: boolean;
    canDelegate?: boolean;
    drafts?: Draft[];
    warning?: string;
  }>(),
  {
    protocolRecordCounts: () => ({}),
    hasShowcaseProtocol: false,
    publishingShowcase: false,
    preparingEdit: false,
    canDelegate: false,
    drafts: () => [],
    warning: "",
  },
);

const emit = defineEmits<{
  (
    e: "openProtocol",
    protocolId: string,
    version?: string,
    tab?: "notebook" | "run" | "results" | "architecture",
  ): void;
  (e: "editProtocol", protocolId: string, version: string): void;
  (e: "delegateProtocol", protocolId: string, event: MouseEvent): void;
  (e: "authorNew"): void;
  (e: "publishShowcase"): void;
  (e: "resumeDraft", draft: Draft): void;
  (e: "deleteDraft", draft: Draft, event?: MouseEvent): void;
}>();

const searchQuery = ref("");
const language = useLanguage();
const t = (en: string, zh: string) => language.value.preferences.ui === "zh-CN" ? zh : en;
const section = ref("guides");
const guides = computed(() => props.groupedProtocols.filter((g) => !g.latest.reference_only));
const references = computed(() => props.groupedProtocols.filter((g) => g.latest.reference_only)
  .sort((a, b) => a.latest.title.localeCompare(b.latest.title, undefined, { numeric: true })));
const inReferences = computed(() => references.value.length > 0 && (section.value === "references" || !guides.value.length));
const sections = computed(() => [
  { id: "guides", label: t("Lab guides", "操作方案"), badge: guides.value.length },
  { id: "references", label: t("Reference data", "历史资料"), badge: references.value.length },
]);

const filteredGroups = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  const groups = inReferences.value ? references.value : guides.value;
  if (!q) return groups;
  return groups.filter(
    (g) =>
      g.protocol_id.toLowerCase().includes(q) ||
      g.latest.title.toLowerCase().includes(q) ||
      g.latest.description?.toLowerCase().includes(q) ||
      humanizeTitle(g.latest.title).toLowerCase().includes(q),
  );
});
</script>

<template>
  <section data-testid="protocol-library">
    <div class="proto-dir-header">
      <div style="min-width: 0">
        <h1 class="editorial-title" data-follow-default data-follow-ref="section:protocols" data-follow-label="Protocols">{{ t("Protocols", "实验方案") }}</h1>
        <p v-if="inReferences" class="muted">
          {{ t("Browse original tables and retrospective notes in Records.", "打开原表、回溯笔记和交接台账，查看原始记录与修订。") }}
        </p>
        <p v-else-if="worldTime" class="muted">{{t("Read guides and results available at this time.","查看这个时点已有的方案与结果。")}}</p>
        <p v-else class="muted">
          {{ t(`${guides.length} lab guide${guides.length === 1 ? "" : "s"} in this project · choose one to read, run an experiment, or view results.`,
            `共 ${guides.length} 套方案。打开指南查看步骤、填写记录或复查结果。`) }}
        </p>
      </div>
      <div class="proto-dir-controls">
        <div v-if="groupedProtocols.length > 0" class="proto-search-box">
          <Search :size="14" style="color: var(--text-muted); flex-shrink: 0" />
          <input v-model="searchQuery" type="text" :placeholder="inReferences ? t('Search reference data…', '搜索历史资料…') : t('Search protocols…', '搜索方案…')" aria-label="Filter protocols" />
        </div>
        <button
          v-if="!worldTime && projectId && !hasShowcaseProtocol && groupedProtocols.length === 0"
          type="button"
          class="btn btn-secondary"
          data-testid="publish-showcase-protocol-btn"
          :disabled="publishingShowcase"
          @click="emit('publishShowcase')"
        >
          <Sparkles :size="14" />
          <span>{{ publishingShowcase ? "Installing…" : "Install All-Plugin Showcase" }}</span>
        </button>
        <button
          type="button"
          class="btn btn-primary"
          v-if="!worldTime" data-testid="toggle-author-protocol-btn" data-follow-ref="action:new-protocol" data-follow-label="New protocol"
          @click="emit('authorNew')"
        >
          <Plus :size="14" />
          <span>{{ t("New Protocol", "新建方案") }}</span>
        </button>
      </div>
    </div>

    <div v-if="warning" class="callout callout-warn" style="margin-bottom: 14px">
      {{ warning }}
    </div>

    <div v-if="drafts.length > 0" class="card proto-drafts-card" style="margin-bottom: 16px" data-testid="protocol-drafts">
      <div class="row-actions" style="justify-content: space-between; margin-bottom: 10px">
        <strong style="font-size: 13px">Drafts ({{ drafts.length }})</strong>
        <span class="muted" style="font-size: 12px">Saved locally in this browser</span>
      </div>
      <div class="proto-draft-list">
        <div v-for="d in drafts" :key="d.id" class="proto-draft-row">
          <div style="min-width: 0">
            <div style="font-weight: 600; font-size: 13.5px">{{ draftTitle(d) }}</div>
            <div class="muted" style="font-size: 12px">
              {{ d.content.kind === "builder" && d.content.base ? `Editing ${d.content.base}` : "Unpublished draft" }}
            </div>
          </div>
          <div class="row-actions" style="gap: 6px">
            <button type="button" class="btn btn-secondary btn-sm" @click="emit('resumeDraft', d)">
              Resume
            </button>
            <button
              type="button"
              class="icon-btn"
              title="Delete local draft"
              aria-label="Delete draft"
              @click="emit('deleteDraft', d, $event)"
            >
              <Trash2 :size="13" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <SegmentedTabs v-if="references.length && guides.length" :model-value="section" :tabs="sections"
      layout-id="protocol-catalog" @update:model-value="section = $event; searchQuery = ''" />
    <div v-if="groupedProtocols.length === 0" class="empty-state">
      <RiveVisual variant="empty-protocols" src="empty-bench.riv" />
      <h3>No protocols in this project yet</h3>
      <p v-if="!worldTime">Start from a ready-made scientific template to create your first interactive lab guide.</p>
      <div v-if="!worldTime" class="row-actions" style="justify-content: center; gap: 10px">
        <button type="button" class="btn btn-braun" @click="emit('authorNew')">+ Create First Protocol</button>
        <button
          v-if="projectId && !hasShowcaseProtocol"
          type="button"
          class="btn btn-secondary"
          :disabled="publishingShowcase"
          @click="emit('publishShowcase')"
        >
          <Sparkles :size="14" />
          <span>Install All-Plugin Showcase</span>
        </button>
      </div>
    </div>

    <div v-else-if="filteredGroups.length === 0" class="empty-state">
      <h3>{{ t(`No matches for "${searchQuery}"`, `没有匹配“${searchQuery}”的条目`) }}</h3>
      <button type="button" class="btn btn-secondary btn-sm" @click="searchQuery = ''">{{ t("Clear Search", "清除搜索") }}</button>
    </div>

    <div v-else class="proto-catalog">
      <Motion
        v-for="(g, idx) in filteredGroups"
        :key="g.protocol_id"
        as="article"
        class="proto-row-card"
        :data-testid="`protocol-card-${g.protocol_id}`"
        :data-follow-ref="'protocol:' + g.protocol_id" :data-follow-label="g.latest.title"
        :initial="{ opacity: 0, y: 8 }"
        :animate="{ opacity: 1, y: 0 }"
        :transition="{ duration: 0.24, delay: staggerDelay(idx), ease: EASE_OUT_EXPO }"
        @click="emit('openProtocol', g.protocol_id, g.latest.version, 'notebook')"
      >
        <div class="proto-row-index mono tabular">
          {{ String(idx + 1).padStart(2, "0") }}
        </div>

        <div class="proto-row-main">
          <div class="proto-row-title-line">
            <h3 class="proto-row-title">{{ humanizeTitle(g.latest.title) }}</h3>
            <span class="muted tabular" style="font-size: 12px; white-space: nowrap">
              v{{ g.latest.version }}
              <template v-if="g.versions.length > 1"> · {{ g.versions.length }} versions</template>
              <template v-if="(protocolRecordCounts[g.protocol_id] ?? 0) > 0">
                · {{ protocolRecordCounts[g.protocol_id] }} {{ inReferences ? t("records", "条资料") : t(protocolRecordCounts[g.protocol_id] === 1 ? "run" : "runs", "次记录") }}
              </template>
            </span>
            <span
              v-if="showTechDetails"
              class="badge"
              :class="g.latest.csv_compatible ? 'badge-success' : 'badge-neutral'"
            >
              {{ g.latest.csv_compatible ? "CSV" : "JSONL" }}
            </span>
          </div>
          <div v-if="showTechDetails" class="proto-row-meta mono">
            <span>{{ g.protocol_id }}</span>
            <span class="eln-prop-sep">·</span>
            <span>{{ g.latest.ir_digest.slice(0, 19) }}…</span>
          </div>
          <div v-else class="proto-row-meta">
            <span>{{ inReferences ? t("Reference dataset · View records and revisions", "历史资料 · 查看记录与修订") :
              g.latest.description || t("Interactive lab guide · Click to open, run, or review results", "操作指南 · 打开方案查看内容与结果") }}</span>
          </div>
        </div>

        <div v-if="inReferences" class="proto-row-actions">
          <button type="button" class="btn btn-secondary btn-sm"
            @click.stop="emit('openProtocol', g.protocol_id, g.latest.version, 'results')">
            {{ t("View records", "查看记录") }} <ArrowRight :size="13" />
          </button>
        </div>
        <div v-else class="proto-row-actions">
          <button
            v-if="canDelegate"
            type="button"
            class="btn btn-secondary btn-sm"
            :data-testid="`delegate-protocol-btn-${g.protocol_id}`"
            title="Issue a scoped external pass for this protocol"
            @click.stop="emit('delegateProtocol', g.protocol_id, $event)"
          >
            <KeyRound :size="12" />
            <span>{{ t("Share Pass", "共享通行证") }}</span>
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            v-if="!worldTime" :data-testid="`edit-protocol-btn-${g.protocol_id}`"
            :disabled="preparingEdit"
            @click.stop="emit('editProtocol', g.protocol_id, g.latest.version)"
          >
            <PencilLine :size="12" />
            <span>{{ t("Edit", "编辑") }}</span>
          </button>
          <button
            type="button"
            v-if="!worldTime" class="btn btn-secondary btn-sm hover-reveal"
            @click.stop="emit('openProtocol', g.protocol_id, g.latest.version, 'run')"
          >
            {{ t("Start Run", "开始实验") }}
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            @click.stop="emit('openProtocol', g.protocol_id, g.latest.version, 'notebook')"
          >
            <span>{{ t("Open", "打开") }}</span>
            <ArrowRight :size="13" />
          </button>
        </div>
      </Motion>
    </div>
  </section>
</template>

<style scoped>
.proto-draft-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.proto-draft-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--surface-subtle, rgba(0, 0, 0, 0.025));
}
</style>
