"""All-time literature search, citation tracing and arXiv full-text fetch."""

from __future__ import annotations

import asyncio
import json
import os
import re
import tempfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from nanobot.agent.tools.base import Tool, ToolResult, tool_parameters
from nanobot.agent.tools.context import ToolContext

from research_ext.consent import is_granted, search_authority
from research_ext.mainline import MainlineError, _LOCK, _atomic_write, _load as _load_questions
from research_ext.run_evidence import read_object
from research_ext.tools._common import resolve_project
from research_ext.tools.paper_search import _build_query, _parse_arxiv

_ARXIV_URL = "https://export.arxiv.org/api/query"
_S2_SEARCH_URL = "https://api.semanticscholar.org/graph/v1/paper/search"
_S2_GRAPH_URL = "https://api.semanticscholar.org/graph/v1/paper"
_OPENALEX_URL = "https://api.openalex.org/works"
_MAX_PDF_BYTES = 60 * 1024 * 1024
_MAX_ABSTRACT = 6000
_S2_FIELDS = "title,authors,year,venue,abstract,citationCount,referenceCount,externalIds,url"


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _s2_headers() -> dict[str, str]:
    key = os.environ.get("S2_API_KEY", "").strip()
    return {"x-api-key": key} if key else {}


def _norm_title(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", title.lower()).strip()


def _arxiv_from_id(value: str) -> str:
    match = re.search(r"(?<!\d)(\d{4}\.\d{4,5})(v\d+)?(?!\d)", value or "")
    return match.group(1) if match else ""


def _doi_from_id(value: str) -> str:
    match = re.search(r"10\.\d{4,9}/[-._;()/:A-Za-z0-9]+", value or "")
    return match.group(0).rstrip(".") if match else ""


def _canonical_id(item: dict[str, Any]) -> str:
    arxiv = _arxiv_from_id(str(item.get("arxiv_id") or item.get("url") or ""))
    if arxiv:
        return f"arxiv:{arxiv}"
    doi = _doi_from_id(str(item.get("doi") or ""))
    if doi:
        return f"doi:{doi.lower()}"
    s2 = str(item.get("s2_id") or "")
    if s2:
        return f"s2:{s2}"
    openalex = str(item.get("openalex_id") or "")
    if openalex:
        return f"openalex:{openalex.rsplit('/', 1)[-1]}"
    return f"title:{_norm_title(str(item.get('title') or ''))}"


def _normalize(item: dict[str, Any], source: str) -> dict[str, Any]:
    return {
        "id": _canonical_id(item),
        "title": _clean(str(item.get("title") or "")),
        "authors": [str(author) for author in (item.get("authors") or []) if author][:12],
        "year": item.get("year") if isinstance(item.get("year"), int) else None,
        "venue": _clean(str(item.get("venue") or "")),
        "doi": _doi_from_id(str(item.get("doi") or "")),
        "arxiv_id": _arxiv_from_id(str(item.get("arxiv_id") or item.get("url") or "")),
        "s2_id": str(item.get("s2_id") or ""),
        "openalex_id": str(item.get("openalex_id") or ""),
        "url": str(item.get("url") or ""),
        "abstract": _clean(str(item.get("abstract") or ""))[:_MAX_ABSTRACT],
        "citation_count": item.get("citation_count") if isinstance(item.get("citation_count"), int) else None,
        "source": source,
    }


def _dedupe(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen: set[str] = set()
    result: list[dict[str, Any]] = []
    for item in items:
        key = item["id"]
        if key.startswith("title:"):
            key = f"title:{_norm_title(item['title'])}"
        if key in seen:
            continue
        seen.add(key)
        result.append(item)
    return result


def _search_arxiv(query: str, limit: int, category: str) -> list[dict[str, Any]]:
    search = _build_query(query)
    if category:
        search = f"cat:{category} AND ({search})"
    try:
        response = httpx.get(
            _ARXIV_URL,
            params={
                "search_query": search,
                "start": 0,
                "max_results": max(1, min(limit, 30)),
                "sortBy": "relevance",
                "sortOrder": "descending",
            },
            timeout=25,
        )
        response.raise_for_status()
        parsed = _parse_arxiv(response.text)
    except Exception:
        return []
    return [_normalize({**item, "venue": "arXiv"}, "arxiv") for item in parsed]


def _search_s2(query: str, limit: int) -> list[dict[str, Any]]:
    try:
        response = httpx.get(
            _S2_SEARCH_URL,
            params={"query": query, "limit": max(1, min(limit, 30)), "fields": _S2_FIELDS},
            headers=_s2_headers(),
            timeout=25,
        )
        if response.status_code != 200:
            return []
        payload = response.json()
    except (httpx.HTTPError, ValueError):
        return []
    rows = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        return []
    result: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        external = row.get("externalIds") if isinstance(row.get("externalIds"), dict) else {}
        authors = [
            author.get("name") for author in row.get("authors", [])
            if isinstance(author, dict) and author.get("name")
        ]
        result.append(_normalize({
            "title": row.get("title"),
            "authors": authors,
            "year": row.get("year"),
            "venue": row.get("venue"),
            "abstract": row.get("abstract"),
            "doi": external.get("DOI"),
            "arxiv_id": external.get("ArXiv"),
            "s2_id": row.get("paperId"),
            "url": row.get("url"),
            "citation_count": row.get("citationCount"),
        }, "semantic_scholar"))
    return result


def _search_openalex(query: str, limit: int) -> list[dict[str, Any]]:
    try:
        response = httpx.get(
            _OPENALEX_URL,
            params={
                "search": query,
                "per-page": max(1, min(limit, 30)),
                "select": "id,title,authorships,publication_year,primary_location,doi,cited_by_count,abstract_inverted_index",
            },
            timeout=25,
        )
        if response.status_code != 200:
            return []
        payload = response.json()
    except (httpx.HTTPError, ValueError):
        return []
    rows = payload.get("results") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        return []
    result: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        authors = [
            item.get("author", {}).get("display_name")
            for item in row.get("authorships", [])
            if isinstance(item, dict) and isinstance(item.get("author"), dict)
        ]
        location = row.get("primary_location") if isinstance(row.get("primary_location"), dict) else {}
        source = location.get("source") if isinstance(location.get("source"), dict) else {}
        abstract = _abstract_from_inverted(row.get("abstract_inverted_index"))
        result.append(_normalize({
            "title": row.get("title"),
            "authors": authors,
            "year": row.get("publication_year"),
            "venue": source.get("display_name"),
            "abstract": abstract,
            "doi": row.get("doi"),
            "openalex_id": row.get("id"),
            "url": row.get("doi") or row.get("id"),
            "citation_count": row.get("cited_by_count"),
        }, "openalex"))
    return result


def _abstract_from_inverted(value: Any) -> str:
    if not isinstance(value, dict):
        return ""
    positions: list[tuple[int, str]] = []
    for word, indexes in value.items():
        if not isinstance(indexes, list):
            continue
        for index in indexes:
            if isinstance(index, int):
                positions.append((index, word))
    positions.sort()
    return " ".join(word for _index, word in positions)


def _s2_lookup(paper_id: str) -> dict[str, Any] | None:
    ref = paper_id
    if ref.startswith("arxiv:"):
        ref = f"ARXIV:{ref.split(':', 1)[1]}"
    elif ref.startswith("doi:"):
        ref = f"DOI:{ref.split(':', 1)[1]}"
    elif ref.startswith("s2:"):
        ref = ref.split(":", 1)[1]
    elif ref.startswith("openalex:"):
        return None
    try:
        response = httpx.get(
            f"{_S2_GRAPH_URL}/{quote(ref, safe=':')}",
            params={"fields": _S2_FIELDS},
            headers=_s2_headers(),
            timeout=25,
        )
        if response.status_code != 200:
            return None
        return response.json() if isinstance(response.json(), dict) else None
    except (httpx.HTTPError, ValueError):
        return None


def _trace(paper_id: str, direction: str, limit: int) -> list[dict[str, Any]]:
    ref = paper_id
    if ref.startswith("arxiv:"):
        ref = f"ARXIV:{ref.split(':', 1)[1]}"
    elif ref.startswith("doi:"):
        ref = f"DOI:{ref.split(':', 1)[1]}"
    elif ref.startswith("s2:"):
        ref = ref.split(":", 1)[1]
    elif ref.startswith("openalex:"):
        return []
    endpoint = "references" if direction == "references" else "citations"
    try:
        response = httpx.get(
            f"{_S2_GRAPH_URL}/{quote(ref, safe=':')}/{endpoint}",
            params={"fields": "title,authors,year,venue,externalIds,url,citationCount", "limit": max(1, min(limit, 50))},
            headers=_s2_headers(),
            timeout=25,
        )
        if response.status_code != 200:
            return []
        payload = response.json()
    except (httpx.HTTPError, ValueError):
        return []
    rows = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        return []
    result: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        paper = row.get("citedPaper") if direction == "references" else row.get("citingPaper")
        if not isinstance(paper, dict):
            paper = row
        external = paper.get("externalIds") if isinstance(paper.get("externalIds"), dict) else {}
        authors = [
            author.get("name") for author in paper.get("authors", [])
            if isinstance(author, dict) and author.get("name")
        ]
        result.append(_normalize({
            "title": paper.get("title"),
            "authors": authors,
            "year": paper.get("year"),
            "venue": paper.get("venue"),
            "doi": external.get("DOI"),
            "arxiv_id": external.get("ArXiv"),
            "s2_id": paper.get("paperId"),
            "url": paper.get("url"),
            "citation_count": paper.get("citationCount"),
        }, f"s2_{direction}"))
    return result


def _fetch_arxiv(project: Path, question_id: str, arxiv_id: str) -> dict[str, Any]:
    if not arxiv_id:
        return {"evidence_level": "metadata_only", "local_path": "", "pages": None, "text": ""}
    if not re.fullmatch(r"RQ-\d{3,6}", question_id or ""):
        raise MainlineError(400, "缺少有效研究问题编号，不能缓存 PDF")
    from pypdf import PdfReader
    from pypdf.errors import PyPdfError

    if not any(q.get("id") == question_id for q in _load_questions(project)["questions"]):
        raise MainlineError(404, "研究问题不存在，未缓存全文")
    directory = project / ".research" / "questions" / question_id / "sources"
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"arxiv-{arxiv_id.replace('/', '_')}.pdf"
    reader = None
    if target.is_file():
        try:
            reader = PdfReader(str(target))
            if not len(reader.pages):
                reader = None
        except (OSError, ValueError, PyPdfError):
            reader = None
    if reader is None:
        temporary = None
        try:
            with httpx.stream("GET", f"https://arxiv.org/pdf/{arxiv_id}", timeout=60, follow_redirects=True) as response:
                response.raise_for_status()
                with tempfile.NamedTemporaryFile(dir=directory, suffix=".part", delete=False) as handle:
                    temporary = Path(handle.name)
                    total = 0
                    for chunk in response.iter_bytes():
                        total += len(chunk)
                        if total > _MAX_PDF_BYTES:
                            raise MainlineError(413, "PDF 超过大小限制")
                        handle.write(chunk)
            reader = PdfReader(str(temporary))
            if not len(reader.pages):
                raise ValueError("empty PDF")
            temporary.replace(target)
        except (httpx.HTTPError, OSError, ValueError, PyPdfError):
            return {"evidence_level":"metadata_only", "local_path":"", "pages":None, "text":""}
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
    text = ""
    pages: int | None = None
    try:
        pages = len(reader.pages)
        chunks: list[str] = []
        for index, page in enumerate(reader.pages[:80]):
            page_text = page.extract_text() or ""
            if page_text.strip():
                chunks.append(f"\n[page {index + 1}]\n{page_text}")
        text = "\n".join(chunks)
        (target.with_suffix(".txt")).write_text(text, encoding="utf-8")
    except Exception:
        text = ""
    return {
        "evidence_level": "full_text" if text else "metadata_only",
        "local_path": str(target.relative_to(project)),
        "pages": pages,
        "text": text[:12000],
    }


_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "action": {
            "type": "string",
            "enum": ["search", "references", "citations", "fetch"],
            "description": "search: query literature; references/citations: trace one paper; fetch: download arXiv PDF and extract text.",
        },
        "query": {"type": "string", "description": "Search query for action=search."},
        "paper_id": {"type": "string", "description": "Canonical id (arxiv:..., doi:..., s2:...) for trace/fetch."},
        "question_id": {"type": "string", "description": "RQ id; required for fetch so the PDF is cached under the question."},
        "sources": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Sources for search: arxiv, semantic_scholar, openalex.",
        },
        "max_results": {"type": "integer", "minimum": 1, "maximum": 30},
        "category": {"type": "string", "description": "Optional arXiv category for search."},
        "limit": {"type": "integer", "minimum": 1, "maximum": 50, "description": "References/citations limit."},
    },
    "required": ["action"],
    "additionalProperties": False,
}


