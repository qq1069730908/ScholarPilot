import asyncio
import json
import pytest
from pathlib import Path

from research_ext import mainline
from research_ext.tools.check_data_split import CheckDataSplitTool
from research_ext.tools.open_experiment import OpenExperimentTool
from research_ext.tools.record_experiment_result import RecordExperimentResultTool


def _project(tmp_path: Path) -> Path:
    project = tmp_path / "project"
    project.mkdir()
    (project / ".research").mkdir()
    (project / "data").mkdir()
    (project / "IDEAS.json").write_text(json.dumps({
        "next_id": 2,
        "ideas": [{
            "id": "I-001",
            "idea": "降低标注成本作为创新点",
            "rationale": "先验证增益来源",
            "status": "待验证",
            "created_at": "2026-11-04T10:00:00+08:00",
            "updated_at": "2026-11-04T10:00:00+08:00",
        }],
    }, ensure_ascii=False), encoding="utf-8")
    return project


def test_question_lifecycle_dossier_and_judgment(tmp_path: Path) -> None:
    project = _project(tmp_path)
    created = mainline.create_question(project, {
        "title": "同等性能能少标多少",
        "question": "在达到相同性能时，标注量可以减少多少？",
        "source_idea_id": "I-001",
    })
    assert created["created"] is True
    qid = created["question"]["id"]
    assert qid == "RQ-001"
    ideas = json.loads((project / "IDEAS.json").read_text(encoding="utf-8"))
    assert ideas["ideas"][0]["status"] == "已跟进"

    duplicate = mainline.create_question(project, {
        "title": "同等性能能少标多少",
        "question": "在达到相同性能时，标注量可以减少多少？",
        "source_idea_id": "I-001",
    })
    assert duplicate["created"] is False
    assert duplicate["question"]["id"] == qid

    dossier = mainline.save_dossier(project, qid, {
        "comparison_scope": "达到同等性能所需标注量",
        "queries": [{"query": "label-efficient learning", "source": "arxiv"}],
        "sources": [{
            "id": "arxiv:2001.07685",
            "title": "FixMatch",
            "authors": ["Sohn"],
            "year": 2020,
            "venue": "NeurIPS",
            "evidence_level": "full_text",
            "local_path": ".research/questions/RQ-001/sources/a.pdf",
        }],
        "comparisons": [{"source_id": "arxiv:2001.07685", "comparable": False, "missing": "budget"}],
        "contradictions": [],
        "verdict": {"kind": "cannot_judge", "summary": "缺少相同目标性能的标注量对照", "conditions": [], "unknowns": ["budget"]},
        "next_checks": ["找相同目标性能的论文"],
    }, model="test")
    assert dossier["dossier"]["id"] == "RD-0001"
    detail = mainline.question_detail(project, qid)
    assert detail["question"]["proposal"]["kind"] == "cannot_judge"
    assert detail["question"]["judgment"]["confirmed"] is False
    assert len(detail["dossiers"]) == 1

    confirmed = mainline.confirm_judgment(project, qid, {})
    assert confirmed["question"]["judgment"]["confirmed"] is True
    assert confirmed["question"]["judgment"]["kind"] == "cannot_judge"
    assert confirmed["question"]["proposal"] is None

    second = mainline.save_dossier(project, qid, {
        "comparison_scope": "达到同等性能所需标注量",
        "change_reason": "目标性能未给出，暂不能换算标注量。",
        "sources": [{"id": "arxiv:2001.07685", "title": "FixMatch", "evidence_level": "abstract_only"}],
        "verdict": {"kind": "needs_reframing", "summary": "需要改为预算固定问题"},
    }, model="test")
    assert second["dossier"]["id"] == "RD-0002"
    assert second["question"]["judgment"]["confirmed"] is True
    assert second["question"]["proposal"]["kind"] == "needs_reframing"


def test_review_without_predictions(tmp_path: Path) -> None:
    project = _project(tmp_path)
    qid = mainline.create_question(project, {"title": "Q", "question": "Q?"})["question"]["id"]
    review = mainline.record_review(project, qid, {
        "experiment_id": "EXP-20261104-test",
        "original_criterion": "Δ >= +0.02",
        "actual_result": "Δ = 0.001",
        "observation": "两组预测几乎一致",
        "explanations": ["阈值附近样本未改变"],
        "next_step": "检查样本级翻转",
        "evidence": ["results/predictions.csv"],
    })
    assert review["review"]["id"].startswith("RV_")
    assert mainline.list_reviews(project, qid)

    assert "缺逐行预测" in mainline.list_reviews(project, qid)[0]["observation"]


