<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from "vue";
import { Bot, ChevronRight, Eye, History, Menu, PanelLeftClose, PanelLeftOpen, PanelRightOpen, PencilLine, Shield, X } from "@lucide/vue";
import { provideLanguage } from "./composables/useLanguage.js";
import type { LanguagePreferences } from "@airalogy/spec/language";
import { useFollowView } from "./composables/useFollowView.js";
import { clearPoint, editingOnPage, locateTarget, requestedRef } from "./utils/followTargets.js";
import { vSlideIndicator } from "./components/motion/slideIndicator.js";
import { AnimatePresence, M as Motion, MotionConfig, LazyMotion, domAnimation } from "motion-v";
import { createCoreWidgetRegistry, type FallbackSpec } from "@airalogy/plugin-sdk-web";
import { pluginWidgetLoaders, widgetInventory } from "virtual:airalogy-plugin-widgets";
import {
  humanizeExpiry,
  humanizeHandoffPreset,
  showTechDetails,
  toggleTechDetails,
} from "./utils/humanize.js";
import { syncBootstrapPluginUtilities, syncBootstrapPluginWidgets } from "./utils/pluginWidgetSync.js";
import { ACTIVE_EXTENSIONS_KEY } from "./composables/useArtifactManager.js";
import { BENCHTOP_UTILITIES_KEY, useBenchtopUtilities } from "./composables/useBenchtopUtilities.js";
import { useResizablePane } from "./composables/useResizablePane.js";
import {
  menuIcon,
  useShellNavigation,
  type LabDestination,
} from "./composables/useShellNavigation.js";
import {
  decideApproval,
  fetchApprovals,
  fetchAuditEvents,
  fetchBootstrap,
  fetchProjects,
  getActiveExternalPassId,
  inspectExternalPassApi,
  invokeCommand,
  logoutApi,
  refreshApprovalPreview,
  setActiveExternalPassId,
  setExpectedOrganization,
  togglePlugin,
  type ApprovalTicket,
  type AuditEventItem,
  type AuthState,
  type ExternalPassInfo,
  type ProjectStudyMetadata,
  type ProjectSummary,
  type ProtocolSummary,
  type UiBootstrapPayload,
} from "./api.js";
import OrganizationSwitcher from "./components/OrganizationSwitcher.vue";
import BenchtopUtilityPool from "./components/BenchtopUtilityPool.vue";
import IconSvg from "./components/IconSvg.vue";
import PaneResizer from "./components/PaneResizer.vue";
import SidebarAccountMenu from "./components/SidebarAccountMenu.vue";
import TopbarMoreMenu from "./components/TopbarMoreMenu.vue";
import UiSelect from "./components/UiSelect.vue";
import OriginModal from "./components/motion/OriginModal.vue";
import NewProjectModal from "./components/NewProjectModal.vue";
import RenameProjectModal from "./components/RenameProjectModal.vue";
import RollingNumber from "./components/motion/RollingNumber.vue";
import {
  EASE_OUT_EXPO,
  captureClickOrigin,
  type PointOrigin,
} from "./components/motion/motionPresets.js";
const OverviewView = defineAsyncComponent(() => import("./views/OverviewView.vue"));
import type { CopilotStageTarget } from "./components/AgentCopilotStage.vue";
import type { OrgAdminTab } from "./views/OrgAdminView.vue";

const LabDirectoryView = defineAsyncComponent(() => import("./views/LabDirectoryView.vue"));
const ProjectsView = defineAsyncComponent(() => import("./views/ProjectsView.vue"));
const ProtocolsView = defineAsyncComponent(() => import("./views/ProtocolsView.vue"));
import { worldTime, worldWindow, travel, type WorldPage } from "./world.js";
import "./styles/timeMachine.css";
const WorldBar = defineAsyncComponent(() => import("./components/WorldBar.vue"));
const choosingTime = ref(false);
let timeTrigger: HTMLElement | null = null;
const workspace = ref<HTMLElement>();
let liveScroll = 0;

function showTimeMachine(event: MouseEvent) {
  timeTrigger = event.currentTarget as HTMLElement;
  mobileDrawerOpen.value = false;
  liveScroll = window.scrollY;
  choosingTime.value = true;
  nextTick(() => { if (workspace.value) workspace.value.scrollTop = liveScroll; });
}
function closeTimeMachine() {
  choosingTime.value = false;
  nextTick(() => {
    window.scrollTo(0, liveScroll);
    timeTrigger?.focus({ preventScroll: true });
    timeTrigger = null;
  });
}
function openProjectHistory() {
  choosingTime.value = false;
  timeTrigger = null;
  navigateWithParams("project_history", { project: selectedProjectId.value });
}

const WorldDirectory = defineAsyncComponent(()=>import("./views/WorldDirectory.vue"));
const TimeMachineView = defineAsyncComponent(() => import("./views/TimeMachineView.vue"));
const RecordsView = defineAsyncComponent(() => import("./views/RecordsView.vue"));
const ToolsView = defineAsyncComponent(() => import("./views/ToolsView.vue"));
const ApprovalInbox = defineAsyncComponent(() => import("./components/ApprovalInbox.vue"));
const OrgAdminView = defineAsyncComponent(() => import("./views/OrgAdminView.vue"));
const PersonalSettingsView = defineAsyncComponent(() => import("./views/PersonalSettingsView.vue"));
const DomainPluginView = defineAsyncComponent(() => import("./views/DomainPluginView.vue"));
const AgentLensPopover = defineAsyncComponent(() => import("./components/AgentLensPopover.vue"));
const AgentCopilotStage = defineAsyncComponent(() => import("./components/AgentCopilotStage.vue"));
const ProjectGovernanceModal = defineAsyncComponent(() => import("./components/ProjectGovernanceModal.vue"));
const EvidenceDrawer = defineAsyncComponent(() => import("./components/EvidenceDrawer.vue"));

const emit = defineEmits<{ (e: "workspaceChanged", id: string, keepRoute?: boolean): void; (e: "switchAccount"): void }>();
const labSwitcher = ref<InstanceType<typeof OrganizationSwitcher> | null>(null);
const bootstrap = ref<UiBootstrapPayload | null>(null);
const activeExtensions = computed(() => bootstrap.value?.extensions ?? {});
provide(ACTIVE_EXTENSIONS_KEY, activeExtensions);

const sidebarPane = useResizablePane({
  storageKey: worldTime ? "history-sidebar" : "sidebar",
  defaultWidth: 232,
  minWidth: 184,
  maxWidth: () => {
    if (typeof window === "undefined") return 360;
    return worldTime ? Math.min(280, window.innerWidth * 0.2) : Math.min(360, window.innerWidth * 0.34);
  },
  direction: "right",
});

const copilotDockPane = useResizablePane({
  storageKey: "copilot-dock",
  defaultWidth: 416,
  minWidth: 320,
  maxWidth: () => (typeof window !== "undefined" ? Math.min(720, Math.round(window.innerWidth * 0.56)) : 640),
  direction: "left",
});
const projects = ref<ProjectSummary[]>([]);
const selectedProjectId = ref<string>("");
const selectedProject = computed<ProjectSummary | null>(
  () => projects.value.find((p) => p.project_id === selectedProjectId.value) ?? null,
);
const language = provideLanguage(bootstrap, selectedProject);
const t = (label: string) => language.value.t(label);
const labName = computed(() => language.value.display("lab", bootstrap.value?.organization.name ?? ""));
function onLanguageSaved(preferences: LanguagePreferences) {
  if (!bootstrap.value?.auth?.user) return;
  bootstrap.value.language = preferences;
  notify("success", t("Language preferences saved."));
}
const activePulseMenuIds = ref<ReadonlySet<string>>(new Set());
const activeEvidenceRef = ref<string | null>(null);
const queuedCopilotPrompt = ref<{
  id: number;
  text: string;
  autoSend?: boolean;
  artifactIds?: string[];
  refs?: string[];
} | null>(null);
let queuedPromptSeq = 0;
const protocols = ref<ProtocolSummary[]>([]);
const activeGuides = computed(() => protocols.value.filter((p) => !p.reference_only));
const uniqueProtocolCount = computed<number>(() => new Set(activeGuides.value.map((p) => p.protocol_id)).size);
const protocolRecordCounts = ref<Record<string, number>>({});
const recordCount = ref(0);
const targetProtocolId = ref<string | undefined>(undefined);
const targetProtocolTab = ref<"notebook" | "run" | "results" | "architecture" | undefined>(undefined);
const targetProtocolDraftId = ref<string | undefined>(undefined);
const approvals = ref<ApprovalTicket[]>([]);
const approvalsLoading = ref<boolean>(false);
let approvalsSeq = 0;
const approvalsSyncVersion = ref<number>(0);
const gatewaySyncVersion = ref<number>(0);
const approvalFilter = ref<string>("pending_approval");
const pendingApprovalCount = ref(0);
const projectPendingApprovalCount = ref(0);
const auditEvents = ref<AuditEventItem[]>([]);
const busy = ref(false);
const refreshing = ref(false);
const isPageScrolled = ref(false);
const toast = ref<{ id: number; level: "info" | "success" | "error"; message: string } | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | null = null;

const {
  activeView,
  adminIntegrationItems,
  buildHashWithParams,
  aiSettingsMenu,
  coreProjectItems,
  deepLinkParams,
  extensionSidebarSections,
  isMobileViewport,
  isSidebarGroupExpanded,
  mobileDrawerOpen,
  navResetSeq,
  navigateTo,
  navigateWithParams,
  projectSelectOptions,
  sidebarCollapsed,
  syncActiveViewWithBootstrap,
  toggleSidebarGroup,
  viewTransitionName,
} = useShellNavigation(bootstrap, projects, selectedProject, activePulseMenuIds, language);

const adminTab = ref<OrgAdminTab>("overview");
const adminIntegrationId = ref<string>("");
const personalTab = ref<string>("profile");

function goToView(target: string) {
  if (target === "plugins") {
    adminTab.value = "plugins";
    navigateTo("admin");
    return;
  }
  if (target === "tokens") {
    adminTab.value = "tokens";
    navigateTo("admin");
    return;
  }
  if (adminIntegrationItems.value.some((m) => m.id === target)) {
    adminTab.value = "integrations";
    adminIntegrationId.value = target;
    navigateWithParams("admin", { tab: "integrations", integration: target });
    return;
  }
  navigateTo(target);
}

function openPersonalSettings(tab = "profile") {
  personalTab.value = tab;
  navigateTo("account");
}

function onLabChanged(id: string, targetHash?: string) {
  // The account gate remounts the workspace. Only carry a directory destination
  // across that boundary once the server has accepted the lab switch.
  if (targetHash) {
    window.history.pushState(null, "", targetHash);
    emit("workspaceChanged", id, true);
  } else emit("workspaceChanged", id);
}

function openFromLabDirectory(id: string, destination: LabDestination) {
  if (!labSwitcher.value || labSwitcher.value.pending || activeExternalPass.value || busy.value) return;
  const { view, ...params } = destination;
  if (id !== bootstrap.value?.organization.id) {
    void labSwitcher.value.enterLab(id, buildHashWithParams(view, params));
    return;
  }
  if (destination.view === "project_overview") selectedProjectId.value = destination.project;
  navigateWithParams(view, params);
}

