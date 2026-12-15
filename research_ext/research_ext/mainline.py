"""Project-scoped research mainline: questions, dossiers and reviews.

All state lives inside the 课题 directory so it travels with the project and can
be inspected/backed up without a database.  The model is intentionally small:
a question has a stable id, a stage/status/judgment, links to evidence, and
versioned research dossiers.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from research_ext.dossier_evidence import check_sources, comparison_scope, data_facts
from research_ext.run_evidence import assess_run, local_file, read_object
from research_ext.tools.research_memory import _IDEAS_LOCK, _load_ideas, _save_ideas

SCHEMA_VERSION = 1
_STORE = Path(".research") / "questions.json"
_QUESTIONS_DIR = Path(".research") / "questions"
_LOCK = threading.RLock()

STAGES = frozenset({"opening", "deep_research", "design", "run", "review"})
STATUSES = frozenset({"active", "paused", "concluded"})
JUDGMENTS = frozenset({
    "worth_continuing", "needs_reframing", "cannot_judge",
    "supported", "not_supported", "unknown",
})
LINK_TYPES = frozenset({"paper", "plan", "experiment", "review", "dossier", "chat", "note", "figure"})
MAX_TEXT = 8000
MAX_ITEMS = 100


class MainlineError(ValueError):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def _norm(value: str) -> str:
    return re.sub(r"\s+", " ", value or "").strip().casefold()


def _text(value: Any, *, limit: int = MAX_TEXT, field: str, allow_empty: bool = True) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise MainlineError(400, f"{field} 必须是文本")
    text = value.strip()
    if not allow_empty and not text:
        raise MainlineError(400, f"{field} 不能为空")
    if len(text) > limit:
        raise MainlineError(400, f"{field} 过长")
    return text


def _items(value: Any, *, limit: int = MAX_ITEMS) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        text = value.strip()
        return [text[:4000]] if text else []
    if not isinstance(value, list):
        raise MainlineError(400, "列表字段必须是数组")
    result: list[str] = []
    for item in value[:limit]:
        if isinstance(item, str) and item.strip():
            result.append(item.strip()[:4000])
    return list(dict.fromkeys(result))


def _atomic_write(path: Path, data: dict[str, Any]) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(data, ensure_ascii=False, indent=2)
        fd, temporary = tempfile.mkstemp(prefix=f".{path.stem}.", suffix=".tmp", dir=path.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
                handle.write(payload)
                handle.write("\n")
            os.replace(temporary, path)
        except BaseException:
            try:
                os.unlink(temporary)
            except OSError:
                pass
            raise
    except OSError as exc:
        raise MainlineError(500, "科研主线数据保存失败") from exc


def _empty() -> dict[str, Any]:
    return {"version": SCHEMA_VERSION, "revision": 0, "next_id": 1, "questions": []}


def _load(project: Path) -> dict[str, Any]:
    path = project / _STORE
    if not path.is_file():
        return _empty()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise MainlineError(500, "科研主线数据无法读取") from exc
    if not isinstance(data, dict) or data.get("version") != SCHEMA_VERSION:
        raise MainlineError(500, "科研主线数据格式不受支持")
    if not isinstance(data.get("questions"), list):
        raise MainlineError(500, "科研主线数据损坏")
    data.setdefault("next_id", len(data["questions"]) + 1)
    return data


def _write(project: Path, data: dict[str, Any]) -> None:
    data["revision"] = int(data.get("revision") or 0) + 1
    _atomic_write(project / _STORE, data)


def _validate_id(value: str) -> str:
    if not re.fullmatch(r"RQ-\d{3,6}", value or ""):
        raise MainlineError(400, "研究问题编号无效")
    return value


def _find(state: dict[str, Any], qid: str) -> dict[str, Any]:
    _validate_id(qid)
    question = next((item for item in state["questions"] if item.get("id") == qid), None)
    if question is None:
        raise MainlineError(404, "研究问题不存在")
    return question


def _question_summary(question: dict[str, Any]) -> dict[str, Any]:
    proposal = question.get("proposal")
    judgment = question.get("judgment") or {}
    open_items = [
        item for item in question.get("open_items", [])
        if isinstance(item, dict) and item.get("status", "open") == "open"
    ]
    return {
        "id": question["id"],
        "title": question.get("title", ""),
        "question": question.get("question", ""),
        "stage": "review" if question.get("stage") == "meeting" else question.get("stage", "opening"),
        "comparison_scope": comparison_scope(question),
        "primary_metric": question.get("primary_metric", ""),
        "status": question.get("status", "active"),
        "judgment": judgment,
        "proposal": proposal if isinstance(proposal, dict) else None,
        "last_position": question.get("last_position", ""),
        "open_items": open_items,
        "pending_decisions": [
            item for item in open_items if item.get("kind") == "decision"
        ][:5],
        "current_dossier_id": question.get("current_dossier_id"),
        "source_idea_id": question.get("source_idea_id", ""),
        "chat_keys": question.get("chat_keys", [])[-20:],
        "links": question.get("links", [])[-40:],
        "created_at": question.get("created_at", ""),
        "updated_at": question.get("updated_at", ""),
    }


def _current_question(project, question, experiments, facts):
    current = _question_summary(question)
    by_id = {item["id"]: item for item in experiments}
    if question.get("stage") == "meeting":
        if any(_review_dir(project, question["id"]).glob("RV_*.json")):
            current["stage"] = "review"
        elif experiments:
            current["stage"] = "run"
        elif _linked_plans(project, question):
            current["stage"] = "design"
        else:
            current["stage"] = "deep_research" if current["current_dossier_id"] else "opening"
    current["data_facts"] = facts
    current["result_files"] = list(dict.fromkeys(f for run in experiments for f in run["artifacts"] if not f.endswith(("split_check.json", "run.json"))))
    current["links"] = [dict(link) for link in current["links"]]
    for link in current["links"]:
        run = by_id.get(link["ref"])
        if run and link["type"] == "experiment":
            if not run["valid_for_judgment"] or link.get("role") == "run":
                link["note"] = run["verified_comparison"] or " ".join(run["limitations"])
    if experiments and (question.get("stage") == "meeting" or not current["last_position"]):
        run = experiments[-1]
        current["last_position"] = run["verified_comparison"] or " ".join(run["limitations"][:2])
    current["open_items"] = [item for item in current["open_items"]
                             if not (facts and item.get("kind") == "unknown" and
                                     re.search("未找到实际数据文件|没有实际数据文件", item["text"]))]
    current["pending_decisions"] = [item for item in current["open_items"] if item["kind"] == "decision"]
    return current


def list_questions(project: Path, selected_id: str | None = None) -> dict[str, Any]:
    with _LOCK:
        state = _load(project)
        facts = data_facts(project)
        questions = [_current_question(project, item, _linked_experiments(project, item), facts) for item in state["questions"]]
        questions.sort(key=lambda item: item.get("updated_at", ""), reverse=True)
        return {
            "revision": state.get("revision", 0),
            "questions": questions,
            "detail": question_detail(project, selected_id) if selected_id and any(q["id"] == selected_id for q in questions) else (question_detail(project, questions[0]["id"]) if questions else None),
            "legacy_clues": [] if questions else [
                *[{"type": "想法", "ref": idea["id"], "title": idea.get("title") or idea.get("idea") or idea["id"]} for idea in _load_ideas(project).get("ideas", [])],
                *[{"type": "方案", "ref": p.relative_to(project).as_posix(), "title": p.stem} for p in sorted((project/"plans").glob("*.md"))],
                *[{"type": "实验", "ref": p.relative_to(project).as_posix(), "title": p.parent.name} for p in sorted((project/"experiments").glob("EXP-*/manifest.json"))],
            ],
            "counts": {
                "all": len(questions),
                "active": sum(1 for item in questions if item["status"] == "active"),
                "paused": sum(1 for item in questions if item["status"] == "paused"),
                "concluded": sum(1 for item in questions if item["status"] == "concluded"),
            },
        }


def create_question(project: Path, payload: dict[str, Any]) -> dict[str, Any]:
    title = _text(payload.get("title"), limit=300, field="title", allow_empty=False)
    question_text = _text(payload.get("question"), limit=MAX_TEXT, field="question", allow_empty=False)
    source_idea_id = _text(payload.get("source_idea_id"), limit=40, field="source_idea_id")
    dedupe_key = _text(payload.get("dedupe_key"), limit=200, field="dedupe_key")
    with _LOCK:
        state = _load(project)
        for existing in state["questions"]:
            if dedupe_key and existing.get("dedupe_key") == dedupe_key and (not source_idea_id or existing.get("source_idea_id") == source_idea_id):
                return {"created": False, "question": _question_summary(existing)}
            if source_idea_id and existing.get("source_idea_id") == source_idea_id \
                    and existing.get("status") != "concluded":
                return {"created": False, "question": _question_summary(existing)}
            if (not source_idea_id or existing.get("source_idea_id") == source_idea_id) and _norm(existing.get("title", "")) == _norm(title) \
                    and _norm(existing.get("question", "")) == _norm(question_text):
                return {"created": False, "question": _question_summary(existing)}

        qid = f"RQ-{int(state.get('next_id') or 1):03d}"
        state["next_id"] = int(state.get("next_id") or 1) + 1
        now = _now()
        question = {
            "id": qid,
            "title": title,
            "question": question_text,
            "primary_metric": _text(payload.get("primary_metric"), limit=300, field="primary_metric"),
            "source_idea_id": source_idea_id,
            "dedupe_key": dedupe_key,
            "stage": "opening",
            "status": "active",
            "judgment": {
                "kind": "unknown",
                "summary": "",
                "source": "researcher",
                "confirmed": False,
                "updated_at": now,
            },
            "proposal": None,
            "last_position": _text(payload.get("last_position"), limit=2000, field="last_position"),
            "open_items": [],
            "chat_keys": [],
            "links": [],
            "current_dossier_id": None,
            "created_at": now,
            "updated_at": now,
        }
        state["questions"].append(question)
        _write(project, state)
        if source_idea_id:
            _mark_idea_followed(project, source_idea_id)
        return {"created": True, "question": _question_summary(question), "revision": state["revision"]}


def follow_question(project: Path, payload: dict[str, Any], session_key: str, *, new_topic: bool = False) -> dict:
    """An unqualified follow-up in a bound chat resumes its question, even if rephrased."""
    with _LOCK:
        if session_key and not payload.get("source_idea_id") and not new_topic:
            bound = [q for q in _load(project)["questions"] if session_key in q.get("chat_keys", [])]
            if len(bound) == 1:
                return {"created": False, "question": _question_summary(bound[0])}
            if bound:
                raise MainlineError(409, "此对话已跟进多个问题，请指出来源想法或使用已有 RQ 编号。")
        result = create_question(project, payload)
        if session_key:
            bind_chat(project, result["question"]["id"], session_key)
        return result


def _mark_idea_followed(project: Path, idea_id: str) -> None:
    with _IDEAS_LOCK:
        data = _load_ideas(project)
        changed = False
        for idea in data.get("ideas", []):
            if isinstance(idea, dict) and idea.get("id") == idea_id:
                idea["status"] = "已跟进"
                idea["updated_at"] = _now()
                changed = True
                break
        if changed:
            _save_ideas(project, data)


def update_question(project: Path, qid: str, payload: dict[str, Any]) -> dict[str, Any]:
    with _LOCK:
        state = _load(project)
        question = _find(state, qid)
        if "title" in payload:
            question["title"] = _text(payload.get("title"), limit=300, field="title", allow_empty=False)
        if "question" in payload:
            question["question"] = _text(
                payload.get("question"), limit=MAX_TEXT, field="question", allow_empty=False,
            )
        if "primary_metric" in payload:
            question["primary_metric"] = _text(payload.get("primary_metric"), limit=300, field="primary_metric")
        if "stage" in payload:
            stage = str(payload.get("stage") or "")
            if stage not in STAGES:
                raise MainlineError(400, "阶段无效")
            question["stage"] = stage
        if "status" in payload:
            status = str(payload.get("status") or "")
            if status not in STATUSES:
                raise MainlineError(400, "状态无效")
            question["status"] = status
        if "last_position" in payload:
            question["last_position"] = _text(
                payload.get("last_position"), limit=2000, field="last_position",
            )
        if "open_items" in payload:
            raw = payload.get("open_items")
            if not isinstance(raw, list):
                raise MainlineError(400, "open_items 必须是数组")
            items: list[dict[str, Any]] = []
            for item in raw[:MAX_ITEMS]:
                if not isinstance(item, dict):
                    continue
                text = _text(item.get("text"), limit=3000, field="open_items.text")
                if not text:
                    continue
                items.append({
                    "id": str(item.get("id") or _new_id("oi")),
                    "text": text,
                    "kind": item.get("kind") if item.get("kind") in {"unknown", "decision", "todo"} else "todo",
                    "status": item.get("status") if item.get("status") in {"open", "resolved"} else "open",
                    "source": _text(item.get("source"), limit=300, field="open_items.source"),
                    "updated_at": _now(),
                })
            question["open_items"] = items
        if "judgment" in payload:
            question["judgment"] = _normalize_judgment(payload.get("judgment"), source="researcher")
            question["proposal"] = None
        question["updated_at"] = _now()
        _write(project, state)
        return {"question": _question_summary(question), "revision": state["revision"]}


def _normalize_judgment(value: Any, *, source: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise MainlineError(400, "判断必须是对象")
    kind = str(value.get("kind") or "unknown")
    if kind not in JUDGMENTS:
        raise MainlineError(400, "判断类型无效")
    return {
        "kind": kind,
        "summary": _text(value.get("summary"), limit=4000, field="judgment.summary"),
        "source": _text(value.get("source") or source, limit=200, field="judgment.source"),
        "confirmed": value.get("confirmed") is True,
        "updated_at": _now(),
    }


def confirm_judgment(project: Path, qid: str, payload: dict[str, Any]) -> dict[str, Any]:
    with _LOCK:
        state = _load(project)
        question = _find(state, qid)
        proposal = question.get("proposal")
        if payload.get("dossier_id") and (proposal or {}).get("dossier_id") != payload["dossier_id"]:
            raise MainlineError(409, "档案已更新，请刷新后确认当前建议。")
        kind = payload.get("kind")
        summary = payload.get("summary")
        if kind is None and isinstance(proposal, dict):
            kind = proposal.get("kind")
            summary = summary if summary is not None else proposal.get("summary")
        question["judgment"] = _normalize_judgment({
            "kind": kind or "unknown",
            "summary": summary or "",
            "source": payload.get("source") or (proposal or {}).get("source") or "researcher",
            "confirmed": True,
        }, source="researcher")
        question["judgment"]["dossier_id"] = (proposal or {}).get("dossier_id")
        question["proposal"] = None
        if payload.get("resolve_decisions") is True:
            for item in question.get("open_items", []):
                if isinstance(item, dict) and item.get("kind") == "decision" and (item.get("id") == "dossier-decision" or "尚未经研究者确认" in item.get("text", "")):
                    item["status"] = "resolved"
                    item["updated_at"] = _now()
        question["updated_at"] = _now()
        _write(project, state)
        return {"question": _question_summary(question), "revision": state["revision"]}


def set_proposal(project: Path, qid: str, payload: dict[str, Any]) -> dict[str, Any]:
    with _LOCK:
        state = _load(project)
        question = _find(state, qid)
        proposal = {
            "kind": str(payload.get("kind") or "unknown"),
            "summary": _text(payload.get("summary"), limit=4000, field="proposal.summary"),
            "source": _text(payload.get("source") or "deep_research", limit=200, field="proposal.source"),
            "dossier_id": _text(payload.get("dossier_id"), limit=80, field="proposal.dossier_id"),
            "created_at": _now(),
            "confirmed": False,
        }
        if proposal["kind"] not in JUDGMENTS:
            raise MainlineError(400, "判断类型无效")
        question["proposal"] = proposal
        question["updated_at"] = _now()
        _write(project, state)
        return {"question": _question_summary(question), "revision": state["revision"]}


def add_link(project: Path, qid: str, payload: dict[str, Any]) -> dict[str, Any]:
    link_type = str(payload.get("type") or "")
    if link_type not in LINK_TYPES:
        raise MainlineError(400, "关联类型无效")
    ref = _text(payload.get("ref"), limit=1000, field="ref", allow_empty=False)
    with _LOCK:
        state = _load(project)
        question = _find(state, qid)
        links = question.setdefault("links", [])
        existing = next(
            (item for item in links if item.get("type") == link_type and item.get("ref") == ref),
            None,
        )
        if existing:
            if "role" in payload:
                existing["role"] = _text(payload.get("role"), limit=500, field="role")
            if "note" in payload:
                existing["note"] = _text(payload.get("note"), limit=2000, field="note")
            existing["updated_at"] = _now()
            question["updated_at"] = _now()
            _write(project, state)
            return {"question": _question_summary(question), "link": existing, "created": False}
        link = {
            "id": _new_id("lk"),
            "type": link_type,
            "ref": ref,
            "role": _text(payload.get("role"), limit=500, field="role"),
            "note": _text(payload.get("note"), limit=2000, field="note"),
            "created_at": _now(),
        }
        links.append(link)
        question["updated_at"] = _now()
        _write(project, state)
        return {"question": _question_summary(question), "link": link, "created": True}


def remove_link(project: Path, qid: str, link_id: str) -> dict[str, Any]:
    with _LOCK:
        state = _load(project)
        question = _find(state, qid)
        before = len(question.get("links", []))
        question["links"] = [item for item in question.get("links", []) if item.get("id") != link_id]
        if len(question["links"]) == before:
            raise MainlineError(404, "关联不存在")
        question["updated_at"] = _now()
        _write(project, state)
        return {"question": _question_summary(question)}


def bind_chat(project: Path, qid: str, session_key: str) -> dict[str, Any]:
    key = _text(session_key, limit=300, field="session_key", allow_empty=False)
    with _LOCK:
        state = _load(project)
        question = _find(state, qid)
        keys = question.setdefault("chat_keys", [])
        if key not in keys:
            keys.append(key)
        question["updated_at"] = _now()
        _write(project, state)
        return {"question": _question_summary(question)}


def question_detail(project: Path, qid: str) -> dict[str, Any]:
    with _LOCK:
        state = _load(project)
        question = _find(state, qid)
        dossiers = list_dossiers(project, qid)
        reviews = list_reviews(project, qid)
        plans = _linked_plans(project, question)
        experiments = _linked_experiments(project, question)
        return {
            "question": _current_question(project, question, experiments, data_facts(project)),
            "dossiers": dossiers,
            "reviews": reviews,
            "plans": plans,
            "experiments": experiments,
        }


# -- dossiers ---------------------------------------------------------------


def _dossier_dir(project: Path, qid: str) -> Path:
    return project / _QUESTIONS_DIR / qid / "dossiers"


def list_dossiers(project: Path, qid: str) -> list[dict[str, Any]]:
    directory = _dossier_dir(project, qid)
    if not directory.is_dir():
        return []
    result: list[dict[str, Any]] = []
    for path in sorted(directory.glob("RD-*.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict):
            continue
        result.append({
            "id": data.get("id", path.stem),
            "number": data.get("number", 0),
            "created_at": data.get("created_at", ""),
            "model": data.get("model", ""),
            "verdict": data.get("verdict") or {},
            "source_count": len(data.get("sources", [])),
            "query_count": len(data.get("queries", [])),
            "changes": data.get("changes") or {},
        })
    result.sort(key=lambda item: int(item.get("number") or 0))
    return result


def read_dossier(project: Path, qid: str, dossier_id: str) -> dict[str, Any]:
    _validate_id(qid)
    if not re.fullmatch(r"RD-[A-Za-z0-9_-]{4,40}", dossier_id or ""):
        raise MainlineError(400, "档案编号无效")
    path = _dossier_dir(project, qid) / f"{dossier_id}.json"
    if not path.is_file():
        raise MainlineError(404, "研究档案不存在")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise MainlineError(500, "研究档案无法读取") from exc
    if not isinstance(data, dict):
        raise MainlineError(500, "研究档案格式损坏")
    return check_sources(project, qid, data)


def _dossier_diff(previous: dict[str, Any] | None, current: dict[str, Any]) -> dict[str, Any]:
    if not previous:
        return {"first_version": True, "added_sources": len(current.get("sources", [])), "changed": []}
    old_sources = {str(item.get("id")) for item in previous.get("sources", []) if isinstance(item, dict)}
    new_sources = {str(item.get("id")) for item in current.get("sources", []) if isinstance(item, dict)}
    old_verdict = (previous.get("verdict") or {}).get("kind")
    new_verdict = (current.get("verdict") or {}).get("kind")
    changed: list[str] = []
    if old_verdict != new_verdict:
        changed.append(f"判断从 {old_verdict or '未知'} 变为 {new_verdict or '未知'}")
    added = sorted(new_sources - old_sources)
    removed = sorted(old_sources - new_sources)
    if added:
        changed.append(f"新增 {len(added)} 个来源")
    if removed:
        changed.append(f"移除 {len(removed)} 个来源")
    return {
        "first_version": False,
        "added_sources": added,
        "removed_sources": removed,
        "old_verdict": old_verdict,
        "new_verdict": new_verdict,
        "changed": changed,
    }


def save_dossier(project: Path, qid: str, payload: dict[str, Any], model: str = "") -> dict[str, Any]:
    with _LOCK:
        state = _load(project)
        question = _find(state, qid)
        existing = list_dossiers(project, qid)
        number = (max((int(item.get("number") or 0) for item in existing), default=0) + 1)
        dossier_id = f"RD-{number:04d}"
        previous = read_dossier(project, qid, existing[-1]["id"]) if existing else None
        scope = comparison_scope(question)
        if scope != question["question"] and payload.get("comparison_scope") != scope:
            raise MainlineError(400, f"本问题的比较口径是「{scope}」，请在 comparison_scope 原样保存。")
        metric = question.get("primary_metric", "")
        if payload.get("primary_metric", metric) != metric:
            raise MainlineError(400, "主指标与问题约定不同，请先由研究者修改问题。")
        verdict = payload.get("verdict") or {}
        if verdict.get("kind") not in {"worth_continuing", "needs_reframing", "cannot_judge"}:
            raise MainlineError(400, "缺有效的开题判断类别，本次没有新增版本。")
        sources = payload.get("sources") if isinstance(payload.get("sources"), list) else []
        normalized_sources: list[dict[str, Any]] = []
        for item in sources[:80]:
            if not isinstance(item, dict):
                continue
            source_id = _text(item.get("id"), limit=120, field="source.id", allow_empty=False)
            normalized_sources.append({
                "id": source_id,
                "title": _text(item.get("title"), limit=1000, field="source.title"),
                "authors": _items(item.get("authors"), limit=30),
                "year": item.get("year") if isinstance(item.get("year"), int) else None,
                "venue": _text(item.get("venue"), limit=300, field="source.venue"),
                "doi": _text(item.get("doi"), limit=200, field="source.doi"),
                "arxiv_id": _text(item.get("arxiv_id"), limit=100, field="source.arxiv_id"),
                "url": _text(item.get("url"), limit=1000, field="source.url"),
                "abstract": _text(item.get("abstract"), limit=6000, field="source.abstract"),
                "evidence_level": item.get("evidence_level") if item.get("evidence_level") in {
                    "full_text", "abstract_only", "metadata_only", "unavailable",
                } else "metadata_only",
                "local_path": _text(item.get("local_path"), limit=1000, field="source.local_path"),
                "document_hash": _text(item.get("document_hash"), limit=80, field="source.document_hash"),
                "page_count": item.get("page_count") if isinstance(item.get("page_count"), int) else None,
            })
        dossier = {
            "version": SCHEMA_VERSION,
            "id": dossier_id,
            "number": number,
            "question_id": qid,
            "created_at": _now(),
            "model": model,
            "comparison_scope": scope,
            "question_snapshot": question["question"],
            "primary_metric": metric,
            "data_facts": data_facts(project),
            "change_reason": _text(payload.get("change_reason"), limit=3000, field="change_reason"),
            "executed_queries": read_object(project / _QUESTIONS_DIR / qid / "sources/searches.json").get("queries", []),
            "queries": payload.get("queries") if isinstance(payload.get("queries"), list) else [],
            "seeds": payload.get("seeds") if isinstance(payload.get("seeds"), list) else [],
            "sources": normalized_sources,
            "comparisons": payload.get("comparisons") if isinstance(payload.get("comparisons"), list) else [],
            "contradictions": payload.get("contradictions") if isinstance(payload.get("contradictions"), list) else [],
            "verdict": payload.get("verdict") if isinstance(payload.get("verdict"), dict) else {
                "kind": "cannot_judge", "summary": "资料不足", "conditions": [], "unknowns": [],
            },
            "next_checks": _items(payload.get("next_checks"), limit=30),
            "changes": _dossier_diff(previous, payload),
        }
        if not all(isinstance(c, dict) for c in dossier["comparisons"] + dossier["contradictions"]):
            raise MainlineError(400, "每条比较和反证必须引用具体来源。")
        check_sources(project, qid, dossier)
        if scope != question["question"] and any(s["evidence_level"] == "full_text" for s in dossier["sources"]):
            if not dossier["comparisons"] or not any(a["verified"] for c in dossier["comparisons"] for a in c.get("anchors", [])):
                raise MainlineError(400, "全文比较需要 source_id、page 和在该页可核对的 quote。")
        scientific = ("primary_metric", "comparison_scope", "question_snapshot", "data_facts", "sources", "comparisons", "contradictions", "verdict", "next_checks", "queries", "seeds", "executed_queries")
        same_content = previous and all(previous.get(k, "" if k == "primary_metric" else [] if k == "executed_queries" else None) == dossier.get(k) for k in scientific)
        if same_content and question.get("current_dossier_id") == previous["id"]:
            return {"dossier": previous, "question": _question_summary(question), "revision": state["revision"]}
        if payload.get("base_dossier_id") and payload["base_dossier_id"] != question.get("current_dossier_id"):
            raise MainlineError(409, "档案已更新，请读取当前版本后校正。")
        if previous:
            if not dossier["change_reason"]:
                raise MainlineError(400, "请说明本次哪些条件或证据变化，以及为什么修改判断。")
            dossier["changes"]["changed"].append(dossier["change_reason"])
            for field, label in (("primary_metric", "约定主指标"), ("comparison_scope", "比较口径"), ("data_facts", "本机数据"), ("comparisons", "原文比较"), ("verdict", "开题判断")):
                if previous.get(field) != dossier.get(field):
                    dossier["changes"].setdefault("fields", []).append({"field": label, "before": previous.get(field), "after": dossier.get(field)})
        # Validate before writing the immutable version. An interrupted index commit reuses this version.
        summary = _text(verdict.get("summary"), limit=4000, field="verdict.summary")
        position = _text(payload.get("last_position") or "深研档案已更新，等待研究者确认判断", limit=2000, field="last_position")
        if same_content:
            dossier = previous
            dossier_id = dossier["id"]
        else:
            _atomic_write(_dossier_dir(project, qid) / f"{dossier_id}.json", dossier)
        verdict = dossier.get("verdict") if isinstance(dossier.get("verdict"), dict) else {}
        proposal_kind = str(verdict.get("kind") or "cannot_judge")
        if proposal_kind not in JUDGMENTS:
            proposal_kind = "cannot_judge"
        question["proposal"] = {
            "kind": proposal_kind,
            "summary": summary,
            "source": f"deep_research:{dossier_id}",
            "dossier_id": dossier_id,
            "created_at": _now(),
            "confirmed": False,
        }
        question["current_dossier_id"] = dossier_id
        question["updated_at"] = _now()
        question["stage"] = "deep_research"
        question["last_position"] = position
        items = question.setdefault("open_items", [])
        for item in items:
            if item.get("id") == "dossier-decision" or (previous and item.get("source") == previous["id"] and "尚未经研究者确认" in item.get("text", "")):
                item["status"] = "resolved"
        items[:] = [item for item in items if item.get("id") != "dossier-decision"]
        items.append({"id": "dossier-decision", "kind": "decision", "status": "open", "source": dossier_id,
                      "text": f"是否采纳 {dossier_id} 关于「{scope}」的判断？"})
        _write(project, state)
        return {"dossier": dossier, "question": _question_summary(question), "revision": state["revision"]}


def correct_dossier(project: Path, qid: str, payload: dict[str, Any]) -> dict[str, Any]:
    with _LOCK:
        question = _find(_load(project), qid)
        base = str(payload.get("dossier_id") or "")
        previous = read_dossier(project, qid, base)
        correction = {**previous, "comparison_scope": comparison_scope(question),
                      "base_dossier_id": base, "primary_metric": question.get("primary_metric", ""),
                      "change_reason": _text(payload.get("reason"), field="修改原因", allow_empty=False)}
        correction["verdict"] = {**previous["verdict"], "kind": payload.get("kind"),
                                 "summary": _text(payload.get("summary"), field="判断", allow_empty=False)}
        correction["last_position"] = correction["change_reason"]
        return save_dossier(project, qid, correction, model="researcher")


# -- reviews ----------------------------------------------------------------


def _review_dir(project: Path, qid: str) -> Path:
    return project / _QUESTIONS_DIR / qid / "reviews"


def record_review(project: Path, qid: str, payload: dict[str, Any]) -> dict[str, Any]:
    with _LOCK:
        state = _load(project)
        question = _find(state, qid)
        review_id = _new_id("RV")
        record = {
            "id": review_id,
            "question_id": qid,
            "experiment_id": _text(payload.get("experiment_id"), limit=200, field="experiment_id"),
            "original_criterion": _text(payload.get("original_criterion"), limit=4000, field="original_criterion"),
            "actual_result": _text(payload.get("actual_result"), limit=4000, field="actual_result"),
            "observation": _text(payload.get("observation"), limit=6000, field="observation"),
            "explanations": _items(payload.get("explanations"), limit=30),
            "next_step": _text(payload.get("next_step"), limit=3000, field="next_step"),
            "evidence": payload.get("evidence") if isinstance(payload.get("evidence"), list) else [],
            "created_at": _now(),
        }
        record = _checked_review(project, record)
        _atomic_write(_review_dir(project, qid) / f"{review_id}.json", record)
        question["stage"] = "review"
        question["last_position"] = record["observation"]
        question["updated_at"] = _now()
        _write(project, state)
        return {"review": record, "question": _question_summary(question)}


def _checked_review(project, record):
    exp_id = record.get("experiment_id") or ""
    if not re.fullmatch(r"EXP-[\w.-]+", exp_id):
        return {**record, "observation": "待核验：未关联可核实的运行。"}
    folder = project / "experiments" / exp_id
    finding = assess_run(folder)
    if not finding["prediction_rows_verified"]:
        return {**record, "observation": "缺逐行预测及原始标签依据，无法判断哪些样本改变。",
                "actual_result": finding["verified_comparison"] or "待核验", "explanations": [],
                "next_step": "核对运行及逐行预测。"}
    if finding["paired_observation"]:
        return {**record, "observation": finding["paired_observation"], "evidence": [finding["prediction_artifact"]]}
    return {**record, "observation": "未核实指定组之间的逐样本差异。", "explanations":[]}


def list_reviews(project: Path, qid: str) -> list[dict[str, Any]]:
    directory = _review_dir(project, qid)
    if not directory.is_dir():
        return []
    result: list[dict[str, Any]] = []
    for path in sorted(directory.glob("RV_*.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(data, dict):
            result.append(_checked_review(project, data))
    return result


# -- artifacts --------------------------------------------------------------


def _linked_plans(project: Path, question: dict[str, Any]) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    plans_dir = project / "plans"
    if plans_dir.is_dir():
        for path in sorted(plans_dir.glob("*.json")):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(data, dict) or data.get("question_id") != question["id"]:
                continue
            result.append({
                "slug": data.get("slug") or path.stem,
                "status": data.get("status", "draft"),
                "version": data.get("version", 1),
                "hypothesis": data.get("hypothesis", ""),
                "updated_at": data.get("updated_at", ""),
                "path": str(path.relative_to(project)),
            })
    return result


def _linked_experiments(project: Path, question: dict[str, Any]) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    exp_dir = project / "experiments"
    linked_refs = {
        str(item.get("ref")) for item in question.get("links", [])
        if isinstance(item, dict) and item.get("type") in {"experiment", "run"}
    }
    if exp_dir.is_dir():
        for path in sorted(exp_dir.iterdir()):
            if not path.is_dir() or not path.name.startswith("EXP-"):
                continue
            manifest_path = path / "manifest.json"
            manifest: dict[str, Any] = {}
            if manifest_path.is_file():
                try:
                    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    manifest = {}
            if manifest.get("question_id") != question["id"] and path.name not in linked_refs:
                continue
            run_path = path / "results" / "run.json"
            run: dict[str, Any] = {}
            if run_path.is_file():
                try:
                    run = json.loads(run_path.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    run = {}
            finding = assess_run(path, run)
            if manifest.get("question_id") != question["id"]:
                finding["valid_for_judgment"] = False
                if finding["evidence_state"] == "verified":
                    finding["evidence_state"] = "executed"
                finding["limitations"].insert(0, "该运行依据另一问题的方案。对本问题的含义须单独核实。")
            attempts = []
            for entry in sorted((path/"results/attempts").glob("*.json")):
                attempt = read_object(entry)
                attempts.append({"at":attempt.get("checked_at") or attempt.get("recorded_at") or "",
                                 "type": "划分核对" if entry.name.startswith("split-") else "结果登记",
                                 "passed": attempt.get("valid", attempt.get("valid_for_judgment", False)),
                                 "overlap_ids": attempt.get("overlap_ids", []),
                                 "path":entry.relative_to(project).as_posix()})
            attempts.sort(key=lambda a:(a["at"],a["type"]))
            result.append({
                "attempts": attempts,
                "id": path.name, "purpose": manifest.get("purpose", ""),
                "design_version": manifest.get("design_version"), "run_status": run.get("status"),
                "conclusion": finding["verified_comparison"], **finding,
            })
    return result
