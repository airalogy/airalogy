/**
 * Unified Shadow-DOM Control Plane for `airalogy.ai-gateway` (`AI Gateway`).
 *
 * Magpie-inspired Provider Directory & Routing Hub crafted in Airalogy 2.1's
 * Braun Unigrid (`CONTROL_PLANE_CSS` — single-elevation hairline sheet, zero nested boxes,
 * zero visible native `<select>`, zero foreign palettes, unified English chrome).
 *
 * Completely vendor-neutral: dynamically discovers and groups all enabled provider plugins
 * (`vendor_api` such as DeepSeek, `gateway_sidecar` such as Magpie / New API, plus Custom
 * OpenAI-Compatible API) via `airalogy.ai-gateway/backends`.
 */

import {
  CONTROL_PLANE_CSS,
  prepareCredentialInput,
  mountInShadowDom,
  type DomPageDefinition,
  type PluginPageContext,
} from "@airalogy/plugin-sdk-web";

interface BackendEntry {
  backend_id: string;
  title: string;
  description?: string;
  category?: "vendor_api" | "gateway_sidecar" | "custom";
  icon?: string | null;
  docs_url?: string | null;
  plugin_id: string | null;
  route_hash: string | null;
  quick_connect_operation?: string | null;
  enabled?: boolean;
  configured: boolean;
  ready: boolean;
  reachable: boolean | null;
  version: string | null;
  is_effective: boolean;
  base_url: string;
  api_key_configured: boolean;
  api_key_masked: string;
  keyless: boolean;
  default_model: string;
  source: string;
  keys_count?: number | null;
  balance_summary?: string | null;
  models: string[];
  error: string | null;
}

interface OverviewPayload {
  caller_is_admin: boolean;
  active_policy: string;
  global_default_model: string;
  effective: {
    ready: boolean;
    backend_id: string;
    backend_title: string;
    source: string;
    base_url: string;
    api_key_masked: string;
    model: string;
  };
  backends: BackendEntry[];
  models: string[];
}

interface TestConnectionResult {
  ok: boolean;
  backend_id: string;
  backend_title: string;
  latency_ms: number;
  models_count: number;
  message: string;
}

