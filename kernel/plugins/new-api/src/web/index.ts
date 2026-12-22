/**
 * Pure Shadow-DOM console & connection page for `airalogy.new-api` (`New API`).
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

interface NewApiConnection {
  configured: boolean;
  ready: boolean;
  reachable: boolean;
  internal_url: string;
  public_url: string;
  base_url: string;
  console_url: string;
  default_model: string;
  default_group: string;
  version: string | null;
  system_name: string | null;
  api_key_configured: boolean;
  api_key_masked: string;
  access_token_configured: boolean;
  error: string | null;
}

interface WebConsoleInfo {
  available: boolean;
  allowed: boolean;
  console_url: string;
  embed_mode: string;
}

interface LocalRuntimeInfo {
  installed: boolean;
  binary_path: string | null;
  version: string | null;
  managed: boolean;
  running: boolean;
  pid: number | null;
  port: number;
  url: string;
  data_dir: string;
  started_at: string | null;
  last_error: string | null;
  deployment_mode: "local_managed" | "external" | "local_ready" | "uninstalled";
}

interface StatusPayload {
  caller_is_admin: boolean;
  local_runtime?: LocalRuntimeInfo;
  web_console: WebConsoleInfo;
  connection: NewApiConnection;
  models: string[];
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
  routePath: "/projects/:projectId/new-api",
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
        await ctx.invokeCommand("new_api.start_local", {
          request_key: `napi_start_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        });
        ctx.notify("success", "Started local native New API and connected to AI Gateway.");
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

    async function triggerStopLocal() {
      localBusy = true;
      errorMsg = "";
      render();
      try {
        await ctx.invokeCommand("new_api.stop_local", {
          request_key: `napi_stop_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        });
        ctx.notify("info", "Stopped local managed New API process.");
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
        const res = await ctx.invokeCommand<StatusPayload>("new_api.status", {});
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
      if (!lr) return null;

      const bar = el(doc, "div", "cp-banner");
      bar.setAttribute("data-testid", "new-api-local-runtime-bar");
      const body = el(doc, "div", "cp-banner-body");

      if (lr.running) {
        body.append(
          el(doc, "span", "cp-banner-title", `Local native binary running (PID ${lr.pid ?? "-"})`),
          el(doc, "span", "cp-banner-sub", `${lr.binary_path ?? "new-api"} · ${lr.url}`),
        );
        const stopBtn = el(doc, "button", "cp-btn danger", localBusy ? "Stopping…" : "Stop Local");
        stopBtn.type = "button";
        stopBtn.disabled = localBusy;
        stopBtn.setAttribute("data-testid", "new-api-stop-local-btn");
        stopBtn.onclick = () => void triggerStopLocal();
        bar.append(body, stopBtn);
      } else if (lr.installed) {
        body.append(
          el(doc, "span", "cp-banner-title", "Local native New API binary detected"),
          el(doc, "span", "cp-banner-sub", lr.binary_path ?? "new-api"),
        );
        if (!c.reachable) {
          const startBtn = el(doc, "button", "cp-btn primary", localBusy ? "Starting…" : "Start Local New API");
          startBtn.type = "button";
          startBtn.disabled = localBusy;
          startBtn.setAttribute("data-testid", "new-api-start-local-btn");
          startBtn.onclick = () => void triggerStartLocal();
          bar.append(body, startBtn);
        } else {
          bar.append(body, el(doc, "span", "cp-pill ok", "External Service"));
        }
      } else {
        body.append(
          el(doc, "span", "cp-banner-title", "Zero-Docker local mode: place native new-api binary in PATH"),
          el(
            doc,
            "span",
            "cp-banner-sub",
            "Auto-detects ~/.local/bin/new-api · PATH · AIRALOGY_NEW_API_BIN (or connect remote/Docker URL)",
          ),
        );
        bar.append(body);
      }
      return bar;
    }

    function renderConfigSheet(data: StatusPayload): HTMLElement {
      const c = data.connection;
      const sheet = el(doc, "div", "cp-sheet");
      const section = el(doc, "section", "cp-section");

      const head = el(doc, "div", "cp-section-head");
      head.append(
        el(doc, "h2", "cp-section-title", "Connection Settings"),
        el(
          doc,
          "span",
          "cp-meta",
          c.ready ? `Ready (${c.api_key_masked || "Key saved"})` : "Configuration required",
        ),
      );

      let selectedModel = c.default_model || "";

      const form = doc.createElement("form");
      form.className = "cp-form";
      const grid = el(doc, "div", "cp-form-grid");

      const fUrl = el(doc, "div", "cp-field");
      fUrl.append(el(doc, "label", "", "New API Service URL *"));
      const urlInp = el(doc, "input", "cp-input");
      urlInp.required = true;
      urlInp.value = c.internal_url || "";
      urlInp.placeholder = "http://127.0.0.1:13000";
      fUrl.append(urlInp);

      const fKey = el(doc, "div", "cp-field");
      fKey.append(
        el(
          doc,
          "label",
          "",
          c.api_key_configured
            ? `Relay Token sk-... (saved ${c.api_key_masked}; leave blank to keep)`
            : "Relay Token (sk-..., or auto-provisioned via Admin PAT)",
        ),
      );
      const keyInp = el(doc, "textarea", "cp-input");
      let keyInpDraft = "";
      prepareCredentialInput(keyInp, value => { keyInpDraft = value; });
      keyInp.placeholder = "sk-...";
      fKey.append(keyInp);

      const fModel = el(doc, "div", "cp-field");
      fModel.append(el(doc, "label", "", "Default Model (optional)"));
      const modelHost = el(doc, "div", "cp-choice-host");
      mountedControls.push(
        mountChoiceControl(modelHost, {
          name: "default_model",
          options: data.models.map((m) => ({ value: m, label: m })),
          value: selectedModel || null,
          mode: "editor",
          readonly: false,
          disabled: false,
          label: "Default Model",
          placeholder: "e.g. deepseek-chat or gpt-4o-mini",
          searchPlaceholder: "Filter or type model ID…",
          presentation: "combobox",
          clearable: true,
          allowCustom: true,
          onChange: (next) => {
            selectedModel = next ?? "";
          },
        }),
      );
      fModel.append(modelHost);

      const fConsole = el(doc, "div", "cp-field");
      fConsole.append(el(doc, "label", "", "Console URL (defaults to service URL)"));
      const consoleInp = el(doc, "input", "cp-input");
      consoleInp.value = c.console_url || "";
      consoleInp.placeholder = "http://127.0.0.1:13000";
      fConsole.append(consoleInp);

      const fPat = el(doc, "div", "cp-field");
      fPat.append(
        el(
          doc,
          "label",
          "",
          c.access_token_configured
            ? "Admin PAT (saved; leave blank to keep)"
            : "Admin PAT (optional — fetches models & issues relay keys)",
        ),
      );
      const patInp = el(doc, "textarea", "cp-input");
      let patInpDraft = "";
      prepareCredentialInput(patInp, value => { patInpDraft = value; });
      patInp.placeholder = "New API system access token";
      fPat.append(patInp);

      grid.append(fUrl, fKey, fModel, fConsole, fPat);

      const actions = el(doc, "div", "cp-form-actions");
      actions.append(
        el(
          doc,
          "span",
          "cp-hint",
          "Once saved here, AI Gateway automatically discovers and routes requests through New API.",
        ),
      );
      const saveBtn = el(doc, "button", "cp-btn primary", "Save New API Settings");
      saveBtn.type = "submit";
      actions.append(saveBtn);

      form.append(grid, actions);
      form.onsubmit = async (ev) => {
        ev.preventDefault();
        errorMsg = "";
        try {
          await ctx.invokeCommand("new_api.configure", {
            request_key: `napi_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            internal_url: urlInp.value.trim(),
            console_url: consoleInp.value.trim() || urlInp.value.trim(),
            default_model: selectedModel.trim(),
            ...(keyInpDraft.trim() ? { api_key: keyInpDraft.trim() } : {}),
            ...(patInpDraft.trim() ? { access_token: patInpDraft.trim() } : {}),
          });
          ctx.notify("success", "New API configuration saved.");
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
            "# Option 1 (Recommended, zero Docker): place native binary in ~/.local/bin/new-api",
            "SQLITE_PATH=./.airalogy-data/sidecars/new-api/new-api.db new-api --port 13000",
            "",
            "# Option 2 (Team server): Docker Compose sidecar or remote URL",
            "docker compose -f deploy/single-lab/docker-compose.yml --profile new-api up -d",
          ].join("\n"),
        ),
      );

      section.append(head, form, details);
      sheet.append(section);
      return sheet;
    }

    function renderTelemetry(data: StatusPayload): HTMLElement {
      const c = data.connection;
      const mode = data.local_runtime?.deployment_mode;
      const sourceLabel =
        mode === "local_managed" ? "Managed native binary" : mode === "external" ? "External service" : "Not running";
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
      addMetric("Service URL", c.base_url || c.internal_url || "—", true);
      addMetric("Relay Key", c.api_key_masked || "Not configured", true);
      addMetric("Default Model", c.default_model || "Auto", true);
      return strip;
    }

    function render() {
      cleanupControls();
      const shell = el(doc, "div", "cp-shell");
      shell.setAttribute("data-testid", "domain-new-api-view");

      const header = el(doc, "header", "cp-header");
      const headerMain = el(doc, "div", "cp-header-main");
      const titleRow = el(doc, "div", "cp-title-row");
      titleRow.append(el(doc, "h1", "cp-title", "New API"));
      if (status) {
        const c = status.connection;
        const st = el(doc, "span", "cp-pill " + (c.reachable ? "ok" : c.configured ? "err" : "warn"));
        st.append(
          el(doc, "span", "cp-dot"),
          doc.createTextNode(
            c.reachable
              ? `${c.system_name || "New API"} Online · ${c.version || "dev"}`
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
          "Multi-channel AI relay hub and native management console.",
        ),
      );

      const acts = el(doc, "div", "cp-actions");
      if (status?.caller_is_admin && status.local_runtime?.running) {
        const stopTop = el(doc, "button", "cp-btn danger", localBusy ? "Stopping…" : "Stop Local");
        stopTop.type = "button";
        stopTop.disabled = localBusy;
        stopTop.setAttribute("data-testid", "new-api-stop-local-top-btn");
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
        startTop.setAttribute("data-testid", "new-api-start-local-top-btn");
        startTop.onclick = () => void triggerStartLocal();
        acts.append(startTop);
      }

      const gwLink = el(doc, "a", "cp-btn", "AI Gateway →");
      gwLink.href = "#ai-gateway";
      acts.append(gwLink);

      if (status?.caller_is_admin && status.web_console?.available) {
        const cfgBtn = el(doc, "button", "cp-btn", showSettings ? "Hide Settings" : "Settings");
        cfgBtn.type = "button";
        cfgBtn.onclick = () => {
          showSettings = !showSettings;
          render();
        };
        acts.append(cfgBtn);

        const openExt = el(doc, "a", "cp-btn", "Open Tab ↗");
        openExt.href = status.web_console.console_url;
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
        loading.append(el(doc, "div", "cp-empty", "Loading New API status…"));
        shell.append(loading);
      } else {
        shell.append(renderTelemetry(status));
        const canEmbed =
          status.caller_is_admin &&
          status.web_console?.available &&
          Boolean(status.web_console.console_url);
        if (!status.caller_is_admin) {
          const sheet = el(doc, "div", "cp-sheet");
          sheet.append(
            el(
              doc,
              "div",
              "cp-empty",
              status.connection.ready
                ? "New API is active and routed via AI Gateway. Admin access is required to manage console settings."
                : "New API has not been configured by a workspace administrator yet.",
            ),
          );
          shell.append(sheet);
        } else {
          if (!canEmbed || showSettings) {
            const rtBanner = renderRuntimeBanner(status);
            if (rtBanner) shell.append(rtBanner);
            shell.append(renderConfigSheet(status));
          }
          if (canEmbed) {
            const wrap = el(doc, "div", "cp-frame");
            const iframe = doc.createElement("iframe");
            iframe.className = "cp-iframe";
            iframe.setAttribute("data-testid", "new-api-native-console-iframe");
            iframe.title = "New API Native Web Console";
            const sep = status.web_console.console_url.includes("?") ? "&" : "?";
            iframe.src =
              iframeReloadKey > 0
                ? `${status.web_console.console_url}${sep}_r=${iframeReloadKey}`
                : status.web_console.console_url;
            wrap.append(iframe);
            shell.append(wrap);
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
