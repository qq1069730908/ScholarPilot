"""Search recent arXiv papers with citation/heat signals."""

from __future__ import annotations

import os
import re
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
from nanobot.agent.tools.base import Tool, ToolResult, tool_parameters
from nanobot.agent.tools.context import ToolContext

_ARXIV_URL = "https://export.arxiv.org/api/query"
_S2_BATCH_URL = "https://api.semanticscholar.org/graph/v1/paper/batch"
_OPENALEX_URL = "https://api.openalex.org/works"
_ATOM = "{http://www.w3.org/2005/Atom}"
_ARXIV_NS = "{http://arxiv.org/schemas/atom}"
_MAX_ABSTRACT = 600
_CACHE_TTL_SECONDS = 600
_CACHE: dict[tuple[str, int, int, str], tuple[float, str]] = {}

_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "query": {
            "type": "string",
            "description": "Search terms, e.g. 'semi-supervised learning pseudo-label'.",
        },
        "days": {
            "type": "integer",
            "description": "Only keep papers submitted in the last N days (default 7, max 365).",
            "minimum": 1,
            "maximum": 365,
        },
        "max_results": {
            "type": "integer",
            "description": "Maximum papers to return (default 10, max 30).",
            "minimum": 1,
            "maximum": 30,
        },
        "category": {
            "type": "string",
            "description": "Optional arXiv category filter, e.g. 'cs.LG' or 'stat.ML'.",
        },
    },
    "required": ["query"],
    "additionalProperties": False,
}


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _arxiv_id(entry_id: str) -> str:
    match = re.search(r"/abs/([^v]+)(?:v\d+)?$", entry_id or "")
    return match.group(1) if match else (entry_id or "").rsplit("/", 1)[-1]


def _build_query(query: str) -> str:
    """Turn free text into arXiv terms joined by AND (quoted phrases kept as phrases)."""
    phrases = re.findall(r'"([^"]+)"', query)
    remainder = re.sub(r'"[^"]+"', " ", query)
    tokens = [token for token in re.split(r"\s+", remainder) if len(token) > 1]
    terms = [f'all:"{phrase}"' for phrase in phrases]
    terms.extend(f"all:{token}" for token in tokens[:8])
    return " AND ".join(terms) if terms else f"all:{query}"


def _parse_arxiv(xml_text: str) -> list[dict[str, Any]]:
    root = ET.fromstring(xml_text)
    papers: list[dict[str, Any]] = []
    for entry in root.findall(f"{_ATOM}entry"):
        title = _clean(entry.findtext(f"{_ATOM}title", default=""))
        summary = _clean(entry.findtext(f"{_ATOM}summary", default=""))
        published = _clean(entry.findtext(f"{_ATOM}published", default=""))
        entry_id = _clean(entry.findtext(f"{_ATOM}id", default=""))
        authors = [
            _clean(author.findtext(f"{_ATOM}name", default=""))
            for author in entry.findall(f"{_ATOM}author")
        ]
        categories = [
            category.get("term", "")
            for category in entry.findall(f"{_ATOM}category")
            if category.get("term")
        ]
        doi = _clean(entry.findtext(f"{_ARXIV_NS}doi", default=""))
        papers.append(
            {
                "title": title,
                "abstract": summary[:_MAX_ABSTRACT]
                + ("…" if len(summary) > _MAX_ABSTRACT else ""),
                "published": published[:10],
                "arxiv_id": _arxiv_id(entry_id),
                "url": entry_id,
                "doi": doi,
                "authors": authors[:4],
                "categories": categories[:3],
                "citation_count": None,
                "influential_citations": None,
                "heat_source": None,
            }
        )
    return papers


def _apply_semantic_scholar(papers: list[dict[str, Any]]) -> bool:
    if not papers:
        return False
    headers = {}
    key = os.environ.get("S2_API_KEY", "").strip()
    if key:
        headers["x-api-key"] = key
    ids = [f"ARXIV:{paper['arxiv_id']}" for paper in papers]
    try:
        response = httpx.post(
            _S2_BATCH_URL,
            params={"fields": "title,citationCount,influentialCitationCount"},
            json={"ids": ids},
            headers=headers,
            timeout=20,
        )
    except httpx.HTTPError:
        return False
    if response.status_code != 200:
        return False
    try:
        payload = response.json()
    except ValueError:
        return False
    if not isinstance(payload, list):
        return False
    for paper, item in zip(papers, payload):
        if isinstance(item, dict):
            paper["citation_count"] = item.get("citationCount")
            paper["influential_citations"] = item.get("influentialCitationCount")
            paper["heat_source"] = "semantic_scholar"
    return any(paper["heat_source"] for paper in papers)


def _title_key(title: str) -> str:
    return re.sub(r"[^a-z0-9]", "", title.casefold())[:40]


def _openalex_by_doi(doi: str) -> tuple[int | None, str | None]:
    try:
        response = httpx.get(
            f"https://api.openalex.org/works/https://doi.org/{doi}",
            params={"select": "id,title,cited_by_count"},
            timeout=6,
        )
    except httpx.HTTPError:
        return None, None
    if response.status_code != 200:
        return None, None
    try:
        item = response.json()
    except ValueError:
        return None, None
    if not isinstance(item, dict):
        return None, None
    return item.get("cited_by_count"), _clean(str(item.get("title") or ""))


