"""Adapters for the pinned FigureForge prompt and editable scene modules."""
from __future__ import annotations

import asyncio
import base64
import importlib.util
import json
import shutil
import subprocess
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from research_ext.figures.models import FigureAsset, FigureError
from research_ext.figures.svg_layout import launch_chromium

_ASSETS = Path(__file__).with_name("figureforge")
_ORIGIN = "https://figureforge.invalid"
_EXPORT_TYPES = {
    "svg": "image/svg+xml",
    "drawio": "application/xml",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "vsdx": "application/vnd.ms-visio.drawing",
}
UPSTREAM_REVISION = "ad9e7e31b43a4ba0d1fdee389f4345528d640052"


def capabilities() -> dict[str, Any]:
    return {"revision": UPSTREAM_REVISION, "prompt_runtime": shutil.which("node") is not None,
            "editable_available": importlib.util.find_spec("playwright") is not None,
            "editable_formats": list(_EXPORT_TYPES), "bitmap_import": True, "bitmap_revision": True}


def prompt(step: str, **fields: Any) -> Any:
    node = shutil.which("node")
    if not node:
        raise FigureError(503, "FIGUREFORGE_UNAVAILABLE", "FigureForge 需要本机 Node.js。")
    try:
        result = subprocess.run(
            [node, str(_ASSETS / "prompts-cli.mjs")],
            input=json.dumps({"step": step, **fields}, ensure_ascii=False).encode(),
            capture_output=True, check=True, timeout=15,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        response = json.loads(result.stdout)
        if response.get("error") == "FIGURE_PROMPT_TOO_LONG":
            raise FigureError(400, "FIGURE_PROMPT_TOO_LONG", "绘图要求超出当前图像模型的提示词预算。")
        return response["value"]
    except FigureError:
        raise
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        raise FigureError(503, "FIGUREFORGE_UNAVAILABLE", "FigureForge 提示词模块无法执行。") from None


async def render_editable(**fields: Any) -> tuple[list[FigureAsset], dict[str, Any] | None]:
    try:
        from playwright.async_api import Error, Route, async_playwright
    except ImportError:
        raise FigureError(503, "EDITABLE_UNAVAILABLE", "当前后端缺少可编辑导出的 Chromium 运行环境。") from None

    async def serve(route: Route) -> None:
        url = urlsplit(route.request.url)
        if url.scheme != "https" or url.netloc != "figureforge.invalid" or route.request.method != "GET":
            await route.abort()
            return
        if url.path == "/":
            await route.fulfill(content_type="text/html", body=(
                "<!doctype html><meta charset=utf-8>"
                "<meta http-equiv=Content-Security-Policy content=\"default-src 'none'; "
                "script-src 'self'; connect-src 'self'; img-src data: blob:; style-src 'unsafe-inline'\">"
            ))
            return
        name = url.path.removeprefix("/")
        file = _ASSETS / name
        if file.name != name or file.suffix not in {".mjs", ".json"} or not file.is_file():
            await route.abort()
            return
        await route.fulfill(path=file, content_type="text/javascript" if file.suffix == ".mjs" else "application/json")

    try:
        async with asyncio.timeout(65), async_playwright() as driver:
            browser = await launch_chromium(driver.chromium)
            try:
                context = await browser.new_context(service_workers="block")
                await context.route("**/*", serve)
                page = await context.new_page()
                await page.goto(_ORIGIN + "/")
                rendered = await page.evaluate("async input => (await import('/render.mjs')).render(input)", fields)
            finally:
                await browser.close()
    except (Error, OSError, TimeoutError, NotImplementedError):
        raise FigureError(502, "EDITABLE_RENDER_FAILED", "FigureForge 无法生成可编辑图稿。", retryable=True) from None

    assets = []
    for extension, mime in _EXPORT_TYPES.items():
        if extension == "svg" and fields.get("svg"):
            continue
        value = rendered[extension]
        content = base64.b64decode(value, validate=True) if extension in {"pptx", "vsdx"} else value.encode()
        assets.append(FigureAsset(content, extension, mime, "editable"))
    return assets, rendered.get("quality")
