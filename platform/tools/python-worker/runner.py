#!/usr/bin/env python3
"""Standalone pure-stdlib Airalogy Python Scientific Compute Worker (ADR-008).

Zero Airalogy SDK dependencies. Invoked on demand by the TypeScript Host via stdin/stdout JSON
ONLY when a protocol explicitly declares `runtime.kind = "python-worker"`.

Security invariants:
- Confines sys.path strictly to the target protocol directory.
- Redirects user stdout to stderr so JSON RPC stays clean.
- Exposes least-privilege WorkerRuntime allowing reads ONLY from staged input artifacts
  and writes ONLY into the isolated operation output staging directory.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import importlib.util
import inspect
import json
import re
import sys
from pathlib import Path
from typing import Any

_SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9._-]+")


class WorkerRuntime:
    def __init__(
        self,
        *,
        staging_in_dir: Path | None,
        staging_out_dir: Path | None,
        staged_inputs: dict[str, dict[str, Any]],
    ) -> None:
        self._in_dir = staging_in_dir.resolve() if staging_in_dir else None
        self._out_dir = staging_out_dir.resolve() if staging_out_dir else None
        self._staged_inputs = dict(staged_inputs)
        self._out_counter = 0

    def _resolve_artifact_id(self, file_ref: dict[str, Any] | str) -> str:
        if isinstance(file_ref, dict):
            aid = file_ref.get("artifact_id")
            if isinstance(aid, str) and aid:
                return aid
        elif isinstance(file_ref, str) and file_ref:
            return file_ref
        raise ValueError(f"Expected airalogy.core/file-ref dict or artifact_id, got {file_ref!r}")

    def artifact_path(self, file_ref: dict[str, Any] | str) -> Path:
        aid = self._resolve_artifact_id(file_ref)
        if self._in_dir is None or aid not in self._staged_inputs:
            raise PermissionError(
                f"Artifact {aid!r} was not staged as a declared input for this worker execution."
            )
        rel = str(self._staged_inputs[aid]["rel_path"])
        target = (self._in_dir / rel).resolve()
        target.relative_to(self._in_dir)
        return target

    def read_artifact_bytes(self, file_ref: dict[str, Any] | str) -> bytes:
        return self.artifact_path(file_ref).read_bytes()

    def read_artifact_text(self, file_ref: dict[str, Any] | str, encoding: str = "utf-8") -> str:
        return self.read_artifact_bytes(file_ref).decode(encoding)

    def write_artifact_bytes(
        self,
        filename: str,
        data: bytes,
        media_type: str = "application/octet-stream",
    ) -> dict[str, Any]:
        if self._out_dir is None:
            raise RuntimeError("Artifact output staging directory is not configured for this worker.")
        self._out_dir.mkdir(parents=True, exist_ok=True)
        self._out_counter += 1
        safe_name = _SAFE_NAME_RE.sub("_", Path(filename).name).strip("._") or "artifact.bin"
        rel_name = f"{self._out_counter:03d}_{safe_name}"
        target = (self._out_dir / rel_name).resolve()
        target.relative_to(self._out_dir)
        target.write_bytes(data)
        digest = f"sha256:{hashlib.sha256(data).hexdigest()}"
        return {
            "$airalogy_staged_artifact": rel_name,
            "filename": safe_name,
            "media_type": media_type,
            "sha256": digest,
            "size_bytes": len(data),
        }


def _load_entrypoint(protocol_dir: Path, entrypoint: str) -> Any:
    if ":" not in entrypoint:
        raise ValueError(f"Invalid entrypoint syntax: {entrypoint!r}")
    rel_file, func_name = entrypoint.split(":", 1)
    root = protocol_dir.resolve()
    target = (root / rel_file).resolve()
    try:
        target.relative_to(root)
    except ValueError as exc:
        raise ValueError(f"Entrypoint escapes protocol directory: {rel_file!r}") from exc
    if not target.is_file():
        raise FileNotFoundError(f"Entrypoint file not found: {rel_file!r}")

    if str(root) not in sys.path:
        sys.path.insert(0, str(root))

    spec = importlib.util.spec_from_file_location("_airalogy_user_assigner", target)
    if spec is None or spec.loader is None:
        raise ImportError(f"Unable to load module spec from {rel_file!r}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    fn = getattr(module, func_name, None)
    if fn is None or not callable(fn):
        raise AttributeError(f"Callable {func_name!r} not found in {rel_file!r}")
    return fn


def _accepts_runtime_arg(fn: Any) -> bool:
    sig = inspect.signature(fn)
    positional = [
        p
        for p in sig.parameters.values()
        if p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
    ]
    has_varargs = any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in sig.parameters.values())
    return has_varargs or len(positional) >= 2


def main() -> int:
    rpc_out = sys.stdout
    try:
        raw = sys.stdin.read()
        request = json.loads(raw)
        protocol_dir = Path(request["protocol_dir"])
        entrypoint = str(request["entrypoint"])
        inputs = dict(request.get("inputs") or {})
        staging_in_dir = Path(request["staging_in_dir"]) if request.get("staging_in_dir") else None
        staging_out_dir = Path(request["staging_out_dir"]) if request.get("staging_out_dir") else None
        staged_inputs = dict(request.get("staged_inputs") or {})

        runtime = WorkerRuntime(
            staging_in_dir=staging_in_dir,
            staging_out_dir=staging_out_dir,
            staged_inputs=staged_inputs,
        )

        with contextlib.redirect_stdout(sys.stderr):
            fn = _load_entrypoint(protocol_dir, entrypoint)
            if _accepts_runtime_arg(fn):
                res = fn(inputs, runtime)
            else:
                res = fn(inputs)
            if inspect.isawaitable(res):
                res = asyncio.run(res)

        if not isinstance(res, dict):
            raise TypeError(f"Assigner must return a JSON dict, got {type(res).__name__}")

        rpc_out.write(json.dumps({"ok": True, "outputs": res}) + "\n")
        rpc_out.flush()
        return 0
    except Exception as exc:
        rpc_out.write(
            json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}) + "\n"
        )
        rpc_out.flush()
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
