"""Persist and revise an experiment design inside the current 课题 (project)."""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any

from nanobot.agent.tools.base import Tool, ToolResult, tool_parameters
from nanobot.agent.tools.context import ToolContext

from research_ext.mainline import MainlineError, question_detail, update_question
from research_ext.tools._common import resolve_project, sanitize_slug

_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "slug": {
            "type": "string",
            "description": "Short plan id used for plans/<slug>.md, e.g. 'half-labels'.",
        },
        "question": {"type": "string", "description": "The research question this plan answers."},
        "hypothesis": {"type": "string", "description": "The testable hypothesis."},
        "comparison": {
            "type": "string",
            "description": "Which condition/group the result is compared against (control or baseline).",
        },
        "required_groups": {"type": "array", "items": {"type": "string"}, "description": "Distinct group identifiers approved in the plan; use the same identifiers in run results."},
        "held_constant": {
            "type": "string",
            "description": "Conditions held identical across groups so the comparison is valid.",
        },
        "steps": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Ordered execution steps.",
        },
        "metrics": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Observed metrics used to judge the hypothesis, with definitions.",
        },
        "falsification": {
            "type": "string",
            "description": "What result would make the hypothesis untenable (decision rule).",
        },
        "status": {
            "type": "string",
            "enum": ["draft", "approved"],
            "description": "Plan status; use approved after the researcher accepts it.",
        },
        "change_note": {
            "type": "string",
            "description": "Why this revision was made; appended to the change log.",
        },
        "question_id": {
            "type": "string",
            "description": "Optional research question id (RQ-001) this plan answers.",
        },
        "evidence_refs": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Paper ids or dossier evidence refs that justify this design.",
        },
        "input_mapping": {
            "type": "array",
            "items": {"type": "string"},
            "description": "How paper/method conditions map to local fields, e.g. 'per-class samples -> label column'.",
        },
    },
    "required": [
        "slug",
        "question",
        "hypothesis",
        "comparison",
        "held_constant",
        "steps",
        "metrics",
        "falsification",
    ],
    "additionalProperties": False,
}

_FIELDS = (
    "question",
    "hypothesis",
    "comparison",
    "required_groups",
    "held_constant",
    "steps",
    "metrics",
    "falsification",
    "status",
    "question_id",
    "evidence_refs",
    "input_mapping",
)


def _render(plan: dict[str, Any]) -> str:
    steps = "\n".join(f"{i}. {item}" for i, item in enumerate(plan["steps"], 1))
    metrics = "\n".join(f"- {item}" for item in plan["metrics"])
    history = "\n".join(
        f"- {entry['at']}：{entry['note']}"
        + (f"（变更：{', '.join(entry['changed'])}）" if entry.get("changed") else "")
        for entry in plan.get("history", [])
    )
    return (
        f"# 实验方案：{plan['slug']}\n\n"
        f"- 状态：{plan['status']}\n"
        f"- 版本：{plan['version']}\n"
        f"- 更新时间：{plan['updated_at']}\n\n"
        f"## 研究问题\n\n{plan['question']}\n\n"
        f"## 假设\n\n{plan['hypothesis']}\n\n"
        "## 对照与保持一致的条件\n\n"
        f"- 比较对象：{plan['comparison']}\n"
        f"- 必需对照组：{'、'.join(plan.get('required_groups', [])) or plan['comparison']}\n"
        f"- 保持一致：{plan['held_constant']}\n\n"
        f"## 执行步骤\n\n{steps}\n\n"
        f"## 观察指标\n\n{metrics}\n\n"
        "## 判定条件（什么结果使假设站不住）\n\n"
        f"{plan['falsification']}\n\n"
        f"## 变更记录\n\n{history}\n"
    )


