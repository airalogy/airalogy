<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Blocks, ChevronRight, PanelsTopLeft, Puzzle, Search, ShieldCheck, X } from "@lucide/vue";
import type { FallbackSpec, WidgetRegistry } from "@airalogy/plugin-sdk-web";
import type { MenuSlotItem, PluginSummary } from "../api.js";
import PluginDetailPanel from "../components/PluginDetailPanel.vue";
import { humanizeTitle, showTechDetails } from "../utils/humanize.js";
import { componentTitle, hasPlatformTools } from "../utils/protocolComponents.js";

const props = defineProps<{
  plugins: PluginSummary[];
  menus?: MenuSlotItem[];
  registry?: WidgetRegistry;
  registryRevision?: number;
  typeFallbacks?: Record<string, FallbackSpec>;
  busy?: boolean;
  canManage: boolean;
  embedded?: boolean;
}>();

const emit = defineEmits<{
  (e: "toggle", pluginId: string, enable: boolean): void;
  (e: "openMenu", menuId: string): void;
}>();

const filters = [
  { id: "all", label: "All plugins" },
  { id: "platform", label: "Platform tools" },
  { id: "protocol", label: "Protocol components" },
  { id: "foundation", label: "Foundations (L1)" },
] as const;

const filter = ref<(typeof filters)[number]["id"]>("all");
const statusFilter = ref<"all" | "enabled" | "disabled">("all");
const searchQuery = ref("");
const selectedId = ref<string>("");
const highlightDisable = ref(false);

const enabledCount = computed(() => props.plugins.filter((p) => p.enabled).length);
const disabledCount = computed(() => props.plugins.length - enabledCount.value);

