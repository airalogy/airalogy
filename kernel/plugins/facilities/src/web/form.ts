import { resourceEditor, type ResourcePage } from "@airalogy/plugin-sdk-web";
import type { EventRow, Register, Template, State, Label } from "../model.js";

export function edit(
  ui: ResourcePage,
  type: Register,
  types: Map<string, Register>,
  items: EventRow[],
  options: { template?: Template; row?: EventRow; next?: State } = {},
) {
  const { row, template, next } = options,
    { t, ctx, root } = ui;
  const label = (l: Label) => t(l.label, l.zh);
  const title = next ? t(next.action ?? next.label, next.action_zh ?? next.zh) : t("Add ", "添加") + label(type);
  const missing = type.fields.find(
    (f) =>
      f.type === "ref" &&
      !f.fallback &&
      !f.optional &&
      !items.some((i) => types.get(i.kind)?.provides === f.accept),
  );
  if (!row && missing) {
    ctx.notify("info", t("Add this first · ", "请先添加 · ") + label(missing));
    return;
  }
  ui.editor((finish) =>
    resourceEditor(root, ctx, finish, {
      title,
      operation: "facilities.append",
      linkRecord: true,
      id: (r) => String(r.entity_id),
      description:
        row?.name ?? (template ? [template.name, ...Object.values(template.fields)].join(" · ") : undefined),
      build({ input, select, values }) {
        if (row) {
          values.previous_id = row.entry_id;
          values.state = next?.id;
          return;
        }
        if (template) values.template_id = template.template_id;
        else {
          values.kind = type.kind;
          input("name", t("Name", "名称"));
        }
        for (const f of type.fields) {
          if (template && Object.hasOwn(template.fields, f.key)) continue;
          const name = label(f),
            optional = f.optional ? [{ value: "", label: t("Unspecified", "未指定") }] : [];
          if (f.type === "choice") {
            select(f.key, name, [...optional, ...f.options!.map((o) => ({ value: o.id, label: label(o) }))]);
          } else if (f.type === "ref") {
            const choices = items
              .filter((i) => types.get(i.kind)?.provides === f.accept)
              .map((i) => ({
                value: i.entity_id,
                label: i.name,
                meta: ui.graph.items.find((n) => n.id === i.entity_id)?.detail,
              }));
            const fallback = f.fallback;
            if (!choices.length) {
              if (fallback) input(fallback, name, "text", !f.optional);
              continue;
            }
            const options = [
              ...optional,
              ...choices,
              ...(fallback ? [{ value: "-", label: t("Enter a label", "手动填写") }] : []),
            ];
            const value =
              options.find(
                (o) => !type.distinct?.includes(f.key) || !type.distinct.some((k) => values[k] === o.value),
              )?.value ?? options[0]!.value;
            let custom: HTMLInputElement | undefined;
            const toggle = (v: string) => {
              if (custom) {
                custom.disabled = v !== "-";
                custom.parentElement!.hidden = custom.disabled;
              }
            };
            select(f.key, name, options, value, toggle);
            if (fallback) {
              custom = input(fallback, name + " · " + t("Label", "文字说明"));
              toggle(value);
            }
          } else {
            const node = input(
              f.key,
              name,
              f.type === "number" ? "number" : "text",
              !f.optional,
              f.type === "timezone" ? Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" : "",
            );
            if (f.min !== undefined) node.min = String(f.min);
            if (f.max !== undefined) node.max = String(f.max);
          }
        }
      },
      prepare(payload) {
        for (const f of type.fields)
          if ((f.fallback && payload[f.key] === "-") || (f.optional && payload[f.key] === ""))
            delete payload[f.key];
      },
    }),
  );
}
