/**
 * Pure Shadow-DOM console & connection page for `airalogy.magpie` (`Magpie`).
 *
 * Conforms strictly to `design.md` Control Plane Archetype (`CONTROL_PLANE_CSS` +
 * `mountChoiceControl` Top-Layer combobox, zero `<datalist>`, zero nested cards,
 * and unified English UI chrome).
 */

import {
  CONTROL_PLANE_CSS,
  prepareCredentialInput,
  mountChoiceControl,
  mountInShadowDom,
  type DomPageDefinition,
  type ManagedControlHandle,
  type PluginPageContext,
} from "@airalogy/plugin-sdk-web";

interface MagpieConnection {
  configured: boolean;
  ready: boolean;
  reachable: boolean;
  source?: string;
  internal_url: string;
  public_url: string;
  base_url: string;
  default_model: string;
  magpie_version: string | null;
  api_key_configured: boolean;
  api_key_masked: string;
  keyless?: boolean;
  admin_key_configured: boolean;
  error: string | null;
}

interface DetectedDesktopInfo {
  detected: boolean;
  url: string;
  web_url: string;
  version: string | null;
  models_count: number;
  first_model: string;
  keyless: boolean;
  already_connected: boolean;
  persisted: boolean;
}

interface WebConsoleInfo {
  available: boolean;
  allowed: boolean;
  proxy_path: string;
  web_url: string;
  web_url_configured: boolean;
  web_key_configured: boolean;
}

interface ModelItem {
  id: string;
  display_name?: string;
}

interface RoutingGroupItem {
  id: string;
  name: string;
  ref: string;
  disabled: boolean;
}

interface LocalRuntimeInfo {
  installed: boolean;
  binary_path: string | null;
  version: string | null;
  managed: boolean;
  running: boolean;
  pid: number | null;
  api_port: number;
  web_port: number;
  api_url: string;
  web_url: string;
  data_dir: string;
  started_at: string | null;
  last_error: string | null;
  deployment_mode: "local_managed" | "local_desktop" | "external" | "local_ready" | "uninstalled";
}

interface StatusPayload {
  caller_is_admin: boolean;
  detected_desktop?: DetectedDesktopInfo | null;
  local_runtime?: LocalRuntimeInfo;
  web_console: WebConsoleInfo;
  connection: MagpieConnection;
  models: ModelItem[];
  routing_groups: RoutingGroupItem[];
}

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

