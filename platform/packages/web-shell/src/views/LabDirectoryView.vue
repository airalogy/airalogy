<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ArrowRight, ChevronRight, Folder, Plus, RefreshCw, Search, Settings2, Users, X } from "@lucide/vue";
import { fetchLabDirectory, type LabPreview } from "../api.js";
import { scopedLanguage, useLanguage } from "../composables/useLanguage.js";
import { directoryMessages } from "../language/labDirectory.js";
import type { LabDestination } from "../composables/useShellNavigation.js";
import SegmentedTabs from "../components/motion/SegmentedTabs.vue";

const props = defineProps<{ currentId: string; busy?: boolean }>();
const emit = defineEmits<{
  (e: "open", id: string, destination: LabDestination): void;
  (e: "create", event: MouseEvent): void;
}>();
const language = useLanguage();
const t = (key: string) => language.value.t(key, key, directoryMessages);
const labs = ref<LabPreview[]>([]);
const loading = ref(false);
const failed = ref(false);
const search = ref("");
const filter = ref("all");
const expanded = ref(new Set([props.currentId]));
const showAll = ref(new Set<string>());
const tabs = computed(() => [
  { id: "all", label: t("All"), testId: "labs-filter-all" },
  { id: "admin", label: t("I manage"), testId: "labs-filter-admin" },
]);

async function refresh() {
  if (loading.value) return;
  loading.value = true;
  failed.value = false;
  try {
    labs.value = await fetchLabDirectory();
  } catch {
    labs.value = [];
    failed.value = true;
  } finally {
    loading.value = false;
  }
}
onMounted(refresh);

function duplicates(names: string[]) {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) repeated.add(name);
    seen.add(name);
  }
  return repeated;
}

// Resolve names against each row's lab, independently of the active project's glossary.
const directory = computed(() => {
  const items = labs.value.map(lab => {
    const local = scopedLanguage(language.value.preferences, lab.slug);
    const projects = lab.projects.map(p => ({ ...p, label: local.display("project", p.name) }));
    const sameTitle = duplicates(projects.map(p => p.label));
    const role = lab.role === "admin" ? language.value.t("role.admin", "Admin")
      : t(lab.role.charAt(0).toUpperCase() + lab.role.slice(1));
    return {
      ...lab, label: local.display("lab", lab.name), roleLabel: role,
      alias: local.display("member", lab.member_name ?? ""),
      projects: projects.map(p => ({ ...p, duplicate: sameTitle.has(p.label) })),
      protocols: projects.reduce((sum, p) => sum + p.protocol_count, 0),
      records: projects.reduce((sum, p) => sum + p.record_count, 0),
    };
  });
  const sameName = duplicates(items.map(lab => lab.label));
  return items.map(lab => ({ ...lab, duplicate: sameName.has(lab.label) }))
    .sort((a, b) => Number(b.id === props.currentId) - Number(a.id === props.currentId));
});

const visible = computed(() => {
  const query = search.value.trim().toLowerCase();
  const matches = (item: { name: string; label: string; slug: string }) =>
    [item.label, item.name, item.slug].some(text => text.toLowerCase().includes(query));
  return directory.value.flatMap(lab => {
    if (filter.value === "admin" && lab.role !== "admin") return [];
    const projectMatch = Boolean(query) && !matches(lab);
    const projects = projectMatch ? lab.projects.filter(matches) : lab.projects;
    if (projectMatch && !projects.length) return [];
    const all = showAll.value.has(lab.id) || projectMatch;
    return [{
      ...lab, open: expanded.value.has(lab.id) || projectMatch, projectMatch,
      preview: all ? projects : projects.slice(0, 3),
      remaining: all ? 0 : Math.max(0, projects.length - 3),
    }];
  });
});

function toggle(id: string) {
  if (expanded.value.delete(id)) showAll.value.delete(id);
  else expanded.value.add(id);
}
</script>

