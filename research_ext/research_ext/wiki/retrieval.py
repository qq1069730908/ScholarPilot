"""Query-side bilingual expansion for the existing Wiki full-text index."""

from __future__ import annotations

import re
from dataclasses import dataclass

from research_ext.wiki.model import exact_term_aliases, expanded_terms, query_terms

# Small, composable concepts. A broad concept needs a second matching concept or
# literal term in the passage. A distinctive technical term can stand on its own.
_CONCEPTS = (
    (r"低秩适配|低秩微调", "low-rank adaptation|low-rank adapter|low-rank matrices", True),
    (r"检索增强生成", "retrieval augmented generation|retrieval-augmented generation", True),
    (r"稠密检索|密集检索|向量检索", "dense retrieval|vector retrieval|nearest vectors", True),
    (r"光学字符识别|文字识别", "optical character recognition|ocr", True),
    (r"消融", "ablation|ablations", True),
    (r"微调", "fine-tuning|finetuning|fine tuning", True),
    (r"冻结|冻住|参数不变", "freeze|freezes|frozen|freezing", False),
    (r"底座|基座|骨干|主干|底层模型|基础模型", "backbone|base model|foundation model", False),
    (r"矩阵", "matrix|matrices", False),
    (r"适配器|适配模块", "adapter|adapters", False),
    (r"编码器|编码网络", "encoder|encoders", False),
    (r"段落|文段|片段", "passage|passages|fragments", False),
    (r"相近|近邻|余弦", "nearest|cosine|neighbours|neighbors", False),
    (r"向量|投到|映射到", "embed|embeds|embeddings|vector|vectors", False),
    (r"缓存", "cache|caches|caching", False),
    (r"分块|分页", "block|blocks|paged", False),
    (r"重排", "rerank|reranker|reranking", False),
    (r"召回", "recall", False),
    (r"回答|答案", "answer|answers|answering", False),
    (r"检索|取回", "retrieval|retrieved|retrieves", False),
    (r"引文|引用", "citation|citations", False),
    (r"准确率|正确率|准确性", "accuracy|precision", False),
    (r"样方|小方框", "quadrat|quadrats|sampling plot", False),
    (r"潮位|潮汐|潮间带", "tidal|tide|intertidal", False),
    (r"盖度|覆盖度", "plant cover|vegetation cover|canopy cover", True),
    (r"分层", "stratified|stratification", False),
    (r"前后", "before after|pre post", False),
    (r"温度|气温", "temperature|temperatures", False),
    (r"种树|植树|绿化", "tree planting|planted|afforestation", False),
    (r"处理组|干预组|处理效应", "treated group|treatment effect|intervention", False),
    (r"对照组|参照|未干预", "control group|untreated|reference", False),
    (r"双重差分|差分中的差分", "difference-in-differences", True),
    (r"删失|截尾", "censoring|censored", True),
    (r"随访|跟踪|没跟到", "follow-up|followup|longitudinal", False),
    (r"病人|患者", "patients|patient|subjects", False),
    (r"生存|存活|活多久", "survival|survived", False),
    (r"热循环|冷热", "thermal cycling|heating cooling", False),
    (r"光伏|太阳能", "photovoltaic|solar", False),
    (r"分层失效|脱层|分层剥离|脱开", "delamination|delaminated", False),
    (r"加速老化|老化", "accelerated aging|accelerated ageing", False),
    (r"容量保持|保持率", "capacity retention|retained capacity", False),
    (r"误差范围|置信区间", "confidence interval|confidence intervals", False),
    (r"有放回|放回", "with replacement|replacement sampling", False),
    (r"自助法|自举法|重采样", "bootstrap|bootstrapping|resampling", True),
    (r"分位数|百分位", "percentile|percentiles|quantile", False),
    (r"扰动|微小改动", "perturbation|perturbations", False),
    (r"对抗样本|对抗攻击", "adversarial examples|adversarial attack", True),
    (r"最坏|最差", "worst-case|worst case", False),
    (r"参考基因组|参考序列", "reference genome|reference sequence", True),
    (r"读段|测序片段|短读", "sequencing reads|short reads|read alignment", True),
    (r"比对|对齐", "alignment|aligned|aligns", False),
    (r"光发射光谱|发射光谱", "emission spectroscopy|emission spectrum", True),
    (r"光谱|谱线", "spectrum|spectra|spectral|spectroscopy", False),
    (r"展宽|线宽", "broadening|linewidth|line width", False),
    (r"气体放电|等离子体|放电", "plasma|gas discharge", False),
    (r"电子密度", "electron density", True),
    (r"丰度", "abundance", False),
    (r"河段|河流", "river|stream|reaches", False),
    (r"昆虫", "insect|insects", False),
    (r"随机分组|随机分配", "random allocation|random assignment|randomization", True),
    (r"交叉验证", "cross-validation|cross validation", True),
    (r"混杂|混淆因素", "confounder|confounders|confounding", False),
    (r"灵敏度|敏感性", "sensitivity", False),
    (r"校准", "calibrated|calibration", False),
    (r"样本量", "sample size|cohort size", False),
    (r"误差棒|误差条", "error bar|error bars", True),
    (r"罕见事件", "rare event|rare events", True),
    (r"混合效应", "mixed effects|mixed-effects", True),
    (r"基准|数据集", "benchmark|benchmarks|dataset|datasets", False),
    (r"吞吐量", "throughput", False),
    (r"延迟", "latency", False),
    (r"结晶|晶体", "crystalline|crystallization|crystal", False),
    (r"应力|拉伸", "stress|tensile", False),
    (r"断裂|破裂", "fracture|rupture", False),
    (r"显微", "microscopy|microscope", False),
)

