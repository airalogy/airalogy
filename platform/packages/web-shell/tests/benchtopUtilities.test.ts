import { nextTick, ref } from "vue";
import { beforeEach, describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { useBenchtopUtilities } from "../src/composables/useBenchtopUtilities.js";
import BenchtopUtilityPool from "../src/components/BenchtopUtilityPool.vue";
import ToolsView from "../src/views/ToolsView.vue";

const MOCK_BOOTSTRAP = {
  utilities: {
    "airalogy.timer/countdown": {
      utility_uri: "airalogy.timer/countdown",
      plugin_id: "airalogy.timer",
      version: 1,
      title: "Countdown Timer",
      description: "Benchtop countdown timer",
      category: "timing",
      icon: "timer",
      contract: "utility-mount-v1",
      pinnable: true,
      multi_instance: true,
      topbar_pill_capable: true,
    },
    "airalogy.measure/dilution-calc": {
      utility_uri: "airalogy.measure/dilution-calc",
      plugin_id: "airalogy.measure",
      version: 1,
      title: "Dilution Calculator (C1V1 = C2V2)",
      description: "Stock dilution calculator",
      category: "calculation",
      icon: "flask-conical",
      contract: "utility-mount-v1",
      pinnable: true,
      multi_instance: false,
      topbar_pill_capable: true,
    },
  },
} as any;

describe("Physical Benchtop Instruments (useBenchtopUtilities + BenchtopUtilityPool)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.innerHTML = "";
  });

  it("moves the single Tools launcher and keeps a pinned timer visible when the sidebar collapses", async () => {
    const controller = useBenchtopUtilities(ref("p1"));
    controller.syncFromBootstrap(MOCK_BOOTSTRAP);
    const sidebar = document.createElement("nav");
    document.body.appendChild(sidebar);
    const wrap = mount(BenchtopUtilityPool, {
      attachTo: document.body,
      props: { controller, sidebarTarget: sidebar },
    });
    const timer = "airalogy.timer/countdown";
    await wrap.get('[data-testid="topbar-bench-tools-btn"]').trigger("click");
    await wrap.get('[data-testid="pool-move-tools"]').trigger("click");
    expect(document.querySelectorAll('[aria-label="Tools"]')).toHaveLength(1);
    expect(wrap.find('[data-testid="topbar-bench-tools-btn"]').exists()).toBe(false);
    const launcher = sidebar.querySelector<HTMLButtonElement>('[data-testid="sidebar-bench-tools-btn"]')!;
    launcher.click();
    await nextTick();
    await wrap.get(`[data-testid="pool-pin-${timer}"]`).trigger("click");
    const shortcut = sidebar.querySelector<HTMLButtonElement>(`[data-testid="bench-shortcut-${timer}"]`)!;
    expect(shortcut.textContent).toContain("Timer");
    shortcut.click();
    const inst = controller.instances.value[0]!;
    controller.updatePill(inst.instanceId, { label: "04:30", tone: "running" });
    await nextTick();
    expect(sidebar.textContent).toContain("04:30");
    await wrap.setProps({ sidebarCollapsed: true });
    expect(sidebar.textContent).not.toContain("04:30");
    expect(wrap.get(`[data-testid="bench-pill-${timer}"]`).text()).toContain("04:30");
    controller.closeInstance(inst.instanceId);
    await nextTick();
    expect(sidebar.querySelector(`[data-testid="bench-shortcut-${timer}"]`)).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: ".", ctrlKey: true }));
    await nextTick();
    expect(controller.poolOpen.value).toBe(true);
    await wrap.get('[data-testid="pool-open-tools-history"]').trigger("click");
    expect(wrap.emitted("openToolsPage")?.[0]).toEqual(["history"]);
    wrap.unmount();
  });

  it("remembers the launcher per account, individual tool pins per project, and existing top bar pins", async () => {
    const user = ref("researcher");
    const project = ref("alpha");
    const timer = "airalogy.timer/countdown";
    window.localStorage.setItem("airalogy:bench-gadgets:v2:alpha", JSON.stringify({ pinnedUris: [timer] }));
    const controller = useBenchtopUtilities(project, user);
    controller.syncFromBootstrap(MOCK_BOOTSTRAP);
    expect(controller.shortcutLocation(timer)).toBe("topbar");
    controller.setToolsLocation("sidebar");
    controller.setShortcutLocation(timer, "sidebar");
    project.value = "beta";
    await nextTick();
    expect(controller.toolsLocation.value).toBe("sidebar");
    expect(controller.pinnedUris.value).toEqual([]);
    user.value = "colleague";
    await nextTick();
    expect(controller.toolsLocation.value).toBe("topbar");
    controller.setShortcutLocation(timer, "topbar");
    user.value = "researcher";
    await nextTick();
    expect(controller.pinnedUris.value).toEqual([]);
    project.value = "alpha";
    await nextTick();
    expect(controller.shortcutLocation(timer)).toBe("sidebar");
    controller.setShortcutLocation(timer, null);
    const restored = useBenchtopUtilities(project, user);
    restored.syncFromBootstrap(MOCK_BOOTSTRAP);
    expect(restored.toolsLocation.value).toBe("sidebar");
    expect(restored.isShortcutPinned(timer)).toBe(false);
  });

  it("places standalone floating gadgets on the bench that never vanish on outside clicks, avoids shared boxes, and supports Topbar shortcut pegs", async () => {
    const projectId = ref("proj_bench_test");
    const controller = useBenchtopUtilities(projectId);
    controller.registry.register({
      utilityUri: "airalogy.timer/countdown",
      title: "Countdown Timer",
      category: "timing",
      mount(el) {
        el.textContent = "05:00";
        return { unmount() {} };
      },
    });
    controller.registry.register({
      utilityUri: "airalogy.measure/dilution-calc",
      title: "Dilution Calculator",
      category: "calculation",
      mount(el) {
        el.textContent = "C1V1=C2V2";
        return { unmount() {} };
      },
    });
    controller.syncFromBootstrap(MOCK_BOOTSTRAP);

    const wrap = mount(BenchtopUtilityPool, {
      attachTo: document.body,
      props: { controller },
    });

    // 1. Open Tools drawer and launch Countdown Timer ("Open")
    await wrap.get('[data-testid="topbar-bench-tools-btn"]').trigger("click");
    expect(controller.poolOpen.value).toBe(true);
    await wrap.get('[data-testid="pool-use-airalogy.timer/countdown"]').trigger("click");

    // Drawer closes, standalone floating gadget appears directly in document.body (no shared dock box!)
    expect(controller.poolOpen.value).toBe(false);
    expect(document.querySelector('[data-testid="bench-pinned-dock"]')).toBeNull();
    const timerGadget = document.querySelector<HTMLElement>(
      '[data-testid="bench-gadget-airalogy.timer/countdown"]',
    );
    expect(timerGadget).not.toBeNull();
    expect(timerGadget!.style.display).not.toBe("none");

    // 2. Outside pointerdowns anywhere on document.body MUST NOT dismiss the open alarm!
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await wrap.vm.$nextTick();
    expect(controller.instances.value).toHaveLength(1);
    expect(
      document.querySelector<HTMLElement>('[data-testid="bench-gadget-airalogy.timer/countdown"]')!
        .style.display,
    ).not.toBe("none");

    // 3. Launch Dilution Calculator too -> renders as a SECOND independent floating card
    controller.openUtility("airalogy.measure/dilution-calc");
    await wrap.vm.$nextTick();
    expect(document.querySelectorAll(".bench-gadget")).toHaveLength(2);

    // 4. Minimize timer (`—`) -> hides floating card while keeping instance alive on Topbar pill
    document
      .querySelector<HTMLButtonElement>('[data-testid="gadget-minimize-airalogy.timer/countdown"]')!
      .click();
    await wrap.vm.$nextTick();
    expect(controller.instances.value[0]!.minimized).toBe(true);
    expect(
      document.querySelector<HTMLElement>('[data-testid="bench-gadget-airalogy.timer/countdown"]')!
        .style.display,
    ).toBe("none");

    // Clicking Topbar pill unfolds the timer right back onto the bench
    await wrap.get('[data-testid="bench-pill-airalogy.timer/countdown"]').trigger("click");
    expect(controller.instances.value[0]!.minimized).toBe(false);

    // 5. Pin Dilution Calculator (`📌`) -> stays open on bench (never stuffed in a box), and closing (`×`) leaves a 1-click Topbar shortcut peg!
    document
      .querySelector<HTMLButtonElement>('[data-testid="gadget-pin-airalogy.measure/dilution-calc"]')!
      .click();
    await wrap.vm.$nextTick();
    expect(controller.isShortcutPinned("airalogy.measure/dilution-calc")).toBe(true);
    expect(
      document.querySelector<HTMLElement>(
        '[data-testid="bench-gadget-airalogy.measure/dilution-calc"]',
      )!.style.display,
    ).not.toBe("none");

    // Put away Dilution Calculator via `×` -> floating card closes, 1-click Topbar shortcut peg appears!
    document
      .querySelector<HTMLButtonElement>(
        '[data-testid="gadget-close-airalogy.measure/dilution-calc"]',
      )!
      .click();
    await wrap.vm.$nextTick();
    expect(
      document.querySelector('[data-testid="bench-gadget-airalogy.measure/dilution-calc"]'),
    ).toBeNull();
    const shortcutPeg = wrap.find('[data-testid="bench-shortcut-airalogy.measure/dilution-calc"]');
    expect(shortcutPeg.exists()).toBe(true);
    expect(shortcutPeg.text()).toContain("Dilution");

    // Clicking the Topbar shortcut peg immediately places Dilution Calculator back onto the bench!
    await shortcutPeg.trigger("click");
    expect(
      document.querySelector('[data-testid="bench-gadget-airalogy.measure/dilution-calc"]'),
    ).not.toBeNull();

    // Clicking "Manage" / "Usage History" in the quick panel emits openToolsPage
    await wrap.get('[data-testid="topbar-bench-tools-btn"]').trigger("click");
    await wrap.get('[data-testid="pool-open-tools-page"]').trigger("click");
    expect(wrap.emitted("openToolsPage")?.[0]).toEqual(["bench"]);

    wrap.unmount();
  });

  it("manages active instruments and timestamped usage history in ToolsView with snapshot logging and 1-click relaunch", async () => {
    const projectId = ref("proj_tools_view");
    const controller = useBenchtopUtilities(projectId);
    controller.registry.register({
      utilityUri: "airalogy.timer/countdown",
      title: "Countdown Timer",
      category: "timing",
      mount(el) {
        el.textContent = "05:00";
        return { unmount() {} };
      },
    });
    controller.registry.register({
      utilityUri: "airalogy.measure/dilution-calc",
      title: "Dilution Calculator (C1V1 = C2V2)",
      category: "calculation",
      mount(el) {
        el.textContent = "C1V1=C2V2";
        return { unmount() {} };
      },
    });
    controller.syncFromBootstrap(MOCK_BOOTSTRAP);

    const wrap = mount(ToolsView, {
      props: { projectId: "proj_tools_view", controller },
    });

    // Launch Countdown Timer from catalog
    await wrap.get('[data-testid="tools-catalog-open-airalogy.timer/countdown"]').trigger("click");
    expect(controller.instances.value).toHaveLength(1);
    expect(wrap.find('[data-testid="tools-active-row-airalogy.timer/countdown"]').exists()).toBe(true);

    // Simulate live readout and click "Log Snapshot"
    const instId = controller.instances.value[0]!.instanceId;
    controller.updatePill(instId, { label: "04:30", tone: "running" });
    await wrap.vm.$nextTick();
    await wrap.get('[data-testid="tools-active-stamp-airalogy.timer/countdown"]').trigger("click");

    // Simulate timer completion -> auto-logged as "completed"
    controller.updatePill(instId, { label: "00:00 Done", tone: "done" });
    await wrap.vm.$nextTick();

    // Switch to Usage History tab and verify opened + stamped + completed entries appear
    await wrap.get('[data-testid="tools-view-full-history-btn"]').trigger("click");
    expect(wrap.find('[data-testid="tools-history-section"]').exists()).toBe(true);
    expect(wrap.find('[data-testid="tools-history-row-stamped"]').text()).toContain("04:30");
    expect(wrap.find('[data-testid="tools-history-row-completed"]').text()).toContain("00:00 Done");

    // 2-click inline clear confirm (zero window.confirm)
    await wrap.get('[data-testid="tools-clear-history-btn"]').trigger("click");
    expect(controller.history.value.length).toBeGreaterThan(0);
    await wrap.get('[data-testid="tools-clear-history-btn"]').trigger("click");
    expect(controller.history.value).toHaveLength(0);

    wrap.unmount();
  });
});
