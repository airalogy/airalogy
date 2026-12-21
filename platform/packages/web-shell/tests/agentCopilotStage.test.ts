import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import App from "../src/App.vue";

const DSH_SVG =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMiIgcj0iMTAiIGZpbGw9IiM0RDZCRkUiLz48L3N2Zz4=";
const CLAUDE_SVG =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMiIgcj0iMTAiIGZpbGw9IiNEOTc3NTciLz48L3N2Zz4=";

describe("Spatial Agent Co-Pilot Stage (`App.vue` + `AgentCopilotStage.vue`)", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    window.location.hash = "";
  });

  it("defaults to DeepSeek Harness (dsh), auto-docks chat to the side and switches Airalogy views live as MCP activities stream in, supports Follow View pause, and executes inline approvals", async () => {
    let threadPollCount = 0;
    const approvedOps: string[] = [];
    const sentPayloads: Array<Record<string, unknown>> = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const jsonResp = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), {
          status,
          headers: { "Content-Type": "application/json" },
        });

      if (url.endsWith("/api/ui/bootstrap")) {
        return jsonResp({
          organization: { id: "org_demo_lab", name: "Demo Lab" },
          auth: { authenticated: false, auth_required: false, user: null },
          pending_approvals_count: 0,
          menus: {
            project_sidebar: [
              { id: "project_overview", slot: "project.sidebar", group: "core", label: "Overview", route_path: "/overview", order: 10, plugin_id: "airalogy.core" },
              { id: "project_protocols", slot: "project.sidebar", group: "core", label: "Protocols", route_path: "/protocols", order: 20, plugin_id: "airalogy.core" },
              { id: "project_records", slot: "project.sidebar", group: "core", label: "Records", route_path: "/records", order: 30, plugin_id: "airalogy.core" },
            ],
          },
          web_routes: [],
          permission_domains: [],
          types: {},
          aimd_blocks: {},
          extensions: {},
          plugins: [
            {
              id: "airalogy.agents",
              version: "1.0.0",
              name: "External Agent Runtime",
              description: "Headless L1 external agent foundation",
              icon: DSH_SVG,
              kind: "domain",
              layer: "foundation",
              trust_tier: "official_isolated",
              enabled: true,
              storage_schema: "plugin_agents",
            },
            {
              id: "airalogy.agent.deepseek-harness",
              version: "1.0.0",
              name: "DeepSeek Harness",
              description: "DSH autonomous agent",
              icon: DSH_SVG,
              kind: "domain",
              layer: "domain",
              trust_tier: "official_isolated",
              enabled: true,
              storage_schema: null,
            },
            {
              id: "airalogy.agent.claude-code",
              version: "1.0.0",
              name: "Claude Code",
              description: "Claude Code agent",
              icon: CLAUDE_SVG,
              kind: "domain",
              layer: "domain",
              trust_tier: "official_isolated",
              enabled: true,
              storage_schema: null,
            },
          ],
        });
      }

      if (url.includes("/api/orgs/") && url.endsWith("/projects")) {
        return jsonResp({
          items: [
            {
              project_id: "proj_alpha",
              org_id: "org_demo_lab",
              slug: "alpha-pcr",
              name: "Alpha PCR Study",
              description: "Spatial Co-Pilot test project",
              direct_risk_ceiling: "medium",
              created_at: "2026-12-12T10:00:00Z",
            },
          ],
        });
      }

      if (url.includes("/api/approvals/op_pending_1/approve-and-execute")) {
        approvedOps.push("op_pending_1");
        return jsonResp({ status: "executed", result: { protocol_id: "demo.pcr", version: "2.0.0" } });
      }

      if (url.includes("/api/approvals")) {
        return jsonResp({ items: [] });
      }

      if (url.includes("/api/audit-events")) {
        return jsonResp({ items: [] });
      }

      if (url.includes("/api/visual/sessions/sync")) {
        return jsonResp({
          session_id: "vsess_1",
          snapshot_id: "vsnap_1",
          captured_at: "2026-12-12T10:00:00Z",
          visual_media: { svg_artifact_id: null, svg_url: null, png_artifact_id: null, png_url: null },
        });
      }

      if (url.includes("/api/commands/protocols.list")) {
        return jsonResp({
          status: "executed",
          result: {
            items: [
              { protocol_id: "demo.pcr", version: "1.0.0", title: "Standard PCR Amplification", ir_digest: "sha256:111" },
            ],
          },
        });
      }

      if (url.includes("/api/commands/protocols.get")) {
        return jsonResp({
          status: "executed",
          result: {
            protocol_id: "demo.pcr",
            version: "1.0.0",
            ir_digest: "sha256:111",
            ir: {
              protocol: { id: "demo.pcr", version: "1.0.0", title: "Standard PCR Amplification" },
              fields: { vars: [] },
              steps: [],
              checks: [],
              assigners: { nodes: [], topological_order: [] },
            },
          },
        });
      }

      if (url.includes("/api/commands/records.list")) {
        return jsonResp({ status: "executed", result: { items: [] } });
      }

      if (url.includes("/api/commands/agents.list_threads")) {
        return jsonResp({ status: "executed", result: { project_id: "proj_alpha", items: [] } });
      }

      if (url.includes("/api/commands/agents.list")) {
        return jsonResp({
          status: "executed",
          result: {
            project_id: "proj_alpha",
            drivers: [
              {
                plugin_id: "airalogy.agent.deepseek-harness",
                driver_id: "deepseek-harness",
                job_type: "airalogy.agent.deepseek-harness/run",
                name: "DeepSeek Harness",
                short_name: "DSH",
                binary: "dsh",
                env_binary_var: "AIRALOGY_DSH_BIN",
                protocol: "openai-completions",
                supports_mcp: true,
                priority: 100,
                description: "DSH autonomous agent",
                installed: true,
                resolved_path: "/usr/local/bin/dsh",
                version: "0.3.0",
                web_console_url: null,
              },
              {
                plugin_id: "airalogy.agent.claude-code",
                driver_id: "claude-code",
                job_type: "airalogy.agent.claude-code/run",
                name: "Claude Code",
                short_name: "Claude",
                binary: "claude",
                env_binary_var: "AIRALOGY_CLAUDE_BIN",
                protocol: "anthropic-messages",
                supports_mcp: true,
                priority: 90,
                description: "Claude Code agent",
                installed: true,
                resolved_path: "/usr/local/bin/claude",
                version: "2.1.0",
                web_console_url: null,
              },
            ],
            installed_count: 2,
            project_config: {
              default_driver: "auto",
              permission_mode: "workspace-write",
              timeout_ms: 180_000,
              default_model: "deepseek-chat",
            },
            gateway_binding: {
              configured: true,
              source: "project_secrets",
              base_url: "http://127.0.0.1:13425/v1",
              default_model: "deepseek-chat",
            },
            dsh_web_console: { available: false, console_url: "" },
          },
        });
      }

      if (url.includes("/api/commands/agents.send_message")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        sentPayloads.push(body);
        return jsonResp({
          status: "executed",
          result: {
            thread_id: "agthr_spatial_1",
            title: "Inspect PCR & Propose v2",
            run_id: "agrun_spatial_1",
            driver_id: body.driver_id ?? "deepseek-harness",
            status: "running",
          },
        });
      }

      if (url.includes("/api/commands/agents.get_thread")) {
        threadPollCount += 1;
        const step1 = {
          seq: 1,
          timestamp: "2026-12-12T10:01:01Z",
          tool_name: "protocols__get",
          operation_id: "protocols.get",
          status: "executed",
          summary: "Accessed Protocol · demo.pcr@1.0.0",
          stage_target: {
            view_id: "project_protocols",
            project_id: "proj_alpha",
            protocol_id: "demo.pcr",
            protocol_version: "1.0.0",
            deep_link: "#protocols?project=proj_alpha&protocol=demo.pcr&version=1.0.0",
            label: "Protocol · demo.pcr@1.0.0",
          },
        };
        const step2 = {
          seq: 2,
          timestamp: "2026-12-12T10:01:02Z",
          tool_name: "protocols__publish",
          operation_id: "protocols.publish",
          status: "pending_approval",
          summary: "Proposed protocols.publish (awaiting approval)",
          approval_operation_id: "op_pending_1",
          stage_target: {
            view_id: "approvals",
            project_id: "proj_alpha",
            protocol_id: "demo.pcr",
            deep_link: "#approvals?project=proj_alpha",
            label: "Approval · protocols.publish (#ding_1)",
          },
        };

        if (threadPollCount === 1) {
          // Mid-flight step 1: DSH reads `demo.pcr` -> should auto-dock chat & open ProtocolsView!
          return jsonResp({
            status: "executed",
            result: {
              thread: {
                thread_id: "agthr_spatial_1",
                project_id: "proj_alpha",
                title: "Inspect PCR & Propose v2",
                driver_id: "deepseek-harness",
                permission_mode: "workspace-write",
                created_by: "you",
                created_at: "2026-12-12T10:01:00Z",
                updated_at: "2026-12-12T10:01:01Z",
              },
              active_run_id: "agrun_spatial_1",
              latest_stage_target: step1.stage_target,
              messages: [
                {
                  message_id: "agmsg_u1",
                  thread_id: "agthr_spatial_1",
                  project_id: "proj_alpha",
                  role: "user",
                  driver_id: "deepseek-harness",
                  model: "deepseek-chat",
                  run_id: null,
                  status: "succeeded",
                  content_markdown: "Inspect demo.pcr and propose v2",
                  activities: [],
                  duration_ms: 0,
                  created_by: "you",
                  created_at: "2026-12-12T10:01:00Z",
                },
                {
                  message_id: "agmsg_a1",
                  thread_id: "agthr_spatial_1",
                  project_id: "proj_alpha",
                  role: "assistant",
                  driver_id: "deepseek-harness",
                  model: "deepseek-chat",
                  run_id: "agrun_spatial_1",
                  status: "running",
                  content_markdown: "",
                  activities: [step1],
                  latest_stage_target: step1.stage_target,
                  duration_ms: 420,
                  created_by: "you",
                  created_at: "2026-12-12T10:01:01Z",
                },
              ],
            },
          });
        }

        // Poll 2+: DSH proposes v2 -> hits `pending_approval` and completes!
        return jsonResp({
          status: "executed",
          result: {
            thread: {
              thread_id: "agthr_spatial_1",
              project_id: "proj_alpha",
              title: "Inspect PCR & Propose v2",
              driver_id: "deepseek-harness",
              permission_mode: "workspace-write",
              created_by: "you",
              created_at: "2026-12-12T10:01:00Z",
              updated_at: "2026-12-12T10:01:03Z",
            },
            active_run_id: null,
            latest_stage_target: step2.stage_target,
            messages: [
              {
                message_id: "agmsg_u1",
                thread_id: "agthr_spatial_1",
                project_id: "proj_alpha",
                role: "user",
                driver_id: "deepseek-harness",
                model: "deepseek-chat",
                run_id: null,
                status: "succeeded",
                content_markdown: "Inspect demo.pcr and propose v2",
                activities: [],
                duration_ms: 0,
                created_by: "you",
                created_at: "2026-12-12T10:01:00Z",
              },
              {
                message_id: "agmsg_a1",
                thread_id: "agthr_spatial_1",
                project_id: "proj_alpha",
                role: "assistant",
                driver_id: "deepseek-harness",
                model: "deepseek-chat",
                run_id: "agrun_spatial_1",
                status: "succeeded",
                content_markdown: "I reviewed **demo.pcr** and submitted v2.0.0 to the Approval Inbox.",
                activities: [step1, step2],
                latest_stage_target: step2.stage_target,
                duration_ms: 1120,
                created_by: "you",
                created_at: "2026-12-12T10:01:01Z",
              },
            ],
          },
        });
      }

      return jsonResp({ status: "executed", result: {} });
    });

    globalThis.fetch = mockFetch as unknown as typeof fetch;

    const wrapper = mount(App, { attachTo: document.body });

    // 1. Wait for bootstrap -> Agent Chat nav item appears with DSH brand avatar
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="nav-agent-chat"]').exists()).toBe(true);
    });

    // Workspace navigation lives in the sidebar, including direct access to the side panel.
    expect(wrapper.get('[data-testid="nav-approvals"]').attributes("title")).toContain("Approval Inbox");
    const more = wrapper.get('[data-testid="topbar-more-btn"]');
    await more.trigger("click");
    expect(wrapper.get('[data-testid="topbar-more-menu"]').text()).toContain("Refresh workspace");
    expect(wrapper.get(".topbar-right").text()).not.toMatch(/Inbox|Co-Pilot/);
    await more.trigger("click");

    const expand = wrapper.find('button[title="Expand sidebar"]');
    if (expand.exists()) await expand.trigger("click");
    const view = wrapper.get(".shell-layout").attributes("data-aira-view");
    await wrapper.get('[data-testid="nav-copilot-dock"]').trigger("click");
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="agent-copilot-stage-docked"]').exists()).toBe(true);
    });
    expect(wrapper.get(".shell-layout").attributes("data-aira-view")).toBe(view);
    await wrapper.get('[data-testid="copilot-close-dock-btn"]').trigger("click");

    // 2. Enter Agent Chat -> renders in full Center Stage mode, defaulting to DeepSeek Harness (dsh)
    await wrapper.find('[data-testid="nav-agent-chat"]').trigger("click");
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="agent-copilot-stage-center"]').exists()).toBe(true);
      expect(
        wrapper.find('[data-testid="agent-copilot-stage-center"]').attributes("data-selected-driver"),
      ).toBe("deepseek-harness");
    });

    // 3. Verify replaceable Agent Base dropdown lists DSH (Default) and Claude Code, and supports switching
    await wrapper.find('[data-testid="copilot-driver-selector"]').trigger("click");
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="driver-option-deepseek-harness"]').exists()).toBe(true);
      expect(wrapper.find('[data-testid="driver-option-claude-code"]').exists()).toBe(true);
    });
    await wrapper.find('[data-testid="driver-option-claude-code"]').trigger("click");
    expect(
      wrapper.find('[data-testid="agent-copilot-stage-center"]').attributes("data-selected-driver"),
    ).toBe("claude-code");
    // Switch back to default DSH
    await wrapper.find('[data-testid="copilot-driver-selector"]').trigger("click");
    await wrapper.find('[data-testid="driver-option-deepseek-harness"]').trigger("click");
    expect(
      wrapper.find('[data-testid="agent-copilot-stage-center"]').attributes("data-selected-driver"),
    ).toBe("deepseek-harness");

    // 4. Send task -> mid-flight poll 1 emits `project_protocols` stage_target -> chat AUTO-DOCKS to side & left stage opens Airalogy views!
    const input = wrapper.find<HTMLTextAreaElement>('[data-testid="copilot-prompt-input"]');
    await input.setValue("Inspect demo.pcr and propose v2");
    await wrapper.find('[data-testid="copilot-send-btn"]').trigger("click");

    await vi.waitFor(
      () => {
        // Chat morphed from center stage to right docked rail without losing messages!
        expect(wrapper.find('[data-testid="agent-copilot-stage-docked"]').exists()).toBe(true);
        // Poll 2 transitioned the left stage to Approvals and rendered the inline quick-approve bar!
        expect(wrapper.find(".shell-layout").attributes("data-aira-view")).toBe("approvals");
        expect(wrapper.find('[data-testid="copilot-inline-approve-btn"]').exists()).toBe(true);
      },
      { timeout: 3500 },
    );

    expect(sentPayloads[0]?.driver_id).toBe("deepseek-harness");
    expect(wrapper.text()).toContain("submitted v2.0.0 to the Approval Inbox");

    // 5. Execute inline approval right from the docked Co-Pilot card
    await wrapper.find('[data-testid="copilot-inline-approve-btn"]').trigger("click");
    await vi.waitFor(() => {
      expect(approvedOps).toEqual(["op_pending_1"]);
    });

    // The compact dock prioritizes conversation and panel actions. Settings live in the title menu.
    const dock = wrapper.find('[data-testid="agent-copilot-stage-docked"]');
    expect(dock.find(".dsh-topbar").text()).toBe("Co-Pilot");
    expect(dock.find(".dsh-composer-dock").exists()).toBe(false);
    expect(dock.find('[data-testid="copilot-model-picker-btn"]').exists()).toBe(true);
    expect(dock.find('[data-testid="copilot-follow-toggle"]').exists()).toBe(false);
    await dock.find('[data-testid="copilot-thread-selector"]').trigger("click");
    expect(dock.find('[data-testid="copilot-thread-menu"]').attributes("popover")).toBe("manual");
    await dock.find('[data-testid="copilot-driver-selector"]').trigger("click");
    expect(dock.find('[data-testid="copilot-thread-menu"]').exists()).toBe(false);
    expect(dock.find('[data-testid="copilot-driver-menu"]').attributes("popover")).toBe("manual");
    expect(dock.find('[data-testid="copilot-follow-toggle"]').attributes("aria-checked")).toBe("true");
    await wrapper.find('[data-testid="copilot-follow-toggle"]').trigger("click");
    expect(dock.find('[data-testid="copilot-follow-toggle"]').attributes("aria-checked")).toBe("false");
    await dock.find('[data-testid="copilot-driver-selector"]').trigger("click");

    await wrapper.find('[data-testid="activity-step-1"]').trigger("click");
    await vi.waitFor(() => {
      expect(wrapper.find(".shell-layout").attributes("data-aira-view")).toBe("project_protocols");
    });

    await wrapper.find('[data-testid="copilot-expand-center-btn"]').trigger("click");
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="agent-copilot-stage-center"]').exists()).toBe(true);
      expect(wrapper.find(".shell-layout").attributes("data-aira-view")).toBe("agent_chat");
    });

    wrapper.unmount();
  });

  it("renders DSH-inspired Hero-to-Active flow, slash commands, custom protocol picker, collapsible searchable thread sidebar, structured tool ioCard, inline reject, rich markdown code blocks, and turn navigator rail", async () => {
    const rejectedOps: string[] = [];
    const nowIso = new Date().toISOString();
    const yesterdayIso = new Date(Date.now() - 86_400_000).toISOString();

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const jsonResp = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), {
          status,
          headers: { "Content-Type": "application/json" },
        });

      if (url.endsWith("/api/ui/bootstrap")) {
        return jsonResp({
          organization: { id: "org_demo_lab", name: "Demo Lab" },
          auth: { authenticated: false, auth_required: false, user: null },
          pending_approvals_count: 1,
          menus: {
            project_sidebar: [
              { id: "project_overview", slot: "project.sidebar", group: "core", label: "Overview", route_path: "/overview", order: 10, plugin_id: "airalogy.core" },
              { id: "project_protocols", slot: "project.sidebar", group: "core", label: "Protocols", route_path: "/protocols", order: 20, plugin_id: "airalogy.core" },
              { id: "project_records", slot: "project.sidebar", group: "core", label: "Records", route_path: "/records", order: 30, plugin_id: "airalogy.core" },
            ],
          },
          web_routes: [],
          permission_domains: [],
          types: {},
          aimd_blocks: {},
          extensions: {},
          plugins: [
            {
              id: "airalogy.agents",
              version: "1.0.0",
              name: "External Agent Runtime",
              description: "Headless L1 external agent foundation",
              icon: DSH_SVG,
              kind: "domain",
              layer: "foundation",
              trust_tier: "official_isolated",
              enabled: true,
              storage_schema: "plugin_agents",
            },
            {
              id: "airalogy.agent.deepseek-harness",
              version: "1.0.0",
              name: "DeepSeek Harness",
              description: "DSH autonomous agent",
              icon: DSH_SVG,
              kind: "domain",
              layer: "domain",
              trust_tier: "official_isolated",
              enabled: true,
              storage_schema: null,
            },
          ],
        });
      }

      if (url.includes("/api/orgs/") && url.endsWith("/projects")) {
        return jsonResp({
          items: [
            {
              project_id: "proj_alpha",
              org_id: "org_demo_lab",
              slug: "alpha-pcr",
              name: "Alpha PCR Study",
              description: "DSH UX verification project",
              direct_risk_ceiling: "medium",
              created_at: nowIso,
            },
          ],
        });
      }

      if (url.includes("/api/approvals/op_reject_1/reject")) {
        rejectedOps.push("op_reject_1");
        return jsonResp({ status: "rejected", result: {} });
      }

      if (url.includes("/api/approvals") || url.includes("/api/audit-events")) {
        return jsonResp({ items: [] });
      }

      if (url.includes("/api/commands/protocols.list")) {
        return jsonResp({
          status: "executed",
          result: {
            items: [
              {
                protocol_id: "demo.pcr",
                version: "1.0.0",
                title: "Standard PCR Assay",
                ir_digest: "sha256:abc",
                created_at: nowIso,
              },
            ],
          },
        });
      }

      if (url.includes("/api/commands/agents.list_threads")) {
        return jsonResp({
          status: "executed",
          result: {
            project_id: "proj_alpha",
            items: [
              {
                thread_id: "thr_today",
                project_id: "proj_alpha",
                title: "PCR Troubleshooting Session",
                driver_id: "deepseek-harness",
                permission_mode: "workspace-write",
                created_by: "you",
                created_at: nowIso,
                updated_at: nowIso,
              },
              {
                thread_id: "thr_yesterday",
                project_id: "proj_alpha",
                title: "Legacy Primer Design",
                driver_id: "deepseek-harness",
                permission_mode: "read-only",
                created_by: "you",
                created_at: yesterdayIso,
                updated_at: yesterdayIso,
              },
            ],
          },
        });
      }

      if (url.includes("/api/commands/agents.list")) {
        return jsonResp({
          status: "executed",
          result: {
            project_id: "proj_alpha",
            installed_count: 1,
            drivers: [
              {
                plugin_id: "airalogy.agent.deepseek-harness",
                driver_id: "deepseek-harness",
                job_type: "airalogy.agents/deepseek-harness",
                name: "DeepSeek Harness",
                short_name: "DSH",
                binary: "dsh",
                env_binary_var: "AIRALOGY_DSH_BIN",
                protocol: "openai-completions",
                supports_mcp: true,
                priority: 100,
                description: "DSH",
                installed: true,
                resolved_path: "/usr/local/bin/dsh",
                version: "0.9.1",
                web_console_url: null,
              },
            ],
            project_config: {
              default_driver: "deepseek-harness",
              permission_mode: "workspace-write",
              timeout_ms: 120_000,
              default_model: "deepseek-chat",
            },
            gateway_binding: {
              configured: true,
              source: "magpie",
              base_url: "http://127.0.0.1:8045/v1",
              default_model: "deepseek-chat",
            },
            dsh_web_console: { available: false, console_url: "" },
          },
        });
      }

      if (url.includes("/api/commands/agents.get_thread")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { thread_id?: string };
        if (body.thread_id === "thr_today") {
          return jsonResp({
            status: "executed",
            result: {
              thread: {
                thread_id: "thr_today",
                project_id: "proj_alpha",
                title: "PCR Troubleshooting Session",
                driver_id: "deepseek-harness",
                permission_mode: "workspace-write",
                created_by: "you",
                created_at: nowIso,
                updated_at: nowIso,
              },
              active_run_id: null,
              latest_stage_target: null,
              messages: [
                {
                  message_id: "m_u1",
                  thread_id: "thr_today",
                  project_id: "proj_alpha",
                  role: "user",
                  driver_id: "deepseek-harness",
                  model: "deepseek-chat",
                  run_id: null,
                  status: "succeeded",
                  content_markdown: "Check PCR annealing temperature",
                  activities: [],
                  duration_ms: 0,
                  created_by: "you",
                  created_at: nowIso,
                },
                {
                  message_id: "m_a1",
                  thread_id: "thr_today",
                  project_id: "proj_alpha",
                  role: "assistant",
                  driver_id: "deepseek-harness",
                  model: "deepseek-chat",
                  run_id: "run_1",
                  status: "succeeded",
                  content_markdown:
                    "## Findings\n\n1. Primer Tm is **61.4 C**\n2. Recommend `58.0 C` annealing\n\n- [x] Verified protocol IR\n- [ ] Pending human sign-off\n\n```toml\n[vars.anneal_temp]\ntype = \"airalogy.core/number\"\n```\n\nSee [Airalogy Docs](https://airalogy.example/docs).",
                  activities: [
                    {
                      seq: 1,
                      timestamp: nowIso,
                      tool_name: "protocols__get",
                      operation_id: "op_read_1",
                      status: "executed",
                      summary: "Read Standard PCR Assay v1.0.0",
                    },
                  ],
                  duration_ms: 860,
                  created_by: "you",
                  created_at: nowIso,
                },
                {
                  message_id: "m_u2",
                  thread_id: "thr_today",
                  project_id: "proj_alpha",
                  role: "user",
                  driver_id: "deepseek-harness",
                  model: "deepseek-chat",
                  run_id: null,
                  status: "succeeded",
                  content_markdown: "Propose protocol update",
                  activities: [],
                  duration_ms: 0,
                  created_by: "you",
                  created_at: nowIso,
                },
                {
                  message_id: "m_a2",
                  thread_id: "thr_today",
                  project_id: "proj_alpha",
                  role: "assistant",
                  driver_id: "deepseek-harness",
                  model: "deepseek-chat",
                  run_id: "run_2",
                  status: "succeeded",
                  content_markdown: "Draft submitted to Approval Inbox.",
                  activities: [
                    {
                      seq: 2,
                      timestamp: nowIso,
                      tool_name: "protocols__publish",
                      operation_id: "op_reject_1",
                      status: "pending_approval",
                      summary: "Publish demo.pcr v1.1.0",
                      approval_operation_id: "op_reject_1",
                    },
                  ],
                  duration_ms: 1240,
                  created_by: "you",
                  created_at: nowIso,
                },
              ],
            },
          });
        }
      }

      return jsonResp({ status: "executed", result: {} });
    });

    globalThis.fetch = mockFetch as unknown as typeof fetch;

    const wrapper = mount(App, { attachTo: document.body });

    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="nav-agent-chat"]').exists()).toBe(true);
    });
    await wrapper.find('[data-testid="nav-agent-chat"]').trigger("click");

    // 1. Active phase loads with 2 turns -> Left-Edge Turn Navigator Rail renders + date-grouped sidebar
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="agent-copilot-stage-center"]').attributes("data-phase")).toBe("active");
      expect(wrapper.find('[data-testid="copilot-turn-rail"]').exists()).toBe(true);
      expect(wrapper.find('[data-testid="thread-item-thr_today"]').exists()).toBe(true);
      expect(wrapper.find('[data-testid="thread-item-thr_yesterday"]').exists()).toBe(true);
    });

    // 2. Verify enhanced Markdown rendering: ordered list, task list, code block banner + copy button, safe link
    expect(wrapper.find(".dsh-md-ol").exists()).toBe(true);
    expect(wrapper.find(".dsh-md-task-list").exists()).toBe(true);
    expect(wrapper.find(".dsh-code-lang").text()).toBe("toml");
    expect(wrapper.find('[data-testid="copilot-copy-code-btn"]').exists()).toBe(true);
    expect(wrapper.find('a.eln-inline-link[href="https://airalogy.example/docs"]').exists()).toBe(true);

    // 3. Expand tool ioCard detail on the active turn's process group
    await wrapper.find('[data-testid="activity-inspect-2"]').trigger("click");
    expect(wrapper.find(".dsh-tool-io-card").text()).toContain("protocols__publish");

    // 4. Reject pending approval inline from DSH ApprovalCard
    await wrapper.find('[data-testid="copilot-inline-reject-btn"]').trigger("click");
    await vi.waitFor(() => {
      expect(rejectedOps).toEqual(["op_reject_1"]);
      expect(wrapper.text()).toContain("Change request rejected");
    });

    // 5. Thread search filter & sidebar collapse/expand toggle
    const searchInput = wrapper.find<HTMLInputElement>('[data-testid="copilot-thread-search-input"]');
    await searchInput.setValue("Legacy");
    expect(wrapper.find('[data-testid="thread-item-thr_yesterday"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="thread-item-thr_today"]').exists()).toBe(false);
    await searchInput.setValue("");

    await wrapper.find('[data-testid="copilot-collapse-rail-btn"]').trigger("click");
    expect(wrapper.find('[data-testid="copilot-thread-rail"]').exists()).toBe(false);
    await wrapper.find('[data-testid="copilot-expand-rail-btn"]').trigger("click");
    expect(wrapper.find('[data-testid="copilot-thread-rail"]').exists()).toBe(true);

    // 6. Start New Thread -> transitions cleanly into Hero Phase with centered welcome + composer
    await wrapper.find('[data-testid="rail-new-session-btn"]').trigger("click");
    expect(wrapper.find('[data-testid="agent-copilot-stage-center"]').attributes("data-phase")).toBe("hero");
    expect(wrapper.find('[data-testid="copilot-welcome"]').exists()).toBe(true);

    // 7. Slash Command Palette (`/`) opens on `/`, closes on Escape, and inserts command on click
    const promptEl = wrapper.find<HTMLTextAreaElement>('[data-testid="copilot-prompt-input"]');
    await promptEl.setValue("/");
    expect(wrapper.find('[data-testid="copilot-slash-menu"]').exists()).toBe(true);
    await promptEl.trigger("keydown", { key: "Escape" });
    expect(wrapper.find('[data-testid="copilot-slash-menu"]').exists()).toBe(false);
    await wrapper.find('[data-testid="copilot-plus-menu-btn"]').trigger("click");
    await wrapper.find('[data-testid="copilot-slash-trigger-btn"]').trigger("click");
    expect(wrapper.find('[data-testid="copilot-slash-menu"]').exists()).toBe(true);
    const recordsCommand = wrapper.find('[data-testid="copilot-slash-records"]');
    await recordsCommand.trigger("mousedown");
    expect(promptEl.element.value).toBe("/");
    await recordsCommand.trigger("click");
    expect(promptEl.element.value).toContain("lab records");

    await wrapper.find('[data-testid="copilot-plus-menu-btn"]').trigger("click");
    await wrapper.find('[data-testid="copilot-pin-protocol-select"]').trigger("click");
    expect(wrapper.find('[data-testid="copilot-protocol-menu"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="copilot-protocol-menu"]').text()).toContain("Standard PCR Assay");

    wrapper.unmount();
  });

  it("immediately enters the Protocol Editor on protocol-authoring prompts, stays in editor across background protocols.list calls, and live-populates Visual Canvas as compile_preview streams draft_files", async () => {
    localStorage.clear();
    let pollStep = 0;

    const mendelAimd = [
      "# 豌豆单因子杂交与 3:1 分离比验证",
      "",
      "## 1. 纯系亲本选配 {#step:parental_setup}",
      "- 研究性状对: {{trait_pair}}",
      "- [ ] 亲本已连续自交确认纯系 {#check:pure_line required}",
      "",
      "## 2. F2 分离比统计 {#step:f2_census}",
      "- F2 显性表型株数: {{f2_dominant}}",
      "- F2 隐性表型株数: {{f2_recessive}}",
    ].join("\n");

    const mendelToml = [
      "[protocol]",
      'id = "mendel.pea-monohybrid"',
      'version = "1.0.0"',
      'aimd_version = "2.0"',
      'kind = "airalogy.core/experiment"',
      'title = "豌豆单因子杂交与 3:1 分离比验证"',
      'description = "复现孟德尔 1866 单因子杂交实验并自动校验 F2 3:1 分离比。"',
      "",
      "[fields.trait_pair]",
      'type = "enum"',
      'label = "研究性状对"',
      "[fields.trait_pair.params]",
      'values = ["圆粒 vs 皱粒", "黄子叶 vs 绿子叶"]',
      "",
      "[fields.f2_dominant]",
      'type = "integer"',
      'label = "F2 显性表型株数"',
      "",
      "[fields.f2_recessive]",
      'type = "integer"',
      'label = "F2 隐性表型株数"',
    ].join("\n");

    const mockFetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const jsonResp = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), {
          status,
          headers: { "Content-Type": "application/json" },
        });

      if (url.endsWith("/api/ui/bootstrap")) {
        return jsonResp({
          organization: { id: "org_demo_lab", name: "Demo Lab" },
          auth: { authenticated: false, auth_required: false, user: null },
          pending_approvals_count: 0,
          menus: {
            project_sidebar: [
              { id: "project_overview", slot: "project.sidebar", group: "core", label: "Overview", route_path: "/overview", order: 10, plugin_id: "airalogy.core" },
              { id: "project_protocols", slot: "project.sidebar", group: "core", label: "Protocols", route_path: "/protocols", order: 20, plugin_id: "airalogy.core" },
            ],
          },
          web_routes: [],
          permission_domains: [],
          types: {},
          aimd_blocks: {},
          extensions: {},
          plugins: [
            {
              id: "airalogy.agents",
              version: "1.0.0",
              name: "External Agent Runtime",
              description: "Headless L1 external agent foundation",
              icon: DSH_SVG,
              kind: "domain",
              layer: "foundation",
              trust_tier: "official_isolated",
              enabled: true,
              storage_schema: "plugin_agents",
            },
            {
              id: "airalogy.agent.deepseek-harness",
              version: "1.0.0",
              name: "DeepSeek Harness",
              description: "DSH autonomous agent",
              icon: DSH_SVG,
              kind: "domain",
              layer: "domain",
              trust_tier: "official_isolated",
              enabled: true,
              storage_schema: null,
            },
          ],
        });
      }

      if (url.includes("/api/orgs/") && url.endsWith("/projects")) {
        return jsonResp({
          items: [
            {
              project_id: "proj_mendel",
              org_id: "org_demo_lab",
              slug: "mendel-pea",
              name: "Mendel Pea Lab",
              description: "Genetics sandbox",
              direct_risk_ceiling: "medium",
              created_at: "2026-12-12T10:00:00Z",
            },
          ],
        });
      }

      if (url.includes("/api/commands/protocols.list")) {
        return jsonResp({
          status: "executed",
          result: {
            items: [
              { protocol_id: "demo.pcr", version: "1.0.0", title: "PCR Sample QC", ir_digest: "sha256:111" },
            ],
          },
        });
      }

      if (url.includes("/api/commands/agents.list_threads")) {
        return jsonResp({ status: "executed", result: { items: [] } });
      }

      if (url.includes("/api/commands/agents.list")) {
        return jsonResp({
          status: "executed",
          result: {
            drivers: [
              {
                plugin_id: "airalogy.agent.deepseek-harness",
                driver_id: "deepseek-harness",
                job_type: "agent.dsh",
                name: "DeepSeek Harness",
                short_name: "DSH",
                binary: "dsh",
                env_binary_var: "DSH_BIN",
                detected: true,
                resolved_path: "/usr/local/bin/dsh",
                version: "0.4.0",
              },
            ],
            gateway_binding: {
              configured: true,
              source: "ai-gateway",
              base_url: "https://api.example.com/v1",
              default_model: "auto/glm-5.3-flash",
            },
          },
        });
      }

      if (url.includes("/api/commands/agents.send_message")) {
        return jsonResp({
          status: "executed",
          result: {
            thread_id: "thr_mendel_1",
            title: "孟德尔豌豆方案",
            run_id: "run_mendel_1",
            driver_id: "deepseek-harness",
            status: "running",
          },
        });
      }

      if (url.includes("/api/commands/agents.get_thread")) {
        pollStep += 1;
        const listAct = {
          seq: 1,
          timestamp: "2026-12-13T17:40:05Z",
          tool_name: "protocols__list",
          operation_id: "protocols.list",
          status: "executed" as const,
          summary: "List protocols",
          stage_target: {
            view_id: "project_protocols",
            project_id: "proj_mendel",
            deep_link: "#protocols?project=proj_mendel",
            label: "Protocols Library",
          },
        };
        const compileAct = {
          seq: 2,
          timestamp: "2026-12-13T17:40:12Z",
          tool_name: "protocols__compile_preview",
          operation_id: "protocols.compile_preview",
          status: "executed" as const,
          summary: "Compile preview mendel.pea_monohybrid",
          draft_files: {
            "protocol.aimd": mendelAimd,
            "protocol.toml": mendelToml,
          },
          stage_target: {
            view_id: "project_protocols",
            project_id: "proj_mendel",
            mode: "author",
            deep_link: "#protocols?project=proj_mendel&mode=author",
            label: "Protocol Editor · 豌豆单因子杂交与 3:1 分离比验证",
          },
        };

        const isDone = pollStep >= 3;
        const acts = pollStep === 1 ? [listAct] : [listAct, compileAct];
        return jsonResp({
          status: "executed",
          result: {
            thread: {
              thread_id: "thr_mendel_1",
              project_id: "proj_mendel",
              title: "孟德尔豌豆方案",
              driver_id: "deepseek-harness",
              permission_mode: "workspace-write",
              created_by: "you",
              created_at: "2026-12-13T17:40:00Z",
              updated_at: "2026-12-13T17:40:15Z",
            },
            active_run_id: isDone ? null : "run_mendel_1",
            latest_stage_target: acts[acts.length - 1]!.stage_target,
            messages: [
              {
                message_id: "msg_u1",
                thread_id: "thr_mendel_1",
                project_id: "proj_mendel",
                role: "user",
                driver_id: "deepseek-harness",
                model: "auto/glm-5.3-flash",
                run_id: null,
                status: "succeeded",
                content_markdown: "假如孟德尔使用这个平台研究豌豆，他首先会新建一个什么样的protocol?",
                activities: [],
                duration_ms: 0,
                created_by: "you",
                created_at: "2026-12-13T17:40:00Z",
              },
              {
                message_id: "msg_a1",
                thread_id: "thr_mendel_1",
                project_id: "proj_mendel",
                role: "assistant",
                driver_id: "deepseek-harness",
                model: "auto/glm-5.3-flash",
                run_id: "run_mendel_1",
                status: isDone ? "succeeded" : "running",
                content_markdown: isDone ? "已为你起草并通过编译器校验《豌豆单因子杂交与 3:1 分离比验证》。" : "",
                activities: acts,
                duration_ms: 8200,
                created_by: "agent",
                created_at: "2026-12-13T17:40:01Z",
              },
            ],
          },
        });
      }

      if (url.includes("/api/approvals") || url.includes("/api/audit-events") || url.includes("/api/container/context")) {
        return jsonResp({ items: [], skills: [] });
      }
      return jsonResp({ status: "executed", result: {} });
    });

    globalThis.fetch = mockFetch as unknown as typeof fetch;
    const wrapper = mount(App, { attachTo: document.body });

    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="nav-agent-chat"]').exists()).toBe(true);
    });
    await wrapper.find('[data-testid="nav-agent-chat"]').trigger("click");
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="copilot-prompt-input"]').exists()).toBe(true);
    });

    const input = wrapper.find<HTMLTextAreaElement>('[data-testid="copilot-prompt-input"]');
    await input.setValue("假如孟德尔使用这个平台研究豌豆，他首先会新建一个什么样的protocol?");
    await wrapper.find('[data-testid="copilot-send-btn"]').trigger("click");

    // Immediately docks Co-Pilot AND opens the Protocol Editor (stays in editor across Poll 1's protocols.list!)
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="agent-copilot-stage-docked"]').exists()).toBe(true);
      expect(wrapper.find('[data-testid="protocol-author-panel"]').exists()).toBe(true);
    });

    // As Poll 2 delivers `compile_preview` draft_files, the Visual Canvas populates live with the Mendel protocol!
    await vi.waitFor(
      () => {
        const titleField = wrapper.find<HTMLTextAreaElement>(".canvas-title-input");
        expect(titleField.exists()).toBe(true);
        expect(titleField.element.value).toBe("豌豆单因子杂交与 3:1 分离比验证");
        expect(wrapper.text()).toContain("纯系亲本选配");
      },
      { timeout: 3500 },
    );

    wrapper.unmount();
  });
});
