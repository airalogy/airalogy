"""Airalogy 2.0 isolated python-worker for DASGIP fermentation data integration & plotting.

Key 2.0 architectural improvements over v0.6 `assigner.py`:
- ZERO `from airalogy import Airalogy` global HTTP client or ambient bearer token.
- ZERO host database or network access (`network = "none"`).
- Reads ONLY host-staged input FileRef bytes via `runtime.read_artifact_bytes(...)`.
- Emits SHA-256 verified CSV & PNG artifacts via `runtime.write_artifact_bytes(...)`.
- Runs `matplotlib`, `numpy`, and `pandas` strictly inside a lock-hashed `uv` child venv.
"""

from __future__ import annotations

import math
import re
from datetime import datetime, timedelta
from io import BytesIO
from typing import Any

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

SAMPLE_RECORD_FIELDS = (
    "sample_timestamp",
    "sample_time",
    "sample_bacterial_density",
    "sample_conc_glucose",
    "sample_conc_product_a",
    "sample_conc_product_b",
    "sample_conc_product_c",
    "sample_conc_product_d",
    "sample_weight_feed_glucose",
    "sample_note",
)

SAMPLE_RECORD_KEY_INFO: dict[str, dict[str, Any]] = {
    "sample_timestamp": {"target_key_name": "sample_timestamp", "data_type": "datetime"},
    "sample_time": {"target_key_name": "sample_time", "data_type": float},
    "sample_bacterial_density": {"target_key_name": "sample_bacterial_density", "data_type": float},
    "sample_conc_glucose": {"target_key_name": "sample_conc_glucose", "data_type": float},
    "sample_conc_product_a": {"target_key_name": "sample_product_conc_a", "data_type": float},
    "sample_conc_product_b": {"target_key_name": "sample_product_conc_b", "data_type": float},
    "sample_conc_product_c": {"target_key_name": "sample_product_conc_c", "data_type": float},
    "sample_conc_product_d": {"target_key_name": "sample_product_conc_d", "data_type": float},
    "sample_weight_feed_glucose": {"target_key_name": "sample_weight_feed_glucose", "data_type": float},
    "sample_note": {"target_key_name": "sample_note", "data_type": str},
}

SELECT_KEY_INFO_DICT: dict[str, dict[str, dict[str, Any]]] = {
    "DASGIP": {
        "Timestamp": {"target_key_name": "dasgip_timestamp", "data_type": "datetime"},
        "InoculationTime []": {"target_key_name": "dasgip_fermentation_time", "data_type": "h:mm:ss"},
        "DO1.PV [%DO]": {"target_key_name": "dasgip_do_pv", "data_type": float},
        "DO1.SP [%DO]": {"target_key_name": "dasgip_do_sv", "data_type": float},
        "ExternalA1.O2out [%]": {"target_key_name": "dasgip_ex_o2", "data_type": float},
        "ExternalB1.CO2out [%]": {"target_key_name": "dasgip_ex_co2", "data_type": float},
        "F1.PV [sL/h]": {"target_key_name": "dasgip_gas_rate_pv", "data_type": float},
        "F1.SP [sL/h]": {"target_key_name": "dasgip_gas_rate_sv", "data_type": float},
        "FB1.PV [mL/h]": {"target_key_name": "dasgip_base_rate_pv", "data_type": float},
        "FB1.SP [mL/h]": {"target_key_name": "dasgip_base_rate_sv", "data_type": float},
        "FC1.PV [mL/h]": {"target_key_name": "dasgip_glucose_rate_pv", "data_type": float},
        "FC1.SP [mL/h]": {"target_key_name": "dasgip_glucose_rate_sv", "data_type": float},
        "N1.PV [rpm]": {"target_key_name": "dasgip_stir_rate_pv", "data_type": int},
        "N1.SP [rpm]": {"target_key_name": "dasgip_stir_rate_sv", "data_type": int},
        "pH1.PV [pH]": {"target_key_name": "dasgip_ph_pv", "data_type": float},
        "pH1.SP [pH]": {"target_key_name": "dasgip_ph_sv", "data_type": float},
        "T1.PV [癈]": {"target_key_name": "dasgip_temp_pv", "data_type": float},
        "T1.PV [°C]": {"target_key_name": "dasgip_temp_pv", "data_type": float},
        "T1.SP [癈]": {"target_key_name": "dasgip_temp_sv", "data_type": float},
        "T1.SP [°C]": {"target_key_name": "dasgip_temp_sv", "data_type": float},
        "V1.VPV [mL]": {"target_key_name": "dasgip_volume_liquid", "data_type": float},
        "VB1.PV [mL]": {"target_key_name": "dasgip_volume_feed_base", "data_type": float},
        "VC1.PV [mL]": {"target_key_name": "dasgip_volume_feed_glucose", "data_type": float},
    },
    "MASS": {
        "Time&Date": {"target_key_name": "mass_timestamp", "data_type": "datetime"},
        "O2": {"target_key_name": "mass_o2", "data_type": float},
        "CO2": {"target_key_name": "mass_co2", "data_type": float},
    },
    "SAMPLE_RECORD": SAMPLE_RECORD_KEY_INFO,
}

