<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Languages } from "@lucide/vue";
import { LANGUAGE_LOCALES, type LanguagePreferences } from "@airalogy/spec/language";
import { saveLanguagePreferences } from "../api.js";
import { useLanguage } from "../composables/useLanguage.js";
import LoadingButton from "./motion/LoadingButton.vue";
import UiSelect from "./UiSelect.vue";

const emit = defineEmits<{
  (event: "saved", preferences: LanguagePreferences): void;
  (event: "error", message: string): void;
}>();
const language = useLanguage();
const t = (key: string) => language.value.t(key);
const copy = () => ({ ...language.value.preferences, familiar: [...language.value.preferences.familiar] });
const draft = ref(copy());
const saving = ref(false);
watch(language, () => { draft.value = copy(); });
const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(language.value.preferences));
const locales = LANGUAGE_LOCALES.map(value => ({ value, label: value === "en" ? "English" : "简体中文" }));
const fields = computed(() => [
  { key: "ui", label: "Interface language", options: locales },
  { key: "content", label: "Reading language", options: locales },
  { key: "mode", label: "Reading mode", options: [
    { value: "original", label: t("Original") }, { value: "preferred", label: t("Prefer translation") },
    { value: "bilingual", label: t("Bilingual text") },
  ] },
  { key: "terms", label: "Terminology", options: [
    { value: "original", label: t("Original") }, { value: "preferred", label: t("Preferred language") },
    { value: "bilingual", label: t("Bilingual") },
  ] },
  { key: "audience", label: "Explanations", options: [
    { value: "research", label: t("Research") }, { value: "teaching", label: t("Teaching") },
  ] },
] as const);

async function save() {
  if (saving.value || !dirty.value) return;
  saving.value = true;
  try {
    const result = await saveLanguagePreferences(draft.value);
    emit("saved", result);
  } catch (err) {
    emit("error", err instanceof Error ? err.message : String(err));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <form class="language-form" data-testid="language-preferences" @submit.prevent="save">
    <h3><Languages :size="16" /> {{ t("Language & reading") }}</h3>
    <p class="muted">{{ t("These preferences follow your account across labs and devices.") }}</p>
    <div class="language-grid">
      <div v-for="field in fields" :key="field.key" class="field-row">
        <span class="field-label">{{ t(field.label) }}</span>
        <UiSelect :model-value="draft[field.key]" :options="field.options.map(item => ({ ...item }))"
          :aria-label="t(field.label)" :test-id="'language-' + field.key" :disabled="saving"
          @change="value => Object.assign(draft, { [field.key]: value })" />
      </div>
    </div>
    <div v-if="draft.mode === 'preferred'" class="familiar">
      <span class="field-label">{{ t("Languages I read without translation") }}</span>
      <label v-for="option in locales" :key="option.value">
        <input v-model="draft.familiar" type="checkbox" :value="option.value" :disabled="saving" />
        {{ option.label }}
      </label>
      <p class="muted">{{ t("Keep these languages in the original when preferring translations.") }}</p>
    </div>
    <div v-if="draft.mode !== 'original'" class="machine">
      <label><input v-model="draft.offerMachineTranslation" type="checkbox" :disabled="saving" />
        {{ t("Use project AI on request") }}</label>
      <p class="muted">{{ t("Only text you choose will be sent to the configured model. Project approval is required.") }}</p>
    </div>
    <div class="language-actions">
      <p class="muted">{{ t("Originals stay unchanged. Missing translations fall back to the source.") }}</p>
      <button v-if="dirty" type="button" class="btn btn-secondary btn-sm" :disabled="saving" @click="draft = copy()">
        {{ t("Cancel") }}
      </button>
      <LoadingButton type="submit" size="sm" variant="primary" :loading="saving" :disabled="!dirty" test-id="language-save">
        {{ t("Save preferences") }}
      </LoadingButton>
    </div>
  </form>
</template>

<style scoped>
.language-form { padding: 18px 20px; border-bottom: 1px solid var(--border-subtle); }
h3, label, .familiar, .language-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
h3 { font-size: 14.5px; margin: 0 0 3px; }
p { font-size: 13px; margin: 0; }
.language-grid { display: grid; gap: 14px 18px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); margin: 18px 0; }
.familiar, .machine { padding: 12px 0; border-top: 1px solid var(--border-subtle); font-size: 13px; }
.familiar p { flex: 1 0 100%; }
.machine p { margin-top: 4px; }
.language-actions { justify-content: flex-end; }
.language-actions p { margin-inline-end: auto; }
</style>
