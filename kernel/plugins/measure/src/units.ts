/**
 * Shared pure-TS unit alias normalization and display formatting for `airalogy.measure`.
 *
 * Accepts historical and typographic unit aliases (e.g. `°R` / `degR` / `Réaumur`,
 * `Wiener Fuß` / `Wiener Fuss` / `wf`, `Pariser Linien` / `pl`, `µm` / `μm` / `um`)
 * and normalizes them to canonical unit keys without conflating case-sensitive
 * concentration units (`m` vs `M`, `mm` vs `mM`, `um` vs `uM`).
 */

const DEGREE_VARIANTS_RE = /[\u00b0\u00ba\u02da]/g; // °, º, ˚
const GREEK_MU = "\u03bc"; // μ
const MICRO_SIGN = "\u00b5"; // µ

const DISPLAY_ALIASES: Record<string, string> = {
  wf: "Wiener Fuß",
  zoll: "Zoll",
  pl: "Pariser Linien",
};

/** Normalize a user-supplied or historical unit string into its canonical key. */
export function canonicalUnitKey(raw: string): string {
  const collapsed = raw.trim().replace(/\s+/g, " ");
  if (!collapsed) return "";

  // Preserve case-sensitive molarity / concentration symbols before lowercase checks
  const microUnified = collapsed.replaceAll(GREEK_MU, MICRO_SIGN);
  if (microUnified === "M" || microUnified === "mM" || microUnified === "MM" || microUnified === "uM") {
    return microUnified === "uM" ? `${MICRO_SIGN}M` : microUnified;
  }
  if (microUnified === "uL") return `${MICRO_SIGN}L`;
  if (microUnified === "ug") return `${MICRO_SIGN}g`;
  if (microUnified === "umol") return `${MICRO_SIGN}mol`;
  if (microUnified === "ng/uL") return `ng/${MICRO_SIGN}L`;
  if (microUnified === "ug/mL") return `${MICRO_SIGN}g/mL`;

  if (microUnified === "m" || microUnified === "mm" || microUnified === "cm") {
    return microUnified;
  }
  if (microUnified === "um" || microUnified === `${MICRO_SIGN}m`) {
    return `${MICRO_SIGN}m`;
  }

  const normalized = microUnified
    .replace(DEGREE_VARIANTS_RE, "°")
    .replaceAll("℃", "°C")
    .replaceAll("℉", "°F")
    .replace(/\s*°\s*/g, "°")
    .toLowerCase();

  // Temperature (SI + historical Réaumur / Fahrenheit)
  if (normalized === "°c" || normalized === "c" || normalized === "degc" || normalized === "deg c" || normalized === "celsius") {
    return "°C";
  }
  if (
    normalized === "°r" ||
    normalized === "r" ||
    normalized === "degr" ||
    normalized === "deg r" ||
    normalized === "re" ||
    normalized === "ré" ||
    normalized === "°re" ||
    normalized === "°ré" ||
    normalized === "degre" ||
    normalized === "degré" ||
    normalized === "reaumur" ||
    normalized === "réaumur"
  ) {
    return "°R";
  }
  if (normalized === "°f" || normalized === "f" || normalized === "degf" || normalized === "deg f" || normalized === "fahrenheit") {
    return "°F";
  }
  if (normalized === "k" || normalized === "kelvin") return "K";

  // Length (SI + Austrian/historical Wiener Fuß & Zoll + Imperial)
  if (
    normalized === "micrometer" ||
    normalized === "micrometre" ||
    normalized === "micrometers" ||
    normalized === "micrometres" ||
    normalized === "micron" ||
    normalized === "microns"
  ) {
    return `${MICRO_SIGN}m`;
  }
  if (
    normalized === "wf" ||
    normalized === "wiener fuss" ||
    normalized === "wiener fuß" ||
    normalized === "wiener-fuss" ||
    normalized === "wiener-fuß" ||
    normalized === "wr. fuss" ||
    normalized === "wr. fuß" ||
    normalized === "vienna foot" ||
    normalized === "vienna feet" ||
    normalized === "fuss" ||
    normalized === "fuß"
  ) {
    return "wf";
  }
  if (normalized === "zoll" || normalized === "wiener zoll" || normalized === "wr. zoll") {
    return "zoll";
  }
  if (normalized === "ft" || normalized === "foot" || normalized === "feet") return "ft";
  if (normalized === "in" || normalized === "inch" || normalized === "inches") return "in";

  // Pressure (SI + historical Pariser Linien)
  if (normalized === "hpa" || normalized === "mbar") return "hPa";
  if (normalized === "kpa") return "kPa";
  if (normalized === "mmhg" || normalized === "torr") return "mmHg";
  if (
    normalized === "pl" ||
    normalized === "pariser linien" ||
    normalized === "pariser linie" ||
    normalized === "par. lin." ||
    normalized === "par. linie"
  ) {
    return "pl";
  }

  return microUnified;
}

/** Return the human-facing display symbol/label for a unit or alias (e.g. `degR` -> `°R`, `wf` -> `Wiener Fuß`). */
export function formatUnitDisplay(raw: string): string {
  const canonical = canonicalUnitKey(raw);
  if (!canonical) return "";
  return DISPLAY_ALIASES[canonical] ?? canonical;
}

/** Check whether two unit strings resolve to the same canonical unit key. */
export function unitsEquivalent(a: string, b: string): boolean {
  const ca = canonicalUnitKey(a);
  const cb = canonicalUnitKey(b);
  return ca.length > 0 && ca === cb;
}
