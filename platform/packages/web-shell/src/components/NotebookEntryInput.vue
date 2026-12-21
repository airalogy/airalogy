<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { History, Minus, Plus } from "@lucide/vue";
import { choiceFilter, choiceMenuWidth, mountFloatingPopover } from "@airalogy/plugin-sdk-web";
import { isScalarOrObjectValidForCommit } from "../composables/useRecordValidation.js";
import { isNumeric, type EntryRow, type EntryPaste } from "../utils/notebookEntry.js";

const props = defineProps<{
  row: EntryRow;
  inputId: string;
  formData: Record<string, unknown>;
  recentValues?: Map<string, string[]>;
  showHistory?: boolean;
  historyVersion?: string;
  placeholder: string;
}>();
const emit = defineEmits<{
  (e: "inlineInput", id: string, rawVal: string, typeUri: string): void;
  (e: "pasteValues", paste: EntryPaste): void;
}>();

const input = ref<HTMLInputElement>();
const openId = ref("");
const filter = ref("");
const activeIndex = ref(-1);
const hasHistory = computed(() => Boolean(props.recentValues?.get(props.row.id)?.length));
const emptyHistory = computed(() => props.showHistory && !hasHistory.value);
const menuVisible = computed(() => openId.value === props.row.id && (recent.value.length > 0 || emptyHistory.value));
const menu = ref<HTMLElement>();
function setMenu(el: unknown) {
  menu.value = el instanceof HTMLElement ? el : undefined;
}
function toggleHistory(row: EntryRow) {
  if (menuVisible.value) {
    openId.value = "";
    return;
  }
  input.value?.focus();
  if (emptyHistory.value) openId.value = row.id;
  else openHistory(row);
}
const recent = computed(() => {
  const choices = props.recentValues?.get(openId.value) ?? [];
  const match = choiceFilter(filter.value);
  return choices.filter((s) => match(s));
});

function change(row: EntryRow, raw: string) {
  emit("inlineInput", row.id, raw, row.field.type_uri);
}

function openHistory(row: EntryRow, query = "") {
  if (!hasHistory.value) return;
  openId.value = row.id;
  filter.value = query;
  activeIndex.value = -1;
}

watch(() => props.recentValues?.get(props.row.id), (values, previous) => {
  openId.value = "";
  activeIndex.value = -1;
  if (!previous?.length && values?.length && input.value === document.activeElement) {
    openHistory(props.row, input.value.value);
  }
});

const historyWidth = computed(() => choiceMenuWidth(
  (props.recentValues?.get(props.row.id) ?? []).map((label) => ({ label })), 224,
));

watch(menu, (panel, _, onCleanup) => {
  const anchor = input.value?.parentElement;
  if (!anchor || !panel) return;
  const handle = mountFloatingPopover(anchor, panel, {
    host: anchor, minWidth: () => historyWidth.value, maxWidth: 424, align: "right",
  });
  onCleanup(handle.close);
}, { flush: "post" });

function useRecent(row: EntryRow, value: string) {
  change(row, value);
  openId.value = "";
}

function onInput(row: EntryRow, e: Event) {
  const value = (e.target as HTMLInputElement).value;
  change(row, value);
  openHistory(row, value);
}

function onKey(row: EntryRow, e: KeyboardEvent) {
  if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "Escape" && openId.value) {
    openId.value = "";
    e.stopPropagation();
    return;
  }
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && hasHistory.value && (!isNumeric(row) || menuVisible.value)) {
    e.preventDefault();
    if (openId.value !== row.id) openHistory(row);
    if (!recent.value.length) return;
    const count = recent.value.length;
    const next = activeIndex.value + (e.key === "ArrowDown" ? 1 : -1);
    activeIndex.value = next < 0 ? count - 1 : next % count;
    void nextTick(() => menu.value?.querySelectorAll("button")[activeIndex.value]?.scrollIntoView?.({ block: "nearest" }));
    return;
  }
  if (e.key !== "Enter") return;
  e.preventDefault();
  e.stopPropagation();
  const pick = recent.value[activeIndex.value];
  if (openId.value === row.id && pick && !e.shiftKey) useRecent(row, pick);
  openId.value = "";
  const group = input.value?.closest("[data-entry-group]");
  const inputs = Array.from(group?.querySelectorAll<HTMLInputElement>("[data-entry]") ?? []);
  const index = inputs.indexOf(e.target as HTMLInputElement);
  const next = inputs[index + (e.shiftKey ? -1 : 1)];
  if (next) { next.focus(); next.select(); }
}

function stepValue(row: EntryRow, offset: number) {
  const current = props.formData[row.id];
  if (current == null && offset < 0) return null;
  const value = Number(current ?? 0) + offset;
  return Number.isSafeInteger(value) && isScalarOrObjectValidForCommit(row.field, value) ? value : null;
}

function step(row: EntryRow, offset: number) {
  const value = stepValue(row, offset);
  if (value !== null) change(row, String(value));
}

function canEnterZero(row: EntryRow) {
  return props.formData[row.id] == null && isScalarOrObjectValidForCommit(row.field, 0);
}

function onPaste(row: EntryRow, e: ClipboardEvent) {
  const text = e.clipboardData?.getData("text/plain") ?? "";
  if (!/[\t\n\r]/.test(text.replace(/\r?\n$/, ""))) return;
  e.preventDefault();
  emit("pasteValues", { id: row.id, text });
}

</script>

