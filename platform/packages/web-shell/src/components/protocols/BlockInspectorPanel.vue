<script setup lang="ts">
import { computed } from "vue";
import { ArrowDown, ArrowUp, Blocks, Copy, SlidersHorizontal, Trash2, X } from "@lucide/vue";
import { showTechDetails } from "../../utils/humanize.js";
import { assignedFieldIds, settingLabel, type Entry, type Guide, type PluginOption } from "../../utils/protocolBuilder.js";
import { entryHistorySetting } from "../../utils/notebookEntry.js";
import UiSelect, { type UiSelectOption } from "../UiSelect.vue";

const props = defineProps<{
  guide: Guide;
  selectedStep: Guide["steps"][number] | null;
  selectedEntry: Entry | null;
  selectedEntryIndex: number;
  historyCount: number;
  historyVersion?: string;
  pluginOption: PluginOption | null;
}>();

const historySetting = computed(() => {
  const entry = props.selectedEntry;
  if (!entry || assignedFieldIds(props.guide).has(entry.id)) return null;
  return entryHistorySetting(entry);
});

function setHistory(enabled: boolean) {
  const entry = props.selectedEntry;
  if (!entry || historySetting.value === null) return;
  entry.extraParams = { ...entry.extraParams, recent_values: enabled };
}

const emit = defineEmits<{
  (e: "deselect"): void;
  (e: "closeOutline"): void;
  (e: "jumpStep", stepId: string): void;
  (e: "move", delta: -1 | 1): void;
  (e: "duplicate"): void;
  (e: "remove"): void;
}>();

const ENTRY_TYPE_OPTIONS: UiSelectOption[] = [
  { value: "string", label: "Text (Single-line)" },
  { value: "textarea", label: "Long Text (Multi-line Notes)" },
  { value: "decimal", label: "Number (Decimal)" },
  { value: "integer", label: "Whole Number" },
  { value: "enum", label: "Dropdown (Choices)" },
  { value: "boolean", label: "Yes / No" },
  { value: "datetime", label: "Date & Time" },
  { value: "table", label: "Repeatable Table" },
  { value: "check", label: "QC Check" },
  { value: "file", label: "File or Image Upload" },
  { value: "record_ref", label: "Record Reference" },
  { value: "entity_ref", label: "Entity Reference" },
];

const FILE_ACCEPT_PRESETS: Array<{ value: string; label: string; mimes?: string[] }> = [
  { value: "any", label: "All Files (Images, CSV, FASTA, PDF…)" },
  {
    value: "images",
    label: "Images & Figures Only (PNG, JPEG, WebP, SVG)",
    mimes: ["image/png", "image/jpeg", "image/webp", "image/svg+xml", "image/gif"],
  },
  {
    value: "tabular",
    label: "Tables & Structured Data (CSV, TSV, JSON)",
    mimes: ["text/csv", "text/tab-separated-values", "application/json", "text/plain"],
  },
  {
    value: "docs",
    label: "Documents & Text (PDF, Markdown, Plain Text)",
    mimes: ["application/pdf", "text/markdown", "text/plain"],
  },
];

function currentFileAcceptPreset(entry: Entry): string {
  const acc = entry.extraParams?.accept;
  if (!Array.isArray(acc) || acc.length === 0) return "any";
  const key = [...acc].map(String).sort().join(",");
  for (const p of FILE_ACCEPT_PRESETS) {
    if (p.mimes && [...p.mimes].sort().join(",") === key) return p.value;
  }
  if (acc.every((m) => String(m).startsWith("image/"))) return "images";
  return "any";
}

function updateFileAcceptPreset(presetKey: string) {
  if (!props.selectedEntry) return;
  const matched = FILE_ACCEPT_PRESETS.find((p) => p.value === presetKey);
  const nextExtra = { ...(props.selectedEntry.extraParams ?? {}) };
  if (matched?.mimes) {
    nextExtra.accept = [...matched.mimes];
  } else {
    delete nextExtra.accept;
  }
  props.selectedEntry.extraParams = Object.keys(nextExtra).length > 0 ? nextExtra : undefined;
}

