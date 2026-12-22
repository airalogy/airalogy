import { domEl, type PluginPageContext } from "./registry.js";
import { humanizePluginError } from "./projectPage.js";
import { mountChoiceControl } from "./controls.js";
type Option = { value: string; label: string; meta?: string };
type Values = Record<string, unknown>;
interface EditorOptions {
  title: string;
  description?: string;
  operation: string;
  linkRecord?: boolean;
  withoutEvent?: boolean;
  noteOptional?: boolean;
  build?(form: {
    input: (key: string, label: string, type?: string, required?: boolean, value?: string) => HTMLInputElement;
    select: (
      key: string,
      label: string,
      options: Option[],
      value?: string,
      onChange?: (v: string) => void,
    ) => void;
    values: Values;
  }): void;
  prepare?(payload: Values): void;
  id: (result: Values) => string | undefined;
}
export function resourceEditor(
  root: HTMLElement,
  ctx: PluginPageContext,
  finish: (id?: string) => void,
  options: EditorOptions,
) {
  const doc = root.ownerDocument;
  const t = (en: string, zh: string) => (ctx.language?.preferences.ui === "zh-CN" ? zh : en);
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") =>
    domEl(doc, tag, { text, className });
  const controls: ReturnType<typeof mountChoiceControl>[] = [];
  let stopped = false;
  const form = el("form", "", "pp-form f-form"),
    fields = el("div", "", "pp-form-fields"),
    box = el("section"),
    alert = el("p", "", "f-error");
  const values: Record<string, unknown> = {};
  function input(key: string, label: string, type = "text", required = true, value = "") {
    const field = el("label", label, "pp-field"),
      node = el("input");
    node.type = type;
    node.required = required;
    node.name = key;
    node.value = value;
    node.maxLength = key === "note" ? 500 : 160;
    if (type === "number") node.step = "any";
    field.append(node);
    fields.append(field);
    return node;
  }
  function choice(
    container: HTMLElement,
    label: string,
    options: Option[],
    value: string,
    onChange: (v: string) => void,
  ) {
    const wrapper = el("div", "", "pp-field");
    wrapper.append(el("small", label));
    const mount = el("div");
    wrapper.append(mount);
    container.append(wrapper);
    const control = mountChoiceControl(mount, {
      label,
      mode: "editor",
      options,
      value,
      clearable: false,
      disabled: !options.length,
      readonly: false,
      presentation: options.length > 6 ? "combobox" : "select",
      placeholder: label,
      onChange: (v) => onChange(v ?? ""),
    });
    controls.push(control);
    return control;
  }

  function select(
    field: string,
    label: string,
    options: Option[],
    value = options[0]?.value ?? "",
    onChange?: (v: string) => void,
  ) {
    values[field] = value;
    choice(fields, label, options, value, (v) => {
      values[field] = v;
      onChange?.(v);
    });
  }
  options.build?.({ input, select, values });
  if (!options.withoutEvent) {
    input("note", t("Note or handoff details", "备注或交接情况"), "text", !options.noteOptional);
    input("occurred_at", t("Occurred at · UTC", "发生时间 · UTC"), "datetime-local", false).step = "1";
  }
  if (options.linkRecord) {
    const picker = el("div", "", "f-tools"),
      records = el("div");
    fields.append(picker);
    let revisionChoice: ReturnType<typeof mountChoiceControl> | undefined,
      seq = 0;
    const label = t("Link a record (optional)", "关联实验记录（选填）");
    choice(
      picker,
      label,
      [
        { label: t("No record", "不关联"), value: "-" },
        ...ctx.protocols.map((p) => ({ value: p.protocol_id, label: p.title })),
      ],
      "-",
      async (p) => {
        const n = ++seq;
        delete values.record_id;
        delete values.revision;
        revisionChoice?.unmount();
        records.replaceChildren();
        alert.textContent = "";
        if (!p || p === "-") return;
        records.textContent = t("Reading records…", "读取记录中…");
        try {
          const { result } = await ctx.invokeCommand<{
            items: { record_id: string; revision: number; data: Record<string, unknown> }[];
          }>("records.list", { project_id: ctx.projectId, protocol_id: p, lifecycle_state: "committed" });
          if (stopped || seq !== n) return;
          records.replaceChildren();
          const rows = result?.items ?? [];
          if (!rows.length) {
            records.textContent = t("No committed records.", "没有已提交记录。");
            return;
          }
          revisionChoice = choice(
            records,
            t("Record", "实验记录"),
            rows.map((r) => ({
              value: r.record_id,
              label: String(
                r.data.title || Object.values(r.data).find((v) => typeof v === "string") || r.record_id,
              ),
              meta: "v" + r.revision + " · " + r.record_id.slice(-7),
            })),
            "",
            (v) => {
              const r = rows.find((r) => r.record_id === v);
              if (r) {
                values.record_id = v;
                values.revision = r.revision;
              }
            },
          );
        } catch (e) {
          if (seq === n) {
            records.replaceChildren();
            alert.textContent = humanizePluginError(e);
          }
        }
      },
    );
    picker.append(records);
  }
  const submit = el("button", t("Save", "保存"), "primary"),
    cancel = el("button", t("Cancel", "取消"));
  submit.type = "submit";
  cancel.type = "button";
  cancel.onclick = () => finish();
  const buttons = el("div", "", "pp-form-actions");
  buttons.append(cancel, submit);
  alert.setAttribute("role", "alert");
  form.append(
    el("h3", options.title),
    el("p", options.description ?? t("Leave the time blank to use the current time.", "时间留空表示现在。")),
    fields,
    alert,
    buttons,
  );
  box.append(form);
  root.replaceChildren(box);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    const payload: Record<string, unknown> = {
      ...values,
      project_id: ctx.projectId,
      request_key: "res_" + crypto.randomUUID(),
    };
    for (const field of form.querySelectorAll<HTMLInputElement>("input[name]")) {
      if (field.disabled || !field.value.trim()) continue;
      payload[field.name] =
        field.name === "occurred_at"
          ? new Date(field.value + "Z").toISOString()
          : field.type === "number"
            ? field.valueAsNumber
            : field.value.trim();
    }

    submit.disabled = cancel.disabled = true;
    try {
      options.prepare?.(payload);
      const res = await ctx.invokeCommand(options.operation, payload);
      if (stopped) return;
      if (res.status === "executed" && res.result) {
        ctx.notify("success", t("Saved.", "已保存。"));

        finish(options.id(res.result));
        ctx.emitChanged();
      } else if (res.status === "pending_approval") {
        ctx.notify("info", t("Waiting for approval.", "等待审批。"));
        finish();
      } else alert.textContent = t("Could not save the entry.", "未能保存，请检查权限。");
    } catch (err) {
      alert.textContent = humanizePluginError(err);
    } finally {
      submit.disabled = cancel.disabled = false;
    }
  };
  return () => {
    stopped = true;
    controls.forEach((c) => c.unmount());
  };
}
