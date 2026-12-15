"""Exercise the paper draft workflow through authenticated WS and real HTTP."""
from __future__ import annotations

import asyncio
import base64
import io
import json
import socket
import threading
from email import policy
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote
from zipfile import ZipFile

import httpx
import pytest
from PIL import Image
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from research_ext.figures.models import FigureScope
from research_ext.figures.service import FigureService
from research_ext.figures.svg_layout import SvgLayoutAudit

from nanobot.bus.queue import MessageBus
from nanobot.channels.websocket.runtime import WebSocketChannel, WebSocketConfig
from nanobot.channels.websocket.tests.ws_test_client import WsTestClient
from nanobot.config.schema import Config, ModelAPIConfig, ModelPresetConfig, ProviderConfig
from nanobot.providers.image_generation import IMAGE_RELAY_PROVIDER
from nanobot.session.manager import SessionManager
from nanobot.webui.figure_host import LIBRARY_FIGURE_SCOPE
from nanobot.webui.gateway_services import build_gateway_services
from nanobot.webui.paper_library import import_file, state_summary
from nanobot.webui.settings_capabilities import update_image_generation_settings
from tests.webui.test_research_figures import SVG, finish, gallery_fixture


def test_extracted_figure_prompt_does_not_override_reference_layout():
    outline = [{"kind": "method", "title": "Rerank", "content": "Rerank the retrieved candidates"}]
    draft = {"target": "overview", "outline": outline, "extraction": {
        "title": "Retrieval paper", "figure_prompt": "Divide the figure into four equal columns",
        "modules": outline, "missing": [],
    }}
    assert "four equal columns" in FigureService._drawing_content(draft, for_recommendations=True)
    content = FigureService._drawing_content(draft)
    assert "four equal columns" not in content
    assert "Rerank the retrieved candidates" in content


def paper_pdf() -> bytes:
    writer = PdfWriter()
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    for lines in (
        ("Workflow: retrieve documents and rerank candidates before answer generation.",
         "The first stage chooses candidates.",
         "The second ranks documents from most to least relevant."),
        ("Results: On the same test split, reranking reached 91.5% accuracy.",
         "Both evaluated systems use the same benchmark and split.",
         "All predictions were evaluated with the same protocol."),
    ):
        page = writer.add_blank_page(width=612, height=792)
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"): DictionaryObject({NameObject("/F1"): writer._add_object(font)}),
        })
        stream = DecodedStreamObject()
        body = " 0 -16 Td ".join(f"({line}) Tj" for line in lines)
        stream.set_data(f"BT /F1 10 Tf 24 740 Td {body} ET".encode())
        page[NameObject("/Contents")] = writer._add_object(stream)
    output = io.BytesIO()
    writer.write(output)
    return output.getvalue()


