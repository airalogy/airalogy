<script setup lang="ts">
import { computed, ref } from "vue";
import { X } from "@lucide/vue";
import type { WorldTime } from "@airalogy/spec";
import { useLanguage } from "../composables/useLanguage.js";
import SegmentedTabs from "./motion/SegmentedTabs.vue";

const props = defineProps<{ time?: WorldTime }>();
const emit = defineEmits<{ jump: [date: Date, clock: WorldTime["clock"]] }>();
const lang = useLanguage();
const t = (en: string, zh: string) => (lang.value.preferences.ui === "zh-CN" ? zh : en);
const dialog = ref<HTMLDialogElement>();
const clock = ref<WorldTime["clock"]>(props.time?.clock ?? "effective");
const stamp = (date: string) => date.replace(/Z$/, "").replace(/\.000$/, "");
const max = ref(stamp(new Date().toISOString()));
const input = ref(stamp(props.time?.until ?? max.value));
const invalid = ref(false);
const clocks = computed(() => [
  { id: "effective", label: t("Occurred", "发生时间") },
  { id: "recorded", label: t("Recorded", "入库时间") },
]);
function open() {
  max.value = stamp(new Date().toISOString());
  input.value = stamp(props.time?.until ?? max.value);
  clock.value = props.time?.clock ?? "effective";
  invalid.value = false;
  dialog.value?.showModal();
}
function submit() {
  const date = new Date(input.value + "Z");
  invalid.value = !Number.isFinite(date.getTime()) || date.getTime() > Date.now();
  if (invalid.value) return;
  dialog.value?.close();
  emit("jump", date, clock.value);
}
defineExpose({ open });
</script>

<template>
  <dialog ref="dialog" aria-labelledby="choose-instant" @click.self="dialog?.close()">
    <form novalidate @submit.prevent="submit">
      <header>
        <h2 id="choose-instant">{{ t("Choose a time", "选择时刻") }}</h2>
        <button type="button" class="icon-btn" :aria-label="t('Close', '关闭')" @click="dialog?.close()">
          <X :size="16" />
        </button>
      </header>
      <SegmentedTabs
        :model-value="clock"
        :tabs="clocks"
        layout-id="workspace-clock"
        @update:model-value="clock = $event === 'effective' ? 'effective' : 'recorded'"
      />
      <p>
        {{
          clock === "effective"
            ? t(
                "Include work that happened by this time, even if logged later.",
                "按实际发生的时间回看，包含后来补录的工作。",
              )
            : t("Show only what had already been saved by this time.", "只展示这个时刻平台已经保存的内容。")
        }}
      </p>
      <label
        >{{ t("Workspace time (UTC)", "工作区时间（UTC）") }}
        <input
          type="datetime-local"
          v-model="input"
          step="0.001"
          :max="max"
          required
          :aria-invalid="invalid"
          @input="invalid = false"
        />
      </label>
      <p v-if="invalid" role="alert">{{ t("Choose a valid time in the past.", "请选择有效的过去时刻。") }}</p>
      <p v-if="time" class="tabular">
        {{ t("Viewing", "正在查看") }} {{ stamp(time.until).replace("T", " ") }} UTC
      </p>
      <footer>
        <button type="button" class="btn btn-secondary" @click="dialog?.close()">{{ t("Cancel", "取消") }}</button>
        <button type="submit" class="btn btn-primary">{{ t("Go to this time", "进入这一刻") }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
dialog {
  width: min(404px, 94vw);
  border: 0;
  padding: 0;
  background: var(--bg-surface);
  color: var(--text-primary);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lift);
}
dialog::backdrop {
  background: rgba(0, 0, 0, 0.38);
  backdrop-filter: blur(5px);
}
form {
  padding: 22px;
}
header,
footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
h2 {
  margin: 0;
  font-size: 18px;
}
.segmented-tabs {
  margin: 20px 0 0;
  display: flex;
}
.segmented-tabs :deep(button) {
  flex: 1;
}
p {
  margin: 8px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
}
[role="alert"] {
  color: var(--danger);
}
label {
  display: block;
  margin-top: 18px;
  font-weight: 500;
  font-size: 13px;
}
input {
  display: block;
  min-width: 0;
  width: 100%;
  font: inherit;
  font-size: 15px;
  font-variant-numeric: tabular-nums;
  padding: 9px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  margin-top: 6px;
  color: inherit;
}
footer {
  justify-content: flex-end;
  margin-top: 24px;
}
</style>
