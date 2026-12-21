<script setup lang="ts">
import { ref } from "vue";
import type { ProjectStudyMetadata, WorkspaceProfilePreset } from "../api.js";
import { WORKSPACE_PROFILE_OPTIONS } from "../composables/useShellNavigation.js";
import {
  APPROVAL_POLICY_OPTIONS,
  PROJECT_VISIBILITY_OPTIONS,
  showTechDetails,
} from "../utils/humanize.js";
import UiSelect, { type UiSelectOption } from "./UiSelect.vue";
import LoadingButton from "./motion/LoadingButton.vue";
import OriginModal from "./motion/OriginModal.vue";
import type { PointOrigin } from "./motion/motionPresets.js";

defineProps<{
  open: boolean;
  origin: PointOrigin | null;
  busy: boolean;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (
    e: "submit",
    payload: {
      name: string;
      slug: string;
      description: string;
      directRiskCeiling: "none" | "low" | "medium" | "high";
      visibility: "open" | "restricted";
      metadata?: ProjectStudyMetadata;
    },
  ): void;
}>();

const name = ref("");
const slug = ref("");
const description = ref("");
const directRiskCeiling = ref<"none" | "low" | "medium" | "high">("medium");
const visibility = ref<"open" | "restricted">("open");
const workspaceProfile = ref<WorkspaceProfilePreset>("wet_lab");
const startDate = ref("");
const targetEndDate = ref("");
const location = ref("");
const tagsText = ref("");
const visibilityOptions: UiSelectOption[] = PROJECT_VISIBILITY_OPTIONS;
const riskCeilingOptions: UiSelectOption[] = APPROVAL_POLICY_OPTIONS;
const profileOptions: UiSelectOption[] = WORKSPACE_PROFILE_OPTIONS;

function resetFields() {
  name.value = "";
  slug.value = "";
  description.value = "";
  directRiskCeiling.value = "medium";
  visibility.value = "open";
  workspaceProfile.value = "wet_lab";
  startDate.value = "";
  targetEndDate.value = "";
  location.value = "";
  tagsText.value = "";
}

function handleSubmit() {
  const tags = tagsText.value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const metadata: ProjectStudyMetadata = {
    ...(startDate.value.trim() ? { start_date: startDate.value.trim() } : {}),
    ...(targetEndDate.value.trim() ? { target_end_date: targetEndDate.value.trim() } : {}),
    ...(location.value.trim() ? { location: location.value.trim() } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    workspace_profile: workspaceProfile.value,
  };
  emit("submit", {
    name: name.value.trim(),
    slug:
      slug.value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_") ||
      name.value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""),
    description: description.value.trim(),
    directRiskCeiling: directRiskCeiling.value,
    visibility: visibility.value,
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
  });
}

defineExpose({ resetFields });
</script>

<template>
  <OriginModal :open="open" :origin="origin" test-id="new-project-modal" @close="emit('close')">
    <div class="card-header">
      <h3>Create New Research Project</h3>
      <button type="button" class="btn btn-secondary btn-sm" @click="emit('close')">Close</button>
    </div>
    <form @submit.prevent="handleSubmit">
      <label class="field-row">
        <span class="field-label">Project Name *</span>
        <input
          v-model="name"
          class="input"
          type="text"
          data-testid="new-project-name-input"
          placeholder="e.g. Pisum 1854-1856 · Pure-Line Screening"
          required
        />
      </label>
      <label v-if="showTechDetails" class="field-row">
        <span class="field-label">Slug (optional, auto-generated)</span>
        <input v-model="slug" class="input mono" type="text" placeholder="pisum_1854_screening" />
      </label>
      <label class="field-row">
        <span class="field-label">Description</span>
        <textarea v-model="description" class="textarea" rows="3" placeholder="Scope, lead researcher, goals..." />
      </label>
      <div class="field-row">
        <span class="field-label">Project Visibility</span>
        <UiSelect
          :model-value="visibility"
          :options="visibilityOptions"
          aria-label="Project Visibility"
          test-id="new-project-visibility-select"
          @update:model-value="(v) => (visibility = v as 'open' | 'restricted')"
        />
      </div>
      <div class="field-row">
        <span class="field-label">Approval Policy</span>
        <UiSelect
          :model-value="directRiskCeiling"
          :options="riskCeilingOptions"
          aria-label="Approval Policy"
          @update:model-value="(v) => (directRiskCeiling = v as 'none' | 'low' | 'medium' | 'high')"
        />
      </div>
      <div class="field-row">
        <span class="field-label">Workspace Focus (Sidebar Preset)</span>
        <UiSelect
          :model-value="workspaceProfile"
          :options="profileOptions"
          aria-label="Workspace Focus"
          test-id="new-project-profile-select"
          @update:model-value="(v) => (workspaceProfile = v as WorkspaceProfilePreset)"
        />
      </div>
      <details class="modal-disclosure">
        <summary>Study Metadata (optional — dates, site, tags)</summary>
        <div class="grid-2" style="margin-top: 10px">
          <label class="field-row">
            <span class="field-label">Start Date</span>
            <input v-model="startDate" class="input" type="date" data-testid="new-project-start-date" />
          </label>
          <label class="field-row">
            <span class="field-label">Target End Date</span>
            <input v-model="targetEndDate" class="input" type="date" data-testid="new-project-end-date" />
          </label>
        </div>
        <label class="field-row">
          <span class="field-label">Field Site / Lab Location</span>
          <input
            v-model="location"
            class="input"
            type="text"
            data-testid="new-project-location"
            placeholder="e.g. St. Thomas's Abbey · 35m x 7m Garden Plot"
          />
        </label>
        <label class="field-row">
          <span class="field-label">Tags (comma-separated)</span>
          <input
            v-model="tagsText"
            class="input"
            type="text"
            data-testid="new-project-tags"
            placeholder="e.g. pisum, pure-line, longitudinal"
          />
        </label>
      </details>
      <div class="row-actions" style="justify-content: flex-end; margin-top: 16px">
        <button type="button" class="btn btn-secondary" @click="emit('close')">Cancel</button>
        <LoadingButton type="submit" variant="primary" :loading="busy" test-id="submit-new-project-btn">
          Create Project
        </LoadingButton>
      </div>
    </form>
  </OriginModal>
</template>
