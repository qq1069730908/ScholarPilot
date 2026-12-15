"""Authenticated read routes and WebSocket mutations for embedded figure panels."""
from __future__ import annotations

import asyncio
import re
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qs, unquote, urlsplit

from aiohttp import web
from research_ext.figures.gallery import FigureGallery
from research_ext.figures.models import FigureError, FigureScope, identifier
from research_ext.figures.plan import preview_svg
from research_ext.figures.service import FigureService
from research_ext.figures.store import FigureStore

from nanobot.webui.evidence import EvidenceError
from nanobot.webui.figure_host import NanobotFigureHost
from nanobot.webui.figure_paper import MAX_PAPER_BYTES, paper_pages, read_paper
from nanobot.webui.file_preview import WebUIFilePreviewError
from nanobot.webui.library_upload import FileUploads, PdfUploads
from nanobot.webui.paper_library import LibraryError
from nanobot.webui.paper_reader import PaperReaderError

if TYPE_CHECKING:
    from websockets.http11 import Request, Response

    from nanobot.webui.ws_http import GatewayHTTPHandler

_SESSION_ROUTE = re.compile(r"^/api/sessions/([^/]+)/figures(?:/([^/]+)(?:/assets/([^/]+))?)?$")
_IMAGE_ROUTE = re.compile(r"^/api/figures/gallery/([^/]+)/image$")
_SIMILAR_ROUTE = re.compile(r"^/api/figures/gallery/([^/]+)/similar$")
_DRAFT_READ = re.compile(r"^/api/sessions/([^/]+)/figures/([^/]+)/(recommendations|style-preview\.svg|paper\.pdf)$")
FIGURE_UPLOAD_PATH = "/api/figures/upload"
FIGURE_RECONSTRUCT_PATH = "/api/figures/reconstruct"


