"""Agent access to the same figure jobs used by embedded panels."""
from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path
from typing import Any

from nanobot.agent.tools.base import Tool, ToolResult, tool_parameters
from nanobot.agent.tools.context import ToolContext, current_request_context
from nanobot.security.workspace_access import current_tool_workspace

from research_ext.figures.models import FigureError, FigureScope
from research_ext.figures.service import registered_service


@tool_parameters({"type": "object", "properties": {
    "action": {"type": "string", "enum": ["capabilities", "search", "create", "revise", "read", "list", "cancel"]},
    "mode": {"type": "string", "enum": ["svg", "bitmap"], "description": "The mode explicitly chosen by the user; never infer it."},
    "request_id": {"type": "string"}, "instruction": {"type": "string"}, "query": {"type": "string"},
    "figure_id": {"type": "string"}, "base_version_id": {"type": "string"},
    "reference_ids": {"type": "array", "items": {"type": "string"}},
    "aspect_ratio": {"type": "string"}, "wait_seconds": {"type": "integer", "minimum": 0, "maximum": 30}},
    "required": ["action"], "additionalProperties": False})
class ResearchFigureTool(Tool):
    def __init__(self, agent_workspace: str | Path):
        self.agent_workspace = Path(agent_workspace)

    @classmethod
    def create(cls, ctx: ToolContext) -> ResearchFigureTool:
        return cls(ctx.workspace)

    @property
    def name(self) -> str:
        return "research_figure"

    @property
    def description(self) -> str:
        return ("Search the local paper-figure reference gallery and create or revise persistent reference-grounded figures. "
                "The user must explicitly choose SVG/vector or bitmap; ask once if absent, never silently switch modes. "
                "Use capabilities first. create/revise return a durable job; read with wait_seconds=20 until terminal. "
                "Preserve request_id when retrying the same request. Finished artifacts belong to this conversation's figure panel. "
                "Use the user's description for direct drawing. Use the figure panel to select and extract a PDF. "
                "References are layout examples, never scientific evidence. Never invent results.")

    @property
    def read_only(self) -> bool:
        return False

    async def execute(self, **kwargs: Any) -> str:
        service = registered_service(self.agent_workspace)
        context = current_request_context()
        workspace = current_tool_workspace(self.agent_workspace).project_path
        if service is None or context is None or not context.session_key or workspace is None:
            return ToolResult.error("请在科研工作台的对话中使用绘图功能。")
        scope = FigureScope(Path(workspace).resolve(), context.session_key)
        action = kwargs.get("action")
        try:
            if action == "capabilities":
                result = await service.capabilities(scope)
            elif action == "search":
                result = await asyncio.to_thread(service.gallery.search, str(kwargs.get("query", "")), limit=12)
            elif action in {"create", "revise"}:
                chosen = context.metadata.get("figure_mode")
                user_text = context.original_user_text or ""
                if chosen not in {"svg", "bitmap"}:
                    vector = bool(re.search(r"\bsvg\b|矢量|可编辑", user_text, re.IGNORECASE))
                    bitmap = bool(re.search(r"位图|点阵|\bbitmap\b|\bpng\b", user_text, re.IGNORECASE))
                    chosen = "svg" if vector and not bitmap else "bitmap" if bitmap and not vector else None
                if action == "revise" and chosen is None:
                    current = await service.read(scope, str(kwargs.get("figure_id", "")))
                    version = next((v for v in current["versions"] if v["id"] == kwargs.get("base_version_id")), None)
                    chosen = version["mode"] if version else None
                if chosen is None or kwargs.get("mode") != chosen:
                    raise FigureError(400, "MODE_REQUIRED", "请用户明确选择 SVG（可编辑矢量）或位图，之后按该选择执行。")
                result = await service.submit(scope, kwargs, interactive=False)
            elif action == "read":
                figure_id = str(kwargs.get("figure_id", ""))
                seconds = kwargs.get("wait_seconds", 0)
                if not isinstance(seconds, int) or isinstance(seconds, bool) or not 0 <= seconds <= 30:
                    raise FigureError(400, "INVALID_REQUEST", "wait_seconds 必须为 0 到 30 的整数。")
                result = await service.wait(scope, figure_id, seconds)
            elif action == "list":
                result = await service.list(scope)
            elif action == "cancel":
                result = await service.cancel(scope, str(kwargs.get("figure_id", "")))
            else:
                raise FigureError(400, "INVALID_REQUEST", "未知绘图操作。")
            return ToolResult(json.dumps(result, ensure_ascii=False))
        except FigureError as exc:
            return ToolResult.error(json.dumps(exc.payload(), ensure_ascii=False))
