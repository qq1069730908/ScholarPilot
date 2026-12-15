import type {
  PaperRect,
  PaperSelection,
  PaperTranslation,
} from "../contracts/paper";
import type { PaperPageGeometry, PaperRule } from "./paper-page-geometry";
import { sourceBounds, sourceColumns } from "./paper-scroll";

/** PDF coordinates normalized to the page, independent of the current zoom. */
export interface PaperTextSpan extends PaperRect {
  text: string;
  fontSize?: number;
}

const median = (values: number[], fallback = 0.015) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] || fallback;
const baseline = (span: PaperRect) => span.y + span.h;
const right = (span: PaperRect) => span.x + span.w;

function bodySize(spans: PaperTextSpan[]) {
  let remaining = spans.reduce((width, span) => width + span.w, 0) / 2;
  // PDF text inside charts may have many items for only a few printed lines.
  // Weight each run by its measure instead of how the PDF encoded its glyphs.
  for (const span of [...spans].sort((a, b) => a.h - b.h)) {
    remaining -= span.w;
    if (remaining <= 0) return span.h;
  }
  return 0.015;
}

type Row = { baseline: number; spans: PaperTextSpan[] };
type Line = PaperTextSpan & { baseline: number; size: number };
type WrappedArea = { top: number; bottom: number; left: number; right: number };

const figureCaptionStart =
  /^(?:fig(?:ure)?\.?\s+[a-z]?\d+(?:[.-]\d+)*|图\s*\d+)\s*(?:[.:：]|$)/i;
export const isPaperFigureCaption = (text: string) =>
  figureCaptionStart.test(text.trim());

function embeddedFigure(anchor: PaperTextSpan, graphics: PaperRect[]) {
  const center = anchor.x + anchor.w / 2;
  return graphics
    .filter((box) => {
      const gap = anchor.y - baseline(box);
      return (
        center >= box.x - 0.008 &&
        center <= right(box) + 0.008 &&
        gap >= -0.002 &&
        gap <= 0.045
      );
    })
    .sort((a, b) => b.w * b.h - a.w * a.h)[0];
}

export function overlapsPaperFigure(rect: PaperRect, figures: PaperRect[]) {
  return figures.some(
    (figure) =>
      Math.min(right(rect), right(figure)) - Math.max(rect.x, figure.x) >
        Math.min(rect.w, figure.w) * 0.55 &&
      Math.min(baseline(rect), baseline(figure)) - Math.max(rect.y, figure.y) >
        Math.min(rect.h, figure.h) * 0.55,
  );
}

function figureFrame(anchor: PaperTextSpan, rules: PaperRule[]) {
  const horizontal = rules
    .filter((rule) => rule.axis === "horizontal")
    .sort((a, b) => a.at - b.at);
  const vertical = rules.filter((rule) => rule.axis === "vertical");
  for (const bottom of horizontal.toReversed()) {
    if (
      anchor.x < bottom.start - 0.008 ||
      anchor.x >= bottom.end ||
      anchor.y - bottom.at < -0.002 ||
      anchor.y - bottom.at > 0.04
    )
      continue;
    const top = horizontal.find(
      (rule) =>
        bottom.at - rule.at >= 0.035 &&
        Math.abs(rule.start - bottom.start) < 0.006 &&
        Math.abs(rule.end - bottom.end) < 0.006 &&
        [bottom.start, bottom.end].every((x) =>
          vertical.some(
            (side) =>
              Math.abs(side.at - x) < 0.006 &&
              side.start <= rule.at + 0.006 &&
              side.end >= bottom.at - 0.006,
          ),
        ),
    );
    if (top)
      return {
        x: bottom.start,
        y: top.at,
        w: bottom.end - bottom.start,
        h: bottom.at - top.at,
      };
  }
}

function insideWrap(
  area: WrappedArea,
  base: number,
  left: number,
  end: number,
) {
  return (
    base >= area.top &&
    base <= area.bottom &&
    left >= area.left - 0.006 &&
    end <= area.right + 0.006
  );
}

