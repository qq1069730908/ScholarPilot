"""Plan page refreshes from published citations and persist their retry state."""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import uuid
from collections import defaultdict
from collections.abc import Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

from research_ext.wiki.maintenance import source_is_active
from research_ext.wiki.model import WikiError, clean_page, merge_evidence

if TYPE_CHECKING:
    from research_ext.wiki.store import Snapshot

_RULE_VERSION = 1
_LEASE_SECONDS = 240
_RETRY_DELAYS = (45, 90, 180)
_SOURCE_MARKER = re.compile(r"\[\^(SRC-\d{4})\]")


def _digest(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def candidate_stamp(row: dict[str, Any]) -> str:
    return _digest({key: value for key, value in row.items() if key != "indexable"})


def _known_ids(row: dict[str, Any]) -> set[tuple[str, str]]:
    doi = (row.get("doi") or "").strip().lower()
    doi = re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)", "", doi)
    arxiv = (row.get("arxiv_id") or "").strip().lower()
    arxiv = re.sub(r"^(?:https?://arxiv\.org/(?:abs|pdf)/|arxiv:\s*)", "", arxiv)
    arxiv = re.sub(r"(?:v\d+)?(?:\.pdf)?$", "", arxiv)
    return {item for item in (("doi", doi), ("arxiv", arxiv)) if item[1]}


class _Catalogue:
    def __init__(self, rows: list[dict[str, Any]]):
        self.by_identity = {row["identity"]: row for row in rows}
        self.latest = {row["paper_id"]: row for row in rows}
        self.by_checksum: dict[str, list[dict[str, Any]]] = defaultdict(list)
        self.by_known_id: dict[tuple[str, str], set[str]] = defaultdict(set)
        for row in rows:
            if checksum := row.get("checksum"):
                self.by_checksum[checksum].append(row)
            for known in _known_ids(row):
                self.by_known_id[known].add(row["paper_id"])

    def replacement(self, source: dict[str, Any], successor: str) -> dict[str, Any] | None:
        if successor in self.by_identity:
            return self.by_identity[successor]
        if source["identity"] in self.by_identity:
            exact = self.by_identity[source["identity"]]
            return exact if exact["version_id"] else self.latest[exact["paper_id"]]
        checksum = source.get("checksum")
        if checksum:
            same_file = self.by_checksum.get(checksum, [])
            if len(same_file) == 1:
                return same_file[0]
        if source["paper_id"] in self.latest:
            return self.latest[source["paper_id"]]
        known = _known_ids(source)
        if not known:
            return None
        matching_papers = set().union(*(self.by_known_id.get(identity, set()) for identity in known))
        return self.latest[matching_papers.pop()] if len(matching_papers) == 1 else None


@dataclass(frozen=True)
class RefreshPlan:
    page_id: str
    operation: str
    fingerprint: str
    restore: bool
    papers: dict[str, dict[str, Any]]


def plan_refreshes(snap: Snapshot, catalog: list[dict[str, Any]]) -> dict[str, RefreshPlan]:
    catalogue = _Catalogue(catalog)
    plans = {}
    for page_id, page in snap.pages.items():
        restore = page.get("status") == "archived"
        sources = {cite["source_id"]: snap.sources[cite["source_id"]] for cite in page["citations"]}
        if not sources or (not restore and all(source_is_active(row) for row in sources.values())):
            continue
        papers = {}
        signals = []
        viable = True
        for key, row in sorted(sources.items()):
            active = source_is_active(row)
            successor = snap.sources.get(row.get("superseded_by"), {}).get("identity", "")
            candidate = None
            if row["kind"] == "paper":
                candidate = catalogue.replacement(row, successor) if restore or not active else None
                if candidate and not candidate.get("indexable", True):
                    viable = False
                    break
                if candidate:
                    papers[key] = candidate
            if restore and not (candidate if row["kind"] == "paper" else active):
                viable = False
                break
            material = candidate or catalogue.by_identity.get(row["identity"])
            signals.append((key, row["identity"], active, successor, row.get("index_stamp"),
                            candidate_stamp(material) if material else row.get("session_generation")))
        if not viable:
            continue
        fingerprint = _digest((_RULE_VERSION, page_id, page["updated_revision"], restore, page["citations"], signals))
        plans[page_id] = RefreshPlan(page_id, fingerprint[:32], fingerprint, restore, papers)
    return plans


