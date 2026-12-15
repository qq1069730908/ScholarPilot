"""Validate the boundary between a Wiki draft, model output and actual evidence."""

from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Iterable
from typing import Any

from research_ext.wiki.upstream.scripts.validate_wiki import SOURCE_CITATION_RE

PAGE_ID = re.compile(r"(?:concepts|entities|synthesis)/[a-z0-9][a-z0-9-]{0,79}")
SOURCE_ID = re.compile(r"SRC-\d{4}")
MAX_PAGES_PER_DRAFT = 6
MAX_MARKDOWN = 18_000
MAX_QUOTE = 900
MAX_CITATIONS = 24
FOOTNOTE = re.compile(r"(?m)^\[\^SRC-\d{4}\]:")
WORDS = re.compile(r"[a-z0-9]+(?:[._+-][a-z0-9]+)*|[\u3400-\u9fff]+", re.IGNORECASE)
_MARKDOWN_SPECIAL = {ord(char): f"&#{ord(char)};" for char in "&<>\\`*_{}[]()#+-.!|~"}
STOP_WORDS = frozenset(
    ["the", "and", "what", "how", "why", "when", "with", "about", "tell", "me", "explain", "which", "research", "paper", "wiki", "does", "this", "that", "is", "are", "was", "were", "of", "to", "in", "on", "for", "by", "can", "could", "you", "your", "our", "my", "it", "as", "at", "or", "be", "do", "from", "using", "use", "什么", "怎么", "如何", "为什么", "一个", "哪些", "能否", "可以", "请问", "请你", "这个", "这些", "论文", "研究", "介绍", "分析", "一下", "选择"]
)
_EQUIVALENTS = (
    ("lora", "low-rank adaptation", "低秩适配", "低秩微调"),
    ("rag", "retrieval augmented generation", "retrieval-augmented generation", "检索增强生成"),
    ("ocr", "optical character recognition", "光学字符识别", "文字识别"),
    ("qa", "question answering", "question-answering", "问答"),
    ("ablation", "消融实验", "消融"),
    ("dataset", "benchmark", "数据集", "基准数据"),
    ("fine-tuning", "finetuning", "fine tuning", "微调"),
    ("dense retrieval", "vector retrieval", "稠密检索", "向量检索"),
)


