import {
  AIRALOGY_DESIGN_TOKENS_CSS,
  domEl,
  mountInShadowDom,
  type DomUtilityDefinition,
  type DomWidgetDefinition,
  type ExtendedWidgetContext,
  type UtilityMountContext,
} from "@airalogy/plugin-sdk-web";

export interface TallyBucket {
  key: string;
  label: string;
  count: number;
}

export interface TallyCountsValue {
  type_uri: "airalogy.tally/counts";
  buckets: TallyBucket[];
  ambiguous: number;
  rejected: number;
  total: number;
  unit?: string;
  note?: string;
}

export interface TallyConfig {
  label?: string;
  unit?: string;
  buckets?: string[];
  [key: string]: unknown;
}

const TALLY_CSS = [
  AIRALOGY_DESIGN_TOKENS_CSS,
  ":host{display:block;font:13px/1.4 var(--font-sans,'Inter',-apple-system,BlinkMacSystemFont,sans-serif);color:var(--text-primary,#18181b)}",
  "*,*::before,*::after{box-sizing:border-box}",
  ".tl-wrap{container-type:inline-size;background:var(--bg-surface,#fff);border:1px solid var(--border-subtle,rgba(24,24,27,.1));border-radius:10px;padding:10px 12px;outline:none}",
  ".tl-wrap:focus-visible{border-color:var(--text-primary,#18181b);box-shadow:0 0 0 2px rgba(24,24,27,.1)}",
  ".tl-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding-bottom:8px;border-bottom:1px solid var(--border-subtle,rgba(24,24,27,.09))}",
  ".tl-total{font:700 20px/1.1 var(--font-sans,sans-serif);letter-spacing:-.02em;font-variant-numeric:tabular-nums}",
  ".tl-sub{font:500 11px/1.3 var(--font-mono,ui-monospace,monospace);color:var(--text-muted,#71717a);font-variant-numeric:tabular-nums}",
  ".tl-list{display:flex;flex-direction:column;margin-top:4px}",
  ".tl-row{display:grid;grid-template-columns:22px minmax(0,1fr) auto auto;grid-template-areas:'key lbl cnt btns';align-items:center;gap:6px 8px;padding:7px 4px;border-bottom:1px solid rgba(24,24,27,.055)}",
  ".tl-row:last-child{border-bottom:0}",
  ".tl-row.is-amb{background:var(--warn-soft,#fffbeb);border-left:2px solid var(--warn,#b45309);padding-left:6px;margin-top:4px}",
  ".tl-row.is-rej{background:var(--danger-soft,#fef2f2);border-left:2px solid var(--danger,#b91c1c);padding-left:6px}",
  ".tl-key{grid-area:key;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:4px;background:var(--paper-anodized,#f4f3ef);border:1px solid var(--border-default,rgba(24,24,27,.14));font:600 10.5px/1 var(--font-mono,ui-monospace,monospace);color:var(--text-secondary,#52525b)}",
  ".tl-lbl-wrap{grid-area:lbl;min-width:0;display:flex;flex-direction:column;gap:1px}",
  ".tl-lbl{font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
  ".tl-tag{font-size:10px;line-height:1.25;color:var(--text-muted,#71717a);text-transform:uppercase;letter-spacing:.035em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
  ".tl-cnt{grid-area:cnt;text-align:right;font:650 14px/1.1 var(--font-mono,ui-monospace,monospace);font-variant-numeric:tabular-nums;min-width:48px;white-space:nowrap}",
  ".tl-pct{display:block;font:500 10px/1.2 var(--font-mono,ui-monospace,monospace);color:var(--text-muted,#71717a)}",
  ".tl-btns{grid-area:btns;display:inline-flex;align-items:center;gap:4px;justify-content:flex-end}",
  "@container (max-width:360px){.tl-row{grid-template-columns:20px minmax(0,1fr) auto;grid-template-areas:'key lbl cnt' '. btns btns';gap:5px 7px}.tl-cnt{display:inline-flex;align-items:baseline;gap:5px;min-width:0;font-size:13.5px}.tl-pct{display:inline}.tl-btns{width:100%;justify-content:flex-end}.tl-btn{height:23px;padding:0 8px}}",
  ".tl-btn{height:24px;padding:0 7px;border-radius:6px;border:1px solid var(--border-default,rgba(24,24,27,.15));background:var(--bg-surface,#fff);color:var(--text-primary,#18181b);font:600 11.5px/1 var(--font-sans,sans-serif);cursor:pointer;font-variant-numeric:tabular-nums}",
  ".tl-btn:hover:not(:disabled){background:var(--paper-anodized,#f4f3ef);border-color:var(--border-strong,rgba(24,24,27,.26))}",
  ".tl-btn.primary{background:var(--accent,#18181b);color:#fff;border-color:var(--accent,#18181b)}",
  ".tl-btn.primary:hover:not(:disabled){background:var(--accent-hover,#27272a)}",
  ".tl-btn:disabled{opacity:.45;cursor:not-allowed}",
  ".tl-foot{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin-top:8px;padding-top:8px;border-top:1px solid var(--border-subtle,rgba(24,24,27,.09))}",
  ".tl-add{display:flex;align-items:center;gap:4px;margin-top:6px}",
  ".tl-input{flex:1;min-width:80px;height:26px;padding:0 8px;border-radius:6px;border:1px solid var(--border-default,rgba(24,24,27,.15));background:var(--paper-warm,#fcfbf9);color:var(--text-primary,#18181b);font:400 12px/1 var(--font-sans,sans-serif)}",
  ".tl-compact{display:inline-flex;align-items:center;gap:6px;font:500 12px/1.3 var(--font-mono,ui-monospace,monospace);padding:2px 8px;border-radius:6px;background:var(--paper-anodized,#f4f3ef);border:1px solid var(--border-subtle,rgba(24,24,27,.1));font-variant-numeric:tabular-nums}",
].join("");

