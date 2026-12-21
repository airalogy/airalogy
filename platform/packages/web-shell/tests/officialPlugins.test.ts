import { expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createCoreWidgetRegistry, type PluginPageContext } from "@airalogy/plugin-sdk-web";
import { pluginPageLoaders } from "virtual:airalogy-plugin-pages";
import { pluginWidgetLoaders } from "virtual:airalogy-plugin-widgets";
import AimdNotebookRenderer from "../src/components/AimdNotebookRenderer.vue";
import WidgetSlot from "../src/components/WidgetSlot.vue";
import PluginsView from "../src/views/PluginsView.vue";
import { PROTOCOL_TEMPLATES } from "../src/templates.js";
import { guideFiles, newGuide, newEntry, restoreGuide } from "../src/utils/protocolBuilder.js";
import { buildDraftPreviewIr } from "../src/utils/aimdNotebook.js";

it("renders zero-JS derived vocabulary types via core/enum inheritance and cancels disabled lazy plugin loads", async () => {
  const registry = createCoreWidgetRegistry();
  // 1. cn-demographics is now a zero-JS L3 preset pack (no pluginWidgetLoaders bundle!)
  expect(pluginWidgetLoaders["@airalogy/plugin-cn-demographics"]).toBeUndefined();
  const uri = "airalogy.cn-demographics/education-level";
  const spec = {
    title: "Education",
    extends: "airalogy.core/enum",
    root_type_uri: "airalogy.core/enum",
    preset_params: { values: ["本科", "硕士"] },
    wire_value_schema: { type: "string", enum: ["本科", "硕士"] },
  };
  registry.registerDerived(uri, "airalogy.core/enum", spec);
  const wrapper = mount(WidgetSlot, { props: { registry, typeUri: uri, modelValue: null } });
  await vi.waitFor(() => expect(wrapper.attributes("data-fallback")).toBe("false"));
  const input = wrapper.element.shadowRoot!.querySelector("select")!;
  input.value = "本科";
  input.dispatchEvent(new Event("change"));
  expect(wrapper.emitted("update:modelValue")).toEqual([["本科"]]);
  await wrapper.setProps({ modelValue: "本科", previousValue: "硕士", mode: "diff" });
  expect(wrapper.element.shadowRoot?.textContent).toContain("硕士 → 本科");
  registry.unregister(uri);
  await wrapper.setProps({ registryRevision: 2 });
  await vi.waitFor(() => expect(wrapper.text()).toContain("本科"));
  wrapper.unmount();

  // 2. Lazy load cancellation + plugin-object derivation on @airalogy/plugin-measure
  const measureLoader = pluginWidgetLoaders["@airalogy/plugin-measure"]!;
  expect(measureLoader).toBeTypeOf("function");
  registry.registerLazy("airalogy.measure/reading", measureLoader, { title: "Measurement" });
  const stale = registry.ensureLoaded("airalogy.measure/reading");
  registry.unregister("airalogy.measure/reading");
  expect(await stale).toBe(false);

  registry.registerLazy("airalogy.measure/reading", measureLoader, { title: "Measurement" });
  const odUri = "airalogy.bioprocess/od600-reading";
  registry.registerDerived(odUri, "airalogy.measure/reading", {
    title: "OD600 Biomass Density",
    root_type_uri: "airalogy.measure/reading",
    preset_params: { quantity: "OD600", unit: "AU", min: 0, max: 300, require_calibrated: true },
  });
  expect(await registry.ensureLoaded(odUri)).toBe(true);
  const odWrap = mount(WidgetSlot, { props: { registry, typeUri: odUri, modelValue: null } });
  await vi.waitFor(() => expect(odWrap.attributes("data-fallback")).toBe("false"));
  const numInput = odWrap.element.shadowRoot!.querySelector('input[type="number"]') as HTMLInputElement;
  numInput.value = "42.5";
  numInput.dispatchEvent(new Event("change"));
  expect(odWrap.emitted("update:modelValue")).toEqual([
    [{ type_uri: odUri, value: 42.5, unit: "AU", calibrated: true }],
  ]);
  odWrap.unmount();

  // 2b. Measurement widget renders friendly display aliases (`degR` -> `°R`, `wf` -> `Wiener Fuß`) while storing canonical unit keys
  const reaumurWrap = mount(WidgetSlot, {
    props: { registry, typeUri: "airalogy.measure/reading", params: { unit: "degR" }, modelValue: null },
  });
  await vi.waitFor(() => expect(reaumurWrap.attributes("data-fallback")).toBe("false"));
  expect(reaumurWrap.element.shadowRoot!.querySelector(".m-unit")?.textContent).toBe("°R");
  const rIn = reaumurWrap.element.shadowRoot!.querySelector('input[type="number"]') as HTMLInputElement;
  rIn.value = "14.5";
  rIn.dispatchEvent(new Event("change"));
  expect(reaumurWrap.emitted("update:modelValue")).toEqual([
    [{ type_uri: "airalogy.measure/reading", value: 14.5, unit: "°R", calibrated: true }],
  ]);
  reaumurWrap.unmount();

  const wfWrap = mount(WidgetSlot, {
    props: {
      registry,
      typeUri: "airalogy.measure/reading",
      params: { unit: "wf" },
      modelValue: { type_uri: "airalogy.measure/reading", value: 6.2, unit: "wf", calibrated: true },
      readonly: true,
    },
  });
  await vi.waitFor(() => expect(wfWrap.attributes("data-fallback")).toBe("false"));
  expect(wfWrap.element.shadowRoot!.querySelector(".m-pill")?.textContent).toBe("6.2 Wiener Fuß [CAL]");
  wfWrap.unmount();
});

