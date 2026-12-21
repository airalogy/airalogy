<script setup lang="ts">
import { useLanguage } from "../composables/useLanguage.js";
import { computed, onMounted, ref, watch } from "vue";
import {
  Activity,
  Building2,
  Copy,
  FolderKanban,
  KeyRound,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Server,
  Shield,
  Users,
  X,
} from "@lucide/vue";
import type { ActiveExtensionEntry } from "@airalogy/spec";
import type { FallbackSpec, WidgetRegistry } from "@airalogy/plugin-sdk-web";
import {
  inviteMemberApi,
  fetchAuditEvents,
  fetchSystemHealth,
  fetchWorkspaceUsers,
  updateMemberApi,
  updateOrganizationApi,
  updateProjectPolicyApi,
  type AuditEventItem,
  type AuthState,
  type MenuSlotItem,
  type PermissionDomain,
  type PluginSummary,
  type ProjectSummary,
  type ProtocolSummary,
  type SystemHealthInfo,
  type WebRouteItem,
  type WorkspaceUser,
} from "../api.js";
import IconSvg from "../components/IconSvg.vue";
import UiSelect, { type UiSelectOption } from "../components/UiSelect.vue";
import LoadingButton from "../components/motion/LoadingButton.vue";
import { menuIcon, singleAiVendorId } from "../composables/useShellNavigation.js";
import {
  APPROVAL_POLICY_OPTIONS,
  humanizeActor,
  humanizeDateTime,
  humanizeDomain,
  humanizeEventType,
  humanizeRiskCeiling,
  showTechDetails,
} from "../utils/humanize.js";
import DomainPluginView from "./DomainPluginView.vue";
import PluginsView from "./PluginsView.vue";
import TokensView from "./TokensView.vue";

export type OrgAdminTab =
  | "overview"
  | "members"
  | "projects"
  | "plugins"
  | "integrations"
  | "tokens"
  | "audit";

const VALID_TABS = new Set<OrgAdminTab>([
  "overview",
  "members",
  "projects",
  "plugins",
  "integrations",
  "tokens",
  "audit",
]);

const language = useLanguage();
const t = (key: string) => language.value.t(key);

const props = withDefaults(
  defineProps<{
    organization: { id: string; name: string; slug?: string };
    auth: AuthState;
    canManagePlugins?: boolean;
    projects: ProjectSummary[];
    selectedProjectId: string;
    protocols: ProtocolSummary[];
    plugins: PluginSummary[];
    allMenus: MenuSlotItem[];
    integrationMenus: MenuSlotItem[];
    webRoutes: WebRouteItem[];
    extensions: Record<string, ActiveExtensionEntry[]>;
    domains: PermissionDomain[];
    pendingApprovalCount: number;
    registry: WidgetRegistry;
    registryRevision: number;
    typeFallbacks: Record<string, FallbackSpec>;
    busy?: boolean;
    initialTab?: string;
    initialIntegrationId?: string;
  }>(),
  {
    canManagePlugins: true,
    busy: false,
    initialTab: "overview",
    initialIntegrationId: "",
  },
);

const emit = defineEmits<{
  (e: "update:integrationId", id: string): void;
  (e: "update:tab", tab: OrgAdminTab): void;
  (e: "togglePlugin", pluginId: string, enable: boolean): void;
  (e: "openMenu", menuId: string): void;
  (e: "selectProject", projectId: string, targetView?: string): void;
  (e: "openApprovals"): void;
  (e: "changed"): void;
  (e: "notify", level: "info" | "success" | "error", msg: string): void;
}>();

const activeTab = ref<OrgAdminTab>(
  VALID_TABS.has(props.initialTab as OrgAdminTab) ? (props.initialTab as OrgAdminTab) : "overview",
);
const activeIntegrationId = ref<string>(
  props.initialIntegrationId || props.integrationMenus[0]?.id || "",
);
const singleProviderMenus = computed(() => {
  const [provider, gateway] = props.integrationMenus;
  if (props.integrationMenus.length !== 2 || !provider || gateway?.plugin_id !== "airalogy.ai-gateway") return null;
  return provider.plugin_id === singleAiVendorId(props.extensions) ? { provider, gateway } : null;
});

watch(activeIntegrationId, (id) => emit("update:integrationId", id));

watch(
  () => props.initialTab,
  (next) => {
    if (next && VALID_TABS.has(next as OrgAdminTab)) {
      activeTab.value = next as OrgAdminTab;
    }
  },
);

