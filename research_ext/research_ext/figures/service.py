"""Gateway-owned figure jobs shared by HTTP adapters and Agent tools."""
from __future__ import annotations

import asyncio
import base64
import contextvars
import hashlib
import json
import logging
from collections.abc import Awaitable, Callable, Coroutine
from contextlib import AbstractContextManager, nullcontext
from dataclasses import asdict, replace
from pathlib import Path
from typing import Any
from urllib.parse import quote
from uuid import uuid4

from research_ext.figures.forge import DRAWING_INTENT
from research_ext.figures.gallery import FigureGallery
from research_ext.figures.models import (
    ACTIVE_STATES,
    EditableFigure,
    FigureError,
    FigureExecutor,
    FigureHost,
    FigureRequest,
    FigureScope,
    SourceBundle,
    digest,
    identifier,
    text,
)
from research_ext.figures.plan import (
    TARGETS,
    edit_outline,
    ratio_for,
    sketch_edits,
    target_for,
    validate_style,
)
from research_ext.figures.store import FigureStore, atomic_bytes, now, public_state
from research_ext.figures.svg import validate_svg

_SERVICES: dict[str, FigureService] = {}


def registered_service(agent_workspace: str | Path) -> FigureService | None:
    return _SERVICES.get(str(Path(agent_workspace).resolve()))


