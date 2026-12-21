<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  ShieldAlert,
  Upload,
  X,
} from "@lucide/vue";
import {
  invokeCommand,
  previewBatchRecordsApi,
  type BatchPreviewResult,
} from "../../api.js";
import {
  autoMapColumns,
  parseSpreadsheetFile,
  serializeMappedRowsToJsonl,
  type MappingTargetField,
  type ParsedSpreadsheetWorkbook,
} from "../../utils/xlsxLite.js";
import UiSelect, { type UiSelectOption } from "../UiSelect.vue";
import LoadingButton from "../motion/LoadingButton.vue";

const props = defineProps<{
  projectId: string;
  activeIr: Record<string, any>;
}>();

const emit = defineEmits<{
  (e: "imported"): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const inputMode = ref<"file" | "paste">("file");
const pasteFormat = ref<"csv" | "jsonl">("csv");
const pasteText = ref("");

const fileInputRef = ref<HTMLInputElement | null>(null);
const dragging = ref(false);
const parseError = ref("");
const workbook = ref<ParsedSpreadsheetWorkbook | null>(null);
const selectedSheetName = ref("");
const columnMapping = reactive<Record<string, string>>({});

const previewing = ref(false);
const importing = ref(false);
const preview = ref<BatchPreviewResult | null>(null);
const rowFilter = ref<"all" | "issues">("all");

const isCsvCompatible = computed(() =>
  Boolean(props.activeIr?.exports?.tabular_contract?.csv_compatible),
);

const autoReadonlyTopIds = computed(() => {
  const s = new Set<string>();
  const nodes = (props.activeIr?.assigners?.nodes ?? []) as Array<Record<string, any>>;
  for (const n of nodes) {
    if (
      n.scope === "record" &&
      (n.trigger_mode === "auto_readonly" || (n.trigger_mode === "manual" && !n.allow_override))
    ) {
      for (const o of (n.outputs as string[]) ?? []) s.add(o);
    }
  }
  return s;
});

const fieldTypes = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const v of (props.activeIr?.fields?.vars ?? []) as Array<Record<string, any>>) {
    if (v?.id && v?.type_uri) map[String(v.id)] = String(v.type_uri);
  }
  return map;
});