function openAdminPanel(tab?: OrgAdminTab) {
  if (tab) adminTab.value = tab;
  navigateTo("admin");
}

const showAgentLens = ref(false);
const agentSyncActive = ref(false);
const agentPanelDocked = ref(false);
const followAgentStage = ref(true);
const autoNavReturn = ref<{
  prevView: string;
  prevProjectId: string;
  prevLabel: string;
  prevParams: typeof deepLinkParams.value;
  external: boolean;
  destLabel: string;
} | null>(null);
const agentTaskRunning = ref(false);
const copilotAuthoringActive = ref(false);
const targetProtocolMode = ref<string | undefined>(undefined);
const lastNonChatView = ref<string>("project_overview");

function clearToastTimer() {
  if (toastTimer !== null) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
}

function scheduleToastDismiss(level: "info" | "success" | "error") {
  clearToastTimer();
  toastTimer = setTimeout(() => {
    toast.value = null;
    toastTimer = null;
  }, level === "error" ? 8000 : 4200);
}

function dismissToast() {
  clearToastTimer();
  toast.value = null;
}

function syncPageScroll() {
  if (typeof window !== "undefined") {
    isPageScrolled.value = ((worldTime || choosingTime.value) ? workspace.value?.scrollTop ?? 0 : window.scrollY) > 4;
  }
}
watch([activeView, selectedProjectId], () => {
  if (worldTime && workspace.value) workspace.value.scrollTop = 0;
});

onBeforeUnmount(() => {
  clearToastTimer();
  if (workspaceEventSource) {
    workspaceEventSource.close();
    workspaceEventSource = null;
  }
  if (typeof window !== "undefined") {
    window.removeEventListener("scroll", syncPageScroll);
  }
});

async function openWorkspace() {
  if (!worldTime && getActiveExternalPassId()) {
    try {
      activeExternalPass.value = await inspectExternalPassApi();
    } catch {
      window.dispatchEvent(new Event("airalogy:pass-ended"));
      return;
    }
  }
  await refresh();
}

async function exitExternalPass() {
  setActiveExternalPassId(null);
  activeExternalPass.value = null;
  notify("info", "Exited external pass session.");
  await refresh();
}

const authState = ref<AuthState>({ authenticated: false, auth_required: true, user: null });
const activeExternalPass = ref<ExternalPassInfo | null>(null);
const showNewProjectModal = ref(false);
const newProjectOrigin = ref<PointOrigin | null>(null);
const newProjectModalRef = ref<InstanceType<typeof NewProjectModal> | null>(null);

const widgetRegistry = createCoreWidgetRegistry();
const widgetRegistryRevision = ref(0);
const dynamicPluginTypeUris = new Set<string>();
const dynamicPluginUtilityUris = new Set<string>();
const cachedTypeFallbacks = ref<Record<string, FallbackSpec>>({});
const typeFallbacks = computed<Record<string, FallbackSpec>>(() => ({ ...cachedTypeFallbacks.value }));

const sidebarTools = ref<HTMLElement | null>(null);
const benchUtilities = useBenchtopUtilities(
  selectedProjectId,
  computed(() => authState.value.user?.user_id ?? "guest"),
);
provide(BENCHTOP_UTILITIES_KEY, benchUtilities);

function openToolsPage(tab: "bench" | "history" = "bench") {
  navigateWithParams("project_tools", { project: selectedProjectId.value || undefined, tab });
}

function syncPluginWidgets(boot: UiBootstrapPayload) {
  const enabled = new Map(boot.plugins.filter(p => p.enabled).map(p => [p.id, p.version]));
  const compatible = Object.fromEntries(Object.entries(pluginWidgetLoaders).filter(([entry]) => {
    const owner = widgetInventory[entry];
    return owner && enabled.get(owner.id) === owner.version;
  }));
  cachedTypeFallbacks.value = syncBootstrapPluginWidgets(
    boot,
    widgetRegistry,
    compatible,
    dynamicPluginTypeUris,
    cachedTypeFallbacks.value,
  );
  syncBootstrapPluginUtilities(
    boot,
    benchUtilities.registry,
    compatible,
    dynamicPluginUtilityUris,
  );
  benchUtilities.syncFromBootstrap(boot);
  widgetRegistryRevision.value += 1;
}

const pluginAvatarById = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const p of bootstrap.value?.plugins ?? []) {
    if (p.icon) map[p.id] = p.icon;
  }
  return map;
});

const isAgentRuntimeEnabled = computed<boolean>(() =>
  !worldTime && Boolean(bootstrap.value?.plugins.some((p) => p.id === "airalogy.agents" && p.enabled)),
);

const canManageOrg = computed<boolean>(() => {
  if (bootstrap.value?.capabilities) return bootstrap.value.capabilities.can_manage_org;
  if (authState.value.user) return authState.value.user.role === "admin";
  return !authState.value.auth_required;
});

const projectsReadOnly = computed(() =>
  !!worldTime || Boolean(activeExternalPass.value) || bootstrap.value?.capabilities?.role === "viewer",
);

const renameTarget = ref<{ project: ProjectSummary; origin: PointOrigin | null } | null>(null);

function canRenameProject(project: ProjectSummary) {
  const user = authState.value.user;
  if (!user || user.org_id !== project.org_id || projectsReadOnly.value) return false;
  return user.role === "admin" || (user.role === "researcher" && project.my_stewardship === "steward");
}

function openRenameProject(project: ProjectSummary, event: MouseEvent) {
  if (!canRenameProject(project)) return;
  renameTarget.value = { project, origin: captureClickOrigin(event) };
}

function onProjectRenamed(projectId: string, name: string) {
  const project = projects.value.find((p) => p.project_id === projectId);
  if (project) project.name = name;
  renameTarget.value = null;
  notify("success", "Project renamed.");
}

const canDelegateHandoff = computed<boolean>(() => {
  if (!selectedProject.value || activeExternalPass.value) return false;
  const role = bootstrap.value?.capabilities?.role ?? authState.value.user?.role;
  if (role === "viewer" || role === "guest" || role === "anonymous") return false;
  return Boolean(bootstrap.value?.capabilities?.can_manage_project || role === "admin" || role === "researcher");
});

const toastRightOffset = computed<string>(() =>
  isAgentRuntimeEnabled.value && agentPanelDocked.value && activeView.value !== "agent_chat"
    ? `${copilotDockPane.width.value + 20}px`
    : "20px",
);

const defaultAgentAvatar = computed<string | null>(() => {
  const dsh = bootstrap.value?.plugins.find(
    (p) => p.id === "airalogy.agent.deepseek-harness" && p.enabled,
  );
  if (dsh?.icon) return dsh.icon;
  return bootstrap.value?.plugins.find((p) => p.id === "airalogy.agents")?.icon ?? null;
});

/** Three-tier centered optical chassis width matched between topbar and page container (see design.md §4). */
const pageChassisTier = computed<"reading" | "workbench" | "matrix">(() => {
  const v = activeView.value;
  if (v === "approvals" || v.includes("meetings")) return "reading";
  if (
    v === "project_records" ||
    (v === "admin" && adminTab.value === "integrations") ||
    v.includes("magpie") ||
    v.includes("new_api") ||
    v.includes("new-api") ||
    v.includes("timeline") ||
    v.includes("spatial") ||
    v.includes("pedigree") ||
    v.includes("inventory") ||
    v.includes("analysis") ||
    v.includes("files") ||
    v.includes("correspondence")
  ) {
    return "matrix";
  }
  return "workbench";
});

async function onSignOut() {
  try {
    await logoutApi();
  } catch (err) {
    notify("error", err instanceof Error ? err.message : String(err));
  }
}

function openAuthModal() {
  mobileDrawerOpen.value = false;
  emit("switchAccount");
}

function openNewProjectModal(origin: PointOrigin | null) {
  newProjectOrigin.value = origin;
  showNewProjectModal.value = true;
}

function notify(level: "info" | "success" | "error", message: string) {
  toast.value = { id: Date.now(), level, message };
  scheduleToastDismiss(level);
}

async function refreshProjectData() {
  if (!selectedProjectId.value) {
    protocols.value = [];
    protocolRecordCounts.value = {};
    recordCount.value = 0;
    auditEvents.value = [];
    projectPendingApprovalCount.value = 0;
    return;
  }
  const pid = selectedProjectId.value;
  if(worldTime) {
    const project=selectedProject.value;
    protocols.value=[];
    protocolRecordCounts.value=project?.protocol_counts??{};
    recordCount.value=project?.record_count??0;
    if(bootstrap.value?.capabilities?.domain_grants.protocols==="none")return;
    const response=await invokeCommand<{items:ProtocolSummary[]}>("protocols.list",{project_id:pid});
    if(selectedProjectId.value===pid)protocols.value=response.result?.items??[];
    return;
  }
  const [protoRes, projEvents, scopedBoot] = await Promise.all([
    invokeCommand<{ items: ProtocolSummary[] }>("protocols.list", { project_id: pid }),
    activeExternalPass.value
      ? Promise.resolve([] as AuditEventItem[])
      : fetchAuditEvents(20, pid).catch(() => [] as AuditEventItem[]),
    fetchBootstrap(pid).catch(() => null),
  ]);
  if (selectedProjectId.value !== pid) return;
  if (scopedBoot?.organization && scopedBoot.organization.id !== bootstrap.value?.organization.id) return;
  if (
    scopedBoot &&
    scopedBoot.organization &&
    scopedBoot.menus &&
    Array.isArray(scopedBoot.plugins)
  ) {
    bootstrap.value = scopedBoot;
    if (scopedBoot.auth) authState.value = scopedBoot.auth;
    pendingApprovalCount.value = scopedBoot.pending_approvals_count;
    projectPendingApprovalCount.value = scopedBoot.project_pending_approvals_count ?? 0;
  }
  auditEvents.value = projEvents;
  protocols.value = protoRes.result?.items ?? [];
  let totalRecs = 0;
  const counts: Record<string, number> = {};
  const seenProtoIds = new Set<string>();
  for (const pr of protocols.value) {
    if (seenProtoIds.has(pr.protocol_id)) continue;
    seenProtoIds.add(pr.protocol_id);
    const recRes = await invokeCommand<{ items: Array<Record<string, unknown>> }>("records.list", {
      project_id: pid,
      protocol_id: pr.protocol_id,
    });
    const len = (recRes.result?.items ?? []).length;
    counts[pr.protocol_id] = len;
    totalRecs += len;
  }
  protocolRecordCounts.value = counts;
  recordCount.value = totalRecs;
  if (activeExternalPass.value) {
    void inspectExternalPassApi()
      .then((info) => {
        activeExternalPass.value = info;
      })
      .catch(() => {});
  }
}

async function refreshApprovals() {
  if(worldTime)return;
  const seq = ++approvalsSeq;
  const requestedStatus = approvalFilter.value;
  approvalsLoading.value = true;
  try {
    const items = await fetchApprovals(requestedStatus);
    if (seq !== approvalsSeq) return;
    approvals.value =
      requestedStatus === "all" ? items : items.filter((t) => t.status === requestedStatus);
    if (requestedStatus === "pending_approval") {
      pendingApprovalCount.value = approvals.value.length;
      projectPendingApprovalCount.value = selectedProjectId.value
        ? approvals.value.filter((t) => t.project_id === selectedProjectId.value).length
        : 0;
    } else {
      const pending = await fetchApprovals("pending_approval");
      if (seq !== approvalsSeq) return;
      pendingApprovalCount.value = pending.length;
      projectPendingApprovalCount.value = selectedProjectId.value
        ? pending.filter((t) => t.project_id === selectedProjectId.value).length
        : 0;
    }
  } finally {
    if (seq === approvalsSeq) approvalsLoading.value = false;
  }
}

