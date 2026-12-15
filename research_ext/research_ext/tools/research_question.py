"""Create and maintain project-scoped research questions."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from nanobot.agent.tools.base import Tool, ToolResult, tool_parameters
from nanobot.agent.tools.context import ToolContext, current_request_session_key

from research_ext.mainline import (
    MainlineError,
    add_link,
    bind_chat,
    confirm_judgment,
    follow_question,
    list_questions,
    question_detail,
    remove_link,
    set_proposal,
    update_question,
)
from research_ext.tools.research_memory import _load_ideas
from research_ext.tools._common import resolve_project

_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "action": {
            "type": "string",
            "enum": [
                "list", "create", "detail", "update", "confirm_judgment",
                "propose_judgment", "add_link", "remove_link", "bind_current_chat",
            ],
        },
        "question_id": {"type": "string", "description": "RQ id, e.g. RQ-001."},
        "title": {"type": "string"},
        "primary_metric": {"type":"string","description":"On creation only: explicitly agreed primary outcome; omit if undecided."},
        "question": {"type": "string"},
        "source_idea_id": {"type": "string", "description": "Idea id such as I-001."},
        "new_topic": {"type": "boolean", "description":"True only when the researcher explicitly asks to start a different independent question in this bound chat. Retrying a delegation is not a new topic."},
        "dedupe_key": {"type": "string", "description": "Optional stable key to avoid duplicate questions."},
        "stage": {
            "type": "string",
            "enum": ["opening", "deep_research", "design", "run", "review"],
        },
        "status": {"type": "string", "enum": ["active", "paused", "concluded"]},
        "last_position": {"type": "string"},
        "open_items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "text": {"type": "string"},
                    "kind": {"type": "string", "enum": ["unknown", "decision", "todo"]},
                    "status": {"type": "string", "enum": ["open", "resolved"]},
                    "source": {"type": "string"},
                },
                "required": ["text"],
            },
        },
        "judgment_kind": {
            "type": "string",
            "enum": ["worth_continuing", "needs_reframing", "cannot_judge", "supported", "not_supported", "unknown"],
        },
        "judgment_summary": {"type": "string"},
        "judgment_source": {"type": "string"},
        "dossier_id": {"type": "string"},
        "link_type": {
            "type": "string",
            "enum": ["paper", "plan", "experiment", "review", "dossier", "chat", "note", "figure"],
        },
        "link_ref": {"type": "string"},
        "link_role": {"type": "string"},
        "link_note": {"type": "string"},
        "link_id": {"type": "string"},
        "session_key": {"type": "string"},
    },
    "required": ["action"],
    "additionalProperties": False,
}


@tool_parameters(_PARAMETERS)
class ResearchQuestionTool(Tool):
    """Maintain the research questions shown in the project overview."""

    def __init__(self, agent_workspace: str | Path | None = None) -> None:
        self._agent_workspace = agent_workspace

    @classmethod
    def create(cls, ctx: ToolContext) -> Tool:
        return cls(agent_workspace=ctx.workspace)

    @property
    def name(self) -> str:
        return "research_question"

    @property
    def description(self) -> str:
        return (
            "Create and maintain 研究问题 for this 课题. Only create a question after the "
            "researcher explicitly chooses a direction (e.g. '先查第二个'), not merely from "
            "discussion. Use source_idea_id to promote an IDEAS entry, list to see the "
            "overview, detail for evidence/dossiers/plans/runs, and confirm_judgment only "
            "after the researcher confirms or rewrites the agent's proposal."
        )

    @property
    def read_only(self) -> bool:
        return False

    async def execute(self, **kwargs: Any) -> Any:
        project, error = resolve_project(self._agent_workspace)
        if error or project is None:
            return ToolResult.error(error or "无法确定当前课题目录。")
        action = str(kwargs.get("action") or "")
        question_id = str(kwargs.get("question_id") or "").strip()
        try:
            if action == "list":
                return ToolResult(json.dumps(list_questions(project), ensure_ascii=False, indent=2))
            if action == "create":
                payload = {key: kwargs[key] for key in (
                    "title", "question", "source_idea_id", "dedupe_key", "last_position", "primary_metric",
                ) if key in kwargs}
                session_key = str(current_request_session_key() or kwargs.get("session_key") or "")
                if not payload.get("source_idea_id") and session_key:
                    from nanobot.agent.tools.context import current_request_context
                    import re
                    request = current_request_context()
                    words = request.original_user_text or "" if request else ""
                    picked = re.search(r"(?:只查|先查|先跟进|选择)第([一二三123])(?:个|条|项)", words)
                    if picked:
                        candidates = [i for i in _load_ideas(project)["ideas"] if i.get("opening_chat") == session_key]
                        if candidates:
                            ordinal = "一二三".find(picked[1])+1 if picked[1] in "一二三" else int(picked[1])
                            choice = next((i for i in reversed(candidates) if i["opening_turn"] == candidates[-1]["opening_turn"] and i["option"] == ordinal), None)
                            if choice:
                                payload["source_idea_id"] = choice["id"]
                result = follow_question(project, payload, session_key, new_topic=kwargs.get("new_topic") is True)
                question = result["question"]
                return ToolResult(
                    f"{'已创建' if result.get('created') else '已存在'}研究问题 {question['id']}："
                    f"{question['title']}\n"
                    f"问题：{question['question']}\n"
                    f"状态：{question['stage']} / {question['status']} / 判断 {question['judgment'].get('kind')}"
                )
            if action == "detail":
                return ToolResult(json.dumps(question_detail(project, question_id), ensure_ascii=False, indent=2))
            if action == "update":
                payload = {
                    key: kwargs[key] for key in (
                        "title", "question", "stage", "status", "last_position", "open_items",
                    ) if key in kwargs
                }
                result = update_question(project, question_id, payload)
                return ToolResult(json.dumps(result["question"], ensure_ascii=False, indent=2))
            if action == "confirm_judgment":
                payload = {
                    "kind": kwargs.get("judgment_kind"),
                    "summary": kwargs.get("judgment_summary"),
                    "source": kwargs.get("judgment_source") or "researcher",
                }
                result = confirm_judgment(project, question_id, payload)
                return ToolResult(json.dumps(result["question"], ensure_ascii=False, indent=2))
            if action == "propose_judgment":
                payload = {
                    "kind": kwargs.get("judgment_kind"),
                    "summary": kwargs.get("judgment_summary"),
                    "source": kwargs.get("judgment_source") or "deep_research",
                    "dossier_id": kwargs.get("dossier_id"),
                }
                result = set_proposal(project, question_id, payload)
                return ToolResult(json.dumps(result["question"], ensure_ascii=False, indent=2))
            if action == "add_link":
                result = add_link(project, question_id, {
                    "type": kwargs.get("link_type"),
                    "ref": kwargs.get("link_ref"),
                    "role": kwargs.get("link_role"),
                    "note": kwargs.get("link_note"),
                })
                return ToolResult(
                    f"{'已关联' if result.get('created') else '已存在关联'}："
                    f"{kwargs.get('link_type')}｜{kwargs.get('link_ref')}"
                )
            if action == "remove_link":
                result = remove_link(project, question_id, str(kwargs.get("link_id") or ""))
                return ToolResult(f"已移除关联：{result['question']['id']}")
            if action == "bind_current_chat":
                session_key = str(kwargs.get("session_key") or current_request_session_key() or "")
                if not session_key:
                    return ToolResult.error("当前没有可绑定的会话。")
                result = bind_chat(project, question_id, session_key)
                return ToolResult(f"已绑定会话：{session_key}\n问题：{result['question']['id']}")
        except MainlineError as exc:
            return ToolResult.error(exc.message)
        return ToolResult.error("未知 action。")
