/**
 * Constrained expr-v1 AST evaluator for TypeScript / Browser Web Shell.
 *
 * Strictly mirrors `packages/protocol-kernel/src/airalogy_kernel/expr.py`
 * with zero `eval()`, zero `Function()`, and identical rounding/null/error semantics.
 */

export type ExprNode =
  | { op: "literal"; value: string | number | boolean | null }
  | { op: "ref"; path: string }
  | { op: "unary"; operator: "neg" | "not"; operand: ExprNode }
  | {
      op: "binary";
      operator:
        | "add"
        | "sub"
        | "mul"
        | "div"
        | "eq"
        | "ne"
        | "lt"
        | "lte"
        | "gt"
        | "gte"
        | "and"
        | "or";
      left: ExprNode;
      right: ExprNode;
    }
  | {
      op: "call";
      fn: "round" | "abs" | "min" | "max" | "sum" | "mean" | "count" | "coalesce" | "concat";
      args: ExprNode[];
    }
  | { op: "if_else"; condition: ExprNode; then: ExprNode; else: ExprNode };

export class ExprEvaluationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExprEvaluationError";
  }
}

/** A sign-off condition must be positively established, including when inputs are missing. */
export function checkGuardSatisfied(condition: ExprNode, inputs: Record<string, unknown>): boolean {
  try {
    return evaluateExpr(condition, Object.assign(Object.create(null), inputs)) === true;
  } catch {
    return false;
  }
}

