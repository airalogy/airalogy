import {
  AIRALOGY_DESIGN_TOKENS_CSS,
  domEl,
  mountInShadowDom,
  type DomUtilityDefinition,
  type DomWidgetDefinition,
  type ExtendedWidgetContext,
  type UtilityMountContext,
} from "@airalogy/plugin-sdk-web";

export interface CountdownTimerValue {
  type_uri: "airalogy.timer/countdown";
  target_seconds: number;
  elapsed_seconds: number;
  started_at?: string | null;
  completed_at?: string | null;
}

export interface CountdownTimerParams {
  default_target_seconds?: number;
  min_seconds?: number;
  max_seconds?: number;
  allow_overrun?: boolean;
}

function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

const TIMER_CSS = `
  .timer-box {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid #e7e5e4;
    background: #fafaf9;
    color: #1c1917;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 13px;
  }
  .timer-box.running { border-color: #d97706; background: #fffbeb; }
  .timer-box.done { border-color: #16a34a; background: #f0fdf4; }
  .timer-readout {
    display: inline-flex;
    align-items: baseline;
    gap: 8px;
    font-variant-numeric: tabular-nums;
  }
  .timer-clock {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-weight: 700;
    font-size: 16px;
  }
  .timer-meta { font-size: 12px; color: #57534e; }
  .timer-actions { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .timer-btn {
    padding: 4px 10px;
    border-radius: 7px;
    border: 1px solid #d6d3d1;
    background: #ffffff;
    color: #1c1917;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }
  .timer-btn.primary { background: #1c1917; border-color: #1c1917; color: #ffffff; }
  .timer-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .timer-input {
    width: 72px;
    padding: 3px 6px;
    border-radius: 6px;
    border: 1px solid #d6d3d1;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
  }
  .timer-compact {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    padding: 2px 8px;
    border-radius: 6px;
    border: 1px solid #d6d3d1;
    background: #f5f5f4;
  }
  .timer-diff {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    padding: 6px 10px;
    border-radius: 8px;
    background: #f5f5f4;
    border: 1px solid #e7e5e4;
  }
`;

