import type { AimdFieldType } from "../types/nodes"

const AIMD_INLINE_TEMPLATE_START_PATTERN = /\{\{\s*(var_table|var|step|check|task|ref_step|ref_var|ref_fig|ref_media|cite)\s*\|/g
const AIMD_ESCAPED_INLINE_TEMPLATE_START_PATTERN = /\{\{\s*(var(?:\\?_table)?|step|check|task|ref\\?_(?:step|var|fig|media)|cite)\s*\|/g

export interface AimdInlineTemplateScanOptions {
  /** Only for repairing visual-editor drafts, not formal AIMD parsing. */
  allowMarkdownEscapedTypes?: boolean
  /** Include literal tasks while preserving Markdown escape parity. */
  includeEscapedTasks?: boolean
}

export interface AimdInlineTemplateMatch {
  type: AimdFieldType
  content: string
  raw: string
  escapeLength?: number
  start: number
  end: number
}

function precedingBackslashes(value: string, index: number): number {
  let slashCount = 0

  for (let cursor = index - 1; cursor >= 0 && value[cursor] === "\\"; cursor -= 1) {
    slashCount += 1
  }

  return slashCount
}

function findTemplateEnd(value: string, contentStart: number): number {
  let quote: "\"" | "'" | null = null

  for (let index = contentStart; index < value.length; index += 1) {
    const char = value[index]

    if (quote) {
      if (char === quote && precedingBackslashes(value, index) % 2 === 0) {
        quote = null
      }
      continue
    }

    if (char === "\"" || char === "'") {
      quote = char
      continue
    }

    if (char === "}" && value[index + 1] === "}") {
      return index + 2
    }
  }

  return -1
}

export function findAimdInlineTemplates(value: string, options: AimdInlineTemplateScanOptions = {}): AimdInlineTemplateMatch[] {
  const matches: AimdInlineTemplateMatch[] = []
  const startPattern = options.allowMarkdownEscapedTypes
    ? AIMD_ESCAPED_INLINE_TEMPLATE_START_PATTERN
    : AIMD_INLINE_TEMPLATE_START_PATTERN
  let searchIndex = 0

  while (searchIndex < value.length) {
    startPattern.lastIndex = searchIndex
    const match = startPattern.exec(value)

    if (!match) {
      break
    }

    const start = match.index
    const contentStart = startPattern.lastIndex
    const end = findTemplateEnd(value, contentStart)

    if (end === -1) {
      searchIndex = contentStart
      continue
    }

    const escapeLength = match[1] === "task" ? precedingBackslashes(value, start) : 0
    if (escapeLength % 2 && !options.includeEscapedTasks) {
      searchIndex = end
      continue
    }

    const rawContent = value.slice(contentStart, end - 2)
    const raw = value.slice(start, end)

    matches.push({
      type: match[1].replace(/\\_/g, "_") as AimdFieldType,
      content: rawContent.trim(),
      ...(options.includeEscapedTasks && escapeLength ? { escapeLength } : {}),
      raw,
      start,
      end,
    })

    searchIndex = end
  }

  return matches
}

// Task escapes travel inside the protected token so Markdown cannot consume
// them before the editor and renderer distinguish literal text from declarations.
export function splitAimdInlineText(value: string): Array<string | AimdInlineTemplateMatch> {
  const parts: Array<string | AimdInlineTemplateMatch> = []
  let cursor = 0
  for (const match of findAimdInlineTemplates(value, { includeEscapedTasks: true })) {
    const escapes = match.escapeLength ?? 0
    const prefix = value.slice(cursor, match.start - escapes) + "\\".repeat(Math.floor(escapes / 2))
    if (prefix) parts.push(prefix)
    parts.push(escapes % 2 ? match.raw : match)
    cursor = match.end
  }
  if (cursor < value.length) parts.push(value.slice(cursor))
  return parts
}
