import { resourcePage, type ProjectResource as Node } from "@airalogy/plugin-sdk-web";
import { mapStyles } from "./style.js";
import { drawMap } from "./map.js";

type Destination = { applies: string; menu_id: string; label: string; label_zh?: string };
export const page = resourcePage(
  "atlas",
  async () => null,
  ({ heading, ctx, root, t, el, button, graph, focus }) => {
    const sites = graph.items.filter((n) => n.point);
    const routes = graph.items.flatMap((node) => {
      const [a, b] = graph.route(node);
      return a && b ? [{ a, b, node }] : [];
    });
    const label = (n: Node) => n.point?.label || n.title;
    const tools = heading(
      t("Lab Map", "实验室地图"),
      [sites.length + t(" mapped locations", " 个地点"), routes.length + t(" routes", " 条路线")].join(" · "),
      graph.items.some((n) => n.simulation && (graph.location(n) || graph.route(n).some(Boolean))),
    );
    for (const { data: v } of ctx.getExtensions?.<Destination>("airalogy.core/resource-views") ?? []) {
      if (v.applies === "provide_points" && ctx.projectMenus?.includes(v.menu_id))
        tools.append(button(t(v.label, v.label_zh), () => ctx.navigateTo?.({ view: v.menu_id }), "primary"));
    }
    if (!sites.length) {
      root.append(
        el(
          "p",
          t(
            "No coordinates yet. Add a location or enable a plugin that supplies geographic coordinates.",
            "项目暂无坐标。添加地点，或启用能提供地理坐标的插件。",
          ),
          "f-note",
        ),
      );
      return;
    }
    const selected = graph.items.find((n) => n.key === focus);
    let current = graph.location(selected) ?? (selected ? graph.route(selected)[0] : undefined) ?? sites[0]!;
    let wide = false;
    const panel = el("section", "", "f-atlas"),
      main = el("div", "", "f-main"),
      side = el("div", "", "f-side");
    panel.append(main, side);
    root.append(panel);
    function pick(key: string) {
      const n = sites.find((s) => s.key === key);
      if (n) {
        current = n;
        render();
      }
    }
    function open(node: Node, title: string) {
      return node.menu_id && ctx.projectMenus?.includes(node.menu_id)
        ? button(
            title + " ↗",
            () => ctx.navigateTo?.({ view: node.menu_id!, resourceId: node.id }),
            "f-link f-line",
          )
        : el("strong", title);
    }
    function localTime(zone?: string) {
      if (!zone) return "";
      try {
        return (
          zone +
          " · " +
          new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zone }).format(
            ctx.asOf ? new Date(ctx.asOf.until) : new Date(),
          )
        );
      } catch {
        return zone;
      }
    }
    function render() {
      main.replaceChildren();
      side.replaceChildren();
      const map = el("div", "", "f-map");
      drawMap(
        map,
        sites.map((n) => ({ ...n.point!, entity_id: n.key, city: label(n) })),
        routes.map(({ a, b, node }) => [a.key, b.key, node.title, !!node.attention]),
        current.key,
        wide,
        pick,
      );
      const foot = el("div", "", "f-row f-mapfoot");
      foot.append(
        el("small", t("Schematic routes · Natural Earth", "路线示意 · Natural Earth")),
        button(
          wide ? t("Fit locations", "聚焦地点") : t("World", "世界地图"),
          () => {
            wide = !wide;
            render();
          },
          "f-link",
        ),
      );
      main.append(map, foot);
      for (const site of sites) {
        const b = button("", () => pick(site.key), "f-item"),
          row = el("div", "", "f-row");
        row.append(
          el("strong", [...new Set([label(site), site.title])].join(" · ")),
          el("small", localTime(site.point?.timezone)),
        );
        b.append(row);
        b.setAttribute("aria-current", String(site === current));
        main.append(b);
      }
      const p = current.point!;
      side.append(
        el("div", label(current), "f-label"),
        el("h2", current.title),
        el(
          "small",
          [p.latitude.toFixed(2) + "°", p.longitude.toFixed(2) + "°", p.timezone].filter(Boolean).join(" · "),
        ),
        open(current, t("View details", "查看详情")),
      );
      const children = new Map<string, Node[]>();
      for (const n of graph.items) {
        const parent = graph.target(n, "parent");
        if (!parent || n.point) continue;
        const items = children.get(parent.key) ?? [];
        items.push(n);
        children.set(parent.key, items);
      }
      const display = (n: Node) =>
        [t(n.category, n.label_zh), n.title, t(n.state ?? "", n.state_zh)].filter(Boolean).join(" · ");
      function descendants(n: Node, block: HTMLElement) {
        for (const child of children.get(n.key) ?? []) {
          const subtree = el("div", "", n === current ? "f-entry" : "");
          subtree.append(open(child, display(child)));
          if (child.detail) subtree.append(el("small", child.detail));
          if (child === selected) subtree.setAttribute("data-selected", "true");
          block.append(subtree);
          descendants(child, subtree);
        }
      }
      descendants(current, side);
      const connected = routes.filter(({ a, b }) => a === current || b === current);
      if (connected.length) side.append(el("h3", t("Routes", "往来路线") + " · " + connected.length));
      for (const { a, b, node } of connected) {
        const block = el("div", "", "f-entry");
        block.append(
          open(node, display(node)),
          el("small", label(a) + " → " + label(b), node.attention ? "f-warn" : ""),
        );
        if (node === selected) block.setAttribute("data-selected", "true");
        side.append(block);
      }
      const target = side.querySelector<HTMLElement>("[data-selected]");
      side.scrollTop = target
        ? target.getBoundingClientRect().top - side.getBoundingClientRect().top + side.scrollTop - 90
        : 0;
    }
    render();
  },
  mapStyles,
);
export default page;
