import type { PaperRect } from "../contracts/paper";
import type { PaperTextSpan } from "./paper-layout";

export const paperFontSize = (transform: number[]) =>
  Math.hypot(transform[2], transform[3]);

/** The dominant glyph run gives a block's type size even when it has scripts. */
export function dominantPaperFont(
  runs: Pick<PaperTextSpan, "fontSize" | "text">[],
) {
  const weights = new Map<number, number>();
  for (const run of runs) {
    if (!run.fontSize || !Number.isFinite(run.fontSize) || run.fontSize <= 0)
      continue;
    const size = Math.round(run.fontSize * 10) / 10;
    const count = run.text.replace(/\s/g, "").length;
    if (!count) continue;
    weights.set(size, (weights.get(size) || 0) + count);
  }
  return [...weights].sort((a, b) => b[1] - a[1])[0]?.[0];
}

export function paperBlockFonts(
  spans: PaperTextSpan[],
  blocks: { rects: PaperRect[] }[],
) {
  const result = new Map<PaperRect[], number>();
  const runs = spans.map((span) => ({
    span,
    x: span.x + span.w / 2,
    y: span.y + span.h / 2,
  }));
  for (const { rects } of blocks) {
    const size = dominantPaperFont(
      runs
        .filter(({ x, y }) =>
          rects.some(
            (rect) =>
              x >= rect.x &&
              x <= rect.x + rect.w &&
              y >= rect.y &&
              y <= rect.y + rect.h,
          ),
        )
        .map(({ span }) => span),
    );
    if (size) result.set(rects, size);
  }
  return result;
}

/** Snap the PDF ratio to whole CSS pixel steps at the default 18px body size. */
export function paperFontRatio(
  size: number | undefined,
  bodySize: number | undefined,
) {
  if (!size || !bodySize) return undefined;
  const step = Math.round((size / bodySize) * 18);
  return Math.max(14, Math.min(36, step)) / 18;
}