const visible = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return props.plugins.filter((p) => {
    if (filter.value === "foundation" && p.layer !== "foundation") return false;
    if (filter.value === "platform" && !hasPlatformTools(p)) return false;
    if (filter.value === "protocol" && !p.contributions?.components.length) return false;
    if (statusFilter.value === "enabled" && !p.enabled) return false;
    if (statusFilter.value === "disabled" && p.enabled) return false;
    if (!q) return true;
    const haystack = [
      p.name,
      p.id,
      p.description,
      ...(p.contributions?.pages ?? []),
      ...(p.contributions?.components.map((c) => `${componentTitle(c.uri, c.title)} ${c.uri}`) ?? []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
});

interface PluginCategoryGroup {
  key: string;
  label: string;
  items: PluginSummary[];
}

function categoryOf(p: PluginSummary): { key: string; label: string; order: number } {
  if (p.id === "airalogy.core" || p.layer === "core") return { key: "core", label: "L0 · Core Runtime", order: 0 };
  if (p.layer === "foundation") return { key: "foundation", label: "L1 · Reusable Foundations", order: 1 };
  if (p.layer === "domain") return { key: "domain", label: "L2 · Domain Extensions & Applications", order: 2 };
  if (p.layer === "pack") return { key: "pack", label: "L3 · Declarative Preset Packs", order: 3 };
  if (p.layer === "compat" || p.kind === "compat") return { key: "compat", label: "Migration & Compatibility", order: 4 };
  const hasTools = hasPlatformTools(p);
  const hasComps = Boolean(p.contributions?.components.length);
  if (hasTools && !hasComps) return { key: "apps", label: "Platform Applications", order: 2 };
  if (hasTools && hasComps) return { key: "hybrid", label: "Instruments & Hybrid Suites", order: 2 };
  if (hasComps) return { key: "fields", label: "Protocol Field Libraries", order: 3 };
  return { key: "other", label: "Extensions", order: 5 };
}

const groupedVisible = computed<PluginCategoryGroup[]>(() => {
  const buckets = new Map<string, { label: string; order: number; items: PluginSummary[] }>();
  for (const p of visible.value) {
    const cat = categoryOf(p);
    const existing = buckets.get(cat.key) ?? { label: cat.label, order: cat.order, items: [] };
    existing.items.push(p);
    buckets.set(cat.key, existing);
  }
  return Array.from(buckets.entries())
    .sort((a, b) => a[1].order - b[1].order)
    .map(([key, val]) => ({ key, label: val.label, items: val.items }));
});

watch(
  groupedVisible,
  (groups) => {
    const first = groups[0]?.items[0];
    if (!first) {
      selectedId.value = "";
      return;
    }
    if (!visible.value.some((p) => p.id === selectedId.value)) {
      selectedId.value = first.id;
    }
  },
  { immediate: true },
);

const selectedPlugin = computed(
  () => visible.value.find((p) => p.id === selectedId.value) ?? visible.value[0] ?? null,
);

function selectPlugin(id: string, focusDisable = false) {
  selectedId.value = id;
  highlightDisable.value = focusDisable;
  if (focusDisable) {
    setTimeout(() => {
      highlightDisable.value = false;
    }, 1600);
  }
}

function previewChips(p: PluginSummary): { shown: string[]; extra: number } {
  const chips: string[] = [];
  const extPtCount = p.extension_points?.length ?? 0;
  if (extPtCount > 0) chips.push(`${extPtCount} extension point${extPtCount === 1 ? "" : "s"}`);
  const nonCoreDeps = (p.dependencies ?? []).filter((d) => d.id !== "airalogy.core");
  if (nonCoreDeps.length > 0) {
    chips.push(`extends ${nonCoreDeps.map((d) => d.id.replace(/^airalogy\./, "")).join(", ")}`);
  }
  for (const pg of p.contributions?.pages ?? []) chips.push(pg);
  for (const c of p.contributions?.components ?? []) chips.push(componentTitle(c.uri, c.title));
  if (chips.length === 0 && (p.contributions?.operation_count || p.contributions?.job_count)) {
    const parts: string[] = [];
    if (p.contributions.operation_count) parts.push(`${p.contributions.operation_count} actions`);
    if (p.contributions.job_count) parts.push(`${p.contributions.job_count} jobs`);
    chips.push(parts.join(" · "));
  }
  return { shown: chips.slice(0, 3), extra: Math.max(0, chips.length - 3) };
}
</script>

<template>
  <section class="manager" data-testid="plugin-manager-workbench">
    <header v-if="!embedded" class="page-header">
      <div>
        <h1 class="editorial-title">Plugin manager</h1>
        <p>
          Manage plugins for this lab and its projects.
        </p>
      </div>
      <div class="pm-header-meta tabular">
        <span class="pm-meta-dot" />
        <span>{{ enabledCount }} active</span>
        <template v-if="disabledCount > 0">
          <span aria-hidden="true">·</span>
          <span>{{ disabledCount }} disabled</span>
        </template>
        <span aria-hidden="true">·</span>
        <span>{{ plugins.length }} total</span>
      </div>
    </header>

    <!-- Flush Command Bar (unified anodized segmented tracks) -->
    <div class="pm-toolbar">
      <div class="pm-search-box">
        <Search :size="14" class="muted" />
        <input
          v-model="searchQuery"
          type="text"
          autocomplete="off"
          class="pm-search-input"
          placeholder="Search plugins, protocol fields, pages, or capabilities…"
          aria-label="Search installed plugins"
          data-testid="plugin-search-input"
        />
        <button
          v-if="searchQuery"
          type="button"
          class="pm-clear-btn"
          aria-label="Clear search"
          @click="searchQuery = ''"
        >
          <X :size="12" />
        </button>
      </div>

      <div class="filters pm-status-seg" role="group" aria-label="Filter plugins by what they provide">
        <button
          v-for="item in filters"
          :key="item.id"
          type="button"
          class="pm-seg-btn"
          :aria-pressed="filter === item.id"
          :class="{ active: filter === item.id }"
          @click="filter = item.id"
        >
          <PanelsTopLeft v-if="item.id === 'platform'" :size="12" />
          <Blocks v-if="item.id === 'protocol'" :size="12" />
          <span>{{ item.label }}</span>
        </button>
      </div>

      <div class="pm-status-seg" role="group" aria-label="Filter by status">
        <button
          type="button"
          class="pm-seg-btn"
          :class="{ active: statusFilter === 'all' }"
          @click="statusFilter = 'all'"
        >
          All
        </button>
        <button
          type="button"
          class="pm-seg-btn"
          :class="{ active: statusFilter === 'enabled' }"
          @click="statusFilter = 'enabled'"
        >
          Enabled
        </button>
        <button
          type="button"
          class="pm-seg-btn"
          :class="{ active: statusFilter === 'disabled' }"
          @click="statusFilter = 'disabled'"
        >
          Disabled
        </button>
      </div>
    </div>

    <!-- Master-Detail Scalable Workbench -->
    <div class="pm-workbench">
      <div class="pm-catalog">
        <div v-if="!visible.length" class="card pm-empty">
          <p class="muted" style="margin: 0">No installed plugins match your search or filter.</p>
          <button
            v-if="searchQuery || filter !== 'all' || statusFilter !== 'all'"
            type="button"
            class="btn btn-secondary btn-sm"
            @click="
              searchQuery = '';
              filter = 'all';
              statusFilter = 'all';
            "
          >
            Reset filters
          </button>
        </div>

        <div v-for="grp in groupedVisible" :key="grp.key" class="pm-group">
          <div class="pm-group-head">
            <span>{{ grp.label }}</span>
            <span class="tabular">{{ grp.items.length }}</span>
          </div>

          <div class="pm-group-list">
            <article
              v-for="p in grp.items"
              :key="p.id"
              class="pm-row"
              :class="{ selected: selectedPlugin?.id === p.id, disabled: !p.enabled }"
              :data-plugin-id="p.id"
              @click="selectPlugin(p.id)"
            >
              <div class="pm-row-icon" :class="{ active: p.enabled, 'has-avatar': Boolean(p.icon) }">
                <img
                  v-if="p.icon"
                  :src="p.icon"
                  :alt="humanizeTitle(p.name)"
                  class="pm-row-avatar"
                  data-testid="plugin-row-avatar"
                />
                <ShieldCheck v-else-if="p.id === 'airalogy.core'" :size="15" />
                <PanelsTopLeft v-else-if="hasPlatformTools(p) && !p.contributions?.components.length" :size="15" />
                <Blocks v-else-if="p.contributions?.components.length" :size="15" />
                <Puzzle v-else :size="15" />
              </div>

              <div class="pm-row-main">
                <div class="pm-row-top">
                  <strong class="pm-row-title">{{ humanizeTitle(p.name) }}</strong>
                  <span class="pm-row-ver tabular">v{{ p.version }}</span>
                  <span v-if="showTechDetails" class="mono muted" style="font-size: 10.5px">{{ p.id }}</span>
                </div>
                <p class="pm-row-desc">
                  {{ p.description || "Extends workspace modules or protocol components." }}
                </p>
                <div v-if="previewChips(p).shown.length > 0" class="pm-row-chips">
                  <span v-for="chip in previewChips(p).shown" :key="chip" class="pm-chip">{{ chip }}</span>
                  <span v-if="previewChips(p).extra > 0" class="pm-chip is-more">
                    +{{ previewChips(p).extra }} more
                  </span>
                </div>
              </div>

              <div class="pm-row-right" @click.stop>
                <span v-if="p.id === 'airalogy.core'" class="badge badge-neutral">Core</span>
                <template v-else-if="canManage">
                  <button
                    v-if="!p.enabled"
                    type="button"
                    class="btn btn-primary btn-sm"
                    :disabled="busy"
                    :data-testid="`toggle-plugin-${p.id}`"
                    @click="emit('toggle', p.id, true)"
                  >
                    Enable
                  </button>
                  <button
                    v-else
                    type="button"
                    class="pm-switch is-on"
                    role="switch"
                    aria-checked="true"
                    :title="`Inspect or disable ${p.name}`"
                    :aria-label="`Inspect or disable ${p.name}`"
                    :disabled="busy"
                    :data-testid="`toggle-plugin-${p.id}`"
                    @click="selectPlugin(p.id, true)"
                  >
                    <span class="pm-switch-knob" />
                  </button>
                </template>
                <span v-else class="pm-status-dot" :class="{ on: p.enabled }" :title="p.enabled ? 'Enabled' : 'Disabled'" />
                <ChevronRight :size="14" class="pm-chevron" />
              </div>
            </article>
          </div>
        </div>
      </div>

      <PluginDetailPanel
        :plugin="selectedPlugin"
        :all-plugins="plugins"
        :menus="menus"
        :registry="registry"
        :registry-revision="registryRevision"
        :type-fallbacks="typeFallbacks"
        :busy="busy"
        :can-manage="canManage"
        :highlight-disable="highlightDisable"
        @toggle="(id, en) => emit('toggle', id, en)"
        @open-menu="(mid) => emit('openMenu', mid)"
        @select-plugin="(id) => selectPlugin(id)"
        @close="selectedId = ''"
      />
    </div>
  </section>
</template>

<style scoped>
.manager {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.pm-header-meta {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  font-weight: 540;
  color: var(--text-muted);
}
.pm-meta-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--success);
}
.pm-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 0 0 12px;
  border-bottom: 1px solid var(--border-subtle);
}
.pm-search-box {
  flex: 1 1 240px;
  min-width: 180px;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 11px;
  border-radius: var(--radius-control);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.pm-search-box:focus-within {
  background: var(--bg-surface);
  border-color: var(--text-primary);
  box-shadow: 0 0 0 3px rgba(24, 24, 27, 0.08);
}
.pm-search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  outline: none;
  font: inherit;
  font-size: 13px;
  color: var(--text-primary);
}
.pm-clear-btn {
  border: 0;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px;
  border-radius: 999px;
}
.pm-clear-btn:hover {
  background: rgba(24, 24, 27, 0.08);
  color: var(--text-primary);
}
.pm-status-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  background: var(--paper-anodized);
  border: 1px solid var(--border-subtle);
  flex-wrap: wrap;
}
.pm-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 12.5px;
  font-weight: 540;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color 130ms ease, color 130ms ease, box-shadow 130ms ease;
}
.pm-seg-btn:hover:not(.active) {
  color: var(--text-primary);
  background: rgba(24, 24, 27, 0.045);
}
.pm-seg-btn.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  font-weight: 600;
  border-color: rgba(24, 24, 27, 0.11);
  box-shadow: 0 1px 2px rgba(24, 24, 27, 0.08);
}