function textRows(spans: PaperTextSpan[], size: number) {
  const rows: Row[] = [];
  const sequence = new Map(spans.map((span, index) => [span, index]));
  const byBaseline = [...spans].sort((a, b) => baseline(a) - baseline(b));
  for (const span of byBaseline.filter((item) => item.h >= size * 0.75)) {
    const row = rows.at(-1);
    if (row && baseline(span) - row.baseline < size * 0.27)
      row.spans.push(span);
    else rows.push({ baseline: baseline(span), spans: [span] });
  }
  const strong = rows.filter(
    (row) =>
      row.spans.some((span) => span.w >= 0.024) ||
      row.spans.reduce((length, span) => length + span.text.trim().length, 0) >
        4,
  );
  const attached = new Set(strong.flatMap((row) => row.spans));
  const anchors = strong.map((row) => ({ row, spans: [...row.spans] }));
  const isolated: Row[] = [];
  // Scripts can be closer to the previous baseline than their own. The
  // surrounding PDF text items help identify the line that owns each glyph.
  for (const span of byBaseline.filter((item) => !attached.has(item))) {
    let nearest: Row | undefined;
    let score = Infinity;
    for (const anchor of anchors) {
      const gap = Math.abs(anchor.row.baseline - baseline(span));
      if (gap > size * 0.86) continue;
      const neighbors = anchor.spans.filter(
        (item) =>
          span.x <= right(item) + 0.031 && right(span) >= item.x - 0.031,
      );
      if (!neighbors.length) continue;
      const orderDistance = Math.min(
        ...neighbors.map((item) =>
          Math.abs(sequence.get(item)! - sequence.get(span)!),
        ),
      );
      const candidate = gap / size + orderDistance * 0.23;
      if (candidate < score) {
        nearest = anchor.row;
        score = candidate;
      }
    }
    if (nearest) nearest.spans.push(span);
    else {
      const previous = isolated.at(-1);
      if (previous && baseline(span) - previous.baseline < size * 0.27)
        previous.spans.push(span);
      else isolated.push({ baseline: baseline(span), spans: [span] });
    }
  }
  return [...strong, ...isolated].sort((a, b) => a.baseline - b.baseline);
}

/** Find a persistent empty strip using raw spans, before joining any text. */
function columnGutter(rows: Row[], size: number) {
  let best: { x: number; score: number } | undefined;
  for (let i = 32; i <= 68; i++) {
    const x = i / 100;
    const leftRows: number[] = [];
    const rightRows: number[] = [];
    let crossings = 0;
    for (const row of rows) {
      const body = row.spans.filter((span) => span.h >= size * 0.72);
      if (body.some((span) => span.x < x - 0.002 && right(span) > x + 0.002)) {
        crossings++;
        continue;
      }
      const left = body.filter((span) => right(span) <= x + 0.002);
      const rightSide = body.filter((span) => span.x >= x - 0.002);
      const width = (items: PaperTextSpan[]) =>
        Math.max(...items.map(right)) -
        Math.min(...items.map((span) => span.x));
      if (left.length && width(left) >= 0.11) leftRows.push(row.baseline);
      if (rightSide.length && width(rightSide) >= 0.11)
        rightRows.push(row.baseline);
    }
    const pairs = leftRows.filter((y) =>
      rightRows.some((other) => Math.abs(y - other) <= size * 1.6),
    ).length;
    if (
      leftRows.length < 4 ||
      rightRows.length < 4 ||
      pairs < 4 ||
      crossings > Math.min(leftRows.length, rightRows.length) * 0.65
    )
      continue;
    const score =
      pairs * 2 +
      leftRows.length +
      rightRows.length -
      crossings * 3 -
      Math.abs(x - 0.5);
    if (!best || score > best.score) best = { x, score };
  }
  return best?.x ?? null;
}

