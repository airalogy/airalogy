import type { AimdClientAssignerField, AimdFigField, AimdMediaField, AimdReferenceField } from "../types/aimd"
import type { AimdStepNode, AimdStepTimerMode, AimdVarDefinition } from "../types/nodes"
import { getAimdBuiltInTypeEnumValues } from "../utils/field-metadata"
import { unwrapAimdNullableType } from "../utils/nullable-type"
export { validateClientAssigners } from "./assigner-graph"
import { parseClientAssignerContent as parseClientAssignerContentImpl } from "./client-assigner-syntax"

/**
 * Step context for building hierarchy.
 */
export interface StepContext {
  /** Steps organized by level */
  byLevel: Map<number, AimdStepNode[]>
  /** Steps indexed by id */
  byId: Map<string, AimdStepNode>
  /** All steps in order */
  allSteps: AimdStepNode[]
}

/**
 * Create initial step context.
 */
export function createStepContext(): StepContext {
  return {
    byLevel: new Map(),
    byId: new Map(),
    allSteps: [],
  }
}

function splitTopLevelSegments(content: string, separator = ","): string[] {
  const parts: string[] = []
  let current = ""
  let quote: "\"" | "'" | null = null
  let escaped = false
  let parenDepth = 0
  let bracketDepth = 0
  let braceDepth = 0

  for (const char of content) {
    if (escaped) {
      current += char
      escaped = false
      continue
    }

    if (quote) {
      current += char
      if (char === "\\") {
        escaped = true
      }
      else if (char === quote) {
        quote = null
      }
      continue
    }

    if (char === "\"" || char === "'") {
      quote = char
      current += char
      continue
    }

    if (char === "(") {
      parenDepth += 1
      current += char
      continue
    }
    if (char === ")") {
      parenDepth = Math.max(0, parenDepth - 1)
      current += char
      continue
    }
    if (char === "[") {
      bracketDepth += 1
      current += char
      continue
    }
    if (char === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1)
      current += char
      continue
    }
    if (char === "{") {
      braceDepth += 1
      current += char
      continue
    }
    if (char === "}") {
      braceDepth = Math.max(0, braceDepth - 1)
      current += char
      continue
    }

    if (char === separator && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      const trimmed = current.trim()
      if (trimmed) {
        parts.push(trimmed)
      }
      current = ""
      continue
    }

    current += char
  }

  const trimmed = current.trim()
  if (trimmed) {
    parts.push(trimmed)
  }

  return parts
}

