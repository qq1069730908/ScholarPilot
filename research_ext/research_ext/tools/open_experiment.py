"""Create an isolated experiment directory inside the current 课题 (project)."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime
from pathlib import Path
from typing import Any

from nanobot.agent.tools.base import Tool, ToolResult, tool_parameters
from nanobot.agent.tools.context import ToolContext

from research_ext.tools._common import resolve_project, sanitize_slug

_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "purpose": {
            "type": "string",
            "description": (
                "What this experiment run is for: the researcher's request verbatim plus the "
                "hypothesis or comparison being tested. Stored in manifest.json."
            ),
        },
        "execution_mode": {"type": "string", "enum": ["execution", "demo"], "description": "demo for simulated/record-only runs."},
        "slug": {
            "type": "string",
            "description": (
                "Short English or pinyin label for the directory name, e.g. 'half-labels'. "
                "Defaults to 'experiment'."
            ),
        },
        "design": {
            "type": "string",
            "description": (
                "Optional path to the agreed plan file (plans/<slug>.md) this run follows. "
                "Recorded in manifest.json so the run can be traced back to its design."
            ),
        },
        "parent_experiment": {
            "type": "string",
            "description": (
                "Optional experiment id (EXP-...) this run follows up on, e.g. a control "
                "experiment proposed after analysing that run."
            ),
        },
        "references": {
            "type": "array",
            "items": {"type": "string"},
            "description": (
                "Raw data files this run will read, relative to the 课题资料目录 or absolute. "
                "They are recorded in manifest.json and must be referenced, not modified."
            ),
        },
        "question_id": {
            "type": "string",
            "description": "Optional research question id (RQ-001) this run belongs to.",
        },
    },
    "required": ["purpose"],
    "additionalProperties": False,
}


@tool_parameters(_PARAMETERS)
class OpenExperimentTool(Tool):
    """Create the directory layout for one experiment run."""

    def __init__(self, agent_workspace: str | Path | None = None) -> None:
        self._agent_workspace = agent_workspace

    @classmethod
    def create(cls, ctx: ToolContext) -> Tool:
        return cls(agent_workspace=ctx.workspace)

    @property
    def name(self) -> str:
        return "open_experiment"

    @property
    def description(self) -> str:
        return (
            "Create the isolated directory for one experiment run under the current 课题 "
            "(project): experiments/EXP-<date>-<slug>/ with scripts/, config/, logs/ and "
            "results/. Call this BEFORE writing or running any experiment script. Put every "
            "file the run produces in the returned directory, reference raw data in the "
            "project instead of modifying it, and never modify the project's original "
            "scripts, configs or data. Record your own fixes in CHANGES.md inside that "
            "directory. Pass design=<plan path> when the run follows an agreed plan, and "
            "parent_experiment=<EXP id> when it follows up on another run."
        )

    async def execute(self, **kwargs: Any) -> Any:
        purpose = str(kwargs.get("purpose") or "").strip()
        if not purpose:
            return ToolResult.error("purpose 不能为空：请写入研究者的委托原文与要验证的假设。")

        project, error = resolve_project(self._agent_workspace)
        if error or project is None:
            return ToolResult.error(error or "无法确定当前课题目录。")

        slug = sanitize_slug(str(kwargs.get("slug") or ""))
        date = datetime.now().strftime("%Y%m%d")
        base = project / "experiments"
        base.mkdir(parents=True, exist_ok=True)

        exp_id = f"EXP-{date}-{slug}"
        exp_dir = base / exp_id
        suffix = 2
        while exp_dir.exists():
            exp_dir = base / f"{exp_id}-{suffix}"
            suffix += 1

        for sub in ("scripts", "config", "logs", "results"):
            (exp_dir / sub).mkdir(parents=True, exist_ok=True)

        references: list[dict[str, Any]] = []
        for raw in kwargs.get("references") or []:
            raw_text = str(raw).strip()
            if not raw_text:
                continue
            path = Path(raw_text)
            resolved = path if path.is_absolute() else (project / path)
            references.append(
                {
                    "path": raw_text,
                    "absolute": str(resolved.resolve(strict=False)),
                    "exists": resolved.exists(),
                }
            )

            if resolved.is_file() and resolved.suffix.lower() in {".csv", ".tsv"}:
                with resolved.open("rb") as stream:
                    references[-1]["sha256"] = hashlib.file_digest(stream, "sha256").hexdigest()

        design_text = str(kwargs.get("design") or "").strip()
        design_path = None
        design_snapshot = None
        design_version = None
        design_hash = None
        if design_text:
            candidate = Path(design_text)
            resolved = candidate if candidate.is_absolute() else (project / candidate)
            design_path = {
                "path": design_text,
                "absolute": str(resolved.resolve(strict=False)),
                "exists": resolved.exists(),
            }
            if resolved.is_file():
                try:
                    payload_bytes = resolved.read_bytes()
                    design_hash = hashlib.sha256(payload_bytes).hexdigest()
                    snapshot = exp_dir / "config" / f"plan-snapshot{resolved.suffix}"
                    snapshot.write_bytes(payload_bytes)
                    design_snapshot = str(snapshot.relative_to(exp_dir))
                    meta = resolved if resolved.suffix == ".json" else resolved.with_suffix(".json")
                    if meta.is_file():
                        try:
                            plan_data = json.loads(meta.read_text(encoding="utf-8"))
                            if isinstance(plan_data, dict):
                                design_version = plan_data.get("version")
                                if meta.suffix == ".json":
                                    metadata = meta.read_bytes()
                                    (exp_dir / "config" / "plan-snapshot.json").write_bytes(metadata)
                                    design_path["metadata_hash"] = hashlib.sha256(metadata).hexdigest()
                        except (OSError, ValueError):
                            pass
                except OSError:
                    pass

        manifest = {
            "experiment_id": exp_dir.name,
            "purpose": purpose,
            "execution_mode": kwargs.get("execution_mode", "execution"),
            "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "project": str(project),
            "agent_workspace": str(Path(self._agent_workspace).resolve(strict=False))
            if self._agent_workspace
            else None,
            "design": design_path,
            "design_version": design_version,
            "design_hash": design_hash,
            "design_snapshot": design_snapshot,
            "question_id": str(kwargs.get("question_id") or "").strip(),
            "parent_experiment": str(kwargs.get("parent_experiment") or "").strip() or None,
            "references": references,
            "status": "created",
        }
        (exp_dir / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        (exp_dir / "CHANGES.md").write_text(
            "# 实验改动记录\n\n"
            "记录助手对本实验目录内实现所做的自主修改（路径、依赖、脚本错误等），"
            "每条写明改动原因与影响。未改动时保留本说明即可。\n",
            encoding="utf-8",
        )

        missing = [item["path"] for item in references if not item["exists"]]
        lines = [
            f"实验目录已创建：{exp_dir}",
            "目录结构：scripts/ config/ logs/ results/ manifest.json CHANGES.md",
            "约定：脚本、配置、日志、结果全部写入该目录；原始数据只读引用；"
            "自主修复记入 CHANGES.md；改变实验条件的取舍先暂停询问研究者。",
        ]
        if design_path:
            lines.append(
                f"方案引用：{design_path['path']}"
                + ("" if design_path["exists"] else "（文件尚不存在，请先保存方案）")
            )
            if design_version is not None:
                lines.append(f"方案版本：{design_version}｜快照：{design_snapshot or '未复制'}")
            if design_hash:
                lines.append(f"方案指纹：{design_hash[:16]}…")
        if manifest["parent_experiment"]:
            lines.append(f"前序实验：{manifest['parent_experiment']}")
        if missing:
            lines.append(
                "注意：以下引用路径当前不存在，请先核对再运行：" + "、".join(missing)
            )
        return ToolResult("\n".join(lines))
