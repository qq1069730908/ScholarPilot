"""Validated inputs and host contracts for the figure extension."""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal, NotRequired, Protocol, TypedDict

Mode = Literal["svg", "bitmap"]
ACTIVE_STATES = frozenset({"queued", "retrieving", "analyzing", "generating", "extracting", "analyzing_style"})


class FigureError(ValueError):
    def __init__(self, status: int, code: str, message: str, *, retryable: bool = False):
        super().__init__(message)
        self.status, self.code, self.message, self.retryable = status, code, message, retryable

    def payload(self) -> dict[str, Any]:
        return {"error": {"code": self.code, "message": self.message, "retryable": self.retryable}}


def text(value: Any, name: str, limit: int, *, required: bool = True) -> str:
    if not isinstance(value, str) or (required and not value.strip()) or len(value) > limit:
        raise FigureError(400, "INVALID_REQUEST", f"{name} 必须是长度不超过 {limit} 的文字。")
    return value.strip()


def identifier(value: Any, name: str = "id") -> str:
    value = text(value, name, 160)
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", value) or value in {".", ".."}:
        raise FigureError(400, "INVALID_REQUEST", f"{name} 无效。")
    return value


def digest(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


@dataclass(frozen=True)
class FigureScope:
    workspace: Path
    session_key: str


class FigureRegion(TypedDict):
    x: int
    y: int
    width: int
    height: int


@dataclass(frozen=True)
class FigureRequest:
    action: str
    request_id: str
    mode: Mode
    instruction: str
    source_refs: list[dict[str, str]]
    reference_ids: list[str]
    aspect_ratio: str
    figure_id: str = ""
    base_version_id: str = ""
    target: str = "custom"
    bitmap_edit: str = ""
    regions: list[FigureRegion] = field(default_factory=list)

    @classmethod
    def parse(cls, raw: dict[str, Any]) -> FigureRequest:
        action = raw.get("action")
        if action not in {"create", "revise", "edit_bitmap"}:
            raise FigureError(400, "INVALID_REQUEST", "未知绘图操作。")
        bitmap_edit, regions = "", []
        if action == "edit_bitmap":
            bitmap_edit = raw.get("edit_mode")
            if bitmap_edit not in ("local", "redraw"):
                raise FigureError(400, "INVALID_REQUEST", "请选择局部修改或结构重绘。")
            selected = raw.get("regions")
            if not isinstance(selected, list) or not 1 <= len(selected) <= (1 if bitmap_edit == "redraw" else 8):
                raise FigureError(400, "INVALID_REGION", "局部修改可框选 1 至 8 个区域，结构重绘请框选 1 个区域。")
            for row in selected:
                fields = ("x", "y", "width", "height")
                if not isinstance(row, dict) or any(type(row.get(key)) is not int or not 0 <= row[key] <= 25000000 for key in fields):
                    raise FigureError(400, "INVALID_REGION", "选区坐标必须为非负整数。")
                x, y, w, h = (row[key] for key in fields)
                if w < 2 or h < 2 or any(x < p["x"] + p["width"] and p["x"] < x + w and
                                         y < p["y"] + p["height"] and p["y"] < y + h for p in regions):
                    raise FigureError(400, "INVALID_REGION", "修改选区至少 2×2 像素，多个选区不得重叠。")
                regions.append(FigureRegion(x=x, y=y, width=w, height=h))
            action = "revise"
        mode = "bitmap" if bitmap_edit else raw.get("mode")
        if mode is None:
            raise FigureError(400, "MODE_REQUIRED", "请先选择 SVG 或位图生成模式。")
        if mode not in {"svg", "bitmap"}:
            raise FigureError(400, "INVALID_REQUEST", "mode 必须为 svg 或 bitmap。")
        refs = raw.get("source_refs", [])
        if not isinstance(refs, list) or len(refs) > 16:
            raise FigureError(400, "INVALID_SOURCE_REF", "材料引用最多 16 条。")
        sources: list[dict[str, str]] = []
        for item in refs:
            if not isinstance(item, dict):
                raise FigureError(400, "INVALID_SOURCE_REF", "材料引用必须是对象。")
            kind = item.get("kind")
            keys = {"kind", "paper_id", "version_id"} if kind == "library_version" else {"kind", "id"}
            if kind not in {"evidence_item", "evidence_group", "library_version"} or set(item) != keys:
                raise FigureError(400, "INVALID_SOURCE_REF", "不支持的材料引用。")
            sources.append({key: identifier(value, key) for key, value in item.items()})
        reference_ids = raw.get("reference_ids", [])
        if not isinstance(reference_ids, list) or len(reference_ids) > 10:
            raise FigureError(400, "INVALID_REQUEST", "参考图最多 10 张。")
        ratio = raw.get("aspect_ratio", "16:9")
        if ratio not in {"16:9", "4:3", "3:2", "1:1", "9:16"}:
            raise FigureError(400, "INVALID_REQUEST", "不支持的图稿比例。")
        return cls(
            action=action, request_id=identifier(raw.get("request_id"), "request_id"),
            mode=mode, instruction=text(raw.get("instruction"), "instruction", 20000),
            source_refs=sources, reference_ids=list(dict.fromkeys(text(v, "reference_id", 512) for v in reference_ids)),
            aspect_ratio=ratio,
            figure_id=identifier(raw.get("figure_id"), "figure_id") if action == "revise" else "",
            base_version_id=identifier(raw.get("base_version_id"), "base_version_id") if action == "revise" else "",
            bitmap_edit=bitmap_edit, regions=regions,
        )

    def payload(self) -> dict[str, Any]:
        from dataclasses import asdict
        result = asdict(self)
        result.pop("target")
        if not self.bitmap_edit:
            result.pop("bitmap_edit")
            result.pop("regions")
        return result


@dataclass
class SourceBundle:
    text: str = ""
    snapshots: list[dict[str, Any]] = field(default_factory=list)


@dataclass(frozen=True)
class FigureAsset:
    content: bytes
    format: str
    mime: str
    role: str = "source"


class FigureModelCall(TypedDict):
    stage: str
    provider: str
    model: str
    reference_ids: NotRequired[list[str]]
    style_reference_ids: NotRequired[list[str]]
    reference_transport: NotRequired[str]
    layout_input: NotRequired[Literal["sketch_pixels"]]
    svg_layout: NotRequired[dict[str, str | int]]


@dataclass
class GeneratedFigure:
    assets: list[FigureAsset]
    provider: str
    model: str
    limitations: list[str] = field(default_factory=list)
    model_calls: list[FigureModelCall] = field(default_factory=list)


@dataclass
class EditableFigure:
    assets: list[FigureAsset]
    quality: dict[str, Any] | None = None
    model_calls: list[FigureModelCall] = field(default_factory=list)


class FigureExecutor(Protocol):
    async def close(self) -> None: ...
    async def analyze(self, scope: FigureScope, request: FigureRequest, sources: SourceBundle, references: list[dict[str, Any]]) -> str: ...
    async def generate(self, scope: FigureScope, request: FigureRequest, sources: SourceBundle, references: list[dict[str, Any]], design: str, previous: dict[str, Any] | None) -> GeneratedFigure: ...


class FigureHost(Protocol):
    async def capabilities(self, scope: FigureScope) -> dict[str, Any]: ...
    async def resolve_sources(self, scope: FigureScope, refs: list[dict[str, str]]) -> SourceBundle: ...
    async def preflight(self, scope: FigureScope, request: FigureRequest, sources: SourceBundle) -> FigureExecutor: ...
    async def prepare_generation(self, scope: FigureScope, request: FigureRequest) -> FigureExecutor: ...
    async def extract_outline(self, scope: FigureScope, path: Path, sha256: str, target: str, focus: str) -> dict[str, Any]: ...
    async def analyze_style(self, scope: FigureScope, modules: list[dict[str, Any]], target: str,
                            ratio: str, references: list[dict[str, Any]]) -> dict[str, Any]: ...
