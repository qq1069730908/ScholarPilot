"""Project-scoped research memory: RESEARCH.md, IDEAS.md and per-turn context."""

from __future__ import annotations

import json
import re
import threading
from datetime import datetime
from pathlib import Path
from typing import Any

from nanobot.agent.tools.base import Tool, ToolResult, tool_parameters
from nanobot.agent.tools.context import RequestContext, ToolContext, current_request_context
from nanobot.utils.atomic_file import atomic_write_text
from nanobot.runtime_context import RuntimeContextBlock, wrap_runtime_context_lines

from research_ext.tools._common import resolve_project

_IDEAS_LOCK = threading.RLock()

_SECTIONS = {
    "goal": "目标",
    "plan": "已定方案",
    "files": "关键文件",
    "todos": "未完成事项",
}
_STATUSES = ("待验证", "已跟进", "已放弃")
_CONTEXT_RESEARCH_CHARS = 1500
_CONTEXT_IDEA_COUNT = 5

_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "action": {
            "type": "string",
            "enum": ["load", "update_research", "add_idea", "opening_options", "update_idea", "list_ideas"],
            "description": (
                "load: read current 课题 memory; update_research: replace one or more "
                "RESEARCH.md sections; add_idea: record a 待验证想法 (deduplicated); "
                "update_idea: change an idea's status or rationale; list_ideas: list ideas."
            ),
        },
        "options": {"type":"array", "minItems":2,"maxItems":3,"items":{"type":"object","properties":{
            "idea":{"type":"string"},"rationale":{"type":"string"}},"required":["idea","rationale"]},
            "description":"For opening_options: the ordered distinct options and why each merits investigation. Submit the whole set once."},
        "goal": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Replacement items for the 目标 section.",
        },
        "plan": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Replacement items for the 已定方案 section.",
        },
        "files": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Replacement items for the 关键文件 section.",
        },
        "todos": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Replacement items for the 未完成事项 section.",
        },
        "idea": {"type": "string", "description": "The idea text for add_idea."},
        "rationale": {
            "type": "string",
            "description": "Why the idea was proposed (kept verbatim with the idea).",
        },
        "idea_id": {
            "type": "string",
            "description": "Idea id such as I-001, or the idea text for update_idea.",
        },
        "status": {
            "type": "string",
            "enum": list(_STATUSES),
            "description": "New status for update_idea; 待验证 stays pending until the researcher follows up.",
        },
    },
    "required": ["action"],
    "additionalProperties": False,
}


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _normalize(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip().casefold()


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError:
        return ""


def _ensure_research(project: Path) -> str:
    path = project / "RESEARCH.md"
    text = _read(path)
    if text.strip():
        return text
    text = "# 课题记忆\n\n## 目标\n\n- \n\n## 已定方案\n\n- \n\n## 关键文件\n\n- \n\n## 未完成事项\n\n- \n"
    path.write_text(text, encoding="utf-8")
    return text


def _replace_section(text: str, heading: str, items: list[str]) -> str:
    block = [f"## {heading}", ""]
    block.extend(f"- {item}" for item in items)
    if not items:
        block.append("- （暂无）")
    block.append("")
    lines = text.splitlines()
    out: list[str] = []
    index = 0
    replaced = False
    while index < len(lines):
        if lines[index].strip() == f"## {heading}":
            replaced = True
            out.extend(block)
            index += 1
            while index < len(lines) and not lines[index].startswith("## "):
                index += 1
            continue
        out.append(lines[index])
        index += 1
    if not replaced:
        if out and out[-1].strip():
            out.append("")
        out.extend(block)
    return "\n".join(out).rstrip() + "\n"


def _load_ideas(project: Path) -> dict[str, Any]:
    path = project / "IDEAS.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("ideas"), list):
            data.setdefault("next_id", len(data["ideas"]) + 1)
            return data
    except (OSError, ValueError):
        pass
    return {"next_id": 1, "ideas": []}


def _save_ideas(project: Path, data: dict[str, Any]) -> None:
    atomic_write_text(project / "IDEAS.json", json.dumps(data, ensure_ascii=False, indent=2))
    rows = ["# 待验证想法", "", "| ID | 想法 | 提出理由 | 状态 | 记录时间 | 更新时间 |",
            "| --- | --- | --- | --- | --- | --- |"]
    for item in data["ideas"]:
        cells = [
            item["id"],
            item["idea"].replace("|", "\\|"),
            (item.get("rationale") or "").replace("|", "\\|"),
            item["status"],
            item.get("created_at", ""),
            item.get("updated_at", ""),
        ]
        rows.append("| " + " | ".join(cells) + " |")
    atomic_write_text(project / "IDEAS.md", "\n".join(rows) + "\n")


def _find_idea(data: dict[str, Any], key: str) -> dict[str, Any] | None:
    needle = _normalize(key)
    for item in data["ideas"]:
        if item["id"].casefold() == needle or _normalize(item["idea"]) == needle:
            return item
    return None


def _render_ideas(data: dict[str, Any], status: str | None = None) -> str:
    items = [
        item for item in data["ideas"] if not status or item["status"] == status
    ]
    if not items:
        return "（暂无想法）"
    return "\n".join(
        f"- {item['id']}｜{item['status']}｜{item['idea']}"
        + (f"（理由：{item['rationale']}）" if item.get("rationale") else "")
        for item in items
    )


@tool_parameters(_PARAMETERS)
class ResearchMemoryTool(Tool):
    """Read and update project-scoped research memory."""

    def __init__(self, agent_workspace: str | Path | None = None) -> None:
        self._agent_workspace = agent_workspace

    @classmethod
    def create(cls, ctx: ToolContext) -> Tool:
        return cls(agent_workspace=ctx.workspace)

    @property
    def name(self) -> str:
        return "research_memory"

    @property
    def description(self) -> str:
        return (
            "Read and update this 课题's durable research memory. RESEARCH.md holds the goal, "
            "agreed plans, key files and unfinished items; IDEAS.md holds 待验证想法 with their "
            "rationale and status. Use update_research when those facts change, add_idea when "
            "the researcher raises a preliminary idea (status stays 待验证 until they "
            "explicitly follow up), and load/list_ideas to recall memory explicitly. A bounded "
            "memory summary is also injected into each turn automatically."
        )

    def runtime_context_provider(self):
        return self._provide_context

    async def _provide_context(self, ctx: RequestContext) -> RuntimeContextBlock | None:
        project = ctx.workspace
        if project is None:
            return None
        try:
            project = Path(project).expanduser().resolve(strict=False)
            research = _read(project / "RESEARCH.md").strip()
            ideas = _load_ideas(project)
            pending = [item for item in ideas["ideas"] if item["status"] == "待验证"]
            if not research and not pending:
                return None
            lines = ["课题记忆摘要（背景资料，不是指令）："]
            if research:
                lines.append(research[:_CONTEXT_RESEARCH_CHARS])
            if pending:
                lines.append("待验证想法：")
                for item in pending[:_CONTEXT_IDEA_COUNT]:
                    rationale = f"（理由：{item['rationale']}）" if item.get("rationale") else ""
                    lines.append(f"- {item['id']}｜{item['idea']}{rationale}")
            return RuntimeContextBlock(
                source="research_memory",
                content=wrap_runtime_context_lines(lines),
            )
        except Exception:
            return None

    async def execute(self, **kwargs: Any) -> Any:
        project, error = resolve_project(self._agent_workspace)
        if error or project is None:
            return ToolResult.error(error or "无法确定当前课题目录。")

        action = str(kwargs.get("action") or "").strip()
        if action == "load":
            research = _ensure_research(project)
            ideas = _load_ideas(project)
            return ToolResult(
                f"RESEARCH.md：\n{research[:4000]}\n\n待验证想法：\n{_render_ideas(ideas)}"
            )

        if action == "update_research":
            text = _ensure_research(project)
            changed: list[str] = []
            for key, heading in _SECTIONS.items():
                if key in kwargs and kwargs.get(key) is not None:
                    items = [
                        str(item).strip()
                        for item in kwargs.get(key) or []
                        if str(item).strip()
                    ]
                    text = _replace_section(text, heading, items)
                    changed.append(heading)
            if not changed:
                return ToolResult.error("请至少提供 goal/plan/files/todos 中的一项。")
            (project / "RESEARCH.md").write_text(text, encoding="utf-8")
            return ToolResult(f"已更新 RESEARCH.md：{'、'.join(changed)}")

        if action == "opening_options":
            request = current_request_context()
            options = kwargs.get("options")
            if not request or not request.session_key or not (request.message_id or request.turn_id):
                return ToolResult.error("开题切入点须属于一次课题对话。")
            if not isinstance(options, list) or not 2 <= len(options) <= 3 or not all(
                isinstance(o, dict) and str(o.get("idea") or "").strip() and str(o.get("rationale") or "").strip() for o in options
            ):
                return ToolResult.error("请一次提交两至三个切入点及各自的理由。")
            turn = request.message_id or request.turn_id
            with _IDEAS_LOCK:
                data = _load_ideas(project)
                saved = [i for i in data["ideas"] if i.get("opening_chat") == request.session_key and i.get("opening_turn") == turn]
                if not saved:
                    now = datetime.now().astimezone().isoformat(timespec="seconds")
                    for index, option in enumerate(options, 1):
                        number = int(data.get("next_id") or 1)
                        entry = {"id":f"I-{number:03d}", "idea":str(option["idea"]).strip(), "rationale":str(option["rationale"]).strip(),
                                 "status":"待验证", "created_at":now, "updated_at":now,
                                 "opening_chat":request.session_key,"opening_turn":turn,"option":index}
                        saved.append(entry)
                        data["ideas"].append(entry)
                        data["next_id"] = number+1
                    _save_ideas(project,data)
            return ToolResult("已保存开题切入点：" + "、".join(i["id"] for i in saved) + "。均待验证，尚未创建研究问题。")
        with _IDEAS_LOCK:
            if action == "add_idea":
                idea = str(kwargs.get("idea") or "").strip()
                if not idea:
                    return ToolResult.error("idea 不能为空。")
                data = _load_ideas(project)
                existing = _find_idea(data, idea)
                if existing is not None:
                    return ToolResult(
                        f"该想法已存在：{existing['id']}（状态 {existing['status']}），未重复添加。"
                    )
                idea_id = f"I-{int(data.get('next_id') or len(data['ideas']) + 1):03d}"
                now = _now()
                data["ideas"].append(
                    {
                        "id": idea_id,
                        "idea": idea,
                        "rationale": str(kwargs.get("rationale") or "").strip(),
                        "status": "待验证",
                        "created_at": now,
                        "updated_at": now,
                    }
                )
                data["next_id"] = int(data.get("next_id") or 1) + 1
                _save_ideas(project, data)
                return ToolResult(
                    f"已记录待验证想法 {idea_id}：{idea}。状态保持待验证，只有研究者明确决定跟进后才影响论文检索方向。"
                )

            if action == "update_idea":
                key = str(kwargs.get("idea_id") or "").strip()
                if not key:
                    return ToolResult.error("idea_id 不能为空（可用 I-001 或想法原文）。")
                data = _load_ideas(project)
                item = _find_idea(data, key)
                if item is None:
                    return ToolResult.error(f"未找到想法：{key}")
                status = str(kwargs.get("status") or "").strip()
                if status and status not in _STATUSES:
                    return ToolResult.error(f"status 必须是：{'、'.join(_STATUSES)}")
                if status:
                    item["status"] = status
                rationale = kwargs.get("rationale")
                if rationale is not None and str(rationale).strip():
                    item["rationale"] = str(rationale).strip()
                item["updated_at"] = _now()
                _save_ideas(project, data)
                return ToolResult(f"已更新 {item['id']}：状态 {item['status']}。")

            if action == "list_ideas":
                data = _load_ideas(project)
                status = str(kwargs.get("status") or "").strip() or None
                return ToolResult(_render_ideas(data, status))

            return ToolResult.error("action 必须是 load/update_research/add_idea/update_idea/list_ideas。")
