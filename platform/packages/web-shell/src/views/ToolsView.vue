<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  BookmarkPlus,
  Check,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  FlaskConical,
  Hash,
  HelpCircle,
  History,
  Pin,
  Play,
  Plus,
  RotateCcw,
  Scale,
  Search,
  Timer,
  Trash2,
  Wrench,
  X,
} from "@lucide/vue";
import type {
  BenchInstrumentInstance,
  BenchUsageAction,
  BenchUsageEntry,
  BenchtopUtilitiesController,
} from "../composables/useBenchtopUtilities.js";
import type { UtilityManifestDescriptor } from "../api.js";
import UiSelect from "../components/UiSelect.vue";
import SegmentedTabs from "../components/motion/SegmentedTabs.vue";
import { humanizeDateTime, showTechDetails } from "../utils/humanize.js";

const props = withDefaults(
  defineProps<{
    projectId: string;
    projectName?: string;
    controller: BenchtopUtilitiesController;
    initialTab?: string;
  }>(),
  { projectName: "", initialTab: undefined },
);

const emit = defineEmits<{
  (e: "changeTab", tab: "bench" | "history"): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const activeTab = ref<"bench" | "history">(props.initialTab === "history" ? "history" : "bench");
const catalogSearch = ref("");
const categoryFilter = ref<string>("all");
const historySearch = ref("");
const historyToolFilter = ref<string>("all");
const confirmClearHistory = ref(false);
const recentlyStampedId = ref<string | null>(null);
const recentlyCopiedId = ref<string | null>(null);

watch(() => props.initialTab, (next) => {
  activeTab.value = next === "history" ? "history" : "bench";
});

function changeTab(value: string) {
  const tab = value === "history" ? "history" : "bench";
  if (tab === activeTab.value) return;
  activeTab.value = tab;
  emit("changeTab", tab);
}

const locations = [
  { value: "topbar", label: "Top bar" },
  { value: "sidebar", label: "Sidebar" },
];
const pinnedLocations = [...locations, { value: "unpin", label: "Unpin" }];

function changePin(uri: string, value: string | number) {
  if (value === "unpin") props.controller.setShortcutLocation(uri, null);
  if (value === "sidebar" || value === "topbar") props.controller.setShortcutLocation(uri, value);
}

const CATEGORY_LABELS: Record<string, string> = {
  all: "All",
  timing: "Timing & Alarms",
  calculation: "Calculators",
  conversion: "Conversion",
  training: "Self-Checks",
  reference: "Reference",
};

const catalogByUri = computed(() => {
  const m = new Map<string, UtilityManifestDescriptor>();
  for (const u of props.controller.catalog.value) m.set(u.utility_uri, u);
  return m;
});

const runningCount = computed(() =>
  props.controller.instances.value.filter(
    (inst) => props.controller.pills[inst.instanceId]?.tone === "running",
  ).length,
);

const visibleOnBenchCount = computed(() =>
  props.controller.instances.value.filter((inst) => !inst.minimized).length,
);

const availableCategories = computed(() => {
  const set = new Set<string>();
  for (const u of props.controller.catalog.value) set.add(u.category);
  return ["all", ...Array.from(set)];
});

const filteredCatalog = computed(() => {
  const q = catalogSearch.value.trim().toLowerCase();
  return props.controller.catalog.value.filter((u) => {
    if (categoryFilter.value !== "all" && u.category !== categoryFilter.value) return false;
    if (!q) return true;
    return (
      u.title.toLowerCase().includes(q) ||
      (u.description ?? "").toLowerCase().includes(q) ||
      u.utility_uri.toLowerCase().includes(q)
    );
  });
});

const historyToolOptions = computed(() => {
  const seen = new Map<string, string>();
  for (const h of props.controller.history.value) {
    if (!seen.has(h.utilityUri)) seen.set(h.utilityUri, h.title);
  }
  return Array.from(seen.entries()).map(([uri, title]) => ({ uri, title }));
});

const filteredHistory = computed(() => {
  const q = historySearch.value.trim().toLowerCase();
  return props.controller.history.value.filter((entry) => {
    if (historyToolFilter.value !== "all" && entry.utilityUri !== historyToolFilter.value) {
      return false;
    }
    if (!q) return true;
    return (
      entry.title.toLowerCase().includes(q) ||
      entry.summary.toLowerCase().includes(q) ||
      entry.action.toLowerCase().includes(q) ||
      entry.utilityUri.toLowerCase().includes(q)
    );
  });
});

const tabOptions = computed(() => [
  {
    id: "bench",
    label: "Catalog",
    badge: props.controller.instances.value.length || undefined,
    testId: "tools-tab-bench",
  },
  {
    id: "history",
    label: "Usage History",
    badge: props.controller.history.value.length || undefined,
    testId: "tools-tab-history",
  },
]);

function iconFor(name?: string, uri?: string) {
  if (name === "timer" || uri?.includes("countdown")) return Timer;
  if (name === "clock" || uri?.includes("stopwatch")) return Clock;
  if (name === "flask-conical" || uri?.includes("dilution")) return FlaskConical;
  if (name === "scale" || uri?.includes("molarity")) return Scale;
  if (name === "hash") return Hash;
  if (name === "help-circle" || uri?.includes("quiz")) return HelpCircle;
  return Wrench;
}

function instancesForUri(uri: string): BenchInstrumentInstance[] {
  return props.controller.instances.value.filter((i) => i.utilityUri === uri);
}

function statusMeta(inst: BenchInstrumentInstance): { label: string; tone: string } {
  const pill = props.controller.pills[inst.instanceId];
  if (pill?.tone === "running") return { label: "Running", tone: "running" };
  if (pill?.tone === "done") return { label: "Done", tone: "done" };
  if (inst.minimized) return { label: "Minimized", tone: "muted" };
  return { label: "On Bench", tone: "active" };
}

function actionLabel(action: BenchUsageAction): string {
  if (action === "opened") return "Opened";
  if (action === "stamped") return "Snapshot";
  if (action === "completed") return "Completed";
  return "Closed";
}

function formatClock(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return iso;
  }
}