async function refresh() {
  refreshing.value = true;
  const firstLoad = !bootstrap.value;
  const prevUserId = authState.value.user?.user_id ?? null;
  try {
    bootstrap.value = await fetchBootstrap(selectedProjectId.value || undefined);
    if(worldTime&&!bootstrap.value.world){
      bootstrap.value=null;
      throw Error("Historical workspace unavailable.");
    }
    if (bootstrap.value.auth) {
      authState.value = bootstrap.value.auth;
    }
    setExpectedOrganization(authState.value.user?.org_id);
    const nextUserId = authState.value.user?.user_id ?? null;
    const accountSwitched = nextUserId !== prevUserId;
    syncPluginWidgets(bootstrap.value);
    pendingApprovalCount.value = bootstrap.value.pending_approvals_count;
    projectPendingApprovalCount.value = bootstrap.value.project_pending_approvals_count ?? 0;
    if (authState.value.auth_required && !authState.value.authenticated && !activeExternalPass.value) {
      window.dispatchEvent(new Event("airalogy:signed-out"));
      projects.value = [];
      approvals.value = [];
      auditEvents.value = [];
      return;
    }
    const [projList] = await Promise.all([
      bootstrap.value.world?.projects ?? fetchProjects(bootstrap.value.organization.id),
      activeExternalPass.value
        ? Promise.resolve()
        : refreshApprovals().catch(() => {}),
    ]);
    projects.value = projList;
    if (!projList.length) selectedProjectId.value = "";
    syncActiveViewWithBootstrap();
    const preferredOwnProject = projects.value.find(
      (p) => p.my_stewardship === "steward" || p.my_stewardship === "participant",
    );
    // Restoring a session on reload should retain the guide or records view from the URL.
    if (!firstLoad && accountSwitched && preferredOwnProject) {
      const currentStillOwned = projects.value.some(
        (p) =>
          p.project_id === selectedProjectId.value &&
          (p.my_stewardship === "steward" || p.my_stewardship === "participant"),
      );
      if (!currentStillOwned) {
        selectedProjectId.value = preferredOwnProject.project_id;
        if (activeView.value === "project_protocols" || activeView.value === "project_records") {
          activeView.value = "project_overview";
        }
      }
    }
    // A restored sign-in can resolve after navigation. Honor the requested project on first load.
    if ((firstLoad || !accountSwitched) && deepLinkParams.value.project) {
      const matchedProj = projects.value.find(
        (p) => p.project_id === deepLinkParams.value.project || p.slug === deepLinkParams.value.project,
      );
      if (matchedProj) selectedProjectId.value = matchedProj.project_id;
      else if (worldWindow) selectedProjectId.value = "";
    }
    if (
      (!selectedProjectId.value || !projects.value.some((p) => p.project_id === selectedProjectId.value)) &&
      projects.value.length > 0 && !(worldWindow && deepLinkParams.value.project)
    ) {
      selectedProjectId.value = (preferredOwnProject ?? projects.value[0]!).project_id;
    }
    if (!worldTime && activeView.value === "admin" && !canManageOrg.value) {
      navigateTo("project_overview");
    }
    await refreshProjectData();
  } finally {
    refreshing.value = false;
  }
}

const showGovernanceModal = ref(false);
const governanceModalOrigin = ref<PointOrigin | null>(null);
const governanceInitialTab = ref<"boundary" | "principals" | "handoff" | null>(null);
const governanceInitialProtocolId = ref<string | null>(null);

function openGovernanceModal(
  origin: PointOrigin | null,
  opts?: { tab?: "boundary" | "principals" | "handoff"; protocolId?: string | null },
) {
  governanceModalOrigin.value = origin;
  governanceInitialTab.value = opts?.tab ?? "boundary";
  governanceInitialProtocolId.value = opts?.protocolId !== undefined ? opts.protocolId : null;
  showGovernanceModal.value = true;
}

function openDelegateModal(protocolId: string | null, event: MouseEvent | null) {
  openGovernanceModal(event ? captureClickOrigin(event) : null, {
    tab: "handoff",
    protocolId,
  });
}

function onPulseActive(menuIds: string[]) {
  activePulseMenuIds.value = new Set(menuIds);
}

watch(selectedProjectId, () => {
  activePulseMenuIds.value = new Set();
});

let sidebarPulseSeq = 0;
async function refreshSidebarPulseMenus() {
  if(worldTime)return;
  const pid = selectedProjectId.value;
  const entries = (bootstrap.value?.extensions?.["airalogy.core/project-pulse"] ??
    []) as unknown as Array<{
    data?: { list_operation?: string; items_path?: string; menu_id?: string; org_scoped?: boolean };
  }>;
  if (!pid || entries.length === 0 || activeView.value === "project_overview") return;
  const seq = ++sidebarPulseSeq;
  const active = new Set<string>();
  await Promise.all(
    entries.map(async (entry) => {
      const spec = entry.data;
      if (!spec?.list_operation || !spec?.menu_id) return;
      try {
        const res = await invokeCommand<Record<string, unknown>>(
          spec.list_operation,
          spec.org_scoped ? {} : { project_id: pid },
        );
        const raw = (res.result?.[spec.items_path ?? "items"] as Array<Record<string, unknown>> | undefined) ?? [];
        const matched = spec.org_scoped
          ? raw.some((item) => {
              if (item.project_id === pid) return true;
              const lines = Array.isArray(item.lines) ? (item.lines as Array<Record<string, unknown>>) : [];
              return lines.some((l) => l.project === pid);
            })
          : raw.length > 0;
        if (matched) active.add(spec.menu_id);
      } catch {
        // ignore optional pulse errors
      }
    }),
  );
  if (seq === sidebarPulseSeq) activePulseMenuIds.value = active;
}

watch(
  () => [selectedProjectId.value, bootstrap.value?.extensions?.["airalogy.core/project-pulse"]?.length ?? 0] as const,
  () => {
    void refreshSidebarPulseMenus();
  },
);

async function createProject(payload: {
  name: string;
  slug: string;
  description: string;
  directRiskCeiling: "none" | "low" | "medium" | "high";
  visibility?: "open" | "restricted";
  metadata?: ProjectStudyMetadata;
}) {
  if (!payload.name || !payload.slug) {
    notify("error", "Project name is required.");
    return;
  }
  busy.value = true;
  try {
    const res = await invokeCommand<{ project_id: string }>("org.create_project", {
      request_key: `web_proj_${Date.now()}`,
      slug: payload.slug,
      name: payload.name,
      description: payload.description,
      direct_risk_ceiling: payload.directRiskCeiling,
      ...(payload.visibility ? { visibility: payload.visibility } : {}),
      ...(payload.metadata && Object.keys(payload.metadata).length > 0
        ? { metadata: payload.metadata }
        : {}),
    });
    showNewProjectModal.value = false;
    newProjectModalRef.value?.resetFields();
    if (res.status === "pending_approval") {
      notify("info", `Project creation "${payload.name}" queued in Approval Inbox.`);
    } else {
      selectedProjectId.value = res.result!.project_id;
      notify("success", `Created project "${payload.name}".`);
    }
    await refresh();
  } catch (err) {
    notify("error", err instanceof Error ? err.message : String(err));
  } finally {
    busy.value = false;
  }
}

async function onSeedDemoWorkspace() {
  busy.value = true;
  notify("info", "Seeding live demo workspace, protocols, records, snapshot, and pending approval...");
  try {
    const { seedLiveDemoWorkspace } = await import("./utils/demoWorkspaceSeeder.js");
    const seeded = await seedLiveDemoWorkspace();
    selectedProjectId.value = seeded.projectId;
    await refresh();
    notify("success", seeded.summaryMessage);
  } catch (err) {
    notify("error", err instanceof Error ? err.message : String(err));
  } finally {
    busy.value = false;
  }
}

async function onDecide(
  operationId: string,
  action: "approve" | "reject" | "approve-and-execute",
  note?: string,
) {
  busy.value = true;
  try {
    const cleanNote = note?.trim() || undefined;
    await decideApproval(
      operationId,
      action,
      cleanNote,
      cleanNote && action !== "reject" ? { verdict: "verified", summary: cleanNote } : undefined,
    );
    notify(
      "success",
      action === "approve-and-execute"
        ? showTechDetails.value
          ? `Approved and executed ${operationId}.`
          : "Request approved and applied."
        : action === "reject"
          ? showTechDetails.value
            ? `Operation ${operationId} rejected.`
            : "Request rejected."
          : showTechDetails.value
            ? `Operation ${operationId} approved.`
            : "Request approved.",
    );
    approvalsSyncVersion.value += 1;
    await refresh();
  } catch (err) {
    notify("error", err instanceof Error ? err.message : String(err));
  } finally {
    busy.value = false;
  }
}

async function onApprovalFilterChange(status: string) {
  if (approvalFilter.value === status && !approvalsLoading.value) return;
  approvalFilter.value = status;
  approvals.value = [];
  await refreshApprovals();
}

function openApprovalsWithFilter(status?: string) {
  if (status && approvalFilter.value !== status) {
    approvalFilter.value = status;
    approvals.value = [];
    void refreshApprovals().catch(() => {});
  }
  navigateTo("approvals");
}

async function onRefreshApproval(operationId: string) {
  busy.value = true;
  try {
    const res = await refreshApprovalPreview(operationId);
    if (res.unchanged) {
      notify(
        "success",
        showTechDetails.value
          ? `Preview ${operationId} refreshed; bound digest unchanged and expiry extended.`
          : "Preview refreshed; digest unchanged and validity extended.",
      );
    } else {
      notify(
        "info",
        showTechDetails.value
          ? `Preview ${operationId} digest changed; reset to pending_approval for re-review.`
          : "Underlying preview changed; reset to pending approval for re-review.",
      );
    }
    approvalsSyncVersion.value += 1;
    await refresh();
  } catch (err) {
    notify("error", err instanceof Error ? err.message : String(err));
  } finally {
    busy.value = false;
  }
}

async function onTogglePlugin(pluginId: string, enabled: boolean) {
  busy.value = true;
  try {
    await togglePlugin(pluginId, enabled);
    const name = bootstrap.value?.plugins.find((p) => p.id === pluginId)?.name ?? pluginId;
    notify("success", `${name} ${enabled ? "enabled" : "disabled"} in ${bootstrap.value?.organization.name ?? "this lab"}.`);
    gatewaySyncVersion.value += 1;
    await refresh();
  } catch (err) {
    notify("error", err instanceof Error ? err.message : String(err));
  } finally {
    busy.value = false;
  }
}

function onOpenRecordsForProtocol(protocolId: string) {
  targetProtocolId.value = protocolId;
  targetProtocolTab.value = undefined;
  navigateTo("project_records");
}

function onOpenProtocolFromOverview(protocolId: string, tab: "notebook" | "run" = "notebook") {
  targetProtocolId.value = protocolId;
  targetProtocolTab.value = tab;
  navigateTo("project_protocols");
}

