import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount, flushPromises } from "@vue/test-utils";
import { nextTick, reactive } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canSegmentChoices, choiceMenuPresentation, mountChoiceControl, SDK_CONTROLS_CSS,
} from "@airalogy/plugin-sdk-web";
import UiSelect from "../src/components/UiSelect.vue";
import { ChoiceCellEditor } from "../src/components/grid/ChoiceCellEditor.js";

const common = "Spring observation series · " + "测量".repeat(12);
const options = Array.from({ length: 12 }, (_, index) => ({
  value: index, label: common + " " + index, subtitle: "Rack A-" + index,
  badge: index % 2 ? "Archived" : "Verified", disabled: index === 1,
}));
function press(target: Element, key: string, isComposing = false) {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, isComposing }));
}
function filter(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanups.splice(0).reverse()) dispose();
});
function host() {
  const el = document.createElement("div");
  document.body.append(el);
  cleanups.push(() => el.remove());
  return el;
}

describe("Shared choices in forms, plugin pages and table cells", () => {
  it("uses segmented controls only when short labels alone are enough", () => {
    expect(canSegmentChoices([{ label: "Yes" }, { label: "No" }])).toBe(true);
    expect(canSegmentChoices([{ label: "A", meta: "Rack 1" }, { label: "A", meta: "Rack 2" }])).toBe(false);
    expect(canSegmentChoices([{ label: "一二三四五六七八" }, { label: "B" }])).toBe(false);
    expect(canSegmentChoices([{ label: "Only" }])).toBe(false);
    expect(choiceMenuPresentation(7)).toBe("select");
    expect(choiceMenuPresentation(8)).toBe("combobox");
  });

  it("retains the distinguishing suffix and separate details in both renderers", async () => {
    const styles = document.createElement("style");
    styles.textContent = readFileSync(join(import.meta.dirname, "../src/styles/app.css"), "utf8") + SDK_CONTROLS_CSS;
    document.head.append(styles);
    cleanups.push(() => styles.remove());
    const wrapper = mount(UiSelect, { attachTo: host(), props: { options, modelValue: 10, size: "sm" } });
    cleanups.push(() => wrapper.unmount());
    await wrapper.get("button").trigger("click");
    await flushPromises();
    const menu = document.querySelector<HTMLElement>(".ui-select-menu")!;
    expect(menu.getAttribute("popover")).toBe("manual");
    expect(parseFloat(menu.style.width)).toBeGreaterThan(300);
    const check = (parent: Element, name: string, detail: string) => {
      const item = parent.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')!;
      expect(getComputedStyle(item).flexShrink).toBe("0");
      expect(parseFloat(getComputedStyle(item).minHeight)).toBeGreaterThanOrEqual(36);
      expect(item.querySelector(name)?.textContent).toBe(common + " 10");
      expect(item.querySelector(detail)?.textContent).toBe("Rack A-10");
      for (const selector of [name, detail]) {
        const style = getComputedStyle(item.querySelector(selector)!);
        expect(style.whiteSpace).not.toBe("nowrap");
        expect(style.textOverflow).not.toBe("ellipsis");
      }
    };
    check(menu, ".ui-select-opt-label", ".ui-select-opt-sub");
    const container = host();
    const control = mountChoiceControl(container, {
      mode: "compact", readonly: false, disabled: false, value: "10",
      options: options.map((o) => ({ label: o.label, value: String(o.value), meta: o.subtitle })),
    });
    cleanups.push(() => control.unmount());
    container.querySelector("button")!.click();
    check(container, ".asdk-option-label", ".asdk-option-meta");
  });

  it("keeps highlight separate from selection and never commits a disabled, stale or composing result", async () => {
    const wrapper = mount(UiSelect, { attachTo: host(), props: { options, modelValue: 0 } });
    cleanups.push(() => wrapper.unmount());
    const trigger = wrapper.get("button");
    await trigger.trigger("click");
    await flushPromises();
    const input = document.querySelector<HTMLInputElement>(".ui-select-search-input")!;
    const list = document.getElementById(input.getAttribute("aria-controls")!)!;
    const highlighted = () => document.getElementById(input.getAttribute("aria-activedescendant") ?? "");
    press(input, "ArrowDown");
    await nextTick();
    expect(highlighted()?.dataset.optionValue).toBe("2");
    expect(list.querySelector<HTMLElement>('[aria-selected="true"]')?.dataset.optionValue).toBe("0");
    filter(input, "Ａ-２  观察");
    await nextTick();
    press(input, "Enter");
    expect(wrapper.emitted("change")).toBeUndefined();
    filter(input, "Ｖｅｒｉｆｉｅｄ  A-２  测量");
    await nextTick();
    expect(highlighted()?.dataset.optionValue).toBe("2");
    press(input, "Enter", true);
    await wrapper.setProps({ options: [options[0]!] });
    expect(input.isConnected).toBe(true);
    expect(highlighted()).toBeNull();
    press(input, "Enter");
    expect(wrapper.emitted("change")).toBeUndefined();
    await wrapper.setProps({ options });
    press(input, "Enter");
    await nextTick();
    expect(wrapper.emitted("change")).toEqual([[2]]);
    expect(document.activeElement).toBe(trigger.element);
  });

  it("does not confirm a different row when a live list removes the highlight in place", async () => {
    const live = reactive(options.slice(0, 4));
    const wrapper = mount(UiSelect, { attachTo: host(), props: { options: live, modelValue: null } });
    cleanups.push(() => wrapper.unmount());
    const trigger = wrapper.get("button");
    await trigger.trigger("keydown", { key: "ArrowDown" });
    await flushPromises();
    await trigger.trigger("keydown", { key: "ArrowDown" });
    expect(document.querySelector<HTMLElement>(".ui-select-opt.highlighted")?.dataset.optionValue).toBe("2");
    live.shift();
    await nextTick();
    expect(document.querySelector<HTMLElement>(".ui-select-opt.highlighted")?.dataset.optionValue).toBe("2");
    live.splice(1, 1);
    await nextTick();
    expect(trigger.attributes("aria-activedescendant")).toBeUndefined();
    await trigger.trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("change")).toBeUndefined();
  });

  it("opens upward from a blank inline value, cancels and returns focus to the field", async () => {
    const wrapper = mount(UiSelect, {
      attachTo: host(), props: { options: options.slice(0, 4), modelValue: null, variant: "inline" },
    });
    cleanups.push(() => wrapper.unmount());
    const trigger = wrapper.get("button");
    await trigger.trigger("keydown", { key: "ArrowUp" });
    await flushPromises();
    expect(document.querySelector<HTMLElement>(".ui-select-opt.highlighted")?.dataset.optionValue).toBe("3");
    await trigger.trigger("keydown", { key: "Escape" });
    expect(wrapper.emitted("change")).toBeUndefined();
    expect(document.activeElement).toBe(trigger.element);
    expect(trigger.attributes("aria-expanded")).toBe("false");
  });

  it("moves once per key, preserves the native form value and exposes a keyboard-selectable custom option", () => {
    const container = host();
    const onChange = vi.fn();
    const control = mountChoiceControl(container, {
      mode: "editor", readonly: false, disabled: false, value: null, name: "instrument", allowCustom: true,
      options: [{ value: "a", label: "Scale", meta: "Bench 1" }, { value: "b", label: "Scale", meta: "Bench 2" }],
      onChange,
    });
    cleanups.push(() => control.unmount());
    const native = container.querySelector("select")!;
    const notify = vi.fn();
    native.addEventListener("change", notify);
    const open = () => {
      container.querySelector<HTMLButtonElement>(".asdk-trigger")!.click();
      return container.querySelector<HTMLInputElement>("input")!;
    };
    const input = open();
    press(input, "Enter");
    expect(onChange).not.toHaveBeenCalled();
    filter(input, "bench scale");
    press(input, "ArrowDown");
    press(input, "Enter", true);
    expect(onChange).not.toHaveBeenCalled();
    press(input, "Enter");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("b");
    expect(native.value).toBe("b");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".asdk-trigger")?.textContent).toContain("Bench 2");
    const second = open();
    filter(second, "lab/custom-model");
    press(second, "Enter");
    expect(native.value).toBe("lab/custom-model");
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("exposes the chosen value to form readers inside the change callback", () => {
    const form = document.createElement("form");
    host().append(form);
    const submitted: FormDataEntryValue[] = [];
    const control = mountChoiceControl(form, {
      mode: "editor", readonly: false, disabled: false, value: "a", name: "sample",
      options: ["a", "b"], allowCustom: true,
      onChange: () => submitted.push(...new FormData(form).getAll("sample")),
    });
    cleanups.push(() => control.unmount());
    for (const value of ["b", "custom"]) {
      form.querySelector<HTMLButtonElement>(".asdk-trigger")!.click();
      const search = form.querySelector("input")!;
      filter(search, value);
      press(search, "Enter");
    }
    expect(submitted).toEqual(["b", "custom"]);
  });

  it("delivers the chosen cell value before a grid can finish editing on focus loss", () => {
    const cell = host();
    const editor = new ChoiceCellEditor();
    const finish = vi.fn(() => {
      const result = editor.getValue();
      editor.destroy();
      return result;
    });
    editor.init({
      eGridCell: cell, colDef: { headerName: "Samples" }, eventKey: null, value: "0",
      values: options.map((o) => String(o.value)), stopEditing: finish,
    } as unknown as Parameters<ChoiceCellEditor["init"]>[0]);
    cell.append(editor.getGui());
    editor.afterGuiAttached();
    const input = cell.querySelector("input")!;
    input.addEventListener("focusout", () => expect(editor.getValue()).toBe("1"));
    press(input, "ArrowDown");
    press(input, "Enter");
    expect(finish).toHaveReturnedWith("1");
    expect(cell.querySelector('[role="combobox"]')).toBeNull();
  });
});
