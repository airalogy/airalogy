import {
  AIRALOGY_DESIGN_TOKENS_CSS,
  bindAdaptiveInputSizing,
  domEl,
  mountInShadowDom,
  type DomUtilityDefinition,
  type DomWidgetDefinition,
  type ExtendedWidgetContext,
} from "@airalogy/plugin-sdk-web";
import { canonicalUnitKey, formatUnitDisplay } from "../units.js";

export interface MeasurementReadingValue {
  type_uri: string;
  value: number;
  unit: string;
  temp_c?: number | null;
  calibrated: boolean;
  instrument_id?: string | null;
}

export interface MeasurementReadingParams {
  quantity?: string;
  unit?: string;
  min?: number;
  max?: number;
  require_temp_c?: boolean;
  require_calibrated?: boolean;
  instrument_kind?: string;
}

const CSS = `
:host{display:block;font:13.5px/1.45 "Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#18181b}
*,*::before,*::after{box-sizing:border-box}
.m-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.m-input{height:34px;padding:0 9px;border-radius:8px;border:1px solid rgba(24,24,27,.16);background:#fff;color:#18181b;font:13px/1.4 "JetBrains Mono",ui-monospace,monospace;min-width:0}
.m-input:focus{outline:none;border-color:#18181b;box-shadow:0 0 0 3px rgba(24,24,27,.08)}
.m-unit{padding:4px 9px;border-radius:7px;background:#f4f3ef;border:1px solid rgba(24,24,27,.1);font:600 12px/1.3 "JetBrains Mono",ui-monospace,monospace;color:#3f3f46}
.m-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;background:#f4f3ef;border:1px solid rgba(24,24,27,.1);font:12.5px/1.4 "JetBrains Mono",ui-monospace,monospace}
.m-cal{display:inline-flex;align-items:center;gap:5px;height:34px;padding:0 10px;border-radius:8px;border:1px solid rgba(24,24,27,.14);background:#fcfbf9;font-size:12px;font-weight:560;cursor:pointer}
.m-cal input{margin:0;accent-color:#047857}
.m-badge{font-size:11px;font-weight:600;padding:2px 7px;border-radius:999px;background:#ecfdf5;color:#047857}
.m-badge.uncal{background:#fffbeb;color:#b45309}
`;

function fmt(val: MeasurementReadingValue | null | undefined): string {
  if (!val || typeof val !== "object" || typeof val.value !== "number") return "—";
  const temp = typeof val.temp_c === "number" ? ` @ ${val.temp_c}°C` : "";
  const cal = val.calibrated ? "CAL" : "UNCAL";
  const unitLabel = formatUnitDisplay(val.unit) || val.unit;
  return `${val.value} ${unitLabel}${temp} [${cal}]`;
}