@pytest.mark.asyncio
async def test_pdf_outline_edit_style_preview_and_generate_over_gateway(tmp_path, monkeypatch):
    async def clean_layout(_svg, panels):
        assert panels[0] == (180, 90, 350, 210)
        return SvgLayoutAudit({"overflow": 0, "panel": 0, "overlap": 0, "geometry": 0}, [], 1)

    monkeypatch.setattr("nanobot.webui.figure_host.audit_svg_layout", clean_layout)
    captured = []
    png = io.BytesIO()
    Image.new("RGB", (160, 90), "#abcdee").save(png, "PNG")
    image_b64 = base64.b64encode(png.getvalue()).decode()
    patch = io.BytesIO()
    Image.new("RGB", (80, 80), "#efbbdd").save(patch, "PNG")
    patch_b64 = base64.b64encode(patch.getvalue()).decode()
    redrawn = io.BytesIO()
    Image.new("RGB", (80, 80), "#bce7df").save(redrawn, "PNG")
    redraw_b64 = base64.b64encode(redrawn.getvalue()).decode()
    style = {
        "palette": {"background": "#e0f2fe", "primary": "#dbeafe", "accent": "#2563eb", "neutral": "#172554"},
        "typography": {"title": 42, "panelHeader": 36, "label": 24, "note": 16},
        "panels": [
            {"name": "Left stack", "x": 60, "y": 90, "w": 350, "h": 210},
            {"name": "Primary evidence", "x": 620, "y": 90, "w": 540, "h": 420},
        ],
        "layoutBlueprint": [{"id": "zone-1", "moduleKinds": ["flow strip"]}],
        "sketch": {"nodes": [
            {"id": "group", "parent": "panel-1", "kind": "group", "role": "dashed band", "x": 80, "y": 135, "w": 305, "h": 145, "frame": "dashed"},
            {"id": "input", "parent": "group", "kind": "module", "role": "input slot", "x": 95, "y": 170, "w": 140, "h": 65},
            {"id": "chart", "parent": "panel-2", "kind": "chart", "role": "result slot", "x": 700, "y": 160, "w": 250, "h": 170},
        ], "connections": [{"source": "input", "target": "chart", "line": "dashed", "route": "elbow"}]},
        "refinedPrompt": "Group stages within a container, with a dashed feedback route.",
        "representative": ["fixture-rag", "fixture-robot"],
        "imageRefIds": ["fixture-robot", "fixture-rag"],
    }
    image_status = 200
    reconstruction_status = 200
    echo_input = False
    style_waiting = False
    release_style = threading.Event()

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            raw_body = self.rfile.read(int(self.headers["Content-Length"]))
            if self.path.endswith("/images/edits"):
                message = BytesParser(policy=policy.default).parsebytes(
                    f"Content-Type: {self.headers['Content-Type']}\r\n\r\n".encode() + raw_body,
                )
                body = {part.get_param("name", header="content-disposition"): part.get_payload(decode=True).decode("utf-8")
                        for part in message.iter_parts() if part.get_filename() is None}
                body["references"] = [part.get_payload(decode=True) for part in message.iter_parts()
                                      if part.get_param("name", header="content-disposition") == "image[]"]
                captured.append((self.path, body))
            else:
                body = json.loads(raw_body)
                captured.append((self.path, body))
            image_request = self.path.endswith(("/images/edits", "/images/generations"))
            if image_request and image_status == 0:
                self.close_connection = True
                return
            if self.path.endswith("/chat/completions"):
                prompt = body["messages"][0]["content"]
                if "为论文总览图从所给论文" in prompt:
                    self.close_connection = True
                    return
                if isinstance(prompt, list) and any("reading an existing diagram" in item.get("text", "") for item in prompt):
                    answer = json.dumps({"nodes": [{"id": "n1", "label": "Edited"}], "edges": [], "style": "simple"})
                elif "为流程图从所给论文" in prompt:
                    answer = json.dumps({"title": "Retrieval paper", "abstract": "Retrieval and reranking",
                                         "figurePrompt": "Draw the Rerank candidates step.", "selectedSections": [{
                        "kind": "step", "section": "Rerank", "summary": "Rerank candidates",
                        "page": 1, "evidence": "Paraphrase, to be verified by page",
                    }]})
                elif "为实验结果图从所给论文" in prompt:
                    assert "【第 2 页】\nResults:" in body["messages"][1]["content"]
                    answer = json.dumps({"title": "Retrieval paper", "abstract": "",
                                         "figurePrompt": "Plot the test accuracy.", "selectedSections": [
                        {"kind": "result", "section": "Accuracy", "summary": "91.5% accuracy",
                         "page": 2, "evidence": "Results: On the same test split, reranking reached 91.5% accuracy."},
                        {"kind": "ablation", "section": "Unsupported", "summary": "99.9% accuracy",
                         "page": 2, "evidence": "reranking reached 91.5% accuracy"},
                        {"kind": "result", "section": "Invalid page", "summary": "91.5% accuracy",
                         "page": 3, "evidence": "reranking reached 91.5% accuracy"},
                    ]})
                elif "expert scientific-figure design analyst" in prompt:
                    if style_waiting:
                        release_style.wait(5)
                        self.close_connection = True
                        return
                    answer = json.dumps(style)
                elif "meticulous scientific-figure vectorization service" in prompt:
                    if reconstruction_status == 504:
                        self.send_error(504)
                        return
                    answer = json.dumps({"nodes": [
                        {"type": "rect", "x": 3, "y": 4, "w": 120, "h": 70, "fill": "#abcdee"},
                        {"type": "text", "x": 10, "y": 20, "w": 140, "h": 20, "fontSize": 12, "text": "Editable workflow"},
                    ]})
                elif "Compare image 1" in prompt:
                    answer = json.dumps({key: {"rating": "partial", "note": "Shared center flow"}
                                         for key in ("layout", "nesting", "connectors", "palette")})
                else:
                    assert any('id="reference-panel-1" data-role="panel" x="180"' in part.get("text", "")
                               for part in body["messages"][1]["content"])
                    answer = SVG
                data = {"id": "fixture-call", "object": "chat.completion", "model": body["model"],
                        "choices": [{"index": 0, "finish_reason": "stop",
                                     "message": {"role": "assistant", "content": answer}}]}
            elif self.path.endswith("/responses"):
                data = {"id": "fixture-response", "object": "response", "status": "completed", "model": body["model"],
                        "output": [{"type": "message", "id": "fixture-message", "role": "assistant",
                                    "status": "completed", "content": [{"type": "output_text", "text": SVG,
                                                                        "annotations": []}]}]}
            else:
                instruction = str(body.get("prompt", ""))
                output_png = patch_b64 if instruction.startswith("LOCAL IMAGE EDIT") else (
                    redraw_b64 if instruction.startswith("Create a NEW diagram") else image_b64
                )
                if echo_input and body.get("references"):
                    echo = io.BytesIO()
                    with Image.open(io.BytesIO(body["references"][0])) as input_image:
                        input_image.resize((320, 320)).convert("RGB").save(echo, "JPEG")
                    output_png = base64.b64encode(echo.getvalue()).decode()
                data = {"created": 1, "data": [{"b64_json": output_png}]}
            raw = json.dumps(data).encode()
            self.send_response(image_status if image_request else 200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

    model = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
    thread = threading.Thread(target=model.serve_forever, daemon=True)
    thread.start()
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    monkeypatch.setattr("nanobot.config.paths.get_data_dir", lambda: tmp_path / "data")
    config = WebSocketConfig.model_validate({"enabled": True, "host": "127.0.0.1", "port": port,
        "path": "/", "allowFrom": ["*"], "websocketRequiresToken": True})
    bus = MessageBus()
    manager = SessionManager(workspace, sessions_root=tmp_path / "sessions")
    gateway = build_gateway_services(config=config, bus=bus, session_manager=manager, static_dist_path=None,
        workspace_path=workspace, default_restrict_to_workspace=True, config_path=tmp_path / "config.json",
        runtime_model_name=None, runtime_surface="browser", runtime_capabilities_overrides=None)
    host = gateway.http.figures.host
    service = gateway.http.figures.service
    service._editable_builder = None
    service.gallery = gallery_fixture(tmp_path / "gallery")
    scope = FigureScope(workspace, LIBRARY_FIGURE_SCOPE)
    base = f"http://127.0.0.1:{model.server_port}/v1"
    model_config = Config()
    model_config.agents.defaults.provider = "deepseek"
    model_config.agents.defaults.model = "deepseek-v4-pro"
    model_config.agents.defaults.api = ModelAPIConfig(supported_apis=("chat_completions",))
    model_config.providers.deepseek.api_key = "fixture-text-key"
    model_config.providers.deepseek.api_base = base
    model_config.providers.openai.api_key = "fixture-vision-key"
    model_config.providers.openai.api_base = base
    model_config.model_presets["fixture-vision"] = ModelPresetConfig(provider="openai", model="gpt-4o-mini")
    update_image_generation_settings(model_config, {
        "provider": [IMAGE_RELAY_PROVIDER], "model": ["openai/gpt-image-2"], "enabled": ["true"],
        "api_base": [base], "api_key": ["fixture-image-key"], "extra_body": ['{"model":"fixture-vision"}'],
        "default_image_size": ["2K"],
    }, oauth_status=lambda _spec: {"configured": False})

    monkeypatch.setattr(host, "_config", lambda: model_config)
    channel = WebSocketChannel(config, bus, gateway=gateway)
    server = asyncio.create_task(channel.start())
    token = gateway.tokens.issue_token(60, audience="webui")
    # This flow includes a reconstruction wait of up to 70 seconds plus two edits.
    api_token = gateway.tokens.issue_api_token(config.token_ttl_s)
    client = WsTestClient(f"ws://127.0.0.1:{port}/", client_id="figure-drafts", token=token)
    counter = 0

    async def mutate(action, draft=None, **fields):
        nonlocal counter
        counter += 1
        payload = {"session_key": scope.session_key, "action": action, "request_id": f"draft-{counter}", **fields}
        if draft:
            payload.update(figure_id=draft["figure_id"], base_revision=draft["revision"])
        request_id = f"ws-{counter}"
        await client.send_json({"type": "webui_request", "request_id": request_id,
                                "action": "figures.mutate", "payload": payload})
        async with asyncio.timeout(10):
            while True:
                event = await client.recv_raw()
                if event.get("event") == "webui_response" and event.get("request_id") == request_id:
                    return event

    async def change(action, draft=None, **fields):
        event = await mutate(action, draft, **fields)
        assert event["ok"] is True, event
        return event["result"]

    try:
        await client.connect(timeout=5)
        await client.recv_ready()
        headers = {"Authorization": f"Bearer {api_token}"}
        origin = f"http://127.0.0.1:{port}"
        async with httpx.AsyncClient(base_url=origin, headers=headers, trust_env=False, timeout=10) as http:
            caps = (await http.get("/api/figures/capabilities", params={"session": scope.session_key})).json()
            assert caps["paper_extraction"]["available"] and caps["style_analysis"]["available"]
            assert {row["id"] for row in caps["targets"]} == {"overview", "architecture", "pipeline", "results", "custom"}
            draft = await change("start_draft")
            raw = paper_pdf()
            upload = await change("begin_paper_upload", draft, name="Study.pdf", size=len(raw))
            uploaded = await http.post(upload["upload_path"], content=raw, headers={"Authorization": "Bearer " + upload["ticket"]})
            assert uploaded.status_code == 200, uploaded.text
            draft = uploaded.json()
            assert draft["draft"]["paper"]["name"] == "Study.pdf"
            assert state_summary(host.library)["total"] == 0
            assert (await http.post(upload["upload_path"], content=raw,
                                   headers={"Authorization": "Bearer " + upload["ticket"]})).status_code == 401
            figure_id = draft["figure_id"]
            path = f"/api/sessions/{quote(scope.session_key, safe='')}/figures/{figure_id}"
            assert (await http.get(path + "/paper.pdf")).content == raw
            await change("extract_outline", draft, target="overview")
            failed = await finish(service, scope, figure_id)
            assert failed["error"]["code"] == "PROVIDER_CONNECTION"
            assert failed["error"]["retryable"]
            assert failed["draft"]["paper"] == draft["draft"]["paper"]
            await change("extract_outline", failed, target="results")
            results = await finish(service, scope, figure_id)
            assert results["draft"]["extraction"]["modules"][0]["content"] == "91.5% accuracy"
            assert results["draft"]["extraction"]["modules"][0]["evidence"] == [
                {"page": 2, "quote": "Results: On the same test split, reranking reached 91.5% accuracy.", "kind": "text"},
            ]
            assert len(results["draft"]["extraction"]["modules"]) == 1
            assert results["draft"]["extraction"]["missing"]
            await change("extract_outline", results, target="pipeline")
            extracted = await finish(service, scope, figure_id)
            original = extracted["draft"]["extraction"]["modules"][0]
            assert original["kind"] == "step" and original["evidence"][0]["page"] == 1
            assert original["evidence"][0]["kind"] == "page"
            assert extracted["draft"]["extraction"]["figure_prompt"] == "Draw the Rerank candidates step."
            modules = [{**original, "content": "Rerank the retrieved documents before answering"}]
            draft = await change("confirm_outline", extracted, modules=modules)
            assert draft["draft"]["outline"][0]["origin"] == "user"
            assert draft["draft"]["extraction"]["modules"][0] == original
            suggestions = (await http.get(path + "/recommendations")).json()
            assert suggestions["items"][0]["id"] == "fixture-rag"
            style_waiting = True
            try:
                with monkeypatch.context() as slow_provider:
                    slow_provider.setattr("nanobot.providers.openai_compat_provider._openai_compat_timeout_s", lambda: .2)
                    await change("analyze_style", draft, reference_ids=["fixture-rag", "fixture-robot"], aspect_ratio="16:9")
                    draft = await finish(service, scope, figure_id)
                    assert draft["status"] == "failed"
                    assert draft["error"]["code"] == "PROVIDER_TIMEOUT" and draft["error"]["retryable"]
                    assert draft["draft"]["outline"][0]["content"] == modules[0]["content"]
            finally:
                style_waiting = False
                release_style.set()
            assert model_config.providers.model_extra is not None
            model_config.providers.model_extra["custom-figure-relay"] = ProviderConfig(
                api_key="fixture-relay-key", api_base=base,
            )
            model_config.model_presets["fixture-relay"] = ModelPresetConfig(
                provider="custom-figure-relay", model="gpt-4o-mini",
                api=ModelAPIConfig(supported_apis=("chat_completions",)),
            )
            model_config.agents.defaults.model_preset = "fixture-relay"
            try:
                await change("analyze_style", draft, reference_ids=["fixture-rag", "fixture-robot"], aspect_ratio="16:9")
                analyzed = await finish(service, scope, figure_id)
            finally:
                model_config.agents.defaults.model_preset = None
            assert analyzed["status"] == "draft", analyzed
            assert analyzed["draft"]["style"]["panels"][1]["x"] == 620
            edited = analyzed["draft"]["style"]
            assert edited["panels"][3]["parent_id"] == "p3"
            assert edited["connections"][0]["source"] == "p4"
            edited["panels"][0].update(x=180, fill="#ffdd77", label="Candidate pool")
            draft = await change("save_style", analyzed, style=edited)
            stale = await mutate("save_style", analyzed, style=edited)
            assert stale["error"]["status"] == 409
            preview = await http.get(path + "/style-preview.svg")
            assert preview.status_code == 200 and 'x="180"' in preview.text and "#ffdd77" in preview.text
            assert 'id="p4"' in preview.text and 'stroke-dasharray="8 5"' in preview.text
            model_config.providers.image_relay.reference_transport = "multipart_edits"
            for mode in ("svg", "bitmap"):
                await change("generate_draft", draft, mode=mode)
                draft = await finish(service, scope, figure_id)
                assert draft["status"] == "completed", (draft.get("error"), [
                    (url, request.get("model"), list(request)) for url, request in captured
                ])
                version = draft["versions"][-1]
                assert version["style"]["panels"][0]["x"] == 180
                assert version["original_style"]["panels"][0]["x"] == 60
                assert version["outline"][0]["content"] == modules[0]["content"]
                assert version["mode"] == mode
                asset = next(item for item in version["assets"] if item["role"] == "source")
                output = await http.get(path + "/assets/" + asset["id"])
                assert output.status_code == 200
                assert output.content.startswith(b"<?xml" if mode == "svg" else b"\x89PNG")
                if mode == "svg":
                    assert b'Editable workflow' in output.content
                    call = next(item for item in version["model_calls"] if item["stage"] == "svg")
                    assert call["reference_ids"] == style["representative"]
                    assert call["reference_transport"] == "chat_multimodal"
                    assert call["svg_layout"]["status"] == "clean"
                else:
                    call = next(item for item in version["model_calls"] if item["stage"] == "bitmap")
                    assert version["reference_ids"] == ["fixture-rag", "fixture-robot"]
                    assert call["reference_ids"] == []
                    assert call["style_reference_ids"] == style["imageRefIds"]
                    assert call["reference_transport"] == "text_only"
            assert draft["versions"][1]["parent_version_id"] == draft["versions"][0]["id"]
            svg_messages = [body["messages"][1]["content"] for _, body in captured
                            if "messages" in body and "world-class scientific figure designer" in body["messages"][0]["content"]]
            svg_parts = [item for message in svg_messages for item in message]
            svg_parts.extend(part for url, body in captured if url.endswith("/responses")
                             for item in body["input"] if item.get("role") == "user" for part in item["content"])
            assert any(part["type"] in {"image_url", "input_image"} for part in svg_parts)
            generation = [part["text"] for part in svg_parts if part.get("type") in {"text", "input_text"}]
            bitmap = next(body for url, body in captured if url.endswith("/images/generations"))
            assert bitmap["size"] == "2048x1152"
            generation.append(bitmap["prompt"])
            assert len(generation) == 2
            assert all(modules[0]["content"] in prompt and "p4<p3" in prompt and "#ffdd77" in prompt for prompt in generation)
            assert all("91.5%" not in prompt for prompt in generation)
            assert "p4→p5 elbow/dashed" in generation[0] and "p4→p5^*" in generation[1]
            assert generation[1].startswith("Create one finished, publication-quality 16:9 scientific figure.")
            assert "Render short, readable labels on the figure now." in generation[1]
            assert 'p1="Candidate pool"' in generation[1]
            assert "Design contract (shared visual grammar" in generation[0]
            assert 'id="reference-panel-1" data-role="panel" x="180"' in generation[0]
            assert "COMPOSITION RULES:" in generation[1] and "dense meaningful modules" in generation[1]
            assert all("User sketch edits" in prompt for prompt in generation)
            assert all("Draw the Rerank candidates step." not in prompt for prompt in generation)
            analysis = [body for _, body in captured if "messages" in body
                        and "expert scientific-figure design analyst" in body["messages"][0]["content"]][-1]
            assert analysis["model"] == "gpt-4o-mini"
            assert [part["type"] for part in analysis["messages"][1]["content"]] == ["image_url", "image_url", "text"]
            assert "Use all images" in analysis["messages"][1]["content"][-1]["text"]
            assert (analysis.get("max_completion_tokens") or analysis.get("max_tokens")) == 6500
            assert len(captured) == 7

            versions = draft["versions"]
            for image_status, state, code in ((422, "failed", "PROVIDER_FAILED"),
                                               (0, "needs_attention", "PROVIDER_UNCERTAIN")):
                count = len(captured)
                await change("generate_draft", draft, mode="bitmap")
                draft = await finish(service, scope, figure_id)
                assert draft["status"] == state and draft["error"]["code"] == code
                assert draft["versions"] == versions and len(captured) == count + 1

            image_status = 200
            echo_input = True
            await change("edit_bitmap", draft, base_version_id=draft["current_version_id"], edit_mode="local",
                         regions=[{"x": 10, "y": 10, "width": 40, "height": 40}], instruction="Change the selected box")
            draft = await finish(service, scope, figure_id)
            assert draft["status"] == "failed" and draft["error"]["code"] == "PROVIDER_REFERENCE_ECHO"
            assert draft["versions"] == versions
            echo_input = False

            service._editable_builder = host.build_editable
            bitmap_id = versions[-1]["id"]

            async def wait_for_editable():
                async with asyncio.timeout(70):
                    while True:
                        state = (await http.get(path)).json()
                        result = state["versions"][-1]
                        if result["editable"]["status"] not in {"queued", "running"}:
                            return state, result
                        await asyncio.sleep(.1)

            reconstruction_status = 504
            rebuild = await change("rebuild_editable", draft, version_id=bitmap_id)
            assert rebuild["versions"][-1]["editable"]["status"] == "queued"
            draft, failed = await wait_for_editable()
            assert failed["editable"]["status"] == "failed"
            assert failed["editable"]["error"]["code"] == "PROVIDER_TIMEOUT"
            assert failed["editable"]["error"]["retryable"] is True
            assert failed["assets"] == versions[-1]["assets"]

            reconstruction_status = 200
            rebuild = await change("rebuild_editable", draft, version_id=bitmap_id)
            assert rebuild["versions"][-1]["editable"]["status"] == "queued"
            draft, version = await wait_for_editable()
            assert version["editable"]["status"] == "completed", version["editable"]
            reconstruction = [body for _, body in captured if "messages" in body
                              and "meticulous scientific-figure vectorization service" in body["messages"][0]["content"]]
            assert reconstruction[0]["stream"] is True
            assert any(not body.get("stream") for body in reconstruction)
            assert all((body.get("max_completion_tokens") or body.get("max_tokens")) <= 12000 for body in reconstruction)
            assert version["editable"]["quality"]["recognitionCounts"]["parsed"] == 2
            assert version["editable"]["quality"]["reference_style"]["checks"]["layout"]["rating"] == "partial"
            exports = {a["format"]: a for a in version["assets"] if a["role"] == "editable"}
            assert set(exports) == {"svg", "drawio", "pptx", "vsdx"}
            pptx = await http.get(path + "/assets/" + exports["pptx"]["id"])
            assert pptx.status_code == 200 and "attachment" in pptx.headers["content-disposition"]
            with ZipFile(io.BytesIO(pptx.content)) as package:
                slide = package.read("ppt/slides/slide1.xml")
                assert b"<p:sp>" in slide and b"Editable workflow" in slide and b"<p:pic>" not in slide
            source = next(a for a in version["assets"] if a["role"] == "source")
            assert (await http.get(path + "/assets/" + source["id"])).content == png.getvalue()

            for mode, color in (("local", (239, 187, 221)), ("redraw", (188, 231, 223))):
                job = await change("edit_bitmap", draft, base_version_id=draft["current_version_id"], edit_mode=mode,
                                   regions=[{"x": 10, "y": 10, "width": 40, "height": 40}], instruction="Change the selected box")
                assert job["status"] == "queued"
                draft = await finish(service, scope, figure_id)
                edited_version = draft["versions"][-1]
                assert draft["status"] == "completed", draft.get("error")
                assert edited_version["bitmap_edit"] == mode and edited_version["outline"] == version["outline"]
                output = next(asset for asset in edited_version["assets"] if asset["role"] == "source")
                response = await http.get(path + "/assets/" + output["id"])
                response.raise_for_status()
                with Image.open(io.BytesIO(response.content)) as image:
                    assert set(image.crop((0, 0, 160, 10)).convert("RGB").getdata()) == {(171, 205, 238)}
                    assert image.getpixel((20, 20))[:3] == color
            assert any(url.endswith("/images/edits") and len(body["references"]) == 2 and
                       body["prompt"].startswith("LOCAL IMAGE EDIT") for url, body in captured)
            assert any(url.endswith("/images/generations") and body["prompt"].startswith("Create a NEW diagram") for url, body in captured)

            ticket = await change("begin_bitmap_import", name="Imported figure.png", size=len(png.getvalue()))
            uploaded = await http.post(ticket["upload_path"], content=png.getvalue(),
                                       headers={"Authorization": "Bearer " + ticket["ticket"]})
            assert uploaded.status_code == 200, uploaded.text
            imported = uploaded.json()
            source = imported["versions"][0]["assets"][0]
            imported_path = f"/api/sessions/{quote(scope.session_key, safe='')}/figures/{imported['figure_id']}"
            assert imported["imported_bitmap"] and imported["versions"][0]["editable"]["status"] == "queued"
            assert (await http.get(imported_path + "/assets/" + source["id"])).content == png.getvalue()
            assert (await http.post(ticket["upload_path"], content=png.getvalue(),
                                    headers={"Authorization": "Bearer " + ticket["ticket"]})).status_code == 401

            library_file = tmp_path / "Library paper.pdf"
            library_file.write_bytes(raw)
            library = await asyncio.to_thread(import_file, host.library, str(library_file))
            new = await change("start_draft")
            selected = await change("select_paper", new, paper_id=library["paper_id"], version_id=library["version_id"])
            assert selected["draft"]["paper"]["sha256"] == draft["draft"]["paper"]["sha256"]
            second = await mutate("select_paper", selected, paper_id=library["paper_id"], version_id=library["version_id"])
            assert second["error"]["status"] == 409
    finally:
        await client.close()
        await channel.stop()
        await asyncio.gather(server, return_exceptions=True)
        model.shutdown()
        model.server_close()
        thread.join(timeout=2)
