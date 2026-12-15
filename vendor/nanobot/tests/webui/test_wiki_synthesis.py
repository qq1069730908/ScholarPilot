"""Exercise structured synthesis and the portable source summary through normal Wiki flows."""

import asyncio
import html
import json
import re
import time
from types import SimpleNamespace

import pytest
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from research_ext.wiki.chat import WikiChatHook
from research_ext.wiki.model import WikiError
from research_ext.wiki.service import WikiService
from research_ext.wiki.store import WikiStore
from research_ext.wiki.upstream.scripts.validate_wiki import validate_wiki

from nanobot.agent.hook import AgentRunHookContext
from nanobot.runtime_admission import RuntimeAdmission
from nanobot.webui.library_wiki import LibraryWiki
from nanobot.webui.paper_library import import_file
from nanobot.webui.wiki_api import WikiAPI
from nanobot.webui.wiki_sources import WikiSources

QUESTION = "How does neural passage retrieval compare across Atlas studies?"
SCOPE = "Neural passage retrieval with the Atlas benchmark"
LEGACY_PAGE_ID = "synthesis/legacy-atlas-comparison"
DOCS = {
    "first": "Dense Atlas evaluated neural passage retrieval on Atlas test with budget 20 using Recall.",
    "second": "Sparse Atlas evaluated neural passage retrieval on Atlas dev with budget 40 using Recall.",
    "third": "Hybrid Atlas evaluated neural passage retrieval on Atlas test with budget 30 using Recall.",
    "radio": "Atlas radio evaluated telemetry retrieval over a wireless network and recorded power.",
}


def fixture_pdf(path, study):
    writer = PdfWriter()
    page = writer.add_blank_page(600, 800)
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"), NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({NameObject("/F1"): font}),
    })
    stream = DecodedStreamObject()
    stream.set_data(f"BT /F1 12 Tf 24 740 Td ({DOCS[study]}) Tj ET".encode())
    page[NameObject("/Contents")] = writer._add_object(stream)
    writer.add_metadata({"/Title": "Atlas retrieval evaluation " + study})
    writer.write(path)


class FixedCompiler:
    def __init__(self):
        self.calls = []
        self.invalid = ""
        self.legacy_first = False

    async def complete(self, messages, _max_tokens):
        prompt = messages[0]["content"]
        data = json.loads(messages[1]["content"])
        if prompt.startswith("Route a possible"):
            self.calls.append("route")
            qualified = [row["identity"] for row in data["paper_options"] if any(
                "neural passage retrieval" in passage["text"] for passage in row["passages"]
            )]
            if len(qualified) < 2 or not set(data["required_identities"]) <= set(qualified):
                return '{"decision":"candidate"}'
            prior = data["existing_syntheses"]
            return json.dumps({
                "decision": "same_task", "topic_key": "atlas-passage-retrieval", "title": SCOPE,
                "question": QUESTION, "scope": SCOPE + ". The difference is 99 percentage points.",
                "existing_page_id": prior[0]["id"] if prior else None, "identities": qualified,
            })
        if prompt.startswith("Route academic"):
            self.calls.append("generic_route")
            return '{"page_ids":[]}'
        if prompt.startswith("Compile one structured"):
            repair = data.get("validation_error")
            self.calls.append("repair" if repair else "compile")
            if repair and self.invalid in {"number", "repairable_number"}:
                assert repair["field"] == "conditions.0.budget.value"
                assert repair["rule"] == "number_in_same_field_quotes"
                assert "900" in data["previous_output"]
            if repair and self.invalid == "wrapped_mismatch":
                assert repair["field"] == "conditions.0.source_id.evidence.0"
                assert repair["rule"] == "exact_quote_at_anchor"
            refs = {}
            for source in data["selected_sources"]:
                hit = next(row for row in source["passages"] if row["anchor"] == "P1")
                refs[source["source_id"]] = {
                    "source_id": source["source_id"], "anchor": "P1", "quote": hit["text"],
                }
            for row in (data["existing_page"] or {}).get("citations", []):
                refs.setdefault(row["source_id"], row)

            def field(value, *items):
                return {"value": value, "evidence": items}

            rows = []
            for index, (key, ref) in enumerate(refs.items()):
                quote = ref["quote"]
                budget = re.search(r"budget (\d+)", quote)[1]
                bad_number = self.invalid == "number" or (self.invalid == "repairable_number" and not repair)
                source_id = key
                if self.invalid == "wrapped":
                    source_id = field(key, ref)
                elif self.invalid == "wrapped_mismatch" and index == 0:
                    source_id = field(key, next(item for source, item in refs.items() if source != key))
                rows.append({
                    "source_id": source_id, "method": field(quote.split()[0], ref),
                    "dataset": field("Atlas", ref), "split": field("test" if "Atlas test" in quote else "dev", ref),
                    "metric": field("Recall", ref), "budget": field("900" if bad_number and index == 0 else budget, ref),
                })
            all_refs = list(refs.values())
            comparison = len(all_refs) >= 2
            return json.dumps({
                "question": field(QUESTION, *all_refs), "scope": field(SCOPE, *all_refs),
                "conditions": rows, "findings": [{
                    **field("The papers report different operating conditions." if comparison
                            else "The remaining paper reports one operating condition.", *all_refs),
                    "comparison": comparison,
                }],
                "gaps": [field("The fixtures do not establish a common split and budget.", *all_refs)] if comparison else [],
            })
        if prompt.startswith("Independently audit"):
            self.calls.append("verify")
            if self.invalid == "audit" and data.get("synthesis"):
                return '{"verified":false}'
            if data.get("synthesis"):
                assert data["source_origins"]
                assert all(isinstance(row["source_id"], str) for row in data["synthesis"]["structured_content"]["conditions"])
                assert data["synthesis"]["proposed_scope"]["scope"] == SCOPE
            return '{"verified":true}'
        self.calls.append("generic")
        source = data["selected_sources"][0]
        hit = next(row for row in source["passages"] if row["anchor"] == "P1")
        key = source["source_id"]
        return json.dumps({"pages": [{
            "id": LEGACY_PAGE_ID if self.legacy_first and key == "SRC-0001" else f"concepts/study-{key.lower()}",
            "title": source["title"],
            "markdown": f"{hit['text']} [^{key}]",
            "citations": [{"source_id": key, "anchor": "P1", "quote": hit["text"]}],
        }]})


