"""Paper reader storage: workspace-scoped PDFs and durable annotations.

Annotations belong to a paper inside one project directory. They live in
``<project>/.research/annotations`` so a project copy carries its reading
notes, and every conversation bound to that project reads the same file.
The PDF itself is never modified and the paper path is only used as an
identity hint: when a paper is renamed, a matching content hash recovers the
notes.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from nanobot.security.workspace_access import WorkspaceScope
from nanobot.webui.file_preview import WebUIFilePreviewError, resolve_file_path

ANNOTATION_DIR = Path(".research") / "annotations"
DISCUSSION_DIR = Path(".research") / "discussions"
SCHEMA_VERSION = 1
MAX_PDF_BYTES = 64 * 1024 * 1024
MAX_RECTS = 200
MAX_QUOTE_CHARS = 4000
MAX_CONTEXT_CHARS = 200
MAX_NOTE_CHARS = 8000
MAX_TRANSLATION_CHARS = 20_000
MAX_QUESTION_CHARS = 4000
MAX_ANSWER_CHARS = 20_000
MAX_EVIDENCE_ITEMS = 20
MAX_LANGUAGE_CHARS = 32
MAX_MODEL_CHARS = 100
MAX_PAGE = 10_000
COLORS = frozenset({"yellow", "green", "blue", "red"})
STYLES = frozenset({"highlight", "underline", "note"})
KINDS = frozenset({"annotation", "citation"})

_STORE_LOCK = threading.RLock()
_SHA_LOCK = threading.Lock()
_SHA_CACHE: dict[tuple[str, int, int], str] = {}


class PaperReaderError(ValueError):
    """Raised when a paper or annotation request cannot be served."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


# -- identity ---------------------------------------------------------------


def _sha256_for(path: Path) -> str:
    stat = path.stat()
    key = (str(path), stat.st_size, stat.st_mtime_ns)
    with _SHA_LOCK:
        cached = _SHA_CACHE.get(key)
        if cached:
            return cached
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    value = digest.hexdigest()
    with _SHA_LOCK:
        if len(_SHA_CACHE) > 512:
            _SHA_CACHE.clear()
        _SHA_CACHE[key] = value
    return value


def _normalized_paper_path(resolved: Path, scope: WorkspaceScope) -> str:
    try:
        return resolved.relative_to(scope.project_path).as_posix()
    except ValueError:
        return resolved.as_posix()


def _paper_key(paper_path: str) -> str:
    return hashlib.sha256(f"paper:{paper_path}".encode("utf-8")).hexdigest()


def _resolve_pdf(raw_path: str | None, scope: WorkspaceScope) -> tuple[Path, str, str, int]:
    resolved = resolve_file_path(raw_path, scope=scope)
    if resolved.suffix.lower() != ".pdf":
        raise PaperReaderError(415, "only PDF documents can be opened in the paper reader")
    try:
        size = resolved.stat().st_size
        with resolved.open("rb") as fh:
            prefix = fh.read(5)
    except OSError as exc:
        raise PaperReaderError(500, "failed to read document") from exc
    if prefix != b"%PDF-":
        raise PaperReaderError(415, "file is not a PDF document")
    if size > MAX_PDF_BYTES:
        raise PaperReaderError(413, "PDF is too large for the reader (maximum 64 MiB)")
    return resolved, _normalized_paper_path(resolved, scope), _sha256_for(resolved), size


# -- store ------------------------------------------------------------------


def _store_path(scope: WorkspaceScope, paper_path: str) -> Path:
    return scope.project_path / ANNOTATION_DIR / f"{_paper_key(paper_path)[:32]}.json"


def _empty_store(paper_path: str, sha256: str, display_path: str) -> dict[str, Any]:
    return {
        "version": SCHEMA_VERSION,
        "revision": 0,
        "paper": {
            "path": paper_path,
            "display_path": display_path,
            "sha256": sha256,
            "page_count": None,
        },
        "annotations": [],
        "translations": [],
    }


