<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import type { AccessLevel } from "@airalogy/spec/types";
import type { PermissionDomain } from "../api.js";
import {
  APPROVAL_POLICY_OPTIONS,
  showTechDetails,
} from "../utils/humanize.js";
import UiSelect, { type UiSelectOption } from "./UiSelect.vue";

const ACCESS_OPTIONS: UiSelectOption[] = [
  { value: "none", label: "No access" },
  { value: "read", label: "Read only" },
  { value: "write_review", label: "Submit for review", subtitle: "Every write waits in Approval Inbox" },
  { value: "write_verified", label: "Auto-save clean data", subtitle: "Clean runs save directly; warnings wait for review" },
  { value: "write_direct", label: "Direct write", subtitle: "Executes immediately under the approval policy" },
];
const SCOPE_OPTIONS: UiSelectOption[] = [
  { value: "all_in_org", label: "All projects in organization" },
  { value: "selected", label: "Selected projects" },
  { value: "none", label: "Organization only" },
];
const RISK_OPTIONS: UiSelectOption[] = APPROVAL_POLICY_OPTIONS;

const props = defineProps<{
  organizationId: string;
  domains: PermissionDomain[];
  projects: Array<{ project_id: string; name: string }>;
}>();

const emit = defineEmits<{
  (e: "submit", payload: Record<string, unknown>): void;
}>();

const grantName = ref("");
const touched = ref(false);
const organizationAccess = ref<AccessLevel>("read");
const projectScopeMode = ref<"none" | "all_in_org" | "selected">("selected");
const selectedProjectIds = ref<string[]>([]);
const directRiskCeiling = ref<"none" | "low" | "medium" | "high">("medium");
const expiresInDays = ref(30);
const domainGrants = reactive<Record<string, AccessLevel>>({});

watch(
  () => props.domains,
  (list) => {
    for (const d of list) {
      if (!(d.domain_id in domainGrants)) {
        domainGrants[d.domain_id] = d.domain_id === "org" ? "read" : "none";
      }
    }
  },
  { immediate: true },
);

const nameError = computed(() => {
  if (!touched.value) return "";
  return grantName.value.trim().length === 0 ? "Token / grant name is required." : "";
});

const canSubmit = computed(() => {
  if (grantName.value.trim().length === 0) return false;
  if (projectScopeMode.value === "selected" && selectedProjectIds.value.length === 0) return false;
  return true;
});

function handleSubmit() {
  touched.value = true;
  if (!canSubmit.value) return;
  const projectScope =
    projectScopeMode.value === "selected"
      ? { mode: "selected", project_ids: [...selectedProjectIds.value] }
      : { mode: projectScopeMode.value };
  const activeGrants: Record<string, AccessLevel> = {};
  for (const d of props.domains) {
    activeGrants[d.domain_id] = domainGrants[d.domain_id] ?? "none";
  }
  emit("submit", {
    name: grantName.value.trim(),
    organization_id: props.organizationId,
    organization_access: organizationAccess.value,
    project_scope: projectScope,
    domain_grants: activeGrants,
    direct_risk_ceiling: directRiskCeiling.value,
    expires_in_days: expiresInDays.value,
  });
}
</script>

<template>
  <form class="token-builder" @submit.prevent="handleSubmit">
    <div class="card-header">
      <h3>Issue Access Key</h3>
      <span class="badge badge-neutral">Scoped Access Key</span>
    </div>

    <label class="field-row">
      <span class="field-label">Token / grant name <strong class="req">*</strong></span>
      <input
        v-model="grantName"
        class="input"
        data-testid="token-name-input"
        type="text"
        placeholder="e.g. PCR Sandbox MCP Agent"
        @blur="touched = true"
      />
      <small v-if="nameError" class="field-error" data-testid="token-name-error">{{ nameError }}</small>
    </label>

    <div class="grid-2">
      <div class="field-row">
        <span class="field-label">Organization access</span>
        <UiSelect
          :model-value="organizationAccess"
          :options="ACCESS_OPTIONS"
          aria-label="Organization access"
          test-id="org-access-select"
          @update:model-value="(v) => (organizationAccess = v as AccessLevel)"
        />
      </div>

      <div class="field-row">
        <span class="field-label">Project scope</span>
        <UiSelect
          :model-value="projectScopeMode"
          :options="SCOPE_OPTIONS"
          aria-label="Project scope"
          test-id="project-scope-select"
          @update:model-value="(v) => (projectScopeMode = v as 'none' | 'all_in_org' | 'selected')"
        />
      </div>
    </div>

    <div v-if="projectScopeMode === 'selected'" class="token-project-picker">
      <div class="field-label" style="margin-bottom: 8px">Select authorized projects:</div>
      <div v-if="projects.length === 0" class="muted">No projects available yet.</div>
      <div class="row-actions">
        <label v-for="p in projects" :key="p.project_id" style="display: inline-flex; align-items: center; gap: 6px">
          <input v-model="selectedProjectIds" type="checkbox" :value="p.project_id" />
          <span>{{ p.name }}</span>
        </label>
      </div>
    </div>

    <div class="grid-2">
      <div class="field-row">
        <span class="field-label">Approval Policy</span>
        <UiSelect
          :model-value="directRiskCeiling"
          :options="RISK_OPTIONS"
          aria-label="Approval policy"
          test-id="risk-ceiling-select"
          @update:model-value="(v) => (directRiskCeiling = v as 'none' | 'low' | 'medium' | 'high')"
        />
      </div>

      <label class="field-row">
        <span class="field-label">Expiration (days)</span>
        <input v-model.number="expiresInDays" class="input" type="number" min="1" max="365" />
      </label>
    </div>

    <div style="margin: 14px 0">
      <div class="field-label" style="margin-bottom: 8px">Resource Domains (Per-Domain Policy)</div>
      <div class="data-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Domain</th>
              <th>Description</th>
              <th style="width: 190px">Access Level</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="dom in domains" :key="dom.domain_id" :data-domain="dom.domain_id">
              <td>
                <strong>{{ dom.title }}</strong>
                <div v-if="showTechDetails" class="mono muted">{{ dom.domain_id }}</div>
              </td>
              <td class="muted">{{ dom.description }}</td>
              <td>
                <UiSelect
                  :model-value="domainGrants[dom.domain_id]"
                  :options="ACCESS_OPTIONS"
                  size="sm"
                  align="right"
                  :min-menu-width="200"
                  :aria-label="`Access level for ${dom.title}`"
                  :test-id="`domain-select-${dom.domain_id}`"
                  @update:model-value="(v) => (domainGrants[dom.domain_id] = v as AccessLevel)"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <button type="submit" class="btn btn-primary" :disabled="!canSubmit" data-testid="create-token-btn">
      Create Access Key
    </button>
  </form>
</template>

<style scoped>
.token-project-picker {
  padding: 10px 12px;
  border-radius: var(--radius-control);
  background: var(--paper-anodized);
  border: 1px solid var(--border-subtle);
  margin-bottom: 14px;
}
</style>