.pm-workbench {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 360px;
  gap: 16px;
  align-items: start;
}
.pm-catalog {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.pm-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pm-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 4px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
}
.pm-group-list {
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  overflow: hidden;
  box-shadow: var(--shadow-sm);
}
.pm-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 14px;
  border-top: 1px solid var(--border-subtle);
  cursor: pointer;
  transition: background-color 120ms ease;
}
.pm-row:first-child {
  border-top: 0;
}
.pm-row:hover {
  background: #fcfbf9;
}
.pm-row.selected {
  background: #f5f4f0;
  box-shadow: inset 3px 0 0 #18181b;
}
.pm-row.disabled {
  opacity: 0.78;
}
.pm-row-icon {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.pm-row-icon.active {
  background: #ffffff;
  color: var(--text-primary);
}
.pm-row-icon.has-avatar {
  padding: 5px;
  background: #ffffff;
  overflow: hidden;
}
.pm-row-avatar {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.pm-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.pm-row-top {
  display: flex;
  align-items: baseline;
  gap: 7px;
  min-width: 0;
}
.pm-row-title {
  font-size: 13.5px;
  font-weight: 630;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pm-row-ver {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}
.pm-row-desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pm-row-chips {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: nowrap;
  overflow: hidden;
  margin-top: 2px;
}
.pm-chip {
  font-size: 11px;
  font-weight: 520;
  color: var(--text-secondary);
  background: var(--bg-subtle);
  border: 1px solid rgba(24, 24, 27, 0.07);
  padding: 1px 7px;
  border-radius: 999px;
  white-space: nowrap;
}
.pm-chip.is-more {
  background: transparent;
  border-style: dashed;
  color: var(--text-muted);
}
.pm-row-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.pm-switch {
  width: 34px;
  height: 20px;
  border-radius: 999px;
  border: 0;
  padding: 2px;
  background: #d4d4d8;
  display: inline-flex;
  align-items: center;
  cursor: pointer;
  transition: background-color 160ms ease;
}
.pm-switch.is-on {
  background: #047857;
  justify-content: flex-end;
}
.pm-switch-knob {
  width: 16px;
  height: 16px;
  border-radius: 999px;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.22);
}
.pm-status-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: #a1a1aa;
}
.pm-status-dot.on {
  background: #047857;
}
.pm-chevron {
  color: var(--text-muted);
}
.pm-empty {
  padding: 28px 18px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
@media (max-width: 980px) {
  .pm-workbench {
    grid-template-columns: 1fr;
  }
}
</style>