export function extractExprRefs(node: ExprNode): string[] {
  const refs = new Set<string>();
  const walk = (cur: ExprNode): void => {
    switch (cur.op) {
      case "ref":
        refs.add(cur.path);
        break;
      case "unary":
        walk(cur.operand);
        break;
      case "binary":
        walk(cur.left);
        walk(cur.right);
        break;
      case "call":
        for (const arg of cur.args) walk(arg);
        break;
      case "if_else":
        walk(cur.condition);
        walk(cur.then);
        walk(cur.else);
        break;
      case "literal":
        break;
    }
  };
  walk(node);
  return [...refs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function normalizeNumber(value: number): number {
  if (!Number.isFinite(value)) {
    throw new ExprEvaluationError("Expression produced non-finite number");
  }
  return Object.is(value, -0) ? 0 : value;
}

function roundHalfAway(value: number, digits = 0): number {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const rounded = scaled >= 0 ? Math.floor(scaled + 0.5) : -Math.floor(-scaled + 0.5);
  return normalizeNumber(digits === 0 ? rounded : rounded / factor);
}

function resolveRef(
  path: string,
  context: Record<string, unknown>,
  row?: Record<string, unknown>,
): unknown {
  if (path.startsWith("row.")) {
    return row ? (row[path.slice(4)] ?? null) : null;
  }
  const starIdx = path.indexOf("[*].");
  if (starIdx !== -1) {
    const tableId = path.slice(0, starIdx);
    const colId = path.slice(starIdx + 4);
    const rows = context[tableId];
    if (!Array.isArray(rows)) {
      return [];
    }
    return rows.map((r) =>
      r && typeof r === "object" ? ((r as Record<string, unknown>)[colId] ?? null) : null,
    );
  }
  return context[path] ?? null;
}

function flattenNumericArgs(values: unknown[]): number[] {
  const nums: number[] = [];
  for (const item of values) {
    if (Array.isArray(item)) {
      for (const sub of item) {
        if (typeof sub === "number" && Number.isFinite(sub)) {
          nums.push(sub);
        }
      }
    } else if (typeof item === "number" && Number.isFinite(item)) {
      nums.push(item);
    }
  }
  return nums;
}

export function evaluateExpr(
  node: ExprNode,
  context: Record<string, unknown>,
  row?: Record<string, unknown>,
): unknown {
  switch (node.op) {
    case "literal":
      return node.value;
    case "ref":
      return resolveRef(node.path, context, row);
    case "unary": {
      const val = evaluateExpr(node.operand, context, row);
      if (node.operator === "neg") {
        if (val === null || val === undefined) return null;
        if (typeof val !== "number") {
          throw new ExprEvaluationError(`Cannot negate non-numeric value ${String(val)}`);
        }
        return normalizeNumber(-val);
      }
      if (node.operator === "not") {
        return !Boolean(val);
      }
      throw new ExprEvaluationError(`Unknown unary operator ${String(node.operator)}`);
    }
    case "binary": {
      if (node.operator === "and") {
        const left = evaluateExpr(node.left, context, row);
        return !Boolean(left) ? false : Boolean(evaluateExpr(node.right, context, row));
      }
      if (node.operator === "or") {
        const left = evaluateExpr(node.left, context, row);
        return Boolean(left) ? true : Boolean(evaluateExpr(node.right, context, row));
      }

      const left = evaluateExpr(node.left, context, row);
      const right = evaluateExpr(node.right, context, row);

      if (node.operator === "eq") {
        return left === right;
      }
      if (node.operator === "ne") {
        return left !== right;
      }

      if (left === null || left === undefined || right === null || right === undefined) {
        return null;
      }
      if (typeof left !== "number" || typeof right !== "number") {
        throw new ExprEvaluationError(`Operator '${node.operator}' requires numeric operands`);
      }
      switch (node.operator) {
        case "add":
          return normalizeNumber(left + right);
        case "sub":
          return normalizeNumber(left - right);
        case "mul":
          return normalizeNumber(left * right);
        case "div":
          if (right === 0) {
            throw new ExprEvaluationError("division_by_zero");
          }
          return normalizeNumber(left / right);
        case "lt":
          return left < right;
        case "lte":
          return left <= right;
        case "gt":
          return left > right;
        case "gte":
          return left >= right;
      }
    }
    case "if_else": {
      const cond = evaluateExpr(node.condition, context, row);
      return evaluateExpr(Boolean(cond) ? node.then : node.else, context, row);
    }
    case "call": {
      const evaluated = node.args.map((arg) => evaluateExpr(arg, context, row));
      switch (node.fn) {
        case "coalesce":
          for (const v of evaluated) {
            if (v !== null && v !== undefined) return v;
          }
          return null;
        case "concat":
          return evaluated.map((v) => (v === null || v === undefined ? "" : String(v))).join("");
        case "abs": {
          const v = evaluated[0];
          if (v === null || v === undefined) return null;
          if (typeof v !== "number") {
            throw new ExprEvaluationError("abs() requires a numeric argument");
          }
          return normalizeNumber(Math.abs(v));
        }
        case "round": {
          const v = evaluated[0];
          if (v === null || v === undefined) return null;
          if (typeof v !== "number") {
            throw new ExprEvaluationError("round() requires a numeric argument");
          }
          const digits = typeof evaluated[1] === "number" ? Math.trunc(evaluated[1]) : 0;
          return roundHalfAway(v, digits);
        }
        case "count":
          if (evaluated.length === 1 && Array.isArray(evaluated[0])) {
            return evaluated[0].filter((x) => x !== null && x !== undefined).length;
          }
          return evaluated.filter((x) => x !== null && x !== undefined).length;
        case "sum": {
          const nums = flattenNumericArgs(evaluated);
          return nums.length ? normalizeNumber(nums.reduce((a, b) => a + b, 0)) : 0;
        }
        case "mean": {
          const nums = flattenNumericArgs(evaluated);
          return nums.length ? normalizeNumber(nums.reduce((a, b) => a + b, 0) / nums.length) : null;
        }
        case "min": {
          const nums = flattenNumericArgs(evaluated);
          return nums.length ? normalizeNumber(Math.min(...nums)) : null;
        }
        case "max": {
          const nums = flattenNumericArgs(evaluated);
          return nums.length ? normalizeNumber(Math.max(...nums)) : null;
        }
      }
    }
  }
}