CURVE_SPECS = (
    {
        "assigned_field": "report_growth_curve",
        "file_name": "sample_bacterial_density_curve.png",
        "y_key": "sample_bacterial_density",
        "title": "Growth Curve (OD600)",
        "y_label": "OD600",
        "color": "#047857",
    },
    {
        "assigned_field": "report_temp_curve",
        "file_name": "dasgip_temp_pv_curve.png",
        "y_key": "dasgip_temp_pv",
        "title": "Temperature Control",
        "y_label": "Temperature (°C)",
        "color": "#b45309",
    },
    {
        "assigned_field": "report_ph_curve",
        "file_name": "dasgip_ph_pv_curve.png",
        "y_key": "dasgip_ph_pv",
        "title": "pH Control",
        "y_label": "pH",
        "color": "#2563eb",
    },
    {
        "assigned_field": "report_do_curve",
        "file_name": "dasgip_do_pv_curve.png",
        "y_key": "dasgip_do_pv",
        "title": "Dissolved Oxygen (DO)",
        "y_label": "DO (%)",
        "color": "#0284c7",
    },
    {
        "assigned_field": "report_gas_curve",
        "file_name": "dasgip_gas_rate_pv_curve.png",
        "y_key": "dasgip_gas_rate_pv",
        "title": "Aeration / Gas Flow Rate",
        "y_label": "Gas Rate (L/h)",
        "color": "#4f46e5",
    },
    {
        "assigned_field": "report_stir_curve",
        "file_name": "dasgip_stir_rate_pv_curve.png",
        "y_key": "dasgip_stir_rate_pv",
        "title": "Agitation / Stirring Speed",
        "y_label": "Stirring (rpm)",
        "color": "#7c3aed",
    },
    {
        "assigned_field": "report_product_a_curve",
        "file_name": "sample_product_conc_a_curve.png",
        "y_key": "sample_product_conc_a",
        "title": "Product A Accumulation",
        "y_label": "Product A (g/L)",
        "color": "#c2410c",
    },
    {
        "assigned_field": "report_product_b_curve",
        "file_name": "sample_product_conc_b_curve.png",
        "y_key": "sample_product_conc_b",
        "title": "Intermediate B Profile",
        "y_label": "Product B (g/L)",
        "color": "#d97706",
    },
    {
        "assigned_field": "report_glucose_conc_curve",
        "file_name": "sample_conc_glucose_curve.png",
        "y_key": "sample_conc_glucose",
        "title": "Residual Glucose",
        "y_label": "Glucose (g/L)",
        "color": "#0f766e",
    },
    {
        "assigned_field": "report_glucose_feed_curve",
        "file_name": "dasgip_glucose_rate_sv_curve.png",
        "y_key": "dasgip_glucose_rate_sv",
        "title": "Glucose Feed Rate (SV)",
        "y_label": "Feed Rate (mL/h)",
        "color": "#18181b",
    },
)

OUTPUT_METRICS = (
    ("g1_batch_total_time", "g1_batch_total_time"),
    ("g1_final_titer_a", "g1_final_yield_a"),
    ("g1_final_bacterial_density", "g1_final_bacterial_density"),
    ("g2_total_glucose_consum", "g2_total_glucose_consum"),
    ("g3_conversion_rate", "g3_conversion_rate"),
    ("g4_carbon_recovery", "g4_carbon_recovery"),
)