function slugKey(label: string): string {
  const s = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  return s || "class";
}

function makeDefaultBuckets(labels?: string[]): TallyBucket[] {
  const clean = (labels ?? [])
    .map((s) => String(s).trim())
    .filter(Boolean)
    .slice(0, 8);
  const src = clean.length > 0 ? clean : ["Class A", "Class B"];
  return src.map((label, idx) => ({ key: `${slugKey(label)}_${idx + 1}`, label, count: 0 }));
}

function computeTotal(buckets: TallyBucket[], ambiguous: number, rejected: number): number {
  return buckets.reduce((a, b) => a + b.count, 0) + ambiguous + rejected;
}

function pct(n: number, total: number): string {
  if (total <= 0) return "0%";
  return `${((n / total) * 100).toFixed(1)}%`;
}

function mountTallySurface(opts: {
  container: HTMLElement;
  initial: TallyCountsValue;
  unit: string;
  readonly: boolean;
  allowAddBucket: boolean;
  onMutate: (next: TallyCountsValue) => void;
  onStamp?: (val: TallyCountsValue) => void;
}): { sync: (next: TallyCountsValue, readonly: boolean) => void; unmount: () => void } {
  const doc = opts.container.ownerDocument;
  let state: TallyCountsValue = {
    type_uri: "airalogy.tally/counts",
    buckets: opts.initial.buckets.map((b) => ({ ...b })),
    ambiguous: opts.initial.ambiguous,
    rejected: opts.initial.rejected,
    total: computeTotal(opts.initial.buckets, opts.initial.ambiguous, opts.initial.rejected),
    unit: opts.unit,
  };
  let readonly = opts.readonly;
  let history: Array<{ target: string; delta: number }> = [];
  let newBucketName = "";
  let hotkeysArmed = false;

  const { mountPoint, cleanup } = mountInShadowDom(opts.container, TALLY_CSS, () => {}, () => {
    doc.removeEventListener("keydown", onKeyDown);
  });

  function applyDelta(target: string, delta: number, recordUndo = true) {
    if (readonly || delta === 0) return;
    let applied = 0;
    if (target === "__amb__") {
      const next = Math.max(0, state.ambiguous + delta);
      applied = next - state.ambiguous;
      state.ambiguous = next;
    } else if (target === "__rej__") {
      const next = Math.max(0, state.rejected + delta);
      applied = next - state.rejected;
      state.rejected = next;
    } else {
      const b = state.buckets.find((x) => x.key === target);
      if (!b) return;
      const next = Math.max(0, b.count + delta);
      applied = next - b.count;
      b.count = next;
    }
    if (applied === 0) return;
    if (recordUndo) {
      history.push({ target, delta: applied });
      if (history.length > 500) history = history.slice(history.length - 500);
    }
    state.total = computeTotal(state.buckets, state.ambiguous, state.rejected);
    opts.onMutate({
      ...state,
      buckets: state.buckets.map((b) => ({ ...b })),
    });
    draw();
  }

  function undo() {
    if (readonly || history.length === 0) return;
    const last = history.pop()!;
    applyDelta(last.target, -last.delta, false);
  }

  function reset() {
    if (readonly) return;
    history = [];
    state.buckets.forEach((b) => {
      b.count = 0;
    });
    state.ambiguous = 0;
    state.rejected = 0;
    state.total = 0;
    opts.onMutate({ ...state, buckets: state.buckets.map((b) => ({ ...b })) });
    draw();
  }

  function onKeyDown(ev: KeyboardEvent) {
    if (readonly || !hotkeysArmed) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const target = ev.composedPath()[0] as HTMLElement | undefined;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
      return;
    }
    if (/^[1-8]$/.test(ev.key)) {
      const idx = Number(ev.key) - 1;
      const b = state.buckets[idx];
      if (b) {
        ev.preventDefault();
        applyDelta(b.key, ev.shiftKey ? 10 : 1);
      }
    } else if (ev.key === "9") {
      ev.preventDefault();
      applyDelta("__amb__", 1);
    } else if (ev.key === "0") {
      ev.preventDefault();
      applyDelta("__rej__", 1);
    } else if (ev.key.toLowerCase() === "z") {
      ev.preventDefault();
      undo();
    }
  }
  doc.addEventListener("keydown", onKeyDown);

  function renderRow(
    keyGlyph: string,
    label: string,
    subTag: string,
    count: number,
    target: string,
    extraClass = "",
  ): HTMLElement {
    const rowEl = domEl(doc, "div", { className: `tl-row ${extraClass}`.trim() });
    const kEl = domEl(doc, "span", { className: "tl-key", text: keyGlyph });
    const lblWrap = domEl(doc, "div", { className: "tl-lbl-wrap" }, [
      domEl(doc, "span", { className: "tl-lbl", text: label, attrs: { title: label } }),
      subTag ? domEl(doc, "span", { className: "tl-tag", text: subTag }) : null,
    ]);
    const cntWrap = domEl(doc, "div", { className: "tl-cnt" }, [
      doc.createTextNode(count.toLocaleString()),
      domEl(doc, "span", { className: "tl-pct", text: pct(count, state.total) }),
    ]);
    const btns = domEl(doc, "div", { className: "tl-btns" });
    if (!readonly) {
      const minus = domEl(doc, "button", { className: "tl-btn", text: "−", attrs: { type: "button", "aria-label": `Decrement ${label}` } });
      minus.disabled = count <= 0;
      minus.onclick = () => applyDelta(target, -1);
      const plus1 = domEl(doc, "button", { className: "tl-btn primary", text: "+1", attrs: { type: "button", "data-tally-inc": target } });
      plus1.onclick = () => applyDelta(target, 1);
      const plus10 = domEl(doc, "button", { className: "tl-btn", text: "+10", attrs: { type: "button" } });
      plus10.onclick = () => applyDelta(target, 10);
      btns.append(minus, plus1, plus10);
    }
    rowEl.append(kEl, lblWrap, cntWrap, btns);
    return rowEl;
  }

  function draw() {
    const unitLabel = state.unit || opts.unit || "items";
    const wrap = domEl(doc, "div", {
      className: "tl-wrap",
      attrs: { tabindex: "0", "data-testid": "tally-counter-widget" },
    });
    const head = domEl(doc, "div", { className: "tl-head" }, [
      domEl(doc, "span", { className: "tl-total", text: `${state.total.toLocaleString()} ${unitLabel}` }),
      domEl(doc, "span", {
        className: "tl-sub",
        text: `${state.ambiguous} hold · ${state.rejected} excl`,
      }),
    ]);

    const list = domEl(doc, "div", { className: "tl-list" });
    state.buckets.forEach((b, idx) => {
      list.append(renderRow(String(idx + 1), b.label, "", b.count, b.key));
    });
    // Two locked mandatory anti-bias buckets (cannot be removed)
    list.append(renderRow("9", "Ambiguous / Hold", "Locked · blind review", state.ambiguous, "__amb__", "is-amb"));
    list.append(renderRow("0", "Rejected / Excluded", "Locked · audit trail", state.rejected, "__rej__", "is-rej"));

    wrap.append(head, list);

    if (!readonly && opts.allowAddBucket && state.buckets.length < 8) {
      const addInput = domEl(doc, "input", {
        className: "tl-input",
        attrs: { type: "text", placeholder: "Add class label…", maxlength: "48" },
      }) as HTMLInputElement;
      addInput.value = newBucketName;
      addInput.oninput = () => {
        newBucketName = addInput.value;
      };
      const addBtn = domEl(doc, "button", { className: "tl-btn", text: "+ Class", attrs: { type: "button" } });
      addBtn.onclick = () => {
        const clean = newBucketName.trim();
        if (!clean) return;
        state.buckets.push({ key: `${slugKey(clean)}_${Date.now().toString(36).slice(-3)}`, label: clean, count: 0 });
        newBucketName = "";
        opts.onMutate({ ...state, buckets: state.buckets.map((b) => ({ ...b })) });
        draw();
      };
      wrap.append(domEl(doc, "div", { className: "tl-add" }, [addInput, addBtn]));
    }

    if (!readonly) {
      const leftBtns = domEl(doc, "div", { className: "tl-btns" });
      const hkBtn = domEl(doc, "button", {
        className: `tl-btn${hotkeysArmed ? " primary" : ""}`,
        text: hotkeysArmed ? "Keys: ON" : "Keys: OFF",
        attrs: { type: "button", title: "Toggle keyboard hotkeys 1–8, 9 (Ambiguous), 0 (Rejected), Z (Undo)" },
      });
      hkBtn.onclick = () => {
        hotkeysArmed = !hotkeysArmed;
        draw();
      };
      const undoBtn = domEl(doc, "button", { className: "tl-btn", text: "Undo", attrs: { type: "button" } });
      undoBtn.disabled = history.length === 0;
      undoBtn.onclick = undo;
      const resetBtn = domEl(doc, "button", { className: "tl-btn", text: "Reset", attrs: { type: "button" } });
      resetBtn.disabled = state.total === 0;
      resetBtn.onclick = reset;
      leftBtns.append(hkBtn, undoBtn, resetBtn);

      const rightBtns = domEl(doc, "div", { className: "tl-btns" });
      if (opts.onStamp) {
        const stampBtn = domEl(doc, "button", {
          className: "tl-btn primary",
          text: "Stamp",
          attrs: { type: "button" },
        });
        stampBtn.disabled = state.total === 0;
        stampBtn.onclick = () => opts.onStamp?.({ ...state, buckets: state.buckets.map((b) => ({ ...b })) });
        rightBtns.append(stampBtn);
      }
      wrap.append(domEl(doc, "div", { className: "tl-foot" }, [leftBtns, rightBtns]));
    }

    mountPoint.replaceChildren(wrap);
  }

  draw();
  return {
    sync(next, nextReadonly) {
      state = {
        ...next,
        buckets: next.buckets.map((b) => ({ ...b })),
        total: computeTotal(next.buckets, next.ambiguous, next.rejected),
      };
      readonly = nextReadonly;
      draw();
    },
    unmount: cleanup,
  };
}

