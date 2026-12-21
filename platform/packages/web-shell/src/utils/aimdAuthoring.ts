import { componentTitle } from "./protocolComponents.js";

/**
 * Pure, zero-domain-coupling authoring helpers for AIMD 2.0 (ADR-004).
 *
 * Generates Markdown-native snippets (`{{id}}`, `- [ ] ... {#check:...}`, GFM `{#table:...}`,
 * and dynamic fenced plugin blocks ```` ```<namespace>/<type> id="..." ````) and converts legacy
 * `{{var|...}}`, `{{check|...}}`, `{{var_table|...}}` directives to clean AIMD 2.0 + TOML.
 */

export interface PluginInsertOption {
  uri: string;
  kind: "type" | "block";
  title: string;
  namespace: string;
  provider?: string;
  defaultSlug: string;
}

export function slugifyFieldId(raw: string, fallback = "field"): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!cleaned) return fallback;
  return /^[a-z]/.test(cleaned) ? cleaned.slice(0, 60) : `${fallback}_${cleaned}`.slice(0, 60);
}

export function makeUniqueSlug(base: string, existingSource: string): string {
  const norm = slugifyFieldId(base, "field");
  if (!existingSource.includes(norm)) return norm;
  for (let i = 2; i < 100; i++) {
    const candidate = `${norm}_${i}`;
    if (!existingSource.includes(candidate)) return candidate;
  }
  return `${norm}_${Date.now().toString(36).slice(-3)}`;
}

export function collectPluginInsertOptions(
  availableTypes: Record<string, Record<string, unknown>> = {},
  availableBlocks: Record<string, Record<string, unknown>> = {},
): PluginInsertOption[] {
  const items: PluginInsertOption[] = [];

  for (const [uri, meta] of Object.entries(availableTypes)) {
    if (!uri.includes("/") || uri.startsWith("airalogy.core/")) continue;
    const [ns, name] = uri.split("/");
    const title = componentTitle(uri, meta.title);
    items.push({
      uri,
      kind: "type",
      title,
      namespace: typeof meta.plugin_id === "string" ? meta.plugin_id : (ns ?? "plugin"),
      defaultSlug: slugifyFieldId(name ?? "widget", "widget"),
    });
  }

  for (const [uri, meta] of Object.entries(availableBlocks)) {
    if (!uri.includes("/") || uri.startsWith("airalogy.core/")) continue;
    const [ns, name] = uri.split("/");
    const title = componentTitle(uri, meta.title);
    items.push({
      uri,
      kind: "block",
      title,
      namespace: typeof meta.plugin_id === "string" ? meta.plugin_id : (ns ?? "plugin"),
      defaultSlug: slugifyFieldId(name ?? "block", "block"),
    });
  }

  return items.sort((a, b) => a.title.localeCompare(b.title));
}

export function buildLayoutGridSnippet(cols: 2 | 3 = 2): { aimdSnippet: string } {
  return {
    aimdSnippet: `::: grid cols=${cols}\n<!-- Place compact fields or plugin blocks here to arrange in ${cols} columns -->\n:::`,
  };
}

export function buildInputFieldSnippet(opts: {
  label: string;
  type: "decimal" | "integer" | "string" | "boolean" | "file";
  unit?: string;
  required: boolean;
  existingAimd: string;
  existingToml: string;
}): { id: string; aimdSnippet: string; tomlAppend: string } {
  const label = opts.label.trim() || "New Measurement";
  const id = makeUniqueSlug(label, `${opts.existingAimd}\n${opts.existingToml}`);
  const typeExpr = opts.required ? opts.type : `${opts.type}?`;
  const aimdSnippet = `- ${label}: {{${id}}}`;

  const tomlLines: string[] = [`[fields.${id}]`, `type = "${typeExpr}"`, `label = "${label.replace(/"/g, '\\"')}"`];
  if (!opts.required) {
    tomlLines.push("required = false");
  }
  const unit = (opts.unit ?? "").trim();
  if (unit) {
    tomlLines.push("", `[fields.${id}.params]`, `unit = "${unit.replace(/"/g, '\\"')}"`);
  }
  return {
    id,
    aimdSnippet,
    tomlAppend: tomlLines.join("\n"),
  };
}

export function buildCheckSnippet(existingAimd: string): { id: string; aimdSnippet: string } {
  const id = makeUniqueSlug("qc_check", existingAimd);
  return {
    id,
    aimdSnippet: `- [ ] Verify step prerequisite before proceeding {#check:${id} required}`,
  };
}