function rowLines(
  spans: PaperTextSpan[],
  base: number,
  gapLimit: number,
  wraps: WrappedArea[] = [],
): Line[] {
  const lines: Line[] = [];
  for (const span of [...spans].sort((a, b) => a.x - b.x)) {
    const previous = lines.at(-1);
    const gap = previous ? span.x - right(previous) : Infinity;
    const spanSize = previous ? Math.max(previous.size, span.h) : span.h;
    const effectiveGap =
      previous && /[:：]$/.test(previous.text.trimEnd()) && Math.abs(span.h - previous.size) < spanSize * 0.35
        ? Math.max(gapLimit, spanSize * 2.2)
        : Math.max(gapLimit, spanSize * 1.65);
    const sectionNumber =
      previous &&
      /^\d{1,2}(?:\.\d+)*\.?$/.test(previous.text) &&
      /^\p{Lu}/u.test(span.text.trimStart()) &&
      gap <= effectiveGap * 1.35 &&
      Math.abs(span.h - previous.size) < previous.size * 0.1;
    if (
      !previous ||
      (gap > effectiveGap &&
        !sectionNumber &&
        !wraps.some((area) => insideWrap(area, base, previous.x, right(span))))
    ) {
      lines.push({ ...span, baseline: base, size: span.h });
      continue;
    }
    const space =
      !/^[,.;:!?%)\]]/.test(span.text.trimStart()) &&
      (gap > 0.0015 || /\s$/.test(previous.text) || /^\s/.test(span.text));
    previous.text = `${previous.text.trimEnd()}${space ? " " : ""}${span.text.trimStart()}`;
    previous.w = Math.max(right(previous), right(span)) - previous.x;
    const bottom = Math.max(previous.y + previous.h, span.y + span.h);
    previous.y = Math.min(previous.y, span.y);
    previous.h = bottom - previous.y;
    previous.size = Math.max(previous.size, span.h);
  }
  return lines;
}

/** A caption beside several consecutive narrow body lines identifies a float.
 * Separate its text layer before determining paragraphs and line spacing. */