it("keeps inventory names and locations readable, searchable and selectable in a long reference list", async () => {
  const registry = createCoreWidgetRegistry();
  const lotUri = "airalogy.inventory/lot-ref";
  registry.registerDerived(lotUri, "airalogy.core/entity-ref", {
    title: "Inventory Lot",
    root_type_uri: "airalogy.core/entity-ref",
    preset_params: { entity_type: "inventory.lot" },
  });
  const items = Array.from({ length: 35 }, (_, i) => ({
    item_id: `stock_${i}`,
    name: `Pisum sativum V${i} — Round Yellow ${i % 2 ? "Dwarf" : "Tall"}`,
    location: `Abbey Plot Bed ${i < 30 ? "A" : "B"}-${i}`,
  }));
  const invokeCommand = vi.fn().mockResolvedValue({ status: "ok", result: { items } });
  const onLotChange = vi.fn();
  const lotEl = document.createElement("div");
  document.body.appendChild(lotEl);
  const lotHandle = registry.resolve(lotUri).definition.mount(lotEl, {
    mode: "editor",
    readonly: false,
    disabled: false,
    value: { type_uri: "airalogy.core/entity-ref", entity_type: "inventory.lot", entity_id: "stock_34" },
    params: {},
    host: {
      projectId: "proj_1",
      invokeCommand,
      getExtensions: (<T = Record<string, unknown>>(pointId: string) =>
        (pointId === "airalogy.core/entity-providers"
          ? [
              {
                point: pointId,
                id: "inventory_lot",
                plugin_id: "airalogy.inventory",
                data: {
                  entity_type: "inventory.lot",
                  title: "Inventory Lots",
                  list_operation: "inventory.list",
                  items_path: "items",
                  id_field: "item_id",
                  label_field: "name",
                  meta_field: "location",
                },
              },
            ]
          : []) as unknown as import("@airalogy/spec").ActiveExtensionEntry<T>[]),
    },
    onChange: onLotChange,
  });
  const root = lotEl.shadowRoot!;
  const lookupBtn = root.querySelector<HTMLButtonElement>(".ref-trigger")!;
  expect(lookupBtn.getAttribute("role")).toBe("combobox");
  lookupBtn.click();
  await vi.waitFor(() => expect(root.querySelectorAll('[role="option"]')).toHaveLength(35));
  expect(invokeCommand).toHaveBeenCalledWith("inventory.list", { project_id: "proj_1" });
  expect(lookupBtn.getAttribute("aria-expanded")).toBe("true");
  expect(root.querySelector("details")?.open).toBe(false);
  const selected = root.querySelector<HTMLElement>('[aria-selected="true"]')!;
  expect(selected.querySelector(".asdk-option-check")).toBeTruthy();
  const name = selected.querySelector<HTMLElement>(".asdk-option-label")!;
  const location = selected.querySelector<HTMLElement>(".asdk-option-meta")!;
  expect(name.textContent).toBe(items[34]!.name);
  expect(location.textContent).toBe(items[34]!.location);
  expect(getComputedStyle(selected).flexShrink).toBe("0");
  expect(getComputedStyle(name).whiteSpace).toBe("normal");
  expect(getComputedStyle(location).whiteSpace).toBe("normal");

  const search = root.querySelector<HTMLInputElement>(".asdk-search-input")!;
  const key = (key: string) => search.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  search.value = "invalid";
  search.dispatchEvent(new Event("input"));
  key("Enter");
  expect(onLotChange).not.toHaveBeenCalled();
  search.value = "tall B-";
  search.dispatchEvent(new Event("input"));
  expect(root.querySelector(".asdk-search-count")?.textContent).toBe("3/35");
  key("ArrowDown");
  key("Enter");
  expect(onLotChange).toHaveBeenCalledExactlyOnceWith({
    type_uri: "airalogy.core/entity-ref",
    entity_type: "inventory.lot",
    entity_id: "stock_32",
  });
  expect(lookupBtn.getAttribute("aria-expanded")).toBe("false");
  expect(root.querySelector(".asdk-popover")).toBeNull();
  lotHandle.unmount();
  lotEl.remove();
});

