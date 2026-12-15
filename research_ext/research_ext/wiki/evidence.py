"""Persistent full-text paper evidence and pending conversation discoveries."""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlencode

from research_ext.wiki.model import normalized, normalized_question, query_terms
from research_ext.wiki.retrieval import evidence_query

_WORDS_PER_CHUNK = 1200
_CHAPTER = re.compile(
    r"(?im)^\s*(?:\d+(?:\.\d+)*\.?\s+)?"
    r"(abstract|introduction|related work|background|methods?|methodology|approach|"
    r"experiments?|results?|evaluation|discussion|limitations?|conclusions?|appendix|"
    r"摘要|引言|相关工作|背景|方法|实验|结果|讨论|局限|结论|附录)\b"
)
_FIGURE = re.compile(r"(?im)^\s*(?:figure|fig\.|table|图|表)\s*[A-Z]*\d+")


def page_passages(pages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Keep original page coordinates and avoid dropping the end of long pages."""
    passages = []
    chapter = ""
    for page in pages:
        raw = page["text"]
        if headings := _CHAPTER.findall(raw):
            chapter = headings[-1].casefold()
        value = raw.strip() if page["kind"] == "layout" else normalized(raw)
        start = 0
        while start < len(value):
            end = min(start + _WORDS_PER_CHUNK, len(value))
            if end < len(value):
                separator = "\n" if page["kind"] == "layout" else " "
                split = value.rfind(separator, start + _WORDS_PER_CHUNK // 2, end)
                if split > start:
                    end = split
            passages.append({
                "anchor": "P" + str(page["page"]),
                "text": value[start:end].strip(),
                "section": chapter,
                "kind": page["kind"],
                "caption": bool(_FIGURE.search(raw)),
            })
            if end == len(value):
                break
            start = max(start + 1, end - 120)
    return passages


def compilation_passages(passages: list[dict[str, Any]], budget: int = 32_000) -> list[dict[str, Any]]:
    if sum(len(row["text"]) for row in passages) <= budget:
        return passages
    first_by_section = {}
    for i, row in enumerate(passages):
        if row["section"]:
            first_by_section.setdefault(row["section"], i)
    selected = dict.fromkeys([0, *first_by_section.values(), len(passages) - 1])
    regular = max(1, len(passages) // 24)
    for i in [*(range(0, len(passages), regular)), *range(len(passages))]:
        selected.setdefault(i, None)
    used = 0
    kept = []
    for i in selected:
        row = passages[i]
        size = len(row["text"])
        if used + size <= budget:
            kept.append(i)
            used += size
    return [passages[i] for i in sorted(kept)]


def paper_href(paper_id: str, version_id: str, anchor: str) -> str:
    return "#/library?" + urlencode({
        "paper": paper_id, "pdf": version_id, "page": int(anchor[1:]),
    })


def paper_locator(paper_id: str, version_id: str, anchor: str) -> dict[str, Any]:
    page = int(anchor[1:])
    return {
        "kind": "paper", "paper_id": paper_id, "version_id": version_id, "page": page,
        "document_url": f"/api/library/papers/{quote(paper_id, safe='')}/versions/{quote(version_id, safe='')}/document",
        "page_image_url": "/api/wiki/evidence-image?" + urlencode({
            "paper_id": paper_id, "version_id": version_id, "page": page,
        }),
    }


class WikiEvidenceIndex:
    def __init__(self, root: Path):
        self.path = root / "evidence.sqlite3"

    @contextmanager
    def connection(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path, timeout=15)) as db, db:
            db.row_factory = sqlite3.Row
            db.executescript("""
                CREATE TABLE IF NOT EXISTS papers(
                    identity TEXT PRIMARY KEY, stamp TEXT NOT NULL, paper_id TEXT NOT NULL,
                    version_id TEXT NOT NULL, title TEXT NOT NULL, coverage TEXT NOT NULL,
                    searchable INTEGER NOT NULL DEFAULT 1
                );
                CREATE VIRTUAL TABLE IF NOT EXISTS evidence USING fts5(
                    identity UNINDEXED, anchor UNINDEXED, body UNINDEXED, kind UNINDEXED,
                    section UNINDEXED, caption UNINDEXED, keywords
                );
                CREATE TABLE IF NOT EXISTS discoveries(
                    id TEXT PRIMARY KEY, payload TEXT NOT NULL, expires_at REAL NOT NULL,
                    outcome TEXT NOT NULL DEFAULT '', attempts INTEGER NOT NULL DEFAULT 0,
                    retry_at REAL NOT NULL DEFAULT 0
                );
            """)
            yield db

    def coverage(self) -> dict[str, dict[str, Any]]:
        if not self.path.is_file():
            return {}
        with self.connection() as db:
            return {
                row["identity"]: {**json.loads(row["coverage"]), "stamp": row["stamp"]}
                for row in db.execute("SELECT identity, stamp, coverage FROM papers")
            }

    def load(self, identity: str, stamp: str) -> list[dict[str, Any]] | None:
        if not self.path.is_file():
            return None
        with self.connection() as db:
            if not db.execute("SELECT 1 FROM papers WHERE identity=? AND stamp=?", (identity, stamp)).fetchone():
                return None
            return [dict(row) for row in db.execute(
                "SELECT anchor, body AS text, kind, section, caption FROM evidence WHERE identity=? ORDER BY rowid",
                (identity,),
            )]

    def replace(
        self, source: dict[str, Any], stamp: str, coverage: dict[str, Any],
        passages: list[dict[str, Any]],
    ) -> None:
        identity = source["identity"]
        title = source["title"]
        with self.connection() as db:
            db.execute(
                """INSERT INTO papers(identity,stamp,paper_id,version_id,title,coverage)
                   VALUES(?,?,?,?,?,?) ON CONFLICT(identity) DO UPDATE SET
                   stamp=excluded.stamp, title=excluded.title, coverage=excluded.coverage""",
                (identity, stamp, source["paper_id"], source["version_id"] or "", title, json.dumps(coverage)),
            )
            db.execute("DELETE FROM evidence WHERE identity = ?", (identity,))
            db.executemany("INSERT INTO evidence VALUES (?, ?, ?, ?, ?, ?, ?)", [
                (identity, row["anchor"], row["text"], row["kind"], row["section"], int(row["caption"]),
                 " ".join(sorted(query_terms(title + " " + row["text"]))))
                for row in passages
            ])

    def sync(self, identities: set[str], searchable: set[str]) -> None:
        if not self.path.is_file():
            return
        with self.connection() as db:
            for row in db.execute("SELECT identity, searchable FROM papers").fetchall():
                key = row["identity"]
                if key not in identities:
                    db.execute("DELETE FROM evidence WHERE identity = ?", (key,))
                    db.execute("DELETE FROM papers WHERE identity = ?", (key,))
                elif bool(row["searchable"]) != (key in searchable):
                    db.execute("UPDATE papers SET searchable = ? WHERE identity = ?", (int(key in searchable), key))

    def search(self, question: str, *, limit: int = 8) -> list[dict[str, Any]]:
        return [{
            **row,
            "link": paper_href(row["paper_id"], row["version_id"], row["anchor"]),
            "locator": paper_locator(row["paper_id"], row["version_id"], row["anchor"]),
        } for row, _ in self._ranked_matches(question, limit)]

    def _ranked_matches(self, question: str, limit: int) -> list[tuple[dict[str, Any], float]]:
        query = evidence_query(question)
        if not query.expression or limit < 1 or not self.path.is_file():
            return []
        results = []
        by_paper: dict[str, int] = {}
        used = set()
        with self.connection() as db:
            rows = db.execute("""
                WITH matches AS (
                    SELECT p.paper_id, p.version_id, p.identity, p.title,
                           e.anchor, e.body AS quote, e.kind, e.section,
                           e.caption, e.keywords, e.rank AS rating
                    FROM evidence(?) e JOIN papers p USING(identity)
                    WHERE p.searchable = 1
                    ORDER BY e.rank LIMIT 120
                )
                SELECT * FROM matches
            """, (query.expression,))
            for row in rows:
                key = (row["paper_id"], row["anchor"])
                if key in used or by_paper.get(row["paper_id"], 0) >= 3 or not query.qualifies(row["keywords"]):
                    continue
                used.add(key)
                by_paper[row["paper_id"]] = by_paper.get(row["paper_id"], 0) + 1
                hit = dict(row)
                hit.pop("keywords")
                rating = hit.pop("rating")
                results.append((hit, rating))
                if len(results) == limit:
                    break
        return results

    def enqueue(self, question: str, answer: str, hits: list[dict[str, Any]], now: float) -> None:
        query = {"question": question, "answer": answer, "links": [row["link"] for row in hits],
                 "papers": sorted({row["identity"] for row in hits})}
        payload = json.dumps(query, ensure_ascii=False)
        cited_evidence = sorted({
            (row["identity"], row["anchor"], normalized(row["quote"])) for row in hits
        })
        inputs = json.dumps([normalized_question(question), cited_evidence], ensure_ascii=False)
        key = hashlib.sha256(inputs.encode()).hexdigest()
        with self.connection() as db:
            db.execute("DELETE FROM discoveries WHERE expires_at < ?", (now,))
            count = db.execute("SELECT count(*) FROM discoveries WHERE outcome = ''").fetchone()[0]
            if count < 24:
                db.execute("INSERT OR IGNORE INTO discoveries(id,payload,expires_at) VALUES(?,?,?)",
                           (key, payload, now + 7 * 86400))

    def pending(self, now: float) -> tuple[str, dict[str, Any]] | None:
        if not self.path.is_file():
            return None
        with self.connection() as db:
            db.execute("DELETE FROM discoveries WHERE expires_at < ?", (now,))
            row = db.execute("SELECT * FROM discoveries WHERE outcome = '' AND retry_at <= ? ORDER BY rowid LIMIT 1",
                             (now,)).fetchone()
        return (row["id"], json.loads(row["payload"])) if row else None

    def complete(self, key: str, outcome: str) -> None:
        with self.connection() as db:
            db.execute("UPDATE discoveries SET payload = '{}', outcome = ? WHERE id = ?", (outcome, key))

    def defer(self, key: str, now: float) -> None:
        with self.connection() as db:
            db.execute("""
                UPDATE discoveries
                SET attempts=attempts+1, retry_at=?+60*(attempts+1),
                    outcome=CASE WHEN attempts >= 2 THEN 'failed' ELSE '' END,
                    payload=CASE WHEN attempts >= 2 THEN '{}' ELSE payload END
                WHERE id=?
            """, (now, key))