def _apply_openalex(papers: list[dict[str, Any]], limit: int = 3) -> None:
    misses = 0
    deadline = time.monotonic() + 20
    for paper in papers[:limit]:
        if paper["heat_source"] or time.monotonic() > deadline:
            continue
        if paper.get("doi"):
            count, _ = _openalex_by_doi(paper["doi"])
            if count is not None:
                paper["citation_count"] = count
                paper["heat_source"] = "openalex_doi"
                continue
        try:
            response = httpx.get(
                _OPENALEX_URL,
                params={
                    "search": paper["title"],
                    "per_page": 1,
                    "select": "id,title,cited_by_count,publication_date",
                },
                timeout=6,
            )
            if response.status_code != 200:
                misses += 1
                if misses >= 2:
                    return
                continue
            results = response.json().get("results") or []
            if not results:
                continue
            item = results[0]
            if _title_key(str(item.get("title") or "")) != _title_key(paper["title"]):
                continue
            paper["citation_count"] = item.get("cited_by_count")
            paper["heat_source"] = "openalex_title"
        except (httpx.HTTPError, ValueError):
            misses += 1
            if misses >= 2:
                return


@tool_parameters(_PARAMETERS)
class PaperSearchTool(Tool):
    """Search recent arXiv papers and attach citation signals."""

    @classmethod
    def create(cls, ctx: ToolContext) -> Tool:
        return cls()

    @property
    def name(self) -> str:
        return "paper_search"

    @property
    def read_only(self) -> bool:
        return True

    @property
    def description(self) -> str:
        return (
            "Search arXiv for papers submitted in the last N days and attach citation/heat "
            "signals from Semantic Scholar (or OpenAlex fallback). Returns title, authors, "
            "date, arXiv id, link, categories, abstract excerpt and citation counts. Use it for "
            "the 论文晨报: rank results by relevance to the current 课题's hypothesis/ideas, and "
            "put highly cited but weakly related papers in a separate 领域热点 section."
        )

    async def execute(self, **kwargs: Any) -> Any:
        query = str(kwargs.get("query") or "").strip()
        if not query:
            return ToolResult.error("query 不能为空。")
        days = max(1, min(int(kwargs.get("days") or 7), 365))
        max_results = max(1, min(int(kwargs.get("max_results") or 10), 30))
        category = str(kwargs.get("category") or "").strip()

        cache_key = (query.casefold(), days, max_results, category.casefold())
        cached = _CACHE.get(cache_key)
        if cached and time.monotonic() - cached[0] < _CACHE_TTL_SECONDS:
            return ToolResult(cached[1])

        search = _build_query(query)
        if category:
            search = f"cat:{category} AND ({search})"
        params = {
            "search_query": search,
            "start": 0,
            "max_results": max_results * 2,
            "sortBy": "submittedDate",
            "sortOrder": "descending",
        }
        try:
            response = httpx.get(_ARXIV_URL, params=params, timeout=25)
            response.raise_for_status()
        except httpx.HTTPError as exc:
            return ToolResult.error(f"arXiv 检索失败：{type(exc).__name__}")

        try:
            papers = _parse_arxiv(response.text)
        except ET.ParseError:
            return ToolResult.error("arXiv 返回内容无法解析。")

        cutoff = datetime.now(timezone.utc) - timedelta(days=days)
        filtered: list[dict[str, Any]] = []
        for paper in papers:
            try:
                published = datetime.strptime(paper["published"], "%Y-%m-%d").replace(
                    tzinfo=timezone.utc
                )
            except ValueError:
                continue
            if published >= cutoff:
                filtered.append(paper)
            if len(filtered) >= max_results:
                break

        if not filtered:
            text = f"最近 {days} 天没有检索到与「{query}」相关的 arXiv 论文。"
            _CACHE[cache_key] = (time.monotonic(), text)
            return ToolResult(text)

        if not _apply_semantic_scholar(filtered):
            _apply_openalex(filtered)

        with_heat = sum(1 for paper in filtered if paper["heat_source"])
        lines = [
            f"arXiv 检索：{query}｜最近 {days} 天｜{len(filtered)} 篇",
            f"热度覆盖：{with_heat}/{len(filtered)}（S2 限流时可设置 S2_API_KEY 提升覆盖率；"
            "缺少热度不代表不受关注）",
        ]
        for index, paper in enumerate(filtered, 1):
            authors = ", ".join(paper["authors"]) or "未知作者"
            heat = (
                f"引用 {paper['citation_count']}"
                + (
                    f"（高影响力 {paper['influential_citations']}）"
                    if paper["influential_citations"] is not None
                    else ""
                )
                + f"｜来源 {paper['heat_source']}"
                if paper["citation_count"] is not None or paper["heat_source"]
                else "热度信号不可用"
            )
            lines.append(
                f"\n{index}. {paper['title']}\n"
                f"   {paper['published']}｜{paper['arxiv_id']}｜{', '.join(paper['categories'])}\n"
                f"   作者：{authors}\n"
                f"   热度：{heat}\n"
                f"   摘要：{paper['abstract']}\n"
                f"   链接：{paper['url']}"
            )
        text = "\n".join(lines)
        _CACHE[cache_key] = (time.monotonic(), text)
        return ToolResult(text)