<template>
  <div class="entry-control" :class="{ numeric: isNumeric(row) }" :data-field-id="row.id">
    <button v-if="row.kind === 'integer' && canEnterZero(row)" type="button"
      class="step zero" :aria-label="'Set ' + row.label + ' to zero'" title="Enter zero"
      @click="change(row, '0')">0</button>
    <button v-else-if="row.kind === 'integer'" type="button" class="step" :aria-label="'Decrease ' + row.label"
      :disabled="stepValue(row, -1) == null" @click="step(row, -1)">
      <Minus :size="15" />
    </button>
    <input
      ref="input" :id="inputId" :data-entry="row.id" :data-testid="'inline-var-' + row.id"
      :type="row.field.security?.redact_external ? 'password' : isNumeric(row) ? 'number' : 'text'"
      :inputmode="row.kind === 'integer' ? 'numeric' : row.kind === 'decimal' ? 'decimal' : undefined"
      :step="row.kind === 'integer' ? '1' : 'any'"
      :min="row.field.params?.min" :max="row.field.params?.max"
      :value="formData[row.id] ?? ''"
      :title="row.kind === 'text' && recentValues?.has(row.id) ? String(formData[row.id] ?? '') : undefined"
      :placeholder="placeholder"
      :aria-label="row.label" :aria-required="Boolean(row.field.required)"
      :role="hasHistory ? 'combobox' : undefined"
      :aria-expanded="hasHistory ? menuVisible : undefined"
      :aria-controls="openId === row.id && recent.length ? inputId + '-options' : undefined"
      :aria-activedescendant="openId === row.id && activeIndex >= 0 ? inputId + '-opt-' + activeIndex : undefined"
      autocomplete="off"
      @input="onInput(row, $event)" @focus="openHistory(row)" @click="openHistory(row)"
      @blur="openId = ''" @keydown="onKey(row, $event)" @paste="isNumeric(row) && onPaste(row, $event)"
    />
    <span v-if="row.field.params?.unit" class="entry-unit">{{ row.field.params.unit }}</span>
    <button v-if="row.kind === 'integer'" type="button" class="step" :aria-label="'Increase ' + row.label"
      :disabled="stepValue(row, 1) == null" @click="step(row, 1)">
      <Plus :size="15" />
    </button>
    <button v-if="hasHistory || showHistory" type="button" class="history" :tabindex="hasHistory ? -1 : 0"
      :aria-label="'Recent values for ' + row.label" title="Recent values" @mousedown.prevent
      @click="toggleHistory(row)">
      <History :size="15" />
    </button>
    <div v-if="menuVisible" :id="inputId + '-options'"
      :ref="setMenu" :role="emptyHistory ? 'status' : 'listbox'" class="recent-options" aria-label="Recent values" @mousedown.prevent>
      <div class="recent-heading">
        Recent values<template v-if="historyVersion"> · v{{ historyVersion }}</template>
      </div>
      <div v-if="emptyHistory" class="recent-empty">No verified values yet for this field.</div>
      <button v-for="(value, i) in recent" :id="inputId + '-opt-' + i" :key="value" type="button"
        role="option" tabindex="-1" :aria-selected="activeIndex === i" @click="useRecent(row, value)">
        {{ value }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.entry-control {
  display: flex;
  align-items: center;
  min-width: 0;
  height: 36px;
  border-radius: var(--radius-control);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
}
.entry-control:focus-within {
  border-color: var(--text-primary);
  box-shadow: 0 0 0 3px var(--paper-anodized);
}
.entry-control input {
  border: none;
  background: transparent;
  outline: none;
  width: 100%;
  min-width: 0;
  height: 100%;
  padding: 0 10px;
  font: inherit;
  box-shadow: none;
  color: inherit;
}
.numeric input {
  appearance: textfield;
  text-align: center;
  font-variant-numeric: tabular-nums;
  font-weight: 570;
  font-size: 14px;
}
.numeric input::-webkit-inner-spin-button, .numeric input::-webkit-outer-spin-button { appearance: none; }
.entry-unit { padding-right: 8px; color: var(--text-secondary); white-space: nowrap; }
.entry-control button {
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
.entry-control .step, .entry-control .history {
  flex: 0 0 34px;
  height: 100%;
  border-radius: var(--radius-control);
}
.entry-control button:disabled { opacity: .34; cursor: default; }
.entry-control .zero { color: var(--text-muted); font-variant-numeric: tabular-nums; }
.entry-control button:enabled:hover, .recent-options button[aria-selected=true] {
  background: var(--paper-anodized);
  color: var(--text-primary);
}
.recent-options {
  position: fixed;
  inset: auto;
  margin: 0;
  padding: 4px;
  max-height: min(260px, 45dvh, var(--asdk-available-height, 100dvh));
  overscroll-behavior: contain;
  overflow-y: auto;
  color: var(--text-primary);
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-popover);
  box-shadow: var(--shadow-md);
}
.recent-heading { font-size: 11.5px; padding: 5px 9px; color: var(--text-muted); }
.recent-empty { font-size: 12px; padding: 4px 9px 8px; color: var(--text-secondary); }
.recent-options button {
  width: 100%;
  min-height: 36px;
  white-space: normal;
  justify-content: flex-start;
  color: inherit;
  text-align: left;
  overflow-wrap: anywhere;
  padding: 8px 9px;
  border-radius: 7px;
}
@media (pointer: coarse) {
  .recent-options button { min-height: 44px; }
}
</style>
