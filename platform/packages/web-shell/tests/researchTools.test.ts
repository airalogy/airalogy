import { afterEach, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import AgentCopilotStage from "../src/components/AgentCopilotStage.vue";
import { spokenParts } from "../src/components/copilot/useReplySpeech.js";
import type { ResearchTools } from "../src/components/copilot/types.js";

const tools: ResearchTools = {
  operation: "vendor.research", agent_operation: "vendor.consult",
  rates: { web: "tokens", search: "per search", fetch: "per page", ocr: "per page",
    document: "pages + tokens", asr: "per minute", tts: "per character" },
};
const response = (result: object) => Response.json({ status: "ok", result });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function chat(layoutMode: "center" | "docked", reply = "") {
  const thread = { thread_id: "thr_test", title: "Test" };
  const actions: Record<string, string>[] = [];
  const network = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/container/context")) return Response.json({ skills: [
      { plugin_id: "plugin", id: "normal", title: "General help" },
      { plugin_id: "vendor", id: "web", title: "Check sources", turn_operation: "vendor.consult" },
    ] });
    if (url.endsWith("/agents.list")) return response({ drivers: [], project_config: {},
      gateway_binding: { configured: true, default_model: "model-a", research_tools: tools } });
    if (reply && url.endsWith("/agents.list_threads")) return response({ items: [thread] });
    if (reply && url.endsWith("/agents.get_thread")) return response({ thread, messages: [
      { role: "user", message_id: "u", status: "succeeded", content_markdown: "Question", activities: [] },
      { role: "assistant", message_id: "a", status: "succeeded", content_markdown: reply, activities: [] },
    ] });
    if (url.endsWith("/vendor.research")) {
      const args = JSON.parse(String(init?.body));
      actions.push(args);
      return response(args.action === "asr" ? { text: "new text" } : { audio_base64: "YWJj" });
    }
    return response({ items: [] });
  });
  vi.stubGlobal("fetch", network);
  const view = mount(AgentCopilotStage, {
    props: { orgId: "lab", projectId: "demo", projectName: "Demo", activeStageView: "agent_chat", layoutMode,
      protocols: [], plugins: [], followStageEnabled: true, allowResearch: true },
  });
  await flushPromises();
  return { view, actions, network };
}

function mockMicrophone() {
  const stop = vi.fn();
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop }] }));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("MediaRecorder", class {
    state = "inactive";
    onstop?: () => void;
    ondataavailable?: (event: {data: Blob}) => void;
    constructor(public stream: unknown) {}
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob(["sample"]) });
      this.onstop?.();
    }
  });
  vi.stubGlobal("AudioContext", class {
    async decodeAudioData() { return { sampleRate: 16000, getChannelData: () => new Float32Array([0, 1]) }; }
    async close() {}
  });
  return { stop, getUserMedia };
}

it.each(["center", "docked"] as const)("dictates into the %s composer without a tool picker or auto-send", async layout => {
  const { getUserMedia, stop } = mockMicrophone();
  const { view, actions, network } = await chat(layout);
  try {
    const input = view.get<HTMLTextAreaElement>('[data-testid="copilot-prompt-input"]');
    await input.setValue("Existing draft");
    input.element.setSelectionRange(9, 9);
    await view.get('[data-testid="copilot-plus-menu-btn"]').trigger("click");
    expect(view.text()).not.toContain("Research tools");
    const mic = view.get('[data-testid="copilot-mic"]');
    expect(getUserMedia).not.toHaveBeenCalled();
    await mic.trigger("click");
    await flushPromises();
    expect(mic.attributes("aria-label")).toBe("Stop and transcribe");
    expect(view.get('[data-testid="copilot-send-btn"]').attributes("disabled")).toBeDefined();
    await input.trigger("keydown", { key: "Enter" });
    expect(actions).toHaveLength(0);
    await mic.trigger("click");
    await vi.waitFor(() => expect(input.element.value).toBe("Existing new text draft"));
    expect(actions).toEqual([{ lab_id: "lab", action: "asr", extension: "wav", file_base64: expect.stringMatching(/^UklGR/) }]);
    expect(stop).toHaveBeenCalled();
    expect(network.mock.calls.some(([url]) => url.includes("send_message"))).toBe(false);
    await view.setProps({ allowResearch: false });
    expect(view.find('[data-testid="copilot-mic"]').exists()).toBe(false);
  } finally { view.unmount(); }
});