@tool_parameters(_PARAMETERS)
class SaveResearchPlanTool(Tool):
    """Create or revise an experiment plan file."""

    def __init__(self, agent_workspace: str | Path | None = None) -> None:
        self._agent_workspace = agent_workspace

    @classmethod
    def create(cls, ctx: ToolContext) -> Tool:
        return cls(agent_workspace=ctx.workspace)

    @property
    def name(self) -> str:
        return "save_research_plan"

    @property
    def description(self) -> str:
        return (
            "Create or revise the agreed experiment design for the current 课题. Use it when "
            "a research question and a recommended verification plan are settled, and again "
            "whenever the researcher changes a condition, metric or decision rule. Writes "
            "plans/<slug>.md plus a JSON sidecar with version history. Always include the "
            "comparison group, conditions held constant, execution steps, metrics and the "
            "falsification rule."
        )

    async def execute(self, **kwargs: Any) -> Any:
        project, error = resolve_project(self._agent_workspace)
        if error or project is None:
            return ToolResult.error(error or "无法确定当前课题目录。")

        slug = sanitize_slug(str(kwargs.get("slug") or ""), default="plan")
        steps = [str(item).strip() for item in kwargs.get("steps") or [] if str(item).strip()]
        metrics = [str(item).strip() for item in kwargs.get("metrics") or [] if str(item).strip()]
        evidence_refs = [str(item).strip() for item in kwargs.get("evidence_refs") or [] if str(item).strip()]
        input_mapping = [str(item).strip() for item in kwargs.get("input_mapping") or [] if str(item).strip()]
        if not steps or not metrics:
            return ToolResult.error("steps 与 metrics 不能为空：方案必须包含执行步骤和观察指标。")

        question_id = str(kwargs.get("question_id") or "").strip()
        if question_id:
            try:
                question_detail(project, question_id)
            except MainlineError as exc:
                return ToolResult.error(exc.message)
        plans_dir = project / "plans"
        plans_dir.mkdir(parents=True, exist_ok=True)
        plan_path = plans_dir / f"{slug}.md"
        meta_path = plans_dir / f"{slug}.json"

        now = datetime.now().astimezone().isoformat(timespec="seconds")
        previous: dict[str, Any] = {}
        if meta_path.is_file():
            try:
                previous = json.loads(meta_path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                previous = {}

        current = {
            "slug": slug,
            "question": str(kwargs.get("question") or "").strip(),
            "hypothesis": str(kwargs.get("hypothesis") or "").strip(),
            "required_groups": kwargs.get("required_groups", previous.get("required_groups", [])),
            "comparison": str(kwargs.get("comparison") or "").strip(),
            "held_constant": str(kwargs.get("held_constant") or "").strip(),
            "steps": steps,
            "metrics": metrics,
            "falsification": str(kwargs.get("falsification") or "").strip(),
            "status": str(kwargs.get("status") or "draft").strip(),
            "question_id": str(kwargs.get("question_id") or "").strip(),
            "evidence_refs": evidence_refs,
            "input_mapping": input_mapping,
            "updated_at": now,
            "version": int(previous.get("version") or 0) + 1,
            "created_at": previous.get("created_at") or now,
            "history": list(previous.get("history") or []),
        }

        changed = [field for field in _FIELDS if previous.get(field) != current.get(field)]
        note = str(kwargs.get("change_note") or "").strip() or (
            "初始方案" if not previous else "更新方案"
        )
        current["history"].append(
            {"at": now, "note": note, "changed": changed if previous else []}
        )

        meta_path.write_text(
            json.dumps(current, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        plan_path.write_text(_render(current), encoding="utf-8")

        if question_id:
            progress = "已批准" if current["status"] == "approved" else "待研究者确认"
            update_question(project, question_id, {"stage": "design",
                "last_position": f"方案 {slug} 第 {current['version']} 版{progress}。"})
        lines = [
            f"方案已{'更新' if previous else '保存'}：{plan_path}",
            f"版本 {current['version']}，状态 {current['status']}",
        ]
        if changed:
            lines.append("本次变更字段：" + "、".join(changed))
        lines.append("执行时请把该方案路径传给 open_experiment 的 design 参数。")
        return ToolResult("\n".join(lines))