watch(
  () => props.initialIntegrationId,
  (next) => {
    if (next && props.integrationMenus.some((m) => m.id === next)) {
      activeIntegrationId.value = next;
    }
  },
);

watch(
  () => props.integrationMenus,
  (list) => {
    if (list.length > 0 && !list.some((m) => m.id === activeIntegrationId.value)) {
      activeIntegrationId.value = list[0]!.id;
    }
  },
  { immediate: true },
);

watch(activeTab, (tab) => {
  if (tab !== "members" && showAddMember.value) toggleMemberForm();
  emit("update:tab", tab);
  if (tab === "overview") void loadOverviewData();
  else if (tab === "members") void loadMembers();
  else if (tab === "audit") void loadAuditLog();
});

const canManage = computed(() =>
  props.auth.user ? props.auth.user.role === "admin" : !props.auth.auth_required,
);

const pluginAvatarById = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const p of props.plugins) {
    if (p.icon) map[p.id] = p.icon;
  }
  return map;
});

const enabledPluginCount = computed(() => props.plugins.filter((p) => p.enabled).length);

const mcpEndpointUrl = computed(() => {
  if (typeof window !== "undefined" && window.location?.origin) {
    return `${window.location.origin}/api/mcp`;
  }
  return "http://127.0.0.1:8000/api/mcp";
});

// --- Overview & System ---
const orgNameInput = ref(props.organization.name);
const savingOrg = ref(false);
const health = ref<SystemHealthInfo | null>(null);
const loadingHealth = ref(false);

watch(
  () => props.organization.name,
  (name) => {
    orgNameInput.value = name;
  },
);

async function loadOverviewData() {
  loadingHealth.value = true;
  try {
    const [h, u] = await Promise.all([
      fetchSystemHealth().catch(() => null),
      fetchWorkspaceUsers().catch(() => members.value),
    ]);
    if (h) health.value = h;
    members.value = u;
  } finally {
    loadingHealth.value = false;
  }
}

async function onSaveOrg() {
  if (!orgNameInput.value.trim()) {
    emit("notify", "error", "Organization name cannot be empty.");
    return;
  }
  savingOrg.value = true;
  try {
    await updateOrganizationApi(props.organization.id, { name: orgNameInput.value.trim() });
    emit("notify", "success", "Organization name updated.");
    emit("changed");
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    savingOrg.value = false;
  }
}

async function copyMcpUrl() {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      await navigator.clipboard.writeText(mcpEndpointUrl.value);
    }
    emit("notify", "success", "Copied MCP endpoint URL.");
  } catch {
    emit("notify", "info", mcpEndpointUrl.value);
  }
}

// --- Members & Roles ---
const members = ref<WorkspaceUser[]>([]);
const loadingMembers = ref(false);
const showAddMember = ref(false);
const inviteLink = ref("");
function toggleMemberForm() {
  showAddMember.value = !showAddMember.value;
  newMemberEmail.value = inviteLink.value = "";
  newMemberRole.value = "researcher";
}

const newMemberEmail = ref("");
const newMemberRole = ref<string>("researcher");
const creatingMember = ref(false);
const updatingMemberId = ref<string | null>(null);

const roleOptions = computed<UiSelectOption[]>(() => [
  { value: "admin", label: language.value.t("role.admin", "Admin"), subtitle: t("Manage this lab, its projects and members") },
  { value: "researcher", label: t("Researcher"), subtitle: t("Author protocols, record runs, issue keys") },
  { value: "viewer", label: t("Viewer"), subtitle: t("Read-only inspection and audit access") },
]);
function roleLabel(role: string) {
  return language.value.preferences.ui === "en" ? role : roleOptions.value.find(o => o.value === role)?.label ?? role;
}

async function loadMembers() {
  loadingMembers.value = true;
  try {
    members.value = await fetchWorkspaceUsers();
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    loadingMembers.value = false;
  }
}

async function onCreateMember() {
  if (!newMemberEmail.value.trim() || creatingMember.value) return;
  creatingMember.value = true;
  try {
    const { code } = await inviteMemberApi(newMemberEmail.value.trim(), newMemberRole.value);
    inviteLink.value = window.location.origin + "/#join?code=" + encodeURIComponent(code);
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    creatingMember.value = false;
  }
}

async function copyInvite() {
  try {
    await navigator.clipboard.writeText(inviteLink.value);
    emit("notify", "success", "Invitation link copied. Share it privately with " + newMemberEmail.value + ".");
  } catch {
    emit("notify", "error", "Allow clipboard access and try again.");
  }
}

