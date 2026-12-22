/**
 * Standalone Shadow-DOM Control Plane for `airalogy.deepseek-api` (`DeepSeek`).
 */

import {
  CONTROL_PLANE_CSS,
  matchesServiceKey,
  prepareCredentialInput,
  type SavedAccountKey,
  mountInShadowDom,
  type DomPageDefinition,
  choiceMenuPresentation,
  mountChoiceControl,
} from "@airalogy/plugin-sdk-web";
import { DEEPSEEK_API_ICON } from "../icon.js";

interface DeepSeekKeyItem {
  key_id: string;
  label: string;
  masked_preview: string;
  is_primary: boolean;
  enabled: boolean;
  last_status: string;
  last_error: string | null;
  last_tested_at: string | null;
  created_at: string;
}

interface DeepSeekCatalogModel {
  id: string;
  label: string;
  badge: string;
  context_window: string;
  vision: boolean;
  reasoning: boolean;
  source: "curated" | "discovered" | "custom";
  enabled: boolean;
  is_default: boolean;
}

interface DeepSeekBalanceSnapshot {
  is_available: boolean;
  summary: string;
  checked_at: string;
}

interface DeepSeekStatusPayload {
  caller_is_admin: boolean;
  research_enabled?: boolean;
  enabled: boolean;
  configured: boolean;
  ready: boolean;
  default_model: string;
  active_key_masked: string;
  source: string;
  env_key_detected: boolean;
  env_key_masked: string;
  legacy_org_key_present: boolean;
  docs_url: string;
  endpoints: {
    anthropic: string;
    openai: string;
  };
  connection: {
    reachable: boolean | null;
    error: string | null;
  };
  balance: DeepSeekBalanceSnapshot | null;
  keys: DeepSeekKeyItem[];
  models: string[];
  catalog: DeepSeekCatalogModel[];
  updated_at: string | null;
}

interface TestConnectionPayload {
  ok: boolean;
  latency_ms: number;
  models_count: number;
  message: string;
}

