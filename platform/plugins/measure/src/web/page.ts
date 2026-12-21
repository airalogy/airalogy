import {
  controls,
  humanizePluginError,
  mountInShadowDom,
  parseDelimitedTable,
  PROJECT_PAGE_CSS,
  type DomPageDefinition,
  type PluginPageContext,
} from "@airalogy/plugin-sdk-web";

type Profile = {
  plugin_id: string;
  id: string;
  instrument_kind: string;
  title: string;
  default_unit: string;
  slope_min?: number;
  slope_max?: number;
  description?: string;
};

type Calibration = {
  calibration_id: string;
  instrument_serial: string;
  instrument_kind: string;
  slope_percent?: number | null;
  offset_value?: number | null;
  passed: boolean;
  note?: string;
  logged_by: string;
  logged_at: string;
};

type TelemetryReading = {
  reading_id: string;
  series_id: string;
  series_name?: string;
  recorded_at: string;
  slot_label: string;
  raw_value: number;
  raw_unit: string;
  canonical_value: number;
  canonical_unit: string;
  alert_state: "normal" | "low" | "high" | string;
  note: string;
  logged_by: string;
};

type TelemetrySeries = {
  series_id: string;
  name: string;
  parameter: string;
  display_unit: string;
  canonical_unit: string;
  location: string;
  schedule_slots: string[];
  low_threshold: number | null;
  high_threshold: number | null;
  notes: string;
  count: number;
  min: number | null;
  max: number | null;
  latest: TelemetryReading | null;
  low_alerts: number;
  high_alerts: number;
};

const UNIT_CHOICES: readonly (readonly [string, string])[] = [
  ["°C", "°C (Celsius)"],
  ["°R", "°R (Réaumur)"],
  ["°F", "°F (Fahrenheit)"],
  ["K", "K (Kelvin)"],
  ["cm", "cm (Centimeters)"],
  ["m", "m (Meters)"],
  ["wf", "wf (Wiener Fuß · 31.6 cm)"],
  ["zoll", "zoll (2.634 cm)"],
  ["hPa", "hPa (Hectopascals)"],
  ["mmHg", "mmHg"],
  ["pl", "pl (Pariser Linien)"],
  ["%", "% (Relative)"],
];

const PARAMETER_CHOICES: readonly (readonly [string, string])[] = [
  ["temperature", "Temperature"],
  ["soil_temperature", "Soil temperature"],
  ["pressure", "Barometric pressure"],
  ["humidity", "Humidity"],
  ["length", "Length / Height"],
  ["precipitation", "Precipitation"],
  ["custom", "Custom"],
];

const MEASURE_CSS = [
  PROJECT_PAGE_CSS,
  ".ms-spark-wrap{margin-top:12px;border-top:1px solid var(--border-subtle,rgba(24,24,27,.09));padding-top:12px}",
  ".ms-spark-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:6px}",
  ".ms-spark-meta{font:500 11.5px/1.4 var(--font-mono,ui-monospace,monospace);color:var(--text-muted,#71717a);font-variant-numeric:tabular-nums}",
  ".ms-spark-svg{display:block;width:100%;height:164px;background:var(--paper-warm,#fcfbf9);border:1px solid var(--border-subtle,rgba(24,24,27,.08));border-radius:8px}",
  ".ms-slot-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px}",
  ".ms-slot-label{font-size:11.5px;font-weight:600;color:var(--text-muted,#71717a);margin-right:2px}",
  ".ms-series-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap}",
  ".ms-num{font-variant-numeric:tabular-nums;white-space:nowrap}",
].join("");

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string | number>,
  text?: string,
): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  if (text !== undefined) el.textContent = text;
  return el;
}

function allowNegative(wrapper: HTMLElement): HTMLElement {
  const inp = wrapper.querySelector<HTMLInputElement>('input[type="number"]');
  if (inp) inp.removeAttribute("min");
  return wrapper;
}

