// datetime-local controls display wall time, while the notebook records an ISO instant.
export function localTimeInput(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) return "";
  return new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 23)
    .replace(/\.000$/, "");
}

export function notebookTime(value: string): string {
  if (!value) return "";
  const instant = new Date(value);
  return Number.isFinite(instant.getTime()) ? instant.toISOString() : value;
}
