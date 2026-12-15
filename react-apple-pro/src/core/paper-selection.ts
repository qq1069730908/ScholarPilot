import type {
  PaperAnnotation,
  PaperRect,
  PaperSelection,
} from "../contracts/paper";

export function annotationPayload(
  selection: PaperSelection,
  note: string,
): Pick<
  PaperAnnotation,
  | "kind"
  | "page"
  | "rects"
  | "quote"
  | "prefix"
  | "suffix"
  | "note"
  | "color"
  | "style"
> {
  return {
    kind: "annotation",
    page: selection.page,
    rects: selection.rects,
    quote: selection.quote,
    prefix: selection.prefix,
    suffix: selection.suffix,
    note,
    color: "yellow",
    style: "highlight",
  };
}

export function normalizeRects(
  rects: ArrayLike<Pick<DOMRect, "left" | "top" | "right" | "bottom">>,
  bounds: Pick<DOMRect, "left" | "top" | "width" | "height">,
): PaperRect[] {
  return Array.from(rects).flatMap((rect) => {
    const x = Math.max(
      0,
      Math.min(1, (rect.left - bounds.left) / bounds.width),
    );
    const y = Math.max(0, Math.min(1, (rect.top - bounds.top) / bounds.height));
    const right = Math.max(
      0,
      Math.min(1, (rect.right - bounds.left) / bounds.width),
    );
    const bottom = Math.max(
      0,
      Math.min(1, (rect.bottom - bounds.top) / bounds.height),
    );
    return right > x && bottom > y
      ? [{ x, y, w: right - x, h: bottom - y }]
      : [];
  });
}
