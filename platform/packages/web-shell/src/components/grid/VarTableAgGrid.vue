<script setup lang="ts">
import { computed, ref } from "vue";
import { AgGridVue } from "ag-grid-vue3";
import type {
  CellValueChangedEvent,
  ColDef,
  GridApi,
  GridReadyEvent,
  ICellRendererParams,
  RowDragEndEvent,
} from "ag-grid-community";
import { Download, Plus } from "@lucide/vue";
import type { FallbackSpec, WidgetRegistry } from "@airalogy/plugin-sdk-web";
import { humanizeFieldValue, humanizeIdentifier, humanizeTitle, showTechDetails } from "../../utils/humanize.js";
import { airalogyGridTheme, ensureAgGridRegistered } from "./agGridSetup.js";
import { ChoiceCellEditor } from "./ChoiceCellEditor.js";

ensureAgGridRegistered();

const props = defineProps<{
  tableId: string;
  columns: Array<Record<string, any>>;
  rows: Array<Record<string, any>>;
  readonly: boolean;
  derivedCols: Set<string>;
  derivedRowValues?: Record<string, Record<string, any>>;
  typeFallbacks: Record<string, FallbackSpec>;
  registry?: WidgetRegistry;
}>();

const emit = defineEmits<{
  (e: "updateCell", rowId: string, colId: string, value: any): void;
  (e: "reorderRows", orderedRowIds: string[]): void;
  (e: "addRow"): void;
  (e: "removeRow", idx: number): void;
}>();

const gridApi = ref<GridApi | null>(null);

const columnDefs = computed<ColDef[]>(() => {
  const defs: ColDef[] = [
    {
      colId: "_row_idx",
      headerName: "#",
      pinned: "left",
      width: props.readonly ? 54 : 68,
      rowDrag: !props.readonly,
      sortable: false,
      resizable: false,
      cellClass: "mono muted tabular",
      valueGetter: (p) => String((p.node?.rowIndex ?? 0) + 1).padStart(2, "0"),
    },
  ];

  if (showTechDetails.value) {
    defs.push({
      colId: "_row_id",
      field: "_row_id",
      headerName: "_row_id",
      width: 112,
      editable: false,
      cellClass: "mono muted",
    });
  }

  for (const col of props.columns) {
    const isDerived = props.derivedCols.has(col.id);
    const uri = String(col.type_uri ?? "");
    const isNum = uri === "airalogy.core/decimal" || uri === "airalogy.core/integer";
    const isBool = uri === "airalogy.core/boolean";
    const isEnum = uri === "airalogy.core/enum";
    const isPlugin = !uri.startsWith("airalogy.core/");
    const enumValues =
      props.registry?.getEnumValues(uri, col) ??
      (isEnum && Array.isArray(col.params?.values) ? col.params.values.map(String) : null);
    const header = humanizeTitle(String(col.label || humanizeIdentifier(col.id)), showTechDetails.value);

    const def: ColDef = {
      colId: col.id,
      field: col.id,
      headerName: isDerived ? `${header} (auto)` : header,
      flex: 1,
      minWidth: 124,
      editable: !props.readonly && !isDerived && (!isPlugin || Boolean(enumValues)),
      cellClass: isDerived ? "col-derived mono tabular" : isNum ? "mono tabular" : "",
      tooltip: (p) => {
        const raw = p.value;
        if (raw === null || raw === undefined) return undefined;
        const txt = typeof raw === "object" ? JSON.stringify(raw) : String(raw);
        return txt.length > 20 ? txt : undefined;
      },
    };

    if (isDerived) {
      def.valueGetter = (p) => {
        const rid = String(p.data?._row_id ?? "");
        const val = props.derivedRowValues?.[rid]?.[col.id];
        return val ?? "—";
      };
    } else if (isNum) {
      def.cellEditor = "agNumberCellEditor";
      def.cellEditorParams = {
        precision: uri === "airalogy.core/integer" ? 0 : 4,
      };
    } else if (enumValues && enumValues.length > 0) {
      def.cellEditor = ChoiceCellEditor;
      def.cellEditorParams = { values: enumValues };
    } else if (isBool) {
      def.cellEditor = "agCheckboxCellEditor";
      def.cellDataType = "boolean";
    } else if (isPlugin) {
      def.valueFormatter = (p) => humanizeFieldValue(p.value, props.typeFallbacks, showTechDetails.value);
    }

    defs.push(def);
  }

  if (!props.readonly) {
    defs.push({
      colId: "_remove",
      headerName: "",
      pinned: "right",
      width: 52,
      sortable: false,
      resizable: false,
      cellRenderer: (p: ICellRendererParams) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-danger btn-sm";
        btn.style.padding = "2px 7px";
        btn.textContent = "×";
        btn.title = "Remove row";
        btn.onclick = (e) => {
          e.stopPropagation();
          if (typeof p.node?.rowIndex === "number") emit("removeRow", p.node.rowIndex);
        };
        return btn;
      },
    });
  }

  return defs;
});

function onGridReady(params: GridReadyEvent) {
  gridApi.value = params.api;
}

function onCellValueChanged(ev: CellValueChangedEvent) {
  const rid = String(ev.data?._row_id ?? "");
  const colId = ev.colDef.colId;
  if (!rid || !colId) return;
  emit("updateCell", rid, colId, ev.newValue);
}

function onRowDragEnd(ev: RowDragEndEvent) {
  const ordered: string[] = [];
  ev.api.forEachNodeAfterFilterAndSort((node) => {
    if (node.data?._row_id) ordered.push(String(node.data._row_id));
  });
  if (ordered.length > 0) emit("reorderRows", ordered);
}

function exportCsv() {
  gridApi.value?.exportDataAsCsv({
    fileName: `${props.tableId}.csv`,
  });
}
</script>

<template>
  <div class="ag-vartable-wrap" data-testid="var-table-ag-grid">
    <div class="ag-grid-surface">
      <AgGridVue
        :theme="airalogyGridTheme"
        :row-data="rows"
        :column-defs="columnDefs"
        :default-col-def="{ resizable: true, sortable: false, wrapHeaderText: true, autoHeaderHeight: true }"
        :row-height="38"
        :header-height="34"
        :row-drag-managed="true"
        dom-layout="autoHeight"
        :single-click-edit="true"
        :stop-editing-when-cells-lose-focus="true"
        :get-row-id="(p) => String(p.data._row_id)"
        @grid-ready="onGridReady"
        @cell-value-changed="onCellValueChanged"
        @row-drag-end="onRowDragEnd"
      />
    </div>
    <div class="ag-vartable-footer">
      <div class="row-actions" style="gap: 8px">
        <button v-if="!readonly" type="button" class="btn btn-secondary btn-sm" @click="emit('addRow')">
          <Plus :size="13" />
          <span>Add Row</span>
        </button>
        <button type="button" class="btn btn-secondary btn-sm" @click="exportCsv">
          <Download :size="12" />
          <span>Export CSV</span>
        </button>
      </div>
      <span class="muted" style="font-size: 11.5px">
        {{ readonly ? "Spreadsheet view (read-only)" : "Click any cell to edit · drag # handle to reorder" }}
      </span>
    </div>
  </div>
</template>