def runtime(tmp_path):
    config = SimpleNamespace(path=tmp_path / "config.json")
    sources = WikiSources(SimpleNamespace(settings=SimpleNamespace(config=config)))
    store = WikiStore(tmp_path / "research-wiki", paper_catalog=sources.catalog)
    model = FixedCompiler()
    service = WikiService(store, model.complete)
    return store, sources, model, service


def add_pdf(tmp_path, sources, study):
    path = tmp_path / (study + ".pdf")
    fixture_pdf(path, study)
    import_file(sources.library, str(path))
    return next(item for item in sources.catalog() if item["title"].endswith(study))


async def await_ready(worker, paper_id):
    worker.notify()
    async with asyncio.timeout(8):
        while True:
            rows = (await asyncio.to_thread(worker.status, paper_id))["papers"]
            if any(row["status"] == "failed" for row in rows):
                pytest.fail(f"Background compilation failed: {rows}")
            if rows and all(row["status"] == "ready" for row in rows):
                return
            await asyncio.sleep(0.03)


@pytest.mark.asyncio
@pytest.mark.parametrize("legacy_first", [False, True])
async def test_background_builds_conditions_and_updates_only_matching_stable_topic(tmp_path, legacy_first):
    store, sources, model, service = runtime(tmp_path)
    model.legacy_first = legacy_first
    worker = LibraryWiki(service, sources, RuntimeAdmission())
    first = add_pdf(tmp_path, sources, "first")
    key = LEGACY_PAGE_ID if legacy_first else "synthesis/atlas-passage-retrieval"
    worker.start()
    try:
        await await_ready(worker, first["paper_id"])
        assert not model.calls.count("route")
        if legacy_first:
            assert "## 对照条件" not in store.page(store.current(), key)["markdown"]
        second = add_pdf(tmp_path, sources, "second")
        await await_ready(worker, second["paper_id"])
        initial = store.current()
        before = store.page(initial, key)
        assert "## 对照条件" in before["markdown"]
        assert "| Dense" in before["markdown"] and "| Sparse" in before["markdown"]
        assert "| test " in before["markdown"] and "| dev " in before["markdown"]
        assert model.calls[-3:] == ["route", "compile", "verify"]

        third = add_pdf(tmp_path, sources, "third")
        await await_ready(worker, third["paper_id"])
        current = store.current()
        page = store.page(current, key)
        assert set(current.pages) == set(initial.pages)
        assert "| Hybrid" in page["markdown"]
        assert store.page(store.snapshot(initial.revision), key)["markdown"] == before["markdown"]
        assert "| Hybrid" not in before["markdown"]
        budgets = [row for row in page["synthesis"]["references"] if row["field"].endswith(".budget")]
        assert {row["text"] for row in budgets} == {"20", "40", "30"}
        for row in budgets:
            citation, = [page["citations"][index] for index in row["citation_indexes"]]
            assert row["text"] in citation["quote"] and citation["anchor"] == "P1"
            assert current.sources[citation["source_id"]]["version_id"]

        unrelated = add_pdf(tmp_path, sources, "radio")
        await await_ready(worker, unrelated["paper_id"])
        after = store.current()
        assert store.page(after, key)["updated_revision"] == current.pages[key]["updated_revision"]
        assert store.page(after, key)["citations"] == page["citations"]
        assert len(after.pages) == len(current.pages) + 1
        assert model.calls.count("compile") == 2
        assert model.calls.count("route") == 3
        assert validate_wiki(store.revisions / initial.token) == []
        assert validate_wiki(store.revisions / after.token) == []
    finally:
        await worker.close()


