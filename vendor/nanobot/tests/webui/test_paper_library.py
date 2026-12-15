import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from pypdf import PdfWriter

from nanobot.webui.paper_library import (
    LibraryError,
    annotation_add,
    direction_merge,
    jcr_upsert,
    link_project,
    library_scope,
    list_papers,
    paper_detail,
    scan_folder,
    scie_upsert,
    state_summary,
    update_paper,
    version_discussions,
    version_meta,
    version_state,
)
from nanobot.webui.paper_reader import add_discussion
from nanobot.webui.ws_http import GatewayHTTPHandler


def _pdf(path: Path, title: str, author: str = "A; B") -> None:
    writer = PdfWriter()
    writer.add_blank_page(width=612, height=792)
    writer.add_metadata({"/Title": title, "/Author": author})
    writer.write(path)


def _setup(tmp_path: Path):
    root = tmp_path / "library"
    folder = tmp_path / "papers"
    folder.mkdir()
    (tmp_path / "project-a").mkdir()
    return root, folder


def test_scan_imports_copies_and_deduplicates(tmp_path: Path) -> None:
    root, folder = _setup(tmp_path)
    _pdf(folder / "FixMatch_NeurIPS_2020.pdf", "FixMatch: Semi-Supervised Learning")
    first = scan_folder(root, str(folder))
    assert first["imported"] == 1

    state = state_summary(root)
    assert state["total"] == 1
    assert state["shelves"]  # local classifier creates at least one direction
    papers = list_papers(root)["papers"]
    assert len(papers) == 1
    detail = paper_detail(root, papers[0]["id"])
    assert detail["venue"] == "NeurIPS"
    assert detail["year"] == 2020
    assert detail["ccf"]["category"] == "A"
    assert detail["has_pdf"] is True

    # Same content under another name is a duplicate; removing the source keeps the copy.
    other = tmp_path / "copies"
    other.mkdir()
    (other / "same.pdf").write_bytes((folder / "FixMatch_NeurIPS_2020.pdf").read_bytes())
    again = scan_folder(root, str(other))
    assert again["duplicates"] == 1
    (folder / "FixMatch_NeurIPS_2020.pdf").unlink()
    detail = paper_detail(root, papers[0]["id"])
    assert detail["versions"][0]["available"] is True


def test_versions_classification_and_personal_annotations(tmp_path: Path) -> None:
    root, folder = _setup(tmp_path)
    _pdf(folder / "2001.07685v1.pdf", "FixMatch")
    _pdf(folder / "2001.07685v2_camera_ready.pdf", "FixMatch camera ready")
    scan_folder(root, str(folder))
    papers = list_papers(root)["papers"]
    assert len(papers) == 1
    detail = paper_detail(root, papers[0]["id"])
    assert detail["version_count"] == 2

    version_id = detail["versions"][0]["id"]
    state = version_state(root, papers[0]["id"], version_id)
    assert state["annotations"] == []
    annotation_add(root, papers[0]["id"], version_id, {
        "page": 3,
        "rects": [{"x": 0.1, "y": 0.2, "w": 0.3, "h": 0.02}],
        "quote": "personal",
        "note": "个人批注",
        "page_count": 1,
    })
    assert len(version_state(root, papers[0]["id"], version_id)["annotations"]) == 1
    detail = paper_detail(root, papers[0]["id"])
    sha = detail["versions"][0]["sha256"] if "sha256" in detail["versions"][0] else ""
    # Version summaries intentionally omit the hash; read it from the state file.
    import json
    data = json.loads((root / "library.json").read_text(encoding="utf-8"))
    sha = data["papers"][0]["versions"][0]["sha256"]
    from nanobot.webui.paper_library import personal_annotations_for_sha
    assert personal_annotations_for_sha(root, sha)[0]["note"] == "个人批注"


