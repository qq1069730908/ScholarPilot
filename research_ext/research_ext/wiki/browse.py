"""Compact, revision-bound projections for the Wiki workspace."""

import re
from collections import Counter, defaultdict
from typing import Any

from research_ext.wiki.maintenance import health_report, source_is_active
from research_ext.wiki.model import PAGE_ID, SOURCE_ID, WikiError, normalized
from research_ext.wiki.store import Snapshot, WikiStore, _source_usage, _usage_scope

_MD_CLEAN_RE = re.compile(r"\[\^SRC-\d{4}\]|\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|[#*_`>]+")


def _plain_excerpt(markdown: str, limit: int = 160) -> str:
    cleaned = _MD_CLEAN_RE.sub(lambda m: m.group(2) or m.group(1) or "", markdown or "")
    text = normalized(cleaned)
    return text[:limit] + ("…" if len(text) > limit else "")


def page_card(row: dict[str, Any]) -> dict[str, Any]:
    card = {key: row[key] for key in ("id", "title", "kind", "updated_revision")}
    card["status"] = row.get("status", "active")
    card["citation_count"] = len(row["citations"])
    card["source_count"] = len({cite["source_id"] for cite in row["citations"]})
    if row.get("archive"):
        card["archive"] = row["archive"]
    return card


def workspace_overview(store: WikiStore, snap: Snapshot) -> dict[str, Any]:
    active = store.pages(snap, limit=None)
    kinds = Counter(row["kind"] for row in active)
    return {
        "revision": snap.revision, "published_at": snap.published_at or None,
        "pages": {
            "active": len(active), "archived": len(snap.pages) - len(active),
            "by_kind": {key: kinds[key] for key in ("concept", "entity", "synthesis")},
            "recently_updated": [page_card(row) for row in active[:8]],
        },
        "sources": {
            "total": len(snap.sources),
            "active": sum(source_is_active(row) for row in snap.sources.values()),
            "by_kind": dict(Counter(row["kind"] for row in snap.sources.values())),
        },
    }


def source_cards(snap: Snapshot, query: str, kind: str, status: str) -> list[dict[str, Any]]:
    usage = _source_usage(snap.pages)
    cards = []
    for row in snap.sources.values():
        if (kind and row["kind"] != kind) or (status and row.get("status", "active") != status):
            continue
        haystack = " ".join(str(row.get(key) or "") for key in ("id", "title", "doi", "arxiv_id", "authors"))
        if query and query.casefold() not in haystack.casefold():
            continue
        references = usage.get(row["id"], [])
        cards.append({
            **row, "status": row.get("status", "active"), "usage_scope": _usage_scope(row["kind"], references),
            "citation_count": len(references),
            "active_page_count": len({ref["page_id"] for ref in references if ref["page_status"] == "active"}),
            "archived_page_count": len({ref["page_id"] for ref in references if ref["page_status"] == "archived"}),
        })
    return sorted(cards, key=lambda row: (row.get("added_date", ""), row["id"]), reverse=True)