class FigureService:
    def __init__(self, host: FigureHost, gallery: FigureGallery, *,
                 activity: Callable[[], AbstractContextManager] = nullcontext,
                 editable: Callable[[FigureScope, bytes, str, str, list[tuple[str, str, bytes]]], Awaitable[EditableFigure]] | None = None):
        self.host, self.gallery, self.activity = host, gallery, activity
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._editable_builder = editable
        self._editable_tasks: dict[tuple[str, str], asyncio.Task[None]] = {}
        self._editable_limit = asyncio.Semaphore(1)
        self._semaphore = asyncio.Semaphore(2)
        self._closed = False

    def register(self, agent_workspace: Path) -> None:
        _SERVICES[str(agent_workspace.resolve())] = self

    async def close(self) -> None:
        self._closed = True
        tasks = [*self._tasks.values(), *self._editable_tasks.values()]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        for key, value in list(_SERVICES.items()):
            if value is self:
                del _SERVICES[key]

    def _recover(self, scope: FigureScope) -> FigureStore:
        store = FigureStore(scope)
        with store.transaction():
            store.recover(set(self._tasks), set(self._editable_tasks))
        return store

    def _retire(self, figure_id: str, task: asyncio.Task[None]) -> None:
        if self._tasks.get(figure_id) is task:
            self._tasks.pop(figure_id)

    async def capabilities(self, scope: FigureScope) -> dict[str, Any]:
        caps = await self.host.capabilities(scope)
        return {**caps, "gallery": await asyncio.to_thread(self.gallery.capabilities),
                "targets": [{"id": key, "label": value[0], "module_kinds": list(value[1])}
                            for key, value in TARGETS.items()]}

    async def list(self, scope: FigureScope) -> dict[str, Any]:
        store = await asyncio.to_thread(self._recover, scope)
        return {"items": [public_state(s, detail=False) for s in await asyncio.to_thread(store.list)]}

    async def read(self, scope: FigureScope, figure_id: str) -> dict[str, Any]:
        store = await asyncio.to_thread(self._recover, scope)
        return public_state(await asyncio.to_thread(store.read, figure_id))

    async def submit(self, scope: FigureScope, raw: dict[str, Any], *, interactive: bool = True) -> dict[str, Any]:
        if self._closed:
            raise FigureError(503, "SERVICE_STOPPED", "绘图服务正在停止，请稍后重试。")
        request = FigureRequest.parse(raw)
        store = await asyncio.to_thread(self._recover, scope)
        fingerprint = digest(request.payload())
        with store.transaction():
            replay = store.receipt(request.request_id, fingerprint)
            if replay is not None:
                return public_state(replay)
            previous = self._previous(store, request)
            if request.bitmap_edit and (previous is None or previous["mode"] != "bitmap"):
                raise FigureError(409, "INVALID_ASSET", "请打开一个当前的位图版本来修改。")
            if not request.bitmap_edit and request.figure_id and "draft" in store.read(request.figure_id):
                raise FigureError(409, "DRAFT_REQUIRED", "请打开绘图页，使用图稿提纲和样式草图修改此图。")
        if not interactive and (request.source_refs or previous and previous.get("source_refs")):
            raise FigureError(400, "SELECT_PAPER_IN_PANEL", "请在绘图面板中选用论文或材料。")
        if request.source_refs:
            sources = await self.host.resolve_sources(scope, request.source_refs)
        elif previous is not None:
            sources = SourceBundle(previous["sources"]["text"], previous["sources"]["snapshots"])
        else:
            sources = SourceBundle()
        if previous is None or request.reference_ids:
            readiness = await asyncio.to_thread(self.gallery.capabilities)
            if not readiness["ready"]:
                raise FigureError(409, "RESOURCE_NOT_READY", readiness["reason"])
            if any(ref not in self.gallery.by_id for ref in request.reference_ids):
                raise FigureError(404, "REFERENCE_NOT_FOUND", "指定参考图不在当前图库中。")
        executor = await self.host.preflight(scope, request, sources)
        # Preflight may await; recheck receipt and version under the same writer lock.
        admitted = False
        try:
            with store.transaction():
                replay = store.receipt(request.request_id, fingerprint)
                if replay is not None:
                    return public_state(replay)
                previous = self._previous(store, request)
                state = store.read(request.figure_id) if request.action == "revise" else store.create()
                state.update(status="queued", mode=request.mode, request_id=request.request_id, error=None,
                             pending={"request": request.payload(), "sources": asdict(sources)})
                state["requests"].append({"request_id": request.request_id, "fingerprint": fingerprint})
                store.write(state)
                figure_id = state["id"]
                self._enqueue(figure_id, self._run(scope, figure_id, request, sources, previous, executor))
                admitted = True
        finally:
            if not admitted:
                await executor.close()
        return public_state(state)

    def _previous(self, store: FigureStore, request: FigureRequest) -> dict[str, Any] | None:
        if request.action == "create":
            return None
        state = store.read(request.figure_id)
        if state["status"] in ACTIVE_STATES:
            raise FigureError(409, "VERSION_CONFLICT", "当前图稿仍在生成，请等待完成或取消。")
        if state["current_version_id"] != request.base_version_id:
            raise FigureError(409, "VERSION_CONFLICT", "图稿版本已变化，请刷新后再修改。")
        return next((version for version in state["versions"] if version["id"] == request.base_version_id), None)

    def _stage(self, store: FigureStore, figure_id: str, status: str, **updates: Any) -> None:
        with store.transaction():
            state = store.read(figure_id)
            state.update(status=status, **updates)
            store.write(state)

    @staticmethod
    def _draft_at(store: FigureStore, raw: dict[str, Any]) -> dict[str, Any]:
        state = store.read(identifier(raw.get("figure_id"), "figure_id"))
        if "draft" not in state:
            raise FigureError(409, "DRAFT_REQUIRED", "请先新建论文绘图草稿。")
        revision = raw.get("base_revision")
        if type(revision) is not int or revision != state["revision"]:
            raise FigureError(409, "VERSION_CONFLICT", "草稿已变化，请刷新后重试。")
        if state["status"] in ACTIVE_STATES:
            raise FigureError(409, "FIGURE_BUSY", "草稿正在处理，请等待完成或取消。")
        return state

    def _enqueue(self, figure_id: str, work: Coroutine[Any, Any, None]) -> None:
        task = asyncio.create_task(work, name="research-figure:" + figure_id, context=contextvars.Context())
        self._tasks[figure_id] = task
        task.add_done_callback(lambda completed: self._retire(figure_id, completed))

    def _enqueue_editable(self, scope: FigureScope, figure_id: str, version_id: str) -> None:
        key = figure_id, version_id
        task = asyncio.create_task(self._build_editable(scope, *key), name=f"figure-editable:{version_id}",
                                   context=contextvars.Context())
        self._editable_tasks[key] = task
        task.add_done_callback(lambda completed: self._editable_tasks.pop(key, None)
                               if self._editable_tasks.get(key) is completed else None)

    async def request_editable(self, scope: FigureScope, raw: dict[str, Any]) -> dict[str, Any]:
        if self._closed or self._editable_builder is None:
            raise FigureError(503, "EDITABLE_UNAVAILABLE", "可编辑图稿服务当前不可用。")
        figure_id = identifier(raw.get("figure_id"), "figure_id")
        version_id = identifier(raw.get("version_id"), "version_id")
        request_id = identifier(raw.get("request_id"), "request_id")
        fingerprint = digest({"action": "rebuild_editable", "figure_id": figure_id, "version_id": version_id})
        store = await asyncio.to_thread(self._recover, scope)
        with store.transaction():
            if (replay := store.receipt(request_id, fingerprint)) is not None:
                return public_state(replay)
            state = store.read(figure_id)
            version = next((v for v in state["versions"] if v["id"] == version_id), None)
            if version is None:
                raise FigureError(404, "VERSION_NOT_FOUND", "图稿版本不存在。")
            status = version.get("editable", {}).get("status")
            state["requests"].append({"request_id": request_id, "fingerprint": fingerprint})
            if status in {"queued", "running", "completed"}:
                store.write(state, bump_revision=False)
                return public_state(state)
            version["editable"] = {"status": "queued"}
            store.write(state, bump_revision=False)
            self._enqueue_editable(scope, figure_id, version_id)
            return public_state(state)

    async def import_bitmap(self, scope: FigureScope, path: Path, name: str, request_id: str) -> dict[str, Any]:
        if self._closed or self._editable_builder is None:
            raise FigureError(503, "EDITABLE_UNAVAILABLE", "可编辑图稿服务当前不可用。")
        store = FigureStore(scope)
        content, size, extension, mime = await asyncio.to_thread(self._read_bitmap, path)
        sha256 = hashlib.sha256(content).hexdigest()
        fingerprint = digest({"action": "import_bitmap", "name": name, "sha256": sha256})
        with store.transaction():
            if replay := store.receipt(request_id, fingerprint):
                return public_state(replay)
            state = store.create()
            figure_id, version_id = state["id"], "fv_" + uuid4().hex
            asset_id, file = store.save_asset(figure_id, version_id, content, extension)
            version = {"id": version_id, "parent_version_id": None, "mode": "bitmap", "instruction": name,
                       "sources": asdict(SourceBundle()), "source_refs": [], "reference_ids": [], "references": [],
                       "created_at": now(), "editable": {"status": "queued"}, "assets": [
                           {"id": asset_id, "file": file, "format": extension, "mime": mime, "role": "source",
                            "sha256": sha256, "width": size[0], "height": size[1]}]}
            state.update(status="completed", mode="bitmap", instruction=name, imported_bitmap=True,
                         current_version_id=version_id, versions=[version],
                         requests=[{"request_id": request_id, "fingerprint": fingerprint}])
            store.write(state)
            self._enqueue_editable(scope, figure_id, version_id)
        return public_state(state)

    @staticmethod
    def _read_bitmap(path: Path) -> tuple[bytes, tuple[int, int], str, str]:
        from PIL import Image, UnidentifiedImageError

        try:
            content = path.read_bytes()
            from io import BytesIO

            with Image.open(BytesIO(content)) as image:
                extensions = {"PNG": "png", "JPEG": "jpg", "WEBP": "webp"}
                if image.format not in extensions or image.width * image.height > 25_000_000 or image.n_frames != 1:
                    raise ValueError
                size, mime, extension = image.size, Image.MIME[image.format], extensions[image.format]
                image.verify()
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError, UnidentifiedImageError):
            raise FigureError(400, "INVALID_ASSET", "请选择可读取的 PNG、JPG 或 WebP 单帧图片，最大 2500 万像素。") from None
        return content, size, extension, mime

    @staticmethod
    def _editable_update(store: FigureStore, figure_id: str, version_id: str, editable: dict[str, Any],
                         assets: list[dict[str, Any]] | None = None) -> None:
        with store.transaction():
            state = store.read(figure_id)
            version = next(v for v in state["versions"] if v["id"] == version_id)
            version["editable"] = editable
            if assets:
                version["assets"].extend(assets)
            store.write(state, bump_revision=False)

    async def _build_editable(self, scope: FigureScope, figure_id: str, version_id: str) -> None:
        store = FigureStore(scope)
        try:
            async with self._editable_limit:
                with self.activity():
                    await asyncio.to_thread(self._editable_update, store, figure_id, version_id, {"status": "running"})
                    state = await asyncio.to_thread(store.read, figure_id)
                    version = next(v for v in state["versions"] if v["id"] == version_id)
                    source = next(asset for asset in version["assets"] if asset["role"] == "source")
                    path, _ = await asyncio.to_thread(store.asset, figure_id, source["id"])
                    content = await asyncio.to_thread(path.read_bytes)
                    assert self._editable_builder is not None
                    references = []
                    if version["mode"] in {"bitmap", "svg"}:
                        call = next((item for item in version.get("model_calls", [])
                                     if item["stage"] == version["mode"]), {})
                        ids = call.get("style_reference_ids", call.get("reference_ids", []))
                        snapshots = {ref["id"]: ref for ref in version.get("references", [])}
                        for ref_id in ids[:3]:
                            if ref := snapshots.get(ref_id):
                                ref_path, _ = await asyncio.to_thread(store.asset, figure_id, ref["asset_id"])
                                references.append((ref_id, ref["mime"], await asyncio.to_thread(ref_path.read_bytes)))
                    output = await self._editable_builder(scope, content, source["format"], version["sources"]["text"], references)
                    assets = []
                    for asset in output.assets:
                        if len(asset.content) > 16 * 1024 * 1024:
                            raise FigureError(502, "INVALID_ASSET", "可编辑导出文件过大。")
                        key, file = await asyncio.to_thread(store.save_asset, figure_id, version_id, asset.content, asset.format)
                        assets.append({"id": key, "file": file, "format": asset.format, "mime": asset.mime,
                                       "role": asset.role, "sha256": hashlib.sha256(asset.content).hexdigest()})
                    await asyncio.to_thread(self._editable_update, store, figure_id, version_id,
                        {"status": "completed", "quality": output.quality, "model_calls": output.model_calls}, assets)
        except asyncio.CancelledError:
            self._editable_update(store, figure_id, version_id, {"status": "failed", "error": {
                "code": "INTERRUPTED", "message": "可编辑图稿处理已中断，可以重新执行。", "retryable": True}})
            raise
        except Exception as exc:
            if not isinstance(exc, FigureError):
                logging.getLogger(__name__).exception("Figure editable export failed")
                exc = FigureError(502, "EDITABLE_FAILED", "可编辑图稿生成失败，原图仍可下载。", retryable=True)
            self._editable_update(store, figure_id, version_id, {"status": "failed", "error": exc.payload()["error"]})

    def check_paper_target(self, scope: FigureScope, raw: dict[str, Any]) -> None:
        state = self._draft_at(FigureStore(scope), raw)
        if state["draft"].get("paper"):
            raise FigureError(409, "PAPER_ALREADY_SELECTED", "此草稿已有内容论文。选用另一篇论文时请新建草稿。")

    def paper(self, scope: FigureScope, figure_id: str) -> bytes:
        store = FigureStore(scope)
        state = store.read(figure_id)
        paper = state.get("draft", {}).get("paper")
        if not paper:
            raise FigureError(404, "PAPER_REQUIRED", "此草稿没有内容论文。")
        path = store.internal_file(figure_id, paper["file"])
        if not path.is_file():
            raise FigureError(404, "ASSET_NOT_FOUND", "论文副本不存在。")
        content = path.read_bytes()
        if hashlib.sha256(content).hexdigest() != paper["sha256"]:
            raise FigureError(409, "PAPER_CHANGED", "论文副本已变化，请重新选择论文。")
        return content

    def attach_paper(
        self, scope: FigureScope, raw: dict[str, Any], content: bytes, name: str, pages: int,
        source: dict[str, str],
    ) -> dict[str, Any]:
        store = FigureStore(scope)
        with store.transaction():
            state = self._draft_at(store, raw)
            if state["draft"].get("paper"):
                raise FigureError(409, "PAPER_ALREADY_SELECTED", "此草稿已有内容论文。选用另一篇论文时请新建草稿。")
            sha256 = hashlib.sha256(content).hexdigest()
            relative = f"papers/{sha256}.pdf"
            atomic_bytes(store.internal_file(state["id"], relative), content)
            state["draft"]["paper"] = {**source, "name": name, "sha256": sha256, "pages": pages, "file": relative}
            store.write(state)
            return public_state(state)

    async def change_draft(self, scope: FigureScope, raw: dict[str, Any]) -> dict[str, Any]:
        if self._closed:
            raise FigureError(503, "SERVICE_STOPPED", "绘图服务正在停止，请稍后重试。")
        action = raw.get("action")
        if not isinstance(action, str) or action not in {
            "start_draft", "extract_outline", "confirm_outline", "analyze_style", "save_style", "generate_draft",
        }:
            raise FigureError(400, "INVALID_REQUEST", "未知绘图草稿操作。")
        request_id = identifier(raw.get("request_id"), "request_id")
        fingerprint = digest(raw)
        store = await asyncio.to_thread(self._recover, scope)
        with store.transaction():
            replay = store.receipt(request_id, fingerprint)
            if replay is not None:
                return public_state(replay)
            if action == "start_draft":
                state = store.create()
                state.update(status="draft", draft={})
            else:
                state = self._draft_at(store, raw)
            draft = state["draft"]
            state.update(status="draft", error=None)
            if action == "extract_outline":
                if not draft.get("paper"):
                    raise FigureError(400, "PAPER_REQUIRED", "请上传 PDF 或选用论文库中的一篇论文。")
                target = target_for(raw.get("target"))
                focus = text(raw.get("focus", ""), "focus", 2000, required=target == "custom")
                state["status"] = "extracting"
                work = (target, focus)
            elif action == "confirm_outline":
                if not draft.get("extraction"):
                    raise FigureError(409, "OUTLINE_REQUIRED", "请先提取论文内容。")
                draft["outline"] = edit_outline(draft["target"], draft["extraction"]["modules"], raw.get("modules"))
                draft.pop("style", None)
                draft.pop("original_style", None)
                draft.pop("reference_ids", None)
                draft.pop("aspect_ratio", None)
                state.pop("references", None)
            elif action == "analyze_style":
                if not draft.get("outline"):
                    raise FigureError(409, "OUTLINE_REQUIRED", "请先确认绘图内容提纲。")
                refs = raw.get("reference_ids")
                if not isinstance(refs, list) or not 1 <= len(refs) <= 10:
                    raise FigureError(400, "REFERENCE_REQUIRED", "请选择 1 到 10 张参考图。")
                refs = list(dict.fromkeys(text(value, "reference_id", 512) for value in refs))
                ratio = ratio_for(raw.get("aspect_ratio", "16:9"))
                state["status"] = "analyzing_style"
                work = (refs, ratio)
            elif action == "save_style":
                if not draft.get("style"):
                    raise FigureError(409, "STYLE_REQUIRED", "请先选择参考图并分析样式。")
                draft["style"] = validate_style(raw.get("style"), draft["aspect_ratio"],
                                               {module["id"] for module in draft["outline"]})
            elif action == "generate_draft":
                if not draft.get("style"):
                    raise FigureError(409, "STYLE_REQUIRED", "请先核对内容提纲并准备样式草图。")
                request = FigureRequest.parse({
                    "action": "create", "request_id": request_id, "mode": raw.get("mode"),
                    "instruction": text(raw.get("instruction", ""), "instruction", 2000, required=False)
                    or TARGETS[draft["target"]][0],
                    "aspect_ratio": draft["aspect_ratio"],
                })
                previous = next((v for v in state["versions"] if v["id"] == state["current_version_id"]), None)
                state.update(status="queued", mode=request.mode, request_id=request_id)
            state["requests"].append({"request_id": request_id, "fingerprint": fingerprint})
            store.write(state)
            if action in {"extract_outline", "analyze_style"}:
                self._enqueue(state["id"], self._prepare_draft(scope, state, action, work))
            elif action == "generate_draft":
                self._enqueue(state["id"], self._generate_draft(scope, state, request, previous))
            return public_state(state)

    async def recommendations(self, scope: FigureScope, figure_id: str, limit: int) -> dict[str, Any]:
        state = await asyncio.to_thread(FigureStore(scope).read, figure_id)
        draft = state.get("draft") or {}
        if not draft.get("outline"):
            raise FigureError(409, "OUTLINE_REQUIRED", "请先确认绘图内容提纲。")
        query = self._drawing_content(draft, for_recommendations=True)[:12000]
        results = await asyncio.to_thread(self.gallery.search, query, limit=limit)
        return {**results, "next_cursor": None, "figure_id": figure_id,
                "base_revision": state["revision"], "target": draft["target"]}

    async def _prepare_draft(
        self, scope: FigureScope, state: dict[str, Any], action: str, work: tuple[Any, Any],
    ) -> None:
        store = FigureStore(scope)
        figure_id = state["id"]
        draft = state["draft"]
        try:
            async with self._semaphore:
                with self.activity():
                    if action == "extract_outline":
                        target, focus = work
                        paper = draft["paper"]
                        extraction = await self.host.extract_outline(
                            scope, store.internal_file(figure_id, paper["file"]), paper["sha256"], target, focus,
                        )
                        draft = {"paper": paper, "target": target, "focus": focus, "extraction": extraction}
                        self._stage(store, figure_id, "draft", draft=draft, references=[], error=None)
                    else:
                        ids, ratio = work
                        references, snapshots = await self._selected_references(store, figure_id, ids)
                        style = await self.host.analyze_style(scope, draft["outline"], draft["target"], ratio, references)
                        draft = {**draft, "aspect_ratio": ratio, "style": style, "original_style": style,
                                 "reference_ids": ids}
                        self._stage(store, figure_id, "draft", draft=draft, references=snapshots, error=None)
        except asyncio.CancelledError:
            self._stage(store, figure_id, "cancelled")
        except FigureError as exc:
            self._stage(store, figure_id, "failed", error=exc.payload()["error"])
        except Exception:
            logging.getLogger(__name__).exception("Figure draft preparation failed")
            self._stage(store, figure_id, "failed",
                        error={"code": "FIGURE_FAILED", "message": "草稿处理失败，请重试。", "retryable": True})

    async def _generate_draft(
        self, scope: FigureScope, state: dict[str, Any], request: FigureRequest, previous: dict[str, Any] | None,
    ) -> None:
        store = FigureStore(scope)
        try:
            executor = await self.host.prepare_generation(scope, request)
        except asyncio.CancelledError:
            self._stage(store, state["id"], "cancelled")
            return
        except FigureError as exc:
            self._stage(store, state["id"], "failed", error=exc.payload()["error"])
            return
        except Exception:
            logging.getLogger(__name__).exception("Figure generation setup failed")
            self._stage(store, state["id"], "failed",
                        error={"code": "FIGURE_FAILED", "message": "无法启动图稿生成，请重试。", "retryable": True})
            return
        draft = state["draft"]
        request = replace(request, target=draft["target"])
        await self._run(scope, state["id"], request, SourceBundle(self._drawing_content(draft)), previous, executor,
                        prepared=draft, prepared_references=state["references"])

    @staticmethod
    def _drawing_content(draft: dict[str, Any], *, for_recommendations: bool = False) -> str:
        extraction = draft["extraction"]
        approved = draft["outline"]
        sections = "\n".join(f"{item['kind']} | {item['title']} | {item['content']}" for item in approved)
        content = [DRAWING_INTENT[draft["target"]]]
        if extraction["title"]:
            content.append(extraction["title"])
        if draft.get("focus"):
            content.append("用户指定的重点：" + draft["focus"])
        if approved == extraction["modules"] and not extraction["missing"]:
            if for_recommendations and extraction.get("figure_prompt"):
                content.append("绘图内容提示词：" + extraction["figure_prompt"])
            if extraction.get("abstract"):
                content.append("摘要要点：" + extraction["abstract"])
        content.append(sections)
        return "\n\n".join(content)

    async def _references(self, store: FigureStore, figure_id: str, request: FigureRequest,
                          previous: dict[str, Any] | None) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        if not request.reference_ids and previous is not None:
            snapshots = previous["references"]
        else:
            ids = request.reference_ids
            if not ids:
                results = await asyncio.to_thread(self.gallery.search, request.instruction, limit=8)
                ids = [row["id"] for row in results["items"] if row["score"] > 0][:4]
                if not ids:
                    raise FigureError(404, "REFERENCE_NOT_FOUND", "没有检索到相关参考图，请修改描述或指定参考图。")
            return await self._selected_references(store, figure_id, ids)
        return await self._load_references(store, figure_id, snapshots)

    async def _selected_references(self, store: FigureStore, figure_id: str,
                                   ids: list[str]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        snapshots = []
        for reference_id in ids:
            content, provenance = await asyncio.to_thread(self.gallery.image, reference_id)
            extension = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}[provenance["mime"]]
            relative = "references/" + provenance["sha256"] + "." + extension
            await asyncio.to_thread(atomic_bytes, store.internal_file(figure_id, relative), content)
            snapshots.append({**provenance, "file": relative})
        return await self._load_references(store, figure_id, snapshots)

    async def _load_references(self, store: FigureStore, figure_id: str,
                               snapshots: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        snapshots = [dict(item) for item in snapshots]
        references = []
        for item in snapshots:
            item["asset_id"] = "asset_ref_" + item["sha256"]
            item["image_url"] = f"/api/sessions/{quote(store.scope.session_key, safe='')}/figures/{figure_id}/assets/{item['asset_id']}"
            path = store.internal_file(figure_id, item["file"])
            content = await asyncio.to_thread(path.read_bytes)
            if hashlib.sha256(content).hexdigest() != item["sha256"]:
                raise FigureError(409, "RESOURCE_NOT_READY", "历史参考图校验失败。")
            references.append({**item, "data_uri": "data:" + item["mime"] + ";base64," + base64.b64encode(content).decode(), "local_path": str(path)})
        return references, snapshots

    async def _run(self, scope: FigureScope, figure_id: str, request: FigureRequest,
                   sources: SourceBundle, previous: dict[str, Any] | None, executor: FigureExecutor,
                   *, prepared: dict[str, Any] | None = None,
                   prepared_references: list[dict[str, Any]] | None = None) -> None:
        store = FigureStore(scope)
        phase = "queued"
        try:
            async with self._semaphore:
                with self.activity():
                    phase = "retrieving"
                    await asyncio.to_thread(self._stage, store, figure_id, phase)
                    if request.bitmap_edit and previous is not None:
                        references, snapshots = [], previous["references"]
                        design = previous.get("design_summary") or "Selected image regions"
                    elif prepared is None:
                        references, snapshots = await self._references(store, figure_id, request, previous)
                        phase = "analyzing"
                        await asyncio.to_thread(self._stage, store, figure_id, phase,
                                                reference_ids=[r["id"] for r in snapshots], references=snapshots)
                        design = await executor.analyze(scope, request, sources, references)
                    else:
                        references, snapshots = await self._load_references(store, figure_id, prepared_references or [])
                        design = json.dumps({
                            **prepared["style"],
                            "sketch_edits": sketch_edits(prepared["style"], prepared["original_style"]),
                            "reference_design": prepared["original_style"].get("reference_design", {}),
                        }, ensure_ascii=False)
                    if not isinstance(design, str) or not design.strip() or len(design) > (100000 if prepared else 48000):
                        raise FigureError(502, "PROVIDER_FAILED", "参考图分析未返回有效设计说明。")
                    phase = "generating"
                    await asyncio.to_thread(self._stage, store, figure_id, phase, design_summary=design)
                    # For a paper draft, the latest confirmed outline and sketch
                    # are the generation inputs. Older content remains in versions.
                    output = await executor.generate(scope, request, sources, references, design,
                                                     previous if prepared is None else None)
                    if not output.assets:
                        raise FigureError(502, "PROVIDER_FAILED", "模型未返回图稿。")
                    if request.mode == "svg" and not any(a.format == "svg" for a in output.assets):
                        raise FigureError(502, "INVALID_ASSET", "矢量模式没有返回 SVG 原件。")
                    if request.mode == "bitmap" and not any(a.format in {"png", "jpg", "webp"} for a in output.assets):
                        raise FigureError(502, "INVALID_ASSET", "位图模式没有返回图片原件。")
                    version_id, assets = "fv_" + uuid4().hex, []
                    for asset in output.assets:
                        if asset.format not in {"svg", "png", "jpg", "webp", "drawio"} or len(asset.content) > 16 * 1024 * 1024:
                            raise FigureError(502, "INVALID_ASSET", "生成的图稿格式或大小不受支持。")
                        content = validate_svg(asset.content.decode("utf-8")) if asset.format == "svg" else asset.content
                        dimensions = {}
                        if asset.format in {"png", "jpg", "webp"}:
                            from io import BytesIO

                            from PIL import Image, UnidentifiedImageError
                            try:
                                with Image.open(BytesIO(content)) as image:
                                    if image.width * image.height > 25_000_000:
                                        raise ValueError
                                    dimensions = {"width": image.width, "height": image.height}
                                    expected_mime = {"png": "image/png", "jpg": "image/jpeg", "webp": "image/webp"}[asset.format]
                                    if Image.MIME[image.format] != expected_mime or asset.mime != expected_mime:
                                        raise ValueError
                                    image.verify()
                            except (OSError, ValueError, SyntaxError, UnidentifiedImageError, Image.DecompressionBombError):
                                raise FigureError(502, "INVALID_ASSET", "服务商没有返回有效的指定格式图片。") from None
                            width, height = map(int, request.aspect_ratio.split(":"))
                            if abs(dimensions["width"] / dimensions["height"] - width / height) > .05:
                                output.limitations.append("服务商返回的图片比例与所选比例不一致，请核对实际尺寸。")
                        asset_id, relative = await asyncio.to_thread(store.save_asset, figure_id, version_id, content, asset.format)
                        assets.append({"id": asset_id, "format": asset.format, "mime": asset.mime, "role": asset.role, "file": relative,
                                       "sha256": hashlib.sha256(content).hexdigest(), **dimensions})
                    with store.transaction():
                        state = store.read(figure_id)
                        for reference in snapshots:
                            assets.append({"id": reference["asset_id"], "format": {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}[reference["mime"]],
                                "role": "reference", "mime": reference["mime"], "file": reference["file"], "sha256": reference["sha256"]})
                        version = {"id": version_id, "parent_version_id": previous["id"] if previous else None,
                            "mode": request.mode, "instruction": request.instruction, "aspect_ratio": request.aspect_ratio,
                            "sources": asdict(sources), "source_refs": request.source_refs or (previous["source_refs"] if previous else []),
                            "reference_ids": [r["id"] for r in snapshots], "references": snapshots,
                            "design_summary": design, "provider": output.provider, "model": output.model, "model_calls": output.model_calls,
                            "assets": assets, "limitations": output.limitations, "created_at": now()}
                        if prepared is not None:
                            version.update(target=prepared["target"], outline=prepared["outline"],
                                           extraction=prepared["extraction"], style=prepared["style"],
                                           original_style=prepared["original_style"],
                                           paper={key: value for key, value in prepared["paper"].items() if key != "file"})
                        if request.bitmap_edit and previous is not None:
                            version.update({key: previous[key] for key in ("target", "outline", "extraction", "style", "original_style", "paper")
                                            if key in previous})
                            version.update(bitmap_edit=request.bitmap_edit, regions=request.regions)
                        if self._editable_builder is not None:
                            version["editable"] = {"status": "queued"}
                        state["versions"].append(version)
                        state.update(current_version_id=version_id, status="completed", error=None)
                        state.pop("pending", None)
                        if prepared is None and "draft" not in state:
                            state.pop("references", None)
                        store.write(state)
                        if self._editable_builder is not None:
                            self._enqueue_editable(scope, figure_id, version_id)
        except asyncio.CancelledError:
            self._stage(store, figure_id, "needs_attention" if phase == "generating" else "cancelled",
                        error={"code": "CANCELLED", "message": "本机任务已停止；已经发出的模型请求可能仍在服务商执行。" if phase == "generating" else "绘图任务已取消。", "retryable": False})
        except FigureError as exc:
            self._stage(store, figure_id, "needs_attention" if exc.code == "PROVIDER_UNCERTAIN" else "failed", error=exc.payload()["error"])
        except Exception:
            logging.getLogger(__name__).exception("Figure generation failed")
            self._stage(store, figure_id, "needs_attention" if phase == "generating" else "failed",
                        error={"code": "PROVIDER_UNCERTAIN" if phase == "generating" else "FIGURE_FAILED",
                               "message": "绘图未完成，请核对已保存的产物后重试。", "retryable": False})
        finally:
            try:
                await executor.close()
            except Exception:
                logging.getLogger(__name__).exception("Figure provider transport cleanup failed")

    async def cancel(self, scope: FigureScope, figure_id: str) -> dict[str, Any]:
        identifier(figure_id, "figure_id")
        store = FigureStore(scope)
        state = await asyncio.to_thread(store.read, figure_id)
        task = self._tasks.get(figure_id)
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            state = await asyncio.to_thread(store.read, figure_id)
            if state["status"] in ACTIVE_STATES:
                await asyncio.to_thread(self._stage, store, figure_id, "cancelled")
        elif state["status"] in ACTIVE_STATES:
            await asyncio.to_thread(store.recover, set(self._tasks))
        return public_state(await asyncio.to_thread(store.read, figure_id))

    async def wait(self, scope: FigureScope, figure_id: str, seconds: int) -> dict[str, Any]:
        # Authorize before touching the live task; caller cancellation never cancels generation.
        result = await self.read(scope, figure_id)
        task = self._tasks.get(figure_id)
        if task is not None and seconds:
            try:
                await asyncio.wait_for(asyncio.shield(task), timeout=seconds)
            except asyncio.TimeoutError:
                return await self.read(scope, figure_id)
            return await self.read(scope, figure_id)
        return result
