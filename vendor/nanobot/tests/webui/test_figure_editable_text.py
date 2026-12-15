from __future__ import annotations

import base64
import io
import json
from xml.etree import ElementTree as ET
from zipfile import ZipFile

import pytest
from PIL import Image
from research_ext.figures.forge_runtime import render_editable


@pytest.mark.asyncio
async def test_bitmap_text_anchor_matches_in_all_editable_exports() -> None:
    bitmap = io.BytesIO()
    Image.new("RGB", (400, 240), "white").save(bitmap, "PNG")
    image = "data:image/png;base64," + base64.b64encode(bitmap.getvalue()).decode()
    answer = json.dumps({"nodes": [
        {"id": "middle", "type": "text", "anchorX": 200, "y": 20, "w": 180,
         "h": 26, "anchor": "middle", "fontFamily": "serif", "fontSize": 20, "text": "Centered title"},
        {"id": "right", "type": "text", "x": 350, "y": 65, "w": 90,
         "h": 20, "anchor": "end", "fontSize": 16, "text": "Right label"},
        {"id": "left", "type": "text", "x": 25, "y": 100, "w": 140,
         "h": 20, "anchor": "start", "fontSize": 16, "text": "Left label"},
    ]})
    assets, _ = await render_editable(answer=answer, image=image, width=400, height=240)
    by_format = {asset.format: asset.content for asset in assets}

    svg = ET.fromstring(by_format["svg"])
    assert [(node.get("text-anchor"), float(node.attrib["x"])) for node in svg.findall("{*}text")] == [
        ("middle", 200), ("end", 350), ("start", 25),
    ]

    drawio = ET.fromstring(by_format["drawio"])
    cells = [cell for cell in drawio.iter("mxCell") if cell.get("value")]
    boxes = [cell.find("mxGeometry") for cell in cells]
    assert [int(box.attrib["x"]) for box in boxes if box is not None] == [110, 260, 25]
    assert "fontFamily=Times New Roman" in cells[0].attrib["style"]

    with ZipFile(io.BytesIO(by_format["pptx"])) as pptx:
        page = ET.fromstring(pptx.read("ppt/presentation.xml")).find("{*}sldSz")
        assert page is not None
        unit = int(page.attrib["cx"]) / 400
        slide = ET.fromstring(pptx.read("ppt/slides/slide1.xml"))
        locations = [int(node.attrib["x"]) / unit for node in slide.findall(".//{*}sp/{*}spPr/{*}xfrm/{*}off")]
        assert locations == pytest.approx([110, 260, 25], abs=.01)

    with ZipFile(io.BytesIO(by_format["vsdx"])) as vsdx:
        pages = ET.fromstring(vsdx.read("visio/pages/pages.xml"))
        page_width = pages.find(".//{*}Cell[@N='PageWidth']")
        assert page_width is not None
        pixels_per_inch = 400 / float(page_width.attrib["V"])
        page = ET.fromstring(vsdx.read("visio/pages/page1.xml"))
        text_shapes = [shape for shape in page.findall(".//{*}Shape") if shape.find("{*}Text") is not None]
        pin_x, widths = [
            [float(shape.find(f"{{*}}Cell[@N='{field}']").attrib["V"]) * pixels_per_inch for shape in text_shapes]
            for field in ("PinX", "Width")
        ]
        assert [pin_x[0], pin_x[1] + widths[1]/2, pin_x[2] - widths[2]/2] == pytest.approx(
            [200, 350, 25], abs=.02,
        )
