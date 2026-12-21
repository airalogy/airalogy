import { readFileSync } from "node:fs";
import path from "node:path";
import { nextTick, h, ref } from "vue";
import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import UiSelect from "../src/components/UiSelect.vue";
import { menuIcon, projectSwitcherOptions, useShellNavigation } from "../src/composables/useShellNavigation.js";
import { fetchResearchMetricsApi, fetchWorkFeedApi, type ProjectSummary, type UiBootstrapPayload, type WorkFeedPayload } from "../src/api.js";

vi.mock("../src/api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api.js")>();
  return {
    ...actual,
    fetchWorkFeedApi: vi.fn().mockResolvedValue({
      scope: "project",
      in_progress_runs: [],
      pending_reviews: [],
      active_delegations: [],
      returned_reviews: [],
      counts: { in_progress: 0, pending_reviews: 0, active_delegations: 0 },
    }),
    fetchResearchMetricsApi: vi.fn().mockResolvedValue({
      effective_scope: "window",
      window: { wmrc_total: 0, negative_or_exclusion_records: 0 },
      all_time: { wmrc_total: 0, negative_or_exclusion_records: 0 },
    }),
    invokeCommand: vi.fn().mockResolvedValue({ result: { items: [] } }),
  };
});

import OverviewView from "../src/views/OverviewView.vue";

const SRC_ROOT = path.resolve(import.meta.dirname, "../src");

const SAMPLE_PROJECT: ProjectSummary = {
  project_id: "proj_pisum",
  org_id: "org_demo",
  slug: "pisum-1854",
  name: "Pisum 1854-1856 · Pure-Line Screening",
  description: "Two-year open-field selfing trial.",
  direct_risk_ceiling: "medium",
  visibility: "open",
  created_at: "2026-12-12T10:00:00Z",
};