_RULES = tuple(
    (re.compile(pattern), tuple(frozenset(query_terms(alias)) for alias in aliases.split("|")), precise)
    for pattern, aliases, precise in _CONCEPTS
)
_HAN = re.compile(r"[\u3400-\u9fff]")
_AMBIGUOUS_ACRONYMS = {"lora", "rag"}


def _literal(term: str) -> str:
    return '"' + term.replace('"', '""') + '"'


@dataclass(frozen=True)
class EvidenceQuery:
    direct: frozenset[str]
    minimum_literal_hits: int
    phrases: tuple[tuple[tuple[frozenset[str], ...], bool], ...]
    expression: str

    def qualifies(self, keywords: str) -> bool:
        return self._qualifies(set(keywords.split()))

    def _qualifies(self, present: set[str]) -> bool:
        literal_hits = len(self.direct & present)
        if self.direct and literal_hits >= self.minimum_literal_hits:
            return True
        for aliases, precise in self.phrases:
            if any(alias <= present for alias in aliases):
                if precise:
                    return True
                literal_hits += 1
                if literal_hits >= 2:
                    return True
        return False

    def page_score(self, title: str, markdown: str) -> int | None:
        if not self.phrases:
            return None
        title_terms, body_terms = query_terms(title), query_terms(markdown)
        if not self._qualifies(title_terms | body_terms):
            return 0

        def score(terms: set[str]) -> int:
            translated = sum(any(alias <= terms for alias in aliases) for aliases, _ in self.phrases)
            return len(self.direct & terms) + translated

        return 4 * score(title_terms) + score(body_terms)


def evidence_query(question: str) -> EvidenceQuery:
    direct = query_terms(question)
    minimum_literal_hits = min(2, len(direct))
    ordered = sorted(expanded_terms(question), key=lambda term: (term not in direct, -len(term), term))
    # Reserve room for English concept translations even in a long Chinese question.
    phrases = ()
    if _HAN.search(question):
        phrases = tuple((aliases, precise) for pattern, aliases, precise in _RULES if pattern.search(question))[:12]
    elif len(direct) == 1:
        # Preserve the original dictionary behavior for a standalone English keyword.
        direct = set(ordered)
    elif len(ordered) > len(direct):
        # Keep existing compound aliases for standalone names such as "vector retrieval".
        # A homonymous acronym alone cannot stand in for the explicitly named concept.
        aliases = tuple(frozenset(query_terms(term)) for term in exact_term_aliases(direct)
                        if term not in _AMBIGUOUS_ACRONYMS)
        if aliases:
            phrases = ((aliases, True),)
    atoms = [_literal(term) for term in ordered[:42]]
    for aliases, _ in phrases:
        for alias in aliases:
            atoms.append("(" + " AND ".join(map(_literal, sorted(alias))) + ")")
    return EvidenceQuery(frozenset(direct), minimum_literal_hits, phrases, " OR ".join(dict.fromkeys(atoms)))
