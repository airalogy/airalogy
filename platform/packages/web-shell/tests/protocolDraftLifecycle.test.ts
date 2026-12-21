import { expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createCoreWidgetRegistry } from "@airalogy/plugin-sdk-web";
import ProtocolsView from "../src/views/ProtocolsView.vue";
import { invokeCommand } from "../src/api.js";
import { buildDraftPreviewIr } from "../src/utils/aimdNotebook.js";
import { guideFiles, newGuide } from "../src/utils/protocolBuilder.js";

vi.mock("../src/api.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/api.js")>(),
  invokeCommand: vi.fn(),
}));

it("resumes Edit from a local revision, keeps failed publishes, and removes only confirmed drafts", async () => {
  const original = newGuide();
  original.title = "Original";
  original.steps[0]!.title = "First";
  const files = guideFiles(original);
  const ir = buildDraftPreviewIr(files["protocol.aimd"]!, files["protocol.toml"]!);
  const protocol = { protocol_id: ir.protocol.id, title: original.title, version: "1.0.0",
    ir_digest: "digest", created_at: "", published_by: "user", csv_compatible: false };
  let succeed = false;
  vi.mocked(invokeCommand).mockImplementation(async (name: string) => {
    if (name === "protocols.publish" && !succeed) throw Error("Publish rejected");
    return { result: { ...protocol, ir, ir_digest: "digest" }, status: "executed" } as any;
  });
  const wrapper = mount(ProtocolsView, {
    props: { orgId: "lab", userId: "user", projectId: "project", registry: createCoreWidgetRegistry(),
      protocols: [protocol], typeFallbacks: {} },
    global: { stubs: { AimdNotebookRenderer: true, Motion: { template: "<div><slot /></div>" } } },
  });
  async function click(text: string) {
    const btn = wrapper.findAll("button").find(b => b.text().trim() === text);
    expect(btn, wrapper.text()).toBeTruthy();
    await btn!.trigger("click");
    await flushPromises();
  }
  try {
    await click("Edit");
    await wrapper.get(".name").setValue("In progress");
    await click("Protocols");
    expect(wrapper.text()).toContain("Drafts (1)");
    await click("Edit");
    expect((wrapper.get(".name").element as HTMLTextAreaElement).value).toBe("In progress");
    await click("Publish v1.1.0");
    expect(wrapper.emitted("notify")?.at(-1)).toEqual(["error", "Publish rejected"]);
    await click("Protocols");
    expect(wrapper.text()).toContain("Drafts (1)");
    await click("Resume");
    succeed = true;
    await click("Publish v1.1.0");
    expect(wrapper.emitted("published")).toBeTruthy();
    expect(wrapper.text()).not.toContain("Drafts (1)");
  } finally {
    wrapper.unmount();
    localStorage.clear();
  }
});