const SPAN_CHOICES: Array<{ label: string; value: Entry["span"] }> = [
  { label: "Auto", value: undefined },
  { label: "1/3", value: 4 },
  { label: "1/2", value: 6 },
  { label: "Full", value: 12 },
];

function updateEnumOptions(raw: string) {
  if (!props.selectedEntry) return;
  props.selectedEntry.options = raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function addTableColumn() {
  if (!props.selectedEntry) return;
  const cols = props.selectedEntry.columns ?? (props.selectedEntry.columns = []);
  const n = cols.length + 1;
  cols.push({
    id: `col_${n}`,
    label: `Column ${n}`,
    type: "string",
    required: true,
  });
}

function removeTableColumn(colIdx: number) {
  if (!props.selectedEntry?.columns || props.selectedEntry.columns.length <= 1) return;
  props.selectedEntry.columns.splice(colIdx, 1);
}

function settingOptionsFor(choices?: (string | number | boolean)[]): UiSelectOption[] {
  const list = choices ?? [true, false];
  return [
    { value: "", label: "Default" },
    ...list.map((value) => ({
      value: String(value),
      label: value === true ? "Yes" : value === false ? "No" : String(value).replaceAll("_", " "),
    })),
  ];
}

function parseSettingValue(
  raw: string | number,
  choices: (string | number | boolean)[] = [true, false],
): string | boolean | number {
  const s = String(raw);
  if (s === "") return "";
  return choices.find((c) => String(c) === s) ?? s;
}

function setSetting(key: string, value: string | boolean | number) {
  if (!props.selectedEntry?.plugin) return;
  if (value === "") delete props.selectedEntry.plugin.params[key];
  else props.selectedEntry.plugin.params[key] = value;
}

function totalFields() {
  return props.guide.steps.reduce((acc, s) => acc + s.entries.filter((e) => e.type !== "check").length, 0);
}

function totalChecks() {
  return props.guide.steps.reduce((acc, s) => acc + s.entries.filter((e) => e.type === "check").length, 0);
}
</script>

<template>
  <aside
    class="inspector-shell"
    :class="{ 'is-quiet-outline': !(selectedEntry && selectedStep) }"
    data-testid="block-inspector"
  >
    <template v-if="selectedEntry && selectedStep">
      <div class="inspector-head">
        <div class="inspector-head-title">
          <Blocks v-if="selectedEntry.plugin" :size="14" />
          <SlidersHorizontal v-else :size="14" />
          <strong>Block Properties</strong>
        </div>
        <button type="button" class="icon-btn" title="Close properties" @click="emit('deselect')">
          <X :size="14" />
        </button>
      </div>

      <div class="inspector-body">
        <div v-if="selectedEntry.plugin" class="inspector-plugin-banner">
          <div class="inspector-plugin-name">{{ pluginOption?.title ?? selectedEntry.plugin.uri }}</div>
          <div class="muted" style="font-size: 11.5px">
            {{ pluginOption?.provider || "Plugin Component" }}
            <template v-if="showTechDetails"> · {{ selectedEntry.plugin.uri }}</template>
          </div>
        </div>

        <label v-if="selectedEntry.plugin?.kind !== 'block'" class="insp-field">
          <span>Field Label</span>
          <textarea
            v-model="selectedEntry.label"
            class="textarea"
            rows="2"
            style="min-height: 54px; resize: vertical"
            :placeholder="selectedEntry.type === 'check' ? 'Verification prompt…' : 'Display title…'"
            @keydown.enter.prevent
          />
        </label>

        <div v-if="!selectedEntry.plugin" class="insp-field">
          <span>Field Type</span>
          <UiSelect
            :model-value="selectedEntry.type"
            :options="ENTRY_TYPE_OPTIONS"
            size="sm"
            aria-label="Field type"
            @update:model-value="(v) => (selectedEntry!.type = v as Entry['type'])"
          />
        </div>

        <label
          v-if="!selectedEntry.plugin && (selectedEntry.type === 'decimal' || selectedEntry.type === 'integer')"
          class="insp-field"
        >
          <span>Measurement Unit</span>
          <input v-model="selectedEntry.unit" class="input" type="text" placeholder="e.g. ng/uL, °C, mL" />
        </label>

        <div v-if="!selectedEntry.plugin && selectedEntry.type === 'file'" class="insp-field">
          <span>Accepted File Formats</span>
          <UiSelect
            :model-value="currentFileAcceptPreset(selectedEntry)"
            :options="FILE_ACCEPT_PRESETS.map((p) => ({ value: p.value, label: p.label }))"
            size="sm"
            aria-label="Accepted file formats"
            @update:model-value="(v) => updateFileAcceptPreset(String(v))"
          />
        </div>

        <label v-if="!selectedEntry.plugin && selectedEntry.type === 'enum'" class="insp-field">
          <span>Dropdown Choices (one per line)</span>
          <textarea
            class="textarea"
            rows="4"
            :value="(selectedEntry.options ?? []).join('\n')"
            placeholder="Option 1&#10;Option 2"
            @input="updateEnumOptions(($event.target as HTMLTextAreaElement).value)"
          />
        </label>

        <div v-if="!selectedEntry.plugin && selectedEntry.type === 'table'" class="insp-params">
          <div class="row-actions" style="justify-content: space-between">
            <span class="insp-section-label">Table Columns</span>
            <button type="button" class="btn btn-secondary btn-sm" @click="addTableColumn">+ Column</button>
          </div>
          <div v-for="(col, cIdx) in selectedEntry.columns ?? []" :key="col.id" class="row-actions" style="gap: 6px">
            <input v-model="col.label" class="input" type="text" placeholder="Column label" style="flex: 1" />
            <button
              type="button"
              class="icon-btn"
              title="Remove column"
              :disabled="(selectedEntry.columns?.length ?? 0) <= 1"
              @click="removeTableColumn(cIdx)"
            >
              <X :size="13" />
            </button>
          </div>
        </div>

        <div
          v-if="selectedEntry.type !== 'check' && selectedEntry.type !== 'table' && selectedEntry.plugin?.kind !== 'block'"
          class="insp-field"
        >
          <span>Canvas Column Width</span>
          <div class="span-seg" role="group" aria-label="Column width">
            <button
              v-for="opt in SPAN_CHOICES"
              :key="opt.label"
              type="button"
              class="span-seg-btn"
              :class="{ active: selectedEntry.span === opt.value }"
              :data-testid="`inspector-span-${opt.label.toLowerCase()}`"
              @click="selectedEntry.span = opt.value"
            >
              {{ opt.label }}
            </button>
          </div>
          <small class="muted">Auto places wide widgets on full rows and pairs compact inputs.</small>
        </div>

        <label v-if="historySetting !== null" class="insp-toggle">
          <input type="checkbox" :checked="historySetting" aria-label="Suggest recent values"
            @change="setHistory(($event.target as HTMLInputElement).checked)" />
          <div>
            <strong>Suggest recent values</strong>
            <small v-if="historySetting && historyCount" class="muted">
              {{ historyCount }} {{ historyCount === 1 ? 'value' : 'values' }} from verified runs
              <template v-if="historyVersion"> in v{{ historyVersion }}</template>
            </small>
            <small v-else class="muted">Offer up to 8 values from verified runs in this project.</small>
          </div>
        </label>

        <label v-if="selectedEntry.plugin?.kind !== 'block'" class="insp-toggle">
          <input v-model="selectedEntry.required" type="checkbox" />
          <div>
            <strong>Required before commit</strong>
            <small class="muted">Flagged in Run Readiness until completed</small>
          </div>
        </label>

        <div
          v-if="selectedEntry.plugin && Object.keys(pluginOption?.schema.properties ?? {}).length > 0"
          class="insp-params"
        >
          <div class="insp-section-label">Component Settings</div>
          <div
            v-for="(prop, key) in pluginOption?.schema.properties"
            :key="key"
            class="insp-field"
          >
            <span>{{ prop.title || settingLabel(String(key)) }}</span>
            <UiSelect
              v-if="prop.enum || prop.type === 'boolean'"
              :model-value="String(selectedEntry.plugin.params[key] ?? '')"
              :options="settingOptionsFor(prop.enum)"
              size="sm"
              :aria-label="prop.title || settingLabel(String(key))"
              @update:model-value="(val) => setSetting(String(key), parseSettingValue(val, prop.enum))"
            />
            <input
              v-else-if="prop.type === 'number' || prop.type === 'integer'"
              class="input"
              type="number"
              :min="prop.minimum"
              :max="prop.maximum"
              :step="prop.type === 'integer' ? 1 : 'any'"
              :value="selectedEntry.plugin.params[key]"
              placeholder="Default"
              @input="
                setSetting(
                  String(key),
                  ($event.target as HTMLInputElement).value === ''
                    ? ''
                    : ($event.target as HTMLInputElement).valueAsNumber,
                )
              "
            />
            <textarea
              v-else-if="prop.format === 'multiline'"
              class="textarea"
              rows="3"
              :value="String(selectedEntry.plugin.params[key] ?? '')"
              placeholder="One item per line"
              @input="setSetting(String(key), ($event.target as HTMLTextAreaElement).value)"
            />
            <input
              v-else-if="prop.type === 'string'"
              class="input"
              :value="selectedEntry.plugin.params[key]"
              placeholder="Default"
              @input="setSetting(String(key), ($event.target as HTMLInputElement).value)"
            />
          </div>
        </div>
      </div>

      <footer class="inspector-foot">
        <div class="row-actions" style="gap: 4px">
          <button
            type="button"
            class="icon-btn"
            title="Move earlier"
            :disabled="selectedEntryIndex <= 0"
            @click="emit('move', -1)"
          >
            <ArrowUp :size="14" />
          </button>
          <button
            type="button"
            class="icon-btn"
            title="Move later"
            :disabled="selectedEntryIndex >= selectedStep.entries.length - 1"
            @click="emit('move', 1)"
          >
            <ArrowDown :size="14" />
          </button>
          <button type="button" class="icon-btn" title="Duplicate block" @click="emit('duplicate')">
            <Copy :size="14" />
          </button>
        </div>
        <button type="button" class="btn btn-danger btn-sm" @click="emit('remove')">
          <Trash2 :size="13" />
          <span>Remove</span>
        </button>
      </footer>
    </template>

    <!-- Quiet Tufte Margin Outline (zero heavy card box when resting on desktop margin) -->
    <div v-else class="outline-rail">
      <div class="outline-head">
        <span class="outline-eyebrow">OUTLINE</span>
        <button
          type="button"
          class="icon-btn outline-close-btn"
          title="Close outline"
          @click="emit('closeOutline')"
        >
          <X :size="13" />
        </button>
      </div>

      <div class="outline-telemetry tabular">
        <span><strong>{{ guide.steps.length }}</strong> step{{ guide.steps.length === 1 ? "" : "s" }}</span>
        <span class="muted" aria-hidden="true">·</span>
        <span><strong>{{ totalFields() }}</strong> field{{ totalFields() === 1 ? "" : "s" }}</span>
        <span class="muted" aria-hidden="true">·</span>
        <span><strong>{{ totalChecks() }}</strong> check{{ totalChecks() === 1 ? "" : "s" }}</span>
        <template v-if="(guide.assignerBlocks?.length ?? 0) > 0">
          <span class="muted" aria-hidden="true">·</span>
          <span><strong>{{ guide.assignerBlocks!.length }}</strong> formula{{ guide.assignerBlocks!.length === 1 ? "" : "s" }}</span>
        </template>
      </div>

      <nav class="outline-nav" aria-label="Protocol steps">
        <button
          v-for="(st, idx) in guide.steps"
          :key="st.id"
          type="button"
          class="outline-step-btn"
          @click="emit('jumpStep', st.id)"
        >
          <span class="mono muted tabular outline-idx">{{ String(idx + 1).padStart(2, "0") }}</span>
          <span class="outline-name">{{ st.title.trim() || `Step ${idx + 1}` }}</span>
          <span class="muted tabular outline-cnt">{{ st.entries.length }}</span>
        </button>
      </nav>

      <p class="outline-hint muted">
        Click a label to edit field settings. Try values in the inputs without saving them to the protocol.
      </p>
    </div>
  </aside>
</template>

<style scoped>
.inspector-shell {
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.inspector-shell.is-quiet-outline {
  background: transparent;
  border: 0;
  border-left: 1px solid var(--border-subtle);
  border-radius: 0;
  box-shadow: none;
  padding-left: 16px;
}

.inspector-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 11px 14px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--paper-warm);
}
.inspector-head-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
}
.inspector-body {
  padding: 13px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: calc(100vh - 220px);
  overflow-y: auto;
}
.inspector-plugin-banner {
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}
.inspector-plugin-name {
  font-size: 13px;
  font-weight: 620;
}
.insp-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}
.insp-field small {
  font-weight: 400;
  font-size: 11px;
}
.span-seg {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 3px;
  padding: 3px;
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}
.span-seg-btn {
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 11.5px;
  font-weight: 560;
  padding: 5px 4px;
  border-radius: 6px;
  cursor: pointer;
}
.span-seg-btn.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  font-weight: 640;
  box-shadow: var(--shadow-sm);
}
.insp-toggle {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 9px 10px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--paper-warm);
  cursor: pointer;
}
.insp-toggle input {
  margin-top: 2px;
  accent-color: var(--accent);
}
.insp-toggle strong {
  display: block;
  font-size: 12.5px;
}
.insp-toggle small {
  font-size: 11px;
}
.insp-params {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}
.insp-section-label {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.inspector-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-top: 1px solid var(--border-subtle);
  background: var(--paper-warm);
}