async function onChangeMemberRole(user: WorkspaceUser, nextRole: string) {
  if (user.role === nextRole) return;
  updatingMemberId.value = user.user_id;
  try {
    await updateMemberApi(user.user_id, { role: nextRole });
    emit("notify", "success", `Updated ${user.display_name} to ${nextRole}.`);
    await loadMembers();
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    updatingMemberId.value = null;
  }
}

async function onToggleMemberDisabled(user: WorkspaceUser) {
  const nextDisabled = !user.disabled_at;
  updatingMemberId.value = user.user_id;
  try {
    await updateMemberApi(user.user_id, { disabled: nextDisabled });
    emit(
      "notify",
      nextDisabled ? "info" : "success",
      nextDisabled ? `Disabled lab access for ${user.email}.` : `Restored lab access for ${user.email}.`,
    );
    await loadMembers();
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    updatingMemberId.value = null;
  }
}

// --- Projects & Governance ---
const updatingProjectId = ref<string | null>(null);

const ceilingOptions: UiSelectOption[] = APPROVAL_POLICY_OPTIONS;

async function onChangeProjectCeiling(proj: ProjectSummary, nextCeiling: string) {
  if (proj.direct_risk_ceiling === nextCeiling) return;
  updatingProjectId.value = proj.project_id;
  try {
    await updateProjectPolicyApi(props.organization.id, proj.project_id, {
      direct_risk_ceiling: nextCeiling,
    });
    emit(
      "notify",
      "success",
      `Updated "${proj.name}" approval policy to ${humanizeRiskCeiling(nextCeiling)}.`,
    );
    emit("changed");
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    updatingProjectId.value = null;
  }
}

// --- Audit Log ---
const auditItems = ref<AuditEventItem[]>([]);
const loadingAudit = ref(false);
const auditSearch = ref("");
const auditDomainFilter = ref<string>("all");

const auditDomainOptions = computed<UiSelectOption[]>(() => {
  const domains = Array.from(new Set(auditItems.value.map((e) => e.resource_domain))).sort();
  return [
    { value: "all", label: "All domains" },
    ...domains.map((d) => ({ value: d, label: humanizeDomain(d, props.plugins) })),
  ];
});