export const countdownTimerWidget: DomWidgetDefinition<CountdownTimerValue, CountdownTimerParams> = {
  typeUri: "airalogy.timer/countdown",
  modes: ["editor", "compact", "readonly", "diff"],
  mount(container, initialCtx) {
    let latestCtx = initialCtx;
    let running = false;
    let intervalId: ReturnType<typeof setInterval> | null = null;

    const resolveValue = (ctx: ExtendedWidgetContext<CountdownTimerValue, CountdownTimerParams>): CountdownTimerValue => {
      const defaultTarget = Math.max(1, Number(ctx.params?.default_target_seconds ?? 60));
      const raw = ctx.value;
      if (raw && typeof raw === "object") {
        return {
          type_uri: "airalogy.timer/countdown",
          target_seconds: Math.max(1, Math.floor(Number(raw.target_seconds ?? defaultTarget))),
          elapsed_seconds: Math.max(0, Math.floor(Number(raw.elapsed_seconds ?? 0))),
          started_at: raw.started_at ?? null,
          completed_at: raw.completed_at ?? null,
        };
      }
      return {
        type_uri: "airalogy.timer/countdown",
        target_seconds: defaultTarget,
        elapsed_seconds: 0,
        started_at: null,
        completed_at: null,
      };
    };

    const stopTicker = () => {
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
      running = false;
    };

    const emitValue = (next: CountdownTimerValue) => {
      latestCtx = { ...latestCtx, value: next };
      latestCtx.onChange?.(next);
      render(latestCtx);
    };

    const render = (ctx: ExtendedWidgetContext<CountdownTimerValue, CountdownTimerParams>) => {
      latestCtx = ctx;
      const val = resolveValue(ctx);
      mountInShadowDom(container, TIMER_CSS, (root) => {
        const doc = container.ownerDocument;

        if (ctx.mode === "diff") {
          const prev = ctx.previousValue;
          const div = doc.createElement("div");
          div.className = "timer-diff";
          const beforeStr = prev ? `${formatDuration(prev.elapsed_seconds)} / ${formatDuration(prev.target_seconds)}` : "—";
          const afterStr = `${formatDuration(val.elapsed_seconds)} / ${formatDuration(val.target_seconds)}`;
          div.textContent = `${beforeStr} → ${afterStr}`;
          root.appendChild(div);
          return;
        }

        if (ctx.mode === "compact") {
          const span = doc.createElement("span");
          span.className = "timer-compact";
          span.textContent = `${formatDuration(val.elapsed_seconds)} / ${formatDuration(val.target_seconds)}`;
          root.appendChild(span);
          return;
        }

        const remaining = Math.max(0, val.target_seconds - val.elapsed_seconds);
        const overrun = Math.max(0, val.elapsed_seconds - val.target_seconds);
        const box = doc.createElement("div");
        box.className = `timer-box${running ? " running" : val.completed_at ? " done" : ""}`;
        box.dataset.testid = "timer-plugin-widget";

        const readout = doc.createElement("div");
        readout.className = "timer-readout";
        const clock = doc.createElement("span");
        clock.className = "timer-clock";
        clock.textContent =
          ctx.mode === "readonly" || ctx.readonly
            ? `${formatDuration(val.elapsed_seconds)} elapsed`
            : overrun > 0
              ? `+${formatDuration(overrun)} overrun`
              : `${formatDuration(remaining)} left`;
        const meta = doc.createElement("span");
        meta.className = "timer-meta";
        const deviation = val.elapsed_seconds - val.target_seconds;
        const devLabel = val.completed_at
          ? ` · sealed (${deviation >= 0 ? `+${deviation}s` : `${deviation}s`} vs target)`
          : "";
        meta.textContent = `target ${formatDuration(val.target_seconds)} · elapsed ${val.elapsed_seconds}s${devLabel}`;
        readout.appendChild(clock);
        readout.appendChild(meta);
        box.appendChild(readout);

        if (ctx.mode !== "readonly" && !ctx.readonly) {
          const actions = doc.createElement("div");
          actions.className = "timer-actions";

          const targetLabel = doc.createElement("span");
          targetLabel.className = "timer-meta";
          targetLabel.textContent = "Target(s):";
          const targetInput = doc.createElement("input");
          targetInput.type = "number";
          targetInput.min = "1";
          targetInput.className = "timer-input";
          targetInput.disabled = ctx.disabled || running;
          targetInput.value = String(val.target_seconds);
          targetInput.addEventListener("change", () => {
            const parsed = Math.max(1, Math.floor(Number(targetInput.value) || val.target_seconds));
            emitValue({ ...val, target_seconds: parsed });
          });

          const startBtn = doc.createElement("button");
          startBtn.type = "button";
          startBtn.className = "timer-btn primary";
          startBtn.disabled = ctx.disabled;
          startBtn.textContent = running ? "Pause" : val.elapsed_seconds > 0 ? "Resume" : "Start";
          startBtn.addEventListener("click", () => {
            if (running) {
              stopTicker();
              render(latestCtx);
              return;
            }
            const cur = resolveValue(latestCtx);
            const startedAt = cur.started_at ?? new Date().toISOString();
            running = true;
            emitValue({ ...cur, started_at: startedAt, completed_at: null });
            intervalId = setInterval(() => {
              const snap = resolveValue(latestCtx);
              emitValue({ ...snap, elapsed_seconds: snap.elapsed_seconds + 1 });
            }, 1000);
          });

          const finishBtn = doc.createElement("button");
          finishBtn.type = "button";
          finishBtn.className = "timer-btn";
          finishBtn.disabled = ctx.disabled;
          finishBtn.textContent = "Seal";
          finishBtn.addEventListener("click", () => {
            stopTicker();
            const cur = resolveValue(latestCtx);
            const nowIso = new Date().toISOString();
            emitValue({
              ...cur,
              started_at: cur.started_at ?? nowIso,
              completed_at: nowIso,
            });
          });

          const resetBtn = doc.createElement("button");
          resetBtn.type = "button";
          resetBtn.className = "timer-btn";
          resetBtn.disabled = ctx.disabled;
          resetBtn.textContent = "Reset";
          resetBtn.addEventListener("click", () => {
            stopTicker();
            const cur = resolveValue(latestCtx);
            emitValue({
              type_uri: "airalogy.timer/countdown",
              target_seconds: cur.target_seconds,
              elapsed_seconds: 0,
              started_at: null,
              completed_at: null,
            });
          });

          actions.appendChild(targetLabel);
          actions.appendChild(targetInput);
          actions.appendChild(startBtn);
          actions.appendChild(finishBtn);
          actions.appendChild(resetBtn);
          box.appendChild(actions);
        }

        root.appendChild(box);
      });
    };

    render(initialCtx);
    return {
      update(nextCtx) {
        render(nextCtx as ExtendedWidgetContext<CountdownTimerValue, CountdownTimerParams>);
      },
      unmount() {
        stopTicker();
        if (container.shadowRoot) container.shadowRoot.textContent = "";
      },
    };
  },
};

