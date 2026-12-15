"""Check withdrawal, verified recovery, and durable background page refreshes."""

import asyncio
import json
import sqlite3
from types import SimpleNamespace

import pytest
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from research_ext.wiki.refresh import RefreshPlan, RefreshQueue, plan_refreshes
from research_ext.wiki.service import WikiService
from research_ext.wiki.store import WikiStore

from nanobot.runtime_admission import RuntimeAdmission
from nanobot.webui.library_wiki import LibraryWiki
from nanobot.webui.paper_library import (
    _load,
    _write,
    import_file,
    set_paper_withdrawn,
    update_paper,
    version_document,
)
from nanobot.webui.wiki_sources import WikiSources


def write_paper(path, title, original):
    writer = PdfWriter()
    writer.add_metadata({"/Title": title})
    page = writer.add_blank_page(width=612, height=792)
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"), NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({NameObject("/F1"): writer._add_object(font)}),
    })
    stream = DecodedStreamObject()
    stream.set_data(f"BT /F1 11 Tf 20 700 Td ({original}) Tj ET".encode())
    page[NameObject("/Contents")] = writer._add_object(stream)
    writer.write(path)


def worker_at(tmp_path, complete, *, chat_available=None):
    sources = WikiSources(SimpleNamespace(settings=SimpleNamespace(config=SimpleNamespace(path=tmp_path / "config.json"))))
    store = WikiStore(tmp_path / "research-wiki", paper_catalog=sources.lifecycle_catalog, chat_available=chat_available)
    return LibraryWiki(WikiService(store, complete), sources, RuntimeAdmission())


def prepare_source(worker, candidate, key):
    material = worker.sources.library_material(candidate, worker.service.evidence)
    return {
        **{field: value for field, value in material.items() if field != "passages"},
        "id": key, "added_date": "2026-11-01",
    }


def fixture_page(key, citations, text=None):
    records = [{"source_id": source, "anchor": anchor, "quote": quote} for source, anchor, quote in citations]
    return {"id": key, "title": "Evidence for " + key.split("/")[1], "citations": records,
            "markdown": text or "\n\n".join(f"{quote} [^{source}]" for source, _, quote in citations)}


