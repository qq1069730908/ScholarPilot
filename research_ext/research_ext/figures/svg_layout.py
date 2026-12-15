"""Measure the rendered geometry of an already validated SVG."""
from __future__ import annotations

import asyncio
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from playwright.async_api import Browser, BrowserType

PanelBounds = tuple[int, int, int, int]

_MEASURE = r"""
async ({markup, expected}) => {
    const host = document.body;
    host.style.margin = "0";
    host.innerHTML = markup;
    const svg = host.querySelector("svg");
    const view = svg.viewBox.baseVal;
    if (view.width && view.height) {
        svg.setAttribute("width", view.width);
        svg.setAttribute("height", view.height);
    }
    await document.fonts.ready;
    const canvas = svg.getBoundingClientRect();
    if (canvas.width <= 0 || canvas.height <= 0) return null;

    function bounds(node) {
        if (node.closest("defs, marker, clipPath")) return null;
        const style = getComputedStyle(node);
        if (style.visibility === "hidden" || Number(style.opacity) === 0) return null;
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0 ? box : null;
    }
    const panels = [...svg.querySelectorAll("rect")].filter(node => {
        const style = getComputedStyle(node);
        return node.getAttribute("data-role") === "panel" ||
            (style.stroke !== "none" && parseFloat(style.strokeWidth) > 0);
    }).map(bounds).filter(box =>
        box && box.width > 2 && box.height > 2 &&
        (box.width < canvas.width - 1 || box.height < canvas.height - 1));
    const labels = [...svg.querySelectorAll("text")].flatMap(node => {
        const box = bounds(node);
        const label = node.textContent.trim().replace(/\s+/g, " ").slice(0, 80);
        return box && label ? [{box, name: node.id ? node.id + ": " + label : label}] : [];
    });
    const counts = {overflow: 0, panel: 0, overlap: 0, geometry: 0};
    const defects = [];
    function record(kind, detail) {
        counts[kind]++;
        if (defects.length < 10) defects.push(detail);
    }
    function spills(box, frame, slack) {
        return box.left < frame.left - slack || box.top < frame.top - slack ||
            box.right > frame.right + slack || box.bottom > frame.bottom + slack;
    }
    for (const [index, [x, y, width, height]] of expected.entries()) {
        const id = `reference-panel-${index + 1}`;
        const matches = box => box && Math.abs(box.left - canvas.left - x) <= 3 &&
            Math.abs(box.top - canvas.top - y) <= 3 && Math.abs(box.width - width) <= 3 &&
            Math.abs(box.height - height) <= 3;
        const node = document.getElementById(id);
        const exact = node && node.localName === "rect" && matches(bounds(node));
        if (!exact && !panels.some(matches))
            record("geometry", `Outer panel ${id} must have x=${x}, y=${y}, width=${width}, height=${height}.`);
    }
    for (const {box, name} of labels) {
        if (spills(box, canvas, 2)) record("overflow", `Label "${name}" extends beyond the canvas.`);
        const x = box.left + box.width / 2, y = box.top + box.height / 2;
        let panel = null;
        for (const candidate of panels) {
            if (x > candidate.left + 2 && x < candidate.right - 2 &&
                y > candidate.top + 2 && y < candidate.bottom - 2 &&
                (!panel || candidate.width * candidate.height < panel.width * panel.height)) panel = candidate;
        }
        if (panel && spills(box, panel, 6)) record("panel", `Label "${name}" extends beyond its containing box.`);
    }
    labels.sort((a, b) => a.box.left - b.box.left);
    for (let i = 0; i < labels.length; i++) {
        const a = labels[i];
        for (let j = i + 1; j < labels.length && labels[j].box.left < a.box.right - 12; j++) {
            const b = labels[j];
            const width = Math.min(a.box.right, b.box.right) - b.box.left;
            const height = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
            if (width > 12 && height > Math.min(a.box.height, b.box.height) * 0.35)
                record("overlap", `Labels "${a.name}" and "${b.name}" overlap.`);
        }
    }
    return {counts, defects, label_count: labels.length};
}
"""


@dataclass(frozen=True)
class SvgLayoutAudit:
    counts: dict[str, int]
    defects: list[str]
    label_count: int

    @property
    def total(self) -> int:
        return sum(self.counts.values())


async def launch_chromium(chromium: BrowserType) -> Browser:
    from playwright.async_api import Error

    if Path(chromium.executable_path).is_file():
        return await chromium.launch(executable_path=chromium.executable_path, headless=True)
    if sys.platform == "win32":
        try:
            return await chromium.launch(channel="msedge", headless=True)
        except Error:
            return await chromium.launch(channel="chrome", headless=True)
    return await chromium.launch(headless=True)


async def audit_svg_layout(svg: bytes, expected: list[PanelBounds] | None = None) -> SvgLayoutAudit | None:
    """Use the local Chromium renderer without fetching SVG resources."""
    try:
        from playwright.async_api import Error, async_playwright
    except ImportError:
        return None
    try:
        async with asyncio.timeout(20), async_playwright() as driver:
            browser = await launch_chromium(driver.chromium)
            try:
                page = await browser.new_page(offline=True)
                await page.set_content("<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'\">")
                result = await page.evaluate(_MEASURE, {"markup": svg.decode("utf-8"), "expected": expected or []})
                return SvgLayoutAudit(**result) if result else None
            finally:
                await browser.close()
    except (Error, OSError, TimeoutError, NotImplementedError):
        return None