@pytest.mark.asyncio
async def test_chat_discovery_compiles_once_from_independent_paper_links(tmp_path):
    store, sources, model, service = runtime(tmp_path)
    candidates = [add_pdf(tmp_path, sources, key) for key in ("first", "second")]
    for row in candidates:
        sources.library_material(row, service.evidence)
    hook = WikiChatHook(store, "websocket:synthesis")
    assert hook._context(QUESTION, [], True)
    hits = service.evidence.search(QUESTION)
    assert len({hit["paper_id"] for hit in hits}) == 2
    links = " ".join(f"[Source]({hit['link']})" for hit in hits)
    await hook.after_run(AgentRunHookContext([], final_content=links))
    assert service.evidence.pending(time.time())
    worker = LibraryWiki(service, sources, RuntimeAdmission())
    assert await worker._process_discovery({row["identity"]: row for row in candidates})
    snap = store.current()
    key = "synthesis/atlas-passage-retrieval"
    assert store.page(snap, key)["kind"] == "synthesis"
    assert model.calls == ["route", "compile", "verify"]
    context = html.unescape(hook._context(QUESTION, [key], True))
    assert "## 对照条件" in context and "original_paper_evidence" in context
    hook._context(QUESTION.upper().rstrip("?"), [key], True)
    await hook.after_run(AgentRunHookContext([], final_content=links + " A different phrasing."))
    assert not await worker._process_discovery({row["identity"]: row for row in candidates})
    assert store.current().revision == snap.revision
    assert model.calls == ["route", "compile", "verify"]


@pytest.mark.asyncio
async def test_archival_worker_recompiles_structured_topic_with_remaining_original(tmp_path):
    store, sources, model, service = runtime(tmp_path)
    first, second = [add_pdf(tmp_path, sources, key) for key in ("first", "second")]
    for row in (first, second):
        sources.library_material(row, service.evidence)
    hits = service.evidence.search(QUESTION)
    assert await service.capture_discovery({
        "question": QUESTION, "answer": "The papers differ in conditions.", "links": [row["link"] for row in hits],
    }, [first, second]) == "published"
    initial = store.current()
    key = "synthesis/atlas-passage-retrieval"
    first_only = WikiStore(store.root, paper_catalog=lambda: [first])
    affected = first_only.sync_sources([first])
    assert not first_only.consultations(affected, QUESTION)
    worker = LibraryWiki(WikiService(first_only, model.complete), sources, RuntimeAdmission())
    assert await worker._refresh_topic(affected, [first])
    latest = first_only.current()
    page = first_only.page(latest, key)
    assert "当前可用来源不足两篇" in page["markdown"]
    assert "| Dense" in page["markdown"] and "| Sparse" not in page["markdown"]
    assert "different operating conditions" not in page["markdown"]
    assert first_only.consultations(latest, QUESTION)[0]["id"] == key
    assert "| Sparse" in first_only.page(initial, key)["markdown"]


@pytest.mark.asyncio
@pytest.mark.parametrize("invalid", ["number", "wrapped_mismatch", "audit"])
async def test_discovery_cannot_publish_unsupported_claim_or_new_number(tmp_path, invalid):
    store, sources, model, service = runtime(tmp_path)
    candidates = [add_pdf(tmp_path, sources, key) for key in ("first", "second")]
    for row in candidates:
        sources.library_material(row, service.evidence)
    hits = service.evidence.search(QUESTION)
    assert len({row["paper_id"] for row in hits}) == 2
    model.invalid = invalid
    with pytest.raises(WikiError) as error:
        await service.capture_discovery({
            "question": QUESTION, "answer": "The reported experiments used different budgets.",
            "links": [row["link"] for row in hits],
        }, candidates)
    assert error.value.code == "UNSUPPORTED_CLAIMS"
    assert store.current().revision == 0
    assert model.calls == ["route", "compile", "verify" if invalid == "audit" else "repair"]


