"""Refresh or verify the released subset used by an offline product checkout."""

import argparse
import hashlib
import json
import subprocess
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
TARGETS = {
    "platform": "apps/api/app/services/work_item_standard",
    "bd": "scripts/work_item_standard",
}
SHARED = {
    "todo_summary.py": "spec/work-items/v1/todo_summary.py",
    "todo-summary.v1.schema.json": "schemas/work-items/todo-summary.v1.schema.json",
    "examples.json": "spec/work-items/v1/examples.json",
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("product", choices=TARGETS)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    dest = args.checkout / TARGETS[args.product]
    files = dict(SHARED)
    if args.product == "platform":
        files["protocol_tasks.py"] = (
            "packages/pypi/airalogy/src/airalogy/protocol_tasks.py"
        )
    revision = subprocess.check_output(
        ["git", "-C", ROOT, "log", "-1", "--format=%H", "--", *files.values()],
        text=True,
    ).strip()
    lock = {
        "repository": "https://github.com/airalogy/airalogy",
        "revision": revision,
        "version": 1,
        "files": {},
    }
    payloads = {}
    for name, source in files.items():
        data = (ROOT / source).read_bytes()
        committed = subprocess.check_output(
            ["git", "-C", ROOT, "show", f"{revision}:{source}"]
        )
        if committed != data:
            parser.error(
                f"Commit the canonical artifact before distributing it: {source}"
            )
        payloads[name] = data
        lock["files"][name] = {
            "path": source,
            "sha256": hashlib.sha256(data).hexdigest(),
        }
    payloads["standard.lock.json"] = (json.dumps(lock, indent=2) + "\n").encode()
    for name, data in payloads.items():
        path = dest / name
        if args.check:
            if not path.exists() or path.read_bytes() != data:
                parser.error(f"Outdated artifact: {path}")
        else:
            dest.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)


if __name__ == "__main__":
    main()