function unescapeQuotedString(value: string, quote: "\"" | "'"): string {
  return value
    .replace(/\\\\/g, "\\")
    .replace(quote === "\"" ? /\\"/g : /\\'/g, quote)
}

function parseKeyValueLiteral(rawValue: string): unknown {
  const value = rawValue.trim()
  if (!value) {
    return ""
  }

  const rawStringMatch = value.match(/^r(["'])([\s\S]*)\1$/)
  if (rawStringMatch) {
    return rawStringMatch[2]
  }

  if (
    (value.startsWith("\"") && value.endsWith("\""))
    || (value.startsWith("'") && value.endsWith("'"))
  ) {
    const quote = value[0] as "\"" | "'"
    return unescapeQuotedString(value.slice(1, -1), quote)
  }

  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim()
    if (!inner) {
      return []
    }
    return splitTopLevelSegments(inner).map(parseKeyValueLiteral)
  }

  if (value === "True" || value === "true") {
    return true
  }
  if (value === "False" || value === "false") {
    return false
  }
  if (value === "None" || value === "null") {
    return null
  }
  if (/^-?\d+$/.test(value)) {
    return Number.parseInt(value, 10)
  }
  if (/^-?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) || /^-?\d+[eE][+-]?\d+$/.test(value)) {
    return Number.parseFloat(value)
  }

  return value
}

/**
 * Parse key-value parameters from content.
 * Handles scalar values and top-level list literals such as examples=["A", "B"].
 */
export function parseKeyValueParams(content: string): Record<string, unknown> {
  const params: Record<string, unknown> = {}

  for (const part of splitTopLevelSegments(content)) {
    const match = part.match(/^(\w+)\s*=\s*([\s\S]+)$/)
    if (!match) {
      continue
    }
    params[match[1]] = parseKeyValueLiteral(match[2])
  }

  return params
}

function isSupportedEnumValue(value: unknown): boolean {
  return typeof value === "string"
    || typeof value === "number"
    || typeof value === "boolean"
    || value === null
}

function normalizeEnumValues(values: unknown): unknown[] {
  if (!Array.isArray(values)) {
    return []
  }
  return values.filter(isSupportedEnumValue)
}

function parseLiteralEnumValues(type: string | undefined): unknown[] {
  const match = unwrapAimdNullableType(type).match(/^(?:(?:typing|typing_extensions)\.)?Literal\s*\[([\s\S]*)\]$/)
  if (!match) {
    return []
  }

  return normalizeEnumValues(
    splitTopLevelSegments(match[1]).map(parseKeyValueLiteral),
  )
}

export function parseVarEnumValues(
  type: string | undefined,
  kwargs?: Record<string, unknown>,
): unknown[] {
  const explicitEnum = normalizeEnumValues(kwargs?.enum)
  if (explicitEnum.length > 0) {
    return explicitEnum
  }

  const literalEnum = parseLiteralEnumValues(type)
  if (literalEnum.length > 0) {
    return literalEnum
  }

  return getAimdBuiltInTypeEnumValues(type)
}

/** Resolve allowed item values without treating an array as a scalar enum. */
export function parseVarListEnumValues(type: string | undefined): unknown[] {
  const base = unwrapAimdNullableType(type)
  const match = base.match(/^(?:(?:typing|typing_extensions)\.)?(?:list|List)\s*\[/)
  if (!match) return []
  const open = match[0].length - 1
  if (findMatchingBracketIndex(base, open) !== base.length - 1) return []
  return parseVarEnumValues(base.slice(open + 1, -1))
}

function applyVarEnumMetadata(def: AimdVarDefinition): AimdVarDefinition {
  const enumValues = parseVarEnumValues(def.type, def.kwargs)
  if (enumValues.length > 0) {
    def.enum = enumValues
  }
  return def
}

function findMatchingBracketIndex(content: string, openIndex: number): number {
  let quote: "\"" | "'" | null = null
  let escaped = false
  let depth = 0

  for (let index = openIndex; index < content.length; index += 1) {
    const char = content[index]

    if (escaped) {
      escaped = false
      continue
    }

    if (quote) {
      if (char === "\\") {
        escaped = true
      }
      else if (char === quote) {
        quote = null
      }
      continue
    }

    if (char === "\"" || char === "'") {
      quote = char
      continue
    }

    if (char === "[") {
      depth += 1
      continue
    }

    if (char === "]") {
      depth -= 1
      if (depth === 0) {
        return index
      }
    }
  }

  return -1
}

/**
 * Parse fenced-code meta into a flat key/value object.
 * Supports `runtime=client` and quoted values.
 */
export function parseFenceMeta(meta: string | null | undefined): Record<string, string | boolean | number> {
  if (!meta || !meta.trim()) {
    return {}
  }

  const params: Record<string, string | boolean | number> = {}
  const kvPattern = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/g
  let match: RegExpExecArray | null = kvPattern.exec(meta)

  while (match !== null) {
    const key = match[1]
    const rawValue = match[2] ?? match[3] ?? match[4] ?? ""
    if (rawValue === "true" || rawValue === "True") {
      params[key] = true
    }
    else if (rawValue === "false" || rawValue === "False") {
      params[key] = false
    }
    else if (/^-?\d+$/.test(rawValue)) {
      params[key] = Number.parseInt(rawValue, 10)
    }
    else if (/^-?\d+\.\d+$/.test(rawValue)) {
      params[key] = Number.parseFloat(rawValue)
    }
    else {
      params[key] = rawValue
    }
    match = kvPattern.exec(meta)
  }

  return params
}

const DURATION_PART_PATTERN = /(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/gi
const STEP_TIMER_MODES = new Set<AimdStepTimerMode>(["elapsed", "countdown", "both"])
const NUMERIC_VAR_TYPES = new Set(["int", "integer", "float", "number"])
export const NUMERIC_CONSTRAINT_KWARGS = ["gt", "ge", "lt", "le", "multiple_of"] as const

export function isNumericVarType(type: string | undefined): boolean {
  return NUMERIC_VAR_TYPES.has(unwrapAimdNullableType(type).toLowerCase())
}

export function parseDurationToMs(value: unknown): number | undefined {
  if (typeof value !== "string") {
    return undefined
  }

  const trimmed = value.trim()
  if (!trimmed) {
    return undefined
  }

  DURATION_PART_PATTERN.lastIndex = 0

  let totalMs = 0
  let lastIndex = 0
  let matched = false
  let match: RegExpExecArray | null = DURATION_PART_PATTERN.exec(trimmed)

  while (match !== null) {
    if (trimmed.slice(lastIndex, match.index).trim()) {
      return undefined
    }

    matched = true
    const amount = Number.parseFloat(match[1])
    const unit = match[2].toLowerCase()
    const multiplier = unit === "d"
      ? 24 * 60 * 60 * 1000
      : unit === "h"
      ? 60 * 60 * 1000
      : unit === "m"
        ? 60 * 1000
        : unit === "s"
          ? 1000
          : 1

    totalMs += amount * multiplier
    lastIndex = match.index + match[0].length
    match = DURATION_PART_PATTERN.exec(trimmed)
  }

  if (!matched || trimmed.slice(lastIndex).trim()) {
    return undefined
  }

  return Math.round(totalMs)
}

function getEstimatedStepDurationMs(props: Record<string, unknown>): number | undefined {
  if ("duration" in props) {
    const parsed = parseDurationToMs(props.duration)
    if (parsed !== undefined) {
      return parsed
    }
  }

  return undefined
}

export function parseStepTimerMode(value: unknown): AimdStepTimerMode | undefined {
  if (typeof value !== "string") {
    return undefined
  }

  const normalized = value.trim().toLowerCase()
  if (!STEP_TIMER_MODES.has(normalized as AimdStepTimerMode)) {
    return undefined
  }

  return normalized as AimdStepTimerMode
}

/**
 * Parse step content according to AIMD spec.
 * Supports formats:
 * - "step_id"
 * - "step_id, 2" (level as second param)
 * - "step_id, 2, check=True"
 * - "step_id, 2, check=True, checked_message='message'"
 */
export function parseStepContent(content: string): {
  id: string
  level: number
  check: boolean
  title?: string
  subtitle?: string
  checked_message?: string
  estimated_duration_ms?: number
  timer_mode?: AimdStepTimerMode
  result?: boolean
  props: Record<string, unknown>
} {
  const trimmed = content.trim()
  const parts = splitTopLevelSegments(trimmed)
  const id = parts[0].trim()
  let level = 1
  let check = false
  let title: string | undefined
  let subtitle: string | undefined
  let checked_message: string | undefined
  let result = false

  for (let i = 1; i < parts.length; i++) {
    const part = parts[i].trim()

    if (/^\d+$/.test(part)) {
      level = Number.parseInt(part, 10)
      continue
    }

    const kvParams = parseKeyValueParams(part)
    if ("check" in kvParams) {
      check = Boolean(kvParams.check)
    }
    if (/^title\s*=/.test(part)) title = parseFieldTitle(part, "Step")
    if ("subtitle" in kvParams) {
      subtitle = String(kvParams.subtitle)
    }
    if ("checked_message" in kvParams) {
      checked_message = String(kvParams.checked_message)
    }
    if ("result" in kvParams) {
      result = Boolean(kvParams.result)
    }
    if ("level" in kvParams) {
      level = Number(kvParams.level)
    }
  }

  level = Math.max(1, Math.min(3, level))

  const props = parseKeyValueParams(trimmed)
  const estimated_duration_ms = getEstimatedStepDurationMs(props)
  const timer_mode = parseStepTimerMode(props.timer)

  return { id, level, check, title, subtitle, checked_message, estimated_duration_ms, timer_mode, result, props }
}

function parseFieldTitle(part: string, kind: string): string | undefined {
  const literal = part.slice(part.indexOf("=") + 1).trim()
  if (!/^(["'])(?:\\[\s\S]|(?!\1)[^\\])*\1$/.test(literal)) {
    throw new Error(`${kind} title must be a quoted string`)
  }
  return (literal.startsWith('"')
    ? JSON.parse(literal)
    : literal.slice(1, -1).replace(/\\(\\|'|"|n|r|t)/g, (_, char: string) => ({ n: "\n", r: "\r", t: "\t" }[char] ?? char))).trim() || undefined
}

export function parseTaskContent(content: string) {
  const [name, ...params] = splitTopLevelSegments(content)
  const id = name?.trim()
  if (!id || !/^[a-zA-Z][a-zA-Z0-9_]*$/u.test(id)) throw new Error("Invalid task identifier")
  const options: { title?: string, role?: string } = {}
  for (const part of params) {
    const key = part.slice(0, part.indexOf("=")).trim()
    if ((key !== "title" && key !== "role") || key in options) throw new Error("Invalid task option")
    const value = parseFieldTitle(part, "Task")
    if (!value) throw new Error("Task option must be a non-empty quoted string")
    options[key] = value
  }
  return { id, ...options }
}

/** Parse a checkpoint ID with optional quoted title and checked_message. */
export function parseCheckContent(content: string): {
  id: string
  title?: string
  checked_message?: string
  label: string
} {
  const trimmed = content.trim()
  const parts = splitTopLevelSegments(trimmed)
  const id = parts[0].trim()
  let checked_message: string | undefined
  let title: string | undefined

  for (let i = 1; i < parts.length; i++) {
    if (/^title\s*=/.test(parts[i].trim())) title = parseFieldTitle(parts[i], "Checkpoint")
    const kvParams = parseKeyValueParams(parts[i])
    if ("checked_message" in kvParams) {
      checked_message = String(kvParams.checked_message)
    }
  }

  return { id, ...(title ? { title } : {}), checked_message, label: title ?? id }
}

/**
 * Parse a frontend-only assigner stored in a fenced
 * `assigner runtime=client` block using the canonical
 * `assigner(config, function ...)` syntax.
 */
export function parseClientAssignerContent(content: string): AimdClientAssignerField {
  return parseClientAssignerContentImpl(content)
}

function splitBibtexEntries(content: string): string[] {
  const entries: string[] = []
  let index = 0

  while (index < content.length) {
    const atIndex = content.indexOf("@", index)
    if (atIndex === -1) {
      break
    }

    let openIndex = -1
    for (let cursor = atIndex + 1; cursor < content.length; cursor += 1) {
      const char = content[cursor]
      if (char === "{" || char === "(") {
        openIndex = cursor
        break
      }
      if (!/[\w\s-]/.test(char)) {
        break
      }
    }

    if (openIndex === -1) {
      index = atIndex + 1
      continue
    }

    const openChar = content[openIndex]
    const closeChar = openChar === "{" ? "}" : ")"
    let depth = 0
    let quote = false
    let escaped = false
    let closeIndex = -1

    for (let cursor = openIndex; cursor < content.length; cursor += 1) {
      const char = content[cursor]

      if (escaped) {
        escaped = false
        continue
      }

      if (char === "\\") {
        escaped = true
        continue
      }

      if (char === "\"") {
        quote = !quote
        continue
      }

      if (quote) {
        continue
      }

      if (char === openChar) {
        depth += 1
        continue
      }

      if (char === closeChar) {
        depth -= 1
        if (depth === 0) {
          closeIndex = cursor
          break
        }
      }
    }

    if (closeIndex === -1) {
      entries.push(content.slice(atIndex).trim())
      break
    }

    entries.push(content.slice(atIndex, closeIndex + 1).trim())
    index = closeIndex + 1
  }

  return entries.filter(Boolean)
}

function stripBibtexOuterBraces(value: string): string {
  let trimmed = value.trim()
  while (
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
    || (trimmed.startsWith("\"") && trimmed.endsWith("\""))
  ) {
    trimmed = trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function normalizeBibtexValue(value: string): string {
  return stripBibtexOuterBraces(value)
    .replace(/\\(["'{}])/g, "$1")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

function readBibtexValue(body: string, startIndex: number): { value: string, nextIndex: number } {
  let index = startIndex
  while (index < body.length && /\s/.test(body[index])) {
    index += 1
  }

  const opener = body[index]
  if (opener === "{" || opener === "\"") {
    const closer = opener === "{" ? "}" : "\""
    let depth = opener === "{" ? 1 : 0
    let escaped = false
    let cursor = index + 1

    for (; cursor < body.length; cursor += 1) {
      const char = body[cursor]

      if (escaped) {
        escaped = false
        continue
      }

      if (char === "\\") {
        escaped = true
        continue
      }

      if (opener === "{" && char === "{") {
        depth += 1
        continue
      }

      if (char === closer) {
        if (opener === "\"") {
          return { value: body.slice(index, cursor + 1), nextIndex: cursor + 1 }
        }

        depth -= 1
        if (depth === 0) {
          return { value: body.slice(index, cursor + 1), nextIndex: cursor + 1 }
        }
      }
    }

    return { value: body.slice(index), nextIndex: body.length }
  }

  let cursor = index
  while (cursor < body.length && body[cursor] !== ",") {
    cursor += 1
  }
  return { value: body.slice(index, cursor), nextIndex: cursor }
}

function parseBibtexFields(body: string): Record<string, string> {
  const fields: Record<string, string> = {}
  let index = 0

  while (index < body.length) {
    while (index < body.length && /[\s,]/.test(body[index])) {
      index += 1
    }
    if (index >= body.length) {
      break
    }

    const keyMatch = body.slice(index).match(/^([A-Za-z][\w-]*)\s*=/)
    if (!keyMatch) {
      break
    }

    const key = keyMatch[1].toLowerCase()
    index += keyMatch[0].length
    const parsed = readBibtexValue(body, index)
    const value = normalizeBibtexValue(parsed.value)
    if (value) {
      fields[key] = value
    }
    index = parsed.nextIndex

    while (index < body.length && /\s/.test(body[index])) {
      index += 1
    }
    if (body[index] === ",") {
      index += 1
    }
  }

  return fields
}

function parseBibtexEntry(rawEntry: string): AimdReferenceField | null {
  const raw = rawEntry.trim()
  const entryMatch = raw.match(/^@([A-Za-z][\w-]*)\s*([({])/)
  if (!entryMatch) {
    return null
  }

  const entry_type = entryMatch[1].toLowerCase()
  const openIndex = raw.indexOf(entryMatch[2], entryMatch[0].length - 1)
  const closeIndex = raw.length - 1
  if (openIndex === -1 || closeIndex <= openIndex) {
    return null
  }

  const body = raw.slice(openIndex + 1, closeIndex).trim()
  const commaIndex = body.indexOf(",")
  if (commaIndex === -1) {
    return null
  }

  const id = body.slice(0, commaIndex).trim()
  if (!id) {
    return null
  }

  const fields = parseBibtexFields(body.slice(commaIndex + 1))
  return {
    id,
    entry_type,
    raw,
    fields,
    title: fields.title,
    author: fields.author,
    year: fields.year,
    journal: fields.journal,
    booktitle: fields.booktitle,
    publisher: fields.publisher,
    doi: fields.doi,
    url: fields.url,
  }
}

/**
 * Parse refs code block content in BibTeX format.
 */
export function parseRefsContent(content: string): AimdReferenceField[] {
  return splitBibtexEntries(content)
    .map(parseBibtexEntry)
    .filter((entry): entry is AimdReferenceField => Boolean(entry))
}

/**
 * Calculate the final step indent (e.g., "1.2.3").
 */
function calculateStepIndent(step: AimdStepNode, context: StepContext): string {
  const { sequence, level, parent_id } = step
  let indent = String(sequence + 1)

  if (level === 1) {
    return indent
  }

  let currentParentId = parent_id
  while (currentParentId) {
    const parent = context.byId.get(currentParentId)
    if (parent) {
      indent = `${parent.sequence + 1}.${indent}`
      currentParentId = parent.parent_id
    }
    else {
      break
    }
  }

  return indent
}

/**
 * Register a step node in the context and set up hierarchy.
 */
export function registerStep(node: AimdStepNode, context: StepContext): void {
  const { id, level } = node

  const internalLevel = level - 1

  context.byId.set(id, node)
  context.allSteps.push(node)

  if (!context.byLevel.has(internalLevel)) {
    context.byLevel.set(internalLevel, [])
  }
  const levelSteps = context.byLevel.get(internalLevel)!

  if (internalLevel > 0) {
    const parentLevel = context.byLevel.get(internalLevel - 1)
    if (parentLevel && parentLevel.length > 0) {
      const parent = parentLevel[parentLevel.length - 1]
      node.parent_id = parent.id
      parent.has_children = true
    }
  }

  const siblings = levelSteps.filter(s => s.parent_id === node.parent_id)
  if (siblings.length > 0) {
    const prevSibling = siblings[siblings.length - 1]
    node.prev_id = prevSibling.id
    node.sequence = prevSibling.sequence + 1
    prevSibling.next_id = id
  }
  else {
    node.sequence = 0
  }

  levelSteps.push(node)
  node.step = calculateStepIndent(node, context)
}

/**
 * Parse variable type definition syntax according to AIMD spec.
 */
export function parseVarDefinition(content: string): AimdVarDefinition {
  const trimmed = content.trim()

  const subvarsStart = trimmed.indexOf("subvars")
  let subvarsContent: string | undefined
  let subvarDefs: Record<string, AimdVarDefinition> | undefined

  if (subvarsStart !== -1) {
    const openBracketIndex = trimmed.indexOf("[", subvarsStart)
    if (openBracketIndex !== -1) {
      const closeBracketIndex = findMatchingBracketIndex(trimmed, openBracketIndex)
      if (closeBracketIndex !== -1) {
        subvarsContent = trimmed.slice(openBracketIndex + 1, closeBracketIndex)
      }
    }
  }

  if (subvarsContent) {
    const subvarParts = splitTopLevelSegments(subvarsContent)
    subvarDefs = {}

    for (const part of subvarParts) {
      if (/^var\s*\(/.test(part) || /^[A-Za-z_]\w*\s*[:=]/.test(part)) {
        const subDef = parseSimpleVarDef(part)
        subvarDefs[subDef.id] = subDef
      }
      else {
        subvarDefs[part] = { id: part }
      }
    }
  }

  const contentWithoutSubvars = splitTopLevelSegments(trimmed)
    .filter(part => !/^subvars\s*=/.test(part))
    .join(", ")

  const def = parseSimpleVarDef(contentWithoutSubvars)

  return subvarDefs
    ? {
        ...def,
        subvars: subvarDefs,
      }
    : def
}

/**
 * Parse simple var definition: name, name: type, name: type = default.
 */
function parseSimpleVarDef(content: string): AimdVarDefinition {
  let trimmed = content.trim()

  if (trimmed.startsWith("var(") && trimmed.endsWith(")")) {
    trimmed = trimmed.slice(4, -1).trim()
  }
  else if (trimmed.startsWith("var (") && trimmed.endsWith(")")) {
    trimmed = trimmed.slice(5, -1).trim()
  }

  const parts = splitTopLevelSegments(trimmed)
  const mainPart = (parts[0] || "").trim()
  const kvParts = parts.slice(1).filter(part => /^\w+\s*=/.test(part))
  const kvParams = parseKeyValueParams(kvParts.join(", "))

  if (!mainPart.includes(":")) {
    const eqIndex = mainPart.indexOf("=")
    if (eqIndex > 0) {
      const defaultRaw = mainPart.slice(eqIndex + 1).trim()
      const result: AimdVarDefinition = {
        id: mainPart.slice(0, eqIndex).trim(),
        default: parseVarDefaultValue(defaultRaw),
        defaultRaw,
      }
      if (Object.keys(kvParams).length > 0) {
        result.kwargs = kvParams
      }
      return applyVarEnumMetadata(result)
    }
    const result: AimdVarDefinition = { id: mainPart.split(/\s/)[0].trim() }
    if (Object.keys(kvParams).length > 0) {
      result.kwargs = kvParams
    }
    return applyVarEnumMetadata(result)
  }

  const colonIndex = mainPart.indexOf(":")
  const id = mainPart.slice(0, colonIndex).trim()
  const rest = mainPart.slice(colonIndex + 1).trim()

  const [annotation, ...defaults] = splitTopLevelSegments(rest, "=")
  let type: string
  let defaultValue: unknown
  let defaultRaw: string | undefined

  if (defaults.length > 0) {
    type = annotation
    defaultRaw = defaults.join("=")
    defaultValue = parseVarDefaultValue(defaultRaw)
  }
  else {
    type = rest.trim()
  }

  const result: AimdVarDefinition = { id, type }

  if (defaultValue !== undefined) {
    result.default = defaultValue
    result.defaultRaw = defaultRaw
  }

  if (Object.keys(kvParams).length > 0) {
    result.kwargs = kvParams
  }

  return applyVarEnumMetadata(result)
}

/**
 * Parse default value.
 */
export function parseVarDefaultValue(value: string): unknown {
  const trimmed = value.trim()

  if (trimmed === "true" || trimmed === "True")
    return true
  if (trimmed === "false" || trimmed === "False")
    return false

  if (trimmed === "null" || trimmed === "None")
    return null

  if (/^-?\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10)
  }
  if (/^-?\d+\.\d+$/.test(trimmed)) {
    return Number.parseFloat(trimmed)
  }

  if ((trimmed.startsWith("\"") && trimmed.endsWith("\""))
    || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    if (trimmed.startsWith('"')) {
      try { return JSON.parse(trimmed) } catch { /* Python literals may not be JSON. */ }
    }
    return trimmed.slice(1, -1)
  }

  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
    || (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    try {
      return JSON.parse(trimmed)
    }
    catch {
      if (trimmed.startsWith("[")) return parseKeyValueLiteral(trimmed)
    }
  }

  return trimmed
}

/**
 * Validate that a variable's default value matches its declared type.
 * Returns an array of warning messages (empty if valid).
 * This is non-breaking — it collects warnings rather than throwing.
 */
export function validateVarDefaultType(def: AimdVarDefinition): string[] {
  if (def.type === undefined || def.default === undefined || def.default === null) {
    return []
  }

  const warnings: string[] = []
  const type = unwrapAimdNullableType(def.type).toLowerCase()
  const value = def.default

  switch (type) {
    case "int":
    case "integer":
      if (typeof value === "number") {
        if (!Number.isInteger(value)) {
          warnings.push(`"${def.id}": default ${value} is not an integer`)
        }
      } else if (typeof value === "string") {
        if (!/^-?\d+$/.test(value)) {
          warnings.push(`"${def.id}": default "${value}" is not a valid integer`)
        }
      } else if (typeof value === "boolean") {
        warnings.push(`"${def.id}": default is boolean, expected integer`)
      }
      break

    case "float":
    case "number":
      if (typeof value === "string") {
        if (Number.isNaN(Number(value))) {
          warnings.push(`"${def.id}": default "${value}" is not a valid number`)
        }
      } else if (typeof value === "boolean") {
        warnings.push(`"${def.id}": default is boolean, expected float`)
      }
      break

    case "bool":
    case "boolean":
      if (typeof value !== "boolean") {
        if (typeof value === "number" && (value === 0 || value === 1)) {
          // 0 and 1 are acceptable as bool defaults
        } else {
          warnings.push(`"${def.id}": default ${JSON.stringify(value)} is not a valid boolean`)
        }
      }
      break

    case "str":
    case "string":
    case "text":
      if (typeof value !== "string") {
        warnings.push(`"${def.id}": default ${JSON.stringify(value)} is not a string`)
      }
      break

    case "date":
      if (typeof value === "string") {
        if (!/^\d{4}-\d{2}-\d{2}/.test(value)) {
          warnings.push(`"${def.id}": default "${value}" does not match ISO date format`)
        }
      } else {
        warnings.push(`"${def.id}": default ${JSON.stringify(value)} is not a valid date string`)
      }
      break
  }

  return warnings
}

/**
 * Validate Pydantic-style var kwargs that AIMD understands.
 * Numeric constraints are only meaningful for numeric AIMD variable types.
 */
export function validateVarKwargs(def: AimdVarDefinition): string[] {
  const warnings: string[] = []
  const kwargs = def.kwargs
  const type = def.type?.toLowerCase()

  if (kwargs) {
    const numericConstraintKeys = NUMERIC_CONSTRAINT_KWARGS.filter(key =>
      Object.prototype.hasOwnProperty.call(kwargs, key),
    )

    if (numericConstraintKeys.length > 0 && !isNumericVarType(type)) {
      const typeLabel = type ?? "untyped"
      warnings.push(
        `"${def.id}": numeric constraints (${numericConstraintKeys.join(", ")}) only apply to int/integer/float/number variables, not ${typeLabel}`,
      )
    }
    else if (numericConstraintKeys.length > 0) {
      for (const key of numericConstraintKeys) {
        const value = kwargs[key]
        if (typeof value !== "number" || Number.isNaN(value)) {
          warnings.push(`"${def.id}": numeric constraint "${key}" must be a number`)
        }
        else if (key === "multiple_of" && value <= 0) {
          warnings.push(`"${def.id}": numeric constraint "multiple_of" must be greater than 0`)
        }
      }
    }
  }

  if (def.subvars) {
    for (const subDef of Object.values(def.subvars)) {
      warnings.push(...validateVarKwargs(subDef))
    }
  }

  return warnings
}

function validateVarDefaultTypeDeep(def: AimdVarDefinition): string[] {
  const warnings = validateVarDefaultType(def)

  if (def.subvars) {
    for (const subDef of Object.values(def.subvars)) {
      warnings.push(...validateVarDefaultTypeDeep(subDef))
    }
  }

  return warnings
}

/**
 * Validate a parsed var definition and nested subvars without throwing.
 */
export function validateVarDefinition(def: AimdVarDefinition): string[] {
  return [
    ...validateVarDefaultTypeDeep(def),
    ...validateVarKwargs(def),
  ]
}

function normalizeBlockScalarValue(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2) {
    const quote = trimmed[0]
    if ((quote === "\"" || quote === "'") && trimmed[trimmed.length - 1] === quote) {
      try {
        return quote === "\"" ? JSON.parse(trimmed) : trimmed.slice(1, -1).replace(/\\'/g, "'")
      }
      catch {
        return trimmed.slice(1, -1)
      }
    }
  }
  return trimmed
}

function parseBlockScalarFields(content: string): Record<string, string> {
  const lines = content.split("\n")
  const result: Record<string, string> = {}
  let currentKey: string | null = null
  let currentValue = ""
  let isMultiline = false

  for (const line of lines) {
    const trimmedLine = line.trim()

    if (!trimmedLine && !isMultiline) {
      continue
    }

    const match = trimmedLine.match(/^(\w+):\s*(.*)$/)
    if (match) {
      if (currentKey) {
        result[currentKey] = normalizeBlockScalarValue(currentValue)
      }

      currentKey = match[1]
      const value = match[2]

      if (value === "|") {
        isMultiline = true
        currentValue = ""
      }
      else {
        isMultiline = false
        currentValue = value
      }
    }
    else if (currentKey && (isMultiline || trimmedLine)) {
      if (currentValue) {
        currentValue += `\n${line}`
      }
      else {
        currentValue = line
      }
    }
  }

  if (currentKey) {
    result[currentKey] = normalizeBlockScalarValue(currentValue)
  }

  return result
}

/**
 * Parse fig code block content (YAML-like key/value format).
 */
export function parseFigContent(content: string): {
  id: string
  src: string
  title?: string
  legend?: string
} {
  const result = parseBlockScalarFields(content)

  if (!result.id || !result.src) {
    throw new Error("fig block must have \"id\" and \"src\" fields")
  }

  return {
    id: result.id,
    src: result.src,
    title: result.title,
    legend: result.legend,
  }
}

/**
 * Parse a complete figure block for draft preview without inventing an ID.
 * Formal parsing must continue to use parseFigContent().
 */
export function parseDraftFigContent(content: string): {
  id?: string
  src: string
  title?: string
  legend?: string
} {
  const result = parseBlockScalarFields(content)

  if (!result.src) {
    throw new Error("draft fig block must have a \"src\" field")
  }

  return {
    id: result.id || undefined,
    src: result.src,
    title: result.title,
    legend: result.legend,
  }
}

/**
 * Validate figure definitions before publishing or other formal output.
 * Draft-oriented renderers may remain permissive while authors are editing.
 */
export function validateFigDefinitions(
  figures: Array<Partial<Pick<AimdFigField, "id" | "src">>>,
): string[] {
  const errors: string[] = []
  const seenIds = new Set<string>()

  for (const [index, figure] of figures.entries()) {
    const id = figure.id?.trim() ?? ""
    const src = figure.src?.trim() ?? ""
    const label = id ? `fig "${id}"` : `fig block ${index + 1}`

    if (!id) {
      errors.push(`${label}: missing required "id" field`)
    }
    else if (seenIds.has(id)) {
      errors.push(`fig "${id}": duplicate id`)
    }
    else {
      seenIds.add(id)
    }

    if (!src) {
      errors.push(`${label}: missing required "src" field`)
    }
  }

  return errors
}

export const AIMD_STANDARD_MEDIA_KINDS = ["video", "audio", "file"] as const

export type AimdStandardMediaKind = typeof AIMD_STANDARD_MEDIA_KINDS[number]

export function normalizeAimdMediaKind(kind: string | undefined): string {
  return (kind || "file").trim().toLowerCase() || "file"
}

export function isStandardAimdMediaKind(kind: string | undefined): boolean {
  return (AIMD_STANDARD_MEDIA_KINDS as readonly string[]).includes(normalizeAimdMediaKind(kind))
}

export function validateMediaDefinition(media: Pick<AimdMediaField, "id" | "kind">): string[] {
  const normalizedKind = normalizeAimdMediaKind(media.kind)
  if (isStandardAimdMediaKind(normalizedKind)) {
    return []
  }

  return [
    `media "${media.id}": unsupported kind "${media.kind}". Supported media kinds are video, audio, and file; static images must use a fig block.`,
  ]
}

/**
 * Parse media code block content (YAML-like key/value format).
 */
export function parseMediaContent(content: string): AimdMediaField {
  const result = parseBlockScalarFields(content)

  if (!result.id || !result.src) {
    throw new Error("media block must have \"id\" and \"src\" fields")
  }

  const media: AimdMediaField = {
    id: result.id,
    kind: result.kind || "file",
    src: result.src,
  }

  if (result.mime) media.mime = result.mime
  if (result.provider) media.provider = result.provider
  if (result.poster) media.poster = result.poster
  if (result.title) media.title = result.title
  if (result.legend) media.legend = result.legend

  return media
}

/**
 * Parse table column definition (for var_table).
 */
export function parseTableColumns(content: string): {
  id: string
  columns: string[]
  definition?: AimdVarDefinition
} {
  if (content.includes("subvars")) {
    const def = parseVarDefinition(content)
    const raw = def.subvars
    const columns = Array.isArray(raw) ? raw : (raw && typeof raw === "object" ? Object.keys(raw) : [])
    return {
      id: def.id,
      columns,
      definition: def,
    }
  }

  const parenMatch = content.match(/^(\w+)\s*\(([^)]+)\)/)
  if (parenMatch) {
    return {
      id: parenMatch[1],
      columns: parenMatch[2].split(",").map(s => s.trim()).filter(Boolean),
    }
  }

  const def = parseVarDefinition(content)
  return {
    id: def.id,
    columns: [],
    definition: def,
  }
}

/**
 * Determine if content represents a var_table (has subvars).
 */
export function isVarTable(content: string): boolean {
  return /subvars\s*=\s*\[/.test(content)
}
