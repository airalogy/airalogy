<script setup lang="ts">
import { useLanguage } from "../composables/useLanguage.js";
import { computed, ref, watch } from "vue";
import { ArrowRight, BookOpen, CheckCircle2, ChevronDown, PencilLine, Plus, Share2 } from "@lucide/vue";
import {
  fetchResearchMetricsApi,
  fetchWorkFeedApi,
  invokeCommand,
  updateProjectPolicyApi,
  type AuditEventItem,
  type BootstrapCapabilities,
  type ProjectSummary,
  type ProtocolSummary,
  type ResearchMetricsPayload,
  type UiBootstrapPayload,
  type WorkFeedPayload,
  type WorkspaceProfilePreset,
} from "../api.js";
import SegmentedTabs from "../components/motion/SegmentedTabs.vue";
import UiSelect from "../components/UiSelect.vue";
import LoadingButton from "../components/motion/LoadingButton.vue";
import { captureClickOrigin, type PointOrigin } from "../components/motion/motionPresets.js";
import {
  WORKSPACE_PROFILE_OPTIONS,
  resolveProjectWorkspaceProfile,
  type ShellDeepLinkParams,
} from "../composables/useShellNavigation.js";
import {
  humanizeActor,
  humanizeApprovalSummary,
  humanizeDateTime,
  humanizeDomain,
  humanizeEscalationReason,
  humanizeEventType,
  humanizeExpiry,
  humanizeHandoffPreset,
  humanizeIdentifier,
  humanizeRecordLabel,
  humanizeRiskCeiling,
  humanizeTitle,
  humanizeVisibility,
  showTechDetails,
} from "../utils/humanize.js";

interface ProjectPulseSpec {
  pulse_id: string;
  title: string;
  unit_label?: string;
  list_operation: string;
  items_path?: string;
  title_field?: string;
  menu_id: string;
  org_scoped?: boolean;
  order?: number;
}

interface PulseSnapshot {
  pulse_id: string;
  title: string;
  unit_label: string;
  menu_id: string;
  count: number;
  latestTitle: string | null;
}

const language = useLanguage();
const t = (key: string) => language.value.t(key);

const props = withDefaults(
  defineProps<{
    bootstrap: UiBootstrapPayload | null;
    capabilities?: BootstrapCapabilities;
    project: ProjectSummary | null;
    canRename?: boolean;
    protocols?: ProtocolSummary[];
    protocolRecordCounts?: Record<string, number>;
    protocolCount: number;
    recordCount: number;
    pendingApprovalCount: number;
    workspacePendingApprovalCount?: number;
    auditEvents: AuditEventItem[];
    busy: boolean;
    canDelegate?: boolean;
  }>(),
  {
    protocols: () => [],
    protocolRecordCounts: () => ({}),
    workspacePendingApprovalCount: 0,
    canDelegate: false,
  },
);

const emit = defineEmits<{
  (e: "navigate", view: string): void;
  (e: "navigateDeep", view: string, params: ShellDeepLinkParams): void;
  (e: "openProtocol", protocolId: string, tab?: "notebook" | "run"): void;
  (e: "openNewProject", origin: PointOrigin | null): void;
  (e: "rename", project: ProjectSummary, event: MouseEvent): void;
  (
    e: "openGovernance",
    origin: PointOrigin | null,
    opts?: { tab?: "boundary" | "principals" | "handoff"; protocolId?: string | null },
  ): void;
  (e: "openApprovals", status?: string): void;
  (e: "delegateProtocol", protocolId: string | null, event: MouseEvent | null): void;
  (e: "pulseActive", menuIds: string[]): void;
  (e: "changed"): void;
  (e: "notify", level: "info" | "success" | "error", message: string): void;
  (e: "seedDemo"): void;
}>();

const effectiveCapabilities = computed<BootstrapCapabilities>(() => {
  if (props.capabilities) return props.capabilities;
  if (props.bootstrap?.capabilities) return props.bootstrap.capabilities;
  const role = props.bootstrap?.auth?.user?.role ?? "admin";
  const isAdmin = role === "admin";
  return {
    role,
    is_org_admin: isAdmin,
    is_project_steward: isAdmin,
    can_manage_org: isAdmin,
    can_manage_project: isAdmin,
    direct_risk_ceiling: isAdmin ? "high" : "medium",
    domain_grants: {},
  };
});

const canManageProject = computed(() => effectiveCapabilities.value.can_manage_project);
const canManageOrg = computed(() => effectiveCapabilities.value.can_manage_org);
const isViewer = computed(() => effectiveCapabilities.value.role === "viewer");