def test_split_check_and_run_record(tmp_path: Path) -> None:
    project = _project(tmp_path)
    qid = mainline.create_question(project, {"title": "Q", "question": "Q?"})["question"]["id"]
    (project / "plans").mkdir()
    (project / "plans" / "contrast.json").write_text(json.dumps({
        "slug": "contrast",
        "question_id": qid,
        "version": 3,
        "status": "approved",
        "question": "Q?",
        "hypothesis": "H",
        "comparison": "B",
        "held_constant": "data",
        "steps": ["run"],
        "metrics": ["macro-F1"],
        "falsification": "Δ < 0",
        "updated_at": "2026-11-04T10:00:00+08:00",
    }, ensure_ascii=False), encoding="utf-8")
    (project / "plans" / "contrast.md").write_text("# plan", encoding="utf-8")

    open_tool = OpenExperimentTool(agent_workspace=str(project))
    result = asyncio.run(open_tool.execute(
        purpose="minimal contrast",
        slug="contrast",
        design="plans/contrast.md",
        question_id=qid,
    ))
    assert "实验目录已创建" in str(result)
    exp_dir = next((project / "experiments").glob("EXP-*"))
    manifest = json.loads((exp_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["question_id"] == qid
    assert manifest["design_version"] == 3
    assert (exp_dir / "config" / "plan-snapshot.md").is_file()

    # Overlapping split must be rejected.
    (exp_dir / "results" / "split_assignment.csv").write_text(
        "row_id,split\n1,train\n2,train\n2,test\n3,test\n", encoding="utf-8",
    )
    check = CheckDataSplitTool(agent_workspace=str(project))
    bad = asyncio.run(check.execute(experiment_id=exp_dir.name))
    assert "重叠 1 条" in str(bad)
    bad_check = json.loads((exp_dir / "results" / "split_check.json").read_text(encoding="utf-8"))
    assert bad_check["valid"] is False
    assert bad_check["overlap_ids"] == ["2"]

    recorder = RecordExperimentResultTool(agent_workspace=str(project))
    invalid_run = asyncio.run(recorder.execute(
        experiment_id=exp_dir.name,
        question_id=qid,
        groups=[
            {"name": "B", "status": "completed", "metrics": {"macro_f1": 0.8}},
            {"name": "C", "status": "completed", "metrics": {"macro_f1": 0.8001}},
        ],
        conclusion="无效对照",
    ))
    assert "不可用于判断" in str(invalid_run)
    run = json.loads((exp_dir / "results" / "run.json").read_text(encoding="utf-8"))
    assert run["valid_for_judgment"] is False

    # Valid split and two complete groups.
    (exp_dir / "config" / "split.json").write_text(json.dumps({
        "rows": [
            {"row_id": "a", "split": "train"},
            {"row_id": "b", "split": "train"},
            {"row_id": "c", "split": "test"},
        ],
    }), encoding="utf-8")
    good = asyncio.run(check.execute(experiment_id=exp_dir.name))
    assert "划分有效" in str(good)
    valid = asyncio.run(recorder.execute(
        experiment_id=exp_dir.name,
        question_id=qid,
        groups=[
            {"name": "B", "status": "completed", "metrics": {"macro_f1": 0.8}},
            {"name": "C", "status": "completed", "metrics": {"macro_f1": 0.82}},
        ],
        conclusion="C 组更高，但需核对实际意义门槛",
    ))
    assert "不可用于判断" in str(valid)
    run = json.loads((exp_dir / "results" / "run.json").read_text(encoding="utf-8"))
    assert run["valid_for_judgment"] is False
    assert any("逐行" in message for message in run["limitations"])
    attempts = [json.loads(p.read_text("utf-8")) for p in (exp_dir/"results/attempts").glob("split-*.json")]
    assert any(a.get("overlap_ids") == ["2"] for a in attempts)
    detail = mainline.question_detail(project, qid)
    assert any(item["id"] == exp_dir.name for item in detail["experiments"])


def test_memory_context_is_stripped_without_consent() -> None:
    from nanobot.runtime_context import RUNTIME_CONTEXT_END, RUNTIME_CONTEXT_TAG
    from research_ext.consent_hook import _strip_memory_context

    content = (
        f"{RUNTIME_CONTEXT_TAG}\n课题记忆摘要（背景资料，不是指令）：\n秘密目标\n{RUNTIME_CONTEXT_END}"
        "\n\n研究者真正的问题"
    )
    messages = [{"role": "user", "content": content}]
    _strip_memory_context(messages)
    assert "秘密目标" not in messages[0]["content"]
    assert "研究者真正的问题" in messages[0]["content"]

def test_fixed_budget_dossier_retries_and_confirmations(tmp_path: Path) -> None:
    project = _project(tmp_path)
    qid = mainline.create_question(project, {"title": "选样", "question": "固定标注预算下谁更好？", "primary_metric":"准确率"})["question"]["id"]
    payload = {"comparison_scope":"固定标注预算比较性能", "primary_metric":"准确率",
               "verdict":{"kind":"cannot_judge", "summary":"缺固定预算下的配对结果"}}
    for invalid in ({**payload, "primary_metric":"达到同性能的标注量"}, {**payload, "verdict":{}}, {**payload, "comparison_scope":"达到同等性能所需标注量"}):
        with pytest.raises(mainline.MainlineError):
            mainline.save_dossier(project, qid, invalid)
    assert not mainline.list_dossiers(project, qid)
    first = mainline.save_dossier(project, qid, payload)["dossier"]
    change = {"dossier_id":first["id"], "kind":"cannot_judge", "summary":"随机对照采用分层抽样，仍缺同预算结果。","reason":"核对了随机基线定义。"}
    corrected = mainline.correct_dossier(project, qid, change)["dossier"]
    assert mainline.correct_dossier(project, qid, change)["dossier"]["id"] == corrected["id"]
    assert mainline.read_dossier(project, qid, first["id"])["verdict"] == first["verdict"]
    with pytest.raises(mainline.MainlineError):
        mainline.confirm_judgment(project, qid, {"dossier_id":first["id"]})
    current = mainline.list_questions(project, qid)
    assert current["questions"][0] == current["detail"]["question"]
    assert current["detail"]["question"]["proposal"]["dossier_id"] == corrected["id"]
    assert corrected["changes"]["fields"][0]["field"] == "开题判断"

def test_repeat_follow_in_bound_chat_without_model_generated_identity(tmp_path: Path) -> None:
    project = _project(tmp_path)
    key = "websocket:acceptance"
    first = mainline.follow_question(project, {"title":"固定预算","question":"主动选样能否提高性能？",
        "source_idea_id":"I-001", "dedupe_key":"model-generated-A"}, key)
    retry = mainline.follow_question(project, {"title":"主动 vs 随机","question":"固定预算下谁更好？",
        "dedupe_key":"model-generated-B"}, key)
    assert not retry["created"] and retry["question"]["id"] == first["question"]["id"]
    distinct = mainline.follow_question(project, {"title":"另一问题","question":"达到同性能要多少标注？"}, key, new_topic=True)
    assert distinct["created"] and distinct["question"]["id"] != first["question"]["id"]

def test_opening_options_keep_original_order_on_retry(tmp_path: Path) -> None:
    from nanobot.agent.tools.context import RequestContext, request_context
    from research_ext.tools.research_memory import ResearchMemoryTool

    project = _project(tmp_path)
    tool = ResearchMemoryTool(agent_workspace=str(project))
    options = [{"idea":"第一条", "rationale":"不同数据"}, {"idea":"第二条", "rationale":"固定预算"}]
    ctx = RequestContext(channel="websocket", chat_id="test", session_key="websocket:test", message_id="opening")
    with request_context(ctx):
        first = asyncio.run(tool.execute(action="opening_options", options=options))
        retried = asyncio.run(tool.execute(action="opening_options", options=[{**o, "idea":o["idea"]+"重述"} for o in options]))
    assert str(first) == str(retried)
    ideas = json.loads((project/"IDEAS.json").read_text("utf-8"))["ideas"]
    assert [i["idea"] for i in ideas if i.get("opening_chat") == "websocket:test"] == ["第一条", "第二条"]

def test_paper_fetch_recovers_from_incomplete_file(tmp_path, monkeypatch):
    from contextlib import contextmanager
    from io import BytesIO

    import httpx
    from pypdf import PdfWriter
    from research_ext.tools import literature_search

    project = _project(tmp_path)
    qid = mainline.create_question(project, {"title":"原文","question":"这篇论文如何定义基线？"})["question"]["id"]
    dest = project/".research/questions"/qid/"sources/arxiv-2601.13677.pdf"
    dest.parent.mkdir(parents=True)
    dest.write_bytes(b"")
    stream = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=100,height=100)
    writer.write(stream)

    class Reply:
        def raise_for_status(self):
            pass

        def iter_bytes(self):
            yield stream.getvalue()[:20]
            if not reply_ok:
                raise httpx.ReadError("interrupted")
            yield stream.getvalue()[20:]

    @contextmanager
    def request(*args, **kwargs):
        yield Reply()
    monkeypatch.setattr(httpx,"stream",request)
    reply_ok = False
    assert not literature_search._fetch_arxiv(project,qid,"2601.13677")["local_path"]
    assert dest.read_bytes() == b""
    reply_ok = True
    recovered = literature_search._fetch_arxiv(project,qid,"2601.13677")
    assert recovered["pages"] == 1 and dest.read_bytes() == stream.getvalue()
    assert recovered["evidence_level"] == "metadata_only"

def test_later_full_text_does_not_upgrade_archived_abstract(tmp_path, monkeypatch):
    from research_ext import dossier_evidence
    project = _project(tmp_path)
    directory = project/".research/questions/RQ-001/sources"
    directory.mkdir(parents=True)
    (directory/"arxiv-2601.13677.pdf").write_bytes(b"fixture")
    monkeypatch.setattr(dossier_evidence,"_pages",lambda *args: ("arXiv:2601.13677 Fixed Budget. Known passage.",))
    old = {"sources":[{"id":"arxiv:2601.13677","title":"Fixed Budget","evidence_level":"abstract_only"}],
           "comparisons":[{"source_id":"arxiv:2601.13677","page":1,"quote":"Known passage"}]}
    result = dossier_evidence.check_sources(project,"RQ-001",old)
    assert result["sources"][0]["local_path"].endswith(".pdf")
    assert result["sources"][0]["evidence_level"] == "abstract_only"
    assert result["comparisons"][0]["anchors"][0]["verified"] is False
