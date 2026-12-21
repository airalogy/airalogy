<script setup lang="ts">
import {worldTime} from "../world.js";
import { useLanguage } from "../composables/useLanguage.js";
import { computed, ref } from "vue";
import {
  ArrowRight,
  BookOpen,
  Check,
  FileCode2,
  FolderKanban,
  KeyRound,
  LayoutGrid,
  List,
  PencilLine,
  Plus,
  Search,
  Shield,
  Sparkles,
  Table2,
  X,
} from "@lucide/vue";
import type { ProjectSummary } from "../api.js";
import LoadingButton from "../components/motion/LoadingButton.vue";
import RollingNumber from "../components/motion/RollingNumber.vue";
import { captureClickOrigin, type PointOrigin } from "../components/motion/motionPresets.js";
import {
  humanizeDateTime,
  humanizeRiskCeiling,
  humanizeTime,
  showTechDetails,
} from "../utils/humanize.js";

const language = useLanguage();
const t = (key: string) => language.value.t(key);

const props = defineProps<{
  organizationName: string;
  exampleIntro?: string;
  knowledgeAvailable?: boolean;
  projects: ProjectSummary[];
  selectedProjectId: string;
  busy?: boolean;
  readOnly?: boolean;
  canRename?: (project: ProjectSummary) => boolean;
}>();

const emit = defineEmits<{
  (e: "select", projectId: string, targetView?: string): void;
  (e: "rename", project: ProjectSummary, event: MouseEvent): void;
  (e: "openNewProject", origin: PointOrigin | null): void;
  (e: "seedDemo"): void;
}>();

const showcase = computed(() => Boolean(props.exampleIntro && props.projects.length && props.projects.length <= 4));
const searchQuery = ref("");
const activityFilter = ref<"all" | "active" | "empty">("all");
const sortBy = ref<"recent" | "activity" | "name">("recent");
const layoutMode = ref<"list" | "grid">("list");

const totalProtocols = computed(() =>
  props.projects.reduce((acc, p) => acc + Number(p.protocol_count ?? 0), 0),
);
const totalRecords = computed(() =>
  props.projects.reduce((acc, p) => acc + Number(p.record_count ?? 0), 0),
);
const configuredGatewayCount = computed(
  () => props.projects.filter((p) => Number(p.secret_count ?? 0) > 0).length,
);

function projectActivityScore(p: ProjectSummary): number {
  return Number(p.protocol_count ?? 0) * 10 + Number(p.record_count ?? 0) + Number(p.secret_count ?? 0);
}

const filteredProjects = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (showcase.value) return [...props.projects].sort((a, b) => a.name.localeCompare(b.name));
  const list = props.projects.filter((p) => {
    const score = projectActivityScore(p);
    if (activityFilter.value === "active" && score === 0) return false;
    if (activityFilter.value === "empty" && score > 0) return false;
    if (!q) return true;
    return [p.name, language.value.display("project", p.name), p.slug, p.description, p.project_id]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  return [...list].sort((a, b) => {
    if (sortBy.value === "name") return a.name.localeCompare(b.name);
    if (sortBy.value === "activity") {
      const diff = projectActivityScore(b) - projectActivityScore(a);
      if (diff !== 0) return diff;
    }
    const ta = a.last_activity_at || a.created_at || "";
    const tb = b.last_activity_at || b.created_at || "";
    return tb.localeCompare(ta);
  });
});

function openProject(projectId: string, targetView = "project_overview") {
  emit("select", projectId, targetView);
}
</script>

