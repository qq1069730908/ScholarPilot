"""Inspect experiment runs and diff two runs inside the current 课题 (project)."""

from __future__ import annotations

import difflib
import json
from pathlib import Path
from typing import Any

from nanobot.agent.tools.base import Tool, ToolResult, tool_parameters
from nanobot.agent.tools.context import ToolContext

from research_ext.tools._common import resolve_project

_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "experiment_id": {
            "type": "string",
            "description": (
                "Experiment id such as EXP-20261103-half-labels. Omit to list recent runs."
            ),
        },
        "compare_to": {
            "type": "string",
            "description": "Second experiment id to diff against experiment_id (config and scripts).",
        },
        "log_tail": {
            "type": "integer",
            "description": "Lines of logs/run.log to return in detail mode (default 30, max 200).",
            "minimum": 1,
            "maximum": 200,
        },
    },
    "additionalProperties": False,
}


def _manifest(exp_dir: Path) -> dict[str, Any]:
    path = exp_dir / "manifest.json"
    if not path.is_file():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _safe_exp_dir(root: Path, experiment_id: str) -> Path | None:
    if "/" in experiment_id or "\\" in experiment_id or experiment_id in {"", ".", ".."}:
        return None
    candidate = (root / experiment_id).resolve(strict=False)
    if candidate.parent != root.resolve(strict=False):
        return None
    return candidate if candidate.is_dir() else None


def _diff_text(label: str, before: str, after: str, limit: int = 4000) -> str:
    diff = list(
        difflib.unified_diff(
            before.splitlines(),
            after.splitlines(),
            fromfile=f"{label}/before",
            tofile=f"{label}/after",
            lineterm="",
            n=2,
        )
    )
    if not diff:
        return f"[{label}] 无差异"
    text = "\n".join(diff)
    return f"[{label}]\n{text[:limit]}" + ("\n…（已截断）" if len(text) > limit else "")