it("collects multiple answers without trusting scores and displays a server check", async () => {
  const registry = createCoreWidgetRegistry();
  const typeUri = "airalogy.quiz/question";
  registry.registerLazy(typeUri, pluginWidgetLoaders["@airalogy/plugin-quiz"]!);
  await registry.ensureLoaded(typeUri);
  const el = document.createElement("div");
  const invokeCommand = vi
    .fn()
    .mockResolvedValue({ result: { status: "correct", earned_score: 4, max_score: 4 } });
  const onChange = vi.fn();
  const handle = registry.resolve(typeUri).definition.mount(el, {
    mode: "editor",
    readonly: false,
    disabled: false,
    value: null,
    params: { kind: "multiple", options: "A\nB" },
    host: { projectId: "p", invokeCommand },
    onChange,
  });
  const root = el.shadowRoot!;
  root.querySelectorAll("input").forEach((i) => {
    i.checked = true;
    i.dispatchEvent(new Event("change"));
  });
  const value = { type_uri: typeUri, answer: ["A", "B"] };
  expect(onChange).toHaveBeenLastCalledWith(value);
  root.querySelector("button")!.click();
  await vi.waitFor(() => expect(root.querySelector("output")?.textContent).toContain("4 / 4"));
  expect(invokeCommand).toHaveBeenCalledWith("quiz.preview", expect.objectContaining({ value }));
  handle.unmount();
});

it("keeps file and reference types through the form, preview and edit cycle", () => {
  const guide = newGuide();
  guide.title = "Review";
  const step = guide.steps[0]!;
  step.title = "Citations";
  for (const kind of ["file", "entity_ref", "record_ref"] as const)
    step.entries.push({ ...newEntry(kind), label: kind });
  const files = guideFiles(guide);
  const ir = buildDraftPreviewIr(files["protocol.aimd"]!, files["protocol.toml"]!);
  expect(ir.fields.vars.map((v: { type_uri: string }) => v.type_uri)).toEqual([
    "airalogy.core/file-ref",
    "airalogy.core/entity-ref",
    "airalogy.core/record-ref",
  ]);
  expect(guideFiles(restoreGuide(ir))).toEqual(files);
});

it.each([
  ["inventory", "Stock lots", { items: [], events: [] }],
  ["workflows", "New workflow", { definitions: [], runs: [] }],
  ["finance", "Submit an expense", { claims: [], roles: [], funds: [], payments: [] }],
] as const)("discovers and mounts the %s plugin through its route", async (slug, label, result) => {
  const module = await pluginPageLoaders["@airalogy/plugin-" + slug]!();
  const el = document.createElement("div");
  const invokeCommand = vi.fn().mockResolvedValue({ status: "ok", result });
  const notify = vi.fn();
  const ctx: PluginPageContext = {
    menuId: slug,
    routePath: "/",
    orgId: "org",
    projectId: "alpha",
    protocols: [],
    invokeCommand,
    notify,
    uploadArtifact: vi.fn(),
    emitChanged: vi.fn(),
    getArtifactUrl: vi.fn(),
  };
  const handle = module.default!.mount(el, ctx);
  await vi.waitFor(() => expect(el.shadowRoot!.textContent).toContain(label));
  expect(invokeCommand).toHaveBeenCalledWith(
    slug + ".list",
    slug === "finance" ? {} : { project_id: "alpha" },
  );
  if (slug === "inventory") {
    expect(el.shadowRoot!.querySelector('[data-follow-ref="tab:trait-match"]')?.textContent).toBe("Trait Match");
    expect(el.shadowRoot!.querySelector('[data-follow-ref="field:supplier"]')).not.toBeNull();
  }
  if (slug === "finance") expect(el.shadowRoot!.querySelector("[data-follow-ref]")).toBeNull();
  handle.update({ ...ctx, projectId: "beta" });
  expect(invokeCommand).toHaveBeenLastCalledWith(
    slug + ".list",
    slug === "finance" ? {} : { project_id: "beta" },
  );
  expect(notify).not.toHaveBeenCalled();
  handle.unmount();
});

