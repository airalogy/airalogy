"""Airalogy work-items v1. Portable reference projection, with no runtime dependencies."""

from datetime import date, datetime


def todo_summary(
    *,
    instance,
    kind,
    record_id,
    assignee_id,
    title,
    status,
    href,
    due=None,
    time_zone=None,
    context_id="",
):
    """IDs are source-local. Resolve root-relative links against the authorized origin."""
    for value in (instance, kind, record_id, assignee_id, title, status, href):
        if not isinstance(value, str) or not value.strip():
            raise ValueError("Missing required work-item field")
    if not href.startswith("/") or href.startswith("//") or "\\" in href:
        raise ValueError("Expected a source-relative record link")
    deadline = None
    if due:
        if isinstance(due, str):
            due = datetime.fromisoformat(due) if "T" in due else date.fromisoformat(due)
        if isinstance(due, datetime) and due.utcoffset() is None:
            raise ValueError("A timed deadline requires an offset")
        deadline = {
            "value": due.isoformat(),
            "precision": "datetime" if isinstance(due, datetime) else "date",
            "time_zone": time_zone,
        }
    return {
        "version": 1,
        "instance": instance,
        "kind": kind,
        "id": record_id,
        "context_id": context_id,
        "assignee_id": assignee_id,
        "title": title,
        "status": status,
        "deadline": deadline,
        "href": href,
    }
