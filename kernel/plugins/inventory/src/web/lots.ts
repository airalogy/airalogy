import { resourcePage, resourceEditor } from "@airalogy/plugin-sdk-web";
type Pin = { record_id: string; revision: number; title: string; digest: string };
export type Lot = {
  item_id: string;
  name: string;
  unit: string;
  location: string;
  lot: string;
  supplier: string;
  expires_on?: string;
  minimum: string;
  available: string;
  on_hand: string;
  status_tag: string;
  metadata: Record<string, unknown>;
};
export type Movement = Partial<Pin> & {
  item_id: string;
  at: string;
  action: string;
  after: string;
  unit: string;
  quantity: string;
  note: string;
};
export type Lots = { items: Lot[]; events: Movement[] };

interface View {
  slug: string;
  category: string;
  label: string;
  label_zh?: string;
  location_anchor?: string;
}
type Task = "create" | "receive" | "consume" | "quarantine" | "release";
const labels: Record<string, [string, string]> = {
  active: ["Active", "在库"],
  create: ["Stocked", "入库"],
  receive: ["Restocked", "补货"],
  consume: ["Issued", "领用"],
  update_lot: ["Lot updated", "更新批次"],
  quarantined: ["Quarantined", "已隔离"],
  expired: ["Expired", "已过期"],
  low: ["Low stock", "余量偏低"],
};

export const lotPage = resourcePage(
  "lots",
  async ({ read }, ctx) => {
    const view = ctx
      .getExtensions?.<View>("airalogy.inventory/lot-views")
      .find((e) => "project_" + e.data.slug === ctx.menuId)?.data;
    if (!view) throw Error("Inactive lot view");
    const stock = await read<Lots>("inventory.lots", { category: view.category });
    return { view, stock };
  },
  (ui, { stock, view }) => {
    const { ctx, root, graph, t, el, button, info, paper, proof, replay, related } = ui;
    const label = (s: string) => (labels[s] ? t(...labels[s]) : s);
    const grant = ctx.capabilities?.domain_grants["plugin:airalogy.inventory"];
    const writable = ctx.capabilities?.role !== "viewer" && grant !== "none" && grant !== "read";
    function edit(task: Task, title: string, lot?: Lot) {
      const hold = task === "quarantine" || task === "release";
      const locations = graph.items.flatMap((n) =>
        view.location_anchor
          ? (n.anchors ?? [])
              .filter((k) => k.startsWith(view.location_anchor + ":"))
              .map((key) => ({
                value: key,
                label: n.title,
                meta: n.detail,
              }))
          : [],
      );
      ui.editor((finish) =>
        resourceEditor(root, ctx, finish, {
          title,
          operation: "inventory." + (hold ? "update_lot" : task),
          linkRecord: task === "consume",
          noteOptional: !lot,
          id: (result) => (result.item as Lot | undefined)?.item_id ?? lot?.item_id,
          description: lot ? [lot.name, lot.lot].join(" · ") : undefined,
          build({ input, select, values }) {
            if (task === "create") {
              values.category = view.category;
              input("name", t("Name", "名称"));
              input("lot", t("Lot code", "批号"));
              input("supplier", t("Supplier", "供应商"), "text", false);
              if (locations.length)
                select("location_key", t("Storage area", "存放位置"), [
                  { value: "-", label: t("Other location", "其他位置") },
                  ...locations,
                ]);
              input("location", t("Shelf or custom location", "架位或其他存放位置"), "text", !locations.length);
              input("unit", t("Unit", "单位"));
              input("minimum", t("Minimum stock", "补货下限"), "number", true, "0").min = "0";
              input("expires_on", t("Expiry (optional)", "有效期至（选填）"), "date", false);
            }
            if (lot) values.item_id = lot.item_id;
            if (hold) values.status_tag = task === "quarantine" ? "quarantined" : "active";
            else {
              const qty = input("quantity", t("Quantity", "数量") + (lot ? " · " + lot.unit : ""), "number");
              qty.min = task === "create" ? "0" : "0.000001";
              if (task === "consume" && lot) qty.max = lot.available;
            }
          },
          prepare(payload) {
            if (task !== "create") return;
            const location = locations.find((l) => l.value === payload.location_key);
            payload.location = [location?.label, payload.location].filter(Boolean).join(" · ");
            if (!payload.location) throw Error(t("Enter a location.", "请填写存放位置。"));
            if (location) payload.metadata = { location_key: location.value };
            delete payload.location_key;
          },
        }),
      );
    }
    const lotState = (l: Lot) =>
      l.status_tag !== "active"
        ? l.status_tag
        : l.expires_on && l.expires_on < (ctx.asOf?.until ?? new Date().toISOString()).slice(0, 10)
          ? "expired"
          : Number(l.available) <= Number(l.minimum)
            ? "low"
            : "active";
    function lotInfo(side: HTMLElement, l: Lot) {
      const status = lotState(l);
      side.append(
        el("div", l.lot + " · " + label(status), status === "active" ? "f-label" : "f-warn"),
        el("h2", l.name),
      );
      info(side, [
        [t("Supplier", "供应商"), l.supplier || t("Unspecified", "未登记")],
        [t("Purpose", "用途"), String(l.metadata.purpose ?? "")],
        [t("Location", "存放位置"), l.location],
        [t("Available / total", "可用 / 在库"), l.available + " / " + l.on_hand + " " + l.unit],
        [t("Minimum", "补货下限"), l.minimum + " " + l.unit],
        [t("Expiry", "有效期至"), l.expires_on || t("Unknown", "未登记")],
      ]);
      paper(side, l.metadata);
      const actions = el("div", "", "f-tools");
      if (writable) {
        const add = (task: Task, name: string) =>
          actions.append(button(name, () => edit(task, name, l), "pp-btn-sm"));
        if (["active", "low"].includes(status) && Number(l.available) > 0) add("consume", t("Issue", "领用"));
        add("receive", t("Restock", "补货"));
        if (l.status_tag === "quarantined") add("release", t("Release hold", "解除隔离"));
        else if (l.status_tag === "active") add("quarantine", t("Quarantine", "隔离"));
      }
      side.append(actions, el("h3", t("Lot movements", "批次流水")));
      for (const e of stock.events.filter((x) => x.item_id === l.item_id).reverse()) {
        const line = el("div", "", "f-entry");
        line.append(
          el("strong", label(e.action) + " · " + e.quantity + " " + e.unit),
          el("small", "  ·  " + e.at.slice(0, 10) + " · " + t("Balance", "结余") + " " + e.after),
          el("p", e.note),
        );
        proof(line, e);
        replay(line, e.at);
        side.append(line);
      }

      related(
        side,
        graph.items.find((n) => n.menu_id === ctx.menuId && n.id === l.item_id),
      );
    }
    const tools = ui.heading(
      t(view.label, view.label_zh),
      [stock.items.length + t(" lots", " 个批次"), stock.events.length + t(" movements", " 条流水")].join(" · "),
      stock.items.some((i) => !!i.metadata.simulation),
    );
    if (writable)
      tools.append(button(t("New lot", "登记批次"), () => edit("create", t("New lot", "登记批次")), "primary"));
    ui.list(stock.items, {
      id: (l) => l.item_id,
      title: (l) => l.name,
      group: (l) => label(lotState(l)),
      subtitle: (l) =>
        [l.lot, l.supplier, l.location, l.available + " " + l.unit, label(lotState(l))]
          .filter(Boolean)
          .join(" · "),
      describe: lotInfo,
    });
  },
);
