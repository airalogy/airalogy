export const point = "airalogy.facilities/registers";
export type Label = { label: string; zh?: string };
export type State = Label & {
  id: string;
  next: string[];
  action?: string;
  action_zh?: string;
  attention?: boolean;
};
export type Field = Label & {
  key: string;
  type: "number" | "text" | "timezone" | "ref" | "choice";
  optional?: boolean;
  min?: number;
  max?: number;
  options?: (Label & { id: string })[];
  anchor?: string;
  accept?: string;
  rel?: "parent" | "origin" | "destination" | "related";
  fallback?: string;
};
export type Register = Label & {
  kind: string;
  fields: Field[];
  states: State[];
  provides?: string;
  identity?: string;
  distinct?: string[];
  share?: string[];
  point?: { latitude: string; longitude: string; label?: string; timezone?: string };
};
export type Sheet = {
  version: 1;
  slug: string;
  label: string;
  label_zh?: string;
  order: number;
  icon: string;
  types: Register[];
};
export type Pin = { record_id: string; revision: number; digest: string; title: string; protocol_id: string };
export type EventRow = Record<string, unknown> & {
  entry_id: string;
  entity_id: string;
  previous_id: string | null;
  provider?: string;
  kind: string;
  name: string;
  state: string;
  occurred_at: string;
  logged_at: string;
  author: string;
  note: string;
  simulation: boolean;
  source?: string;
  artifact_id?: string;
  ref?: Pin;
  template_id?: string;
};
export type Template = {
  template_id: string;
  name: string;
  kind: string;
  fields: Record<string, string | number>;
  simulation: boolean;
};
export type RegisterData = {
  items: EventRow[];
  events: EventRow[];
  catalog: Template[];
  can_publish: boolean;
  published: string[];
};
