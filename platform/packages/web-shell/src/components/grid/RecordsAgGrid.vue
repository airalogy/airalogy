<script setup lang="ts">
import {worldTime} from "../../world.js";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { AgGridVue } from "ag-grid-vue3";
import type { ColDef, GridApi, GridReadyEvent, ICellRendererParams, RowClickedEvent } from "ag-grid-community";
import { Download, GitCompare, LayoutGrid, PencilLine, Search, SlidersHorizontal, Table2 } from "@lucide/vue";
import type { ResolvedRefSummary } from "@airalogy/spec";
import type { FallbackSpec } from "@airalogy/plugin-sdk-web";
import { registerFollowGrid } from "../../utils/followTargets.js";
import { isVerdictField } from "../../composables/useRecordEvaluation.js";
import { humanizeFieldLabel, humanizeFieldValue, lineageLabels, showTechDetails } from "../../utils/humanize.js";
import { airalogyGridTheme, ensureAgGridRegistered } from "./agGridSetup.js";

ensureAgGridRegistered();

const props = defineProps<{
  records: Array<Record<string, any>>;
  irVars: Array<Record<string, any>>;
  autoReadonlyTopIds: Set<string>;
  typeFallbacks: Record<string, FallbackSpec>;
  resolvedRefs?: Record<string, ResolvedRefSummary>;
}>();

const emit = defineEmits<{
  (e: "open", rec: Record<string, any>): void;
  (e: "revise", rec: Record<string, any>): void;
  (e: "diff", rec: Record<string, any>): void;
}>();

const containerEl = ref<HTMLElement | null>(null);
const containerWidth = ref(960);
const userViewOverride = ref<"cards" | "grid" | null>(null);
const quickFilter = ref("");
const showColumnPicker = ref(false);
const hiddenColIds = ref<Set<string>>(new Set());
const gridApi = shallowRef<GridApi | null>(null);
const pointedMetric = ref<{record: string; field: string}>();

let ro: ResizeObserver | null = null;
let roRaf: number | null = null;
onMounted(() => {
  if (containerEl.value) {
    containerWidth.value = containerEl.value.clientWidth || 960;
    connectFollowGrid(containerEl.value);
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect.width;
        if (!w || w <= 0 || w === containerWidth.value) return;
        if (roRaf !== null) cancelAnimationFrame(roRaf);
        roRaf = requestAnimationFrame(() => {
          roRaf = null;
          containerWidth.value = w;
        });
      });
      ro.observe(containerEl.value);
    }
  }
});
let releaseGrid: (() => void) | undefined;
onBeforeUnmount(() => {
  releaseGrid?.();
  if (roRaf !== null) cancelAnimationFrame(roRaf);
  ro?.disconnect();
});

const isNarrow = computed(() => containerWidth.value > 0 && containerWidth.value < 740);
const activeDisplay = computed<"cards" | "grid">(() => userViewOverride.value ?? (isNarrow.value ? "cards" : "grid"));

function summarizeVal(val: any): string {
  return humanizeFieldValue(val, props.typeFallbacks, showTechDetails.value, props.resolvedRefs);
}

const runLabels = computed(() => lineageLabels(props.irVars, props.records));
const primaryIdentityFieldId = computed<string | null>(() => {
  if (runLabels.value.fieldId) return runLabels.value.fieldId;
  for (const v of props.irVars) {
    if (v.security?.redact_external || v.security?.classification === "restricted") continue;
    if (v.kind === "scalar" && v.type_uri === "airalogy.core/string" && !props.autoReadonlyTopIds.has(v.id)) {
      return String(v.id);
    }
  }
  return null;
});

function formatLifecycleLabel(rec: Record<string, any>): string {
  if (rec.lifecycle_state === "committed") return "Committed";
  if (rec.lifecycle_state === "voided") return "Voided";
  if (rec.lifecycle_state === "in_progress") {
    const states = rec.stage_states && typeof rec.stage_states === "object" ? Object.values(rec.stage_states) : [];
    if (states.length > 0) {
      const sealed = states.filter((s: any) => s?.status === "sealed").length;
      return `In Progress · ${sealed}/${states.length}`;
    }
    return "In Progress";
  }
  return "Draft";
}

