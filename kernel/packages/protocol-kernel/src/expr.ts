/**
 * Constrained expr-v1 expression DSL parser and deterministic AST evaluator.
 * Compiles human-readable expressions into canonical expr_node JSON ASTs
 * with zero eval() and identical semantics across Server, Browser, and CLI.
 */

import {
  evaluateExpr,
  ExprEvaluationError,
  extractExprRefs,
  type ExprNode,
} from "@airalogy/spec";

export { evaluateExpr, ExprEvaluationError, extractExprRefs, type ExprNode };

export const ALLOWED_FUNCTIONS = new Set<string>([
  "round",
  "abs",
  "min",
  "max",
  "sum",
  "mean",
  "count",
  "coalesce",
  "concat",
]);

export class ExprParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExprParseError";
  }
}

type TokenKind = "SKIP" | "NUMBER" | "STRING" | "OP2" | "OP1" | "REF_OR_IDENT" | "EOF";

interface Token {
  readonly kind: TokenKind;
  readonly value: string;
  readonly pos: number;
}

const TOKEN_RE =
  /(?<SKIP>[ \t\r\n]+)|(?<NUMBER>\d+\.\d+|\d+)|(?<STRING>"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(?<OP2><=|>=|==|!=|&&|\|\|)|(?<OP1>[+\-*/<>!?:(),])|(?<REF_OR_IDENT>[a-zA-Z_][a-zA-Z0-9_]*(?:\[\*\])?(?:\.[a-zA-Z_][a-zA-Z0-9_]*)?)/y;

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let idx = 0;
  const len = source.length;
  while (idx < len) {
    TOKEN_RE.lastIndex = idx;
    const match = TOKEN_RE.exec(source);
    if (!match || !match.groups) {
      throw new ExprParseError(`Unexpected character '${source[idx]}' at position ${idx}`);
    }
    let kind: TokenKind = "EOF";
    for (const k of ["SKIP", "NUMBER", "STRING", "OP2", "OP1", "REF_OR_IDENT"] as const) {
      if (match.groups[k] !== undefined) {
        kind = k;
        break;
      }
    }
    const text = match[0];
    if (kind !== "SKIP") {
      tokens.push({ kind, value: text, pos: idx });
    }
    idx += text.length;
  }
  tokens.push({ kind: "EOF", value: "", pos: len });
  return tokens;
}