it("retains preview input across compilation of the same form, never across drafts", async () => {
  const ir = buildDraftPreviewIr("# My guide\n\n{{var|comment: str}}\n");
  const wrapper = mount(AimdNotebookRenderer, {
    props: {
      mode: "preview",
      protocolIr: ir,
      authorSource: ir,
      registry: createCoreWidgetRegistry(),
      typeFallbacks: {},
    },
  });
  const input = () => wrapper.get<HTMLInputElement>('[data-testid="inline-var-comment"]');
  await input().setValue("Test response");
  await wrapper.setProps({ protocolIr: { ...ir, ir_digest: "newly compiled" } });
  expect(input().element.value).toBe("Test response");
  const extended = buildDraftPreviewIr("# My guide\n\n{{var|comment: str}}\n{{var|quantity: int}}\n");
  await wrapper.setProps({ protocolIr: extended });
  expect(input().element.value).toBe("Test response");
  await wrapper.setProps({ authorSource: { ...ir } });
  expect(input().element.value).toBe("");
  wrapper.unmount();
});

it("compiles and renders the All-Plugin Showcase Protocol covering every Stage 3 and core plugin type", () => {
  const showcase = PROTOCOL_TEMPLATES.find((t) => t.key === "all_plugin_showcase");
  expect(showcase).toBeTruthy();
  const ir = buildDraftPreviewIr(
    showcase!.files["protocol.aimd"]!,
    showcase!.files["protocol.toml"]!,
  );
  const typeUris = new Set(ir.fields.vars.map((v: { type_uri: string }) => v.type_uri));
  for (const expectedUri of [
    "airalogy.core/file-ref",
    "airalogy.core/entity-ref",
    "airalogy.core/record-ref",
    "airalogy.core/table",
    "airalogy.cn-demographics/gender",
    "airalogy.cn-demographics/ethnic-group",
    "airalogy.cn-demographics/province-level-region",
    "airalogy.cn-demographics/marital-status",
    "airalogy.cn-demographics/education-level",
    "airalogy.bio/dna-sequence",
    "airalogy.code/source-code",
    "acme.example/ph-reading",
    "airalogy.timer/countdown",
    "airalogy.quiz/question",
  ]) {
    expect(typeUris.has(expectedUri), `missing ${expectedUri}`).toBe(true);
  }
  const quizKinds = ir.fields.vars
    .filter((v: { type_uri: string }) => v.type_uri === "airalogy.quiz/question")
    .map((v: { params?: { kind?: string } }) => v.params?.kind);
  expect(new Set(quizKinds)).toEqual(
    new Set(["true_false", "single", "multiple", "blank", "open", "scale"]),
  );

  const wrapper = mount(AimdNotebookRenderer, {
    props: {
      mode: "preview",
      protocolIr: ir,
      registry: createCoreWidgetRegistry(),
      typeFallbacks: {},
    },
  });
  expect(wrapper.text()).toContain("全插件综合样本质控与实验准入方案");
  wrapper.unmount();
});