export const widget: DomWidgetDefinition<MeasurementReadingValue | null, MeasurementReadingParams> = {
  typeUri: "airalogy.measure/reading",
  modes: ["editor", "compact", "readonly", "diff"],
  density: "compact",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    let latest = initialCtx;
    const { mountPoint, cleanup } = mountInShadowDom(container, CSS, () => {});

    const render = (ctx: ExtendedWidgetContext<MeasurementReadingValue | null, MeasurementReadingParams>) => {
      latest = ctx;
      const params = ctx.params ?? {};
      const val = ctx.value;

      if (ctx.mode === "diff") {
        mountPoint.replaceChildren(
          domEl(doc, "span", {
            className: "m-pill",
            text: `${fmt(ctx.previousValue)} → ${fmt(val)}`,
          }),
        );
        return;
      }

      if (ctx.mode === "readonly" || ctx.readonly) {
        const pill = domEl(doc, "span", { className: "m-pill", text: fmt(val) });
        mountPoint.replaceChildren(pill);
        return;
      }

      const pinnedUnit = typeof params.unit === "string" && params.unit.trim() ? params.unit.trim() : "";
      const numIn = domEl(doc, "input", {
        className: "m-input",
        attrs: {
          type: "number",
          step: "any",
          placeholder: params.quantity ? `${params.quantity}` : "Value",
          ...(params.min !== undefined ? { min: String(params.min) } : {}),
          ...(params.max !== undefined ? { max: String(params.max) } : {}),
        },
      });
      numIn.value = val && typeof val.value === "number" ? String(val.value) : "";
      numIn.disabled = ctx.disabled;
      bindAdaptiveInputSizing(numIn, {
        minCh: ctx.mode === "compact" ? 7 : 9,
        maxCh: 26,
        isNumber: true,
        paddingPx: 20,
      });

      const unitIn = pinnedUnit
        ? null
        : domEl(doc, "input", {
            className: "m-input",
            attrs: { type: "text", placeholder: "Unit" },
          });
      if (unitIn) {
        unitIn.value = val?.unit ? formatUnitDisplay(val.unit) : "";
        unitIn.disabled = ctx.disabled;
        bindAdaptiveInputSizing(unitIn, { minCh: 6, maxCh: 18, paddingPx: 20 });
      }

      const showTemp = Boolean(params.require_temp_c) || (ctx.mode === "editor" && val?.temp_c !== undefined);
      const tempIn = showTemp
        ? domEl(doc, "input", {
            className: "m-input",
            attrs: { type: "number", step: "any", placeholder: "°C", "aria-label": "Temperature C" },
          })
        : null;
      if (tempIn) {
        tempIn.value = val && typeof val.temp_c === "number" ? String(val.temp_c) : "";
        tempIn.disabled = ctx.disabled;
        bindAdaptiveInputSizing(tempIn, { minCh: 6, maxCh: 12, isNumber: true, paddingPx: 20 });
      }

      const calBox = domEl(doc, "input", { attrs: { type: "checkbox" } });
      calBox.checked = val ? Boolean(val.calibrated) : true;
      calBox.disabled = ctx.disabled;

      const emit = () => {
        const rawNum = numIn.value.trim();
        if (rawNum === "") {
          latest.onChange?.(null);
          return;
        }
        const parsed = Number(rawNum);
        if (!Number.isFinite(parsed)) return;
        const rawUnit = pinnedUnit || (unitIn?.value.trim() ?? "") || "unit";
        const unit = canonicalUnitKey(rawUnit) || rawUnit;
        const out: MeasurementReadingValue = {
          type_uri: "airalogy.measure/reading",
          value: parsed,
          unit,
          calibrated: calBox.checked,
        };
        if (tempIn && tempIn.value.trim() !== "") {
          const t = Number(tempIn.value.trim());
          if (Number.isFinite(t)) out.temp_c = t;
        }
        latest.onChange?.(out);
      };

      numIn.addEventListener("change", emit);
      unitIn?.addEventListener("change", emit);
      tempIn?.addEventListener("change", emit);
      calBox.addEventListener("change", emit);

      const pinnedDisplay = pinnedUnit ? formatUnitDisplay(pinnedUnit) : "";
      const pinnedCanon = pinnedUnit ? canonicalUnitKey(pinnedUnit) : "";
      const parts: Array<Node | string | null> = [
        numIn,
        pinnedUnit
          ? domEl(doc, "span", {
              className: "m-unit",
              text: pinnedDisplay,
              ...(pinnedCanon && pinnedCanon !== pinnedDisplay
                ? { attrs: { title: `Canonical unit: ${pinnedCanon}` } }
                : {}),
            })
          : unitIn,
        tempIn,
        ctx.mode === "compact"
          ? domEl(doc, "span", {
              className: calBox.checked ? "m-badge" : "m-badge uncal",
              text: calBox.checked ? "CAL" : "UNCAL",
            })
          : domEl(doc, "label", { className: "m-cal" }, [calBox, "Calibrated"]),
      ];
      mountPoint.replaceChildren(domEl(doc, "div", { className: "m-row" }, parts));
    };

    render(initialCtx);
    return {
      update(nextCtx) {
        render(nextCtx as ExtendedWidgetContext<MeasurementReadingValue | null, MeasurementReadingParams>);
      },
      unmount: cleanup,
    };
  },
};

