"""Exercise the Wiki compiler, paper evidence and source lifecycle together."""

import asyncio
import json
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from research_ext.wiki.chat import WikiChatHook
from research_ext.wiki.evidence import WikiEvidenceIndex
from research_ext.wiki.maintenance import bibtex
from research_ext.wiki.model import MAX_MARKDOWN, WikiError
from research_ext.wiki.service import WikiService
from research_ext.wiki.store import WikiStore
from websockets.datastructures import Headers
from websockets.http11 import Request

from nanobot.agent.hook import AgentRunHookContext
from nanobot.runtime_admission import RuntimeAdmission
from nanobot.webui.library_wiki import LibraryWiki
from nanobot.webui.paper_library import import_file, scan_folder, wiki_candidates
from nanobot.webui.wiki_api import WikiAPI
from nanobot.webui.wiki_pdf import extract_wiki_pdf
from nanobot.webui.wiki_sources import WikiSources


def paper(key, version, quote):
    return {
        "identity": f"paper:{key}:{version}", "paper_id": key, "version_id": version,
        "title": f"Retrieval experiment {key}", "kind": "paper", "doi": f"10.1234/{key}",
        "authors": ["A. Author"], "year": 2026, "imported_at": version,
        "passages": [{"anchor": "P1", "text": quote}],
    }


@pytest.mark.asyncio
async def test_related_papers_accumulate_verified_evidence_and_versions(tmp_path):
    quotes = {
        "alpha": "Dense retrieval used 20 passages from the benchmark.",
        "beta": "Dense retrieval used 30 passages from the benchmark.",
        "gamma": "This retriever used 35 passages on the third benchmark.",
        "revised": "The revised experiment used 40 passages from the benchmark.",
    }
    generated = []

    async def complete(messages, _):
        prompt = messages[0]["content"]
        data = json.loads(messages[1]["content"])
        if prompt.startswith("Route academic"):
            return json.dumps({"page_ids": [data["topics"][0]["id"]]})
        if prompt.startswith("Independently audit"):
            return '{"verified": true}'
        selected = data["selected_sources"][0]
        passage = selected["passages"][0]
        old = data["existing_pages"][0]["citations"] if data["existing_pages"] else []
        citations = old + [{"source_id": selected["source_id"], "anchor": passage["anchor"], "quote": passage["text"]}]
        generated.append(citations)
        relations = []
        if len(citations) > 1:
            relations.append({"from": citations[-1]["source_id"], "to": citations[0]["source_id"], "type": "same_topic"})
        return json.dumps({"pages": [{
            "id": "concepts/retrieval", "title": "Dense retrieval",
            "markdown": "\n\n".join(f'{item["quote"]} [^{item["source_id"]}]' for item in citations),
            "aliases": ["向量检索"], "citations": citations,
        }], "relations": relations})

    a = paper("alpha", "v1", quotes["alpha"])
    b = paper("beta", "v1", quotes["beta"])
    c = {**paper("gamma", "metadata", quotes["gamma"]), "version_id": None,
         "passages": [{"anchor": "ABSTRACT", "text": quotes["gamma"]}]}
    revised = paper("beta", "v2", quotes["revised"])
    catalog = [a, b, c]
    store = WikiStore(tmp_path, paper_catalog=lambda: catalog)
    service = WikiService(store, complete)
    await service.organize([a])
    await service.organize([b])
    snap = store.current()
    assert len(snap.pages) == 1
    assert store.pages(snap, "向量检索")[0]["id"] == "concepts/retrieval"
    assert {row["quote"] for row in generated[-1]} == {quotes["alpha"], quotes["beta"]}
    assert snap.relations[0]["relation_type"] == "same_topic"
    assert (store.revisions / snap.token / "wiki_records/relations/REL-0001.yaml").is_file()

    await service.organize([c])
    assert {row["quote"] for row in generated[-1]} == {quotes["alpha"], quotes["beta"], quotes["gamma"]}
    catalog.append(revised)
    update = await service.organize([revised])
    current = store.snapshot(update["revision"])
    assert {row["quote"] for row in generated[-1]} == {quotes["alpha"], quotes["gamma"], quotes["revised"]}
    assert current.sources["SRC-0002"]["status"] == "superseded"
    assert current.sources["SRC-0003"]["status"] == "active"
    assert current.sources["SRC-0003"]["version_id"] is None
    assert any(row["relation_type"] == "supersedes" for row in current.relations)
    assert store.health(current)["source_coverage"]["active_paper_sources"] == 3
    assert store.sync_sources(lambda: catalog).revision == current.revision
    assert snap.sources["SRC-0002"].get("status", "active") == "active"
    assert bibtex(current.sources).count("doi = {10.1234/beta}") == 1