class ExprParser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.pos]!;
  }

  private consume(expectedValue?: string): Token {
    const tok = this.tokens[this.pos]!;
    if (expectedValue !== undefined && tok.value !== expectedValue) {
      throw new ExprParseError(
        `Expected '${expectedValue}' at position ${tok.pos}, got '${tok.value}'`,
      );
    }
    this.pos += 1;
    return tok;
  }

  parse(): ExprNode {
    const node = this.parseTernary();
    if (this.peek().kind !== "EOF") {
      const tok = this.peek();
      throw new ExprParseError(`Unexpected trailing token '${tok.value}' at position ${tok.pos}`);
    }
    return node;
  }

  private parseTernary(): ExprNode {
    const cond = this.parseOr();
    if (this.peek().value === "?") {
      this.consume("?");
      const thenNode = this.parseTernary();
      this.consume(":");
      const elseNode = this.parseTernary();
      return { op: "if_else", condition: cond, then: thenNode, else: elseNode };
    }
    return cond;
  }

  private parseOr(): ExprNode {
    let left = this.parseAnd();
    while (this.peek().value === "or" || this.peek().value === "||") {
      this.consume();
      const right = this.parseAnd();
      left = { op: "binary", operator: "or", left, right };
    }
    return left;
  }

  private parseAnd(): ExprNode {
    let left = this.parseEquality();
    while (this.peek().value === "and" || this.peek().value === "&&") {
      this.consume();
      const right = this.parseEquality();
      left = { op: "binary", operator: "and", left, right };
    }
    return left;
  }

  private parseEquality(): ExprNode {
    let left = this.parseComparison();
    while (this.peek().value === "==" || this.peek().value === "!=") {
      const op = this.consume().value === "==" ? "eq" : "ne";
      const right = this.parseComparison();
      left = { op: "binary", operator: op, left, right };
    }
    return left;
  }

  private parseComparison(): ExprNode {
    let left = this.parseAdditive();
    const opMap: Record<string, "lt" | "lte" | "gt" | "gte"> = {
      "<": "lt",
      "<=": "lte",
      ">": "gt",
      ">=": "gte",
    };
    while (this.peek().value in opMap) {
      const op = opMap[this.consume().value]!;
      const right = this.parseAdditive();
      left = { op: "binary", operator: op, left, right };
    }
    return left;
  }

  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative();
    while (this.peek().value === "+" || this.peek().value === "-") {
      const op = this.consume().value === "+" ? "add" : "sub";
      const right = this.parseMultiplicative();
      left = { op: "binary", operator: op, left, right };
    }
    return left;
  }

  private parseMultiplicative(): ExprNode {
    let left = this.parseUnary();
    while (this.peek().value === "*" || this.peek().value === "/") {
      const op = this.consume().value === "*" ? "mul" : "div";
      const right = this.parseUnary();
      left = { op: "binary", operator: op, left, right };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    if (this.peek().value === "-") {
      this.consume("-");
      return { op: "unary", operator: "neg", operand: this.parseUnary() };
    }
    if (this.peek().value === "!" || this.peek().value === "not") {
      this.consume();
      return { op: "unary", operator: "not", operand: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExprNode {
    const tok = this.peek();
    if (tok.value === "(") {
      this.consume("(");
      const expr = this.parseTernary();
      this.consume(")");
      return expr;
    }
    if (tok.kind === "NUMBER") {
      this.consume();
      const val = tok.value.includes(".")
        ? Number.parseFloat(tok.value)
        : Number.parseInt(tok.value, 10);
      return { op: "literal", value: val };
    }
    if (tok.kind === "STRING") {
      this.consume();
      const inner = tok.value.slice(1, -1);
      const unescaped = inner
        .replaceAll('\\"', '"')
        .replaceAll("\\'", "'")
        .replaceAll("\\n", "\n")
        .replaceAll("\\t", "\t")
        .replaceAll("\\\\", "\\");
      return { op: "literal", value: unescaped };
    }
    if (tok.kind === "REF_OR_IDENT") {
      this.consume();
      if (tok.value === "true") return { op: "literal", value: true };
      if (tok.value === "false") return { op: "literal", value: false };
      if (tok.value === "null") return { op: "literal", value: null };
      if (this.peek().value === "(") {
        this.consume("(");
        const args: ExprNode[] = [];
        if (this.peek().value !== ")") {
          args.push(this.parseTernary());
          while (this.peek().value === ",") {
            this.consume(",");
            args.push(this.parseTernary());
          }
        }
        this.consume(")");
        if (tok.value === "if_else") {
          if (args.length !== 3) {
            throw new ExprParseError("if_else() requires exactly 3 arguments");
          }
          return { op: "if_else", condition: args[0]!, then: args[1]!, else: args[2]! };
        }
        if (!ALLOWED_FUNCTIONS.has(tok.value)) {
          throw new ExprParseError(
            `Disallowed function '${tok.value}'; allowed: ${[...ALLOWED_FUNCTIONS].sort().join(", ")}`,
          );
        }
        if (args.length === 0) {
          throw new ExprParseError(`Function '${tok.value}' requires at least 1 argument`);
        }
        return {
          op: "call",
          fn: tok.value as Extract<ExprNode, { op: "call" }>["fn"],
          args,
        };
      }
      return { op: "ref", path: tok.value };
    }
    throw new ExprParseError(`Unexpected token '${tok.value}' at position ${tok.pos}`);
  }
}

export function parseExpr(source: string): ExprNode {
  return new ExprParser(tokenize(source)).parse();
}