<template>
  <section class="projects-directory" data-testid="projects-directory-view">
    <header class="page-header proj-page-header">
      <div>
        <span v-if="exampleIntro" class="telemetry-label">{{ t("Example lab") }}</span>
        <h1 class="editorial-title">{{ exampleIntro ? organizationName : t("Projects") }}</h1>
        <p v-if="exampleIntro">{{ language.display("description", exampleIntro) }}</p>
        <p v-else>
          All projects in <strong>{{ organizationName }}</strong>.
        </p>
      </div>
      <div class="row-actions proj-header-actions" style="gap: 10px">
        <span class="proj-header-meta tabular">{{ projects.length }} project{{ projects.length === 1 ? "" : "s" }}</span>
        <button
          type="button"
          class="btn btn-primary btn-sm"
          v-if="!readOnly && projects.length"
          data-testid="projects-new-btn"
          @click="emit('openNewProject', captureClickOrigin($event))"
        >
          <Plus :size="14" />
          <span>{{ t("New Project") }}</span>
        </button>
      </div>
    </header>

    <!-- Tufte Inline Hairline Telemetry Strip (zero KPI card walls) -->
    <div v-if="!showcase" class="telemetry-strip proj-telemetry" role="region" aria-label="Organization summary">
      <div class="telemetry-cell is-static">
        <span class="telemetry-label">{{ t("Projects") }}</span>
        <div class="telemetry-val-row">
          <strong class="telemetry-val tabular"><RollingNumber :value="projects.length" /></strong>
          <span class="telemetry-unit">in org</span>
        </div>
      </div>
      <div class="telemetry-cell is-static">
        <span class="telemetry-label">{{ t("Protocols") }}</span>
        <div class="telemetry-val-row">
          <strong class="telemetry-val tabular"><RollingNumber :value="totalProtocols" /></strong>
          <span class="telemetry-unit">published</span>
        </div>
      </div>
      <div class="telemetry-cell is-static">
        <span class="telemetry-label">Lab Records</span>
        <div class="telemetry-val-row">
          <strong class="telemetry-val tabular"><RollingNumber :value="totalRecords" /></strong>
          <span class="telemetry-unit">verified runs</span>
        </div>
      </div>
      <div v-if="worldTime" class="telemetry-cell is-static">
        <span class="telemetry-label">UTC</span>
        <strong class="telemetry-val tabular">{{worldTime.until.slice(0,10)}}</strong>
      </div>
      <div v-else class="telemetry-cell is-static">
        <span class="telemetry-label">AI &amp; Secrets</span>
        <div class="telemetry-val-row">
          <strong class="telemetry-val tabular"><RollingNumber :value="configuredGatewayCount" /></strong>
          <span class="telemetry-unit">configured</span>
        </div>
      </div>
    </div>

    <!-- Flush Command Bar (unified anodized segmented tracks) -->
    <div v-if="!showcase" class="proj-toolbar">
      <div class="proj-search-box">
        <Search :size="14" class="muted" />
        <input
          v-model="searchQuery"
          type="text"
          autocomplete="off"
          class="proj-search-input"
          placeholder="Filter projects by name, slug, description, or ID…"
          aria-label="Search projects"
          data-testid="projects-search-input"
        />
        <button
          v-if="searchQuery"
          type="button"
          class="proj-clear-btn"
          aria-label="Clear search"
          @click="searchQuery = ''"
        >
          <X :size="12" />
        </button>
      </div>

      <div class="proj-seg" role="group" aria-label="Filter projects by content">
        <button
          type="button"
          class="proj-seg-btn"
          :class="{ active: activityFilter === 'all' }"
          @click="activityFilter = 'all'"
        >
          All
        </button>
        <button
          type="button"
          class="proj-seg-btn"
          :class="{ active: activityFilter === 'active' }"
          @click="activityFilter = 'active'"
        >
          With data
        </button>
        <button
          type="button"
          class="proj-seg-btn"
          :class="{ active: activityFilter === 'empty' }"
          @click="activityFilter = 'empty'"
        >
          Empty
        </button>
      </div>

      <div class="proj-seg" role="group" aria-label="Sort projects">
        <button
          type="button"
          class="proj-seg-btn"
          :class="{ active: sortBy === 'recent' }"
          @click="sortBy = 'recent'"
        >
          Recent
        </button>
        <button
          type="button"
          class="proj-seg-btn"
          :class="{ active: sortBy === 'activity' }"
          @click="sortBy = 'activity'"
        >
          Active
        </button>
        <button
          type="button"
          class="proj-seg-btn"
          :class="{ active: sortBy === 'name' }"
          @click="sortBy = 'name'"
        >
          A–Z
        </button>
      </div>

      <div class="proj-seg" role="group" aria-label="Layout mode">
        <button
          type="button"
          class="proj-seg-btn proj-icon-seg"
          :class="{ active: layoutMode === 'list' }"
          title="Ledger list view"
          aria-label="List view"
          @click="layoutMode = 'list'"
        >
          <List :size="13" />
        </button>
        <button
          type="button"
          class="proj-seg-btn proj-icon-seg"
          :class="{ active: layoutMode === 'grid' }"
          title="Grid view"
          aria-label="Grid view"
          @click="layoutMode = 'grid'"
        >
          <LayoutGrid :size="13" />
        </button>
      </div>
    </div>

    <!-- Empty Organization State -->
    <div v-if="projects.length === 0" class="card proj-empty" data-testid="projects-empty-state">
      <FolderKanban :size="24" class="muted" />
      <h3>No projects in {{ organizationName }} yet</h3>
      <p v-if="readOnly" class="muted">Ask a lab admin for project access.</p>
      <p v-else class="muted">
        Create your first research project or seed a complete demo workspace with protocols, records, and approvals.
      </p>
      <div v-if="!readOnly" class="row-actions" style="gap: 8px">
        <button
          type="button"
          class="btn btn-primary btn-sm"
          @click="emit('openNewProject', captureClickOrigin($event))"
        >
          <Plus :size="14" />
          <span>Create first project</span>
        </button>
        <LoadingButton
          variant="secondary"
          size="sm"
          :loading="Boolean(busy)"
          @click="emit('seedDemo')"
        >
          <Sparkles :size="13" />
          <span>Seed Demo Workspace</span>
        </LoadingButton>
      </div>
    </div>

    <!-- Empty Search Filter State -->
    <div v-else-if="filteredProjects.length === 0" class="card proj-empty">
      <p class="muted" style="margin: 0">No projects match your current search or filter.</p>
      <button
        type="button"
        class="btn btn-secondary btn-sm"
        @click="
          searchQuery = '';
          activityFilter = 'all';
        "
      >
        Reset filters
      </button>
    </div>

    <!-- Projects Grid / List -->
    <div
      v-else
      :class="showcase ? 'proj-examples' : layoutMode === 'grid' ? 'proj-grid' : 'proj-list'"
      data-testid="projects-catalog"
    >
      <article
        v-for="p in filteredProjects"
        :key="p.project_id"
        class="proj-card"
        :class="{
          'is-current': p.project_id === selectedProjectId,
          'is-list-row': !showcase && layoutMode === 'list',
        }"
        :data-project-id="p.project_id"
        :data-testid="`project-card-${p.slug}`"
        @click="openProject(p.project_id)"
      >
        <div class="proj-card-head">
          <div class="proj-card-title-group">
            <div class="proj-card-title-row">
              <strong class="proj-card-title">{{ language.display("project", p.name) }}</strong>
              <button
                v-if="!readOnly && canRename?.(p)"
                type="button"
                class="icon-btn"
                title="Rename project"
                :aria-label="`Rename project ${p.name}`"
                :data-testid="`rename-project-${p.slug}`"
                @click.stop="emit('rename', p, $event)"
              >
                <PencilLine :size="14" />
              </button>
              <span
                v-if="p.project_id === selectedProjectId"
                class="badge badge-success proj-current-badge"
                data-testid="project-current-badge"
              >
                <Check :size="11" />
                Current
              </span>
            </div>
            <div v-if="showTechDetails" class="proj-card-slug mono muted">
              <span>{{ p.slug }}</span>
              <span>· {{ p.project_id }}</span>
            </div>
          </div>
          <span
            v-if="!showcase && !worldTime"
            class="proj-risk-pill"
            :title="`Approval policy: ${humanizeRiskCeiling(p.direct_risk_ceiling)}`"
          >
            <Shield :size="11" />
            <span>{{ humanizeRiskCeiling(p.direct_risk_ceiling) }}</span>
          </span>
        </div>

        <p class="proj-card-desc">
          {{ language.display("description", p.description?.trim() || "") || (worldTime ? p.metadata?.location : "No project description added yet.") }}
        </p>

        <div class="proj-metrics-row">
          <button
            type="button"
            class="proj-metric-chip"
            :title="`Open protocols in ${p.name}`"
            @click.stop="openProject(p.project_id, 'project_protocols')"
          >
            <FileCode2 :size="12" />
            <span class="tabular">{{ p.protocol_count ?? 0 }} protocol{{ (p.protocol_count ?? 0) === 1 ? "" : "s" }}</span>
          </button>
          <button
            type="button"
            class="proj-metric-chip"
            :title="`Open records in ${p.name}`"
            @click.stop="openProject(p.project_id, 'project_records')"
          >
            <Table2 :size="12" />
            <span class="tabular">{{ p.record_count ?? 0 }} record{{ (p.record_count ?? 0) === 1 ? "" : "s" }}</span>
          </button>
          <span
            v-if="(p.secret_count ?? 0) > 0"
            class="proj-metric-chip is-secret"
            :title="`${p.secret_count} encrypted project secret(s) configured`"
          >
            <KeyRound :size="12" />
            <span class="tabular">{{ p.secret_count }} secret{{ p.secret_count === 1 ? "" : "s" }}</span>
          </span>
        </div>

        <footer class="proj-card-foot">
          <button
            v-if="showcase && knowledgeAvailable"
            type="button"
            class="proj-open-link proj-guide-link"
            :title="`Open Knowledge in ${p.name}`"
            @click.stop="openProject(p.project_id, 'project_knowledge')"
          >
            <BookOpen :size="14" /> Knowledge
          </button>
          <span v-else-if="showcase" class="proj-card-time muted">{{ p.metadata?.location }}</span>
          <span v-else class="proj-card-time muted" :title="`Created ${humanizeDateTime(p.created_at)}`">
            Updated {{ humanizeTime(p.last_activity_at || p.created_at) || humanizeDateTime(p.created_at) }}
          </span>
          <button
            type="button"
            class="proj-open-link"
            :data-testid="`open-project-${p.slug}`"
            @click.stop="openProject(p.project_id)"
          >
            <span>{{ showcase || p.project_id === selectedProjectId ? "Open overview" : "Switch & open" }}</span>
            <ArrowRight :size="13" />
          </button>
        </footer>
      </article>
    </div>
  </section>