const CALC_CSS =
  AIRALOGY_DESIGN_TOKENS_CSS +
  `
:host{display:block;font:13px/1.45 var(--font-sans);color:var(--text-primary)}
*,*::before,*::after{box-sizing:border-box}
.c-box{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:var(--radius-control);background:var(--bg-surface);border:1px solid var(--border-subtle)}
.c-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
.c-field{display:flex;flex-direction:column;gap:3px}
.c-lbl{font-size:11px;font-weight:560;color:var(--text-secondary)}
.c-in{height:30px;padding:0 8px;border-radius:var(--radius-sm);border:1px solid var(--border-default);background:var(--bg-surface);color:var(--text-primary);font:12.5px/1 var(--font-mono);font-variant-numeric:tabular-nums;width:100%}
.c-in:focus{outline:none;border-color:var(--accent)}
.c-result{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;border-radius:var(--radius-sm);background:var(--paper-anodized);font:600 12.5px/1.3 var(--font-mono);font-variant-numeric:tabular-nums}
.c-seg{display:inline-flex;gap:2px;padding:2px;border-radius:var(--radius-sm);background:var(--paper-anodized)}
.c-seg-btn{height:22px;padding:0 8px;border:0;border-radius:5px;background:transparent;color:var(--text-secondary);font:600 11px/1 var(--font-sans);cursor:pointer}
.c-seg-btn.active{background:var(--bg-surface);color:var(--text-primary);box-shadow:var(--shadow-sm)}
.c-foot{display:flex;align-items:center;justify-content:space-between;gap:6px}
.c-btn{height:26px;padding:0 9px;border-radius:var(--radius-sm);border:1px solid var(--border-default);background:var(--bg-surface);color:var(--text-primary);font:560 11.5px/1 var(--font-sans);cursor:pointer}
.c-btn:hover{background:var(--paper-anodized)}
`;

export const dilutionCalcUtility: DomUtilityDefinition<{ c1?: number; c2?: number; v2?: number; unit?: "uL" | "mL" }> = {
  utilityUri: "airalogy.measure/dilution-calc",
  title: "Dilution Calculator (C1V1 = C2V2)",
  category: "calculation",
  pinnable: true,
  multiInstance: true,
  topbarPillCapable: true,
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    let ctx = initialCtx;
    let c1 = Number(ctx.config?.c1 ?? 100);
    let c2 = Number(ctx.config?.c2 ?? 10);
    let v2 = Number(ctx.config?.v2 ?? 50);
    let unit: "uL" | "mL" = ctx.config?.unit === "mL" ? "mL" : "uL";

    const { mountPoint, cleanup } = mountInShadowDom(container, CALC_CSS, () => {}, () => {
      ctx.onPillUpdate?.(null);
    });

    const mkField = (label: string, val: number, onSet: (n: number) => void) => {
      const inp = domEl(doc, "input", {
        className: "c-in",
        attrs: { type: "number", step: "any", min: "0", "aria-label": label },
      });
      inp.value = String(val);
      inp.oninput = () => {
        onSet(Number(inp.value) || 0);
        updateResult();
      };
      return domEl(doc, "label", { className: "c-field" }, [
        domEl(doc, "span", { className: "c-lbl", text: label }),
        inp,
      ]);
    };

    const resText = domEl(doc, "span", { text: "" });
    const updateResult = () => {
      const unitLbl = unit === "uL" ? "µL" : "mL";
      if (c1 <= 0 || c2 <= 0 || v2 <= 0) {
        resText.textContent = "Enter positive C1, C2, V2";
        ctx.onPillUpdate?.({ label: "C1V1=C2V2", badge: ctx.title, tone: "neutral" });
        return;
      }
      if (c2 > c1) {
        resText.textContent = "Target C2 exceeds stock C1";
        ctx.onPillUpdate?.({ label: "C2 > C1", badge: ctx.title, tone: "warn" });
        return;
      }
      const v1 = (c2 * v2) / c1;
      const solvent = Math.max(0, v2 - v1);
      const summary = `Stock ${v1.toFixed(2)} ${unitLbl} + Buffer ${solvent.toFixed(2)} ${unitLbl}`;
      resText.textContent = summary;
      ctx.onPillUpdate?.({ label: `${v1.toFixed(1)} + ${solvent.toFixed(1)} ${unitLbl}`, badge: "Dilution", tone: "done" });
      ctx.onConfigChange?.({ c1, c2, v2, unit });
    };

    const segUl = domEl(doc, "button", {
      className: `c-seg-btn${unit === "uL" ? " active" : ""}`,
      text: "µL",
      attrs: { type: "button" },
    });
    const segMl = domEl(doc, "button", {
      className: `c-seg-btn${unit === "mL" ? " active" : ""}`,
      text: "mL",
      attrs: { type: "button" },
    });
    segUl.onclick = () => {
      unit = "uL";
      segUl.classList.add("active");
      segMl.classList.remove("active");
      updateResult();
    };
    segMl.onclick = () => {
      unit = "mL";
      segMl.classList.add("active");
      segUl.classList.remove("active");
      updateResult();
    };

    const grid = domEl(doc, "div", { className: "c-grid" }, [
      mkField("Stock C1", c1, (n) => { c1 = n; }),
      mkField("Target C2", c2, (n) => { c2 = n; }),
      mkField("Final V2", v2, (n) => { v2 = n; }),
    ]);

    const foot = domEl(doc, "div", { className: "c-foot" }, [
      domEl(doc, "div", { className: "c-seg" }, [segUl, segMl]),
    ]);
    if (ctx.onStampTelemetry) {
      const stamp = domEl(doc, "button", { className: "c-btn", text: "Stamp", attrs: { type: "button" } });
      stamp.onclick = () => {
        const v1 = c1 > 0 ? (c2 * v2) / c1 : 0;
        ctx.onStampTelemetry?.({
          label: `Dilution: ${resText.textContent}`,
          payload: { c1, c2, v2, v1: Number(v1.toFixed(4)), solvent: Number(Math.max(0, v2 - v1).toFixed(4)), unit },
        });
      };
      foot.append(stamp);
    }

    const box = domEl(doc, "div", { className: "c-box" }, [
      grid,
      domEl(doc, "div", { className: "c-result" }, [resText]),
      foot,
    ]);
    mountPoint.replaceChildren(box);
    updateResult();

    return {
      update(nextCtx) {
        ctx = nextCtx;
      },
      unmount: cleanup,
    };
  },
};