def _find_by_content(
    scope: WorkspaceScope, sha256: str, current_store: Path,
) -> Path | None:
    directory = scope.project_path / ANNOTATION_DIR
    try:
        candidates = list(directory.glob("*.json"))
    except OSError:
        return None
    for candidate in candidates:
        if candidate == current_store:
            continue
        try:
            data = json.loads(candidate.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        paper = data.get("paper") if isinstance(data, dict) else None
        if isinstance(paper, dict) and paper.get("sha256") == sha256:
            return candidate
    return None


def _load_store(
    scope: WorkspaceScope, paper_path: str, sha256: str, display_path: str,
) -> dict[str, Any]:
    store_path = _store_path(scope, paper_path)
    with _STORE_LOCK:
        source = store_path if store_path.exists() else _find_by_content(scope, sha256, store_path)
        if source is None:
            return _empty_store(paper_path, sha256, display_path)
        try:
            data = json.loads(source.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise PaperReaderError(500, "annotation store is unreadable") from exc
        if not isinstance(data, dict) or data.get("version") != SCHEMA_VERSION:
            raise PaperReaderError(500, "annotation store has an unsupported version")
        paper = data.get("paper")
        if not isinstance(paper, dict) or not isinstance(data.get("annotations"), list):
            raise PaperReaderError(500, "annotation store is malformed")
        if not isinstance(data.get("translations"), list):
            data["translations"] = []
        for item in data.get("annotations", []):
            if not isinstance(item, dict):
                continue
            item.setdefault("color", "yellow")
            item.setdefault("style", "highlight")
            item.setdefault("display_quote", "")
            item.setdefault("note", "")
            item.setdefault("quote", "")
            item.setdefault("prefix", "")
            item.setdefault("suffix", "")
        # A renamed paper keeps its notes: refresh identity fields and move the
        # file to the key derived from the current path.
        if source != store_path:
            data["paper"] = {
                **paper,
                "path": paper_path,
                "display_path": display_path,
                "sha256": sha256,
            }
            _write_store(scope, paper_path, data)
            try:
                source.unlink()
            except OSError:
                pass
        return data


def _write_store(scope: WorkspaceScope, paper_path: str, data: dict[str, Any]) -> None:
    store_path = _store_path(scope, paper_path)
    try:
        store_path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True)
        fd, temporary = tempfile.mkstemp(
            prefix=f".{store_path.stem}.", suffix=".tmp", dir=store_path.parent,
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
                fh.write(payload)
                fh.write("\n")
            os.replace(temporary, store_path)
        except BaseException:
            try:
                os.unlink(temporary)
            except OSError:
                pass
            raise
    except OSError as exc:
        raise PaperReaderError(500, "failed to save annotations") from exc


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


# -- validation -------------------------------------------------------------


def _require_text(value: Any, *, limit: int, field: str, allow_empty: bool = True) -> str:
    if not isinstance(value, str):
        raise PaperReaderError(400, f"{field} must be text")
    text = value.strip() if field != "quote" else value
    if not allow_empty and not text.strip():
        raise PaperReaderError(400, f"{field} is required")
    if len(text) > limit:
        raise PaperReaderError(400, f"{field} is too long")
    return text


def _optional_text(value: Any, *, limit: int, field: str) -> str:
    if value is None:
        return ""
    return _require_text(value, limit=limit, field=field)


def _validate_rects(value: Any) -> list[dict[str, float]]:
    if not isinstance(value, list) or not value:
        raise PaperReaderError(400, "selection rectangles are required")
    if len(value) > MAX_RECTS:
        raise PaperReaderError(400, "too many selection rectangles")
    rects: list[dict[str, float]] = []
    for item in value:
        if not isinstance(item, dict):
            raise PaperReaderError(400, "invalid selection rectangle")
        numbers: dict[str, float] = {}
        for axis in ("x", "y", "w", "h"):
            raw = item.get(axis)
            if not isinstance(raw, (int, float)) or isinstance(raw, bool):
                raise PaperReaderError(400, "invalid selection rectangle")
            numbers[axis] = float(raw)
        x, y, w, h = (numbers[axis] for axis in ("x", "y", "w", "h"))
        if not all(0.0 <= v <= 1.0 for v in (x, y, w, h)) or w <= 0 or h <= 0:
            raise PaperReaderError(400, "selection rectangle is outside the page")
        if x + w > 1.001 or y + h > 1.001:
            raise PaperReaderError(400, "selection rectangle is outside the page")
        rects.append({
            "x": round(x, 6),
            "y": round(y, 6),
            "w": round(w, 6),
            "h": round(h, 6),
        })
    return rects


def _validate_page(value: Any) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= MAX_PAGE:
        raise PaperReaderError(400, "page must be a positive integer")
    return value


def _validate_kind(value: Any) -> str:
    kind = value if isinstance(value, str) else "annotation"
    if kind not in KINDS:
        raise PaperReaderError(400, "invalid annotation kind")
    return kind


def _validate_color(value: Any) -> str:
    color = value if isinstance(value, str) else "yellow"
    if color not in COLORS:
        raise PaperReaderError(400, "invalid annotation color")
    return color


def _validate_style(value: Any) -> str:
    style = value if isinstance(value, str) else "highlight"
    if style not in STYLES:
        raise PaperReaderError(400, "invalid annotation style")
    return style


# -- public API -------------------------------------------------------------


def paper_state_payload(scope: WorkspaceScope, raw_path: str | None) -> dict[str, Any]:
    resolved, paper_path, sha256, size = _resolve_pdf(raw_path, scope)
    display_path = _display_path(resolved, scope.project_path)
    store = _load_store(scope, paper_path, sha256, display_path)
    paper = store["paper"]
    page_count = paper.get("page_count")
    annotations = [item for item in store["annotations"] if item.get("kind") == "annotation"]
    citations = [item for item in store["annotations"] if item.get("kind") == "citation"]
    return {
        "paper": {
            "path": paper_path,
            "display_path": display_path,
            "project_path": str(scope.project_path),
            "sha256": sha256,
            "size": size,
            "page_count": page_count if isinstance(page_count, int) else None,
        },
        "annotations": annotations,
        "citations": citations,
        "translations": store.get("translations", []),
        "revision": store.get("revision", 0),
    }


def add_annotation(
    scope: WorkspaceScope,
    raw_path: str | None,
    payload: dict[str, Any],
    *,
    kind: str = "annotation",
) -> dict[str, Any]:
    resolved, paper_path, sha256, size = _resolve_pdf(raw_path, scope)
    display_path = _display_path(resolved, scope.project_path)
    with _STORE_LOCK:
        store = _load_store(scope, paper_path, sha256, display_path)
        record_kind = _validate_kind(payload.get("kind", kind))
        now = _now()
        record = {
            "id": ("cite_" if record_kind == "citation" else "an_") + uuid.uuid4().hex,
            "kind": record_kind,
            "page": _validate_page(payload.get("page")),
            "rects": _validate_rects(payload.get("rects")),
            "quote": _require_text(payload.get("quote", ""), limit=MAX_QUOTE_CHARS, field="quote"),
            "prefix": _optional_text(payload.get("prefix"), limit=MAX_CONTEXT_CHARS, field="prefix"),
            "suffix": _optional_text(payload.get("suffix"), limit=MAX_CONTEXT_CHARS, field="suffix"),
            "note": _optional_text(payload.get("note"), limit=MAX_NOTE_CHARS, field="note"),
            "color": _validate_color(payload.get("color")),
            "style": _validate_style(payload.get("style")),
            "display_quote": _optional_text(
                payload.get("display_quote"), limit=MAX_QUOTE_CHARS, field="display_quote",
            ),
            "created_at": now,
            "updated_at": now,
        }
        if record_kind == "annotation" and not record["note"] and not record["quote"]:
            raise PaperReaderError(400, "annotation needs a note or a text selection")
        store["annotations"].append(record)
        store["paper"]["sha256"] = sha256
        page_count = _page_count(payload.get("page_count"))
        if page_count is not None:
            store["paper"]["page_count"] = page_count
        store["revision"] = _bump_revision(store)
        _write_store(scope, paper_path, store)
    return {**paper_state_payload_from(scope, paper_path, sha256, display_path, size, store),
            "annotation": record}


def update_annotation(
    scope: WorkspaceScope,
    raw_path: str | None,
    annotation_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    resolved, paper_path, sha256, size = _resolve_pdf(raw_path, scope)
    display_path = _display_path(resolved, scope.project_path)
    with _STORE_LOCK:
        store = _load_store(scope, paper_path, sha256, display_path)
        record = _find_record(store, annotation_id)
        if "note" in payload:
            record["note"] = _optional_text(payload.get("note"), limit=MAX_NOTE_CHARS, field="note")
        if "color" in payload:
            record["color"] = _validate_color(payload.get("color"))
        if "style" in payload:
            record["style"] = _validate_style(payload.get("style"))
        if "display_quote" in payload:
            record["display_quote"] = _optional_text(
                payload.get("display_quote"), limit=MAX_QUOTE_CHARS, field="display_quote",
            )
        record["updated_at"] = _now()
        store["revision"] = _bump_revision(store)
        _write_store(scope, paper_path, store)
    return {**paper_state_payload_from(scope, paper_path, sha256, display_path, size, store),
            "annotation": record}


def delete_annotation(
    scope: WorkspaceScope,
    raw_path: str | None,
    annotation_id: str,
) -> dict[str, Any]:
    resolved, paper_path, sha256, size = _resolve_pdf(raw_path, scope)
    display_path = _display_path(resolved, scope.project_path)
    with _STORE_LOCK:
        store = _load_store(scope, paper_path, sha256, display_path)
        before = len(store["annotations"])
        store["annotations"] = [
            item for item in store["annotations"] if item.get("id") != annotation_id
        ]
        if len(store["annotations"]) == before:
            raise PaperReaderError(404, "annotation not found")
        store["revision"] = _bump_revision(store)
        _write_store(scope, paper_path, store)
    return paper_state_payload_from(scope, paper_path, sha256, display_path, size, store)


def _translation_key(item: dict[str, Any]) -> tuple[Any, str, str]:
    quote = item.get("quote") if isinstance(item.get("quote"), str) else ""
    language = item.get("target_language") if isinstance(item.get("target_language"), str) else ""
    return (item.get("page"), " ".join(quote.split()), language)


def _validated_translation_target(payload: dict[str, Any]) -> dict[str, Any]:
    quote = _require_text(payload.get("quote", ""), limit=MAX_QUOTE_CHARS, field="quote", allow_empty=False)
    language = payload.get("target_language")
    language = _require_text(
        language if isinstance(language, str) else "简体中文",
        limit=MAX_LANGUAGE_CHARS,
        field="target_language",
        allow_empty=False,
    )
    return {
        "page": _validate_page(payload.get("page")),
        "rects": _validate_rects(payload.get("rects")),
        "quote": quote,
        "prefix": _optional_text(payload.get("prefix"), limit=MAX_CONTEXT_CHARS, field="prefix"),
        "suffix": _optional_text(payload.get("suffix"), limit=MAX_CONTEXT_CHARS, field="suffix"),
        "target_language": language,
    }


def lookup_translation(
    scope: WorkspaceScope, raw_path: str | None, payload: dict[str, Any],
) -> dict[str, Any] | None:
    """Return the saved translation for this selection, if one exists.

    Reopening a paper must not re-run the model for passages the researcher
    already translated."""
    resolved, paper_path, sha256, _size = _resolve_pdf(raw_path, scope)
    display_path = _display_path(resolved, scope.project_path)
    target = _validated_translation_target(payload)
    with _STORE_LOCK:
        store = _load_store(scope, paper_path, sha256, display_path)
        wanted = _translation_key(target)
        for item in store.get("translations", []):
            if isinstance(item, dict) and _translation_key(item) == wanted:
                return {**item, "cached": True}
    return None


def upsert_translation(
    scope: WorkspaceScope,
    raw_path: str | None,
    payload: dict[str, Any],
    *,
    text: str,
    model: str,
) -> dict[str, Any]:
    resolved, paper_path, sha256, size = _resolve_pdf(raw_path, scope)
    display_path = _display_path(resolved, scope.project_path)
    target = _validated_translation_target(payload)
    translation_text = _require_text(
        text, limit=MAX_TRANSLATION_CHARS, field="translation", allow_empty=False,
    )
    model_name = _require_text(
        model or "unknown", limit=MAX_MODEL_CHARS, field="model", allow_empty=False,
    )
    with _STORE_LOCK:
        store = _load_store(scope, paper_path, sha256, display_path)
        wanted = _translation_key(target)
        now = _now()
        record: dict[str, Any] | None = None
        for item in store["translations"]:
            if isinstance(item, dict) and _translation_key(item) == wanted:
                record = item
                break
        if record is None:
            record = {
                "id": "tr_" + uuid.uuid4().hex,
                "created_at": now,
                **target,
            }
            store["translations"].append(record)
        else:
            record.update(target)
        record.update({
            "text": translation_text,
            "model": model_name,
            "updated_at": now,
        })
        store["revision"] = _bump_revision(store)
        _write_store(scope, paper_path, store)
    return {
        **paper_state_payload_from(scope, paper_path, sha256, display_path, size, store),
        "translation": record,
    }


def translations_index(
    scope: WorkspaceScope, raw_path: str | None,
) -> dict[tuple[Any, str, str], dict[str, Any]]:
    resolved, paper_path, sha256, _size = _resolve_pdf(raw_path, scope)
    display_path = _display_path(resolved, scope.project_path)
    with _STORE_LOCK:
        store = _load_store(scope, paper_path, sha256, display_path)
        return {
            _translation_key(item): item
            for item in store.get("translations", [])
            if isinstance(item, dict)
        }


def upsert_translations(
    scope: WorkspaceScope,
    raw_path: str | None,
    entries: list[dict[str, Any]],
    *,
    model: str,
) -> dict[str, Any]:
    """Save several page blocks in one atomic write after a batch translation."""
    resolved, paper_path, sha256, size = _resolve_pdf(raw_path, scope)
    display_path = _display_path(resolved, scope.project_path)
    model_name = _require_text(
        model or "unknown", limit=MAX_MODEL_CHARS, field="model", allow_empty=False,
    )
    validated: list[tuple[dict[str, Any], str]] = []
    for entry in entries:
        target = _validated_translation_target(entry)
        text = _require_text(
            entry.get("text", ""), limit=MAX_TRANSLATION_CHARS,
            field="translation", allow_empty=False,
        )
        validated.append((target, text))
    with _STORE_LOCK:
        store = _load_store(scope, paper_path, sha256, display_path)
        index = {
            _translation_key(item): item
            for item in store["translations"]
            if isinstance(item, dict)
        }
        now = _now()
        for target, text in validated:
            key = _translation_key(target)
            record = index.get(key)
            if record is None:
                record = {
                    "id": "tr_" + uuid.uuid4().hex,
                    "created_at": now,
                    **target,
                }
                store["translations"].append(record)
                index[key] = record
            else:
                record.update(target)
            record.update({
                "text": text,
                "model": model_name,
                "updated_at": now,
            })
        store["revision"] = _bump_revision(store)
        _write_store(scope, paper_path, store)
    return paper_state_payload_from(scope, paper_path, sha256, display_path, size, store)


def delete_translation(
    scope: WorkspaceScope, raw_path: str | None, translation_id: str,
) -> dict[str, Any]:
    resolved, paper_path, sha256, size = _resolve_pdf(raw_path, scope)
    display_path = _display_path(resolved, scope.project_path)
    with _STORE_LOCK:
        store = _load_store(scope, paper_path, sha256, display_path)
        before = len(store["translations"])
        store["translations"] = [
            item for item in store["translations"] if item.get("id") != translation_id
        ]
        if len(store["translations"]) == before:
            raise PaperReaderError(404, "translation not found")
        store["revision"] = _bump_revision(store)
        _write_store(scope, paper_path, store)
    return paper_state_payload_from(scope, paper_path, sha256, display_path, size, store)


def read_paper_document(
    scope: WorkspaceScope, raw_path: str | None,
) -> tuple[Path, int]:
    resolved, _paper_path, _sha256, size = _resolve_pdf(raw_path, scope)
    return resolved, size


def _page_count(value: Any) -> int | None:
    if isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= MAX_PAGE:
        return value
    return None


def _bump_revision(store: dict[str, Any]) -> int:
    revision = store.get("revision")
    return (revision if isinstance(revision, int) else 0) + 1


def _find_record(store: dict[str, Any], annotation_id: str) -> dict[str, Any]:
    for item in store["annotations"]:
        if isinstance(item, dict) and item.get("id") == annotation_id:
            return item
    raise PaperReaderError(404, "annotation not found")


def _display_path(resolved: Path, project_path: Path) -> str:
    try:
        return resolved.relative_to(project_path).as_posix()
    except ValueError:
        return resolved.name


def paper_state_payload_from(
    scope: WorkspaceScope,
    paper_path: str,
    sha256: str,
    display_path: str,
    size: int,
    store: dict[str, Any],
) -> dict[str, Any]:
    annotations = [item for item in store["annotations"] if item.get("kind") == "annotation"]
    citations = [item for item in store["annotations"] if item.get("kind") == "citation"]
    return {
        "paper": {
            "path": paper_path,
            "display_path": display_path,
            "project_path": str(scope.project_path),
            "sha256": sha256,
            "size": size,
            "page_count": store["paper"].get("page_count"),
        },
        "annotations": annotations,
        "citations": citations,
        "translations": store.get("translations", []),
        "revision": store.get("revision", 0),
    }


def find_paper_record_by_sha(
    scope: WorkspaceScope, sha256: str,
) -> dict[str, Any] | None:
    """Find a project annotation store whose paper content matches this PDF.

    The library copy has a different path from the project's copy; matching by
    content keeps project notes and message locators reusable across both.
    """
    if not sha256:
        return None
    directory = scope.project_path / ANNOTATION_DIR
    if not directory.is_dir():
        return None
    try:
        candidates = list(directory.glob("*.json"))
    except OSError:
        return None
    for candidate in candidates:
        try:
            data = json.loads(candidate.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        paper = data.get("paper") if isinstance(data, dict) else None
        if isinstance(paper, dict) and paper.get("sha256") == sha256:
            path = paper.get("path")
            if isinstance(path, str) and path:
                return paper
    return None


def sanitize_annotation_id(value: str) -> str:
    if not re.fullmatch(r"(an|cite)_[a-f0-9]{32}", value):
        raise PaperReaderError(400, "invalid annotation id")
    return value


def sanitize_translation_id(value: str) -> str:
    if not re.fullmatch(r"tr_[a-f0-9]{32}", value):
        raise PaperReaderError(400, "invalid translation id")
    return value


# -- paper Q&A -------------------------------------------------------------

PAPER_THREAD_KEY = "paper-reader"


def _validate_selection_payload(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise PaperReaderError(400, "invalid selection")
    kind = value.get("kind")
    return {
        "page": _validate_page(value.get("page")),
        "rects": _validate_rects(value.get("rects")),
        "quote": _require_text(
            value.get("quote", ""), limit=MAX_QUOTE_CHARS, field="quote",
        ),
        "prefix": _optional_text(value.get("prefix"), limit=MAX_CONTEXT_CHARS, field="prefix"),
        "suffix": _optional_text(value.get("suffix"), limit=MAX_CONTEXT_CHARS, field="suffix"),
        "kind": kind if kind in {"text", "figure"} else "text",
    }


def _evidence_payload(value: Any) -> list[dict[str, Any]]:
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > MAX_EVIDENCE_ITEMS:
        raise PaperReaderError(400, "invalid evidence list")
    evidence: list[dict[str, Any]] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        evidence.append({
            "page": _validate_page(item.get("page")),
            "rects": _validate_rects(item.get("rects")),
            "quote": _require_text(item.get("quote", ""), limit=MAX_QUOTE_CHARS, field="quote"),
        })
    return evidence


def _discussion_file(
    scope: WorkspaceScope, paper_path: str, session_key: str,
) -> Path:
    session_hash = hashlib.sha256(f"session:{session_key}".encode("utf-8")).hexdigest()[:32]
    return (
        scope.project_path
        / DISCUSSION_DIR
        / _paper_key(paper_path)[:32]
        / f"{session_hash}.json"
    )


def read_discussions(
    scope: WorkspaceScope, raw_path: str | None, session_key: str,
) -> list[dict[str, Any]]:
    _resolved, paper_path, _sha, _size = _resolve_pdf(raw_path, scope)
    path = _discussion_file(scope, paper_path, session_key)
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise PaperReaderError(500, "discussion store is unreadable") from exc
    items = data.get("discussions") if isinstance(data, dict) else None
    if not isinstance(items, list):
        raise PaperReaderError(500, "discussion store is malformed")
    return [item for item in items if isinstance(item, dict)]


def read_paper_thread(
    scope: WorkspaceScope, raw_path: str | None, session_key: str,
) -> list[dict[str, Any]]:
    """Share new turns by document and keep the current session's legacy turns visible."""
    items = read_discussions(scope, raw_path, PAPER_THREAD_KEY)
    if session_key != PAPER_THREAD_KEY:
        items.extend(read_discussions(scope, raw_path, session_key))
    return sorted(items, key=lambda item: str(item.get("created_at") or ""))


def add_discussion(
    scope: WorkspaceScope,
    raw_path: str | None,
    session_key: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    _resolved, paper_path, _sha, _size = _resolve_pdf(raw_path, scope)
    question = _require_text(
        payload.get("question"), limit=MAX_QUESTION_CHARS,
        field="question", allow_empty=False,
    )
    answer = _require_text(
        payload.get("answer"), limit=MAX_ANSWER_CHARS,
        field="answer", allow_empty=False,
    )
    record = {
        "id": "ds_" + uuid.uuid4().hex,
        "question": question,
        "answer": answer,
        "selection": _validate_selection_payload(payload.get("selection")),
        "evidence": _evidence_payload(payload.get("evidence")),
        "insufficient": payload.get("insufficient") is True,
        "created_at": _now(),
    }
    if payload.get("selection_attached") is False:
        record["selection_attached"] = False
    path = _discussion_file(scope, paper_path, session_key)
    with _STORE_LOCK:
        discussions = read_discussions(scope, raw_path, session_key)
        discussions.append(record)
        _write_discussion_file(path, {
            "version": SCHEMA_VERSION,
            "paper_path": paper_path,
            "session_key": session_key,
            "discussions": discussions,
        })
    return record


def delete_discussion(
    scope: WorkspaceScope,
    raw_path: str | None,
    session_key: str,
    discussion_id: str,
) -> None:
    _resolved, paper_path, _sha, _size = _resolve_pdf(raw_path, scope)
    path = _discussion_file(scope, paper_path, session_key)
    with _STORE_LOCK:
        discussions = read_discussions(scope, raw_path, session_key)
        remaining = [item for item in discussions if item.get("id") != discussion_id]
        if len(remaining) == len(discussions):
            raise PaperReaderError(404, "discussion not found")
        _write_discussion_file(path, {
            "version": SCHEMA_VERSION,
            "paper_path": paper_path,
            "session_key": session_key,
            "discussions": remaining,
        })


def _write_discussion_file(path: Path, data: dict[str, Any]) -> None:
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
        raise PaperReaderError(500, "failed to save discussion") from exc


def sanitize_discussion_id(value: str) -> str:
    if not re.fullmatch(r"ds_[a-f0-9]{32}", value):
        raise PaperReaderError(400, "invalid discussion id")
    return value