</template>

<style scoped>
.projects-directory {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.proj-page-header {
  align-items: flex-end;
  gap: 12px 20px;
  margin-bottom: 0;
}
.proj-page-header > div:first-child {
  flex: 1 1 320px;
  min-width: 0;
}
.proj-header-actions {
  flex-shrink: 0;
  white-space: nowrap;
}
.proj-header-meta {
  font-size: 12.5px;
  font-weight: 540;
  color: var(--text-muted);
}
.proj-telemetry {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--paper-anodized);
}
.proj-telemetry .telemetry-cell.is-static {
  cursor: default;
}
.proj-telemetry .telemetry-cell.is-static:hover {
  background: transparent;
}

.proj-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 0 0 12px;
  border-bottom: 1px solid var(--border-subtle);
}
.proj-search-box {
  flex: 1 1 240px;
  min-width: 180px;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 11px;
  border-radius: var(--radius-control);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.proj-search-box:focus-within {
  border-color: var(--text-primary);
  box-shadow: 0 0 0 3px rgba(24, 24, 27, 0.08);
}
.proj-search-input {
  flex: 1;
  border: 0;
  outline: 0;
  background: transparent;
  font: inherit;
  font-size: 13px;
  color: var(--text-primary);
  min-width: 0;
}
.proj-clear-btn {
  border: 0;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 2px;
  display: inline-flex;
  align-items: center;
}
.proj-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  background: var(--paper-anodized);
  border: 1px solid var(--border-subtle);
}
.proj-seg-btn {
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 12.5px;
  font-weight: 540;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 130ms ease, color 130ms ease, box-shadow 130ms ease;
}
.proj-seg-btn:hover:not(.active) {
  color: var(--text-primary);
  background: rgba(24, 24, 27, 0.045);
}
.proj-icon-seg {
  padding: 0 8px;
}
.proj-seg-btn.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  font-weight: 600;
  border-color: rgba(24, 24, 27, 0.11);
  box-shadow: 0 1px 2px rgba(24, 24, 27, 0.08);
}

