"""Observable contracts for reference retrieval, durable jobs and panel routes."""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import quote

import pytest
from PIL import Image
from research_ext.figures.gallery import FigureGallery
from research_ext.figures.models import (
    FigureAsset,
    FigureError,
    FigureScope,
    GeneratedFigure,
    SourceBundle,
    digest,
)
from research_ext.figures.service import FigureService
from research_ext.figures.store import FigureStore, atomic_bytes, atomic_json
from research_ext.figures.svg import validate_svg
from research_ext.tools.research_figure import ResearchFigureTool
from websockets.datastructures import Headers
from websockets.http11 import Request

from nanobot.agent.tools.context import RequestContext, request_context
from nanobot.bus.queue import MessageBus
from nanobot.channels.websocket.runtime import WebSocketConfig
from nanobot.security.workspace_access import (
    bind_workspace_scope,
    build_workspace_scope,
    reset_workspace_scope,
)
from nanobot.session.manager import SessionManager
from nanobot.webui.gateway_services import build_gateway_services

SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160" viewBox="0 0 320 160"><rect x="10" y="10" width="300" height="140" fill="#ffffff"/><text x="30" y="80" font-size="18">Editable workflow</text></svg>'


def gallery_fixture(root: Path) -> FigureGallery:
    revision = "1" * 40
    base = root / "versions" / revision
    base.mkdir(parents=True)
    rows = [{"id": "fixture-rag", "title": "Retrieval augmented agent workflow", "authors": ["Fixture Author"],
             "image": "images/acl/final/fixture-rag.jpg", "pattern": "pipeline", "venue": "acl", "year": 2025,
             "paper": "https://example.org/fixture", "w": 64, "h": 32},
            {"id": "fixture-robot", "title": "Robot diffusion policy", "authors": ["Fixture Author"],
             "image": "images/iclr/final/fixture-robot.jpg", "pattern": "framework", "venue": "iclr", "year": 2024}]
    data = {"figures.json": rows, "ids.json": [r["id"] for r in rows],
            "bm25.json": {"docs": [["retrieval", "augmented", "agent", "workflow", "pipeline"], ["robot", "diffusion", "policy"]]}}
    hashes = {}
    for name, value in data.items():
        raw = json.dumps(value).encode()
        atomic_bytes(base / name, raw)
        hashes[name] = hashlib.sha256(raw).hexdigest()
    atomic_json(base / "manifest.json", {"revision": revision, "files": hashes})
    atomic_json(root / "active.json", {"revision": revision})
    gallery = FigureGallery(root)
    gallery.load()
    for row, color in zip(rows, ("#ffffff", "#dbeafe"), strict=True):
        buffer = io.BytesIO()
        Image.new("RGB", (64, 32), color).save(buffer, "PNG")
        raw_image = buffer.getvalue()
        path = base / "images" / (digest(row["id"]) + ".jpg")
        atomic_bytes(path, raw_image)
        atomic_json(path.with_suffix(".json"), {**gallery.public_reference(row), "mime": "image/png", "sha256": hashlib.sha256(raw_image).hexdigest()})
    return gallery


class FixtureExecutor:
    def __init__(self):
        self.calls = []
        self.block = None
        self.started = asyncio.Event()

    async def close(self):
        pass

    async def analyze(self, scope, request, sources, references):
        self.calls.append(("analysis", request.mode, len(references)))
        return "横向流程，保留可编辑文字与足够间距。"

    async def generate(self, scope, request, sources, references, design, previous):
        self.calls.append(("generate", request.mode, previous["id"] if previous else None))
        self.started.set()
        if self.block is not None:
            await self.block.wait()
        if request.mode == "svg":
            assets = [FigureAsset(SVG.encode(), "svg", "image/svg+xml")]
        else:
            buffer = io.BytesIO()
            Image.new("RGB", (64, 32), "#ddeeff").save(buffer, "PNG")
            assets = [FigureAsset(buffer.getvalue(), "png", "image/png")]
        return GeneratedFigure(assets, "fixture", "fixture-model")


class FixtureHost:
    def __init__(self):
        self.executor = FixtureExecutor()

    async def capabilities(self, scope):
        return {"modes": [{"id": mode, "available": True} for mode in ("svg", "bitmap")]}

    async def resolve_sources(self, scope, refs):
        return SourceBundle("fixture input", [{"text": "fixture input", "sha256": "fixture"}])

    async def preflight(self, scope, request, sources):
        return self.executor


