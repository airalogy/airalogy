/** Projection of a resource. IDs are provider-local. Shared keys and references
 * are opaque strings resolved only inside a single authorized project response. */
export interface ResourceNode {
  id: string;
  title: string;
  detail?: string;
  menu_id?: string;
  category: string;
  label_zh?: string;
  state?: string;
  state_zh?: string;
  simulation?: boolean;
  point?: { latitude: number; longitude: number; label?: string; timezone?: string };
  anchors?: string[];
  links?: { rel: "parent" | "origin" | "destination" | "related"; target: string }[];
  attention?: boolean;
}
export interface ProjectResource extends ResourceNode {
  provider: string;
  key: string;
}
export interface ResourceIndex {
  items: ProjectResource[];
  unavailable: string[];
}
