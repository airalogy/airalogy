import { domEl as h, type DomPageDefinition, type PluginPageContext } from "@airalogy/plugin-sdk-web";

type CalibrationItem = {
  calibration_id: string;
  meter_serial: string;
  slope_percent: number;
  logged_at: string;
};

export const page: DomPageDefinition = {
  contract: "dom-mount-v1",
  routePath: "/projects/:projectId/acme-ph",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    let ctx: PluginPageContext = initialCtx;
    let destroyed = false;
    let saving = false;
    let showForm = false;
    let calibrations: CalibrationItem[] = [];
    let draftSerial = "ACME-PH-9000";
    let draftSlope = 99.4;

    async function load() {
      if (!ctx.projectId) {
        calibrations = [];
        render();
        return;
      }
      try {
        const res = await ctx.invokeCommand<{ items: CalibrationItem[] }>("acme.example.list_calibrations", {
          project_id: ctx.projectId,
        });
        if (destroyed) return;
        calibrations = res.result?.items ?? [];
      } catch (err) {
        ctx.notify("error", err instanceof Error ? err.message : String(err));
      } finally {
        if (!destroyed) render();
      }
    }

    async function logCalibration() {
      if (!draftSerial.trim()) {
        ctx.notify("error", "Meter serial is required.");
        return;
      }
      saving = true;
      render();
      try {
        await ctx.invokeCommand("acme.example.log_calibration", {
          request_key: `web_cal_${Date.now()}`,
          project_id: ctx.projectId,
          meter_serial: draftSerial.trim(),
          slope_percent: Number(draftSlope),
        });
        ctx.notify("success", "Logged pH meter calibration.");
        showForm = false;
        ctx.emitChanged();
        await load();
      } catch (err) {
        ctx.notify("error", err instanceof Error ? err.message : String(err));
      } finally {
        saving = false;
        if (!destroyed) render();
      }
    }

    function render() {
      container.textContent = "";
      const root = h(doc, "div", { attrs: { "data-testid": "domain-acme-ph-view" } });

      const toggleBtn = h(doc, "button", {
        className: "btn btn-primary",
        text: showForm ? "Cancel" : "+ Log Calibration",
        attrs: { type: "button", "data-testid": "new-cal-btn", "data-follow-ref": "control:calibration", "data-follow-label": "Log calibration" },
      });
      toggleBtn.addEventListener("click", () => {
        showForm = !showForm;
        render();
      });

      root.appendChild(
        h(doc, "div", { className: "page-header" }, [
          h(doc, "div", {}, [
            h(doc, "h1", { className: "editorial-title", text: "Acme pH Calibrations" }),
            h(doc, "p", {
              text: "2-point buffer calibration logs and Nernst electrode slope verification (95–105% spec).",
            }),
          ]),
          toggleBtn,
        ]),
      );

      if (showForm) {
        const serialInput = h(doc, "input", {
          className: "input",
          attrs: { type: "text", "data-testid": "cal-serial-input", "data-follow-ref": "field:serial", "data-follow-label": "Meter serial" },
        });
        serialInput.value = draftSerial;
        serialInput.addEventListener("input", () => {
          draftSerial = serialInput.value;
        });

        const slopeInput = h(doc, "input", {
          className: "input",
          attrs: {
            type: "number",
            step: "0.1",
            min: "85",
            max: "115",
            "data-testid": "cal-slope-input", "data-follow-ref": "field:slope", "data-follow-label": "Nernst slope (%)",
          },
        });
        slopeInput.value = String(draftSlope);
        slopeInput.addEventListener("input", () => {
          draftSlope = Number(slopeInput.value);
        });

        const saveBtn = h(doc, "button", {
          className: "btn btn-primary",
          text: saving ? "Saving…" : "Record Calibration",
          attrs: { type: "button", "data-testid": "save-cal-btn" },
        });
        saveBtn.disabled = saving;
        saveBtn.addEventListener("click", () => void logCalibration());

        root.appendChild(
          h(doc, "section", { className: "card", style: "margin-bottom: 16px" }, [
            h(doc, "h3", { text: "Log 2-Point Buffer Calibration" }),
            h(doc, "div", { className: "grid-2" }, [
              h(doc, "label", { className: "field-row" }, [
                h(doc, "span", { className: "field-label", text: "Meter Serial *" }),
                serialInput,
              ]),
              h(doc, "label", { className: "field-row" }, [
                h(doc, "span", { className: "field-label", text: "Nernst Slope (%) [85–115] *" }),
                slopeInput,
              ]),
            ]),
            saveBtn,
          ]),
        );
      }

      if (calibrations.length === 0) {
        root.appendChild(
          h(doc, "div", { className: "empty-state" }, [
            h(doc, "h3", { text: "No pH meter calibrations logged yet" }),
            h(doc, "p", { text: "Log a buffer calibration to verify isolated third-party plugin storage." }),
          ]),
        );
      } else {
        const tbody = h(doc, "tbody");
        for (const c of calibrations) {
          const inSpec = c.slope_percent >= 95 && c.slope_percent <= 105;
          tbody.appendChild(
            h(doc, "tr", {}, [
              h(doc, "td", { className: "mono", text: c.calibration_id }),
              h(doc, "td", {}, [h(doc, "strong", { text: c.meter_serial })]),
              h(doc, "td", { className: "mono", text: `${c.slope_percent}%` }),
              h(doc, "td", {}, [
                h(doc, "span", {
                  className: `badge ${inSpec ? "badge-success" : "badge-warn"}`,
                  text: inSpec ? "In Spec (95–105%)" : "Check Electrode",
                }),
              ]),
              h(doc, "td", {
                className: "mono muted",
                text: `${String(c.logged_at).slice(0, 19).replace("T", " ")}Z`,
              }),
            ]),
          );
        }
        root.appendChild(
          h(doc, "div", { className: "data-table-wrap" }, [
            h(doc, "table", { className: "data-table" }, [
              h(doc, "thead", {}, [
                h(doc, "tr", {}, [
                  h(doc, "th", { text: "Calibration ID" }),
                  h(doc, "th", { text: "Meter Serial" }),
                  h(doc, "th", { text: "Slope %" }),
                  h(doc, "th", { text: "Status" }),
                  h(doc, "th", { text: "Logged At" }),
                ]),
              ]),
              tbody,
            ]),
          ]),
        );
      }

      container.appendChild(root);
    }

    render();
    void load();

    return {
      update(nextCtx) {
        const reload = nextCtx.projectId !== ctx.projectId;
        ctx = nextCtx;
        if (reload) void load();
      },
      unmount() {
        destroyed = true;
        container.textContent = "";
      },
    };
  },
};

export default page;
