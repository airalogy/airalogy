import { OperationError, type ExtensionEntry, type ResourceNode } from "@airalogy/plugin-sdk";
import type { Sheet, Register, EventRow } from "./model.js";
const key = { type: "string", pattern: "^[a-z][a-z0-9_]{0,47}$" };
const text = { type: "string", minLength: 1, maxLength: 100 };
const labels = { label: text, zh: text };
const object = (properties: Record<string, unknown>, ...required: string[]) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});
const array = (items: object, minItems = 0) => ({ type: "array", minItems, maxItems: 64, items });
const field = object(
  {
    key,
    ...labels,
    type: { enum: ["text", "number", "timezone", "choice", "ref"] },
    optional: { type: "boolean" },
    min: { type: "number" },
    max: { type: "number" },
    options: array(object({ id: key, ...labels }, "id", "label"), 1),
    anchor: key,
    accept: key,
    rel: { enum: ["parent", "origin", "destination", "related"] },
    fallback: key,
  },
  "key",
  "type",
  "label",
);
const state = object(
  { id: key, ...labels, next: array(key), action: text, action_zh: text, attention: { type: "boolean" } },
  "id",
  "label",
  "next",
);
const register = object(
  {
    ...labels,
    kind: key,
    fields: array(field),
    states: array(state, 1),
    provides: key,
    point: object({ latitude: key, longitude: key, label: key, timezone: key }, "latitude", "longitude"),
    identity: key,
    distinct: array(key, 2),
    share: array(key, 1),
  },
  "kind",
  "label",
  "fields",
  "states",
);
export const schema = object(
  {
    version: { const: 1 },
    slug: key,
    label: text,
    label_zh: text,
    icon: { type: "string", pattern: "^[a-z][a-z0-9-]{0,47}$" },
    order: { type: "integer", minimum: 1, maximum: 9999 },
    types: array(register, 1),
  },
  "version",
  "slug",
  "label",
  "icon",
  "order",
  "types",
);
export const mutable = [
  "project_id",
  "request_key",
  "dry_run",
  "previous_id",
  "state",
  "occurred_at",
  "note",
  "record_id",
  "revision",
];
export const common = [...mutable, "kind", "name", "source", "artifact_id", "simulation", "template_id"];
const reserved = new Set([
  ...common,
  "entry_id",
  "entity_id",
  "author",
  "logged_at",
  "provider",
  "ref",
  "state_zh",
  "state_label",
  "section",
  "constructor",
  "prototype",
  "items",
  "registers",
  "events",
  "resources",
  "catalog",
  "can_publish",
  "published",
  "revision",
]);
type Binding = { type: Register; owner: string; sheet: Sheet };
export function definitions(entries: ExtensionEntry[]) {
  const types = new Map<string, Binding>();
  for (const entry of entries) {
    const sheet = entry.data as unknown as Sheet;
    for (const type of sheet.types) {
      function reject(): never {
        throw new OperationError("invalid_register", "Invalid or duplicate register: " + type.kind, {
          statusCode: 422,
        });
      }
      if (reserved.has(type.kind) || types.has(type.kind)) reject();
      const fields = new Map(type.fields.map((f) => [f.key, f]));
      const states = new Set(type.states.map((s) => s.id));
      if (states.size !== type.states.length || type.states.some((s) => s.next.some((id) => !states.has(id))))
        reject();
      const names = new Set(reserved);
      for (const f of type.fields) {
        for (const k of [f.key, f.fallback])
          if (k) {
            if (names.has(k)) reject();
            names.add(k);
          }
        if (f.type === "choice" && (!f.options || new Set(f.options.map((o) => o.id)).size !== f.options.length))
          reject();
        if (f.type === "ref" ? !f.accept || !f.rel : !!(f.accept || f.rel || f.fallback)) reject();
        if (f.min !== undefined && f.max !== undefined && f.min > f.max) reject();
      }
      if (type.identity && (fields.get(type.identity)?.type !== "text" || fields.get(type.identity)?.optional))
        reject();
      if (
        type.distinct?.some((k) => !fields.has(k)) ||
        type.share?.some((k) => !fields.has(k) || fields.get(k)?.type === "ref")
      )
        reject();
      const p = type.point;
      if (
        p &&
        (fields.get(p.latitude)?.type !== "number" ||
          fields.get(p.longitude)?.type !== "number" ||
          Object.values(p).some((k) => !fields.has(k)))
      )
        reject();
      types.set(type.kind, { type, owner: entry.plugin_id, sheet });
    }
  }
  return types;
}
export function pages(entries: ExtensionEntry[]) {
  definitions(entries);
  return entries.map((e) => e.data as unknown as Sheet);
}
export function projectNode(r: EventRow, b: Binding, revisions: Set<string> | undefined): ResourceNode {
  const { type, sheet } = b;
  const state = type.states.find((s) => s.id === r.state),
    p = type.point;
  const anchors = [...(type.provides ? [type.provides + ":" + r.entity_id] : []), ...(revisions ?? [])];
  const links: NonNullable<ResourceNode["links"]> = [];
  const detail: string[] = [];
  for (const f of type.fields) {
    if (f.type === "ref" && r[f.key]) links.push({ rel: f.rel!, target: f.accept + ":" + String(r[f.key]) });
    else if (f.fallback && r[f.fallback]) detail.push(String(r[f.fallback]));
    else if (r[f.key] !== undefined && f.type === "text") detail.push(String(r[f.key]));
    if (f.anchor && r[f.key]) anchors.push(f.anchor + ":" + String(r[f.key]).toLowerCase());
  }
  const node: ResourceNode = {
    id: r.entity_id,
    title: r.name,
    category: type.label,
    label_zh: type.zh,
    state: state?.label ?? r.state,
    state_zh: state?.zh,
    menu_id: "project_" + sheet.slug,
    simulation: r.simulation,
    attention: state?.attention,
    anchors,
    links,
    detail: detail.join(" · ").slice(0, 1024),
  };
  if (p && r[p.latitude] !== undefined && r[p.longitude] !== undefined)
    node.point = {
      latitude: Number(r[p.latitude]),
      longitude: Number(r[p.longitude]),
      label: p.label ? String(r[p.label] ?? r.name) : r.name,
      timezone: p.timezone ? String(r[p.timezone] ?? "") : undefined,
    };
  return node;
}