const AI_GATEWAY_CSS =
  CONTROL_PLANE_CSS +
  `.agw-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}` +
  `.agw-search{height:32px;padding:0 10px;border-radius:var(--radius-control);border:1px solid var(--border-default);background:var(--bg-subtle);color:var(--text-primary);font-size:12.5px;min-width:210px;flex:1 1 220px;max-width:340px;outline:none;transition:border-color 140ms ease,background-color 140ms ease}` +
  `.agw-search:focus{background:var(--bg-surface);border-color:var(--text-primary)}` +
  `.agw-seg{display:inline-flex;align-items:center;padding:2px;border-radius:var(--radius-control);background:var(--paper-anodized);border:1px solid var(--border-subtle);gap:2px;flex-wrap:wrap}` +
  `.agw-seg-btn{height:26px;padding:0 10px;border:0;border-radius:6px;background:transparent;color:var(--text-secondary);font-size:12px;font-weight:560;cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:background-color 120ms ease,color 120ms ease}` +
  `.agw-seg-btn:hover:not(:disabled){color:var(--text-primary)}` +
  `.agw-seg-btn.active{background:var(--bg-surface);color:var(--text-primary);box-shadow:var(--shadow-sm)}` +
  `.agw-seg-btn:disabled{opacity:.45;cursor:not-allowed}` +
  `.agw-group{display:flex;flex-direction:column;gap:8px}` +
  `.agw-group-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px}` +
  `.agw-group-label{font-size:11px;font-weight:660;letter-spacing:0.07em;text-transform:uppercase;color:var(--text-muted)}` +
  `.agw-dir-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));border-top:1px solid var(--border-subtle);border-left:1px solid var(--border-subtle)}` +
  `.agw-provider-cell{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:13px 14px;border-right:1px solid var(--border-subtle);border-bottom:1px solid var(--border-subtle);background:var(--bg-surface);transition:background-color 120ms ease;min-width:0}` +
  `.agw-provider-cell:hover{background:var(--paper-warm)}` +
  `.agw-provider-cell.is-active{background:var(--paper-warm)}` +
  `.agw-provider-id{display:flex;align-items:center;gap:11px;min-width:0;flex:1 1 0}` +
  `.agw-provider-icon{width:24px;height:24px;border-radius:6px;object-fit:contain;flex-shrink:0;background:var(--paper-anodized);padding:2px}` +
  `.agw-provider-monogram{width:24px;height:24px;border-radius:6px;background:var(--paper-anodized);color:var(--text-primary);font-size:11px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}` +
  `.agw-provider-body{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 0}` +
  `.agw-provider-top{display:flex;align-items:center;gap:7px;min-width:0;flex-wrap:wrap}` +
  `.agw-provider-name{font-size:13.5px;font-weight:640;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}` +
  `.agw-status-dot{width:7px;height:7px;border-radius:50%;background:var(--border-strong);flex-shrink:0}` +
  `.agw-status-dot.ok{background:var(--success)}` +
  `.agw-status-dot.warn{background:var(--warn)}` +
  `.agw-status-dot.err{background:var(--danger)}` +
  `.agw-provider-sub{font-size:12px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}` +
  `.agw-provider-acts{display:inline-flex;align-items:center;gap:6px;flex-shrink:0}` +
  `.agw-mini-btn{height:27px;padding:0 10px;border-radius:var(--radius-sm);border:1px solid var(--border-default);background:var(--bg-surface);color:var(--text-primary);font-size:12px;font-weight:560;cursor:pointer;white-space:nowrap;transition:background-color 120ms ease,border-color 120ms ease}` +
  `.agw-mini-btn:hover:not(:disabled){background:var(--paper-anodized);border-color:var(--border-strong)}` +
  `.agw-mini-btn.primary{background:var(--accent);color:#fff;border-color:var(--accent)}` +
  `.agw-mini-btn.primary:hover:not(:disabled){background:var(--accent-hover)}` +
  `.agw-mini-btn:disabled{opacity:.45;cursor:not-allowed}` +
  `.agw-custom-summary{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}` +
  `.agw-custom-left{display:flex;flex-direction:column;gap:2px;min-width:0}`;

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function navigateHash(routeHash: string): void {
  if (typeof window !== "undefined" && routeHash.startsWith("#")) {
    window.location.hash = routeHash;
  }
}