@pytest.mark.asyncio
@pytest.mark.parametrize("variant", ["wrapped", "repairable_number"])
async def test_discovery_can_validate_provider_shape_or_repair_one_field(tmp_path, variant):
    store, sources, model, service = runtime(tmp_path)
    candidates = [add_pdf(tmp_path, sources, key) for key in ("first", "second")]
    for row in candidates:
        sources.library_material(row, service.evidence)
    model.invalid = variant
    assert await service.capture_discovery({
        "question": QUESTION, "answer": "The studies differ in setup.",
        "links": [row["link"] for row in service.evidence.search(QUESTION)],
    }, candidates) == "published"
    snap = store.current()
    page = store.page(snap, "synthesis/atlas-passage-retrieval")
    assert page["synthesis"]["scope"] == SCOPE
    assert "99 percentage points" not in page["markdown"]
    assert {row["text"] for row in page["synthesis"]["references"] if row["field"].endswith(".budget")} == {"20", "40"}
    expected = ["route", "compile", "verify"] if variant == "wrapped" else ["route", "compile", "repair", "verify"]
    assert model.calls == expected


def test_source_summary_keeps_versioned_use_and_literal_raw_excerpts(tmp_path):
    store = WikiStore(tmp_path)
    quote = "A literal [[concepts/absent]] [^SRC-9999] and <b>phrase</b>."
    citation = {"source_id": "SRC-0001", "anchor": "P7", "quote": quote}
    catalog = {
        "SRC-0001": {"kind": "paper", "identity": "paper:first:v1", "title": "Atlas [one]",
                     "paper_id": "first", "version_id": "v1", "id": "SRC-0001", "added_date": "2026-11-19"},
        "SRC-0002": {"kind": "paper", "identity": "paper:second:metadata", "title": "Atlas metadata",
                     "paper_id": "second", "version_id": None, "id": "SRC-0002", "added_date": "2026-11-19"},
    }
    other = {"source_id": "SRC-0002", "anchor": "TITLE", "quote": catalog["SRC-0002"]["title"]}
    page = {"id": "concepts/study", "title": "Study [Atlas] | first",
            "markdown": "Evidence. [^SRC-0001] [^SRC-0002]", "citations": [citation, citation, other]}
    store.publish_generated(store.current(), [page], catalog)
    initial = store.current()
    root = store.revisions / initial.token
    summary = root.joinpath("wiki_pages/sources/src-0001.md").read_text(encoding="utf-8")
    raw = root.joinpath("raw/src-0001.md").read_text(encoding="utf-8")
    assert "[[concepts/study|" in summary
    assert "[^SRC-9999]" not in summary and "<b>phrase</b>" not in summary
    assert quote in html.unescape(summary) and quote in raw
    link = re.search(r"raw/src-0001.md#(excerpt-[0-9a-f]+)", summary)[1]
    assert f'id="{link}"' in raw and summary.count("raw/src-0001.md#") == 1
    assert validate_wiki(root) == []
    assert store.source(initial, "SRC-0001")["usage_scope"] == "full_text"
    assert store.source(initial, "SRC-0002")["usage_scope"] == "title"
    assert store.source(initial, "SRC-0001")["used_in"] == [{
        "page_id": "concepts/study", "page_title": page["title"], "page_status": "active",
        "anchor": "P7", "quote": quote,
    }]

    abstract = {**other, "anchor": "ABSTRACT", "quote": "Abstract with scope and study setting."}
    store.publish_generated(initial, [{**page, "markdown": "Metadata. [^SRC-0002]", "citations": [abstract]}], catalog)
    current = store.current()
    assert store.source(current, "SRC-0002")["usage_scope"] == "abstract"
    assert store.source(current, "SRC-0001")["usage_scope"] == "uncited"
    assert store.source(store.snapshot(initial.revision), "SRC-0001")["used_in"]
    assert validate_wiki(store.revisions / current.token) == []
    settings = SimpleNamespace(config=SimpleNamespace(path=tmp_path / "config.json"))
    api = WikiAPI(SimpleNamespace(settings=settings, bus=SimpleNamespace(admission=RuntimeAdmission())))
    api.store = store
    response = api._read("/api/wiki/source", {"id": ["SRC-0001"], "revision": [str(initial.revision)]})
    assert response["wiki_revision"] == initial.revision
    assert response["used_in"][0]["quote"] == quote
    assert response["excerpts"][0]["paper_id"] == "first" and response["excerpts"][0]["page"] == 7