export function buildTableSnippet(existingAimd: string): { id: string; aimdSnippet: string } {
  const id = makeUniqueSlug("measurements", existingAimd);
  const aimdSnippet = [
    `| Sample ID {#sample_id} | Volume (uL) {#volume_ul: decimal} | Notes {#notes: str?} |`,
    `| --- | --- | --- |`,
    `{#table:${id} label="Measurements" min_rows=1}`,
  ].join("\n");
  return { id, aimdSnippet };
}

export function buildPluginFenceSnippet(option: PluginInsertOption, existingAimd: string): { id: string; aimdSnippet: string } {
  const id = makeUniqueSlug(option.defaultSlug, existingAimd);
  if (option.kind === "block") {
    return {
      id,
      aimdSnippet: ["```plugin " + `${option.uri} id="${id}" kind="block"`, "```"].join("\n"),
    };
  }
  return {
    id,
    aimdSnippet: [
      `\`\`\`${option.uri} id="${id}"`,
      `label = "${option.title.replace(/"/g, '\\"')}"`,
      `required = false`,
      "```",
    ].join("\n"),
  };
}

export function appendTomlSection(existingToml: string, section: string): string {
  const trimmed = existingToml.trimEnd();
  if (!trimmed) return `${section}\n`;
  // Insert before the first [[assigners]] block if present so [fields.*] stay neatly grouped!
  const assignerIdx = trimmed.indexOf("[[assigners]]");
  if (assignerIdx > 0) {
    const before = trimmed.slice(0, assignerIdx).trimEnd();
    const after = trimmed.slice(assignerIdx);
    return `${before}\n\n${section}\n\n${after}\n`;
  }
  return `${trimmed}\n\n${section}\n`;
}

export function ensureAimdVersion2InToml(existingToml: string): string {
  if (/^\s*aimd_version\s*=/m.test(existingToml)) {
    return existingToml.replace(/^(\s*aimd_version\s*=\s*)["'][^"']*["']/m, '$1"2.0"');
  }
  if (/^\s*\[protocol\]\s*$/m.test(existingToml)) {
    return existingToml.replace(/^(\s*\[protocol\]\s*)$/m, '$1\naimd_version = "2.0"');
  }
  const trimmed = existingToml.trim();
  return trimmed ? `[protocol]\naimd_version = "2.0"\n\n${trimmed}\n` : `[protocol]\naimd_version = "2.0"\n`;
}