export const BENCH_TIMER_CSS =
  AIRALOGY_DESIGN_TOKENS_CSS +
  `
:host{display:block;font:13px/1.45 var(--font-sans);color:var(--text-primary)}
*,*::before,*::after{box-sizing:border-box}
.u-card{display:flex;flex-direction:column;gap:10px;padding:10px 12px;border-radius:var(--radius-control);background:var(--bg-surface);border:1px solid var(--border-subtle)}
.u-card.is-running{border-color:var(--warn);background:var(--warn-soft)}
.u-card.is-done{border-color:var(--success);background:var(--success-soft)}
.u-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.u-clock{font-family:var(--font-mono);font-size:22px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:-0.02em;color:var(--text-primary)}
.u-sub{font-size:11.5px;color:var(--text-muted);font-variant-numeric:tabular-nums}
.u-presets{display:flex;flex-wrap:wrap;gap:4px}
.u-chip{height:24px;padding:0 8px;border-radius:999px;border:1px solid var(--border-default);background:var(--paper-warm);color:var(--text-secondary);font:560 11.5px/1 var(--font-sans);cursor:pointer;font-variant-numeric:tabular-nums}
.u-chip:hover{background:var(--paper-anodized);color:var(--text-primary)}
.u-chip.active{background:var(--accent);border-color:var(--accent);color:#fff}
.u-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.u-input{width:68px;height:30px;padding:0 8px;border-radius:var(--radius-sm);border:1px solid var(--border-default);background:var(--bg-surface);color:var(--text-primary);font:12px/1 var(--font-mono);font-variant-numeric:tabular-nums}
.u-btn{height:30px;padding:0 11px;border-radius:var(--radius-sm);border:1px solid var(--border-default);background:var(--bg-surface);color:var(--text-primary);font:560 12px/1 var(--font-sans);cursor:pointer}
.u-btn:hover{background:var(--paper-anodized)}
.u-btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.u-btn.primary:hover{background:var(--accent-hover)}
.u-btn.accent{background:var(--braun-orange);border-color:var(--braun-orange);color:#fff}
.u-laps{display:flex;flex-direction:column;gap:3px;max-height:96px;overflow-y:auto;padding-top:6px;border-top:1px solid var(--border-subtle);font:11.5px/1.4 var(--font-mono);color:var(--text-secondary);font-variant-numeric:tabular-nums}
.u-lap{display:flex;justify-content:space-between}
`;