export const page: DomPageDefinition = {
  contract: "dom-mount-v1",
  routePath: "/projects/:projectId/magpie",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    const { mountPoint: root } = mountInShadowDom(container, CONTROL_PLANE_CSS, () => {});

    let ctx: PluginPageContext = initialCtx;
    let disposed = false;
    let seq = 0;
    let status: StatusPayload | null = null;
    let showSettings = false;
    let errorMsg = "";
    let localBusy = false;
    let modelBusy = false;
    let modelQuery = "";
    let iframeReloadKey = 0;
    const mountedControls: ManagedControlHandle[] = [];

    function cleanupControls() {
      while (mountedControls.length > 0) {
        mountedControls.pop()?.unmount();
      }
    }

    async function triggerStartLocal() {
      localBusy = true;
      errorMsg = "";
      render();
      try {
        const res = await ctx.invokeCommand<{ attached_existing?: boolean }>("magpie.start_local", {
          request_key: `mgp_start_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        });
        ctx.notify(
          "success",
          res.result?.attached_existing
            ? "Connected directly to local Magpie — AI Gateway and Co-Pilot are ready."
            : "Started local native Magpie and connected to AI Gateway.",
        );
        showSettings = false;
        iframeReloadKey += 1;
        ctx.emitChanged();
        await load();
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err);
        ctx.notify("error", errorMsg);
      } finally {
        localBusy = false;
        render();
      }
    }

    async function selectDefaultModel(internalUrl: string, modelId: string) {
      if (!internalUrl || !modelId || modelBusy) return;
      modelBusy = true;
      errorMsg = "";
      render();
      try {
        await ctx.invokeCommand("magpie.configure", {
          request_key: `mgp_mdl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          internal_url: internalUrl,
          default_model: modelId,
        });
        ctx.notify("success", `Magpie default model set to ${modelId}.`);
        ctx.emitChanged();
        await load();
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err);
        ctx.notify("error", errorMsg);
      } finally {
        modelBusy = false;
        render();
      }
    }

    async function triggerStopLocal() {
      localBusy = true;
      errorMsg = "";
      render();
      try {
        await ctx.invokeCommand("magpie.stop_local", {
          request_key: `mgp_stop_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        });
        ctx.notify("info", "Stopped local managed Magpie process.");
        ctx.emitChanged();
        await load();
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : String(err);
        ctx.notify("error", errorMsg);
      } finally {
        localBusy = false;
        render();
      }
    }

    async function load() {
      const current = ++seq;
      try {
        const res = await ctx.invokeCommand<StatusPayload>("magpie.status", {});
        if (disposed || current !== seq) return;
        status = res.result ?? null;
        errorMsg = "";
      } catch (err) {
        if (disposed || current !== seq) return;
        errorMsg = err instanceof Error ? err.message : String(err);
        ctx.notify("error", errorMsg);
      }
      render();
    }

    function renderRuntimeBanner(data: StatusPayload): HTMLElement | null {
      const c = data.connection;
      const lr = data.local_runtime;
      const dd = data.detected_desktop;

      if (dd?.detected && !dd.persisted) {
        const bar = el(doc, "div", "cp-banner ok");
        bar.setAttribute("data-testid", "magpie-desktop-detected-bar");
        const body = el(doc, "div", "cp-banner-body");
        body.append(
          el(
            doc,
            "span",
            "cp-banner-title",
            `Local Magpie${dd.version ? ` v${dd.version}` : ""} detected (${dd.models_count} models · keyless loopback)`,
          ),
          el(
            doc,
            "span",
            "cp-banner-sub",
            `${dd.url}${dd.first_model ? ` · Suggested model: ${dd.first_model}` : ""}`,
          ),
        );
        const attachBtn = el(
          doc,
          "button",
          "cp-btn primary",
          localBusy ? "Connecting…" : "Connect Local Magpie",
        );
        attachBtn.type = "button";
        attachBtn.disabled = localBusy;
        attachBtn.setAttribute("data-testid", "magpie-attach-desktop-btn");
        attachBtn.onclick = () => void triggerStartLocal();
        bar.append(body, attachBtn);
        return bar;
      }

      if (!lr) return null;
      const bar = el(doc, "div", "cp-banner");
      bar.setAttribute("data-testid", "magpie-local-runtime-bar");
      const body = el(doc, "div", "cp-banner-body");

      if (lr.running) {
        body.append(
          el(doc, "span", "cp-banner-title", `Local native binary running (PID ${lr.pid ?? "-"})`),
          el(
            doc,
            "span",
            "cp-banner-sub",
            `${lr.binary_path ?? "magpie"} · API :${lr.api_port} · Web :${lr.web_port}`,
          ),
        );
        const stopBtn = el(doc, "button", "cp-btn danger", localBusy ? "Stopping…" : "Stop Local");
        stopBtn.type = "button";
        stopBtn.disabled = localBusy;
        stopBtn.setAttribute("data-testid", "magpie-stop-local-btn");
        stopBtn.onclick = () => void triggerStopLocal();
        bar.append(body, stopBtn);
      } else if (lr.deployment_mode === "local_desktop") {
        body.append(
          el(doc, "span", "cp-banner-title", "Connected to local Magpie desktop (keyless loopback)"),
          el(doc, "span", "cp-banner-sub", `${c.internal_url} · ${data.models.length} models available`),
        );
        bar.append(body, el(doc, "span", "cp-pill ok", "Local Direct"));
      } else if (lr.installed) {
        body.append(
          el(doc, "span", "cp-banner-title", "Local native Magpie binary detected"),
          el(doc, "span", "cp-banner-sub", `${lr.binary_path}${lr.version ? ` (${lr.version})` : ""}`),
        );
        if (!c.reachable) {
          const startBtn = el(doc, "button", "cp-btn primary", localBusy ? "Starting…" : "Start Local Magpie");
          startBtn.type = "button";
          startBtn.disabled = localBusy;
          startBtn.setAttribute("data-testid", "magpie-start-local-btn");
          startBtn.onclick = () => void triggerStartLocal();
          bar.append(body, startBtn);
        } else {
          bar.append(body, el(doc, "span", "cp-pill ok", "External Service"));
        }
      } else {
        body.append(
          el(
            doc,
            "span",
            "cp-banner-title",
            "Zero-Docker local mode: run Magpie desktop or place native binary in PATH",
          ),
          el(
            doc,
            "span",
            "cp-banner-sub",
            "Auto-detects 127.0.0.1:3425 · ~/.local/bin/magpie · PATH · AIRALOGY_MAGPIE_BIN",
          ),
        );
        bar.append(body);
      }
      return bar;
    }

    function renderConfigSheet(data: StatusPayload): HTMLElement {
      const c = data.connection;
      const wc = data.web_console;
      const sheet = el(doc, "div", "cp-sheet");
      const section = el(doc, "section", "cp-section");

      const head = el(doc, "div", "cp-section-head");
      head.append(
        el(doc, "h2", "cp-section-title", "Connection Settings"),
        el(
          doc,
          "span",
          "cp-meta",
          c.ready ? `Ready (${c.api_key_masked || "Keyless"})` : "Configuration required",
        ),
      );

      const targets = [
        ...new Set([
          ...data.routing_groups.filter((g) => !g.disabled).map((g) => g.ref),
          ...data.models.map((m) => m.id),
        ]),
      ];
      let selectedModel = c.default_model || "";

      const form = doc.createElement("form");
      form.className = "cp-form";
      const grid = el(doc, "div", "cp-form-grid");

      const fUrl = el(doc, "div", "cp-field");
      fUrl.append(el(doc, "label", "", "Magpie API URL *"));
      const urlInp = el(doc, "input", "cp-input");
      urlInp.required = true;
      urlInp.value = c.internal_url || "";
      urlInp.placeholder = "http://127.0.0.1:3425";
      fUrl.append(urlInp);

      const fKey = el(doc, "div", "cp-field");
      fKey.append(
        el(
          doc,
          "label",
          "",
          c.keyless
            ? "API Key (keyless local loopback; optional)"
            : c.api_key_configured
              ? `API Key (saved ${c.api_key_masked}; leave blank to keep)`
              : "API Key (optional on 127.0.0.1)",
        ),
      );
      const keyInp = el(doc, "textarea", "cp-input");
      let keyInpDraft = "";
      prepareCredentialInput(keyInp, value => { keyInpDraft = value; });
      keyInp.placeholder = "Leave blank for local, or enter sk-magpie-key-...";
      fKey.append(keyInp);

      const fModel = el(doc, "div", "cp-field");
      fModel.append(el(doc, "label", "", "Default Model / Routing Group (optional)"));
      const modelHost = el(doc, "div", "cp-choice-host");
      mountedControls.push(
        mountChoiceControl(modelHost, {
          name: "default_model",
          options: targets.map((t) => ({ value: t, label: t })),
          value: selectedModel || null,
          mode: "editor",
          readonly: false,
          disabled: false,
          label: "Default Model",
          placeholder: "e.g. group/lab-pool or deepseek/deepseek-chat",
          searchPlaceholder: "Filter or type model / routing group…",
          presentation: "combobox",
          clearable: true,
          allowCustom: true,
          onChange: (next) => {
            selectedModel = next ?? "";
          },
        }),
      );
      fModel.append(modelHost);

      const fWebUrl = el(doc, "div", "cp-field");
      fWebUrl.append(el(doc, "label", "", "Native Web Console URL (optional)"));
      const webUrlInp = el(doc, "input", "cp-input");
      webUrlInp.value = wc.web_url || "";
      webUrlInp.placeholder = "http://127.0.0.1:13430";
      fWebUrl.append(webUrlInp);

      const fWebKey = el(doc, "div", "cp-field");
      fWebKey.append(
        el(
          doc,
          "label",
          "",
          wc.web_key_configured ? "MAGPIE_WEB_KEY (saved; leave blank to keep)" : "MAGPIE_WEB_KEY (optional)",
        ),
      );
      const webKeyInp = el(doc, "textarea", "cp-input");
      let webKeyInpDraft = "";
      prepareCredentialInput(webKeyInp, value => { webKeyInpDraft = value; });
      webKeyInp.placeholder = "32-char hex web key";
      fWebKey.append(webKeyInp);

      grid.append(fUrl, fKey, fModel, fWebUrl, fWebKey);

      const actions = el(doc, "div", "cp-form-actions");
      actions.append(
        el(
          doc,
          "span",
          "cp-hint",
          "Once saved here, AI Gateway automatically discovers and routes requests through Magpie.",
        ),
      );
      const saveBtn = el(doc, "button", "cp-btn primary", "Save Magpie Settings");
      saveBtn.type = "submit";
      actions.append(saveBtn);

      form.append(grid, actions);
      form.onsubmit = async (ev) => {
        ev.preventDefault();
        errorMsg = "";
        try {
          await ctx.invokeCommand("magpie.configure", {
            request_key: `mgp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            internal_url: urlInp.value.trim(),
            default_model: selectedModel.trim(),
            web_url: webUrlInp.value.trim(),
            ...(keyInpDraft.trim() ? { api_key: keyInpDraft.trim() } : {}),
            ...(webKeyInpDraft.trim() ? { web_key: webKeyInpDraft.trim() } : {}),
          });
          ctx.notify("success", "Magpie configuration saved.");
          showSettings = false;
          ctx.emitChanged();
          await load();
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : String(err);
          ctx.notify("error", errorMsg);
          render();
        }
      };

      const details = doc.createElement("details");
      details.className = "cp-guide";
      const sum = doc.createElement("summary");
      sum.textContent = "Deployment reference (native binary or Docker Compose)";
      details.append(
        sum,
        el(
          doc,
          "pre",
          "cp-code",
          [
            "# Option 1 (Recommended, zero Docker): install native binary to ~/.local/bin/magpie",
            "MAGPIE_WEB_KEY=replace-with-32-char-hex-key \\",
            `MAGPIE_WEB_URL=${typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8000"}/_plugin_proxy/airalogy.magpie \\`,
            "magpie serve --web=127.0.0.1:13430",
            "",
            "# Option 2 (Team server): Docker Compose sidecar or remote URL",
            "docker compose -f deploy/single-lab/docker-compose.yml --profile magpie up -d",
          ].join("\n"),
        ),
      );

      section.append(head, form, details);
      sheet.append(section);
      return sheet;
    }

    function renderLiveModelsSection(data: StatusPayload): HTMLElement {
      const c = data.connection;
      const dd = data.detected_desktop;
      const allModels = [
        ...new Set([
          ...data.routing_groups.filter((g) => !g.disabled).map((g) => g.ref),
          ...data.models.map((m) => m.id),
        ]),
      ];

      const sheet = el(doc, "div", "cp-sheet");
      sheet.setAttribute("data-testid", "magpie-live-models-panel");
      const section = el(doc, "section", "cp-section");

      const head = el(doc, "div", "cp-section-head");
      head.append(
        el(
          doc,
          "h2",
          "cp-section-title",
          data.local_runtime?.deployment_mode === "local_desktop"
            ? "Local Magpie Model Catalog"
            : "Magpie Models & Quick Switch",
        ),
        el(doc, "span", "cp-meta", `${allModels.length} live models`),
      );
      if (dd?.detected && !dd.persisted && data.caller_is_admin) {
        const pinBtn = el(
          doc,
          "button",
          "cp-btn primary",
          localBusy ? "Saving…" : "Pin as Workspace Default",
        );
        pinBtn.type = "button";
        pinBtn.disabled = localBusy;
        pinBtn.setAttribute("data-testid", "magpie-pin-desktop-btn");
        pinBtn.onclick = () => void triggerStartLocal();
        head.append(pinBtn);
      }

      const hint = el(
        doc,
        "p",
        "cp-hint",
        "Airalogy is connected directly to your running Magpie instance. Click any model below to set it as the default model.",
      );

      const searchRow = el(doc, "div", "cp-row between");
      const searchInp = el(doc, "input", "cp-input");
      searchInp.style.maxWidth = "340px";
      searchInp.placeholder = `Filter ${allModels.length} models (e.g. deepseek, claude, gpt, gemini)…`;
      searchInp.value = modelQuery;
      const countMeta = el(doc, "span", "cp-meta", "");
      searchRow.append(searchInp, countMeta);

      const list = el(doc, "div", "cp-model-list");
      const renderItems = () => {
        const q = modelQuery.trim().toLowerCase();
        const filtered = q ? allModels.filter((id) => id.toLowerCase().includes(q)) : allModels;
        countMeta.textContent = q
          ? `${filtered.length} / ${allModels.length} shown`
          : `${allModels.length} models`;
        list.replaceChildren();
        if (filtered.length === 0) {
          list.append(el(doc, "span", "cp-hint", "No models match your filter."));
          return;
        }
        for (const id of filtered) {
          const isCurrent = c.default_model === id;
          const btn = el(doc, "button", isCurrent ? "cp-model-item selected" : "cp-model-item", id);
          btn.type = "button";
          btn.disabled = modelBusy;
          btn.title = isCurrent ? "Active default model" : `Set ${id} as default model`;
          btn.onclick = () => void selectDefaultModel(c.internal_url, id);
          list.append(btn);
        }
      };

      searchInp.addEventListener("input", () => {
        modelQuery = searchInp.value;
        renderItems();
      });
      renderItems();

      section.append(head, hint, searchRow, list);
      sheet.append(section);
      return sheet;
    }

    function renderTelemetry(data: StatusPayload): HTMLElement {
      const c = data.connection;
      const mode = data.local_runtime?.deployment_mode;
      const sourceLabel =
        c.source === "local_detected"
          ? "Auto-detected local"
          : mode === "local_desktop"
            ? "Local desktop"
            : mode === "local_managed"
              ? "Managed native binary"
              : "External service";
      const strip = el(doc, "div", "cp-telemetry");
      const addMetric = (label: string, val: string, mono = false) => {
        const cell = el(doc, "div", "cp-metric");
        cell.append(
          el(doc, "span", "cp-metric-label", label),
          el(doc, "span", mono ? "cp-metric-val mono" : "cp-metric-val", val || "—"),
        );
        strip.append(cell);
      };
      addMetric("Deployment", sourceLabel);
      addMetric("API Endpoint", c.base_url || c.internal_url || "—", true);
      addMetric("Auth", c.keyless ? "Keyless loopback" : c.api_key_masked || "Not configured", true);
      addMetric("Default Model", c.default_model || "Auto", true);
      return strip;
    }

    function render() {
      cleanupControls();
      const shell = el(doc, "div", "cp-shell");
      shell.setAttribute("data-testid", "domain-magpie-view");

      const header = el(doc, "header", "cp-header");
      const headerMain = el(doc, "div", "cp-header-main");
      const titleRow = el(doc, "div", "cp-title-row");
      titleRow.append(el(doc, "h1", "cp-title", "Magpie"));
      if (status) {
        const c = status.connection;
        const st = el(doc, "span", "cp-pill " + (c.reachable ? "ok" : c.configured ? "err" : "warn"));
        st.append(
          el(doc, "span", "cp-dot"),
          doc.createTextNode(
            c.reachable
              ? `Online · v${(c.magpie_version ?? "dev").replace(/^v/i, "")}`
              : c.configured
                ? "Offline"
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
          "Local-first multi-provider AI gateway and native routing console.",
        ),
      );

      const acts = el(doc, "div", "cp-actions");
      if (
        status?.caller_is_admin &&
        status.detected_desktop?.detected &&
        !status.detected_desktop.already_connected
      ) {
        const attachTop = el(doc, "button", "cp-btn primary", localBusy ? "Connecting…" : "Connect Local");
        attachTop.type = "button";
        attachTop.disabled = localBusy;
        attachTop.setAttribute("data-testid", "magpie-attach-desktop-top-btn");
        attachTop.onclick = () => void triggerStartLocal();
        acts.append(attachTop);
      } else if (status?.caller_is_admin && status.local_runtime?.running) {
        const stopTop = el(doc, "button", "cp-btn danger", localBusy ? "Stopping…" : "Stop Local");
        stopTop.type = "button";
        stopTop.disabled = localBusy;
        stopTop.setAttribute("data-testid", "magpie-stop-local-top-btn");
        stopTop.onclick = () => void triggerStopLocal();
        acts.append(stopTop);
      } else if (
        status?.caller_is_admin &&
        status.local_runtime?.installed &&
        !status.connection.reachable
      ) {
        const startTop = el(doc, "button", "cp-btn primary", localBusy ? "Starting…" : "Start Local");
        startTop.type = "button";
        startTop.disabled = localBusy;
        startTop.setAttribute("data-testid", "magpie-start-local-top-btn");
        startTop.onclick = () => void triggerStartLocal();
        acts.append(startTop);
      }

      const gwLink = el(doc, "a", "cp-btn", "AI Gateway →");
      gwLink.href = "#ai-gateway";
      acts.append(gwLink);

      const canEmbed = Boolean(status?.caller_is_admin && status.web_console?.available);
      const hasLiveFallback = Boolean(status?.caller_is_admin && !canEmbed && status.connection.reachable);

      if (canEmbed || hasLiveFallback) {
        const cfgBtn = el(doc, "button", "cp-btn", showSettings ? "Hide Settings" : "Settings");
        cfgBtn.type = "button";
        cfgBtn.onclick = () => {
          showSettings = !showSettings;
          render();
        };
        acts.append(cfgBtn);
      }
      if (canEmbed && status) {
        const openExt = el(doc, "a", "cp-btn", "Open Tab ↗");
        openExt.href = status.web_console.proxy_path;
        openExt.target = "_blank";
        openExt.rel = "noopener";
        acts.append(openExt);
      }

      const refBtn = el(doc, "button", "cp-btn", "Refresh");
      refBtn.type = "button";
      refBtn.onclick = () => {
        iframeReloadKey += 1;
        void load();
      };
      acts.append(refBtn);

      header.append(headerMain, acts);
      shell.append(header);

      if (errorMsg) shell.append(el(doc, "div", "cp-banner err", errorMsg));

      if (!status) {
        const loading = el(doc, "div", "cp-sheet");
        loading.append(el(doc, "div", "cp-empty", "Loading Magpie status…"));
        shell.append(loading);
      } else {
        shell.append(renderTelemetry(status));

        if (!status.caller_is_admin) {
          const sheet = el(doc, "div", "cp-sheet");
          sheet.append(
            el(
              doc,
              "div",
              "cp-empty",
              status.connection.ready
                ? "Magpie is active and routed via AI Gateway. Admin access is required to manage console settings."
                : "Magpie has not been configured by a workspace administrator yet.",
            ),
          );
          shell.append(sheet);
        } else {
          if (status.detected_desktop?.detected && !status.detected_desktop.already_connected) {
            const dd = status.detected_desktop;
            const banner = el(doc, "div", "cp-banner ok");
            banner.setAttribute("data-testid", "magpie-desktop-banner");
            const body = el(doc, "div", "cp-banner-body");
            body.append(
              el(
                doc,
                "span",
                "cp-banner-title",
                `Local Magpie${dd.version ? ` v${dd.version}` : ""} detected (${dd.models_count} models · keyless loopback)`,
              ),
              el(doc, "span", "cp-banner-sub", `${dd.url}${dd.first_model ? ` · Suggested: ${dd.first_model}` : ""}`),
            );
            const btn = el(doc, "button", "cp-btn primary", localBusy ? "Connecting…" : "Switch to Local Magpie");
            btn.type = "button";
            btn.disabled = localBusy;
            btn.onclick = () => void triggerStartLocal();
            banner.append(body, btn);
            shell.append(banner);
          }

          if ((!canEmbed && !hasLiveFallback) || showSettings) {
            const rtBanner = renderRuntimeBanner(status);
            if (rtBanner && !(status.detected_desktop?.detected && !status.detected_desktop.already_connected)) {
              shell.append(rtBanner);
            }
            shell.append(renderConfigSheet(status));
          }

          if (canEmbed) {
            const wrap = el(doc, "div", "cp-frame");
            const iframe = doc.createElement("iframe");
            iframe.className = "cp-iframe";
            iframe.setAttribute("data-testid", "magpie-native-console-iframe");
            iframe.title = "Magpie Native Web Console";
            iframe.src =
              iframeReloadKey > 0
                ? `${status.web_console.proxy_path}?_r=${iframeReloadKey}`
                : status.web_console.proxy_path;
            wrap.append(iframe);
            shell.append(wrap);
          } else if (hasLiveFallback) {
            shell.append(renderLiveModelsSection(status));
          }
        }
      }

      root.replaceChildren(shell);
    }

    render();
    void load();

    return {
      update(nextCtx) {
        const changed = nextCtx.orgId !== ctx.orgId;
        ctx = nextCtx;
        if (changed) void load();
      },
      unmount() {
        disposed = true;
        ++seq;
        cleanupControls();
        root.replaceChildren();
      },
    };
  },
};

export default page;
