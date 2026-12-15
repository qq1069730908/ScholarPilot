"""Read and change model-analysis consent for the current 课题."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from nanobot.agent.tools.base import Tool, ToolResult, tool_parameters
from nanobot.agent.tools.context import ToolContext

from research_ext.consent import (
    consent_file_for_workspace,
    grant,
    grants_for_project,
    load_consent,
    revoke,
)
from research_ext.tools._common import resolve_project

_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "action": {
            "type": "string",
            "enum": ["status", "grant", "revoke", "list"],
            "description": "status: grants for this 课题; grant/revoke: change one provider; list: all.",
        },
        "provider": {
            "type": "string",
            "description": "Provider name such as 'deepseek'; required for grant and revoke.",
        },
    },
    "required": ["action"],
    "additionalProperties": False,
}


@tool_parameters(_PARAMETERS)
class ResearchConsentTool(Tool):
    def __init__(self, agent_workspace: str | Path | None = None) -> None:
        self._agent_workspace = agent_workspace

    @classmethod
    def create(cls, ctx: ToolContext) -> Tool:
        return cls(agent_workspace=ctx.workspace)

    @property
    def name(self) -> str:
        return "research_consent"

    @property
    def description(self) -> str:
        return (
            "Inspect or change the model-analysis consent for the current 课题. Consent is "
            "per (课题资料目录 × provider): without a grant, project content read by tools is "
            "hidden before it reaches the model. Only call grant after the researcher "
            "explicitly agrees to let that provider analyze this 课题's files; call revoke to "
            "withdraw it. Switching to another provider requires a new grant."
        )

    async def execute(self, **kwargs: Any) -> Any:
        action = str(kwargs.get("action") or "").strip()
        provider = str(kwargs.get("provider") or "").strip()
        if self._agent_workspace is None:
            return ToolResult.error("无法确定 agent workspace。")
        consent_path = consent_file_for_workspace(self._agent_workspace)

        if action == "list":
            data = load_consent(consent_path)
            if not data["projects"]:
                return ToolResult("还没有任何授权记录。")
            lines = [f"授权文件：{consent_path}"]
            for project, providers in data["projects"].items():
                if not isinstance(providers, dict):
                    continue
                names = [name for name, value in providers.items() if isinstance(value, dict)]
                lines.append(f"- {project}：{', '.join(names) if names else '无'}")
            return ToolResult("\n".join(lines))

        project, error = resolve_project(self._agent_workspace)
        if error or project is None:
            return ToolResult.error(error or "无法确定当前课题目录。")

        if action == "status":
            grants = grants_for_project(consent_path, project)
            lines = [f"课题：{project}", f"授权文件：{consent_path}"]
            if not grants:
                lines.append("当前课题还没有任何服务商授权；读取课题目录内容会被隐藏。")
            else:
                for name, value in grants.items():
                    granted_at = value.get("grantedAt", "") if isinstance(value, dict) else ""
                    lines.append(f"- {name}：已授权分析片段（{granted_at}）")
            return ToolResult("\n".join(lines))

        if not provider:
            return ToolResult.error("grant/revoke 需要 provider（例如 deepseek）。")

        if action == "grant":
            entry = grant(consent_path, project, provider)
            return ToolResult(
                f"已授权 {provider} 分析课题「{project.name}」的目录内容（{entry['grantedAt']}）。"
                "现在可以重新读取之前被隐藏的文件。"
            )

        if action == "revoke":
            removed = revoke(consent_path, project, provider)
            return ToolResult(
                f"已撤销 {provider} 对课题「{project.name}」的授权。"
                if removed
                else f"没有找到 {provider} 对该课题的授权。"
            )

        return ToolResult.error("action 必须是 status/grant/revoke/list。")
