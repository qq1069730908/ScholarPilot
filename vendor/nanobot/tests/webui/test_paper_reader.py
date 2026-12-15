import json
from pathlib import Path

import pytest

from nanobot.security.workspace_access import default_workspace_scope
from nanobot.webui.paper_reader import (
    PaperReaderError,
    add_annotation,
    delete_annotation,
    delete_translation,
    lookup_translation,
    paper_state_payload,
    translations_index,
    update_annotation,
    upsert_translation,
    upsert_translations,
)

PDF = b"%PDF-1.4\n% annotation fixture\n%%EOF\n"
ANNOTATION = {
    "page": 6,
    "rects": [{"x": 0.1, "y": 0.2, "w": 0.4, "h": 0.02}],
    "quote": "A sentence the researcher marked.",
    "prefix": "before ",
    "suffix": " after",
    "note": "Check this against Figure 3.",
    "page_count": 12,
}


def _scope(tmp_path: Path):
    return default_workspace_scope(tmp_path, restrict_to_workspace=True)


def _paper(tmp_path: Path, name: str = "papers/example.pdf") -> Path:
    path = tmp_path / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(PDF)
    return path


def test_annotation_round_trip_uses_project_store(tmp_path: Path) -> None:
    _paper(tmp_path)
    scope = _scope(tmp_path)

    created = add_annotation(scope, "papers/example.pdf", ANNOTATION)
    record = created["annotation"]
    assert record["kind"] == "annotation"
    assert record["id"].startswith("an_")
    assert record["note"] == ANNOTATION["note"]
    assert created["annotations"] == [record]

    store = tmp_path / ".research" / "annotations"
    assert len(list(store.glob("*.json"))) == 1

    # A different conversation bound to the same project sees the annotation.
    fresh = paper_state_payload(scope, "papers/example.pdf")
    assert [item["id"] for item in fresh["annotations"]] == [record["id"]]
    assert fresh["paper"]["page_count"] == 12
    assert fresh["citations"] == []


def test_update_and_delete_annotation(tmp_path: Path) -> None:
    _paper(tmp_path)
    scope = _scope(tmp_path)
    record = add_annotation(scope, "papers/example.pdf", ANNOTATION)["annotation"]

    updated = update_annotation(
        scope, "papers/example.pdf", record["id"], {"note": "Revised note.", "color": "green"},
    )
    assert updated["annotation"]["note"] == "Revised note."
    assert updated["annotation"]["color"] == "green"

    deleted = delete_annotation(scope, "papers/example.pdf", record["id"])
    assert deleted["annotations"] == []
    assert deleted["revision"] > updated["revision"]


def test_annotation_follows_renamed_paper_by_content(tmp_path: Path) -> None:
    original = _paper(tmp_path, "papers/old.pdf")
    scope = _scope(tmp_path)
    record = add_annotation(scope, "papers/old.pdf", ANNOTATION)["annotation"]

    renamed = tmp_path / "papers" / "renamed.pdf"
    original.rename(renamed)

    state = paper_state_payload(scope, "papers/renamed.pdf")
    assert [item["id"] for item in state["annotations"]] == [record["id"]]
    assert state["paper"]["path"] == "papers/renamed.pdf"
    assert len(list((tmp_path / ".research" / "annotations").glob("*.json"))) == 1


def test_citation_is_kept_out_of_annotation_list(tmp_path: Path) -> None:
    _paper(tmp_path)
    scope = _scope(tmp_path)
    created = add_annotation(
        scope, "papers/example.pdf", {**ANNOTATION, "kind": "citation", "note": ""},
    )
    assert created["annotation"]["kind"] == "citation"
    assert created["citations"][0]["id"] == created["annotation"]["id"]
    assert created["annotations"] == []


@pytest.mark.parametrize(
    "payload",
    [
        {**ANNOTATION, "page": 0},
        {**ANNOTATION, "rects": []},
        {**ANNOTATION, "rects": [{"x": 0.9, "y": 0, "w": 0.3, "h": 0.1}]},
        {**ANNOTATION, "quote": "x" * 5000},
        {**ANNOTATION, "note": "x" * 9000},
        {**ANNOTATION, "color": "purple"},
    ],
)
def test_rejects_invalid_annotation_payloads(tmp_path: Path, payload) -> None:
    _paper(tmp_path)
    with pytest.raises(PaperReaderError) as error:
        add_annotation(_scope(tmp_path), "papers/example.pdf", payload)
    assert error.value.status == 400