const WORKSPACE_VIEW_IDS = new Set(["labs", "projects", "agent_chat", "approvals", "admin", "account"]);

const isProjectScopedView = computed<boolean>(() => !WORKSPACE_VIEW_IDS.has(activeView.value));

const activeProjectViewLabel = computed<string>(() => {
  const matched = bootstrap.value?.menus.project_sidebar.find((m) => m.id === activeView.value);
  if (matched?.label_zh && language.value.preferences.ui === "zh-CN") return matched.label_zh;
  if (matched?.label) return matched.label;
  if (activeView.value === "project_overview") return "Overview";
  if (activeView.value === "project_protocols") return "Protocols";
  if (activeView.value === "project_records") return "Records";
  if (activeView.value === "project_tools") return "Tools";
  return activeView.value.replace(/^project_/, "").replace(/[_-]+/g, " ");
});

const useWorldDirectory = computed(() => !!worldTime && (
  !projects.value.length || (isProjectScopedView.value && !selectedProject.value) ||
  !["projects", "project_overview", "project_records", "project_protocols", ...(bootstrap.value?.world?.pages ?? [])].includes(activeView.value)
));

function onSelectProjectFromDirectory(projectId: string, targetView = "project_overview") {
  selectedProjectId.value = projectId;
  if(worldTime) navigateWithParams(targetView,{project:projectId});
  else navigateTo(targetView);
}

function onSwitchProject(value: string | number) {
  const projectId = String(value);
  if (!projectId) return;
  selectedProjectId.value = projectId;
  if(worldTime) {
    navigateWithParams(isProjectScopedView.value?activeView.value:"project_overview",{project:projectId});
    return;
  }
  if (activeView.value === "project_tools") {
    openToolsPage(deepLinkParams.value.tab === "history" ? "history" : "bench");
  } else if (!isProjectScopedView.value && activeView.value !== "agent_chat") {
    navigateTo("project_overview");
  }
}

// Hash links can change tabs while the settings view stays mounted.
watch([activeView, () => deepLinkParams.value.tab, () => deepLinkParams.value.integration], ([view, tab, integration]) => {
  if (view === "account" && tab) personalTab.value = tab;
  if (view !== "admin") return;
  if (tab) adminTab.value = tab as OrgAdminTab;
  if (integration) adminIntegrationId.value = integration;
});

watch(activeView, (nextView) => {
  if (nextView === "labs" && (!authState.value.user || activeExternalPass.value)) {
    navigateTo("projects", false);
    return;
  }
  if (nextView === "plugins") {
    adminTab.value = "plugins";
    navigateTo("admin", false);
    return;
  }
  if (nextView === "tokens") {
    adminTab.value = "tokens";
    navigateTo("admin", false);
    return;
  }
  if (adminIntegrationItems.value.some((m) => m.id === nextView)) {
    adminTab.value = "integrations";
    adminIntegrationId.value = nextView;
    navigateTo("admin", false);
    return;
  }
  if (nextView !== "agent_chat") {
    lastNonChatView.value = nextView;
  } else {
    agentPanelDocked.value = false;
  }
});

function onDockAgentSide() {
  agentPanelDocked.value = true;
  navigateTo(lastNonChatView.value || "project_overview");
}

function onExpandAgentCenter() {
  agentPanelDocked.value = false;
  navigateTo("agent_chat");
}

function onAskCopilot(opts: {
  prompt?: string;
  artifactIds?: string[];
  refs?: string[];
  autoSend?: boolean;
}) {
  if (!isAgentRuntimeEnabled.value) {
    notify("info", "AI Co-Pilot plugin is not enabled in this workspace.");
    return;
  }
  queuedCopilotPrompt.value = {
    id: ++queuedPromptSeq,
    text: opts.prompt ?? "",
    autoSend: opts.autoSend ?? false,
    ...(opts.artifactIds ? { artifactIds: opts.artifactIds } : {}),
    ...(opts.refs ? { refs: opts.refs } : {}),
  };
  if (activeView.value !== "agent_chat") {
    agentPanelDocked.value = true;
  }
}

function viewDisplayLabel(viewId: string): string {
  if (viewId === "labs") return t("All labs");
  if (viewId === "projects") return "Projects";
  if (viewId === "agent_chat") return "Co-Pilot";
  if (viewId === "approvals") return "Approval Inbox";
  if (viewId === "admin") return "Organization Admin";
  if (viewId === "account") return "Personal Settings";
  const matched = bootstrap.value?.menus.project_sidebar.find((m) => m.id === viewId);
  if (matched?.label_zh && language.value.preferences.ui === "zh-CN") return matched.label_zh;
  if (matched?.label) return matched.label;
  if (viewId === "project_overview") return "Overview";
  if (viewId === "project_protocols") return "Protocols";
  if (viewId === "project_records") return "Records";
  if (viewId === "project_tools") return "Tools";
  return viewId.replace(/^project_/, "").replace(/[_-]+/g, " ");
}

function returnFromAutoNav() {
  const snap = autoNavReturn.value;
  autoNavReturn.value = null;
  if (!snap) return;
  if (snap.prevProjectId && projects.value.some((p) => p.project_id === snap.prevProjectId)) {
    selectedProjectId.value = snap.prevProjectId;
  }
  cancelFollowTarget();
  if (snap.external && followPair.value?.state === "following") follow.toggle();
  if (!snap.external) followAgentStage.value = false;
  targetProtocolId.value = snap.prevParams.protocol;
  targetProtocolMode.value = snap.prevParams.mode;
  targetProtocolTab.value = undefined;
  navigateWithParams(snap.prevView || "project_overview", snap.prevParams);
}

function pauseFollowViewFromBanner() {
  followAgentStage.value = false;
  autoNavReturn.value = null;
  notify("info", "Follow View paused — Co-Pilot will stay in the side panel until you re-enable it.");
}

watch(agentPanelDocked, (docked) => {
  if (!docked || isMobileViewport.value || sidebarCollapsed.value) return;
  if (typeof window === "undefined") return;
  const remaining = window.innerWidth - sidebarPane.width.value - copilotDockPane.width.value;
  if (remaining < 680) {
    sidebarCollapsed.value = true;
  }
});

let positionTask: AbortController | undefined;
function cancelFollowTarget() {
  positionTask?.abort();
  clearPoint();
}
const followRun = ref("");
const follow = useFollowView({
  scope: computed(() => {
    const user = authState.value.user;
    const org = bootstrap.value?.organization.id;
    const project = selectedProjectId.value;
    return !worldTime && user && org && project && !activeExternalPass.value ? { org, project, user: user.user_id } : null;
  }),
  view: activeView, run: followRun, enabled: followAgentStage,
  show: target => showFollowTarget(target, "external"),
  cancel: cancelFollowTarget,
});
const { pair: followPair, hint: followHint, focus: humanFocus } = follow;
watch(() => followPair.value?.id, (id) => {
  if (!id && autoNavReturn.value?.external) autoNavReturn.value = null;
});
watch(followAgentStage, enabled => { if (!enabled) cancelFollowTarget(); });

function onCopilotStageTarget(target: CopilotStageTarget, source: "auto" | "manual" = "manual") {
  void showFollowTarget(target, source).catch(() => "not_found" as const).then(outcome => {
    if (source === "auto") follow.acknowledge(target, outcome);
  });
}

async function showFollowTarget(target: CopilotStageTarget, source: "auto" | "manual" | "external"): Promise<"shown" | "busy" | "not_found"> {
  const external = source === "external";
  const current = target.view_id === "current";
  const ref = requestedRef(target);
  const precise = !!(ref || target.cue?.target_label);
  if (external && (!target.project_id || target.project_id !== selectedProjectId.value)) return "not_found";
  if (source !== "manual" && !current && (editingOnPage() || (external && (copilotAuthoringActive.value ||
      document.querySelector("[data-aira-sub-mode=author], [data-aira-sub-mode=run], [data-aira-sub-mode=new]"))))) return "busy";
  cancelFollowTarget();
  const task = new AbortController();
  positionTask = task;
  if (target.view_id === "project_records") {
    const gridRecord = /^(?:cell:([^:]+):[^:]+|record:([^:]+))$/.exec(ref);
    const row = gridRecord?.[1] || gridRecord?.[2];
    if (row && target.record_id && row !== target.record_id) return "not_found";
    const recordId = row || target.record_id;
    // A row or cell lives in the grid. A field within a specific record lives
    // in its archive. Resolve a bare record link to the right dataset first.
    if (row) target = { ...target, record_id: null };
    if (recordId && !target.protocol_id) {
      const data = await invokeCommand<{revisions: {protocol_ref: {id: string; version: string}}[]}>(
        "records.list_revisions", {project_id: target.project_id || selectedProjectId.value, record_id: recordId});
      const protocol = data.result?.revisions[0]?.protocol_ref;
      if (task.signal.aborted || !protocol?.id) return "not_found";
      target = { ...target, protocol_id: protocol.id, protocol_version: protocol.version };
    }
    if (activeView.value === target.view_id && (row || ref.startsWith("column:")) &&
        document.querySelector("main.page-container [data-aira-record-id]")) navResetSeq.value++;
  }
  if (!current || (!external && activeView.value === "agent_chat")) {
    openStage(target, source);
  }
  if (target.evidence_ref) return "shown";
  await nextTick();
  if (external || precise || target.follow || (!target.mode && !current &&
      ["project_records", "project_protocols"].includes(target.view_id))) {
    const found = await locateTarget(target, task.signal);
    if (!found || task.signal.aborted) {
      if (!external && precise && !task.signal.aborted) notify("info", "Couldn’t locate that item in this view.");
      return "not_found";
    }
  }
  // Informational guidance is already shown in the dock's focus strip.
  // Reserve a separate banner for warnings, errors and suggested changes.
  if (target.cue && !external && !task.signal.aborted &&
      (target.cue.kind === "suggest_values" || target.cue.tone !== "info" || !agentPanelDocked.value)) {
    const m = await import("./utils/agentVisualLens.js");
    if (!task.signal.aborted) m.applyVisualCue({
      ...target.cue, cue_id: `copilot_${Date.now()}`,
      // The precision locator already scrolled to and highlighted the element.
      ...(precise ? { target_ref: null, target_label: null } : {}),
    });
  }
  return "shown";
}

