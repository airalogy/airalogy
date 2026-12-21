import { afterEach, describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { createCoreWidgetRegistry } from "@airalogy/plugin-sdk-web";
import WidgetSlot from "../src/components/WidgetSlot.vue";
import { showTechDetails } from "../src/utils/humanize.js";
import AgentLensPopover from "../src/components/AgentLensPopover.vue";
import { parseHashDeepLink } from "../src/composables/useShellNavigation.js";
import {
  applyVisualCue,
  captureLiveBrowserVisualSnapshot,
  clearVisualCues,
  installWindowVisualBridge,
  setAgentLiveSyncEnabled,
} from "../src/utils/agentVisualLens.js";

describe("Web Shell Agent Visual Lens — Deep Links, Shadow-DOM Extraction, Secret Redaction & Popover", () => {
  afterEach(() => {
    setAgentLiveSyncEnabled(false);
    clearVisualCues();
    document.body.innerHTML = "";
  });

  it("parses deep-link hashes with project, protocol, version, record, mode, and agent_sync flags", () => {
    const parsed = parseHashDeepLink(
      "#records?project=proj_01&protocol=demo.pcr-qc&version=1.2.0&record=rec_99&mode=diff&agent_sync=1",
    );
    expect(parsed.slug).toBe("records");
    expect(parsed.params).toEqual({
      project: "proj_01",
      protocol: "demo.pcr-qc",
      version: "1.2.0",
      record: "rec_99",
      mode: "diff",
      agentSync: true,
    });
  });

  it("pierces open Shadow-DOM widgets, summarizes SVGs, flags crashed widget slots & CSP iframes, and redacts secrets", async () => {
    // Build a realistic shell DOM stage with Shadow-DOM widget, crashed slot, CSP iframe, and secrets
    const root = document.createElement("div");
    root.className = "shell-layout";
    root.setAttribute("data-aira-view", "project_records");
    root.setAttribute("data-aira-org-id", "org_demo_lab");
    root.setAttribute("data-aira-project-id", "proj_alpha");
    root.setAttribute("data-aira-project-name", "Alpha Lab");
    root.innerHTML = `
      <aside class="sidebar">
        <button class="nav-item active" title="Records">Records</button>
      </aside>
      <div class="main-area">
        <header class="topbar">
          <div class="breadcrumbs">Demo Lab / Alpha Lab</div>
        </header>
        <main data-aira-protocol-id="demo.plasmid" data-aira-protocol-version="2.0.0" data-aira-record-id="rec_777" data-aira-sub-mode="notebook">
          <h1>Plasmid Verification Run</h1>
          <div id="shadow-widget-mount"></div>
          <div id="crashed-widget-mount"></div>
          <iframe data-testid="domain-plugin-csp-iframe" data-plugin-id="acme.untrusted"></iframe>
          <pre data-testid="issued-token-secret">Bearer aira2_topSecretTokenValue123456</pre>
          <input type="password" aria-label="Gateway API Key" value="sk-superSecretKey1234567890" />
        </main>
      </div>
    `;
    document.body.appendChild(root);

    const registry = createCoreWidgetRegistry();
    registry.register({
      typeUri: "acme.bio/plasmid-track",
      modes: ["editor", "compact", "readonly", "diff"],
      mount(target: HTMLElement) {
        const sr = target.attachShadow({ mode: "open" });
        sr.innerHTML = `
          <div>
            <span>Circular · 4200 bp · AmpR</span>
            <svg viewBox="0 0 200 200" width="200" height="200">
              <circle cx="100" cy="100" r="80" />
              <text x="100" y="90">AmpR</text>
              <text x="100" y="115">ori</text>
            </svg>
          </div>
        `;
        return {
          update() {},
          unmount() {
            sr.innerHTML = "";
          },
        };
      },
    });
    registry.register({
      typeUri: "acme.bad/crash",
      modes: ["editor", "compact", "readonly", "diff"],
      mount() {
        throw new Error("Simulated Shadow widget boom");
      },
    });

    const w1 = mount(WidgetSlot, {
      attachTo: root.querySelector("#shadow-widget-mount") as HTMLElement,
      props: {
        registry,
        typeUri: "acme.bio/plasmid-track",
        mode: "readonly",
        label: "Plasmid Construct",
        modelValue: { sequence: "ATGC" },
      },
    });

    const w2 = mount(WidgetSlot, {
      attachTo: root.querySelector("#crashed-widget-mount") as HTMLElement,
      props: {
        registry,
        typeUri: "acme.bad/crash",
        mode: "readonly",
        label: "Broken Widget",
        modelValue: {},
      },
    });
    await w1.vm.$nextTick();
    await w2.vm.$nextTick();

    const bridge = installWindowVisualBridge();
    expect(window.__AIRALOGY_VISUAL__).toBe(bridge);

    const snap = bridge.capture();
    expect(snap.page.view_id).toBe("project_records");
    expect(snap.page.project_id).toBe("proj_alpha");
    expect(snap.page.protocol_id).toBe("demo.plasmid");
    expect(snap.page.record_id).toBe("rec_777");
    expect(snap.page.deep_link).toBe(
      "#records?project=proj_alpha&protocol=demo.plasmid&version=2.0.0&record=rec_777&mode=notebook",
    );

    // Verify Shadow-DOM widget + SVG diagram + Crashed Error Boundary + CSP Iframe summary
    expect(snap.diagnostics.widget_summary.shadow_dom_widgets).toBe(1);
    expect(snap.diagnostics.widget_summary.charts_and_svgs).toBe(1);
    expect(snap.diagnostics.widget_summary.crashed_widgets).toBe(1);
    expect(snap.diagnostics.widget_summary.csp_iframes).toBe(1);
    expect(snap.diagnostics.alerts.some((a) => a.message.includes("Simulated Shadow widget boom"))).toBe(true);

    const plasmidSlot = snap.elements.find((e) => e.label === "Plasmid Construct");
    expect(plasmidSlot).toBeDefined();
    expect(plasmidSlot?.state?.shadow_dom).toBe(true);
    expect(plasmidSlot?.value).toContain("Circular · 4200 bp · AmpR");
    expect(plasmidSlot?.svg_excerpt).toContain("AmpR");

    // Verify strict secret redaction
    expect(snap.markdown_wireframe).not.toContain("aira2_topSecretTokenValue123456");
    expect(snap.markdown_wireframe).not.toContain("sk-superSecretKey1234567890");
    expect(snap.svg_inline).toContain("<svg");

    w1.unmount();
    w2.unmount();
  });

  it("mounts AgentLensPopover with live component counts and spatial wireframe preview", async () => {
    const stage = document.createElement("div");
    stage.className = "shell-layout";
    stage.setAttribute("data-aira-view", "project_overview");
    stage.innerHTML = `<main><h1>Fermentation Overview</h1></main>`;
    document.body.appendChild(stage);

    showTechDetails.value = false;
    stage.insertAdjacentHTML("beforeend", '<textarea data-private-credential>private-test-value</textarea>');
    const pop = mount(AgentLensPopover, {attachTo:document.body});
    await pop.vm.$nextTick();
    expect(pop.text()).toContain("Share with agents");
    expect(pop.find('[data-testid="agent-lens-wireframe-preview"]').exists()).toBe(false);
    const result = captureLiveBrowserVisualSnapshot();
    expect(result.diagnostics.modals).toHaveLength(0);
    expect(JSON.stringify(result)).not.toContain("private-test-value");
    showTechDetails.value = true;
    await pop.vm.$nextTick();
    expect(pop.get('[data-testid="agent-lens-popover"]').text()).toContain("Developer tools");
    expect(pop.get('[data-testid="agent-lens-wireframe-preview"]').text()).toContain("Fermentation Overview");

    showTechDetails.value = false;
    pop.unmount();
  });

  it("M3: renders human-gated highlight, navigate, and suggest_values cues with secret redaction and zero silent mutation", () => {
    const stage = document.createElement("div");
    stage.className = "shell-layout";
    stage.setAttribute("data-aira-view", "project_records");
    stage.innerHTML = `<main><h1>QC Run</h1><div class="widget-slot" data-aira-widget-type="airalogy.core/decimal" data-aira-widget-label="DNA Conc">42.5</div></main>`;
    document.body.appendChild(stage);

    const snap = captureLiveBrowserVisualSnapshot();
    const slotRef = snap.elements.find((e) => e.label === "DNA Conc")!.ref;

    // 1. Highlight cue marks the target element & displays banner
    applyVisualCue({
      cue_id: "vcue_1",
      kind: "highlight",
      tone: "warning",
      target_ref: slotRef,
      message: "Check dilution factor (secret sk-leakTest1234567890abcdef)",
    });
    const highlighted = document.querySelector('[data-aira-cue-highlighted="true"]');
    expect(highlighted).not.toBeNull();
    const banner = document.querySelector('[data-testid="agent-visual-cue-banner"]');
    expect(banner?.textContent).toContain("Check dilution factor");
    expect(banner?.textContent).not.toContain("sk-leakTest1234567890abcdef");

    // 2. Navigate cue shows explicit human-gated Open button without auto-hijacking window.location.hash
    const prevHash = window.location.hash;
    applyVisualCue({
      cue_id: "vcue_2",
      kind: "navigate",
      tone: "info",
      deep_link: "#approvals",
      message: "Review queued write operation in Approval Inbox",
    });
    expect(window.location.hash).toBe(prevHash);
    expect(document.querySelector('[data-testid="agent-cue-navigate-btn"]')).not.toBeNull();

    // 3. Suggest values cue displays proposed JSON cleanly without mutating DOM inputs
    applyVisualCue({
      cue_id: "vcue_3",
      kind: "suggest_values",
      tone: "info",
      message: "Proposed calibrated values",
      suggested_values: { conc_ng_ul: 48.5, note: "aira2_secretValue123456789" },
    });
    const sugBanner = document.querySelector('[data-testid="agent-visual-cue-banner"]');
    expect(sugBanner?.textContent).toContain("48.5");
    expect(sugBanner?.textContent).not.toContain("aira2_secretValue123456789");
  });
});
