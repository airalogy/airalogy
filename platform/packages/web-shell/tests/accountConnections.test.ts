import { afterEach, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { prepareCredentialInput } from "@airalogy/plugin-sdk-web";
import AccountConnections from "../src/components/AccountConnections.vue";
import { captureLiveBrowserVisualSnapshot } from "../src/utils/agentVisualLens.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("preserves typed and pasted key edits without exposing their content in the field", () => {
  let draft = "";
  const field = document.createElement("textarea");
  prepareCredentialInput(field, value => { draft = value; });
  function edit(start: number, end: number, replacement: string) {
    field.setRangeText(replacement, start, end, "end");
    field.setSelectionRange(start + replacement.length, start + replacement.length);
    field.dispatchEvent(new Event("input"));
    expect(field.value).toBe("•".repeat(draft.length));
  }
  edit(0, 0, "sk-12345");
  edit(3, 5, "abc");
  expect(draft).toBe("sk-abc345");
  edit(4, 7, "");
  expect(draft).toBe("sk-a45");
  edit(6, 6, "x");
  expect(draft).toBe("sk-a45x");
});

it("saves a masked personal key, rechecks the password and hides the key from agents and after 30 seconds", async () => {
  const key = "sk-account-test-only-1234";
  const provider = { plugin_id: "test-provider", provider: "Test Provider", prefix: "sk-" };
  const item = { ...provider, id: "key1", masked_preview: "••••1234", created_at: "2026-02-01T12:00:00Z" };
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    requests.push(url);
    if (url.endsWith("/reveal")) {
      expect(JSON.parse(String(init?.body))).toEqual({ plugin_id: provider.plugin_id, password: "user-entered" });
      return Response.json({ api_key: key });
    }
    if (init?.method === "DELETE") return Response.json({ removed: true });
    if (init?.method === "POST") {
      expect(JSON.parse(String(init.body))).toEqual({ plugin_id: provider.plugin_id, api_key: key });
      return Response.json({ item });
    }
    return Response.json({ providers: [provider], items: [] });
  }));
  const panel = mount(AccountConnections, { attachTo: document.body });
  await flushPromises();
  await panel.get("button").trigger("click");
  expect(panel.find('input[type="password"]').exists()).toBe(false);
  const input = panel.get("textarea");
  await input.setValue("account-password");
  await panel.get("form").trigger("submit");
  expect(requests).toHaveLength(1);
  await input.setValue(key);
  expect(input.element.value).toBe("•".repeat(key.length));
  await panel.get("form").trigger("submit");
  await flushPromises();
  expect(panel.text()).toContain("••••1234");
  expect(panel.text()).not.toContain(key);
  await panel.get("button").trigger("click");
  expect(requests).toHaveLength(2);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await panel.get('input[type="password"]').setValue("user-entered");
  await panel.get("form").trigger("submit");
  await flushPromises();
  expect(panel.text()).toContain(key);
  const capture = JSON.stringify(captureLiveBrowserVisualSnapshot());
  expect(capture).not.toContain("account-test-only");
  expect(capture).not.toContain("••••1234");
  await vi.advanceTimersByTimeAsync(30000);
  expect(panel.text()).not.toContain(key);
  vi.useRealTimers();
  await panel.findAll("button").find(b => b.text() === "Remove")!.trigger("click");
  await panel.get("form").trigger("submit");
  await flushPromises();
  expect(panel.text()).not.toContain("••••1234");
  panel.unmount();
});
