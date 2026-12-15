"""Extract page-anchored text, layout and local OCR for the Wiki index."""

from __future__ import annotations

import io
import re
import shutil
import subprocess
from contextlib import closing
from pathlib import Path
from typing import Any

import pypdfium2 as pdfium
from pypdf import PdfReader
from research_ext.wiki.evidence import page_passages
from research_ext.wiki.model import normalized

from nanobot.webui.pdfium_runtime import PDFIUM_LOCK

EXTRACTOR_VERSION = 1
_CAPTION = re.compile(r"(?im)^\s*(?:figure|fig\.|table|图|表)\s*[A-Z]*\d+")
_OCR_PAGE_LIMIT = 80


def _page_png(page: Any, max_dimension: int) -> bytes:
    width, height = page.get_size()
    with closing(page.render(scale=max_dimension / max(width, height))) as bitmap:
        buffer = io.BytesIO()
        bitmap.to_pil().save(buffer, "PNG")
        return buffer.getvalue()


def render_evidence_page(path: Path, number: int) -> bytes:
    with PDFIUM_LOCK, pdfium.PdfDocument(str(path)) as document:
        if not 1 <= number <= len(document):
            raise ValueError("PDF 页码不存在")
        with closing(document[number - 1]) as page:
            return _page_png(page, 1700)


def _ocr_languages(executable: str | None) -> str:
    if not executable:
        return ""
    try:
        langs = subprocess.run([executable, "--list-langs"], capture_output=True, timeout=5, check=True)
    except (OSError, subprocess.SubprocessError):
        return ""
    present = set(langs.stdout.decode(errors="replace").splitlines())
    return "+".join(lang for lang in ("eng", "chi_sim") if lang in present)


def _ocr(executable: str, languages: str, png: bytes) -> str:
    try:
        result = subprocess.run(
            [executable, "stdin", "stdout", "-l", languages, "--psm", "11"],
            input=png, capture_output=True, timeout=15, check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    return result.stdout.decode("utf-8", errors="replace")


def extract_wiki_pdf(path: Path) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    executable = shutil.which("tesseract")
    languages = _ocr_languages(executable)
    extracted = []
    checked = 0
    pdf_pages = 0
    unreadable = []
    layout_stream = None
    layout = None
    try:
        with PDFIUM_LOCK:
            document = pdfium.PdfDocument(str(path))
            pdf_pages = len(document)
        try:
            for i in range(pdf_pages):
                image = b""
                with PDFIUM_LOCK, closing(document[i]) as page, closing(page.get_textpage()) as text_page:
                    raw = text_page.get_text_range().replace("\x00", "")
                    caption = bool(_CAPTION.search(raw))
                    scan = len(normalized(raw)) < 45
                    has_image = caption and any(page.get_objects(filter=[pdfium.raw.FPDF_PAGEOBJ_IMAGE]))
                    if languages and checked < _OCR_PAGE_LIMIT and (scan or has_image):
                        image = _page_png(page, 1700)
                if normalized(raw):
                    extracted.append({"page": i + 1, "text": raw, "kind": "text"})
                if caption:
                    try:
                        if layout is None:
                            layout_stream = path.open("rb")
                            layout = PdfReader(layout_stream)
                        laid_out = layout.pages[i].extract_text(extraction_mode="layout") or ""
                        if normalized(laid_out) and normalized(laid_out) != normalized(raw):
                            extracted.append({"page": i + 1, "text": laid_out, "kind": "layout"})
                    except Exception:
                        # The PDF text layer remains available for this page.
                        pass
                if image:
                    checked += 1
                    scanned = _ocr(executable or "", languages, image)
                    if normalized(scanned) and normalized(scanned) != normalized(raw):
                        extracted.append({"page": i + 1, "text": scanned, "kind": "ocr"})
                        scan = False
                if scan:
                    unreadable.append(i + 1)
        finally:
            with PDFIUM_LOCK:
                document.close()
    except (OSError, ValueError, RuntimeError, pdfium.PdfiumError):
        unreadable.extend(range(1, pdf_pages + 1))
    finally:
        if layout_stream is not None:
            layout_stream.close()
    passages = page_passages(extracted)
    return {
        "pages": pdf_pages, "text_pages": len({row["page"] for row in extracted}),
        "ocr_pages": len({row["page"] for row in extracted if row["kind"] == "ocr"}),
        "layout_pages": len({row["page"] for row in extracted if row["kind"] == "layout"}),
        "unreadable_pages": sorted(set(unreadable)),
        "ocr_available": bool(languages),
    }, passages
