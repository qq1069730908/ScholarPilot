"""A deliberately inert SVG subset for downloadable figures and image previews."""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET

from research_ext.figures.models import FigureError

SVG_NS = "http://www.w3.org/2000/svg"
_TAGS = {"svg", "g", "defs", "marker", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "title", "desc", "linearGradient", "radialGradient", "stop", "clipPath"}
_ATTRS = {
    "id", "data-role", "data-editable", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry",
    "width", "height", "viewBox", "preserveAspectRatio", "d", "points", "fill", "stroke", "stroke-width",
    "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "stroke-opacity", "fill-opacity", "opacity",
    "transform", "font-family", "font-size", "font-weight", "font-style", "text-anchor", "dominant-baseline",
    "dx", "dy", "marker-start", "marker-mid", "marker-end", "markerWidth", "markerHeight", "refX", "refY",
    "orient", "markerUnits", "offset", "stop-color", "stop-opacity", "gradientUnits", "gradientTransform",
    "clip-path", "clipPathUnits",
}
_LENGTH = re.compile(r"^\d+(?:\.\d+)?(?:px)?$")


def validate_svg(raw: str, *, allow_crops: bool = False) -> bytes:
    if len(raw.encode()) > (16 if allow_crops else 2) * 1024 * 1024:
        raise FigureError(502, "INVALID_SVG", "模型返回的 SVG 过大。")
    start = re.search(r"<svg\b", raw, re.IGNORECASE)
    end = max((match.end() for match in re.finditer(r"</svg\s*>", raw, re.IGNORECASE)), default=0)
    if start is None or end <= start.start() or re.search(r"<!DOCTYPE|<!ENTITY|<\?xml-stylesheet", raw, re.IGNORECASE):
        raise FigureError(502, "INVALID_SVG", "模型没有返回完整的安全 SVG。")
    try:
        root = ET.fromstring(raw[start.start():end])
    except ET.ParseError:
        raise FigureError(502, "INVALID_SVG", "模型返回的 SVG 无法解析。") from None
    has_content = False
    for count, element in enumerate(root.iter(), start=1):
        if count > 10000:
            raise FigureError(502, "INVALID_SVG", "SVG 对象数量超限。")
        if not isinstance(element.tag, str):
            raise FigureError(502, "INVALID_SVG", "SVG 包含不支持的内容。")
        namespace, _, tag = element.tag.rpartition("}")
        if (namespace and namespace != "{" + SVG_NS) or (tag not in _TAGS and not (allow_crops and tag == "image")):
            raise FigureError(502, "INVALID_SVG", "SVG 包含不支持或可执行的对象。")
        has_content |= tag in {"path", "rect", "circle", "ellipse", "text", "polyline", "polygon", "line"}
        for key, value in element.attrib.items():
            if allow_crops and tag == "image" and key in {"href", "{http://www.w3.org/1999/xlink}href"}:
                if not re.fullmatch(r"data:image/png;base64,[A-Za-z0-9+/]+={0,2}", value):
                    raise FigureError(502, "INVALID_SVG", "可编辑 SVG 只能嵌入原图的 PNG 裁剪。")
                continue
            if key not in _ATTRS or len(value) > 200000:
                raise FigureError(502, "INVALID_SVG", "SVG 包含不支持的属性。")
            if re.search(r"(?:javascript:|data:|https?:|file:|@import|expression\s*\(|[\\\x00-\x08])", value, re.IGNORECASE):
                raise FigureError(502, "INVALID_SVG", "SVG 不允许外部资源或活动内容。")
            if "url(" in value.lower() and not re.fullmatch(r"url\(#[A-Za-z_][A-Za-z0-9_.-]*\)", value):
                raise FigureError(502, "INVALID_SVG", "SVG 只允许本图内的资源引用。")
    if not has_content:
        raise FigureError(502, "INVALID_SVG", "SVG 未包含可见图稿对象。")
    for key in ("width", "height"):
        value = root.get(key)
        if value is not None and (not _LENGTH.fullmatch(value) or not 1 <= float(value.removesuffix("px")) <= 8192):
            raise FigureError(502, "INVALID_SVG", "SVG 画布尺寸无效。")
    if root.get("viewBox"):
        try:
            box = [float(v) for v in re.split(r"[\s,]+", root.get("viewBox", "").strip())]
            if len(box) != 4 or not all(abs(v) <= 8192 for v in box) or box[2] <= 0 or box[3] <= 0:
                raise ValueError
        except ValueError:
            raise FigureError(502, "INVALID_SVG", "SVG viewBox 无效。") from None
    ET.register_namespace("", SVG_NS)
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)