const targetFields = computed<MappingTargetField[]>(() => {
  const list: MappingTargetField[] = [
    {
      key: "performed_at",
      label: "Event Date / Time",
      aliases: ["performed_at", "date", "timestamp", "run_date", "recorded_at", "日期", "时间"],
    },
  ];
  const seen = new Set<string>(["performed_at"]);

  for (const v of (props.activeIr?.fields?.vars ?? []) as Array<Record<string, any>>) {
    const id = String(v?.id ?? "").trim();
    if (!id || v?.kind === "table" || autoReadonlyTopIds.value.has(id)) continue;
    const key = `data.${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({
      key,
      label: String(v?.label ?? id).trim() || id,
      aliases: [id],
    });
  }

  for (const st of (props.activeIr?.fields?.steps ?? []) as Array<Record<string, any>>) {
    const id = String(st?.id ?? "").trim();
    if (!id) continue;
    const key = `steps.${id}.checked`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({
      key,
      label: `Step: ${String(st?.title ?? st?.label ?? id).trim()}`,
      aliases: [id, `step.${id}.checked`],
    });
  }

  for (const ck of (props.activeIr?.fields?.checks ?? []) as Array<Record<string, any>>) {
    const id = String(ck?.id ?? "").trim();
    if (!id) continue;
    const key = `checks.${id}.checked`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({
      key,
      label: `Check: ${String(ck?.title ?? ck?.label ?? id).trim()}`,
      aliases: [id, `check.${id}.checked`],
    });
  }

  return list;
});

const targetSelectOptions = computed<UiSelectOption[]>(() => [
  { value: "", label: "Ignore column" },
  ...targetFields.value.map((f) => ({
    value: f.key,
    label: f.label,
    subtitle: f.key === "performed_at" ? "ISO date or YYYY-MM-DD" : f.key.replace(/^data\./, ""),
  })),
]);

const sheetOptions = computed<UiSelectOption[]>(() =>
  (workbook.value?.sheets ?? []).map((s) => ({
    value: s.name,
    label: s.name,
    badge: `${s.rows.length}`,
  })),
);

const activeSheet = computed(() => {
  if (!workbook.value) return null;
  return (
    workbook.value.sheets.find((s) => s.name === selectedSheetName.value) ??
    workbook.value.sheets[0] ??
    null
  );
});

const mappedColumnCount = computed(
  () => Object.values(columnMapping).filter((v) => typeof v === "string" && v.length > 0).length,
);

function resetPasteTemplate() {
  if (isCsvCompatible.value) {
    pasteFormat.value = "csv";
    const cols = (props.activeIr?.exports?.tabular_contract?.columns ?? []) as Array<{
      column_name: string;
    }>;
    pasteText.value = `${cols.map((c) => c.column_name).join(",")}\n`;
  } else {
    pasteFormat.value = "jsonl";
    pasteText.value = JSON.stringify({ data: {}, steps: {}, checks: {} });
  }
}

function applyAutoMapping() {
  for (const k of Object.keys(columnMapping)) delete columnMapping[k];
  const sheet = activeSheet.value;
  if (!sheet) return;
  const auto = autoMapColumns(sheet.headers, targetFields.value);
  for (const [h, t] of Object.entries(auto)) {
    columnMapping[h] = t;
  }
}

watch(
  () => `${props.activeIr?.protocol?.id ?? ""}@${props.activeIr?.protocol?.version ?? ""}:${props.activeIr?.ir_digest ?? ""}`,
  () => {
    resetPasteTemplate();
    preview.value = null;
    parseError.value = "";
    rowFilter.value = "all";
    applyAutoMapping();
  },
  { immediate: true },
);

watch(selectedSheetName, () => {
  preview.value = null;
  rowFilter.value = "all";
  applyAutoMapping();
});

function clearWorkbook() {
  workbook.value = null;
  selectedSheetName.value = "";
  parseError.value = "";
  preview.value = null;
  for (const k of Object.keys(columnMapping)) delete columnMapping[k];
  if (fileInputRef.value) fileInputRef.value.value = "";
}

async function handleSelectedFile(file: File | null | undefined) {
  if (!file) return;
  parseError.value = "";
  preview.value = null;
  rowFilter.value = "all";
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".jsonl") || lower.endsWith(".ndjson")) {
    pasteText.value = await file.text();
    pasteFormat.value = "jsonl";
    inputMode.value = "paste";
    emit("notify", "info", `Loaded ${file.name} into JSONL editor.`);
    return;
  }
  try {
    const parsed = await parseSpreadsheetFile(file);
    workbook.value = parsed;
    selectedSheetName.value = parsed.sheets[0]?.name ?? "";
    applyAutoMapping();
  } catch (err) {
    workbook.value = null;
    parseError.value = err instanceof Error ? err.message : String(err);
  }
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  void handleSelectedFile(input.files?.[0]);
}

function onDrop(event: DragEvent) {
  dragging.value = false;
  void handleSelectedFile(event.dataTransfer?.files?.[0]);
}

function onMappingChange(header: string, val: string | number) {
  columnMapping[header] = String(val ?? "");
  preview.value = null;
}

function sampleValueFor(header: string): string {
  const rows = activeSheet.value?.rows ?? [];
  for (let i = 0; i < Math.min(rows.length, 5); i += 1) {
    const v = (rows[i]?.[header] ?? "").trim();
    if (v) return v.length > 36 ? `${v.slice(0, 33)}…` : v;
  }
  return "—";
}

function buildEffectivePayload(): { format: "csv" | "jsonl"; payload: string } | null {
  if (inputMode.value === "paste") {
    if (!pasteText.value.trim()) return null;
    return { format: pasteFormat.value, payload: pasteText.value };
  }
  const sheet = activeSheet.value;
  if (!sheet || sheet.rows.length === 0 || mappedColumnCount.value === 0) return null;
  return {
    format: "jsonl",
    payload: serializeMappedRowsToJsonl(sheet.rows, columnMapping, fieldTypes.value),
  };
}

const canPreview = computed(() => Boolean(buildEffectivePayload()) && !previewing.value && !importing.value);

const canImport = computed(() => {
  if (importing.value || previewing.value) return false;
  if (inputMode.value === "file") {
    return (
      Boolean(preview.value) &&
      !preview.value?.parse_error &&
      (preview.value?.valid_count ?? 0) > 0 &&
      (preview.value?.error_count ?? 0) === 0
    );
  }
  if (!pasteText.value.trim()) return false;
  if (preview.value && (preview.value.parse_error || preview.value.error_count > 0 || preview.value.valid_count === 0)) {
    return false;
  }
  return true;
});

const displayedRows = computed(() => {
  const rows = preview.value?.rows ?? [];
  const filtered =
    rowFilter.value === "issues"
      ? rows.filter((r) => !r.valid || r.warnings.length > 0)
      : rows;
  return filtered.slice(0, 20);
});

async function runPreview() {
  const built = buildEffectivePayload();
  if (!built) return;
  previewing.value = true;
  parseError.value = "";
  try {
    const res = await previewBatchRecordsApi(props.projectId, {
      protocol_id: String(props.activeIr.protocol.id),
      protocol_version: String(props.activeIr.protocol.version),
      format: built.format,
      payload: built.payload,
    });
    preview.value = res;
    rowFilter.value = (res?.error_count ?? 0) > 0 ? "issues" : "all";
  } catch (err) {
    preview.value = null;
    parseError.value = err instanceof Error ? err.message : String(err);
  } finally {
    previewing.value = false;
  }
}

async function runImport() {
  const built = buildEffectivePayload();
  if (!built) return;
  importing.value = true;
  try {
    const res = await invokeCommand<{ imported_count: number }>("records.import_batch", {
      request_key: `web_batch_${Date.now()}`,
      project_id: props.projectId,
      protocol_id: String(props.activeIr.protocol.id),
      protocol_version: String(props.activeIr.protocol.version),
      expected_ir_digest: String(props.activeIr.ir_digest),
      format: built.format,
      payload: built.payload,
      ...(inputMode.value === "file" ? { capture_mode: "batch_import" } : {}),
    });
    if (res.status === "pending_approval") {
      emit(
        "notify",
        "info",
        `Batch import queued for approval (${res.operation_id ?? "pending"}) — awaiting review in Approval Inbox.`,
      );
      emit("imported");
      return;
    }
    emit("notify", "success", `Imported ${res.result?.imported_count ?? 0} validated record(s).`);
    clearWorkbook();
    emit("imported");
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    importing.value = false;
  }
}
</script>

<template>
  <section class="card batch-import-card" data-testid="batch-import-panel">
    <div class="card-header">
      <h3>Batch Import</h3>
      <div class="row-actions" style="gap: 6px">
        <button
          type="button"
          class="btn btn-sm"
          :class="inputMode === 'file' ? 'btn-primary' : 'btn-secondary'"
          @click="inputMode = 'file'; preview = null"
        >
          Spreadsheet
        </button>
        <button
          type="button"
          class="btn btn-sm"
          :class="inputMode === 'paste' ? 'btn-primary' : 'btn-secondary'"
          @click="inputMode = 'paste'; preview = null"
        >
          Paste CSV / JSONL
        </button>
      </div>
    </div>

    <!-- Mode 1: Zero-dependency .xlsx / .csv / .tsv dropzone + column mapper -->
    <template v-if="inputMode === 'file'">
      <input
        ref="fileInputRef"
        type="file"
        accept=".xlsx,.csv,.tsv,.jsonl"
        style="display: none"
        data-testid="batch-import-file-input"
        @change="onFileChange"
      />

      <div
        v-if="!workbook"
        class="batch-dropzone"
        :class="{ 'is-dragging': dragging }"
        data-testid="batch-import-dropzone"
        role="button"
        tabindex="0"
        @click="fileInputRef?.click()"
        @keydown.enter.prevent="fileInputRef?.click()"
        @keydown.space.prevent="fileInputRef?.click()"
        @dragover.prevent="dragging = true"
        @dragleave.prevent="dragging = false"
        @drop.prevent="onDrop"
      >
        <Upload :size="20" class="batch-drop-icon" />
        <div class="batch-drop-title">Drop an .xlsx, .csv, or .tsv file here</div>
        <div class="batch-drop-sub muted">
          Parsed locally in your browser (up to 16 MB). Map columns to protocol fields and validate before saving.
        </div>
      </div>

      <div v-else class="batch-workbook-loaded">
        <div class="batch-file-bar">
          <div class="row-actions" style="gap: 8px; min-width: 0">
            <FileSpreadsheet :size="16" style="flex-shrink: 0" />
            <strong class="batch-file-name">{{ workbook.fileName }}</strong>
            <span class="badge badge-info tabular">
              {{ activeSheet?.rows.length ?? 0 }} row{{ activeSheet?.rows.length === 1 ? "" : "s" }}
            </span>
            <span class="muted tabular" style="font-size: 12px">
              {{ mappedColumnCount }}/{{ activeSheet?.headers.length ?? 0 }} mapped
            </span>
          </div>
          <div class="row-actions" style="gap: 6px">
            <UiSelect
              v-if="workbook.sheets.length > 1"
              v-model="selectedSheetName"
              :options="sheetOptions"
              size="sm"
              aria-label="Worksheet"
              test-id="batch-sheet-select"
            />
            <button type="button" class="btn btn-secondary btn-sm" @click="clearWorkbook">
              <X :size="13" />
              <span>Replace</span>
            </button>
          </div>
        </div>

        <div v-if="activeSheet && activeSheet.headers.length > 0" class="batch-mapper-wrap" data-testid="batch-column-mapper">
          <table class="batch-mapper-table">
            <thead>
              <tr>
                <th>Spreadsheet Column</th>
                <th>Sample Value</th>
                <th>Protocol Field</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="header in activeSheet.headers" :key="header">
                <td class="batch-col-name">{{ header }}</td>
                <td class="batch-col-sample muted">{{ sampleValueFor(header) }}</td>
                <td class="batch-col-target">
                  <UiSelect
                    :model-value="columnMapping[header] ?? ''"
                    :options="targetSelectOptions"
                    size="sm"
                    :aria-label="`Map column ${header}`"
                    @update:model-value="(val) => onMappingChange(header, val)"
                  />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="muted" style="font-size: 12.5px">
          The selected worksheet does not contain a header row.
        </p>
      </div>
    </template>

    <!-- Mode 2: Direct CSV / JSONL paste -->
    <template v-else>
      <div class="row-actions" style="gap: 6px; margin-bottom: 8px">
        <button
          type="button"
          class="btn btn-sm"
          :class="pasteFormat === 'csv' ? 'btn-primary' : 'btn-secondary'"
          :disabled="!isCsvCompatible"
          @click="pasteFormat = 'csv'; preview = null"
        >
          CSV {{ isCsvCompatible ? "" : "(N/A)" }}
        </button>
        <button
          type="button"
          class="btn btn-sm"
          :class="pasteFormat === 'jsonl' ? 'btn-primary' : 'btn-secondary'"
          @click="pasteFormat = 'jsonl'; preview = null"
        >
          JSONL (Full Fidelity)
        </button>
      </div>
      <p class="muted" v-if="!isCsvCompatible" style="font-size: 12.5px; margin-bottom: 8px">
        This protocol uses tables or rich plugin types — use lossless JSONL or the Spreadsheet column mapper.
      </p>
      <textarea
        v-model="pasteText"
        class="textarea code-textarea"
        rows="8"
        @input="preview = null"
      />
    </template>

    <p v-if="parseError" class="batch-inline-error">{{ parseError }}</p>

    <!-- Dry-run preview summary -->
    <div v-if="preview" class="batch-preview-box" data-testid="batch-preview-summary">
      <div class="batch-preview-metrics">
        <div class="batch-preview-cell">
          <span class="batch-preview-label">Valid</span>
          <strong class="tabular batch-tone-ok">{{ preview.valid_count }}</strong>
        </div>
        <div class="batch-preview-cell">
          <span class="batch-preview-label">Warnings</span>
          <strong class="tabular" :class="preview.warning_count > 0 ? 'batch-tone-warn' : ''">
            {{ preview.warning_count }}
          </strong>
        </div>
        <div class="batch-preview-cell">
          <span class="batch-preview-label">Errors</span>
          <strong class="tabular" :class="preview.error_count > 0 ? 'batch-tone-err' : ''">
            {{ preview.error_count }}
          </strong>
        </div>
      </div>

      <p v-if="preview.parse_error" class="batch-inline-error" style="margin: 0; border-radius: 0">
        {{ preview.parse_error }}
      </p>

      <template v-else-if="preview.rows.length > 0">
        <div
          v-if="preview.error_count + preview.warning_count > 0"
          class="batch-preview-filter"
        >
          <button
            type="button"
            class="batch-filter-pill"
            :class="{ 'is-active': rowFilter === 'all' }"
            @click="rowFilter = 'all'"
          >
            All ({{ preview.rows.length }})
          </button>
          <button
            type="button"
            class="batch-filter-pill"
            :class="{ 'is-active': rowFilter === 'issues' }"
            @click="rowFilter = 'issues'"
          >
            Issues ({{ preview.error_count + preview.warning_count }})
          </button>
        </div>

        <div class="batch-preview-rows">
          <div
            v-for="row in displayedRows"
            :key="row.row_index"
            class="batch-preview-row"
            :class="{ 'is-invalid': !row.valid }"
          >
            <div class="batch-preview-row-head">
              <span class="mono muted tabular" style="font-size: 11px">#{{ row.row_index }}</span>
              <strong>{{ row.label }}</strong>
              <span v-if="row.performed_at" class="mono muted tabular" style="font-size: 11px">
                {{ row.performed_at.slice(0, 10) }}
              </span>
              <span class="batch-preview-status">
                <CheckCircle2 v-if="row.valid && row.warnings.length === 0" :size="12" class="batch-tone-ok" />
                <AlertTriangle v-else-if="row.valid" :size="12" class="batch-tone-warn" />
                <ShieldAlert v-else :size="12" class="batch-tone-err" />
              </span>
            </div>
            <div v-for="(err, ei) in row.errors.slice(0, 2)" :key="`e-${ei}`" class="batch-row-msg batch-tone-err">
              {{ err }}
            </div>
            <div v-for="(warn, wi) in row.warnings.slice(0, 2)" :key="`w-${wi}`" class="batch-row-msg batch-tone-warn">
              {{ warn }}
            </div>
          </div>
          <div v-if="preview.truncated" class="batch-preview-foot muted">
            Validated first 200 of {{ preview.total_rows }} rows.
          </div>
        </div>
      </template>
    </div>

    <div class="row-actions" style="gap: 8px; margin-top: 12px; justify-content: flex-end">
      <LoadingButton
        variant="secondary"
        :loading="previewing"
        :disabled="!canPreview"
        test-id="batch-preview-btn"
        @click="runPreview"
      >
        Preview &amp; Validate
      </LoadingButton>
      <LoadingButton
        variant="primary"
        :loading="importing"
        :disabled="!canImport"
        test-id="batch-import-submit-btn"
        @click="runImport"
      >
        {{
          inputMode === "file"
            ? preview && preview.valid_count > 0 && preview.error_count === 0
              ? `Import ${preview.total_rows} Verified Record${preview.total_rows === 1 ? "" : "s"}`
              : "Import Verified Records"
            : `Import ${pasteFormat.toUpperCase()} Batch`
        }}
      </LoadingButton>
    </div>
  </section>
</template>

<style scoped>
.batch-dropzone {
  border: 1px dashed var(--border-strong);
  border-radius: 10px;
  background: var(--paper-warm);
  padding: 28px 18px;
  text-align: center;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.batch-dropzone:hover,
.batch-dropzone.is-dragging {
  border-color: var(--text-primary);
  background: var(--bg-subtle);
}

.batch-drop-icon {
  color: var(--text-secondary);
}

.batch-drop-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.batch-drop-sub {
  font-size: 12px;
  max-width: 360px;
  line-height: 1.45;
}

.batch-file-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-bottom: 10px;
  margin-bottom: 10px;
  border-bottom: 1px solid var(--border-subtle);
}

.batch-file-name {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 220px;
}

.batch-mapper-wrap {
  max-height: 280px;
  overflow-y: auto;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
}

.batch-mapper-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}

.batch-mapper-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  text-align: left;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
  background: var(--paper-warm);
  padding: 7px 10px;
  border-bottom: 1px solid var(--border-subtle);
}

.batch-mapper-table td {
  padding: 6px 10px;
  border-bottom: 1px solid var(--border-subtle);
  vertical-align: middle;
}

.batch-mapper-table tr:last-child td {
  border-bottom: none;
}

.batch-col-name {
  font-weight: 500;
  color: var(--text-primary);
}

.batch-col-sample {
  font-family: var(--font-mono);
  font-size: 11.5px;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.batch-col-target {
  min-width: 170px;
}

.batch-inline-error {
  margin-top: 10px;
  padding: 8px 12px;
  border-radius: 7px;
  background: rgba(185, 28, 28, 0.05);
  border: 1px solid rgba(185, 28, 28, 0.25);
  color: #b91c1c;
  font-size: 12px;
}

.batch-preview-box {
  margin-top: 12px;
  border: 1px solid var(--border-default);
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg-surface);
}

.batch-preview-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  background: var(--paper-warm);
  border-bottom: 1px solid var(--border-subtle);
}

.batch-preview-cell {
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.batch-preview-cell + .batch-preview-cell {
  border-left: 1px solid var(--border-subtle);
}

.batch-preview-label {
  font-size: 10.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.batch-tone-ok {
  color: #047857;
}

.batch-tone-warn {
  color: #b45309;
}

.batch-tone-err {
  color: #b91c1c;
}

.batch-preview-filter {
  display: flex;
  gap: 6px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
}

.batch-filter-pill {
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 11.5px;
  cursor: pointer;
}

.batch-filter-pill.is-active {
  background: var(--text-primary);
  border-color: var(--text-primary);
  color: var(--bg-surface);
}

.batch-preview-rows {
  max-height: 210px;
  overflow-y: auto;
}

.batch-preview-row {
  padding: 7px 12px;
  font-size: 12px;
  border-bottom: 1px solid var(--border-subtle);
}

.batch-preview-row:last-child {
  border-bottom: none;
}

.batch-preview-row.is-invalid {
  background: rgba(185, 28, 28, 0.03);
}

.batch-preview-row-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.batch-preview-status {
  margin-left: auto;
  display: inline-flex;
}

.batch-row-msg {
  margin-top: 2px;
  font-size: 11.5px;
  line-height: 1.4;
}

.batch-preview-foot {
  padding: 6px 12px;
  font-size: 11.5px;
  background: var(--bg-subtle);
}
</style>
