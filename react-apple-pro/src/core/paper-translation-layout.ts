import type { PaperSelection, PaperTranslation } from "../contracts/paper";
import { translationRequests } from "./paper-layout";
import { sourceBounds } from "./paper-scroll";

export type PositionedTranslation = Pick<
  PaperTranslation,
  "id" | "page" | "rects" | "quote" | "text"
> & {
  excerpt?: boolean;
};

const quoteKey = (quote: string) =>
  quote.normalize("NFC").replace(/[\s\u00ad]+/g, "");

type TypographyBlock = Pick<PaperSelection, "page" | "quote" | "rects">;
type PaperReadingRole =
  | "title"
  | "running-head"
  | "byline"
  | "abstract-heading"
  | "abstract"
  | "section"
  | "subsection"
  | "caption"
  | "footnote"
  | "equation"
  | "body";

const titleKey = (value: string) =>
  value
    .replace(/\.pdf$/i, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const abstractHeading = /^(?:abstract|摘要)\s*[.:：—–-]?$/i;
const namedSection =
  /^(?:introduction|background|related work|methods|materials and methods|results|discussion|conclusions?|acknowledg(?:e)?ments|references|appendix|引言|结论|参考文献)$/i;

/** Derive the reading hierarchy from the original text and its PDF positions. */
export function paperTextRoles(
  blocks: TypographyBlock[],
  paperTitle: string,
  footnotes: ReadonlySet<TypographyBlock["rects"]> = new Set(),
) {
  const roles = new Map<TypographyBlock["rects"], PaperReadingRole>();
  const label = titleKey(paperTitle);
  const matchesTitle = (block: TypographyBlock) =>
    label.length >= 12 && titleKey(block.quote) === label;
  const sizes = blocks
    .flatMap((block) => block.rects.map((rect) => rect.h))
    .sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)] || 0.013;
  const top = (block: TypographyBlock) => sourceBounds(block.rects)?.top ?? 1;
  const centered = (block: TypographyBlock) => {
    const box = sourceBounds(block.rects);
    return box && Math.abs((box.left + box.right) / 2 - 0.5) < 0.12;
  };
  let title = blocks.findIndex(
    (block) => block.page === 1 && top(block) < 0.32 && matchesTitle(block),
  );
  if (title < 0) {
    title = blocks.findIndex(
      (block) =>
        block.page === 1 &&
        top(block) < 0.27 &&
        block.rects.length <= 3 &&
        block.quote.length >= 18 &&
        block.quote.length <= 240 &&
        ((centered(block) && (block.rects[0]?.h || 0) >= bodySize * 1.24) ||
          (block.rects[0]?.h || 0) >= bodySize * 1.35),
    );
  }
  let titleEnd = title;
  // Some PDFs extract a centered subtitle as a separate text block.
  if (title >= 0) {
    const size = blocks[title].rects[0]?.h || 0;
    while (titleEnd + 1 < blocks.length) {
      const next = blocks[titleEnd + 1];
      if (
        next.page !== 1 ||
        !centered(next) ||
        next.quote.length > 150 ||
        top(next) - top(blocks[titleEnd]) > size * 2 ||
        Math.abs((next.rects[0]?.h || 0) - size) > size * 0.14
      )
        break;
      titleEnd++;
    }
  }
  const abstractAt = blocks.findIndex((block) =>
    abstractHeading.test(block.quote.trim()),
  );
  let insideAbstract = false;
  blocks.forEach((block, index) => {
    const text = block.quote.trim();
    let role: PaperReadingRole = "body";
    const numbered =
      /^(\d+(?:\.\d+)*|[IVXLCDM]+)\.?\s+(?:\p{Lu}|\p{Script=Han})/u.exec(text);
    const lettered = /^[A-Z]\.\s+\p{Lu}/u.test(text);
    if (footnotes.has(block.rects)) role = "footnote";
    else if (title >= 0 && index >= title && index <= titleEnd) role = "title";
    else if (block.page > 1 && top(block) < 0.14 && matchesTitle(block))
      role = "running-head";
    else if (
      title >= 0 &&
      index > titleEnd &&
      index < abstractAt &&
      top(block) < 0.37
    )
      role = "byline";
    else if (abstractHeading.test(text)) {
      role = "abstract-heading";
      insideAbstract = true;
    } else if (
      block.rects.length <= 2 &&
      text.length <= 120 &&
      (namedSection.test(text) ||
        ((numbered || lettered) && !/[.!?。！？]$/.test(text)))
    ) {
      role = lettered || numbered?.[1].includes(".") ? "subsection" : "section";
      insideAbstract = false;
    } else if (
      /^(?:fig(?:ure)?\.?|table)\s+[a-z]?\d+(?:[.-]\d+)*\s*[.:：]/i.test(text)
    )
      role = "caption";
    else if (insideAbstract || /^(?:abstract|摘要)\s*[:：—]/i.test(text))
      role = "abstract";
    else if (
      text.length < 240 &&
      /[=≤≥∈∑]/.test(text) &&
      (text.match(/[a-z]{3,}/gi)?.length || 0) <= 3
    )
      role = "equation";
    roles.set(block.rects, role);
  });
  return roles;
}

/** Match whole source paragraphs, including passages sent in several requests.
 * Older mixed or sliced translations remain available in the history section. */
export function placePaperTranslations(
  paragraphs: PaperSelection[],
  records: PaperTranslation[],
  recentExcerpt?: PaperSelection,
) {
  if (!paragraphs.length) return { entries: records, history: [], missing: 0 };
  const lookup = new Map<string, PaperTranslation>();
  for (const record of records) {
    if (
      !["zh-CN", "zh-Hans", "简体中文", "中文"].includes(record.target_language)
    )
      continue;
    const key = quoteKey(record.quote);
    const saved = lookup.get(key);
    if (!saved || record.target_language === "zh-CN") lookup.set(key, record);
  }
  const used = new Set<string>();
  const usedRecords = new Set<string>();
  const entries: PositionedTranslation[] = [];
  const append = (source: PaperSelection, id: string, excerpt = false) => {
    const keys = translationRequests(source).map((part) =>
      quoteKey(part.quote),
    );
    const results = keys.map((key) => lookup.get(key));
    if (!results.length || !results.every((item) => item?.text.trim()))
      return false;
    for (const key of keys) used.add(key);
    for (const item of results) usedRecords.add(item!.id);
    entries.push({
      id,
      page: source.page,
      quote: source.quote,
      rects: source.rects,
      excerpt,
      text: results.map((item) => item!.text.trim()).join(" "),
    });
    return true;
  };
  let missing = 0;
  paragraphs.forEach((paragraph, index) => {
    if (!append(paragraph, `paragraph-${paragraph.page}-${index}`)) missing++;
  });
  if (
    recentExcerpt &&
    !translationRequests(recentExcerpt).every((part) =>
      used.has(quoteKey(part.quote)),
    )
  ) {
    append(recentExcerpt, `excerpt-${recentExcerpt.page}`, true);
  }
  return {
    entries,
    missing,
    history: records.filter((record) => !usedRecords.has(record.id)),
  };
}
