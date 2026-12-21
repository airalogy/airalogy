// Ring and overlays use the same 180-unit square and clockwise origin.
const tau = Math.PI * 2;
export const capacity = 32;
export const inks: Record<string, [string, string]> = {
  A: ["#c2eed9", "#095338"], C: ["#cee3ff", "#184b90"],
  G: ["#ffe5ab", "#77400a"], T: ["#ffd5da", "#9b2941"],
  N: ["#e6eaf0", "#334155"],
};

function point(radius: number, angle: number) {
  return [90 + radius * Math.sin(angle), 90 - radius * Math.cos(angle)];
}

export function ringLayout(n: number, offset: number) {
  const partial = n > capacity;
  const count = Math.min(capacity, n - offset);
  const step = partial ? tau / (capacity + 2) : tau / n;
  const origin = partial ? step : -step / 2;
  return {
    count, origin, step,
    center(i: number) { return point(72, origin + (i + 0.5) * step); },
    sector(i: number) {
      const a = origin + i * step + 0.007;
      const b = origin + (i + 1) * step - 0.007;
      const large = b - a > Math.PI ? 1 : 0;
      return `M${point(61, a)} A61 61 0 ${large} 1 ${point(61, b)} L${point(83, b)} A83 83 0 ${large} 0 ${point(83, a)} Z`;
    },
  };
}
