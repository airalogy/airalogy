import { defineComponent, h, nextTick, ref } from "vue";
import { mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { draftScope, useProtocolDrafts, type DraftContent } from "../src/composables/useProtocolDrafts.js";
import { newGuide } from "../src/utils/protocolBuilder.js";

const wrappers: { unmount: () => void }[] = [];
function editor(user = "editor", project = "project") {
  const content = ref<DraftContent>({ kind: "builder", guide: newGuide(), base: "1.0.0" });
  let store!: ReturnType<typeof useProtocolDrafts>;
  const wrapper = mount(defineComponent({
    setup() {
      store = useProtocolDrafts(draftScope("org", project, user), () => content.value);
      return () => h("div");
    },
  }));
  wrappers.push(wrapper);
  return { content, store, wrapper };
}

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

it("autosaves incomplete edits and isolates accounts and projects", async () => {
  vi.useFakeTimers();
  const { store, content } = editor();
  store.begin();
  expect(store.save()).toBe(true);
  expect(localStorage.length).toBe(0);
  if (content.value.kind !== "builder") throw Error();
  content.value.guide.steps[0]!.instructions = "中文草稿";
  await nextTick();
  expect(store.pending.value).toBe(true);
  vi.advanceTimersByTime(400);
  expect(editor().store.drafts.value[0]?.content).toEqual(content.value);
  expect(editor("other").store.drafts.value).toHaveLength(0);
  expect(editor("editor", "second").store.drafts.value).toHaveLength(0);
  expect(store.current.value?.content).not.toBe(content.value);
});

it("flushes immediately on exit and never recreates a removed draft", () => {
  const { store, content, wrapper } = editor();
  store.begin();
  content.value = { kind: "source", files: { "protocol.aimd": "unfinished" }, template: "demo" };
  wrapper.unmount();
  const second = editor();
  const draft = second.store.drafts.value[0]!;
  expect(draft.content).toEqual(content.value);
  second.store.begin(draft);
  second.store.stop();
  second.store.remove(draft);
  second.wrapper.unmount();
  expect(editor().store.drafts.value).toHaveLength(0);
});

it("keeps both copies if another tab changed the same draft", () => {
  const a = editor();
  a.store.begin();
  a.store.save(true);
  const b = editor();
  const draft = b.store.drafts.value[0]!;
  b.content.value = draft.content;
  b.store.begin(draft);
  a.store.save(true);
  b.store.save(true);
  expect(editor().store.drafts.value).toHaveLength(2);
  expect(b.store.warning.value).toContain("separately");
});

it("reports failed writes without claiming the new content was saved", () => {
  const { store } = editor();
  store.begin();
  vi.stubGlobal("localStorage", { setItem() { throw Error("quota"); } });
  expect(store.save(true)).toBe(false);
  expect(store.failed.value).toBe(true);
  expect(store.current.value).toBeUndefined();
  vi.unstubAllGlobals();
  expect(store.save(true)).toBe(true);
  expect(store.failed.value).toBe(false);
});