const filteredAuditItems = computed(() => {
  const q = auditSearch.value.trim().toLowerCase();
  return auditItems.value.filter((ev) => {
    if (auditDomainFilter.value !== "all" && ev.resource_domain !== auditDomainFilter.value) {
      return false;
    }
    if (!q) return true;
    const hay = [
      ev.event_type,
      humanizeEventType(ev.event_type),
      ev.actor_id,
      humanizeActor(ev.actor_id),
      ev.resource_domain,
      ev.project_id ?? "",
      JSON.stringify(ev.payload ?? {}),
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
});

async function loadAuditLog() {
  loadingAudit.value = true;
  try {
    auditItems.value = await fetchAuditEvents(200);
  } catch (err) {
    emit("notify", "error", err instanceof Error ? err.message : String(err));
  } finally {
    loadingAudit.value = false;
  }
}

const navTabs = computed(() => [
  { id: "overview" as const, label: "Overview", icon: Building2 },
  { id: "members" as const, label: "Members", icon: Users, count: members.value.length || undefined },
  { id: "projects" as const, label: "Projects", icon: FolderKanban, count: props.projects.length || undefined },
  { id: "plugins" as const, label: "Plugins", icon: Puzzle, count: enabledPluginCount.value },
  { id: "integrations" as const, label: "Integrations", icon: Plug, count: singleProviderMenus.value ? undefined : props.integrationMenus.length || undefined },
  { id: "tokens" as const, label: "Developer", icon: KeyRound },
  { id: "audit" as const, label: "Audit Log", icon: Activity },
]);

onMounted(() => {
  void loadOverviewData();
  if (activeTab.value === "audit") void loadAuditLog();
});
</script>

<template>
  <section class="admin-workbench" data-testid="org-admin-view">
    <header class="page-header" :class="{ 'admin-compact-header': activeTab === 'integrations' }">
      <div>
        <h1 class="editorial-title">{{ t("Organization Admin") }}</h1>
        <p v-if="activeTab === 'plugins'">Plugin changes apply to every project in <strong>{{ language.display("lab", organization.name) }}</strong>.</p>
        <p v-else-if="activeTab === 'integrations'"><strong>{{ language.display("lab", organization.name) }}</strong> supplies the AI connection. Members use their own accounts.</p>
        <p v-else>{{ t("Manage members, policies and access for") }} <strong>{{ language.display("lab", organization.name) }}</strong>{{ t(".") }}</p>
      </div>
      <span class="badge" :class="canManage ? 'badge-success' : 'badge-neutral'">
        <Shield :size="11" style="margin-right: 4px" />
        {{ t(canManage ? "Admin access" : "Read-only") }}
      </span>
    </header>

    <!-- Flush Sub-Navigation Strip -->
    <nav class="admin-nav-strip" role="tablist" aria-label="Organization administration sections">
      <button
        v-for="tab in navTabs"
        :key="tab.id"
        type="button"
        role="tab"
        class="admin-nav-tab"
        :class="{ active: activeTab === tab.id }"
        :aria-selected="activeTab === tab.id"
        :data-testid="`admin-tab-${tab.id}`"
        @click="activeTab = tab.id"
      >
        <component :is="tab.icon" :size="13" />
        <span>{{ t(tab.label) }}</span>
        <span v-if="tab.count !== undefined" class="admin-nav-count tabular">{{ tab.count }}</span>
      </button>
    </nav>

    <!-- 1. Overview & System -->
    <div v-if="activeTab === 'overview'" class="admin-panel" data-testid="admin-panel-overview">
      <div class="telemetry-strip">
        <div class="telemetry-cell">
          <span class="telemetry-label">{{ t("Members") }}</span>
          <strong class="telemetry-val tabular">{{ members.length }}</strong>
          <span class="telemetry-sub">{{ members.filter((m) => !m.disabled_at).length }} active</span>
        </div>
        <div class="telemetry-cell">
          <span class="telemetry-label">{{ t("Projects") }}</span>
          <strong class="telemetry-val tabular">{{ projects.length }}</strong>
          <span class="telemetry-sub">in workspace</span>
        </div>
        <div class="telemetry-cell">
          <span class="telemetry-label">Plugins</span>
          <strong class="telemetry-val tabular">{{ enabledPluginCount }}</strong>
          <span class="telemetry-sub">of {{ plugins.length }} installed</span>
        </div>
        <div class="telemetry-cell">
          <span class="telemetry-label">Pending Reviews</span>
          <strong class="telemetry-val tabular">{{ pendingApprovalCount }}</strong>
          <span class="telemetry-sub">
            <button type="button" class="admin-inline-link" @click="emit('openApprovals')">
              {{ pendingApprovalCount > 0 ? "Open Inbox" : "All clear" }}
            </button>
          </span>
        </div>
      </div>

      <div class="card admin-sheet">
        <div class="admin-sheet-section">
          <div class="admin-section-head">
            <div>
              <h3>Organization Identity</h3>
              <p class="muted">Displayed in breadcrumbs, exported <code>.aira</code> archives, and MCP manifests.</p>
            </div>
          </div>

          <form class="admin-form-grid" @submit.prevent="onSaveOrg">
            <label class="field-row">
              <span class="field-label">Organization Name</span>
              <input
                v-model="orgNameInput"
                class="input"
                type="text"
                :disabled="!canManage"
                data-testid="admin-org-name-input"
              />
            </label>
            <label class="field-row">
              <span class="field-label">Organization ID</span>
              <input class="input mono" type="text" :value="organization.id" disabled />
            </label>
            <div v-if="canManage" class="admin-form-actions">
              <LoadingButton
                type="submit"
                variant="primary"
                size="sm"
                :loading="savingOrg"
                :disabled="!orgNameInput.trim() || orgNameInput.trim() === organization.name"
                test-id="admin-save-org-btn"
              >
                Save organization
              </LoadingButton>
            </div>
          </form>
        </div>

        <div class="admin-sheet-section">
          <div class="admin-section-head">
            <div>
              <h3><Server :size="14" class="admin-inline-icon" /> System Runtime &amp; MCP Gateway</h3>
              <p class="muted">Live platform health reported by this server instance.</p>
            </div>
            <LoadingButton variant="secondary" size="sm" :loading="loadingHealth" @click="loadOverviewData">
              <RefreshCw :size="13" />
              <span>{{ t("Refresh") }}</span>
            </LoadingButton>
          </div>

          <div class="system-kv-list">
            <div class="system-kv-row">
              <span class="system-kv-key">{{ t("Status") }}</span>
              <span class="badge badge-success">{{ health?.status ?? "ok" }}</span>
            </div>
            <div class="system-kv-row">
              <span class="system-kv-key">Platform Version</span>
              <span class="mono tabular">{{ health?.version ?? "2.1" }}</span>
            </div>
            <div class="system-kv-row">
              <span class="system-kv-key">Runtime / Database</span>
              <span class="mono">{{ health ? `${health.runtime} · ${health.dialect}` : "—" }}</span>
            </div>
            <div class="system-kv-row">
              <span class="system-kv-key">Authentication Enforcement</span>
              <span>{{ health?.auth_required ? "Required" : "Optional for the default lab" }}</span>
            </div>
            <div class="system-kv-row">
              <span class="system-kv-key">Streamable HTTP MCP Endpoint</span>
              <div class="row-actions">
                <code class="digest-chip">{{ mcpEndpointUrl }}</code>
                <button type="button" class="btn btn-secondary btn-sm" @click="copyMcpUrl">
                  <Copy :size="12" />
                  <span>Copy</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 2. Members & Roles -->
    <div v-else-if="activeTab === 'members'" class="admin-panel" data-testid="admin-panel-members">
      <div class="card admin-sheet">
        <div class="admin-sheet-section">
          <div class="admin-section-head">
            <div>
              <h3>{{ t("Workspace Members") }}</h3>
              <p class="muted">
                {{ t("Roles and access apply only to") }} <strong>{{ language.display("lab", organization.name) }}</strong>{{ t(".") }}
              </p>
            </div>
            <div class="row-actions">
              <LoadingButton variant="secondary" size="sm" :loading="loadingMembers" @click="loadMembers">
                <RefreshCw :size="13" />
                <span>{{ t("Refresh") }}</span>
              </LoadingButton>
              <button
                v-if="canManage"
                type="button"
                class="btn btn-primary btn-sm"
                data-testid="admin-add-member-toggle"
                @click="toggleMemberForm"
              >
                <Plus :size="13" />
                <span>{{ t(showAddMember ? (inviteLink ? "Done" : "Cancel") : "Invite member") }}</span>
              </button>
            </div>
          </div>

          <div v-if="canManage && showAddMember && inviteLink" class="admin-add-member-form">
            <p>Share privately with <strong>{{ newMemberEmail }}</strong> to join as {{ newMemberRole }}. This single-use link expires in 48 hours.</p>
            <button type="button" class="btn btn-primary btn-sm" @click="copyInvite">Copy invitation link</button>
          </div>
          <form
            v-else-if="canManage && showAddMember"
            class="admin-add-member-form admin-form-grid"
            data-testid="admin-add-member-form"
            @submit.prevent="onCreateMember"
          >
            <label class="field-row">
              <span class="field-label">Email *</span>
              <input
                v-model="newMemberEmail"
                class="input"
                type="email"
                required
                placeholder="lin@demo.lab"
                data-testid="admin-member-email-input"
              />
            </label>
            <div class="field-row">
              <span class="field-label">{{ t("Role") }}</span>
              <UiSelect
                v-model="newMemberRole"
                :options="roleOptions"
                aria-label="New member role"
                test-id="admin-member-role-select"
              />
            </div>
            <div class="admin-form-actions">
              <LoadingButton
                type="submit"
                variant="primary"
                size="sm"
                :loading="creatingMember"
                test-id="admin-member-submit-btn"
              >
                Create invitation link
              </LoadingButton>
            </div>
          </form>

          <div v-if="members.length === 0" class="muted">No members found.</div>
          <div v-else class="data-table-wrap">
            <table class="data-table" data-testid="admin-members-table">
              <thead>
                <tr>
                  <th>{{ t("Member") }}</th>
                  <th>{{ t("Role") }}</th>
                  <th>{{ t("Status") }}</th>
                  <th>{{ t("Joined") }}</th>
                  <th style="text-align: right">{{ t("Action") }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="m in members" :key="m.user_id">
                  <td>
                    <div class="member-name-cell">
                      <strong>{{ language.display("member", m.display_name) }}</strong>
                      <span
                        v-if="auth.user && auth.user.user_id === m.user_id"
                        class="badge badge-info"
                        style="font-size: 10.5px"
                      >
                        {{ t("You") }}
                      </span>
                    </div>
                    <div class="muted" style="font-size: 12px">
                      {{ m.email }}<template v-if="showTechDetails"> · {{ m.user_id }}</template>
                    </div>
                  </td>
                  <td style="width: 170px">
                    <UiSelect
                      v-if="canManage && (!auth.user || auth.user.user_id !== m.user_id)"
                      :model-value="m.role"
                      :options="roleOptions"
                      size="sm"
                      :disabled="updatingMemberId === m.user_id"
                      aria-label="Member role"
                      @update:model-value="(v) => onChangeMemberRole(m, String(v))"
                    />
                    <span v-else class="badge badge-neutral">{{ roleLabel(m.role) }}</span>
                  </td>
                  <td>
                    <span class="badge" :class="m.disabled_at ? 'badge-danger' : 'badge-success'">
                      {{ t(m.disabled_at ? "Disabled" : "Active") }}
                    </span>
                  </td>
                  <td class="muted tabular" style="white-space: nowrap">
                    {{ humanizeDateTime(m.created_at) }}
                  </td>
                  <td style="text-align: right">
                    <button
                      v-if="canManage && (!auth.user || auth.user.user_id !== m.user_id)"
                      type="button"
                      class="btn btn-secondary btn-sm"
                      :disabled="updatingMemberId === m.user_id"
                      @click="onToggleMemberDisabled(m)"
                    >
                      {{ t(m.disabled_at ? "Enable" : "Disable") }}
                    </button>
                    <span v-else class="muted">—</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- 3. Projects & Governance -->
    <div v-else-if="activeTab === 'projects'" class="admin-panel" data-testid="admin-panel-projects">
      <div class="card admin-sheet">
        <div class="admin-sheet-section">
          <div class="admin-section-head">
            <div>
              <h3>Project Risk &amp; Approval Policies</h3>
              <p class="muted">
                Configure which actions execute directly versus queue in the Approval Inbox for each project.
              </p>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" @click="emit('openApprovals')">
              Open Approval Inbox
            </button>
          </div>

          <div v-if="projects.length === 0" class="muted">
            No projects in this organization yet. Create one from Projects to configure policies.
          </div>
          <div v-else class="data-table-wrap">
            <table class="data-table" data-testid="admin-projects-table">
              <thead>
                <tr>
                  <th>Project</th>
                  <th style="text-align: right">Protocols</th>
                  <th style="text-align: right">Records</th>
                  <th>Approval Policy</th>
                  <th style="text-align: right">Workspace</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="p in projects" :key="p.project_id">
                  <td>
                    <strong>{{ p.name }}</strong>
                    <div class="muted" style="font-size: 12px">
                      {{ showTechDetails ? `${p.slug} · ${p.project_id}` : p.description || p.slug }}
                    </div>
                  </td>
                  <td class="tabular" style="text-align: right">{{ p.protocol_count ?? 0 }}</td>
                  <td class="tabular" style="text-align: right">{{ p.record_count ?? 0 }}</td>
                  <td style="width: 210px">
                    <UiSelect
                      v-if="canManage"
                      :model-value="p.direct_risk_ceiling"
                      :options="ceilingOptions"
                      size="sm"
                      :disabled="updatingProjectId === p.project_id"
                      aria-label="Direct risk ceiling"
                      @update:model-value="(v) => onChangeProjectCeiling(p, String(v))"
                    />
                    <span v-else class="badge badge-neutral">{{ humanizeRiskCeiling(p.direct_risk_ceiling) }}</span>
                  </td>
                  <td style="text-align: right">
                    <button
                      type="button"
                      class="btn btn-secondary btn-sm"
                      @click="emit('selectProject', p.project_id, 'project_overview')"
                    >
                      Open
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <!-- 4. Plugins -->
    <div v-else-if="activeTab === 'plugins'" class="admin-panel" data-testid="admin-panel-plugins">
      <PluginsView
        :plugins="plugins"
        :menus="allMenus"
        :registry="registry"
        :registry-revision="registryRevision"
        :type-fallbacks="typeFallbacks"
        :can-manage="canManage && canManagePlugins"
        :busy="busy"
        embedded
        @toggle="(id, en) => emit('togglePlugin', id, en)"
        @open-menu="(menuId) => emit('openMenu', menuId)"
      />
    </div>

    <!-- 5. Integrations (Infrastructure & Migration Plugin Control Planes) -->
    <div v-else-if="activeTab === 'integrations'" class="admin-panel" data-testid="admin-panel-integrations">
      <div v-if="integrationMenus.length === 0" class="card admin-sheet">
        <div class="admin-sheet-section">
          <div class="admin-section-head">
            <div>
              <h3>No Active Infrastructure Integrations</h3>
              <p class="muted">
                Enable AI Gateway, sidecar consoles, or migration plugins in the Plugins tab to manage them here.
              </p>
            </div>
            <button type="button" class="btn btn-primary btn-sm" @click="activeTab = 'plugins'">
              Manage Plugins
            </button>
          </div>
        </div>
      </div>
      <template v-else>
        <button
          v-if="singleProviderMenus && activeIntegrationId === singleProviderMenus.gateway.id"
          type="button"
          class="integration-link"
          :data-testid="`admin-integration-${singleProviderMenus.provider.id}`"
          @click="activeIntegrationId = singleProviderMenus.provider.id"
        >
          ← {{ singleProviderMenus.provider.label }} settings
        </button>
        <div v-if="!singleProviderMenus && integrationMenus.length > 1" class="integration-picker-bar" role="tablist" aria-label="Infrastructure integrations">
          <button
            v-for="item in integrationMenus"
            :key="item.id"
            type="button"
            role="tab"
            class="integration-pill"
            :class="{ active: activeIntegrationId === item.id }"
            :aria-selected="activeIntegrationId === item.id"
            :data-testid="`admin-integration-${item.id}`"
            @click="activeIntegrationId = item.id"
          >
            <img
              v-if="pluginAvatarById[item.plugin_id]"
              :src="pluginAvatarById[item.plugin_id]"
              alt=""
              class="nav-plugin-avatar"
            />
            <IconSvg v-else :name="menuIcon(item.icon, item.id)" :size="14" />
            <span>{{ item.label }}</span>
          </button>
        </div>

        <DomainPluginView
          v-if="activeIntegrationId"
          :key="`admin-int:${activeIntegrationId}:${selectedProjectId}:${auth.user?.user_id}`"
          lab-settings
          :menu-id="activeIntegrationId"
          :web-routes="webRoutes"
          :org-id="organization.id"
          :project-id="selectedProjectId"
          :protocols="protocols"
          :extensions="extensions"
          @changed="emit('changed')"
          @notify="(l, m) => emit('notify', l, m)"
        />
        <button
          v-if="singleProviderMenus && activeIntegrationId !== singleProviderMenus.gateway.id"
          type="button"
          class="integration-link"
          :data-testid="`admin-integration-${singleProviderMenus.gateway.id}`"
          @click="activeIntegrationId = singleProviderMenus.gateway.id"
        >
          AI Gateway · Routing and custom endpoints →
        </button>
      </template>
    </div>

    <!-- 6. Organization Access Keys -->
    <div v-else-if="activeTab === 'tokens'" class="admin-panel" data-testid="admin-panel-tokens">
      <TokensView
        :organization-id="organization.id"
        :domains="domains"
        :projects="projects"
        scope="all"
        :can-issue="canManage"
        embedded
        @notify="(l, m) => emit('notify', l, m)"
      />
    </div>

    <!-- 7. Audit Log -->
    <div v-else-if="activeTab === 'audit'" class="admin-panel" data-testid="admin-panel-audit">
      <div class="card admin-sheet">
        <div class="admin-sheet-section">
          <div class="admin-section-head">
            <div>
              <h3>Tamper-Evident Audit Log</h3>
              <p class="muted">
                Chronological ledger across protocols, records, approvals, plugins, and workspace governance.
              </p>
            </div>
            <LoadingButton variant="secondary" size="sm" :loading="loadingAudit" @click="loadAuditLog">
              <RefreshCw :size="13" />
              <span>{{ t("Refresh") }}</span>
            </LoadingButton>
          </div>

          <div class="audit-filter-bar">
            <div class="audit-search-wrap">
              <Search :size="14" class="muted" />
              <input
                v-model="auditSearch"
                type="text"
                class="audit-search-input"
                placeholder="Search event, actor, or payload…"
                aria-label="Filter audit events"
                data-testid="admin-audit-search"
              />
              <button
                v-if="auditSearch"
                type="button"
                class="audit-clear-btn"
                aria-label="Clear filter"
                @click="auditSearch = ''"
              >
                <X :size="12" />
              </button>
            </div>
            <div style="width: 190px">
              <UiSelect
                v-model="auditDomainFilter"
                :options="auditDomainOptions"
                size="sm"
                aria-label="Filter by domain"
              />
            </div>
            <span class="muted tabular" style="font-size: 12px; margin-left: auto">
              {{ filteredAuditItems.length }} event(s)
            </span>
          </div>

          <div v-if="filteredAuditItems.length === 0" class="muted" style="padding: 12px 0">
            No matching audit events.
          </div>
          <div v-else class="data-table-wrap">
            <table class="data-table" data-testid="admin-audit-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Event</th>
                  <th>Actor</th>
                  <th>Domain</th>
                  <th v-if="showTechDetails">Payload / ID</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="ev in filteredAuditItems" :key="ev.event_id">
                  <td class="muted tabular" style="white-space: nowrap">
                    {{ humanizeDateTime(ev.created_at) }}
                  </td>
                  <td>
                    <strong>{{ showTechDetails ? ev.event_type : humanizeEventType(ev.event_type) }}</strong>
                  </td>
                  <td :class="{ mono: showTechDetails }">
                    {{ humanizeActor(ev.actor_id) }}
                  </td>
                  <td>
                    <span class="badge badge-neutral">
                      {{ showTechDetails ? ev.resource_domain : humanizeDomain(ev.resource_domain, plugins) }}
                    </span>
                  </td>
                  <td v-if="showTechDetails" class="mono muted" style="font-size: 11.5px; max-width: 280px">
                    <div style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                      {{ ev.event_id }} · {{ JSON.stringify(ev.payload) }}
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.admin-workbench {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.admin-compact-header {
  align-items: center;
  margin-bottom: 0;
}
.admin-compact-header h1 {
  margin: 0;
}
.integration-link {
  align-self: flex-start;
  border: 0;
  background: transparent;
  padding: 4px 0;
  color: var(--text-secondary);
  font: 520 13px/1.4 var(--font-sans);
  cursor: pointer;
}
.integration-link:hover {
  color: var(--accent-teal);
}
@container page (max-width: 835px) {
  .admin-nav-strip .admin-nav-tab {
    padding-inline: 8px;
  }
  .admin-nav-count, .admin-nav-tab > svg {
    display: none;
  }
}
.admin-nav-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 4px;
  border-radius: 10px;
  background: var(--paper-anodized);
  border: 1px solid var(--border-subtle);
}
.admin-nav-tab {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 540;
  padding: 6px 11px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, box-shadow 140ms ease;
}
.admin-nav-tab:hover {
  color: var(--text-primary);
}
.admin-nav-tab.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}
.admin-nav-count {
  font-size: 11px;
  color: var(--text-muted);
}
.admin-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.admin-sheet {
  padding: 0;
  overflow: hidden;
}
.admin-sheet-section {
  padding: 18px 20px;
  border-bottom: 1px solid var(--border-subtle);
}
.admin-sheet-section:last-child {
  border-bottom: 0;
}
.admin-section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 14px;
}
.admin-section-head h3 {
  margin: 0 0 2px;
  font-size: 14.5px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.admin-section-head p {
  margin: 0;
  font-size: 13px;
}
.admin-inline-icon {
  color: var(--text-secondary);
  flex-shrink: 0;
}
.admin-inline-link {
  appearance: none;
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  color: var(--accent-teal);
  cursor: pointer;
}
.admin-inline-link:hover {
  text-decoration: underline;
}
.admin-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 12px 16px;
}
.admin-form-actions {
  grid-column: 1 / -1;
  display: flex;
  justify-content: flex-end;
  padding-top: 4px;
}
.admin-add-member-form {
  padding: 14px 0 16px;
  margin-bottom: 14px;
  border-top: 1px solid var(--border-subtle);
  border-bottom: 1px solid var(--border-subtle);
}
.member-name-cell {
  display: flex;
  align-items: center;
  gap: 6px;
}
.system-kv-list {
  display: flex;
  flex-direction: column;
}
.system-kv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 0;
  border-top: 1px solid var(--border-subtle);
  font-size: 13px;
}
.system-kv-key {
  color: var(--text-secondary);
  font-weight: 500;
}
.integration-picker-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.integration-pill {
  appearance: none;
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 13px;
  font-weight: 520;
  padding: 6px 12px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease;
}
.integration-pill:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}
.integration-pill.active {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}
.audit-filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 14px;
}
.audit-search-wrap {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: 1 1 240px;
  max-width: 360px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  background: var(--bg-surface);
}
.audit-search-input {
  border: 0;
  outline: none;
  background: transparent;
  font: inherit;
  font-size: 13px;
  color: var(--text-primary);
  flex: 1;
  min-width: 0;
}
.audit-clear-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 2px;
  display: grid;
  place-items: center;
}
</style>
