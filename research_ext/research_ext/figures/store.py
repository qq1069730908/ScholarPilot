"""Atomic, session-scoped figure history and request receipts."""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

from research_ext.figures.models import (
    ACTIVE_STATES,
    FigureError,
    FigureScope,
    identifier,
)

_LOCK = threading.RLock()


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def atomic_bytes(path: Path, content: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".figure-", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(content)
            output.flush()
            os.fsync(output.fileno())
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def atomic_json(path: Path, value: Any) -> None:
    atomic_bytes(path, (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode())


class FigureStore:
    def __init__(self, scope: FigureScope):
        self.scope = scope
        self.workspace = scope.workspace.resolve()
        self.root = self._within(self.workspace / ".research" / "figures")

    def _within(self, path: Path) -> Path:
        resolved = path.resolve()
        if not resolved.is_relative_to(self.workspace):
            raise FigureError(403, "SCOPE_FORBIDDEN", "图稿路径超出工作区。")
        return resolved

    @contextmanager
    def transaction(self) -> Iterator[None]:
        with _LOCK:
            yield

    def folder(self, figure_id: str) -> Path:
        return self._within(self.root / identifier(figure_id, "figure_id"))

    def internal_file(self, figure_id: str, relative: str) -> Path:
        folder = self.folder(figure_id)
        path = self._within(folder / relative)
        if not path.is_relative_to(folder):
            raise FigureError(403, "SCOPE_FORBIDDEN", "文件不属于指定图稿。")
        return path

    def read(self, figure_id: str) -> dict[str, Any]:
        path = self._within(self.folder(figure_id) / "state.json")
        try:
            state = json.loads(path.read_text("utf-8"))
        except FileNotFoundError:
            raise FigureError(404, "FIGURE_NOT_FOUND", "图稿不存在。") from None
        except (OSError, ValueError):
            raise FigureError(500, "STORE_UNREADABLE", "图稿记录无法读取。") from None
        if not isinstance(state, dict) or state.get("schema_version") != 1 or state.get("id") != figure_id:
            raise FigureError(500, "STORE_UNREADABLE", "图稿记录格式无效。")
        if state.get("session_key") != self.scope.session_key:
            raise FigureError(404, "FIGURE_NOT_FOUND", "图稿不属于当前对话。")
        return state

    def write(self, state: dict[str, Any], *, bump_revision: bool = True) -> None:
        state["updated_at"] = now()
        if bump_revision:
            state["revision"] = state.get("revision", 0) + 1
        atomic_json(self._within(self.folder(state["id"]) / "state.json"), state)

    def list(self) -> list[dict[str, Any]]:
        if not self.root.exists():
            return []
        states = []
        for folder in self.root.iterdir():
            if not folder.name.startswith("fig_") or not folder.is_dir():
                continue
            try:
                state = self.read(folder.name)
            except FigureError as exc:
                if exc.status == 404:
                    continue
                raise
            states.append(state)
        return sorted(states, key=lambda s: s["updated_at"], reverse=True)

    def receipt(self, request_id: str, fingerprint: str) -> dict[str, Any] | None:
        for state in self.list():
            for receipt in state.get("requests", []):
                if receipt["request_id"] == request_id:
                    if receipt["fingerprint"] != fingerprint:
                        raise FigureError(409, "REQUEST_CONFLICT", "同一请求 ID 已用于不同的绘图内容。")
                    return state
        return None

    def create(self) -> dict[str, Any]:
        return {"schema_version": 1, "id": "fig_" + uuid4().hex, "session_key": self.scope.session_key,
                "status": "queued", "revision": 0, "created_at": now(), "updated_at": now(),
                "current_version_id": None, "versions": [], "requests": [], "error": None}

    def recover(self, active_ids: set[str], editable_ids: set[tuple[str, str]] | None = None) -> None:
        with self.transaction():
            for state in self.list():
                draft_interrupted = False
                changed = False
                if state["status"] in ACTIVE_STATES and state["id"] not in active_ids:
                    state["status"] = "needs_attention"
                    state["error"] = {"code": "INTERRUPTED", "message": "上次绘图处理已中断，请核对当前草稿和已有产物。", "retryable": False}
                    draft_interrupted = True
                    changed = True
                for version in state["versions"]:
                    if (version.get("editable", {}).get("status") in {"queued", "running"}
                        and (state["id"], version["id"]) not in (editable_ids or ())):
                        version["editable"] = {"status": "failed", "error": {
                            "code": "INTERRUPTED", "message": "可编辑图稿处理已中断，可以重新执行。", "retryable": True}}
                        changed = True
                if changed:
                    self.write(state, bump_revision=draft_interrupted)

    def save_asset(self, figure_id: str, version_id: str, content: bytes, extension: str) -> tuple[str, str]:
        asset_id = "asset_" + uuid4().hex
        relative = f"versions/{identifier(version_id)}/{asset_id}.{identifier(extension)}"
        atomic_bytes(self.internal_file(figure_id, relative), content)
        return asset_id, relative

    def asset(self, figure_id: str, asset_id: str) -> tuple[Path, dict[str, Any]]:
        identifier(asset_id, "asset_id")
        state = self.read(figure_id)
        candidates = [asset for version in state["versions"] for asset in version["assets"]]
        for ref in state.get("references", []):
            candidates.append({"id": ref["asset_id"], "file": ref["file"], "sha256": ref["sha256"],
                "mime": ref["mime"], "format": {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}[ref["mime"]], "role": "reference"})
        for asset in candidates:
            if asset["id"] == asset_id:
                path = self.internal_file(figure_id, asset["file"])
                if not path.is_file():
                    raise FigureError(404, "ASSET_NOT_FOUND", "图稿产物不存在。")
                if hashlib.sha256(path.read_bytes()).hexdigest() != asset.get("sha256"):
                    raise FigureError(409, "ASSET_CHANGED", "图稿产物已被修改，不能作为原版本交付。")
                return path, asset
        raise FigureError(404, "ASSET_NOT_FOUND", "图稿产物不存在。")


def public_state(state: dict[str, Any], *, detail: bool = True) -> dict[str, Any]:
    result = {key: value for key, value in state.items() if key not in {"schema_version", "session_key", "requests", "pending"}}
    result["figure_id"] = result.pop("id")
    references = state.get("references")
    if references is None:
        current = next((v for v in state["versions"] if v["id"] == state["current_version_id"]), None)
        references = current["references"] if current else []
    result["references"] = [{k: v for k, v in ref.items() if k != "file"} for ref in references]
    if detail:
        result["versions"] = [{**{k: v for k, v in version.items() if k not in {"sources", "references"}},
                               "references": [{k: v for k, v in ref.items() if k != "file"} for ref in version["references"]],
                               "assets": [{k: v for k, v in asset.items() if k != "file"} for asset in version["assets"]]}
                              for version in state["versions"]]
        if "draft" in state:
            result["draft"] = {**state["draft"]}
            if result["draft"].get("paper"):
                result["draft"]["paper"] = {k: v for k, v in result["draft"]["paper"].items() if k != "file"}
    else:
        result.pop("versions", None)
        result.pop("draft", None)
        if draft := state.get("draft"):
            result["draft_title"] = draft.get("extraction", {}).get("title") or draft.get("paper", {}).get("name")
        current = next((v for v in state["versions"] if v["id"] == state["current_version_id"]), None)
        result["version_count"] = len(state["versions"])
        if current:
            preview = next((asset for asset in current["assets"] if asset["role"] == "preview"), None)
            if preview is None:
                preview = next((asset for asset in current["assets"] if asset["role"] == "source"), None)
            if preview:
                result["preview_asset_id"] = preview["id"]
    return result