def request(**overrides):
    return {"action": "create", "request_id": "fixture-request-1", "mode": "svg",
            "instruction": "检索增强 agent 流程图", **overrides}


async def finish(service: FigureService, scope: FigureScope, figure_id: str):
    task = service._tasks.get(figure_id)
    if task is not None:
        # Editing a composite figure can include a cold browser launch on Windows.
        await asyncio.wait_for(asyncio.shield(task), 45)
    return await service.read(scope, figure_id)


def test_gallery_bilingual_ranking_filters_and_alignment(tmp_path):
    gallery = gallery_fixture(tmp_path / "gallery")
    result = gallery.search("检索增强 流程图")
    assert result["items"][0]["id"] == "fixture-rag"
    assert result["retrieval_mode"] == "bm25" and result["semantic_available"] is False
    assert gallery.search("robot", venue="iclr", year="2024")["items"][0]["id"] == "fixture-robot"
    assert gallery.search("robot", venue="iclr", cursor=0, limit=1)["next_cursor"] is None
    # The corrupted index must fail closed instead of pairing a paper with another image.
    atomic_json(gallery.base / "ids.json", ["fixture-robot", "fixture-rag"])
    fresh = FigureGallery(gallery.root)
    with pytest.raises(FigureError, match="校验失败"):
        fresh.search("robot")


def test_resource_pack_import_keeps_cached_images(tmp_path, monkeypatch):
    from research_ext.figures import gallery as gallery_module
    from research_ext.figures.prepare import prepare

    original = gallery_fixture(tmp_path / "original")
    prepare(tmp_path / "offline", source=original.base)
    restored = FigureGallery(tmp_path / "offline")

    def offline(_url, **_kwargs):
        raise AssertionError("An imported cached reference must not require network")

    monkeypatch.setattr(gallery_module, "download", offline)
    content, provenance = restored.image("fixture-rag")
    assert content and provenance["id"] == "fixture-rag"
    assert provenance["gallery_revision"] == "1" * 40


@pytest.mark.parametrize("body", [
    '<svg><script>alert(1)</script></svg>', '<svg><image href="file:///secret" /></svg>',
    '<svg><rect onload="alert(1)" /></svg>', '<svg><rect fill="url(https://example.org/a)" /></svg>',
    '<!DOCTYPE svg [<!ENTITY x "secret">]><svg><text>&x;</text></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject /></svg>',
])
def test_active_svg_is_rejected(body):
    with pytest.raises(FigureError):
        validate_svg(body)


@pytest.mark.asyncio
async def test_modes_versions_idempotency_and_session_isolation(tmp_path):
    scope = FigureScope(tmp_path / "project", "websocket:first")
    scope.workspace.mkdir()
    host = FixtureHost()
    service = FigureService(host, gallery_fixture(tmp_path / "gallery"))
    try:
        raw = request()
        with pytest.raises(FigureError) as missing:
            await service.submit(scope, {k: v for k, v in raw.items() if k != "mode"})
        assert missing.value.code == "MODE_REQUIRED"
        created, replay = await asyncio.gather(service.submit(scope, raw), service.submit(scope, raw))
        assert created["figure_id"] == replay["figure_id"]
        first = await finish(service, scope, created["figure_id"])
        assert first["status"] == "completed", first
        assert len(first["versions"]) == 1
        assert len([c for c in host.executor.calls if c[0] == "generate"]) == 1
        assert "file" not in first["versions"][0]["assets"][0]
        assert "file" not in first["versions"][0]["references"][0]
        reference = first["versions"][0]["references"][0]
        saved_reference, _ = FigureStore(scope).asset(created["figure_id"], reference["asset_id"])
        assert saved_reference.is_file() and "/api/sessions/" in reference["image_url"]
        with pytest.raises(FigureError) as conflict:
            await service.submit(scope, request(instruction="different"))
        assert conflict.value.code == "REQUEST_CONFLICT"
        other = FigureScope(scope.workspace, "websocket:other")
        assert (await service.list(other))["items"] == []
        with pytest.raises(FigureError):
            await service.read(other, created["figure_id"])
        revised = await service.submit(scope, request(action="revise", request_id="fixture-revise-1", mode="bitmap",
            figure_id=created["figure_id"], base_version_id=first["current_version_id"], instruction="改成位图"))
        second = await finish(service, scope, revised["figure_id"])
        assert [v["mode"] for v in second["versions"]] == ["svg", "bitmap"]
        assert second["versions"][1]["parent_version_id"] == first["current_version_id"]
        with pytest.raises(FigureError) as stale:
            await service.submit(scope, request(action="revise", request_id="stale", mode="svg",
                figure_id=created["figure_id"], base_version_id=first["current_version_id"]))
        assert stale.value.code == "VERSION_CONFLICT"
        # Replaying the old successful operation still works after a later version.
        assert (await service.submit(scope, raw))["current_version_id"] == second["current_version_id"]
    finally:
        await service.close()


