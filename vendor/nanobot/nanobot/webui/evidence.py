"""Conversation evidence trays and project-level evidence groups.

A tray belongs to one chat inside a project; named groups belong to the
project and can be referenced from any other chat. Items keep a source
locator so the reader or file preview can jump back to the original.
"""

from __future__ import annotations

import json
import os
import tempfile
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from nanobot.security.workspace_access import WorkspaceScope
from nanobot.webui.file_preview import WebUIFilePreviewError, resolve_file_path

EVIDENCE_DIR = Path(".research") / "evidence"
STATE_FILE = "state.json"
SCHEMA_VERSION = 1
MAX_ITEMS = 100
MAX_GROUPS = 50
MAX_NAME_CHARS = 200
MAX_QUOTE_CHARS = 4000
MAX_NOTE_CHARS = 20_000
MAX_TITLE_CHARS = 300
MAX_PAGE = 10_000
MAX_RECTS = 200

_LOCK = threading.RLock()


class EvidenceError(ValueError):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _state_path(scope: WorkspaceScope) -> Path:
    return scope.project_path / EVIDENCE_DIR / STATE_FILE


def _empty_state() -> dict[str, Any]:
    return {"version": SCHEMA_VERSION, "trays": {}, "groups": []}


def _load(scope: WorkspaceScope) -> dict[str, Any]:
    path = _state_path(scope)
    if not path.exists():
        return _empty_state()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise EvidenceError(500, "evidence store is unreadable") from exc
    if not isinstance(data, dict) or data.get("version") != SCHEMA_VERSION:
        raise EvidenceError(500, "evidence store has an unsupported version")
    if not isinstance(data.get("trays"), dict) or not isinstance(data.get("groups"), list):
        raise EvidenceError(500, "evidence store is malformed")
    return data