it("discovers and mounts @airalogy/plugin-ai-gateway unified Shadow-DOM control center without duplicate project bridge tabs", async () => {
  const loader = pluginPageLoaders["@airalogy/plugin-ai-gateway"];
  expect(loader).toBeTypeOf("function");
  const mod = await loader!();

  const overviewResult = {
    caller_is_admin: true,
    active_policy: "auto",
    global_default_model: "",
    effective: {
      ready: true,
      backend_id: "magpie",
      backend_title: "Magpie",
      source: "gateway_plugin",
      base_url: "http://127.0.0.1:3425/v1",
      api_key_masked: "sk-mag…1234",
      model: "group/lab-default",
    },
    backends: [
      {
        backend_id: "direct",
        title: "Direct API",
        plugin_id: "airalogy.ai-gateway",
        route_hash: "#ai-gateway",
        configured: false,
        ready: false,
        reachable: null,
        version: null,
        is_effective: false,
        base_url: "",
        api_key_configured: false,
        api_key_masked: "",
        keyless: false,
        default_model: "",
        source: "unconfigured",
        models: [],
        error: null,
      },
      {
        backend_id: "magpie",
        title: "Magpie",
        plugin_id: "airalogy.magpie",
        route_hash: "#magpie",
        configured: true,
        ready: true,
        reachable: true,
        version: "1.2.3",
        is_effective: true,
        base_url: "http://127.0.0.1:3425/v1",
        api_key_configured: true,
        api_key_masked: "sk-mag…1234",
        keyless: false,
        default_model: "group/lab-default",
        source: "org_secrets",
        models: ["group/lab-default", "deepseek/deepseek-chat"],
        error: null,
      },
      {
        backend_id: "new-api",
        title: "New API",
        plugin_id: "airalogy.new-api",
        route_hash: "#new-api",
        configured: false,
        ready: false,
        reachable: false,
        version: null,
        is_effective: false,
        base_url: "",
        api_key_configured: false,
        api_key_masked: "",
        keyless: false,
        default_model: "",
        source: "unconfigured",
        models: [],
        error: null,
      },
      {
        backend_id: "deepseek",
        title: "DeepSeek",
        category: "vendor_api",
        plugin_id: "airalogy.deepseek-api",
        route_hash: "#deepseek-api",
        enabled: true,
        configured: false,
        ready: false,
        reachable: null,
        version: null,
        is_effective: false,
        base_url: "https://api.deepseek.com/v1",
        api_key_configured: false,
        api_key_masked: "",
        keyless: false,
        default_model: "deepseek-flash",
        source: "unconfigured",
        models: ["deepseek-flash", "deepseek-v4-pro"],
        error: null,
      },
    ],
    models: ["group/lab-default", "deepseek/deepseek-chat"],
  };

  const invokeCommand = vi.fn().mockImplementation(async (opId: string) => {
    if (opId === "ai_gateway.list") return { status: "executed", result: overviewResult };
    return { status: "executed", result: {} };
  });

  const el = document.createElement("div");
  const ctx: PluginPageContext = {
    menuId: "project_ai_gateway",
    routePath: "/projects/:projectId/ai-gateway",
    orgId: "org_demo_lab",
    projectId: "proj_alpha",
    protocols: [],
    invokeCommand,
    notify: vi.fn(),
    uploadArtifact: vi.fn(),
    emitChanged: vi.fn(),
    getArtifactUrl: vi.fn(),
  };

  const handle = mod.default!.mount(el, ctx);
  await vi.waitFor(() =>
    expect(el.shadowRoot!.textContent).toContain("Ready · Magpie · group/lab-default"),
  );
  expect(invokeCommand).toHaveBeenCalledWith("ai_gateway.list", { project_id: "proj_alpha" });
  expect(el.shadowRoot!.textContent).toContain("Model API Providers");
  expect(el.shadowRoot!.textContent).toContain("DeepSeek");
  expect(el.shadowRoot!.textContent).toContain("Gateway Sidecars");
  expect(el.shadowRoot!.textContent).toContain("Custom OpenAI-Compatible Endpoint");
  expect(el.shadowRoot!.textContent).not.toContain("Airalogy 项目对接");

  handle.unmount();
});

