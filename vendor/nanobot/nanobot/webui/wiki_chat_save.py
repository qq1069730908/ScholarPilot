"""Use a stored answer and its local evidence to prepare and save one Wiki update."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
from collections import defaultdict
from typing import Any
from urllib.parse import parse_qs, urlsplit

from research_ext.wiki.browse import page_card
from research_ext.wiki.evidence import paper_locator
from research_ext.wiki.maintenance import source_is_active, superseded_paper_identities
from research_ext.wiki.model import PAGE_ID, WikiError, page_id, text
from research_ext.wiki.refresh import candidate_stamp
from research_ext.wiki.service import WikiService
from research_ext.wiki.store import Snapshot

from nanobot.webui.paper_library import LibraryError
from nanobot.webui.wiki_sources import WikiSources

_LOCAL_LINK = re.compile(r"\[[^\]\n]+\]\((#/library\?[^\s)]+)\)")
_PAPER_ANCHOR = re.compile(r"P([1-9][0-9]{0,8})")
_MAX_PAPERS = 4
_MAX_PAGES = 4


def _fingerprint(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


class WikiChatSave:
    def __init__(self, sources: WikiSources, service: WikiService):
        self.sources = sources
        self.service = service
        self.store = service.store

    async def _answer(self, payload: dict[str, Any]) -> tuple[dict[str, Any], str]:
        return await self.sources.chat_answer(payload.get("session_key"), payload.get("message_id"))

    def _collect(self, snap: Snapshot, answer: str):
        catalog = self.sources.catalog()
        compiled = {row["identity"] for row in snap.sources.values()}
        superseded = superseded_paper_identities(catalog, compiled)
        papers = {(row["paper_id"], row["version_id"]): row for row in catalog
                  if row["version_id"] and row["identity"] not in superseded}
        linked_pages = []
        pages_by_paper: dict[tuple[str, str], set[int]] = defaultdict(set)

        def include(paper_id: str, version_id: str, page: str) -> None:
            pair = (paper_id, version_id)
            if pair not in papers or (pair not in pages_by_paper and len(pages_by_paper) >= _MAX_PAPERS):
                return
            if re.fullmatch(r"[1-9][0-9]{0,8}", page):
                number = int(page)
                count = papers[pair].get("page_count")
                if (not count or number <= count) and len(pages_by_paper[pair]) < _MAX_PAGES:
                    pages_by_paper[pair].add(number)

        for link in _LOCAL_LINK.findall(answer)[:24]:
            query = parse_qs(urlsplit(link).fragment.partition("?")[2])
            if query.get("tab") == ["knowledge"]:
                key = query.get("page", [""])[0]
                if not PAGE_ID.fullmatch(key):
                    continue
                revision_text = query.get("revision", [""])[0]
                try:
                    if revision_text and not re.fullmatch(r"[1-9][0-9]{0,8}", revision_text):
                        continue
                    cited = self.store.snapshot(int(revision_text)) if revision_text else snap
                    page = self.store.page(cited, key)
                except WikiError as error:
                    if error.status != 404:
                        raise
                    continue
                if key in snap.pages and key not in linked_pages:
                    linked_pages.append(key)
                for cite in page["citations"]:
                    source = cited.sources[cite["source_id"]]
                    if source["kind"] == "paper" and source.get("version_id") and (
                        anchor := _PAPER_ANCHOR.fullmatch(cite["anchor"])
                    ):
                        include(source["paper_id"], source["version_id"], anchor[1])
            else:
                include(query.get("paper", [""])[0], query.get("pdf", [""])[0], query.get("page", [""])[0])
        return [(papers[pair], sorted(pages)) for pair, pages in pages_by_paper.items()], linked_pages

    async def _prepare(self, snap: Snapshot, chat: dict[str, Any], answer: str):
        groups, linked_pages = await asyncio.to_thread(self._collect, snap, answer)
        evidence = []
        materials = [chat]
        fingerprints = {}
        for candidate, pages in groups:
            paper_id, version = candidate["paper_id"], candidate["version_id"]
            try:
                material, = await self.sources.select(
                    [{"kind": "paper", "paper_id": paper_id, "version_id": version, "pages": pages}],
                )
            except (WikiError, LibraryError) as error:
                if error.status not in {404, 422} and getattr(error, "code", "") != "INVALID_PAGES":
                    raise
                continue
            allowed = {f"P{page}" for page in pages}
            passages = [row for row in material["passages"] if row["anchor"] in allowed]
            if not passages:
                continue
            material["passages"] = passages
            materials.append(material)
            fingerprints[candidate["identity"]] = candidate_stamp(candidate)
            for row in passages:
                evidence.append({
                    "title": material["title"], "anchor": row["anchor"],
                    "excerpt": row["text"][:240], "locator": paper_locator(paper_id, version, row["anchor"]),
                })
        preview_id = _fingerprint([snap.token, answer, materials, fingerprints])
        return preview_id, evidence, materials, fingerprints, linked_pages

    async def preview(self, payload: dict[str, Any]) -> dict[str, Any]:
        chat, answer = await self._answer(payload)
        snap = await asyncio.to_thread(self.store.current)
        preview_id, evidence, _, _, linked_pages = await self._prepare(snap, chat, answer)
        # Strip application links when selecting candidate topics.
        query = _LOCAL_LINK.sub("", answer)[:1500]
        matched = await asyncio.to_thread(self.store.pages, snap, query, 8) if query.strip() else []
        options = []
        preferred = list(dict.fromkeys([*linked_pages, *(row["id"] for row in matched)]))
        for key in preferred:
            row = snap.pages[key]
            if row.get("status", "active") == "active" and all(
                source_is_active(snap.sources[cite["source_id"]]) for cite in row["citations"]
            ):
                options.append(page_card(row))
        return {
            "preview_id": preview_id, "revision": snap.revision,
            "session_key": chat["session_key"], "message_id": chat["message_ids"][0],
            "answer_excerpt": chat["passages"][0]["text"][:600],
            "evidence": evidence, "targets": options[:5], "recommended_page_id": options[0]["id"] if options else None,
        }

    async def save(self, payload: dict[str, Any]) -> dict[str, Any]:
        preview = text(payload.get("preview_id"), 64, "保存预览标识")
        if not re.fullmatch(r"[a-f0-9]{64}", preview):
            raise WikiError(400, "INVALID_REQUEST", "保存预览标识无效。")
        raw_target = payload.get("page_id")
        target = page_id(raw_target) if raw_target is not None else None
        chat, answer = await self._answer(payload)
        operation = _fingerprint(["chat-save", chat["identity"], chat["session_generation"], answer, target])[:32]
        if published := await asyncio.to_thread(self.store.published_operation, operation):
            return published
        snap = await asyncio.to_thread(self.store.current)
        current_preview, _, materials, expected, _ = await self._prepare(snap, chat, answer)
        if current_preview != preview:
            raise WikiError(409, "SAVE_PREVIEW_CHANGED", "回答、来源或 Wiki 已更新，请重新预览后再保存。")

        def check_materials(catalog: list[dict[str, Any]]) -> bool:
            by_identity = {row["identity"]: candidate_stamp(row) for row in catalog if row.get("indexable", True)}
            return self.sources.chat_available(chat) is True and all(
                by_identity.get(key) == stamp for key, stamp in expected.items()
            )

        return await self.service.save_chat_section(snap, materials, target, operation, check_materials)