@pytest.mark.asyncio
async def test_unverified_claim_is_not_published_even_with_a_real_quote(tmp_path):
    async def complete(messages, _):
        if messages[0]["content"].startswith("Independently audit"):
            return '{"verified": false}'
        return json.dumps({"pages": [{
            "id": "concepts/retrieval", "title": "Dense retrieval",
            "markdown": "Its accuracy was 95%. [^SRC-0001]",
            "citations": [{"source_id": "SRC-0001", "anchor": "P1", "quote": "The run used 20 passages."}],
        }]})

    store = WikiStore(tmp_path)
    with pytest.raises(WikiError) as exc:
        await WikiService(store, complete).organize([paper("a", "v1", "The run used 20 passages.")])
    assert exc.value.code == "UNSUPPORTED_CLAIMS"
    assert store.current().revision == 0


def _pdf_with_result_on_final_page(path: Path):
    writer = PdfWriter()
    for idx in range(25):
        page = writer.add_blank_page(600, 800)
        font = DictionaryObject({
            NameObject("/Type"): NameObject("/Font"), NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        })
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"): DictionaryObject({NameObject("/F1"): font}),
        })
        content = DecodedStreamObject()
        line = ("Appendix: the calibration score is 0.823 on the test split."
                if idx == 24 else "Introduction: these pages describe an illustrative benchmark.")
        content.set_data(f"BT /F1 12 Tf 72 740 Td ({line}) Tj ET".encode())
        page[NameObject("/Contents")] = writer._add_object(content)
    with path.open("wb") as output:
        writer.write(output)


@pytest.mark.asyncio
async def test_original_paper_retrieval_works_beyond_first_twenty_pages(tmp_path):
    path = tmp_path / "paper.pdf"
    _pdf_with_result_on_final_page(path)
    coverage, passages = extract_wiki_pdf(path)
    assert coverage["pages"] == coverage["text_pages"] == 25
    index = WikiEvidenceIndex(tmp_path)
    index.replace(paper("alpha", "v1", ""), "fixture", coverage, passages)

    async def answer(messages, _):
        text = json.loads(messages[-1]["content"])
        hit = text["original_papers"][0]
        assert hit["locator"]["page"] == 25
        assert "0.823" in hit["quote"]
        if "answer" in text:
            assert text["answer"] == "The calibration score was 0.823."
            return '{"verified":true}'
        return '{"answer":"The calibration score was 0.823.","page_ids":[],"paper_refs":[0]}'

    result = await WikiService(WikiStore(tmp_path), answer).ask("What is the calibration score?")
    assert result["paper_evidence"][0]["anchor"] == "P25"
    index.sync(set(), set())
    assert index.search("calibration score") == []


@pytest.mark.asyncio
async def test_page_image_requires_authentication_and_uses_library_pdf(tmp_path):
    incoming = tmp_path / "incoming"
    incoming.mkdir()
    _pdf_with_result_on_final_page(incoming / "sample.pdf")
    root = tmp_path / "library"
    scan_folder(root, str(incoming))
    candidate = wiki_candidates(root)[0]
    config = SimpleNamespace(path=tmp_path / "config.json")
    api = WikiAPI(SimpleNamespace(
        settings=SimpleNamespace(config=config),
        bus=SimpleNamespace(admission=None),
        check_api_token=lambda request: request.headers.get("Authorization") == "Bearer test",
    ))
    path = "/api/wiki/evidence-image"
    url = f"{path}?paper_id={candidate['paper_id']}&version_id={candidate['version_id']}&page=25"
    unauthorized = await api.dispatch(Request(url, Headers()), path)
    assert unauthorized.status_code == 401
    authenticated = Headers([("Authorization", "Bearer test")])
    page = await api.dispatch(Request(url, authenticated), path)
    assert page.status_code == 200
    assert page.headers["Content-Type"] == "image/png"
    assert page.body.startswith(b"\x89PNG")
    bib = await api.dispatch(Request("/api/wiki/bibliography?format=bib", authenticated), "/api/wiki/bibliography")
    assert "attachment" in bib.headers["Content-Disposition"]


