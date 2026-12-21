<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Building2, LayoutGrid, Plus } from "@lucide/vue";
import {
  createOrganizationApi,
  fetchOrganizations,
  switchOrganizationApi,
  type OrganizationMembership,
} from "../api.js";
import { useLanguage, labLabel } from "../composables/useLanguage.js";
import UiSelect from "./UiSelect.vue";
import LoadingButton from "./motion/LoadingButton.vue";
import OriginModal from "./motion/OriginModal.vue";
import { captureClickOrigin, type PointOrigin } from "./motion/motionPresets.js";

const props = defineProps<{
  organization: { id: string; name: string; slug?: string };
  memberships?: OrganizationMembership[];
  role: string;
  busy?: boolean;
  directoryActive?: boolean;
}>();
const emit = defineEmits<{
  (e: "changed", id: string, targetHash?: string): void;
  (e: "directory"): void;
  (e: "error", message: string): void;
}>();

const language = useLanguage();
const t = (key: string) => language.value.t(key);
const labs = ref<OrganizationMembership[]>([]);
watch(() => props.memberships, (items) => { labs.value = items ?? []; }, { immediate: true });
const pending = ref(false);
const creating = ref(false);
const name = ref("");
const error = ref("");
const origin = ref<PointOrigin | null>(null);
const roleName = (role: string) => role === "admin" ? language.value.t("role.admin", "Admin") : language.value.t(role.charAt(0).toUpperCase() + role.slice(1));
const options = computed(() => {
  const current = { ...props.organization, role: props.role };
  const list = [current, ...labs.value.filter((lab) => lab.id !== current.id)]
    .map(lab => ({ ...lab, name: labLabel(language.value, lab), keywords: lab.name }));
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const lab of list) {
    if (names.has(lab.name)) duplicates.add(lab.name);
    names.add(lab.name);
  }
  return list.map((lab) => ({
    value: lab.id,
    keywords: lab.keywords,
    label: duplicates.has(lab.name) ? lab.name + " · " + (lab.slug || lab.id) : lab.name,
    subtitle: roleName(lab.role),
  }));
});

async function refreshLabs() {
  try {
    labs.value = await fetchOrganizations();
  } catch (err) {
    emit("error", err instanceof Error ? err.message : String(err));
  }
}

function openCreate(event: MouseEvent, close?: () => void) {
  if (pending.value || props.busy) return;
  origin.value = captureClickOrigin(event);
  close?.();
  name.value = "";
  error.value = "";
  creating.value = true;
}

async function enterLab(id?: string | number, targetHash?: string) {
  if (pending.value || props.busy || id === props.organization.id) return;
  if (id === undefined && !name.value.trim()) return;
  pending.value = true;
  error.value = "";
  try {
    const nextId = id === undefined
      ? await createOrganizationApi(name.value.trim())
      : await switchOrganizationApi(String(id));
    if (targetHash) emit("changed", nextId, targetHash);
    else emit("changed", nextId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (creating.value) error.value = message;
    else emit("error", message);
  } finally {
    pending.value = false;
  }
}

defineExpose({ openCreate, enterLab, pending });
</script>

<template>
  <UiSelect
    class="lab-switcher"
    :class="{ 'directory-active': directoryActive }"
    variant="navigation"
    :model-value="organization.id"
    :options="options"
    :min-menu-width="312"
    :disabled="pending || busy"
    :aria-label="`${t('Switch lab')}, ${labLabel(language, organization)}, ${roleName(role)}`"
    test-id="lab-select"
    :search-placeholder="language.t('Search labs…')"
    :empty-text="language.t('No matching labs')"
    @open="refreshLabs"
    @change="enterLab"
  >
    <template #leading><Building2 :size="16" /></template>
    <template #label>
      <span class="lab-name">{{ labLabel(language, organization) }}</span>
      <span class="lab-role">{{ pending ? t("Switching…") : roleName(role) }}</span>
    </template>
    <template #footer="{ close }">
      <button type="button" class="ui-select-footer-btn" data-testid="all-labs-btn"
        :aria-current="directoryActive ? 'page' : undefined" @click="close(true); emit('directory')">
        <LayoutGrid :size="14" /> {{ t("All labs") }}
      </button>
      <button type="button" class="ui-select-footer-btn" data-testid="new-lab-btn" @click="openCreate($event, close)">
        <Plus :size="14" /> {{ language.t("New lab") }}
      </button>
    </template>
  </UiSelect>

  <OriginModal :open="creating" :origin="origin" max-width="420px" test-id="new-lab-modal" :aria-label="t('Create a lab')"
    @close="!pending && (creating = false)">
    <form class="lab-create-form" @submit.prevent="enterLab()">
      <h3>{{ t("Create a lab") }}</h3>
      <label class="field-row">
        <span class="field-label">{{ t("Lab or organization name") }}</span>
        <input v-model="name" class="input" type="text" required maxlength="180" autofocus
          :placeholder="t('e.g. Plant Genetics Lab')" data-testid="new-lab-name" />
      </label>
      <p class="muted">{{ t("You’ll be the admin. This lab has its own members, projects, plugins and AI settings.") }}</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <div class="row-actions">
        <button type="button" class="btn btn-secondary btn-sm" :disabled="pending" @click="creating = false">{{ t("Cancel") }}</button>
        <LoadingButton type="submit" size="sm" variant="primary" :disabled="!name.trim()" :loading="pending" test-id="new-lab-submit">
          {{ t("Create and switch") }}
        </LoadingButton>
      </div>
    </form>
  </OriginModal>
</template>

<style scoped>
.lab-switcher {
  flex-shrink: 0;
  margin-bottom: 3px;
}
.lab-switcher :deep(.ui-select-trigger) {
  height: auto;
  padding: 7px 9px;
  gap: 9px;
  background: transparent;
  border-color: transparent;
}
.lab-switcher.directory-active :deep(.ui-select-trigger),
.lab-switcher :deep(.ui-select-trigger:hover:not(:disabled)),
.lab-switcher :deep(.ui-select-trigger.is-open) {
  background: var(--bg-sidebar-hover);
  border-color: transparent;
  box-shadow: none;
}
.lab-switcher :deep(svg) { flex-shrink: 0; }
.lab-name, .lab-role {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.4;
}
.lab-name {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  font-weight: 600;
  white-space: normal;
  overflow-wrap: anywhere;
  text-wrap: balance;
}
.lab-role {
  margin-top: 1px;
  font-size: 11.5px;
  font-weight: 450;
  color: var(--text-muted);
}
.collapsed .lab-switcher :deep(.ui-select-trigger) { justify-content: center; }
.collapsed .lab-switcher :deep(.ui-select-label),
.collapsed .lab-switcher :deep(.ui-select-chevron) { display: none; }
.lab-create-form { display: grid; gap: 14px; }
.lab-create-form h3, .lab-create-form p, .lab-create-form .field-row { margin: 0; }
.lab-create-form p { font-size: 13px; line-height: 1.5; }
.lab-create-form [role="alert"] { color: var(--danger); }
.lab-create-form .row-actions { justify-content: flex-end; }
</style>
