const PH_CELL_RE =
  /^pH\s*([0-9]+(?:\.[0-9]+)?)\s*@\s*(-?[0-9]+(?:\.[0-9]+)?)\s*C(?:\s*\[(CAL|UNCAL)\])?$/i;

export function validatePhReading(
  value: unknown,
  params: Record<string, unknown>,
  path: string,
): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return [`${path}: expected ph-reading object`];
  }
  const obj = value as Record<string, unknown>;
  const errors: string[] = [];
  if (obj.type_uri !== "acme.example/ph-reading") {
    errors.push(`${path}: type_uri must be 'acme.example/ph-reading'`);
  }
  const ph = obj.ph;
  if (typeof ph !== "number" || !Number.isFinite(ph)) {
    errors.push(`${path}: ph must be numeric`);
  } else {
    const lo = typeof params.min_ph === "number" ? params.min_ph : 0.0;
    const hi = typeof params.max_ph === "number" ? params.max_ph : 14.0;
    if (ph < lo || ph > hi) {
      errors.push(`${path}: pH ${ph} out of valid range [${lo}, ${hi}]`);
    }
  }
  const tempC = obj.temp_c;
  if (typeof tempC !== "number" || !Number.isFinite(tempC)) {
    errors.push(`${path}: temp_c must be numeric`);
  }
  const calibrated = obj.calibrated;
  if (typeof calibrated !== "boolean") {
    errors.push(`${path}: calibrated must be boolean`);
  } else if (params.require_calibrated && !calibrated) {
    errors.push(`${path}: protocol requires calibrated=true pH reading`);
  }
  return errors;
}

export function encodePhReading(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected ph-reading dict");
  }
  const obj = value as Record<string, unknown>;
  const calTag = obj.calibrated === undefined || Boolean(obj.calibrated) ? " [CAL]" : " [UNCAL]";
  return `pH ${String(obj.ph)}@${String(obj.temp_c)}C${calTag}`;
}

export function decodePhReading(raw: string): Record<string, unknown> {
  const m = PH_CELL_RE.exec(raw.trim());
  if (!m) {
    throw new Error(
      `Invalid pH cell ${JSON.stringify(raw)}; expected 'pH <ph>@<temp_c>C' (e.g. 'pH 7.4@25C')`,
    );
  }
  const flag = (m[3] ?? "CAL").toUpperCase();
  return {
    type_uri: "acme.example/ph-reading",
    ph: Number.parseFloat(m[1]!),
    temp_c: Number.parseFloat(m[2]!),
    calibrated: flag === "CAL",
  };
}
