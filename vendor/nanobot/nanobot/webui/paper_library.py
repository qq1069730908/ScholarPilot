"""Personal paper library: imports, shelves, metadata, versions and personal notes.

The library is global to the workbench (not to one project). PDF copies live
under ``<data>/library/files`` and the index is one atomic JSON file. Project
scope and the existing paper reader remain the authority for project notes;
the library uses the same reader with a library-rooted scope, so a personal
annotation is pinned to the exact PDF version it was written on.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tempfile
import threading
import urllib.request
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path
from typing import Any

from nanobot.security.workspace_access import default_workspace_scope
from nanobot.webui.paper_reader import (
    PaperReaderError,
    add_annotation,
    delete_annotation,
    find_paper_record_by_sha,
    paper_state_payload,
    read_discussions,
    update_annotation,
)
from nanobot.webui.pdfium_runtime import PDFIUM_LOCK

try:
    from pypdf import PdfReader
except Exception:  # pragma: no cover - metadata degrades to filename only
    PdfReader = None  # type: ignore[assignment]

SCHEMA_VERSION = 1
LIBRARY_DIRNAME = "library"
MAX_PDF_BYTES = 200 * 1024 * 1024
MAX_SCAN_FILES = 2000
MAX_TEXT = 200_000
MAX_ABSTRACT = 8000
MAX_TITLE = 500
MAX_AUTHORS = 100
MAX_KEYWORDS = 50
MAX_PROJECTS = 50
JCR_QUARTILES = frozenset({"Q1", "Q2", "Q3", "Q4"})
VENUE_TYPES = frozenset({"conference", "workshop", "journal", "preprint", "unknown"})
READING_STATUSES = frozenset({"unread", "reading", "read"})

_LOCK = threading.RLock()

_DIRECTION_KEYWORDS: dict[str, tuple[str, ...]] = {
    "半监督学习": (
        "semi-supervised", "semi supervised", "pseudo-label", "pseudo label",
        "consistency regularization", "fixmatch", "mean teacher", "label propagation",
        "unlabeled data", "unlabelled data",
    ),
    "医学影像": (
        "medical image", "medical imaging", "mri", "ct scan", "radiograph", "x-ray",
        "pathology", "ultrasound", "radiology", "medical segmentation",
    ),
    "因果推断": (
        "causal inference", "counterfactual", "instrumental variable", "treatment effect",
        "causal effect", "confounding", "potential outcomes",
    ),
    "大语言模型": (
        "large language model", "large language models", "llm", "llms", "prompt engineering",
        "instruction tuning", "in-context learning", "language model",
    ),
    "计算机视觉": (
        "computer vision", "image classification", "object detection", "semantic segmentation",
        "visual recognition", "image generation", "diffusion model",
    ),
    "自然语言处理": (
        "natural language processing", "nlp", "machine translation", "text classification",
        "named entity recognition", "question answering",
    ),
    "强化学习": (
        "reinforcement learning", "policy gradient", "q-learning", "markov decision process",
        "reward model", "rlhf",
    ),
    "图神经网络": (
        "graph neural network", "graph neural networks", "gnn", "message passing",
        "graph representation learning",
    ),
    "联邦学习": (
        "federated learning", "federated averaging", "federated optimization",
        "decentralized learning",
    ),
    "多模态学习": (
        "multimodal", "multi-modal", "vision-language", "vision language", "image-text",
    ),
}

_VENUE_PRESETS: tuple[tuple[str, str, str, str], ...] = (
    (r"(?<![a-z0-9])(neurips|nips)(?![a-z0-9])", "NeurIPS", "conference", "A"),
    (r"(?<![a-z0-9])icml(?![a-z0-9])", "ICML", "conference", "A"),
    (r"(?<![a-z0-9])iclr(?![a-z0-9])", "ICLR", "conference", "A"),
    (r"(?<![a-z0-9])cvpr(?![a-z0-9])", "CVPR", "conference", "A"),
    (r"(?<![a-z0-9])iccv(?![a-z0-9])", "ICCV", "conference", "A"),
    (r"(?<![a-z0-9])eccv(?![a-z0-9])", "ECCV", "conference", "A"),
    (r"(?<![a-z0-9])aaai(?![a-z0-9])", "AAAI", "conference", "A"),
    (r"(?<![a-z0-9])ijcai(?![a-z0-9])", "IJCAI", "conference", "A"),
    (r"(?<![a-z0-9])acl(?![a-z0-9])", "ACL", "conference", "A"),
    (r"(?<![a-z0-9])emnlp(?![a-z0-9])", "EMNLP", "conference", "A"),
    (r"(?<![a-z0-9])kdd(?![a-z0-9])", "KDD", "conference", "A"),
    (r"(?<![a-z0-9])sigir(?![a-z0-9])", "SIGIR", "conference", "A"),
    (r"(?<![a-z0-9])tpami(?![a-z0-9])", "IEEE TPAMI", "journal", "A"),
    (r"(?<![a-z0-9])jmlr(?![a-z0-9])", "JMLR", "journal", "A"),
)


class LibraryError(ValueError):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def library_root(config_path: Path) -> Path:
    return config_path.expanduser().parent / LIBRARY_DIRNAME


def _store_path(root: Path) -> Path:
    return root / "library.json"


def _files_dir(root: Path) -> Path:
    return root / "files"


def _empty_state() -> dict[str, Any]:
    return {
        "version": SCHEMA_VERSION,
        "revision": 0,
        "papers": [],
        "directions": [],
        "jcr": [],
        "scie": [],
        "folders": [],
        "settings": {},
    }


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex}"


def _norm(value: str) -> str:
    return " ".join(value.lower().replace("&", " and ").split())


def _norm_journal(value: str) -> str:
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", " ", value.lower()).strip()


def _load(root: Path) -> dict[str, Any]:
    path = _store_path(root)
    if not path.exists():
        return _empty_state()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise LibraryError(500, "论文库索引无法读取") from exc
    if not isinstance(data, dict) or data.get("version") != SCHEMA_VERSION:
        raise LibraryError(500, "论文库索引版本不受支持")
    for key in ("papers", "directions", "jcr", "scie", "folders"):
        if not isinstance(data.get(key), list):
            data[key] = []
    if not isinstance(data.get("settings"), dict):
        data["settings"] = {}
    return data


def _write(root: Path, data: dict[str, Any]) -> None:
    path = _store_path(root)
    try:
        root.mkdir(parents=True, exist_ok=True)
        data["revision"] = int(data.get("revision") or 0) + 1
        payload = json.dumps(data, ensure_ascii=False, indent=2)
        fd, temporary = tempfile.mkstemp(prefix=".library.", suffix=".tmp", dir=root)
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
                handle.write(payload)
                handle.write("\n")
            os.replace(temporary, path)
        except BaseException:
            try:
                os.unlink(temporary)
            except OSError:
                pass
            raise
    except OSError as exc:
        raise LibraryError(500, "论文库索引保存失败") from exc


def _text(value: Any, *, limit: int, field: str, allow_empty: bool = True) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise LibraryError(400, f"{field} 必须是文本")
    text = value.strip()
    if not allow_empty and not text:
        raise LibraryError(400, f"{field} 不能为空")
    if len(text) > limit:
        raise LibraryError(400, f"{field} 过长")
    return text


def _str_list(value: Any, *, limit: int, field: str) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise LibraryError(400, f"{field} 必须是列表")
    result: list[str] = []
    for item in value[:limit]:
        if isinstance(item, str) and item.strip():
            result.append(item.strip()[:300])
    return list(dict.fromkeys(result))


def _pdf_metadata(path: Path) -> dict[str, Any]:
    info: dict[str, Any] = {
        "pages": 0,
        "title": "",
        "authors": [],
        "abstract": "",
        "keywords": [],
        "doi": "",
        "arxiv_id": "",
        "year": None,
        "text": "",
    }
    if PdfReader is None:
        return info
    try:
        reader = PdfReader(str(path), strict=False)
        info["pages"] = len(reader.pages)
        meta = reader.metadata or {}
        title = meta.get("/Title") or ""
        author = meta.get("/Author") or ""
        if isinstance(title, str):
            info["title"] = title.strip()
        if isinstance(author, str):
            info["authors"] = [
                part.strip() for part in re.split(r"[;,]", author) if part.strip()
            ][:MAX_AUTHORS]
        first = reader.pages[0].extract_text() or ""
        second = reader.pages[1].extract_text() if len(reader.pages) > 1 else ""
        text = (first + "\n" + second)[:MAX_TEXT]
        info["text"] = text
        abstract = re.search(
            r"(?is)\babstract\b\s*[:.\-]?\s*(.*?)(?:\n\s*(?:1\s+)?introduction\b|\n\s*keywords?\b|$)",
            text,
        )
        if abstract:
            info["abstract"] = re.sub(r"\s+", " ", abstract.group(1)).strip()[:MAX_ABSTRACT]
        keywords = meta.get("/Keywords") or ""
        if isinstance(keywords, str):
            info["keywords"] = [
                part.strip()
                for part in re.split(r"[;,]", keywords)
                if part.strip()
            ][:MAX_KEYWORDS]
        doi = re.search(r"10\.\d{4,9}/[-._;()/:A-Za-z0-9]+", text)
        if doi:
            info["doi"] = doi.group(0).rstrip(".")
        arxiv = re.search(r"(?<!\d)(\d{4}\.\d{4,5})(v\d+)?(?!\d)", text) or re.search(
            r"(?<!\d)(\d{4}\.\d{4,5})(v\d+)?(?!\d)", path.name,
        )
        if arxiv:
            info["arxiv_id"] = arxiv.group(1) + (arxiv.group(2) or "")
    except Exception:
        pass
    return info


def _clean_title(value: str, fallback: str) -> str:
    title = re.sub(r"\s+", " ", value).strip()
    title = re.sub(r"^(?:Microsoft Word|arXiv:\S+)\s*[-–—:]?\s*", "", title, flags=re.I)
    title = re.sub(r"\.pdf$", "", title, flags=re.I)
    if len(title) >= 5:
        return title[:MAX_TITLE]
    cleaned = re.sub(r"[_-]+", " ", Path(fallback).stem)
    cleaned = re.sub(r"^\d{4}\.\d{4,5}v?\d*\s*", "", cleaned)
    return (cleaned.strip() or Path(fallback).name)[:MAX_TITLE]


def _title_from_page(text: str) -> str:
    for line in text.splitlines()[:12]:
        line = re.sub(r"\s+", " ", line).strip()
        if (
            10 <= len(line) <= 240
            and not line.lower().startswith(("arxiv", "doi", "http", "www"))
            and not re.match(r"^[\d\s.,:;]+$", line)
        ):
            return line
    return ""


def _year_from_name(name: str, text: str = "") -> int | None:
    arxiv = re.search(r"(?<!\d)(\d{2})(\d{2})\.\d{4,5}(?!\d)", name)
    if arxiv:
        year = 2000 + int(arxiv.group(1))
        if 2000 <= year <= datetime.now().year + 1:
            return year
    for match in re.finditer(r"(?<!\d)(19|20)\d{2}(?!\d)", name):
        year = int(match.group(0))
        if 1950 <= year <= datetime.now().year + 1:
            return year
    return None


def _arxiv_base(value: str) -> str:
    match = re.search(r"(\d{4}\.\d{4,5})", value or "")
    return match.group(1) if match else ""


def _detect_venue(name: str, text: str) -> tuple[str, str, str]:
    haystack = f"{name}\n{text[:4000]}".lower()
    for pattern, label, venue_type, ccf in _VENUE_PRESETS:
        if re.search(pattern, haystack):
            return label, venue_type, ccf
    return "", "unknown", "unknown"


def _ensure_direction(data: dict[str, Any], name: str) -> dict[str, Any]:
    cleaned = name.strip()[:80]
    if not cleaned:
        raise LibraryError(400, "方向名不能为空")
    key = _norm(cleaned)
    for direction in data["directions"]:
        names = [direction.get("name", ""), *direction.get("aliases", [])]
        if any(_norm(str(candidate)) == key for candidate in names if candidate):
            return direction
    direction = {
        "id": _new_id("dr"),
        "name": cleaned,
        "aliases": [],
        "created_at": _now(),
    }
    data["directions"].append(direction)
    return direction


def _classify(state: dict[str, Any], paper: dict[str, Any], text: str) -> None:
    haystack = " ".join([
        paper.get("title", ""),
        paper.get("abstract", ""),
        " ".join(paper.get("keywords", [])),
        text[:8000],
    ]).lower()
    matched: list[str] = []
    for name, keywords in _DIRECTION_KEYWORDS.items():
        if any(keyword in haystack for keyword in keywords):
            matched.append(name)
    if not matched:
        paper["status"] = "uncategorized"
        paper["classification_source"] = "local"
        return
    ids = [str(_ensure_direction(state, name)["id"]) for name in matched]
    paper["direction_ids"] = list(dict.fromkeys([*paper.get("direction_ids", []), *ids]))
    paper["status"] = "classified"
    paper["classification_source"] = "local"


def _read_pdf(path: Path) -> dict[str, Any]:
    if path.suffix.lower() != ".pdf":
        raise LibraryError(415, "只支持 PDF")
    try:
        size = path.stat().st_size
    except OSError as exc:
        raise LibraryError(404, "文件不存在") from exc
    if size <= 0:
        raise LibraryError(400, "文件为空")
    if size > MAX_PDF_BYTES:
        raise LibraryError(413, "PDF 过大（上限 200 MiB）")
    info = _pdf_metadata(path)
    title = _clean_title(
        info["title"] or _title_from_page(info["text"]), path.name,
    )
    venue, venue_type, ccf = _detect_venue(path.name, info["text"])
    year = _year_from_name(path.name, info["text"])
    return {
        **info,
        "title": title,
        "venue": venue,
        "venue_type": venue_type,
        "ccf": ccf,
        "year": year,
        "size": size,
        "sha256": _sha256(path),
    }


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _find_version(state: dict[str, Any], sha256: str) -> tuple[dict[str, Any], dict[str, Any]] | None:
    for paper in state["papers"]:
        for version in paper.get("versions", []):
            if version.get("sha256") == sha256:
                return paper, version
    return None


def _find_paper_for_import(
    state: dict[str, Any], arxiv_id: str, doi: str,
) -> dict[str, Any] | None:
    arxiv_base = _arxiv_base(arxiv_id)
    for paper in state["papers"]:
        if doi and paper.get("doi") and _norm(paper["doi"]) == _norm(doi):
            return paper
        if arxiv_base and _arxiv_base(str(paper.get("arxiv_id") or "")) == arxiv_base:
            return paper
        for version in paper.get("versions", []):
            if doi and version.get("doi") and _norm(version["doi"]) == _norm(doi):
                return paper
            if arxiv_base and _arxiv_base(str(version.get("arxiv_id") or "")) == arxiv_base:
                return paper
    return None


def _copy_pdf(root: Path, source: Path, sha256: str) -> str:
    directory = _files_dir(root)
    directory.mkdir(parents=True, exist_ok=True)
    destination = directory / f"{sha256}.pdf"
    if not destination.exists() or destination.stat().st_size == 0:
        fd, temporary = tempfile.mkstemp(prefix=".pdf.", suffix=".tmp", dir=directory)
        os.close(fd)
        try:
            shutil.copyfile(source, temporary)
            os.replace(temporary, destination)
        except BaseException:
            try:
                os.unlink(temporary)
            except OSError:
                pass
            raise
    return destination.relative_to(root).as_posix()


def _import_pdf_state(
    root: Path, state: dict[str, Any], source: Path, origin: str,
) -> dict[str, Any]:
    try:
        source = source.expanduser().resolve(strict=True)
    except OSError as exc:
        raise LibraryError(404, "文件不存在") from exc
    info = _read_pdf(source)
    if origin == "upload":
        with source.open("rb") as stream:
            if b"%PDF-" not in stream.read(1024) or (PdfReader and not info.get("pages")):
                raise LibraryError(415, "文件不是可读取的 PDF")
    sha = info["sha256"]
    existing = _find_version(state, sha)
    if existing is not None:
        paper, version = existing
        if paper.get("withdrawn_at") and origin in {"manual", "upload"}:
            version["file"] = _copy_pdf(root, source, sha)
            paper.pop("withdrawn_at")
            paper["updated_at"] = _now()
        return {"status": "duplicate", "paper_id": paper["id"], "version_id": version["id"]}

    file = _copy_pdf(root, source, sha)
    paper = _find_paper_for_import(state, info.get("arxiv_id", ""), info.get("doi", ""))
    version = {
        "id": _new_id("pv"),
        "sha256": sha,
        "file": file,
        "original_path": "" if origin == "upload" else str(source),
        "original_name": source.name,
        "imported_at": _now(),
        "arxiv_id": info.get("arxiv_id", ""),
        "doi": info.get("doi", ""),
        "year": info.get("year"),
        "venue": info.get("venue", ""),
        "venue_type": info.get("venue_type", "unknown"),
        "pages": info.get("pages", 0),
        "size": info.get("size", 0),
        "label": "",
        "reading_progress": None,
    }
    new_paper = paper is None
    if paper is None:
        paper = {
            "id": _new_id("pp"),
            "title": info["title"],
            "authors": info.get("authors", []),
            "year": info.get("year"),
            "venue": info.get("venue", ""),
            "venue_type": info.get("venue_type", "unknown"),
            "issn": "",
            "eissn": "",
            "doi": info.get("doi", ""),
            "arxiv_id": info.get("arxiv_id", ""),
            "abstract": info.get("abstract", ""),
            "keywords": info.get("keywords", []),
            "ccf": {
                "category": info.get("ccf", "unknown"),
                "version": "2022" if info.get("ccf") in {"A", "B", "C"} else "",
                "note": "内置常用会刊映射，请核对目录版本" if info.get("ccf") in {"A", "B", "C"} else "",
            },
            "direction_ids": [],
            "project_paths": [],
            "versions": [],
            "status": "uncategorized",
            "classification_source": "none",
            "origin": origin,
            "reading_status": "unread",
            "starred": False,
            "last_read_at": None,
            "created_at": _now(),
            "updated_at": _now(),
        }
        state["papers"].append(paper)
        _classify(state, paper, info.get("text", ""))
    else:
        for field, fallback in (
            ("title", info.get("title")),
            ("abstract", info.get("abstract")),
            ("doi", info.get("doi")),
            ("arxiv_id", info.get("arxiv_id")),
            ("venue", info.get("venue")),
        ):
            if not paper.get(field) and fallback:
                paper[field] = fallback
        if not paper.get("authors") and info.get("authors"):
            paper["authors"] = info["authors"]
        if paper.get("year") is None and info.get("year"):
            paper["year"] = info["year"]
        if paper.get("venue_type") in {None, "", "unknown"} and info.get("venue_type") not in {None, "", "unknown"}:
            paper["venue_type"] = info["venue_type"]
        if not paper.get("direction_ids"):
            _classify(state, paper, info.get("text", ""))
    if not version["label"]:
        version["label"] = f"版本 {len(paper['versions']) + 1}"
    paper["versions"].append(version)
    paper["updated_at"] = _now()
    return {
        "status": "imported" if new_paper else "version",
        "paper_id": paper["id"],
        "version_id": version["id"],
    }


def _arxiv_id(value: str) -> str:
    match = re.search(r"(\d{4}\.\d{4,5})(v\d+)?", value or "")
    return (match.group(1) + (match.group(2) or "")) if match else ""


def _fetch_arxiv_metadata(arxiv_id: str) -> dict[str, Any]:
    base = _arxiv_base(arxiv_id)
    if not base:
        return {}
    url = f"https://export.arxiv.org/api/query?id_list={base}"
    try:
        request = urllib.request.Request(
            url, headers={"User-Agent": "personal-research-agent/1.0"},
        )
        with urllib.request.urlopen(request, timeout=30) as response:
            payload = response.read(2_000_000)
        root = ET.fromstring(payload)
        atom = "{http://www.w3.org/2005/Atom}"
        entry = root.find(f"{atom}entry")
        if entry is None:
            return {}
        title = " ".join((entry.findtext(f"{atom}title") or "").split())
        summary = " ".join((entry.findtext(f"{atom}summary") or "").split())
        authors = [
            " ".join((author.findtext(f"{atom}name") or "").split())
            for author in entry.findall(f"{atom}author")
        ]
        published = entry.findtext(f"{atom}published") or ""
        year = int(published[:4]) if published[:4].isdigit() else None
        return {
            "title": title,
            "abstract": summary,
            "authors": [author for author in authors if author],
            "year": year,
            "arxiv_id": base,
        }
    except Exception:
        return {}


def _download_arxiv_pdf(root: Path, arxiv_id: str) -> Path | None:
    base = _arxiv_base(arxiv_id)
    if not base:
        return None
    directory = root / "tmp"
    directory.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix="arxiv-", suffix=".pdf", dir=directory)
    os.close(fd)
    target = Path(temporary)
    try:
        request = urllib.request.Request(
            f"https://arxiv.org/pdf/{base}",
            headers={"User-Agent": "personal-research-agent/1.0"},
        )
        with urllib.request.urlopen(request, timeout=90) as response:
            size = 0
            with target.open("wb") as handle:
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > MAX_PDF_BYTES:
                        raise LibraryError(413, "arXiv PDF 过大")
                    handle.write(chunk)
        return target if target.stat().st_size > 0 else None
    except Exception:
        try:
            target.unlink()
        except OSError:
            pass
        return None


def _create_bibliographic_paper(
    state: dict[str, Any], metadata: dict[str, Any], arxiv_id: str, title_hint: str,
) -> dict[str, Any]:
    title = (metadata.get("title") or title_hint or f"arXiv {arxiv_id}").strip()
    paper = {
        "id": _new_id("pp"),
        "title": title[:MAX_TITLE],
        "authors": list(metadata.get("authors") or [])[:MAX_AUTHORS],
        "year": metadata.get("year"),
        "venue": "arXiv",
        "venue_type": "preprint",
        "issn": "",
        "eissn": "",
        "doi": "",
        "arxiv_id": arxiv_id,
        "abstract": str(metadata.get("abstract") or "")[:MAX_ABSTRACT],
        "keywords": [],
        "ccf": {"category": "unknown", "version": "", "note": ""},
        "direction_ids": [],
        "project_paths": [],
        "versions": [],
        "status": "uncategorized",
        "classification_source": "none",
        "origin": "morning",
        "reading_status": "unread",
        "starred": False,
        "last_read_at": None,
        "created_at": _now(),
        "updated_at": _now(),
    }
    state["papers"].append(paper)
    _classify(state, paper, paper["title"] + " " + paper["abstract"])
    return paper


def collect_arxiv(root: Path, raw_url: str, title_hint: str = "") -> dict[str, Any]:
    arxiv_id = _arxiv_id(raw_url)
    if not arxiv_id:
        raise LibraryError(400, "链接中没有 arXiv 标识")
    with _LOCK:
        state = _load(root)
        existing = _find_paper_for_import(state, arxiv_id, "")
        if existing is not None:
            return {
                "status": "exists",
                "paper_id": existing["id"],
                "has_pdf": any(
                    (root / str(version.get("file") or "")).is_file()
                    for version in existing.get("versions", [])
                ),
            }
        metadata = _fetch_arxiv_metadata(arxiv_id)
        pdf = _download_arxiv_pdf(root, arxiv_id)
        paper: dict[str, Any] | None = None
        if pdf is not None:
            try:
                imported = _import_pdf_state(root, state, pdf, "morning")
                paper = next(
                    (item for item in state["papers"] if item["id"] == imported["paper_id"]),
                    None,
                )
            except LibraryError:
                paper = None
            finally:
                try:
                    pdf.unlink()
                except OSError:
                    pass
        if paper is None:
            paper = _create_bibliographic_paper(state, metadata, arxiv_id, title_hint)
        if metadata:
            for field in ("title", "abstract", "authors", "year"):
                if metadata.get(field):
                    paper[field] = metadata[field]
            paper["arxiv_id"] = arxiv_id
            if paper.get("venue_type") in {None, "", "unknown"}:
                paper["venue_type"] = "preprint"
                paper["venue"] = "arXiv"
        paper["updated_at"] = _now()
        _write(root, state)
        return {
            "status": "imported" if paper.get("versions") else "bibliographic",
            "paper_id": paper["id"],
            "has_pdf": bool(paper.get("versions")),
        }


def import_file(root: Path, raw_path: str, origin: str = "manual") -> dict[str, Any]:
    path = Path(raw_path)
    with _LOCK:
        state = _load(root)
        result = _import_pdf_state(root, state, path, origin)
        _write(root, state)
        result["revision"] = state.get("revision", 0)
        return result


def scan_folder(root: Path, raw_path: str) -> dict[str, Any]:
    folder = Path(raw_path).expanduser()
    try:
        folder = folder.resolve(strict=True)
    except OSError as exc:
        raise LibraryError(404, "收录目录不存在") from exc
    if not folder.is_dir():
        raise LibraryError(400, "收录目录不是文件夹")
    with _LOCK:
        state = _load(root)
        imported = duplicates = versions = failed = 0
        errors: list[str] = []
        for pdf in list(folder.rglob("*.pdf"))[:MAX_SCAN_FILES]:
            if ".research" in pdf.parts or "library" in pdf.parts:
                continue
            try:
                result = _import_pdf_state(root, state, pdf, "folder")
                if result["status"] == "duplicate":
                    duplicates += 1
                elif result["status"] == "version":
                    versions += 1
                else:
                    imported += 1
            except LibraryError as exc:
                failed += 1
                if len(errors) < 20:
                    errors.append(f"{pdf.name}: {exc.message}")
            except Exception as exc:
                failed += 1
                if len(errors) < 20:
                    errors.append(f"{pdf.name}: {exc}")
        folder_record = next(
            (item for item in state["folders"] if item.get("path") == str(folder)), None,
        )
        if folder_record is None:
            folder_record = {"path": str(folder), "enabled": True}
            state["folders"].append(folder_record)
        folder_record["last_scan"] = _now()
        folder_record["last_result"] = {
            "imported": imported, "duplicates": duplicates,
            "versions": versions, "failed": failed, "total": imported + duplicates + versions + failed,
        }
        _write(root, state)
        return {
            "folder": str(folder), "imported": imported, "duplicates": duplicates,
            "versions": versions, "failed": failed, "errors": errors,
            "revision": state.get("revision", 0),
        }


def _direction_name(state: dict[str, Any], direction_id: str) -> str:
    for direction in state["directions"]:
        if direction.get("id") == direction_id:
            return str(direction.get("name") or "")
    return ""


def _journal_matches(paper: dict[str, Any], record: dict[str, Any]) -> bool:
    paper_issn = _norm(str(paper.get("issn") or ""))
    paper_eissn = _norm(str(paper.get("eissn") or ""))
    record_issn = _norm(str(record.get("issn") or ""))
    record_eissn = _norm(str(record.get("eissn") or ""))
    if paper_issn and record_issn and paper_issn == record_issn:
        return True
    if paper_eissn and record_eissn and paper_eissn == record_eissn:
        return True
    if paper_issn and record_eissn and paper_issn == record_eissn:
        return True
    if paper_eissn and record_issn and paper_eissn == record_issn:
        return True
    return _norm_journal(str(paper.get("venue") or "")) == _norm_journal(
        str(record.get("journal_name") or ""),
    )


def _jcr_for(state: dict[str, Any], paper: dict[str, Any]) -> list[dict[str, Any]]:
    if paper.get("venue_type") not in {"journal", "unknown", ""}:
        return []
    return [
        {
            "id": record["id"],
            "year": record.get("year"),
            "subject": record.get("subject"),
            "quartile": record.get("quartile"),
            "source": record.get("source"),
            "manual": bool(record.get("manual")),
        }
        for record in state["jcr"]
        if _journal_matches(paper, record)
    ]


def _scie_for(state: dict[str, Any], paper: dict[str, Any]) -> tuple[str, list[dict[str, Any]]]:
    if paper.get("venue_type") in {"conference", "workshop", "preprint"}:
        return "not_applicable", []
    records = [
        {
            "id": record["id"],
            "covered_from": record.get("covered_from"),
            "covered_to": record.get("covered_to"),
            "evidence": record.get("evidence"),
            "manual": bool(record.get("manual")),
        }
        for record in state["scie"]
        if _journal_matches(paper, record)
    ]
    year = paper.get("year")
    if not records:
        return "unverified", []
    if not isinstance(year, int):
        return "unverified", records
    has_period = False
    for record in records:
        start = re.search(r"(19|20)\d{2}", str(record.get("covered_from") or ""))
        end = re.search(r"(19|20)\d{2}", str(record.get("covered_to") or ""))
        if start:
            has_period = True
            from_year = int(start.group(0))
            to_year = int(end.group(0)) if end else None
            if year >= from_year and (to_year is None or year <= to_year):
                return "covered", records
    if has_period:
        return "not_covered", records
    return "unverified", records


def _paper_summary(root: Path, state: dict[str, Any], paper: dict[str, Any]) -> dict[str, Any]:
    directions = [
        {"id": direction["id"], "name": direction.get("name", "")}
        for direction in state["directions"]
        if direction.get("id") in paper.get("direction_ids", [])
    ]
    jcr = _jcr_for(state, paper)
    scie_status, scie = _scie_for(state, paper)
    versions = paper.get("versions", [])
    primary = versions[0] if versions else None
    progress = primary.get("reading_progress") if isinstance(primary, dict) else None
    return {
        "id": paper["id"],
        "title": paper.get("title", ""),
        "authors": paper.get("authors", []),
        "year": paper.get("year"),
        "venue": paper.get("venue", ""),
        "venue_type": paper.get("venue_type", "unknown"),
        "ccf": paper.get("ccf", {}),
        "directions": directions,
        "jcr": jcr,
        "scie_status": scie_status,
        "scie": scie,
        "has_pdf": bool(primary and (root / str(primary.get("file") or "")).is_file()),
        "version_count": len(versions),
        "primary_version_id": primary.get("id") if primary else None,
        "reading_status": paper.get("reading_status", "unread"),
        "starred": bool(paper.get("starred")),
        "last_read_at": paper.get("last_read_at"),
        "progress": progress if isinstance(progress, dict) else None,
        "created_at": paper.get("created_at", ""),
        "updated_at": paper.get("updated_at", ""),
        "status": paper.get("status", "uncategorized"),
        "withdrawn": bool(paper.get("withdrawn_at")),
        "withdrawn_at": paper.get("withdrawn_at"),
    }


def state_summary(root: Path) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        papers = [paper for paper in state["papers"] if not paper.get("withdrawn_at")]
        shelves = []
        for direction in state["directions"]:
            members = [
                paper for paper in papers
                if direction["id"] in paper.get("direction_ids", [])
            ]
            members.sort(key=lambda paper: paper.get("created_at", ""), reverse=True)
            shelves.append({
                "id": direction["id"],
                "name": direction.get("name", ""),
                "count": len(members),
                "recent": [
                    {"id": paper["id"], "title": paper.get("title", "")}
                    for paper in members[:3]
                ],
            })
        shelves.sort(key=lambda shelf: (-shelf["count"], shelf["name"]))
        recently_read = sorted(
            (paper for paper in papers if paper.get("last_read_at")),
            key=lambda paper: str(paper.get("last_read_at") or ""),
            reverse=True,
        )[:6]
        return {
            "recent_count": sum(bool(p.get("last_read_at")) for p in papers),
            "starred_count": sum(bool(p.get("starred")) for p in papers),
            "total": len(papers),
            "uncategorized": sum(1 for paper in papers if paper.get("status") == "uncategorized"),
            "shelves": [shelf for shelf in shelves if shelf["count"] > 0],
            "recent": [
                {
                    "id": paper["id"],
                    "title": paper.get("title", ""),
                    "last_read_at": paper.get("last_read_at"),
                    "progress": (
                        paper["versions"][0].get("reading_progress")
                        if paper.get("versions") else None
                    ),
                }
                for paper in recently_read
            ],
            "folders": state["folders"],
            "jcr_count": len(state["jcr"]),
            "scie_count": len(state["scie"]),
            "jcr_records": state["jcr"],
            "scie_records": state["scie"],
            "settings": state["settings"],
        }


def list_papers(
    root: Path,
    *,
    direction_id: str | None = None,
    status: str | None = None,
    query: str = "",
    withdrawn: bool = False,
) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        needle = query.strip().lower()
        results = []
        for paper in state["papers"]:
            if bool(paper.get("withdrawn_at")) != withdrawn:
                continue
            if direction_id and direction_id not in paper.get("direction_ids", []):
                continue
            if status and paper.get("status") != status:
                continue
            if needle:
                haystack = " ".join([
                    paper.get("title", ""),
                    " ".join(paper.get("authors", [])),
                    paper.get("venue", ""),
                    paper.get("doi", ""),
                    paper.get("arxiv_id", ""),
                    paper.get("abstract", ""),
                ]).lower()
                if needle not in haystack:
                    continue
            results.append(_paper_summary(root, state, paper))
        results.sort(key=lambda paper: paper.get("created_at", ""), reverse=True)
        return {"papers": results, "revision": state.get("revision", 0)}


def wiki_candidates(root: Path, *, include_unavailable: bool = False) -> list[dict[str, Any]]:
    """Read catalogue identities, with an option to include non-indexable entries."""
    with _LOCK:
        state = _load(root)
        candidates = []
        for paper in state["papers"]:
            if paper.get("withdrawn_at"):
                continue
            versions = paper.get("versions") or []
            # Keep the bibliographic identity available as a predecessor after
            # a paper gains its first PDF, without indexing it as a new version.
            for version in [{}, *versions]:
                paper_id = paper["id"]
                version_id = version.get("id")
                indexable = bool(version.get("file") and (root / version["file"]).is_file()) if version else not versions
                if not indexable and not include_unavailable:
                    continue
                candidates.append({
                    "identity": f"paper:{paper_id}:{version_id or 'metadata'}",
                    "paper_id": paper_id,
                    "version_id": version_id,
                    "title": paper.get("title") or "论文",
                    "abstract": paper.get("abstract") or "",
                    "page_count": version.get("pages", 0),
                    "checksum": version.get("sha256", ""),
                    "imported_at": version.get("imported_at", ""),
                    "doi": version.get("doi") or paper.get("doi", ""),
                    "arxiv_id": version.get("arxiv_id") or paper.get("arxiv_id", ""),
                    "year": version.get("year") or paper.get("year"),
                    "venue": version.get("venue") or paper.get("venue", ""),
                    "authors": paper.get("authors") or [],
                    "indexable": indexable,
                })
        return candidates


def _title_tokens(value: str) -> set[str]:
    stop = {"a", "an", "the", "of", "for", "and", "with", "on", "in", "to", "via", "using"}
    tokens = {
        token for token in re.findall(r"[a-z0-9]+", value.lower())
        if len(token) > 2 and token not in stop
    }
    return tokens


def set_classification_consent(root: Path, provider: str) -> dict[str, Any]:
    provider_name = str(provider or "").strip()
    if not provider_name:
        raise LibraryError(400, "缺少模型服务商")
    with _LOCK:
        state = _load(root)
        state["settings"]["model_classification"] = {
            "provider": provider_name,
            "granted_at": _now(),
        }
        _write(root, state)
        return {"settings": state["settings"]}


def revoke_classification_consent(root: Path) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        state["settings"].pop("model_classification", None)
        _write(root, state)
        return {"settings": state["settings"]}


def classification_consent(root: Path) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        record = state["settings"].get("model_classification")
        return record if isinstance(record, dict) else {}


def set_full_text_consent(root: Path, provider: str) -> dict[str, Any]:
    provider_name = str(provider or "").strip()
    if not provider_name:
        raise LibraryError(400, "缺少模型服务商")
    with _LOCK:
        state = _load(root)
        state["settings"]["full_text_processing"] = {
            "provider": provider_name,
            "granted_at": _now(),
            "scopes": ["translation", "speed_read", "ask"],
        }
        _write(root, state)
        return {"settings": state["settings"]}


def revoke_full_text_consent(root: Path) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        state["settings"].pop("full_text_processing", None)
        _write(root, state)
        return {"settings": state["settings"]}


def full_text_consent(root: Path) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        record = state["settings"].get("full_text_processing")
        return record if isinstance(record, dict) else {}


def uncategorized_papers(root: Path, limit: int = 10) -> list[dict[str, Any]]:
    with _LOCK:
        state = _load(root)
        return [
            {
                "id": paper["id"],
                "title": paper.get("title", ""),
                "abstract": paper.get("abstract", ""),
                "keywords": paper.get("keywords", []),
            }
            for paper in state["papers"]
            if paper.get("status") == "uncategorized" and not paper.get("withdrawn_at")
        ][:limit]


def apply_model_directions(
    root: Path, assignments: list[dict[str, Any]], provider: str,
) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        by_id = {paper["id"]: paper for paper in state["papers"]}
        updated = 0
        for item in assignments:
            paper = by_id.get(str(item.get("paper_id") or ""))
            if paper is None or paper.get("withdrawn_at"):
                continue
            names = _str_list(item.get("directions"), limit=8, field="directions")
            ids: list[str] = []
            clean_names: list[str] = []
            for name in names:
                cleaned = name.strip()[:80]
                if not cleaned:
                    continue
                ids.append(str(_ensure_direction(state, cleaned)["id"]))
                clean_names.append(cleaned)
            if not ids:
                continue
            paper["direction_ids"] = list(dict.fromkeys(ids))
            paper["status"] = "classified"
            paper["classification_source"] = "model"
            paper["classification_provider"] = str(provider or "")
            paper["keywords"] = list(dict.fromkeys([
                *paper.get("keywords", []), *clean_names,
            ]))
            paper["updated_at"] = _now()
            updated += 1
        _write(root, state)
        return {"classified": updated, "directions": state["directions"]}


def merge_candidates(root: Path, paper_id: str) -> list[dict[str, Any]]:
    with _LOCK:
        state = _load(root)
        paper = next((item for item in state["papers"] if item["id"] == paper_id), None)
        if paper is None:
            return []
        tokens = _title_tokens(str(paper.get("title") or ""))
        authors = {_norm(str(author)) for author in paper.get("authors", []) if author}
        candidates: list[dict[str, Any]] = []
        for other in state["papers"]:
            if other["id"] == paper_id or other.get("withdrawn_at"):
                continue
            other_tokens = _title_tokens(str(other.get("title") or ""))
            shared = len(tokens & other_tokens)
            union = len(tokens | other_tokens) or 1
            similarity = shared / union
            shared_authors = authors & {
                _norm(str(author)) for author in other.get("authors", []) if author
            }
            same_year = (
                paper.get("year") is not None and paper.get("year") == other.get("year")
            )
            if similarity >= 0.55 or (shared_authors and same_year):
                reason = (
                    f"题名相似 {int(similarity * 100)}%"
                    if similarity >= 0.55
                    else f"共同作者 {len(shared_authors)} 位、同年"
                )
                candidates.append({
                    "id": other["id"],
                    "title": other.get("title", ""),
                    "year": other.get("year"),
                    "authors": other.get("authors", []),
                    "venue": other.get("venue", ""),
                    "version_count": len(other.get("versions", [])),
                    "reason": reason,
                    "score": round(similarity, 3),
                })
        candidates.sort(key=lambda item: item["score"], reverse=True)
        return candidates[:10]


def paper_detail(root: Path, paper_id: str) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        paper = next((item for item in state["papers"] if item["id"] == paper_id), None)
        if paper is None:
            raise LibraryError(404, "论文条目不存在")
        summary = _paper_summary(root, state, paper)
        versions = []
        for version in paper.get("versions", []):
            path = root / str(version.get("file") or "")
            versions.append({
                "id": version["id"],
                "label": version.get("label") or "PDF",
                "original_name": version.get("original_name", ""),
                "original_path": version.get("original_path", ""),
                "imported_at": version.get("imported_at", ""),
                "arxiv_id": version.get("arxiv_id", ""),
                "doi": version.get("doi", ""),
                "year": version.get("year"),
                "venue": version.get("venue", ""),
                "pages": version.get("pages", 0),
                "size": version.get("size", 0),
                "reading_progress": version.get("reading_progress"),
                "available": path.is_file(),
            })
        return {
            **summary,
            "abstract": paper.get("abstract", ""),
            "doi": paper.get("doi", ""),
            "arxiv_id": paper.get("arxiv_id", ""),
            "issn": paper.get("issn", ""),
            "eissn": paper.get("eissn", ""),
            "keywords": paper.get("keywords", []),
            "project_paths": paper.get("project_paths", []),
            "versions": versions,
            "classification_source": paper.get("classification_source", "none"),
            "merge_candidates": merge_candidates(root, paper_id),
            "jcr_records": [record for record in state["jcr"] if _journal_matches(paper, record)],
            "scie_records": [record for record in state["scie"] if _journal_matches(paper, record)],
        }


def update_paper(root: Path, paper_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        paper = next((item for item in state["papers"] if item["id"] == paper_id), None)
        if paper is None:
            raise LibraryError(404, "论文条目不存在")
        for field, limit, required in (
            ("title", MAX_TITLE, True),
            ("venue", 300, False),
            ("doi", 200, False),
            ("arxiv_id", 100, False),
            ("issn", 40, False),
            ("eissn", 40, False),
        ):
            if field in payload:
                paper[field] = _text(payload.get(field), limit=limit, field=field, allow_empty=not required)
        if "authors" in payload:
            paper["authors"] = _str_list(payload.get("authors"), limit=MAX_AUTHORS, field="authors")
        if "keywords" in payload:
            paper["keywords"] = _str_list(payload.get("keywords"), limit=MAX_KEYWORDS, field="keywords")
        if "abstract" in payload:
            paper["abstract"] = _text(payload.get("abstract"), limit=MAX_ABSTRACT, field="abstract")
        if "year" in payload:
            value = payload.get("year")
            if value in (None, ""):
                paper["year"] = None
            elif isinstance(value, int) and not isinstance(value, bool) and 1900 <= value <= 2100:
                paper["year"] = value
            else:
                raise LibraryError(400, "年份无效")
        if "venue_type" in payload:
            value = payload.get("venue_type")
            if value not in VENUE_TYPES:
                raise LibraryError(400, "发表类型无效")
            paper["venue_type"] = value
        if "ccf" in payload and isinstance(payload["ccf"], dict):
            ccf = payload["ccf"]
            category = ccf.get("category")
            if category not in {"A", "B", "C", "none", "unknown"}:
                raise LibraryError(400, "CCF 类别无效")
            paper["ccf"] = {
                "category": category,
                "version": _text(ccf.get("version"), limit=40, field="ccf.version"),
                "note": _text(ccf.get("note"), limit=300, field="ccf.note"),
            }
        if "direction_names" in payload:
            names = _str_list(payload.get("direction_names"), limit=30, field="direction_names")
            ids = [str(_ensure_direction(state, name)["id"]) for name in names]
            paper["direction_ids"] = list(dict.fromkeys(ids))
            paper["status"] = "classified" if paper["direction_ids"] else "uncategorized"
            paper["classification_source"] = "manual"
        paper["updated_at"] = _now()
        _write(root, state)
    return paper_detail(root, paper_id)


def direction_rename(root: Path, direction_id: str, name: str) -> dict[str, Any]:
    new_name = _text(name, limit=80, field="name", allow_empty=False)
    with _LOCK:
        state = _load(root)
        direction = next((item for item in state["directions"] if item["id"] == direction_id), None)
        if direction is None:
            raise LibraryError(404, "研究方向不存在")
        old_name = direction.get("name", "")
        direction["name"] = new_name
        if old_name and old_name != new_name and old_name not in direction["aliases"]:
            direction["aliases"].append(old_name)
        _write(root, state)
        return {"direction": direction, "directions": state["directions"]}


def direction_merge(root: Path, source_id: str, target_id: str) -> dict[str, Any]:
    if source_id == target_id:
        raise LibraryError(400, "不能合并到自身")
    with _LOCK:
        state = _load(root)
        source = next((item for item in state["directions"] if item["id"] == source_id), None)
        target = next((item for item in state["directions"] if item["id"] == target_id), None)
        if source is None or target is None:
            raise LibraryError(404, "研究方向不存在")
        target_aliases = set(target.get("aliases", []))
        target_aliases.update([source.get("name", ""), *source.get("aliases", [])])
        target["aliases"] = [item for item in target_aliases if item and item != target.get("name")]
        for paper in state["papers"]:
            ids = paper.get("direction_ids", [])
            if source_id in ids:
                paper["direction_ids"] = list(dict.fromkeys([
                    target_id if item == source_id else item for item in ids
                ]))
                paper["updated_at"] = _now()
        state["directions"] = [item for item in state["directions"] if item["id"] != source_id]
        _write(root, state)
        return {"directions": state["directions"]}


def _journal_from_paper(root: Path, paper_id: str) -> tuple[str, str, str]:
    state = _load(root)
    paper = next((item for item in state["papers"] if item["id"] == paper_id), None)
    if paper is None:
        raise LibraryError(404, "论文条目不存在")
    return (
        str(paper.get("venue") or ""),
        str(paper.get("issn") or ""),
        str(paper.get("eissn") or ""),
    )


def jcr_upsert(root: Path, payload: dict[str, Any]) -> dict[str, Any]:
    paper_id = payload.get("paper_id")
    journal_name = _text(payload.get("journal_name"), limit=300, field="journal_name")
    issn = _text(payload.get("issn"), limit=40, field="issn")
    eissn = _text(payload.get("eissn"), limit=40, field="eissn")
    if paper_id and not journal_name:
        journal_name, issn0, eissn0 = _journal_from_paper(root, str(paper_id))
        issn = issn or issn0
        eissn = eissn or eissn0
    if not journal_name and not (issn or eissn):
        raise LibraryError(400, "缺少期刊名或 ISSN")
    year = payload.get("year")
    if not isinstance(year, int) or isinstance(year, bool) or not 1900 <= year <= 2100:
        raise LibraryError(400, "分区年份无效")
    subject = _text(payload.get("subject"), limit=160, field="subject", allow_empty=False)
    quartile = payload.get("quartile")
    if quartile not in JCR_QUARTILES:
        raise LibraryError(400, "分区必须为 Q1-Q4")
    source = _text(payload.get("source"), limit=300, field="source")
    manual = payload.get("manual") is True
    key = (_norm_journal(journal_name or issn or eissn), year, _norm(subject))
    with _LOCK:
        state = _load(root)
        existing = next(
            (record for record in state["jcr"]
             if (_norm_journal(str(record.get("journal_name") or record.get("issn") or "")) == key[0]
                 and record.get("year") == year and _norm(str(record.get("subject") or "")) == key[2])),
            None,
        )
        if existing is not None and existing.get("manual") and not manual:
            return {"record": existing, "jcr": state["jcr"], "kept_manual": True}
        record = existing or {
            "id": _new_id("jr"),
            "created_at": _now(),
        }
        record.update({
            "journal_name": journal_name,
            "issn": issn,
            "eissn": eissn,
            "year": year,
            "subject": subject,
            "quartile": quartile,
            "source": source,
            "manual": manual,
            "updated_at": _now(),
        })
        if existing is None:
            state["jcr"].append(record)
        _write(root, state)
        return {"record": record, "jcr": state["jcr"], "kept_manual": False}


def jcr_delete(root: Path, record_id: str) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        before = len(state["jcr"])
        state["jcr"] = [record for record in state["jcr"] if record.get("id") != record_id]
        if len(state["jcr"]) == before:
            raise LibraryError(404, "分区记录不存在")
        _write(root, state)
        return {"jcr": state["jcr"]}


def scie_upsert(root: Path, payload: dict[str, Any]) -> dict[str, Any]:
    paper_id = payload.get("paper_id")
    journal_name = _text(payload.get("journal_name"), limit=300, field="journal_name")
    issn = _text(payload.get("issn"), limit=40, field="issn")
    eissn = _text(payload.get("eissn"), limit=40, field="eissn")
    if paper_id and not journal_name:
        journal_name, issn0, eissn0 = _journal_from_paper(root, str(paper_id))
        issn = issn or issn0
        eissn = eissn or eissn0
    if not journal_name and not (issn or eissn):
        raise LibraryError(400, "缺少期刊名或 ISSN")
    covered_from = _text(payload.get("covered_from"), limit=20, field="covered_from", allow_empty=False)
    covered_to = _text(payload.get("covered_to"), limit=20, field="covered_to")
    evidence = _text(payload.get("evidence"), limit=500, field="evidence")
    manual = payload.get("manual") is True
    key = (_norm_journal(journal_name or issn or eissn), covered_from, covered_to)
    with _LOCK:
        state = _load(root)
        existing = next(
            (record for record in state["scie"]
             if (_norm_journal(str(record.get("journal_name") or record.get("issn") or "")) == key[0]
                 and str(record.get("covered_from") or "") == covered_from
                 and str(record.get("covered_to") or "") == covered_to)),
            None,
        )
        if existing is not None and existing.get("manual") and not manual:
            return {"record": existing, "scie": state["scie"], "kept_manual": True}
        record = existing or {"id": _new_id("sc"), "created_at": _now()}
        record.update({
            "journal_name": journal_name,
            "issn": issn,
            "eissn": eissn,
            "covered_from": covered_from,
            "covered_to": covered_to,
            "evidence": evidence,
            "manual": manual,
            "updated_at": _now(),
        })
        if existing is None:
            state["scie"].append(record)
        _write(root, state)
        return {"record": record, "scie": state["scie"], "kept_manual": False}


def scie_delete(root: Path, record_id: str) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        before = len(state["scie"])
        state["scie"] = [record for record in state["scie"] if record.get("id") != record_id]
        if len(state["scie"]) == before:
            raise LibraryError(404, "SCIE 记录不存在")
        _write(root, state)
        return {"scie": state["scie"]}


def link_project(root: Path, paper_id: str, project_path: str) -> dict[str, Any]:
    path = _text(project_path, limit=500, field="project_path", allow_empty=False)
    if not Path(path).expanduser().is_dir():
        raise LibraryError(404, "课题目录不存在")
    with _LOCK:
        state = _load(root)
        paper = next((item for item in state["papers"] if item["id"] == paper_id), None)
        if paper is None:
            raise LibraryError(404, "论文条目不存在")
        paths = paper.setdefault("project_paths", [])
        if path not in paths:
            if len(paths) >= MAX_PROJECTS:
                raise LibraryError(400, "关联课题过多")
            paths.append(path)
            paper["updated_at"] = _now()
            _write(root, state)
        return {"project_paths": paths, "paper": paper}


def unlink_project(root: Path, paper_id: str, project_path: str) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        paper = next((item for item in state["papers"] if item["id"] == paper_id), None)
        if paper is None:
            raise LibraryError(404, "论文条目不存在")
        paper["project_paths"] = [
            path for path in paper.get("project_paths", []) if path != project_path
        ]
        paper["updated_at"] = _now()
        _write(root, state)
        return {"project_paths": paper["project_paths"], "paper": paper}


def merge_papers(root: Path, source_id: str, target_id: str) -> dict[str, Any]:
    if source_id == target_id:
        raise LibraryError(400, "不能合并到自身")
    with _LOCK:
        state = _load(root)
        source = next((item for item in state["papers"] if item["id"] == source_id), None)
        target = next((item for item in state["papers"] if item["id"] == target_id), None)
        if source is None or target is None:
            raise LibraryError(404, "论文条目不存在")
        if source.get("withdrawn_at") or target.get("withdrawn_at"):
            raise LibraryError(409, "请先恢复论文，再合并条目")
        target_shas = {version.get("sha256") for version in target.get("versions", [])}
        for version in source.get("versions", []):
            if version.get("sha256") not in target_shas:
                target.setdefault("versions", []).append(version)
        target["project_paths"] = list(dict.fromkeys([
            *target.get("project_paths", []), *source.get("project_paths", []),
        ]))
        target["direction_ids"] = list(dict.fromkeys([
            *target.get("direction_ids", []), *source.get("direction_ids", []),
        ]))
        for field in ("abstract", "doi", "arxiv_id", "venue", "issn", "eissn"):
            if not target.get(field) and source.get(field):
                target[field] = source[field]
        if target.get("year") is None and source.get("year") is not None:
            target["year"] = source["year"]
        target["updated_at"] = _now()
        state["papers"] = [paper for paper in state["papers"] if paper["id"] != source_id]
        _write(root, state)
        return {"paper_id": target_id, "versions": target.get("versions", [])}


def set_paper_withdrawn(root: Path, paper_id: str, withdrawn: bool) -> dict[str, Any]:
    """Move a paper between the active catalogue and its recoverable list."""
    with _LOCK:
        state = _load(root)
        paper = next((item for item in state["papers"] if item["id"] == paper_id), None)
        if paper is None:
            raise LibraryError(404, "论文条目不存在")
        if bool(paper.get("withdrawn_at")) != withdrawn:
            now = _now()
            if withdrawn:
                paper["withdrawn_at"] = now
            else:
                paper.pop("withdrawn_at")
            paper["updated_at"] = now
            _write(root, state)
        return {"paper_id": paper_id, "withdrawn": withdrawn, "withdrawn_at": paper.get("withdrawn_at")}


def _find_version_or_404(
    state: dict[str, Any], paper_id: str, version_id: str,
) -> tuple[dict[str, Any], dict[str, Any]]:
    paper = next((item for item in state["papers"] if item["id"] == paper_id), None)
    if paper is None:
        raise LibraryError(404, "论文条目不存在")
    version = next(
        (item for item in paper.get("versions", []) if item["id"] == version_id), None,
    )
    if version is None:
        raise LibraryError(404, "论文版本不存在")
    return paper, version


def version_document(root: Path, paper_id: str, version_id: str) -> Path:
    with _LOCK:
        state = _load(root)
        _paper, version = _find_version_or_404(state, paper_id, version_id)
    path = root / str(version.get("file") or "")
    if not path.is_file():
        raise LibraryError(404, "原文副本不可用")
    return path


def version_meta(root: Path, paper_id: str, version_id: str) -> dict[str, Any]:
    """Return the paper and version records without exposing the library state."""
    with _LOCK:
        state = _load(root)
        paper, version = _find_version_or_404(state, paper_id, version_id)
        return {"paper": dict(paper), "version": dict(version)}


def set_reading_state(
    root: Path, paper_id: str, status: str, starred: bool | None = None,
) -> dict[str, Any]:
    if status not in READING_STATUSES:
        raise LibraryError(400, "阅读状态无效")
    with _LOCK:
        state = _load(root)
        paper = next((item for item in state["papers"] if item["id"] == paper_id), None)
        if paper is None:
            raise LibraryError(404, "论文条目不存在")
        paper["reading_status"] = status
        if starred is not None:
            paper["starred"] = bool(starred)
        paper["updated_at"] = _now()
        _write(root, state)
        return {"paper": _paper_summary(root, state, paper), "revision": state["revision"]}


def set_star(root: Path, paper_id: str, starred: bool) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        paper = next((item for item in state["papers"] if item["id"] == paper_id), None)
        if paper is None:
            raise LibraryError(404, "论文条目不存在")
        paper["starred"] = bool(starred)
        paper["updated_at"] = _now()
        _write(root, state)
        return {"paper": _paper_summary(root, state, paper), "revision": state["revision"]}


def set_reading_progress(
    root: Path,
    paper_id: str,
    version_id: str,
    page: int,
    ratio: float,
    anchor: str = "",
) -> dict[str, Any]:
    if isinstance(page, bool) or not isinstance(page, int) or page < 1:
        raise LibraryError(400, "页码无效")
    if isinstance(ratio, bool) or not isinstance(ratio, (int, float)):
        raise LibraryError(400, "阅读进度无效")
    ratio = max(0.0, min(1.0, float(ratio)))
    with _LOCK:
        state = _load(root)
        paper, version = _find_version_or_404(state, paper_id, version_id)
        now = _now()
        version["reading_progress"] = {
            "page": page,
            "ratio": round(ratio, 4),
            "anchor": _text(anchor, limit=200, field="anchor"),
            "updated_at": now,
        }
        paper["last_read_at"] = now
        paper["updated_at"] = now
        _write(root, state)
        return {
            "paper": _paper_summary(root, state, paper),
            "version": dict(version),
            "revision": state["revision"],
        }


def _scope(root: Path):
    return default_workspace_scope(root, restrict_to_workspace=True)


def library_scope(root: Path):
    """Workspace scope rooted at the personal library for reader storage."""
    return _scope(root)


def _project_scope(raw_path: str):
    path = Path(raw_path).expanduser()
    try:
        path = path.resolve(strict=True)
    except OSError as exc:
        raise LibraryError(404, "课题目录不存在") from exc
    if not path.is_dir():
        raise LibraryError(400, "课题目录不是文件夹")
    return default_workspace_scope(path, restrict_to_workspace=True)


def _annotation_target(
    root: Path, paper_id: str, version_id: str, project_path: str | None,
) -> tuple[Any, str, dict[str, Any], dict[str, Any]]:
    with _LOCK:
        state = _load(root)
        _paper, version = _find_version_or_404(state, paper_id, version_id)
    if project_path:
        scope = _project_scope(project_path)
        record = find_paper_record_by_sha(scope, str(version.get("sha256") or ""))
        if record is None:
            raise LibraryError(404, "该课题还没有这篇论文的阅读记录")
        return scope, str(record.get("path") or ""), version, _paper
    return _scope(root), str(version.get("file") or ""), version, _paper


def version_state(
    root: Path,
    paper_id: str,
    version_id: str,
    project_path: str | None = None,
) -> dict[str, Any]:
    scope, path, version, _paper = _annotation_target(
        root, paper_id, version_id, project_path,
    )
    try:
        payload = paper_state_payload(scope, path)
    except PaperReaderError as exc:
        raise LibraryError(exc.status, exc.message) from exc
    _apply_display_name(payload, version)
    return payload


def version_discussions(
    root: Path, paper_id: str, version_id: str, session_key: str, *, include_versions: bool = False,
) -> list[dict[str, Any]]:
    meta = version_meta(root, paper_id, version_id)
    version = meta["version"]
    scope = _scope(root)
    try:
        if not include_versions:
            return read_discussions(scope, str(version.get("file") or ""), session_key)
        history = []
        files = set()
        for source in [version, *meta["paper"].get("versions", [])]:
            path = str(source.get("file") or "")
            if not path or path in files:
                continue
            files.add(path)
            try:
                turns = read_discussions(scope, path, session_key)
            except PaperReaderError as exc:
                if exc.status == 404 and source["id"] != version_id:
                    continue
                raise
            history.extend({**turn, "version_id": source["id"]} for turn in turns)
        return sorted(history, key=lambda turn: str(turn.get("created_at") or ""))
    except PaperReaderError as exc:
        raise LibraryError(exc.status, exc.message) from exc


def _apply_display_name(payload: dict[str, Any], version: dict[str, Any]) -> None:
    paper = payload.get("paper")
    if isinstance(paper, dict):
        paper["display_path"] = str(version.get("original_name") or paper.get("display_path") or "")


def annotation_add(
    root: Path,
    paper_id: str,
    version_id: str,
    payload: dict[str, Any],
    project_path: str | None = None,
) -> dict[str, Any]:
    scope, path, version, _paper = _annotation_target(
        root, paper_id, version_id, project_path,
    )
    try:
        result = add_annotation(scope, path, payload)
        _apply_display_name(result, version)
        return result
    except PaperReaderError as exc:
        raise LibraryError(exc.status, exc.message) from exc


def annotation_update(
    root: Path,
    paper_id: str,
    version_id: str,
    annotation_id: str,
    payload: dict[str, Any],
    project_path: str | None = None,
) -> dict[str, Any]:
    scope, path, version, _paper = _annotation_target(
        root, paper_id, version_id, project_path,
    )
    try:
        result = update_annotation(scope, path, annotation_id, payload)
        _apply_display_name(result, version)
        return result
    except PaperReaderError as exc:
        raise LibraryError(exc.status, exc.message) from exc


def annotation_delete(
    root: Path,
    paper_id: str,
    version_id: str,
    annotation_id: str,
    project_path: str | None = None,
) -> dict[str, Any]:
    scope, path, version, _paper = _annotation_target(
        root, paper_id, version_id, project_path,
    )
    try:
        result = delete_annotation(scope, path, annotation_id)
        _apply_display_name(result, version)
        return result
    except PaperReaderError as exc:
        raise LibraryError(exc.status, exc.message) from exc


def personal_annotations_for_sha(root: Path, sha256: str) -> list[dict[str, Any]]:
    """Return library personal notes for a project paper with the same content."""
    if not sha256:
        return []
    with _LOCK:
        state = _load(root)
        for paper in state["papers"]:
            for version in paper.get("versions", []):
                if version.get("sha256") != sha256:
                    continue
                path = root / str(version.get("file") or "")
                if not path.is_file():
                    return []
                try:
                    payload = paper_state_payload(_scope(root), str(version.get("file") or ""))
                except PaperReaderError:
                    return []
                return list(payload.get("annotations", []))
    return []


def find_by_sha(root: Path, sha256: str) -> dict[str, Any]:
    """Locate a library paper and version by the PDF content hash."""
    value = str(sha256 or "").strip().lower()
    if not value:
        raise LibraryError(400, "缺少文件指纹")
    with _LOCK:
        state = _load(root)
        for paper in state["papers"]:
            if paper.get("withdrawn_at"):
                continue
            for version in paper.get("versions", []):
                if str(version.get("sha256") or "").lower() != value:
                    continue
                return {
                    "paper_id": paper["id"],
                    "version_id": version["id"],
                    "paper": _paper_summary(root, state, paper),
                    "version": {
                        "id": version["id"],
                        "label": version.get("label") or "PDF",
                        "original_name": version.get("original_name", ""),
                        "pages": version.get("pages", 0),
                        "reading_progress": version.get("reading_progress"),
                    },
                }
    raise LibraryError(404, "这篇论文还没有收藏到论文库")


def annotation_id(value: str) -> str:
    if not re.fullmatch(r"(an|cite)_[a-f0-9]{32}", value or ""):
        raise LibraryError(400, "批注编号无效")
    return value


SPEED_READ_SCHEMA_VERSION = 1
SPEED_READ_DIR = Path(".research") / "speed-read"


def _speed_read_path(root: Path, paper_id: str, version_id: str) -> Path:
    return root / SPEED_READ_DIR / paper_id / f"{version_id}.json"


def read_speed_read(root: Path, paper_id: str, version_id: str) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        _find_version_or_404(state, paper_id, version_id)
    path = _speed_read_path(root, paper_id, version_id)
    if not path.is_file():
        return {"sections": [], "figures": [], "generated_at": None, "model": ""}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise LibraryError(500, "速读结果无法读取") from exc
    if not isinstance(data, dict) or data.get("version") != SPEED_READ_SCHEMA_VERSION:
        raise LibraryError(500, "速读结果格式不受支持")
    return data


def save_speed_read(
    root: Path,
    paper_id: str,
    version_id: str,
    sections: list[dict[str, Any]],
    figures: list[dict[str, Any]],
    model: str,
) -> dict[str, Any]:
    with _LOCK:
        state = _load(root)
        _find_version_or_404(state, paper_id, version_id)
    data = {
        "version": SPEED_READ_SCHEMA_VERSION,
        "paper_id": paper_id,
        "version_id": version_id,
        "sections": sections,
        "figures": figures,
        "model": model,
        "generated_at": _now(),
    }
    path = _speed_read_path(root, paper_id, version_id)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(data, ensure_ascii=False, indent=2)
        fd, temporary = tempfile.mkstemp(prefix=f".{version_id}.", suffix=".tmp", dir=path.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
                handle.write(payload)
                handle.write("\n")
            os.replace(temporary, path)
        except BaseException:
            try:
                os.unlink(temporary)
            except OSError:
                pass
            raise
    except OSError as exc:
        raise LibraryError(500, "速读结果保存失败") from exc
    return data

# PDFium requires serialized access even for different documents.
_preview_lock = PDFIUM_LOCK


def version_thumbnail(root: Path, paper_id: str, version_id: str) -> bytes:
    from io import BytesIO

    import pypdfium2 as pdfium

    source = version_document(root, paper_id, version_id)
    target = root / "thumbnails" / (source.stem + ".png")
    with _preview_lock:
        if target.is_file():
            return target.read_bytes()
        try:
            with pdfium.PdfDocument(str(source)) as doc:
                page = doc[0]
                width, height = page.get_size()
                bitmap = page.render(scale=min(400 / width, 640 / height))
                buffer = BytesIO()
                bitmap.to_pil().convert("RGB").save(buffer, format="PNG")
                data = buffer.getvalue()
        except (ValueError, RuntimeError, IndexError, ZeroDivisionError) as exc:
            raise LibraryError(422, "此版本暂无首页预览") from exc
        target.parent.mkdir(exist_ok=True)
        tmp = target.with_suffix(".tmp")
        tmp.write_bytes(data)
        tmp.replace(target)
        return data
