"""Save or update a named personal skill in the agent workspace."""

from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path
from typing import Any

from nanobot.agent.tools.base import Tool, ToolResult, tool_parameters
from nanobot.agent.tools.context import ToolContext

_NAME_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
_MAX_DESCRIPTION = 200

_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "name": {
            "type": "string",
            "description": "Skill id in kebab-case, e.g. 'experiment-review'. Stored at skills/<name>/SKILL.md.",
        },
        "description": {
            "type": "string",
            "description": (
                "When to use this skill (frontmatter description, max 200 chars). Write it as a "
                "trigger, not a summary of the example that produced it."
            ),
        },
        "body": {
            "type": "string",
            "description": (
                "Markdown instructions for the reusable workflow. Write steps in terms of the "
                "current task's inputs; do not hard-code numbers or files from the example run."
            ),
        },
        "change_note": {
            "type": "string",
            "description": "Why this skill is created or revised; appended to HISTORY.md.",
        },
    },
    "required": ["name", "description", "body"],
    "additionalProperties": False,
}


def _strip_frontmatter(body: str) -> str:
    text = body.strip()
    if not text.startswith("---"):
        return text
    end = text.find("\n---", 3)
    if end < 0:
        return text
    return text[end + 4 :].lstrip("\n")


def _strip_duplicate_title(body: str, name: str) -> str:
    lines = body.splitlines()
    if lines and lines[0].startswith("# ") and name.lower() in lines[0].lower():
        return "\n".join(lines[1:]).lstrip("\n")
    return body


@tool_parameters(_PARAMETERS)
class SaveSkillTool(Tool):
    """Create or update a personal skill."""

    def __init__(self, agent_workspace: str | Path | None = None) -> None:
        self._agent_workspace = agent_workspace

    @classmethod
    def create(cls, ctx: ToolContext) -> Tool:
        return cls(agent_workspace=ctx.workspace)

    @property
    def name(self) -> str:
        return "save_skill"

    @property
    def description(self) -> str:
        return (
            "Create or update a named personal skill in the agent workspace "
            "(skills/<name>/SKILL.md). Use it when the researcher asks to save a proven "
            "workflow for reuse, or to change a saved skill's steps. The description should "
            "state when to use the skill; the body should use the current task's inputs rather "
            "than the example's values. Changes are recorded in HISTORY.md."
        )

    async def execute(self, **kwargs: Any) -> Any:
        name = str(kwargs.get("name") or "").strip()
        description = str(kwargs.get("description") or "").strip()
        body = _strip_duplicate_title(_strip_frontmatter(str(kwargs.get("body") or "")), name)
        note = str(kwargs.get("change_note") or "").strip()

        if not _NAME_RE.match(name):
            return ToolResult.error("name 必须是 kebab-case（小写字母、数字、连字符）。")
        if not description:
            return ToolResult.error("description 不能为空：请写清何时使用该技能。")
        if len(description) > _MAX_DESCRIPTION:
            return ToolResult.error(f"description 超过 {_MAX_DESCRIPTION} 字符。")
        if not body:
            return ToolResult.error("body 不能为空：请写入可复用的步骤。")
        if self._agent_workspace is None:
            return ToolResult.error("无法确定 agent workspace。")

        workspace = Path(self._agent_workspace).expanduser().resolve(strict=False)
        skill_dir = workspace / "skills" / name
        skill_dir.mkdir(parents=True, exist_ok=True)
        skill_path = skill_dir / "SKILL.md"
        existed = skill_path.is_file()

        skill_path.write_text(
            f"---\nname: {name}\ndescription: {description}\n---\n\n"
            f"# {name}\n\n{body.strip()}\n",
            encoding="utf-8",
        )

        now = datetime.now().astimezone().isoformat(timespec="seconds")
        history_path = skill_dir / "HISTORY.md"
        if not history_path.is_file():
            history_path.write_text("# 技能变更记录\n\n", encoding="utf-8")
        with history_path.open("a", encoding="utf-8") as handle:
            action = "更新" if existed else "新建"
            handle.write(f"- {now}：{action}技能" + (f"——{note}" if note else "") + "\n")

        return ToolResult(
            f"技能已{'更新' if existed else '保存'}：{skill_path}\n"
            "该技能会在后续回合注入；调用时把当前任务的输入代入步骤，"
            "不要复用示例中的数据、路径或数值。"
        )
