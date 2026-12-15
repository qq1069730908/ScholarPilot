from pathlib import Path

import pytest

from nanobot.security.workspace_access import default_workspace_scope
from nanobot.webui.paper_reader import (
    PAPER_THREAD_KEY,
    PaperReaderError,
    add_discussion,
    delete_discussion,
    read_discussions,
    read_paper_thread,
)
from nanobot.webui.ws_http import _paper_question_messages, _parse_paper_answer

PDF = b"%PDF-1.4\n% discussion fixture\n%%EOF\n"
SELECTION = {
    "page": 6,
    "rects": [{"x": 0.1, "y": 0.2, "w": 0.4, "h": 0.1}],
    "quote": "Figure 3: Error bars show standard deviation.",
    "prefix": "",
    "suffix": "",
    "kind": "figure",
}
EVIDENCE = [{
    "page": 7,
    "rects": [{"x": 0.2, "y": 0.3, "w": 0.5, "h": 0.02}],
    "quote": "We report standard deviation across three runs.",
}]


def _paper(tmp_path: Path) -> None:
    path = tmp_path / "papers" / "example.pdf"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(PDF)


def test_discussions_are_scoped_to_the_conversation(tmp_path: Path) -> None:
    _paper(tmp_path)
    scope = default_workspace_scope(tmp_path, restrict_to_workspace=True)
    payload = {
        "question": "图 3 的误差线表示什么？",
        "answer": "误差线表示三次运行的标准差。",
        "selection": SELECTION,
        "evidence": EVIDENCE,
        "insufficient": False,
    }
    record = add_discussion(scope, "papers/example.pdf", "websocket:a", payload)
    assert record["id"].startswith("ds_")
    assert record["evidence"][0]["page"] == 7
    assert len(read_discussions(scope, "papers/example.pdf", "websocket:a")) == 1
    assert read_discussions(scope, "papers/example.pdf", "websocket:b") == []

    delete_discussion(scope, "papers/example.pdf", "websocket:a", record["id"])
    assert read_discussions(scope, "papers/example.pdf", "websocket:a") == []


def test_parse_paper_answer_maps_tags_and_insufficiency() -> None:
    parsed = _parse_paper_answer(
        '```json\n{"answer":"误差线是三组运行的标准差 [P7#3]。",'
        '"evidence":["P7#3","bad"],"insufficient":false}\n```'
    )
    assert parsed["evidence"] == ["P7#3"]
    assert parsed["insufficient"] is False

    missing = _parse_paper_answer(
        '{"answer":"论文没有交代误差线的定义。","evidence":[],"insufficient":true}'
    )
    assert missing["insufficient"] is True
    assert "没有交代" in missing["answer"]

    plain = _parse_paper_answer("This paper does not define error bars.")
    assert plain["insufficient"] is True


def test_paper_thread_shares_new_turns_and_preserves_legacy_scope(tmp_path: Path) -> None:
    _paper(tmp_path)
    scope = default_workspace_scope(tmp_path, restrict_to_workspace=True)
    payload = {"question": "What are the error bars?", "answer": "Standard deviation.",
               "selection": SELECTION, "selection_attached": False, "evidence": EVIDENCE}
    legacy = add_discussion(scope, "papers/example.pdf", "websocket:a", payload)
    shared = add_discussion(scope, "papers/example.pdf", PAPER_THREAD_KEY, payload)
    assert shared["selection_attached"] is False
    assert [turn["id"] for turn in read_paper_thread(scope, "papers/example.pdf", "websocket:b")] == [shared["id"]]
    assert {turn["id"] for turn in read_paper_thread(scope, "papers/example.pdf", "websocket:a")} == {shared["id"], legacy["id"]}
    assert read_discussions(scope, "papers/example.pdf", "websocket:b") == []
    messages = _paper_question_messages("How many runs?", SELECTION, False, ["[P7#0] Across three runs."], [shared])
    assert "Standard deviation." in messages[-1]["content"]
    assert "How many runs?" in messages[-1]["content"]
    assert "[P7#0] Across three runs." in messages[-1]["content"]
    assert "Selected" not in messages[-1]["content"]
