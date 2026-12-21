import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import AgentCopilotStage from "../src/components/AgentCopilotStage.vue";

describe("DeepSeek-First Inline Quick-Connect & Model/Thinking Switcher in AgentCopilotStage", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("connects DeepSeek API inline with a single key and sends chosen model & reasoning_effort", async () => {
    let configured = false;
    let activeModel = "deepseek-flash";
    const capturedCalls: Array<{ op: string; body: Record<string, unknown> }> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (url.includes("/api/commands/agents.list_threads")) {
        return new Response(JSON.stringify({ status: "ok", result: { items: [] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/commands/agents.list")) {
        return new Response(
          JSON.stringify({
            status: "ok",
            result: {
              project_id: "proj_ds",
              installed_count: 1,
              drivers: [
                {
                  plugin_id: "airalogy.agent.deepseek-harness",
                  driver_id: "deepseek-harness",
                  job_type: "airalogy.agent.deepseek-harness/run",
                  name: "DeepSeek Harness",
                  short_name: "DSH",
                  binary: "dsh",
                  env_binary_var: "AIRALOGY_DSH_BIN",
                  protocol: "anthropic-messages",
                  supports_mcp: true,
                  priority: 100,
                  description: "DeepSeek Harness",
                  installed: true,
                  resolved_path: "/usr/local/bin/dsh",
                  version: "0.3.0",
                  web_console_url: null,
                },
              ],
              project_config: {
                default_driver: "auto",
                permission_mode: "workspace-write",
                timeout_ms: 180000,
                default_model: "",
              },
              gateway_binding: configured
                ? {
                    configured: true,
                    backend_id: "deepseek",
                    backend_title: "DeepSeek",
                    source: "deepseek",
                    base_url: "https://api.deepseek.com/v1",
                    default_model: activeModel,
                    available_models: ["deepseek-flash", "deepseek-v4-pro"],
                    model_groups: [
                      {
                        provider_id: "deepseek",
                        provider_title: "DeepSeek",
                        models: [
                          { id: "deepseek-flash", label: "DeepSeek-V4.1-Flash", badge: "1M" },
                          { id: "deepseek-v4-pro", label: "DeepSeek-V4-Pro", badge: "1M" },
                        ],
                      },
                    ],
                    quick_connect: {
                      backend_id: "deepseek",
                      title: "DeepSeek",
                      plugin_id: "airalogy.deepseek-api",
                      operation: "deepseek_api.configure",
                      docs_url: "https://platform.deepseek.com",
                      route_hash: "#deepseek-api",
                      default_model: "deepseek-flash",
                      catalog_models: [
                        { id: "deepseek-flash", label: "DeepSeek-V4.1-Flash", badge: "1M" },
                        { id: "deepseek-v4-pro", label: "DeepSeek-V4-Pro", badge: "1M" },
                      ],
                    },
                  }
                : {
                    configured: false,
                    backend_id: "unconfigured",
                    backend_title: "Unconfigured",
                    source: "unconfigured",
                    base_url: null,
                    default_model: null,
                    available_models: [],
                    model_groups: [],
                    quick_connect: {
                      backend_id: "deepseek",
                      title: "DeepSeek",
                      plugin_id: "airalogy.deepseek-api",
                      operation: "deepseek_api.configure",
                      docs_url: "https://platform.deepseek.com",
                      route_hash: "#deepseek-api",
                      default_model: "deepseek-flash",
                      catalog_models: [
                        { id: "deepseek-flash", label: "DeepSeek-V4.1-Flash", badge: "1M" },
                        { id: "deepseek-v4-pro", label: "DeepSeek-V4-Pro", badge: "1M" },
                      ],
                    },
                  },
              dsh_web_console: { available: false, console_url: "" },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/commands/deepseek_api.configure")) {
        capturedCalls.push({ op: "deepseek_api.configure", body });
        configured = true;
        activeModel = String(body.default_model || "deepseek-flash");
        return new Response(
          JSON.stringify({
            status: "executed",
            result: {
              enabled: true,
              configured: true,
              ready: true,
              default_model: activeModel,
              keys: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/commands/agents.send_message")) {
        capturedCalls.push({ op: "agents.send_message", body });
        return new Response(
          JSON.stringify({
            status: "executed",
            result: {
              thread_id: "agthr_1",
              title: "Test",
              run_id: "agrun_1",
              driver_id: "deepseek-harness",
              status: "succeeded",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/commands/agents.get_thread")) {
        return new Response(
          JSON.stringify({
            status: "ok",
            result: {
              thread: {
                thread_id: "agthr_1",
                project_id: "proj_ds",
                title: "Test",
                driver_id: "deepseek-harness",
                permission_mode: "workspace-write",
                created_by: "admin",
                created_at: "2026-12-14T00:00:00Z",
                updated_at: "2026-12-14T00:00:00Z",
              },
              messages: [],
              active_run_id: null,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/container/context")) {
        return new Response(JSON.stringify({ skills: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ status: "ok", result: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const wrapper = mount(AgentCopilotStage, {
      props: {
        orgId: "org_demo",
        canManageAi: true,
        projectId: "proj_ds",
        projectName: "DeepSeek Lab",
        layoutMode: "center",
        activeStageView: "agent_chat",
        protocols: [],
        plugins: [],
        followStageEnabled: true,
      },
    });

    await flushPromises();

    // 1. Inline Connect DeepSeek card is rendered immediately when unconfigured
    expect(wrapper.find('[data-testid="copilot-gateway-warning"]').text()).toContain("Connect DeepSeek API");
    const field = wrapper.get('[data-testid="copilot-deepseek-key-input"]');
    await field.setValue("ordinary-sign-in-password");
    await wrapper.find("form.deepseek-qc-form").trigger("submit.prevent");
    expect(capturedCalls.find(c => c.op === "deepseek_api.configure")).toBeUndefined();
    await field.setValue("sk-deepseek-inline-test");
    expect((field.element as HTMLTextAreaElement).value).not.toContain("inline");
    await wrapper.find("form.deepseek-qc-form").trigger("submit.prevent");
    await flushPromises();

    const cfgCall = capturedCalls.find((c) => c.op === "deepseek_api.configure");
    expect(cfgCall?.body.api_key).toBe("sk-deepseek-inline-test");
    expect(cfgCall?.body.default_model).toBe("deepseek-flash");
    expect(cfgCall?.body.verify).toBe(true);
    expect(wrapper.find('[data-testid="copilot-gateway-warning"]').exists()).toBe(false);

    // 2. Open DeepSeek Harness-style Searchable Grouped Model & Reasoning picker, search "Pro", pick V4 Pro + High thinking
    await wrapper.find('[data-testid="copilot-model-picker-btn"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="copilot-model-menu"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="copilot-model-menu"]').text()).toContain("DeepSeek-V4.1-Flash");
    await wrapper.find('[data-testid="copilot-model-search"]').setValue("V4-Pro");
    await flushPromises();
    expect(wrapper.find('[data-testid="copilot-model-option-deepseek-flash"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="copilot-model-option-deepseek-v4-pro"]').exists()).toBe(true);
    await wrapper.find('[data-testid="copilot-effort-high"]').trigger("click");
    await wrapper.find('[data-testid="copilot-model-option-deepseek-v4-pro"]').trigger("click");
    await flushPromises();

    await wrapper.find('[data-testid="copilot-prompt-input"]').setValue("Analyze PCR melt curve");
    await wrapper.find('[data-testid="copilot-send-btn"]').trigger("click");
    await flushPromises();

    const sendCall = capturedCalls.find((c) => c.op === "agents.send_message");
    expect(sendCall?.body.model).toBe("deepseek-v4-pro");
    expect(sendCall?.body.reasoning_effort).toBe("high");
  });

  it("switches ready AI providers inline from the model picker and exposes direct AI Gateway settings shortcut", async () => {
    let activeBackend = "deepseek";
    const capturedCalls: Array<{ op: string; body: Record<string, unknown> }> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (url.includes("/api/commands/agents.list_threads")) {
        return new Response(JSON.stringify({ status: "ok", result: { items: [] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/commands/agents.list")) {
        const isMagpie = activeBackend === "magpie";
        return new Response(
          JSON.stringify({
            status: "ok",
            result: {
              project_id: "proj_ds",
              installed_count: 1,
              drivers: [
                {
                  plugin_id: "airalogy.agent.deepseek-harness",
                  driver_id: "deepseek-harness",
                  job_type: "airalogy.agent.deepseek-harness/run",
                  name: "DeepSeek Harness",
                  short_name: "DSH",
                  binary: "dsh",
                  env_binary_var: "AIRALOGY_DSH_BIN",
                  protocol: "anthropic-messages",
                  supports_mcp: true,
                  priority: 100,
                  description: "DeepSeek Harness",
                  installed: true,
                  resolved_path: "/usr/local/bin/dsh",
                  version: "0.3.0",
                  web_console_url: null,
                },
              ],
              project_config: {
                default_driver: "auto",
                permission_mode: "workspace-write",
                timeout_ms: 180000,
                default_model: "",
              },
              gateway_binding: {
                configured: true,
                backend_id: isMagpie ? "magpie" : "deepseek",
                backend_title: isMagpie ? "Magpie" : "DeepSeek",
                source: isMagpie ? "magpie" : "deepseek",
                base_url: isMagpie ? "http://127.0.0.1:8787/v1" : "https://api.deepseek.com/v1",
                default_model: isMagpie ? "auto/glm-5.3-flash" : "deepseek-flash",
                available_models: isMagpie
                  ? ["auto/glm-5.3-flash", "auto/claude-opus-5-5"]
                  : ["deepseek-flash", "deepseek-v4-pro"],
                model_groups: isMagpie
                  ? [
                      {
                        provider_id: "magpie",
                        provider_title: "Magpie",
                        models: [
                          { id: "auto/glm-5.3-flash" },
                          { id: "auto/claude-opus-5-5" },
                        ],
                      },
                    ]
                  : [
                      {
                        provider_id: "deepseek",
                        provider_title: "DeepSeek",
                        models: [
                          { id: "deepseek-flash", label: "DeepSeek-V4.1-Flash", badge: "1M" },
                          { id: "deepseek-v4-pro", label: "DeepSeek-V4-Pro", badge: "1M" },
                        ],
                      },
                    ],
                providers: [
                  {
                    backend_id: "deepseek",
                    title: "DeepSeek",
                    category: "vendor_api",
                    ready: true,
                    active: !isMagpie,
                    default_model: "deepseek-flash",
                  },
                  {
                    backend_id: "magpie",
                    title: "Magpie",
                    category: "gateway_sidecar",
                    ready: true,
                    active: isMagpie,
                    default_model: "auto/glm-5.3-flash",
                  },
                  {
                    backend_id: "new-api",
                    title: "New API",
                    category: "gateway_sidecar",
                    ready: false,
                    active: false,
                    default_model: "",
                  },
                ],
                quick_connect: null,
              },
              dsh_web_console: { available: false, console_url: "" },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/commands/ai_gateway.configure")) {
        capturedCalls.push({ op: "ai_gateway.configure", body });
        activeBackend = String(body.active_backend || "deepseek");
        return new Response(
          JSON.stringify({
            status: "executed",
            result: {
              org_id: "org_demo",
              active_policy: activeBackend,
              effective: { ready: true, backend_id: activeBackend },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/container/context")) {
        return new Response(JSON.stringify({ skills: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ status: "ok", result: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const wrapper = mount(AgentCopilotStage, {
      props: {
        orgId: "org_demo",
        projectId: "proj_ds",
        projectName: "DeepSeek Lab",
        layoutMode: "center",
        activeStageView: "agent_chat",
        protocols: [],
        plugins: [],
        followStageEnabled: true,
      },
    });
    await flushPromises();

    // Open model picker -> both ready providers + direct AI Gateway footer shortcut are visible
    await wrapper.find('[data-testid="copilot-model-picker-btn"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-testid="copilot-provider-chip-deepseek"]').classes()).toContain("active");
    expect(wrapper.find('[data-testid="copilot-provider-chip-magpie"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="copilot-open-gateway-btn"]').exists()).toBe(true);

    // 1-click inline switch from DeepSeek -> Magpie
    await wrapper.find('[data-testid="copilot-provider-chip-magpie"]').trigger("click");
    await flushPromises();

    const switchCall = capturedCalls.find((c) => c.op === "ai_gateway.configure");
    expect(switchCall?.body.active_backend).toBe("magpie");
    expect(wrapper.find('[data-testid="copilot-provider-chip-magpie"]').classes()).toContain("active");
    expect(wrapper.find('[data-testid="copilot-model-option-auto/claude-opus-5-5"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="copilot-model-picker-btn"]').text()).toContain("auto/glm-5.3-flash");

    // 1-click direct jump to AI Gateway settings
    await wrapper.find('[data-testid="copilot-open-gateway-btn"]').trigger("click");
    await flushPromises();
    expect(wrapper.emitted("openGatewayConfig")?.length).toBe(1);
    expect(wrapper.find('[data-testid="copilot-model-menu"]').exists()).toBe(false);
  });
});
