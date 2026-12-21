(function () {
  const root = document.getElementById("plugin-root");
  const host = window.AiralogySandboxHost;
  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "className") node.className = v;
        else if (k === "text") node.textContent = v;
        else node.setAttribute(k, String(v));
      }
    }
    if (children) {
      for (const c of children) {
        if (c) node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
      }
    }
    return node;
  }

  let items = [];
  let errorMsg = "";
  let saving = false;
  let draftSerial = "ACME-PH-9000";
  let draftSlope = "99.4";

  async function load() {
    errorMsg = "";
    try {
      const res = await host.invokeCommand("acme.example.list_calibrations", {});
      items = (res && res.result && Array.isArray(res.result.items)) ? res.result.items : [];
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
    }
    render();
  }

  async function submitCalibration(ev) {
    ev.preventDefault();
    if (saving) return;
    saving = true;
    errorMsg = "";
    render();
    try {
      await host.invokeCommand("acme.example.log_calibration", {
        request_key: "sbx_cal_" + Date.now(),
        meter_serial: draftSerial.trim(),
        slope_percent: Number(draftSlope),
      });
      await load();
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      saving = false;
      render();
    }
  }

  function render() {
    root.textContent = "";
    root.appendChild(el("h1", { text: "Acme pH Calibrations" }));
    root.appendChild(el("p", {
      className: "sub",
      text: "Two-point calibrations · Expected electrode slope 95–105%.",
    }));

    const alertBox = el("div", { className: "alert" + (errorMsg ? " show" : ""), text: errorMsg });
    root.appendChild(alertBox);

    const serialInput = el("input", { type: "text", "data-follow-ref": "field:serial", "data-follow-label": "Meter serial", required: "true", value: draftSerial });
    serialInput.value = draftSerial;
    serialInput.addEventListener("input", () => { draftSerial = serialInput.value; });

    const slopeInput = el("input", { type: "number", "data-follow-ref": "field:slope", "data-follow-label": "Nernst slope (%)", step: "0.1", min: "85", max: "115", required: "true", value: draftSlope });
    slopeInput.value = draftSlope;
    slopeInput.addEventListener("input", () => { draftSlope = slopeInput.value; });

    const submitBtn = el("button", { type: "submit", className: "primary", text: saving ? "Saving…" : "Record Calibration" });
    submitBtn.disabled = saving;

    const form = el("form", { className: "card row" }, [
      el("label", {}, ["Meter Serial *", serialInput]),
      el("label", {}, ["Nernst Slope (%) [85–115] *", slopeInput]),
      submitBtn,
    ]);
    form.addEventListener("submit", submitCalibration);
    root.appendChild(form);

    const wrap = el("div", { className: "table-wrap" });
    if (items.length === 0) {
      wrap.appendChild(el("div", {
        className: "empty",
        text: "No calibrations to display.",
      }));
    } else {
      const tbody = el("tbody");
      for (const c of items) {
        const slopeNum = Number(c.slope_percent);
        const inSpec = slopeNum >= 95 && slopeNum <= 105;
        tbody.appendChild(el("tr", {}, [
          el("td", { className: "mono", text: String(c.calibration_id || "") }),
          el("td", {}, [el("strong", { text: String(c.meter_serial || "") })]),
          el("td", { className: "mono", text: slopeNum + "%" }),
          el("td", {}, [el("span", {
            className: "badge " + (inSpec ? "badge-ok" : "badge-warn"),
            text: inSpec ? "In Spec (95–105%)" : "Check Electrode",
          })]),
          el("td", { className: "mono", text: String(c.logged_at || "").slice(0, 19).replace("T", " ") + "Z" }),
        ]));
      }
      wrap.appendChild(el("table", {}, [
        el("thead", {}, [el("tr", {}, [
          el("th", { text: "Calibration ID" }),
          el("th", { text: "Meter Serial" }),
          el("th", { text: "Slope %" }),
          el("th", { text: "Status" }),
          el("th", { text: "Logged At" }),
        ])]),
        tbody,
      ]));
    }
    root.appendChild(wrap);
    if (typeof host.notifyHeight === "function") host.notifyHeight();
  }

  render();
  load();
})();