const enabledPluginCount = computed(
  () => props.bootstrap?.plugins.filter((p) => p.enabled).length ?? 0,
);
const totalPluginCount = computed(() => props.bootstrap?.plugins.length ?? 0);
const mcpEndpointUrl = computed(() =>
  typeof window !== "undefined" && window.location?.origin
    ? `${window.location.origin}/api/mcp`
    : "http://127.0.0.1:8000/api/mcp",
);

const latestProtocols = computed(() => {
  const seen = new Map<string, ProtocolSummary>();
  for (const p of props.protocols) {
    if (!seen.has(p.protocol_id)) seen.set(p.protocol_id, p);
  }
  return Array.from(seen.values());
});

const protocolTitleById = computed(() => {
  const map = new Map<string, string>();
  for (const p of latestProtocols.value) {
    map.set(p.protocol_id, humanizeTitle(p.title, showTechDetails.value));
  }
  return map;
});

function formatRunProtocolLabel(protocolId: string): string {
  if (showTechDetails.value) return protocolId;
  return protocolTitleById.value.get(protocolId) ?? humanizeIdentifier(protocolId);
}

const showEmptyModules = ref(false);
const activePulseSnapshots = computed(() => pulseSnapshots.value.filter((item) => item.count > 0));
const emptyPulseSnapshots = computed(() => pulseSnapshots.value.filter((item) => item.count === 0));
const visiblePulseSnapshots = computed(() =>
  showEmptyModules.value ? pulseSnapshots.value : activePulseSnapshots.value,
);

const studyPeriodLabel = computed(() => {
  const meta = props.project?.metadata;
  if (!meta) return "";
  if (meta.start_date && meta.target_end_date) return `${meta.start_date} → ${meta.target_end_date}`;
  if (meta.start_date) return `Started ${meta.start_date}`;
  if (meta.target_end_date) return `Target ${meta.target_end_date}`;
  return "";
});

function formatPulseCount(count: number, unitLabel: string): string {
  const unit = count === 1 && unitLabel.endsWith("s") ? unitLabel.slice(0, -1) : unitLabel;
  return `${count} ${unit}`;
}

// Zero-coupling federated project pulse via `airalogy.core/project-pulse`
const pulseSnapshots = ref<PulseSnapshot[]>([]);
let pulseSeq = 0;

async function refreshProjectPulse() {
  const current = ++pulseSeq;
  const pid = props.project?.project_id;
  const entries = (props.bootstrap?.extensions?.["airalogy.core/project-pulse"] ??
    []) as unknown as Array<{ data: ProjectPulseSpec }>;
  if (!pid || entries.length === 0) {
    pulseSnapshots.value = [];
    return;
  }
  const ordered = [...entries]
    .map((e) => e.data)
    .filter((d) => d && d.list_operation && d.menu_id && (!props.bootstrap?.world || props.bootstrap.world.pages.includes(d.menu_id)))
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

  const results = await Promise.all(
    ordered.map(async (spec): Promise<PulseSnapshot | null> => {
      try {
        const res = await invokeCommand<Record<string, unknown>>(
          spec.list_operation,
          spec.org_scoped ? {} : { project_id: pid },
        );
        const rawList = (res.result?.[spec.items_path ?? "items"] as Array<Record<string, unknown>> | undefined) ?? [];
        const items = spec.org_scoped
          ? rawList.filter((item) => {
              if (item.project_id === pid) return true;
              const lines = Array.isArray(item.lines) ? (item.lines as Array<Record<string, unknown>>) : [];
              return lines.some((l) => l.project === pid);
            })
          : rawList;
        const first = items[0];
        const latestTitle =
          first && spec.title_field && first[spec.title_field] != null
            ? String(first[spec.title_field])
            : null;
        return {
          pulse_id: spec.pulse_id,
          title: spec.title,
          unit_label: spec.unit_label ?? "items",
          menu_id: spec.menu_id,
          count: items.length,
          latestTitle,
        };
      } catch {
        return null;
      }
    }),
  );
  if (current !== pulseSeq) return;
  const resolved = results.filter((x): x is PulseSnapshot => x !== null);
  pulseSnapshots.value = resolved;
  emit(
    "pulseActive",
    resolved.filter((item) => item.count > 0).map((item) => item.menu_id),
  );
}

const currentProfile = computed<WorkspaceProfilePreset>(() =>
  resolveProjectWorkspaceProfile(props.project),
);
const savingProfile = ref(false);
async function onChangeWorkspaceProfile(next: string) {
  const proj = props.project;
  const orgId = props.bootstrap?.organization.id;
  if (!proj || !orgId || savingProfile.value) return;
  if (next !== "academic_minimal" && next !== "wet_lab" && next !== "enterprise_rd" && next !== "full") return;
  savingProfile.value = true;
  try {
    await updateProjectPolicyApi(orgId, proj.project_id, {
      metadata: { ...(proj.metadata ?? {}), workspace_profile: next },
    });
    emit("notify", "success", `Updated sidebar preset to ${WORKSPACE_PROFILE_OPTIONS.find((o) => o.value === next)?.label ?? next}.`);
    emit("changed");
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    savingProfile.value = false;
  }
}