export const countdownUtility: DomUtilityDefinition<{ target_seconds?: number; label?: string }> = {
  utilityUri: "airalogy.timer/countdown",
  title: "Countdown Timer",
  category: "timing",
  pinnable: true,
  multiInstance: true,
  topbarPillCapable: true,
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    let ctx: UtilityMountContext<{ target_seconds?: number; label?: string }> = initialCtx;
    let targetSec = Math.max(1, Math.floor(Number(ctx.config?.target_seconds ?? 300)));
    let elapsedSec = 0;
    let running = false;
    let done = false;
    let tickId: ReturnType<typeof setInterval> | null = null;

    const pushPill = () => {
      if (!ctx.onPillUpdate) return;
      const rem = Math.max(0, targetSec - elapsedSec);
      if (!running && elapsedSec === 0) {
        ctx.onPillUpdate({ label: formatDuration(targetSec), badge: ctx.title, tone: "neutral" });
      } else if (done || rem === 0) {
        ctx.onPillUpdate({ label: "00:00 Done", badge: ctx.title, tone: "done" });
      } else {
        ctx.onPillUpdate({ label: formatDuration(rem), badge: ctx.title, tone: running ? "running" : "warn" });
      }
    };

    const stop = () => {
      if (tickId !== null) {
        clearInterval(tickId);
        tickId = null;
      }
      running = false;
    };

    const { mountPoint, cleanup } = mountInShadowDom(container, BENCH_TIMER_CSS, () => {}, () => {
      stop();
      ctx.onPillUpdate?.(null);
    });

    const draw = () => {
      const rem = Math.max(0, targetSec - elapsedSec);
      const card = domEl(doc, "div", {
        className: `u-card${running ? " is-running" : ""}${done ? " is-done" : ""}`,
      });
      const head = domEl(doc, "div", { className: "u-head" }, [
        domEl(doc, "span", { className: "u-clock", text: formatDuration(rem) }),
        domEl(doc, "span", {
          className: "u-sub",
          text: done ? `Completed (${formatDuration(elapsedSec)})` : `Target ${formatDuration(targetSec)}`,
        }),
      ]);

      const presets = domEl(doc, "div", { className: "u-presets" });
      for (const [lbl, sec] of [
        ["1m", 60],
        ["5m", 300],
        ["15m", 900],
        ["30m", 1800],
        ["1h", 3600],
      ] as const) {
        const chip = domEl(doc, "button", {
          className: `u-chip${targetSec === sec ? " active" : ""}`,
          text: lbl,
          attrs: { type: "button" },
        });
        chip.onclick = () => {
          stop();
          targetSec = sec;
          elapsedSec = 0;
          done = false;
          ctx.onConfigChange?.({ ...ctx.config, target_seconds: sec });
          draw();
        };
        presets.append(chip);
      }

      const customMin = domEl(doc, "input", {
        className: "u-input",
        attrs: { type: "number", min: "1", max: "1440", "aria-label": "Minutes" },
      });
      customMin.value = String(Math.max(1, Math.round(targetSec / 60)));
      customMin.onchange = () => {
        const mins = Math.max(1, Math.min(1440, Math.round(Number(customMin.value) || 5)));
        stop();
        targetSec = mins * 60;
        elapsedSec = 0;
        done = false;
        ctx.onConfigChange?.({ ...ctx.config, target_seconds: targetSec });
        draw();
      };

      const startBtn = domEl(doc, "button", {
        className: `u-btn ${running ? "" : "primary"}`,
        text: running ? "Pause" : elapsedSec > 0 && !done ? "Resume" : "Start",
        attrs: { type: "button" },
      });
      startBtn.onclick = () => {
        if (running) {
          stop();
          draw();
          return;
        }
        if (done) {
          elapsedSec = 0;
          done = false;
        }
        running = true;
        tickId = setInterval(() => {
          elapsedSec += 1;
          if (elapsedSec >= targetSec) {
            done = true;
            stop();
          }
          draw();
        }, 1000);
        draw();
      };

      const resetBtn = domEl(doc, "button", {
        className: "u-btn",
        text: "Reset",
        attrs: { type: "button" },
      });
      resetBtn.onclick = () => {
        stop();
        elapsedSec = 0;
        done = false;
        draw();
      };

      const controls = domEl(doc, "div", { className: "u-row" }, [
        startBtn,
        resetBtn,
        customMin,
        domEl(doc, "span", { className: "u-sub", text: "min" }),
      ]);

      if (ctx.onStampTelemetry && elapsedSec > 0) {
        const stampBtn = domEl(doc, "button", {
          className: "u-btn",
          text: "Stamp",
          attrs: { type: "button", title: "Record elapsed duration to optional run telemetry" },
        });
        stampBtn.onclick = () => {
          ctx.onStampTelemetry?.({
            label: `${ctx.title} (${formatDuration(elapsedSec)} / ${formatDuration(targetSec)})`,
            payload: { target_seconds: targetSec, elapsed_seconds: elapsedSec, completed: done },
          });
        };
        controls.append(stampBtn);
      }

      card.append(head, presets, controls);
      mountPoint.replaceChildren(card);
      pushPill();
    };

    draw();
    return {
      update(nextCtx) {
        ctx = nextCtx;
        pushPill();
      },
      unmount: cleanup,
    };
  },
};

