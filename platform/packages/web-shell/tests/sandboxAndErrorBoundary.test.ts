import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createCoreWidgetRegistry } from "@airalogy/plugin-sdk-web";
import WidgetSlot from "../src/components/WidgetSlot.vue";
import DomainPluginView from "../src/views/DomainPluginView.vue";

describe("ADR-008 Web Shell Fail-Open Error Boundaries & Opaque-Origin CSP Iframe Sandbox", () => {
  it("traps crashing plugin widget mount/update inside per-slot Error Boundary without crashing siblings", async () => {
    const registry = createCoreWidgetRegistry();
    registry.register({
      typeUri: "acme.buggy/exploder",
      modes: ["editor", "compact", "readonly", "diff"],
      mount: () => {
        throw new Error("Simulated third-party widget crash!");
      },
    });

    const crashing = mount(WidgetSlot, {
      props: {
        registry,
        typeUri: "acme.buggy/exploder",
        modelValue: "x",
      },
    });
    await crashing.vm.$nextTick();
    expect(crashing.get('[data-slot-error="true"]').text()).toContain("acme.buggy/exploder");
    expect(crashing.get('[data-slot-error="true"]').text()).toContain("Simulated third-party widget crash!");

    // Healthy sibling slot still mounts normally on the same registry
    const healthy = mount(WidgetSlot, {
      props: {
        registry,
        typeUri: "airalogy.core/string",
        modelValue: "still alive",
      },
    });
    expect(healthy.find('[data-slot-error="true"]').exists()).toBe(false);
    crashing.unmount();
    healthy.unmount();
  });

  it("mounts third_party_worker routes with sandbox_mode='csp-iframe' in opaque-origin <iframe sandbox='allow-scripts'>", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({
        token: "signed.tok",
        iframe_url: "/_sandbox/plugin/signed.tok/index.html",
      }),
    } as Response);

    try {
      const wrapper = mount(DomainPluginView, {
        props: {
          menuId: "acme_ph_calibrations",
          webRoutes: [
            {
              path: "/projects/:projectId/acme-ph",
              entry_esm: "@acme/airalogy-plugin-example/page",
              contract: "dom-mount-v1",
              sandbox_mode: "csp-iframe",
              plugin_id: "acme.example",
              menu_id: "acme_ph_calibrations",
            },
          ],
          orgId: "org_demo_lab",
          projectId: "proj_demo",
          protocols: [],
        },
      });

      await vi.waitFor(() => {
        expect(wrapper.find('[data-testid="domain-plugin-csp-iframe"]').exists()).toBe(true);
      });
      const iframe = wrapper.get('[data-testid="domain-plugin-csp-iframe"]');
      expect(iframe.attributes("src")).toBe("/_sandbox/plugin/signed.tok/index.html");
      expect(iframe.attributes("sandbox")).toBe("allow-scripts");
      expect(iframe.attributes("sandbox")).not.toContain("allow-same-origin");
      wrapper.unmount();
    } finally {
      fetchMock.mockRestore();
    }
  });
});