def _write(scope: WorkspaceScope, data: dict[str, Any]) -> None:
    path = _state_path(scope)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True)
        fd, temporary = tempfile.mkstemp(
            prefix=f".{path.stem}.", suffix=".tmp", dir=path.parent,
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
                fh.write(payload)
                fh.write("\n")
            os.replace(temporary, path)
        except BaseException:
            try:
                os.unlink(temporary)
            except OSError:
                pass
            raise
    except OSError as exc:
        raise EvidenceError(500, "failed to save evidence") from exc


def _text(value: Any, *, limit: int, field: str, allow_empty: bool = True) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise EvidenceError(400, f"{field} must be text")
    text = value.strip()
    if not allow_empty and not text:
        raise EvidenceError(400, f"{field} is required")
    if len(text) > limit:
        raise EvidenceError(400, f"{field} is too long")
    return text


def _page(value: Any) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= MAX_PAGE:
        raise EvidenceError(400, "page must be a positive integer")
    return value


def _rects(value: Any) -> list[dict[str, float]]:
    if not isinstance(value, list) or not value or len(value) > MAX_RECTS:
        raise EvidenceError(400, "selection rectangles are required")
    result: list[dict[str, float]] = []
    for item in value:
        if not isinstance(item, dict):
            raise EvidenceError(400, "invalid selection rectangle")
        try:
            numbers = {axis: float(item.get(axis)) for axis in ("x", "y", "w", "h")}
        except (TypeError, ValueError) as exc:
            raise EvidenceError(400, "invalid selection rectangle") from exc
        x, y, w, h = (numbers[axis] for axis in ("x", "y", "w", "h"))
        if not all(0.0 <= v <= 1.0 for v in (x, y, w, h)) or w <= 0 or h <= 0:
            raise EvidenceError(400, "selection rectangle is outside the page")
        result.append({
            "x": round(x, 6),
            "y": round(y, 6),
            "w": round(w, 6),
            "h": round(h, 6),
        })
    return result


def _resolve_file(scope: WorkspaceScope, raw: Any) -> tuple[str, str]:
    try:
        resolved = resolve_file_path(raw if isinstance(raw, str) else "", scope=scope)
    except WebUIFilePreviewError as exc:
        raise EvidenceError(exc.status, exc.message) from exc
    try:
        relative = resolved.relative_to(scope.project_path).as_posix()
    except ValueError:
        relative = resolved.as_posix()
    return relative, resolved.name


def _source_key(item: dict[str, Any]) -> str:
    if item.get("kind") == "paper":
        quote = item.get("quote") if isinstance(item.get("quote"), str) else ""
        return f"paper:{item.get('paper_path')}:{item.get('page')}:{' '.join(quote.split())}"
    if item.get("kind") == "file":
        return f"file:{item.get('path')}"
    return f"note:{item.get('text')}"


def _new_item(scope: WorkspaceScope, raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise EvidenceError(400, "invalid evidence item")
    kind = raw.get("kind")
    title = _text(raw.get("title"), limit=MAX_TITLE_CHARS, field="title")
    if kind == "paper":
        paper_path, name = _resolve_file(scope, raw.get("paper_path"))
        if not paper_path.lower().endswith(".pdf"):
            raise EvidenceError(415, "paper evidence must point to a PDF")
        return {
            "id": "ev_" + uuid.uuid4().hex,
            "kind": "paper",
            "paper_path": paper_path,
            "page": _page(raw.get("page")),
            "rects": _rects(raw.get("rects")),
            "quote": _text(raw.get("quote"), limit=MAX_QUOTE_CHARS, field="quote"),
            "source_id": _text(raw.get("source_id"), limit=120, field="source_id"),
            "title": title or name,
            "added_at": _now(),
        }
    if kind == "file":
        relative, name = _resolve_file(scope, raw.get("path"))
        return {
            "id": "ev_" + uuid.uuid4().hex,
            "kind": "file",
            "path": relative,
            "name": name,
            "title": title or name,
            "added_at": _now(),
        }
    if kind == "note":
        text = _text(raw.get("text"), limit=MAX_NOTE_CHARS, field="text", allow_empty=False)
        return {
            "id": "ev_" + uuid.uuid4().hex,
            "kind": "note",
            "text": text,
            "title": title or "笔记",
            "added_at": _now(),
        }
    raise EvidenceError(400, "invalid evidence kind")


def _tray(data: dict[str, Any], session_key: str) -> list[dict[str, Any]]:
    tray = data["trays"].get(session_key)
    if not isinstance(tray, list):
        tray = []
        data["trays"][session_key] = tray
    return tray


def _add_to_tray(data: dict[str, Any], session_key: str, item: dict[str, Any]) -> dict[str, Any]:
    tray = _tray(data, session_key)
    key = _source_key(item)
    for existing in tray:
        if _source_key(existing) == key:
            return existing
    if len(tray) >= MAX_ITEMS:
        raise EvidenceError(400, "evidence tray is full")
    tray.append(item)
    return item


def read_evidence(scope: WorkspaceScope, session_key: str) -> dict[str, Any]:
    with _LOCK:
        data = _load(scope)
        return {"tray": list(_tray(data, session_key)), "groups": data["groups"]}


def add_evidence(
    scope: WorkspaceScope, session_key: str, raw: Any,
) -> dict[str, Any]:
    with _LOCK:
        data = _load(scope)
        item = _new_item(scope, raw)
        item = _add_to_tray(data, session_key, item)
        _write(scope, data)
        return {"tray": _tray(data, session_key), "groups": data["groups"], "item": item}


def remove_evidence(
    scope: WorkspaceScope, session_key: str, item_id: str,
) -> dict[str, Any]:
    with _LOCK:
        data = _load(scope)
        tray = _tray(data, session_key)
        remaining = [item for item in tray if item.get("id") != item_id]
        if len(remaining) == len(tray):
            raise EvidenceError(404, "evidence item not found")
        data["trays"][session_key] = remaining
        _write(scope, data)
        return {"tray": remaining, "groups": data["groups"]}


def clear_evidence(scope: WorkspaceScope, session_key: str) -> dict[str, Any]:
    with _LOCK:
        data = _load(scope)
        data["trays"][session_key] = []
        _write(scope, data)
        return {"tray": [], "groups": data["groups"]}


def save_group(
    scope: WorkspaceScope,
    session_key: str,
    name: str,
    item_ids: list[str] | None = None,
) -> dict[str, Any]:
    group_name = _text(name, limit=MAX_NAME_CHARS, field="name", allow_empty=False)
    with _LOCK:
        data = _load(scope)
        tray = _tray(data, session_key)
        if item_ids:
            wanted = set(item_ids)
            items = [item for item in tray if item.get("id") in wanted]
        else:
            items = list(tray)
        if not items:
            raise EvidenceError(400, "select at least one evidence item")
        now = _now()
        existing = next(
            (group for group in data["groups"] if group.get("name") == group_name), None,
        )
        if existing is None:
            if len(data["groups"]) >= MAX_GROUPS:
                raise EvidenceError(400, "too many evidence groups")
            existing = {
                "id": "eg_" + uuid.uuid4().hex,
                "name": group_name,
                "created_at": now,
                "items": [],
            }
            data["groups"].append(existing)
        existing["items"] = items
        existing["updated_at"] = now
        _write(scope, data)
        return {"tray": tray, "groups": data["groups"], "group": existing}


def reference_group(
    scope: WorkspaceScope, session_key: str, group_id: str,
) -> dict[str, Any]:
    with _LOCK:
        data = _load(scope)
        group = next((item for item in data["groups"] if item.get("id") == group_id), None)
        if group is None:
            raise EvidenceError(404, "evidence group not found")
        tray = _tray(data, session_key)
        if len(tray) + len(group.get("items", [])) > MAX_ITEMS:
            raise EvidenceError(400, "evidence tray is full")
        added = []
        for item in group.get("items", []):
            if not isinstance(item, dict):
                continue
            clone = {**item, "id": "ev_" + uuid.uuid4().hex, "added_at": _now()}
            added.append(_add_to_tray(data, session_key, clone))
        _write(scope, data)
        return {"tray": _tray(data, session_key), "groups": data["groups"], "added": added}


def delete_group(scope: WorkspaceScope, group_id: str) -> dict[str, Any]:
    with _LOCK:
        data = _load(scope)
        remaining = [item for item in data["groups"] if item.get("id") != group_id]
        if len(remaining) == len(data["groups"]):
            raise EvidenceError(404, "evidence group not found")
        data["groups"] = remaining
        _write(scope, data)
        return {"groups": remaining}