@tool_parameters(_PARAMETERS)
class InspectExperimentTool(Tool):
    """List, read or compare experiment runs."""

    def __init__(self, agent_workspace: str | Path | None = None) -> None:
        self._agent_workspace = agent_workspace

    @classmethod
    def create(cls, ctx: ToolContext) -> Tool:
        return cls(agent_workspace=ctx.workspace)

    @property
    def name(self) -> str:
        return "inspect_experiment"

    @property
    def description(self) -> str:
        return (
            "Inspect experiment runs in the current 课题. With no id, list recent runs. With "
            "experiment_id, return its manifest, config, result files, CHANGES.md head and log "
            "tail. With compare_to, diff the two runs' manifest highlights, config.json and "
            "scripts — use this to locate why two runs differ before recomputing metrics."
        )

    @property
    def read_only(self) -> bool:
        return True

    async def execute(self, **kwargs: Any) -> Any:
        project, error = resolve_project(self._agent_workspace)
        if error or project is None:
            return ToolResult.error(error or "无法确定当前课题目录。")

        root = project / "experiments"
        experiment_id = str(kwargs.get("experiment_id") or "").strip()
        compare_to = str(kwargs.get("compare_to") or "").strip()
        log_tail = max(1, min(int(kwargs.get("log_tail") or 30), 200))

        if not root.is_dir():
            return ToolResult("当前课题还没有实验目录。")

        if not experiment_id:
            entries = []
            for child in root.iterdir():
                if not child.is_dir():
                    continue
                manifest = _manifest(child)
                entries.append(
                    (
                        manifest.get("created_at", ""),
                        child.name,
                        manifest.get("status", ""),
                        manifest.get("purpose", ""),
                        len(list((child / "results").glob("*")))
                        if (child / "results").is_dir()
                        else 0,
                    )
                )
            if not entries:
                return ToolResult("当前课题还没有实验目录。")
            entries.sort(reverse=True)
            lines = ["实验列表（最新在前）："]
            for created, name, status, purpose, result_count in entries:
                purpose = (purpose or "").replace("\n", " ")[:80]
                lines.append(
                    f"- {name}｜{created or '无时间'}｜{status or '无状态'}｜"
                    f"{result_count} 个结果文件｜{purpose}"
                )
            return ToolResult("\n".join(lines))

        exp_dir = _safe_exp_dir(root, experiment_id)
        if exp_dir is None:
            return ToolResult.error(f"实验目录不存在或 id 非法：{experiment_id}")

        manifest = _manifest(exp_dir)
        from research_ext.run_evidence import assess_run
        finding = assess_run(exp_dir)
        lines = [f"实验：{experiment_id}", f"核验状态：{finding['evidence_state']}", finding["verified_comparison"], *finding["limitations"]]
        if manifest:
            lines.append(
                "manifest："
                + json.dumps(
                    {
                        key: manifest.get(key)
                        for key in (
                            "purpose",
                            "created_at",
                            "status",
                            "design",
                            "parent_experiment",
                            "references",
                        )
                    },
                    ensure_ascii=False,
                )
            )

        config_path = exp_dir / "config" / "config.json"
        if config_path.is_file():
            lines.append("配置：\n" + config_path.read_text(encoding="utf-8")[:3000])

        results_dir = exp_dir / "results"
        if results_dir.is_dir():
            results = sorted(
                f"{item.name} ({item.stat().st_size} B)"
                for item in results_dir.iterdir()
                if item.is_file()
            )
            lines.append("结果文件：" + ("、".join(results) if results else "无"))

        changes_path = exp_dir / "CHANGES.md"
        if changes_path.is_file():
            lines.append(
                "CHANGES.md（前 40 行）：\n"
                + "\n".join(changes_path.read_text(encoding="utf-8").splitlines()[:40])
            )

        logs = list((exp_dir / "logs").glob("*.log")) if (exp_dir / "logs").is_dir() else []
        if logs:
            tail = "\n".join(
                logs[0].read_text(encoding="utf-8", errors="replace").splitlines()[-log_tail:]
            )
            lines.append(f"日志尾部（{logs[0].name}）：\n{tail}")

        if compare_to:
            other_dir = _safe_exp_dir(root, compare_to)
            if other_dir is None:
                return ToolResult.error(f"用于对比的实验目录不存在或 id 非法：{compare_to}")
            other_manifest = _manifest(other_dir)
            lines.append(
                _diff_text(
                    "manifest 要点",
                    json.dumps(
                        {
                            key: other_manifest.get(key)
                            for key in ("purpose", "design", "parent_experiment", "references")
                        },
                        ensure_ascii=False,
                        indent=2,
                        sort_keys=True,
                    ),
                    json.dumps(
                        {
                            key: manifest.get(key)
                            for key in ("purpose", "design", "parent_experiment", "references")
                        },
                        ensure_ascii=False,
                        indent=2,
                        sort_keys=True,
                    ),
                )
            )

            def canonical(path: Path) -> str:
                if not path.is_file():
                    return "[missing]"
                try:
                    return json.dumps(
                        json.loads(path.read_text(encoding="utf-8")),
                        ensure_ascii=False,
                        indent=2,
                        sort_keys=True,
                    )
                except ValueError:
                    return path.read_text(encoding="utf-8", errors="replace")

            lines.append(
                _diff_text(
                    "config/config.json",
                    canonical(other_dir / "config" / "config.json"),
                    canonical(exp_dir / "config" / "config.json"),
                )
            )

            def scripts(path: Path) -> dict[str, str]:
                base = path / "scripts"
                if not base.is_dir():
                    return {}
                return {
                    item.name: item.read_text(encoding="utf-8", errors="replace")
                    for item in sorted(base.glob("*.py"))
                    if item.is_file()
                }

            before_scripts, after_scripts = scripts(other_dir), scripts(exp_dir)
            for name in sorted(set(before_scripts) | set(after_scripts)):
                lines.append(
                    _diff_text(
                        f"scripts/{name}",
                        before_scripts.get(name, "[missing]"),
                        after_scripts.get(name, "[missing]"),
                    )
                )

        return ToolResult("\n".join(lines))