@pytest.mark.asyncio
async def test_reimport_matches_content_and_recovers_after_interrupted_queue_ack(tmp_path, monkeypatch):
    accepted = False
    audits = []

    async def complete(messages, _):
        assert messages[0]["content"].startswith("Independently audit")
        audits.append(json.loads(messages[-1]["content"])["pages"][0])
        return json.dumps({"verified": accepted})

    worker = worker_at(tmp_path, complete)
    store = worker.service.store
    library = worker.sources.library
    original = tmp_path / "original.pdf"
    same_title = tmp_path / "same-title.pdf"
    quote = "The calibration panel uses eight samples."
    write_paper(original, "Calibration Panel", quote)
    write_paper(same_title, "Calibration Panel", "The calibration panel uses five samples.")
    imported = import_file(library, str(original))
    candidate, = worker.sources.catalog()
    source = prepare_source(worker, candidate, "SRC-0001")
    key = "concepts/calibration-panel"
    manual = "The calibration panel uses eight samples. I marked this as the reference protocol. [^SRC-0001]"
    first = store.publish_generated(store.current(), [fixture_page(key, [(source["id"], "P1", quote)], manual)], {
        source["id"]: source,
    })["revision"]

    copied = version_document(library, imported["paper_id"], imported["version_id"])
    moved = tmp_path / "temporary-copy.pdf"
    copied.rename(moved)
    assert not worker.sources.catalog() and worker.sources.lifecycle_catalog()[-1]["identity"] == source["identity"]
    assert store.sync_sources(worker.sources.lifecycle_catalog).revision == first
    moved.rename(copied)

    # Model a pre-upgrade hard removal which no longer retains the library IDs.
    state = _load(library)
    state["papers"] = []
    _write(library, state)
    archived = store.sync_sources(worker.sources.lifecycle_catalog)
    assert store.page(archived, key)["archive"]["last_active_revision"] == first
    assert store.page(archived, key)["markdown"] == manual
    import_file(library, str(same_title))
    assert not plan_refreshes(archived, worker.sources.lifecycle_catalog())
    assert not audits

    reimported = import_file(library, str(original))
    assert reimported["paper_id"] != imported["paper_id"] and reimported["version_id"] != imported["version_id"]
    catalog = worker.sources.lifecycle_catalog()
    plan = plan_refreshes(archived, catalog)[key]
    assert plan.papers[source["id"]]["paper_id"] == reimported["paper_id"]
    assert await worker._refresh_topic(archived, catalog)
    assert store.current().revision == archived.revision
    assert len(audits) == 1
    assert audits[0]["citations"] == [{"source_id": "SRC-0002", "anchor": "P1", "quote": quote}]

    restarted = worker_at(tmp_path, complete)
    assert not await restarted._refresh_topic(archived, catalog)
    with sqlite3.connect(restarted.refreshes.path) as db:
        status, attempts, error = db.execute(
            "SELECT status, attempts, error_code FROM page_refresh_tasks WHERE operation=?", (plan.operation,),
        ).fetchone()
        assert (status, attempts, error) == ("queued", 1, "UNSUPPORTED_CLAIMS")
        db.execute("UPDATE page_refresh_tasks SET next_attempt=0 WHERE operation=?", (plan.operation,))

    def failed_ack(*_):
        raise OSError("simulated process interruption after publication")

    accepted = True
    monkeypatch.setattr(restarted.refreshes, "finish", failed_ack)
    with pytest.raises(OSError, match="interruption after publication"):
        await restarted._refresh_topic(archived, catalog)
    current = store.current()
    assert store.page(current, key)["status"] == "active"
    assert store.page(current, key)["markdown"] == manual.replace("SRC-0001", "SRC-0002")
    assert current.sources["SRC-0002"]["paper_id"] == reimported["paper_id"]
    assert store.page(store.snapshot(first), key)["markdown"] == manual

    after_crash = worker_at(tmp_path, complete)
    assert not await after_crash._refresh_topic(current, catalog)
    with sqlite3.connect(after_crash.refreshes.path) as db:
        assert db.execute("SELECT status, published_revision FROM page_refresh_tasks WHERE operation=?",
                          (plan.operation,)).fetchone() == ("completed", current.revision)
    assert store.current().revision == current.revision and len(audits) == 2