export const tallyCounterUtility: DomUtilityDefinition<TallyConfig> = {
  utilityUri: "airalogy.tally/counter",
  title: "Differential Tally Counter",
  category: "calculation",
  pinnable: true,
  multiInstance: true,
  topbarPillCapable: true,
  mount(container, initialCtx: UtilityMountContext<TallyConfig>) {
    let ctx = initialCtx;
    const unit = ctx.config?.unit || "items";
    let current: TallyCountsValue = {
      type_uri: "airalogy.tally/counts",
      buckets: makeDefaultBuckets(ctx.config?.buckets),
      ambiguous: 0,
      rejected: 0,
      total: 0,
      unit,
    };
    const pushPill = () => {
      ctx.onPillUpdate?.({
        label: current.ambiguous > 0 ? `${current.total.toLocaleString()} · ${current.ambiguous}?` : `${current.total.toLocaleString()}`,
        tone: current.total > 0 ? "running" : "neutral",
      });
    };
    const handle = mountTallySurface({
      container,
      initial: current,
      unit,
      readonly: false,
      allowAddBucket: true,
      onMutate(next) {
        current = next;
        pushPill();
      },
      onStamp: ctx.onStampTelemetry
        ? (val) => {
            const summary = [
              ...val.buckets.map((b) => `${b.label}=${b.count}`),
              `ambiguous=${val.ambiguous}`,
              `rejected=${val.rejected}`,
            ].join(", ");
            ctx.onStampTelemetry?.({
              label: `${ctx.title} (${val.total} ${unit}: ${summary})`,
              payload: val as unknown as Record<string, unknown>,
            });
          }
        : undefined,
    });
    pushPill();
    return {
      update(nextCtx) {
        ctx = nextCtx;
        pushPill();
      },
      unmount: handle.unmount,
    };
  },
};

