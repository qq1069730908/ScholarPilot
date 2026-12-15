"""Record a completed minimal contrast and whether it is valid for judgment."""

from __future__ import annotations

import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from nanobot.agent.tools.base import Tool, ToolResult, tool_parameters
from nanobot.agent.tools.context import ToolContext

from research_ext.mainline import MainlineError, _atomic_write, _LOCK, add_link, update_question, question_detail
from research_ext.run_evidence import assess_run, read_object
from research_ext.tools._common import resolve_project

_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "experiment_id": {
            "type": "string",
            "description": "Experiment id under experiments/, e.g. EXP-20261104-minimal-contrast.",
        },
        "question_id": {"type": "string", "description": "RQ id this run belongs to."},
        "groups": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "probability_column": {"type":"string","description":"Positive-class probability column for binary ROC-AUC."},
                    "prediction_column": {"type": "string", "description": "Column in the per-row predictions for this group."},
                    "status": {"type": "string", "enum": ["completed", "failed", "partial"]},
                    "metrics": {"type": "object"},
                    "artifacts": {"type": "array", "items": {"type": "string"}},
                    "note": {"type": "string"},
                },
                "required": ["name", "status"],
            },
        },
        "conclusion": {"type": "string", "description": "What the result means for the question; facts only."},
        "notes": {"type": "string"},
        "data_label": {"type":"string","description":"Original dataset label column; defaults to label."},
        "label_column": {"type":"string","description":"True label column in predictions; defaults to label_true."},
        "data_path": {"type": "string", "description": "Project-relative labeled data CSV."},
        "prediction_file": {"type": "string", "description": "Run-relative CSV with row_id, label_true and a prediction column per group."},
    },
    "required": ["experiment_id", "groups", "conclusion"],
    "additionalProperties": False,
}


@tool_parameters(_PARAMETERS)
class RecordExperimentResultTool(Tool):
    """Write results/run.json and mark whether the contrast is usable."""

    def __init__(self, agent_workspace: str | Path | None = None) -> None:
        self._agent_workspace = agent_workspace

    @classmethod
    def create(cls, ctx: ToolContext) -> Tool:
        return cls(agent_workspace=ctx.workspace)

    @property
    def name(self) -> str:
        return "record_experiment_result"

    @property
    def description(self) -> str:
        return (
            "Record even a partial attempt. Supply approved group IDs and prediction_column for each. "
            "Verification checks the frozen plan, split, original labels, predictions, scripts, logs, and figure."
        )

    @property
    def read_only(self) -> bool:
        return False

    async def execute(self, **kwargs: Any) -> Any:
        project, error = resolve_project(self._agent_workspace)
        if error or project is None:
            return ToolResult.error(error or "无法确定当前课题目录。")
        experiment_id = str(kwargs.get("experiment_id") or "").strip()
        exp_dir = project / "experiments" / experiment_id
        if not experiment_id or not exp_dir.is_dir() or exp_dir.parent != (project / "experiments"):
            return ToolResult.error("实验目录不存在。")
        groups = kwargs.get("groups")
        if not isinstance(groups, list) or not groups:
            return ToolResult.error("需要至少一组尝试记录。")
        normalized_groups: list[dict[str, Any]] = []
        for group in groups[:12]:
            if not isinstance(group, dict):
                continue
            name = str(group.get("name") or "").strip()
            status = str(group.get("status") or "").strip()
            if not name or status not in {"completed", "failed", "partial"}:
                return ToolResult.error("每组必须有 name 和有效 status。")
            normalized_groups.append({
                "name": name,
                "probability_column": group.get("probability_column", ""),
                "prediction_column": group.get("prediction_column", ""),
                "status": status,
                "metrics": group.get("metrics") if isinstance(group.get("metrics"), dict) else {},
                "artifacts": [str(item) for item in group.get("artifacts", []) if str(item).strip()],
                "note": str(group.get("note") or "").strip(),
            })
        if not normalized_groups:
            return ToolResult.error("没有可记录的组。")
        manifest = read_object(exp_dir / "manifest.json")
        question_id = manifest.get("question_id") or ""
        if kwargs.get("question_id") and kwargs["question_id"] != question_id:
            return ToolResult.error("问题编号与运行清单不一致。")
        if question_id:
            try:
                question_detail(project, question_id)
            except MainlineError as exc:
                return ToolResult.error(exc.message)
        run = {
            "experiment_id": experiment_id, "question_id": question_id,
            "recorded_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "groups": normalized_groups,
            "status": "complete" if all(g["status"] == "completed" for g in normalized_groups) else "partial",
            "conclusion": str(kwargs.get("conclusion") or ""),
            "data_path": kwargs.get("data_path") or "",
            "data_label": kwargs.get("data_label") or "label",
            "label_column": kwargs.get("label_column") or "label_true",
            "prediction_file": kwargs.get("prediction_file") or "",
            "notes": str(kwargs.get("notes") or ""),
            "split_check": read_object(exp_dir / "results/split_check.json"),
            "plan": {k: manifest.get(k) for k in ("design_version", "design_hash", "design_snapshot")},
        }
        with _LOCK:
            finding = assess_run(exp_dir, run)
            run.update(finding)
            latest = exp_dir / "results/run.json"
            if latest.is_file() and not list((exp_dir/"results/attempts").glob("run-*.json")):
                historical = read_object(latest)
                if historical:
                    _atomic_write(exp_dir/"results/attempts/run-legacy.json", historical)
            _atomic_write(exp_dir / "results/attempts" / f"run-{uuid.uuid4().hex}.json", run)
            _atomic_write(exp_dir / "results/run.json", run)
            if question_id:
                add_link(project, question_id, {"type": "experiment", "ref": experiment_id, "role": "run"})
                update_question(project, question_id, {"stage": "run", "last_position":
                    finding["verified_comparison"] or "；".join(finding["limitations"][:2])})
        return ToolResult(("已核对方案内比较：" if finding["valid_for_judgment"] else "不可用于判断：")
                          + experiment_id + " " + finding["verified_comparison"] + " "
                          + " ".join(finding["limitations"]) + " 记录：results/run.json")