function openStage(target: CopilotStageTarget, source: "auto" | "manual" | "external") {
  const external = source === "external";
  const prevParams = { ...deepLinkParams.value };
  if (targetProtocolId.value) prevParams.protocol = targetProtocolId.value;
  const prevView = activeView.value;
  const prevProjectId = selectedProjectId.value;
  if (
    target.project_id &&
    projects.value.some((p) => p.project_id === target.project_id) &&
    selectedProjectId.value !== target.project_id
  ) {
    selectedProjectId.value = target.project_id;
  }

  if (target.evidence_ref) {
    activeEvidenceRef.value = target.evidence_ref;
    return;
  }

  const validViews = new Set([
    "projects",
    ...(bootstrap.value?.menus.project_sidebar.map((m) => m.id) ?? ["project_overview"]),
    "approvals",
    "admin",
    "account",
    "tokens",
    "plugins",
  ]);

  let destView: string;
  if (!target.view_id || target.view_id === "current" || target.view_id === "agent_chat") {
    destView =
      activeView.value !== "agent_chat"
        ? activeView.value
        : lastNonChatView.value || "project_overview";
  } else if (validViews.has(target.view_id)) {
    destView = target.view_id;
  } else {
    destView = lastNonChatView.value || "project_overview";
  }

  if (!external) agentPanelDocked.value = true;
  if (external && destView === prevView && !target.protocol_id && !target.record_id && target.cue) return;
  targetProtocolMode.value = target.mode ?? undefined;
  if (target.draft_id) {
    targetProtocolDraftId.value = target.draft_id;
    targetProtocolId.value = undefined;
    targetProtocolTab.value = undefined;
  } else if (target.mode === "author") {
    targetProtocolDraftId.value = undefined;
    targetProtocolId.value = undefined;
    targetProtocolTab.value = undefined;
  } else if (target.protocol_id) {
    targetProtocolDraftId.value = undefined;
    targetProtocolId.value = target.protocol_id;
    targetProtocolTab.value = undefined;
  } else {
    targetProtocolId.value = undefined;
    targetProtocolTab.value = undefined;
    targetProtocolDraftId.value = undefined;
  }
  navigateWithParams(destView, {
    project: target.project_id ?? (selectedProjectId.value || undefined),
    protocol: target.protocol_id ?? undefined,
    version: target.protocol_version ?? undefined,
    record: target.record_id ?? undefined,
    mode: target.mode ?? undefined,
  });

  if (
    source !== "manual" &&
    prevView !== "agent_chat" &&
    (destView !== prevView || (target.project_id && target.project_id !== prevProjectId) ||
      (target.protocol_id && target.protocol_id !== prevParams.protocol) ||
      (target.record_id && target.record_id !== prevParams.record))
  ) {
    autoNavReturn.value = {
      prevParams, external,
      prevView,
      prevProjectId,
      prevLabel: viewDisplayLabel(prevView),
      destLabel: viewDisplayLabel(destView),
    };
  } else if (source === "manual") {
    autoNavReturn.value = null;
  }

}

function onPluginNavigate(route: {
  view: string;
  protocolId?: string;
  recordId?: string;
  stageId?: string;
  mode?: string;
  at?: string;
  resourceId?: string;
}) {
  if(worldTime && route.view==="project_history" && route.at) {
    travel({until:route.at,clock:worldTime.clock},bootstrap.value?.organization.id,selectedProjectId.value,"overview");
    return;
  }
  const destView =
    route.view === "records"
      ? "project_records"
      : route.view === "protocols"
        ? "project_protocols"
        : route.view;
  if (route.protocolId) {
    targetProtocolId.value = route.protocolId;
  }
  navigateWithParams(destView, {
    project: selectedProjectId.value || undefined,
    protocol: route.protocolId,
    record: route.recordId,
    at: route.at,
    resource: route.resourceId,
    mode: route.mode ?? (route.recordId ? "revise" : undefined),
  });
}

function onAdminOrPluginChanged() {
  gatewaySyncVersion.value += 1;
  void refresh();
}

const showAiSettings = ref(false);
function onCopilotOpenGatewayConfig() {
  showAiSettings.value = true;
}
watch([() => bootstrap.value?.organization.id, () => authState.value.user?.user_id], () => {
  showAiSettings.value = false;
  renameTarget.value = null;
});

function onCopilotWorkspaceMutated() {
  void Promise.all([refreshProjectData(), refreshApprovals()]).catch(() => {});
}

function onCopilotRunningChange(running: boolean) {
  agentTaskRunning.value = running;
  if (running && agentSyncActive.value) {
    void import("./utils/agentVisualLens.js")
      .then((m) => m.pushVisualSnapshotToServer({ pinned: false, includePng: false }))
      .catch(() => {});
  }
}

let workspaceEventSource: EventSource | null = null;
function connectWorkspaceEvents(pid: string) {
  if (worldTime || typeof window === "undefined" || typeof EventSource === "undefined") return;
  if (workspaceEventSource) {
    workspaceEventSource.close();
    workspaceEventSource = null;
  }
  if (getActiveExternalPassId()) return;
  const qs = pid ? `?project_id=${encodeURIComponent(pid)}` : "";
  try {
    const es = new EventSource(`/api/events${qs}`);
    const onApproval = () => {
      approvalsSyncVersion.value += 1;
      void refreshApprovals().catch(() => {});
      void refreshProjectData().catch(() => {});
    };
    const onMutation = () => {
      void refreshProjectData().catch(() => {});
    };
    es.addEventListener("workspace.mutated", () => void refresh().catch(() => {}));
    es.addEventListener("follow.changed", follow.sync);
    es.addEventListener("connected", follow.sync);
    es.addEventListener("approval.decided", onApproval);
    es.addEventListener("approval.refreshed", onApproval);
    es.addEventListener("protocol.published", onMutation);
    es.addEventListener("record.mutated", onMutation);
    es.addEventListener("timeline.updated", onMutation);
    workspaceEventSource = es;
  } catch {
    // EventSource unavailable in non-browser environments
  }
}

watch(selectedProjectId, (pid) => {
  targetProtocolId.value = undefined;
  targetProtocolTab.value = undefined;
  targetProtocolDraftId.value = undefined;
  if(!worldTime || !refreshing.value)void refreshProjectData();
  connectWorkspaceEvents(pid);
});

watch(
  () => deepLinkParams.value.project,
  (projParam) => {
    if (!projParam) return;
    const matched = projects.value.find((p) => p.project_id === projParam || p.slug === projParam);
    if (matched) selectedProjectId.value = matched.project_id;
    else if (worldWindow) selectedProjectId.value = "";
  },
);

watch(activeView, () => {
  if (toast.value?.level === "error") {
    dismissToast();
  }
});

watch([activeView, selectedProjectId], () => {
  if (!agentSyncActive.value) return;
  void import("./utils/agentVisualLens.js").then((m) => m.triggerImmediateLiveSyncIfEnabled());
});

onMounted(() => {
  if (typeof window !== "undefined") {
    syncPageScroll();
    window.addEventListener("scroll", syncPageScroll, { passive: true });
  }
  void openWorkspace()
    .catch(() => {
      notify("error", worldTime ? "Unable to load this historical workspace. Check the time and your access." : "API offline — start Airalogy server on port 8000 to connect.");
    });
  if(worldTime)return;
  void import("./utils/agentVisualLens.js")
    .then((m) => {
      const bridge = m.installWindowVisualBridge();
      agentSyncActive.value = bridge.isLiveSyncEnabled();
    })
    .catch(() => {});
});

// Publish only navigation metadata. The page, its plugins and all data access stay
// in this document, bound to the clock and the account that bootstrapped it.
if (worldWindow) {
  watch([bootstrap, refreshing, activeView, deepLinkParams, selectedProject], () => {
    if (refreshing.value || !bootstrap.value?.world) return;
    const project = selectedProject.value;
    const page: WorldPage = {
      lab: bootstrap.value.organization.id,
      project: project?.project_id ?? deepLinkParams.value.project,
      hash: window.location.hash,
      dates: project?.days?.map(day => day.date) ?? [],
      createdAt: project?.created_at,
      language: language.value.preferences,
    };
    worldWindow?.dispatchEvent(new CustomEvent("world-page", { detail: page }));
  }, { flush: "post" });
}

defineExpose({ widgetRegistry });
</script>