<template>
  <!-- Account data from multiple labs must stay out of a single project's visual feed. -->
  <section class="lab-directory" data-testid="lab-directory" data-private-visual data-private>
    <header class="page-header">
      <div>
        <h1 class="editorial-title">{{ t("All labs") }}
          <span v-if="labs.length" class="badge badge-neutral tabular">{{ labs.length }}</span>
        </h1>
        <p>{{ t("Expand a lab to preview its projects without switching labs.") }}</p>
      </div>
      <button type="button" class="btn btn-primary" :disabled="busy" data-testid="directory-new-lab"
        @click="emit('create', $event)"><Plus :size="15" /> {{ t("New lab") }}</button>
    </header>

    <div class="directory-tools">
      <SegmentedTabs v-model="filter" layout-id="lab-directory-filter" :tabs="tabs" :aria-label="t('Lab role')" />
      <div class="directory-search">
        <Search :size="15" aria-hidden="true" />
        <input v-model="search" type="text" autocomplete="off" data-testid="labs-search"
          :placeholder="t('Search labs or projects…')" :aria-label="t('Search labs or projects…')" />
        <button v-if="search" type="button" class="icon-btn" :aria-label="t('Clear search')" @click="search = ''">
          <X :size="14" />
        </button>
      </div>
      <button type="button" class="btn btn-secondary" :title="t('Refresh')" :aria-label="t('Refresh')"
        :disabled="loading || busy" data-testid="labs-refresh" @click="refresh"><RefreshCw :size="14" /></button>
    </div>

    <div class="lab-ledger" :aria-busy="loading">
      <div v-if="loading && !labs.length" class="empty" role="status">{{ t("Loading…") }}</div>
      <div v-else-if="failed" class="empty" role="alert">
        {{ t("Could not load your labs. Check the connection and try again.") }}
        <button type="button" class="btn btn-secondary btn-sm" @click="refresh">{{ t("Try again") }}</button>
      </div>
      <div v-else-if="!visible.length" class="empty" role="status">
        {{ filter === "admin" && !search.trim() ? t("You don’t manage any labs.") : t("No matching labs") }}
        <button type="button" class="btn btn-secondary btn-sm" @click="search = ''; filter = 'all'">{{ t("Clear filters") }}</button>
      </div>
      <template v-else>
        <div class="lab-grid legend" aria-hidden="true">
          <span>{{ t("Lab") }}</span><span>{{ t("Members") }}</span>
          <span>{{ t("Projects") }}</span><span>{{ t("Protocols") }}</span>
          <span>{{ t("Records") }}</span><span>{{ t("Action") }}</span>
        </div>
        <article v-for="lab in visible" :key="lab.id" :data-testid="'lab-row-' + lab.id" :aria-label="lab.label">
          <div class="lab-grid summary tabular">
            <button type="button" class="identity" :aria-expanded="lab.open" :aria-controls="lab.open ? 'preview-' + lab.id : undefined"
              :disabled="lab.projectMatch" @click="toggle(lab.id)">
              <ChevronRight :size="16" :class="{ expanded: lab.open }" />
              <span>
                <span class="name-line">
                  <strong>{{ lab.label }}</strong>
                  <span v-if="lab.id === currentId" class="badge badge-success">{{ t("Current lab") }}</span>
                </span>
                <span class="details">{{ lab.roleLabel }}<template v-if="lab.alias"> · {{ lab.alias }}</template><template v-if="lab.duplicate"> · {{ lab.slug }}</template></span>
              </span>
            </button>
            <div class="count">
              <span>{{ t("Members") }}</span>
              <button v-if="lab.role === 'admin'" type="button" class="member-link tabular" :disabled="busy"
                :aria-label="t('Manage members') + ' · ' + lab.label + ' · ' + lab.member_count" :title="t('Manage members')"
                @click="emit('open', lab.id, { view: 'admin', tab: 'members' })">
                <Users :size="14" /> {{ lab.member_count }}
              </button>
              <span v-else>{{ lab.member_count }}</span>
            </div>
            <div class="count"><span>{{ t("Projects") }}</span>{{ lab.projects.length }}</div>
            <div class="count"><span>{{ t("Protocols") }}</span>{{ lab.protocols }}</div>
            <div class="count"><span>{{ t("Records") }}</span>{{ lab.records.toLocaleString(language.preferences.ui) }}</div>
            <div class="lab-actions">
              <button v-if="lab.role === 'admin'" type="button" class="btn btn-secondary btn-sm"
                :disabled="busy" @click="emit('open', lab.id, { view: 'admin', tab: 'overview' })">
                <Settings2 :size="14" /> {{ t("Manage") }}
              </button>
              <button type="button" class="btn btn-secondary btn-sm" :disabled="busy"
                @click="emit('open', lab.id, { view: 'projects' })">{{ t("Open") }} <ArrowRight :size="14" /></button>
            </div>
          </div>
          <div v-if="lab.open" :id="'preview-' + lab.id" class="preview">
            <p v-if="!lab.projects.length" class="muted">{{ t("No projects are visible to you in this lab yet.") }}</p>
            <button v-for="p in lab.preview" :key="p.project_id" type="button" class="project-link" :disabled="busy"
              @click="emit('open', lab.id, { view: 'project_overview', project: p.project_id })">
              <Folder :size="15" />
              <span>{{ p.label }}<template v-if="p.duplicate"> · {{ p.slug }}</template></span>
              <span class="details tabular">{{ t("Protocols") }} {{ p.protocol_count }} · {{ t("Records") }} {{ p.record_count.toLocaleString(language.preferences.ui) }}</span>
              <ArrowRight :size="14" />
            </button>
            <button v-if="lab.remaining" type="button" class="more tabular" @click="showAll.add(lab.id)">
              {{ t("Show all projects") }} ({{ lab.projects.length }})
            </button>
          </div>
        </article>
      </template>
    </div>
  </section>