function figureLayout(
  rows: Row[],
  spans: PaperTextSpan[],
  gutter: number | null,
  size: number,
  page: number,
  { rules, graphics }: PaperPageGeometry,
) {
  const excluded = new Set<PaperTextSpan>();
  const figureRegions: PaperRect[] = [];
  const captions: PaperSelection[] = [];
  const wraps: WrappedArea[] = [];
  const excludeFrame = (frame: PaperRect) => {
    figureRegions.push(frame);
    for (const span of spans) {
      const x = span.x + span.w / 2;
      const y = span.y + span.h / 2;
      if (x > frame.x && x < right(frame) && y > frame.y && y < baseline(frame))
        excluded.add(span);
    }
  };
  const anchors = spans.filter((span) => isPaperFigureCaption(span.text));
  for (const anchor of anchors) {
    const columnLeft = gutter !== null && anchor.x >= gutter ? gutter : 0;
    const columnRight = gutter !== null && anchor.x < gutter ? gutter : 1;
    if (excluded.has(anchor)) continue;
    const frame =
      embeddedFigure(anchor, graphics) ?? figureFrame(anchor, rules);
    const placeFramedCaption = (frame: PaperRect) => {
      const laneLeft = frame.x < columnLeft - 0.01 ? 0 : columnLeft;
      const laneRight = right(frame) > columnRight + 0.01 ? 1 : columnRight;
      const lines: Line[] = [];
      for (const row of rows) {
        if (row.baseline < baseline(anchor) - size * 0.35) continue;
        const previous = lines.at(-1);
        if (
          row.baseline - (previous?.baseline ?? baseline(anchor)) >
          anchor.h * 1.55
        )
          break;
        const parts = row.spans.filter(
          (span) =>
            span.x >= laneLeft &&
            right(span) <= laneRight &&
            Math.abs(baseline(span) - row.baseline) <= size * 0.4,
        );
        const line = rowLines(
          parts,
          row.baseline,
          Math.max(0.014, size * 1.65),
        ).find((item) => Math.abs(item.x - anchor.x) < 0.018);
        if (!line) continue;
        if (
          previous &&
          (isPaperFigureCaption(line.text) ||
            Math.abs(line.size - anchor.h) > anchor.h * 0.15)
        )
          break;
        if (!previous && !isPaperFigureCaption(line.text)) break;
        lines.push(line);
        parts
          .filter(
            (part) => part.x >= line.x && right(part) <= right(line) + 0.001,
          )
          .forEach((part) => excluded.add(part));
      }
      if (lines.length) {
        excludeFrame(frame);
        captions.push(passageFromLines(lines, page));
      }
    };
    if (
      right(anchor) > columnRight ||
      (frame &&
        (frame.x < columnLeft - 0.01 || right(frame) > columnRight + 0.01))
    ) {
      if (frame) placeFramedCaption(frame);
      continue;
    }
    const parts = [anchor];
    for (const span of spans
      .filter(
        (item) =>
          item.x > anchor.x &&
          right(item) <= columnRight &&
          Math.abs(baseline(item) - baseline(anchor)) <= size * 0.27,
      )
      .sort((a, b) => a.x - b.x)) {
      if (span.x - right(parts.at(-1)!) > size * 0.65) break;
      parts.push(span);
    }
    const [caption] = rowLines(parts, baseline(anchor), size * 0.65);
    const captionParts = new Set(parts);
    const nearbyRows = rows
      .filter((row) => row.baseline <= caption.baseline + size * 0.75)
      .map((row) => ({
        base: row.baseline,
        spans: row.spans.filter(
          (span) =>
            !captionParts.has(span) &&
            !excluded.has(span) &&
            (!frame || !overlapsPaperFigure(span, [frame])) &&
            span.h >= size * 0.8 &&
            span.x >= columnLeft &&
            right(span) <= columnRight,
        ),
      }))
      .filter((row) => row.spans.length);

    const captionsBefore = captions.length;
    for (const figureOnRight of [true, false]) {
      const beside: PaperTextSpan[] = [];
      let top = caption.baseline + size * 0.75;
      let lines = 0;
      for (const row of nearbyRows.toReversed()) {
        if (
          top - row.base > size * 1.6 ||
          !row.spans.every((span) =>
            figureOnRight ? right(span) <= caption.x : span.x >= right(caption),
          )
        )
          break;
        top = row.base;
        beside.push(...row.spans);
        lines++;
      }
      if (lines < 3) continue;

      const area = {
        top,
        bottom: caption.baseline + size * 0.75,
        left: Math.min(...beside.map((span) => span.x)),
        right: Math.max(...beside.map(right)),
      };
      const onFigureSide = (span: PaperTextSpan) =>
        figureOnRight
          ? span.x > area.right + 0.006
          : right(span) < area.left - 0.006;
      for (const span of spans) {
        if (
          span.h < size * 0.8 &&
          span.y >= area.top - size * 1.5 &&
          baseline(span) < caption.baseline &&
          span.x >= columnLeft &&
          right(span) <= columnRight &&
          onFigureSide(span)
        ) {
          excluded.add(span);
          figureRegions.push(span);
        }
      }
      if (frame) excludeFrame(frame);
      parts.forEach((span) => excluded.add(span));
      const captionLines = [caption];
      for (const row of rows) {
        if (row.baseline <= caption.baseline + size * 0.27) continue;
        const previous = captionLines.at(-1)!;
        if (row.baseline - previous.baseline > caption.size * 1.6) break;
        const lane = row.spans.filter(
          (span) => span.x >= columnLeft && right(span) <= columnRight,
        );
        const figureSide = lane.filter(onFigureSide);
        if (!figureSide.length) continue;
        // A wrapped caption continues within the figure's measure. A full
        // body line spanning the figure and its neighbor ends the caption.
        const [next, extra] = rowLines(figureSide, row.baseline, size * 1.65);
        if (
          extra ||
          figureCaptionStart.test(next.text) ||
          Math.abs(next.size - caption.size) > caption.size * 0.09 ||
          next.x < caption.x - 0.009 ||
          right(next) > right(caption) + 0.009 ||
          lane.some(
            (span) =>
              !onFigureSide(span) &&
              (span.x < area.left - 0.006 || right(span) > area.right + 0.006),
          )
        )
          break;
        figureSide.forEach((span) => excluded.add(span));
        captionLines.push(next);
        area.bottom = row.baseline + size * 0.75;
      }
      captions.push(passageFromLines(captionLines, page));
      wraps.push(area);
      break;
    }
    if (frame && captions.length === captionsBefore) placeFramedCaption(frame);
  }
  return {
    prose: spans.filter((span) => !excluded.has(span)),
    captions,
    wraps,
    figureRegions,
  };
}

