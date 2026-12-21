/**
 * Official `airalogy.code` 5-in-1 Type Plugin (ADR-008).
 *
 * Replaces 1.x's 7 hardcoded CodeStr/PyStr/JsStr/TsStr/JsonStr/YamlStr/TomlStr classes
 * with a single parameterized `airalogy.code/source-code` type and pure static syntax
 * validation (ZERO code execution).
 */

import { parse as parseToml } from "smol-toml";
import {
  definePlugin,
  officialManifest,
  pluginDep,
  widgetDef,
  type PluginDefinition,
} from "@airalogy/plugin-sdk";
import type { CoreTypeDescriptor } from "@airalogy/protocol-kernel";

export const SUPPORTED_LANGUAGES: ReadonlySet<string> = new Set([
  "bash",
  "javascript",
  "json",
  "python",
  "r",
  "sql",
  "text",
  "toml",
  "typescript",
  "yaml",
]);

const SORTED_LANGUAGES = [...SUPPORTED_LANGUAGES].sort();

const CODE_PARAM_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  properties: {
    language: { enum: SORTED_LANGUAGES },
    max_lines: { type: "integer", minimum: 1, maximum: 100000 },
    check_syntax: { type: "boolean" },
  },
};

const CODE_WIRE_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["type_uri", "language", "source"],
  properties: {
    type_uri: { const: "airalogy.code/source-code" },
    language: { enum: SORTED_LANGUAGES },
    source: { type: "string" },
    filename: { type: "string", maxLength: 255 },
  },
};

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "code",
  name: "Airalogy Source Code Type",
  description:
    "Parameterized source-code type with static syntax checking and lazy isolated 4-mode editor widget.",
  version: "1.0.0",
  kind: "type",
  layer: "foundation",
  trustTier: "official_isolated",
  deps: [pluginDep("airalogy.core")],
  hostCaps: [],
  types: [
    {
      type_uri: "airalogy.code/source-code",
      type_version: 1,
      title: "Source Code",
      description:
        "Parameterized source code snippet with optional language pinning and syntax checking.",
      param_schema: CODE_PARAM_SCHEMA,
      wire_value_schema: CODE_WIRE_SCHEMA,
      validator: {
        entrypoint: "@airalogy/plugin-code:validateSourceCode",
        execution_mode: "in_process_pure",
      },
      serializers: {
        mcp_policy: {
          readable: true,
          writable: true,
          max_inline_bytes: 262144,
        },
        tabular_codec: {
          supported: false,
          cell_format: null,
        },
      },
      widgets: widgetDef("@airalogy/plugin-code", { density: "panel" }),
      fallback: {
        strategy: "text_template",
        template: "{{language}} ({{source.length}} chars)",
      },
    },
  ],
});

interface PyToken {
  kind: "ident" | "number" | "string" | "op" | "open" | "close" | "colon" | "semicolon" | "comma" | "at";
  text: string;
  line: number;
}

interface PyLogicalLine {
  indent: number;
  startLine: number;
  tokens: PyToken[];
}

const PY_HARD_KEYWORDS = new Set([
  "False",
  "None",
  "True",
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "class",
  "continue",
  "def",
  "del",
  "elif",
  "else",
  "except",
  "finally",
  "for",
  "from",
  "global",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "nonlocal",
  "not",
  "or",
  "pass",
  "raise",
  "return",
  "try",
  "while",
  "with",
  "yield",
]);

const COMPOUND_HEADER_KEYWORDS = new Set([
  "if",
  "elif",
  "else",
  "for",
  "while",
  "try",
  "except",
  "finally",
  "with",
]);

const BARE_BLOCK_KEYWORDS = new Set(["else", "try", "finally"]);

const MATCHING_BRACKET: Record<string, string> = {
  "(": ")",
  "[": "]",
  "{": "}",
};

