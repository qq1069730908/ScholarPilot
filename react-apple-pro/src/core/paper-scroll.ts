import type { PaperRect } from "../contracts/paper";

type VerticalRange = { top: number; bottom: number };

export type ReadingAnchor = {
  source: VerticalRange;
  translation: VerticalRange;
  left: number;
  right: number;
};

export function sourceBounds(rects: PaperRect[]) {
  if (!rects.length) return null;
  return {
    top: Math.min(...rects.map((rect) => rect.y)),
    bottom: Math.max(...rects.map((rect) => rect.y + rect.h)),
    left: Math.min(...rects.map((rect) => rect.x)),
    right: Math.max(...rects.map((rect) => rect.x + rect.w)),
  };
}

/** Rectangles of a paragraph are in reading order, even across columns. */
export function sourceColumns(rects: PaperRect[], gutter: number | null) {
  if (gutter === null || rects.length < 2) return [rects];
  const split = rects.findIndex((rect) => rect.x > gutter - 0.006);
  if (split <= 0) return [rects];
  const left = rects.slice(0, split);
  const right = rects.slice(split);
  return left.every((rect) => rect.x + rect.w < gutter + 0.006) &&
    right.every((rect) => rect.x > gutter - 0.006)
    ? [left, right]
    : [rects];
}

export function positionWithin(range: VerticalRange, position: number) {
  const height = range.bottom - range.top;
  return height > 0
    ? Math.max(0, Math.min(1, (position - range.top) / height))
    : 0;
}

export function correspondingPosition(
  anchors: ReadingAnchor[],
  from: "source" | "translation",
  position: number,
  otherPosition: number,
  sourceX?: number,
) {
  const to = from === "source" ? "translation" : "source";
  const column =
    sourceX === undefined
      ? []
      : anchors.filter(
          (anchor) =>
            anchor.left - 0.015 <= sourceX && sourceX <= anchor.right + 0.015,
        );
  let best: { position: number; gap: number; movement: number } | undefined;
  for (const anchor of column.length ? column : anchors) {
    const range = anchor[from];
    const gap = Math.max(range.top - position, position - range.bottom, 0);
    const fraction = positionWithin(range, position);
    const target =
      anchor[to].top + fraction * (anchor[to].bottom - anchor[to].top);
    const movement = Math.abs(target - otherPosition);
    // Overlapping PDF columns can have the same vertical position. Keep the
    // translated reading position stable when no column is indicated.
    if (
      !best ||
      gap < best.gap ||
      (gap === best.gap && movement < best.movement)
    ) {
      best = { position: target, gap, movement };
    }
  }
  return best?.position;
}
