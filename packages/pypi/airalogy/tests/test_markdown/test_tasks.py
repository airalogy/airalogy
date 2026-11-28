import json
from pathlib import Path

import pytest
from airalogy.markdown import parse_aimd
from airalogy.markdown.errors import AimdParseError


def test_shared_task_declarations():
    fixture = (
        Path(__file__).resolve().parents[5]
        / "spec/fixtures/protocols/task-declarations"
    )
    from airalogy.protocol_tasks import task_declarations

    assert task_declarations(
        (fixture / "protocol/protocol.aimd").read_text()
    ) == json.loads((fixture / "expected.json").read_text())
    tasks = parse_aimd((fixture / "protocol/protocol.aimd").read_text())["templates"][
        "task"
    ]
    assert [
        {"id": t["name"], **{k: t[k] for k in ("title", "role") if k in t}}
        for t in tasks
    ] == json.loads((fixture / "expected.json").read_text())


@pytest.mark.parametrize(
    "source",
    [
        "{{task|review, role=user}}",
        "{{task|review, title=''}}",
        "{{task|a_b}}{{var|a__b}}",
        "{{task|review, role='a', role='b'}}",
        "{{task|review, assignee='someone'}}",
    ],
)
def test_invalid_task_declaration(source):
    with pytest.raises(AimdParseError):
        parse_aimd(source)
