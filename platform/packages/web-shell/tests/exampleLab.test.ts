import { mount } from "@vue/test-utils";
import { expect, it } from "vitest";
import ProjectsView from "../src/views/ProjectsView.vue";

it("opens the right example project's notes only while Knowledge is enabled", async () => {
  const projects = ["02", "01"].map((name) => ({
    project_id: name, org_id: "lab", name, slug: name, created_at: "", description: "",
    direct_risk_ceiling: "medium",
  }));
  const wrapper = mount(ProjectsView, { props: {
    projects, selectedProjectId: "02", organizationName: "Example", exampleIntro: "Start here",
    knowledgeAvailable: true,
  } });
  try {
    expect(wrapper.text()).toContain("Start here");
    expect(wrapper.findAll("article")[0]!.text()).toContain("01");
    await wrapper.get('[title="Open Knowledge in 01"]').trigger("click");
    expect(wrapper.emitted("select")).toEqual([["01", "project_knowledge"]]);
    await wrapper.setProps({ knowledgeAvailable: false });
    expect(wrapper.find('[title="Open Knowledge in 01"]').exists()).toBe(false);
    await wrapper.setProps({ exampleIntro: "" });
    expect(wrapper.find('[data-testid="projects-search-input"]').exists()).toBe(true);
  } finally {
    wrapper.unmount();
  }
});