it("allows editing ANY published non-lab.guide protocol directly in Visual Canvas and publishes v1.1.0", async () => {
  const aimd = [
    "# Mendel Pea Cross",
    "## 1. Setup {#step:setup}",
    "- Trait: {{trait_pair}}",
    "- [ ] Pure line verified {#check:pure_ok required}",
  ].join("\n");
  const toml = [
    "[protocol]",
    'id = "mendel.pea-cross"',
    'version = "1.0.0"',
    'aimd_version = "2.0"',
    'title = "Mendel Pea Cross"',
    "[fields.trait_pair]",
    'type = "enum"',
    'label = "Trait Pair"',
    "[fields.trait_pair.params]",
    'values = ["Round/Wrinkled", "Yellow/Green"]',
  ].join("\n");
  const ir = buildDraftPreviewIr(aimd, toml);
  const protocol = {
    protocol_id: "mendel.pea-cross",
    title: "Mendel Pea Cross",
    version: "1.0.0",
    ir_digest: ir.ir_digest,
    created_at: "2026-12-13T10:00:00Z",
    published_by: "user",
    csv_compatible: true,
  };
  let publishedFiles: Record<string, string> | null = null;
  vi.mocked(invokeCommand).mockImplementation(async (name: string, args?: any) => {
    if (name === "protocols.get") {
      return {
        status: "executed",
        result: { ...protocol, ir, files: { "protocol.aimd": aimd, "protocol.toml": toml } },
      } as any;
    }
    if (name === "protocols.publish") {
      publishedFiles = args.files;
      return {
        status: "executed",
        result: { protocol_id: "mendel.pea-cross", version: "1.1.0", ir_digest: "sha256:new" },
      } as any;
    }
    return { status: "executed", result: { ir, ir_digest: ir.ir_digest } } as any;
  });

  const wrapper = mount(ProtocolsView, {
    props: {
      orgId: "lab",
      userId: "user",
      projectId: "project",
      registry: createCoreWidgetRegistry(),
      protocols: [protocol],
      typeFallbacks: {},
    },
    global: { stubs: { AimdNotebookRenderer: true, Motion: { template: "<div><slot /></div>" } } },
  });

  try {
    // Non-lab.guide protocol now shows Edit button in Protocol Library!
    const editBtn = wrapper.find('[data-testid="edit-protocol-btn-mendel.pea-cross"]');
    expect(editBtn.exists()).toBe(true);
    await editBtn.trigger("click");
    await flushPromises();

    // Opens directly in the modern Visual Canvas (NOT legacy source mode!)
    expect(wrapper.find('[data-testid="visual-protocol-canvas"]').exists()).toBe(true);
    expect((wrapper.get(".name").element as HTMLTextAreaElement).value).toBe("Mendel Pea Cross");

    await wrapper.get(".name").setValue("Mendel Pea Cross (Revised)");
    const pubBtn = wrapper.findAll("button").find((b) => b.text().includes("Publish v1.1.0"));
    expect(pubBtn).toBeTruthy();
    await pubBtn!.trigger("click");
    await flushPromises();

    expect(publishedFiles).not.toBeNull();
    expect(publishedFiles!["protocol.toml"]).toContain('id = "mendel.pea-cross"');
    expect(publishedFiles!["protocol.toml"]).toContain('version = "1.1.0"');
    expect(publishedFiles!["protocol.toml"]).toContain('title = "Mendel Pea Cross (Revised)"');
  } finally {
    wrapper.unmount();
    localStorage.clear();
  }
});

