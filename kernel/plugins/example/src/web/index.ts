import {
  mountInShadowDom,
  type DomWidgetDefinition,
  type ExtendedWidgetContext,
} from "@airalogy/plugin-sdk-web";

export interface PhReadingValue {
  type_uri: "acme.example/ph-reading";
  ph: number;
  temp_c: number;
  calibrated: boolean;
}

const PH_CSS = `
  :host {
    display: inline-block;
    max-width: 100%;
    font: 13px/1.45 "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    color: #18181b;
  }
  .ph-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid rgba(4, 120, 87, 0.24);
    background: #ecfdf5;
    color: #065f46;
    font-weight: 600;
    font-size: 12.5px;
    font-variant-numeric: tabular-nums;
  }
  .ph-badge.uncal {
    border-color: rgba(180, 83, 9, 0.25);
    background: #fffbeb;
    color: #92400e;
  }
  .ph-editor {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 9px;
    border: 1px solid rgba(24, 24, 27, 0.14);
    background: #fcfbf9;
  }
  label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    font-weight: 600;
    color: #3f3f46;
  }
  input[type=number] {
    width: 78px;
    height: 32px;
    padding: 0 8px;
    border-radius: 6px;
    border: 1px solid rgba(24, 24, 27, 0.2);
    background: #ffffff;
    font: 600 13px ui-monospace, SFMono-Regular, Menlo, monospace;
    color: #18181b;
  }
  input[type=number]:focus {
    outline: none;
    border-color: #18181b;
    box-shadow: 0 0 0 3px rgba(24, 24, 27, 0.08);
  }
  .cal-toggle {
    padding: 4px 9px;
    border-radius: 7px;
    border: 1px solid rgba(24, 24, 27, 0.14);
    background: #ffffff;
    cursor: pointer;
  }
  .cal-toggle input {
    accent-color: #059669;
    margin: 0;
  }
  .spec-hint {
    font-size: 11.5px;
    color: #71717a;
    margin-left: auto;
  }
  .spec-hint.out {
    color: #b91c1c;
    font-weight: 600;
  }
`;

export const phReadingWidget: DomWidgetDefinition<PhReadingValue> = {
  typeUri: "acme.example/ph-reading",
  modes: ["editor", "compact", "readonly", "diff"],
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    const { mountPoint: root, shadowRoot } = mountInShadowDom(container, PH_CSS, () => {});
    let ctx = initialCtx;
    let phInput: HTMLInputElement | null = null;
    let tempInput: HTMLInputElement | null = null;
    let calInput: HTMLInputElement | null = null;
    let hintEl: HTMLElement | null = null;
    let currentShape = "";

    const resolveVal = (c: ExtendedWidgetContext<PhReadingValue>): PhReadingValue =>
      c.value ?? {
        type_uri: "acme.example/ph-reading",
        ph: 7.4,
        temp_c: 25.0,
        calibrated: true,
      };

    const updateSpecHint = (val: PhReadingValue) => {
      if (!hintEl) return;
      const min = ctx.params?.min_ph !== undefined ? Number(ctx.params.min_ph) : null;
      const max = ctx.params?.max_ph !== undefined ? Number(ctx.params.max_ph) : null;
      const outOfRange = (min !== null && val.ph < min) || (max !== null && val.ph > max);
      if (outOfRange) {
        hintEl.className = "spec-hint out";
        hintEl.textContent = `Out of range (${min ?? 0}–${max ?? 14})`;
      } else if (min !== null || max !== null) {
        hintEl.className = "spec-hint";
        hintEl.textContent = `Spec: pH ${min ?? 0}–${max ?? 14}`;
      } else {
        hintEl.className = "spec-hint";
        hintEl.textContent = val.calibrated ? "2-pt calibrated" : "Uncalibrated";
      }
    };

    const render = (nextCtx: ExtendedWidgetContext<PhReadingValue>) => {
      ctx = nextCtx;
      const val = resolveVal(ctx);
      const shape = `${ctx.mode}:${Boolean(ctx.readonly)}`;

      if (shape === "editor:false" && currentShape === shape && phInput && tempInput && calInput) {
        phInput.disabled = ctx.disabled;
        tempInput.disabled = ctx.disabled;
        calInput.disabled = ctx.disabled;
        if (shadowRoot.activeElement !== phInput) phInput.value = String(val.ph);
        if (shadowRoot.activeElement !== tempInput) tempInput.value = String(val.temp_c);
        calInput.checked = Boolean(val.calibrated);
        updateSpecHint(val);
        return;
      }

      currentShape = shape;
      phInput = null;
      tempInput = null;
      calInput = null;
      hintEl = null;
      root.replaceChildren();

      if (ctx.mode === "diff") {
        const wrap = doc.createElement("div");
        wrap.className = "ph-badge";
        const prev = ctx.previousValue;
        wrap.textContent = `pH ${prev?.ph ?? "—"} → ${val.ph} (${val.temp_c}°C)`;
        root.appendChild(wrap);
        return;
      }

      if (ctx.mode === "compact" || ctx.mode === "readonly" || ctx.readonly) {
        const wrap = doc.createElement("div");
        wrap.className = val.calibrated ? "ph-badge" : "ph-badge uncal";
        wrap.textContent = `pH ${val.ph.toFixed(2)} @ ${val.temp_c}°C ${val.calibrated ? "[CAL]" : "[UNCAL]"}`;
        root.appendChild(wrap);
        return;
      }

      const wrap = doc.createElement("div");
      wrap.className = "ph-editor";

      const phLbl = doc.createElement("label");
      phLbl.textContent = "pH";
      const pIn = doc.createElement("input");
      pIn.type = "number";
      pIn.step = "0.01";
      pIn.min = "0";
      pIn.max = "14";
      pIn.value = String(val.ph);
      pIn.disabled = ctx.disabled;
      phLbl.appendChild(pIn);

      const tLbl = doc.createElement("label");
      tLbl.textContent = "Temp (°C)";
      const tIn = doc.createElement("input");
      tIn.type = "number";
      tIn.step = "0.1";
      tIn.value = String(val.temp_c);
      tIn.disabled = ctx.disabled;
      tLbl.appendChild(tIn);

      const cLbl = doc.createElement("label");
      cLbl.className = "cal-toggle";
      const cIn = doc.createElement("input");
      cIn.type = "checkbox";
      cIn.checked = Boolean(val.calibrated);
      cIn.disabled = ctx.disabled;
      const cTxt = doc.createElement("span");
      cTxt.textContent = "Calibrated";
      cLbl.append(cIn, cTxt);

      const hint = doc.createElement("span");
      hint.className = "spec-hint";

      const emit = () => {
        const next: PhReadingValue = {
          type_uri: "acme.example/ph-reading",
          ph: Number(pIn.value || 0),
          temp_c: Number(tIn.value || 25),
          calibrated: cIn.checked,
        };
        updateSpecHint(next);
        ctx.onChange?.(next);
      };

      pIn.addEventListener("input", emit);
      tIn.addEventListener("input", emit);
      cIn.addEventListener("change", emit);

      phInput = pIn;
      tempInput = tIn;
      calInput = cIn;
      hintEl = hint;
      updateSpecHint(val);

      wrap.append(phLbl, tLbl, cLbl, hint);
      root.appendChild(wrap);
    };

    render(initialCtx);
    return {
      update(nextCtx) {
        render(nextCtx as ExtendedWidgetContext<PhReadingValue>);
      },
      unmount() {
        phInput = null;
        tempInput = null;
        calInput = null;
        hintEl = null;
        root.replaceChildren();
      },
    };
  },
};

export default phReadingWidget;