@pytest.mark.asyncio
async def test_rebuilds_only_affected_page_and_keeps_independent_chat_evidence(tmp_path):
    expected = []

    async def complete(messages, _):
        if messages[0]["content"].startswith("Independently audit"):
            return '{"verified":true}'
        context = json.loads(messages[-1]["content"])
        assert context["required_page_ids"] == ["synthesis/mixed-sources"]
        keep, add = expected.pop(0)
        old, = context["existing_pages"]
        assert {cite["source_id"] for cite in old["citations"]} == keep
        citations = [(cite["source_id"], cite["anchor"], cite["quote"]) for cite in old["citations"]]
        for row in context["selected_sources"]:
            passage = next(p for p in row["passages"] if p["anchor"] == "P1")
            assert row["source_id"] == add
            citations.append((row["source_id"], passage["anchor"], passage["text"]))
        assert bool(context["selected_sources"]) == bool(add)
        return json.dumps({"pages": [fixture_page(old["id"], citations)]})

    chat_present = True
    worker = worker_at(tmp_path, complete, chat_available=lambda row: chat_present or row["id"] == "SRC-0005")
    store = worker.service.store
    library = worker.sources.library
    rows, paths = [], []
    quotes = ["The control uses eight examples.", "The companion uses six examples.", "The revised control uses nine examples."]
    for name, title, quote in zip(("2101.07868v1", "benchmark", "2101.07868v2"), ("Control", "Companion", "Control"), quotes):
        path = tmp_path / f"{name}.pdf"
        write_paper(path, title, quote)
        paths.append(path)
    for path in paths[:2]:
        rows.append(import_file(library, str(path)))
    catalog = worker.sources.catalog()
    first = prepare_source(worker, catalog[0], "SRC-0001")
    other = prepare_source(worker, catalog[1], "SRC-0002")
    chat = {"id": "SRC-0003", "added_date": "2026-11-01", "identity": "chat:alpha", "kind": "chat",
            "title": "Research diary", "session_key": "websocket:research"}
    unrelated = {**chat, "id": "SRC-0005", "identity": "chat:beta", "session_key": "websocket:other"}
    transcript = "Separate review is planned for the control protocols."
    target = "synthesis/mixed-sources"
    published = store.publish_generated(store.current(), [
        fixture_page(target, [(first["id"], "P1", quotes[0]), (other["id"], "P1", quotes[1]), (chat["id"], "m1", transcript)]),
        fixture_page("concepts/unrelated", [(unrelated["id"], "m1", "Unrelated reading notes.")]),
    ], {row["id"]: row for row in (first, other, chat, unrelated)})["revision"]

    version = import_file(library, str(paths[2]))
    assert version["paper_id"] == rows[0]["paper_id"]
    new_candidate = next(row for row in worker.sources.catalog() if row["version_id"] == version["version_id"])
    new_source = prepare_source(worker, new_candidate, "SRC-0004")
    store.publish_generated(store.current(), [fixture_page("concepts/new-edition", [(new_source["id"], "P1", quotes[2])])], {
        new_source["id"]: new_source,
    })
    current = store.current()
    assert current.sources[first["id"]]["status"] == "superseded"
    assert not store.consultations(current, "mixed sources", [target])
    expected.append(({other["id"], chat["id"]}, new_source["id"]))
    assert await worker._refresh_topic(current, worker.sources.lifecycle_catalog())
    refreshed = store.current()
    assert {cite["source_id"] for cite in refreshed.pages[target]["citations"]} == {"SRC-0002", "SRC-0003", "SRC-0004"}
    assert refreshed.pages["concepts/unrelated"]["updated_revision"] == published

    for paper in rows:
        set_paper_withdrawn(library, paper["paper_id"], True)
    catalog = worker.sources.lifecycle_catalog()
    changed = store.sync_sources(catalog)
    assert store.page(changed, target)["status"] == "active"
    assert store.page(changed, "concepts/new-edition")["status"] == "archived"
    expected.append(({chat["id"]}, None))
    assert await worker._refresh_topic(changed, catalog)
    mixed = store.current()
    assert mixed.pages[target]["citations"] == [{"source_id": chat["id"], "anchor": "m1", "quote": transcript}]
    assert store.consultations(mixed, "control protocols", [target])[0]["id"] == target
    assert not expected

    chat_present = False
    archived = store.sync_sources(catalog)
    assert store.page(archived, target)["status"] == "archived"
    assert [row["id"] for row in store.pages(archived)] == ["concepts/unrelated"]
    assert not await worker._refresh_topic(archived, catalog)


