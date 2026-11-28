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
    """Read declarations on hosts with either generation of the Airalogy SDK."""
    if not re.search(r"\{\{\s*task\s*\|", source):
        return [], source
    from airalogy.markdown import parse_aimd
    from airalogy.markdown.lexer import Lexer

    class TaskLexer(Lexer):
        TEMPLATE_START_PATTERN = re.compile(
            Lexer.TEMPLATE_START_PATTERN.pattern.replace(
                "var_table|", "task|var_table|", 1
            )
        )
        TOKEN_TYPE_MAP = {**Lexer.TOKEN_TYPE_MAP, "task": "task"}

    tasks = []
    lines = source.splitlines(keepends=True)
    offsets = [0]
    for line in lines:
        offsets.append(offsets[-1] + len(line))
    replacements = []
    excluded = task_literal_ranges(source)
    lexer = TaskLexer(source)
    for token in lexer.tokenize():
        if token.type != "task":
            continue
        position = token.position
        start = offsets[position.start_line - 1] + position.start_col - 1
        if any(lo <= start < hi for lo, hi in excluded) or lexer._is_escaped(start):
            continue
        task = parse_task(token.value)
        tasks.append(task)
        replacements.append((start, start + len(token.raw), task))
    display = source
    if tasks:
        # Older SDKs already enforce the common var/step/check identifier namespace.
        for start, end, task in reversed(replacements):
            source = source[:start] + "{{check|" + task["id"] + "}}" + source[end:]
            label = " · ".join(
                filter(None, (task.get("title", task["id"]), task.get("role")))
            )
            # Entities remain plain text even in older Markdown/AIMD renderers.
            safe = "".join("&#" + str(ord(c)) + ";" for c in label)
            display = display[:start] + safe + display[end:]
        parse_aimd(source)
    return tasks, display


def task_declarations(source):
    return parse_task_source(source)[0]