it("keeps DeepSeek setup and daily settings separate from key and model management", async () => {
  const loader = pluginPageLoaders["@airalogy/plugin-deepseek-api"];
  expect(loader).toBeTypeOf("function");
  const mod = await loader!();

  const statusResult = {
    caller_is_admin: true,
    enabled: true,
    configured: true,
    ready: true,
    default_model: "deepseek-flash",
    active_key_masked: "sk-9a8…baa0",
    source: "org_secrets",
    env_key_detected: false,
    env_key_masked: "",
    legacy_org_key_present: false,
    docs_url: "https://platform.deepseek.com",
    endpoints: {
      anthropic: "https://api.deepseek.com/anthropic",
      openai: "https://api.deepseek.com/v1",
    },
    connection: { reachable: true, error: null },
    balance: { is_available: true, summary: "CNY 42.50", checked_at: "2026-12-14T00:00:00Z" },
    keys: [
      {
        key_id: "dsk_01",
        label: "Lab Primary",
        masked_preview: "sk-9a8…baa0",
        is_primary: true,
        enabled: true,
        last_status: "ok",
        last_error: null,
        last_tested_at: "2026-12-14T00:00:00Z",
        created_at: "2026-12-14T00:00:00Z",
      },
    ],
    models: ["deepseek-flash", "deepseek-v4-pro"],
    catalog: [
      {
        id: "deepseek-flash",
        label: "DeepSeek-V4.1-Flash",
        badge: "1M · Vision",
        context_window: "1M",
        vision: true,
        reasoning: true,
        source: "curated",
        enabled: true,
        is_default: true,
      },
      {
        id: "deepseek-v4-pro",
        label: "DeepSeek-V4-Pro",
        badge: "1M · Reasoning",
        context_window: "1M",
        vision: false,
        reasoning: true,
        source: "curated",
        enabled: true,
        is_default: false,
      },
    ],
    updated_at: "2026-12-14T00:00:00Z",
  };

  const invokeCommand = vi.fn().mockImplementation(async (opId: string) => {
    if (opId === "deepseek_api.status") return { status: "executed", result: statusResult };
    return { status: "executed", result: statusResult };
  });

  const el = document.createElement("div");
  const saved = { id: "key1", provider: "DeepSeek", plugin_id: "airalogy.deepseek-api", masked_preview: "••••-key", created_at: "" };
  const personal = { get: vi.fn().mockResolvedValue(null), save: vi.fn().mockResolvedValue(saved), connect: vi.fn() };
  const ctx: PluginPageContext = {
    accountCredentials: personal,
    menuId: "project_deepseek_api",
    routePath: "/projects/:projectId/deepseek-api",
    orgId: "org_demo_lab",
    projectId: "proj_alpha",
    protocols: [],
    invokeCommand,
    notify: vi.fn(),
    uploadArtifact: vi.fn(),
    emitChanged: vi.fn(),
    getArtifactUrl: vi.fn(),
  };

  // Browser form submission requires a connected form.
  document.body.append(el);
  const handle = mod.default!.mount(el, ctx);
  await vi.waitFor(() => expect(el.shadowRoot!.textContent).toContain("Connected"));
  expect(invokeCommand).toHaveBeenCalledWith("deepseek_api.status", {});
  expect(el.shadowRoot!.textContent).toContain("Lab Primary");
  expect(el.shadowRoot!.textContent).toContain("CNY 42.50");
  expect(el.shadowRoot!.textContent).toContain("DeepSeek-V4.1-Flash");
  expect(el.shadowRoot!.textContent).toContain("https://api.deepseek.com/anthropic");
  expect(el.shadowRoot!.querySelector('[data-testid="deepseek-enable-switch"]')).not.toBeNull();

  const root = el.shadowRoot!;
  expect(root.querySelector('[data-testid="deepseek-research-switch"]')?.getAttribute("aria-checked")).toBe("true");
  const click = (label: string) => Array.from(root.querySelectorAll("button"))
    .find((button) => button.textContent === label)!.click();
  expect(root.querySelector("details")!.open).toBe(false);
  expect(root.querySelector(".ds-detail")).toBeNull();
  expect(invokeCommand).toHaveBeenCalledTimes(1);
  click("Manage keys");
  click("Remove");
  expect(root.textContent).toContain("Confirm removal");
  click("Cancel");
  click("Add key");
  const keySelector = '[data-testid="deepseek-api-key-input"]';
  expect(root.querySelector(keySelector)).not.toBeNull();
  expect(root.querySelector('input[type="password"]')).toBeNull();
  click("Manage models");
  expect(root.querySelector('input[type="password"]')).toBeNull();
  expect(root.querySelector<HTMLInputElement>('[data-model-id="deepseek-flash"]')!.disabled).toBe(true);
  expect(invokeCommand).toHaveBeenCalledTimes(1);
  click("Done");
  const model = root.querySelector("select")!;
  model.value = "deepseek-v4-pro";
  model.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(ctx.emitChanged).toHaveBeenCalledTimes(1));
  expect(invokeCommand).toHaveBeenCalledWith("deepseek_api.configure", expect.objectContaining({
    default_model: "deepseek-v4-pro",
  }));

  const empty = { ...statusResult, keys: [], active_key_masked: "", configured: false, ready: false };
  invokeCommand.mockResolvedValueOnce({ status: "executed", result: empty });
  handle.update!({ ...ctx, orgId: "org_empty" });
  await vi.waitFor(() => expect(root.querySelector(keySelector)).not.toBeNull());
  const key = root.querySelector<HTMLTextAreaElement>(keySelector)!;
  expect(key.tagName).toBe("TEXTAREA");
  expect(key.hasAttribute("data-private-credential")).toBe(true);
  const count = invokeCommand.mock.calls.length;
  key.value = "synthetic-login-password";
  key.dispatchEvent(new Event("input"));
  click("Verify & connect");
  click("Save without testing");
  expect(invokeCommand.mock.calls.length).toBe(count);
  expect(key.value).not.toContain("synthetic");
  expect(personal.save).not.toHaveBeenCalled();
  key.value = "sk-synthetic-test-key";
  key.dispatchEvent(new Event("input"));
  const check = root.querySelector<HTMLInputElement>('.ds-connect input[type="checkbox"]')!;
  expect(check.checked).toBe(false);
  check.click();
  click("Verify & connect");
  await vi.waitFor(() => expect(ctx.emitChanged).toHaveBeenCalledTimes(2));
  expect(invokeCommand).toHaveBeenCalledWith("deepseek_api.configure", expect.objectContaining({
    api_key: "sk-synthetic-test-key", verify: true, make_primary: true,
  }));
  expect(personal.save).toHaveBeenCalledWith("sk-synthetic-test-key");
  expect(root.querySelector(keySelector)).toBeNull();
  personal.get.mockResolvedValue(saved);
  invokeCommand.mockResolvedValueOnce({ status: "executed", result: empty });
  handle.update!({ ...ctx, orgId: "org_another" });
  await vi.waitFor(() => expect(root.querySelector('[data-testid="deepseek-connect-saved"]')).not.toBeNull());
  expect(root.querySelector(keySelector)).toBeNull();
  expect(root.textContent).toContain("••••-key");
  expect(personal.connect).not.toHaveBeenCalled();
  click("Verify & connect");
  await vi.waitFor(() => expect(ctx.emitChanged).toHaveBeenCalledTimes(3));
  expect(personal.connect).toHaveBeenCalledWith("key1", { verify: true, makePrimary: true });
  invokeCommand.mockResolvedValueOnce({ status: "executed", result: { ...empty, caller_is_admin: false } });
  handle.update!({ ...ctx, orgId: "org_read_only" });
  await vi.waitFor(() => expect(root.textContent).toContain("An organization admin"));
  expect(root.querySelector('input[type="password"]')).toBeNull();
  expect(root.textContent).not.toContain("Manage models");

  handle.unmount();
  el.remove();
});

