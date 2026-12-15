from pathlib import Path

import pytest

from nanobot.security.workspace_access import default_workspace_scope
from nanobot.webui.evidence import (
    EvidenceError,
    add_evidence,
    clear_evidence,
    delete_group,
    read_evidence,
    reference_group,
    remove_evidence,
    save_group,
)

PDF = b"%PDF-1.4\n% evidence fixture\n%%EOF\n"


def _setup(tmp_path: Path):
    (tmp_path / "papers").mkdir()
    (tmp_path / "papers" / "a.pdf").write_bytes(PDF)
    (tmp_path / "figures").mkdir()
    (tmp_path / "figures" / "result.png").write_bytes(b"\x89PNG\r\n\x1a\nfig")
    return default_workspace_scope(tmp_path, restrict_to_workspace=True)


def test_tray_adds_three_source_kinds_and_deduplicates(tmp_path: Path) -> None:
    scope = _setup(tmp_path)
    paper = add_evidence(scope, "websocket:a", {
        "kind": "paper", "paper_path": "papers/a.pdf", "page": 6,
        "rects": [{"x": 0.1, "y": 0.2, "w": 0.3, "h": 0.05}],
        "quote": "A conclusion worth citing.",
    })["item"]
    figure = add_evidence(scope, "websocket:a", {
        "kind": "file", "path": "figures/result.png",
    })["item"]
    note = add_evidence(scope, "websocket:a", {
        "kind": "note", "text": "导师建议先查这一批样本。",
    })["item"]
    state = read_evidence(scope, "websocket:a")
    assert [item["kind"] for item in state["tray"]] == ["paper", "file", "note"]

    again = add_evidence(scope, "websocket:a", {
        "kind": "paper", "paper_path": "papers/a.pdf", "page": 6,
        "rects": [{"x": 0.1, "y": 0.2, "w": 0.3, "h": 0.05}],
        "quote": "A conclusion worth citing.",
    })
    assert len(again["tray"]) == 3
    assert len({paper["id"], figure["id"], note["id"]}) == 3


def test_saved_group_references_into_another_conversation(tmp_path: Path) -> None:
    scope = _setup(tmp_path)
    add_evidence(scope, "websocket:a", {"kind": "note", "text": "第一条"})
    add_evidence(scope, "websocket:a", {"kind": "note", "text": "第二条"})
    group = save_group(scope, "websocket:a", "小样本稳定性")["group"]
    assert group["name"] == "小样本稳定性"

    state = read_evidence(scope, "websocket:b")
    assert state["tray"] == []
    referenced = reference_group(scope, "websocket:b", group["id"])
    assert len(referenced["tray"]) == 2
    assert {item["id"] for item in referenced["tray"]} != {
        item["id"] for item in group["items"]
    }
    # Referencing twice does not duplicate source items.
    referenced = reference_group(scope, "websocket:b", group["id"])
    assert len(referenced["tray"]) == 2

    delete_group(scope, group["id"])
    assert read_evidence(scope, "websocket:b")["groups"] == []


def test_remove_clear_and_path_validation(tmp_path: Path) -> None:
    scope = _setup(tmp_path)
    item = add_evidence(scope, "websocket:a", {"kind": "note", "text": "删除我"})["item"]
    state = remove_evidence(scope, "websocket:a", item["id"])
    assert state["tray"] == []
    add_evidence(scope, "websocket:a", {"kind": "note", "text": "清空"})
    assert clear_evidence(scope, "websocket:a")["tray"] == []

    outside = tmp_path.parent / "outside.png"
    outside.write_bytes(b"\x89PNG\r\n\x1a\nx")
    with pytest.raises(EvidenceError) as error:
        add_evidence(scope, "websocket:a", {"kind": "file", "path": str(outside)})
    assert error.value.status == 403