<template>
  <MotionConfig reduced-motion="user">
  <LazyMotion :features="domAnimation">
    <div v-if="choosingTime" class="time-sky" aria-hidden="true" />
    <WorldBar
      v-if="choosingTime"
      :viewer="authState.user?.user_id"
      :lab="bootstrap?.organization.id"
      :project="selectedProjectId || deepLinkParams.project"
      :created-at="selectedProject?.created_at"
      :can-inspect="!!selectedProject && activeView !== 'project_history' && coreProjectItems.some(item => item.id === 'project_history')"
      @inspect="openProjectHistory"
      @close="closeTimeMachine"
    />
    <div
      class="shell-layout"
      :inert="choosingTime || undefined"
      :data-aira-view="activeView"
      :data-aira-org-id="bootstrap?.organization.id || undefined"
      :data-aira-project-id="selectedProjectId || undefined"
      :data-aira-project-name="selectedProject?.name || undefined"
      :class="{
        collapsed: sidebarCollapsed && !isMobileViewport,
        'is-traveling': choosingTime,
        'is-time-window': !!worldWindow,
        'mobile-mode': isMobileViewport,
        'drawer-open': mobileDrawerOpen,
      }"
      :style="
        !sidebarCollapsed && !isMobileViewport
          ? { '--sidebar-w': choosingTime ? `min(20vw, 280px, ${sidebarPane.width.value}px)` : `${sidebarPane.width.value}px` }
          : undefined
      "
    >
      <div
        v-if="isMobileViewport && mobileDrawerOpen"
        class="sidebar-backdrop"
        @click="mobileDrawerOpen = false"
      />
      <aside class="sidebar" data-testid="project-sidebar">
        <div class="brand-row">
          <div class="brand-mark">
            <div class="brand-logo">A2</div>
            <span v-if="!sidebarCollapsed">Airalogy</span>
          </div>
          <button
            v-if="isMobileViewport"
            type="button"
            class="icon-btn"
            title="Close menu"
            @click="mobileDrawerOpen = false"
          >
            <X :size="15" />
          </button>
          <button
            v-else
            type="button"
            class="icon-btn"
            :title="sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'"
            @click="sidebarCollapsed = !sidebarCollapsed"
          >
            <PanelLeftOpen v-if="sidebarCollapsed" :size="15" />
            <PanelLeftClose v-else :size="15" />
          </button>
        </div>

        <nav v-if="bootstrap" class="sidebar-nav" aria-label="Workspace navigation">
          <button v-if="worldTime" type="button" class="nav-item" @click="navigateTo('labs')" :class="{active:activeView==='labs'}">
            <span class="nav-item-inner"><IconSvg name="building" /><span v-if="!sidebarCollapsed" class="nav-item-label">{{labName}}</span></span>
          </button>
          <OrganizationSwitcher
            v-else-if="authState.user && !activeExternalPass"
            ref="labSwitcher"
            :directory-active="activeView === 'labs'"
            :organization="bootstrap.organization"
            :memberships="bootstrap.organizations"
            :role="authState.user.role"
            :busy="busy"
            @directory="navigateTo('labs')"
            @changed="onLabChanged"
            @error="(message) => notify('error', message)"
          />
          <div
            v-else-if="!sidebarCollapsed"
            class="nav-group-label is-workspace"
            :title="bootstrap.organization.name"
          >
            {{ labName }}
          </div>

          <button
            type="button"
            class="nav-item"
            :class="{ active: activeView === 'projects' }"
            data-testid="nav-projects"
            title="Projects"
            @click="navigateTo('projects')"
          >
            <span
              v-if="activeView === 'projects'"
              class="nav-item-pill"
              v-slide-indicator="'sidebar'"
            />
            <span class="nav-item-inner">
              <IconSvg name="folder-kanban" />
              <span v-if="!sidebarCollapsed" class="nav-item-label">{{ t("Projects") }}</span>
              <span v-if="!sidebarCollapsed && projects.length > 0" class="nav-badge tabular">
                {{ projects.length }}
              </span>
            </span>
          </button>

          <div v-if="isAgentRuntimeEnabled" class="nav-copilot">
            <button
              type="button"
              class="nav-item"
              :class="{ active: activeView === 'agent_chat' }"
              data-testid="nav-agent-chat"
              title="Co-Pilot (full-screen stage)"
              @click="navigateTo('agent_chat')"
            >
              <span
                v-if="activeView === 'agent_chat'"
                class="nav-item-pill"
                v-slide-indicator="'sidebar'"
              />
              <span class="nav-item-inner">
                <img
                  v-if="defaultAgentAvatar"
                  :src="defaultAgentAvatar"
                  alt=""
                  class="nav-plugin-avatar"
                />
                <Bot v-else :size="15" />
                <span v-if="!sidebarCollapsed" class="nav-item-label">Co-Pilot</span>
                <span
                  v-if="!sidebarCollapsed && agentTaskRunning"
                  class="nav-badge alert"
                >
                  Live
                </span>
              </span>
            </button>
            <button
              v-if="!sidebarCollapsed && !agentPanelDocked && activeView !== 'agent_chat'"
              type="button"
              class="icon-btn nav-copilot-dock"
              title="Open Co-Pilot in side panel"
              aria-label="Open Co-Pilot in side panel"
              data-testid="nav-copilot-dock"
              @click="
                mobileDrawerOpen = false;
                agentPanelDocked = true;
              "
            >
              <PanelRightOpen :size="14" />
            </button>
          </div>

          <div ref="sidebarTools" class="sidebar-tools" />
          <div v-if="!sidebarCollapsed" class="sidebar-scope-divider" aria-hidden="true" />
          <div v-else class="nav-rail-divider" aria-hidden="true" />

          <div
            v-if="!worldTime || projects.length"
            class="sidebar-project-scope"
            :class="{ 'is-active-scope': isProjectScopedView }"
            data-testid="sidebar-project-scope"
          >
            <div class="sidebar-project-header">
              <UiSelect
                :model-value="selectedProjectId"
                :options="projectSelectOptions"
                :placeholder="t('Select project')"
                :search-placeholder="t('Search projects…')"
                :empty-text="t(projects.length ? 'No matching projects' : 'No projects yet')"
                variant="navigation"
                :min-menu-width="336"
                aria-label="Select current project"
                test-id="project-select"
                @change="onSwitchProject"
              >
                <template #leading>
                  <IconSvg name="folder-open" />
                </template>
                <template v-if="!projectsReadOnly || activeView !== 'projects'" #footer="{ close }">
                  <button
                    v-if="selectedProject && canRenameProject(selectedProject)"
                    type="button"
                    class="ui-select-footer-btn"
                    data-testid="sidebar-rename-project-btn"
                    :title="`Rename ${selectedProject.name}`"
                    aria-label="Rename current project"
                    @click="openRenameProject(selectedProject, $event); close(true)"
                  >
                    <PencilLine :size="14" />
                    {{ t("Rename") }}
                  </button>
                  <button
                    type="button"
                    class="ui-select-footer-btn"
                    v-if="!projectsReadOnly"
                    data-testid="sidebar-new-project-btn"
                    @click="
                      close();
                      openNewProjectModal(captureClickOrigin($event));
                    "
                  >
                    <IconSvg name="plus" :size="14" />
                    {{ t("New project") }}
                  </button>
                  <button
                    v-if="activeView !== 'projects'"
                    type="button"
                    class="ui-select-footer-btn"
                    aria-label="Browse all projects"
                    data-testid="project-select-browse-all"
                    @click="
                      close();
                      navigateTo('projects');
                    "
                  >
                    {{ t("Browse all") }}
                    <ChevronRight :size="13" />
                  </button>
                </template>
              </UiSelect>
            </div>

            <div
              v-if="coreProjectItems.length > 0 || extensionSidebarSections.length > 0"
              class="sidebar-project-tree"
              data-testid="sidebar-project-nav"
            >
              <button
                v-for="item in coreProjectItems"
                :key="item.id"
                type="button"
                class="nav-item"
                :class="{ active: activeView === item.id }"
                :data-menu-id="item.id"
                :title="t(item.label)"
                @click="item.id === 'project_history' && !worldTime && authState.user && !activeExternalPass
                  ? showTimeMachine($event)
                  : navigateTo(item.id)"
              >
                <span
                  v-if="activeView === item.id"
                  class="nav-item-pill"
                  v-slide-indicator="'sidebar'"
                />
                <span class="nav-item-inner">
                  <img
                    v-if="pluginAvatarById[item.plugin_id]"
                    :src="pluginAvatarById[item.plugin_id]"
                    alt=""
                    class="nav-plugin-avatar"
                  />
                  <IconSvg v-else :name="menuIcon(item.icon, item.id)" />
                  <span v-if="!sidebarCollapsed" class="nav-item-label">{{ t(item.label) }}</span>
                </span>
              </button>

              <template v-for="sec in extensionSidebarSections" :key="sec.key">
                <button
                  v-if="!sidebarCollapsed"
                  type="button"
                  class="nav-group-toggle"
                  :class="{ 'is-expanded': isSidebarGroupExpanded(sec.key) }"
                  :aria-expanded="isSidebarGroupExpanded(sec.key)"
                  :data-testid="`sidebar-group-toggle-${sec.key}`"
                  @click="toggleSidebarGroup(sec.key)"
                >
                  <ChevronRight :size="12" class="nav-group-chevron" />
                  <span class="nav-group-toggle-label">{{ t(sec.label) }}</span>
                  <span class="nav-group-count tabular">{{ sec.items.length }}</span>
                </button>
                <div
                  v-else-if="isSidebarGroupExpanded(sec.key)"
                  class="nav-rail-divider"
                  aria-hidden="true"
                />
                <template v-if="isSidebarGroupExpanded(sec.key)">
                  <button
                    v-for="item in sec.items"
                    :key="item.id"
                    type="button"
                    class="nav-item"
                    :class="{ active: activeView === item.id }"
                    :data-menu-id="item.id"
                    :title="t(item.label)"
                    @click="navigateTo(item.id)"
                  >
                    <span
                      v-if="activeView === item.id"
                      class="nav-item-pill"
                      v-slide-indicator="'sidebar'"
                    />
                    <span class="nav-item-inner">
                      <img
                        v-if="pluginAvatarById[item.plugin_id]"
                        :src="pluginAvatarById[item.plugin_id]"
                        alt=""
                        class="nav-plugin-avatar"
                      />
                      <IconSvg v-else :name="menuIcon(item.icon, item.id)" />
                      <span v-if="!sidebarCollapsed" class="nav-item-label">{{ t(item.label) }}</span>
                    </span>
                  </button>
                </template>
              </template>
            </div>
          </div>
        </nav>

        <div class="sidebar-footer" aria-label="Workspace administration and account">
          <template v-if="bootstrap && !worldTime">
            <button
              type="button"
              class="nav-item"
              :class="{ active: activeView === 'approvals' }"
              data-testid="nav-approvals"
              :title="pendingApprovalCount ? `Approval Inbox · ${pendingApprovalCount} pending` : 'Approval Inbox'"
              @click="navigateTo('approvals')"
            >
              <span
                v-if="activeView === 'approvals'"
                class="nav-item-pill"
                v-slide-indicator="'sidebar'"
              />
              <span class="nav-item-inner">
                <IconSvg name="inbox" />
                <span v-if="!sidebarCollapsed" class="nav-item-label">{{ t("Approval Inbox") }}</span>
                <span v-if="pendingApprovalCount > 0" class="nav-badge alert" :class="{ 'is-compact': sidebarCollapsed }">
                  <RollingNumber v-if="!sidebarCollapsed" :value="pendingApprovalCount" />
                </span>
              </span>
            </button>

            <button
              v-if="canManageOrg"
              type="button"
              class="nav-item"
              :class="{ active: activeView === 'admin' }"
              data-testid="nav-admin"
              title="Organization Admin"
              @click="openAdminPanel()"
            >
              <span
                v-if="activeView === 'admin'"
                class="nav-item-pill"
                v-slide-indicator="'sidebar'"
              />
              <span class="nav-item-inner">
                <Shield :size="15" />
                <span v-if="!sidebarCollapsed" class="nav-item-label">{{ t("Admin") }}</span>
              </span>
            </button>
          </template>

          <SidebarAccountMenu v-if="!worldTime"
            :auth="authState"
            :collapsed="sidebarCollapsed"
            :active="activeView === 'account'"
            :show-tech-details="showTechDetails"
            @open-personal="openPersonalSettings()"
            @open-language="openPersonalSettings('preferences')"
            @open-auth="openAuthModal"
            @sign-out="onSignOut"
          />
        </div>
        <PaneResizer
          v-if="!sidebarCollapsed && !isMobileViewport"
          edge="right"
          label="Resize navigation sidebar"
          :dragging="sidebarPane.dragging.value"
          :width="sidebarPane.width.value"
          :min-width="sidebarPane.minWidth"
          :max-width="sidebarPane.maxWidth.value"
          test-id="resizer-sidebar"
          @pointerdown="sidebarPane.onPointerDown"
          @dblclick="sidebarPane.reset"
          @keydown="sidebarPane.onKeydown"
        />
      </aside>

      <div ref="workspace" class="main-area" @scroll.passive="syncPageScroll">
        <div
          class="workspace-split"
          :class="{
            'is-docked': isAgentRuntimeEnabled && agentPanelDocked && activeView !== 'agent_chat',
            'is-center-chat': isAgentRuntimeEnabled && activeView === 'agent_chat',
          }"
          :style="
            isAgentRuntimeEnabled && agentPanelDocked && activeView !== 'agent_chat'
              ? { '--copilot-dock-w': `${copilotDockPane.width.value}px` }
              : undefined
          "
        >
        <div class="primary-stage-col" :class="{ 'is-scrolled': isPageScrolled }">
        <header class="topbar">
          <div
            class="topbar-inner"
            :class="activeView === 'agent_chat' ? 'is-tier-stage' : `is-tier-${pageChassisTier}`"
          >
            <nav
              class="breadcrumbs"
              :class="{ 'has-project-trail': isProjectScopedView && Boolean(selectedProject) }"
              aria-label="Breadcrumb"
            >
              <button
                v-if="isMobileViewport"
                type="button"
                class="icon-btn"
                title="Open navigation"
                data-testid="mobile-menu-btn"
                @click="mobileDrawerOpen = true"
              >
                <Menu :size="16" />
              </button>
              <button v-if="activeView === 'labs' && !worldTime" type="button" class="crumb-btn"
                @click="openPersonalSettings()">{{ t("Personal Settings") }}</button>
              <button
                v-else
                type="button"
                class="crumb-btn crumb-org-btn"
                title="View projects in organization"
                data-testid="topbar-org-projects-btn"
                @click="navigateTo('projects')"
              >
                <span class="crumb-org">{{ labName || "Airalogy Platform 2.0" }}</span>
              </button>
              <template v-if="activeView === 'labs'">
                <span class="crumb-sep" aria-hidden="true">/</span>
                <strong class="crumb-current" aria-current="page" data-testid="topbar-current-view">{{ t("All labs") }}</strong>
              </template>
              <template v-else-if="activeView === 'projects'">
                <span class="crumb-sep crumb-sep-org" aria-hidden="true">/</span>
                <strong class="crumb-current" aria-current="page" data-testid="topbar-current-view">{{ t("Projects") }}</strong>
              </template>
              <template v-else-if="activeView === 'admin'">
                <span class="crumb-sep crumb-sep-org" aria-hidden="true">/</span>
                <strong class="crumb-current" aria-current="page" data-testid="topbar-current-view">{{ t("Organization Admin") }}</strong>
              </template>
              <template v-else-if="activeView === 'account'">
                <span class="crumb-sep crumb-sep-org" aria-hidden="true">/</span>
                <strong class="crumb-current" aria-current="page" data-testid="topbar-current-view">{{ t("Personal Settings") }}</strong>
              </template>
              <template v-else-if="activeView === 'approvals'">
                <span class="crumb-sep crumb-sep-org" aria-hidden="true">/</span>
                <strong class="crumb-current" aria-current="page" data-testid="topbar-current-view">{{ t("Approval Inbox") }}</strong>
              </template>
              <template v-else-if="activeView === 'agent_chat'">
                <span class="crumb-sep crumb-sep-org" aria-hidden="true">/</span>
                <strong class="crumb-current" aria-current="page" data-testid="topbar-current-view">Co-Pilot</strong>
              </template>
              <template v-else-if="selectedProject">
                <span class="crumb-sep crumb-sep-org" aria-hidden="true">/</span>
                <button
                  type="button"
                  class="crumb-btn crumb-projects-btn"
                  data-testid="topbar-projects-btn"
                  @click="navigateTo('projects')"
                >
                  {{ t("Projects") }}
                </button>
                <span class="crumb-sep crumb-sep-projects" aria-hidden="true">/</span>
                <button
                  type="button"
                  class="crumb-btn crumb-project-btn"
                  :title="`${selectedProject.name} — ${t('Overview')}`"
                  data-testid="topbar-project-overview-btn"
                  @click="navigateTo('project_overview')"
                >
                  <span class="crumb-project-name">{{ language.display("project", selectedProject.name) }}</span>
                </button>
                <span class="crumb-sep" aria-hidden="true">/</span>
                <strong class="crumb-current" aria-current="page" data-testid="topbar-current-view">
                  {{ t(activeProjectViewLabel) }}
                </strong>
              </template>
              <template v-else>
                <span class="crumb-sep crumb-sep-org" aria-hidden="true">/</span>
                <strong class="crumb-current" aria-current="page" data-testid="topbar-current-view">
                  {{ t(activeProjectViewLabel) }}
                </strong>
              </template>
            </nav>
            <div class="topbar-right" v-if="!worldTime">
              <button v-if="authState.user && !activeExternalPass" type="button" class="topbar-action" :aria-label="t('Time Machine')" :title="t('Time Machine')" :aria-expanded="choosingTime" @click="showTimeMachine">
                <History :size="15" />
              </button>
              <button
                v-if="agentSyncActive"
                type="button"
                class="topbar-action topbar-live-pill"
                title="Manage live sharing with agents"
                data-testid="topbar-lens-live-pill"
                @click="showAgentLens = !showAgentLens"
              >
                <Eye :size="13" />
                <span class="topbar-btn-text">Sharing live</span>
              </button>
              <BenchtopUtilityPool
                v-if="benchUtilities.catalog.value.length > 0"
                :controller="benchUtilities"
                :sidebar-target="sidebarTools"
                :sidebar-collapsed="sidebarCollapsed"
                :tools-page-active="activeView === 'project_tools'"
                :copilot-docked="agentPanelDocked && activeView !== 'agent_chat'"
                :copilot-dock-width="copilotDockPane.width.value"
                @dismiss-drawer="mobileDrawerOpen = false"
                @open-tools-page="openToolsPage"
              />
              <TopbarMoreMenu
                :show-tech-details="showTechDetails"
                :agent-sync-active="agentSyncActive"
                :show-agent-lens="showAgentLens"
                :refreshing="refreshing"
                @refresh="refresh"
                @toggle-tech-details="toggleTechDetails()"
                @open-agent-lens="showAgentLens = !showAgentLens"
              />
            </div>
          </div>
          <div v-if="followPair" class="follow-external" role="status" data-testid="follow-view">
            <Eye :size="15" />
            <template v-if="followPair.state === 'pending'">
              <span class="follow-hint"><strong>{{ followPair.name }}</strong> wants to guide this tab and see field names and your selection in <strong>{{ selectedProject?.name }}</strong>.</span>
              <button type="button" class="btn btn-secondary btn-sm" @click="follow.stop">Decline</button>
              <button type="button" class="btn btn-primary btn-sm" data-testid="follow-accept" @click="follow.accept">Follow {{ followPair.name }}</button>
            </template>
            <template v-else>
              <strong>{{ followPair.state === 'paused' ? 'Paused' : 'Following' }} · {{ followPair.name }}</strong>
              <span class="follow-hint" :title="followHint">{{ followHint }}</span>
              <button v-if="autoNavReturn?.external" type="button" class="btn btn-secondary btn-sm" @click="returnFromAutoNav">
                Return to {{ autoNavReturn.prevLabel }}
              </button>
              <button type="button" class="btn btn-secondary btn-sm" data-testid="follow-toggle" @click="follow.toggle">
                {{ followPair.state === 'paused' ? 'Resume' : 'Pause' }}
              </button>
              <button type="button" class="icon-btn" aria-label="Stop following" title="Stop following" @click="follow.stop"><X :size="14" /></button>
            </template>
          </div>
        </header>

        <AnimatePresence>
          <Motion
            v-if="toast"
            :key="toast.id"
            as="div"
            class="toast toast-floating"
            :class="`toast-${toast.level}`"
            :style="{ '--toast-right-offset': toastRightOffset }"
            data-testid="status-banner"
            :initial="{ opacity: 0, y: 12, scale: 0.985 }"
            :animate="{ opacity: 1, y: 0, scale: 1 }"
            :exit="{ opacity: 0, x: 24, scale: 0.98 }"
            :transition="{ duration: 0.24, ease: EASE_OUT_EXPO }"
            @mouseenter="clearToastTimer"
            @mouseleave="toast && scheduleToastDismiss(toast.level)"
          >
            <span class="toast-dot" />
            <span class="toast-msg">{{ toast.message }}</span>
            <button
              type="button"
              class="toast-close"
              aria-label="Dismiss notification"
              @click="dismissToast"
            >
              ×
            </button>
          </Motion>
        </AnimatePresence>

        <main
          v-show="!(isAgentRuntimeEnabled && activeView === 'agent_chat')"
          class="page-container"
          :class="`is-tier-${pageChassisTier}`"
        >
          <div
            v-if="autoNavReturn && !autoNavReturn.external"
            class="follow-return-bar"
            role="status"
            data-testid="copilot-auto-nav-return"
          >
            <span>Co-Pilot opened <strong>{{ autoNavReturn.destLabel }}</strong>.</span>
            <div class="follow-return-actions">
              <button type="button" class="btn btn-secondary btn-sm" @click="returnFromAutoNav">
                Return to {{ autoNavReturn.prevLabel }}
              </button>
              <button type="button" class="btn btn-secondary btn-sm" @click="pauseFollowViewFromBanner">
                Pause Follow View
              </button>
              <button type="button" class="icon-btn" aria-label="Dismiss" @click="autoNavReturn = null">
                <X :size="13" />
              </button>
            </div>
          </div>
          <div
            v-if="activeExternalPass"
            class="external-pass-banner"
            data-testid="external-pass-banner"
          >
            <div class="external-pass-banner-main">
              <span class="external-pass-banner-tag">
                <Shield :size="13" />
                <span>External Pass</span>
              </span>
              <strong>{{ activeExternalPass.name }}</strong>
              <span
                v-if="activeExternalPass.quota_exhausted"
                class="badge badge-warn"
                data-testid="external-pass-quota-badge"
              >
                Quota Reached · Read-Only
              </span>
              <span
                v-else-if="activeExternalPass.read_only"
                class="badge badge-neutral"
                data-testid="external-pass-readonly-badge"
              >
                Read-Only
              </span>
              <span class="external-pass-banner-meta">
                {{ humanizeHandoffPreset(activeExternalPass.preset) }}
                <template v-if="activeExternalPass.project_name">
                  · {{ activeExternalPass.project_name }}
                </template>
                <template v-if="activeExternalPass.max_commits != null">
                  · <span class="tabular">{{ activeExternalPass.commits_used }} / {{ activeExternalPass.max_commits }} submissions</span>
                </template>
                <template v-if="activeExternalPass.expires_at">
                  · {{ humanizeExpiry(activeExternalPass.expires_at) }}
                </template>
              </span>
            </div>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              data-testid="exit-external-pass-btn"
              @click="exitExternalPass"
            >
              Exit Pass
            </button>
          </div>
          <Transition :name="viewTransitionName" mode="out-in">
            <div :key="activeView" class="view-stage" :data-follow-view="activeView">
              <WorldDirectory v-if="useWorldDirectory && bootstrap?.world" :world="bootstrap.world"
                :project="selectedProject" :view="activeView" :lab="bootstrap.organization.id" :label="activeProjectViewLabel" @open="onSelectProjectFromDirectory" />
              <div v-else-if="worldTime && !bootstrap" class="empty-state">{{ refreshing ? t("Loading…") : "Historical workspace unavailable" }}</div>
              <LabDirectoryView
                v-else-if="activeView === 'labs' && bootstrap && authState.user && !activeExternalPass"
                :key="authState.user.user_id"
                :current-id="bootstrap.organization.id"
                :busy="busy || labSwitcher?.pending"
                @open="openFromLabDirectory"
                @create="labSwitcher?.openCreate($event)"
              />
              <ProjectsView
                v-else-if="activeView === 'projects'"
                :read-only="projectsReadOnly"
                :can-rename="canRenameProject"
                :example-intro="bootstrap?.organization.example_intro"
                :knowledge-available="bootstrap?.menus.project_sidebar.some((menu) => menu.id === 'project_knowledge')"
                :organization-name="labName || 'Airalogy Platform 2.0'"
                :projects="projects"
                :selected-project-id="selectedProjectId"
                :busy="busy"
                @select="onSelectProjectFromDirectory"
                @rename="openRenameProject"
                @open-new-project="openNewProjectModal"
                @seed-demo="onSeedDemoWorkspace"
              />

              <OverviewView
                v-else-if="activeView === 'project_overview'"
                :key="selectedProjectId"
                :bootstrap="bootstrap"
                :capabilities="bootstrap?.capabilities"
                :project="selectedProject"
                :can-rename="!!selectedProject && canRenameProject(selectedProject)"
                @rename="openRenameProject"
                :protocols="activeGuides"
                :protocol-record-counts="protocolRecordCounts"
                :protocol-count="uniqueProtocolCount"
                :record-count="recordCount"
                :pending-approval-count="projectPendingApprovalCount"
                :workspace-pending-approval-count="pendingApprovalCount"
                :audit-events="auditEvents"
                :busy="busy"
                :can-delegate="canDelegateHandoff"
                @navigate="goToView"
                @navigate-deep="(view, params) => navigateWithParams(view, params)"
                @open-protocol="onOpenProtocolFromOverview"
                @open-new-project="openNewProjectModal"
                @open-governance="openGovernanceModal"
                @open-approvals="openApprovalsWithFilter"
                @delegate-protocol="openDelegateModal"
                @pulse-active="onPulseActive"
                @changed="refresh"
                @notify="notify"
                @seed-demo="onSeedDemoWorkspace"
              />

              <ProtocolsView
                v-else-if="activeView === 'project_protocols'"
                :key="`protocols:${bootstrap?.organization.id}:${selectedProjectId}:${authState.user?.user_id}`"
                :user-id="authState.user?.user_id"
                :org-id="bootstrap?.organization.id ?? ''"
                :project-id="selectedProjectId"
                :protocols="protocols"
                :protocol-record-counts="protocolRecordCounts"
                :initial-protocol-id="targetProtocolId ?? deepLinkParams.protocol"
                :initial-version="deepLinkParams.version"
                :initial-protocol-tab="targetProtocolTab"
                :initial-draft-id="targetProtocolDraftId"
                :initial-mode="worldTime ? undefined : (targetProtocolMode ?? deepLinkParams.mode)"
                :copilot-authoring="copilotAuthoringActive"
                :reset-seq="navResetSeq"
                :registry="widgetRegistry"
                :registry-revision="widgetRegistryRevision"
                :type-fallbacks="typeFallbacks"
                :installed-plugins="bootstrap?.plugins ?? []"
                :available-types="bootstrap?.types ?? {}"
                :available-blocks="bootstrap?.aimd_blocks ?? {}"
                :can-delegate="canDelegateHandoff"
                @published="refresh"
                @changed="refresh"
                @open-records="onOpenRecordsForProtocol"
                @delegate-protocol="openDelegateModal"
                @notify="notify"
              />

              <TimeMachineView
                v-else-if="activeView === 'project_history' && bootstrap"
                :key="`history:${bootstrap.organization.id}:${selectedProjectId}:${authState.user?.user_id}:${deepLinkParams.at}`"
                :org-id="bootstrap.organization.id"
                :initial-time="deepLinkParams.at"
                :menus="bootstrap.menus.project_sidebar"
                :project-id="selectedProjectId"
              />

              <RecordsView
                v-else-if="activeView === 'project_records' && bootstrap"
                :key="`records:${selectedProjectId}`"
                :org-id="bootstrap.organization.id"
                :project-id="selectedProjectId"
                :protocols="protocols"
                :protocol-record-counts="protocolRecordCounts"
                :initial-protocol-id="targetProtocolId ?? deepLinkParams.protocol"
                :initial-record-id="deepLinkParams.record"
                :initial-version="deepLinkParams.version"
                :initial-mode="worldTime ? undefined : deepLinkParams.mode"
                :reset-seq="navResetSeq"
                :registry="widgetRegistry"
                :registry-revision="widgetRegistryRevision"
                :type-fallbacks="typeFallbacks"
                :can-delegate="canDelegateHandoff"
                @changed="refresh"
                @delegate="openDelegateModal"
                @notify="notify"
              />

              <ToolsView
                v-else-if="activeView === 'project_tools'"
                :key="`tools:${selectedProjectId}`"
                :project-id="selectedProjectId"
                :project-name="selectedProject?.name ?? ''"
                :controller="benchUtilities"
                :initial-tab="deepLinkParams.tab"
                @change-tab="openToolsPage"
                @notify="notify"
              />

              <ApprovalInbox
                v-else-if="activeView === 'approvals'"
                :tickets="approvals"
                :active-filter="approvalFilter"
                :loading="approvalsLoading"
                :busy="busy"
                @decide="onDecide"
                @refresh="onRefreshApproval"
                @filter-change="onApprovalFilterChange"
              />

              <OrgAdminView
                v-else-if="activeView === 'admin' && bootstrap"
                :organization="bootstrap.organization"
                :can-manage-plugins="bootstrap.capabilities?.can_manage_plugins"
                :auth="authState"
                :projects="projects"
                :selected-project-id="selectedProjectId"
                :protocols="protocols"
                :plugins="bootstrap.plugins"
                :all-menus="bootstrap.menus.project_sidebar"
                :integration-menus="adminIntegrationItems"
                :web-routes="bootstrap.web_routes ?? []"
                :extensions="bootstrap.extensions ?? {}"
                :domains="bootstrap.permission_domains"
                :pending-approval-count="pendingApprovalCount"
                :registry="widgetRegistry"
                :registry-revision="widgetRegistryRevision"
                :type-fallbacks="typeFallbacks"
                :busy="busy"
                :initial-tab="adminTab"
                :initial-integration-id="adminIntegrationId"
                @update:tab="(t) => (adminTab = t)"
                @update:integration-id="(id) => (adminIntegrationId = id)"
                @toggle-plugin="onTogglePlugin"
                @open-menu="goToView"
                @select-project="onSelectProjectFromDirectory"
                @open-approvals="navigateTo('approvals')"
                @changed="onAdminOrPluginChanged"
                @notify="notify"
              />

              <PersonalSettingsView
                v-else-if="activeView === 'account' && bootstrap"
                :auth="authState"
                :organization-id="bootstrap.organization.id"
                :domains="bootstrap.permission_domains"
                :projects="projects"
                :agent-sync-active="agentSyncActive"
                :follow-agent-stage="followAgentStage"
                :sidebar-collapsed="sidebarCollapsed"
                :initial-tab="personalTab"
                :show-lab-directory="!activeExternalPass"
                @open-labs="navigateTo('labs')"
                @language-saved="onLanguageSaved"
                @open-auth="openAuthModal"
                @sign-out="onSignOut"
                @open-agent-lens="showAgentLens = true"
                @update:follow-agent-stage="(v) => (followAgentStage = v)"
                @update:sidebar-collapsed="(v) => (sidebarCollapsed = v)"
                @changed="refresh"
                @notify="notify"
              />

              <DomainPluginView
                :key="`domain:${activeView}:${selectedProjectId}:${authState.user?.user_id}:${deepLinkParams.resource}`"
                :resource-id="deepLinkParams.resource"
                v-else-if="bootstrap && activeView !== 'agent_chat'"
                :menu-id="activeView"
                :web-routes="bootstrap.web_routes ?? []"
                :org-id="bootstrap.organization.id"
                :project-id="selectedProjectId"
                :protocols="protocols"
                :extensions="bootstrap.extensions ?? {}"
                :capabilities="bootstrap.capabilities"
                @changed="onAdminOrPluginChanged"
                @notify="notify"
                @navigate="onPluginNavigate"
                @open-evidence="(r) => (activeEvidenceRef = r)"
                @ask-copilot="onAskCopilot"
              />
            </div>
          </Transition>
        </main>
        </div>

        <AgentCopilotStage
          v-if="isAgentRuntimeEnabled && (activeView === 'agent_chat' || agentPanelDocked)"
          :layout-mode="activeView === 'agent_chat' ? 'center' : 'docked'"
          :org-id="bootstrap?.organization.id ?? ''"
          :can-manage-ai="canManageOrg"
          :allow-research="!!authState.user && !projectsReadOnly"
          :user-id="authState.user?.user_id"
          :project-id="selectedProjectId"
          :project-name="selectedProject?.name ?? ''"
          :active-stage-view="activeView"
          :protocols="protocols"
          :plugins="bootstrap?.plugins ?? []"
          :approvals-sync-version="approvalsSyncVersion"
          :gateway-sync-version="gatewaySyncVersion"
          :queued-prompt="queuedCopilotPrompt"
          v-model:follow-stage-enabled="followAgentStage"
          @queued-prompt-consumed="(id) => { if (queuedCopilotPrompt?.id === id) queuedCopilotPrompt = null; }"
          @stage-target="onCopilotStageTarget"
          @dock-side="onDockAgentSide"
          @expand-center="onExpandAgentCenter"
          @close-dock="agentPanelDocked = false"
          @open-gateway-config="onCopilotOpenGatewayConfig"
          @open-sharing="(pid) => openDelegateModal(pid, null)"
          @workspace-mutated="onCopilotWorkspaceMutated"
          :human-focus="humanFocus"
          @clear-focus="follow.clearFocus"
          @follow-run="(id) => (followRun = id)"
          @running-change="onCopilotRunningChange"
          @authoring-change="(v) => (copilotAuthoringActive = v)"
          @notify="notify"
        >
          <template #dock-resizer>
            <PaneResizer
              v-if="!isMobileViewport"
              edge="left"
              label="Resize Co-Pilot panel"
              :dragging="copilotDockPane.dragging.value"
              :width="copilotDockPane.width.value"
              :min-width="copilotDockPane.minWidth"
              :max-width="copilotDockPane.maxWidth.value"
              test-id="resizer-copilot-dock"
              @pointerdown="copilotDockPane.onPointerDown"
              @dblclick="copilotDockPane.reset"
              @keydown="copilotDockPane.onKeydown"
            />
          </template>
        </AgentCopilotStage>
        </div>
      </div>

      <OriginModal
        v-if="bootstrap"
        :open="showAiSettings"
        max-width="740px"
        test-id="copilot-ai-settings"
        aria-label="AI settings"
        @close="showAiSettings = false"
      >
        <header class="card-header">
          <div>
            <h3 style="margin: 0">AI settings</h3>
            <p class="muted" style="margin: 4px 0 0">{{ bootstrap.organization.name }}</p>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" @click="showAiSettings = false">Close</button>
        </header>
        <DomainPluginView
          v-if="aiSettingsMenu && canManageOrg"
          :key="aiSettingsMenu.id"
          lab-settings
          :menu-id="aiSettingsMenu.id"
          :web-routes="bootstrap.web_routes ?? []"
          :org-id="bootstrap.organization.id"
          :project-id="selectedProjectId"
          :protocols="protocols"
          :extensions="bootstrap.extensions ?? {}"
          :capabilities="bootstrap.capabilities"
          @changed="onAdminOrPluginChanged"
          @notify="notify"
        />
        <p v-else-if="!canManageOrg">
          Your lab admin manages the AI connection. You can choose a model for this chat in the model menu.
        </p>
        <template v-else>
          <p>No AI provider is enabled for this lab.</p>
          <button type="button" class="btn btn-secondary" @click="showAiSettings = false; goToView('plugins')">
            Manage plugins
          </button>
        </template>
      </OriginModal>

      <NewProjectModal
        ref="newProjectModalRef"
        :open="showNewProjectModal"
        :origin="newProjectOrigin"
        :busy="busy"
        @close="showNewProjectModal = false"
        @submit="createProject"
      />

      <RenameProjectModal
        v-if="renameTarget"
        :project="renameTarget.project"
        :origin="renameTarget.origin"
        @close="renameTarget = null"
        @renamed="onProjectRenamed"
      />

      <ProjectGovernanceModal
        :open="showGovernanceModal"
        :origin="governanceModalOrigin"
        :project="selectedProject"
        :protocols="protocols"
        :initial-tab="governanceInitialTab"
        :initial-protocol-id="governanceInitialProtocolId"
        @close="showGovernanceModal = false"
        @changed="refresh"
        @notify="notify"
      />

      <AgentLensPopover
        v-if="showAgentLens"
        @close="showAgentLens = false"
        @notify="notify"
        @sync-change="(val) => (agentSyncActive = val)"
      />

      <EvidenceDrawer
        v-if="activeEvidenceRef"
        :evidence-ref="activeEvidenceRef"
        :project-id="selectedProjectId"
        @close="activeEvidenceRef = null"
        @open-ref="(r) => (activeEvidenceRef = r)"
        @navigate="(v) => navigateTo(v)"
        @ask-copilot="onAskCopilot"
      />
    </div>
  </LazyMotion>
  </MotionConfig>
</template>