function normalizeWidgetValue(raw: unknown, params?: TallyConfig): TallyCountsValue {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const buckets = Array.isArray(obj.buckets)
      ? (obj.buckets as Array<Record<string, unknown>>)
          .filter((b) => b && typeof b === "object")
          .map((b, idx) => ({
            key: String(b.key || `c_${idx + 1}`),
            label: String(b.label || `Class ${idx + 1}`),
            count: Math.max(0, Math.floor(Number(b.count ?? 0))),
          }))
      : makeDefaultBuckets(params?.buckets);
    const ambiguous = Math.max(0, Math.floor(Number(obj.ambiguous ?? 0)));
    const rejected = Math.max(0, Math.floor(Number(obj.rejected ?? 0)));
    return {
      type_uri: "airalogy.tally/counts",
      buckets: buckets.length > 0 ? buckets : makeDefaultBuckets(params?.buckets),
      ambiguous,
      rejected,
      total: computeTotal(buckets, ambiguous, rejected),
      unit: typeof obj.unit === "string" && obj.unit ? obj.unit : params?.unit || "items",
    };
  }
  return {
    type_uri: "airalogy.tally/counts",
    buckets: makeDefaultBuckets(params?.buckets),
    ambiguous: 0,
    rejected: 0,
    total: 0,
    unit: params?.unit || "items",
  };
}

