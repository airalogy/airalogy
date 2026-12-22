export * from "./expr.js";
export * from "./jcs.js";
export * from "./language.js";
export * from "./types.js";

/** Read-only workspace projection. The clock never changes authentication time. */
export interface WorldTime {
  readonly until: string;
  readonly clock: "effective" | "recorded";
}
export * from "./validators.js";
export type { ResourceNode, ProjectResource, ResourceIndex } from "./resources.js";