it("loads the standalone @airalogy/plugin-magpie Shadow-DOM page (pure native console without duplicate Airalogy bridge)", async () => {
  const loader = pluginPageLoaders["@airalogy/plugin-magpie"];
  expect(loader).toBeTypeOf("function");
  const mod = await loader!();

  const statusResult = {
    caller_is_admin: true,
    web_console: {
      available: true,
      allowed: true,
      proxy_path: "/_plugin_proxy/airalogy.magpie/",
      web_url: "http://127.0.0.1:13430",
      web_url_configured: true,
      web_key_configured: true,
    },
    connection: {
      configured: true,
      ready: true,
      reachable: true,
      internal_url: "http://127.0.0.1:3425",
      public_url: "http://127.0.0.1:3425",
      base_url: "http://127.0.0.1:3425/v1",
      default_model: "group/lab-default",
      magpie_version: "1.2.3",
      api_key_configured: true,
      api_key_masked: "sk-mag…1234",
      admin_key_configured: true,
      error: null,
    },
    models: [{ id: "deepseek/deepseek-chat" }],
    routing_groups: [{ id: "lab-default", name: "Lab Default", ref: "group/lab-default", disabled: false }],
  };

  const invokeCommand = vi.fn().mockImplementation(async (opId: string) => {
    if (opId === "magpie.status") return { status: "executed", result: statusResult };
    return { status: "executed", result: {} };
  });

  const el = document.createElement("div");
  const ctx: PluginPageContext = {
    menuId: "project_magpie",
    routePath: "/projects/:projectId/magpie",
    orgId: "org_demo_lab",
    projectId: "proj_alpha",
    protocols: [],
    invokeCommand,
    notify: vi.fn(),
    uploadArtifact: vi.fn(),
    emitChanged: vi.fn(),
    getArtifactUrl: vi.fn(),
  };

  const handle = mod.default!.mount(el, ctx);
  await vi.waitFor(() => expect(el.shadowRoot!.textContent).toContain("Online · v1.2.3"));

  const iframe = el.shadowRoot!.querySelector<HTMLIFrameElement>(
    'iframe[data-testid="magpie-native-console-iframe"]',
  );
  expect(iframe).toBeTruthy();
  expect(iframe!.getAttribute("src")).toBe("/_plugin_proxy/airalogy.magpie/");
  expect(el.shadowRoot!.textContent).not.toContain("Airalogy 项目对接");
  expect(el.shadowRoot!.textContent).not.toContain("AI Gateway · Magpie");

  handle.unmount();
});

