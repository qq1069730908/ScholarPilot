"""Source lifecycle, Wiki health and literature export."""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Callable, Collection
from typing import Any

from research_ext.wiki.model import query_terms

_LINK = re.compile(r"\[\[((?:concepts|entities|synthesis)/[a-z0-9-]+)(?:\|[^\]]+)?\]\]")
_LATEX = {
    "\\": r"\textbackslash{}", "{": r"\{", "}": r"\}", "&": r"\&", "%": r"\%",
    "$": r"\$", "#": r"\#", "_": r"\_", "~": r"\textasciitilde{}", "^": r"\textasciicircum{}",
}


def linked_pages(markdown: str) -> set[str]:
    return set(_LINK.findall(markdown))


def active_paper_sources(sources: dict[str, Any]) -> dict[str, Any]:
    return {
        key: row for key, row in sources.items()
        if row["kind"] == "paper" and row.get("status", "active") == "active"
    }


def source_coverage(revision: int, pages: dict[str, Any], sources: dict[str, Any]) -> dict[str, Any]:
    active = active_paper_sources(sources)
    cited = {cite["source_id"] for page in pages.values() for cite in page["citations"]}
    uncited = [
        {"source_id": key, "paper_id": row["paper_id"], "version_id": row.get("version_id"), "title": row["title"]}
        for key, row in sorted(active.items()) if key not in cited
    ]
    covered = len(active) - len(uncited)
    return {
        "revision": revision, "active_paper_sources": len(active), "cited_paper_sources": covered,
        "uncited_paper_sources": len(uncited), "coverage_ratio": covered / len(active) if active else None,
        "uncited_sources": uncited,
    }


def superseded_paper_identities(catalog: list[dict[str, Any]], published: Collection[str]) -> dict[str, str]:
    """Map earlier candidate versions to their latest published successor in catalog order."""
    latest: dict[str, str] = {}
    superseded: dict[str, str] = {}
    for row in reversed(catalog):
        paper_id = row["paper_id"]
        identity = row["identity"]
        if paper_id in latest:
            superseded[identity] = latest[paper_id]
        elif identity in published:
            latest[paper_id] = identity
    return superseded


def source_lifecycle(
    sources: dict[str, Any], catalog: list[dict[str, Any]],
    chat_available: Callable[[dict[str, Any]], bool | None] | None = None,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    candidates = {row["identity"]: row for row in catalog}
    known = {row["identity"]: key for key, row in sources.items()}
    superseded = superseded_paper_identities(catalog, known)
    rows = {}
    relations = []
    fields = ("doi", "arxiv_id", "year", "venue", "authors", "imported_at")
    for key, row in sources.items():
        if row["kind"] == "note":
            rows[key] = row
            continue
        if row["kind"] == "chat":
            available = chat_available(row) if chat_available is not None else None
            rows[key] = row if available is None or available == source_is_active(row) else {
                **row, "status": "active" if available else "archived",
            }
            continue
        match = candidates.get(row["identity"])
        status = "active" if match else "archived"
        successor = known[superseded[row["identity"]]] if row["identity"] in superseded else ""
        if successor:
            status = "superseded"
        value = {**row, "status": status, "superseded_by": successor if status == "superseded" else ""}
        if match:
            value.update({field: match.get(field) for field in fields})
            if not value.get("checksum") and match.get("checksum"):
                value["checksum"] = match["checksum"]
        if status == "superseded":
            relations.append({"source_record_id": key, "target_record_id": successor,
                              "relation_type": "supersedes", "evidence": [], "confidence": "high"})
        rows[key] = value
    return rows, relations


def source_is_active(source: dict[str, Any]) -> bool:
    return source.get("status", "active") == "active"


def page_archive_updates(pages: dict[str, Any], sources: dict[str, Any], revision: int) -> dict[str, Any]:
    archived = {}
    for key, page in pages.items():
        if page.get("status") == "archived" or not page["citations"]:
            continue
        cited = [sources[row["source_id"]] for row in page["citations"]]
        if not any(source_is_active(source) or (
            source.get("superseded_by") in sources and source_is_active(sources[source["superseded_by"]])
        ) for source in cited):
            archived[key] = {
                **page, "status": "archived", "updated_revision": revision,
                "archive": {"reason": "no_active_sources", "archived_revision": revision,
                            "last_active_revision": revision - 1},
            }
    return archived


def health_report(
    pages: dict[str, Any], sources: dict[str, Any], links: dict[str, set[str]],
    relations: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    incoming = {target for targets in links.values() for target in targets}
    issues = []
    titles = defaultdict(set)
    for key, page in pages.items():
        for title in [page["title"], *page.get("aliases", [])]:
            terms = frozenset(query_terms(title))
            if terms:
                titles[terms].add(key)
        if not links[key] and key not in incoming and len(pages) > 1:
            issues.append({"code": "ISOLATED_PAGE", "page_ids": [key]})
        stale = sorted({
            row["source_id"] for row in page["citations"]
            if sources[row["source_id"]].get("status") in {"archived", "superseded"}
        })
        if stale:
            issues.append({"code": "STALE_EVIDENCE", "page_ids": [key], "source_ids": stale})
    groups = {tuple(sorted(keys)) for keys in titles.values() if len(keys) > 1}
    issues.extend({"code": "POSSIBLE_DUPLICATE", "page_ids": list(keys)} for keys in sorted(groups))
    for row in relations:
        if row["relation_type"] == "contradicts" and row.get("status", "active") == "active":
            issues.append({"code": "CONFLICTING_FINDINGS", "relation_id": row["record_id"],
                           "source_ids": [row["source_record_id"], row["target_record_id"]]})
    return issues


def bibtex(sources: dict[str, Any], selected: set[str] | None = None) -> str:
    entries = []
    for key, row in sorted(sources.items()):
        if row["kind"] != "paper" or row.get("status", "active") != "active":
            continue
        if selected is not None and row["paper_id"] not in selected:
            continue
        authors = row.get("authors") or []
        if isinstance(authors, list):
            authors = " and ".join(str(author) for author in authors)
        fields = {"title": row["title"], "author": authors, "year": row.get("year"),
                  "journal": row.get("venue"), "doi": row.get("doi"), "eprint": row.get("arxiv_id"),
                  "archivePrefix": "arXiv" if row.get("arxiv_id") else ""}
        values = ",\n".join(
            "  " + name + " = {" + "".join(_LATEX.get(c, c) for c in " ".join(str(value).split())) + "}"
            for name, value in fields.items() if value
        )
        entries.append("@misc{scholarpilot-" + key.lower() + ",\n" + values + "\n}")
    return "\n\n".join(entries) + ("\n" if entries else "")