watch(
  () => [
    props.project?.project_id,
    props.bootstrap?.extensions?.["airalogy.core/project-pulse"]?.length ?? 0,
    props.auditEvents.length,
  ],
  () => {
    void refreshProjectPulse();
  },
  { immediate: true },
);

const detailsOpen = ref(false);
const activityExpanded = ref(false);
const hasMargin = computed(() => Boolean(props.bootstrap?.world || props.auditEvents.length || pulseSnapshots.value.length || canManageProject.value));
const visibleEvents = computed(() => activityExpanded.value ? props.auditEvents : props.auditEvents.slice(0, 4));
const projectDescription = computed(() => {
  const text = props.project?.description?.trim();
  return text === "Live Airalogy 2.0 modular monolith demo workspace" ? "" : language.value.display("description", text ?? "");
});

// Project details stay scoped to the project even when the work list spans the lab.
const researchMetrics = ref<ResearchMetricsPayload | null>(null);
watch(
  () => [detailsOpen.value, props.project?.project_id, props.recordCount] as const,
  async ([open, pid], _, onCleanup) => {
    if (props.bootstrap?.world || !open || !pid) return;
    let stale = false;
    onCleanup(() => { stale = true; });
    researchMetrics.value = null;
    const result = await fetchResearchMetricsApi(pid, 7).catch(() => null);
    if (!stale && result?.window && result.all_time) researchMetrics.value = result;
  },
);
const wmrcSummaryLabel = computed(() => {
  const m = researchMetrics.value;
  if (!m) return "";
  const useWindow = m.effective_scope === "window";
  const bucket = useWindow ? m.window : m.all_time;
  const total = bucket.wmrc_total;
  const excl = bucket.negative_or_exclusion_records;
  const scopeTag = useWindow ? "this week" : "study total";
  const base = `${total} completion${total === 1 ? "" : "s"} (${scopeTag})`;
  return excl > 0 ? `${base} · incl. ${excl} exclusion${excl === 1 ? "" : "s"}` : base;
});

const scopeTabs = [
  { id: "project", label: "This project", testId: "your-work-scope-project" },
  { id: "workspace", label: "Entire lab", testId: "your-work-scope-workspace" },
];
const workScope = ref<"project" | "workspace">("project");
const workFeed = ref<WorkFeedPayload | null>(null);
const workLoading = ref(false);
const workFilter = ref("all");
const workExpanded = ref(false);
const workPreviewSize = 4;
const workFilters = [
  { value: "all", label: "All work" },
  { value: "draft_run", label: "Drafts" },
  { value: "reviews", label: "Reviews" },
  { value: "delegation", label: "Passes" },
];

let workFeedSeq = 0;
async function refreshWorkFeed() {
  if(props.bootstrap?.world)return;
  const seq = ++workFeedSeq;
  const pid = props.project?.project_id;
  if (!pid) return;
  workLoading.value = true;
  const result = await fetchWorkFeedApi(pid, workScope.value).catch(() => null);
  if (seq !== workFeedSeq) return;
  workFeed.value = result?.counts ? result : null;
  workLoading.value = false;
}

watch(
  () => [
    props.project?.project_id,
    workScope.value,
    props.pendingApprovalCount,
    props.recordCount,
    workScope.value === "workspace" ? props.workspacePendingApprovalCount : null,
  ] as const,
  ([pid, scope], previous) => {
    if (previous?.[0] !== pid || previous?.[1] !== scope) {
      workFeed.value = null;
      workFilter.value = "all";
      workExpanded.value = false;
    }
    void refreshWorkFeed();
  },
  { immediate: true },
);

const workItems = computed(() => {
  const feed = workFeed.value;
  return [
    ...(feed?.returned_reviews ?? []),
    ...(feed?.in_progress_runs ?? []),
    ...(feed?.pending_reviews ?? []),
    ...(feed?.active_delegations ?? []),
  ];
});
const filteredWork = computed(() => {
  if (workFilter.value === "all") return workItems.value;
  return workItems.value.filter((item) =>
    workFilter.value === "reviews"
      ? item.kind === "approval" || item.kind === "returned_review"
      : item.kind === workFilter.value,
  );
});
const visibleWork = computed(() =>
  workExpanded.value ? filteredWork.value : filteredWork.value.slice(0, workPreviewSize),
);
</script>

