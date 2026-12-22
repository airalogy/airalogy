import { resourcePage, resourceEditor } from "@airalogy/plugin-sdk-web";
import { point, type Sheet, type Label, type EventRow, type RegisterData, type Field } from "../model.js";
import { edit } from "./form.js";

export const page = resourcePage(
  "registers",
  ({ read }) => read<RegisterData>("facilities.list"),
  (ui, data) => {
    const { ctx, t, graph, heading, root, button, el, info, proof, paper, replay, related } = ui;
    const sheets = ctx.getExtensions?.<Sheet>(point).map((e) => e.data) ?? [];
    const sheet = sheets.find((s) => "project_" + s.slug === ctx.menuId);
    if (!sheet) throw Error(t("This register is disabled.", "该台账未启用。"));
    const types = new Map(sheets.flatMap((s) => s.types.map((k) => [k.kind, k] as const)));
    const rows = data.items.filter((row) => sheet.types.some((r) => r.kind === row.kind));
    const label = (l: Label) => t(l.label, l.zh);
    const grant = ctx.capabilities?.domain_grants["plugin:airalogy.facilities"];
    const editable = ctx.capabilities?.role !== "viewer" && grant !== "read" && grant !== "none";
    const describe = (r: EventRow, f: Field) => {
      const v = r[f.key];
      if (f.type === "ref") {
        if (!v) return f.fallback ? String(r[f.fallback] ?? "") : "";
        const target = data.items.find((i) => i.entity_id === v);
        if (!target) return t("Reference unavailable", "关联条目不可用");
        const parent = graph.location(graph.items.find((n) => n.id === target.entity_id));
        return [parent?.id === target.entity_id ? "" : parent?.point?.label, target.name]
          .filter(Boolean)
          .join(" · ");
      }
      const option = f.options?.find((o) => v === o.id);
      return option ? label(option) : String(v ?? "");
    };
    const state = (r: EventRow) => types.get(r.kind)?.states.find((s) => s.id === r.state);
    const status = (r: EventRow) => {
      const current = state(r);
      return current ? label(current) : r.state;
    };
    const tools = heading(
      t(sheet.label, sheet.label_zh),
      sheet.types.map((k) => label(k) + " · " + rows.filter((r) => r.kind === k.kind).length).join("　"),
      rows.some((r) => r.simulation),
    );
    if (editable) {
      for (const type of sheet.types)
        tools.append(
          button(
            t("Add ", "添加") + label(type),
            () => edit(ui, type, types, data.items),
            type === sheet.types[0] ? "primary" : "",
          ),
        );
      const templates = data.catalog.filter(
        (i) => sheet.types.some((k) => k.kind === i.kind) && !rows.some((r) => r.template_id === i.template_id),
      );
      if (templates.length) {
        const catalog = el("details", "", "f-note");
        catalog.append(el("summary", t("From lab directory", "从实验室目录添加") + " · " + templates.length));
        for (const template of templates)
          catalog.append(
            button(
              [template.name, ...Object.values(template.fields)].join(" · ") + " ＋",
              () => edit(ui, types.get(template.kind)!, types, data.items, { template }),
              "f-link f-line",
            ),
          );
        root.append(catalog);
      }
    }
    ui.list(rows, {
      id: (r) => r.entity_id,
      title: (r) => r.name,
      group: (r) => (sheet.types.length > 1 ? label(types.get(r.kind)!) : status(r)),
      subtitle: (r) => {
        const type = types.get(r.kind)!;
        return [sheet.types.length > 1 ? label(type) : status(r), ...type.fields.map((f) => describe(r, f))]
          .filter(Boolean)
          .join(" · ");
      },
      describe(side, r) {
        const type = types.get(r.kind)!,
          current = state(r);
        side.append(
          el(
            "div",
            [label(type), status(r), r.simulation ? t("Simulation", "模拟") : ""].filter(Boolean).join(" · "),
            current?.attention ? "f-warn" : "f-label",
          ),
          el("h2", r.name),
        );
        info(
          side,
          type.fields.map((f) => [label(f), describe(r, f)]),
        );
        paper(side, r);
        const actions = el("div", "", "f-tools");
        if (editable) {
          for (const id of current?.next ?? []) {
            const next = type.states.find((s) => s.id === id)!;
            actions.append(
              button(
                t(next.action ?? next.label, next.action_zh ?? next.zh),
                () => edit(ui, type, types, data.items, { row: r, next }),
                "pp-btn-sm",
              ),
            );
          }
          if (type.share && data.can_publish && !r.template_id && !data.published.includes(r.entity_id)) {
            const fields = type.share
              .map((k) => type.fields.find((f) => f.key === k)!)
              .filter((f) => r[f.key] !== undefined);
            actions.append(
              button(
                t("Share template", "共享模板"),
                () =>
                  ui.editor((finish) =>
                    resourceEditor(root, ctx, finish, {
                      title: t("Publish to lab directory", "发布至实验室目录"),
                      operation: "facilities.publish",
                      withoutEvent: true,
                      description:
                        t(
                          "All projects in this lab will see these fields only. ",
                          "本实验室所有项目都能看到以下内容。 ",
                        ) + [r.name, ...fields.map((f) => label(f) + " · " + describe(r, f))].join(" / "),
                      prepare(payload) {
                        payload.entry_id = r.entry_id;
                      },
                      id: () => r.entity_id,
                    }),
                  ),
                "pp-btn-sm",
              ),
            );
          }
        }
        side.append(actions);
        related(
          side,
          graph.items.find((n) => n.id === r.entity_id && n.menu_id === ctx.menuId),
        );
        side.append(el("h3", t("History", "变更记录")));
        for (const e of data.events.filter((e) => e.entity_id === r.entity_id).reverse()) {
          const line = el("div", "", "f-entry");
          line.append(
            el("strong", status(e)),
            el("small", " · " + e.occurred_at.slice(0, 16).replace("T", " ") + " UTC"),
            el("p", e.note),
          );
          if (e.ref) proof(line, e.ref);
          replay(line, e.occurred_at);
          side.append(line);
        }
      },
    });
  },
);
export default page;
