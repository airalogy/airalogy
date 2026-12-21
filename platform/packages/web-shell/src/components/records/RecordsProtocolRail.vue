<script setup lang="ts">
import { computed, ref } from "vue";
import { choiceFilter } from "@airalogy/plugin-sdk-web";
import { PanelLeftClose, Search, X } from "@lucide/vue";
import type { ProtocolSummary } from "../../api.js";
import { humanizeDateTime, showTechDetails } from "../../utils/humanize.js";
import { useResizablePane } from "../../composables/useResizablePane.js";
import PaneResizer from "../PaneResizer.vue";
import { useLanguage } from "../../composables/useLanguage.js";

export interface RecordProtocolGroup {
  protocol_id: string;
  title: string;
  versions: ProtocolSummary[];
  latest: ProtocolSummary;
  recordCount: number;
}

const props = defineProps<{
  groups: RecordProtocolGroup[];
  activeProtocolId: string;
}>();

const emit = defineEmits<{
  (e: "select", group: RecordProtocolGroup): void;
  (e: "collapse"): void;
}>();

const query = ref("");
const language = useLanguage();
const hasReferences = computed(() => props.groups.some((g) => g.latest.reference_only));
const filterMode = ref<"all" | "with_data">("all");

const withDataCount = computed(() => props.groups.filter((g) => g.recordCount > 0).length);

const filteredGroups = computed(() => {
  const match = choiceFilter(query.value);
  return props.groups.filter((g) => {
    if (filterMode.value === "with_data" && g.recordCount === 0) return false;
    return match(g.title, g.protocol_id, g.latest.version);
  });
});

function metaLine(g: RecordProtocolGroup): string {
  const verPart = g.versions.length > 1 ? `${g.versions.length} versions` : `v${g.latest.version}`;
  if (showTechDetails.value) return `${g.protocol_id} · ${verPart}`;
  if (g.latest.reference_only) return language.value.preferences.ui === "zh-CN" ? "历史资料" : "Reference data";
  const pub = humanizeDateTime(g.latest.created_at);
  return pub ? `${verPart} · ${pub}` : verPart;
}

const protoRailPane = useResizablePane({
  storageKey: "records-protocols",
  defaultWidth: 252,
  minWidth: 196,
  maxWidth: () => (typeof window !== "undefined" ? Math.min(440, Math.round(window.innerWidth * 0.4)) : 420),
  direction: "right",
});
</script>

<template>
  <aside
    class="records-proto-rail"
    aria-label="Protocol datasets"
    data-testid="records-protocol-rail"
    :style="{ '--records-rail-w': `${protoRailPane.width.value}px` }"
  >
    <div class="records-rail-head">
      <div class="records-rail-heading">
        <span class="records-rail-kicker">{{ hasReferences ? (language.preferences.ui === "zh-CN" ? "数据集" : "Datasets") : "Protocols" }}</span>
        <span class="records-rail-count tabular">{{ groups.length }}</span>
      </div>
      <button
        type="button"
        class="icon-btn"
        title="Collapse protocol sidebar"
        aria-label="Collapse protocol sidebar"
        data-testid="records-rail-collapse-btn"
        @click="emit('collapse')"
      >
        <PanelLeftClose :size="14" />
      </button>
    </div>

    <div v-if="groups.length >= 3" class="records-rail-search">
      <Search :size="13" class="records-rail-search-icon" />
      <input
        v-model="query"
        type="text"
        placeholder="Filter protocols…"
        aria-label="Filter protocol datasets"
        data-testid="records-rail-search"
      />
      <button
        v-if="query"
        type="button"
        class="records-rail-clear"
        aria-label="Clear search"
        @click="query = ''"
      >
        <X :size="12" />
      </button>
    </div>

    <div
      v-if="withDataCount > 0 && withDataCount < groups.length"
      class="records-rail-filter"
      role="tablist"
      aria-label="Filter protocol datasets by records"
    >
      <button
        type="button"
        role="tab"
        class="records-rail-filter-btn"
        :class="{ active: filterMode === 'all' }"
        :aria-selected="filterMode === 'all'"
        data-testid="records-rail-filter-all"
        @click="filterMode = 'all'"
      >
        <span>All</span>
        <span class="tabular">{{ groups.length }}</span>
      </button>
      <button
        type="button"
        role="tab"
        class="records-rail-filter-btn"
        :class="{ active: filterMode === 'with_data' }"
        :aria-selected="filterMode === 'with_data'"
        data-testid="records-rail-filter-with-data"
        @click="filterMode = 'with_data'"
      >
        <span>With data</span>
        <span class="tabular">{{ withDataCount }}</span>
      </button>
    </div>

    <div class="records-rail-list" role="listbox" aria-label="Select protocol dataset">
      <div v-if="filteredGroups.length === 0" class="records-rail-empty">
        No matching protocols
      </div>
      <button
        v-for="g in filteredGroups"
        :key="g.protocol_id"
        type="button"
        role="option"
        class="records-rail-item"
        :class="{ active: g.protocol_id === activeProtocolId, 'has-data': g.recordCount > 0 }"
        :aria-selected="g.protocol_id === activeProtocolId"
        :title="`${g.title} (${g.recordCount} ${g.latest.reference_only ? 'records' : 'runs'})`"
        :data-testid="`records-rail-item-${g.protocol_id}`"
        :data-follow-ref="'protocol:' + g.protocol_id" :data-follow-label="g.title"
        @click="emit('select', g)"
      >
        <div class="records-rail-item-top">
          <span class="records-rail-item-title">{{ g.title }}</span>
          <span
            class="records-rail-item-badge tabular"
            :class="g.recordCount > 0 ? 'has-runs' : 'no-runs'"
          >
            {{ g.recordCount }}
          </span>
        </div>
        <div class="records-rail-item-meta tabular">{{ metaLine(g) }}</div>
      </button>
    </div>

    <PaneResizer
      edge="right"
      label="Resize protocols sidebar"
      :dragging="protoRailPane.dragging.value"
      :width="protoRailPane.width.value"
      :min-width="protoRailPane.minWidth"
      :max-width="protoRailPane.maxWidth.value"
      test-id="resizer-records-protocols"
      @pointerdown="protoRailPane.onPointerDown"
      @dblclick="protoRailPane.reset"
      @keydown="protoRailPane.onKeydown"
    />
  </aside>
