"""Record a targeted review of an existing run (no new training)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from nanobot.agent.tools.base import Tool, ToolResult, tool_parameters
from nanobot.agent.tools.context import ToolContext

from research_ext.mainline import (
    MainlineError,
    add_link,
    record_review,
    update_question,
)
from research_ext.tools._common import resolve_project

_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "question_id": {"type": "string"},
        "experiment_id": {"type": "string"},
        "original_criterion": {"type": "string", "description": "The pre-agreed rule/metric threshold."},
        "actual_result": {"type": "string", "description": "What the run actually produced."},
        "observation": {"type": "string", "description": "What the targeted re-check observed, facts only."},
        "explanations": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Explanations still compatible with the evidence; label speculation.",
        },
        "next_step": {"type": "string"},
        "evidence": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Paths or locators of existing predictions, metrics, sample records or logs.",
        },
    },
    "required": ["question_id", "experiment_id", "original_criterion", "actual_result", "observation"],
    "additionalProperties": False,
}


@tool_parameters(_PARAMETERS)
class RecordReviewTool(Tool):
    """Persist a review of an existing run without running new training."""

    def __init__(self, agent_workspace: str | Path | None = None) -> None:
        self._agent_workspace = agent_workspace

    @classmethod
    def create(cls, ctx: ToolContext) -> Tool:
        return cls(agent_workspace=ctx.workspace)

    @property
    def name(self) -> str:
        return "record_review"

    @property
    def description(self) -> str:
        return (
            "Record a targeted review of an existing experiment when the minimal contrast was "
            "valid but did not reach the pre-agreed gain. Use existing predictions/metrics/"
            "logs only; do not train, resample or add a contrast here. Separate observed facts "
            "from explanations, and state the next step. The review is attached to the "
            "research question and experiment."
        )

    @property
    def read_only(self) -> bool:
        return False

    async def execute(self, **kwargs: Any) -> Any:
        project, error = resolve_project(self._agent_workspace)
        if error or project is None:
            return ToolResult.error(error or "无法确定当前课题目录。")
        question_id = str(kwargs.get("question_id") or "").strip()
        try:
            result = record_review(project, question_id, {
                "experiment_id": kwargs.get("experiment_id"),
                "original_criterion": kwargs.get("original_criterion"),
                "actual_result": kwargs.get("actual_result"),
                "observation": kwargs.get("observation"),
                "explanations": kwargs.get("explanations"),
                "next_step": kwargs.get("next_step"),
                "evidence": kwargs.get("evidence"),
            })
            review = result["review"]
            add_link(project, question_id, {
                "type": "review",
                "ref": review["id"],
                "role": "review",
                "note": review.get("next_step", ""),
            })
            update_question(project, question_id, {"stage": "review"})
            return ToolResult(
                f"已记录复核 {review['id']}｜运行 {review.get('experiment_id')}。\n"
                f"观察：{review.get('observation')}\n下一步：{review.get('next_step') or '（未填写）'}"
            )
        except MainlineError as exc:
            return ToolResult.error(exc.message)