function buildSparkline(
  doc: Document,
  series: TelemetrySeries,
  readings: TelemetryReading[],
): SVGSVGElement {
  const W = 760;
  const H = 164;
  const padL = 52;
  const padR = 54;
  const padT = 18;
  const padB = 26;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const svg = svgEl(doc, "svg", {
    viewBox: `0 0 ${W} ${H}`,
    class: "ms-spark-svg",
    role: "img",
    "aria-label": `${series.name} telemetry chart`,
  });

  if (readings.length === 0) {
    svg.append(
      svgEl(
        doc,
        "text",
        {
          x: W / 2,
          y: H / 2,
          "text-anchor": "middle",
          fill: "#71717a",
          "font-size": 12,
        },
        "No readings logged for this series yet.",
      ),
    );
    return svg;
  }

  const values = readings.map((r) => r.canonical_value);
  let yMin = Math.min(...values);
  let yMax = Math.max(...values);
  if (series.low_threshold !== null) {
    yMin = Math.min(yMin, series.low_threshold);
    yMax = Math.max(yMax, series.low_threshold);
  }
  if (series.high_threshold !== null) {
    yMin = Math.min(yMin, series.high_threshold);
    yMax = Math.max(yMax, series.high_threshold);
  }
  if (yMax === yMin) {
    yMin -= 1;
    yMax += 1;
  } else {
    const span = yMax - yMin;
    yMin -= span * 0.1;
    yMax += span * 0.1;
  }

  const times = readings.map((r) => {
    const ms = Date.parse(r.recorded_at);
    return Number.isFinite(ms) ? ms : null;
  });
  const allValidTimes = times.every((t) => t !== null) && (times[times.length - 1]! > times[0]!);
  const tMin = allValidTimes ? times[0]! : 0;
  const tMax = allValidTimes ? times[times.length - 1]! : Math.max(1, readings.length - 1);

  const xOf = (idx: number) => {
    if (readings.length === 1) return padL + innerW / 2;
    const frac = allValidTimes ? (times[idx]! - tMin) / (tMax - tMin) : idx / (readings.length - 1);
    return padL + frac * innerW;
  };
  const yOf = (val: number) => padT + innerH - ((val - yMin) / (yMax - yMin)) * innerH;

  // Quiet top/bottom/mid baseline guides
  for (const frac of [0, 0.5, 1]) {
    const y = padT + innerH * frac;
    const v = yMax - (yMax - yMin) * frac;
    svg.append(
      svgEl(doc, "line", {
        x1: padL,
        y1: y.toFixed(1),
        x2: W - padR,
        y2: y.toFixed(1),
        stroke: "rgba(24,24,27,0.08)",
        "stroke-width": 1,
      }),
    );
    svg.append(
      svgEl(
        doc,
        "text",
        {
          x: padL - 7,
          y: (y + 3.5).toFixed(1),
          "text-anchor": "end",
          fill: "#71717a",
          "font-size": 10,
          "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace",
        },
        v.toFixed(1),
      ),
    );
  }

  // Optimal band when both thresholds exist
  if (series.low_threshold !== null && series.high_threshold !== null) {
    const yHi = yOf(series.high_threshold);
    const yLo = yOf(series.low_threshold);
    svg.append(
      svgEl(doc, "rect", {
        x: padL,
        y: Math.min(yHi, yLo).toFixed(1),
        width: innerW,
        height: Math.max(1, Math.abs(yLo - yHi)).toFixed(1),
        fill: "rgba(15,118,110,0.06)",
      }),
    );
  }

  const drawThreshold = (val: number, color: string, label: string) => {
    const y = yOf(val);
    svg.append(
      svgEl(doc, "line", {
        x1: padL,
        y1: y.toFixed(1),
        x2: W - padR,
        y2: y.toFixed(1),
        stroke: color,
        "stroke-width": 1,
        "stroke-dasharray": "4 3",
        opacity: 0.78,
      }),
    );
    svg.append(
      svgEl(
        doc,
        "text",
        {
          x: W - padR + 6,
          y: (y + 3.5).toFixed(1),
          "text-anchor": "start",
          fill: color,
          "font-size": 10,
          "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace",
        },
        label,
      ),
    );
  };

  if (series.low_threshold !== null) {
    drawThreshold(series.low_threshold, "#b91c1c", `${series.low_threshold}${series.canonical_unit}`);
  }
  if (series.high_threshold !== null) {
    drawThreshold(series.high_threshold, "#b45309", `${series.high_threshold}${series.canonical_unit}`);
  }

  // Polyline
  const pts = readings.map((r, idx) => `${xOf(idx).toFixed(1)},${yOf(r.canonical_value).toFixed(1)}`).join(" ");
  if (readings.length > 1) {
    svg.append(
      svgEl(doc, "polyline", {
        fill: "none",
        stroke: "#0f766e",
        "stroke-width": 1.8,
        "stroke-linejoin": "round",
        "stroke-linecap": "round",
        points: pts,
      }),
    );
  }

  // Data points + tooltips
  readings.forEach((r, idx) => {
    const isLow = r.alert_state === "low";
    const isHigh = r.alert_state === "high";
    const color = isLow ? "#b91c1c" : isHigh ? "#b45309" : "#18181b";
    const radius = isLow || isHigh ? 3.8 : 2.3;
    const dot = svgEl(doc, "circle", {
      cx: xOf(idx).toFixed(1),
      cy: yOf(r.canonical_value).toFixed(1),
      r: radius,
      fill: color,
      stroke: "#fcfbf9",
      "stroke-width": 0.9,
    });
    const convStr =
      r.raw_unit !== r.canonical_unit
        ? `${r.raw_value} ${r.raw_unit} (= ${r.canonical_value} ${r.canonical_unit})`
        : `${r.canonical_value} ${r.canonical_unit}`;
    const tip = [
      r.recorded_at.slice(0, 16).replace("T", " "),
      r.slot_label ? `[${r.slot_label}]` : "",
      convStr,
      r.alert_state !== "normal" ? `ALERT:${r.alert_state.toUpperCase()}` : "",
      r.note,
    ]
      .filter(Boolean)
      .join(" · ");
    dot.append(svgEl(doc, "title", {}, tip));
    svg.append(dot);
  });

  // First, middle, last date labels
  const firstLabel = readings[0]!.recorded_at.slice(0, 10);
  const lastLabel = readings[readings.length - 1]!.recorded_at.slice(0, 10);
  svg.append(
    svgEl(
      doc,
      "text",
      {
        x: padL,
        y: H - 7,
        "text-anchor": "start",
        fill: "#71717a",
        "font-size": 10,
        "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace",
      },
      firstLabel,
    ),
  );
  if (readings.length > 2) {
    const mid = readings[Math.floor(readings.length / 2)]!.recorded_at.slice(0, 10);
    if (mid !== firstLabel && mid !== lastLabel) {
      svg.append(
        svgEl(
          doc,
          "text",
          {
            x: padL + innerW / 2,
            y: H - 7,
            "text-anchor": "middle",
            fill: "#71717a",
            "font-size": 10,
            "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace",
          },
          mid,
        ),
      );
    }
  }
  if (lastLabel !== firstLabel) {
    svg.append(
      svgEl(
        doc,
        "text",
        {
          x: W - padR,
          y: H - 7,
          "text-anchor": "end",
          fill: "#71717a",
          "font-size": 10,
          "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace",
        },
        lastLabel,
      ),
    );
  }

  return svg;
}