</template>

<style scoped>
.records-proto-rail {
  width: var(--records-rail-w, 252px);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-right: 16px;
  border-right: 1px solid var(--border-subtle);
  align-self: flex-start;
  position: sticky;
  top: 64px;
  max-height: calc(100vh - 88px);
}

.records-rail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.records-rail-heading {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.records-rail-kicker {
  font-size: 11px;
  font-weight: 650;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
}

.records-rail-count {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  background: var(--paper-anodized);
  padding: 1px 6px;
  border-radius: 999px;
}

.records-rail-search {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 9px;
  border-radius: var(--radius-control);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
}

.records-rail-search:focus-within {
  border-color: var(--accent);
}

.records-rail-search-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.records-rail-search input {
  border: none;
  outline: none;
  background: transparent;
  width: 100%;
  min-width: 0;
  font-family: inherit;
  font-size: 12.5px;
  color: var(--text-primary);
}

.records-rail-clear {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--text-muted);
  padding: 2px;
  display: inline-flex;
  cursor: pointer;
}

.records-rail-clear:hover {
  color: var(--text-primary);
}

.records-rail-filter {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--radius-control);
  background: var(--paper-anodized);
  border: 1px solid var(--border-subtle);
}

.records-rail-filter-btn {
  appearance: none;
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 560;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.records-rail-filter-btn.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}

.records-rail-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  overflow-y: auto;
  padding-right: 2px;
  min-height: 0;
}

.records-rail-empty {
  padding: 18px 10px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}

.records-rail-item {
  flex: none;
  appearance: none;
  position: relative;
  text-align: left;
  width: 100%;
  border: 1px solid transparent;
  border-radius: var(--radius-control);
  background: transparent;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  cursor: pointer;
  font-family: inherit;
  transition: background-color 120ms ease, border-color 120ms ease;
}

.records-rail-item:hover {
  background: var(--paper-anodized);
}

.records-rail-item.active {
  background: var(--bg-surface);
  border-color: var(--border-default);
  box-shadow: var(--shadow-sm);
}

.records-rail-item.active::before {
  content: "";
  position: absolute;
  left: -1px;
  top: 7px;
  bottom: 7px;
  width: 3px;
  border-radius: 0 2px 2px 0;
  background: var(--accent);
}

.records-rail-item-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.records-rail-item-title {
  font-size: 12.5px;
  font-weight: 580;
  line-height: 1.35;
  color: var(--text-primary);
  overflow-wrap: anywhere;
  min-width: 0;
}

.records-rail-item-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  flex-shrink: 0;
  line-height: 1.35;
}

.records-rail-item-badge.has-runs {
  background: var(--paper-anodized);
  color: var(--text-primary);
}

.records-rail-item.active .records-rail-item-badge.has-runs {
  background: var(--accent);
  color: #ffffff;
}

.records-rail-item-badge.no-runs {
  color: var(--text-muted);
}

.records-rail-item-meta {
  font-size: 11px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
</style>
