"""Authenticated ScholarPilot Wiki routes and model adapter."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qs, urlsplit

import json_repair
from filelock import Timeout
from loguru import logger
from research_ext.wiki.browse import page_card, source_cards, workspace_graph, workspace_overview
from research_ext.wiki.evidence import paper_locator
from research_ext.wiki.maintenance import bibtex
from research_ext.wiki.model import WikiError, normalized, text
from research_ext.wiki.notes import MAX_NOTE_CHARS, note_blocks
from research_ext.wiki.service import WikiService
from research_ext.wiki.store import WikiStore
from websockets.http11 import Request, Response

from nanobot.webui.http_utils import http_response
from nanobot.webui.library_wiki import LibraryWiki
from nanobot.webui.paper_library import LibraryError
from nanobot.webui.wiki_chat_save import WikiChatSave
from nanobot.webui.wiki_sources import (
    MAX_CHAT_MESSAGES,
    MAX_PDF_PAGES,
    MAX_SELECTIONS,
    WikiSources,
    valid_session_key,
)

if TYPE_CHECKING:
    from nanobot.webui.ws_http import GatewayHTTPHandler


def _number(value: str, label: str, *, minimum: int, maximum: int = 10**9) -> int:
    try:
        number = int(value)
    except ValueError:
        raise WikiError(400, "INVALID_REQUEST", f"{label}无效。") from None
    if not minimum <= number <= maximum:
        raise WikiError(400, "INVALID_REQUEST", f"{label}超出范围。")
    return number


class WikiAPI:
    def __init__(self, handler: GatewayHTTPHandler):
        self.handler = handler
        self.sources = WikiSources(handler)
        self.store = WikiStore(
            handler.settings.config.path.parent / "research-wiki", paper_catalog=self.sources.lifecycle_catalog,
            chat_available=self.sources.chat_available,
        )
        self.service = WikiService(self.store, self._complete)
        self.library_index = LibraryWiki(self.service, self.sources, handler.bus.admission)
        self.chat_save = WikiChatSave(self.sources, self.service)

    @staticmethod
    def _normalize_json_content(raw: str) -> str:
        stripped = raw.strip()
        if not stripped or "{" not in stripped:
            return raw
        try:
            parsed = json.loads(stripped)
            if isinstance(parsed, dict):
                return stripped
        except ValueError:
            pass
        start, end = stripped.find("{"), stripped.rfind("}")
        if 0 <= start < end:
            candidate = stripped[start:end + 1]
            try:
                parsed = json.loads(candidate)
                if isinstance(parsed, dict):
                    return candidate
            except ValueError:
                pass
        repaired = json_repair.loads(stripped[start:] if start >= 0 else stripped)
        if isinstance(repaired, dict) and repaired:
            logger.warning("Wiki _complete repaired malformed/truncated model JSON output (len={})", len(stripped))
            return json.dumps(repaired, ensure_ascii=False)
        return raw

    async def _complete(self, messages: list[dict[str, str]], max_tokens: int) -> str:
        snapshot = await self.handler._library_model()
        if isinstance(snapshot, Response):
            raise WikiError(503, "MODEL_UNAVAILABLE", "请先配置可用的对话模型。")
        effective_max_tokens = max(max_tokens, 8192) if max_tokens >= 2000 else max_tokens
        try:
            response = await snapshot.provider.chat(
                messages, model=snapshot.model, max_tokens=effective_max_tokens,
                temperature=0.0, reasoning_effort="none",
            )
        except Exception as error:
            raise WikiError(502, "MODEL_FAILED", "Wiki 模型调用失败，请检查模型服务后重试。") from error
        if not isinstance(response.content, str) or not response.content.strip():
            raise WikiError(502, "MODEL_INVALID", "模型没有返回有效的 Wiki 内容。")
        return self._normalize_json_content(response.content)

    def _with_origin(
        self, row: dict[str, Any], availability: dict[tuple[str, bool], bool],
    ) -> dict[str, Any]:
        source_id = row["id"]
        anchor = row.get("anchor")
        pdf_anchor = isinstance(anchor, str) and anchor.startswith("P")
        cache_key = (source_id, pdf_anchor)
        if cache_key not in availability:
            availability[cache_key] = row["kind"] == "note" or self.sources.original_available(row)
        locator: dict[str, Any]
        if row["kind"] == "paper":
            locator = {"kind": "paper", "paper_id": row["paper_id"]}
            if row["version_id"]:
                locator["version_id"] = row["version_id"]
            if pdf_anchor:
                locator.update(paper_locator(row["paper_id"], row["version_id"], anchor))
            elif anchor in {"TITLE", "ABSTRACT"}:
                locator["field"] = "abstract" if anchor == "ABSTRACT" else "title"
        elif row["kind"] == "note":
            locator = {"kind": "note", "source_id": source_id}
            if anchor:
                locator["block_id"] = anchor
        else:
            locator = {"kind": "chat", "session_key": row["session_key"]}
            if anchor:
                locator["message_id"] = anchor
        return {
            **{key: value for key, value in row.items() if key not in {
                "identity", "session_key", "paper_id", "version_id", "checksum", "session_generation", "message_ids",
            }},
            "locator": locator, "original_available": availability[cache_key],
        }

    def _read(self, path: str, query: dict[str, list[str]]) -> dict[str, Any]:
        def first(key: str, default: str = "") -> str:
            return query.get(key, [default])[0]

        store = self.store
        if path == "/api/wiki/capabilities":
            return {
                "version": 1, "chat_default_enabled": True, "source_kinds": ["paper", "chat", "note"],
                "library_auto_index": True,
                "max_selections": MAX_SELECTIONS, "max_pdf_pages": MAX_PDF_PAGES,
                "max_chat_messages": MAX_CHAT_MESSAGES,
                "full_text_search": True, "backlinks": True, "source_relations": True,
                "maintenance": True, "bibliography_export": True, "conversation_discoveries": True,
                "source_coverage": True, "maintenance_preview": True,
                "page_archive": True, "paper_withdrawal": True,
                "structured_synthesis": True, "source_usage": True,
                "workspace_overview": True, "source_directory": True, "workspace_graph": True,
                "graph_lint": True, "graph_uncovered_papers": True, "graph_shared_source_edges": True,
                "chat_save_sidebar": True, "note_sources": True, "max_note_chars": MAX_NOTE_CHARS,
            }
        if path == "/api/wiki/drafts":
            return {"drafts": store.list_drafts()}
        if path == "/api/wiki/draft":
            return store.draft(first("id"))
        if path == "/api/wiki/chat-settings":
            return {"enabled": store.chat_enabled(valid_session_key(first("session_key")))}
        if path == "/api/wiki/library-index":
            return self.library_index.status(first("paper_id"))
        if path == "/api/wiki/versions":
            return {"versions": store.versions(first("id"))}
        if path == "/api/wiki/evidence":
            question = text(first("q"), 1000, "证据搜索词")
            limit = _number(first("limit", "8"), "结果数量", minimum=1, maximum=16)
            return {"evidence": self.service.evidence.search(question, limit=limit)}

        raw_revision = first("revision")
        revision = _number(raw_revision, "Wiki 版本", minimum=1) if raw_revision else None
        snap = store.snapshot(revision)
        availability: dict[tuple[str, bool], bool] = {}
        if path == "/api/wiki/overview":
            return workspace_overview(store, snap)
        if path == "/api/wiki/sources":
            query_text = text(first("q"), 220, "来源搜索词", optional=True)
            offset = _number(first("offset", "0"), "起始位置", minimum=0)
            limit = _number(first("limit", "50"), "页长", minimum=1, maximum=200)
            kind = first("kind")
            status = first("status")
            if kind not in {"", "paper", "chat", "note"} or status not in {"", "active", "archived", "superseded"}:
                raise WikiError(400, "INVALID_REQUEST", "来源类型或状态无效。")
            rows = source_cards(snap, query_text, kind, status)
            return {"revision": snap.revision, "total": len(rows),
                    "sources": [self._with_origin(row, availability) for row in rows[offset:offset + limit]]}
        if path == "/api/wiki/graph":
            limit = _number(first("limit", "80"), "节点上限", minimum=1, maximum=200)
            inactive = first("include_inactive", "false")
            uncovered = first("include_uncovered", "false")
            if inactive not in {"true", "false"}:
                raise WikiError(400, "INVALID_REQUEST", "include_inactive 应为 true 或 false。")
            if uncovered not in {"true", "false"}:
                raise WikiError(400, "INVALID_REQUEST", "include_uncovered 应为 true 或 false。")
            return workspace_graph(
                store,
                snap,
                first("focus"),
                limit,
                include_inactive=inactive == "true",
                library_catalog=self.sources.catalog(),
                include_uncovered=uncovered == "true",
            )
        if path == "/api/wiki/source-text":
            note = store.note(snap, first("id"))
            return {"revision": snap.revision, "source_id": note["id"], "title": note["title"],
                    "format": note["format"], "text": note["text"], "blocks": note_blocks(note["text"])}
        if path == "/api/wiki/health":
            return {**store.health(snap), "library": self.library_index.status()}
        if path == "/api/wiki/maintenance-preview":
            return store.maintenance_preview(snap)
        if path == "/api/wiki/backlinks":
            page = store.page(snap, first("id"))
            key = page["id"]
            graph = store.graph(snap)
            return {"revision": snap.revision, "page_id": key,
                    "incoming": [snap.pages[item] for item in sorted(graph) if key in graph[item]],
                    "outgoing": [snap.pages[item] for item in sorted(graph[key])]}
        if path == "/api/wiki/relations":
            source_id = first("id")
            paper_id = first("paper_id")
            if source_id:
                store.source(snap, source_id)
            selected = {key for key, row in snap.sources.items() if paper_id and row.get("paper_id") == paper_id}
            if source_id:
                selected.add(source_id)
            relations = [
                {**row, "from": self._with_origin(snap.sources[row["source_record_id"]], availability),
                 "to": self._with_origin(snap.sources[row["target_record_id"]], availability)}
                for row in snap.relations
                if not (source_id or paper_id) or row["source_record_id"] in selected or row["target_record_id"] in selected
            ]
            return {"revision": snap.revision, "relations": relations}
        if path == "/api/wiki/bibliography":
            requested = query.get("paper_id")
            if requested and len(requested) > 100:
                raise WikiError(400, "INVALID_REQUEST", "一次最多选择 100 篇论文。")
            return {"revision": snap.revision, "bibtex": bibtex(snap.sources, set(requested) if requested else None)}
        if path == "/api/wiki/pages":
            query_text = text(first("q"), 4000, "搜索词", optional=True)
            offset = _number(first("offset", "0"), "起始位置", minimum=0)
            limit = _number(first("limit", "50"), "页长", minimum=1, maximum=200)
            kind = first("kind")
            if kind and kind not in {"concept", "entity", "synthesis"}:
                raise WikiError(400, "INVALID_REQUEST", "知识页类型无效。")
            status = first("status", "active")
            if status not in {"active", "archived"}:
                raise WikiError(400, "INVALID_REQUEST", "知识页状态无效。")
            excerpt = first("include_excerpt", "false") == "true"
            rows = store.pages(snap, query_text, None, kind, status=status)
            summaries = []
            for row in rows[offset:offset + limit]:
                summary = {key: value for key, value in row.items() if key not in {"citations", "synthesis"}}
                details = page_card(row)
                summary.update(citation_count=details["citation_count"], source_count=details["source_count"])
                if excerpt:
                    markdown = store.page(snap, row["id"])["markdown"]
                    summary["excerpt"] = normalized(markdown)[:300]
                if isinstance(synthesis := row.get("synthesis"), dict):
                    summary["synthesis"] = {key: synthesis[key] for key in ("template", "question", "scope") if key in synthesis}
                summaries.append(summary)
            return {
                "revision": snap.revision, "total": len(rows),
                "pages": summaries,
            }
        if path == "/api/wiki/page":
            page = store.page(snap, first("id"))
            return {**page, "stale": page["status"] == "archived" or any(
                snap.sources[item["source_id"]].get("status") in {"archived", "superseded"} for item in page["citations"]
            ), "sources": [
                self._with_origin(row, availability) for row in store.page_sources(snap, page)
            ]}
        if path == "/api/wiki/paper-links":
            paper_id = text(first("paper_id"), 128, "论文标识")
            return {"revision": snap.revision, "pages": [
                {**page, "citations": [
                    self._with_origin(row, availability) for row in page["citations"]
                ]} for page in store.paper_links(snap, paper_id)
            ]}
        if path == "/api/wiki/source":
            source = store.source(snap, first("id"))
            return {
                **self._with_origin(source, availability), "wiki_revision": snap.revision,
                "excerpts": [
                    self._with_origin({**source, **row}, availability)["locator"] | row
                    for row in source["excerpts"]
                ],
            }
        raise WikiError(404, "NOT_FOUND", "Wiki 接口不存在。")

    async def _mutate(self, payload: dict[str, Any]) -> dict[str, Any]:
        action = payload.get("action")
        store = self.store
        if action == "preview_chat_save":
            return await self.chat_save.preview(payload)
        if action == "save_chat_answer":
            return await self.chat_save.save(payload)
        if action == "add_note_source":
            title = normalized(text(payload.get("title"), 220, "笔记标题"))
            body = payload.get("text")
            text(body, MAX_NOTE_CHARS, "笔记内容")
            source_format = payload.get("format", "text")
            if source_format not in ("text", "markdown"):
                raise WikiError(400, "INVALID_REQUEST", "笔记格式应为 text 或 markdown。")
            return await asyncio.to_thread(store.add_note, title, body.replace("\r\n", "\n").replace("\r", "\n"), source_format)
        if action == "generate_draft":
            materials = await self.sources.select(payload.get("sources"), store=store)
            return await self.service.generate(materials, focus=payload.get("focus"), target=payload.get("page_id"))
        if action == "organize_notes":
            materials = await self.sources.select(payload.get("sources"), store=store)
            return await self.service.organize(
                materials, focus=payload.get("focus"), target=payload.get("page_id"),
            )
        if action == "retry_paper":
            return await self.library_index.retry(text(payload.get("paper_id"), 128, "论文标识"))
        if action == "revise_page":
            return await asyncio.to_thread(store.revise, payload.get("page_id"))
        if action == "edit_draft":
            return await asyncio.to_thread(
                store.edit, payload.get("id"), payload.get("edit_version"), payload.get("pages"),
            )
        if action == "publish_draft":
            return await asyncio.to_thread(store.publish, payload.get("id"), payload.get("edit_version"))
        if action == "discard_draft":
            return await asyncio.to_thread(store.discard, payload.get("id"), payload.get("edit_version"))
        if action == "set_chat_enabled":
            return await asyncio.to_thread(
                store.set_chat_enabled, valid_session_key(payload.get("session_key")), payload.get("enabled"),
            )
        if action == "ask":
            answer = await self.service.ask(payload.get("question"), payload.get("page_ids"))
            def enrich() -> None:
                availability: dict[tuple[str, bool], bool] = {}
                for citation in answer["citations"]:
                    citation["sources"] = [self._with_origin(row, availability) for row in citation["sources"]]
            await asyncio.to_thread(enrich)
            return answer
        raise WikiError(400, "INVALID_ACTION", "Wiki 请求动作无效。")

    async def dispatch(self, request: Request, path: str) -> Response | None:
        if not path.startswith("/api/wiki/"):
            return None
        from nanobot.webui.ws_http import (
            _WEBUI_MUTATION_REQUEST_ATTR,
            _http_json_response,
            _mutation_payload,
        )

        headers = [("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff")]
        try:
            if not self.handler.check_api_token(request):
                raise WikiError(401, "UNAUTHORIZED", "Unauthorized")
            if path == "/api/wiki/mutate":
                if not getattr(request, _WEBUI_MUTATION_REQUEST_ATTR, False):
                    raise WikiError(405, "WEBSOCKET_REQUIRED", "Wiki 更新需要已认证的 WebSocket。")
                payload = _mutation_payload(request)
                if not isinstance(payload, dict):
                    raise WikiError(400, "INVALID_REQUEST", "Wiki 请求格式无效。")
                result = await self._mutate(payload)
            else:
                query = parse_qs(urlsplit(request.path).query)
                if path == "/api/wiki/evidence-image":
                    paper = text(query.get("paper_id", [""])[0], 128, "论文标识")
                    version = text(query.get("version_id", [""])[0], 128, "论文版本")
                    page = _number(query.get("page", [""])[0], "论文页码", minimum=1)
                    image = await asyncio.to_thread(self.sources.paper_image, paper, version, page)
                    return http_response(image, content_type="image/png", extra_headers=headers)
                result = await asyncio.to_thread(self._read, path, query)
                if path == "/api/wiki/bibliography" and query.get("format") == ["bib"]:
                    return http_response(
                        result["bibtex"].encode("utf-8"), content_type="application/x-bibtex; charset=utf-8",
                        extra_headers=[*headers, ("Content-Disposition", 'attachment; filename="scholarpilot.bib"')],
                    )
            return _http_json_response(result, extra_headers=headers)
        except LibraryError as error:
            return _http_json_response(
                {"error": error.message, "code": "LIBRARY_ERROR"}, status=error.status, extra_headers=headers,
            )
        except WikiError as error:
            body = {"error": error.message, "code": error.code}
            if error.issues:
                body["issues"] = error.issues
            return _http_json_response(body, status=error.status, extra_headers=headers)
        except Timeout:
            return _http_json_response(
                {"error": "Wiki 正在保存，请稍后重试。", "code": "WIKI_BUSY"}, status=503, extra_headers=headers,
            )
        except sqlite3.Error:
            return _http_json_response(
                {"error": "论文全文索引暂不可用。", "code": "WIKI_INDEX_UNAVAILABLE"}, status=503, extra_headers=headers,
            )
