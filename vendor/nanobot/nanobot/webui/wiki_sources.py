"""Resolve user-selected Wiki materials through the existing library and history."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import shutil
from contextlib import closing
from functools import lru_cache
from typing import TYPE_CHECKING, Any

import pypdfium2 as pdfium
from research_ext.wiki.evidence import WikiEvidenceIndex, compilation_passages
from research_ext.wiki.model import WikiError, normalized, text
from research_ext.wiki.notes import note_material

from nanobot.webui.paper_library import (
    LibraryError,
    library_root,
    version_document,
    version_meta,
    wiki_candidates,
)
from nanobot.webui.pdfium_runtime import PDFIUM_LOCK
from nanobot.webui.session_identity import is_valid_webui_chat_id, webui_chat_id
from nanobot.webui.transcript import build_webui_thread_response
from nanobot.webui.wiki_pdf import EXTRACTOR_VERSION, extract_wiki_pdf, render_evidence_page

if TYPE_CHECKING:
    from research_ext.wiki.store import WikiStore

    from nanobot.session.display_history import HistoryReader
    from nanobot.webui.ws_http import GatewayHTTPHandler

MAX_SELECTIONS = 6
MAX_PDF_PAGES = 20
MAX_CHAT_MESSAGES = 8
TOTAL_CHARS = 54_000
_BIBLIOGRAPHY = ("doi", "arxiv_id", "year", "venue", "authors", "imported_at")


def valid_session_key(value: Any) -> str:
    if not isinstance(value, str) or not is_valid_webui_chat_id(webui_chat_id(value)):
        raise WikiError(400, "INVALID_SESSION", "对话标识无效。")
    return value


class WikiSources:
    def __init__(self, handler: GatewayHTTPHandler):
        self.handler = handler
        self.library = library_root(handler.settings.config.path)

    def catalog(self) -> list[dict[str, Any]]:
        return wiki_candidates(self.library)

    def lifecycle_catalog(self) -> list[dict[str, Any]]:
        return wiki_candidates(self.library, include_unavailable=True)

    async def select(self, selections: Any, *, store: WikiStore | None = None) -> list[dict[str, Any]]:
        if not isinstance(selections, list) or not 1 <= len(selections) <= MAX_SELECTIONS:
            raise WikiError(400, "INVALID_REQUEST", f"一次请选择一至 {MAX_SELECTIONS} 项材料。")
        rows = []
        budget = TOTAL_CHARS // len(selections)
        for item in selections:
            if not isinstance(item, dict):
                raise WikiError(400, "INVALID_REQUEST", "所选材料格式无效。")
            kind = item.get("kind")
            if kind == "paper":
                rows.append(await asyncio.to_thread(self._paper, item, budget))
            elif kind == "chat":
                rows.append(await self._chat(item, budget))
            elif kind == "note" and store is not None:
                source = await asyncio.to_thread(lambda: store.note(store.current(), item.get("source_id")))
                rows.append(note_material(source, budget))
            else:
                raise WikiError(400, "INVALID_REQUEST", "请选择论文库中的 PDF、历史对话消息或已收录笔记。")
        return rows

    def _paper(self, item: dict[str, Any], budget: int) -> dict[str, Any]:
        paper = text(item.get("paper_id"), 128, "论文标识")
        version = text(item.get("version_id"), 128, "论文版本")
        raw_pages = item.get("pages")
        if raw_pages is not None and (
            not isinstance(raw_pages, list) or not 1 <= len(raw_pages) <= MAX_PDF_PAGES
            or any(type(page) is not int or page < 1 for page in raw_pages)
        ):
            raise WikiError(400, "INVALID_PAGES", f"一次可选一至 {MAX_PDF_PAGES} 个 PDF 页码。")
        meta = version_meta(self.library, paper, version)
        if meta["paper"].get("withdrawn_at"):
            raise WikiError(409, "SOURCE_NO_LONGER_CURRENT", "请先恢复这篇论文，再选取原文。")
        path = version_document(self.library, paper, version).resolve()
        if not path.is_relative_to(self.library.resolve()):
            raise WikiError(404, "SOURCE_UNAVAILABLE", "原文副本不可用。")
        passages = []
        try:
            with PDFIUM_LOCK, pdfium.PdfDocument(str(path)) as document:
                page_count = len(document)
                pages = sorted(set(raw_pages)) if raw_pages else list(range(1, min(page_count, MAX_PDF_PAGES) + 1))
                if pages and pages[-1] > page_count:
                    raise WikiError(400, "INVALID_PAGES", "所选页码超出 PDF 范围。")
                page_budget = min(5000, budget // max(1, len(pages)))
                for page in pages:
                    with closing(document[page - 1]) as pdf_page, closing(pdf_page.get_textpage()) as pdf_text:
                        excerpt = normalized(pdf_text.get_text_range().replace("\x00", ""))[:page_budget]
                    if excerpt:
                        passages.append({"anchor": f"P{page}", "text": excerpt})
        except (OSError, pdfium.PdfiumError, RuntimeError, ValueError) as error:
            raise WikiError(422, "SOURCE_UNREADABLE", "PDF 文本无法读取，请检查原文。") from error
        if not passages:
            raise WikiError(422, "SOURCE_NO_TEXT", "所选 PDF 页面没有可提取的文字。")
        return {
            "identity": f"paper:{paper}:{version}", "kind": "paper",
            "title": normalized(str(meta["paper"].get("title") or "论文"))[:220],
            "paper_id": paper, "version_id": version, "passages": passages,
        }

    def library_material(
        self, candidate: dict[str, Any], index: WikiEvidenceIndex, *, fresh: bool = False,
    ) -> dict[str, Any]:
        """Index complete PDF evidence, then fit the compilation model's context."""
        title = normalized(candidate["title"])[:220] or "论文"
        abstract = normalized(candidate["abstract"])[:6000]
        extras = [{"anchor": "TITLE", "text": title}]
        if abstract:
            extras.append({"anchor": "ABSTRACT", "text": abstract})
        source = {
            "identity": candidate["identity"], "kind": "paper", "title": title,
            "paper_id": candidate["paper_id"], "version_id": candidate["version_id"],
            **{name: candidate.get(name) for name in _BIBLIOGRAPHY},
            "checksum": candidate["checksum"],
        }
        stamp = self.material_stamp(candidate)
        cached = None if fresh else index.load(candidate["identity"], stamp)
        if cached is not None:
            return {**source, "index_stamp": stamp, "passages": [*extras, *compilation_passages(cached)]}
        coverage = {"pages": 0, "text_pages": 0, "ocr_pages": 0, "layout_pages": 0,
                    "unreadable_pages": [], "ocr_available": False}
        passages = []
        if candidate["version_id"]:
            path = version_document(self.library, candidate["paper_id"], candidate["version_id"]).resolve()
            if not path.is_relative_to(self.library.resolve()):
                raise WikiError(404, "SOURCE_UNAVAILABLE", "原文副本不可用。")
            if fresh and candidate["checksum"]:
                with path.open("rb") as original:
                    if hashlib.file_digest(original, "sha256").hexdigest() != candidate["checksum"]:
                        raise WikiError(422, "SOURCE_CHANGED", "论文副本与论文库记录不符。")
            coverage, passages = extract_wiki_pdf(path)
        if candidate["page_count"] and not coverage["pages"]:
            coverage["pages"] = candidate["page_count"]
            coverage["unreadable_pages"] = list(range(1, coverage["pages"] + 1))
        index.replace(source, stamp, coverage, passages)
        return {**source, "index_stamp": stamp, "passages": [*extras, *compilation_passages(passages)]}

    def review_passages(self, material: dict[str, Any], index: WikiEvidenceIndex) -> list[dict[str, Any]]:
        indexed = index.load(material["identity"], material["index_stamp"]) if material.get("index_stamp") else None
        return [*material["passages"], *(indexed or [])]

    def index_published_source(
        self, candidate: dict[str, Any], source: dict[str, Any], excerpts: tuple[tuple[str, str], ...],
        index: WikiEvidenceIndex,
    ) -> dict[str, Any] | None:
        """Index a legacy publication when its recorded evidence matches the current source."""
        if (source["identity"] != candidate["identity"] or source["paper_id"] != candidate["paper_id"]
            or (source.get("version_id") or None) != candidate["version_id"]
            or normalized(source["title"]) != (normalized(candidate["title"])[:220] or "论文")
            or (source.get("checksum") and source["checksum"] != candidate["checksum"])):
            return None
        if candidate["version_id"] and not candidate["checksum"]:
            raise WikiError(422, "SOURCE_UNAVAILABLE", "无法核对论文副本的校验和。")
        material = self.library_material(candidate, index, fresh=True)
        passages: dict[str, list[str]] = {}
        for item in self.review_passages(material, index):
            passages.setdefault(item["anchor"], []).append(normalized(item["text"]))
        missing = [(anchor, normalized(quote)) for anchor, quote in excerpts
                   if not any(normalized(quote) in part for part in passages.get(anchor, ()))]
        if not missing:
            return material
        if not candidate["version_id"] or any(re.fullmatch(r"P[1-9]\d*", anchor) is None for anchor, _ in missing):
            return None

        # Legacy selections read the original page as a whole. An exact quote
        # that spans two FTS chunks can still be verified in the PDF text layer.
        path = version_document(self.library, candidate["paper_id"], candidate["version_id"]).resolve()
        if not path.is_relative_to(self.library.resolve()):
            raise WikiError(404, "SOURCE_UNAVAILABLE", "原文副本不可用。")
        try:
            with PDFIUM_LOCK, pdfium.PdfDocument(str(path)) as document:
                for anchor in dict.fromkeys(anchor for anchor, _ in missing):
                    page = int(anchor[1:])
                    if page > len(document):
                        return None
                    with closing(document[page - 1]) as pdf_page, closing(pdf_page.get_textpage()) as pdf_text:
                        original = normalized(pdf_text.get_text_range().replace("\x00", ""))
                    if not original and not passages.get(anchor):
                        raise WikiError(422, "SOURCE_UNREADABLE", "原引文所在页暂无法提取文字。")
                    if any(quote not in original for location, quote in missing if location == anchor):
                        return None
        except (OSError, pdfium.PdfiumError, RuntimeError, ValueError) as error:
            raise WikiError(422, "SOURCE_UNREADABLE", "无法核对论文原文。") from error
        return material

    @staticmethod
    def material_stamp(candidate: dict[str, Any]) -> str:
        payload = [EXTRACTOR_VERSION, bool(shutil.which("tesseract")), candidate["checksum"], candidate["title"], candidate["abstract"],
                   *(candidate.get(key) for key in _BIBLIOGRAPHY)]
        return hashlib.sha256(json.dumps(payload, ensure_ascii=False).encode()).hexdigest()

    def paper_image(self, paper_id: str, version_id: str, page: int) -> bytes:
        path = version_document(self.library, paper_id, version_id).resolve()
        if not path.is_relative_to(self.library.resolve()):
            raise WikiError(404, "SOURCE_UNAVAILABLE", "原文副本不可用。")
        try:
            return render_evidence_page(path, page)
        except (OSError, ValueError, RuntimeError, pdfium.PdfiumError):
            raise WikiError(422, "SOURCE_UNREADABLE", "论文原文页无法打开。") from None

    async def _chat(
        self, item: dict[str, Any], budget: int, *, assistant_only: bool = False,
    ) -> dict[str, Any]:
        session_key = valid_session_key(item.get("session_key"))
        values = item.get("message_ids")
        if not isinstance(values, list) or not 1 <= len(values) <= MAX_CHAT_MESSAGES:
            raise WikiError(400, "INVALID_MESSAGES", f"每段对话请选择一至 {MAX_CHAT_MESSAGES} 条消息。")
        ids = list(dict.fromkeys(text(value, 128, "消息标识") for value in values))
        sessions = self.handler.session_manager
        if sessions is None or self.handler.workspaces.existing_scope_for_session_key(session_key) is None:
            raise WikiError(404, "SOURCE_UNAVAILABLE", "该历史对话不可用。")
        metadata = await sessions.state.read_metadata(session_key)
        if metadata is None:
            raise WikiError(404, "SOURCE_UNAVAILABLE", "该历史对话不可用。")

        @lru_cache(maxsize=1)
        def session_messages() -> list[dict[str, Any]] | None:
            return self.handler._read_session_messages(session_key)

        def find(history: HistoryReader) -> dict[str, dict[str, Any]]:
            found: dict[str, dict[str, Any]] = {}
            before = None
            wanted = set(ids)
            while True:
                page = build_webui_thread_response(
                    session_key, history=history, before=before, limit=160,
                    session_messages_loader=session_messages,
                    session_version_loader=lambda: sessions.read_session_version(session_key),
                )
                if not page:
                    return found
                for msg in page["events"]:
                    msg_id = msg.get("projection_id")
                    if msg_id not in wanted or msg.get("kind") or msg.get("resuming"):
                        continue
                    if msg.get("event") in {"user_message", "message", "stream_end"}:
                        found[msg_id] = msg
                next_before = page["page"].get("before_cursor")
                if wanted <= found.keys() or not page["page"].get("has_more_before") or next_before == before:
                    return found
                before = next_before

        found = await sessions.state.project_history(session_key, find)
        passages = []
        per_message = min(7000, budget // len(ids))
        for key in ids:
            event = found.get(key, {})
            if assistant_only and event.get("event") not in {"message", "stream_end"}:
                raise WikiError(422, "MESSAGE_UNAVAILABLE", "请选择已经完成的助手回答。")
            raw = event.get("text")
            excerpt = normalized(raw)[:per_message] if isinstance(raw, str) else ""
            if not excerpt:
                raise WikiError(422, "MESSAGE_UNAVAILABLE", "所选历史消息没有可引用的正文，请刷新后重选。")
            passages.append({
                "anchor": key, "text": excerpt,
                "role": "user" if event["event"] == "user_message" else "assistant",
                **({"original": raw[:64_000]} if assistant_only else {}),
            })
        details = metadata.get("metadata", {})
        title = normalized(str(details.get("title") or "科研对话"))[:220] if isinstance(details, dict) else "科研对话"
        identity = hashlib.sha256(json.dumps([session_key, sorted(ids)]).encode()).hexdigest()
        version = sessions.read_session_version(session_key)
        return {
            "identity": "chat:" + identity, "kind": "chat", "title": title,
            "session_key": session_key, "session_generation": version[0] if version else None,
            "message_ids": sorted(ids), "passages": passages,
        }

    def chat_available(self, source: dict[str, Any]) -> bool | None:
        sessions = getattr(self.handler, "session_manager", None)
        if sessions is None:
            return None
        version = sessions.read_session_version(source["session_key"])
        generation = source.get("session_generation")
        return version is not None and (not generation or generation == version[0])

    async def chat_answer(self, session_key: str, message_id: str) -> tuple[dict[str, Any], str]:
        material = await self._chat(
            {"session_key": session_key, "message_ids": [message_id]}, TOTAL_CHARS, assistant_only=True,
        )
        original = material["passages"][0].pop("original")
        return material, original

    async def review_chat(self, source: dict[str, Any], anchors: list[str]) -> dict[str, Any]:
        selection = {"session_key": source["session_key"], "message_ids": source.get("message_ids") or anchors}
        material = await self._chat(selection, TOTAL_CHARS)
        if source.get("session_generation") and material["session_generation"] != source["session_generation"]:
            raise WikiError(422, "MESSAGE_UNAVAILABLE", "未能找到原来的对话消息。")
        # Older records did not store the full selection. Their exact used
        # message IDs can still be checked under the published source identity.
        return {**material, "identity": source["identity"]}

    def original_available(self, source: dict[str, Any]) -> bool:
        if source["kind"] == "paper":
            from nanobot.webui.paper_library import paper_detail

            try:
                if source["version_id"] and source.get("anchor", "").startswith("P"):
                    return version_document(self.library, source["paper_id"], source["version_id"]).is_file()
                paper_detail(self.library, source["paper_id"])
                return True
            except LibraryError:
                return False
        return self.chat_available(source) is True
