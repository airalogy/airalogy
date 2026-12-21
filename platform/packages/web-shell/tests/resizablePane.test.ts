import { defineComponent, h } from "vue";
import { describe, expect, it, beforeEach } from "vitest";
import { mount } from "@vue/test-utils";
import { useResizablePane } from "../src/composables/useResizablePane.js";
import PaneResizer from "../src/components/PaneResizer.vue";

function makeTestHarness(opts: {
  storageKey: string;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  direction?: "right" | "left";
}) {
  return defineComponent({
    setup() {
      const pane = useResizablePane(opts);
      return () =>
        h("div", { style: { width: `${pane.width.value}px` } }, [
          h(PaneResizer, {
            edge: opts.direction ?? "right",
            label: "Resize test pane",
            dragging: pane.dragging.value,
            width: pane.width.value,
            minWidth: pane.minWidth,
            maxWidth: pane.maxWidth.value,
            testId: "test-resizer",
            onPointerdown: pane.onPointerDown,
            onDblclick: pane.reset,
            onKeydown: pane.onKeydown,
          }),
        ]);
    },
  });
}

describe("Resizable Split-Pane System (useResizablePane + PaneResizer)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("resizes right-edge panes via pointer drag, clamps bounds, persists to localStorage, and resets on double-click", async () => {
    const Comp = makeTestHarness({
      storageKey: "unit-sidebar",
      defaultWidth: 232,
      minWidth: 184,
      maxWidth: 340,
      direction: "right",
    });
    const wrap = mount(Comp);
    const sep = wrap.get('[data-testid="test-resizer"]');
    expect(sep.attributes("role")).toBe("separator");
    expect(sep.attributes("aria-valuenow")).toBe("232");

    // Drag right by +60px -> 292px
    await sep.trigger("pointerdown", { button: 0, clientX: 232 });
    expect(document.documentElement.classList.contains("is-pane-resizing")).toBe(true);
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 292 }));
    await wrap.vm.$nextTick();
    expect(sep.attributes("aria-valuenow")).toBe("292");

    // Drag far right -> clamped to 340px
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 600 }));
    await wrap.vm.$nextTick();
    expect(sep.attributes("aria-valuenow")).toBe("340");

    // End drag -> cleans global class and persists width
    window.dispatchEvent(new PointerEvent("pointerup"));
    await wrap.vm.$nextTick();
    expect(document.documentElement.classList.contains("is-pane-resizing")).toBe(false);
    expect(window.localStorage.getItem("airalogy.pane.unit-sidebar")).toBe("340");

    // Remount restores persisted width
    wrap.unmount();
    const wrap2 = mount(Comp);
    expect(wrap2.get('[data-testid="test-resizer"]').attributes("aria-valuenow")).toBe("340");

    // Double-click resets back to defaultWidth and clears storage
    await wrap2.get('[data-testid="test-resizer"]').trigger("dblclick");
    expect(wrap2.get('[data-testid="test-resizer"]').attributes("aria-valuenow")).toBe("232");
    expect(window.localStorage.getItem("airalogy.pane.unit-sidebar")).toBeNull();
    wrap2.unmount();
  });

  it("supports left-edge direction (right-docked panels) and keyboard stepping", async () => {
    const Comp = makeTestHarness({
      storageKey: "unit-copilot-dock",
      defaultWidth: 416,
      minWidth: 320,
      maxWidth: 640,
      direction: "left",
    });
    const wrap = mount(Comp);
    const sep = wrap.get('[data-testid="test-resizer"]');

    // Drag left by -80px -> grows right-docked panel to 496px
    await sep.trigger("pointerdown", { button: 0, clientX: 800 });
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 720 }));
    window.dispatchEvent(new PointerEvent("pointerup"));
    await wrap.vm.$nextTick();
    expect(sep.attributes("aria-valuenow")).toBe("496");

    // ArrowLeft grows left-edge panel (+16px), ArrowRight shrinks (-16px), Enter resets
    await sep.trigger("keydown", { key: "ArrowLeft" });
    expect(sep.attributes("aria-valuenow")).toBe("512");
    await sep.trigger("keydown", { key: "ArrowRight" });
    expect(sep.attributes("aria-valuenow")).toBe("496");
    await sep.trigger("keydown", { key: "Enter" });
    expect(sep.attributes("aria-valuenow")).toBe("416");

    wrap.unmount();
  });
});
