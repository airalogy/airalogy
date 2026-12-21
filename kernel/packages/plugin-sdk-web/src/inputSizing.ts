/**
 * Placeholder-aware adaptive input sizing utilities (CJK + Latin + number stepper aware).
 *
 * Ensures auto-sized inputs ALWAYS accommodate BOTH their current `value` AND their
 * `placeholder` text ("预制文本") without clipping, while remaining responsive (`min(100%, ...)`).
 */

export function visualCharUnits(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x1100 && code <= 0x11ff) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      code >= 0x20000
    ) {
      // Full-width CJK ideographs & punctuation occupy ~2 monospace `ch` cells
      width += 2.05;
    } else if (code > 0xff) {
      width += 1.4;
    } else if (ch >= "A" && ch <= "Z") {
      width += 1.08;
    } else {
      width += 1.0;
    }
  }
  return width;
}

export interface AdaptiveInputOptions {
  /** Minimum width in `ch` units (defaults to 6 for numeric, 8 for text). */
  minCh?: number;
  /** Maximum width in `ch` units (defaults to 18 for numeric, 38 for text). */
  maxCh?: number;
  /** Extra breathing room in `ch` (defaults to 3.5 for numeric steppers, 2.5 for text). */
  extraCh?: number;
  /** Whether the input is numeric (reserves room for browser spinner controls). */
  isNumber?: boolean;
  /** Horizontal padding + border allowance in pixels (defaults to 22px). */
  paddingPx?: number;
  /**
   * When true (inside a flex-wrap row), sets `flex: 1 1 <basis>` and `min-width: <basis>`
   * so sibling inputs wrap onto the next line rather than shrinking and clipping placeholder text.
   */
  flexGrow?: boolean;
}

/**
 * Compute adaptive input width in `ch`, taking `max(visualWidth(value), visualWidth(placeholder))`
 * so preset placeholder text is never truncated.
 */
export function computeAdaptiveInputCh(
  value: unknown,
  placeholder = "",
  options: AdaptiveInputOptions = {},
): number {
  const valStr = value === null || value === undefined ? "" : String(value);
  const isNum = Boolean(options.isNumber);
  const minCh = options.minCh ?? (isNum ? 6 : 8);
  const maxCh = options.maxCh ?? (isNum ? 18 : 38);
  const extraCh = options.extraCh ?? (isNum ? 3.5 : 2.5);
  const contentUnits = Math.max(visualCharUnits(valStr), visualCharUnits(placeholder));
  return Math.max(minCh, Math.min(maxCh, Math.ceil(contentUnits + extraCh)));
}

/** Format a responsive CSS length string (`min(100%, calc(Nch + Ppx))`). */
export function adaptiveInputBasis(
  value: unknown,
  placeholder = "",
  options: AdaptiveInputOptions = {},
): string {
  const ch = computeAdaptiveInputCh(value, placeholder, options);
  const paddingPx = options.paddingPx ?? 22;
  return paddingPx > 0 ? `min(100%, calc(${ch}ch + ${paddingPx}px))` : `min(100%, ${ch}ch)`;
}

/**
 * Bind live placeholder-and-value-aware sizing to an `<input>` element.
 * Returns a `sync()` callback to re-measure after programmatic `input.value` / `input.placeholder` updates.
 */
export function bindAdaptiveInputSizing(
  input: HTMLInputElement,
  options: AdaptiveInputOptions = {},
): () => void {
  const isNumber = options.isNumber ?? input.type === "number";
  const sync = () => {
    const basis = adaptiveInputBasis(input.value, input.placeholder || "", {
      ...options,
      isNumber,
    });
    if (options.flexGrow) {
      input.style.flex = `1 1 ${basis}`;
      input.style.minWidth = basis;
      input.style.maxWidth = "100%";
    } else {
      input.style.width = basis;
      input.style.minWidth = basis;
      input.style.maxWidth = "100%";
    }
  };
  sync();
  input.addEventListener("input", sync);
  input.addEventListener("change", sync);
  return sync;
}