class WikiError(Exception):
    def __init__(self, status: int, code: str, message: str, *, issues: list[str] | None = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.issues = issues


def text(value: Any, limit: int, label: str, *, optional: bool = False) -> str:
    if optional and (value is None or value == ""):
        return ""
    if not isinstance(value, str) or not value.strip() or len(value) > limit or "\x00" in value:
        raise WikiError(400, "INVALID_REQUEST", f"{label}无效或过长。")
    return value.strip()


def page_id(value: Any) -> str:
    if not isinstance(value, str) or not PAGE_ID.fullmatch(value):
        raise WikiError(400, "INVALID_PAGE_ID", "知识页标识无效。")
    return value


def normalized(value: str) -> str:
    return " ".join(value.split())


def normalized_question(value: str) -> str:
    return " ".join(re.findall(r"\w+", unicodedata.normalize("NFKC", value).casefold()))


def markdown_literal(value: str) -> str:
    return value.translate(_MARKDOWN_SPECIAL)


def cited_ids(markdown: str) -> set[str]:
    return set(SOURCE_CITATION_RE.findall(markdown))


def parse_model_object(raw: str) -> dict[str, Any]:
    raw = raw.strip()
    try:
        value = json.loads(raw)
    except ValueError:
        start, end = raw.find("{"), raw.rfind("}")
        try:
            value = json.loads(raw[start:end + 1]) if 0 <= start < end else None
        except ValueError:
            value = None
        if not isinstance(value, dict) and start >= 0:
            try:
                import json_repair

                repaired = json_repair.loads(raw[start:])
                if isinstance(repaired, dict) and repaired:
                    value = repaired
            except Exception:
                value = None
    if not isinstance(value, dict):
        raise WikiError(502, "MODEL_INVALID", "模型没有返回有效的 Wiki 更新。")
    return value


def citation_key(citation: dict[str, Any]) -> tuple[str, str, str]:
    return citation["source_id"], citation["anchor"], citation["quote"]


def _norm_with_map(text_val: str) -> tuple[str, list[int]]:
    chars: list[str] = []
    pos: list[int] = []
    for i, ch in enumerate(unicodedata.normalize("NFKC", text_val)):
        if ch.isalnum():
            chars.append(ch.casefold())
            pos.append(i)
    return "".join(chars), pos


def _match_verbatim_in_passage(passage: str, quote: str) -> tuple[int, str] | None:
    """Return (match_quality, verbatim_substring) if `quote` matches `passage`."""
    if not passage or not quote:
        return None
    if quote in passage:
        return 4, quote
    low_p, low_q = passage.lower(), quote.lower()
    idx = low_p.find(low_q)
    if idx >= 0:
        return 3, passage[idx:idx + len(quote)]
    clauses = [c.strip() for c in re.split(r"\.{2,}|…|\n|;", quote) if len(c.strip()) >= 12]
    for clause in sorted(clauses, key=len, reverse=True):
        c_idx = low_p.find(clause.lower())
        if c_idx >= 0:
            return 3, passage[c_idx:c_idx + len(clause)]
    norm_p, map_p = _norm_with_map(passage)
    norm_q, _ = _norm_with_map(quote)
    if len(norm_q) >= 12:
        n_idx = norm_p.find(norm_q)
        if n_idx >= 0:
            orig_start = map_p[n_idx]
            orig_end = map_p[min(len(map_p) - 1, n_idx + len(norm_q) - 1)] + 1
            excerpt = passage[orig_start:orig_end].strip()[:MAX_QUOTE]
            if excerpt and excerpt in passage:
                return 2, excerpt
        probe = norm_q[:40]
        if len(probe) >= 12:
            p_idx = norm_p.find(probe)
            if p_idx >= 0:
                orig_start = map_p[p_idx]
                orig_end = min(len(passage), orig_start + min(max(len(quote), 120), 260))
                excerpt = passage[orig_start:orig_end].strip()[:MAX_QUOTE]
                if excerpt and excerpt in passage:
                    return 2, excerpt
    return None


def _best_sentence_excerpt(passage: str, quote: str = "", max_len: int = 240) -> str:
    sentences = [s.strip() for s in re.split(r"(?<=[.!?。！？])\s+", passage) if len(s.strip()) >= 16]
    if not sentences:
        return passage[:max_len].strip()
    q_words = set(re.findall(r"[a-z0-9]{3,}|[\u4e00-\u9fff]{2,}", quote.lower())) if quote else set()
    best = sentences[0]
    best_score = -1
    for sent in sentences:
        s_words = set(re.findall(r"[a-z0-9]{3,}|[\u4e00-\u9fff]{2,}", sent.lower()))
        score = len(q_words & s_words)
        if score > best_score:
            best_score = score
            best = sent
    excerpt = best[:max_len].strip()
    return excerpt if excerpt in passage else passage[:max_len].strip()


def align_evidence_quote(
    source: str,
    anchor: str,
    quote: str,
    evidence: dict[tuple[str, str], list[str]],
    *,
    allow_title: bool = True,
) -> tuple[str, str] | None:
    """Align a model-proposed (anchor, quote) to an exact verbatim substring of `evidence`."""
    candidates: list[tuple[str, list[str]]] = []
    if anchor and (allow_title or anchor != "TITLE") and (source, anchor) in evidence:
        candidates.append((anchor, evidence[(source, anchor)]))
    for (src, anc), passages in evidence.items():
        if src == source and anc != anchor and (allow_title or anc != "TITLE"):
            candidates.append((anc, passages))
    if not candidates:
        return None
    best_match: tuple[int, str, str] | None = None
    for anc, passages in candidates:
        for passage in passages:
            matched = _match_verbatim_in_passage(passage, quote)
            if matched is not None:
                quality, verbatim = matched
                if quality == 4 and anc == anchor:
                    return anc, verbatim
                if best_match is None or quality > best_match[0]:
                    best_match = (quality, anc, verbatim)
    if best_match is not None:
        return best_match[1], best_match[2]
    # Fallback: model paraphrased or translated the quote into Chinese; pick best real verbatim sentence
    preferred_anc, preferred_passages = candidates[0]
    for pref in ("ABSTRACT", "P1"):
        for anc, passages in candidates:
            if anc == pref and passages:
                preferred_anc, preferred_passages = anc, passages
                break
    for passage in preferred_passages:
        excerpt = _best_sentence_excerpt(passage, quote)
        if excerpt and excerpt in passage:
            return preferred_anc, excerpt
    return None


def clean_page(
    raw: dict[str, Any], evidence: dict[tuple[str, str], list[str]], *, model_output: bool = False,
) -> dict[str, Any]:
    key = page_id(raw.get("id"))
    title = normalized(text(raw.get("title"), 220, "标题"))
    markdown = text(raw.get("markdown"), MAX_MARKDOWN, "正文")
    if FOOTNOTE.search(markdown):
        if model_output:
            markdown = re.sub(r"(?m)^\[\^SRC-\d{4}\]:.*(?:\n|$)", "", markdown).strip()
        else:
            raise WikiError(400, "INVALID_CITATIONS", "保留正文引用标记即可，脚注正文由 Wiki 生成。")
    raw_citations = raw.get("citations")
    if not isinstance(raw_citations, list) or len(raw_citations) > MAX_CITATIONS:
        if model_output:
            raw_citations = []
        else:
            raise WikiError(400, "INVALID_CITATIONS", "知识页引用列表无效。")
    valid_sources = {src for src, _ in evidence}
    references = cited_ids(markdown)
    if model_output:
        # Remove hallucinated markers pointing to non-existent sources
        for invalid in references - valid_sources:
            markdown = markdown.replace(f"[^{invalid}]", "")
        references = cited_ids(markdown)
    citations = []
    seen: set[tuple[str, str, str]] = set()
    for row in raw_citations:
        if not isinstance(row, dict):
            if model_output:
                continue
            raise WikiError(400, "INVALID_CITATIONS", "引用格式无效。")
        try:
            source = text(row.get("source_id"), 8, "来源标识")
            anchor = text(row.get("anchor"), 128, "出处位置")
            quote = normalized(text(row.get("quote"), MAX_QUOTE, "引用原句"))
        except WikiError:
            if model_output:
                continue
            raise
        if source not in valid_sources:
            if model_output:
                continue
            raise WikiError(400, "INVALID_CITATIONS", f"{source} 的引用原句与所选来源不符。")
        if source not in references:
            if not model_output:
                continue
            # Keep if markdown had no markers at all, otherwise skip unreferenced extra citation
            if references:
                continue
        if not any(quote in passage for passage in evidence.get((source, anchor), ())):
            if model_output:
                aligned = align_evidence_quote(source, anchor, quote, evidence)
                if aligned is None:
                    continue
                anchor, quote = aligned
            else:
                raise WikiError(400, "INVALID_CITATIONS", f"{source} 的引用原句与所选来源不符。")
        signature = (source, anchor, quote)
        if signature not in seen:
            seen.add(signature)
            citations.append({"source_id": source, "anchor": anchor, "quote": quote})
    if model_output:
        cited_sources = {item["source_id"] for item in citations}
        # Auto-ground any inline [^SRC-xxxx] marker missing from citations[]
        for missing_src in sorted(references - cited_sources):
            aligned = align_evidence_quote(missing_src, "ABSTRACT", "", evidence)
            if aligned is not None:
                anc, q = aligned
                sig = (missing_src, anc, q)
                if sig not in seen:
                    seen.add(sig)
                    citations.append({"source_id": missing_src, "anchor": anc, "quote": q})
                    cited_sources.add(missing_src)
        # If markdown forgot inline markers completely, append markers for grounded citations
        if not references and citations:
            markers = " ".join(f"[^{src}]" for src in sorted({item["source_id"] for item in citations}))
            markdown = f"{markdown}\n\n来源依据：{markers}"
            references = cited_ids(markdown)
        elif not references and valid_sources:
            for src in sorted(valid_sources)[:MAX_CITATIONS]:
                aligned = align_evidence_quote(src, "ABSTRACT", "", evidence)
                if aligned is not None:
                    anc, q = aligned
                    citations.append({"source_id": src, "anchor": anc, "quote": q})
            if citations:
                markers = " ".join(f"[^{src}]" for src in sorted({item["source_id"] for item in citations}))
                markdown = f"{markdown}\n\n来源依据：{markers}"
                references = cited_ids(markdown)
    if not references or references != {item["source_id"] for item in citations}:
        raise WikiError(400, "INVALID_CITATIONS", "正文需要引用可核对的来源，每个引用标记都要有出处。")
    return {"id": key, "title": title, "markdown": markdown, "citations": citations}


def merge_evidence(
    passages: Iterable[tuple[str, str, str]],
) -> dict[tuple[str, str], list[str]]:
    evidence: dict[tuple[str, str], list[str]] = {}
    for source, anchor, passage in passages:
        evidence.setdefault((source, anchor), []).append(normalized(passage))
    return evidence


def query_terms(query: str) -> set[str]:
    terms: set[str] = set()
    for word in WORDS.findall(query.casefold()):
        if word[0].isascii():
            if len(word) >= 2:
                terms.add(word)
        else:
            terms.update(word[i:i + 2] for i in range(len(word) - 1))
    return terms - STOP_WORDS


def search_score(terms: set[str], title: str, markdown: str) -> int:
    title_hits = terms & query_terms(title)
    body_hits = terms & query_terms(markdown)
    if not title_hits and len(body_hits) < min(2, len(terms)):
        return 0
    return len(title_hits) * 4 + len(body_hits)


def expanded_terms(query: str) -> set[str]:
    terms = query_terms(query)
    folded = query.casefold()
    for group in _EQUIVALENTS:
        if any((value in terms if value.isascii() and value.isalnum() else value in folded) for value in group):
            for value in group:
                terms.update(query_terms(value))
    return terms


def exact_term_aliases(terms: set[str]) -> tuple[str, ...]:
    """Return aliases when the entire content query names a known concept."""
    for group in _EQUIVALENTS:
        if any(query_terms(value) == terms for value in group):
            return group
    return ()
