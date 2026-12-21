import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from "vue";
import type { LanguageContext } from "@airalogy/plugin-sdk-web";
import type { ProjectSummary, UiBootstrapPayload, WorkspaceProfilePreset } from "../api.js";
import type { UiSelectOption } from "../components/UiSelect.vue";
import { humanizeDateTime, showTechDetails } from "../utils/humanize.js";
import { worldWindow } from "../world.js";

export function viewToHash(viewId: string): string {
  const slug = viewId.replace(/^project_/, "").replace(/_/g, "-");
  return `#${slug}`;
}

export interface SidebarSection {
  key: string;
  label: string;
  items: UiBootstrapPayload["menus"]["project_sidebar"];
  collapsible?: boolean;
}

const EXPANDED_GROUPS_KEY = "airalogy.sidebarExpandedGroups";

export function singleAiVendorId(extensions: UiBootstrapPayload["extensions"]) {
  const providers = extensions?.["airalogy.ai-gateway/backends"];
  return providers?.length === 1 && providers[0]?.data.category === "vendor_api"
    ? providers[0].plugin_id
    : undefined;
}

function readExpandedGroups(): Record<string, boolean> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(EXPANDED_GROUPS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function writeExpandedGroups(next: Record<string, boolean>): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(EXPANDED_GROUPS_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage errors in private mode / tests
  }
}

export type LabDestination =
  | { view: "projects" }
  | { view: "admin"; tab: "overview" | "members" }
  | { view: "project_overview"; project: string };

export interface ShellDeepLinkParams {
  project?: string;
  protocol?: string;
  version?: string;
  record?: string;
  at?: string;
  resource?: string;
  mode?: string;
  tab?: string;
  integration?: string;
  pass?: string;
  agentSync?: boolean;
}

export { extractAndScrubPassFromHash } from "../utils/inviteLink.js";