<template>
  <article class="overview-briefing" :aria-label="project ? 'Project Overview' : 'Workspace Overview'">
    <header class="briefing-header">
      <div>
        <div class="project-title">
          <h1 class="editorial-title">{{ project ? language.display("project", project.name) : "Workspace Overview" }}</h1>
          <button
            v-if="project && canRename"
            type="button"
            class="icon-btn"
            title="Rename project"
            aria-label="Rename project"
            data-testid="overview-rename-project"
            @click="emit('rename', project, $event)"
          >
            <PencilLine :size="15" />
          </button>
        </div>
        <div v-if="project" class="telemetry-strip tabular" aria-label="Project summary">
          <span v-if="bootstrap?.world && project.simulation">{{language.preferences.ui==="zh-CN"?"教学复原":"Reconstruction"}}</span>
          <span v-else-if="project.visibility">{{ humanizeVisibility(project.visibility) }}</span>
          <button type="button" @click="emit('navigate', 'project_protocols')">
            {{ protocolCount }} {{ language.preferences.ui === "zh-CN" ? t("Protocols") : protocolCount === 1 ? "protocol" : "protocols" }}
          </button>
          <button type="button" @click="emit('navigate', 'project_records')">
            {{ recordCount }} {{ language.preferences.ui === "zh-CN" ? t("Records") : recordCount === 1 ? "record" : "records" }}
          </button>
          <button v-if="pendingApprovalCount" type="button" @click="emit('openApprovals', 'pending_approval')">
            {{ pendingApprovalCount }} pending review{{ pendingApprovalCount === 1 ? "" : "s" }}
          </button>
        </div>
      </div>
      <button
        v-if="project"
        type="button"
        class="btn btn-secondary btn-sm"
        :aria-expanded="detailsOpen"
        aria-controls="overview-details"
        data-testid="overview-details-toggle" data-follow-ref="action:details" data-follow-label="Project details"
        @click="detailsOpen = !detailsOpen"
      >
        {{ t("Project details") }} <ChevronDown :size="14" class="chevron" />
      </button>
    </header>

    <div v-if="!project" class="briefing-message">
      <p>{{ isViewer ? "Select a project to see its work." : "Create a project to start organizing your work." }}</p>
      <button v-if="isViewer" type="button" class="btn btn-primary" @click="emit('navigate', 'projects')">
        Browse projects
      </button>
      <button v-else type="button" class="btn btn-primary" data-testid="new-project-btn"
        @click="emit('openNewProject', captureClickOrigin($event))">
        <Plus :size="14" /> New Project
      </button>
    </div>

    <template v-else>
      <section v-show="detailsOpen" id="overview-details" class="project-details" data-testid="overview-workspace-details">
        <p v-if="projectDescription">{{ projectDescription }}</p>
        <dl>
          <div v-if="studyPeriodLabel"><dt>{{ t("Study period") }}</dt><dd class="tabular">{{ studyPeriodLabel }}</dd></div>
          <div v-if="project.metadata?.location"><dt>{{ t("Location") }}</dt><dd>{{ project.metadata.location }}</dd></div>
          <div><dt>{{ t("Organization") }}</dt><dd>{{ language.display("lab", bootstrap?.organization.name ?? "") }}</dd></div>
          <div>
            <dt>{{ t("Your role") }}</dt>
            <dd>{{ canManageOrg ? "Admin" : effectiveCapabilities.is_project_steward ? "Manager" : effectiveCapabilities.role }}</dd>
          </div>
          <div v-if="!bootstrap?.world"><dt>{{ t("Approval policy") }}</dt><dd>{{ humanizeRiskCeiling(project.direct_risk_ceiling) }}</dd></div>
          <div v-if="wmrcSummaryLabel">
            <dt>{{ t("Research activity") }}</dt>
            <dd class="tabular" data-testid="overview-wmrc-readout">{{ wmrcSummaryLabel }}</dd>
          </div>
          <div v-if="showTechDetails"><dt>Project slug</dt><dd class="mono">{{ project.slug }}</dd></div>
          <div v-if="showTechDetails"><dt>{{ t("Plugins") }}</dt><dd>{{ enabledPluginCount }} active / {{ totalPluginCount }} total</dd></div>
          <div v-if="showTechDetails && (canManageOrg || canManageProject)">
            <dt>MCP endpoint</dt><dd class="mono">{{ mcpEndpointUrl }}</dd>
          </div>
        </dl>
        <div v-if="canManageProject" class="detail-actions">
          <button v-if="canManageProject" type="button" class="btn btn-secondary btn-sm" data-testid="project-governance-btn"
            @click="emit('openGovernance', captureClickOrigin($event))">
            Sharing &amp; Permissions
          </button>
        </div>
      </section>

      <div class="briefing-body" :class="{ 'has-margin': hasMargin }">
        <div class="briefing-main">
          <section v-if="bootstrap?.world" data-testid="historical-activity">
            <div class="section-heading"><h2>{{language.preferences.ui==="zh-CN"?"最近记录":"Recent records"}}</h2>
              <button class="text-action" @click="emit('navigate','project_records')">{{t("Records")}} <ArrowRight :size="13"/></button>
            </div>
            <p v-if="!project.recent?.length" class="meta">{{ language.preferences.ui==="zh-CN"?"此时还没有实验记录。":"No records yet." }}</p>
            <ul v-else>
              <li v-for="r in project.recent" :key="r.record_id" class="protocol-row">
                <button type="button" class="protocol-guide"
                  @click="emit('navigateDeep','project_records',{project:project.project_id,protocol:r.protocol_id,record:r.record_id,version:r.protocol_version})">
                  <span><strong>{{r.title}}</strong><span class="meta">{{r.at.replace('T',' ').slice(0,16)}} UTC · {{r.state}} · v{{r.revision}}</span></span>
                </button>
                <ArrowRight :size="14"/>
              </li>
            </ul>
          </section>
          <section v-else data-testid="overview-your-work" aria-labelledby="work-title">
            <div class="section-heading">
              <h2 id="work-title" data-follow-ref="section:work" data-follow-label="Your Work">{{ t("Your Work") }}</h2>
              <UiSelect
                v-if="workItems.length > workPreviewSize || workFilter !== 'all'"
                class="work-filter"
                :model-value="workFilter"
                :options="workFilters"
                variant="subtle"
                size="sm"
                aria-label="Filter work"
                test-id="overview-work-filter"
                @update:model-value="workFilter = String($event); workExpanded = false"
              />
              <SegmentedTabs
                class="work-scope"
                :tabs="scopeTabs.map(tab => ({ ...tab, label: t(tab.label) }))"
                :model-value="workScope"
                layout-id="overview-scope"
                aria-label="Work feed scope"
                data-testid="your-work-scope-toggle"
                @update:model-value="workScope = $event === 'workspace' ? 'workspace' : 'project'"
              />
            </div>
            <div v-if="!workFeed && workLoading" class="briefing-message" role="status">Loading work…</div>
            <div v-else-if="!workFeed" class="briefing-message" role="status">
              Couldn’t load your work.
              <button type="button" class="text-action" @click="refreshWorkFeed">Try again</button>
            </div>
            <div v-else-if="!filteredWork.length && workFilter !== 'all'" class="briefing-message">
              No matching work.
              <button type="button" class="text-action" @click="workFilter = 'all'">Clear filter</button>
            </div>
            <div v-else-if="!filteredWork.length" class="briefing-message" role="status">
              <CheckCircle2 :size="17" class="caught-up" />
              {{ t(workScope === "project" ? "All caught up in this project." : "All caught up across the lab.") }}
            </div>
            <ul v-else class="work-list" aria-label="Open work">
              <li
                v-for="(item, idx) in visibleWork"
                :key="item.kind === 'draft_run' ? item.record_id : item.kind === 'delegation' ? item.token_id : item.operation_id"
                class="work-row"
                :data-testid="item.kind === 'returned_review' ? 'your-work-returned-row' : undefined"
              >
                <div>
                  <template v-if="item.kind === 'returned_review'">
                    <strong>{{ humanizeApprovalSummary(item.summary, showTechDetails) }}</strong>
                    <div class="meta">
                      <span class="returned">Returned</span>
                      <template v-if="item.decided_by"> by {{ humanizeActor(item.decided_by) }}</template>
                      <template v-if="!item.is_current_project"> · {{ item.project_name }}</template>
                      · {{ humanizeDateTime(item.decided_at) }}
                    </div>
                    <p v-if="item.decision_note" class="review-note">{{ item.decision_note }}</p>
                  </template>
                  <template v-else-if="item.kind === 'draft_run'">
                    <strong>{{ humanizeRecordLabel(item.label, showTechDetails) }}</strong>
                    <div class="meta">
                      Draft · {{ formatRunProtocolLabel(item.protocol_id) }} v{{ item.protocol_version }}
                      <template v-if="!item.is_current_project"> · {{ item.project_name }}</template>
                      · {{ humanizeDateTime(item.updated_at) }}
                    </div>
                  </template>
                  <template v-else-if="item.kind === 'approval'">
                    <strong>{{ humanizeApprovalSummary(item.summary, showTechDetails) }}</strong>
                    <div class="meta">
                      {{ item.can_attest ? humanizeActor(item.actor_id) : "Your proposal" }}
                      <template v-if="!item.is_current_project"> · {{ item.project_name }}</template>
                      <template v-if="item.escalation_reasons.length">
                        · {{ humanizeEscalationReason(item.escalation_reasons[0]!, showTechDetails) }}
                      </template>
                      · {{ humanizeDateTime(item.created_at) }}
                    </div>
                  </template>
                  <template v-else>
                    <strong>{{ item.name }}</strong>
                    <div class="meta">
                      {{ humanizeHandoffPreset(item.preset) }}
                      <template v-if="!item.is_current_project"> · {{ item.project_name }}</template>
                      · {{ item.commits_used }}<template v-if="item.max_commits != null"> / {{ item.max_commits }}</template> submissions
                      · {{ humanizeExpiry(item.expires_at) }}
                      <template v-if="item.blind_isolation"> · Blind</template>
                    </div>
                  </template>
                </div>
                <button v-if="item.kind === 'returned_review'" type="button" class="btn btn-sm"
                  :class="idx === 0 ? 'btn-primary' : 'btn-secondary'"
                  @click="emit('openApprovals', 'rejected')">Review note</button>
                <button v-else-if="item.kind === 'draft_run'" type="button" class="btn btn-sm"
                  :class="idx === 0 ? 'btn-primary' : 'btn-secondary'"
                  @click="emit('navigateDeep', 'project_records', { project: item.project_id, protocol: item.protocol_id, record: item.record_id, mode: 'focus' })">
                  Resume
                </button>
                <button v-else-if="item.kind === 'approval'" type="button" class="text-action"
                  @click="emit('openApprovals', 'pending_approval')">{{ item.can_attest ? "Review" : "Inspect" }}</button>
                <button v-else-if="item.is_current_project" type="button" class="text-action"
                  @click="emit('openGovernance', captureClickOrigin($event), { tab: 'handoff', protocolId: item.protocol_ids[0] ?? null })">
                  Manage
                </button>
                <button v-else type="button" class="text-action"
                  @click="emit('navigateDeep', 'project_overview', { project: item.project_id })">Open project</button>
              </li>
            </ul>
            <button v-if="filteredWork.length > workPreviewSize" type="button" class="text-action"
              data-testid="overview-more-work" :aria-expanded="workExpanded" @click="workExpanded = !workExpanded">
              {{ workExpanded ? "Show less" : `Show ${filteredWork.length - workPreviewSize} more` }}
              <ChevronDown :size="14" class="chevron" />
            </button>
          </section>

          <section aria-labelledby="protocols-title">
            <div class="section-heading">
              <h2 id="protocols-title" data-follow-ref="section:protocols" data-follow-label="Protocols">{{ t("Protocols") }}</h2>
              <button v-if="latestProtocols.length > 3" type="button" class="text-action"
                @click="emit('navigate', 'project_protocols')">
                View all {{ protocolCount }} <ArrowRight :size="13" />
              </button>
            </div>
            <div v-if="latestProtocols.length === 0" class="briefing-message">
              <span>No protocols published yet.</span>
              <button v-if="!isViewer" type="button" class="btn btn-sm"
                :class="workItems.length ? 'btn-secondary' : 'btn-primary'"
                @click="emit('navigateDeep', 'project_protocols', { mode: 'author' })">
                <Plus :size="14" /> Create Protocol
              </button>
              <LoadingButton v-if="canManageOrg" variant="secondary" size="sm" :loading="busy"
                test-id="seed-pcr-btn" @click="emit('seedDemo')">Load Sample Lab</LoadingButton>
            </div>
            <ul v-else>
              <li v-for="(proto, idx) in latestProtocols.slice(0, 3)" :key="proto.protocol_id" class="protocol-row">
                <button type="button" class="protocol-guide" :aria-label="`Guide · ${humanizeTitle(proto.title)}`"
                  @click="emit('openProtocol', proto.protocol_id, 'notebook')">
                  <BookOpen :size="17" />
                  <span>
                    <strong>{{ language.display("title", humanizeTitle(proto.title)) }}</strong>
                    <span class="meta">
                      v{{ proto.version }}
                      <template v-if="protocolCount > 1 && protocolRecordCounts[proto.protocol_id]">
                        · {{ protocolRecordCounts[proto.protocol_id] }} record{{ protocolRecordCounts[proto.protocol_id] === 1 ? "" : "s" }}
                      </template>
                      <template v-if="showTechDetails"> · {{ proto.protocol_id }} · {{ proto.ir_digest.slice(0, 16) }}…</template>
                    </span>
                  </span>
                </button>
                <div class="protocol-actions">
                  <button v-if="canDelegate" type="button" class="btn btn-sm share-pass"
                    title="Share Pass" :aria-label="`Share Pass · ${humanizeTitle(proto.title)}`"
                    @click="emit('delegateProtocol', proto.protocol_id, $event)">
                    <Share2 :size="15" />
                  </button>
                  <button v-if="!isViewer" type="button" class="btn btn-sm"
                    :class="idx === 0 && workFeed && !workItems.length ? 'btn-braun' : 'btn-secondary'"
                    @click="emit('openProtocol', proto.protocol_id, 'run')">{{ t("Start Run") }}</button>
                </div>
              </li>
            </ul>
          </section>
        </div>

        <aside v-if="hasMargin" class="briefing-margin">
          <section v-if="bootstrap?.world">
            <div class="section-heading"><h2>{{language.preferences.ui==="zh-CN"?"项目团队":"Project team"}} <span class="meta">{{project.team?.length||""}}</span></h2></div>
            <p v-if="project.metadata?.location" class="meta">{{project.metadata.location}}</p>
            <ol class="activity-list">
              <li v-for="(m,i) in project.team" :key="i"><strong>{{m.name}}</strong><span v-if="m.role" class="meta"> · {{m.role}}</span></li>
            </ol>
            <button class="text-action" @click="emit('navigate','labs')">{{ language.preferences.ui==="zh-CN"?"实验室与成员":"Lab and members" }} <ArrowRight :size="13"/></button>
          </section>
          <section v-if="auditEvents.length" aria-labelledby="activity-title">
            <div class="section-heading"><h2 id="activity-title" data-follow-ref="section:activity" data-follow-label="Recent Activity">{{ t("Recent Activity") }}</h2></div>
            <ol class="activity-list">
              <li v-for="ev in visibleEvents" :key="ev.event_id">
                <strong>{{ humanizeEventType(ev.event_type) }}</strong>
                <div class="meta">
                  {{ humanizeActor(ev.actor_id) }} · <time :datetime="ev.created_at">{{ humanizeDateTime(ev.created_at) }}</time>
                </div>
                <div v-if="showTechDetails" class="meta mono">
                  {{ ev.event_type }} · {{ humanizeDomain(ev.resource_domain, bootstrap?.plugins) }} · {{ ev.created_at }}
                </div>
              </li>
            </ol>
            <button v-if="auditEvents.length > 4" type="button" class="text-action"
              :aria-expanded="activityExpanded" @click="activityExpanded = !activityExpanded">
              {{ t(activityExpanded ? "Show less" : "Show more activity") }} <ChevronDown :size="14" class="chevron" />
            </button>
          </section>

          <details v-if="pulseSnapshots.length || canManageProject" class="modules" data-testid="overview-project-pulse">
            <summary>Project modules <ChevronDown :size="15" class="chevron" /></summary>
            <button v-for="item in visiblePulseSnapshots" :key="item.pulse_id" type="button"
              class="module-row" :data-testid="`pulse-row-${item.pulse_id}`" @click="emit('navigate', item.menu_id)">
              <span>
                <strong>{{ item.title }}</strong>
                <span v-if="item.latestTitle" class="meta">{{ item.latestTitle }}</span>
              </span>
              <span class="meta">{{ formatPulseCount(item.count, item.unit_label) }}</span>
              <ArrowRight :size="13" />
            </button>
            <button v-if="emptyPulseSnapshots.length" type="button" class="text-action"
              data-testid="toggle-empty-modules-btn" :aria-expanded="showEmptyModules" @click="showEmptyModules = !showEmptyModules">
              {{ showEmptyModules ? "Hide unused modules" : `Show ${emptyPulseSnapshots.length} unused module${emptyPulseSnapshots.length === 1 ? "" : "s"}` }}
            </button>
            <div v-if="canManageProject" class="module-profile">
              <span class="meta">Sidebar preset</span>
              <UiSelect :model-value="currentProfile" :options="WORKSPACE_PROFILE_OPTIONS" size="sm"
                aria-label="Sidebar workspace preset" test-id="overview-profile-select"
                :disabled="savingProfile" @update:model-value="onChangeWorkspaceProfile(String($event))" />
            </div>
          </details>
        </aside>
      </div>
    </template>
  </article>