@pytest.mark.asyncio
async def test_paper_thread_shares_turns_across_library_versions(tmp_path: Path) -> None:
    root, folder = _setup(tmp_path)
    _pdf(folder / "2001.07685v1.pdf", "FixMatch")
    _pdf(folder / "2001.07685v2_camera_ready.pdf", "FixMatch camera ready")
    scan_folder(root, str(folder))
    paper_id = list_papers(root)["papers"][0]["id"]
    first, second = [row["id"] for row in paper_detail(root, paper_id)["versions"]]
    source = version_meta(root, paper_id, first)["version"]["file"]
    saved = add_discussion(library_scope(root), source, "library", {
        "question": "Which loss is used?", "answer": "Cross entropy.",
        "selection": {"page": 1, "rects": [{"x": .1, "y": .1, "w": .3, "h": .1}], "quote": "Cross entropy"},
    })
    assert version_discussions(root, paper_id, second, "library") == []
    assert version_discussions(root, paper_id, second, "library", include_versions=True) == [
        {**saved, "version_id": first},
    ]
    chat = AsyncMock(return_value=SimpleNamespace(
        finish_reason="stop", content='{"answer":"It is averaged.","evidence":["P1#0"],"insufficient":false}',
    ))
    handler = SimpleNamespace(
        _library_model=AsyncMock(return_value=SimpleNamespace(
            provider=SimpleNamespace(chat=chat, provider_name="fixture"), model="fixture",
        )),
        check_api_token=lambda _request: True,
        _library_root=lambda: root,
        _library_id=GatewayHTTPHandler._library_id,
    )
    handler._paper_question_model = GatewayHTTPHandler._paper_question_model.__get__(handler)
    path = f"/api/library/papers/{paper_id}/versions/{second}/discussions"
    response = await GatewayHTTPHandler._dispatch_library_routes(handler, SimpleNamespace(path=f"{path}?thread=paper"), path)
    assert json.loads(response.body)["discussions"][0]["version_id"] == first
    selection = {"page": 1, "rects": [{"x": .1, "y": .1, "w": .3, "h": .1}], "quote": "The loss is averaged."}
    result = await GatewayHTTPHandler._handle_library_ask(handler, root, {
        "paper_id": paper_id, "version_id": second, "question": "How is it aggregated?",
        "thread": "paper", "selection_attached": False, "selection": selection, "blocks": [selection],
        "model_preset": "fixture-preset", "reasoning_effort": "high", "access_mode": "full",
    })
    assert result.status_code == 200
    assert "Cross entropy." in chat.await_args.args[0][-1]["content"]
    assert chat.await_args.kwargs["reasoning_effort"] == "high"
    handler._library_model.assert_awaited_once_with("fixture-preset")
    history = version_discussions(root, paper_id, first, "library", include_versions=True)
    follow_up = next(turn for turn in history if turn["version_id"] == second)
    assert follow_up["answer"] == "It is averaged."
    assert follow_up["selection_attached"] is False
    assert follow_up["evidence"][0]["page"] == 1


def test_jcr_scie_and_direction_merge(tmp_path: Path) -> None:
    root, folder = _setup(tmp_path)
    _pdf(folder / "Journal_Test_2020.pdf", "A Journal Paper")
    scan_folder(root, str(folder))
    paper = list_papers(root)["papers"][0]
    update_paper(root, paper["id"], {
        "venue_type": "journal", "venue": "Journal of Testing", "year": 2020,
    })
    jcr_upsert(root, {
        "paper_id": paper["id"], "year": 2024, "subject": "AI",
        "quartile": "Q1", "source": "test table", "manual": True,
    })
    scie_upsert(root, {
        "paper_id": paper["id"], "covered_from": "2020", "covered_to": "2023",
        "evidence": "test coverage", "manual": True,
    })
    detail = paper_detail(root, paper["id"])
    assert detail["jcr"][0]["quartile"] == "Q1"
    assert detail["scie_status"] == "covered"

    # Two directions can be merged without duplicating the paper.
    update_paper(root, paper["id"], {"direction_names": ["医疗影像", "医学影像"]})
    detail = paper_detail(root, paper["id"])
    ids = {item["id"] for item in detail["directions"]}
    assert len(ids) == 2
    source = next(item["id"] for item in detail["directions"] if item["name"] == "医疗影像")
    target = next(item["id"] for item in detail["directions"] if item["name"] == "医学影像")
    direction_merge(root, source, target)
    detail = paper_detail(root, paper["id"])
    assert [item["name"] for item in detail["directions"]] == ["医学影像"]

    link_project(root, paper["id"], str(tmp_path / "project-a"))
    assert paper_detail(root, paper["id"])["project_paths"]


def test_merge_candidates_and_project_annotation_scope(tmp_path: Path) -> None:
    from nanobot.webui import paper_library as lib
    from nanobot.webui.paper_reader import add_annotation

    root, folder = _setup(tmp_path)
    _pdf(folder / "FixMatch.pdf", "FixMatch Semi Supervised Learning")
    _pdf(folder / "FixMatch_camera.pdf", "FixMatch Semi Supervised Learning Camera Ready")
    _pdf(folder / "Unrelated.pdf", "Graph Neural Networks for Molecules")
    scan_folder(root, str(folder))
    papers = list_papers(root)["papers"]
    assert len(papers) == 3
    target = next(paper for paper in papers if paper["title"] == "FixMatch Semi Supervised Learning")
    candidates = lib.merge_candidates(root, target["id"])
    assert any("FixMatch" in item["title"] for item in candidates)

    # A project with its own copy and note is found by content hash.
    project = tmp_path / "project-a"
    project.mkdir(exist_ok=True)
    (project / "papers").mkdir()
    (project / "papers" / "fix.pdf").write_bytes((folder / "FixMatch.pdf").read_bytes())
    from nanobot.security.workspace_access import default_workspace_scope
    scope = default_workspace_scope(project, restrict_to_workspace=True)
    add_annotation(scope, "papers/fix.pdf", {
        "page": 3, "rects": [{"x": 0.1, "y": 0.2, "w": 0.3, "h": 0.02}],
        "quote": "project note", "note": "课题批注", "page_count": 1,
    })
    version_id = lib.paper_detail(root, target["id"])["versions"][0]["id"]
    state = lib.version_state(root, target["id"], version_id, str(project))
    assert state["annotations"][0]["note"] == "课题批注"


