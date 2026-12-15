"""Persist a versioned deep-research dossier for one research question."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

from nanobot.agent.tools.base import Tool, ToolResult, tool_parameters
from nanobot.agent.tools.context import ToolContext

from research_ext.mainline import (
    MainlineError,
    list_dossiers,
    read_dossier,
    save_dossier,
)
from research_ext.tools._common import resolve_project

_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "action": {
            "type": "string",
            "enum": ["save", "list", "read"],
            "description": "save writes a new dossier version; list/read inspect versions.",
        },
        "question_id": {"type": "string", "description": "RQ id, e.g. RQ-001."},
        "dossier_id": {"type": "string", "description": "RD id for read."},
        "dossier": {
            "type": "object",
            "description": (
                "For save: {queries, seeds, sources, comparisons, contradictions, verdict, "
                "next_checks, last_position, comparison_scope, change_reason}. Copy comparison_scope from question detail. Use source_id, page (1-based), quote (verbatim) in comparisons. Each revision needs a scientific change_reason. Every source needs a stable id; comparisons/"
                "contradictions should reference those ids and include page/quote evidence."
            ),
        },
        "model": {"type": "string", "description": "Optional model label."},
    },
    "required": ["action", "question_id"],
    "additionalProperties": False,
}


@tool_parameters(_PARAMETERS)
class ResearchDossierTool(Tool):
    """Write a versioned research dossier under one question."""

    def __init__(self, agent_workspace: str | Path | None = None) -> None:
        self._agent_workspace = agent_workspace

    @classmethod
    def create(cls, ctx: ToolContext) -> Tool:
        return cls(agent_workspace=ctx.workspace)

    @property
    def name(self) -> str:
        return "research_dossier"

    @property
    def description(self) -> str:
        return (
            "Save a deep-research dossier version for a research question. Use "
            "literature_search first, record the actual query/source history, distinguish "
            "full_text from abstract_only, compare the closest works on object/method/data "
            "budget/controls/metrics, actively include contradicting evidence, and state "
            "the verdict (worth_continuing/needs_reframing/cannot_judge) with conditions "
            "and unknowns. Never invent a source, quote or numeric result."
        )

    @property
    def read_only(self) -> bool:
        return False

    async def execute(self, **kwargs: Any) -> Any:
        return await asyncio.to_thread(self._execute, kwargs)

    def _execute(self, kwargs: dict[str, Any]) -> Any:
        project, error = resolve_project(self._agent_workspace)
        if error or project is None:
            return ToolResult.error(error or "无法确定当前课题目录。")
        question_id = str(kwargs.get("question_id") or "").strip()
        action = str(kwargs.get("action") or "")
        try:
            if action == "save":
                dossier = kwargs.get("dossier")
                if not isinstance(dossier, dict):
                    return ToolResult.error("dossier 必须是对象。")
                result = save_dossier(
                    project,
                    question_id,
                    dossier,
                    model=str(kwargs.get("model") or "agent"),
                )
                data = result["dossier"]
                return ToolResult(
                    f"已保存研究档案 {data['id']}（第 {data['number']} 版）。\n"
                    f"判断：{json.dumps(data.get('verdict'), ensure_ascii=False)}\n"
                    f"来源 {len(data.get('sources', []))} 条；变化：{json.dumps(data.get('changes'), ensure_ascii=False)}"
                )
            if action == "list":
                rows = list_dossiers(project, question_id)
                if not rows:
                    return ToolResult("这个研究问题还没有研究档案。")
                return ToolResult("\n".join(
                    f"- {item['id']}｜第 {item['number']} 版｜{item['created_at']}｜"
                    f"判断 {(item.get('verdict') or {}).get('kind', 'unknown')}｜"
                    f"来源 {item.get('source_count', 0)}｜查询 {item.get('query_count', 0)}"
                    for item in rows
                ))
            if action == "read":
                dossier_id = str(kwargs.get("dossier_id") or "").strip()
                if not dossier_id:
                    return ToolResult.error("dossier_id 不能为空。")
                return ToolResult(json.dumps(read_dossier(project, question_id, dossier_id), ensure_ascii=False, indent=2))
        except MainlineError as exc:
            return ToolResult.error(exc.message)
        return ToolResult.error("未知 action。")