@pytest.mark.asyncio
async def test_cancel_and_restart_do_not_regenerate(tmp_path):
    scope = FigureScope(tmp_path / "project", "websocket:first")
    scope.workspace.mkdir()
    host = FixtureHost()
    host.executor.block = asyncio.Event()
    service = FigureService(host, gallery_fixture(tmp_path / "gallery"))
    created = await service.submit(scope, request())
    await asyncio.wait_for(host.executor.started.wait(), 5)
    in_progress = await service.read(scope, created["figure_id"])
    assert in_progress["references"] and "file" not in in_progress["references"][0]
    assert FigureStore(scope).asset(created["figure_id"], in_progress["references"][0]["asset_id"])[0].is_file()
    await service.close()
    second = FigureService(host, service.gallery)
    try:
        record = await second.read(scope, created["figure_id"])
        assert record["status"] == "needs_attention"
        assert record["versions"] == []
        await second.submit(scope, request())
        assert len([c for c in host.executor.calls if c[0] == "generate"]) == 1
    finally:
        await second.close()


@pytest.mark.asyncio
async def test_completed_asset_tampering_is_detected(tmp_path):
    scope = FigureScope(tmp_path / "project", "websocket:first")
    scope.workspace.mkdir()
    service = FigureService(FixtureHost(), gallery_fixture(tmp_path / "gallery"))
    try:
        result = await service.submit(scope, request())
        state = await finish(service, scope, result["figure_id"])
        store = FigureStore(scope)
        asset = state["versions"][0]["assets"][0]
        path, _ = store.asset(result["figure_id"], asset["id"])
        path.write_text("changed", encoding="utf-8")
        with pytest.raises(FigureError) as changed:
            store.asset(result["figure_id"], asset["id"])
        assert changed.value.code == "ASSET_CHANGED"
    finally:
        await service.close()


@pytest.mark.asyncio
async def test_agent_tool_requires_user_mode_choice_and_returns_the_same_jobs(tmp_path):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    service = FigureService(FixtureHost(), gallery_fixture(tmp_path / "gallery"))
    service.register(workspace)
    tool = ResearchFigureTool(workspace)
    token = bind_workspace_scope(build_workspace_scope(workspace, "restricted"))
    try:
        context = RequestContext(channel="websocket", chat_id="first", session_key="websocket:first", original_user_text="画一张方法总览图")
        with request_context(context):
            refused = await tool.execute(**request())
            assert "MODE_REQUIRED" in str(refused)
            assert (await service.list(FigureScope(workspace, "websocket:first")))["items"] == []
        selected = RequestContext(channel="websocket", chat_id="first", session_key="websocket:first", original_user_text="请生成 SVG 方法总览图")
        with request_context(selected):
            result = json.loads(str(await tool.execute(**request())))
            result = json.loads(str(await tool.execute(action="read", figure_id=result["figure_id"], wait_seconds=5)))
        assert result["status"] == "completed"
        assert result["versions"][0]["mode"] == "svg"
    finally:
        reset_workspace_scope(token)
        await service.close()


