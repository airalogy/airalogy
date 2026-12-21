import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import LabDirectoryView from "../src/views/LabDirectoryView.vue";
import { setExpectedOrganization, type LabPreview } from "../src/api.js";

const project = (n: number) => ({
  project_id: "p" + n, name: "Experiment " + n, slug: "exp" + n, protocol_count: 1, record_count: 5,
});
const admin: LabPreview = {
  id: "a", name: "Plant Lab", slug: "north", role: "admin", member_name: "Alex Li", member_count: 3,
  projects: [1, 2, 3, 4].map(project),
};
const guest: LabPreview = {
  id: "b", name: "Plant Lab", slug: "south", role: "viewer", member_name: null, member_count: 5, projects: [],
};
const setup = () => mount(LabDirectoryView, { props: { currentId: "b" } });
afterEach(() => {
  setExpectedOrganization();
  vi.unstubAllGlobals();
});

it("previews several labs without a switch, filters by project and limits management to admins", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ items: [admin, guest] }));
  vi.stubGlobal("fetch", fetcher);
  setExpectedOrganization("b");
  const page = setup();
  try {
    await flushPromises();
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/orgs/directory");
    expect(fetcher.mock.calls[0]?.[1].headers.get("X-Airalogy-Org")).toBe("b");
    const [current, other] = page.findAll("article");
    expect(current!.text()).toContain("Current lab");
    expect(current!.text()).toContain("south");
    expect(current!.text()).toContain("No projects");
    expect(current!.find(".member-link").exists()).toBe(false);
    expect(current!.findAll(".lab-actions button")).toHaveLength(1);
    expect(other!.text()).toContain("Alex Li");
    expect(other!.text()).toContain("north");
    await other!.get(".identity").trigger("click");
    expect(other!.findAll(".project-link")).toHaveLength(3);
    await other!.get(".more").trigger("click");
    expect(other!.findAll(".project-link")).toHaveLength(4);
    await other!.get(".identity").trigger("click");
    await page.get('[data-testid="labs-search"]').setValue("experiment 4");
    expect(page.findAll("article")).toHaveLength(1);
    expect(page.get(".project-link").text()).toContain("Experiment 4");
    expect(page.emitted("open")).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
    await page.get(".project-link").trigger("click");
    await page.get(".member-link").trigger("click");
    await page.get(".lab-actions button").trigger("click");
    expect(page.emitted("open")).toEqual([
      ["a", { view: "project_overview", project: "p4" }],
      ["a", { view: "admin", tab: "members" }],
      ["a", { view: "admin", tab: "overview" }],
    ]);
    await page.get('[data-testid="labs-search"]').setValue("nothing");
    expect(page.text()).toContain("No matching labs");
    await page.get(".empty button").trigger("click");
    await page.get('[data-testid="labs-filter-admin"]').trigger("click");
    expect(page.findAll("article")).toHaveLength(1);
    expect(page.text()).toContain("north");
    await page.get('[data-testid="directory-new-lab"]').trigger("click");
    expect(page.emitted("create")).toHaveLength(1);
    await page.setProps({ busy: true });
    expect(page.get(".member-link").attributes("disabled")).toBeDefined();
  } finally { page.unmount(); }
});

it("drops stale previews when a refresh fails and retries in place", async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ items: [guest, admin] }))
    .mockResolvedValueOnce(Response.json({}, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ items: [guest] }));
  vi.stubGlobal("fetch", fetcher);
  const page = setup();
  try {
    await flushPromises();
    await page.get('[data-testid="labs-refresh"]').trigger("click");
    await flushPromises();
    expect(page.find("article").exists()).toBe(false);
    await page.get('[role="alert"] button').trigger("click");
    await flushPromises();
    expect(page.findAll("article")).toHaveLength(1);
    expect(page.text()).not.toContain("Alex Li");
  } finally { page.unmount(); }
});