@pytest.mark.asyncio
async def test_concurrent_withdrawal_cancels_a_running_restore(tmp_path):
    reviewing = asyncio.Event()
    release = asyncio.Event()
    calls = 0

    async def complete(messages, _):
        nonlocal calls
        assert messages[0]["content"].startswith("Independently audit")
        calls += 1
        reviewing.set()
        await release.wait()
        return '{"verified":true}'

    worker = worker_at(tmp_path, complete)
    store = worker.service.store
    library = worker.sources.library
    pdf = tmp_path / "concurrent.pdf"
    quote = "The blinded measurements were repeated three times."
    write_paper(pdf, "Blinded Measurements", quote)
    imported = import_file(library, str(pdf))
    paper_id = imported["paper_id"]
    candidate, = worker.sources.catalog()
    source = prepare_source(worker, candidate, "SRC-0001")
    key = "concepts/blinded-measurements"
    store.publish_generated(store.current(), [fixture_page(key, [(source["id"], "P1", quote)])], {source["id"]: source})
    set_paper_withdrawn(library, paper_id, True)
    store.sync_sources(worker.sources.lifecycle_catalog)
    set_paper_withdrawn(library, paper_id, False)
    restored_source = store.sync_sources(worker.sources.lifecycle_catalog)
    catalog = worker.sources.lifecycle_catalog()
    operation = plan_refreshes(restored_source, catalog)[key].operation

    running = asyncio.create_task(worker._refresh_topic(restored_source, catalog))
    try:
        await asyncio.wait_for(reviewing.wait(), 5)
        concurrent = worker_at(tmp_path, complete)
        assert not await concurrent._refresh_topic(restored_source, catalog)
        assert calls == 1
        set_paper_withdrawn(library, paper_id, True)
        withdrawn_again = store.sync_sources(worker.sources.lifecycle_catalog)
    finally:
        release.set()
        await running
    assert store.current().revision == withdrawn_again.revision
    assert store.page(store.current(), key)["status"] == "archived"
    assert not await concurrent._refresh_topic(withdrawn_again, worker.sources.lifecycle_catalog())
    with sqlite3.connect(concurrent.refreshes.path) as db:
        assert db.execute("SELECT status, attempts FROM page_refresh_tasks WHERE operation=?", (operation,)).fetchone() == (
            "obsolete", 0,
        )

    set_paper_withdrawn(library, paper_id, False)
    latest = store.sync_sources(worker.sources.lifecycle_catalog)
    assert await concurrent._refresh_topic(latest, worker.sources.lifecycle_catalog())
    assert store.page(store.current(), key)["status"] == "active"
    assert calls == 2


def test_refresh_queue_recovers_expired_lease_and_caps_retries(tmp_path):
    path = tmp_path / "evidence.sqlite3"
    initial = RefreshQueue(path)
    page_id = "concepts/leased-fixture"
    operation = "a" * 32
    initial.reconcile({}, {page_id: RefreshPlan(page_id, operation, "a" * 64, True, {})})
    _, _, abandoned = initial.claim(1000)
    restarted = RefreshQueue(path)
    assert restarted.claim(1239) is None
    _, _, lease = restarted.claim(1240)
    assert abandoned != lease
    initial.finish(operation, abandoned, 7)
    assert restarted.processing() == {operation}

    now = 1240
    for delay in (45, 90, 180):
        restarted.defer(operation, lease, now, "MODEL_UNAVAILABLE")
        assert restarted.claim(now + delay - 1) is None
        now += delay
        _, _, lease = restarted.claim(now)
    restarted.defer(operation, lease, now, "MODEL_UNAVAILABLE")
    assert restarted.claim(now + 3600) is None
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT status, attempts, published_revision FROM page_refresh_tasks").fetchone() == ("failed", 4, None)


def legacy_source(candidate, key):
    return {"id": key, "kind": "paper", "added_date": "2026-11-01", **{
        name: candidate[name] for name in ("identity", "paper_id", "version_id", "title")
    }}


async def wait_for_index(worker, paper_id):
    async with asyncio.timeout(15):
        while True:
            row, = (await asyncio.to_thread(worker.status, paper_id))["papers"]
            if row["status"] == "ready":
                return row
            await asyncio.sleep(0.02)


