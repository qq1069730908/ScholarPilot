"""Check dossier claims against project data and the actual PDF pages."""
from __future__ import annotations

import re
import hashlib
from functools import lru_cache
from pathlib import Path

from pypdf import PdfReader
from pypdf.errors import PyPdfError

from research_ext.run_evidence import local_file, read_object, read_rows


def comparison_scope(question: dict) -> str:
    text = question["question"]
    if re.search(r"(相同|固定|同等|同样)(?:的)?(?:标注|查询|标签|/|、|资源|人工|\\s){0,5}预算", text):
        return "固定标注预算比较性能"
    if re.search(r"(相同|同等|达到目标).{0,3}性能", text):
        return "达到同等性能所需标注量"
    return text


def data_facts(project: Path) -> list[dict]:
    facts = {}
    for config_path in sorted((project / "experiments").glob("EXP-*/config/config.json")):
        cfg = read_object(config_path)
        raw = cfg.get("source")
        if not isinstance(raw, str) or not raw:
            continue
        path = local_file(project, raw)
        rows = read_rows(path)
        features = cfg.get("features") or []
        if not rows or not features or not all(f in rows[0] for f in features):
            continue
        split_path = config_path.parent / "split.json"
        split = read_object(split_path).get("rows", [])
        ids = [str(row.get("row_id")) for row in split if isinstance(row, dict)]
        if len(set(ids)) != len(ids) or set(ids) != {r.get("row_id") for r in rows}:
            continue
        test = sum(row.get("split") == "test" for row in split)
        key = (raw, tuple(features), test)
        facts[key] = {"path": path.relative_to(project).as_posix(), "rows": len(rows), "features": features,
                      "test_rows": test, "split": split_path.relative_to(project).as_posix()}
    return list(facts.values())


def compact(text: str) -> str:
    return re.sub(r"[\W_]+", "", text.casefold())


@lru_cache(maxsize=12)
def _pages(path: Path, modified: int, size: int) -> tuple[str, ...]:
    try:
        return tuple(page.extract_text() or "" for page in PdfReader(path).pages)
    except (OSError, ValueError, PyPdfError):
        return ()


def check_sources(project: Path, qid: str, dossier: dict) -> dict:
    directory = project / ".research/questions" / qid / "sources"
    catalog = read_object(directory/"catalog.json")
    pages_by_id = {}
    for source in dossier.get("sources", []):
        source.setdefault("document_hash", "")
        recorded = source.setdefault("recorded_evidence_level", source.get("evidence_level", "metadata_only"))
        sid = str(source.get("id", ""))
        match = re.fullmatch(r"(?:arxiv:)?(\d{4}\.\d{4,5}(?:v\d+)?)", sid, re.I)
        arxiv = match.group(1) if match else ""
        if not arxiv and source.get("arxiv_id"):
            m = re.fullmatch(r"(?:arxiv:)?(\d{4}\.\d{4,5}(?:v\d+)?)", str(source["arxiv_id"]), re.I)
            arxiv = m.group(1) if m else ""
        if arxiv and not 1 <= int(arxiv[2:4]) <= 12:
            arxiv = ""
        path = local_file(directory, f"arxiv-{arxiv}.pdf") if arxiv else None
        if not path and source.get("local_path"):
            candidate = local_file(project, source["local_path"])
            if candidate and candidate.is_relative_to(directory.resolve()) and candidate.suffix.lower() == ".pdf":
                path = candidate
        source["local_path"] = ""
        source["verification"] = "缺原文，题名和标识待核验"
        if path:
            with path.open("rb") as stream:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
            if source.get("document_hash") and source["document_hash"] != digest:
                source.update(verification="本地全文与当版指纹不符", evidence_level="unavailable")
                continue
            pages = _pages(path, path.stat().st_mtime_ns, path.stat().st_size)
            title = compact(source.get("title", ""))
            if pages and title and title in compact(pages[0]) and (not arxiv or arxiv.split("v")[0] in pages[0]):
                source.update(local_path=path.relative_to(project).as_posix(), document_hash=digest, page_count=len(pages),
                              evidence_level=recorded, verification="题名与本地全文已核对" if recorded == "full_text" else "现在可打开全文；当版没有全文依据")
                if recorded == "full_text":
                    pages_by_id[sid] = pages
                continue
            source["verification"] = "题名或标识与本地全文无法匹配"
        metadata = catalog.get(sid)
        if metadata and compact(metadata.get("title", "")) == compact(source.get("title", "")):
            abstract = source.get("abstract", "")
            source["abstract"] = abstract if compact(abstract) in compact(metadata.get("abstract", "")) else ""
            source["url"] = metadata.get("url") or source.get("url", "")
            source["verification"] = "仅摘要可核对" if source["abstract"] else "仅题录可核对"
        elif metadata:
            source["verification"] = "题名与检索返回的标识不匹配"
            source["abstract"] = ""
        if sid.lower().startswith("arxiv:") and not arxiv:
            source["verification"] = "arXiv 标识格式不符，不能用作已核实依据"
        source["evidence_level"] = "abstract_only" if source.get("abstract") else "metadata_only"
    for claim in dossier.get("comparisons", []) + dossier.get("contradictions", []):
        if not isinstance(claim, dict):
            continue
        ids = claim.get("source_ids") or claim.get("ids") or [claim.get("source_id")]
        if isinstance(ids, str):
            ids = [ids]
        anchors = []
        for sid in ids:
            pages = pages_by_id.get(sid, ())
            quote = str(claim.get("quote") or "")
            page = claim.get("page")
            anchored = isinstance(page, int) and 1 <= page <= len(pages) and bool(compact(quote)) and compact(quote) in compact(pages[page-1])
            anchors.append({"source_id": sid, "page": page if anchored else None, "verified": anchored,
                            "quote": quote if anchored else "", "status": "已核对原句" if anchored else "原句或页码待核验"})
            if anchored:
                normalized = " ".join(pages[page-1].split())
                quote_text = " ".join(quote.split())
                at = normalized.casefold().find(quote_text.casefold())
                if at >= 0:
                    anchors[-1]["context"] = normalized[max(0, at-160):at+len(quote_text)+160]
        claim["anchors"] = anchors
    return dossier