function readingGroups(
  rows: Row[],
  gutter: number | null,
  size: number,
  wraps: WrappedArea[],
) {
  const gapLimit = Math.max(0.014, size * 1.65);
  if (gutter === null)
    return [
      rows.flatMap((row) => rowLines(row.spans, row.baseline, gapLimit, wraps)),
    ];
  const groups: Line[][] = [];
  let left: Line[] = [];
  let rightSide: Line[] = [];
  let wide: Line[] = [];
  for (const row of rows) {
    const crosses = row.spans.some(
      (span) => span.x < gutter - 0.003 && right(span) > gutter + 0.003,
    );
    const previous = wide.at(-1);
    const leftEdge = Math.min(...row.spans.map((span) => span.x));
    const fullRow = rowLines(row.spans, row.baseline, gapLimit, wraps);
    const centeredHeader =
      row.baseline < 0.25 &&
      fullRow.length === 1 &&
      fullRow[0].x > 0.16 &&
      right(fullRow[0]) < 0.84 &&
      fullRow[0].x < gutter - 0.08 &&
      right(fullRow[0]) > gutter + 0.08;
    const continuesWide =
      previous &&
      row.baseline - previous.baseline <= size * 1.45 &&
      Math.abs(leftEdge - previous.x) < 0.018 &&
      fullRow.length === 1;
    if (crosses || continuesWide || centeredHeader) {
      if (left.length) groups.push(left);
      if (rightSide.length) groups.push(rightSide);
      left = [];
      rightSide = [];
      wide.push(...fullRow);
    } else {
      if (wide.length) groups.push(wide);
      wide = [];
      left.push(
        ...rowLines(
          row.spans.filter((span) => span.x + span.w / 2 < gutter),
          row.baseline,
          gapLimit,
          wraps,
        ),
      );
      rightSide.push(
        ...rowLines(
          row.spans.filter((span) => span.x + span.w / 2 >= gutter),
          row.baseline,
          gapLimit,
          wraps,
        ),
      );
    }
  }
  return [...groups, wide, left, rightSide].filter((group) => group.length > 0);
}

function clipLine(line: Line): PaperRect {
  const x = Math.max(0, line.x);
  const y = Math.max(0, line.y);
  return {
    x,
    y,
    w: Math.min(1, right(line)) - x,
    h: Math.min(1, line.y + line.h) - y,
  };
}

function passageFromLines(lines: Line[], page: number): PaperSelection {
  return {
    page,
    rects: lines.map(clipLine),
    quote: lines
      .map((line) => line.text.trim())
      .join(" ")
      .replace(/\u00ad\s*/g, "")
      .replace(/([a-z])-\s+([a-z])/gi, "$1-$2")
      .replace(/(https?:\/\/\S+\/)\s+(?=[\w-]+\/)/g, "$1")
      .replace(/\s+/g, " ")
      .trim(),
    prefix: "",
    suffix: "",
  };
}

function extractFootnotes(
  spans: PaperTextSpan[],
  rules: PaperRule[],
  gutter: number | null,
  size: number,
  page: number,
) {
  const excluded = new Set<PaperTextSpan>();
  const footnotes: PaperSelection[] = [];
  for (const rule of rules) {
    const width = rule.end - rule.start;
    if (rule.axis !== "horizontal" || rule.at < 0.75 || width > 0.22) continue;
    const columnEnd = gutter !== null && rule.start < gutter ? gutter : 1;
    const candidates = spans.filter(
      (span) =>
        !excluded.has(span) &&
        span.x >= rule.start - 0.012 &&
        right(span) <= columnEnd + 0.002 &&
        span.y >= rule.at - 0.002 &&
        span.y < Math.min(0.94, rule.at + 0.065) &&
        span.h <= size * 0.88,
    );
    const rows = textRows(candidates, size * 0.88);
    const marker = /^(?:[*†‡]|\d{1,2}(?=\s|\p{Lu}))/u;
    let note: Line[] = [];
    for (const row of rows) {
      const lines = rowLines(row.spans, row.baseline, size * 2.15);
      if (lines.length !== 1) break;
      const [line] = lines;
      const beginsNote = marker.test(line.text);
      if (!note.length && (!beginsNote || line.y - rule.at > 0.015)) break;
      const previous = note.at(-1);
      if (previous && line.baseline - previous.baseline > size * 1.6) break;
      if (beginsNote && note.length) {
        footnotes.push(passageFromLines(note, page));
        note = [];
      }
      if (beginsNote)
        line.text = line.text.replace(/^(\d{1,2})(?=\p{Lu})/u, "$1 ");
      note.push(line);
      row.spans.forEach((span) => excluded.add(span));
    }
    if (note.length) footnotes.push(passageFromLines(note, page));
  }
  return { prose: spans.filter((span) => !excluded.has(span)), footnotes };
}