function lifecycleActionLabel(rec: Record<string, any>): string {
  if (rec.lifecycle_state === "draft") return "Resume";
  if (rec.lifecycle_state === "in_progress") return "Continue";
  return "Revise";
}

function primaryRecordTitle(rec: Record<string, any>): string {
  const data = (rec.data ?? {}) as Record<string, any>;
  const identity = runLabels.value.title(data);
  if (identity) return identity;
  if (primaryIdentityFieldId.value) {
    const val = data[primaryIdentityFieldId.value];
    if (typeof val === "string" && val.trim() && val.length <= 36) return val.trim();
  }
  for (const v of props.irVars) {
    if (v.security?.redact_external || v.security?.classification === "restricted") continue;
    const val = data[v.id];
    if (typeof val === "string" && val.trim() && val.length <= 36) return val.trim();
  }
  return `Run #${String(rec.record_id ?? "").slice(-6)}`;
}

function primaryVerdict(rec: Record<string, any>): { label: string; pass: boolean } | null {
  for (const id of props.autoReadonlyTopIds) {
    const val = rec.derived?.[id];
    if (typeof val === "boolean") {
      const v = props.irVars.find((x) => x.id === id);
      if (isVerdictField(v)) {
        return { label: humanizeFieldLabel(String(v?.label || id), showTechDetails.value), pass: val };
      }
    }
  }
  return null;
}

function cardHighlights(rec: Record<string, any>): Array<{ id: string; label: string; value: string; unit: string; derived: boolean }> {
  const out: Array<{ id: string; label: string; value: string; unit: string; derived: boolean }> = [];
  const primaryTitle = primaryRecordTitle(rec);
  // In a narrow pane the requested metric may fall outside the four on
  // the card. Temporarily prioritize it without changing the chosen layout.
  const field = pointedMetric.value?.record === rec.record_id ? pointedMetric.value?.field : undefined;
  const ordered = field ? [...props.irVars].sort((a,b) => Number(b.id === field) - Number(a.id === field)) : props.irVars;
  for (const v of ordered) {
    if (v.kind === "table" || v.type_uri === "airalogy.core/file-ref") continue;
    const isDerived = props.autoReadonlyTopIds.has(v.id);
    const raw = isDerived ? rec.derived?.[v.id] : rec.data?.[v.id];
    if (raw === null || raw === undefined || raw === "" || String(raw) === primaryTitle) continue;
    if (typeof raw === "boolean" && isDerived && isVerdictField(v)) continue; // shown in verdict badge
    if (typeof raw === "string" && raw.length > 48) continue;
    out.push({
      id: String(v.id),
      label: humanizeFieldLabel(String(v.label || v.id), showTechDetails.value),
      value: summarizeVal(raw),
      unit: String(v.params?.unit ?? ""),
      derived: isDerived,
    });
    if (out.length >= 4) break;
  }
  return out;
}