def workspace_graph(
    store: WikiStore,
    snap: Snapshot,
    focus: str,
    limit: int,
    *,
    include_inactive: bool,
    library_catalog: list[dict[str, Any]] | None = None,
    include_uncovered: bool = False,
) -> dict[str, Any]:
    pages: dict[str, dict[str, Any]] = {}
    for key, row in snap.pages.items():
        if not (include_inactive or row.get("status", "active") == "active"):
            continue
        card = page_card(row)
        try:
            full_page = store.page(snap, key)
            card["excerpt"] = _plain_excerpt(full_page.get("markdown", ""))
        except Exception:
            card["excerpt"] = ""
        pages[key] = card

    sources: dict[str, dict[str, Any]] = {}
    for key, row in snap.sources.items():
        if not (include_inactive or source_is_active(row)):
            continue
        item: dict[str, Any] = {
            "id": key,
            "title": row["title"],
            "kind": row["kind"],
            "status": row.get("status", "active"),
        }
        for meta_key in ("paper_id", "version_id", "year", "venue", "authors"):
            if row.get(meta_key) not in (None, ""):
                item[meta_key] = row[meta_key]
        sources[key] = item

    # Compute library coverage & uncovered papers for LLM Wiki Lint
    cited_paper_ids: set[str] = set()
    for page_key, row in snap.pages.items():
        if row.get("status", "active") != "active":
            continue
        for ref in row.get("citations", []):
            src = snap.sources.get(ref["source_id"])
            if src and src.get("kind") == "paper" and src.get("paper_id"):
                cited_paper_ids.add(str(src["paper_id"]))

    catalog = library_catalog or []
    uncovered_papers: list[dict[str, Any]] = []
    uncovered_nodes: dict[str, dict[str, Any]] = {}
    seen_catalog_papers: set[str] = set()
    for item in catalog:
        pid = str(item.get("paper_id") or "")
        if not pid or pid in seen_catalog_papers:
            continue
        seen_catalog_papers.add(pid)
        if pid not in cited_paper_ids:
            node_id = f"uncovered:{pid}"
            entry = {
                "id": node_id,
                "paper_id": pid,
                "version_id": str(item.get("version_id") or ""),
                "title": str(item.get("title") or pid),
                "kind": "paper",
                "status": "uncovered",
                **({k: item[k] for k in ("year", "venue", "authors") if item.get(k) not in (None, "")}),
            }
            uncovered_papers.append(entry)
            if include_uncovered:
                uncovered_nodes[node_id] = entry

    nodes = {**pages, **sources, **uncovered_nodes}
    if focus:
        if not (PAGE_ID.fullmatch(focus) or SOURCE_ID.fullmatch(focus) or focus in uncovered_nodes):
            raise WikiError(400, "INVALID_GRAPH_NODE", "图谱节点标识无效。")
        if focus not in nodes:
            raise WikiError(404, "GRAPH_NODE_NOT_FOUND", "此版本的图谱中没有该节点。")

    page_links_map = store.graph(snap, page_ids=pages.keys())
    edges: set[tuple[str, str, str, str]] = set()
    page_source_sets: dict[str, set[str]] = {}
    for key, links in page_links_map.items():
        edges.update((key, target, "link", "") for target in links if target in pages)
        cited_here = {ref["source_id"] for ref in snap.pages[key]["citations"] if ref["source_id"] in sources}
        page_source_sets[key] = cited_here
        edges.update((key, src_id, "citation", "") for src_id in cited_here)

    # Implicit co-citation / shared-source edges between knowledge pages
    page_keys_sorted = sorted(pages.keys())
    for i, left_page in enumerate(page_keys_sorted):
        left_srcs = page_source_sets.get(left_page, set())
        if not left_srcs:
            continue
        for right_page in page_keys_sorted[i + 1:]:
            if right_page in page_links_map.get(left_page, set()) or left_page in page_links_map.get(right_page, set()):
                continue
            shared = left_srcs & page_source_sets.get(right_page, set())
            if shared:
                edges.add((left_page, right_page, "shared_source", f"共享 {len(shared)} 篇文献"))

    for row in snap.relations:
        left, right = row["source_record_id"], row["target_record_id"]
        if left in sources and right in sources:
            edges.add((left, right, "relation", row["relation_type"]))

    adjacent: dict[str, set[str]] = defaultdict(set)
    for left, right, _, _ in edges:
        adjacent[left].add(right)
        adjacent[right].add(left)

    # Compute per-node lint flags & overall Wiki health diagnostics
    page_to_page_degree: dict[str, int] = defaultdict(int)
    for left, right, kind, _ in edges:
        if kind in {"link", "shared_source"}:
            page_to_page_degree[left] += 1
            page_to_page_degree[right] += 1

    orphan_page_ids: list[str] = []
    single_source_page_ids: list[str] = []
    node_lint_flags: dict[str, list[str]] = {}
    for pkey, card in pages.items():
        flags: list[str] = []
        if len(pages) > 1 and page_to_page_degree.get(pkey, 0) == 0:
            flags.append("orphan_page")
            orphan_page_ids.append(pkey)
        if card.get("source_count", 0) <= 1:
            flags.append("single_source")
            single_source_page_ids.append(pkey)
        if flags:
            node_lint_flags[pkey] = flags
    for skey in sources:
        if len(adjacent[skey]) <= 1:
            node_lint_flags[skey] = ["weakly_linked"]
    for ukey in uncovered_nodes:
        node_lint_flags[ukey] = ["uncovered_paper"]

    total_lib = len(seen_catalog_papers)
    covered_lib = len(seen_catalog_papers & cited_paper_ids)
    coverage_ratio = round(covered_lib / total_lib, 3) if total_lib else 1.0
    health_issues = health_report(snap.pages, snap.sources, store.graph(snap), snap.relations)
    # Deterministic health score (0-100)
    score = 100
    if total_lib:
        score -= int((1.0 - coverage_ratio) * 35)
    score -= min(25, len(orphan_page_ids) * 8)
    score -= min(20, len(single_source_page_ids) * 5)
    score -= min(20, len(health_issues) * 5)
    score = max(15, min(100, score))

    suggested_actions: list[dict[str, Any]] = []
    if uncovered_papers:
        batch = uncovered_papers[:4]
        suggested_actions.append({
            "id": "weave-uncovered",
            "kind": "organize_uncovered",
            "title": f"编织 {len(uncovered_papers)} 篇未入库论文进知识图谱",
            "description": "将这些尚未被知识页引用的论文一键整理入库，消除知识图谱盲区。",
            "paper_ids": [p["paper_id"] for p in batch],
            "sources": [{"kind": "paper", "paper_id": p["paper_id"], "version_id": p["version_id"]} for p in batch],
        })
    if orphan_page_ids:
        suggested_actions.append({
            "id": "connect-orphans",
            "kind": "review_orphans",
            "title": f"关联 {len(orphan_page_ids)} 个孤立知识页",
            "description": "这些知识页尚未与其他专题或概念建立互链或共引关系。",
            "page_ids": orphan_page_ids[:6],
        })

    if focus:
        scope = {focus, *adjacent[focus]}
        filtered_edges = {edge for edge in edges if edge[0] == focus or edge[1] == focus}
    else:
        scope = set(nodes)
        filtered_edges = edges

    node_order = sorted(scope, key=lambda key: (
        key != focus,
        key in uncovered_nodes,
        -len(adjacent[key]),
        -nodes[key].get("updated_revision", 0),
        key,
    ))
    selection = set(node_order[:limit])
    shown = sorted(edge for edge in filtered_edges if edge[0] in selection and edge[1] in selection)
    edge_limit = limit * 6
    return {
        "revision": snap.revision,
        "focus": focus or None,
        "node_total": len(scope),
        "edge_total": len(filtered_edges),
        "truncated": len(selection) < len(scope) or len(shown) < len(filtered_edges) or len(shown) > edge_limit,
        "nodes": [
            {
                **nodes[key],
                "node_type": "page" if key in pages else ("uncovered" if key in uncovered_nodes else "source"),
                "degree": len(adjacent[key]),
                **({"lint_flags": node_lint_flags[key]} if key in node_lint_flags else {}),
            }
            for key in node_order[:limit]
        ],
        "edges": [
            {"from": left, "to": right, "kind": kind, **({"relation_type": label} if label else {})}
            for left, right, kind, label in shown[:edge_limit]
        ],
        "lint": {
            "score": score,
            "total_library_papers": total_lib,
            "covered_library_papers": covered_lib,
            "coverage_ratio": coverage_ratio,
            "orphan_page_ids": orphan_page_ids,
            "single_source_page_ids": single_source_page_ids,
            "uncovered_papers": uncovered_papers,
            "health_issues": health_issues,
            "suggested_actions": suggested_actions,
        },
    }
