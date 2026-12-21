/** Public operation results. Permit additive fields for clients on older releases. */
type Schema = Record<string, unknown>;
const text = { type: "string" };
const id = { ...text, minLength: 1 };
const count = { type: "integer", minimum: 0 };
const revision = { type: "integer", minimum: 1 };
const digest = { ...text, pattern: "^sha256:[a-f0-9]{64}$" };
const nullable = (value: Schema) => ({ anyOf: [value, { type: "null" }] });
const list = (items: Schema) => ({ type: "array", items });
const shape = (properties: Record<string, Schema>, optional: Record<string, Schema> = {}) => ({
  type: "object", properties: { ...properties, ...optional }, required: Object.keys(properties),
});

export const snapshotOutput = shape({
  snapshot_id: id, snapshot_digest: digest, record_count: count,
  items: list(shape({ record_id: id, revision, content_digest: digest, revision_digest: digest })),
});

export const draftOutput = shape({
  project_id: id, project_name: text, target_kind: { enum: ["knowledge", "meeting", "analysis"] },
  title: text, summary: text, body_markdown: text, tags: list(text), held_at: nullable(text),
  suggested_snapshot_id: nullable(id),
  verified_refs: list(shape({
    kind: { enum: ["record", "snapshot", "protocol", "artifact", "external_ref"] },
    id, label: text, deep_link: id,
  }, { plugin_id: id, ref_prefix: id, protocol_id: id, protocol_version: id })),
  unverified_refs: list(shape({ raw: text, kind: nullable(text), reason: id })),
});

const activity = shape({ id, at: id, name: text, state: text, detail: text }, { state_zh: text });
export const historyOutput = shape({
  until: id, matched: count, admin: { type: "boolean" }, modules: list(id),
  summary: shape({
    total: count, previous: count, added: count, updated: count, edits: count,
    earliest: nullable(id), latest: nullable(id), states: { type: "object", additionalProperties: count },
  }),
  items: { ...list(shape({
    record_id: id, revision, protocol_id: id, protocol_version: id, lifecycle_state: id,
    created_at: id, performed_at: nullable(text), title: text, at: id,
    change: { enum: ["snapshot", "added", "updated", "unchanged"] }, previous_revision: nullable(revision),
  }, { recorded_seq: nullable(id), recorded_precision: { enum: ["second", "millisecond"] } })), maxItems: 50 },
  details: list(shape({ revision, digest, data: { type: "object" } })),
  lab_projects: list(shape({ entity_id: id, action: id, occurred_at: id }, { name: text })),
  frames: list(shape({ kind: id, entity_id: id, action: id, occurred_at: id, logged_at: id, document: { type: "object" } })),
  streams: list(shape({
    id, title: text, title_zh: text, items: list(activity), changes: list(activity),
    undated: count, available: { type: "boolean" },
  })),
});
