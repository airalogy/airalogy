import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import RenameProjectModal from "../src/components/RenameProjectModal.vue";
import ProjectsView from "../src/views/ProjectsView.vue";
import type { ProjectSummary } from "../src/api.js";

const SAMPLE_PROJECTS: ProjectSummary[] = [
  {
    project_id: "proj_magpie",
    org_id: "org_demo",
    slug: "magpie-demo",
    name: "Magpie Demo Project",
    description: "Live fermentation analysis routed through Magpie gateway",
    direct_risk_ceiling: "medium",
    created_at: "2026-12-12T10:00:00Z",
    protocol_count: 3,
    record_count: 12,
    secret_count: 3,
    last_activity_at: "2026-12-12T18:00:00Z",
  },
  {
    project_id: "proj_newapi",
    org_id: "org_demo",
    slug: "newapi-demo",
    name: "New API Live Demo",
    description: "Multi-provider gateway evaluation project",
    direct_risk_ceiling: "low",
    created_at: "2026-12-12T11:00:00Z",
    protocol_count: 1,
    record_count: 4,
    secret_count: 3,
    last_activity_at: "2026-12-12T17:30:00Z",
  },
  {
    project_id: "proj_empty",
    org_id: "org_demo",
    slug: "scratch-bench",
    name: "Scratch Bench",
    description: "",
    direct_risk_ceiling: "low",
    created_at: "2026-12-12T09:00:00Z",
    protocol_count: 0,
    record_count: 0,
    secret_count: 0,
    last_activity_at: "2026-12-12T09:00:00Z",
  },
];

describe("ProjectsView (Projects Directory)", () => {
  it("lists all organization projects with counts, current indicator, search filter, and quick navigation", async () => {
    const wrapper = mount(ProjectsView, {
      props: {
        organizationName: "Demo Research Lab",
        projects: SAMPLE_PROJECTS,
        selectedProjectId: "proj_magpie",
      },
    });

    expect(wrapper.get("h1").text().trim()).toBe("Projects");
    expect(wrapper.get('[data-testid="projects-directory-view"]').text()).toContain("All projects in Demo Research Lab");
    expect(wrapper.get('[data-testid="projects-directory-view"]').text()).not.toContain("Research workspaces");
    expect(wrapper.get('[data-testid="projects-new-btn"]').text().trim()).toBe("New Project");
    expect(wrapper.findAll(".proj-card").length).toBe(3);

    // Current project badge marks only the active project
    const currentBadges = wrapper.findAll('[data-testid="project-current-badge"]');
    expect(currentBadges.length).toBe(1);
    expect(wrapper.get('[data-testid="project-card-magpie-demo"]').text()).toContain("3 protocols");
    expect(wrapper.get('[data-testid="project-card-magpie-demo"]').text()).toContain("12 records");
    expect(wrapper.get('[data-testid="project-card-magpie-demo"]').text()).toContain("3 secrets");

    // Live search filters down cleanly
    const search = wrapper.get('[data-testid="projects-search-input"]');
    await search.setValue("newapi");
    expect(wrapper.findAll(".proj-card").length).toBe(1);
    expect(wrapper.find('[data-testid="project-card-newapi-demo"]').exists()).toBe(true);

    // Clicking open emits select(projectId, 'project_overview')
    await wrapper.get('[data-testid="open-project-newapi-demo"]').trigger("click");
    expect(wrapper.emitted("select")?.[0]).toEqual(["proj_newapi", "project_overview"]);

    // Clicking protocols chip emits select(projectId, 'project_protocols')
    const protoBtn = wrapper
      .get('[data-testid="project-card-newapi-demo"]')
      .findAll("button.proj-metric-chip")[0]!;
    await protoBtn.trigger("click");
    expect(wrapper.emitted("select")?.[1]).toEqual(["proj_newapi", "project_protocols"]);

    wrapper.unmount();
  });

  it("renames a manageable project without selecting it and hides actions in read-only mode", async () => {
    const wrapper = mount(ProjectsView, {
      props: {
        organizationName: "Demo Research Lab",
        projects: SAMPLE_PROJECTS,
        selectedProjectId: "proj_magpie",
        canRename: (project: ProjectSummary) => project.project_id === "proj_newapi",
      },
    });
    expect(wrapper.findAll('[data-testid^="rename-project-"]')).toHaveLength(1);
    await wrapper.get('[data-testid="rename-project-newapi-demo"]').trigger("click");
    expect(wrapper.emitted("rename")?.[0]?.[0]).toEqual(SAMPLE_PROJECTS[1]);
    expect(wrapper.emitted("select")).toBeUndefined();
    await wrapper.setProps({ readOnly: true });
    expect(wrapper.find('[data-testid^="rename-project-"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("renders helpful empty state when organization has zero projects", () => {
    const wrapper = mount(ProjectsView, {
      props: {
        organizationName: "Fresh Lab",
        projects: [],
        selectedProjectId: "",
      },
    });
    expect(wrapper.find('[data-testid="projects-empty-state"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("No projects in Fresh Lab yet");
    wrapper.unmount();
  });
});

describe("RenameProjectModal", () => {
  it("selects the current title, validates it, and preserves the draft for a name-only retry", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { message: "Permission changed" } }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ project_id: "proj_magpie", name: "豌豆实验" }));
    vi.stubGlobal("fetch", request);
    const project = SAMPLE_PROJECTS[0]!;
    const wrapper = mount(RenameProjectModal, {
      attachTo: document.body,
      props: { project, origin: null },
      global: { stubs: { OriginModal: { template: "<div><slot /></div>" } } },
    });
    try {
      await flushPromises();
      const input = wrapper.get("input");
      const submit = wrapper.get('[data-testid="rename-project-submit"]');
      expect(document.activeElement).toBe(input.element);
      expect(input.element.value).toBe(project.name);
      expect(input.element.selectionStart).toBe(0);
      expect(input.element.selectionEnd).toBe(project.name.length);
      for (const invalid of [project.name, "   ", "豆".repeat(201)]) {
        await input.setValue(invalid);
        expect(submit.attributes("disabled")).toBeDefined();
        await wrapper.get("form").trigger("submit");
      }
      expect(request).not.toHaveBeenCalled();
      await input.setValue("  豌豆实验  ");
      expect(submit.attributes("disabled")).toBeUndefined();
      await wrapper.get("form").trigger("submit");
      await flushPromises();
      expect(wrapper.text()).toContain("Permission changed");
      expect(wrapper.emitted("renamed")).toBeUndefined();
      expect(input.element.value).toBe("  豌豆实验  ");
      await wrapper.get("form").trigger("submit");
      await flushPromises();
      expect(request).toHaveBeenLastCalledWith("/api/orgs/org_demo/projects/proj_magpie", expect.objectContaining({
        method: "PATCH", body: JSON.stringify({ name: "豌豆实验" }),
      }));
      expect(wrapper.emitted("renamed")).toEqual([["proj_magpie", "豌豆实验"]]);
    } finally {
      wrapper.unmount();
      vi.unstubAllGlobals();
    }
  });
});
