"""Regression cases for bilingual candidate retrieval and source-checked Wiki answers."""

import json
from urllib.parse import parse_qs, urlsplit

import pytest
from research_ext.wiki.chat import WikiChatHook
from research_ext.wiki.evidence import WikiEvidenceIndex
from research_ext.wiki.service import INSUFFICIENT, WikiService
from research_ext.wiki.store import WikiStore


def source(paper_id, version, title):
    return {
        "id": "", "identity": f"paper:{paper_id}:{version}", "paper_id": paper_id, "version_id": version,
        "title": title, "kind": "paper", "added_date": "2026-11-19",
    }


def add_passage(index, item, anchor, text):
    index.replace(item, "stamp-" + item["version_id"], {}, [
        {"anchor": anchor, "text": text, "section": "results", "kind": "layout", "caption": True},
    ])


def test_bilingual_evidence_retains_current_pdf_version_anchor_and_layout(tmp_path):
    paper_id = "modules + test"
    old = source(paper_id, "v1", "Thermal endurance of solar modules")
    current = source(paper_id, "v2", "Thermal endurance of solar modules")
    index = WikiEvidenceIndex(tmp_path)
    add_passage(index, old, "P8", "Thermal cycling caused delamination. Original efficiency loss: 14 percent.")
    quote = "Table 2. Thermal cycling caused delamination.\nCorrected efficiency loss: 9 percent."
    add_passage(index, current, "P3", quote)
    index.sync({old["identity"], current["identity"]}, {current["identity"]})

    hits = WikiEvidenceIndex(tmp_path).search("把太阳能组件重复加热冷却，何时出现脱层？")
    assert len(hits) == 1
    match = hits[0]
    assert match["identity"] == current["identity"] and match["quote"] == quote
    assert match["anchor"] == "P3" and match["kind"] == "layout" and match["caption"] == 1
    locator = match["locator"]
    assert (locator["paper_id"], locator["version_id"], locator["page"]) == (paper_id, "v2", 3)
    assert locator["document_url"].endswith("/modules%20%2B%20test/versions/v2/document")
    assert parse_qs(urlsplit(locator["page_image_url"]).query) == {
        "paper_id": [paper_id], "version_id": ["v2"], "page": ["3"],
    }
    assert parse_qs(urlsplit(match["link"][1:]).query) == {"paper": [paper_id], "pdf": ["v2"], "page": ["3"]}
    assert index.load(old["identity"], "stamp-v1")[0]["anchor"] == "P8"


def test_existing_english_compound_alias_still_finds_equivalent_term(tmp_path):
    index = WikiEvidenceIndex(tmp_path)
    paper = source("dense", "v1", "Dense retrieval experiment")
    add_passage(index, paper, "P3", "Dense retrieval ranks candidates by similarity.")
    assert [hit["paper_id"] for hit in index.search("What is vector retrieval?")] == ["dense"]


def test_context_distinguishes_shared_acronym_in_original_and_published_pages(tmp_path):
    store = WikiStore(tmp_path)
    index = WikiEvidenceIndex(tmp_path)
    docs = (
        ("SRC-0001", "river", "RAG in river surveys",
         "Relative abundance gradient (RAG) summarizes insect occupancy across river reaches."),
        ("SRC-0002", "answer", "RAG in question answering",
         "Retrieval-augmented generation (RAG) cites retrieved passages in its answers."),
    )
    sources, pages = {}, []
    for citation_id, key, title, quote in docs:
        item = {**source(key, "v1", title), "id": citation_id}
        sources[citation_id] = item
        add_passage(index, item, "P2", quote)
        pages.append({"id": "concepts/" + key, "title": title, "markdown": f"{quote} [^{citation_id}]",
                      "citations": [{"source_id": citation_id, "anchor": "P2", "quote": quote}]})
    draft = store.create_draft(store.current(), pages, sources)
    store.publish(draft["id"], draft["edit_version"])

    question = "RAG 如何估计各河段的昆虫丰度？"
    assert [hit["paper_id"] for hit in index.search(question)] == ["river"]
    assert [page["id"] for page in store.consultations(store.current(), question)] == ["concepts/river"]
    assert index.search("How did RAG estimate lunar carbonate saturation?") == []
    context = WikiChatHook(store, "websocket:retrieval-quality")._context(question, [], True)
    assert "A retrieval match is a lead" in context
    assert "Relative abundance gradient" in context
    assert "Retrieval-augmented generation" not in context


@pytest.mark.asyncio
@pytest.mark.parametrize("verdict", ('{"verified":false}', "malformed"))
async def test_ranked_candidate_cannot_substitute_for_missing_result(tmp_path, verdict):
    store = WikiStore(tmp_path)
    index = WikiEvidenceIndex(tmp_path)
    item = source("laminate", "v2", "Accelerated aging of photovoltaic modules")
    add_passage(index, item, "P3", "Thermal cycling exposed delamination. It did not measure field service life.")
    asked = "光伏组件做过冷热试验后，二十五年后还剩多少容量？"
    assert index.search(asked)
    calls = []

    async def complete(messages, _):
        data = json.loads(messages[-1]["content"])
        calls.append(data)
        assert data["original_papers"][0]["anchor"] == "P3"
        if "answer" in data:
            return verdict
        return '{"answer":"还保有 96% 的容量。","page_ids":[],"paper_refs":[0]}'

    result = await WikiService(store, complete).ask(asked)
    assert len(calls) == 2
    assert result == {"answer": INSUFFICIENT, "citations": [], "paper_evidence": [],
                      "wiki_revision": 0, "insufficient": True}
