"""Compile new library versions in the background and resume from published sources."""

from __future__ import annotations

import asyncio
import json
import sqlite3
import time
from contextlib import suppress
from typing import TYPE_CHECKING, Any

from loguru import logger
from research_ext.wiki.maintenance import source_is_active, superseded_paper_identities
from research_ext.wiki.model import WikiError
from research_ext.wiki.notes import note_material
from research_ext.wiki.refresh import (
    RefreshPlan,
    RefreshQueue,
    candidate_stamp,
    plan_refreshes,
    restoration_draft,
)

from nanobot.runtime_admission import RuntimeMaintenanceError
from nanobot.utils.atomic_file import atomic_write_text
from nanobot.webui.paper_library import LibraryError

if TYPE_CHECKING:
    from research_ext.wiki.service import WikiService
    from research_ext.wiki.store import Snapshot

    from nanobot.runtime_admission import RuntimeAdmission
    from nanobot.webui.wiki_sources import WikiSources

_TRANSIENT = {"MODEL_FAILED", "MODEL_UNAVAILABLE", "WIKI_CHANGED", "WIKI_BUSY"}
_REPAIRABLE = {"MODEL_INVALID", "WIKI_VALIDATION_FAILED", "UNSUPPORTED_CLAIMS"}


class LibraryWiki:
    def __init__(self, service: WikiService, sources: WikiSources, admission: RuntimeAdmission):
        self.service = service
        self.sources = sources
        self.admission = admission
        self.failures = service.store.root / "library-failures.json"
        self._wake = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._processing: str | None = None
        self._legacy_checked: dict[str, tuple[int, str, float | None]] = {}
        self.refreshes = RefreshQueue(service.evidence.path)

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._run(), name="library-wiki")
        self.notify()

    def notify(self) -> None:
        self._wake.set()

    async def close(self) -> None:
        if self._task is not None:
            self._task.cancel()
            with suppress(asyncio.CancelledError):
                await self._task
            self._task = None

    def _errors(self) -> dict[str, Any]:
        try:
            return json.loads(self.failures.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}

    def _save_errors(self, errors: dict[str, Any]) -> None:
        self.failures.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(self.failures, json.dumps(errors, ensure_ascii=False, indent=2))

    def _catalog(self):
        snapshot = self.service.store.current()
        compiled = {source["identity"]: source for source in snapshot.sources.values()}
        return snapshot.revision, compiled, self.sources.catalog(), self._errors()

    def _sync_catalogue(self) -> tuple[list[dict[str, Any]], Snapshot]:
        catalog = self.sources.lifecycle_catalog()
        searchable = {row["paper_id"]: row["identity"] for row in catalog}
        self.service.evidence.sync({row["identity"] for row in catalog}, set(searchable.values()))
        return catalog, self.service.store.sync_sources(self.sources.lifecycle_catalog)

    async def catalogue_changed(self) -> None:
        # The library mutation is already committed. If wiki storage is busy,
        # the worker reconciles from the persisted catalogue after this call.
        try:
            await asyncio.to_thread(self._sync_catalogue)
        except (WikiError, OSError, TimeoutError, sqlite3.Error):
            logger.exception("ScholarPilot Wiki deferred a library catalogue change")
        finally:
            self.notify()

    def _ready(self, candidate: dict[str, Any], coverage: dict[str, Any], compiled: dict[str, Any],
               superseded: bool) -> bool:
        stamp = self.sources.material_stamp(candidate)
        return coverage.get("stamp") == stamp and (superseded or compiled.get("index_stamp") == stamp)

    def _current_failure(self, candidate: dict[str, Any], compiled: dict[str, Any], errors: dict[str, Any]):
        failure = errors.get(candidate["identity"])
        if failure:
            stamp = self.sources.material_stamp(candidate)
            if failure.get("stamp", compiled.get("index_stamp") or stamp) == stamp:
                return failure
        return None

    def status(self, paper_id: str = "") -> dict[str, Any]:
        revision, compiled, candidates, errors = self._catalog()
        coverage = self.service.evidence.coverage()
        superseded = superseded_paper_identities(candidates, compiled)
        items = []
        for item in candidates:
            if paper_id and paper_id != item["paper_id"]:
                continue
            key = item["identity"]
            failure = self._current_failure(item, compiled.get(key, {}), errors)
            ready = self._ready(item, coverage.get(key, {}), compiled.get(key, {}), key in superseded)
            status = "processing" if key == self._processing else "ready" if ready else "failed" if failure else "queued"
            items.append({
                "paper_id": item["paper_id"], "version_id": item["version_id"],
                "status": status, "error": failure["message"] if status == "failed" else None,
                "coverage": {name: value for name, value in coverage.get(key, {}).items() if name != "stamp"},
                "source_status": compiled.get(key, {}).get("status", "active") if key in compiled else None,
            })
        return {"revision": revision, "papers": items}

    async def retry(self, paper_id: str) -> dict[str, Any]:
        _, _, candidates, _ = await asyncio.to_thread(self._catalog)
        targets = [item["identity"] for item in candidates if item["paper_id"] == paper_id]
        if not targets:
            raise WikiError(404, "PAPER_NOT_FOUND", "论文不存在。")
        # The indexer and this mutation write on the same event loop. Reload
        # after the awaited catalogue read to avoid overwriting its latest state.
        errors = self._errors()
        for key in targets:
            errors.pop(key, None)
            self._legacy_checked.pop(key, None)
        self._save_errors(errors)
        self.start()
        return await asyncio.to_thread(self.status, paper_id)

    def _failure(self, key: str, code: str, message: str, stamp: str) -> None:
        errors = self._errors()
        previous = errors.get(key, {})
        attempts = 1 + (previous.get("attempts", 0) if previous.get("stamp", stamp) == stamp else 0)
        retry_at = time.time() + 45 * attempts if code in _TRANSIENT and attempts < 3 else None
        errors[key] = {"code": code, "message": message, "attempts": attempts, "retry_at": retry_at, "stamp": stamp}
        self._save_errors(errors)

    async def _migrate_legacy_sources(
        self, snap: Snapshot, candidates: list[dict[str, Any]], compiled: dict[str, Any], now: float,
    ) -> tuple[bool, set[str]]:
        deferred = set()
        store = self.service.store
        for candidate in candidates:
            key = candidate["identity"]
            source = compiled.get(key)
            if not source or not source_is_active(source) or source.get("index_stamp"):
                continue
            stamp = self.sources.material_stamp(candidate)
            scope = (snap.revision, stamp)
            checked = self._legacy_checked.get(key)
            if checked and checked[:2] == scope:
                if checked[2] is None:
                    continue
                if checked[2] > now:
                    deferred.add(key)
                    continue
            self._processing = key
            try:
                with self.admission.activity():
                    excerpts = await asyncio.to_thread(store.published_excerpts, snap, source["id"])
                    material = await asyncio.to_thread(
                        self.sources.index_published_source, candidate, source, excerpts, self.service.evidence,
                    )
                    if material is None:
                        self._legacy_checked[key] = (*scope, None)
                        continue

                    def current_material(catalog: list[dict[str, Any]]) -> bool:
                        return any(row["identity"] == key and row.get("indexable", True)
                                   and self.sources.material_stamp(row) == stamp for row in catalog)

                    await asyncio.to_thread(store.record_source_index, snap, source["id"], material, current_material)
            except (WikiError, LibraryError, OSError) as error:
                self._legacy_checked[key] = (*scope, now + 60)
                deferred.add(key)
                logger.warning("ScholarPilot Wiki deferred local indexing of a published source ({})",
                               error.code if isinstance(error, WikiError) else type(error).__name__)
            else:
                self._legacy_checked.pop(key, None)
                errors = self._errors()
                if errors.pop(key, None) is not None:
                    self._save_errors(errors)
                return True, deferred
            finally:
                self._processing = None
        return False, deferred

    async def _compile(self, candidate: dict[str, Any]) -> None:
        with self.admission.activity():
            material = await asyncio.to_thread(self.sources.library_material, candidate, self.service.evidence)
            identity = candidate["identity"]
            try:
                await asyncio.wait_for(self.service.organize([material], require_active=identity), timeout=180)
            except WikiError as error:
                if error.code not in _REPAIRABLE:
                    raise
                await asyncio.wait_for(
                    self.service.organize(
                        [material],
                        focus="只写有明确证据的结论。逐字复制引文并写明实验条件。保留仍有效的来源。",
                        require_active=identity,
                    ),
                    timeout=180,
                )

    def _claim_refresh(self, snap: Snapshot, catalog: list[dict[str, Any]]) -> tuple[RefreshPlan, str] | None:
        processing = self.refreshes.processing()
        published = {}
        if processing:
            for historic in self.service.store.history(snap):
                if historic.draft_id in processing:
                    published[historic.draft_id] = historic.revision
                    processing.remove(historic.draft_id)
                if not processing:
                    break
        plans = plan_refreshes(snap, catalog)
        self.refreshes.reconcile(published, plans)
        if not plans or (claimed := self.refreshes.claim(time.time())) is None:
            return None
        operation, key, lease = claimed
        plan = plans.get(key)
        if plan is None or plan.operation != operation:
            self.refreshes.defer(operation, lease, time.time(), "WIKI_CHANGED", count=False)
            return None
        return plan, lease

    async def _restore_topic(self, snap: Snapshot, plan: RefreshPlan) -> dict[str, Any]:
        page = await asyncio.to_thread(self.service.store.page, snap, plan.page_id)
        anchors: dict[str, set[str]] = {}
        for cite in page["citations"]:
            anchors.setdefault(cite["source_id"], set()).add(cite["anchor"])
        originals = {}
        for key, locations in anchors.items():
            if key in plan.papers:
                material = await asyncio.to_thread(
                    self.sources.library_material, plan.papers[key], self.service.evidence, fresh=True,
                )
                passages = await asyncio.to_thread(self.sources.review_passages, material, self.service.evidence)
                originals[key] = {**material, "passages": passages}
            elif snap.sources[key]["kind"] == "note":
                originals[key] = note_material(await asyncio.to_thread(self.service.store.note, snap, key))
            else:
                originals[key] = await self.sources.review_chat(snap.sources[key], sorted(locations))
        restored, sources = restoration_draft(snap, page, originals)
        await self.service._verify([restored], [], sources)

        def check_materials(catalog: list[dict[str, Any]]) -> bool:
            current = {row["identity"]: row for row in catalog if row.get("indexable", True)}
            return all(
                (latest := current.get(expected["identity"])) is not None
                and candidate_stamp(latest) == candidate_stamp(expected) for expected in plan.papers.values()
            )

        return await asyncio.to_thread(
            self.service.store.publish_generated, snap, [restored], sources,
            maintenance_operation=plan.operation, restore_page=plan.page_id, check_materials=check_materials,
        )

    async def _recompile_topic(self, snap: Snapshot, plan: RefreshPlan) -> dict[str, Any]:
        candidates = {row["identity"]: row for row in plan.papers.values()}
        materials = [
            await asyncio.to_thread(self.sources.library_material, item, self.service.evidence)
            for item in candidates.values()
        ]
        return await self.service.organize(
            materials, target=plan.page_id, refresh=True, base=snap, maintenance_operation=plan.operation,
            focus="保留仍由有效原文支持的结论，去除已撤回的证据，并核对每项引文和适用条件。",
        )

    async def _refresh_topic(self, snap: Snapshot, catalog: list[dict[str, Any]]) -> bool:
        claim = await asyncio.to_thread(self._claim_refresh, snap, catalog)
        if claim is None:
            return False
        plan, lease = claim
        try:
            with self.admission.activity():
                work = self._restore_topic(snap, plan) if plan.restore else self._recompile_topic(snap, plan)
                result = await asyncio.wait_for(work, timeout=180)
        except (asyncio.CancelledError, RuntimeMaintenanceError):
            await asyncio.to_thread(self.refreshes.defer, plan.operation, lease, time.time(), "WIKI_PAUSED", count=False)
            raise
        except (WikiError, LibraryError, OSError, TimeoutError) as error:
            code = error.code if isinstance(error, WikiError) else "MODEL_FAILED" if isinstance(error, TimeoutError) else "SOURCE_UNAVAILABLE"
            await asyncio.to_thread(self.refreshes.defer, plan.operation, lease, time.time(), code, count=code != "WIKI_CHANGED")
            logger.warning("ScholarPilot Wiki could not refresh a knowledge page ({})", code)
        else:
            await asyncio.to_thread(self.refreshes.finish, plan.operation, lease, result["revision"])
        return True

    async def _process_discovery(self, candidates: dict[str, dict[str, Any]]) -> bool:
        index = self.service.evidence
        pending = await asyncio.to_thread(index.pending, time.time())
        if pending is None:
            return False
        key, entry = pending
        selected = [candidates[identity] for identity in entry["papers"][:4] if identity in candidates]
        outcome = "skipped"
        if len({row["paper_id"] for row in selected}) >= 2:
            try:
                with self.admission.activity():
                    outcome = await asyncio.wait_for(self.service.capture_discovery(entry, selected), timeout=180)
            except (WikiError, TimeoutError) as error:
                logger.warning("ScholarPilot could not verify a Wiki conversation discovery")
                if isinstance(error, TimeoutError) or error.code in _TRANSIENT:
                    await asyncio.to_thread(index.defer, key, time.time())
                    return True
            except LibraryError:
                logger.warning("ScholarPilot could not find the conversation's paper evidence")
        await asyncio.to_thread(index.complete, key, outcome)
        return True

    async def _run(self) -> None:
        while True:
            self._wake.clear()
            try:
                with self.admission.activity():
                    catalog, snap = await asyncio.to_thread(self._sync_catalogue)
                errors = self._errors()
                candidates = [row for row in catalog if row.get("indexable", True)]
                now = time.time()
                all_candidates = {row["identity"]: row for row in candidates}
                compiled = {row["identity"]: row for row in snap.sources.values()}
                migrated, deferred = await self._migrate_legacy_sources(snap, candidates, compiled, now)
                if migrated:
                    continue
                if await self._refresh_topic(snap, catalog):
                    continue
                indexed = await asyncio.to_thread(self.service.evidence.coverage)
                superseded = superseded_paper_identities(candidates, compiled)
                pending = None
                for item in candidates:
                    identity = item["identity"]
                    source = compiled.get(identity, {})
                    if identity in deferred or self._ready(item, indexed.get(identity, {}), source, identity in superseded):
                        continue
                    failure = self._current_failure(item, source, errors)
                    if not failure or (failure.get("retry_at") is not None and failure["retry_at"] <= now):
                        pending = item
                        break
                if pending is not None:
                    key = self._processing = pending["identity"]
                    stamp = self.sources.material_stamp(pending)
                    try:
                        if key in superseded:
                            with self.admission.activity():
                                await asyncio.to_thread(self.sources.library_material, pending, self.service.evidence)
                        else:
                            await self._compile(pending)
                    except WikiError as error:
                        if error.code != "SOURCE_NO_LONGER_CURRENT":
                            self._failure(key, error.code, error.message, stamp)
                    except LibraryError as error:
                        self._failure(key, "SOURCE_UNAVAILABLE", error.message, stamp)
                    except TimeoutError:
                        self._failure(key, "MODEL_FAILED", "模型整理超时，将稍后重试。", stamp)
                    finally:
                        self._processing = None
                    continue
                if await self._process_discovery(all_candidates):
                    continue
                with self.admission.activity():
                    await asyncio.to_thread(self.service.store.repair_links)
            except RuntimeMaintenanceError:
                pass
            except Exception:
                logger.exception("Library Wiki indexing suspended temporarily")
            try:
                await asyncio.wait_for(self._wake.wait(), timeout=20)
            except TimeoutError:
                pass