def _is_nan(value: Any) -> bool:
    if isinstance(value, float):
        return math.isnan(value)
    if isinstance(value, str):
        try:
            return math.isnan(float(value))
        except ValueError:
            return False
    if isinstance(value, (int, bool, type(None))):
        return False
    if isinstance(value, np.ndarray):
        return bool(np.isnan(value).all())
    return False


def _load_csv_bytes(csv_bytes: bytes) -> list[dict[str, Any]]:
    df = pd.read_csv(BytesIO(csv_bytes))
    return df.to_dict(orient="records")


def _preprocess_dasgip(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    pattern = re.compile(r"([2-8])(\.)")
    return [{pattern.sub(r"1\g<2>", str(k)): v for k, v in row.items()} for row in rows]


def _normalize_kv(key: str, value: Any, source: str) -> tuple[str, Any]:
    val = None if _is_nan(value) else value
    spec = SELECT_KEY_INFO_DICT[source][key]
    target_key = spec["target_key_name"]
    data_type = spec["data_type"]

    if data_type == "datetime" and isinstance(val, str):
        dt_val = val.strip()
        if len(dt_val) > 5 and dt_val[2] == dt_val[5] == ".":
            dt_val = dt_val[3:6] + dt_val[0:3] + dt_val[6:]
        try:
            parsed = pd.to_datetime(dt_val)
            if parsed.tzinfo is not None:
                parsed = parsed.tz_localize(None)
            return target_key, parsed.isoformat()
        except (TypeError, ValueError):
            return target_key, val
    if data_type == "h:mm:ss" and isinstance(val, str):
        try:
            total_seconds = pd.to_timedelta(val).total_seconds()
            hours = int(total_seconds // 3600)
            minutes = int((total_seconds % 3600) // 60)
            seconds = int(total_seconds % 60)
            return target_key, f"{hours}:{minutes}:{seconds}"
        except (TypeError, ValueError):
            return target_key, val
    return target_key, val


def _merge_sources(
    dasgip_bytes: bytes,
    mass_bytes: bytes,
    sample_records: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    merged: list[dict[str, Any]] = []

    if dasgip_bytes:
        for row in _preprocess_dasgip(_load_csv_bytes(dasgip_bytes)):
            out: dict[str, Any] = {}
            for k, v in row.items():
                if k in SELECT_KEY_INFO_DICT["DASGIP"]:
                    tk, tv = _normalize_kv(k, v, "DASGIP")
                    out[tk] = tv
            out["DASGIP"] = True
            out["Time"] = out.get("dasgip_timestamp")
            merged.append(out)

    if mass_bytes:
        for row in _load_csv_bytes(mass_bytes):
            out = {}
            for k, v in row.items():
                if k in SELECT_KEY_INFO_DICT["MASS"]:
                    tk, tv = _normalize_kv(k, v, "MASS")
                    out[tk] = tv
            out["MASS"] = True
            out["Time"] = out.get("mass_timestamp")
            merged.append(out)

    for row in sample_records:
        out = {}
        for field_name in SAMPLE_RECORD_FIELDS:
            if field_name in row:
                tk, tv = _normalize_kv(field_name, row.get(field_name), "SAMPLE_RECORD")
                out[tk] = tv
        out["SAMPLE_RECORD"] = True
        out["Time"] = out.get("sample_timestamp")
        merged.append(out)

    cleaned = [item for item in merged if item.get("Time") is not None]
    cleaned.sort(key=lambda item: str(item["Time"]))
    return cleaned


def _last_non_null(datas: list[dict[str, Any]], key: str) -> float | None:
    for item in reversed(datas):
        v = item.get(key)
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            return float(v)
    return None


def _compute_metrics(
    datas: list[dict[str, Any]],
    *,
    record_conc_medium_glucose: float,
    record_conc_feed_glucose: float,
    record_initial_volume_broth: float,
    record_final_volume_broth: float,
) -> dict[str, float]:
    g1_batch_total_time = _last_non_null(datas, "sample_time")
    g1_final_yield_a = _last_non_null(datas, "sample_product_conc_a")
    g1_final_yield_b = _last_non_null(datas, "sample_product_conc_b")
    g1_final_bacterial_density = _last_non_null(datas, "sample_bacterial_density")
    g1_conc_final_glucose = _last_non_null(datas, "sample_conc_glucose")

    start_weight = next(
        (
            float(d["sample_weight_feed_glucose"])
            for d in datas
            if isinstance(d.get("sample_weight_feed_glucose"), (int, float))
        ),
        None,
    )
    end_weight = _last_non_null(datas, "sample_weight_feed_glucose")
    g1_weight_feed_glucose = (
        (start_weight - end_weight) if (start_weight is not None and end_weight is not None) else None
    )

    if None in (
        g1_batch_total_time,
        g1_final_yield_a,
        g1_final_yield_b,
        g1_final_bacterial_density,
        g1_conc_final_glucose,
        g1_weight_feed_glucose,
    ):
        raise ValueError("Incomplete sample_record measurements: cannot compute fermentation KPIs.")

    assert g1_batch_total_time is not None
    assert g1_final_yield_a is not None
    assert g1_final_yield_b is not None
    assert g1_final_bacterial_density is not None
    assert g1_conc_final_glucose is not None
    assert g1_weight_feed_glucose is not None

    g2_total_glucose_consum = (
        record_conc_medium_glucose * record_initial_volume_broth
        + record_conc_feed_glucose * g1_weight_feed_glucose
        - g1_conc_final_glucose * record_final_volume_broth
    ) / 1000.0
    if g2_total_glucose_consum <= 0:
        raise ValueError(f"Non-positive total glucose consumption computed: {g2_total_glucose_consum}")

    g2_total_product_a = g1_final_yield_a * record_final_volume_broth / 1000.0
    g2_total_product_b = g1_final_yield_b * record_final_volume_broth / 1000.0
    g2_dry_weight_bacteria = 0.35 * g1_final_bacterial_density * record_final_volume_broth / 1000.0

    g3_conversion_rate = g2_total_product_a / g2_total_glucose_consum * 100.0
    g3_carbon_glucose = g2_total_glucose_consum / 180.0 * 72.0
    g3_carbon_product_a = g2_total_product_a / 204.0 * 132.0
    g3_carbon_product_b = g2_total_product_b / 147.0 * 60.0
    g3_carbon_bacteria = g2_dry_weight_bacteria / 147.0 * 0.4878

    # Exhaust CO2 carbon integral (30-second sampling interval assumption matching legacy DASGIP formula)
    co2_sum = 0.0
    ex_co2_now = 0.0
    gas_rate_now = 0.0
    total_batch_sec = timedelta(hours=g1_batch_total_time).total_seconds()
    for d in datas:
        if d.get("DASGIP") is not True:
            continue
        if isinstance(d.get("dasgip_ex_co2"), (int, float)):
            ex_co2_now = float(d["dasgip_ex_co2"])
        if isinstance(d.get("dasgip_gas_rate_pv"), (int, float)):
            gas_rate_now = float(d["dasgip_gas_rate_pv"])
        ferm_t = d.get("dasgip_fermentation_time")
        if not isinstance(ferm_t, str) or ":" not in ferm_t:
            continue
        h, m, s = map(int, ferm_t.split(":"))
        sec = timedelta(hours=h, minutes=m, seconds=s).total_seconds()
        if 0 < sec < total_batch_sec:
            co2_sum += ex_co2_now * gas_rate_now
    g2_carbon_co2 = co2_sum / 100.0 * 30.0 / 3600.0 * 1.977 * 12.0 / 44.0

    g4_carbon_recovery = (
        (g3_carbon_product_a + g3_carbon_product_b + g3_carbon_bacteria + g2_carbon_co2)
        / g3_carbon_glucose
        * 100.0
    )

    raw_metrics = {
        "g1_batch_total_time": g1_batch_total_time,
        "g1_final_yield_a": g1_final_yield_a,
        "g1_final_bacterial_density": g1_final_bacterial_density,
        "g2_total_glucose_consum": g2_total_glucose_consum,
        "g3_conversion_rate": g3_conversion_rate,
        "g4_carbon_recovery": g4_carbon_recovery,
    }
    return {
        assigned_field: round(float(raw_metrics[src_key]), 2)
        for assigned_field, src_key in OUTPUT_METRICS
    }


def _abs_zero_time(datas: list[dict[str, Any]]) -> str:
    for d in datas:
        t_val = d.get("Time")
        s_time = d.get("sample_time")
        if isinstance(t_val, str) and isinstance(s_time, (int, float)):
            t0 = datetime.fromisoformat(t_val) - timedelta(hours=float(s_time))
            return t0.strftime("%Y-%m-%dT%H:%M:%S")
    raise ValueError("Unable to determine inoculation t=0 timestamp from sample_record.")


def _render_curve_png(
    datas: list[dict[str, Any]],
    *,
    y_key: str,
    abs_zero_time: str,
    title: str,
    y_label: str,
    color: str,
) -> bytes:
    t0 = datetime.fromisoformat(abs_zero_time)
    points: list[tuple[float, float]] = []
    for d in datas:
        y_val = d.get(y_key)
        if not isinstance(y_val, (int, float)) or isinstance(y_val, bool):
            continue
        x_val = d.get("sample_time")
        if isinstance(x_val, (int, float)):
            points.append((float(x_val), float(y_val)))
        else:
            t_str = d.get("Time")
            if not isinstance(t_str, str):
                continue
            hours = (datetime.fromisoformat(t_str) - t0).total_seconds() / 3600.0
            if hours >= 0:
                points.append((hours, float(y_val)))

    points.sort(key=lambda pt: pt[0])
    selected: list[tuple[float, float]] = []
    seen_hours: set[int] = set()
    for x, y in points:
        hr = int(x)
        if hr not in seen_hours:
            selected.append((x, y))
            seen_hours.add(hr)

    xs = [pt[0] for pt in selected]
    ys = [pt[1] for pt in selected]

    fig, ax = plt.subplots(figsize=(5.6, 3.3), dpi=130)
    fig.patch.set_facecolor("#ffffff")
    ax.set_facecolor("#fafaf9")
    ax.plot(xs, ys, linestyle="-", marker="o", markersize=3.8, linewidth=2.0, color=color)
    if xs:
        ax.fill_between(xs, ys, min(ys), alpha=0.09, color=color)
    ax.set_title(title, fontsize=11.5, fontweight="bold", color="#18181b", pad=9)
    ax.set_xlabel("Fermentation Time (h)", fontsize=9.5, color="#52525b")
    ax.set_ylabel(y_label, fontsize=9.5, color="#52525b")
    ax.grid(True, which="both", linestyle="--", linewidth=0.55, alpha=0.55, color="#a1a1aa")
    for spine in ("top", "right"):
        ax.spines[spine].set_visible(False)
    for spine in ("left", "bottom"):
        ax.spines[spine].set_color("#d4d4d8")
    ax.tick_params(colors="#52525b", labelsize=8.5)
    fig.tight_layout()

    buf = BytesIO()
    fig.savefig(buf, format="png")
    plt.close(fig)
    return buf.getvalue()


def get_output(inputs: dict[str, Any], runtime: Any) -> dict[str, Any]:
    """Airalogy 2.0 isolated worker entrypoint for DASGIP fermentation analysis."""
    dasgip_bytes = runtime.read_artifact_bytes(inputs["dasgip_file"])
    mass_bytes = runtime.read_artifact_bytes(inputs["mass_file"])
    sample_records = list(inputs.get("sample_record") or [])

    merged = _merge_sources(dasgip_bytes, mass_bytes, sample_records)
    if not merged:
        raise ValueError("No valid timestamped fermentation records found across CSV and sample_record inputs.")

    # Emit merged multi-source CSV artifact
    csv_buf = BytesIO()
    pd.DataFrame(merged).to_csv(csv_buf, index=False, encoding="utf-8")
    output_file_ref = runtime.write_artifact_bytes(
        "output_file.csv",
        csv_buf.getvalue(),
        media_type="text/csv",
    )

    metrics = _compute_metrics(
        merged,
        record_conc_medium_glucose=float(inputs["record_conc_medium_glucose"]),
        record_conc_feed_glucose=float(inputs["record_conc_feed_glucose"]),
        record_initial_volume_broth=float(inputs["record_initial_volume_broth"]),
        record_final_volume_broth=float(inputs["record_final_volume_broth"]),
    )

    t0_iso = _abs_zero_time(merged)
    assigned: dict[str, Any] = {"output_file": output_file_ref}
    assigned.update(metrics)

    for spec in CURVE_SPECS:
        png_bytes = _render_curve_png(
            merged,
            y_key=spec["y_key"],
            abs_zero_time=t0_iso,
            title=spec["title"],
            y_label=spec["y_label"],
            color=spec["color"],
        )
        assigned[spec["assigned_field"]] = runtime.write_artifact_bytes(
            spec["file_name"],
            png_bytes,
            media_type="image/png",
        )

    return assigned