.proj-empty {
  padding: 40px 24px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
}
.proj-empty h3 {
  margin: 0;
  font-size: 16px;
}
.proj-empty p {
  margin: 0;
  max-width: 440px;
  font-size: 13px;
  line-height: 1.5;
}

.proj-examples {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 330px), 1fr));
  gap: 16px;
}
.proj-examples .proj-card {
  padding: 22px;
  gap: 14px;
  border-top: 2px solid var(--accent-teal);
}
.proj-examples .proj-card-title {
  font-size: 17px;
}
.proj-examples .proj-card-desc {
  display: block;
  font-size: 14px;
  line-height: 1.65;
  max-height: none;
  min-height: 3.3em;
  text-wrap: balance;
}
.proj-examples .proj-guide-link {
  color: var(--text-secondary);
}
.proj-examples .proj-card-foot {
  margin-top: auto;
  gap: 10px;
  flex-wrap: wrap;
}
.proj-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 14px;
}
.proj-list {
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-sm);
  overflow: hidden;
}

.proj-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 16px 18px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  box-shadow: var(--shadow-sm);
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease;
}
.proj-card:hover {
  border-color: var(--border-strong);
  background: var(--paper-warm);
}
.proj-card.is-current {
  border-color: var(--text-primary);
  background: var(--paper-warm);
}