function onStampInstance(inst: BenchInstrumentInstance) {
  const entry = props.controller.stampInstance(inst.instanceId);
  if (!entry) return;
  recentlyStampedId.value = inst.instanceId;
  setTimeout(() => {
    if (recentlyStampedId.value === inst.instanceId) recentlyStampedId.value = null;
  }, 1500);
  emit("notify", "success", `Logged ${inst.title} snapshot to Usage History.`);
}

function relaunchFromHistory(entry: BenchUsageEntry) {
  props.controller.openUtility(
    entry.utilityUri,
    entry.config,
    entry.title,
    entry.stageId ?? null,
  );
  emit("notify", "info", `Placed ${entry.title} on your bench.`);
}

async function copyHistoryEntry(entry: BenchUsageEntry) {
  const line = `[${entry.timestamp}] ${entry.title} (${actionLabel(entry.action)}): ${entry.summary}`;
  try {
    await navigator.clipboard?.writeText(line);
    recentlyCopiedId.value = entry.entryId;
    setTimeout(() => {
      if (recentlyCopiedId.value === entry.entryId) recentlyCopiedId.value = null;
    }, 1500);
    emit("notify", "success", "Copied tool log entry.");
  } catch {
    emit("notify", "info", line);
  }
}

function exportHistoryCsv() {
  const rows = filteredHistory.value;
  if (rows.length === 0) return;
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const header = ["timestamp", "tool", "utility_uri", "action", "summary", "config_json"].join(",");
  const lines = rows.map((r) =>
    [
      esc(r.timestamp),
      esc(r.title),
      esc(r.utilityUri),
      esc(r.action),
      esc(r.summary),
      esc(JSON.stringify(r.config ?? {})),
    ].join(","),
  );
  const blob = new Blob([[header, ...lines].join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `airalogy-tools-history-${props.projectId || "lab"}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  emit("notify", "success", `Exported ${rows.length} usage log entries to CSV.`);
}

function handleClearHistory() {
  if (!confirmClearHistory.value) {
    confirmClearHistory.value = true;
    setTimeout(() => {
      confirmClearHistory.value = false;
    }, 4000);
    return;
  }
  props.controller.clearHistory();
  confirmClearHistory.value = false;
  emit("notify", "info", "Cleared benchtop tool usage history.");
}
</script>

<template>
  <div class="tools-page" data-testid="tools-page">
    <!-- Editorial Header (design.md Archetype 2: Ledger / Directory) -->
    <header class="tools-header">
      <h1 class="editorial-title">Benchtop Tools</h1>
      <div v-if="controller.catalog.value.length" class="tools-header-actions">
        <span>Tools menu</span>
        <UiSelect
          size="sm"
          :model-value="controller.toolsLocation.value"
          :options="locations"
          :min-menu-width="144"
          align="right"
          aria-label="Tools menu location"
          test-id="tools-menu-location"
          @change="(v) => controller.setToolsLocation(v === 'sidebar' ? 'sidebar' : 'topbar')"
        />
      </div>
    </header>

    <!-- Primary Segmented View Switch -->
    <div class="tools-tabs-row">
      <SegmentedTabs
        :model-value="activeTab"
        :tabs="tabOptions"
        layout-id="tools-page-tabs"
        @update:model-value="changeTab"
      />
      <span class="tools-shortcut-hint muted">
        Quick launch <kbd>⌘.</kbd>
      </span>
    </div>

    <!-- ================================================================
         TAB 1: Active Instruments + Tool Catalog + Recent Activity
         ================================================================ -->
    <div v-if="activeTab === 'bench'" class="tools-stack">
      <!-- Section A: Active Benchtop Instruments -->
      <section v-if="controller.instances.value.length" class="tools-sheet" data-testid="tools-active-section">
        <div class="tools-sheet-head">
          <div class="tools-sheet-title-wrap">
            <h2 class="tools-section-title">Active Instruments</h2>
            <span class="tools-section-meta tabular">
              {{ visibleOnBenchCount }} visible
              <template v-if="runningCount"> · {{ runningCount }} running</template>
            </span>
          </div>
          <div class="tools-row-actions">
            <button v-if="visibleOnBenchCount" type="button" class="btn btn-secondary btn-sm"
              data-testid="tools-minimize-all-btn" @click="controller.minimizeAllInstances()">
              <EyeOff :size="13" /> Minimize all
            </button>
            <button type="button" class="btn btn-secondary btn-sm"
              data-testid="tools-close-all-btn" @click="controller.closeAllInstances()">
              <X :size="13" /> Close all
            </button>
          </div>
        </div>

        <div class="tools-ledger">
          <div
            v-for="inst in controller.instances.value"
            :key="inst.instanceId"
            class="tools-ledger-row"
            :data-testid="`tools-active-row-${inst.utilityUri}`"
          >
            <div class="tools-row-main">
              <span
                class="tools-status-dot"
                :class="`tone-${statusMeta(inst).tone}`"
                :title="statusMeta(inst).label"
              />
              <component
                :is="iconFor(catalogByUri.get(inst.utilityUri)?.icon, inst.utilityUri)"
                :size="15"
                class="tools-row-ico"
              />
              <div class="tools-row-copy">
                <div class="tools-row-title-line">
                  <strong class="tools-row-title">{{ inst.title }}</strong>
                  <span class="tools-state-pill" :class="`tone-${statusMeta(inst).tone}`">
                    {{ statusMeta(inst).label }}
                  </span>
                  <span
                    v-if="controller.pills[inst.instanceId]?.label"
                    class="tools-readout-chip tabular"
                  >
                    {{ controller.pills[inst.instanceId]?.label }}
                  </span>
                </div>
                <div class="tools-row-sub tabular">
                  Opened {{ humanizeDateTime(inst.openedAt) || formatClock(inst.openedAt) }}
                  <span v-if="inst.x !== null && inst.y !== null">
                    · Custom position ({{ inst.x }}, {{ inst.y }})
                  </span>
                  <span v-if="inst.stageId"> · Stage {{ inst.stageId }}</span>
                </div>
              </div>
            </div>

            <div class="tools-row-actions">
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                :data-testid="`tools-active-toggle-${inst.utilityUri}`"
                @click="controller.toggleMinimize(inst.instanceId)"
              >
                <Eye v-if="inst.minimized" :size="12" />
                <EyeOff v-else :size="12" />
                <span>{{ inst.minimized ? "Show" : "Minimize" }}</span>
              </button>

              <button
                type="button"
                class="btn btn-secondary btn-sm"
                :title="`Save current ${inst.title} readout & settings to Usage History`"
                :data-testid="`tools-active-stamp-${inst.utilityUri}`"
                @click="onStampInstance(inst)"
              >
                <Check v-if="recentlyStampedId === inst.instanceId" :size="12" />
                <BookmarkPlus v-else :size="12" />
                <span>{{ recentlyStampedId === inst.instanceId ? "Logged" : "Log Snapshot" }}</span>
              </button>

              <button
                v-if="inst.x !== null && inst.y !== null"
                type="button"
                class="icon-btn"
                title="Reset floating position to default corner"
                @click="controller.resetPosition(inst.instanceId)"
              >
                <RotateCcw :size="13" />
              </button>

              <button
                v-if="catalogByUri.get(inst.utilityUri)?.pinnable"
                type="button"
                class="icon-btn"
                :class="{ 'is-pinned-accent': controller.isShortcutPinned(inst.utilityUri) }"
                :title="controller.pinActionLabel(inst.utilityUri)"
                @click="controller.togglePinShortcut(inst.utilityUri)"
              >
                <Pin :size="13" />
              </button>

              <button
                type="button"
                class="icon-btn is-danger-hover"
                title="Close and put away"
                :data-testid="`tools-active-close-${inst.utilityUri}`"
                @click="controller.closeInstance(inst.instanceId)"
              >
                <X :size="13" />
              </button>
            </div>
          </div>
        </div>
      </section>

      <!-- Section B: Benchtop Tool Catalog -->
      <section class="tools-sheet" data-testid="tools-catalog-section">
        <div class="tools-sheet-head">
          <div class="tools-sheet-title-wrap">
            <h2 class="tools-section-title">Tool Catalog</h2>
            <span class="tools-section-meta tabular">
              {{ filteredCatalog.length }} tools
              <template v-if="controller.pinnedUris.value.length"> · {{ controller.pinnedUris.value.length }} pinned</template>
            </span>
          </div>

          <div class="tools-filter-controls">
            <div class="tools-pill-filters" role="tablist" aria-label="Filter tools by category">
              <button
                v-for="cat in availableCategories"
                :key="cat"
                type="button"
                class="tools-cat-pill"
                :class="{ active: categoryFilter === cat }"
                @click="categoryFilter = cat"
              >
                {{ CATEGORY_LABELS[cat] ?? cat }}
              </button>
            </div>
            <div class="tools-search-box">
              <Search :size="13" class="tools-search-ico" />
              <input
                v-model="catalogSearch"
                type="text"
                class="tools-search-in"
                placeholder="Search tools…"
                aria-label="Search benchtop tools"
              />
            </div>
          </div>
        </div>

        <div v-if="filteredCatalog.length === 0" class="tools-empty-inline">
          No benchtop tools match your filter.
        </div>

        <div v-else class="tools-ledger">
          <div
            v-for="u in filteredCatalog"
            :key="u.utility_uri"
            class="tools-ledger-row"
            :data-testid="`tools-catalog-row-${u.utility_uri}`"
          >
            <div class="tools-row-main">
              <component :is="iconFor(u.icon, u.utility_uri)" :size="16" class="tools-row-ico" />
              <div class="tools-row-copy">
                <div class="tools-row-title-line">
                  <strong class="tools-row-title">{{ u.title }}</strong>
                  <span class="tools-cat-tag">{{ CATEGORY_LABELS[u.category] ?? u.category }}</span>
                  <span
                    v-if="instancesForUri(u.utility_uri).length > 0"
                    class="tools-state-pill tone-active tabular"
                  >
                    {{ instancesForUri(u.utility_uri).length }} active
                  </span>
                  <span v-if="showTechDetails" class="mono muted" style="font-size: 11px">
                    {{ u.utility_uri }}
                  </span>
                </div>
                <div v-if="u.description" class="tools-row-sub">{{ u.description }}</div>
              </div>
            </div>

            <div class="tools-row-actions">
              <button
                type="button"
                class="btn btn-primary btn-sm"
                :data-testid="`tools-catalog-open-${u.utility_uri}`"
                @click="controller.openUtility(u.utility_uri)"
              >
                <Play :size="11" />
                <span>
                  {{
                    instancesForUri(u.utility_uri).length > 0
                      ? instancesForUri(u.utility_uri).every((i) => i.minimized)
                        ? "Show on Bench"
                        : "Focus"
                      : "Open on Bench"
                  }}
                </span>
              </button>

              <button
                v-if="u.multi_instance && instancesForUri(u.utility_uri).length > 0"
                type="button"
                class="btn btn-secondary btn-sm"
                title="Open another independent instance on bench"
                @click="controller.openUtility(u.utility_uri, undefined, undefined, null, { forceNew: true })"
              >
                <Plus :size="12" />
                <span>New</span>
              </button>

              <UiSelect
                v-if="u.pinnable"
                size="sm"
                class="tools-pin"
                :class="{ 'is-pinned': controller.isShortcutPinned(u.utility_uri) }"
                placeholder="Pin to…"
                :model-value="controller.shortcutLocation(u.utility_uri)"
                :options="controller.isShortcutPinned(u.utility_uri) ? pinnedLocations : locations"
                :min-menu-width="144"
                align="right"
                :aria-label="`Pin ${u.title}`"
                :test-id="`tools-catalog-pin-${u.utility_uri}`"
                @change="(v) => changePin(u.utility_uri, v)"
              >
                <template #leading><Pin :size="12" /></template>
              </UiSelect>
            </div>
          </div>
        </div>
      </section>

      <!-- Section C: Recent Usage Log Preview -->
      <section v-if="controller.history.value.length > 0" class="tools-sheet" data-testid="tools-recent-section">
        <div class="tools-sheet-head">
          <div class="tools-sheet-title-wrap">
            <h2 class="tools-section-title">Recent Usage Activity</h2>
            <span class="tools-section-meta tabular">
              Latest {{ Math.min(5, controller.history.value.length) }} of {{ controller.history.value.length }}
            </span>
          </div>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            data-testid="tools-view-full-history-btn"
            @click="changeTab('history')"
          >
            <History :size="12" />
            <span>View Full History</span>
          </button>
        </div>

        <div class="tools-ledger">
          <div
            v-for="entry in controller.history.value.slice(0, 5)"
            :key="entry.entryId"
            class="tools-ledger-row is-compact"
          >
            <div class="tools-row-main">
              <component :is="iconFor(undefined, entry.utilityUri)" :size="14" class="tools-row-ico" />
              <div class="tools-row-copy">
                <div class="tools-row-title-line">
                  <strong class="tools-row-title">{{ entry.title }}</strong>
                  <span class="tools-action-tag" :class="`act-${entry.action}`">
                    {{ actionLabel(entry.action) }}
                  </span>
                  <span class="tools-summary-text">{{ entry.summary }}</span>
                </div>
              </div>
            </div>
            <div class="tools-row-actions">
              <span class="tools-time-col tabular" :title="entry.timestamp">
                {{ formatClock(entry.timestamp) }}
              </span>
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                title="Reopen tool with these saved parameters"
                @click="relaunchFromHistory(entry)"
              >
                <Play :size="11" />
                <span>Relaunch</span>
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>

    <!-- ================================================================
         TAB 2: Full Tool Usage History Ledger
         ================================================================ -->
    <section v-else class="tools-sheet" data-testid="tools-history-section">
      <div class="tools-sheet-head">
        <div class="tools-sheet-title-wrap">
          <h2 class="tools-section-title">Tool Usage History</h2>
          <span class="tools-section-meta tabular">{{ filteredHistory.length }} entries</span>
        </div>

        <div class="tools-filter-controls">
          <div class="tools-search-box">
            <Search :size="13" class="tools-search-ico" />
            <input
              v-model="historySearch"
              type="text"
              class="tools-search-in"
              placeholder="Filter logs or readouts…"
              aria-label="Filter tool usage history"
            />
          </div>
          <button
            v-if="filteredHistory.length > 0"
            type="button"
            class="btn btn-secondary btn-sm"
            data-testid="tools-export-csv-btn"
            @click="exportHistoryCsv"
          >
            <Download :size="12" />
            <span>Export CSV</span>
          </button>
          <button
            v-if="controller.history.value.length > 0"
            type="button"
            class="btn btn-secondary btn-sm"
            :class="{ 'is-confirm-danger': confirmClearHistory }"
            data-testid="tools-clear-history-btn"
            @click="handleClearHistory"
          >
            <Trash2 :size="12" />
            <span>{{ confirmClearHistory ? "Confirm Clear" : "Clear Log" }}</span>
          </button>
        </div>
      </div>

      <div v-if="historyToolOptions.length > 1" class="tools-history-subbar">
        <button
          type="button"
          class="tools-cat-pill"
          :class="{ active: historyToolFilter === 'all' }"
          @click="historyToolFilter = 'all'"
        >
          All Tools
        </button>
        <button
          v-for="opt in historyToolOptions"
          :key="opt.uri"
          type="button"
          class="tools-cat-pill"
          :class="{ active: historyToolFilter === opt.uri }"
          @click="historyToolFilter = opt.uri"
        >
          {{ opt.title }}
        </button>
      </div>

      <div v-if="filteredHistory.length === 0" class="tools-empty-inline">
        No tool activity logged yet. Open any benchtop instrument, run a timer, or click
        <strong>Log Snapshot</strong> to record calculations and timing runs here.
      </div>

      <div v-else class="tools-ledger">
        <div
          v-for="entry in filteredHistory"
          :key="entry.entryId"
          class="tools-ledger-row"
          :data-testid="`tools-history-row-${entry.action}`"
        >
          <div class="tools-row-main">
            <component :is="iconFor(undefined, entry.utilityUri)" :size="15" class="tools-row-ico" />
            <div class="tools-row-copy">
              <div class="tools-row-title-line">
                <strong class="tools-row-title">{{ entry.title }}</strong>
                <span class="tools-action-tag" :class="`act-${entry.action}`">
                  {{ actionLabel(entry.action) }}
                </span>
                <span class="tools-summary-text">{{ entry.summary }}</span>
              </div>
              <div class="tools-row-sub tabular">
                {{ humanizeDateTime(entry.timestamp) || entry.timestamp }} · {{ formatClock(entry.timestamp) }}
                <span v-if="entry.stageId"> · Stage {{ entry.stageId }}</span>
              </div>
            </div>
          </div>

          <div class="tools-row-actions">
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              title="Reopen tool with these saved settings"
              @click="relaunchFromHistory(entry)"
            >
              <Play :size="11" />
              <span>Relaunch</span>
            </button>
            <button
              type="button"
              class="icon-btn"
              title="Copy log line"
              @click="copyHistoryEntry(entry)"
            >
              <Check v-if="recentlyCopiedId === entry.entryId" :size="13" />
              <Copy v-else :size="13" />
            </button>
            <button
              type="button"
              class="icon-btn is-danger-hover"
              title="Remove log entry"
              @click="controller.deleteHistoryEntry(entry.entryId)"
            >
              <Trash2 :size="13" />
            </button>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.tools-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.tools-header, .tools-header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.tools-header {
  justify-content: space-between;
  flex-wrap: wrap;
}
.tools-header .editorial-title {
  margin: 0;
}
.tools-header-actions {
  white-space: nowrap;
  color: var(--text-secondary);
  font-size: 13px;
}
.tools-header-actions .ui-select-root, .tools-pin {
  width: 110px;
}
.tools-pin.is-pinned :deep(.ui-select-trigger) {
  color: var(--accent-teal);
  background: var(--success-soft);
}
.tools-tabs-row :deep(.segmented-tabs) {
  margin-bottom: 0;
}
.tools-tabs-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.tools-shortcut-hint {
  font-size: 12px;
}
.tools-shortcut-hint kbd {
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--paper-anodized);
  border: 1px solid var(--border-default);
  color: var(--text-primary);
}

.tools-stack {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.tools-sheet {
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  overflow: hidden;
}
.tools-sheet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 16px;
  background: var(--paper-warm);
  border-bottom: 1px solid var(--border-subtle);
}
.tools-sheet-title-wrap {
  display: inline-flex;
  align-items: baseline;
  gap: 10px;
}
.tools-section-title {
  margin: 0;
  font-size: 14px;
  font-weight: 640;
  color: var(--text-primary);
}
.tools-section-meta {
  font-size: 12px;
  color: var(--text-muted);
}

.tools-filter-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.tools-pill-filters {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--radius-control);
  background: var(--paper-anodized);
}
.tools-cat-pill {
  border: 0;
  background: transparent;
  padding: 4px 9px;
  border-radius: 6px;
  font: 560 11.5px/1 var(--font-sans);
  color: var(--text-secondary);
  cursor: pointer;
}
.tools-cat-pill.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}

.tools-search-box {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.tools-search-ico {
  position: absolute;
  left: 9px;
  color: var(--text-muted);
  pointer-events: none;
}
.tools-search-in {
  height: 30px;
  width: 196px;
  padding: 0 10px 0 28px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-primary);
  font: 12.5px/1 var(--font-sans);
}
.tools-search-in:focus {
  outline: none;
  border-color: var(--accent);
}

.tools-history-subbar {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  padding: 8px 16px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
}

.tools-empty-inline {
  padding: 22px 16px;
  font-size: 13px;
  color: var(--text-muted);
  text-align: center;
}

.tools-ledger {
  display: flex;
  flex-direction: column;
}
.tools-ledger-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-subtle);
  transition: background-color 120ms ease;
}
.tools-ledger-row.is-compact {
  padding: 9px 16px;
}
.tools-ledger-row:last-child {
  border-bottom: 0;
}
.tools-ledger-row:hover {
  background: rgba(244, 243, 239, 0.55);
}

.tools-row-main {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
  flex: 1;
}
.tools-row-ico {
  color: var(--text-secondary);
  margin-top: 2px;
  flex-shrink: 0;
}
.tools-row-copy {
  min-width: 0;
  flex: 1;
}
.tools-row-title-line {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.tools-row-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}
.tools-row-sub {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 2px;
  line-height: 1.4;
}
.tools-summary-text {
  font-size: 12.5px;
  color: var(--text-secondary);
}

.tools-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  margin-top: 6px;
  flex-shrink: 0;
  background: var(--text-muted);
}
.tools-status-dot.tone-active {
  background: var(--accent-teal);
}
.tools-status-dot.tone-running {
  background: var(--warn);
}
.tools-status-dot.tone-done {
  background: var(--success);
}

.tools-state-pill {
  font-size: 10.5px;
  font-weight: 620;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--paper-anodized);
  color: var(--text-secondary);
}
.tools-state-pill.tone-active {
  background: rgba(15, 118, 110, 0.1);
  color: var(--accent-teal);
}
.tools-state-pill.tone-running {
  background: var(--warn-soft);
  color: var(--warn);
}
.tools-state-pill.tone-done {
  background: var(--success-soft);
  color: var(--success);
}

.tools-readout-chip {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--paper-warm);
  border: 1px solid var(--border-default);
  color: var(--text-primary);
}

.tools-cat-tag {
  font-size: 10.5px;
  font-weight: 560;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--paper-anodized);
  color: var(--text-muted);
}

.tools-action-tag {
  font-size: 10.5px;
  font-weight: 620;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--paper-anodized);
  color: var(--text-secondary);
}
.tools-action-tag.act-stamped {
  background: rgba(15, 118, 110, 0.1);
  color: var(--accent-teal);
}
.tools-action-tag.act-completed {
  background: var(--success-soft);
  color: var(--success);
}

.tools-row-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  flex-wrap: wrap;
}
.tools-time-col {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-muted);
}

.is-pinned-accent {
  background: rgba(15, 118, 110, 0.1) !important;
  color: var(--accent-teal) !important;
}
@container page (max-width: 660px) {
  .tools-ledger-row {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }
  .tools-row-actions, .tools-pill-filters, .tools-sheet-title-wrap {
    flex-wrap: wrap;
  }
  .tools-row-actions {
    max-width: 100%;
  }
}
.is-danger-hover:hover {
  background: var(--danger-soft) !important;
  color: var(--danger) !important;
}
.is-confirm-danger {
  border-color: rgba(185, 28, 28, 0.35) !important;
  background: var(--danger-soft) !important;
  color: var(--danger) !important;
}
</style>