it("uses custom in-app UiConfirmModal instead of native window.confirm when deleting a local draft", async () => {
  const confirmSpy = vi.spyOn(window, "confirm").mockImplementation(() => {
    throw new Error("Native window.confirm must never be called");
  });
  const wrapper = mount(ProtocolsView, {
    attachTo: document.body,
    props: {
      orgId: "lab",
      userId: "user",
      projectId: "project",
      registry: createCoreWidgetRegistry(),
      protocols: [],
      typeFallbacks: {},
    },
    global: {
      stubs: {
        AimdNotebookRenderer: true,
        Motion: { template: "<div><slot /></div>" },
        AnimatePresence: { template: "<div><slot /></div>" },
      },
    },
  });

  try {
    // Create a local draft and return to library
    await wrapper.get('[data-testid="toggle-author-protocol-btn"]').trigger("click");
    await flushPromises();
    await wrapper.get(".name").setValue("Mendel Local Draft");
    const backBtn = wrapper.findAll("button").find((b) => b.text().trim() === "Protocols");
    await backBtn!.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Drafts (1)");

    // Click trash icon -> custom Airalogy confirm modal opens without calling window.confirm
    await wrapper.get('button[aria-label="Delete draft"]').trigger("click");
    await flushPromises();
    expect(confirmSpy).not.toHaveBeenCalled();

    const modal = document.body.querySelector('[data-testid="protocol-confirm-modal"]');
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain("Delete local draft?");
    expect(modal?.textContent).toContain("Mendel Local Draft");

    // Cancel preserves the draft
    (document.body.querySelector('[data-testid="confirm-dialog-cancel"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(wrapper.text()).toContain("Drafts (1)");

    // Confirm removes the draft
    await wrapper.get('button[aria-label="Delete draft"]').trigger("click");
    await flushPromises();
    (document.body.querySelector('[data-testid="confirm-dialog-accept"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(wrapper.text()).not.toContain("Drafts (1)");
  } finally {
    confirmSpy.mockRestore();
    wrapper.unmount();
    localStorage.clear();
  }
});

it("previews only the verified base revision and saves per-field choices without sample data", async () => {
  const base = newGuide();
  base.title = "Batch log";
  const step = base.steps[0]!;
  step.title = "Log";
  step.entries = [
    { id: "batch", label: "Batch", type: "string", required: true, unit: "" },
    { id: "site", label: "Site", type: "string", required: false, unit: "" },
    { id: "count", label: "Count", type: "integer", required: false, unit: "" },
    { id: "private_id", label: "Private", type: "string", required: false, unit: "",
      security: { classification: "sensitive", redact_external: true } },
  ];
  const files = guideFiles(base);
  const ir = buildDraftPreviewIr(files["protocol.aimd"]!, files["protocol.toml"]!);
  expect(ir._compile_error).toBeUndefined();
  const protocol = { protocol_id: ir.protocol.id, title: base.title, version: ir.protocol.version,
    ir_digest: ir.ir_digest, created_at: "", published_by: "user", csv_compatible: false };
  const record = {
    record_id: "one", lifecycle_state: "committed",
    protocol_ref: { id: protocol.protocol_id, version: "1.0.0", ir_digest: ir.ir_digest },
    data: { batch: "Trial-A72", site: "Site-234", count: 27, private_id: "must-not-be-shown" },
  };
  const received: unknown[] = [];
  let published = "";
  vi.mocked(invokeCommand).mockImplementation(async (name: string, args?: any) => {
    if (name === "records.list") {
      received.push(args);
      return { status: "executed", result: {
        items: [record], verification: { one: { integrity_verified: true, chain_verified: true } },
      } } as any;
    }
    if (name === "protocols.publish") published = args.files["protocol.toml"];
    if (name === "protocols.compile_preview") {
      const next = buildDraftPreviewIr(args.files["protocol.aimd"], args.files["protocol.toml"]);
      return { status: "executed", result: { ir: next, ir_digest: next.ir_digest } } as any;
    }
    return { status: "executed", result: { ...protocol, ir, files } } as any;
  });
  const wrapper = mount(ProtocolsView, {
    attachTo: document.body,
    props: { orgId: "lab", userId: "user", projectId: "history-test", registry: createCoreWidgetRegistry(),
      protocols: [protocol], typeFallbacks: {} },
    global: { stubs: { Motion: { template: "<div><slot /></div>" } } },
  });
  const history = (label: string) => wrapper.find('[aria-label="Recent values for ' + label + '"]');
  const setting = () => wrapper.get<HTMLInputElement>('[aria-label="Suggest recent values"]');
  const selectField = (n: number) => wrapper.get('[aria-label="Step 1 item ' + n + '"]').trigger("click");
  const click = async (label: string) => {
    await wrapper.findAll("button").find(b => b.text().trim() === label)!.trigger("click");
    await flushPromises();
  };
  try {
    await click("Edit");
    expect(received).toEqual([{ project_id: "history-test", protocol_id: ir.protocol.id, protocol_version: "1.0.0" }]);
    expect(history("Count").exists()).toBe(false);
    expect(history("Private").exists()).toBe(false);
    await history("Batch").trigger("click");
    expect(wrapper.get('[role="listbox"]').text()).toContain("v1.0.0");
    expect(wrapper.get('[role="option"]').text()).toBe("Trial-A72");
    await wrapper.get('[role="option"]').trigger("click");
    const batch = () => wrapper.get<HTMLInputElement>('[data-entry="batch"]').element.value;
    expect(batch()).toBe("Trial-A72");
    await selectField(1);
    expect(setting().element.checked).toBe(true);
    await setting().setValue(false);
    expect(history("Batch").exists()).toBe(false);
    expect(history("Site").exists()).toBe(true);
    expect(batch()).toBe("Trial-A72");
    await selectField(3);
    expect(setting().element.checked).toBe(false);
    await setting().setValue(true);
    await history("Count").trigger("click");
    expect(wrapper.get('[role="option"]').text()).toBe("27");
    await wrapper.get('[role="option"]').trigger("click");
    expect(wrapper.get<HTMLInputElement>('[data-entry="count"]').element.value).toBe("27");
    await selectField(4);
    expect(wrapper.find('[aria-label="Suggest recent values"]').exists()).toBe(false);
    await click("Protocols");
    const stored = Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i)!)).join("");
    expect(stored).not.toContain("Trial-A72");
    expect(stored).not.toContain("Site-234");
    expect(stored).not.toContain("must-not-be-shown");
    await click("Resume");
    expect(batch()).toBe("");
    expect(history("Batch").exists()).toBe(false);
    expect(history("Site").exists()).toBe(true);
    await history("Count").trigger("click");
    expect(wrapper.get('[role="option"]').text()).toBe("27");
    await click("Publish v1.1.0");
    expect(published).toContain("[fields.batch.params]\nrecent_values = false");
    expect(published).toContain("[fields.count.params]\nrecent_values = true");
    expect(published).not.toContain("Trial-A72");
    expect(published).toContain('classification = "sensitive"');
  } finally {
    wrapper.unmount();
    localStorage.clear();
  }
});