const DEEPSEEK_PAGE_CSS = CONTROL_PLANE_CSS + `
  .ds-settings { container: settings / inline-size; }
  .ds-settings .cp-sheet { box-shadow: none; }
  .ds-header, .ds-line, .ds-advanced { padding: 19px 24px; }
  .ds-header { display: flex; justify-content: space-between; align-items: center; gap: 14px; flex-wrap: wrap; }
  .ds-title { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .ds-title img { width: 28px; height: 28px; }
  .ds-title h2 { font-size: 19px; letter-spacing: -.03em; font-weight: 650; }
  .ds-line, .ds-advanced { border-top: 1px solid var(--border-subtle); }
  .ds-line, .ds-pair { display: grid; grid-template-columns: minmax(126px, 23%) 1fr; align-items: center; gap: 12px 20px; }
  .ds-label { font-size: 13.5px; font-weight: 580; }
  .ds-value, .ds-key, .ds-model { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px 16px; min-width: 0; }
  .ds-value > .cp-hint { flex: 1 1 185px; }
  .ds-settings .cp-mono { overflow-wrap: anywhere; }
  .ds-value > .cp-row, .ds-key > .cp-row { min-width: 0; overflow-wrap: anywhere; }
  .ds-money { font-variant-numeric: tabular-nums; font-weight: 580; }
  .ds-settings .cp-choice-host { flex: 1 1 190px; max-width: 325px; min-width: 0; }
  .ds-link { background: transparent; border: 0; padding: 3px 0; font-size: 12.5px; font-weight: 540; color: var(--accent-teal); cursor: pointer; text-decoration: none; }
  .ds-link:hover { text-decoration: underline; }
  .ds-link:disabled { cursor: default; opacity: .5; }
  .ds-link.danger { color: var(--danger); }
  .ds-detail { display: grid; gap: 14px; padding: 16px 24px; background: var(--paper-warm); border-top: 1px solid var(--border-subtle); }
  .ds-key + .ds-key, .ds-model + .ds-model { padding-top: 12px; border-top: 1px solid var(--border-subtle); }
  .ds-model .cp-check { overflow-wrap: anywhere; }
  .ds-models { display: grid; gap: 10px; max-height: 290px; overflow-y: auto; }
  .ds-detail form.cp-row .cp-input { flex: 1 1 180px; min-width: 0; }
  .ds-key .cp-btn, .ds-model .cp-btn { height: 28px; padding-inline: 9px; font-size: 12px; }
  .ds-settings .cp-field { flex: 1 1 190px; }
  .ds-settings .ds-key-field { flex-grow: 2; }
  .ds-connect { display: grid; gap: 14px; }
  .ds-connect .cp-row { gap: 10px; }
  .ds-connect .cp-input { height: 38px; line-height: 20px; padding-block: 8px; }
  .ds-connect .ds-key-field { min-width: 0; }
  .ds-connect .cp-check { cursor: pointer; font-size: 13px; }
  .ds-connect .ds-saved { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; font-size: 13px; }
  .ds-connect .ds-saved .ds-link { margin-left: auto; }
  .ds-footer { display: flex; gap: 10px 18px; flex-wrap: wrap; align-items: center; }
  .ds-advanced summary { cursor: pointer; font-size: 13px; color: var(--text-secondary); font-weight: 540; }
  .ds-pair { margin-top: 16px; }
  .ds-alert { padding: 10px 24px; border-top: 1px solid var(--border-subtle); font-size: 13px; overflow-wrap: anywhere; }
  .ds-alert.err { color: var(--danger); background: var(--danger-soft); }
  .ds-alert.ok { color: var(--success); background: var(--success-soft); }
  .ds-switch { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; border: 0; background: transparent; padding: 0; justify-self: start; }
  .ds-track { border-radius: 12px; width: 32px; height: 18px; padding: 3px; background: var(--border-strong); }
  .ds-track::before { display: block; content: ""; background: var(--bg-surface); width: 12px; height: 12px; border-radius: 50%; }
  .ds-switch[aria-checked="true"] .ds-track { background: var(--accent); }
  .ds-switch[aria-checked="true"] .ds-track::before { transform: translateX(14px); }
  @container settings (max-width: 570px) {
    .ds-header, .ds-line, .ds-detail, .ds-advanced, .ds-alert { padding: 14px 16px; }
    .ds-line, .ds-pair { grid-template-columns: minmax(0, 1fr); gap: 8px; }
    .ds-header .cp-btn { flex-grow: 1; }
  }
`;

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document, tag: K, className = "", text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatCheckedAt(iso?: string | null) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return "";
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export const page: DomPageDefinition = {
  contract: "dom-mount-v1",
  routePath: "/projects/:projectId/deepseek-api",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    const { mountPoint: root } = mountInShadowDom(container, DEEPSEEK_PAGE_CSS, () => {});
    let ctx = initialCtx;
    let status: DeepSeekStatusPayload | null = null;
    let choice: ReturnType<typeof mountChoiceControl> | undefined;
    let revision = 0;
    let busy = "";
    let error = "";
    let feedback = "";
    let detail: "keys" | "models" | null = null;
    let advanced = false;
    let adding = false;
    let saved: SavedAccountKey | null = null;
    let enterManually = false;
    let rememberKey = false;
    let draftKey = "";
    let draftLabel = "";
    let draftModel = "";
    let removing = "";

    function resetDraft() {
      draftKey = "";
      enterManually = rememberKey = false;
      draftLabel = "";
      adding = false;
    }

    function action(label: string, onClick: () => void, style = "ds-link") {
      const button = el(doc, "button", style, label);
      button.type = "button";
      button.disabled = Boolean(busy);
      button.onclick = onClick;
      return button;
    }

    function line(label: string, ...children: HTMLElement[]) {
      const row = el(doc, "section", "ds-line");
      const value = el(doc, "div", "ds-value");
      value.append(...children);
      row.append(el(doc, "h3", "ds-label", label), value);
      return row;
    }

    function disclosure(id: "keys" | "models", name: string) {
      const button = action(detail === id ? "Done" : name, () => {
        detail = detail === id ? null : id;
        removing = "";
        if (detail !== "keys") resetDraft();
        if (detail !== "models") draftModel = "";
        render();
        root.querySelector<HTMLButtonElement>('[data-section="' + id + '"]')?.focus({ preventScroll: true });
      });
      button.dataset.section = id;
      button.setAttribute("aria-expanded", String(detail === id));
      return button;
    }

    async function getStatus() {
      const res = await ctx.invokeCommand<DeepSeekStatusPayload>("deepseek_api.status", {});
      if (!res.result) throw new Error("DeepSeek settings are unavailable.");
      return res.result;
    }

    // Only the current organization may update this panel after an asynchronous request.
    async function run(task: string, operation: () => Promise<DeepSeekStatusPayload>, message = "") {
      if (busy) return;
      const current = ++revision;
      const copyToAccount = (task === "save" || task === "connect") && rememberKey && draftKey.trim()
        ? ctx.accountCredentials : undefined;
      busy = task;
      error = feedback = "";
      render();
      try {
        const data = await operation();
        if (current !== revision) return;
        status = data;
        feedback = message;
        if (copyToAccount) {
          try {
            const item = await copyToAccount.save(draftKey.trim());
            if (current !== revision) return;
            saved = item;
            feedback += " A private copy is in Personal Settings → Connections.";
          } catch {
            if (current !== revision) return;
            error = "The lab key was saved. Couldn’t save a private copy. Check Personal Settings → Connections.";
          }
        }
        if (task === "save" || task === "connect") resetDraft();
        if (task === "add-model") draftModel = "";
        if (task === "remove") {
          removing = "";
          if (!data.configured) detail = null;
        }
        if (task !== "load") ctx.emitChanged();
      } catch (err) {
        if (current !== revision) return;
        error = err instanceof Error ? err.message : String(err);
        if (draftKey.trim()) error = error.replaceAll(draftKey.trim(), "••••");
        if (task.startsWith("test")) {
          try {
            const data = await getStatus();
            if (current === revision) status = data;
          } catch { /* Preserve the connection error if refreshing the status also fails. */ }
        }
      } finally {
        if (current === revision) {
          busy = "";
          render();
        }
      }
    }

    function load() {
      return run("load", async () => {
        const current = revision;
        const data = await getStatus();
        if (current === revision && data.caller_is_admin && ctx.accountCredentials) {
          const item = await ctx.accountCredentials.get().catch(() => null);
          if (current === revision) saved = item;
        }
        return data;
      });
    }

    function configure(args: Record<string, unknown>, message: string, task = "configure") {
      return run(task, async () => {
        const res = await ctx.invokeCommand<DeepSeekStatusPayload>("deepseek_api.configure", {
          ...args, request_key: "ds_cfg_" + crypto.randomUUID(),
        });
        if (!res.result) throw new Error("The settings were not applied.");
        return res.result;
      }, message);
    }

    function testConnection(keyId?: string) {
      const currentOrg = ctx.orgId;
      return run(keyId ? "test-" + keyId : "test", async () => {
        const result = await ctx.invokeCommand<TestConnectionPayload>("deepseek_api.test_connection", {
          request_key: "ds_test_" + crypto.randomUUID(),
          ...(keyId ? { key_id: keyId } : {}),
        });
        if (!result.result?.ok) throw new Error(result.result?.message || "Could not verify the connection.");
        if (ctx.orgId !== currentOrg) throw new Error("Organization changed.");
        return getStatus();
      }, "Connection verified.");
    }

    function connectForm(data: DeepSeekStatusPayload) {
      const form = el(doc, "form", "ds-connect");
      form.autocomplete = "off";
      const backup = data.keys.some(key => key.enabled);
      const personal = ctx.accountCredentials;
      const useSaved = saved && personal && !enterManually ? saved : null;
      if (useSaved && personal) {
        const keyRow = el(doc, "div", "ds-saved");
        keyRow.append(
          el(doc, "strong", "", "Saved in your account"),
          el(doc, "span", "cp-mono", useSaved.masked_preview),
          action("Use a different key", () => { enterManually = true; render(); }),
        );
        const connect = (verify: boolean) => {
          const currentOrg = ctx.orgId;
          void run(verify ? "connect" : "save", async () => {
            await personal.connect(useSaved.id, { verify, makePrimary: !backup });
            if (ctx.orgId !== currentOrg) throw new Error("Lab changed.");
            return getStatus();
          }, backup ? "Backup key added to this lab." : "Saved key connected to this lab.");
        };
        const buttons = el(doc, "div", "ds-footer");
        const primary = action(busy === "connect" ? "Verifying…" : backup ? "Verify & add" : "Verify & connect",
          () => connect(true), "cp-btn primary");
        primary.dataset.testid = "deepseek-connect-saved";
        buttons.append(primary, action("Connect without testing", () => connect(false)));
        if (data.configured) buttons.append(action("Cancel", () => { resetDraft(); render(); }));
        form.append(keyRow, el(doc, "p", "cp-hint",
          "This lab will get a separate copy. Your DeepSeek account will pay for the lab’s usage."), buttons);
        form.onsubmit = event => event.preventDefault();
        return form;
      }
      const inputs = el(doc, "div", "cp-row");
      const keyField = el(doc, "label", "cp-field ds-key-field", "DeepSeek API key");
      const input = el(doc, "textarea", "cp-input");
      prepareCredentialInput(input, value => { draftKey = value; }, draftKey);
      input.placeholder = "Paste a key starting with sk-";
      input.required = true;
      input.disabled = Boolean(busy);
      input.dataset.testid = "deepseek-api-key-input";
      keyField.append(input);
      inputs.append(keyField);
      if (data.configured) {
        const label = el(doc, "label", "cp-field", "Name (optional)");
        const name = el(doc, "input", "cp-input");
        name.value = draftLabel;
        name.placeholder = backup ? "Backup key" : "Lab key";
        name.disabled = Boolean(busy);
        name.oninput = () => { draftLabel = name.value; };
        label.append(name);
        inputs.append(label);
      }
      const submit = (verify: boolean) => {
        if (!matchesServiceKey(draftKey, "sk-")) {
          input.focus();
          input.setCustomValidity("Use a DeepSeek key starting with sk-, not your login password.");
          input.reportValidity();
          input.setCustomValidity("");
          return;
        }
        void configure({
          api_key: draftKey.trim(), label: draftLabel.trim(), verify, make_primary: !backup,
        }, verify ? "Key verified and saved." : "Key saved without verification.", verify ? "connect" : "save");
      };
      const actions = el(doc, "div", "ds-footer");
      const verify = el(doc, "button", "cp-btn primary",
        busy === "connect" ? "Verifying…" : backup ? "Verify & add" : "Verify & connect");
      verify.type = "submit";
      verify.dataset.testid = "deepseek-verify-add-btn";
      verify.disabled = Boolean(busy);
      actions.append(verify, action("Save without testing", () => submit(false)));
      if (saved) actions.append(action("Use saved key", () => {
        draftKey = draftLabel = "";
        enterManually = false;
        render();
      }));
      if (data.configured) actions.append(action("Cancel", () => { resetDraft(); render(); }));
      const docs = el(doc, "a", "ds-link", "Get an API key ↗");
      docs.href = data.docs_url || "https://platform.deepseek.com";
      docs.target = "_blank";
      docs.rel = "noopener noreferrer";
      actions.append(docs);
      form.onsubmit = (event) => { event.preventDefault(); submit(true); };
      form.append(inputs);
      if (personal && !saved) {
        const option = el(doc, "label", "cp-check");
        const remember = el(doc, "input");
        remember.type = "checkbox";
        remember.checked = rememberKey;
        remember.disabled = Boolean(busy);
        remember.onchange = () => { rememberKey = remember.checked; };
        option.append(remember, "Also save a private copy in my account");
        form.append(option);
      }
      if (backup) form.append(el(doc, "p", "cp-hint", "The new key will be saved as a backup."));
      else if (data.configured) form.append(el(doc, "p", "cp-hint", "This key will become the primary key for this organization."));
      form.append(actions);
      return form;
    }

    function renderKeys(data: DeepSeekStatusPayload) {
      const panel = el(doc, "div", "ds-detail");
      function removal(id: string) {
        const actions = el(doc, "div", "cp-row");
        if (removing === id) {
          actions.append(
            action("Cancel", () => { removing = ""; render(); }),
            action("Confirm removal", () => void configure(
              id === "legacy" ? { clear_all_keys: true } : { remove_key_id: id },
              "Key removed.", "remove",
            ), "cp-btn danger"),
          );
        } else {
          actions.append(action("Remove", () => { removing = id; render(); }, "ds-link danger"));
        }
        return actions;
      }
      for (const k of data.keys) {
        const row = el(doc, "div", "ds-key");
        const info = el(doc, "div", "cp-row");
        info.append(el(doc, "strong", "", k.label), el(doc, "code", "cp-mono", k.masked_preview));
        if (!k.enabled) info.append(el(doc, "span", "cp-pill", "Disabled"));
        else if (k.is_primary) info.append(el(doc, "span", "cp-pill ok", "Primary"));
        if (k.last_error) info.append(el(doc, "span", "cp-pill err", "Test failed"));
        else if (k.last_tested_at) info.append(el(doc, "span", "cp-meta", "Tested " + formatCheckedAt(k.last_tested_at)));
        const actions = el(doc, "div", "ds-footer");
        if (!k.is_primary && k.enabled) {
          actions.append(
            action(busy === "test-" + k.key_id ? "Testing…" : "Test", () => void testConnection(k.key_id)),
            action("Make primary", () => void configure({ set_primary_key_id: k.key_id }, "Primary key updated."), "cp-btn"),
          );
        }
        actions.append(
          action(k.enabled ? "Disable" : "Enable", () => void configure(
            { toggle_key_id: k.key_id, toggle_key_enabled: !k.enabled },
            k.enabled ? "Key disabled." : "Key enabled.",
          )),
          removal(k.key_id),
        );
        row.append(info, actions);
        panel.append(row);
      }
      if (data.legacy_org_key_present && !data.keys.length) {
        const legacy = el(doc, "div", "ds-key");
        legacy.append(el(doc, "span", "cp-hint", "Organization key"), removal("legacy"));
        panel.append(legacy);
      }
      if (data.env_key_detected) {
        panel.append(el(doc, "p", "cp-hint", "The server provides DEEPSEEK_API_KEY. Organization keys take precedence."));
      }
      if (adding) panel.append(connectForm(data));
      else {
        const footer = el(doc, "div", "ds-footer");
        footer.append(action("Add key", () => {
          adding = true;
          removing = "";
          render();
          root.querySelector<HTMLTextAreaElement>(".ds-key-field textarea")?.focus();
        }, "cp-btn"));
        panel.append(footer);
      }
      return panel;
    }

    function renderModels(data: DeepSeekStatusPayload) {
      const panel = el(doc, "div", "ds-detail");
      const header = el(doc, "div", "cp-row between");
      header.append(el(doc, "p", "cp-hint", "Choose which models are available. The default model stays enabled."));
      if (data.active_key_masked) {
        header.append(action(busy === "refresh-models" ? "Refreshing…" : "Refresh models", () => {
          const currentOrg = ctx.orgId;
          void run("refresh-models", async () => {
            await ctx.invokeCommand("deepseek_api.list_models", { refresh: true });
            if (ctx.orgId !== currentOrg) throw new Error("Organization changed.");
            return getStatus();
          }, "Model list updated.");
        }));
      }
      const list = el(doc, "div", "ds-models");
      for (const model of data.catalog) {
        const row = el(doc, "div", "ds-model");
        const label = el(doc, "label", "cp-check");
        const check = el(doc, "input");
        check.type = "checkbox";
        check.checked = model.enabled;
        check.disabled = Boolean(busy) || model.is_default;
        check.dataset.modelId = model.id;
        check.onchange = () => {
          const enabled = new Set(data.models);
          if (check.checked) enabled.add(model.id);
          else enabled.delete(model.id);
          void configure({ enabled_models: [...enabled] }, "Available models updated.");
        };
        label.append(check, model.label);
        label.title = model.id;
        if (model.badge) label.append(el(doc, "span", "cp-meta", model.badge));
        row.append(label);
        if (model.is_default) row.append(el(doc, "span", "cp-meta", "Default"));
        else if (model.source === "custom") {
          row.append(action("Remove", () => void configure({ remove_custom_model: model.id }, "Model removed."), "ds-link danger"));
        }
        list.append(row);
      }
      const form = el(doc, "form", "cp-row");
      const input = el(doc, "input", "cp-input");
      input.placeholder = "Custom model ID";
      input.setAttribute("aria-label", "Custom model ID");
      input.required = true;
      input.disabled = Boolean(busy);
      input.value = draftModel;
      input.oninput = () => { draftModel = input.value; };
      const add = el(doc, "button", "cp-btn", "Add model");
      add.type = "submit";
      add.disabled = Boolean(busy);
      form.onsubmit = (event) => {
        event.preventDefault();
        if (draftModel.trim()) void configure({ add_custom_model: draftModel.trim() }, "Model added.", "add-model");
      };
      form.append(input, add);
      panel.append(header, list, form);
      return panel;
    }

    function renderAdvanced(data: DeepSeekStatusPayload) {
      const details = el(doc, "details", "ds-advanced");
      details.open = advanced;
      details.ontoggle = () => { if (root.contains(details)) advanced = details.open; };
      details.append(el(doc, "summary", "", "Advanced settings"));
      function pair(label: string, value: HTMLElement) {
        const row = el(doc, "div", "ds-pair");
        row.append(el(doc, "span", "cp-hint", label), value);
        details.append(row);
      }
      if (data.caller_is_admin) {
        const toggle = action("", () => void configure(
          { enabled: !data.enabled }, data.enabled ? "DeepSeek paused." : "DeepSeek enabled.",
        ), "ds-switch");
        toggle.setAttribute("role", "switch");
        toggle.setAttribute("aria-label", "Enable DeepSeek");
        toggle.setAttribute("aria-checked", String(data.enabled));
        toggle.dataset.testid = "deepseek-enable-switch";
        toggle.append(el(doc, "span", "ds-track"), data.enabled ? "Enabled" : "Paused");
        pair("Provider", toggle);
      }
      pair("OpenAI endpoint", el(doc, "code", "cp-mono", data.endpoints.openai));
      pair("Anthropic endpoint", el(doc, "code", "cp-mono", data.endpoints.anthropic));
      const footer = el(doc, "div", "ds-footer");
      footer.append(action(busy === "load" ? "Refreshing…" : "Refresh status", () => void load()));
      details.append(footer);
      return details;
    }

    function render() {
      choice?.unmount();
      choice = undefined;
      const shell = el(doc, "div", "ds-settings");
      const sheet = el(doc, "div", "cp-sheet");
      sheet.setAttribute("aria-busy", String(Boolean(busy)));
      shell.append(sheet);
      root.replaceChildren(shell);
      const header = el(doc, "header", "ds-header");
      const title = el(doc, "div", "ds-title");
      const logo = el(doc, "img");
      logo.alt = "";
      logo.src = DEEPSEEK_API_ICON;
      title.append(logo, el(doc, "h2", "", "DeepSeek"));
      header.append(title);
      sheet.append(header);
      if (error || feedback) {
        const notice = el(doc, "div", error ? "ds-alert err" : "ds-alert ok", error || feedback);
        notice.setAttribute("role", error ? "alert" : "status");
        sheet.append(notice);
      }
      const data = status;
      if (!data) {
        header.append(error ? action("Try again", () => void load(), "cp-btn") : el(doc, "span", "cp-meta", "Loading…"));
        return;
      }
      const { caller_is_admin: admin, connection } = data;
      const [state, tone] = !data.enabled ? ["Paused", ""] : !data.ready ? ["Not connected", " warn"]
        : connection.reachable === false ? ["Test failed", " err"]
        : connection.reachable ? ["Connected", " ok"] : ["Configured", ""];
      const badge = el(doc, "span", "cp-pill" + tone);
      badge.append(el(doc, "span", "cp-dot"), state);
      title.append(badge);
      if (admin && data.active_key_masked) {
        header.append(action(busy === "test" ? "Testing…" : "Test connection", () => void testConnection(), "cp-btn"));
      }
      if (!admin) {
        sheet.append(el(doc, "p", "ds-alert cp-hint", "An organization admin can update these settings."));
      } else if (!data.configured) {
        const setup = el(doc, "div", "ds-detail");
        setup.append(connectForm(data));
        sheet.append(setup);
      } else {
        const active = data.keys.find((k) => k.is_primary && k.enabled) ?? data.keys.find((k) => k.enabled);
        const key = el(doc, "div", "cp-row");
        const keyLabel = data.source === "environment" ? "Server environment"
          : data.legacy_org_key_present ? "Organization key" : active?.label || "No active key";
        key.append(el(doc, "span", "", keyLabel));
        if (data.active_key_masked) key.append(el(doc, "code", "cp-mono", data.active_key_masked));
        sheet.append(line("API key", key, disclosure("keys", "Manage keys")));
        if (detail === "keys") sheet.append(renderKeys(data));
      }

      const host = el(doc, "div", "cp-choice-host");
      const modelRow = admin ? line("Default model", host, disclosure("models", "Manage models")) : line("Default model", host);
      sheet.append(modelRow);
      const options = data.catalog.filter((model) => model.enabled)
        .map((model) => ({ value: model.id, label: model.label, meta: model.badge }));
      if (!options.some((model) => model.value === data.default_model)) {
        options.unshift({ value: data.default_model, label: data.default_model, meta: "" });
      }
      choice = mountChoiceControl(host, {
        label: "Default DeepSeek model", value: data.default_model, mode: "editor",
        readonly: !admin, disabled: Boolean(busy), clearable: false, options,
        presentation: choiceMenuPresentation(options.length),
        onChange(next) {
          if (admin && next && next !== data.default_model) {
            void configure({ default_model: next }, "Default model updated.");
          }
        },
      });
      if (admin && detail === "models") sheet.append(renderModels(data));
      if (admin && data.active_key_masked) {
        const amount = el(doc, "span", "ds-money", data.balance?.summary || "Not checked");
        const when = formatCheckedAt(data.balance?.checked_at);
        const hint = when ? "Checked " + when : "Test the connection to check your balance.";
        sheet.append(line("Balance", amount, el(doc, "span", "cp-meta", hint)));
      }
      if (admin && data.configured && data.source !== "environment") {
        const enabled = data.research_enabled !== false;
        const tools = action("", () => void configure(
          { research_enabled: !enabled }, enabled ? "Co-Pilot skills and voice paused." : "Co-Pilot skills and voice enabled.",
        ), "ds-switch");
        tools.setAttribute("role", "switch");
        tools.setAttribute("aria-label", "Allow Co-Pilot skills and voice");
        tools.setAttribute("aria-checked", String(enabled));
        tools.dataset.testid = "deepseek-research-switch";
        tools.append(el(doc, "span", "ds-track"), enabled ? "On" : "Off");
        const help = el(doc, "span", "cp-hint", "Co-Pilot can search the web, read attachments, take dictation and read replies aloud. Usage is billed to this lab.");
        sheet.append(line("Co-Pilot skills and voice", help, tools));
      }
      sheet.append(renderAdvanced(data));
    }

    void load();
    return {
      update(next) {
        const changed = next.orgId !== ctx.orgId || next.capabilities?.role !== ctx.capabilities?.role;
        ctx = next;
        if (changed) {
          ++revision;
          busy = error = feedback = draftModel = removing = "";
          saved = null;
          status = detail = null;
          advanced = false;
          resetDraft();
          void load();
        }
      },
      unmount() {
        ++revision;
        choice?.unmount();
        resetDraft();
        root.replaceChildren();
      },
    };
  },
};

export default page;