</template>

<style scoped>
.overview-briefing {
  --inset: clamp(18px, 3cqi, 36px);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-sm);
  padding-inline: var(--inset);
  overflow-wrap: anywhere;
}
.briefing-header, .section-heading, .work-row, .protocol-row, .modules summary {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.briefing-header, .section-heading, .protocol-row {
  flex-wrap: wrap;
}
.briefing-header {
  padding-block: var(--inset) 22px;
}
.project-title {
  display: flex;
  align-items: center;
  gap: 10px;
}
.project-title .icon-btn { flex-shrink: 0; }
h1, h2, p, ul, ol, dl, dd {
  margin: 0;
}
h1 {
  font-size: clamp(24px, 3cqi, 32px);
  line-height: 1.15;
}
h2 {
  font-size: 16px;
  font-weight: 650;
  letter-spacing: -0.02em;
}
ul, ol {
  padding: 0;
  list-style: none;
}
strong {
  font-weight: 580;
  font-size: 13.5px;
  line-height: 1.45;
}
svg, .work-row button {
  flex-shrink: 0;
}
.telemetry-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 0;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  margin-top: 9px;
}
.telemetry-strip button, .text-action, .protocol-guide, .module-row {
  border: none;
  background: transparent;
  padding: 0;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.telemetry-strip button {
  border-left: 1px solid var(--border-default);
  margin-left: 12px;
  padding-left: 12px;
  line-height: 1.1;
}
.text-action {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 30px;
  color: var(--accent-teal);
  font-weight: 550;
  font-size: 12.5px;
}
.telemetry-strip button:hover, .text-action:hover, .protocol-guide:hover strong, .module-row:hover strong {
  color: var(--accent-teal);
  text-decoration: underline;
  text-underline-offset: 3px;
}
[aria-expanded="true"] .chevron, .modules[open] .chevron {
  transform: rotate(180deg);
}
.briefing-body, .project-details, .briefing-main section + section, .briefing-margin section + .modules {
  border-top: 1px solid var(--border-subtle);
}
.project-details {
  padding-block: 20px;
  font-size: 13px;
}
.project-details p {
  margin-bottom: 18px;
  color: var(--text-secondary);
  white-space: pre-line;
}
.project-details dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(170px, 100%), 1fr));
  gap: 16px;
}
dt {
  font-size: 12px;
  color: var(--text-muted);
  margin-bottom: 3px;
}
.detail-actions, .briefing-message, .protocol-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.detail-actions {
  margin-top: 18px;
}
.briefing-body {
  padding-block: 24px var(--inset);
}
.briefing-body.has-margin {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(260px, 1fr);
  gap: var(--inset);
}
.briefing-margin {
  border-left: 1px solid var(--border-subtle);
  padding-left: var(--inset);
}
.section-heading {
  min-height: 36px;
  margin-bottom: 8px;
}
.work-scope {
  margin: 0;
}
.work-filter {
  margin-right: auto;
  max-width: 112px;
}
.briefing-message {
  color: var(--text-secondary);
  font-size: 13.5px;
  padding: 18px 0;
}
.caught-up {
  color: var(--success);
}
.briefing-main section + section {
  margin-top: 20px;
  padding-top: 20px;
}
.work-row, .protocol-row, .module-row {
  padding-block: 14px;
}
.work-row + .work-row, .protocol-row + .protocol-row, .module-row + .module-row {
  border-top: 1px solid var(--border-subtle);
}
.meta {
  display: block;
  margin-top: 3px;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
}
.returned {
  color: var(--danger);
  font-weight: 550;
}
.review-note {
  margin-top: 7px;
  border-left: 2px solid var(--border-default);
  padding-left: 10px;
  color: var(--text-secondary);
  font-size: 13px;
}
.protocol-guide, .module-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.protocol-guide {
  flex: 1 1 160px;
}
.protocol-guide svg, .module-row svg {
  color: var(--text-muted);
}
.share-pass {
  color: var(--text-secondary);
  background: transparent;
}
.share-pass:hover, .share-pass:focus-visible {
  background: var(--bg-subtle);
  color: var(--text-primary);
}
.protocol-actions {
  margin-left: auto;
  gap: 5px;
}
.activity-list {
  margin-block: 18px 4px;
}
.activity-list li {
  position: relative;
  padding: 0 0 18px 20px;
}
.activity-list li:last-child {
  padding-bottom: 0;
}
.activity-list li:not(:last-child)::before {
  content: "";
  position: absolute;
  left: 3px;
  top: 10px;
  bottom: -10px;
  border-left: 1px solid var(--border-default);
}
.activity-list li::after {
  content: "";
  position: absolute;
  left: 0;
  top: 7px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--paper-anodized);
  border: 1px solid var(--border-strong);
}
.activity-list li:first-child::after {
  background: var(--accent-teal);
  border-color: var(--accent-teal);
}
.briefing-margin section + .modules {
  margin-top: 22px;
  padding-top: 14px;
}
.modules summary {
  cursor: pointer;
  list-style: none;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 580;
  min-height: 32px;
}
.modules summary::-webkit-details-marker {
  display: none;
}
.module-row {
  width: 100%;
}
.module-row > :first-child {
  flex: 1;
  min-width: 0;
}
.module-row > :first-child .meta {
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
.module-profile {
  margin-top: 14px;
  display: grid;
  gap: 6px;
  grid-template-columns: minmax(0, 1fr);
}
@container page (max-width: 820px) {
  .briefing-body.has-margin {
    grid-template-columns: minmax(0, 1fr);
  }
  .briefing-margin {
    border-top: 1px solid var(--border-subtle);
    border-left: none;
    padding: 18px 0 0;
  }
}
@container page (max-width: 480px) {
  .work-row {
    align-items: flex-start;
    flex-direction: column;
    gap: 8px;
  }
  .telemetry-strip {
    gap: 6px 12px;
  }
  .telemetry-strip button {
    margin: 0;
    border: 0;
    padding: 0;
  }
}
</style>