const SAMPLE_TELEMETRY_CSV = [
  "recorded_at,slot_label,value,unit,note",
  "1854-03-22T07:00:00Z,07:00,-2.0,°R,Morning hoarfrost on south wall",
  "1854-03-22T14:00:00Z,14:00,3.2,°R,Clear sun",
  "1854-03-22T21:00:00Z,21:00,-0.4,°R,Calm chill",
].join("\n");

const TABS = ["Environmental Logs", "Calibrations", "Registered Profiles"] as const;
type MeasureTab = (typeof TABS)[number];

export const page: DomPageDefinition = {
  contract: "dom-mount-v1",
  routePath: "/projects/:projectId/measure",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    const { mountPoint: root } = mountInShadowDom(container, MEASURE_CSS, () => {});
    let ctx: PluginPageContext = initialCtx;
    let destroyed = false;
    let seq = 0;
    let activeTab: MeasureTab = "Environmental Logs";
    let tabInitialized = false;
    let selectedSeriesId = "";
    let items: Calibration[] = [];
    let profiles: Profile[] = [];
    let seriesList: TelemetrySeries[] = [];
    let readings: TelemetryReading[] = [];

    const errorBanner = doc.createElement("aside");
    errorBanner.setAttribute("role", "alert");

    function report(err: unknown) {
      if (destroyed) return;
      const msg = humanizePluginError(err);
      errorBanner.textContent = msg;
      ctx.notify("error", msg);
    }

    const ui = controls(doc, report);
    const { node, section, button, form, input, textarea, select, tiles, row, table, details } = ui;

    const canWrite = () => {
      const role = ctx.capabilities?.role;
      const grant = ctx.capabilities?.domain_grants?.["plugin:airalogy.measure"];
      if (role === "viewer" || grant === "read" || grant === "none") return false;
      return true;
    };

    async function send(action: string, payload: Record<string, unknown>) {
      const res = await ctx.invokeCommand(`measure.${action}`, {
        request_key: crypto.randomUUID(),
        project_id: ctx.projectId,
        ...payload,
      });
      ctx.notify(
        res.status === "executed" ? "success" : "info",
        res.status === "executed" ? "Saved measurement record." : "Queued for approval.",
      );
      ctx.emitChanged();
      await load();
      return res;
    }

    async function load() {
      const current = ++seq;
      if (!ctx.projectId) {
        items = [];
        profiles = [];
        seriesList = [];
        readings = [];
        render();
        return;
      }
      errorBanner.textContent = "";
      try {
        const res = await ctx.invokeCommand<{
          items?: Calibration[];
          profiles?: Profile[];
          series?: TelemetrySeries[];
          readings?: TelemetryReading[];
        }>("measure.list", { project_id: ctx.projectId });
        if (destroyed || current !== seq) return;
        items = res.result?.items ?? [];
        profiles = res.result?.profiles ?? [];
        seriesList = res.result?.series ?? [];
        readings = res.result?.readings ?? [];
        if (!selectedSeriesId || !seriesList.some((s) => s.series_id === selectedSeriesId)) {
          selectedSeriesId = seriesList[0]?.series_id ?? "";
        }
        if (!tabInitialized) {
          tabInitialized = true;
          activeTab = items.some(i => i.calibration_id === ctx.resourceId)
            ? "Calibrations"
            : seriesList.length > 0 || items.length === 0 ? "Environmental Logs" : "Calibrations";
        }
      } catch (err) {
        if (!destroyed && current === seq) report(err);
      } finally {
        if (!destroyed && current === seq) render();
      }
    }

    function render() {
      const header = node(
        "header",
        node(
          "div",
          node("h1", "Scientific Instruments & Telemetry"),
          node(
            "p",
            "Recurring environmental logs with automatic unit conversion, threshold alerts, and instrument calibration records.",
          ),
        ),
        button("Refresh", () => load()),
      );

      const nav = node(
        "nav",
        ...TABS.map((t) =>
          button(
            t,
            () => {
              activeTab = t;
              render();
            },
            activeTab === t,
          ),
        ),
      );

      const body = node("div");
      body.className = "page-body";
      body.setAttribute("data-testid", "domain-measure-view");

      if (activeTab === "Registered Profiles") {
        body.append(
          section(
            table(
              ["Kind", "Title", "Unit", "Slope Range", "Provider"],
              profiles.map((p) => [
                p.instrument_kind,
                p.title,
                p.default_unit,
                p.slope_min !== undefined || p.slope_max !== undefined
                  ? `${p.slope_min ?? "—"}% – ${p.slope_max ?? "—"}%`
                  : "Custom",
                p.plugin_id,
              ]),
              "No domain instrument profiles registered yet.",
            ),
          ),
        );
      } else if (activeTab === "Calibrations") {
        const passedCount = items.filter((i) => i.passed).length;
        body.append(
          tiles({
            "Calibration records": items.length,
            Passed: passedCount,
            "Active profiles": profiles.length,
          }),
        );
        const kindChoices =
          profiles.length > 0
            ? profiles.map((p) => [p.instrument_kind, `${p.title} (${p.default_unit})`] as const)
            : [["generic", "Generic Instrument"] as const];
        if (canWrite()) {
          body.append(
            details(
              "+ Log Calibration Check",
              form(
                "Record Calibration",
                async (v) => {
                  await send("log_calibration", {
                    instrument_serial: v.instrument_serial,
                    instrument_kind: v.instrument_kind,
                    ...(v.slope_percent ? { slope_percent: Number(v.slope_percent) } : {}),
                    ...(v.offset_value ? { offset_value: Number(v.offset_value) } : {}),
                    note: v.note ?? "",
                  });
                },
                input("instrument_serial", "Instrument serial", "text", true, "", "e.g. THERM-1854-A"),
                select("instrument_kind", "Instrument profile", kindChoices),
                allowNegative(input("slope_percent", "Slope %", "number", false, "", "e.g. 98.5")),
                allowNegative(input("offset_value", "Offset", "number", false, "", "e.g. -0.2")),
                input("note", "Note", "text", false, "", "Ice-point / buffer lot / QC remarks"),
              ),
            ),
          );
        }
        body.append(
          section(
            node("h3", "Calibration History"),
            table(
              ["Serial", "Profile", "Slope %", "Offset", "Status", "Logged By", "Timestamp"],
              [...items].sort((a, b) =>
                Number(b.calibration_id === ctx.resourceId) - Number(a.calibration_id === ctx.resourceId),
              ).map((c) => [
                c.calibration_id === ctx.resourceId ? node("mark", c.instrument_serial) : c.instrument_serial,
                c.instrument_kind,
                c.slope_percent != null ? `${c.slope_percent}%` : "—",
                c.offset_value != null ? String(c.offset_value) : "—",
                node("mark", c.passed ? "passed" : "failed"),
                c.logged_by,
                c.logged_at.slice(0, 19).replace("T", " "),
              ]),
              "No calibrations logged in this project yet.",
            ),
          ),
        );
      } else {
        // Environmental Logs tab
        const totalAlerts = seriesList.reduce((acc, s) => acc + s.low_alerts + s.high_alerts, 0);
        const activeSeries = seriesList.find((s) => s.series_id === selectedSeriesId) ?? null;
        body.append(
          tiles({
            "Telemetry series": seriesList.length,
            "Logged readings": readings.length,
            "Threshold alerts": totalAlerts,
            "Instrument profiles": profiles.length,
          }),
        );

        if (canWrite()) {
          const newSeriesBox = details(
            "+ New Telemetry Series",
            form(
              "Create Series",
              async (v) => {
                const slots = (v.schedule_slots ?? "")
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean);
                const res = await send("create_series", {
                  name: v.name,
                  parameter: v.parameter || "temperature",
                  display_unit: v.display_unit || "°C",
                  canonical_unit: v.canonical_unit || "°C",
                  ...(v.location ? { location: v.location } : {}),
                  schedule_slots: slots,
                  ...(v.low_threshold !== undefined ? { low_threshold: Number(v.low_threshold) } : {}),
                  ...(v.high_threshold !== undefined ? { high_threshold: Number(v.high_threshold) } : {}),
                  ...(v.notes ? { notes: v.notes } : {}),
                });
                const createdId = (res.result as Record<string, unknown> | undefined)?.series_id;
                if (typeof createdId === "string" && createdId) {
                  selectedSeriesId = createdId;
                  render();
                }
              },
              input("name", "Series name *", "text", true, "", "e.g. Abbey Garden Air Temp"),
              select("parameter", "Parameter", PARAMETER_CHOICES, "temperature"),
              select("display_unit", "Input / display unit", UNIT_CHOICES, "°R"),
              select("canonical_unit", "Canonical unit", UNIT_CHOICES, "°C"),
              input("location", "Station / location", "text", false, "", "e.g. North-wall thermometer rack"),
              input("schedule_slots", "Daily slots (comma-separated)", "text", false, "07:00, 14:00, 21:00"),
              allowNegative(input("low_threshold", "Low threshold · canonical", "number", false, "", "e.g. 0")),
              allowNegative(input("high_threshold", "High threshold · canonical", "number", false, "", "e.g. 5")),
              input("notes", "Notes", "text", false, "", "Optional sensor placement or threshold rationale"),
            ),
          );
          newSeriesBox.open = seriesList.length === 0;
          body.append(newSeriesBox);
        }

        if (seriesList.length > 0 && activeSeries) {
          const seriesReadings = readings.filter((r) => r.series_id === activeSeries.series_id);
          const bar = node("div");
          bar.className = "ms-series-bar";
          for (const s of seriesList) {
            const alertCnt = s.low_alerts + s.high_alerts;
            const label = alertCnt > 0 ? `${s.name} (${s.count} · ${alertCnt}!)` : `${s.name} (${s.count})`;
            const pill = button(label, () => {
              selectedSeriesId = s.series_id;
              render();
            });
            pill.className = `pp-chip-btn${s.series_id === activeSeries.series_id ? " is-active" : ""}`;
            bar.append(pill);
          }

          const latestText = activeSeries.latest
            ? `Latest ${activeSeries.latest.canonical_value} ${activeSeries.canonical_unit}${
                activeSeries.latest.raw_unit !== activeSeries.canonical_unit
                  ? ` (${activeSeries.latest.raw_value} ${activeSeries.latest.raw_unit})`
                  : ""
              }`
            : "No readings";
          const rangeText =
            activeSeries.min !== null && activeSeries.max !== null
              ? `Range ${activeSeries.min} – ${activeSeries.max} ${activeSeries.canonical_unit}`
              : "";
          const threshParts: string[] = [];
          if (activeSeries.low_threshold !== null) threshParts.push(`low < ${activeSeries.low_threshold} ${activeSeries.canonical_unit}`);
          if (activeSeries.high_threshold !== null) threshParts.push(`high > ${activeSeries.high_threshold} ${activeSeries.canonical_unit}`);
          const metaLine = [
            activeSeries.location,
            `${activeSeries.display_unit} → ${activeSeries.canonical_unit}`,
            latestText,
            rangeText,
            threshParts.join(" · "),
          ]
            .filter(Boolean)
            .join(" · ");

          const sparkWrap = node("div");
          sparkWrap.className = "ms-spark-wrap";
          const sparkHead = node(
            "div",
            node("h3", activeSeries.name),
            (() => {
              const m = node("span", metaLine);
              m.className = "ms-spark-meta";
              return m;
            })(),
          );
          sparkHead.className = "ms-spark-head";
          sparkWrap.append(sparkHead, buildSparkline(doc, activeSeries, seriesReadings));

          const chartSec = section(bar, sparkWrap);
          if (activeSeries.notes) {
            const noteP = node("small", activeSeries.notes);
            noteP.style.display = "block";
            noteP.style.marginTop = "8px";
            chartSec.append(noteP);
          }

          if (canWrite()) {
            const slotInputWrap = input("slot_label", "Slot label", "text", false, activeSeries.schedule_slots[0] ?? "", "07:00");
            const recAtWrap = input("recorded_at", "Recorded at (ISO) *", "text", true, "", "1854-04-04T07:00");
            const slotEl = slotInputWrap.querySelector<HTMLInputElement>("input")!;
            const recEl = recAtWrap.querySelector<HTMLInputElement>("input")!;
            const slots = activeSeries.schedule_slots.length > 0 ? activeSeries.schedule_slots : ["07:00", "14:00", "21:00"];
            const slotRow = node("div", (() => {
              const lbl = node("span", "Quick slot:");
              lbl.className = "ms-slot-label";
              return lbl;
            })());
            slotRow.className = "ms-slot-row pp-span-full";
            for (const sl of slots) {
              const sBtn = button(sl, () => {
                slotEl.value = sl;
                const datePrefix = /^(\d{4}-\d{2}-\d{2})/.exec(recEl.value.trim())?.[1];
                if (datePrefix && /^\d{2}:\d{2}/.test(sl)) {
                  recEl.value = `${datePrefix}T${sl}`;
                }
              });
              sBtn.className = "pp-chip-btn";
              slotRow.append(sBtn);
            }

            chartSec.append(
              details(
                "+ Log Single Reading",
                form(
                  "Record Reading",
                  async (v) => {
                    await send("log_reading", {
                      series_id: activeSeries.series_id,
                      recorded_at: v.recorded_at,
                      slot_label: v.slot_label ?? "",
                      raw_value: Number(v.raw_value),
                      raw_unit: v.raw_unit || activeSeries.display_unit,
                      ...(v.note ? { note: v.note } : {}),
                    });
                  },
                  slotRow,
                  recAtWrap,
                  slotInputWrap,
                  allowNegative(input("raw_value", "Value *", "number", true, "", "e.g. -2.0")),
                  select("raw_unit", "Unit", UNIT_CHOICES, activeSeries.display_unit),
                  input("note", "Observation note", "text", false, "", "e.g. Frost on glass frame"),
                ),
              ),
            );

            const csvWrap = textarea(
              "csv",
              "Paste CSV/TSV (headers: recorded_at, slot_label, value, unit, note)",
              false,
              "",
              SAMPLE_TELEMETRY_CSV,
              5,
            );
            const csvEl = csvWrap.querySelector<HTMLTextAreaElement>("textarea")!;
            const importBtn = button(
              "Import Readings",
              async () => {
                const parsed = parseDelimitedTable(csvEl.value);
                const batch = parsed.rows
                  .flatMap((r) => {
                    const recordedAt = (r.recorded_at || r.date || r.timestamp || "").trim();
                    const rawStr = (r.raw_value ?? r.value ?? "").trim();
                    const rawValue = rawStr !== "" ? Number(rawStr) : Number.NaN;
                    if (!recordedAt || !Number.isFinite(rawValue)) return [];
                    return [
                      {
                        recorded_at: recordedAt,
                        slot_label: (r.slot_label || r.slot || "").trim(),
                        raw_value: rawValue,
                        raw_unit: (r.raw_unit || r.unit || activeSeries.display_unit).trim(),
                        ...(r.note || r.notes ? { note: (r.note || r.notes || "").trim() } : {}),
                      },
                    ];
                  });
                if (batch.length === 0) {
                  throw new Error("Paste at least one valid reading row with recorded_at and value.");
                }
                await send("import_readings", {
                  series_id: activeSeries.series_id,
                  readings: batch,
                });
              },
              true,
            );
            chartSec.append(details("+ Batch Import Readings (CSV / TSV)", csvWrap, row(importBtn)));
          }

          body.append(chartSec);

          const sortedDesc = [...seriesReadings].reverse();
          body.append(
            section(
              node("h3", `Readings (${seriesReadings.length})`),
              table(
                ["Timestamp", "Slot", "Raw value", "Canonical", "Alert", "Note"],
                sortedDesc.map((r) => {
                  const badge = node(
                    "mark",
                    r.alert_state === "low" ? "low alert" : r.alert_state === "high" ? "high alert" : "normal",
                  );
                  if (r.alert_state === "low") badge.className = "danger";
                  else if (r.alert_state === "high") badge.className = "warn";
                  else badge.className = "neutral";
                  return [
                    r.recorded_at.slice(0, 16).replace("T", " "),
                    r.slot_label || "—",
                    `${r.raw_value} ${r.raw_unit}`,
                    `${r.canonical_value} ${r.canonical_unit}`,
                    badge,
                    r.note || "—",
                  ];
                }),
                "No readings recorded yet for this series.",
              ),
            ),
          );
        } else {
          const empty = section(
            node("p", "Create a telemetry series above to track recurring temperature, soil, barometric, or dimensional logs."),
          );
          empty.querySelector("p")!.className = "empty-note";
          body.append(empty);
        }
      }

      root.replaceChildren(header, nav, errorBanner, body);
    }

    render();
    void load();

    return {
      update(nextCtx) {
        const reload = nextCtx.projectId !== ctx.projectId || nextCtx.orgId !== ctx.orgId;
        ctx = nextCtx;
        if (reload) {
          selectedSeriesId = "";
          tabInitialized = false;
          void load();
        } else {
          render();
        }
      },
      unmount() {
        destroyed = true;
        root.replaceChildren();
      },
    };
  },
};

export default page;