@pytest.mark.asyncio
async def test_legacy_publication_indexes_without_recompiling_and_overrides_old_failure(tmp_path):
    calls = []

    async def unexpected_model(messages, _):
        calls.append(messages[0]["content"])
        raise AssertionError("Published excerpts must be checked locally")

    worker = worker_at(tmp_path, unexpected_model)
    store = worker.service.store
    library = worker.sources.library
    paper = tmp_path / "published.pdf"
    quote = "The published protocol used eight samples for the test split."
    write_paper(paper, "Previously Published Trial", quote)
    imported = import_file(library, str(paper))
    candidate, = worker.sources.catalog()
    source = legacy_source(candidate, "SRC-0001")
    key = "concepts/published-protocol"
    original = fixture_page(key, [(source["id"], "P1", quote)], f"Human-reviewed trial. {quote} [^SRC-0001]")
    store.publish_generated(store.current(), [original], {source["id"]: source})
    before = store.current()
    assert "index_stamp" not in before.sources[source["id"]]
    worker._save_errors({candidate["identity"]: {
        "message": "old model attempt failed", "code": "UNSUPPORTED_CLAIMS", "attempts": 1, "retry_at": None,
    }})
    assert not worker.service.evidence.coverage()
    worker.start()
    try:
        result = await wait_for_index(worker, imported["paper_id"])
    finally:
        await worker.close()

    after = store.current()
    assert result["coverage"]["text_pages"] == 1
    assert after.revision > before.revision and after.pages == before.pages
    assert store.page(after, key)["markdown"] == store.page(before, key)["markdown"] == original["markdown"]
    assert store.versions(key)[0]["revision"] == before.revision
    assert after.sources[source["id"]]["index_stamp"] == worker.sources.material_stamp(candidate)
    assert candidate["identity"] not in worker._errors()
    assert worker.service.evidence.search("published protocol eight samples")[0]["anchor"] == "P1"
    assert not calls


@pytest.mark.asyncio
@pytest.mark.parametrize("previously_indexed", [False, True])
async def test_legacy_mismatch_or_changed_stamp_still_requires_model_audit(tmp_path, previously_indexed):
    calls = []
    key = "concepts/trial-count"
    quote = "The confirmatory trial used ten samples across the holdout split."

    async def complete(messages, _):
        phase = messages[0]["content"]
        data = json.loads(messages[-1]["content"])
        if phase.startswith("Independently audit"):
            calls.append("audit")
            assert data["pages"][0]["citations"][0]["quote"] == quote
            return '{"verified":true}'
        if phase.startswith("Route academic"):
            return json.dumps({"page_ids": [key]})
        calls.append("compile")
        selected, = data["selected_sources"]
        excerpt = next(row["text"] for row in selected["passages"] if row["anchor"] == "P1")
        return json.dumps({"pages": [fixture_page(key, [(selected["source_id"], "P1", excerpt)])]})

    worker = worker_at(tmp_path, complete)
    store = worker.service.store
    library = worker.sources.library
    paper = tmp_path / "actual.pdf"
    write_paper(paper, "Confirmatory Trials", quote)
    imported = import_file(library, str(paper))
    candidate, = worker.sources.catalog()
    source_id = "SRC-0001"
    source = prepare_source(worker, candidate, source_id) if previously_indexed else legacy_source(candidate, source_id)
    old_quote = quote if previously_indexed else "A preparatory trial used five samples."
    store.publish_generated(store.current(), [fixture_page(key, [(source_id, "P1", old_quote)])], {source_id: source})
    before = store.current()
    if previously_indexed:
        update_paper(library, imported["paper_id"], {"title": "New trial metadata"})
        worker._save_errors({candidate["identity"]: {
            "message": "prior material failed", "code": "UNSUPPORTED_CLAIMS", "attempts": 1, "retry_at": None,
            "stamp": worker.sources.material_stamp(candidate),
        }})

    worker.start()
    try:
        await wait_for_index(worker, imported["paper_id"])
    finally:
        await worker.close()
    assert calls == ["compile", "audit"]
    assert store.page(store.current(), key)["citations"][0]["quote"] == quote
    assert store.page(before, key)["citations"][0]["quote"] == old_quote