/* Quiet Tufte Margin Outline styles */
.outline-rail {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.outline-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.outline-eyebrow {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--text-muted);
}
.outline-close-btn {
  display: none;
}
.outline-telemetry {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  font-size: 12px;
  color: var(--text-secondary);
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border-subtle);
}
.outline-telemetry strong {
  color: var(--text-primary);
  font-weight: 640;
}
.outline-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.outline-step-btn {
  appearance: none;
  border: 0;
  background: transparent;
  width: 100%;
  text-align: left;
  font: inherit;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 8px;
  margin: 0 -8px;
  border-radius: 7px;
  cursor: pointer;
  color: var(--text-secondary);
  transition: background-color 120ms ease, color 120ms ease;
}
.outline-step-btn:hover {
  background: var(--paper-anodized);
  color: var(--text-primary);
}
.outline-idx {
  font-size: 11px;
  margin-top: 2px;
  flex-shrink: 0;
}
.outline-name {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.outline-cnt {
  font-size: 11px;
  margin-top: 2px;
  flex-shrink: 0;
}
.outline-hint {
  font-size: 11.5px;
  line-height: 1.5;
  margin: 4px 0 0;
}

@container author-stage (max-width: 940px) {
  .inspector-shell.is-quiet-outline {
    background: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);
    padding: 12px 14px;
  }
  .outline-close-btn {
    display: inline-flex;
  }
}

@media (max-width: 980px) {
  .inspector-shell.is-quiet-outline {
    background: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);
    padding: 12px 14px;
  }
  .outline-close-btn {
    display: inline-flex;
  }
}
</style>