const filteredCards = computed(() => {
  const q = quickFilter.value.trim().toLowerCase();
  if (!q) return props.records;
  return props.records.filter((rec) => {
    const hay = [
      primaryRecordTitle(rec),
      rec.lifecycle_state,
      rec.record_id,
      ...Object.values(rec.data ?? {}).map(summarizeVal),
      ...Object.values(rec.derived ?? {}).map(summarizeVal),
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
});

function makeEl(tag: string, cls: string, text?: string): HTMLElement {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

const allToggleableCols = computed(() => [
  ...props.irVars.map((v) => ({
    id: `var_${v.id}`,
    label: humanizeFieldLabel(String(v.label || v.id), showTechDetails.value),
  })),
  { id: "tech_record_id", label: "Record ID (UUID)" },
  { id: "tech_digest", label: "Content SHA-256" },
]);

function isColVisible(colId: string): boolean {
  if (hiddenColIds.value.has(colId)) return false;
  if ((colId === "tech_record_id" || colId === "tech_digest") && !showTechDetails.value) return false;
  return true;
}

function toggleCol(colId: string) {
  const next = new Set(hiddenColIds.value);
  if (next.has(colId)) next.delete(colId);
  else next.add(colId);
  hiddenColIds.value = next;
}

const columnDefs = computed<ColDef[]>(() => {
  const cols: ColDef[] = [
    {
      colId: "sample_identity",
      headerName: "Sample / Run",
      pinned: "left",
      minWidth: 146,
      width: 158,
      sortable: true,
      filter: true,
      valueGetter: (p) => (p.data ? primaryRecordTitle(p.data) : ""),
      cellRenderer: (p: ICellRendererParams) => {
        const rec = p.data as Record<string, any> | undefined;
        if (!rec) return "";
        const wrap = makeEl("div", "ag-run-cell");
        const title = makeEl("strong", "ag-run-title", primaryRecordTitle(rec));
        const meta = makeEl("div", "ag-run-sub");
        const rev = makeEl("span", "badge badge-neutral mono", `v${rec.revision}`);
        const st = makeEl(
          "span",
          `badge ${rec.lifecycle_state === "committed" ? "badge-success" : "badge-warn"}`,
          formatLifecycleLabel(rec),
        );
        meta.append(rev, st);
        wrap.append(title, meta);
        return wrap;
      },
    },
  ];

  // Put key derived verdicts first, then measurements, then optional rich objects; hide redundant primary identity string column in Scientist View
  const orderedVars = [...props.irVars].sort((a, b) => {
    const rank = (v: Record<string, any>) => {
      if (props.autoReadonlyTopIds.has(v.id) && v.type_uri === "airalogy.core/boolean") return 0;
      if (props.autoReadonlyTopIds.has(v.id)) return 1;
      if (v.kind === "scalar") return 2;
      return 3;
    };
    return rank(a) - rank(b);
  });

  for (const v of orderedVars) {
    if (v.id === primaryIdentityFieldId.value && !showTechDetails.value) continue;
    const isDerived = props.autoReadonlyTopIds.has(v.id);
    const colId = `var_${v.id}`;
    const label = humanizeFieldLabel(String(v.label || v.id), showTechDetails.value);
    const unit = v.params?.unit ? ` (${v.params.unit})` : "";
    const isNum = v.type_uri === "airalogy.core/decimal" || v.type_uri === "airalogy.core/integer";

    const headerText = `${label}${unit}`;
    const longestWord = Math.max(...headerText.split(/\s+/).map((w) => w.length), 6);
    const computedMinWidth =
      isDerived && v.type_uri === "airalogy.core/boolean"
        ? 108
        : Math.max(isNum ? 146 : 136, Math.min(220, longestWord * 8 + 44));
    const isBool = v.type_uri === "airalogy.core/boolean";

    cols.push({
      colId,
      headerName: headerText,
      hide: !isColVisible(colId),
      sortable: true,
      filter: isNum ? "agNumberColumnFilter" : "agTextColumnFilter",
      minWidth: computedMinWidth,
      flex: 1,
      cellClass: isBool
        ? "ag-verdict-col"
        : isDerived
          ? "col-derived tabular"
          : isNum
            ? "mono tabular"
            : "",
      valueGetter: (p) => {
        const rec = p.data as Record<string, any> | undefined;
        if (!rec) return null;
        const raw = isDerived ? rec.derived?.[v.id] : rec.data?.[v.id];
        if (typeof raw === "boolean" || typeof raw === "number") return raw;
        return summarizeVal(raw);
      },
      cellRenderer:
        isDerived || isBool
          ? (p: ICellRendererParams) => {
              const val = p.value;
              if (typeof val === "boolean") {
                const wrap = makeEl("div", "ag-badge-cell");
                if (isVerdictField(v) || isDerived) {
                  wrap.append(
                    makeEl(
                      "span",
                      `badge ag-verdict-pill ${val ? "badge-success" : "badge-danger"}`,
                      val ? "PASS" : "FAIL",
                    ),
                  );
                } else {
                  wrap.append(
                    makeEl(
                      "span",
                      `badge ag-verdict-pill ${val ? "badge-success" : "badge-neutral"}`,
                      val ? "Yes" : "No",
                    ),
                  );
                }
                return wrap;
              }
              return makeEl("span", "ag-derived-val mono tabular", summarizeVal(val));
            }
          : undefined,
    });
  }

  // Technical audit columns — hidden by default in Scientist View, revealed in Technical Details or Column Picker
  cols.push(
    {
      colId: "tech_record_id",
      headerName: "Record ID",
      hide: !isColVisible("tech_record_id"),
      minWidth: 148,
      cellClass: "mono muted",
      valueGetter: (p) => String(p.data?.record_id ?? ""),
    },
    {
      colId: "tech_digest",
      headerName: "Content SHA-256",
      hide: !isColVisible("tech_digest"),
      minWidth: 170,
      cellClass: "mono muted",
      valueGetter: (p) => `${String(p.data?.integrity?.content_digest ?? "").slice(0, 19)}…`,
    },
    {
      colId: "row_actions",
      headerName: "",
      pinned: "right",
      sortable: false,
      filter: false,
      resizable: false,
      suppressHeaderMenuButton: true,
      width: 196,
      cellRenderer: (p: ICellRendererParams) => {
        const rec = p.data as Record<string, any> | undefined;
        if (!rec) return "";
        const wrap = makeEl("div", "ag-actions-cell");

        const openBtn = makeEl("button", "btn btn-secondary btn-sm", "Open") as HTMLButtonElement;
        openBtn.type = "button";
        openBtn.onclick = (e) => {
          e.stopPropagation();
          emit("open", rec);
        };

        const revBtn = makeEl(
          "button",
          "btn btn-secondary btn-sm",
          lifecycleActionLabel(rec),
        ) as HTMLButtonElement;
        revBtn.type = "button";
        revBtn.dataset.testid = `revise-record-${rec.record_id}`;
        revBtn.onclick = (e) => {
          e.stopPropagation();
          emit("revise", rec);
        };

        const diffBtn = makeEl("button", "btn btn-secondary btn-sm", "Diff") as HTMLButtonElement;
        diffBtn.type = "button";
        diffBtn.dataset.testid = `diff-record-${rec.record_id}`;
        diffBtn.onclick = (e) => {
          e.stopPropagation();
          emit("diff", rec);
        };

        wrap.append(openBtn, ...(worldTime ? [] : [revBtn]), diffBtn);
        return wrap;
      },
    },
  );

  return cols;
});

const defaultColDef: ColDef = {
  resizable: true,
  sortable: true,
  wrapHeaderText: true,
  autoHeaderHeight: true,
};

function onGridReady(params: GridReadyEvent) {
  gridApi.value = params.api;
}

function connectFollowGrid(root: HTMLElement) {
  releaseGrid = registerFollowGrid(root, {
    columns: () => activeDisplay.value === "cards" ? [] : columnDefs.value.flatMap(c =>
      c.colId?.startsWith("var_") && !c.hide ? [{ id: c.colId.slice(4), label: c.headerName || "" }] : []),
    reveal(field, record, signal) {
      if (activeDisplay.value === "cards") {
        if (!record || !filteredCards.value.some(r => r.record_id === record)) return false;
        if (!field) return true;
        if (!isColVisible("var_" + field) || !props.irVars.some(v => v.id === field)) return false;
        if (pointedMetric.value?.record !== record || pointedMetric.value.field !== field) {
          pointedMetric.value = {record, field};
          const active = pointedMetric.value;
          const reset = () => { if (pointedMetric.value === active) pointedMetric.value = undefined; };
          signal.addEventListener("abort", reset, {once:true});
          setTimeout(reset, 8500);
        }
        return true;
      }
      const api = gridApi.value;
      if (!api || api.isDestroyed()) return false;
      const col = api.getColumn(field ? "var_" + field : "sample_identity");
      if (!col?.isVisible()) return false;
      const row = record ? api.getRowNode(record) : undefined;
      // Do not remove the user's filters or change their column settings.
      if (record && row?.rowIndex == null) return false;
      if (row?.rowIndex != null) api.ensureIndexVisible(row.rowIndex, "middle");
      if (!col.isPinned()) api.ensureColumnVisible(col, "middle");
      return true;
    },
  });
}

function onRowClicked(ev: RowClickedEvent) {
  if (ev.data) emit("open", ev.data);
}

watch(quickFilter, (val) => {
  gridApi.value?.setGridOption("quickFilterText", val);
});

function exportCsv() {
  gridApi.value?.exportDataAsCsv({
    fileName: `airalogy-records-${new Date().toISOString().slice(0, 10)}.csv`,
    columnKeys: columnDefs.value
      .filter((c) => c.colId && c.colId !== "row_actions" && !c.hide)
      .map((c) => c.colId!),
  });
}
</script>

<template>
  <div ref="containerEl" class="ag-records-shell" data-testid="records-data-table">
    <!-- Clean Toolbar: Instant Search · Cards/Grid Switch · Column Picker · CSV Export -->
    <div class="ag-toolbar">
      <div class="proto-search-box" style="max-width: 280px">
        <Search :size="14" style="color: var(--text-muted); flex-shrink: 0" />
        <input
          v-model="quickFilter"
          type="text"
          placeholder="Search samples, values, status…"
          aria-label="Search lab records" data-follow-ref="action:search" data-follow-label="Search lab records"
        />
      </div>

      <div class="row-actions" style="gap: 6px">
        <div class="proto-reader-tabs" role="group" aria-label="Records display layout">
          <button
            type="button"
            class="proto-tab-btn"
            :class="{ active: activeDisplay === 'cards' }"
            data-testid="records-view-cards-btn" data-follow-ref="action:cards" data-follow-label="Cards"
            @click="userViewOverride = 'cards'"
          >
            <LayoutGrid :size="12" />
            <span>Cards</span>
          </button>
          <button
            type="button"
            class="proto-tab-btn"
            :class="{ active: activeDisplay === 'grid' }"
            data-testid="records-view-grid-btn" data-follow-ref="action:grid" data-follow-label="Grid"
            @click="userViewOverride = 'grid'"
          >
            <Table2 :size="12" />
            <span>Grid</span>
          </button>
        </div>

        <div v-if="activeDisplay === 'grid'" class="ag-col-picker-wrap">
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            data-follow-ref="action:columns" data-follow-label="Columns"
            @click="showColumnPicker = !showColumnPicker"
          >
            <SlidersHorizontal :size="12" />
            <span>Columns</span>
          </button>
          <div v-if="showColumnPicker" class="ag-col-popover">
            <div class="ag-col-popover-title">Visible Columns</div>
            <label v-for="col in allToggleableCols" :key="col.id" class="ag-col-option">
              <input
                type="checkbox"
                :checked="isColVisible(col.id)"
                @change="toggleCol(col.id)"
              />
              <span>{{ col.label }}</span>
            </label>
          </div>
        </div>

        <button
          v-if="activeDisplay === 'grid'"
          type="button"
          class="btn btn-secondary btn-sm"
          title="Export visible rows to CSV"
          @click="exportCsv"
        >
          <Download :size="12" />
          <span>CSV</span>
        </button>
      </div>
    </div>

    <!-- NARROW-SCREEN / CARD VIEW (Zero Horizontal Scrollbar!) -->
    <div v-if="activeDisplay === 'cards'" class="rec-cards-grid" data-testid="records-card-list">
      <div v-if="filteredCards.length === 0" class="empty-state" style="padding: 24px">
        <p style="margin: 0">No records match "{{ quickFilter }}".</p>
      </div>
      <article
        v-for="rec in filteredCards"
        :key="rec.record_id"
        class="rec-card"
        :data-follow-ref="'record:' + rec.record_id" data-follow-label="Lab record"
        @click="emit('open', rec)"
      >
        <div class="rec-card-top">
          <div class="row-actions" style="gap: 7px">
            <strong class="rec-card-title">{{ primaryRecordTitle(rec) }}</strong>
            <span v-if="typeof rec.performed_at === 'string' && rec.performed_at" class="badge badge-neutral tabular">
              {{ rec.performed_at.slice(0, 10) }}
            </span>
            <span class="badge badge-neutral mono">v{{ rec.revision }}</span>
            <span class="badge" :class="rec.lifecycle_state === 'committed' ? 'badge-success' : 'badge-warn'">
              {{ formatLifecycleLabel(rec) }}
            </span>
          </div>
          <span
            v-if="primaryVerdict(rec)"
            class="badge"
            :class="primaryVerdict(rec)!.pass ? 'badge-success' : 'badge-danger'"
          >
            {{ primaryVerdict(rec)!.label }}: {{ primaryVerdict(rec)!.pass ? "PASS" : "FAIL" }}
          </span>
        </div>

        <div v-if="cardHighlights(rec).length > 0" class="rec-card-metrics">
          <div v-for="m in cardHighlights(rec)" :key="m.id" class="rec-metric-chip"
            :data-follow-ref="'cell:' + rec.record_id + ':' + m.id" :data-follow-label="m.label">
            <span class="rec-metric-label" :title="m.label">{{ m.label }}</span>
            <strong
              class="rec-metric-value tabular"
              :title="m.unit ? `${m.value} ${m.unit}` : m.value"
            >
              {{ m.unit ? `${m.value} ` : m.value }}<span v-if="m.unit" class="muted">{{ m.unit }}</span>
            </strong>
          </div>
        </div>

        <div class="rec-card-footer">
          <span v-if="showTechDetails" class="mono muted" style="font-size: 11px">
            {{ rec.record_id.slice(0, 14) }}… · {{ String(rec.integrity?.content_digest ?? "").slice(0, 14) }}…
          </span>
          <span v-else class="muted" style="font-size: 11.5px">Click card to open signed lab report</span>

          <div class="row-actions" style="gap: 6px">
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              v-if="!worldTime" :data-testid="`revise-record-${rec.record_id}`"
              @click.stop="emit('revise', rec)"
            >
              <PencilLine :size="12" />
              <span>{{ lifecycleActionLabel(rec) }}</span>
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              :data-testid="`diff-record-${rec.record_id}`"
              @click.stop="emit('diff', rec)"
            >
              <GitCompare :size="12" />
              <span>Diff</span>
            </button>
            <button type="button" class="btn btn-primary btn-sm" @click.stop="emit('open', rec)">
              Open →
            </button>
          </div>
        </div>
      </article>
    </div>

    <!-- AG GRID VIEW (Pinned Left Identity + Scrollable Data + Pinned Right Actions) -->
    <div v-else class="ag-grid-surface" data-testid="records-ag-grid">
      <AgGridVue
        :theme="airalogyGridTheme"
        :row-data="records"
        :column-defs="columnDefs"
        :default-col-def="defaultColDef"
        :row-height="50"
        :header-height="44"
        dom-layout="autoHeight"
        :animate-rows="true"
        :suppress-cell-focus="true"
        :get-row-id="(p) => String(p.data.record_id)"
        @grid-ready="onGridReady"
        @grid-pre-destroyed="gridApi = null"
        @row-clicked="onRowClicked"
      />
    </div>
  </div>
</template>
