/**
 * Reference type contributions and FileRef hydration for `airalogy.core`.
 */

import { OperationError, type OperationContext } from "@airalogy/plugin-sdk";
import { CORE_TYPES, fieldToJsonSchema, type TypeRegistry } from "@airalogy/protocol-kernel";

function buildReferenceType(kind: "file" | "entity" | "record", title: string, description: string) {
  const uri = `airalogy.core/${kind}-ref`;
  const desc = CORE_TYPES[uri]!;
  const field = { type_uri: uri, type_version: desc.type_version };
  const schema = fieldToJsonSchema(field);
  const wireValueSchema: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (!k.startsWith("x-airalogy-")) wireValueSchema[k] = v;
  }

  let params: Record<string, unknown> = {};
  let fallback: Record<string, unknown> = { strategy: "json_tree" };
  if (kind === "file") {
    params = {
      accept: { type: "array", items: { type: "string" } },
      max_bytes: { type: "integer", minimum: 1 },
    };
    fallback = { strategy: "file_card", template: "{{filename}} ({{media_type}})" };
  } else if (kind === "entity") {
    params = {
      entity_type: { type: "string", minLength: 1 },
      entity_namespace: { type: "string", minLength: 1 },
    };
    fallback = { strategy: "text_template", template: "entity:{{entity_type}}:{{entity_id}}" };
  } else if (kind === "record") {
    params = {
      protocol_id: { type: "string", minLength: 1 },
    };
    fallback = { strategy: "text_template", template: "record:{{record_id}}" };
  }

  return {
    ...field,
    title,
    description,
    param_schema: {
      type: "object",
      additionalProperties: false,
      properties: params,
    },
    wire_value_schema: wireValueSchema,
    validator: {
      entrypoint: "@airalogy/protocol-kernel:validateFieldValue",
      execution_mode: "in_process_pure",
    },
    serializers: {
      mcp_policy: { readable: true, writable: true, max_inline_bytes: 4096 },
      tabular_codec: { supported: desc.tabular_supported, cell_format: desc.format_hint },
    },
    widgets: {
      entry_esm: `@airalogy/plugin-sdk-web/${kind}-ref`,
      contract: "dom-mount-v1",
      modes: ["editor", "compact", "readonly", "diff"],
      css_isolation: "scoped",
      density: kind === "file" ? "panel" : "compact",
    },
    fallback,
  };
}

export const REFERENCE_TYPES = [
  buildReferenceType("file", "File Reference", "File artifact with verified SHA-256 and media type."),
  buildReferenceType("entity", "Entity Reference", "Entity identifier and its namespace."),
  buildReferenceType(
    "record",
    "Record Reference",
    "Record identifier with an optional pinned revision.",
  ),
];

function isFileRefField(typeUri: string, value: unknown, registry?: TypeRegistry | null): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (typeUri === "airalogy.core/file-ref") return true;
  if (registry && registry.rootTypeUri(typeUri) === "airalogy.core/file-ref") return true;
  return (value as Record<string, unknown>).type_uri === "airalogy.core/file-ref";
}

export function* fileReferences(
  ir: Record<string, unknown>,
  containers: Array<Record<string, unknown>>,
  registry?: TypeRegistry | null,
): Generator<{ field: Record<string, unknown>; ref: Record<string, unknown> }> {
  const vars = ((ir.fields as Record<string, unknown>)?.vars ?? []) as Array<Record<string, unknown>>;
  for (const field of vars) {
    const fid = String(field.id);
    for (const container of containers) {
      const val = container[fid];
      if (field.kind !== "table" && isFileRefField(String(field.type_uri), val, registry)) {
        yield { field, ref: val as Record<string, unknown> };
      } else if (field.kind === "table" && Array.isArray(val)) {
        const columns = (field.columns ?? []) as Array<Record<string, unknown>>;
        for (const col of columns) {
          const cid = String(col.id);
          for (const row of val) {
            if (row && typeof row === "object" && !Array.isArray(row)) {
              const cell = (row as Record<string, unknown>)[cid];
              if (isFileRefField(String(col.type_uri), cell, registry)) {
                yield { field: col, ref: cell as Record<string, unknown> };
              }
            }
          }
        }
      }
    }
  }
}

export async function hydrateFileRefs(
  ctx: OperationContext,
  ir: Record<string, unknown>,
  containers: Array<Record<string, unknown>>,
  artifactEntries: Map<string, Record<string, unknown>>,
  options: { rowLabel: string; preloadBlobs?: boolean },
): Promise<Map<string, Uint8Array>> {
  const blobs = new Map<string, Uint8Array>();
  const verified = new Map<string, Record<string, unknown>>();
  const registry = ctx.host.typeRegistry;

  for (const { field, ref } of fileReferences(ir, containers, registry)) {
    const aid = ref.artifact_id;
    if (typeof aid !== "string" || !aid) {
      throw new OperationError("dangling_artifact", `${options.rowLabel}: missing FileRef artifact_id`, {
        statusCode: 422,
      });
    }
    const meta = verified.get(aid) ?? (await ctx.host.artifacts.getMeta(aid));
    if (
      !meta ||
      meta.org_id !== ctx.orgId ||
      (meta.project_id !== null && meta.project_id !== ctx.projectId)
    ) {
      throw new OperationError("dangling_artifact", `${options.rowLabel}: artifact '${aid}' not found`, {
        statusCode: 422,
      });
    }
    if (ref.media_type === "application/octet-stream") {
      ref.media_type = meta.media_type;
    }
    if (ref.sha256 !== meta.sha256 || ref.media_type !== meta.media_type) {
      throw new OperationError(
        "artifact_mismatch",
        `${options.rowLabel}: file metadata mismatch for ${aid}`,
        { statusCode: 422 },
      );
    }

    const desc = registry.get(String(field.type_uri));
    const effectiveParams: Record<string, unknown> = {
      ...(desc?.preset_params ?? {}),
      ...((field.params as Record<string, unknown> | undefined) ?? {}),
    };
    const limit = effectiveParams.max_bytes;
    if (
      limit !== undefined &&
      (typeof limit !== "number" || !Number.isInteger(limit) || Number(meta.size_bytes) > limit)
    ) {
      throw new OperationError(
        "file_too_large",
        `${options.rowLabel}: file exceeds ${String(field.id)} limit`,
        { statusCode: 422 },
      );
    }

    verified.set(aid, meta);
    artifactEntries.set(aid, {
      artifact_id: meta.artifact_id,
      sha256: meta.sha256,
      media_type: meta.media_type,
      size_bytes: meta.size_bytes,
      filename: meta.filename,
    });
    if (options.preloadBlobs && !blobs.has(aid)) {
      blobs.set(aid, await ctx.host.artifacts.readBytes(aid));
    }
  }
  return blobs;
}
