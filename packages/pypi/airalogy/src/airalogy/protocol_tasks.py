"""Task declarations for host applications using the v1 AIMD grammar."""

import ast
import re


def parse_task(content):
    """Parse literals only. No expression evaluation or account resolution."""
    match = re.match(r"\s*([A-Za-z][A-Za-z0-9_]*)\s*", content)
    if not match:
        raise ValueError("Expected a task identifier")
    task = {"id": match[1]}
    cursor = match.end()
    option = re.compile(
        r""",\s*(title|role)\s*=\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*"""
    )
    while cursor < len(content):
        match = option.match(content, cursor)
        if not match or match[1] in task:
            raise ValueError("Expected optional quoted title and role")
        key, literal = match.groups()
        value = ast.literal_eval(literal)
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"Task {key} must be a non-empty quoted string")
        task[key] = value.strip()
        cursor = match.end()
    return task


def task_literal_ranges(source):
    """Markdown example blocks and code spans must never become assignments."""
    ranges = []
    fence = None
    offset = 0
    for line in source.splitlines(keepends=True):
        body = re.sub(r"^(?: {0,3}>[ \t]?)*", "", line)
        marker = re.match(r"^ {0,3}(\x60{3,}|~{3,})(.*)$", body.rstrip("\r\n"))
        if fence is not None:
            if (
                marker
                and marker[1][0] == fence[0]
                and len(marker[1]) >= len(fence)
                and not marker[2].strip()
            ):
                ranges.append((start, offset + len(line)))
                fence = None
        elif marker:
            start, fence = offset, marker[1]
        elif body.startswith(("    ", "\t")):
            ranges.append((offset, offset + len(line)))
        offset += len(line)
    if fence is not None:
        ranges.append((start, len(source)))
    ranges.extend(
        m.span()
        for m in re.finditer(
            r"<!--[\s\S]*?(?:-->|\Z)|(?<!\x60)(\x60+)(?!\x60)[\s\S]*?(?<!\x60)\1(?!\x60)",
            source,
        )
    )
    return ranges


def parse_task_source(source):
    """Return native AIMD declarations and the plain-text projection for older readers."""
    if not re.search(r"\{\{\s*task\s*\|", source):
        return [], source
    from airalogy.markdown import parse_aimd
    from airalogy.markdown.lexer import Lexer
    from airalogy.markdown.tokens import TokenType

    if not any(token.type == TokenType.TASK for token in Lexer(source).tokenize()):
        return [], source
    nodes = parse_aimd(source)["templates"]["task"]
    line_starts = [0, *(match.end() for match in re.finditer("\n", source))]
    declarations = []
    parts = []
    previous = 0
    for node in nodes:
        task = {"id": node["name"], **{key: node[key] for key in ("title", "role") if key in node}}
        declarations.append(task)
        start = line_starts[node["start_line"] - 1] + node["start_col"] - 1
        end = line_starts[node["end_line"] - 1] + node["end_col"]
        label = " · ".join(filter(None, (task.get("title", task["id"]), task.get("role"))))
        # An older Markdown renderer must treat user-supplied labels as plain text.
        parts.extend((source[previous:start], "".join(f"&#{ord(c)};" for c in label)))
        previous = end
    parts.append(source[previous:])
    return declarations, "".join(parts)


def task_declarations(source):
    return parse_task_source(source)[0]
