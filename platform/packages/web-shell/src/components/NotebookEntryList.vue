<script setup lang="ts">
import { ref, useId, watch } from "vue";
import { isNumeric, type EntryGroup, type EntryPaste, type EntryRow } from "../utils/notebookEntry.js";
import NotebookEntryInput from "./NotebookEntryInput.vue";
import NotebookEntryTools from "./NotebookEntryTools.vue";
import RichSpans from "./RichSpans.vue";

const props = defineProps<{
  group: EntryGroup;
  formData: Record<string, unknown>;
  recentValues?: Map<string, string[]>;
  fieldPlaceholder: (id: string) => string;
}>();
const emit = defineEmits<{
  (e: "inlineInput", id: string, rawVal: string, typeUri: string): void;
}>();

const uid = useId();
const paste = ref<EntryPaste | null>(null);
watch(() => props.group, () => { paste.value = null; });

function placeholderFor(row: EntryRow) {
  const value = props.fieldPlaceholder(row.id);
  return isNumeric(row) && ["0", "0.00"].includes(value) ? "—" : value;
}

function change(id: string, rawVal: string, typeUri: string) {
  emit("inlineInput", id, rawVal, typeUri);
}
</script>

<template>
  <p v-if="group.intro.length" class="eln-paragraph"><RichSpans :spans="group.intro" /></p>
  <div data-entry-group class="entry-list">
    <template v-for="(row, index) in group.rows" :key="row.id">
      <NotebookEntryTools v-if="isNumeric(row)" v-model="paste" :rows="group.rows"
        :index="index" :form-data="formData" @inline-input="change" />
      <div class="entry-row" :data-follow-ref="'field:' + row.id" :data-follow-label="row.label">
        <label :for="uid + '-' + row.id">
          {{ row.label }}
          <span v-if="row.hint">{{ row.hint }}</span>
        </label>
        <div v-if="row.kind === 'inline'" class="entry-result">
          <slot :row="row" />
        </div>
        <NotebookEntryInput v-else :input-id="uid + '-' + row.id" :row="row" :form-data="formData"
          :recent-values="recentValues" :placeholder="placeholderFor(row)"
          @inline-input="change" @paste-values="paste = $event" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.entry-list {
  container: entry / inline-size;
  margin: 10px 0 18px;
  font-size: 13px;
  color: var(--text-primary);
}
.entry-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(190px, 49%);
  align-items: center;
  gap: 6px 16px;
  padding: 9px 0;
  border-bottom: 1px solid var(--border-subtle);
}
.entry-row:last-child { border: 0; }
.entry-row label {
  line-height: 1.5;
  font-weight: 550;
  overflow-wrap: anywhere;
}
.entry-row label span {
  display: block;
  font-size: 12px;
  font-weight: 400;
  color: var(--text-muted);
}
.entry-result { min-width: 0; overflow-wrap: anywhere; }
.entry-result :deep(.eln-inline-var) { margin: 0; font-size: 12px; }
@container entry (max-width: 380px) {
  .entry-row { grid-template-columns: minmax(0, 1fr); }
  .entry-row label span { display: inline; margin-left: 6px; }
}
</style>