it("only lists source skills when this lab allows them", async () => {
  const { view } = await chat("center");
  try {
    await view.get('[data-testid="copilot-plus-menu-btn"]').trigger("click");
    await view.get('[data-testid="copilot-skill-picker-btn"]').trigger("click");
    expect(view.text()).toContain("Check sources");
    await view.setProps({ allowResearch: false });
    expect(view.text()).toContain("General help");
    expect(view.text()).not.toContain("Check sources");
  } finally { view.unmount(); }
});

it("lets the user resume typing while microphone permission is pending", async () => {
  const { stop, getUserMedia } = mockMicrophone();
  let allow!: () => void;
  const permission = new Promise<void>(resolve => { allow = resolve; });
  getUserMedia.mockImplementationOnce(async () => {
    await permission;
    return { getTracks: () => [{ stop }] };
  });
  const { view, actions } = await chat("docked");
  try {
    await view.get('[data-testid="copilot-mic"]').trigger("click");
    await view.get('[aria-label="Cancel dictation"]').trigger("click");
    expect(view.get('[data-testid="copilot-mic"]').attributes("disabled")).toBeUndefined();
    allow();
    await flushPromises();
    expect(stop).toHaveBeenCalledOnce();
    expect(actions).toEqual([]);
  } finally { view.unmount(); }
});

it("discards cancelled dictation and never uploads on a lab switch", async () => {
  const { stop } = mockMicrophone();
  const { view, actions } = await chat("center");
  try {
    const mic = view.get('[data-testid="copilot-mic"]');
    await mic.trigger("click");
    await flushPromises();
    await view.get('[aria-label="Cancel dictation"]').trigger("click");
    await flushPromises();
    await mic.trigger("click");
    await flushPromises();
    await view.setProps({ orgId: "next" });
    await flushPromises();
    expect(stop).toHaveBeenCalled();
    expect(actions).toEqual([]);
    expect(view.text()).not.toContain("Listening");
  } finally { view.unmount(); }
});

it("reads only the assistant's reply, stops immediately, and reuses audio on replay", async () => {
  const play = vi.fn(async () => {});
  const pause = vi.fn();
  let ended: (() => void) | undefined;
  vi.stubGlobal("Audio", class {
    play = play;
    pause = pause;
    removeAttribute() {}
    set onended(fn: () => void) { ended = fn; }
  });
  const revokeObjectURL = vi.fn();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:reply");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(revokeObjectURL);
  const { view, actions } = await chat("docked", "A".repeat(995) + "。Last [source](https://example.org)");
  try {
    const buttons = view.findAll('[data-testid="copilot-read-aloud"]');
    expect(buttons).toHaveLength(1);
    expect(actions).toHaveLength(0);
    const button = buttons[0]!;
    await button.trigger("click");
    await flushPromises();
    expect(view.find('[role="dialog"]').exists()).toBe(false);
    expect(play).toHaveBeenCalledOnce();
    expect(button.attributes("aria-label")).toBe("Stop reading");
    await button.trigger("click");
    expect(pause).toHaveBeenCalledOnce();
    expect(button.attributes("aria-label")).toBe("Read aloud");
    await button.trigger("click");
    await flushPromises();
    expect(actions).toHaveLength(1);
    ended!();
    await flushPromises();
    expect(actions).toEqual([
      { action: "tts", text: "A".repeat(995) + "。", lab_id: "lab" },
      { action: "tts", text: "Last source", lab_id: "lab" },
    ]);
    await view.setProps({ allowResearch: false });
    expect(revokeObjectURL).toHaveBeenCalled();
    expect(pause).toHaveBeenCalledTimes(2);
  } finally { view.unmount(); }
});

it("splits long replies without cutting emoji or narrating code blocks", () => {
  const text = "字".repeat(999) + "🍀" + "end";
  expect(spokenParts(text)).toEqual(["字".repeat(999), "🍀end"]);
  expect(spokenParts("Reply\n```svg\n<svg>raw data</svg>\n```")).toEqual(["Reply"]);
});
