"""Shared helpers for research tools."""

from __future__ import annotations

import re
from pathlib import Path

from nanobot.security.workspace_access import current_tool_workspace

_INVALID_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def sanitize_slug(raw: str, default: str = "experiment") -> str:
    slug = _INVALID_CHARS.sub("-", (raw or "").strip())
    slug = re.sub(r"-+", "-", slug).strip("- .")
    return slug[:40] or default


def resolve_project(agent_workspace: str | Path | None) -> tuple[Path | None, str | None]:
    """Return the current 课题目录 plus an error message when unavailable."""
    workspace = current_tool_workspace(agent_workspace)
    project = workspace.project_path
    if project is None:
        return None, "无法确定当前课题目录。请先在工作台选择或创建一个课题（project）。"
    project = Path(project).expanduser().resolve(strict=False)
    if not project.is_dir():
        return None, f"当前课题目录不存在：{project}"
    return project, None
