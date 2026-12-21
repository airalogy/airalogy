import type { WorldTime } from "@airalogy/spec";

// The clock belongs to this browser document, never to the signed-in account.
// Each historical window has its own immutable clock, plugin stores and in-flight requests.
const params = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
export const worldTime: WorldTime | undefined =
  params.has("asOf") || params.has("clock")
    ? Object.freeze({ until: params.get("asOf") ?? "", clock: params.get("clock") as WorldTime["clock"] })
    : undefined;
export const worldLab = worldTime ? params.get("lab") : null;

// Only the shell's same-origin historical documents are windows. A plugin
// sandbox, a top-level deep link and a live workspace never match.
export const worldWindow =
  worldTime && typeof window !== "undefined"
    ? (window.frameElement?.closest<HTMLIFrameElement>("iframe[data-world-window]") ?? null)
    : null;

export interface WorldPage {
  lab: string;
  project?: string;
  hash: string;
  dates: string[];
  createdAt?: string;
  language: import("@airalogy/spec/language").LanguagePreferences;
}

export function artifactContentUrl(id: string) {
  const path = "/api/artifacts/" + encodeURIComponent(id) + "/content";
  if (!worldTime) return path;
  return (
    path +
    "?" +
    new URLSearchParams({ asOf: worldTime.until, clock: worldTime.clock, ...(worldLab ? { lab: worldLab } : {}) })
  );
}

// Presentation belongs to the outer window. It never changes the cutoff
// sent to the server or the URL of a preview already open at that instant.
export type WorldView = "stack" | "workspace";

export function worldUrl(
  href: string,
  time: WorldTime | undefined,
  lab?: string,
  project?: string,
  destination?: string,
  view: WorldView = "stack",
) {
  const url = new URL(href);
  for (const key of ["asOf", "clock", "lab", "timeView"]) url.searchParams.delete(key);
  if (time) {
    url.searchParams.set("asOf", time.until);
    url.searchParams.set("clock", time.clock);
    if (lab) url.searchParams.set("lab", lab);
    if (view === "workspace") url.searchParams.set("timeView", view);
  }
  const [route, query] = url.hash.slice(1).split("?");
  const target = destination || route || "overview";
  const routeParams = new URLSearchParams(destination ? undefined : query);
  if (project) routeParams.set("project", project);
  routeParams.delete("mode");
  const qs = routeParams.toString();
  url.hash = target + (qs ? "?" + qs : "");
  return url.toString();
}

export function travel(
  time: WorldTime | undefined,
  lab?: string,
  project?: string,
  destination?: string,
  view: WorldView = "workspace",
) {
  if (worldWindow?.inert) return;
  const target = worldWindow ? window.parent : window;
  target.location.assign(worldUrl(window.location.href, time, lab, project, destination, view));
}