export const molarityCalcUtility: DomUtilityDefinition<{ mw_g_mol?: number; molarity_mm?: number; volume_ml?: number }> = {
  utilityUri: "airalogy.measure/molarity-calc",
  title: "Molarity & Mass Calculator",
  category: "calculation",
  pinnable: true,
  multiInstance: true,
  topbarPillCapable: true,
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    let ctx = initialCtx;
    let mw = Number(ctx.config?.mw_g_mol ?? 58.44);
    let mM = Number(ctx.config?.molarity_mm ?? 150);
    let volMl = Number(ctx.config?.volume_ml ?? 500);

    const { mountPoint, cleanup } = mountInShadowDom(container, CALC_CSS, () => {}, () => {
      ctx.onPillUpdate?.(null);
    });

    const resText = domEl(doc, "span", { text: "" });
    const updateResult = () => {
      const massG = (mM / 1000) * (volMl / 1000) * mw;
      const massMg = massG * 1000;
      const label = massG >= 1 ? `Weigh ${massG.toFixed(3)} g` : `Weigh ${massMg.toFixed(2)} mg`;
      resText.textContent = `${label} (${mM} mM in ${volMl} mL)`;
      ctx.onPillUpdate?.({ label, badge: "Molarity", tone: "done" });
      ctx.onConfigChange?.({ mw_g_mol: mw, molarity_mm: mM, volume_ml: volMl });
    };

    const mkField = (label: string, val: number, onSet: (n: number) => void) => {
      const inp = domEl(doc, "input", {
        className: "c-in",
        attrs: { type: "number", step: "any", min: "0", "aria-label": label },
      });
      inp.value = String(val);
      inp.oninput = () => {
        onSet(Number(inp.value) || 0);
        updateResult();
      };
      return domEl(doc, "label", { className: "c-field" }, [
        domEl(doc, "span", { className: "c-lbl", text: label }),
        inp,
      ]);
    };

    const grid = domEl(doc, "div", { className: "c-grid" }, [
      mkField("MW (g/mol)", mw, (n) => { mw = n; }),
      mkField("Conc (mM)", mM, (n) => { mM = n; }),
      mkField("Vol (mL)", volMl, (n) => { volMl = n; }),
    ]);

    const box = domEl(doc, "div", { className: "c-box" }, [
      grid,
      domEl(doc, "div", { className: "c-result" }, [resText]),
    ]);
    mountPoint.replaceChildren(box);
    updateResult();

    return {
      update(nextCtx) {
        ctx = nextCtx;
      },
      unmount: cleanup,
    };
  },
};

export const utilities: DomUtilityDefinition[] = [dilutionCalcUtility, molarityCalcUtility];

export default widget;