function splitDirectiveArgs(raw: string): string[] {
  const parts: string[] = [];
  let buf = "";
  let quote: '"' | "'" | null = null;
  let bracketDepth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote) {
      buf += ch;
      if (ch === quote && raw[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === "[") {
      bracketDepth++;
      buf += ch;
      continue;
    }
    if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      buf += ch;
      continue;
    }
    if (ch === "," && bracketDepth === 0) {
      if (buf.trim()) parts.push(buf.trim());
      buf = "";
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

function formatRawLiteralAsToml(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "true" || trimmed === "false") return trimmed;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = splitDirectiveArgs(trimmed.slice(1, -1));
    return `[${inner.map(formatRawLiteralAsToml).join(", ")}]`;
  }
  const unquoted = trimmed.replace(/^["']|["']$/g, "");
  return `"${unquoted.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function mergeOrAppendTomlSection(
  existingToml: string,
  sectionName: string,
  kvEntries: Array<[string, string]>,
): string {
  if (kvEntries.length === 0) return existingToml;
  const lines = existingToml.replace(/\r\n/g, "\n").split("\n");
  const headerLine = `[${sectionName}]`;
  const secStart = lines.findIndex((l) => l.replace(/#.*$/, "").trim() === headerLine);

  if (secStart === -1) {
    const block = [headerLine, ...kvEntries.map(([k, v]) => `${k} = ${v}`)].join("\n");
    return appendTomlSection(existingToml, block);
  }

  let secEnd = lines.length;
  for (let i = secStart + 1; i < lines.length; i++) {
    if (/^\[/.test(lines[i]!.replace(/#.*$/, "").trim())) {
      secEnd = i;
      break;
    }
  }

  const existingKeys = new Set<string>();
  for (let i = secStart + 1; i < secEnd; i++) {
    const m = lines[i]!.replace(/#.*$/, "").trim().match(/^([a-zA-Z0-9_]+)\s*=/);
    if (m?.[1]) existingKeys.add(m[1]);
  }

  const missingLines = kvEntries
    .filter(([k]) => !existingKeys.has(k))
    .map(([k, v]) => `${k} = ${v}`);
  if (missingLines.length === 0) return existingToml;

  // Insert right before trailing blank lines of this section
  let insertAt = secEnd;
  while (insertAt > secStart + 1 && lines[insertAt - 1]!.trim() === "") {
    insertAt--;
  }
  lines.splice(insertAt, 0, ...missingLines);
  return `${lines.join("\n").trimEnd()}\n`;
}

export function hasLegacyAimdSyntax(aimd: string): boolean {
  return /\{\{(?:var|var_table|check)\|/.test(aimd);
}

/**
 * Lossless converter from legacy `{{var|...}}`, `{{check|...}}`, `{{var_table|...}}`
 * into Markdown-native AIMD 2.0 + `protocol.toml` `[fields.*]` metadata.
 *
 * Preserves list-prefixed checks (no `- - [ ]`), existing `[fields.<id>]` TOML sections
 * without downgrading types, boolean/numeric/array defaults, inline field constraints,
 * and AIMD 1.0 checkable heading steps. Note: the Authoring Workbench routes 1-click
 * migration through the authoritative backend `protocols.modernize_aimd` compiler check.
 */
export function modernizeLegacyAimd(
  aimdSource: string,
  tomlSource: string,
): { aimd: string; toml: string; convertedCount: number } {
  let convertedCount = 0;
  let nextToml = tomlSource;
  const wasAimdV2 = /^\s*aimd_version\s*=\s*["']2\.0["']/m.test(tomlSource);

  let nextAimd = aimdSource;

  // 0. If upgrading from AIMD 1.0, preserve `checkable = true` on bare heading steps `{#step:id}`
  if (!wasAimdV2) {
    nextAimd = nextAimd.replace(
      /^(#{1,6}\s+.+?\s*\{#step:[a-z][a-z0-9_]{0,63})(\s+[^}]*)?\}\s*$/gm,
      (full, prefix: string, rawAttrs?: string) => {
        const attrs = (rawAttrs ?? "").trim();
        if (/\bcheck=(?:true|false)\b/.test(attrs) || /\brequired\b/.test(attrs)) {
          return full;
        }
        const mergedAttrs = attrs ? ` ${attrs} check=true` : " check=true";
        return `${prefix}${mergedAttrs}}`;
      },
    );
  }

  // 1. Convert `{{check|id, title="...", required=true|false}}` -> GFM `- [ ] Title {#check:id required|optional}`
  //    Strips any leading Markdown bullet (`- `, `* `, `+ `) on the same line so we NEVER emit `- - [ ]`.
  nextAimd = nextAimd.replace(
    /(^[ \t]*)(?:[-*+][ \t]+)?\{\{check\|([\s\S]*?)\}\}/gm,
    (_full, indent: string, rawBody: string) => {
      const args = splitDirectiveArgs(rawBody.trim());
      const id = args[0]?.trim() || "qc_check";
      let title = id;
      let isOptional = false;
      for (const arg of args.slice(1)) {
        const eqIdx = arg.indexOf("=");
        if (eqIdx === -1) continue;
        const k = arg.slice(0, eqIdx).trim();
        const v = arg.slice(eqIdx + 1).trim();
        if (k === "title") title = v.replace(/^["']|["']$/g, "");
        else if (k === "required" && v === "false") isOptional = true;
      }
      convertedCount++;
      return `${indent}- [ ] ${title} {#check:${id} ${isOptional ? "optional" : "required"}}`;
    },
  );
  // Also handle inline `{{check|...}}` preceded by non-whitespace text on the same line
  nextAimd = nextAimd.replace(/\{\{check\|([\s\S]*?)\}\}/g, (_full, rawBody: string) => {
    const args = splitDirectiveArgs(rawBody.trim());
    const id = args[0]?.trim() || "qc_check";
    let title = id;
    let isOptional = false;
    for (const arg of args.slice(1)) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx === -1) continue;
      const k = arg.slice(0, eqIdx).trim();
      const v = arg.slice(eqIdx + 1).trim();
      if (k === "title") title = v.replace(/^["']|["']$/g, "");
      else if (k === "required" && v === "false") isOptional = true;
    }
    convertedCount++;
    return `\n- [ ] ${title} {#check:${id} ${isOptional ? "optional" : "required"}}\n`;
  });

  // 2. Convert `{{var_table|id, subvars=[...], label="...", min_rows=..., max_rows=...}}` -> GFM table + `{#table:...}`
  nextAimd = nextAimd.replace(/\{\{var_table\|([\s\S]*?)\}\}/g, (_full, rawBody: string) => {
    const body = rawBody.trim();
    const args = splitDirectiveArgs(body);
    const id = args[0]?.trim() || "table";
    const labelM = body.match(/label\s*=\s*"([^"]+)"/);
    const minM = body.match(/min_rows\s*=\s*(\d+)/);
    const maxM = body.match(/max_rows\s*=\s*(\d+)/);
    const subM = body.match(/subvars\s*=\s*\[([^\]]+)\]/);
    const cols = splitDirectiveArgs(subM?.[1] ?? "")
      .filter(Boolean)
      .map((c) => {
        const [cid, ct] = c.split(":").map((x) => x.trim());
        const pretty = (cid ?? "col")
          .split("_")
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(" ");
        return ct && ct !== "str" && ct !== "string" ? `${pretty} {#${cid}: ${ct}}` : `${pretty} {#${cid}}`;
      });
    if (cols.length === 0) return _full;
    const attrs: string[] = [];
    if (labelM?.[1]) attrs.push(`label="${labelM[1]}"`);
    if (minM?.[1]) attrs.push(`min_rows=${minM[1]}`);
    if (maxM?.[1]) attrs.push(`max_rows=${maxM[1]}`);
    convertedCount++;
    return [
      `| ${cols.join(" | ")} |`,
      `| ${cols.map(() => "---").join(" | ")} |`,
      `{#table:${id}${attrs.length ? ` ${attrs.join(" ")}` : ""}}`,
    ].join("\n");
  });

  // 3. Convert `{{var|id: type = default, label="...", min=..., max=..., unit="..."}}`
  nextAimd = nextAimd.replace(/\{\{var\|([\s\S]*?)\}\}/g, (_full, rawBody: string) => {
    const args = splitDirectiveArgs(rawBody.trim());
    const head = args[0] ?? "";
    const eqIdx = head.indexOf("=");
    const lhs = eqIdx >= 0 ? head.slice(0, eqIdx) : head;
    const defRaw = eqIdx >= 0 ? head.slice(eqIdx + 1) : undefined;
    const colonIdx = lhs.indexOf(":");
    const id = (colonIdx >= 0 ? lhs.slice(0, colonIdx) : lhs).trim();
    if (!id) return _full;

    const rawType = (colonIdx >= 0 ? lhs.slice(colonIdx + 1) : "str").trim() || "str";
    const optional = rawType.endsWith("?");
    const baseType = optional ? rawType.slice(0, -1).trim() : rawType;

    let label: string | undefined;
    let explicitRequired: boolean | undefined;
    const paramEntries: Array<[string, string]> = [];

    for (const arg of args.slice(1)) {
      const kEq = arg.indexOf("=");
      if (kEq === -1) continue;
      const k = arg.slice(0, kEq).trim();
      const v = arg.slice(kEq + 1).trim();
      if (!k) continue;
      if (k === "label" || k === "title") {
        label = v.replace(/^["']|["']$/g, "");
      } else if (k === "required") {
        explicitRequired = v !== "false";
      } else {
        paramEntries.push([k, formatRawLiteralAsToml(v)]);
      }
    }

    convertedCount++;

    if (baseType.includes("/") && !baseType.startsWith("airalogy.core/")) {
      const lines = [`\`\`\`${baseType} id="${id}"`];
      if (label) lines.push(`label = "${label.replace(/"/g, '\\"')}"`);
      if (optional || explicitRequired === false) lines.push("required = false");
      for (const [pk, pv] of paramEntries) {
        lines.push(`${pk} = ${pv}`);
      }
      lines.push("```");
      return lines.join("\n");
    }

    const fieldEntries: Array<[string, string]> = [];
    if (baseType && baseType !== "str" && baseType !== "string") {
      fieldEntries.push(["type", `"${rawType}"`]);
    } else if (optional) {
      fieldEntries.push(["type", `"str?"`]);
    }
    if (label) {
      fieldEntries.push(["label", `"${label.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`]);
    } else if (!wasAimdV2) {
      // Preserve explicit id-based label when upgrading from AIMD 1.0 so preceding "Label:" prose cannot alter IR
      fieldEntries.push(["label", `"${id}"`]);
    }
    if (explicitRequired !== undefined) {
      fieldEntries.push(["required", explicitRequired ? "true" : "false"]);
    }
    if (defRaw !== undefined) {
      fieldEntries.push(["default", formatRawLiteralAsToml(defRaw)]);
    }

    nextToml = mergeOrAppendTomlSection(nextToml, `fields.${id}`, fieldEntries);
    nextToml = mergeOrAppendTomlSection(nextToml, `fields.${id}.params`, paramEntries);
    return `{{${id}}}`;
  });

  if (convertedCount > 0) {
    nextToml = ensureAimdVersion2InToml(nextToml);
  }

  return { aimd: nextAimd, toml: nextToml, convertedCount };
}
