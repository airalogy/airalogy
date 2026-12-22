/** Undated evidence cannot establish past state. In live mode leave reads untouched. */
export function visibleAt(
  time: import("@airalogy/spec").WorldTime | undefined,
  effective: unknown,
  logged: unknown,
): boolean {
  if (!time) return true;
  const stamp = time.clock === "recorded" ? logged : effective || logged;
  return typeof stamp === "string" && Date.parse(stamp) <= Date.parse(time.until);
}
