type MapPoint = { entity_id: string; latitude: number; longitude: number; city: string };
import { land } from "./land.js";

// A local, unlabelled base map keeps project locations and routes off third-party tile services.
export function drawMap(
  box: HTMLElement,
  sites: MapPoint[],
  routes: [string, string, string, boolean][],
  active: string,
  wide: boolean,
  choose: (id: string) => void,
) {
  const doc = box.ownerDocument;
  const node = (tag: string, attr: Record<string, string | number>) => {
    const el = doc.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attr)) el.setAttribute(k, String(v));
    return el;
  };
  const w = 900,
    h = 404;
  const points = sites.map((s) => ({
    key: s.entity_id,
    x: (180 + s.longitude!) * 10,
    y: (90 - s.latitude!) * 10,
    label: s.city!,
  }));
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y);
  const bounds = (ns: number[]) => [Math.min(...ns), Math.max(...ns)] as const;
  const [left, right] = bounds(xs),
    [top, bottom] = bounds(ys);
  const scale = wide
    ? Math.min(w / 3620, h / 1840)
    : Math.min((w - 210) / Math.max(right - left, 580), (h - 178) / Math.max(bottom - top, 220));
  const dx = w / 2 - (wide ? 1800 : (left + right) / 2) * scale,
    dy = h / 2 - (wide ? 900 : (top + bottom) / 2) * scale;
  const svg = node("svg", { viewBox: "0 0 " + w + " " + h, "aria-hidden": "true" });
  svg.append(
    node("path", {
      d: land,
      transform: `translate(${dx} ${dy}) scale(${scale})`,
      class: "f-land",
      "fill-rule": "evenodd",
      "vector-effect": "non-scaling-stroke",
    }),
  );
  for (let x = 0; x <= 3600; x += 300)
    svg.append(node("path", { d: `M${dx + scale * x} 0v${h}`, class: "f-grid" }));
  for (let y = 0; y <= 1800; y += 200)
    svg.append(node("path", { d: `M0 ${dy + scale * y}h${w}`, class: "f-grid" }));
  const pos = new Map(points.map((p) => [p.key, { x: p.x * scale + dx, y: p.y * scale + dy }]));
  const connections = new Set<string>();
  for (const [from, to, label, held] of routes) {
    const a = pos.get(from),
      b = pos.get(to);
    if (!a || !b || from === to) continue;
    const id = [from, to].sort().join("|");
    if (connections.has(id)) continue;
    connections.add(id);
    const mx = (a.x + b.x) / 2,
      my = (a.y + b.y) / 2;
    const cx = mx + (Math.abs(b.x - a.x) < 120 ? 72 : 0),
      cy = Math.max(8, my - Math.min(160, Math.abs(b.x - a.x) * 0.3));
    const arc = node("path", {
      d: `M${a.x} ${a.y}Q${cx} ${cy} ${b.x} ${b.y}`,
      class: "f-arc" + (held ? " held" : ""),
    });
    const title = node("title", {});
    title.textContent = label;
    arc.append(title);
    svg.append(arc);
    const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    svg.append(
      node("path", {
        d: "M-7 -5L6 0L-7 5L-4 0Z",
        transform: `translate(${(mx + cx) / 2} ${(my + cy) / 2}) rotate(${angle})`,
        class: held ? "f-arrow held" : "f-arrow",
      }),
    );
  }
  box.prepend(svg);
  for (const p of points) {
    const { x, y } = pos.get(p.key)!;
    const mark = doc.createElement("button");
    mark.type = "button";
    mark.className = "f-pin";
    mark.setAttribute("aria-label", p.label);
    mark.setAttribute("aria-pressed", String(active === p.key));
    mark.onclick = () => choose(p.key);
    mark.style.left = (100 * x) / w + "%";
    mark.style.top = (100 * y) / h + "%";
    const label = doc.createElement("span");
    label.textContent = p.label;
    if (y < h * 0.3) label.style.top = "25px";
    if (wide && active !== p.key) label.hidden = true;
    mark.append(label);
    box.append(mark);
  }
}