export const tallyCountsWidget: DomWidgetDefinition<TallyCountsValue, TallyConfig> = {
  typeUri: "airalogy.tally/counts",
  modes: ["editor", "compact", "readonly", "diff"],
  density: "compact",
  supportedDensities: ["cell", "inline", "panel"],
  mount(container, initialCtx: ExtendedWidgetContext<TallyCountsValue, TallyConfig>) {
    let ctx = initialCtx;
    const isCompact = ctx.mode === "compact" || ctx.density === "cell" || ctx.mode === "diff";
    if (isCompact) {
      const { mountPoint, cleanup } = mountInShadowDom(container, TALLY_CSS, () => {});
      const drawCompact = () => {
        const val = normalizeWidgetValue(ctx.value, ctx.params);
        const text =
          ctx.mode === "diff"
            ? `${normalizeWidgetValue(ctx.previousValue, ctx.params).total} → ${val.total} (${val.ambiguous}? / ${val.rejected}×)`
            : `${val.total} · ${val.ambiguous}? · ${val.rejected}×`;
        mountPoint.replaceChildren(domEl(container.ownerDocument, "span", { className: "tl-compact", text }));
      };
      drawCompact();
      return {
        update(next) {
          ctx = next;
          drawCompact();
        },
        unmount: cleanup,
      };
    }

    const handle = mountTallySurface({
      container,
      initial: normalizeWidgetValue(ctx.value, ctx.params),
      unit: ctx.params?.unit || "items",
      readonly: ctx.mode === "readonly" || Boolean(ctx.readonly),
      allowAddBucket: false,
      onMutate(next) {
        ctx.onChange?.(next);
      },
    });
    return {
      update(next) {
        ctx = next;
        handle.sync(normalizeWidgetValue(next.value, next.params), next.mode === "readonly" || Boolean(next.readonly));
      },
      unmount: handle.unmount,
    };
  },
};

export const utilities: DomUtilityDefinition[] = [tallyCounterUtility];
export default tallyCountsWidget;
