"""FigureForge selected-area revision, adapted to server-side image buffers.

Crop framing and model prompts are from FigureForge 6c67ba49254163942f8d95fcd4127d48f252dfb9.
The original is held by FigureStore and only selected pixels are replaced.
"""
from __future__ import annotations

import math
from io import BytesIO
from typing import TYPE_CHECKING

from research_ext.figures.forge_runtime import prompt
from research_ext.figures.models import FigureError, FigureRegion

if TYPE_CHECKING:
    from PIL.Image import Image


def bounds(region: FigureRegion) -> tuple[int, int, int, int]:
    x, y = region["x"], region["y"]
    return x, y, x + region["width"], y + region["height"]


def as_png(image: Image) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def is_reference_echo(result: bytes, paths: list[str]) -> bool:
    """Recognize input images returned with only a resize or re-encoding."""
    from PIL import Image, ImageChops, ImageStat

    def thumbnail(image: Image.Image) -> Image.Image:
        if image.width * image.height > 25_000_000:
            raise ValueError("Image exceeds the figure pixel budget")
        return image.convert("RGB").resize((96, 96), Image.Resampling.LANCZOS)

    try:
        with Image.open(BytesIO(result)) as image:
            output = thumbnail(image)
    except (OSError, ValueError, Image.DecompressionBombError):
        return False

    for path in paths:
        try:
            with Image.open(path) as reference:
                difference = ImageChops.difference(output, thumbnail(reference))
                if sum(ImageStat.Stat(difference).mean) / 3 < 1.0:
                    return True
        except (OSError, ValueError, Image.DecompressionBombError):
            continue
    return False


def prepare(original: Image, regions: list[FigureRegion], *, redraw: bool) -> tuple[FigureRegion, str, list[bytes]]:
    from PIL import Image, ImageDraw

    if any(x2 > original.width or y2 > original.height for _, _, x2, y2 in map(bounds, regions)):
        raise FigureError(400, "INVALID_REGION", "选区超出原图，请重新框选。")
    if redraw:
        crop = regions[0]
        aspect = crop["width"] / crop["height"]
        ratios = {"1:1": 1, "4:3": 4 / 3, "3:2": 3 / 2, "16:9": 16 / 9, "9:16": 9 / 16}
        ratio = min(ratios, key=lambda key: abs(math.log(ratios[key] / aspect)))
        return crop, ratio, [as_png(original.crop(bounds(crop)))]

    crop = prompt("local_crop", width=original.width, height=original.height, regions=regions)
    base = Image.new("RGBA", (crop["width"], crop["height"]), "white")
    base.alpha_composite(original.crop(bounds(crop)))
    target = base.copy()
    guide = Image.new("RGBA", base.size)
    target_draw = ImageDraw.Draw(target)
    guide_draw = ImageDraw.Draw(guide)
    for region in regions:
        x, y, x2, y2 = bounds(region)
        rect = x - crop["x"], y - crop["y"], x2 - crop["x"] - 1, y2 - crop["y"] - 1
        target_draw.rectangle(rect, fill="white")
        guide_draw.rectangle(rect, fill=(214, 0, 255, 24), outline="#d600ff", width=max(2, round(crop["width"] / 350)))
    return crop, "1:1", [as_png(target), as_png(Image.alpha_composite(base, guide))]


def composite(original: Image, result: bytes, regions: list[FigureRegion], crop: FigureRegion, ratio: str) -> bytes:
    from PIL import Image, ImageChops

    w, h = map(int, ratio.split(":"))
    with Image.open(BytesIO(result)) as decoded:
        if decoded.width * decoded.height > 25_000_000 or abs((decoded.width / decoded.height) / (w / h) - 1) > .012:
            raise FigureError(502, "INVALID_ASSET", "修改图的比例与选区不一致，原图已保留。")
        patch = decoded.convert("RGBA").resize((crop["width"], crop["height"]), Image.Resampling.BICUBIC)
    canvas = original.copy()
    changed = False
    for region in regions:
        x, y, x2, y2 = bounds(region)
        updated = patch.crop((x - crop["x"], y - crop["y"], x2 - crop["x"], y2 - crop["y"]))
        changed = changed or bool(ImageChops.difference(original.crop((x, y, x2, y2)), updated).getbbox(alpha_only=False))
        canvas.paste(updated, (x, y))
    if not changed:
        raise FigureError(502, "INVALID_ASSET", "修改区域的像素没有变化，原图已保留。")
    return as_png(canvas)
