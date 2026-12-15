"""Bounded PDF inputs for figure content extraction."""
from __future__ import annotations

import hashlib
import io
import re
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path

import pypdfium2 as pdfium
from research_ext.figures.models import FigureError
from research_ext.figures.plan import TARGETS

from nanobot.webui.pdfium_runtime import PDFIUM_LOCK

MAX_PAPER_BYTES = 64 * 1024 * 1024
MAX_PAGES = 120
MAX_TEXT = 60_000
MAX_IMAGE_PAGES = 8

# FigureForge's text transport prioritizes these terms only if the paper
# exceeds the request budget. The model selects the actual drawing content.
FIGURE_TERMS = (
    "figure diagram illustrat visualiz method approach framework architecture pipeline workflow module component "
    "input output result experiment ablation 图 方法 流程 框架 架构 模块 输入 输出 结果 实验 消融"
).split()


def read_paper(path: Path) -> bytes:
    with path.open("rb") as handle:
        raw = handle.read(MAX_PAPER_BYTES + 1)
    if len(raw) > MAX_PAPER_BYTES:
        raise FigureError(413, "PAPER_TOO_LARGE", "绘图论文最大支持 64 MiB。")
    if not raw.startswith(b"%PDF-"):
        raise FigureError(400, "INVALID_PAPER", "请选择有效的 PDF 论文。")
    return raw


def paper_pages(raw: bytes) -> int:
    try:
        with PDFIUM_LOCK, pdfium.PdfDocument(raw) as doc:
            if len(doc):
                return len(doc)
    except (pdfium.PdfiumError, ValueError, RuntimeError):
        pass
    raise FigureError(400, "INVALID_PAPER", "PDF 无法打开，请检查文件或移除打开密码。")


@dataclass(frozen=True)
class PaperInput:
    text: dict[int, str]
    images: dict[int, bytes]
    total_pages: int
    scanned_pages: int


def extract_paper_input(
    path: Path, sha256: str, target: str, focus: str, *, visual: bool,
    text_limit: int = MAX_TEXT, render_images: bool = False,
) -> PaperInput:
    raw = read_paper(path)
    if hashlib.sha256(raw).hexdigest() != sha256:
        raise FigureError(409, "PAPER_CHANGED", "论文副本已变化，请重新选择论文。")
    keywords = set(FIGURE_TERMS) | set(TARGETS[target][2].split())
    terms = [term.casefold() for term in re.findall(r"[^\W_]+", focus) if len(term) > 1][:16]
    requested = {int(value) for value in re.findall(r"(?:第\s*|\b(?:pages?|p\.?)[ \t]+)(\d{1,5})", focus, re.IGNORECASE)}
    try:
        with PDFIUM_LOCK, pdfium.PdfDocument(raw) as doc:
            total_pages = len(doc)
            if any(not 1 <= page <= total_pages for page in requested):
                raise FigureError(400, "INVALID_TARGET", "指定页码超出论文范围。")
            indices = sorted(set(range(min(total_pages, MAX_PAGES))) | {page - 1 for page in requested})
            pages = {}
            scores = {}
            for index in indices:
                with closing(doc[index]) as page, closing(page.get_textpage()) as textpage:
                    value = " ".join(textpage.get_text_bounded().split())
                pages[index + 1] = value
                lower = value.casefold()
                scores[index + 1] = (1000 if index + 1 in requested else 0) + sum(
                    term in lower for term in keywords
                ) + 4 * sum(term in lower for term in terms)
            ranked = sorted(pages, key=lambda number: (-scores[number], number))
            remaining = min(text_limit, MAX_TEXT)
            ordered = ranked if sum(map(len, pages.values())) > remaining else list(pages)
            selected = {}
            for number in ordered:
                if pages[number] and remaining > 0:
                    selected[number] = pages[number][:remaining]
                    remaining -= len(selected[number])
            images = {}
            sparse = sum(map(len, pages.values())) < 200
            if sparse and not visual:
                raise FigureError(409, "VISION_REQUIRED", "该 PDF 主要是扫描图像，请配置支持看图的模型后重新提取。")
            if visual and (sparse or render_images):
                image_pages = ranked if terms or requested else list(pages)
                for number in image_pages[:MAX_IMAGE_PAGES]:
                    with closing(doc[number - 1]) as page:
                        width, height = page.get_size()
                        if min(width, height) <= 0:
                            continue
                        with closing(page.render(scale=1440 / max(width, height))) as bitmap:
                            image = bitmap.to_pil().convert("RGB")
                            buffer = io.BytesIO()
                            image.save(buffer, "JPEG", quality=80)
                            images[number] = buffer.getvalue()
            return PaperInput(selected, images, total_pages, len(indices))
    except (pdfium.PdfiumError, RuntimeError, IndexError):
        raise FigureError(400, "INVALID_PAPER", "PDF 页面无法读取，请重新选择论文。") from None