const MULTI_CHAR_OPS = [
  "**=",
  "//=",
  "<<=",
  ">>=",
  "...",
  ":=",
  "->",
  "==",
  "!=",
  "<=",
  ">=",
  "**",
  "//",
  "<<",
  ">>",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "@=",
];

const NUMBER_RE =
  /^(?:0[xX][0-9a-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|\d[\d_]*(?:\.[\d_]*)?(?:[eE][+-]?[\d_]+)?[jJ]?|\.\d[\d_]*(?:[eE][+-]?[\d_]+)?[jJ]?)/;
const IDENT_RE = /^[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF]*/;
const STR_PREFIX_RE = /^[rRuUbBfF]{1,2}(?=['"])/;

/** Pure zero-execution static Python syntax checker (lexical, bracket, header, and indentation checks). */
function checkPythonSyntax(source: string): { line: number; message: string } | null {
  const src = source.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const len = src.length;
  let pos = 0;
  let line = 1;
  let atLineStart = true;

  const bracketStack: Array<{ ch: string; line: number }> = [];
  const logicalLines: PyLogicalLine[] = [];
  let curTokens: PyToken[] = [];
  let curIndent = 0;
  let curStartLine = 1;
  let lineHasIndent = false;

  const flushLogicalLine = () => {
    if (curTokens.length > 0) {
      logicalLines.push({
        indent: curIndent,
        startLine: curStartLine,
        tokens: curTokens,
      });
      curTokens = [];
    }
    lineHasIndent = false;
  };

  while (pos < len) {
    if (atLineStart && bracketStack.length === 0 && !lineHasIndent) {
      let spaces = 0;
      let tabs = 0;
      let scan = pos;
      while (scan < len && (src[scan] === " " || src[scan] === "\t")) {
        if (src[scan] === " ") spaces += 1;
        else tabs += 1;
        scan += 1;
      }
      const nextCh = src[scan];
      if (nextCh === undefined) {
        pos = scan;
        break;
      }
      if (nextCh === "\n") {
        pos = scan + 1;
        line += 1;
        continue;
      }
      if (nextCh === "#") {
        pos = scan;
        while (pos < len && src[pos] !== "\n") pos += 1;
        if (pos < len && src[pos] === "\n") {
          pos += 1;
          line += 1;
        }
        continue;
      }
      if (spaces > 0 && tabs > 0) {
        return { line, message: "inconsistent use of tabs and spaces in indentation" };
      }
      curIndent = spaces + tabs * 8;
      curStartLine = line;
      lineHasIndent = true;
      pos = scan;
      atLineStart = false;
      continue;
    }

    const ch = src[pos]!;

    if (ch === " " || ch === "\t" || ch === "\f") {
      pos += 1;
      continue;
    }

    if (ch === "#") {
      while (pos < len && src[pos] !== "\n") pos += 1;
      continue;
    }

    if (ch === "\n") {
      pos += 1;
      line += 1;
      if (bracketStack.length === 0) {
        flushLogicalLine();
        atLineStart = true;
      }
      continue;
    }

    if (ch === "\\") {
      let scan = pos + 1;
      while (scan < len && (src[scan] === " " || src[scan] === "\t")) scan += 1;
      if (scan < len && src[scan] === "\n") {
        pos = scan + 1;
        line += 1;
        continue;
      }
      return { line, message: "unexpected character after line continuation character" };
    }

    // String literal (with optional prefix such as r, f, b, u, rf, rb)
    let strPrefixLen = 0;
    const prefixMatch = STR_PREFIX_RE.exec(src.slice(pos, pos + 4));
    if (prefixMatch) {
      strPrefixLen = prefixMatch[0].length;
    }
    const quotePos = pos + strPrefixLen;
    const quoteCh = src[quotePos];
    if ((strPrefixLen > 0 || ch === "'" || ch === '"') && (quoteCh === "'" || quoteCh === '"')) {
      const startLine = line;
      const isTriple =
        src[quotePos + 1] === quoteCh && src[quotePos + 2] === quoteCh;
      const delimLen = isTriple ? 3 : 1;
      pos = quotePos + delimLen;
      let closed = false;
      while (pos < len) {
        const sc = src[pos]!;
        if (sc === "\\") {
          pos += 1;
          if (pos < len) {
            if (src[pos] === "\n") line += 1;
            pos += 1;
          }
          continue;
        }
        if (isTriple) {
          if (sc === quoteCh && src[pos + 1] === quoteCh && src[pos + 2] === quoteCh) {
            pos += 3;
            closed = true;
            break;
          }
          if (sc === "\n") line += 1;
          pos += 1;
        } else {
          if (sc === "\n") {
            return { line: startLine, message: "unterminated string literal" };
          }
          if (sc === quoteCh) {
            pos += 1;
            closed = true;
            break;
          }
          pos += 1;
        }
      }
      if (!closed) {
        return {
          line: startLine,
          message: isTriple ? "unterminated triple-quoted string literal" : "unterminated string literal",
        };
      }
      curTokens.push({ kind: "string", text: quoteCh, line: startLine });
      continue;
    }

    if (ch === "(" || ch === "[" || ch === "{") {
      bracketStack.push({ ch, line });
      curTokens.push({ kind: "open", text: ch, line });
      pos += 1;
      continue;
    }

    if (ch === ")" || ch === "]" || ch === "}") {
      const top = bracketStack.pop();
      if (!top) {
        return { line, message: `unmatched '${ch}'` };
      }
      if (MATCHING_BRACKET[top.ch] !== ch) {
        return {
          line,
          message: `closing parenthesis '${ch}' does not match opening parenthesis '${top.ch}' on line ${top.line}`,
        };
      }
      curTokens.push({ kind: "close", text: ch, line });
      pos += 1;
      continue;
    }

    const slice3 = src.slice(pos, pos + 3);
    const matchedOp = MULTI_CHAR_OPS.find((op) => slice3.startsWith(op));
    if (matchedOp) {
      curTokens.push({ kind: "op", text: matchedOp, line });
      pos += matchedOp.length;
      continue;
    }

    if (ch === ":") {
      curTokens.push({ kind: "colon", text: ":", line });
      pos += 1;
      continue;
    }
    if (ch === ";") {
      curTokens.push({ kind: "semicolon", text: ";", line });
      pos += 1;
      continue;
    }
    if (ch === ",") {
      curTokens.push({ kind: "comma", text: ",", line });
      pos += 1;
      continue;
    }
    if (ch === "@") {
      curTokens.push({ kind: "at", text: "@", line });
      pos += 1;
      continue;
    }

    const rest = src.slice(pos);
    const numMatch = NUMBER_RE.exec(rest);
    if (numMatch) {
      curTokens.push({ kind: "number", text: numMatch[0], line });
      pos += numMatch[0].length;
      continue;
    }

    const identMatch = IDENT_RE.exec(rest);
    if (identMatch) {
      curTokens.push({ kind: "ident", text: identMatch[0], line });
      pos += identMatch[0].length;
      continue;
    }

    if ("+-*/%=<>&|^~.".includes(ch)) {
      curTokens.push({ kind: "op", text: ch, line });
      pos += 1;
      continue;
    }

    return { line, message: `invalid syntax near '${ch}'` };
  }

  if (bracketStack.length > 0) {
    const unclosed = bracketStack[bracketStack.length - 1]!;
    return { line: unclosed.line, message: `'${unclosed.ch}' was never closed` };
  }
  flushLogicalLine();

  // Structural + indentation checks across logical lines
  const indentStack: number[] = [0];
  let expectBlock = false;
  let expectBlockLine = 0;

  for (const ll of logicalLines) {
    if (expectBlock) {
      if (ll.indent <= indentStack[indentStack.length - 1]!) {
        return {
          line: ll.startLine,
          message: `expected an indented block after statement on line ${expectBlockLine}`,
        };
      }
      indentStack.push(ll.indent);
      expectBlock = false;
    } else {
      const current = indentStack[indentStack.length - 1]!;
      if (ll.indent > current) {
        return { line: ll.startLine, message: "unexpected indent" };
      }
      while (ll.indent < indentStack[indentStack.length - 1]!) {
        indentStack.pop();
      }
      if (ll.indent !== indentStack[indentStack.length - 1]!) {
        return { line: ll.startLine, message: "unindent does not match any outer indentation level" };
      }
    }

    const toks = ll.tokens;
    const first = toks[0]!;

    // Reject impossible `(:` or `{:` tokens anywhere in the logical line
    for (let i = 1; i < toks.length; i += 1) {
      const prev = toks[i - 1]!;
      const curr = toks[i]!;
      if (curr.kind === "colon" && prev.kind === "open" && (prev.text === "(" || prev.text === "{")) {
        return { line: curr.line, message: `invalid syntax near '${prev.text}:'` };
      }
    }

    if (first.kind === "colon") {
      return { line: first.line, message: "invalid syntax" };
    }
    if (first.kind === "at") {
      continue;
    }

    const isAsync = first.kind === "ident" && first.text === "async" && toks.length >= 2;
    const headIdx = isAsync ? 1 : 0;
    const head = toks[headIdx]!;

    const findTopLevelColon = (fromIdx: number): number => {
      let depth = 0;
      for (let i = fromIdx; i < toks.length; i += 1) {
        const t = toks[i]!;
        if (t.kind === "open") depth += 1;
        else if (t.kind === "close") depth -= 1;
        else if (t.kind === "colon" && depth === 0) return i;
      }
      return -1;
    };

    if (head.kind === "ident" && head.text === "def") {
      const nameTok = toks[headIdx + 1];
      if (!nameTok || nameTok.kind !== "ident" || PY_HARD_KEYWORDS.has(nameTok.text)) {
        return { line: head.line, message: "invalid function definition" };
      }
      const openParen = toks[headIdx + 2];
      if (!openParen || openParen.kind !== "open" || openParen.text !== "(") {
        return { line: head.line, message: "expected '(' after function name" };
      }
      let depth = 0;
      let closeIdx = -1;
      for (let i = headIdx + 2; i < toks.length; i += 1) {
        const t = toks[i]!;
        if (t.kind === "open") {
          depth += 1;
        } else if (t.kind === "close") {
          depth -= 1;
          if (depth === 0) {
            closeIdx = i;
            break;
          }
        } else if (depth === 1 && t.kind === "colon") {
          const prev = toks[i - 1]!;
          if (
            prev.kind === "open" ||
            prev.kind === "comma" ||
            prev.kind === "colon" ||
            (prev.kind === "op" && (prev.text === "*" || prev.text === "**" || prev.text === "/"))
          ) {
            return { line: t.line, message: "invalid syntax in parameter list" };
          }
        }
      }
      if (closeIdx === -1) {
        return { line: openParen.line, message: "'(' was never closed" };
      }
      const colonIdx = findTopLevelColon(closeIdx + 1);
      if (colonIdx === -1) {
        return { line: head.line, message: "expected ':'" };
      }
      if (colonIdx === toks.length - 1) {
        expectBlock = true;
        expectBlockLine = head.line;
      }
      continue;
    }

    if (!isAsync && head.kind === "ident" && head.text === "class") {
      const nameTok = toks[1];
      if (!nameTok || nameTok.kind !== "ident" || PY_HARD_KEYWORDS.has(nameTok.text)) {
        return { line: head.line, message: "invalid class definition" };
      }
      const colonIdx = findTopLevelColon(2);
      if (colonIdx === -1) {
        return { line: head.line, message: "expected ':'" };
      }
      if (colonIdx === toks.length - 1) {
        expectBlock = true;
        expectBlockLine = head.line;
      }
      continue;
    }

    if (
      head.kind === "ident" &&
      COMPOUND_HEADER_KEYWORDS.has(head.text) &&
      (!isAsync || head.text === "for" || head.text === "with")
    ) {
      if (BARE_BLOCK_KEYWORDS.has(head.text)) {
        const nextTok = toks[headIdx + 1];
        if (!nextTok || nextTok.kind !== "colon") {
          return { line: head.line, message: `expected ':' after '${head.text}'` };
        }
        if (headIdx + 1 === toks.length - 1) {
          expectBlock = true;
          expectBlockLine = head.line;
        }
        continue;
      }
      const colonIdx = findTopLevelColon(headIdx + 1);
      if (colonIdx === -1) {
        return { line: head.line, message: "expected ':'" };
      }
      if (colonIdx === toks.length - 1) {
        expectBlock = true;
        expectBlockLine = head.line;
      }
    }
  }

  if (expectBlock) {
    return {
      line: expectBlockLine,
      message: `expected an indented block after statement on line ${expectBlockLine}`,
    };
  }

  return null;
}

function describeType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** Validate an `airalogy.code/source-code` value statically without executing code. */
export function validateSourceCode(
  value: unknown,
  params: Record<string, unknown>,
  path: string,
): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [`${path}: expected source-code object, got ${describeType(value)}`];
  }

  const obj = value as Record<string, unknown>;
  const errors: string[] = [];

  if (obj.type_uri !== "airalogy.code/source-code") {
    errors.push(`${path}: type_uri must be 'airalogy.code/source-code'`);
  }

  const lang = obj.language;
  if (typeof lang !== "string" || !SUPPORTED_LANGUAGES.has(lang)) {
    errors.push(`${path}: unsupported language '${String(lang)}'`);
    return errors;
  }

  const pinnedLang = params.language;
  if (pinnedLang !== undefined && pinnedLang !== null && lang !== pinnedLang) {
    errors.push(`${path}: expected pinned language '${String(pinnedLang)}', got '${lang}'`);
  }

  const source = obj.source;
  if (typeof source !== "string") {
    errors.push(`${path}: source must be a string`);
    return errors;
  }

  const maxLines = params.max_lines;
  const lineCount = source ? source.split("\n").length : 0;
  if (maxLines !== undefined && maxLines !== null && lineCount > Math.trunc(Number(maxLines))) {
    errors.push(`${path}: source has ${lineCount} lines, exceeding max_lines=${String(maxLines)}`);
  }

  const checkSyntax = params.check_syntax !== undefined ? Boolean(params.check_syntax) : true;
  if (checkSyntax && source.trim()) {
    if (lang === "python") {
      const syntaxErr = checkPythonSyntax(source);
      if (syntaxErr) {
        errors.push(`${path}: invalid Python syntax at line ${syntaxErr.line}: ${syntaxErr.message}`);
      }
    } else if (lang === "json") {
      try {
        JSON.parse(source);
      } catch (exc) {
        const msg = exc instanceof Error ? exc.message : String(exc);
        errors.push(`${path}: invalid JSON syntax: ${msg}`);
      }
    } else if (lang === "toml") {
      try {
        parseToml(source);
      } catch (exc) {
        const msg = exc instanceof Error ? exc.message : String(exc);
        errors.push(`${path}: invalid TOML syntax: ${msg}`);
      }
    }
  }

  return errors;
}

export function createPlugin(): PluginDefinition {
  const sourceCodeDescriptor: CoreTypeDescriptor = {
    type_uri: "airalogy.code/source-code",
    kind: "object",
    tabular_supported: false,
    format_hint: null,
    validator: validateSourceCode,
    wire_schema: CODE_WIRE_SCHEMA,
    param_schema: CODE_PARAM_SCHEMA,
  };

  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    typeDescriptors: {
      "airalogy.code/source-code": sourceCodeDescriptor,
    },
  });
}

export const createCodePlugin = createPlugin;
export default createPlugin;