@pytest.mark.asyncio
async def test_chat_queues_only_grounded_cross_paper_discoveries(tmp_path):
    store = WikiStore(tmp_path)
    index = WikiEvidenceIndex(tmp_path)
    for key in ("alpha", "beta"):
        index.replace(paper(key, "v1", ""), key, {}, [{
            "anchor": "P2", "text": f"The evaluation compares calibrated retrieval on the {key} benchmark.",
            "section": "results", "kind": "text", "caption": False,
        }])
    query = "Compare calibrated retrieval evaluation across studies"
    hits = index.search(query)
    assert len(hits) == 2
    hook = WikiChatHook(store, "websocket:case")
    assert hook._context(query, [], True)
    text = "The comparison reports benchmark-specific results across different evaluations. " * 2
    await hook.after_run(AgentRunHookContext([], final_content=text + f"[first]({hits[0]['link']})"))
    assert index.pending(time.time()) is None
    await hook.after_run(AgentRunHookContext(
        [], final_content=text + " ".join(f"[source]({row['link']})" for row in hits),
    ))
    key, entry = index.pending(time.time())
    assert entry["question"] == query
    index.complete(key, "skipped")
    assert index.pending(time.time()) is None


@pytest.mark.asyncio
async def test_library_worker_indexes_pdf_and_publishes_with_restart_safe_status(tmp_path):
    incoming = tmp_path / "incoming"
    incoming.mkdir()
    _pdf_with_result_on_final_page(incoming / "sample.pdf")
    scan_folder(tmp_path / "library", str(incoming))
    config = SimpleNamespace(path=tmp_path / "config.json")
    sources = WikiSources(SimpleNamespace(settings=SimpleNamespace(config=config)))
    store = WikiStore(tmp_path / "research-wiki")

    async def complete(messages, _):
        if messages[0]["content"].startswith("Independently audit"):
            return '{"verified": true}'
        material = json.loads(messages[1]["content"])["selected_sources"][0]
        result = next(row for row in material["passages"] if row["anchor"] == "P25")
        return json.dumps({"pages": [{
            "id": "synthesis/retrieval-results", "title": "Retrieval result",
            "markdown": f"{result['text']} [^{material['source_id']}]",
            "citations": [{"source_id": material["source_id"], "anchor": "P25", "quote": result["text"]}],
        }]})

    worker = LibraryWiki(WikiService(store, complete), sources, RuntimeAdmission())
    worker.start()
    try:
        async with asyncio.timeout(8):
            while worker.status()["papers"][0]["status"] != "ready":
                await asyncio.sleep(0.02)
    finally:
        await worker.close()
    restarted = LibraryWiki(WikiService(store, complete), sources, RuntimeAdmission())
    row = restarted.status()["papers"][0]
    assert row["status"] == "ready"
    assert row["coverage"]["text_pages"] == 25
    assert store.current().pages["synthesis/retrieval-results"]["citations"][0]["anchor"] == "P25"


