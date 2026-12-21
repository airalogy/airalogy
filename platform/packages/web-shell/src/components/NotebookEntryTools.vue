<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { ClipboardPaste, X } from "@lucide/vue";
import { isNumeric, previewNumbers, type EntryPaste, type EntryRow } from "../utils/notebookEntry.js";

const props = defineProps<{
  rows: EntryRow[];
  index: number;
  formData: Record<string, unknown>;
}>();
const paste = defineModel<EntryPaste | null>({ required: true });
const emit = defineEmits<{
  (e: "inlineInput", id: string, rawVal: string, typeUri: string): void;
}>();
const area = ref<HTMLTextAreaElement>();
const row = computed(() => props.rows[props.index]!);
const active = computed(() => paste.value?.id === row.value.id);
const targets = computed(() => {
  const result: EntryRow[] = [];
  for (const field of props.rows.slice(props.index)) {
    if (!isNumeric(field)) break;
    result.push(field);
  }
  return result;
});
const canPaste = computed(() => {
  const previous = props.rows[props.index - 1];
  const next = props.rows[props.index + 1];
  return (!previous || !isNumeric(previous)) && next && isNumeric(next);
});
const preview = computed(() =>
  active.value && paste.value?.text ? previewNumbers(targets.value, paste.value.text) : null,
);

watch(area, (el) => el?.focus(), { flush: "post" });

function closePaste() {
  const group = area.value?.closest("[data-entry-group]");
  const id = row.value.id;
  paste.value = null;
  void nextTick(() => group?.querySelector<HTMLInputElement>('[data-entry="' + CSS.escape(id) + '"]')?.focus());
}

function applyPaste() {
  const changes = preview.value?.changes;
  if (!changes) return;
  for (const { row, value } of changes) emit("inlineInput", row.id, String(value), row.field.type_uri);
  closePaste();
}
</script>

<template>
  <div v-if="canPaste && !paste" class="entry-tools">
    <span>Enter to advance</span>
    <button type="button" @click="paste = { id: row.id, text: '' }"><ClipboardPaste :size="14" /> Paste values</button>
  </div>
  <div v-else-if="active && paste" class="paste-panel" @keydown.stop @keydown.esc="closePaste">
    <div class="entry-tools">
      <strong>Paste a row or column</strong>
      <button type="button" aria-label="Cancel paste" @click="closePaste"><X :size="16" /></button>
    </div>
    <textarea
      ref="area" v-model="paste.text" rows="2" aria-label="Paste values"
      placeholder="Paste cells from a spreadsheet, or put one number per line"
    />
    <p v-if="preview?.error" role="alert">{{ preview.error }}</p>
    <div v-for="change in preview?.changes" :key="change.row.id" class="paste-review">
      <span>{{ change.row.label }}</span>
      <s v-if="formData[change.row.id] != null">{{ formData[change.row.id] }}</s>
      <strong>{{ change.value }}</strong>
    </div>
    <div class="paste-actions">
      <button type="button" class="btn btn-sm" @click="closePaste">Cancel</button>
      <button type="button" class="btn btn-primary btn-sm" :disabled="!preview?.changes?.length" @click="applyPaste">
        Apply{{ preview?.changes?.length ? ' (' + preview.changes.length + ')' : '' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.entry-tools button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: transparent;
  border: 0;
  color: var(--text-secondary);
  font: inherit;
  cursor: pointer;
}
.entry-tools, .paste-actions, .paste-review {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
}
.entry-tools { font-size: 12px; color: var(--text-muted); }
.entry-tools button { padding: 6px; font-weight: 530; color: var(--accent-teal); border-radius: 6px; }
.entry-tools button:hover { background: var(--paper-anodized); }
.paste-panel {
  display: grid;
  gap: 8px;
  padding: 12px;
  background: var(--paper-warm);
  border-radius: var(--radius-control);
  border: 1px solid var(--border-subtle);
}
.paste-panel textarea { width: 100%; padding: 8px; font: inherit; resize: vertical; }
.paste-panel p { color: var(--danger); margin: 0; }
.paste-review { font-variant-numeric: tabular-nums; }
.paste-review span { margin-right: auto; overflow-wrap: anywhere; }
.paste-review s { color: var(--text-secondary); }
.paste-actions { justify-content: flex-end; }
.entry-tools, .paste-panel { grid-column: 1 / -1; min-width: 0; }
</style>
