/**
 * Cross-Year Season Overlay & Telemetry Comparison renderer for `airalogy.timeline`.
 *
 * Aligns events from multiple calendar years onto a shared day-of-year (MM-DD) axis,
 * optionally overlays daily-mean environmental telemetry series (from `measure.list_telemetry`),
 * and computes within-year category spreads (e.g. earliest vs latest onset) plus
 * cross-year day-of-year shifts.
 */

import { domEl } from "@airalogy/plugin-sdk-web";

export interface OverlayPoint {
  id: string;
  year: number;
  doy: number; // 1..366 (non-leap normalized 2001/2000 calendar)
  mmdd: string;
  dateIso: string;
  title: string;
  kind: "checkpoint" | "planned" | "federated";
  groupKey: string;
  seriesKey: string;
}

export interface OverlayTelemetrySeries {
  series_id: string;
  name: string;
  parameter: string;
  canonical_unit: string;
  count: number;
}

export interface OverlayTelemetryReading {
  series_id: string;
  recorded_at: string;
  canonical_value: number;
  canonical_unit: string;
}

export interface SeasonOverlayState {
  windowMode: "season" | "year";
  hiddenYears: Set<number>;
  activeSeriesId: string | null;
  selectedPointId: string | null;
}

export const SEASON_OVERLAY_CSS = `
.tlo-wrap{padding:16px 18px 20px;display:flex;flex-direction:column;gap:14px}
.tlo-controls{display:flex;align-items:center;justify-content:space-between;gap:10px 14px;flex-wrap:wrap}
.tlo-group{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.tlo-lbl{font:600 11px/1 var(--font-sans);text-transform:uppercase;letter-spacing:.05em;color:var(--text-muted);margin-right:2px}
.tlo-chip{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:999px;border:1px solid var(--border-default);background:var(--bg-surface);color:var(--text-secondary);font:580 11.5px/1 var(--font-mono);cursor:pointer;font-variant-numeric:tabular-nums;transition:background-color 110ms ease,border-color 110ms ease}
.tlo-chip:hover{background:var(--paper-anodized);color:var(--text-primary)}
.tlo-chip.is-on{background:var(--paper-warm);color:var(--text-primary);border-color:var(--border-strong);box-shadow:inset 0 0 0 1px rgba(24,24,27,0.08)}
.tlo-dot{width:8px;height:8px;border-radius:999px;flex-shrink:0}
.tlo-svg-box{border:1px solid var(--border-subtle);border-radius:10px;background:var(--paper-warm);padding:10px 12px;overflow-x:auto}
.tlo-svg{display:block;width:100%;max-width:1040px;height:auto;margin:0 auto}
.tlo-pt{cursor:pointer}
.tlo-detail{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 12px;border-radius:8px;border:1px solid var(--border-subtle);background:var(--bg-surface);font-size:12px;color:var(--text-secondary)}
.tlo-detail strong{color:var(--text-primary);font-weight:620}
.tlo-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(360px,100%),1fr));gap:14px;align-items:start}
.tlo-card{border:1px solid var(--border-subtle);border-radius:10px;background:var(--bg-surface);padding:12px 14px;min-width:0}
.tlo-card h4{margin:0 0 8px;font:620 13px/1.3 var(--font-sans);color:var(--text-primary)}
.tlo-tbl-wrap{overflow-x:auto}
.tlo-tbl{width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums}
.tlo-tbl th{padding:6px 8px;text-align:left;font:600 11px/1.2 var(--font-sans);color:var(--text-muted);border-bottom:1px solid var(--border-subtle);white-space:nowrap}
.tlo-tbl td{padding:6px 8px;border-bottom:1px solid rgba(24,24,27,0.05);color:var(--text-primary);vertical-align:middle}
.tlo-tbl tr:last-child td{border-bottom:0}
.tlo-num{text-align:right;font-family:var(--font-mono);white-space:nowrap}
.tlo-badge{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font:600 10.5px/1.35 var(--font-mono);background:var(--success-soft,#ecfdf5);color:var(--success,#047857);border:1px solid rgba(4,120,87,0.2);white-space:nowrap}
.tlo-badge.is-neutral{background:var(--paper-anodized);color:var(--text-secondary);border-color:var(--border-subtle)}
`;

const YEAR_PALETTE = ["#18181b", "#0f766e", "#b45309", "#b91c1c", "#52525b", "#047857"];
const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_STARTS = [1, 32, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335]; // non-leap DOY

const SVG_NS = "http://www.w3.org/2000/svg";
function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string | number>,
  text?: string,
): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

