"""A real authenticated WebSocket submission survives client disconnection."""
from __future__ import annotations

import asyncio
import socket
from urllib.parse import quote

import httpx
import pytest
from research_ext.figures.models import FigureError, FigureScope

from nanobot.bus.queue import MessageBus
from nanobot.channels.websocket.runtime import WebSocketChannel, WebSocketConfig
from nanobot.channels.websocket.tests.ws_test_client import WsTestClient
from nanobot.security.workspace_access import build_workspace_scope
from nanobot.session.manager import SessionManager
from nanobot.webui.figure_host import LIBRARY_FIGURE_SCOPE
from nanobot.webui.gateway_services import build_gateway_services
from tests.webui.test_research_figures import FixtureHost, finish, gallery_fixture, request


@pytest.mark.asyncio
@pytest.mark.parametrize("library", [False, True])
async def test_real_websocket_submit_disconnect_and_authenticated_http_read(tmp_path, monkeypatch, library):
    monkeypatch.setattr("nanobot.config.paths.get_data_dir", lambda: tmp_path / "data")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    config = WebSocketConfig.model_validate({"enabled": True, "host": "127.0.0.1", "port": port,
        "path": "/", "allowFrom": ["*"], "websocketRequiresToken": True})
    bus = MessageBus()
    manager = SessionManager(workspace, sessions_root=tmp_path / "sessions")
    gateway = build_gateway_services(config=config, bus=bus, session_manager=manager, static_dist_path=None,
        workspace_path=workspace, default_restrict_to_workspace=True, config_path=tmp_path / "config.json",
        runtime_model_name=None, runtime_surface="browser", runtime_capabilities_overrides=None)
    await gateway.workspaces.stage_scope("wire-figure", build_workspace_scope(workspace, "restricted"))
    chat_key = "websocket:wire-figure"
    key = LIBRARY_FIGURE_SCOPE if library else chat_key
    if library:
        library_scope = gateway.http.figures.host.scope(key)
        with pytest.raises(FigureError, match="仅支持引用论文库"):
            await gateway.http.figures.host.resolve_sources(library_scope, [{"kind": "evidence_item", "id": "foreign"}])
    service = gateway.http.figures.service
    host = FixtureHost()
    host.executor.block = asyncio.Event()
    service.host = host
    service.gallery = gallery_fixture(tmp_path / "gallery")
    channel = WebSocketChannel(config, bus, gateway=gateway)
    server = asyncio.create_task(channel.start())
    token = gateway.tokens.issue_token(60, audience="webui")
    api_token = gateway.tokens.issue_api_token(60)
    client = WsTestClient(f"ws://127.0.0.1:{port}/", client_id="figure-client", token=token)
    try:
        await client.connect(timeout=5)
        await client.recv_ready()
        await client.send_json({"type": "webui_request", "request_id": "figure-wire-envelope",
            "action": "figures.mutate", "payload": {"session_key": key, **request()}})
        async with asyncio.timeout(10):
            while True:
                envelope = await client.recv_raw()
                if envelope.get("event") == "webui_response" and envelope.get("request_id") == "figure-wire-envelope":
                    break
        assert envelope["ok"] is True, envelope
        figure_id = envelope["result"]["figure_id"]
        await asyncio.wait_for(host.executor.started.wait(), 5)
        await client.close()
        assert not service._tasks[figure_id].cancelled()
        host.executor.block.set()
        complete = await finish(service, FigureScope(workspace, key), figure_id)
        assert complete["status"] == "completed"
        async with httpx.AsyncClient(trust_env=False, timeout=5) as http:
            url = f"http://127.0.0.1:{port}/api/sessions/{quote(key)}/figures/{figure_id}"
            denied = await http.get(url)
            assert denied.status_code == 401
            response = await http.get(url, headers={"Authorization": "Bearer " + api_token})
            assert response.status_code == 200
            assert response.json()["current_version_id"] == complete["current_version_id"]
            summary = await http.get(url.rsplit("/", 1)[0], headers={"Authorization": "Bearer " + api_token})
            item = summary.json()["items"][0]
            assert item["figure_id"] == figure_id and item["version_count"] == 1
            preview = await http.get(f"{url}/assets/{item['preview_asset_id']}", headers={"Authorization": "Bearer " + api_token})
            assert preview.status_code == 200
            other = chat_key if library else LIBRARY_FIGURE_SCOPE
            denied_scope = await http.get(url.replace(quote(key), quote(other)), headers={"Authorization": "Bearer " + api_token})
            assert denied_scope.status_code == 404
    finally:
        await client.close()
        await channel.stop()
        await asyncio.gather(server, return_exceptions=True)