@pytest.mark.asyncio
async def test_library_worker_keeps_newer_published_version_active(tmp_path):
    config = SimpleNamespace(path=tmp_path / "config.json")
    sources = WikiSources(SimpleNamespace(settings=SimpleNamespace(config=config)))
    store = WikiStore(tmp_path / "research-wiki", paper_catalog=sources.catalog)
    model_calls = []

    async def complete(messages, _):
        model_calls.append(messages[0]["content"])
        return "{}"

    service = WikiService(store, complete)
    for version in (1, 2):
        path = tmp_path / f"2001.07685v{version}.pdf"
        writer = PdfWriter()
        writer.add_blank_page(width=612, height=792)
        writer.add_metadata({"/Title": f"Retrieval benchmark edition {version}"})
        writer.write(path)
        import_file(sources.library, str(path))
    old, latest = sources.catalog()
    assert old["paper_id"] == latest["paper_id"]

    def draft_material(candidate, source_id, page_id):
        material = sources.library_material(candidate, service.evidence)
        source = {name: value for name, value in material.items() if name != "passages"}
        source.update(id=source_id, added_date="2026-11-01")
        citation = {"source_id": source_id, "anchor": "TITLE", "quote": source["title"]}
        return {"id": page_id, "title": source["title"], "markdown": f"Bibliography. [^{source_id}]",
                "citations": [citation]}, {source_id: source}

    newer_page, newer_source = draft_material(latest, "SRC-0001", "concepts/latest")
    newer_draft = store.create_draft(store.current(), [newer_page], newer_source)
    published = store.publish(newer_draft["id"], newer_draft["edit_version"])
    worker = LibraryWiki(service, sources, RuntimeAdmission())
    worker.start()
    try:
        async with asyncio.timeout(8):
            while True:
                status = await asyncio.to_thread(worker.status, old["paper_id"])
                if len(status["papers"]) == 2 and all(row["status"] == "ready" for row in status["papers"]):
                    break
                await asyncio.sleep(0.02)
    finally:
        await worker.close()
    assert not model_calls
    assert store.current().revision == published["revision"]

    older_page, older_source = draft_material(old, "SRC-0002", "concepts/historical-version")
    with pytest.raises(WikiError) as exc:
        store.publish_generated(store.current(), [older_page], older_source, require_active=old["identity"])
    assert exc.value.code == "SOURCE_NO_LONGER_CURRENT"
    assert store.current().revision == published["revision"]

    older_draft = store.create_draft(store.current(), [older_page], older_source)
    store.publish(older_draft["id"], older_draft["edit_version"])
    final = store.current()
    assert final.sources["SRC-0001"]["status"] == "active"
    assert final.sources["SRC-0002"]["status"] == "superseded"
    assert final.sources["SRC-0002"]["superseded_by"] == "SRC-0001"
    assert store.health(final)["source_coverage"]["active_paper_sources"] == 1


def test_link_repair_batches_reuse_the_related_pages_section(tmp_path):
    store = WikiStore(tmp_path)
    quote = "The result was published with the experimental appendix."
    source_id = "SRC-0001"
    source = {**paper("alpha", "v1", quote), "id": source_id, "added_date": "2026-11-01"}
    hub = "concepts/hub"
    limited = "concepts/long-page"
    targets = [f"concepts/page-{i}" for i in range(7)]

    def topic(key, markdown):
        return {"id": key, "title": key.split("/")[1], "markdown": markdown,
                "citations": [{"source_id": source_id, "anchor": "P1", "quote": quote}]}

    body = f"{quote} [^{source_id}]"
    start = store.current()
    store.publish_generated(start, [
        topic(hub, f"{body}\n\n[[{limited}]]"),
        topic(limited, body.ljust(MAX_MARKDOWN, "a")),
        *(topic(key, f"{body}\n\n[[{hub}]]") for key in targets),
    ], {source_id: source})

    first = store.maintenance_preview(store.current())
    assert [(row["from_page_id"], row["to_page_id"]) for row in first["candidates"]] == [
        (hub, key) for key in targets[:6]
    ]
    store.repair_links()
    second = store.maintenance_preview(store.current())
    assert [(row["from_page_id"], row["to_page_id"]) for row in second["candidates"]] == [(hub, targets[6])]
    store.repair_links()
    snap = store.current()
    markdown = store.page(snap, hub)["markdown"]
    assert markdown.count("## 相关知识页") == 1
    assert all(markdown.count(f"[[{key}]]") == 1 for key in targets)
    assert store.maintenance_preview(snap)["candidates"] == []
    store.repair_links()
    assert store.current().revision == snap.revision