export function isoToYearDoy(iso: string | null | undefined): { year: number; doy: number; mmdd: string } | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const doy = Math.min(365, (MONTH_STARTS[month - 1] ?? 1) + day - 1);
  return { year, doy, mmdd: `${m[2]}-${m[3]}` };
}

function normalizeTitle(raw: string): string {
  return raw
    .replace(/\b\d{4}\b/g, "")
    .replace(/\[\s*\]|\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractGroupAndSeries(title: string): { groupKey: string; seriesKey: string } {
  const clean = normalizeTitle(title);
  const sep = clean.includes("·") ? "·" : clean.includes(":") ? ":" : "";
  if (sep) {
    const parts = clean.split(sep).map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return { groupKey: parts[0]!, seriesKey: clean };
    }
  }
  return { groupKey: "", seriesKey: clean };
}

export function renderSeasonOverlayView(opts: {
  doc: Document;
  points: OverlayPoint[];
  telemetrySeries: OverlayTelemetrySeries[];
  telemetryReadings: OverlayTelemetryReading[];
  state: SeasonOverlayState;
  onChange: () => void;
}): HTMLElement {
  const { doc, points, telemetrySeries, telemetryReadings, state, onChange } = opts;
  const wrap = domEl(doc, "div", { className: "tlo-wrap", attrs: { "data-testid": "tl-season-overlay" } });

  const allYearsSet = new Set<number>();
  for (const p of points) allYearsSet.add(p.year);
  for (const r of telemetryReadings) {
    const yd = isoToYearDoy(r.recorded_at);
    if (yd) allYearsSet.add(yd.year);
  }
  const years = [...allYearsSet].sort((a, b) => a - b);
  if (years.length === 0) {
    wrap.append(domEl(doc, "div", { className: "tl-empty", text: "No dated events or telemetry readings available for cross-year overlay yet." }));
    return wrap;
  }

  const colorForYear = (y: number) => YEAR_PALETTE[years.indexOf(y) % YEAR_PALETTE.length]!;
  const activeYears = years.filter((y) => !state.hiddenYears.has(y));
  const minDoy = state.windowMode === "season" ? 60 : 1; // Mar 1
  const maxDoy = state.windowMode === "season" ? 273 : 365; // Sep 30

  // Controls: year chips + telemetry overlay selector
  const yearGroup = domEl(doc, "div", { className: "tlo-group" }, [domEl(doc, "span", { className: "tlo-lbl", text: "Years" })]);
  for (const y of years) {
    const isOn = !state.hiddenYears.has(y);
    const cnt = points.filter((p) => p.year === y && p.doy >= minDoy && p.doy <= maxDoy).length;
    const dot = domEl(doc, "span", { className: "tlo-dot", style: `background:${colorForYear(y)};opacity:${isOn ? 1 : 0.25}` });
    const btn = domEl(doc, "button", {
      className: `tlo-chip${isOn ? " is-on" : ""}`,
      attrs: { type: "button", "aria-pressed": String(isOn) },
    }, [dot, doc.createTextNode(`${y} (${cnt})`)]);
    btn.onclick = () => {
      if (state.hiddenYears.has(y)) state.hiddenYears.delete(y);
      else if (activeYears.length > 1) state.hiddenYears.add(y);
      onChange();
    };
    yearGroup.append(btn);
  }

  const controls = domEl(doc, "div", { className: "tlo-controls" }, [yearGroup]);
  if (telemetrySeries.length > 0) {
    const telGroup = domEl(doc, "div", { className: "tlo-group" }, [domEl(doc, "span", { className: "tlo-lbl", text: "Telemetry" })]);
    const noneBtn = domEl(doc, "button", {
      className: `tlo-chip${!state.activeSeriesId ? " is-on" : ""}`,
      text: "None",
      attrs: { type: "button" },
    });
    noneBtn.onclick = () => {
      state.activeSeriesId = null;
      onChange();
    };
    telGroup.append(noneBtn);
    for (const s of telemetrySeries.slice(0, 4)) {
      const on = state.activeSeriesId === s.series_id;
      const b = domEl(doc, "button", {
        className: `tlo-chip${on ? " is-on" : ""}`,
        text: `${s.name.length > 22 ? `${s.name.slice(0, 20)}…` : s.name} (${s.canonical_unit})`,
        attrs: { type: "button", title: s.name },
      });
      b.onclick = () => {
        state.activeSeriesId = on ? null : s.series_id;
        onChange();
      };
      telGroup.append(b);
    }
    controls.append(telGroup);
  }
  wrap.append(controls);

  // Build overlaid SVG
  const activeSeries = state.activeSeriesId ? telemetrySeries.find((s) => s.series_id === state.activeSeriesId) ?? null : null;
  const W = 940;
  const padL = 78;
  const padR = 54;
  const plotW = W - padL - padR;
  const xOf = (doy: number) => padL + ((doy - minDoy) / Math.max(1, maxDoy - minDoy)) * plotW;

  const telBandH = activeSeries ? 108 : 0;
  const axisTop = telBandH > 0 ? telBandH + 28 : 26;
  const laneH = 44;
  const H = axisTop + Math.max(1, activeYears.length) * laneH + 18;
  const svg = svgEl(doc, "svg", {
    viewBox: `0 0 ${W} ${H}`,
    class: "tlo-svg",
    role: "img",
    "aria-label": "Cross-year seasonal overlay chart",
  });

  // Month gridlines
  MONTH_STARTS.forEach((ms, i) => {
    if (ms < minDoy || ms > maxDoy) return;
    const x = xOf(ms);
    svg.append(
      svgEl(doc, "line", { x1: x, y1: telBandH > 0 ? 12 : 18, x2: x, y2: H - 10, stroke: "rgba(24,24,27,0.08)", "stroke-width": 1 }),
      svgEl(doc, "text", { x: x + 4, y: axisTop - 8, fill: "#71717a", "font-size": 10.5, "font-weight": 600, "font-family": "ui-monospace, monospace" }, MONTH_LABELS[i]!),
    );
  });

  // Telemetry daily-mean overlay curves
  if (activeSeries) {
    const telTop = 14;
    const telBot = telBandH + 4;
    const dailyMap = new Map<string, { year: number; doy: number; sum: number; n: number }>();
    for (const r of telemetryReadings) {
      if (r.series_id !== activeSeries.series_id) continue;
      const yd = isoToYearDoy(r.recorded_at);
      if (!yd || !activeYears.includes(yd.year) || yd.doy < minDoy || yd.doy > maxDoy) continue;
      const key = `${yd.year}:${yd.doy}`;
      const cur = dailyMap.get(key) ?? { year: yd.year, doy: yd.doy, sum: 0, n: 0 };
      cur.sum += r.canonical_value;
      cur.n += 1;
      dailyMap.set(key, cur);
    }
    const vals = [...dailyMap.values()].map((d) => d.sum / d.n);
    const vMin = vals.length > 0 ? Math.min(0, Math.floor(Math.min(...vals))) : 0;
    const vMax = vals.length > 0 ? Math.max(vMin + 5, Math.ceil(Math.max(...vals))) : 25;
    const yOf = (v: number) => telBot - ((v - vMin) / Math.max(1, vMax - vMin)) * (telBot - telTop);

    svg.append(
      svgEl(doc, "rect", { x: padL, y: telTop, width: plotW, height: telBot - telTop, fill: "#ffffff", stroke: "rgba(24,24,27,0.08)", rx: 4 }),
      svgEl(doc, "text", { x: padL - 8, y: telTop + 10, "text-anchor": "end", fill: "#71717a", "font-size": 9.5, "font-family": "ui-monospace, monospace" }, `${vMax}${activeSeries.canonical_unit}`),
      svgEl(doc, "text", { x: padL - 8, y: telBot, "text-anchor": "end", fill: "#71717a", "font-size": 9.5, "font-family": "ui-monospace, monospace" }, `${vMin}${activeSeries.canonical_unit}`),
      svgEl(doc, "text", { x: padL + 6, y: telTop + 12, fill: "#52525b", "font-size": 10, "font-weight": 600 }, `${activeSeries.name} (daily mean overlay)`),
    );
    if (vMin < 0 && vMax > 0) {
      const y0 = yOf(0);
      svg.append(
        svgEl(doc, "line", { x1: padL, y1: y0, x2: padL + plotW, y2: y0, stroke: "rgba(185,28,28,0.35)", "stroke-dasharray": "3 3" }),
        svgEl(doc, "text", { x: padL + plotW + 4, y: y0 + 3, fill: "#b91c1c", "font-size": 9.5, "font-family": "ui-monospace, monospace" }, `0${activeSeries.canonical_unit}`),
      );
    }
    for (const y of activeYears) {
      const pts = [...dailyMap.values()]
        .filter((d) => d.year === y)
        .sort((a, b) => a.doy - b.doy);
      if (pts.length === 0) continue;
      if (pts.length === 1) {
        svg.append(svgEl(doc, "circle", { cx: xOf(pts[0]!.doy), cy: yOf(pts[0]!.sum / pts[0]!.n), r: 3, fill: colorForYear(y) }));
      } else {
        const dStr = pts.map((p, idx) => `${idx === 0 ? "M" : "L"} ${xOf(p.doy).toFixed(1)} ${yOf(p.sum / p.n).toFixed(1)}`).join(" ");
        svg.append(svgEl(doc, "path", { d: dStr, fill: "none", stroke: colorForYear(y), "stroke-width": 1.6, "stroke-opacity": 0.78 }));
      }
    }
  }

  // Year swimlanes
  activeYears.forEach((y, idx) => {
    const laneTop = axisTop + idx * laneH;
    const laneMid = laneTop + laneH / 2;
    const col = colorForYear(y);
    svg.append(
      svgEl(doc, "rect", { x: padL, y: laneTop + 3, width: plotW, height: laneH - 6, rx: 6, fill: idx % 2 === 0 ? "#ffffff" : "rgba(24,24,27,0.02)", stroke: "rgba(24,24,27,0.07)" }),
      svgEl(doc, "line", { x1: padL + 6, y1: laneMid, x2: padL + plotW - 6, y2: laneMid, stroke: "rgba(24,24,27,0.09)" }),
      svgEl(doc, "text", { x: padL - 10, y: laneMid + 4, "text-anchor": "end", fill: col, "font-size": 12.5, "font-weight": 700, "font-family": "ui-monospace, monospace" }, String(y)),
    );
    const lanePts = points
      .filter((p) => p.year === y && p.doy >= minDoy && p.doy <= maxDoy)
      .sort((a, b) => a.doy - b.doy);
    const placedX: number[] = [];
    for (const p of lanePts) {
      const cx = xOf(p.doy);
      const near = placedX.filter((px) => Math.abs(px - cx) < 11).length;
      placedX.push(cx);
      const offsetY = near === 0 ? 0 : near % 2 === 1 ? -9 : 9;
      const cy = laneMid + offsetY;
      const isSel = state.selectedPointId === p.id;
      const g = svgEl(doc, "g", { class: "tlo-pt" });
      if (p.kind === "planned") {
        g.append(svgEl(doc, "polygon", { points: `${cx},${cy - 5.5} ${cx + 5.5},${cy} ${cx},${cy + 5.5} ${cx - 5.5},${cy}`, fill: isSel ? "#b91c1c" : col, stroke: "#ffffff", "stroke-width": 1.2 }));
      } else {
        g.append(svgEl(doc, "circle", { cx, cy, r: isSel ? 5.5 : 4, fill: isSel ? "#b91c1c" : p.kind === "federated" ? "#ffffff" : col, stroke: p.kind === "federated" ? col : "#ffffff", "stroke-width": 1.4 }));
      }
      g.append(svgEl(doc, "title", {}, `${p.dateIso.slice(0, 10)} (${p.mmdd}) · ${p.title} [${p.kind}]`));
      g.addEventListener("click", () => {
        state.selectedPointId = p.id;
        onChange();
      });
      svg.append(g);
    }
    svg.append(
      svgEl(doc, "text", { x: padL + plotW + 6, y: laneMid + 3.5, fill: "#71717a", "font-size": 10, "font-family": "ui-monospace, monospace" }, `${lanePts.length} ev`),
    );
  });

  wrap.append(domEl(doc, "div", { className: "tlo-svg-box" }, [svg]));

  // Selected event strip
  const sel = state.selectedPointId ? points.find((p) => p.id === state.selectedPointId) ?? null : null;
  wrap.append(
    domEl(doc, "div", { className: "tlo-detail" }, [
      sel
        ? domEl(doc, "span", {}, [
            domEl(doc, "strong", { text: `${sel.dateIso.slice(0, 10)} (DOY ${sel.doy})` }),
            doc.createTextNode(` · ${sel.title} `),
            domEl(doc, "span", { className: "tlo-badge is-neutral", text: sel.kind }),
          ])
        : domEl(doc, "span", { text: "Click any milestone dot or diamond above to inspect its exact date and day-of-year." }),
      domEl(doc, "span", { style: "font-size:11px", text: "● Record checkpoint · ◆ Scheduled event · ○ Federated event" }),
    ]),
  );

  // Compute within-year category spreads (e.g. Bloom onset earliest -> latest) & cross-year matched shifts
  const spreadRows: HTMLElement[] = [];
  const groupKeys = [...new Set(points.map((p) => p.groupKey).filter(Boolean))].sort();
  for (const gk of groupKeys) {
    for (const y of activeYears) {
      const sub = points.filter((p) => p.groupKey === gk && p.year === y).sort((a, b) => a.doy - b.doy);
      if (sub.length < 2) continue;
      const first = sub[0]!;
      const last = sub[sub.length - 1]!;
      const span = last.doy - first.doy;
      if (span <= 0) continue;
      const shortFirst = first.seriesKey.replace(gk, "").replace(/^[·:\s]+/, "") || first.mmdd;
      const shortLast = last.seriesKey.replace(gk, "").replace(/^[·:\s]+/, "") || last.mmdd;
      spreadRows.push(
        domEl(doc, "tr", {}, [
          domEl(doc, "td", { text: gk, style: "font-weight:580" }),
          domEl(doc, "td", { className: "tlo-num", text: String(y) }),
          domEl(doc, "td", { text: `${first.mmdd} (${shortFirst.slice(0, 18)})` }),
          domEl(doc, "td", { text: `${last.mmdd} (${shortLast.slice(0, 18)})` }),
          domEl(doc, "td", { className: "tlo-num" }, [
            domEl(doc, "span", { className: span >= 20 ? "tlo-badge" : "tlo-badge is-neutral", text: `${span} d` }),
          ]),
        ]),
      );
    }
  }

  const shiftRows: HTMLElement[] = [];
  const bySeries = new Map<string, Map<number, OverlayPoint>>();
  for (const p of points) {
    if (!activeYears.includes(p.year) || !p.seriesKey) continue;
    const ym = bySeries.get(p.seriesKey) ?? new Map<number, OverlayPoint>();
    if (!ym.has(p.year) || p.doy < ym.get(p.year)!.doy) ym.set(p.year, p);
    bySeries.set(p.seriesKey, ym);
  }
  for (const [sk, ym] of [...bySeries.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (ym.size < 2) continue;
    const ys = [...ym.keys()].sort((a, b) => a - b);
    const y0 = ys[0]!;
    const y1 = ys[ys.length - 1]!;
    const p0 = ym.get(y0)!;
    const p1 = ym.get(y1)!;
    const diff = p1.doy - p0.doy;
    shiftRows.push(
      domEl(doc, "tr", {}, [
        domEl(doc, "td", { text: sk.slice(0, 34), attrs: { title: sk } }),
        domEl(doc, "td", { className: "tlo-num", text: `${y0}: ${p0.mmdd}` }),
        domEl(doc, "td", { className: "tlo-num", text: `${y1}: ${p1.mmdd}` }),
        domEl(doc, "td", { className: "tlo-num" }, [
          domEl(doc, "span", { className: "tlo-badge is-neutral", text: `${diff > 0 ? "+" : ""}${diff} d` }),
        ]),
      ]),
    );
  }

  const spreadCard = domEl(doc, "div", { className: "tlo-card" }, [
    domEl(doc, "h4", { text: "Within-Season Category Spread" }),
    spreadRows.length === 0
      ? domEl(doc, "div", { className: "tl-empty", text: "Group milestones with 'Category · Label' (e.g. 'Onset · Line A') to compute earliest–latest spreads." })
      : domEl(doc, "div", { className: "tlo-tbl-wrap" }, [
          domEl(doc, "table", { className: "tlo-tbl" }, [
            domEl(doc, "thead", {}, [
              domEl(doc, "tr", {}, [
                domEl(doc, "th", { text: "Category" }),
                domEl(doc, "th", { className: "tlo-num", text: "Year" }),
                domEl(doc, "th", { text: "Earliest" }),
                domEl(doc, "th", { text: "Latest" }),
                domEl(doc, "th", { className: "tlo-num", text: "Spread" }),
              ]),
            ]),
            domEl(doc, "tbody", {}, spreadRows.slice(0, 20)),
          ]),
        ]),
  ]);

  const shiftCard = domEl(doc, "div", { className: "tlo-card" }, [
    domEl(doc, "h4", { text: "Matched Cross-Year Shifts" }),
    shiftRows.length === 0
      ? domEl(doc, "div", { className: "tl-empty", text: "No identically labeled milestones appear across two active years yet." })
      : domEl(doc, "div", { className: "tlo-tbl-wrap" }, [
          domEl(doc, "table", { className: "tlo-tbl" }, [
            domEl(doc, "thead", {}, [
              domEl(doc, "tr", {}, [
                domEl(doc, "th", { text: "Milestone" }),
                domEl(doc, "th", { className: "tlo-num", text: "First" }),
                domEl(doc, "th", { className: "tlo-num", text: "Last" }),
                domEl(doc, "th", { className: "tlo-num", text: "Shift" }),
              ]),
            ]),
            domEl(doc, "tbody", {}, shiftRows.slice(0, 20)),
          ]),
        ]),
  ]);

  wrap.append(domEl(doc, "div", { className: "tlo-grid" }, [spreadCard, shiftCard]));
  return wrap;
}
