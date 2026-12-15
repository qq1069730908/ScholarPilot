"""Publish whole, validated MinhMPA wiki trees behind one atomic revision pointer."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tempfile
import uuid
from collections import defaultdict
from collections.abc import Callable
from collections.abc import Set as AbstractSet
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal, TypedDict

from filelock import FileLock
from nanobot.utils.atomic_file import atomic_write_text, read_atomic_bytes

from research_ext.wiki.maintenance import (
    active_paper_sources,
    bibtex,
    health_report,
    linked_pages,
    page_archive_updates,
    source_coverage,
    source_is_active,
    source_lifecycle,
)
from research_ext.wiki.model import (
    FOOTNOTE,
    MAX_MARKDOWN,
    MAX_PAGES_PER_DRAFT,
    SOURCE_ID,
    WikiError,
    citation_key,
    clean_page,
    expanded_terms,
    markdown_literal,
    merge_evidence,
    page_id,
    search_score,
)
from research_ext.wiki.retrieval import evidence_query
from research_ext.wiki.upstream.scripts.init_llm_wiki import copy_starter, starter_dir
from research_ext.wiki.upstream.scripts.validate_wiki import (
    active_renderable_relations,
    load_relation_records,
    load_source_records,
    render_managed_section,
    validate_wiki,
)

_TOKEN = re.compile(r"[0-9a-f]{32}")
_KINDS = {"concepts": "concept", "entities": "entity", "synthesis": "synthesis"}
_RELATED_SECTION = "\n\n## 相关知识页\n\n"


def _json_file(path: Path) -> dict[str, Any]:
    return json.loads(read_atomic_bytes(path))


def _write_json(path: Path, value: dict[str, Any]) -> None:
    atomic_write_text(path, json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def _date() -> str:
    return datetime.now(UTC).date().isoformat()


def _stamp() -> str:
    return datetime.now(UTC).isoformat()


def _token(value: Any) -> str:
    if not isinstance(value, str) or not _TOKEN.fullmatch(value):
        raise WikiError(400, "INVALID_ID", "Wiki 草稿或版本标识无效。")
    return value


def _frontmatter(kind: str, title: str, record: str = "") -> str:
    # The upstream validator expects simple, single-line YAML scalars and lists.
    record_field = f"record_id: {record}\n" if record else ""
    encoded_title = _yaml_title(title)
    return f"---\n{record_field}page_type: {kind}\ntitle: {encoded_title}\naliases: []\ntags: []\n---\n\n"


def _yaml_title(value: str) -> str:
    return json.dumps(value, ensure_ascii=False).replace("[", "\\u005b").replace("]", "\\u005d")


def _source_slug(source_id: str) -> str:
    return source_id.lower()


class SourceUsage(TypedDict):
    page_id: str
    page_title: str
    page_status: str
    anchor: str
    quote: str


def _source_usage(pages: dict[str, Any]) -> dict[str, list[SourceUsage]]:
    usage = defaultdict(list)
    for key, page in sorted(pages.items()):
        for source, anchor, quote in sorted({citation_key(item) for item in page["citations"]}):
            usage[source].append({
                "page_id": key, "page_title": page["title"], "page_status": page.get("status", "active"),
                "anchor": anchor, "quote": quote,
            })
    return usage


def _usage_scope(kind: str, usage: list[SourceUsage]) -> str:
    if not usage:
        return "uncited"
    if kind == "chat":
        return "chat"
    if kind == "note":
        return "note"
    anchors = {row["anchor"] for row in usage}
    if anchors - {"TITLE", "ABSTRACT"}:
        return "full_text"
    return "abstract" if "ABSTRACT" in anchors else "title"


def _footnotes(citations: list[dict[str, Any]]) -> str:
    ids = sorted({row["source_id"] for row in citations})
    return "\n".join(f"[^{sid}]: `{sid}` — [[sources/{_source_slug(sid)}]]" for sid in ids)


@dataclass(frozen=True)
class Snapshot:
    token: str
    revision: int
    parent: str
    draft_id: str
    published_at: str
    pages: dict[str, Any]
    sources: dict[str, Any]
    relations: list[dict[str, Any]] = field(default_factory=list)


EMPTY = Snapshot("", 0, "", "", "", {}, {})


class LinkCandidate(TypedDict):
    from_page_id: str
    from_page_title: str
    to_page_id: str
    to_page_title: str
    reasons: list[Literal["missing_backlink", "shared_papers"]]
    shared_paper_ids: list[str]


@lru_cache(maxsize=12)
def _load_snapshot(revisions: Path, token: str) -> Snapshot:
    data = _json_file(revisions / _token(token) / "scholarpilot.json")
    return Snapshot(token=token, **data)


@lru_cache(maxsize=256)
def _load_markdown(path: Path) -> str:
    rendered = path.read_text(encoding="utf-8").split("\n---\n", 1)[1]
    marker = FOOTNOTE.search(rendered)
    return rendered[:marker.start()].strip() if marker else rendered.strip()


class WikiStore:
    def __init__(
        self, root: Path, *, paper_catalog: Callable[[], list[dict[str, Any]]] | None = None,
        chat_available: Callable[[dict[str, Any]], bool | None] | None = None,
    ):
        self.root = root
        self.drafts = root / "drafts"
        self.revisions = root / "revisions"
        self.pointer = root / "current.json"
        self._paper_catalog = paper_catalog
        self._chat_available = chat_available

    def _lock(self) -> FileLock:
        self.root.mkdir(parents=True, exist_ok=True)
        return FileLock(self.root / "write.lock", timeout=30)

    def _snapshot(self, token: str) -> Snapshot:
        return _load_snapshot(self.revisions, token)

    def current(self) -> Snapshot:
        try:
            token = _json_file(self.pointer)["token"]
        except FileNotFoundError:
            return EMPTY
        return self._snapshot(token)

    def history(self, current: Snapshot | None = None):
        snap = current if current is not None else self.current()
        while snap.token:
            yield snap
            snap = self._snapshot(snap.parent) if snap.parent else EMPTY

    def snapshot(self, revision: int | None) -> Snapshot:
        if revision is None:
            return self.current()
        for snap in self.history():
            if snap.revision == revision:
                return snap
        raise WikiError(404, "VERSION_NOT_FOUND", "Wiki 版本不存在。")

    def _markdown(self, token: str, key: str) -> str:
        return _load_markdown(self.revisions / _token(token) / "wiki_pages" / (page_id(key) + ".md"))

    def page(self, snap: Snapshot, key: str) -> dict[str, Any]:
        key = page_id(key)
        row = snap.pages.get(key)
        if row is None:
            raise WikiError(404, "PAGE_NOT_FOUND", "知识页不存在。")
        return {"status": "active", **row, "markdown": self._markdown(snap.token, key), "wiki_revision": snap.revision}

    def pages(
        self, snap: Snapshot, query: str = "", limit: int | None = 50, kind: str = "", *, status: str = "active",
    ) -> list[dict[str, Any]]:
        terms = expanded_terms(query)
        results: list[tuple[int, dict[str, Any]]] = []
        if query and not terms:
            return []
        expanded = evidence_query(query) if terms else None
        for key, row in snap.pages.items():
            if row.get("status", "active") != status or (kind and row["kind"] != kind):
                continue
            title = " ".join([row["title"], *row.get("aliases", [])])
            score = 0
            if expanded:
                markdown = self._markdown(snap.token, key)
                score = expanded.page_score(title, markdown)
                if score is None:
                    score = search_score(terms, title, markdown)
            if not terms or score:
                results.append((score, row))
        results.sort(key=lambda item: (-item[0], -item[1]["updated_revision"], item[1]["title"]))
        return [{"status": "active", **row} for _, row in results[:limit]]

    def consultations(
        self, snap: Snapshot, question: str, selected: list[str] | None = None,
    ) -> list[dict[str, Any]]:
        keys = selected if selected else [row["id"] for row in self.pages(snap, question, 12)]
        pages = []
        for key in keys:
            page = self.page(snap, key)
            if page["status"] == "archived" or any(
                not source_is_active(snap.sources[row["source_id"]]) for row in page["citations"]
            ):
                continue
            quote_limit = 12 if page.get("synthesis") else 4
            pages.append({**page, "sources": self.page_sources(snap, page, quote_limit=quote_limit)})
        return pages[:4]

    def graph(self, snap: Snapshot, *, page_ids: AbstractSet[str] | None = None) -> dict[str, set[str]]:
        keys = snap.pages.keys() if page_ids is None else page_ids
        return {key: (linked_pages(self._markdown(snap.token, key)) & keys) - {key} for key in keys}

    def health(self, snap: Snapshot) -> dict[str, Any]:
        pages = {key: row for key, row in snap.pages.items() if row.get("status") != "archived"}
        links = self.graph(snap, page_ids=pages.keys())
        return {
            "revision": snap.revision, "published_at": snap.published_at,
            "page_count": len(pages), "archived_page_count": len(snap.pages) - len(pages),
            "source_count": len(snap.sources),
            "crosslinks": sum(map(len, links.values())),
            "issues": health_report(pages, snap.sources, links, snap.relations),
            "source_coverage": source_coverage(snap.revision, pages, snap.sources),
        }

    def _link_repairs(self, snap: Snapshot) -> tuple[list[LinkCandidate], list[dict[str, Any]]]:
        graph = self.graph(snap, page_ids={key for key, row in snap.pages.items() if row.get("status") != "archived"})
        active = active_paper_sources(snap.sources)
        papers = {
            key: {active[cite["source_id"]]["paper_id"] for cite in page["citations"] if cite["source_id"] in active}
            for key, page in snap.pages.items() if key in graph
        }
        incoming: dict[str, set[str]] = defaultdict(set)
        for key, targets in graph.items():
            for target in targets:
                incoming[target].add(key)
        citing: dict[str, set[str]] = defaultdict(set)
        for key, paper_ids in papers.items():
            for paper_id in paper_ids:
                citing[paper_id].add(key)
        candidates: list[LinkCandidate] = []
        changed = []
        for key in sorted(graph):
            shared: dict[str, list[str]] = defaultdict(list)
            excluded = graph[key] | {key}
            for paper_id in sorted(papers[key]):
                for other in citing[paper_id] - excluded:
                    shared[other].append(paper_id)
            additions: list[LinkCandidate] = []
            for other in sorted((incoming[key] - excluded) | shared.keys()):
                reasons: list[Literal["missing_backlink", "shared_papers"]] = []
                if other in incoming[key]:
                    reasons.append("missing_backlink")
                shared_paper_ids = shared.get(other, [])
                if len(shared_paper_ids) >= 2:
                    reasons.append("shared_papers")
                if reasons:
                    additions.append({
                        "from_page_id": key, "from_page_title": snap.pages[key]["title"],
                        "to_page_id": other, "to_page_title": snap.pages[other]["title"], "reasons": reasons,
                        "shared_paper_ids": shared_paper_ids if len(shared_paper_ids) >= 2 else [],
                    })
                    if len(additions) == 6:
                        break
            if additions:
                page = self.page(snap, key)
                links = "\n".join(f"- [[{item['to_page_id']}]]" for item in additions)
                _, section, tail = page["markdown"].rpartition(_RELATED_SECTION)
                if section and all(line.startswith("- [[") and line.endswith("]]") for line in tail.splitlines()):
                    page["markdown"] += "\n" + links
                else:
                    page["markdown"] += _RELATED_SECTION + links
                if len(page["markdown"]) <= MAX_MARKDOWN:
                    candidates.extend(additions)
                    changed.append(page)
        return candidates, changed

    def maintenance_preview(self, snap: Snapshot) -> dict[str, Any]:
        candidates, _ = self._link_repairs(snap)
        return {"revision": snap.revision, "candidates": candidates}

    def repair_links(self) -> None:
        with self._lock():
            current = self.current()
            _, changed = self._link_repairs(current)
            if changed:
                self._publish(current, {"id": uuid.uuid4().hex, "pages": changed, "sources": current.sources})

    @staticmethod
    def page_sources(snap: Snapshot, page: dict[str, Any], *, quote_limit: int = 24) -> list[dict[str, Any]]:
        return [
            {**snap.sources[item["source_id"]], "anchor": item["anchor"], "quote": item["quote"]}
            for item in page["citations"][:quote_limit]
        ]

    def versions(self, key: str) -> list[dict[str, Any]]:
        key = page_id(key)
        return [
            {"revision": snap.revision, "published_at": snap.published_at, "title": row["title"],
             "status": row.get("status", "active")}
            for snap in self.history()
            if (row := snap.pages.get(key)) is not None and row["updated_revision"] == snap.revision
        ]

    def paper_links(self, snap: Snapshot, paper_id: str) -> list[dict[str, Any]]:
        matches = {key: value for key, value in snap.sources.items() if value.get("paper_id") == paper_id}
        return [
            {
                "id": row["id"], "title": row["title"], "kind": row["kind"],
                "citations": [
                    {**matches[item["source_id"]], "anchor": item["anchor"], "quote": item["quote"]}
                    for item in row["citations"] if item["source_id"] in matches
                ],
            }
            for row in snap.pages.values()
            if row.get("status") != "archived" and any(item["source_id"] in matches for item in row["citations"])
        ]

    def source(self, snap: Snapshot, key: str) -> dict[str, Any]:
        if not SOURCE_ID.fullmatch(key):
            raise WikiError(400, "INVALID_ID", "Wiki 来源标识无效。")
        if key not in snap.sources:
            raise WikiError(404, "SOURCE_NOT_FOUND", "Wiki 来源不存在。")
        source = snap.sources[key]
        usage = _source_usage(snap.pages).get(key, [])
        return {
            **source, "usage_scope": _usage_scope(source["kind"], usage), "used_in": usage,
            "excerpts": [{"anchor": anchor, "quote": quote}
                         for anchor, quote in sorted({(row["anchor"], row["quote"]) for row in usage})],
        }

    def published_excerpts(self, snap: Snapshot, key: str) -> tuple[tuple[str, str], ...]:
        """Get the last published citations even if a current edit removed them."""
        for revision in self.history(snap):
            excerpts = {(cite["anchor"], cite["quote"]) for page in revision.pages.values()
                        for cite in page["citations"] if cite["source_id"] == key}
            if excerpts or key not in revision.sources:
                return tuple(sorted(excerpts))
        return ()

    def add_note(self, title: str, content: str, source_format: str) -> dict[str, Any]:
        identity = "note:" + hashlib.sha256(f"{source_format}\0{content}".encode()).hexdigest()
        with self._lock():
            current = self.current()
            for key, row in current.sources.items():
                if row["identity"] == identity:
                    return {"source_id": key, "revision": current.revision, "created": False}
            number = max((int(key[4:]) for key in current.sources), default=0) + 1
            if number > 9999:
                raise WikiError(409, "SOURCE_LIMIT", "Wiki 来源数量已达到当前格式的上限。")
            key = f"SRC-{number:04d}"
            self._publish(current, {
                "id": uuid.uuid4().hex, "pages": [], "maintenance": True, "sources": {
                    **current.sources, key: {"id": key, "identity": identity, "title": title, "kind": "note",
                                             "format": source_format, "added_date": _date(), "status": "active"},
                }, "note_contents": {key: content},
            })
            return {"source_id": key, "revision": current.revision + 1, "created": True}

    def note(self, snap: Snapshot, key: str) -> dict[str, Any]:
        if not isinstance(key, str) or not SOURCE_ID.fullmatch(key):
            raise WikiError(400, "INVALID_ID", "Wiki 来源标识无效。")
        row = snap.sources.get(key)
        if row is None or row["kind"] != "note":
            raise WikiError(404, "SOURCE_NOT_FOUND", "Wiki 笔记来源不存在。")
        path = self.revisions / _token(snap.token) / "raw" / (_source_slug(key) + "-original.txt")
        try:
            content = path.read_text(encoding="utf-8")
        except FileNotFoundError:
            raise WikiError(404, "SOURCE_UNAVAILABLE", "笔记原文不可用。") from None
        return {**row, "text": content}

    def create_draft(
        self, snap: Snapshot, pages: list[dict[str, Any]], sources: dict[str, Any],
    ) -> dict[str, Any]:
        draft = {
            "id": uuid.uuid4().hex, "base_revision": snap.revision, "base_token": snap.token,
            "edit_version": 1, "created_at": _stamp(), "updated_at": _stamp(),
            "pages": pages, "sources": sources,
        }
        with self._lock():
            self.drafts.mkdir(exist_ok=True)
            _write_json(self.drafts / (draft["id"] + ".json"), draft)
            return self._draft_view(draft, self.current())

    def revise(self, key: str) -> dict[str, Any]:
        snap = self.current()
        page = self.page(snap, key)
        return self.create_draft(snap, [page], {
            row["source_id"]: snap.sources[row["source_id"]] for row in page["citations"]
        })

    def _read_draft(self, key: str) -> dict[str, Any]:
        try:
            return _json_file(self.drafts / (_token(key) + ".json"))
        except FileNotFoundError:
            raise WikiError(404, "DRAFT_NOT_FOUND", "Wiki 草稿不存在。") from None

    def _published(self, draft_id: str, current: Snapshot) -> Snapshot | None:
        return next((snap for snap in self.history(current) if snap.draft_id == draft_id), None)

    def published_operation(self, operation_id: str) -> dict[str, Any] | None:
        published = self._published(operation_id, self.current())
        return self._publish_result(published) if published else None

    def _draft_view(self, draft: dict[str, Any], current: Snapshot) -> dict[str, Any]:
        base = self._snapshot(draft["base_token"]) if draft["base_token"] else EMPTY
        published = self._published(draft["id"], current)
        return {
            **{key: value for key, value in draft.items() if key != "base_token"},
            "status": "published" if published else ("draft" if base.token == current.token else "stale"),
            "published_revision": published.revision if published else None,
            "pages": [{
                **page,
                "change": "update" if page["id"] in base.pages else "add",
                "previous": self.page(base, page["id"]) if page["id"] in base.pages else None,
            } for page in draft["pages"]],
        }

    def draft(self, key: str) -> dict[str, Any]:
        return self._draft_view(self._read_draft(key), self.current())

    def list_drafts(self) -> list[dict[str, Any]]:
        current = self.current()
        published = {snap.draft_id for snap in self.history(current)}
        drafts = []
        for path in self.drafts.glob("*.json"):
            if path.stem in published or not _TOKEN.fullmatch(path.stem):
                continue
            try:
                data = _json_file(path)
            except FileNotFoundError:
                continue
            drafts.append({
                "id": data["id"], "edit_version": data["edit_version"], "updated_at": data["updated_at"],
                "titles": [page["title"] for page in data["pages"]], "base_revision": data["base_revision"],
                "status": "draft" if data["base_token"] == current.token else "stale",
            })
        return sorted(drafts, key=lambda row: row["updated_at"], reverse=True)

    def _assert_editable(self, draft: dict[str, Any], current: Snapshot, edit_version: Any) -> None:
        if self._published(draft["id"], current):
            raise WikiError(409, "ALREADY_PUBLISHED", "该草稿已发布。")
        if type(edit_version) is not int or edit_version != draft["edit_version"]:
            raise WikiError(409, "DRAFT_CHANGED", "草稿已变更，请重新读取。")

    def edit(self, key: str, edit_version: Any, changes: Any) -> dict[str, Any]:
        with self._lock():
            draft = self._read_draft(key)
            current = self.current()
            self._assert_editable(draft, current, edit_version)
            if not isinstance(changes, list) or not 1 <= len(changes) <= MAX_PAGES_PER_DRAFT:
                raise WikiError(400, "INVALID_REQUEST", "请选择需要保留和发布的知识页。")
            originals = {page["id"]: page for page in draft["pages"]}
            pages = []
            for row in changes:
                if not isinstance(row, dict):
                    raise WikiError(400, "INVALID_REQUEST", "知识页格式无效。")
                original = originals.pop(page_id(row.get("id")), None)
                if original is None:
                    raise WikiError(400, "INVALID_REQUEST", "草稿只能编辑已提出的知识页。")
                evidence = merge_evidence(citation_key(item) for item in original["citations"])
                pages.append(clean_page({**original, **row}, evidence))
            draft.update(pages=pages, edit_version=draft["edit_version"] + 1, updated_at=_stamp())
            _write_json(self.drafts / (key + ".json"), draft)
            return self._draft_view(draft, current)

    def discard(self, key: str, edit_version: Any) -> dict[str, Any]:
        with self._lock():
            draft = self._read_draft(key)
            self._assert_editable(draft, self.current(), edit_version)
            (self.drafts / (key + ".json")).unlink()
        return {"id": key, "status": "discarded"}

    def publish(self, key: str, edit_version: Any) -> dict[str, Any]:
        with self._lock():
            draft = self._read_draft(key)
            current = self.current()
            published = self._published(key, current)
            if published:
                return self._publish_result(published)
            self._assert_editable(draft, current, edit_version)
            if current.token != draft["base_token"]:
                raise WikiError(409, "WIKI_CHANGED", "Wiki 已有新版本，请按最新内容重新生成草稿。")
            return self._publish(current, draft, refresh_sources=True)

    def publish_generated(
        self, base: Snapshot, pages: list[dict[str, Any]], sources: dict[str, Any],
        relations: list[dict[str, Any]] | None = None, *, require_active: str = "",
        maintenance_operation: str = "", restore_page: str = "",
        operation_id: str = "",
        check_materials: Callable[[list[dict[str, Any]]], bool] | None = None,
    ) -> dict[str, Any]:
        with self._lock():
            current = self.current()
            operation = operation_id or maintenance_operation
            if operation and (published := self._published(operation, current)):
                return self._publish_result(published)
            if current.token != base.token:
                raise WikiError(409, "WIKI_CHANGED", "Wiki 已更新，整理任务将重新核对最新内容。")
            catalog = self._paper_catalog() if self._paper_catalog is not None else None
            if check_materials is not None and catalog is not None and not check_materials(catalog):
                raise WikiError(409, "WIKI_CHANGED", "核对期间的论文材料已更新，整理任务将重新核对。")
            if maintenance_operation and not restore_page and not relations and all(
                self._same_page(current, page) for page in pages
            ) and all(current.sources.get(key) == row for key, row in sources.items()):
                return {"id": maintenance_operation, "status": "unchanged", "revision": current.revision, "pages": []}
            return self._publish(current, {
                "id": operation or uuid.uuid4().hex, "pages": pages, "sources": sources,
                "relations": relations or [], "require_active": require_active,
                "verified_refresh": bool(operation), "restore_page": restore_page,
            }, refresh_sources=True, catalog=catalog, check_materials=check_materials)

    def _same_page(self, snap: Snapshot, proposed: dict[str, Any]) -> bool:
        if proposed["id"] not in snap.pages:
            return False
        current = self.page(snap, proposed["id"])
        return all(proposed.get(field, current.get(field)) == current.get(field) for field in (
            "title", "markdown", "citations", "aliases", "synthesis",
        ))

    def record_source_index(
        self, base: Snapshot, key: str, material: dict[str, Any],
        check_materials: Callable[[list[dict[str, Any]]], bool],
    ) -> None:
        """Record a verified local index without rewriting or re-approving knowledge pages."""
        with self._lock():
            current = self.current()
            source = current.sources.get(key)
            if source and source.get("index_stamp") == material["index_stamp"]:
                return
            catalog = self._paper_catalog() if self._paper_catalog is not None else None
            if (current.token != base.token or not source or not source_is_active(source)
                or source.get("index_stamp") or source["identity"] != material["identity"]
                or (catalog is not None and not check_materials(catalog))):
                raise WikiError(409, "WIKI_CHANGED", "建立索引期间的来源已更新，请重新核对。")
            self._publish(current, {
                "id": uuid.uuid4().hex, "pages": [], "maintenance": True, "sources": {
                    **current.sources,
                    key: {**source, "index_stamp": material["index_stamp"], "checksum": material["checksum"]},
                },
            }, refresh_sources=True, catalog=catalog, check_materials=check_materials)

    def sync_sources(self, catalog: list[dict[str, Any]] | Callable[[], list[dict[str, Any]]]) -> Snapshot:
        with self._lock():
            current = self.current()
            sources, lifecycle = source_lifecycle(
                current.sources, catalog() if callable(catalog) else catalog, self._chat_available,
            )
            if sources != current.sources or page_archive_updates(current.pages, sources, current.revision + 1):
                self._publish(current, {"id": uuid.uuid4().hex, "pages": [], "sources": sources,
                                        "relations": lifecycle, "maintenance": True})
                return self.current()
            return current

    def _publish(
        self, current: Snapshot, change: dict[str, Any], *, refresh_sources: bool = False,
        catalog: list[dict[str, Any]] | None = None,
        check_materials: Callable[[list[dict[str, Any]]], bool] | None = None,
    ) -> dict[str, Any]:
        self.revisions.mkdir(exist_ok=True)
        token = uuid.uuid4().hex
        with tempfile.TemporaryDirectory(prefix="publish-", dir=self.revisions) as directory:
            stage = Path(directory) / "wiki"
            if current.token:
                shutil.copytree(self.revisions / current.token, stage)
            else:
                copy_starter(starter_dir(), stage, False)
            if refresh_sources and catalog is None and self._paper_catalog is not None:
                catalog = self._paper_catalog()
            published = self._write_revision(stage, token, current, change, catalog=catalog)
            issues = validate_wiki(stage)
            if issues:
                raise WikiError(422, "WIKI_VALIDATION_FAILED", "Wiki 页面或链接校验失败。", issues=issues[:30])
            if refresh_sources and self._paper_catalog is not None:
                latest = self._paper_catalog()
                if (check_materials is not None and not check_materials(latest)) or (
                    source_lifecycle(published.sources, latest, self._chat_available)[0] != published.sources
                ):
                    raise WikiError(409, "WIKI_CHANGED", "保存期间的来源已更新，请按最新材料重新核对。")
            os.replace(stage, self.revisions / token)
            _write_json(self.pointer, {"token": token})
        return self._publish_result(published)

    @staticmethod
    def _publish_result(snap: Snapshot) -> dict[str, Any]:
        return {
            "id": snap.draft_id, "status": "published", "revision": snap.revision,
            "pages": [row for row in snap.pages.values() if row["updated_revision"] == snap.revision],
        }

    def _write_revision(
        self, stage: Path, token: str, current: Snapshot, draft: dict[str, Any], *, catalog: list[dict[str, Any]] | None,
    ) -> Snapshot:
        revision = current.revision + 1
        now = _stamp()
        pages = dict(current.pages)
        sources = dict(draft["sources"] if draft.get("maintenance") else current.sources)
        for page in draft["pages"]:
            key = page["id"]
            if pages.get(key, {}).get("status") == "archived" and draft.get("restore_page") != key:
                raise WikiError(409, "PAGE_ARCHIVED", "这张知识页已归档，须重新核对来源后恢复。")
            kind = _KINDS[key.split("/", 1)[0]]
            body = _frontmatter(kind, page["title"]) + page["markdown"] + "\n\n" + _footnotes(page["citations"])
            (stage / "wiki_pages" / (key + ".md")).write_text(body + "\n", encoding="utf-8")
            pages[key] = {
                "id": key, "title": page["title"], "kind": kind, "updated_revision": revision,
                "citations": page["citations"], "aliases": page.get("aliases", pages.get(key, {}).get("aliases", [])),
            }
            synthesis = page.get("synthesis")
            if synthesis is None and (previous := current.pages.get(key, {}).get("synthesis")):
                # A researcher can edit the free-form body and reorder citations.
                synthesis = {name: value for name, value in previous.items() if name != "references"}
            if synthesis:
                pages[key]["synthesis"] = synthesis
            for item in page["citations"]:
                source_id = item["source_id"]
                sources[source_id] = draft["sources"][source_id]
        updates = draft.get("relations", [])
        if catalog is not None:
            sources, lifecycle = source_lifecycle(sources, catalog, self._chat_available)
            updates = [*updates, *lifecycle]
        if (identity := draft.get("require_active")) and not any(
            row["identity"] == identity and row.get("status", "active") == "active" for row in sources.values()
        ):
            raise WikiError(409, "SOURCE_NO_LONGER_CURRENT", "此论文版本已退出当前整理范围。")
        for page in draft["pages"]:
            if (draft.get("verified_refresh") or page.get("synthesis")) and not all(
                source_is_active(sources[item["source_id"]]) for item in page["citations"]
            ):
                raise WikiError(409, "SOURCE_NO_LONGER_CURRENT", "部分原文已退出当前整理范围。")
        archived = page_archive_updates(pages, sources, revision)
        if archived.keys() - current.pages.keys():
            raise WikiError(409, "SOURCE_NO_LONGER_CURRENT", "知识页的原文已退出当前整理范围。")
        pages.update(archived)
        usage = _source_usage(pages)
        for key, content in draft.get("note_contents", {}).items():
            (stage / "raw" / (_source_slug(key) + "-original.txt")).write_text(content, encoding="utf-8")
        for source_id, source in sources.items():
            self._write_source(stage, source_id, source, usage.get(source_id, []))
        relations = self._write_relations(stage, current.relations, updates, sources)
        (stage / "wiki_records" / "bibtex" / "scholarpilot.bib").write_text(bibtex(sources), encoding="utf-8")
        self._write_navigation(stage, revision, pages, sources, draft["pages"])
        state = {
            "revision": revision, "parent": current.token, "draft_id": draft["id"], "published_at": now,
            "pages": pages, "sources": sources, "relations": relations,
        }
        _write_json(stage / "scholarpilot.json", state)
        return Snapshot(token=token, **state)

    @staticmethod
    def _write_source(
        stage: Path, key: str, source: dict[str, Any], usage: list[SourceUsage],
    ) -> None:
        slug = _source_slug(key)
        raw_path = f"raw/{slug}.md"
        page_path = f"wiki_pages/sources/{slug}.md"
        title = source["title"]
        quotes = sorted({(row["anchor"], row["quote"]) for row in usage})
        locations = {
            (anchor, quote): "excerpt-" + hashlib.sha256(f"{anchor}\0{quote}".encode()).hexdigest()[:16]
            for anchor, quote in quotes
        }
        excerpt = "\n\n".join(
            f'<a id="{locations[anchor, quote]}"></a>\n\n### {anchor}\n\n> {quote}' for anchor, quote in quotes
        )
        material = f"# {title}\n\n{excerpt}\n"
        (stage / raw_path).write_text(material, encoding="utf-8")
        fingerprint = hashlib.sha256(material.encode("utf-8")).hexdigest()
        record_title = title.replace("]", "］").replace("[", "［")
        source_type = {"paper": "paper", "chat": "transcript", "note": "note"}[source["kind"]]
        record = (
            f"record_id: {key}\nrecord_type: source\nstatus: {source.get('status', 'active')}\nsource_storage: local\n"
            f"raw_path: {raw_path}\npage_path: {page_path}\n"
            f"source_type: {source_type}\n"
            f"source_format: markdown\n"
            f'title: {_yaml_title(record_title)}\nauthors: []\nadded_date: {source["added_date"]}\n'
            f"processed_date: {_date()}\ncontent_fingerprint: sha256:{fingerprint}\n"
        )
        for name in ("doi", "arxiv_id", "superseded_by"):
            if value := source.get(name):
                record += f"{name}: {_yaml_title(str(value))}\n"
        (stage / "wiki_records" / "sources" / (key + ".yaml")).write_text(record, encoding="utf-8")
        heading = markdown_literal(title)
        summary = _frontmatter("source_summary", record_title, key) + f"# {heading}\n\n"
        scope = {
            "uncited": "此版本没有知识页引用该材料。", "title": "引用范围限于论文题名。",
            "abstract": "引用范围限于论文摘要和书目信息。", "full_text": "知识页引用了论文正文页。",
            "chat": "知识页引用了所选对话消息。", "note": "知识页引用了笔记正文。",
        }[_usage_scope(source["kind"], usage)]
        summary += f"{scope} 原样摘录保存在 `{raw_path}`。\n"
        if source["kind"] == "note":
            summary += f"\n[查看完整笔记](../../raw/{slug}-original.txt)\n"
        if usage:
            summary += "\n## 这份材料在知识页中的用途\n\n"
            for row in usage:
                label = markdown_literal(row["page_title"])
                status = "（已归档）" if row["page_status"] == "archived" else ""
                anchor = markdown_literal(row["anchor"])
                quote = markdown_literal(row["quote"])
                destination = f"../../{raw_path}#{locations[row['anchor'], row['quote']]}"
                summary += f"- [[{row['page_id']}|{label}]]{status} · [{anchor}]({destination})\n  > {quote}\n"
        (stage / page_path).write_text(summary, encoding="utf-8")

    @staticmethod
    def _write_relations(
        stage: Path, previous: list[dict[str, Any]], updates: list[dict[str, Any]], sources: dict[str, Any],
    ) -> list[dict[str, Any]]:
        edges = {
            (row["source_record_id"], row["target_record_id"], row["relation_type"]): row.copy()
            for row in previous
        }
        for row in updates:
            key = (row["source_record_id"], row["target_record_id"], row["relation_type"])
            if key[0] not in sources or key[1] not in sources:
                continue
            record = edges.get(key)
            metadata = {
                "record_id": record["record_id"] if record else f"REL-{len(edges) + 1:04d}",
                "record_type": "relation", "direction": "source_to_target",
                "created_date": record["created_date"] if record else _date(),
            }
            edges[key] = {**metadata, **row}
        directory = stage / "wiki_records" / "relations"
        directory.mkdir(exist_ok=True)
        for (left, right, kind), row in edges.items():
            if kind == "supersedes":
                active = sources[left].get("superseded_by") == right
            else:
                active = all(sources[sid].get("status", "active") == "active" for sid in (left, right))
            row["status"] = "active" if active else "archived"
            lines = [f"{key}: {_yaml_title(str(value))}" for key, value in row.items() if key != "evidence"]
            if row["evidence"]:
                lines += ["evidence:", *(f"  - {_yaml_title(value)}" for value in row["evidence"])]
            else:
                lines.append("evidence: []")
            (directory / (row["record_id"] + ".yaml")).write_text("\n".join(lines) + "\n", encoding="utf-8")
        errors: list[str] = []
        records = load_source_records(stage, errors)
        relation_records = load_relation_records(stage, errors)
        groups: dict[str, list[Any]] = {}
        for row in active_renderable_relations(stage, relation_records, records):
            groups.setdefault(str(row.data["source_record_id"]), []).append(row)
        for key, group in groups.items():
            path = stage / "wiki_pages" / "sources" / (_source_slug(key) + ".md")
            with path.open("a", encoding="utf-8") as output:
                output.write("\n" + "\n".join(render_managed_section(stage, group, records)) + "\n")
        return list(edges.values())

    @staticmethod
    def _write_navigation(
        stage: Path, revision: int, pages: dict[str, Any], sources: dict[str, Any], changes: list[dict[str, Any]],
    ) -> None:
        root = stage / "wiki_pages"
        index = _frontmatter("index", "Index") + "# Index\n\n## Sources\n\n"
        index += "\n".join(f"- [[sources/{_source_slug(key)}]]" for key in sorted(sources))
        for section, heading in (("entities", "Entities"), ("concepts", "Concepts"), ("synthesis", "Synthesis")):
            index += f"\n\n## {heading}\n\n"
            index += "\n".join(f"- [[{key}]]" for key, row in sorted(pages.items())
                               if key.startswith(section + "/") and row.get("status") != "archived")
        archived = [f"- [[{key}]]" for key, row in sorted(pages.items()) if row.get("status") == "archived"]
        if archived:
            index += "\n\n## Archive\n\n" + "\n".join(archived)
        (root / "index.md").write_text(index + "\n\n## Questions\n\n- [[questions]]\n", encoding="utf-8")
        with (root / "log.md").open("a", encoding="utf-8") as log:
            log.write(f"\n## {_date()} · {revision}\n\n")
            log.write(("\n".join(f"- [[{row['id']}]]" for row in changes) if changes else "- 来源与版本同步") + "\n")

    def chat_enabled(self, session_key: str) -> bool:
        try:
            settings = _json_file(self.root / "chat-settings.json")
        except FileNotFoundError:
            return True
        return settings.get(session_key) is not False

    def set_chat_enabled(self, session_key: str, enabled: Any) -> dict[str, bool]:
        if type(enabled) is not bool:
            raise WikiError(400, "INVALID_REQUEST", "Wiki 问答开关需要布尔值。")
        with self._lock():
            path = self.root / "chat-settings.json"
            settings = _json_file(path) if path.exists() else {}
            if enabled:
                settings.pop(session_key, None)
            else:
                settings[session_key] = False
            _write_json(path, settings)
        return {"enabled": enabled}