class FigureAPI:
    def __init__(self, handler: GatewayHTTPHandler):
        self.handler = handler
        self.host = NanobotFigureHost(handler.settings.config, handler.workspaces)
        self.service = FigureService(self.host, FigureGallery(handler.settings.config.path.parent / "figure-gallery"),
                                     activity=handler.bus.admission.activity, editable=self.host.build_editable)
        self.service.register(handler.skills_workspace_path)
        self.uploads = PdfUploads[tuple[FigureScope, dict[str, Any]]](MAX_PAPER_BYTES)
        self.bitmap_uploads = FileUploads[tuple[FigureScope, str]](16 * 1024 * 1024, (".png", ".jpg", ".jpeg", ".webp"), "图片")
        self._prune_tasks: set[asyncio.Task[Any]] = set()

    def _maybe_schedule_prune(self, visitor_id: str | None) -> None:
        if not self.host.should_prune_visitor_figures():
            return
        task = asyncio.create_task(
            asyncio.to_thread(self.host.prune_expired_visitor_figures, active_visitor_id=visitor_id)
        )
        self._prune_tasks.add(task)
        task.add_done_callback(self._prune_tasks.discard)

    async def close(self) -> None:
        for task in tuple(self._prune_tasks):
            task.cancel()
        if self._prune_tasks:
            await asyncio.gather(*tuple(self._prune_tasks), return_exceptions=True)
        await self.service.close()

    async def receive_pdf(self, request: web.BaseRequest) -> web.Response:
        def save(path: Path, name: str, context: tuple[FigureScope, dict[str, Any]]) -> dict[str, Any]:
            scope, target = context
            self.host.check_scope(scope)
            content = read_paper(path)
            return self.service.attach_paper(scope, target, content, name, paper_pages(content), {"kind": "upload"})

        return await self.uploads.receive(request, lambda *args: asyncio.to_thread(save, *args))

    async def receive_bitmap(self, request: web.BaseRequest) -> web.Response:
        async def save(path: Path, name: str, context: tuple[FigureScope, str]) -> dict[str, Any]:
            scope, request_id = context
            self.host.check_scope(scope)
            return await self.service.import_bitmap(scope, path, name, request_id)

        return await self.bitmap_uploads.receive(request, save)

    async def dispatch(self, request: Request, path: str) -> Response | None:
        from nanobot.webui.ws_http import (
            _WEBUI_MUTATION_REQUEST_ATTR,
            _http_json_response,
            _http_response,
            _mutation_payload,
        )
        session_match = _SESSION_ROUTE.fullmatch(path)
        draft_match = _DRAFT_READ.fullmatch(path)
        if not (path.startswith("/api/figures/") or session_match or draft_match):
            return None
        try:
            if not self.handler.check_api_token(request):
                raise FigureError(401, "UNAUTHORIZED", "Unauthorized")
            query = parse_qs(urlsplit(request.path).query)
            def first(key: str, default: str = "") -> str:
                return query.get(key, [default])[0]
            visitor_id = self.handler._request_visitor_id(request)
            headers = [("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff")]
            if path == "/api/figures/mutate":
                if not getattr(request, _WEBUI_MUTATION_REQUEST_ATTR, False):
                    raise FigureError(405, "WEBSOCKET_REQUIRED", "绘图修改需要认证 WebSocket。")
                payload = _mutation_payload(request)
                if not isinstance(payload, dict):
                    raise FigureError(400, "INVALID_REQUEST", "无效绘图请求。")
                payload = dict(payload)
                raw_byok_img = payload.pop("byok_image_model", None)
                byok_token = None
                if raw_byok_img is not None:
                    from nanobot.webui.figure_host import CURRENT_BYOK_IMAGE_MODEL
                    from nanobot.webui.inbound_commands import _validate_byok_model

                    try:
                        validated_img = _validate_byok_model(raw_byok_img)
                    except ValueError as exc:
                        raise FigureError(400, "INVALID_REQUEST", str(exc)) from None
                    byok_token = CURRENT_BYOK_IMAGE_MODEL.set(validated_img)
                try:
                    scope = self.host.scope(payload.get("session_key", ""), visitor_id=visitor_id)
                    self._maybe_schedule_prune(visitor_id)
                    action = payload.get("action")
                    if action == "begin_paper_upload":
                        await asyncio.to_thread(self.service.check_paper_target, scope, payload)
                        target = {key: payload[key] for key in ("figure_id", "base_revision")}
                        result = {**self.uploads.issue(payload.get("name"), payload.get("size"), (scope, target)),
                                  "upload_path": FIGURE_UPLOAD_PATH, "expires_in": 120}
                    elif action == "begin_bitmap_import":
                        self.host.check_scope(scope)
                        request_id = identifier(payload.get("request_id"), "request_id")
                        result = {**self.bitmap_uploads.issue(payload.get("name"), payload.get("size"), (scope, request_id)),
                                  "upload_path": FIGURE_RECONSTRUCT_PATH, "expires_in": 120}
                    elif action == "select_paper":
                        await asyncio.to_thread(self.service.check_paper_target, scope, payload)
                        paper_id = identifier(payload.get("paper_id"), "paper_id")
                        version_id = identifier(payload.get("version_id"), "version_id")
                        content, name, pages = await asyncio.to_thread(self.host.library_paper, paper_id, version_id)
                        self.host.check_scope(scope)
                        result = await asyncio.to_thread(self.service.attach_paper, scope, payload, content, name, pages,
                                                         {"kind": "library_version", "paper_id": paper_id,
                                                          "version_id": version_id})
                    elif action == "cancel":
                        result = await self.service.cancel(scope, payload.get("figure_id", ""))
                    elif action == "rebuild_editable":
                        result = await self.service.request_editable(scope, payload)
                    elif action in ("create", "revise", "edit_bitmap"):
                        result = await self.service.submit(scope, payload)
                    else:
                        result = await self.service.change_draft(scope, payload)
                finally:
                    if byok_token is not None:
                        from nanobot.webui.figure_host import CURRENT_BYOK_IMAGE_MODEL

                        CURRENT_BYOK_IMAGE_MODEL.reset(byok_token)
                return _http_json_response(result, extra_headers=headers)
            if path == "/api/figures/capabilities":
                result = await self.service.capabilities(
                    self.host.scope(first("session"), visitor_id=visitor_id, allow_missing_visitor=True)
                )
                return _http_json_response(result, extra_headers=headers)
            if path == "/api/figures/gallery":
                try:
                    cursor, limit = int(first("cursor", "0")), int(first("limit", "24"))
                except ValueError:
                    raise FigureError(400, "INVALID_REQUEST", "分页参数必须是整数。") from None
                result = await asyncio.to_thread(self.service.gallery.search, first("q"), pattern=first("pattern"),
                    venue=first("venue"), year=first("year"), tier=first("tier"), cursor=cursor, limit=limit)
                return _http_json_response(result, extra_headers=headers)
            image_match = _IMAGE_ROUTE.fullmatch(path)
            if similar_match := _SIMILAR_ROUTE.fullmatch(path):
                result = await asyncio.to_thread(self.service.gallery.similar, unquote(similar_match[1]),
                    pattern=first("pattern"), venue=first("venue"), year=first("year"), tier=first("tier"))
                return _http_json_response(result, extra_headers=headers)
            if image_match:
                content, provenance = await asyncio.to_thread(self.service.gallery.image, unquote(image_match[1]))
                return _http_response(content, content_type=provenance["mime"], extra_headers=headers)
            if draft_match:
                scope = self.host.scope(unquote(draft_match[1]), visitor_id=visitor_id)
                figure_id = unquote(draft_match[2])
                if draft_match[3] == "recommendations":
                    limit = first("limit", "16")
                    if not limit.isascii() or not limit.isdigit() or len(limit) > 2 or not 1 <= int(limit) <= 50:
                        raise FigureError(400, "INVALID_REQUEST", "推荐数量须为 1 到 50。")
                    result = await self.service.recommendations(scope, figure_id, int(limit))
                    return _http_json_response(result, extra_headers=headers)
                if draft_match[3] == "paper.pdf":
                    pdf = await asyncio.to_thread(self.service.paper, scope, figure_id)
                    return _http_response(pdf, content_type="application/pdf", extra_headers=headers)
                state = await self.service.read(scope, figure_id)
                style = state.get("draft", {}).get("style")
                if not style:
                    raise FigureError(404, "STYLE_REQUIRED", "尚未生成样式草图。")
                headers.append(("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'none'; img-src 'none'"))
                return _http_response(preview_svg(style), content_type="image/svg+xml", extra_headers=headers)
            if session_match:
                scope = self.host.scope(unquote(session_match[1]), visitor_id=visitor_id)
                figure_id, asset_id = session_match[2], session_match[3]
                if not figure_id:
                    self._maybe_schedule_prune(visitor_id)
                    result = await self.service.list(scope)
                elif not asset_id:
                    result = await self.service.read(scope, unquote(figure_id))
                else:
                    asset_path, asset = await asyncio.to_thread(FigureStore(scope).asset, unquote(figure_id), unquote(asset_id))
                    if asset["format"] == "svg":
                        sources = "data:" if asset["role"] == "editable" else "'none'"
                        headers.append(("Content-Security-Policy", f"sandbox; default-src 'none'; style-src 'none'; img-src {sources}"))
                    disposition = "attachment" if first("download") == "1" or asset["format"] in {"drawio", "pptx", "vsdx"} else "inline"
                    headers.append(("Content-Disposition", f'{disposition}; filename="{asset["id"]}.{asset["format"]}"'))
                    return _http_response(await asyncio.to_thread(asset_path.read_bytes), content_type=asset["mime"], extra_headers=headers)
                return _http_json_response(result, extra_headers=headers)
            raise FigureError(404, "ROUTE_NOT_FOUND", "绘图接口不存在。")
        except FigureError as exc:
            return _http_json_response(exc.payload(), status=exc.status)
        except (EvidenceError, LibraryError, PaperReaderError, WebUIFilePreviewError) as exc:
            error = FigureError(exc.status, "INVALID_SOURCE_REF", exc.message)
            return _http_json_response(error.payload(), status=error.status)
        except OSError:
            error = FigureError(500, "STORE_UNREADABLE", "绘图资料读写失败。")
            return _http_json_response(error.payload(), status=500)