</template>

<style scoped>
.lab-directory { container-type: inline-size; }
.editorial-title, .directory-tools, .lab-actions, .directory-search, .identity, .name-line, .member-link, .empty {
  display: flex; align-items: center; gap: 8px;
}
.editorial-title { gap: 10px; }
.editorial-title .badge { font-family: var(--font-sans); letter-spacing: normal; }
.directory-tools { flex-wrap: wrap; margin-bottom: 14px; }
.directory-tools .segmented-tabs { margin-bottom: 0; margin-right: auto; }
.directory-search {
  padding-inline: 11px 5px; color: var(--text-muted); border: 1px solid var(--border-default);
  background: var(--bg-surface); border-radius: var(--radius-control); width: min(310px, 100%); height: 36px;
}
.directory-search:focus-within { border-color: var(--border-strong); box-shadow: var(--shadow-sm); }
.directory-search input { flex: 1; min-width: 0; border: none; background: transparent; outline: none; font: inherit; font-size: 13px; }
.lab-ledger { background: var(--bg-surface); border: 1px solid var(--border-subtle); border-radius: var(--radius-md); overflow: hidden; }
.lab-grid {
  display: grid; align-items: center; padding: 16px 20px; column-gap: 16px;
  grid-template-columns: minmax(0, 1fr) repeat(4, minmax(68px, 9%)) 183px;
}
.legend { background: var(--bg-subtle); color: var(--text-secondary); font-size: 12px; font-weight: 550; padding-block: 11px; }
.legend span:not(:first-child), .count { text-align: right; }
article, .preview { border-top: 1px solid var(--border-subtle); }
.count { font-size: 14px; font-weight: 550; }
.count > span:first-child { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.lab-actions { justify-content: flex-end; flex-wrap: wrap; }
.identity, .member-link, .project-link, .more {
  color: inherit; font: inherit; background: transparent; border: none; padding: 0; cursor: pointer; text-align: left;
}
.identity { gap: 12px; min-width: 0; overflow-wrap: anywhere; min-height: 44px; }
.identity:disabled { opacity: 1; cursor: default; }
.identity svg { flex-shrink: 0; color: var(--text-muted); transition: transform 150ms ease; }
.identity .expanded { transform: rotate(90deg); }
.name-line { flex-wrap: wrap; gap: 5px 8px; font-size: 15px; }
.name-line strong { font-weight: 630; }
.details { display: block; font-size: 12.5px; font-weight: 450; line-height: 1.5; color: var(--text-muted); }
.identity .details { margin-top: 4px; }
.member-link { margin-left: auto; gap: 6px; min-height: 32px; color: var(--accent-teal); }
.identity:hover:enabled strong, .member-link:hover, .project-link:hover:enabled, .more { color: var(--accent-teal); }
.preview { background: var(--paper-warm); padding: 6px 18px 6px 46px; }
.preview p, .more { margin: 0; padding: 10px 0; font-size: 13px; }
.project-link {
  width: 100%; display: grid; grid-template-columns: auto 1fr auto auto; gap: 6px 10px; align-items: center;
  min-height: 40px; padding: 9px 4px; font-size: 13.5px; overflow-wrap: anywhere;
}
.project-link svg { color: var(--text-muted); }
.project-link + .project-link { border-top: 1px solid var(--border-subtle); }
.empty { flex-wrap: wrap; justify-content: center; padding: 48px 20px; color: var(--text-secondary); font-size: 14px; }
@container (max-width: 840px) {
  .legend { display: none; }
  article:first-of-type { border-top: 0; }
  .summary { grid-template-columns: repeat(4, 1fr); gap: 14px 10px; }
  .identity { grid-column: 1 / 4; }
  .lab-actions { grid-row: 1; grid-column: 4; min-width: max-content; }
  .count { display: flex; gap: 6px; align-items: center; min-height: 32px; }
  .count > span:first-child { position: static; width: auto; height: auto; clip-path: none; font-size: 12px; color: var(--text-muted); }
  .member-link { margin-left: 0; }
  .member-link svg { display: none; }
}
@container (max-width: 560px) {
  .directory-search { order: 1; width: 100%; }
  .summary { padding: 16px; gap: 10px; }
  .identity, .lab-actions { grid-column: 1 / -1; }
  .lab-actions { grid-row: 3; }
  .count { flex-direction: column; gap: 2px; }
  .member-link { min-height: 24px; min-width: 40px; justify-content: center; margin-block: -3px; }
  .preview { padding: 5px 12px; }
  .project-link { grid-template-columns: auto 1fr auto; }
  .project-link .details { grid-row: 2; grid-column: 2; }
}
</style>
