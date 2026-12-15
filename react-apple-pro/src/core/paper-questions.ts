import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import type { PaperSelection } from "../contracts/paper";
import { paperFontSize } from "./paper-font-scale";
import { pagePassages } from "./paper-layout";

export async function paperTextSpans(page: PDFPageProxy) {
  const viewport = page.getViewport({ scale: 1 });
  const text = await page.getTextContent();
  const spans = text.items.flatMap((item) => {
    if (!("str" in item) || !item.str.trim()) return [];
    const [x, baseline] = viewport.convertToViewportPoint(
      item.transform[4],
      item.transform[5],
    );
    const height = Math.abs(item.height) * viewport.scale;
    const left = Math.max(0, x / viewport.width);
    const top = Math.max(0, (baseline - height) / viewport.height);
    return [
      {
        text: item.str,
        fontSize: paperFontSize(item.transform),
        x: left,
        y: top,
        w: Math.min(1 - left, (item.width * viewport.scale) / viewport.width),
        h: Math.min(1 - top, height / viewport.height),
      },
    ];
  });
  return { text, spans };
}

export async function indexPaperQuestions(pdf: PDFDocumentProxy) {
  const pages: PaperSelection[][] = [];
  for (let start = 1; start <= pdf.numPages; start += 4) {
    const batch = await Promise.allSettled(
      Array.from(
        { length: Math.min(4, pdf.numPages - start + 1) },
        async (_, offset) => {
          const number = start + offset;
          const { spans } = await paperTextSpans(await pdf.getPage(number));
          return pagePassages(spans, number);
        },
      ),
    );
    pages.push(
      ...batch.flatMap((page) =>
        page.status === "fulfilled" ? [page.value] : [],
      ),
    );
  }
  return pages.flat();
}

export function questionPassages(
  index: PaperSelection[],
  question: string,
  page: number,
  selected?: PaperSelection,
) {
  const terms = [
    ...new Set(
      question
        .toLowerCase()
        .match(/[a-z0-9][a-z0-9-]{2,}|[\p{Script=Han}]{2,}/gu) ?? [],
    ),
  ];
  const passages = index
    .map((passage) => {
      const text = passage.quote.toLowerCase();
      const score = terms.filter((term) => text.includes(term)).length;
      return {
        passage,
        score:
          score * 3 +
          Number(passage.page === page) * 2 +
          Number(passage.page === 1),
      };
    })
    .sort((a, b) => b.score - a.score);
  const blocks: PaperSelection[] = [];
  let remaining = 68000;
  for (const source of [
    ...(selected ? [selected] : []),
    ...passages.map(({ passage }) => passage),
  ]) {
    if (remaining < 500 || blocks.length >= 380) break;
    if (!source.rects.length) continue;
    const quote = source.quote.trim().slice(0, Math.min(3900, remaining));
    if (!quote) continue;
    blocks.push({ ...source, quote, rects: source.rects.slice(0, 200) });
    remaining -= quote.length;
  }
  return blocks;
}