describe("Sidebar, Breadcrumb & Overview scope hierarchy", () => {
  it("opens a sole AI vendor directly and restores gateway navigation with multiple backends", async () => {
    const gateway = { id: "gateway", plugin_id: "airalogy.ai-gateway", group: "tools" };
    const vendor = { id: "vendor", plugin_id: "vendor", group: "tools" };
    const providers = [
      { plugin_id: vendor.plugin_id, data: { category: "vendor_api" } },
      { plugin_id: "other", data: { category: "sidecar" } },
    ];
    const bootstrapFor = (count: number) => ({
      menus: { project_sidebar: [gateway, vendor] },
      extensions: { "airalogy.ai-gateway/backends": providers.slice(0, count) },
    } as unknown as UiBootstrapPayload);
    const bootstrap = ref(bootstrapFor(1));
    const wrapper = mount({
      setup() {
        const nav = useShellNavigation(bootstrap, ref([]), ref(SAMPLE_PROJECT));
        return () => h("nav", [
          nav.adminIntegrationItems.value.map((item) => item.id).join(","),
          " / ", nav.aiSettingsMenu.value?.id,
        ]);
      },
    });
    expect(wrapper.text()).toBe("vendor,gateway / vendor");
    bootstrap.value = bootstrapFor(2);
    await nextTick();
    expect(wrapper.text()).toBe("gateway,vendor / gateway");
    wrapper.unmount();
  });

  it("preserves a direct integration target on refresh and drops stale settings on navigation", async () => {
    let nav!: ReturnType<typeof useShellNavigation>;
    const original = location.hash;
    const wrapper = mount({
      setup() {
        nav = useShellNavigation(ref(null), ref([]), ref(SAMPLE_PROJECT));
        return () => h("nav");
      },
    });
    try {
      const params = { tab: "integrations", integration: "project_ai" };
      nav.navigateWithParams("admin", params);
      expect(location.hash).toBe("#admin?tab=integrations&integration=project_ai");
      nav.syncActiveViewWithBootstrap();
      expect(nav.deepLinkParams.value).toMatchObject(params);
      nav.navigateTo("agent_chat");
      expect(nav.deepLinkParams.value).toEqual({});
    } finally {
      wrapper.unmount();
      history.replaceState(null, "", original || "/");
    }
  });

  it("keeps Tools out of project menus when the quick launcher is available, even for pinned modules", async () => {
    const bootstrap = ref({
      menus: { project_sidebar: [{ id: "project_tools", label: "Tools", plugin_id: "airalogy.core" }] },
      utilities: { timer: {} },
    } as unknown as UiBootstrapPayload);
    const project = ref({ ...SAMPLE_PROJECT, metadata: { pinned_menu_ids: ["project_tools"] } });
    const wrapper = mount({
      setup() {
        const nav = useShellNavigation(bootstrap, ref([]), project);
        return () => h("nav", nav.sidebarSections.value.flatMap((section) => section.items.map((item) => item.label)));
      },
    });
    expect(wrapper.text()).toBe("");
    project.value.metadata.pinned_menu_ids = [];
    await nextTick();
    expect(wrapper.text()).toBe("");
    bootstrap.value.utilities = {};
    await nextTick();
    expect(wrapper.text()).toBe("Tools");
    wrapper.unmount();
  });

  it("orders workspace navigation above the scoped project switcher and nested project tree", () => {
    const appVue = readFileSync(path.join(SRC_ROOT, "App.vue"), "utf8");
    const template = appVue.slice(appVue.indexOf("<template>"));

    const navProjectsIdx = template.indexOf('data-testid="nav-projects"');
    const dividerIdx = template.indexOf('class="sidebar-scope-divider"');
    const scopeIdx = template.indexOf('data-testid="sidebar-project-scope"');
    const switcherIdx = template.indexOf('test-id="project-select"');
    const projectNavIdx = template.indexOf('data-testid="sidebar-project-nav"');

    expect(navProjectsIdx).toBeGreaterThan(-1);
    expect(dividerIdx).toBeGreaterThan(navProjectsIdx);
    expect(scopeIdx).toBeGreaterThan(dividerIdx);
    expect(switcherIdx).toBeGreaterThan(scopeIdx);
    expect(projectNavIdx).toBeGreaterThan(switcherIdx);

    // Unified "Projects" naming without stray "All Projects" labels in primary chrome
    expect(template).not.toContain(">All Projects<");
    expect(template).not.toContain('title="All Projects"');

    // Breadcrumb preserves Projects / <Project> / <View> hierarchy
    expect(template).toContain('data-testid="topbar-projects-btn"');
    expect(template).toContain('data-testid="topbar-project-overview-btn"');
    expect(template).toContain('data-testid="topbar-current-view"');

    // Switching projects from non-project views uses explicit @change handler
    expect(template).toContain('@change="onSwitchProject"');
  });

  it("keeps project breadcrumb separators visible on tablet/compact widths", () => {
    const appCss = readFileSync(path.join(SRC_ROOT, "styles/app.css"), "utf8");
    expect(appCss).not.toMatch(/@media\s*\(max-width:\s*1080px\)\s*\{[^}]*\.crumb-sep\s*\{/s);
    expect(appCss).toContain(".breadcrumbs.has-project-trail .crumb-org-btn");
    // Sidebar labels with overflow:hidden must not shrink to 0px inside scrolling flex-column .sidebar-nav
    expect(appCss).toMatch(/\.nav-group-label\s*\{[^}]*flex-shrink:\s*0/s);
    expect(appCss).toMatch(/\.sidebar-project-scope\s*\{[^}]*flex-shrink:\s*0/s);
  });

  it("uses a dedicated overview icon instead of the global home icon for project_overview", () => {
    expect(menuIcon("home", "project_overview")).toBe("layout-dashboard");
    expect(menuIcon(undefined, "project_overview")).toBe("layout-dashboard");
    expect(menuIcon("compass", "project_overview")).toBe("compass");
  });

  it("puts the current project first and only annotates names that need disambiguation", () => {
    const other = { ...SAMPLE_PROJECT, name: "Trial", project_id: "p2", slug: "early" };
    const sameMinute = { ...other, project_id: "p3", slug: "late", created_at: "2026-12-12T10:00:59Z" };
    const later = { ...other, project_id: "p4", slug: "next-day", created_at: "2026-12-13T10:00:00Z" };
    const projects = [other, SAMPLE_PROJECT, sameMinute, later];
    const options = projectSwitcherOptions(projects, "p3", false);
    expect(options.map((o) => o.value)).toEqual(["p3", "p2", SAMPLE_PROJECT.project_id, "p4"]);
    expect(options.map((o) => o.subtitle)).toEqual(["late", "early", undefined, expect.stringContaining("Dec")]);
    expect(projects[0]).toBe(other);
    expect(projectSwitcherOptions(projects, "p3", true)[2]?.subtitle).toBe(SAMPLE_PROJECT.slug);
  });

  it("can find a project by its hidden description and switch to it with the keyboard", async () => {
    const options = projectSwitcherOptions([
      { ...SAMPLE_PROJECT, project_id: "p2", name: "Other", description: "Second project" },
      SAMPLE_PROJECT,
    ], "p2");
    const wrapper = mount(UiSelect, {
      attachTo: document.body,
      props: { modelValue: "p2", options, variant: "navigation", testId: "switch", searchable: true },
    });
    const trigger = wrapper.get("button");
    await trigger.trigger("click");
    await flushPromises();
    const menu = document.body.querySelector<HTMLElement>('[data-testid="switch-menu"]')!;
    expect(menu.getAttribute("popover")).toBe("manual");
    expect(menu.textContent).not.toContain(SAMPLE_PROJECT.description);
    expect(menu.querySelector(".ui-select-search-count")).toBeNull();
    const input = menu.querySelector("input")!;
    input.value = "selfing";
    input.dispatchEvent(new Event("input"));
    await nextTick();
    expect(menu.querySelectorAll('[role="option"]')).toHaveLength(1);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await nextTick();
    expect(wrapper.emitted("change")).toEqual([[SAMPLE_PROJECT.project_id]]);
    expect(trigger.attributes("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger.element);
    wrapper.unmount();
  });

  it("renders UiSelect footer slot inside the teleported menu and exposes close()", async () => {
    const onBrowse = vi.fn();
    const wrapper = mount(UiSelect, {
      attachTo: document.body,
      props: {
        modelValue: "p1",
        options: [
          { value: "p1", label: "Project One", subtitle: "First study" },
          { value: "p2", label: "Project Two" },
        ],
        testId: "proj-test",
      },
      slots: {
        footer: ({ close }: { close: () => void }) =>
          h(
            "button",
            {
              type: "button",
              "data-testid": "browse-all-btn",
              onClick: () => {
                close();
                onBrowse();
              },
            },
            "Browse all projects",
          ),
      },
    });

    await wrapper.get('[data-testid="proj-test"]').trigger("click");
    await nextTick();
    const menu = document.body.querySelector('[data-testid="proj-test-menu"]');
    expect(menu).not.toBeNull();
    const opt = menu!.querySelector<HTMLButtonElement>('[data-option-value="p1"]');
    expect(opt?.title).toBe("Project One — First study");

    const footerBtn = menu!.querySelector<HTMLButtonElement>('[data-testid="browse-all-btn"]');
    expect(footerBtn).not.toBeNull();
    footerBtn!.click();
    await nextTick();

    expect(onBrowse).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[data-testid="proj-test-menu"]')).toBeNull();
    wrapper.unmount();
  });

  it("keeps the overview scoped to one project until the user selects the lab", async () => {
    vi.mocked(fetchResearchMetricsApi).mockClear();
    const wrapper = mount(OverviewView, {
      attachTo: document.body,
      props: {
        bootstrap: null,
        project: SAMPLE_PROJECT,
        protocolCount: 2,
        recordCount: 10,
        pendingApprovalCount: 0,
        workspacePendingApprovalCount: 3,
        auditEvents: [],
        busy: false,
      },
    });
    await flushPromises();

    const text = wrapper.text();
    expect(wrapper.get("article").attributes("aria-label")).toBe("Project Overview");
    expect(wrapper.get("h1").text()).toBe(SAMPLE_PROJECT.name);
    expect(wrapper.find('[data-testid="overview-rename-project"]').exists()).toBe(false);
    await wrapper.setProps({ canRename: true });
    await wrapper.get('[data-testid="overview-rename-project"]').trigger("click");
    expect(wrapper.emitted("rename")?.[0]?.[0]).toEqual(SAMPLE_PROJECT);
    expect(text).toContain("All caught up in this project");
    expect(text).not.toMatch(/3 across lab|Include other projects|Co-Pilot|Governance & Sign-off/);
    expect(wrapper.find("input").exists()).toBe(false);
    expect(wrapper.find('[data-testid="overview-work-filter"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="new-project-btn"]').exists()).toBe(false);

    const projectTab = wrapper.get('[data-testid="your-work-scope-project"]');
    const labTab = wrapper.get('[data-testid="your-work-scope-workspace"]');
    expect(projectTab.text()).toBe("This project");
    expect(labTab.text()).toBe("Entire lab");
    expect(projectTab.attributes("aria-selected")).toBe("true");
    expect(labTab.attributes("aria-selected")).toBe("false");
    expect(fetchWorkFeedApi).toHaveBeenLastCalledWith(SAMPLE_PROJECT.project_id, "project");

    await labTab.trigger("click");
    await flushPromises();
    expect(labTab.attributes("aria-selected")).toBe("true");
    expect(fetchWorkFeedApi).toHaveBeenLastCalledWith(SAMPLE_PROJECT.project_id, "workspace");
    expect(wrapper.text()).toContain("All caught up across the lab");

    expect(fetchResearchMetricsApi).not.toHaveBeenCalled();
    expect(wrapper.get("#overview-details").isVisible()).toBe(false);
    await wrapper.get('[data-testid="overview-details-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.get("#overview-details").isVisible()).toBe(true);
    expect(fetchResearchMetricsApi).toHaveBeenCalledWith(SAMPLE_PROJECT.project_id, 7);
    await wrapper.get('[data-testid="project-governance-btn"]').trigger("click");
    expect(wrapper.emitted("openGovernance")).toHaveLength(1);

    wrapper.unmount();

    const emptyWrapper = mount(OverviewView, {
      props: {
        bootstrap: null,
        project: null,
        protocolCount: 0,
        recordCount: 0,
        pendingApprovalCount: 0,
        workspacePendingApprovalCount: 0,
        auditEvents: [],
        busy: false,
      },
    });
    await nextTick();
    expect(emptyWrapper.text()).toContain("Workspace Overview");
    expect(emptyWrapper.find('[data-testid="new-project-btn"]').exists()).toBe(true);
    expect(emptyWrapper.find('[data-testid="overview-your-work"]').exists()).toBe(false);
    emptyWrapper.unmount();
  });

  it("previews returned reviews and drafts first, preserves actions, and resets the feed when changing scope", async () => {
    const project = { project_id: SAMPLE_PROJECT.project_id, project_name: SAMPLE_PROJECT.name, is_current_project: true };
    const date = SAMPLE_PROJECT.created_at;
    const feed: WorkFeedPayload = {
      scope: "project",
      returned_reviews: [{
        ...project, kind: "returned_review", operation_id: "rejected", operation_spec_id: "records.revise",
        actor_id: "author", is_mine: true, decided_by: "reviewer", decided_at: date, decision_note: "Check location",
        summary: "Revise record", created_at: date, deep_link: "#approvals",
      }],
      in_progress_runs: Array.from({ length: 4 }, (_, i) => ({
        ...project, kind: "draft_run", record_id: `rec_${i}`, protocol_id: "sample", protocol_version: "1.0",
        revision: 1, label: `Draft ${i}`, performed_at: null, updated_at: date, deep_link: "#records",
      })),
      pending_reviews: [],
      active_delegations: [],
      recent_projects: [],
      counts: { in_progress: 4, returned_reviews: 1, pending_reviews: 0, actionable_reviews: 0, active_delegations: 0, total_work: 5 },
    };
    vi.mocked(fetchWorkFeedApi).mockResolvedValueOnce(feed);
    const wrapper = mount(OverviewView, {
      props: {
        bootstrap: null, project: SAMPLE_PROJECT, protocolCount: 1, recordCount: 4, pendingApprovalCount: 0,
        auditEvents: [], busy: false,
        protocols: [{
          protocol_id: "sample", version: "1.0", ir_digest: "digest", title: "Study", csv_compatible: true,
          published_by: "author", created_at: date,
        }],
      },
    });
    await flushPromises();
    const work = wrapper.get('[data-testid="overview-your-work"]');
    const returned = work.get('[data-testid="your-work-returned-row"]');
    expect(returned.text()).toContain("Check location");
    expect(work.findAll("li")).toHaveLength(4);
    expect(wrapper.findAll(".btn-primary, .btn-braun")).toHaveLength(1);
    await returned.get("button").trigger("click");
    expect(wrapper.emitted("openApprovals")).toEqual([["rejected"]]);
    await work.get('[data-testid="overview-more-work"]').trigger("click");
    expect(work.findAll("li")).toHaveLength(5);
    await work.findAll("li")[1]!.get("button").trigger("click");
    expect(wrapper.emitted("navigateDeep")).toEqual([["project_records", {
      project: SAMPLE_PROJECT.project_id, protocol: "sample", record: "rec_0", mode: "focus",
    }]]);
    await work.get('[data-testid="your-work-scope-workspace"]').trigger("click");
    await flushPromises();
    expect(work.findAll("li")).toHaveLength(0);
    expect(work.find('[data-testid="overview-work-filter"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Guide · Study"]').trigger("click");
    await wrapper.get(".protocol-actions button").trigger("click");
    expect(wrapper.emitted("openProtocol")).toEqual([["sample", "notebook"], ["sample", "run"]]);
    wrapper.unmount();
  });

  it("humanizes internal IDs, snake_case field keys, and approval summaries in Scientist View", async () => {
    const {
      humanizeActor,
      humanizeApprovalSummary,
      humanizeEscalationReason,
      humanizeFieldLabel,
      humanizeRecordLabel,
    } = await import("../src/utils/humanize.js");
    expect(humanizeActor("usr_01m9vq4ve9146cgv1rc0yh4bs7", false)).toBe("Member #4bs7");
    expect(humanizeActor("voucher:tok_abc1234567", false)).toBe("External Pass");
    expect(humanizeActor("usr_01m9vq4ve9146cgv1rc0yh4bs7", true)).toBe("usr_01m9vq4ve9146cgv1rc0yh4bs7");
    expect(humanizeFieldLabel("harvest_batch_code", false)).toBe("Harvest Batch Code");
    expect(humanizeFieldLabel("needs_1857_retest", false)).toBe("Needs 1857 Retest");
    expect(humanizeFieldLabel("工作台晨温 (°R)", false)).toBe("工作台晨温 (°R)");
    expect(humanizeFieldLabel("harvest_batch_code", true)).toBe("harvest_batch_code");
    expect(humanizeRecordLabel("rec_01m9ygggtfvcsxw95j81sn821b", false)).toBe("Run #sn821b");
    expect(humanizeApprovalSummary("Direct execution: org.create_project", false)).toBe("Create Project");
    expect(humanizeApprovalSummary("Verified auto-commit: finance.submit", false)).toBe("Submit Expense");
    expect(humanizeApprovalSummary("Revise rec_01m9ygggtfvcsxw95j81sn821b to rev 2", false)).toBe(
      "Revise Run #sn821b to rev 2",
    );
    expect(humanizeApprovalSummary("op_01m9ygggtfvcsxw95j81sn821b snp_01m9ygggtfvcsxw95j81sn821b", false)).toBe(
      "Request #821b Snapshot #821b",
    );
    expect(
      humanizeApprovalSummary("Publish smoke.pcr-qc@1.0.0 (static compile passed, zero exec)", false),
    ).toBe("Publish smoke.pcr-qc@1.0.0");
    expect(humanizeEscalationReason("risk_exceeds_ceiling:high>medium", false)).toBe(
      "Exceeds project auto-save threshold (High Impact > Standard Review)",
    );
  });
});
