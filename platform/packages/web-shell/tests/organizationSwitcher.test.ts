import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import OrganizationSwitcher from "../src/components/OrganizationSwitcher.vue";
import { setExpectedOrganization } from "../src/api.js";

const home = { id: "a", name: "Plant Lab", slug: "home", role: "admin" };
const other = { id: "b", name: "Plant Lab", slug: "partner", role: "researcher" };

function mountSwitcher() {
  return mount(OrganizationSwitcher, {
    attachTo: document.body,
    props: { organization: home, role: "admin", memberships: [home] },
    global: { stubs: { OriginModal: { props: ["open"], template: '<div v-if="open"><slot /></div>' } } },
  });
}

afterEach(() => {
  setExpectedOrganization();
  vi.unstubAllGlobals();
});

describe("Lab switcher", () => {
  it("keeps the directory route on rejection and forwards the destination only after a successful switch", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { message: "Access revoked" } }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ org_id: "b" }));
    vi.stubGlobal("fetch", fetcher);
    const wrapper = mountSwitcher();
    try {
      await wrapper.vm.enterLab("b", "#admin?tab=members");
      expect(wrapper.emitted("changed")).toBeUndefined();
      expect(wrapper.emitted("error")).toEqual([["Access revoked"]]);
      await wrapper.vm.enterLab("b", "#overview?project=p4");
      expect(wrapper.emitted("changed")).toEqual([["b", "#overview?project=p4"]]);
    } finally { wrapper.unmount(); }
  });

  it("opens the lab directory from the footer without posting a switch", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ items: [home, other] }));
    vi.stubGlobal("fetch", fetcher);
    const wrapper = mountSwitcher();
    try {
      await wrapper.get('[data-testid="lab-select"]').trigger("click");
      await flushPromises();
      document.body.querySelector<HTMLButtonElement>('[data-testid="all-labs-btn"]')!.click();
      await flushPromises();
      expect(wrapper.emitted("directory")).toHaveLength(1);
      expect(wrapper.emitted("changed")).toBeUndefined();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(wrapper.get('[data-testid="lab-select"]').attributes("aria-expanded")).toBe("false");
    } finally { wrapper.unmount(); }
  });

  it("discovers new memberships on open, distinguishes names and sends the old scope with the switch", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ items: [home, other] }))
      .mockResolvedValueOnce(Response.json({ org_id: "b" }));
    vi.stubGlobal("fetch", fetcher);
    setExpectedOrganization("a");
    const wrapper = mountSwitcher();
    try {
      const trigger = wrapper.get('[data-testid="lab-select"]');
      expect(trigger.text()).toContain("Admin");
      await trigger.trigger("click");
      await flushPromises();
      const partner = document.body.querySelector<HTMLButtonElement>('[data-option-value="b"]')!;
      expect(partner.textContent).toContain("partner");
      expect(partner.textContent).toContain("Researcher");
      partner.click();
      await flushPromises();
      expect(fetcher.mock.calls[1]?.[0]).toBe("/api/orgs/b/switch");
      expect(fetcher.mock.calls[1]?.[1].headers.get("X-Airalogy-Org")).toBe("a");
      expect(wrapper.emitted("changed")).toEqual([["b"]]);
    } finally {
      wrapper.unmount();
    }
  });

  it("requires a lab name, keeps the dialog open after a rejection and only switches on success", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ items: [home] }))
      .mockResolvedValueOnce(Response.json({ error: { message: "Please sign in" } }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ organization: { id: "c" } }));
    vi.stubGlobal("fetch", fetcher);
    const wrapper = mountSwitcher();
    try {
      await wrapper.get('[data-testid="lab-select"]').trigger("click");
      await flushPromises();
      document.body.querySelector<HTMLButtonElement>('[data-testid="new-lab-btn"]')!.click();
      await flushPromises();
      await wrapper.get("form").trigger("submit");
      expect(fetcher).toHaveBeenCalledTimes(1);
      await wrapper.get("input").setValue(" Lab C ");
      await wrapper.get("form").trigger("submit");
      await flushPromises();
      expect(wrapper.emitted("changed")).toBeUndefined();
      expect(wrapper.get('[role="alert"]').text()).toContain("Please sign in");
      await wrapper.get("form").trigger("submit");
      await flushPromises();
      expect(JSON.parse(fetcher.mock.calls[2]?.[1].body)).toEqual({ name: "Lab C" });
      expect(wrapper.emitted("changed")).toEqual([["c"]]);
    } finally {
      wrapper.unmount();
    }
  });
});