function paragraphBlocks(
  lines: Line[],
  page: number,
  size: number,
  separateDisjoint: boolean,
  wraps: WrappedArea[],
) {
  const pitch = median(
    lines
      .slice(1)
      .map((line, index) => line.baseline - lines[index].baseline)
      .filter((gap) => gap >= size * 0.85 && gap <= size * 1.8),
    size * 1.2,
  );
  const starts = lines.map((line) => line.x).sort((a, b) => a - b);
  const margin = starts[Math.floor(starts.length * 0.2)];
  const rightEdge = Math.max(...lines.map(right));
  const blocks: PaperSelection[] = [];
  let paragraph: Line[] = [];
  const flush = () => {
    if (!paragraph.length) return;
    const passage = passageFromLines(paragraph, page);
    if (passage.quote.replace(/[\s\d\p{P}\p{S}]/gu, "").length >= 2)
      blocks.push(passage);
    paragraph = [];
  };
  for (const line of lines) {
    const previous = paragraph.at(-1);
    if (previous) {
      const gap = line.baseline - previous.baseline;
      const currentWrap = wraps.find((area) =>
        insideWrap(area, line.baseline, line.x, right(line)),
      );
      const previousWrap = wraps.find((area) =>
        insideWrap(area, previous.baseline, previous.x, right(previous)),
      );
      const currentMargin = currentWrap?.left ?? margin;
      const previousMargin = previousWrap?.left ?? margin;
      const previousEdge = previousWrap?.right ?? rightEdge;
      const indent =
        line.x - currentMargin > 0.014 &&
        Math.abs(previous.x - previousMargin) < 0.01 &&
        !/^\((?:[ivxlcdm]+|\d+|[a-z])\)\s/i.test(previous.text);
      const shortEnd =
        previousEdge - right(previous) >
          Math.max(0.047, (previousEdge - previousMargin) * 0.15) &&
        /[.!?。！？][”"')\]]?$/.test(previous.text.trim()) &&
        /^\p{Lu}/u.test(line.text.trim()) &&
        Math.abs(line.x - currentMargin) < 0.014;
      const fontChange = Math.abs(line.size - previous.size) > Math.max(size, Math.min(line.size, previous.size)) * 0.25;
      const linePitch = Math.max(pitch, Math.max(line.size, previous.size) * 1.35);
      const disjoint =
        separateDisjoint &&
        !(currentWrap || previousWrap) &&
        (line.x > right(previous) + 0.012 || previous.x > right(line) + 0.012);
      if (
        gap < size * 0.35 ||
        gap > linePitch * 1.23 ||
        indent ||
        shortEnd ||
        fontChange ||
        disjoint
      )
        flush();
    }
    paragraph.push(line);
  }
  flush();
  return blocks;
}

function joinColumnContinuations(
  blocks: PaperSelection[],
  gutter: number,
  size: number,
) {
  const result: PaperSelection[] = [];
  for (const block of blocks) {
    const previous = result.at(-1);
    const last = previous?.rects.at(-1);
    const first = block.rects[0];
    if (
      previous &&
      last &&
      previous.rects.every((rect) => right(rect) < gutter + 0.006) &&
      block.rects.every((rect) => rect.x > gutter - 0.006) &&
      right(last) >= gutter - 0.035 &&
      first.x < gutter + 0.07 &&
      last.y > 0.72 &&
      first.y < last.y - size * 2 &&
      Math.abs(last.h - first.h) < size * 0.2 &&
      /[,;:–—-]$/.test(previous.quote) &&
      /^\p{Ll}/u.test(block.quote)
    ) {
      const gap = previous.quote.endsWith("-") ? "" : " ";
      result[result.length - 1] = {
        ...previous,
        quote: previous.quote + gap + block.quote,
        rects: [...previous.rects, ...block.rects],
      };
    } else result.push(block);
  }
  return result;
}

export function layoutPaperText(
  spans: PaperTextSpan[],
  page: number,
  geometry: PaperPageGeometry = { rules: [], graphics: [] },
) {
  const usable = spans.filter(
    (span) =>
      span.text.trim() &&
      span.w > 0 &&
      span.h > 0 &&
      span.x < 1 &&
      span.y < 1 &&
      right(span) > 0 &&
      span.y + span.h > 0,
  );
  const size = bodySize(usable);
  const rows = textRows(usable, size);
  const gutter = columnGutter(rows, size);
  const figures = figureLayout(rows, usable, gutter, size, page, geometry);
  const { prose, footnotes } = extractFootnotes(
    figures.prose,
    geometry.rules,
    gutter,
    size,
    page,
  );
  const proseRows = prose.length < usable.length ? textRows(prose, size) : rows;
  const { captions, wraps } = figures;
  const paragraphs = readingGroups(proseRows, gutter, size, wraps).flatMap(
    (group) => paragraphBlocks(group, page, size, gutter === null, wraps),
  );
  const merged =
    gutter === null
      ? paragraphs
      : joinColumnContinuations(paragraphs, gutter, size);
  const noteRects = new Set(footnotes.map((note) => note.rects));
  return {
    paragraphs:
      captions.length || footnotes.length
        ? translationsOnPage(
            [...merged, ...captions, ...footnotes],
            page,
            gutter,
            noteRects,
          )
        : merged,
    gutter,
    footnotes: noteRects,
    figureRegions: figures.figureRegions,
  };
}

export function pagePassages(
  spans: PaperTextSpan[],
  page: number,
): PaperSelection[] {
  return layoutPaperText(spans, page).paragraphs;
}

/** The request size limit must not turn a paragraph into multiple visible blocks. */
export function translationRequests(
  passage: PaperSelection,
  limit = 3800,
): PaperSelection[] {
  const requests: PaperSelection[] = [];
  let remaining = passage.quote;
  while (remaining.length > limit) {
    const window = remaining.slice(0, limit + 1);
    const sentenceEnd = [...window.matchAll(/[.!?。！？]\s/g)].at(-1)?.index;
    let end =
      sentenceEnd !== undefined && sentenceEnd > limit / 2
        ? sentenceEnd + 1
        : window.lastIndexOf(" ");
    if (end <= 0) end = limit;
    if (/^[\uDC00-\uDFFF]$/.test(remaining[end])) end--;
    requests.push({ ...passage, quote: remaining.slice(0, end).trimEnd() });
    remaining = remaining.slice(end).trimStart();
  }
  if (remaining) requests.push({ ...passage, quote: remaining });
  return requests;
}

/** Keep the backend's stored translations intact, while presenting this page
 * in column reading order rather than creation time or interleaved Y order. */
export function translationsOnPage<
  T extends Pick<PaperTranslation, "page" | "rects">,
>(
  translations: T[],
  page: number,
  gutter: number | null = 0.5,
  footnotes: ReadonlySet<PaperRect[]> = new Set(),
): T[] {
  const items = translations.filter((t) => t.page === page);
  const box = (t: T) => {
    const [first] = sourceColumns(t.rects, gutter);
    const bounds = sourceBounds(first);
    return bounds
      ? { x: bounds.left, right: bounds.right, y: bounds.top }
      : { x: 0, right: 1, y: 1 };
  };
  const ordered = [...items].sort(
    (a, b) => box(a).y - box(b).y || box(a).x - box(b).x,
  );
  if (gutter === null) return ordered;
  const result: T[] = [];
  let band: T[] = [];
  const flush = () => {
    result.push(
      ...band.filter(
        (t) => !footnotes.has(t.rects) && box(t).x + box(t).right < 2 * gutter,
      ),
      ...band.filter(
        (t) => !footnotes.has(t.rects) && box(t).x + box(t).right >= 2 * gutter,
      ),
      ...band.filter((t) => footnotes.has(t.rects)),
    );
    band = [];
  };
  for (const item of ordered) {
    const bounds = box(item);
    if (bounds.x < gutter - 0.02 && bounds.right > gutter + 0.02) {
      flush();
      result.push(item);
    } else band.push(item);
  }
  flush();
  return result;
}