it("loads the standalone @airalogy/plugin-new-api Shadow-DOM page (pure native console without duplicate Airalogy bridge)", async () => {
  const loader = pluginPageLoaders["@airalogy/plugin-new-api"];
  expect(loader).toBeTypeOf("function");
  const mod = await loader!();

  const statusResult = {
    caller_is_admin: true,
    web_console: {
      available: true,
      allowed: true,
      console_url: "http://127.0.0.1:13000",
      embed_mode: "same-site-origin-iframe",
    },
    connection: {
      configured: true,
      ready: true,
      reachable: true,
      internal_url: "http://127.0.0.1:13000",
      public_url: "http://127.0.0.1:13000",
      base_url: "http://127.0.0.1:13000/v1",
      console_url: "http://127.0.0.1:13000",
      default_model: "deepseek-chat",
      default_group: "default",
      version: "v0.99.0",
      system_name: "New API",
      api_key_configured: true,
      api_key_masked: "sk-dem…9999",
      access_token_configured: true,
      error: null,
    },
    models: ["deepseek-chat", "gpt-4o-mini"],
  };

  const invokeCommand = vi.fn().mockImplementation(async (opId: string) => {
    if (opId === "new_api.status") return { status: "executed", result: statusResult };
    return { status: "executed", result: {} };
  });

  const el = document.createElement("div");
  const ctx: PluginPageContext = {
    menuId: "project_new_api",
    routePath: "/projects/:projectId/new-api",
    orgId: "org_demo_lab",
    projectId: "proj_alpha",
    protocols: [],
    invokeCommand,
    notify: vi.fn(),
    uploadArtifact: vi.fn(),
    emitChanged: vi.fn(),
    getArtifactUrl: vi.fn(),
  };

  const handle = mod.default!.mount(el, ctx);
  await vi.waitFor(() => expect(el.shadowRoot!.textContent).toContain("New API Online · v0.99.0"));

  const iframe = el.shadowRoot!.querySelector<HTMLIFrameElement>(
    'iframe[data-testid="new-api-native-console-iframe"]',
  );
  expect(iframe).toBeTruthy();
  expect(iframe!.getAttribute("src")).toBe("http://127.0.0.1:13000");
  expect(el.shadowRoot!.textContent).not.toContain("Airalogy 项目对接");
  expect(el.shadowRoot!.textContent).not.toContain("AI Gateway · New API");

  handle.unmount();
});

it("keeps external agent runtime headless (no custom chat page) and renders brand avatars in Plugin Manager", () => {
  // Independent external agent plugins do not hijack a custom chat/dispatcher page
  expect(pluginPageLoaders["@airalogy/plugin-agent-runtime"]).toBeUndefined();
  expect(pluginPageLoaders["@airalogy/plugin-agent-deepseek-harness"]).toBeUndefined();
  expect(pluginPageLoaders["@airalogy/plugin-agent-claude-code"]).toBeUndefined();
  expect(pluginPageLoaders["@airalogy/plugin-agent-codex"]).toBeUndefined();

  const dshSvg = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMiIgcj0iMTAiIGZpbGw9IiM0RDZCRkUiLz48L3N2Zz4=";
  const claudeSvg = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMiIgcj0iMTAiIGZpbGw9IiNEOTc3NTciLz48L3N2Zz4=";

  const wrapper = mount(PluginsView, {
    props: {
      canManage: true,
      plugins: [
        {
          id: "airalogy.agents",
          version: "1.0.0",
          name: "External Agent Runtime",
          description: "Headless L1 external agent foundation",
          icon: dshSvg,
          kind: "domain",
          layer: "foundation",
          trust_tier: "official_isolated",
          enabled: true,
          storage_schema: "plugin_agents",
          extension_points: [{ id: "airalogy.agents/providers", title: "External Agent Providers" }],
          dependents: [
            { id: "airalogy.agent.deepseek-harness", optional: false, enabled: true },
            { id: "airalogy.agent.claude-code", optional: false, enabled: true },
          ],
          contributions: { pages: [], has_routes: false, operation_count: 5, job_count: 1, components: [] },
        },
        {
          id: "airalogy.agent.deepseek-harness",
          version: "1.0.0",
          name: "DeepSeek Harness",
          description: "DeepSeek Harness autonomous agent provider",
          icon: dshSvg,
          kind: "domain",
          layer: "domain",
          trust_tier: "official_isolated",
          enabled: true,
          storage_schema: null,
          dependencies: [{ id: "airalogy.agents", version_range: "^1.0.0", optional: false, enabled: true }],
          contributed_extensions: [{ point: "airalogy.agents/providers", id: "deepseek-harness" }],
          contributions: { pages: [], has_routes: false, operation_count: 0, job_count: 0, components: [] },
        },
        {
          id: "airalogy.agent.claude-code",
          version: "1.0.0",
          name: "Claude Code",
          description: "Anthropic Claude Code agent provider",
          icon: claudeSvg,
          kind: "domain",
          layer: "domain",
          trust_tier: "official_isolated",
          enabled: true,
          storage_schema: null,
          dependencies: [{ id: "airalogy.agents", version_range: "^1.0.0", optional: false, enabled: true }],
          contributed_extensions: [{ point: "airalogy.agents/providers", id: "claude-code" }],
          contributions: { pages: [], has_routes: false, operation_count: 0, job_count: 0, components: [] },
        },
      ],
    },
  });

  const rowAvatars = wrapper.findAll('[data-testid="plugin-row-avatar"]');
  expect(rowAvatars.length).toBe(3);
  expect(rowAvatars[0]!.attributes("src")).toBe(dshSvg);

  const detailAvatar = wrapper.find('[data-testid="plugin-detail-avatar"]');
  expect(detailAvatar.exists()).toBe(true);
  expect(detailAvatar.attributes("src")).toBe(dshSvg);
  wrapper.unmount();
});