/* Tufte Hairline Ledger List Row (default presentation) */
.proj-card.is-list-row {
  border: 0;
  border-bottom: 1px solid var(--border-subtle);
  border-radius: 0;
  box-shadow: none;
  padding: 14px 18px;
  display: grid;
  grid-template-columns: minmax(220px, 1.4fr) minmax(160px, 1fr) auto;
  grid-template-areas:
    "head metrics foot"
    "desc metrics foot";
  align-items: center;
  gap: 4px 18px;
}
.proj-card.is-list-row:last-child {
  border-bottom: 0;
}
.proj-card.is-list-row.is-current {
  box-shadow: inset 3px 0 0 var(--braun-orange);
  background: var(--paper-warm);
}
.proj-card.is-list-row .proj-card-head {
  grid-area: head;
  align-items: center;
}
.proj-card.is-list-row .proj-card-desc {
  grid-area: desc;
  -webkit-line-clamp: 1;
  min-height: 0;
}
.proj-card.is-list-row .proj-metrics-row {
  grid-area: metrics;
  justify-content: flex-end;
}
.proj-card.is-list-row .proj-card-foot {
  grid-area: foot;
  margin-top: 0;
  padding-top: 0;
  border-top: 0;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
}

.proj-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.proj-card-title-group {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.proj-card-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.proj-card-title {
  overflow-wrap: anywhere;
  font-size: 14.5px;
  font-weight: 640;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}
.proj-current-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
}
.proj-card-slug {
  font-size: 11.5px;
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}
.proj-risk-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  font-weight: 520;
  color: var(--text-muted);
  white-space: nowrap;
  flex-shrink: 0;
}

.proj-card-desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.48;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 18px;
}

.proj-metrics-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.proj-metric-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 540;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}
button.proj-metric-chip:hover {
  background: var(--paper-anodized);
  border-color: var(--border-subtle);
  color: var(--text-primary);
}
.proj-metric-chip.is-secret {
  cursor: default;
  background: var(--success-soft);
  color: var(--success);
}

.proj-card-foot {
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.proj-card-time {
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
.proj-open-link {
  border: 0;
  background: transparent;
  color: var(--accent-teal);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  padding: 2px 4px;
  border-radius: 6px;
}
.proj-open-link:hover {
  background: var(--paper-anodized);
  color: var(--text-primary);
}

@container page (max-width: 780px) {
  .proj-card.is-list-row {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas:
      "head"
      "desc"
      "metrics"
      "foot";
    gap: 8px;
  }
  .proj-card.is-list-row .proj-metrics-row {
    justify-content: flex-start;
  }
  .proj-card.is-list-row .proj-card-foot {
    flex-direction: row;
    align-items: center;
    padding-top: 8px;
    border-top: 1px solid var(--border-subtle);
  }
}
</style>