export function parseHashDeepLink(rawHash: string): {
  slug: string;
  params: ShellDeepLinkParams;
} {
  const withoutHash = rawHash.replace(/^#\/?/, "").trim();
  const qIdx = withoutHash.indexOf("?");
  const slug = (qIdx === -1 ? withoutHash : withoutHash.slice(0, qIdx)).trim().toLowerCase();
  const query = qIdx === -1 ? "" : withoutHash.slice(qIdx + 1);
  const sp = new URLSearchParams(query);
  const tab = sp.get("tab") ?? undefined;
  const integration = sp.get("integration") ?? undefined;
  const pass = sp.get("pass") ?? undefined;
  return {
    slug,
    params: {
      project: sp.get("project") ?? undefined,
      protocol: sp.get("protocol") ?? undefined,
      version: sp.get("version") ?? undefined,
      record: sp.get("record") ?? undefined,
      resource: sp.get("resource") ?? undefined,
      at: sp.get("at") ?? undefined,
      mode: sp.get("mode") ?? undefined,
      ...(tab ? { tab } : {}),
      ...(integration ? { integration } : {}),
      ...(pass ? { pass } : {}),
      agentSync: sp.get("agent_sync") === "1" || sp.get("agent_sync") === "true",
    },
  };
}

export function menuIcon(iconName?: string, id?: string): string {
  if (id === "project_overview" && (!iconName || iconName === "home")) {
    return "layout-dashboard";
  }
  if (iconName) return iconName;
  if (id === "project_protocols") return "file-code";
  if (id === "project_records") return "table";
  if (id === "project_tools") return "wrench";
  return "puzzle";
}

export const WORKSPACE_PROFILE_OPTIONS: UiSelectOption[] = [
  {
    value: "wet_lab",
    label: "Smart Wet-Lab (Default)",
    subtitle: "Core research + inventory & instruments; modules with data stay visible",
  },
  {
    value: "academic_minimal",
    label: "Academic Minimal",
    subtitle: "6 focused research views; auxiliary lab modules tucked away until needed",
  },
  {
    value: "enterprise_rd",
    label: "Enterprise R&D",
    subtitle: "Research, inventory, instruments, meetings, finance, and workflows visible",
  },
  {
    value: "full",
    label: "Full Platform",
    subtitle: "Expand every enabled research and lab operations module",
  },
];

const ACADEMIC_MINIMAL_IDS = new Set([
  "project_overview",
  "project_protocols",
  "project_records",
  "project_timeline",
  "project_analysis",
  "project_knowledge",
]);

const WET_LAB_EXTRA_IDS = new Set(["project_inventory", "project_measure"]);

export function resolveProjectWorkspaceProfile(project: ProjectSummary | null | undefined): WorkspaceProfilePreset {
  const raw = project?.metadata?.workspace_profile;
  if (raw === "academic_minimal" || raw === "wet_lab" || raw === "enterprise_rd" || raw === "full") {
    return raw;
  }
  return "wet_lab";
}

export function projectSwitcherOptions(
  projects: ProjectSummary[],
  currentId?: string,
  technical = showTechDetails.value,
): UiSelectOption[] {
  const names = new Set<string>();
  const duplicates = new Set<string>();
  const times = new Set<string>();
  const collisions = new Set<string>();
  const entries = projects.map((project) => {
    const created = humanizeDateTime(project.created_at);
    const key = JSON.stringify([project.name, created]);
    if (names.has(project.name)) duplicates.add(project.name);
    if (times.has(key)) collisions.add(key);
    names.add(project.name);
    times.add(key);
    return { project, created, key };
  });

  const options = entries.map(({ project, created, key }) => {
    // Same-name projects can be created within a single minute.
    const subtitle = duplicates.has(project.name) ? created || project.slug : undefined;
    return {
      value: project.project_id,
      label: project.name,
      subtitle: technical || collisions.has(key) ? project.slug : subtitle,
      keywords: [project.slug, project.description, created].join(" "),
    };
  });
  const selected = options.findIndex((option) => option.value === currentId);
  if (selected > 0) options.unshift(...options.splice(selected, 1));
  return options;
}

export function useShellNavigation(
  bootstrap: Ref<UiBootstrapPayload | null>,
  projects: Ref<ProjectSummary[]>,
  selectedProject?: Ref<ProjectSummary | null>,
  activePulseMenuIds?: Ref<ReadonlySet<string>>,
  language?: Ref<LanguageContext>,
) {
  const viewportWidth = ref(typeof window !== "undefined" ? window.innerWidth : 1280);
  function syncViewportWidth() {
    if (typeof window !== "undefined") viewportWidth.value = window.innerWidth;
  }

  const isMobileViewport = computed(() => viewportWidth.value > 0 && viewportWidth.value <= 760);
  const isCompactViewport = computed(() => viewportWidth.value > 760 && viewportWidth.value <= (worldWindow ? 880 : 1120));
  const userSidebarOverride = ref<boolean | null>(null);
  const mobileDrawerOpen = ref(false);

  const sidebarCollapsed = computed({
    get: () => {
      if (isMobileViewport.value) return false;
      if (userSidebarOverride.value !== null) return userSidebarOverride.value;
      return isCompactViewport.value;
    },
    set: (val: boolean) => {
      userSidebarOverride.value = val;
    },
  });

  watch(isMobileViewport, (mobile) => {
    if (!mobile) mobileDrawerOpen.value = false;
  });
  watch(isCompactViewport, () => {
    userSidebarOverride.value = null;
  });

  const activeView = ref<string>("project_overview");
  const deepLinkParams = ref<ShellDeepLinkParams>({});
  const navResetSeq = ref(0);
  const viewTransitionName = ref<"view-forward" | "view-back">("view-forward");

  const projectSelectOptions = computed(() =>
    projectSwitcherOptions(projects.value.map(project => ({
      ...project,
      name: language?.value.display("project", project.name) ?? project.name,
      description: project.name + " " + project.description,
    })), selectedProject?.value?.project_id),
  );

  const expandedSidebarGroups = ref<Record<string, boolean>>(readExpandedGroups());

  const CORE_MENU_IDS = new Set([
    "project_overview",
    "project_protocols",
    "project_records",
    "project_history",
  ]);
  const ADMIN_INTEGRATION_GROUPS = new Set(["tools", "migration"]);

  function isAdminIntegrationItem(item: UiBootstrapPayload["menus"]["project_sidebar"][number]): boolean {
    if (CORE_MENU_IDS.has(item.id) || item.plugin_id === "airalogy.core") return false;
    const g = (item.group ?? "").toLowerCase();
    return ADMIN_INTEGRATION_GROUPS.has(g);
  }

  const DEFAULT_PRIMARY_PROJECT_CAP = 7;

  // The launcher owns the Tools entry. Keep the full-page link if utilities are unavailable.
  const projectMenus = computed(() => {
    const menus = (bootstrap.value?.menus.project_sidebar ?? []).map(m =>
      m.label_zh && language?.value.preferences.ui === "zh-CN" ? { ...m, label:m.label_zh } : m);
    const world = bootstrap.value?.world;
    if (world) return menus.filter((item) => CORE_MENU_IDS.has(item.id) || world.pages.includes(item.id));
    return Object.keys(bootstrap.value?.utilities ?? {}).length
      ? menus.filter((item) => item.id !== "project_tools")
      : menus;
  });

  function isPrimaryByProfile(item: UiBootstrapPayload["menus"]["project_sidebar"][number]): boolean {
    if (CORE_MENU_IDS.has(item.id)) return true;
    const proj = selectedProject?.value;
    const profile = resolveProjectWorkspaceProfile(proj);
    const pinned = new Set(proj?.metadata?.pinned_menu_ids ?? []);
    if (pinned.has(item.id)) return true;
    const g = (item.group ?? "").toLowerCase();
    if (profile === "full") {
      return g === "core" || g === "research" || g === "collaboration" || g === "instruments";
    }
    if (profile === "enterprise_rd") {
      return (
        ACADEMIC_MINIMAL_IDS.has(item.id) ||
        g === "research" ||
        g === "collaboration" ||
        g === "instruments"
      );
    }
    return false;
  }

  const primaryProjectIdSet = computed<Set<string>>(() => {
    const menus = projectMenus.value.filter(
      (item) => !isAdminIntegrationItem(item),
    );
    const proj = selectedProject?.value;
    const profile = resolveProjectWorkspaceProfile(proj);
    const pinned = new Set(proj?.metadata?.pinned_menu_ids ?? []);
    const activePulse = activePulseMenuIds?.value ?? new Set<string>();

    if (profile === "full" || profile === "enterprise_rd") {
      return new Set(menus.filter((item) => isPrimaryByProfile(item)).map((item) => item.id));
    }

    // Focused chunk budget (design.md §8.1, <= 7 peer project items by default)
    const chosen = new Set<string>();
    const addIfRoom = (id: string, force = false) => {
      if (chosen.has(id)) return;
      if (!force && chosen.size >= DEFAULT_PRIMARY_PROJECT_CAP) return;
      if (menus.some((m) => m.id === id)) chosen.add(id);
    };

    for (const id of CORE_MENU_IDS) addIfRoom(id, true);
    for (const id of pinned) addIfRoom(id, true);

    const preferredIds =
      profile === "academic_minimal"
        ? ACADEMIC_MINIMAL_IDS
        : new Set([...ACADEMIC_MINIMAL_IDS, ...WET_LAB_EXTRA_IDS]);

    // First promote preferred modules that already have data, then remaining preferred modules, then other active modules
    for (const item of menus) {
      if (preferredIds.has(item.id) && activePulse.has(item.id)) addIfRoom(item.id);
    }
    for (const item of menus) {
      if (preferredIds.has(item.id)) addIfRoom(item.id);
    }
    for (const item of menus) {
      if (activePulse.has(item.id)) addIfRoom(item.id);
    }
    return chosen;
  });

  const coreProjectItems = computed<UiBootstrapPayload["menus"]["project_sidebar"]>(() => {
    const menus = projectMenus.value;
    return menus.filter((item) => !isAdminIntegrationItem(item) && primaryProjectIdSet.value.has(item.id));
  });

  const adminIntegrationItems = computed<UiBootstrapPayload["menus"]["project_sidebar"]>(() => {
    const menus = bootstrap.value?.menus.project_sidebar ?? [];
    const integrations = menus.filter(isAdminIntegrationItem);
    const vendorId = singleAiVendorId(bootstrap.value?.extensions);
    const vendor = vendorId && integrations.find((item) => item.plugin_id === vendorId);
    return vendor ? [vendor, ...integrations.filter((item) => item !== vendor)] : integrations;
  });

  const aiSettingsMenu = computed(() => {
    const menus = adminIntegrationItems.value;
    if (menus[0] && menus[0].plugin_id === singleAiVendorId(bootstrap.value?.extensions)) return menus[0];
    return menus.find((item) => item.plugin_id === "airalogy.ai-gateway");
  });

  const extensionSidebarSections = computed<SidebarSection[]>(() => {
    const menus = projectMenus.value;
    const secondary: typeof menus = [];
    for (const item of menus) {
      if (isAdminIntegrationItem(item) || primaryProjectIdSet.value.has(item.id)) continue;
      secondary.push(item);
    }
    const sections: SidebarSection[] = [];
    if (secondary.length) {
      sections.push({ key: "more_modules", label: "More Modules", items: secondary, collapsible: true });
    }
    return sections;
  });

  const sidebarSections = computed<SidebarSection[]>(() => {
    const sections: SidebarSection[] = [];
    if (coreProjectItems.value.length) {
      sections.push({ key: "core", label: "Project", items: coreProjectItems.value, collapsible: false });
    }
    return [...sections, ...extensionSidebarSections.value];
  });

  function isSidebarGroupExpanded(key: string): boolean {
    if (expandedSidebarGroups.value[key]) return true;
    const sec = extensionSidebarSections.value.find((s) => s.key === key);
    return Boolean(sec?.items.some((item) => item.id === activeView.value));
  }

  function toggleSidebarGroup(key: string): void {
    const next = {
      ...expandedSidebarGroups.value,
      [key]: !isSidebarGroupExpanded(key),
    };
    expandedSidebarGroups.value = next;
    writeExpandedGroups(next);
  }

  watch(activeView, (viewId) => {
    for (const sec of extensionSidebarSections.value) {
      if (sec.items.some((item) => item.id === viewId) && !expandedSidebarGroups.value[sec.key]) {
        const next = { ...expandedSidebarGroups.value, [sec.key]: true };
        expandedSidebarGroups.value = next;
        writeExpandedGroups(next);
      }
    }
  });

  const orderedViewIds = computed(() => [
    "labs",
    "projects",
    "agent_chat",
    ...(bootstrap.value?.menus.project_sidebar.map((m) => m.id) ?? ["project_overview"]),
    "project_tools",
    "approvals",
    "admin",
    "account",
    "tokens",
    "plugins",
  ]);

  function hashToViewId(rawHash: string): string | null {
    const { slug: clean } = parseHashDeepLink(rawHash);
    if (!clean) return null;
    if (clean === "chat" || clean === "agent-chat" || clean === "copilot") {
      return "agent_chat";
    }
    if (clean === "admin" || clean === "settings" || clean === "org-admin" || clean === "organization") {
      return "admin";
    }
    if (clean === "tools" || clean === "bench-tools" || clean === "project_tools") {
      return "project_tools";
    }
    if (clean === "account" || clean === "personal" || clean === "profile" || clean === "preferences") {
      return "account";
    }
    for (const id of orderedViewIds.value) {
      const slug = id.replace(/^project_/, "").replace(/_/g, "-").toLowerCase();
      if (clean === slug || clean === id.toLowerCase()) return id;
    }
    return null;
  }

  function buildHashWithParams(viewId: string, params?: ShellDeepLinkParams): string {
    if(bootstrap.value?.world && !params?.project && selectedProject?.value)params={...params,project:selectedProject.value.project_id};
    const base = viewToHash(viewId);
    if (!params) return base;
    const sp = new URLSearchParams();
    if (params.project) sp.set("project", params.project);
    if (params.protocol) sp.set("protocol", params.protocol);
    if (params.version) sp.set("version", params.version);
    if (params.record) sp.set("record", params.record);
    if (params.mode) sp.set("mode", params.mode);
    if (params.resource) sp.set("resource", params.resource);
    if (viewId === "project_history" && params.at) sp.set("at", params.at);
    if (viewId === "admin" && params.tab) {
      sp.set("tab", params.tab);
      if (params.tab === "integrations" && params.integration) sp.set("integration", params.integration);
    }
    if (viewId === "project_tools" && params.tab === "history") sp.set("tab", params.tab);
    const qs = sp.toString();
    return qs ? `${base}?${qs}` : base;
  }

  function navigateWithParams(nextView: string, params: ShellDeepLinkParams = {}, syncHash = true) {
    mobileDrawerOpen.value = false;
    deepLinkParams.value = { ...params };
    if (nextView !== activeView.value) {
      const order = orderedViewIds.value;
      const prevIdx = order.indexOf(activeView.value);
      const nextIdx = order.indexOf(nextView);
      viewTransitionName.value = nextIdx >= prevIdx ? "view-forward" : "view-back";
      activeView.value = nextView;
    }
    if (typeof window !== "undefined") {
      if (typeof window.scrollTo === "function") {
        window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      }
      if (syncHash) {
        const targetHash = buildHashWithParams(nextView, params);
        if (window.location.hash !== targetHash) {
          if (worldWindow) window.history.replaceState(null, "", targetHash);
          else window.history.pushState(null, "", targetHash);
        }
      }
    }
  }

  function navigateTo(nextView: string, syncHash = true) {
    mobileDrawerOpen.value = false;
    if (nextView === activeView.value) {
      navResetSeq.value += 1;
      return;
    }
    if (syncHash) deepLinkParams.value = {};
    const order = orderedViewIds.value;
    const prevIdx = order.indexOf(activeView.value);
    const nextIdx = order.indexOf(nextView);
    viewTransitionName.value = nextIdx >= prevIdx ? "view-forward" : "view-back";
    activeView.value = nextView;
    if (typeof window !== "undefined") {
      if (typeof window.scrollTo === "function") {
        window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      }
      if (syncHash) {
        const targetHash = buildHashWithParams(nextView);
        if (window.location.hash !== targetHash) {
          if (worldWindow) window.history.replaceState(null, "", targetHash);
          else window.history.pushState(null, "", targetHash);
        }
      }
    }
  }

  function onWindowHashChange() {
    if (typeof window === "undefined") return;
    const parsed = parseHashDeepLink(window.location.hash);
    deepLinkParams.value = parsed.params;
    const matched = hashToViewId(window.location.hash);
    if (matched && matched !== activeView.value) {
      navigateTo(matched, false);
    }
  }

  function syncActiveViewWithBootstrap() {
    const validViews = new Set(orderedViewIds.value);
    if (typeof window !== "undefined" && window.location.hash) {
      deepLinkParams.value = parseHashDeepLink(window.location.hash).params;
      const fromHash = hashToViewId(window.location.hash);
      if (fromHash && validViews.has(fromHash)) {
        activeView.value = fromHash;
      }
    }
    if (!validViews.has(activeView.value)) {
      navigateTo("project_overview");
    } else if (typeof window !== "undefined" && !window.location.hash) {
      window.history.replaceState(null, "", viewToHash(activeView.value));
    }
  }

  onMounted(() => {
    if (typeof window !== "undefined") {
      window.addEventListener("resize", syncViewportWidth);
      window.addEventListener("hashchange", onWindowHashChange);
    }
  });
  onBeforeUnmount(() => {
    if (typeof window !== "undefined") {
      window.removeEventListener("resize", syncViewportWidth);
      window.removeEventListener("hashchange", onWindowHashChange);
    }
  });

  return {
    activeView,
    buildHashWithParams,
    adminIntegrationItems,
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
    sidebarSections,
    syncActiveViewWithBootstrap,
    toggleSidebarGroup,
    viewTransitionName,
  };
}
