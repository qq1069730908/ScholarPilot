"""Validate an experiment's train/test split before using its results."""

from __future__ import annotations

import csv
import hashlib
import json
import uuid
from datetime import datetime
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
            "description": "Experiment id such as EXP-20261103-threshold-sweep. Omit for the latest run.",
        },
        "split_path": {
            "type": "string",
            "description": "Optional split manifest, relative to the experiment or project.",
        },
        "train_split": {"type": "string", "description": "Split value treated as train (default train)."},
        "test_split": {"type": "string", "description": "Split value treated as test (default test)."},
    },
    "required": [],
    "additionalProperties": False,
}


def _latest_experiment(project: Path) -> Path | None:
    root = project / "experiments"
    if not root.is_dir():
        return None
    candidates = sorted(
        (path for path in root.iterdir() if path.is_dir() and path.name.startswith("EXP-")),
        key=lambda path: path.stat().st_mtime,
        reverse=True,
    )
    return candidates[0] if candidates else None


def _find_manifest(project: Path, exp_dir: Path, raw: str) -> Path | None:
    if raw:
        candidate = Path(raw)
        for base in (exp_dir, project):
            resolved = candidate if candidate.is_absolute() else base / candidate
            if resolved.resolve().is_relative_to(project.resolve()) and resolved.is_file():
                return resolved
        return None
    for candidate in (
        exp_dir / "config" / "split.json",
        exp_dir / "results" / "split_assignment.csv",
    ):
        if candidate.is_file():
            return candidate
    return None


def _parse_manifest(path: Path) -> tuple[list[dict[str, str]], str]:
    if path.suffix.lower() == ".json":
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return [], "json_unreadable"
        rows = data.get("rows") if isinstance(data, dict) else data
        if not isinstance(rows, list):
            return [], "rows_missing"
        result: list[dict[str, str]] = []
        for row in rows:
            if not isinstance(row, dict):
                return [], "invalid_row"
            row_id = row.get("row_id", row.get("id", row.get("index")))
            split = row.get("split", row.get("set", row.get("group")))
            if row_id is None or not str(row_id).strip() or not str(split or "").strip():
                return [], "invalid_row"
            result.append({"row_id": str(row_id).strip(), "split": str(split).strip().lower()})
        return result, "ok"
    try:
        with path.open("r", encoding="utf-8", newline="") as handle:
            reader = csv.DictReader(handle)
            result = []
            for row in reader:
                row_id = row.get("row_id") or row.get("id") or row.get("index") or row.get("row_index")
                split = row.get("split") or row.get("set") or row.get("group")
                if not str(row_id or "").strip() or not str(split or "").strip():
                    return [], "invalid_row"
                result.append({"row_id": str(row_id).strip(), "split": str(split).strip().lower()})
            return result, "ok"
    except (OSError, csv.Error):
        return [], "csv_unreadable"


@tool_parameters(_PARAMETERS)
class CheckDataSplitTool(Tool):
    """Check train/test overlap and duplicate sample ids."""

    def __init__(self, agent_workspace: str | Path | None = None) -> None:
        self._agent_workspace = agent_workspace

    @classmethod
    def create(cls, ctx: ToolContext) -> Tool:
        return cls(agent_workspace=ctx.workspace)

    @property
    def name(self) -> str:
        return "check_data_split"

    @property
    def description(self) -> str:
        return (
            "Validate the train/test split of an existing experiment before interpreting its "
            "metrics. Requires config/split.json or results/split_assignment.csv with row_id "
            "and split columns. Writes results/split_check.json. If the manifest is missing "
            "or train/test overlap, valid=false and the run must not be used for a research "
            "judgment or group-meeting gain."
        )

    @property
    def read_only(self) -> bool:
        return False

    async def execute(self, **kwargs: Any) -> Any:
        project, error = resolve_project(self._agent_workspace)
        if error or project is None:
            return ToolResult.error(error or "无法确定当前课题目录。")
        raw_id = str(kwargs.get("experiment_id") or "").strip()
        exp_dir = None
        if raw_id:
            candidate = project / "experiments" / raw_id
            if candidate.is_dir() and candidate.parent == (project / "experiments"):
                exp_dir = candidate
        else:
            exp_dir = _latest_experiment(project)
        if exp_dir is None:
            return ToolResult.error("找不到实验目录；请先 open_experiment 或指定 experiment_id。")
        manifest = _find_manifest(project, exp_dir, str(kwargs.get("split_path") or "").strip())
        train_name = str(kwargs.get("train_split") or "train").strip().lower()
        test_name = str(kwargs.get("test_split") or "test").strip().lower()
        if manifest is None:
            result = {
                "experiment_id": exp_dir.name,
                "status": "missing",
                "valid": False,
                "reason": "缺少 config/split.json 或 results/split_assignment.csv",
                "checked_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            }
        else:
            rows, parse_status = _parse_manifest(manifest)
            if parse_status != "ok" or not rows:
                result = {
                    "experiment_id": exp_dir.name,
                    "status": "unreadable",
                    "valid": False,
                    "reason": f"划分清单无法解析（{parse_status}）",
                    "path": str(manifest),
                    "checked_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                }
            else:
                by_split: dict[str, list[str]] = {}
                duplicates: list[str] = []
                seen: set[str] = set()
                for row in rows:
                    row_id = row["row_id"]
                    split = row["split"]
                    if row_id in seen:
                        duplicates.append(row_id)
                    seen.add(row_id)
                    by_split.setdefault(split, []).append(row_id)
                train_ids = by_split.get(train_name, [])
                test_ids = by_split.get(test_name, [])
                overlap = sorted(set(train_ids) & set(test_ids))
                result = {
                    "experiment_id": exp_dir.name,
                    "status": "checked",
                    "valid": bool(train_ids and test_ids and not overlap and not duplicates),
                    "path": str(manifest),
                    "counts": {split: len(ids) for split, ids in by_split.items()},
                    "train_count": len(train_ids),
                    "test_count": len(test_ids),
                    "overlap_count": len(overlap),
                    "overlap_ids": overlap[:200],
                    "duplicate_count": len(duplicates),
                    "duplicate_ids": duplicates[:200],
                    "checked_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                }
        check_path = exp_dir / "results" / "split_check.json"
        check_path.parent.mkdir(parents=True, exist_ok=True)
        from research_ext.mainline import _atomic_write
        result.update({"train_split": train_name, "test_split": test_name})
        if manifest is not None:
            result["sha256"] = hashlib.sha256(manifest.read_bytes()).hexdigest()
            result["relative_path"] = manifest.resolve().relative_to(project.resolve()).as_posix()
        _atomic_write(exp_dir / "results" / "attempts" / f"split-{uuid.uuid4().hex}.json", result)
        _atomic_write(check_path, result)
        if result["valid"]:
            return ToolResult(
                f"划分有效：{result['experiment_id']}｜train {result.get('train_count')}｜"
                f"test {result.get('test_count')}｜无重叠。检查文件：{check_path}"
            )
        if result.get("overlap_count"):
            return ToolResult(
                f"划分无效：{result['experiment_id']} 训练/测试重叠 {result['overlap_count']} 条。\n"
                f"样本编号（前 200）：{', '.join(result['overlap_ids'][:50])}\n"
                f"该划分不能支持方法收益判断。检查文件：{check_path}"
            )
        return ToolResult(
            f"划分无法验证：{result['experiment_id']}｜{result.get('reason') or '输入为空或存在重复'}\n"
            f"该结果不能用于判断。检查文件：{check_path}"
        )