@tool_parameters(_PARAMETERS)
class LiteratureSearchTool(Tool):
    """Search all-time scholarly sources and fetch arXiv full text."""

    def __init__(self, agent_workspace: str | Path | None = None) -> None:
        self._agent_workspace = agent_workspace

    @classmethod
    def create(cls, ctx: ToolContext) -> Tool:
        return cls(agent_workspace=ctx.workspace)

    @property
    def name(self) -> str:
        return "literature_search"

    @property
    def description(self) -> str:
        return (
            "Academic literature search for deep research. action=search queries arXiv "
            "(all years), Semantic Scholar and OpenAlex; action=references/citations "
            "traces one paper via Semantic Scholar; action=fetch downloads an arXiv PDF "
            "into the current research question's sources/ and extracts page text. "
            "Always record the returned ids in the research dossier. Do not claim to have "
            "read a paper when only an abstract is available. Keep the run bounded: 3-4 "
            "searches, at most 3 fetched PDFs, then write the dossier; do not repeat near-identical queries."
        )

    @property
    def read_only(self) -> bool:
        return False

    async def execute(self, **kwargs: Any) -> Any:
        return await asyncio.to_thread(self._execute, kwargs)

    def _execute(self, kwargs: dict[str, Any]) -> Any:
        authority = search_authority.get()
        if authority and (not authority[2] or not all(p and p != "auto" and is_granted(authority[0], authority[1], p) for p in authority[2])):
            return ToolResult.error("当前课题尚未授权此服务商分析资料，本次未发送深研查询。")
        action = str(kwargs.get("action") or "")
        if action == "search":
            query = str(kwargs.get("query") or "").strip()
            if not query:
                return ToolResult.error("query 不能为空。")
            sources = kwargs.get("sources")
            selected = [str(item) for item in sources] if isinstance(sources, list) else [
                "arxiv", "semantic_scholar", "openalex",
            ]
            limit = max(1, min(int(kwargs.get("max_results") or 10), 30))
            category = str(kwargs.get("category") or "").strip()
            jobs = []
            if "arxiv" in selected:
                jobs.append(("arxiv", lambda: _search_arxiv(query, limit, category)))
            if "semantic_scholar" in selected:
                jobs.append(("semantic_scholar", lambda: _search_s2(query, limit)))
            if "openalex" in selected:
                jobs.append(("openalex", lambda: _search_openalex(query, limit)))
            items: list[dict[str, Any]] = []
            if jobs:
                with ThreadPoolExecutor(max_workers=min(3, len(jobs))) as pool:
                    futures = [pool.submit(job) for _name, job in jobs]
                    for future in futures:
                        try:
                            items.extend(future.result())
                        except Exception:
                            continue
            items = _dedupe(items)[: limit * 2]
            qid = str(kwargs.get("question_id") or "")
            if re.fullmatch(r"RQ-\d{3,6}", qid):
                project, _ = resolve_project(self._agent_workspace)
                if project and any(q["id"] == qid for q in _load_questions(project)["questions"]):
                    catalog = project / ".research/questions" / qid / "sources/catalog.json"
                    with _LOCK:
                        registered = read_object(catalog)
                        registered.update({item["id"]: item for item in items})
                        _atomic_write(catalog, registered)
                        log = catalog.with_name("searches.json")
                        history = read_object(log).get("queries", [])
                        history.append({"query":query, "sources":selected, "at":datetime.now().astimezone().isoformat(timespec="seconds"),
                                        "results":[item["id"] for item in items]})
                        _atomic_write(log, {"queries":history})
            if not items:
                return ToolResult(f"没有检索到与「{query}」相关的文献。")
            lines = [f"文献检索：{query}｜{len(items)} 条（来源：{', '.join(selected)}）"]
            for index, item in enumerate(items, 1):
                lines.append(
                    f"\n{index}. {item['title']}\n"
                    f"   id={item['id']}｜{item.get('year') or '年份未知'}｜{item.get('venue') or '去向未知'}\n"
                    f"   作者：{', '.join(item['authors']) or '未知'}\n"
                    f"   引用：{item.get('citation_count') if item.get('citation_count') is not None else '不可用'}\n"
                    f"   摘要：{item.get('abstract') or '（无摘要）'}\n"
                    f"   链接：{item.get('url') or ''}"
                )
            lines.append("\n请把实际使用的来源写入 research_dossier 的 sources，并在 comparisons 中逐条标注 id。")
            return ToolResult("\n".join(lines))
        if action in {"references", "citations"}:
            paper_id = str(kwargs.get("paper_id") or "").strip()
            if not paper_id:
                return ToolResult.error("paper_id 不能为空。")
            limit = max(1, min(int(kwargs.get("limit") or 20), 50))
            items = _trace(paper_id, action, limit)
            if not items:
                return ToolResult(f"未能取得 {paper_id} 的{('参考文献' if action == 'references' else '被引文献')}；可在档案中记为未知。")
            lines = [f"{paper_id}｜{action}｜{len(items)} 条"]
            for item in items:
                lines.append(f"- {item['id']}｜{item.get('year') or '?'}｜{item['title']}｜{item.get('venue') or ''}")
            return ToolResult("\n".join(lines))
        if action == "fetch":
            project, error = resolve_project(self._agent_workspace)
            if error or project is None:
                return ToolResult.error(error or "无法确定当前课题目录。")
            paper_id = str(kwargs.get("paper_id") or "")
            arxiv_id = _arxiv_from_id(paper_id)
            if not arxiv_id:
                meta = _s2_lookup(paper_id)
                if meta:
                    external = meta.get("externalIds") if isinstance(meta.get("externalIds"), dict) else {}
                    arxiv_id = _arxiv_from_id(str(external.get("ArXiv") or ""))
            question_id = str(kwargs.get("question_id") or "")
            try:
                fetched = _fetch_arxiv(project, question_id, arxiv_id)
            except MainlineError as exc:
                return ToolResult.error(exc.message)
            if not fetched["local_path"]:
                return ToolResult(
                    f"{paper_id} 没有取得可核验的 arXiv 全文；只有实际取得摘要才按摘要级记录，"
                    "不要声称读过全文。"
                )
            return ToolResult(
                f"已取文：{paper_id}\n"
                f"证据等级：{fetched['evidence_level']}｜页数：{fetched['pages']}\n"
                f"本地路径：{fetched['local_path']}\n"
                f"文本节选：\n{fetched['text']}"
            )
        return ToolResult.error("未知 action。")