export const stopwatchUtility: DomUtilityDefinition<{ label?: string }> = {
  utilityUri: "airalogy.timer/stopwatch",
  title: "Bench Stopwatch",
  category: "timing",
  pinnable: true,
  multiInstance: true,
  topbarPillCapable: true,
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    let ctx = initialCtx;
    let elapsedTenths = 0;
    let running = false;
    let laps: number[] = [];
    let tickId: ReturnType<typeof setInterval> | null = null;

    const fmtTenths = (t: number) => {
      const secs = Math.floor(t / 10);
      const tenths = t % 10;
      return `${formatDuration(secs)}.${tenths}`;
    };

    const pushPill = () => {
      if (!ctx.onPillUpdate) return;
      ctx.onPillUpdate({
        label: formatDuration(Math.floor(elapsedTenths / 10)),
        badge: ctx.title,
        tone: running ? "running" : elapsedTenths > 0 ? "warn" : "neutral",
      });
    };

    const stop = () => {
      if (tickId !== null) {
        clearInterval(tickId);
        tickId = null;
      }
      running = false;
    };

    const { mountPoint, cleanup } = mountInShadowDom(container, BENCH_TIMER_CSS, () => {}, () => {
      stop();
      ctx.onPillUpdate?.(null);
    });

    const draw = () => {
      const card = domEl(doc, "div", { className: `u-card${running ? " is-running" : ""}` });
      const head = domEl(doc, "div", { className: "u-head" }, [
        domEl(doc, "span", { className: "u-clock", text: fmtTenths(elapsedTenths) }),
        domEl(doc, "span", { className: "u-sub", text: `${laps.length} lap(s)` }),
      ]);

      const startBtn = domEl(doc, "button", {
        className: `u-btn ${running ? "" : "primary"}`,
        text: running ? "Pause" : elapsedTenths > 0 ? "Resume" : "Start",
        attrs: { type: "button" },
      });
      startBtn.onclick = () => {
        if (running) {
          stop();
          draw();
          return;
        }
        running = true;
        tickId = setInterval(() => {
          elapsedTenths += 1;
          draw();
        }, 100);
        draw();
      };

      const lapBtn = domEl(doc, "button", {
        className: "u-btn",
        text: "Lap",
        attrs: { type: "button" },
      });
      lapBtn.disabled = elapsedTenths === 0;
      lapBtn.onclick = () => {
        laps = [elapsedTenths, ...laps].slice(0, 12);
        draw();
      };

      const resetBtn = domEl(doc, "button", {
        className: "u-btn",
        text: "Reset",
        attrs: { type: "button" },
      });
      resetBtn.onclick = () => {
        stop();
        elapsedTenths = 0;
        laps = [];
        draw();
      };

      const controls = domEl(doc, "div", { className: "u-row" }, [startBtn, lapBtn, resetBtn]);
      if (ctx.onStampTelemetry && elapsedTenths > 0) {
        const stampBtn = domEl(doc, "button", {
          className: "u-btn",
          text: "Stamp",
          attrs: { type: "button" },
        });
        stampBtn.onclick = () => {
          ctx.onStampTelemetry?.({
            label: `${ctx.title} (${fmtTenths(elapsedTenths)})`,
            payload: { elapsed_seconds: Number((elapsedTenths / 10).toFixed(1)), laps: laps.map((l) => l / 10) },
          });
        };
        controls.append(stampBtn);
      }

      card.append(head, controls);
      if (laps.length > 0) {
        const lapList = domEl(doc, "div", { className: "u-laps" });
        laps.forEach((l, idx) => {
          lapList.append(
            domEl(doc, "div", { className: "u-lap" }, [
              domEl(doc, "span", { text: `Lap ${laps.length - idx}` }),
              domEl(doc, "span", { text: fmtTenths(l) }),
            ]),
          );
        });
        card.append(lapList);
      }

      mountPoint.replaceChildren(card);
      pushPill();
    };

    draw();
    return {
      update(nextCtx) {
        ctx = nextCtx;
        pushPill();
      },
      unmount: cleanup,
    };
  },
};

export const utilities: DomUtilityDefinition[] = [countdownUtility, stopwatchUtility];

export default countdownTimerWidget;
