import { describe, expect, it } from "vitest";
import {
  canonicalUnitKey,
  convertUnit,
  decodeReading,
  encodeReading,
  formatUnitDisplay,
  unitsEquivalent,
  validateReading,
} from "../../../../kernel/plugins/measure/src/server.js";

describe("airalogy.measure — historical & typographic unit aliases", () => {
  it("normalizes historical and typographic aliases while preserving case-sensitive molarity units", () => {
    expect(canonicalUnitKey("°R")).toBe("°R");
    expect(canonicalUnitKey("degR")).toBe("°R");
    expect(canonicalUnitKey("deg R")).toBe("°R");
    expect(canonicalUnitKey("ºR")).toBe("°R");
    expect(canonicalUnitKey("Réaumur")).toBe("°R");
    expect(canonicalUnitKey("℃")).toBe("°C");
    expect(canonicalUnitKey("deg C")).toBe("°C");
    expect(canonicalUnitKey("℉")).toBe("°F");

    expect(canonicalUnitKey("Wiener Fuß")).toBe("wf");
    expect(canonicalUnitKey("Wiener Fuss")).toBe("wf");
    expect(canonicalUnitKey("Wr. Fuß")).toBe("wf");
    expect(canonicalUnitKey("Vienna foot")).toBe("wf");
    expect(canonicalUnitKey("Wiener Zoll")).toBe("zoll");
    expect(canonicalUnitKey("Pariser Linien")).toBe("pl");
    expect(canonicalUnitKey("Par. Lin.")).toBe("pl");

    expect(canonicalUnitKey("um")).toBe("µm");
    expect(canonicalUnitKey("μm")).toBe("µm");
    expect(canonicalUnitKey("microns")).toBe("µm");
    expect(canonicalUnitKey("ng/uL")).toBe("ng/µL");
    expect(canonicalUnitKey("ng/μL")).toBe("ng/µL");
    expect(canonicalUnitKey("pg/mL")).toBe("pg/mL");

    // Case-sensitive concentration vs length must never be conflated
    expect(canonicalUnitKey("m")).toBe("m");
    expect(canonicalUnitKey("M")).toBe("M");
    expect(canonicalUnitKey("mm")).toBe("mm");
    expect(canonicalUnitKey("mM")).toBe("mM");
    expect(canonicalUnitKey("MM")).toBe("MM");
    expect(canonicalUnitKey("uM")).toBe("µM");
    expect(unitsEquivalent("mm", "mM")).toBe(false);
    expect(unitsEquivalent("um", "uM")).toBe(false);
    expect(unitsEquivalent("m", "M")).toBe(false);

    // Human display labels
    expect(formatUnitDisplay("degR")).toBe("°R");
    expect(formatUnitDisplay("wf")).toBe("Wiener Fuß");
    expect(formatUnitDisplay("Wiener Fuss")).toBe("Wiener Fuß");
    expect(formatUnitDisplay("pl")).toBe("Pariser Linien");
    expect(formatUnitDisplay("um")).toBe("µm");
  });

  it("decodes compact, unicode-symbol, and multi-word tabular reading cells", () => {
    expect(decodeReading("14.5 °R [CAL]")).toEqual({
      type_uri: "airalogy.measure/reading",
      value: 14.5,
      unit: "°R",
      calibrated: true,
    });
    expect(decodeReading("14.5°R [CAL]")).toEqual({
      type_uri: "airalogy.measure/reading",
      value: 14.5,
      unit: "°R",
      calibrated: true,
    });
    expect(decodeReading("14.5 degR [CAL]")).toEqual({
      type_uri: "airalogy.measure/reading",
      value: 14.5,
      unit: "°R",
      calibrated: true,
    });
    expect(decodeReading("6.2 Wiener Fuß @ 16 °R [UNCAL]")).toEqual({
      type_uri: "airalogy.measure/reading",
      value: 6.2,
      unit: "wf",
      calibrated: false,
      temp_c: 20,
    });
    expect(decodeReading("7.01 pH @ 25 °C [CAL]")).toEqual({
      type_uri: "airalogy.measure/reading",
      value: 7.01,
      unit: "pH",
      calibrated: true,
      temp_c: 25,
    });
    expect(decodeReading("285 μm")).toEqual({
      type_uri: "airalogy.measure/reading",
      value: 285,
      unit: "µm",
      calibrated: true,
    });
    expect(decodeReading("42.5 pg/mL [CAL]")).toEqual({
      type_uri: "airalogy.measure/reading",
      value: 42.5,
      unit: "pg/mL",
      calibrated: true,
    });
    expect(decodeReading("98.6%")).toEqual({
      type_uri: "airalogy.measure/reading",
      value: 98.6,
      unit: "%",
      calibrated: true,
    });

    // Round-trip encode -> decode preserves canonical key
    const wf = decodeReading("6.2 Wiener Fuß [CAL]");
    expect(encodeReading(wf)).toBe("6.2 wf [CAL]");
    expect(decodeReading(encodeReading(wf))).toEqual(wf);

    // Reject malformed cells
    expect(() => decodeReading("14.5")).toThrow();
    expect(() => decodeReading("14.5 [CAL]")).toThrow();
    expect(() => decodeReading("7.01 pH @ 25")).toThrow();
  });

  it("validates readings using canonical unit equivalence and converts µm/°R/wf", () => {
    const okReaumur = validateReading(
      { type_uri: "airalogy.measure/reading", value: 14.5, unit: "°R", calibrated: true },
      { unit: "degR" },
      "data.temp",
    );
    expect(okReaumur).toEqual([]);

    const okLegacyStored = validateReading(
      { type_uri: "airalogy.measure/reading", value: 14.5, unit: "degR", calibrated: true },
      { unit: "°R" },
      "data.temp",
    );
    expect(okLegacyStored).toEqual([]);

    const okFoot = validateReading(
      { type_uri: "airalogy.measure/reading", value: 6.2, unit: "wf", calibrated: true },
      { unit: "Wiener Fuß" },
      "data.stem",
    );
    expect(okFoot).toEqual([]);

    const badUnit = validateReading(
      { type_uri: "airalogy.measure/reading", value: 6.2, unit: "cm", calibrated: true },
      { unit: "Wiener Fuß" },
      "data.stem",
    );
    expect(badUnit).toHaveLength(1);
    expect(badUnit[0]).toContain("canonical 'wf'");

    const badMolarity = validateReading(
      { type_uri: "airalogy.measure/reading", value: 10, unit: "mM", calibrated: true },
      { unit: "mm" },
      "data.len",
    );
    expect(badMolarity).toHaveLength(1);

    expect(convertUnit(14.5, "degR", "°C")).toEqual({ value: 18.125, converted: true });
    expect(convertUnit(285, "μm", "mm")).toEqual({ value: 0.285, converted: true });
    expect(convertUnit(1, "Wiener Fuß", "cm")).toEqual({ value: 31.608, converted: true });
  });
});