def restoration_draft(
    snap: Snapshot, page: dict[str, Any], materials: dict[str, dict[str, Any]],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Keep the authored text and prove every original citation from current material."""
    identities = {source["identity"]: key for key, source in snap.sources.items()}
    next_id = max((int(key[4:]) for key in snap.sources), default=0)
    source_ids = {}
    sources = {}
    evidence_parts = []
    for old_key, material in materials.items():
        identity = material["identity"]
        if identity not in identities:
            next_id += 1
            if next_id > 9999:
                raise WikiError(409, "SOURCE_LIMIT", "Wiki 来源数量已达到当前格式的上限。")
            identities[identity] = f"SRC-{next_id:04d}"
        key = source_ids[old_key] = identities[identity]
        sources[key] = {
            **snap.sources.get(key, snap.sources[old_key]),
            **{field: value for field, value in material.items() if field != "passages"},
            "id": key, "status": "active", "superseded_by": "",
        }
        evidence_parts.extend((key, item["anchor"], item["text"]) for item in material["passages"])
    evidence = merge_evidence(evidence_parts)
    citations = []
    for cite in page["citations"]:
        key, anchor, quote = source_ids[cite["source_id"]], cite["anchor"], cite["quote"]
        if not any(quote in passage for passage in evidence.get((key, anchor), ())) and re.fullmatch(r"P\d+", anchor):
            matching = {
                location for (source_id, location), passages in evidence.items()
                if key == source_id and re.fullmatch(r"P\d+", location) and any(quote in passage for passage in passages)
            }
            if len(matching) == 1:
                anchor = matching.pop()
        if not any(quote in passage for passage in evidence.get((key, anchor), ())):
            raise WikiError(422, "QUOTE_RECHECK_FAILED", "现有材料未能核对知识页的原引用。")
        citations.append({"source_id": key, "anchor": anchor, "quote": quote})
    markdown = _SOURCE_MARKER.sub(lambda match: f"[^{source_ids.get(match[1], match[1])}]", page["markdown"])
    verified = clean_page({**page, "markdown": markdown, "citations": citations}, evidence)
    if page.get("synthesis", {}).get("references") and len(verified["citations"]) != len(citations):
        raise WikiError(422, "QUOTE_RECHECK_FAILED", "原有比较引用合并后无法保留全部出处定位。")
    return {**page, **verified}, sources


class RefreshQueue:
    def __init__(self, path: Path):
        self.path = path

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path, timeout=15)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS page_refresh_tasks (
                operation TEXT PRIMARY KEY, page_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0,
                next_attempt REAL NOT NULL DEFAULT 0, lease_until REAL NOT NULL DEFAULT 0,
                lease TEXT NOT NULL DEFAULT '', published_revision INTEGER, error_code TEXT,
                UNIQUE(page_id, fingerprint)
            )""")
            yield db

    def processing(self) -> set[str]:
        if not self.path.is_file():
            return set()
        with self._connect() as db:
            return {row[0] for row in db.execute("SELECT operation FROM page_refresh_tasks WHERE status = 'processing'")}

    def reconcile(self, published: dict[str, int], plans: dict[str, RefreshPlan]) -> None:
        if not plans and not published and not self.path.is_file():
            return
        operations = {plan.operation for plan in plans.values()}
        with self._connect() as db:
            db.executemany("""UPDATE page_refresh_tasks SET status='completed', published_revision=?,
                            error_code=NULL, lease='', lease_until=0 WHERE operation=?""",
                           [(revision, operation) for operation, revision in published.items()])
            obsolete = [(operation,) for (operation,) in db.execute("""SELECT operation FROM page_refresh_tasks
                WHERE status IN ('queued','processing','failed')""") if operation not in operations]
            db.executemany("UPDATE page_refresh_tasks SET status='obsolete', lease='' WHERE operation=?", obsolete)
            db.executemany("""INSERT INTO page_refresh_tasks (operation, page_id, fingerprint) VALUES (?,?,?)
                              ON CONFLICT(operation) DO UPDATE SET status='queued', attempts=0,
                              next_attempt=lease_until, error_code=NULL WHERE status='obsolete'""",
                           [(plan.operation, plan.page_id, plan.fingerprint) for plan in plans.values()])

    def claim(self, now: float) -> tuple[str, str, str] | None:
        if not self.path.is_file():
            return None
        lease = uuid.uuid4().hex
        with self._connect() as db:
            return db.execute("""UPDATE page_refresh_tasks SET status='processing', lease=?, lease_until=?
                WHERE operation = (SELECT operation FROM page_refresh_tasks
                    WHERE (status='queued' AND next_attempt<=?) OR (status='processing' AND lease_until<=?)
                    ORDER BY next_attempt, page_id LIMIT 1) RETURNING operation, page_id, lease""",
                (lease, now + _LEASE_SECONDS, now, now)).fetchone()

    def finish(self, operation: str, lease: str, revision: int) -> None:
        with self._connect() as db:
            db.execute("""UPDATE page_refresh_tasks SET status='completed', published_revision=?,
                          lease='', lease_until=0, error_code=NULL WHERE operation=? AND lease=?""",
                       (revision, operation, lease))

    def defer(self, operation: str, lease: str, now: float, code: str, *, count: bool = True) -> None:
        with self._connect() as db:
            row = db.execute("SELECT attempts FROM page_refresh_tasks WHERE operation=? AND lease=?",
                             (operation, lease)).fetchone()
            if row is None:
                return
            attempts = row[0] + int(count)
            retry_at = now + (_RETRY_DELAYS[attempts - 1] if count and 0 < attempts <= len(_RETRY_DELAYS) else 20)
            status = "failed" if attempts > len(_RETRY_DELAYS) else "queued"
            db.execute("""UPDATE page_refresh_tasks SET status=?, attempts=?, next_attempt=?,
                          lease='', lease_until=0, error_code=? WHERE operation=? AND lease=?""",
                       (status, attempts, retry_at, code, operation, lease))