def test_rejects_non_pdf_and_missing_annotation(tmp_path: Path) -> None:
    (tmp_path / "notes.txt").write_text("text")
    scope = _scope(tmp_path)
    with pytest.raises(PaperReaderError) as error:
        paper_state_payload(scope, "notes.txt")
    assert error.value.status == 415

    _paper(tmp_path)
    with pytest.raises(PaperReaderError) as missing:
        delete_annotation(scope, "papers/example.pdf", "an_" + "0" * 32)
    assert missing.value.status == 404


def test_translation_is_saved_and_reused(tmp_path: Path) -> None:
    _paper(tmp_path)
    scope = _scope(tmp_path)
    payload = {
        **ANNOTATION,
        "quote": "We include an extensive ablation study.",
        "target_language": "简体中文",
    }

    first = upsert_translation(
        scope, "papers/example.pdf", payload,
        text="我们进行了大量消融研究。", model="deepseek-chat",
    )
    record = first["translation"]
    assert record["id"].startswith("tr_")
    assert first["translations"] == [record]

    cached = lookup_translation(scope, "papers/example.pdf", payload)
    assert cached is not None
    assert cached["id"] == record["id"]
    assert cached["text"] == "我们进行了大量消融研究。"
    assert cached["cached"] is True

    # Re-translating the same passage replaces the text instead of duplicating.
    second = upsert_translation(
        scope, "papers/example.pdf", payload,
        text="我们开展了大量消融研究。", model="deepseek-chat",
    )
    assert second["translation"]["id"] == record["id"]
    assert len(second["translations"]) == 1
    assert second["translation"]["text"] == "我们开展了大量消融研究。"

    # Reopening the paper from another conversation sees the saved translation.
    state = paper_state_payload(scope, "papers/example.pdf")
    assert [item["id"] for item in state["translations"]] == [record["id"]]


def test_translation_delete_and_legacy_store(tmp_path: Path) -> None:
    _paper(tmp_path)
    scope = _scope(tmp_path)
    payload = {**ANNOTATION, "quote": "A passage to translate."}
    created = upsert_translation(
        scope, "papers/example.pdf", payload, text="待翻译段落。", model="deepseek-chat",
    )["translation"]

    store = next((tmp_path / ".research" / "annotations").glob("*.json"))
    legacy = json.loads(store.read_text(encoding="utf-8"))
    legacy.pop("translations")
    store.write_text(json.dumps(legacy), encoding="utf-8")
    assert paper_state_payload(scope, "papers/example.pdf")["translations"] == []

    # Restore the translation for deletion.
    restored = upsert_translation(
        scope, "papers/example.pdf", payload, text="待翻译段落。", model="deepseek-chat",
    )["translation"]
    deleted = delete_translation(scope, "papers/example.pdf", restored["id"])
    assert deleted["translations"] == []


def test_batch_translation_writes_once_and_reports_index(tmp_path: Path) -> None:
    _paper(tmp_path)
    scope = _scope(tmp_path)
    entries = [
        {**ANNOTATION, "page": 1, "quote": "First paragraph.", "text": "第一段。"},
        {**ANNOTATION, "page": 2, "quote": "Second paragraph.", "text": "第二段。"},
    ]
    state = upsert_translations(
        scope, "papers/example.pdf", entries, model="deepseek-chat",
    )
    assert len(state["translations"]) == 2
    index = translations_index(scope, "papers/example.pdf")
    assert (1, "First paragraph.", "简体中文") in index
    assert (2, "Second paragraph.", "简体中文") in index

    # Re-running a batch for the same passages updates in place.
    again = upsert_translations(
        scope, "papers/example.pdf",
        [{**entries[0], "text": "第一段（修订）。"}], model="deepseek-chat",
    )
    assert len(again["translations"]) == 2
    assert again["translations"][0]["text"] == "第一段（修订）。"
