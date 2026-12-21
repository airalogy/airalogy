<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { updateProjectPolicyApi, type ProjectSummary } from "../api.js";
import LoadingButton from "./motion/LoadingButton.vue";
import OriginModal from "./motion/OriginModal.vue";
import type { PointOrigin } from "./motion/motionPresets.js";

const props = defineProps<{ project: ProjectSummary; origin: PointOrigin | null }>();
const emit = defineEmits<{
  (e: "close"): void;
  (e: "renamed", projectId: string, name: string): void;
}>();

const previousFocus = document.activeElement;
const input = ref<HTMLInputElement | null>(null);
const draft = ref(props.project.name);
const name = computed(() => draft.value.trim());
const saving = ref(false);
const error = ref("");
const validation = computed(() => {
  if (!name.value) return "Enter a project name.";
  if (Array.from(name.value).length > 200) return "Use 200 characters or fewer.";
  return "";
});
const canSave = computed(() => !validation.value && name.value !== props.project.name && !saving.value);

watch(input, (el) => {
  el?.focus();
  el?.select();
}, { flush: "post" });
onUnmounted(() => {
  if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
});

function keepFocus(event: KeyboardEvent) {
  const form = event.currentTarget as HTMLFormElement;
  const fields = form.querySelectorAll<HTMLElement>("input, button:enabled");
  const first = fields[0];
  const last = fields[fields.length - 1];
  if (event.target !== (event.shiftKey ? first : last)) return;
  event.preventDefault();
  (event.shiftKey ? last : first)?.focus();
}

async function save() {
  if (!canSave.value) return;
  saving.value = true;
  error.value = "";
  const { org_id, project_id } = props.project;
  try {
    const updated = await updateProjectPolicyApi(org_id, project_id, { name: name.value });
    emit("renamed", project_id, updated.name);
  } catch (err) {
    error.value = err instanceof Error ? err.message : "Could not rename this project. Try again.";
    input.value?.focus();
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <OriginModal
    open
    :origin="origin"
    max-width="440px"
    aria-label="Rename project"
    test-id="rename-project-modal"
    @close="!saving && emit('close')"
  >
    <form @submit.prevent="save" @keydown.tab="keepFocus">
      <h3>Rename project</h3>
      <label class="field-row">
        <span class="field-label">Project name</span>
        <input
          ref="input"
          v-model="draft"
          class="input"
          type="text"
          required
          autocomplete="off"
          :readonly="saving"
          :aria-invalid="!!validation"
          aria-describedby="rename-project-hint"
          data-testid="rename-project-input"
          @input="error = ''"
        />
      </label>
      <p id="rename-project-hint" class="muted" :class="{ 'field-error': validation || error }" aria-live="polite">
        {{ validation || error || "Existing links and permissions stay the same." }}
      </p>
      <div class="row-actions">
        <button type="button" class="btn btn-secondary" :disabled="saving" @click="emit('close')">Cancel</button>
        <LoadingButton type="submit" :disabled="!canSave" :loading="saving" test-id="rename-project-submit">
          Rename
        </LoadingButton>
      </div>
    </form>
  </OriginModal>
</template>

<style scoped>
h3 { margin: 0 0 16px; }
p { margin: 6px 0 18px; font-size: 12.5px; }
.row-actions { justify-content: flex-end; }
</style>