export const page: DomPageDefinition = {
  contract: "dom-mount-v1",
  routePath: "/projects/:projectId/ai-gateway",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    const { mountPoint: root } = mountInShadowDom(container, AI_GATEWAY_CSS, () => {});

    let ctx: PluginPageContext = initialCtx;
    let disposed = false;
    let seq = 0;
    let overview: OverviewPayload | null = null;
    let errorMsg = "";
    let testBannerMsg = "";
    let testing = false;
    let searchQuery = "";
    let customExpanded = false;

    async function invoke<T = Record<string, unknown>>(
      opId: string,
      args: Record<string, unknown>,
      successMsg?: string,
    ): Promise<T | null> {
      errorMsg = "";
      try {
        const res = await ctx.invokeCommand<T>(opId, {
          ...args,
          request_key: `agw_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        });
        if (disposed) return null;
        if (successMsg) ctx.notify("success", successMsg);
        ctx.emitChanged();
        await load();
        return (res.result ?? null) as T | null;
      } catch (err) {
        if (disposed) return null;
        errorMsg = err instanceof Error ? err.message : String(err);
        ctx.notify("error", errorMsg);
        render();
        return null;
      }
    }

    async function load() {
      const current = ++seq;
      try {
        const res = await ctx.invokeCommand<OverviewPayload>("ai_gateway.list", {
          ...(ctx.projectId ? { project_id: ctx.projectId } : {}),
        });
        if (disposed || current !== seq) return;
        overview = res.result ?? null;
        errorMsg = "";
      } catch (err) {
        if (disposed || current !== seq) return;
        errorMsg = err instanceof Error ? err.message : String(err);
        ctx.notify("error", errorMsg);
      }
      render();
    }

    async function runConnectivityTest(backendId?: string) {
      testing = true;
      testBannerMsg = "";
      errorMsg = "";
      render();
      try {
        const res = await ctx.invokeCommand<TestConnectionResult>("ai_gateway.test_connection", {
          request_key: `agw_test_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          ...(backendId ? { backend_id: backendId } : {}),
        });
        if (disposed) return;
        testBannerMsg = res.result?.message ?? "Gateway connectivity verified.";
        ctx.notify("success", testBannerMsg);
      } catch (err) {
        if (disposed) return;
        errorMsg = err instanceof Error ? err.message : String(err);
        ctx.notify("error", errorMsg);
      } finally {
        testing = false;
        if (!disposed) render();
      }
    }

    function renderTelemetry(eff: OverviewPayload["effective"]): HTMLElement {
      const strip = el(doc, "div", "cp-telemetry");
      const items: Array<[string, string, boolean]> = [
        ["Active Provider", eff.ready ? eff.backend_title : "Not configured", false],
        ["Default Model", eff.model || "Provider default", true],
        ["Endpoint", eff.base_url || "—", true],
        ["Credentials", eff.api_key_masked || "—", true],
      ];
      for (const [label, value, isMono] of items) {
        const metric = el(doc, "div", "cp-metric");
        metric.append(
          el(doc, "span", "cp-metric-label", label),
          el(doc, "span", `cp-metric-val${isMono ? " mono" : ""}`, value),
        );
        strip.append(metric);
      }
      return strip;
    }

    function renderToolbarSection(data: OverviewPayload): HTMLElement {
      const section = el(doc, "section", "cp-section");
      const bar = el(doc, "div", "agw-toolbar");

      const search = el(doc, "input", "agw-search");
      search.type = "search";
      search.placeholder = "Filter providers or models…";
      search.value = searchQuery;
      search.setAttribute("data-testid", "ai-gateway-filter-input");
      search.oninput = () => {
        searchQuery = search.value;
        render();
        const nextSearch = root.querySelector<HTMLInputElement>('[data-testid="ai-gateway-filter-input"]');
        if (nextSearch) {
          nextSearch.focus();
          nextSearch.setSelectionRange(searchQuery.length, searchQuery.length);
        }
      };
      bar.append(search);

      const rightControls = el(doc, "div", "cp-row");

      // Instant Routing Policy Segmented Switch (Auto + every ready provider)
      if (data.caller_is_admin) {
        const seg = el(doc, "div", "agw-seg");
        seg.setAttribute("role", "radiogroup");
        seg.setAttribute("aria-label", "Active AI routing policy");

        const routingChoices: Array<{ id: string; label: string; enabled: boolean }> = [
          { id: "auto", label: "Auto", enabled: true },
          ...data.backends
            .filter((b) => b.ready || data.active_policy === b.backend_id)
            .map((b) => ({
              id: b.backend_id,
              label: b.backend_id === "direct" ? "Custom" : b.title,
              enabled: b.ready,
            })),
        ];

        for (const choice of routingChoices) {
          const btn = el(
            doc,
            "button",
            `agw-seg-btn${data.active_policy === choice.id ? " active" : ""}`,
            choice.label,
          );
          btn.type = "button";
          btn.disabled = !choice.enabled;
          btn.setAttribute("role", "radio");
          btn.setAttribute("aria-checked", data.active_policy === choice.id ? "true" : "false");
          btn.onclick = () => {
            if (data.active_policy === choice.id) return;
            void invoke(
              "ai_gateway.configure",
              { active_backend: choice.id },
              choice.id === "auto"
                ? "AI Gateway switched to automatic routing."
                : `AI Gateway routed to ${choice.label}.`,
            );
          };
          seg.append(btn);
        }
        rightControls.append(seg);

        const addCustomBtn = el(
          doc,
          "button",
          "cp-btn",
          customExpanded ? "Close Custom" : "+ Custom Endpoint",
        );
        addCustomBtn.type = "button";
        addCustomBtn.setAttribute("data-testid", "ai-gateway-toggle-custom-btn");
        addCustomBtn.onclick = () => {
          customExpanded = !customExpanded;
          render();
        };
        rightControls.append(addCustomBtn);
      }

      bar.append(rightControls);
      section.append(bar);
      return section;
    }

    function describeProviderSubtitle(b: BackendEntry): string {
      const parts: string[] = [];
      if (b.enabled === false) {
        parts.push("Paused");
      } else if (b.reachable === true) {
        parts.push(b.version ? `Online · ${b.version}` : "Online");
      } else if (b.ready) {
        parts.push(b.source === "environment" ? "Ready (env)" : "Ready");
      } else if (b.configured) {
        parts.push("Key required");
      } else {
        parts.push("Not configured");
      }

      if (typeof b.keys_count === "number" && b.keys_count > 0) {
        parts.push(`${b.keys_count} key${b.keys_count === 1 ? "" : "s"}`);
      }
      if (b.balance_summary) {
        parts.push(b.balance_summary);
      } else if (b.default_model && b.ready) {
        parts.push(b.default_model);
      } else if (b.models.length > 0) {
        parts.push(`${b.models.length} model${b.models.length === 1 ? "" : "s"}`);
      } else if (b.category === "vendor_api") {
        parts.push("Single API key");
      }
      return parts.join(" · ");
    }

    function renderProviderCell(b: BackendEntry, isAdmin: boolean): HTMLElement {
      const cell = el(doc, "div", `agw-provider-cell${b.is_effective ? " is-active" : ""}`);
      cell.setAttribute("data-backend-id", b.backend_id);

      const left = el(doc, "div", "agw-provider-id");
      if (b.icon) {
        const img = doc.createElement("img");
        img.src = b.icon;
        img.alt = "";
        img.className = "agw-provider-icon";
        left.append(img);
      } else {
        left.append(el(doc, "span", "agw-provider-monogram", b.title.slice(0, 2).toUpperCase()));
      }

      const body = el(doc, "div", "agw-provider-body");
      const top = el(doc, "div", "agw-provider-top");
      const dotTone =
        b.enabled === false
          ? ""
          : b.reachable === true || b.ready
            ? " ok"
            : b.error
              ? " err"
              : b.configured
                ? " warn"
                : "";
      top.append(
        el(doc, "span", `agw-status-dot${dotTone}`),
        el(doc, "span", "agw-provider-name", b.title),
      );
      if (b.is_effective) {
        top.append(el(doc, "span", "cp-pill ok", "Active"));
      }
      body.append(top, el(doc, "div", "agw-provider-sub", describeProviderSubtitle(b)));
      left.append(body);
      cell.append(left);

      const acts = el(doc, "div", "agw-provider-acts");
      if (isAdmin && b.ready && !b.is_effective) {
        const useBtn = el(doc, "button", "agw-mini-btn", "Use");
        useBtn.type = "button";
        useBtn.onclick = () =>
          void invoke(
            "ai_gateway.configure",
            { active_backend: b.backend_id },
            `Switched active AI provider to ${b.title}.`,
          );
        acts.append(useBtn);
      }
      if (b.route_hash && b.route_hash !== "#ai-gateway") {
        const isSidecar = b.category !== "vendor_api";
        const label = b.ready && isSidecar ? "Console →" : b.ready ? "Manage →" : "Configure →";
        const cfgBtn = el(
          doc,
          "button",
          `agw-mini-btn${!b.ready && b.category === "vendor_api" ? " primary" : ""}`,
          label,
        );
        cfgBtn.type = "button";
        cfgBtn.onclick = () => navigateHash(b.route_hash!);
        acts.append(cfgBtn);
      }
      cell.append(acts);
      return cell;
    }

    function renderDirectorySection(data: OverviewPayload): HTMLElement {
      const section = el(doc, "section", "cp-section");
      const q = searchQuery.trim().toLowerCase();
      const matches = (b: BackendEntry) =>
        !q ||
        b.title.toLowerCase().includes(q) ||
        b.backend_id.toLowerCase().includes(q) ||
        (b.description ?? "").toLowerCase().includes(q) ||
        b.models.some((m) => m.toLowerCase().includes(q));

      const pluginBackends = data.backends.filter((b) => b.backend_id !== "direct" && matches(b));
      const vendorApis = pluginBackends.filter((b) => b.category === "vendor_api");
      const sidecars = pluginBackends.filter((b) => b.category !== "vendor_api");

      if (vendorApis.length === 0 && sidecars.length === 0) {
        section.append(
          el(
            doc,
            "div",
            "cp-empty",
            q
              ? `No providers matching "${searchQuery.trim()}".`
              : "No provider plugins enabled. Enable DeepSeek, Magpie, or New API in Plugins, or configure a custom endpoint below.",
          ),
        );
        return section;
      }

      if (vendorApis.length > 0) {
        const grp = el(doc, "div", "agw-group");
        const gh = el(doc, "div", "agw-group-head");
        gh.append(
          el(doc, "span", "agw-group-label", "Model API Providers"),
          el(doc, "span", "cp-meta", `${vendorApis.length} plugin${vendorApis.length === 1 ? "" : "s"}`),
        );
        const grid = el(doc, "div", "agw-dir-grid");
        for (const b of vendorApis) {
          grid.append(renderProviderCell(b, data.caller_is_admin));
        }
        grp.append(gh, grid);
        section.append(grp);
      }

      if (sidecars.length > 0) {
        const grp = el(doc, "div", "agw-group");
        const gh = el(doc, "div", "agw-group-head");
        gh.append(
          el(doc, "span", "agw-group-label", "Gateway Sidecars"),
          el(doc, "span", "cp-meta", `${sidecars.length} plugin${sidecars.length === 1 ? "" : "s"}`),
        );
        const grid = el(doc, "div", "agw-dir-grid");
        for (const b of sidecars) {
          grid.append(renderProviderCell(b, data.caller_is_admin));
        }
        grp.append(gh, grid);
        section.append(grp);
      }

      return section;
    }

    function renderCustomEndpointSection(
      direct: BackendEntry,
      isAdmin: boolean,
    ): HTMLElement {
      const section = el(doc, "section", "cp-section");

      const summary = el(doc, "div", "agw-custom-summary");
      const left = el(doc, "div", "agw-custom-left");
      const titleRow = el(doc, "div", "cp-row");
      titleRow.append(
        el(doc, "h2", "cp-section-title", "Custom OpenAI-Compatible Endpoint"),
        el(
          doc,
          "span",
          `cp-pill${direct.ready ? " ok" : direct.configured ? " warn" : ""}`,
          direct.ready ? "Ready" : direct.configured ? "Key required" : "Not configured",
        ),
      );
      left.append(
        titleRow,
        el(
          doc,
          "span",
          "cp-meta",
          direct.configured
            ? `${direct.base_url}${direct.default_model ? ` · ${direct.default_model}` : ""}`
            : "Connect OpenAI, Qwen, SiliconFlow, OpenRouter, Ollama, or vLLM directly.",
        ),
      );
      summary.append(left);

      if (isAdmin) {
        const acts = el(doc, "div", "cp-row");
        if (direct.ready && !direct.is_effective) {
          const useBtn = el(doc, "button", "agw-mini-btn", "Use");
          useBtn.type = "button";
          useBtn.onclick = () =>
            void invoke(
              "ai_gateway.configure",
              { active_backend: "direct" },
              "Switched active AI provider to Custom OpenAI-Compatible Endpoint.",
            );
          acts.append(useBtn);
        }
        const expandBtn = el(
          doc,
          "button",
          "agw-mini-btn",
          customExpanded ? "Hide" : direct.configured ? "Edit" : "Configure",
        );
        expandBtn.type = "button";
        expandBtn.onclick = () => {
          customExpanded = !customExpanded;
          render();
        };
        acts.append(expandBtn);
        summary.append(acts);
      }
      section.append(summary);

      if (!isAdmin || !customExpanded) {
        return section;
      }

      const form = el(doc, "form", "cp-form");
      const grid = el(doc, "div", "cp-form-grid");

      const fUrl = el(doc, "div", "cp-field");
      fUrl.append(el(doc, "label", "", "Base URL *"));
      const urlInput = el(doc, "input", "cp-input");
      urlInput.type = "url";
      urlInput.required = true;
      urlInput.placeholder = "https://api.openai.com/v1 or http://127.0.0.1:11434/v1";
      urlInput.value = direct.base_url || "";
      fUrl.append(urlInput);

      const fKey = el(doc, "div", "cp-field");
      fKey.append(el(doc, "label", "", "API Key"));
      const keyInput = el(doc, "textarea", "cp-input");
      let keyInputDraft = "";
      prepareCredentialInput(keyInput, value => { keyInputDraft = value; });
      keyInput.autocomplete = "off";
      keyInput.placeholder = direct.api_key_configured
        ? `Saved (${direct.api_key_masked}) — leave blank to keep`
        : "sk-… (leave blank if keyless local endpoint)";
      fKey.append(keyInput);

      const fModel = el(doc, "div", "cp-field");
      fModel.append(el(doc, "label", "", "Default Model"));
      const modelInput = el(doc, "input", "cp-input");
      modelInput.type = "text";
      modelInput.placeholder = "gpt-4o-mini / qwen-plus / llama3.3";
      modelInput.value = direct.default_model || "";
      fModel.append(modelInput);

      grid.append(fUrl, fKey, fModel);

      const keylessLabel = el(doc, "label", "cp-check");
      const keylessCheck = doc.createElement("input");
      keylessCheck.type = "checkbox";
      keylessCheck.checked = direct.keyless;
      keylessLabel.append(
        keylessCheck,
        doc.createTextNode("Keyless local endpoint (e.g. Ollama or unauthenticated vLLM)"),
      );

      const actions = el(doc, "div", "cp-form-actions");
      const leftActs = el(doc, "div", "cp-row");
      if (direct.configured) {
        const clearBtn = el(doc, "button", "cp-btn danger", "Clear Endpoint");
        clearBtn.type = "button";
        clearBtn.onclick = async () => {
          await invoke("ai_gateway.configure", { clear_direct: true }, "Custom endpoint cleared.");
          customExpanded = false;
        };
        leftActs.append(clearBtn);
      }
      const saveBtn = el(doc, "button", "cp-btn primary", "Save Custom Endpoint");
      saveBtn.type = "submit";
      actions.append(leftActs, saveBtn);

      form.append(grid, keylessLabel, actions);
      form.onsubmit = async (ev) => {
        ev.preventDefault();
        const url = urlInput.value.trim();
        if (!url) {
          ctx.notify("error", "Enter a valid OpenAI-compatible Base URL.");
          return;
        }
        const ok = await invoke(
          "ai_gateway.configure",
          {
            direct_base_url: url,
            ...(keyInputDraft.trim() ? { direct_api_key: keyInputDraft.trim() } : {}),
            direct_model: modelInput.value.trim(),
            direct_keyless: keylessCheck.checked,
          },
          "Custom OpenAI-compatible endpoint saved.",
        );
        if (ok) {
          customExpanded = false;
        }
      };

      section.append(form);
      return section;
    }

    function renderModelsSection(data: OverviewPayload): HTMLElement {
      const section = el(doc, "section", "cp-section");
      const q = searchQuery.trim().toLowerCase();
      const filtered = q
        ? data.models.filter((m) => m.toLowerCase().includes(q))
        : data.models;

      const head = el(doc, "div", "cp-section-head");
      const left = el(doc, "div", "cp-row");
      left.append(
        el(doc, "h2", "cp-section-title", "Workspace Default Model"),
        el(doc, "span", "cp-meta", `${filtered.length} available`),
      );
      head.append(left);

      if (data.caller_is_admin && data.global_default_model) {
        const resetBtn = el(doc, "button", "agw-mini-btn", "Reset to provider default");
        resetBtn.type = "button";
        resetBtn.onclick = () =>
          void invoke(
            "ai_gateway.configure",
            { default_model: "" },
            "Cleared workspace default model override.",
          );
        head.append(resetBtn);
      }
      section.append(head);

      const list = el(doc, "div", "cp-model-list");
      for (const m of filtered) {
        const isSel = data.global_default_model === m;
        const chip = el(doc, "button", `cp-model-item${isSel ? " selected" : ""}`, m);
        chip.type = "button";
        chip.disabled = !data.caller_is_admin;
        chip.onclick = () => {
          void invoke(
            "ai_gateway.configure",
            { default_model: isSel ? "" : m },
            isSel ? "Reverted to provider default model." : `Pinned '${m}' as workspace default.`,
          );
        };
        list.append(chip);
      }
      section.append(list);
      return section;
    }

    function render() {
      const shell = el(doc, "div", "cp-shell");

      const header = el(doc, "header", "cp-header");
      const headerMain = el(doc, "div", "cp-header-main");
      const titleRow = el(doc, "div", "cp-title-row");
      titleRow.append(el(doc, "h1", "cp-title", "AI Gateway"));
      if (overview) {
        const eff = overview.effective;
        const st = el(doc, "span", `cp-pill ${eff.ready ? "ok" : "warn"}`);
        st.append(
          el(doc, "span", "cp-dot"),
          doc.createTextNode(
            eff.ready
              ? `Ready · ${eff.backend_title}${eff.model ? ` · ${eff.model}` : ""}`
              : "Not configured",
          ),
        );
        titleRow.append(st);
      }
      headerMain.append(
        titleRow,
        el(
          doc,
          "p",
          "cp-subtitle",
          "Unified provider hub and routing plane for Agent Co-Pilot and protocol LLM synthesis across installed AI plugins.",
        ),
      );

      const acts = el(doc, "div", "cp-actions");
      if (overview?.caller_is_admin && overview.effective.ready) {
        const testBtn = el(doc, "button", "cp-btn", testing ? "Testing…" : "Test Connection");
        testBtn.type = "button";
        testBtn.disabled = testing;
        testBtn.onclick = () => void runConnectivityTest();
        acts.append(testBtn);
      }
      const refBtn = el(doc, "button", "cp-btn", "Refresh");
      refBtn.type = "button";
      refBtn.onclick = () => void load();
      acts.append(refBtn);

      header.append(headerMain, acts);
      shell.append(header);

      if (testBannerMsg) shell.append(el(doc, "div", "cp-banner ok", testBannerMsg));
      if (errorMsg) shell.append(el(doc, "div", "cp-banner err", errorMsg));

      if (!overview) {
        const loading = el(doc, "div", "cp-sheet");
        loading.append(el(doc, "div", "cp-empty", "Loading AI Gateway status…"));
        shell.append(loading);
      } else {
        shell.append(renderTelemetry(overview.effective));

        const sheet = el(doc, "div", "cp-sheet");
        sheet.append(renderToolbarSection(overview));
        sheet.append(renderDirectorySection(overview));

        const directBackend = overview.backends.find((b) => b.backend_id === "direct");
        if (directBackend) {
          sheet.append(renderCustomEndpointSection(directBackend, overview.caller_is_admin));
        }

        if (overview.models.length > 0) {
          sheet.append(renderModelsSection(overview));
        }
        shell.append(sheet);
      }

      root.replaceChildren(shell);
    }

    render();
    void load();

    return {
      update(nextCtx) {
        const changed = nextCtx.projectId !== ctx.projectId || nextCtx.orgId !== ctx.orgId;
        ctx = nextCtx;
        if (changed) void load();
      },
      unmount() {
        disposed = true;
        ++seq;
        root.replaceChildren();
      },
    };
  },
};

export default page;