def test_model_classification_consent_and_apply(tmp_path: Path) -> None:
    from nanobot.webui import paper_library as lib

    root, folder = _setup(tmp_path)
    _pdf(folder / "Paper.pdf", "An Unthemed Paper")
    scan_folder(root, str(folder))
    paper = list_papers(root)["papers"][0]
    lib.set_classification_consent(root, "deepseek")
    assert lib.classification_consent(root)["provider"] == "deepseek"
    lib.apply_model_directions(
        root, [{"paper_id": paper["id"], "directions": ["医学影像", "半监督学习"]}], "deepseek",
    )
    detail = paper_detail(root, paper["id"])
    assert {item["name"] for item in detail["directions"]} >= {"医学影像", "半监督学习"}
    assert detail["status"] == "classified"


def test_reading_metadata_consent_and_speed_read(tmp_path: Path) -> None:
    from nanobot.webui import paper_library as lib

    root, folder = _setup(tmp_path)
    _pdf(folder / "Reading_Test.pdf", "A Reading Test Paper")
    scan_folder(root, str(folder))
    paper = list_papers(root)["papers"][0]
    assert paper["reading_status"] == "unread"
    assert paper["starred"] is False
    assert paper["progress"] is None

    version_id = paper_detail(root, paper["id"])["versions"][0]["id"]
    state = lib.set_reading_state(root, paper["id"], "reading")
    assert state["paper"]["reading_status"] == "reading"
    starred = lib.set_star(root, paper["id"], True)
    assert starred["paper"]["starred"] is True

    progress = lib.set_reading_progress(root, paper["id"], version_id, 3, 0.42, "b3_2")
    assert progress["paper"]["progress"]["page"] == 3
    assert progress["paper"]["progress"]["ratio"] == 0.42
    assert progress["paper"]["last_read_at"]
    assert paper_detail(root, paper["id"])["versions"][0]["reading_progress"]["anchor"] == "b3_2"
    assert state_summary(root)["recent"][0]["id"] == paper["id"]

    # Full-text processing is a separate consent from model classification.
    lib.set_classification_consent(root, "deepseek")
    assert lib.full_text_consent(root) == {}
    lib.set_full_text_consent(root, "deepseek")
    assert lib.full_text_consent(root)["provider"] == "deepseek"
    assert lib.full_text_consent(root)["scopes"] == ["translation", "speed_read", "ask"]
    lib.revoke_full_text_consent(root)
    assert lib.full_text_consent(root) == {}

    # Reflow annotations carry style/selected text while keeping the source quote.
    lib.annotation_add(root, paper["id"], version_id, {
        "page": 1,
        "rects": [{"x": 0.1, "y": 0.2, "w": 0.3, "h": 0.02}],
        "quote": "original paragraph",
        "display_quote": "选中的译文",
        "style": "underline",
        "color": "blue",
        "note": "block anchor",
    })
    annotation = version_state(root, paper["id"], version_id)["annotations"][0]
    assert annotation["style"] == "underline"
    assert annotation["display_quote"] == "选中的译文"

    saved = lib.save_speed_read(
        root,
        paper["id"],
        version_id,
        [{"key": "results", "title": "主要结果", "claims": [
            {"text": "结论", "evidence": [{"page": 1, "rects": [], "quote": "原文"}], "insufficient": False},
        ]}],
        [{"label": "Figure 1", "caption": "图注", "page": 1, "evidence": []}],
        "deepseek-flash",
    )
    assert saved["sections"][0]["title"] == "主要结果"
    assert lib.read_speed_read(root, paper["id"], version_id)["model"] == "deepseek-flash"
    import json
    stored = json.loads((root / "library.json").read_text(encoding="utf-8"))
    sha = stored["papers"][0]["versions"][0]["sha256"]
    found = lib.find_by_sha(root, sha)
    assert found["paper_id"] == paper["id"]
    assert found["version_id"] == version_id


@pytest.mark.asyncio
async def test_drop_upload_is_single_use_and_reuses_pdf_versions(tmp_path):
    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer
    from nanobot.webui.library_upload import LibraryUploads
    from nanobot.webui.paper_library import version_thumbnail

    root, folder = _setup(tmp_path)
    path = folder / "paper.pdf"
    _pdf(path, "Dropped paper")
    data = path.read_bytes()
    uploads = LibraryUploads()
    async def receive(request):
        return await uploads.receive(root, request)
    app = web.Application()
    app.router.add_post("/upload", receive)
    async with TestClient(TestServer(app)) as client:
        async def send(ticket):
            return await client.post("/upload", data=data, headers={"Authorization":"Bearer "+ticket})
        ticket = uploads.issue(path.name,len(data))["ticket"]
        response = await send(ticket)
        result = await response.json()
        assert result["status"] == "imported"
        assert (await send(ticket)).status == 401
        again = await send(uploads.issue("renamed.pdf",len(data))["ticket"])
        assert (await again.json())["status"] == "duplicate"
        assert version_thumbnail(root,result["paper_id"],result["version_id"]).startswith(b"\x89PNG")