@pytest.mark.asyncio
async def test_selected_material_snapshots_survive_source_edits(tmp_path, monkeypatch):
    from nanobot.webui.evidence import add_evidence
    from nanobot.webui.figure_host import NanobotFigureHost
    from nanobot.webui.settings_services import WebUISettingsConfig
    from nanobot.webui.workspaces import WebUIWorkspaceController

    workspace = tmp_path / "workspace"
    workspace.mkdir()
    path = workspace / "method.txt"
    path.write_text("Original retrieval method", encoding="utf-8")
    controller = WebUIWorkspaceController(session_manager=None, default_workspace=workspace, default_restrict_to_workspace=True)
    web_scope = build_workspace_scope(workspace, "restricted")
    await controller.stage_scope("sources", web_scope)
    key = "websocket:sources"
    item = add_evidence(web_scope, key, {"kind": "file", "path": "method.txt"})["item"]
    ref = {"kind": "evidence_item", "id": item["id"]}
    host = NanobotFigureHost(WebUISettingsConfig(tmp_path / "config.json"), controller)

    async def preflight(_scope, _request, _sources):
        return FixtureExecutor()

    monkeypatch.setattr(host, "preflight", preflight)
    service = FigureService(host, gallery_fixture(tmp_path / "gallery"))
    scope = FigureScope(workspace, key)
    try:
        created = await service.submit(scope, request(source_refs=[ref]))
        first = await finish(service, scope, created["figure_id"])
        path.write_text("Updated retrieval method", encoding="utf-8")
        await service.submit(scope, request(action="revise", figure_id=created["figure_id"], request_id="source-revision",
            base_version_id=first["current_version_id"], instruction="改配色"))
        second = await finish(service, scope, created["figure_id"])
        await service.submit(scope, request(action="revise", figure_id=created["figure_id"], request_id="source-refresh",
            base_version_id=second["current_version_id"], instruction="改用新方法", source_refs=[ref]))
        await finish(service, scope, created["figure_id"])
        versions = FigureStore(scope).read(created["figure_id"])["versions"]
        assert [v["sources"]["text"] for v in versions] == ["Original retrieval method", "Original retrieval method", "Updated retrieval method"]
        assert versions[0]["sources"]["snapshots"][0]["sha256"] == versions[1]["sources"]["snapshots"][0]["sha256"]
        assert versions[0]["sources"]["snapshots"][0]["sha256"] != versions[2]["sources"]["snapshots"][0]["sha256"]
        (workspace / "broken.pdf").write_bytes(b"%PDF-1.4 invalid")
        broken = add_evidence(web_scope, key, {"kind": "file", "path": "broken.pdf"})["item"]
        with pytest.raises(FigureError) as invalid_pdf:
            await service.submit(scope, request(request_id="invalid-pdf", source_refs=[{"kind": "evidence_item", "id": broken["id"]}]))
        assert invalid_pdf.value.code == "INVALID_SOURCE_REF"
    finally:
        await service.close()


@pytest.mark.asyncio
async def test_panel_auth_mutation_mapping_asset_and_scope(tmp_path, monkeypatch):
    monkeypatch.setattr("nanobot.config.paths.get_data_dir", lambda: tmp_path / "data")
    workspace = tmp_path / "project"
    workspace.mkdir()
    manager = SessionManager(workspace, sessions_root=tmp_path / "sessions")
    gateway = build_gateway_services(config=WebSocketConfig(), bus=MessageBus(), session_manager=manager,
        static_dist_path=None, workspace_path=workspace, default_restrict_to_workspace=True,
        config_path=tmp_path / "config.json", runtime_model_name=None, runtime_surface="browser", runtime_capabilities_overrides=None)
    await gateway.workspaces.stage_scope("figure-test", build_workspace_scope(workspace, "restricted"))
    key = "websocket:figure-test"
    gateway.http.figures.service.gallery = gallery_fixture(tmp_path / "gallery")
    gateway.http.figures.service.host = FixtureHost()
    token = gateway.tokens.issue_api_token(60)
    headers = Headers({"Authorization": "Bearer " + token})
    connection = SimpleNamespace(request=Request("/", headers))
    handler = gateway.http
    try:
        forbidden = await handler.dispatch(connection, Request("/api/figures/gallery?q=rag", Headers()))
        assert forbidden.status_code == 401
        blocked = await handler.dispatch(connection, Request("/api/figures/mutate", headers))
        assert blocked.status_code == 405
        caps = await handler.dispatch(connection, Request("/api/figures/capabilities?session=" + quote(key), headers))
        assert caps.status_code == 200 and len(json.loads(caps.body)["modes"]) == 2
        started = await handler.dispatch_webui_mutation(connection, "figures.mutate", {"session_key": key, **request()})
        assert started.status_code == 200, started.body
        figure_id = json.loads(started.body)["figure_id"]
        state = await finish(handler.figures.service, FigureScope(workspace, key), figure_id)
        asset = state["versions"][0]["assets"][0]
        uri = "/api/sessions/" + quote(key) + "/figures/" + figure_id + "/assets/" + asset["id"]
        rendered = await handler.dispatch(connection, Request(uri, headers))
        assert rendered.status_code == 200
        assert rendered.headers["Content-Type"] == "image/svg+xml"
        assert "sandbox" in rendered.headers["Content-Security-Policy"]
        assert b"Editable workflow" in rendered.body
        unknown = await handler.dispatch(connection, Request("/api/sessions/websocket%3Amissing/figures", headers))
        assert unknown.status_code == 403
    finally:
        await handler.figures.close()

