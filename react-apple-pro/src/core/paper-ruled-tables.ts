import type { PaperRect } from "../contracts/paper";
import type { PaperTextSpan } from "./paper-layout";
import type { PaperRule } from "./paper-page-geometry";
import type { PaperTableCell } from "./paper-tables";

const centerX = (span: PaperRect) => span.x + span.w / 2;
const centerY = (span: PaperRect) => span.y + span.h / 2;
const baseline = (span: PaperRect) => span.y + span.h;
const number = /^\s*[-+−]?\d+(?:\.\d+)?\s*$/;
const sameEdge = (a: PaperRule, b: PaperRule) =>
  Math.abs(a.start - b.start) < 0.005 && Math.abs(a.end - b.end) < 0.005;

type TextRow = { y: number; spans: PaperTextSpan[] };

function groupByBaseline(spans: PaperTextSpan[]) {
  const rows: TextRow[] = [];
  for (const span of [...spans].sort((a, b) => baseline(a) - baseline(b))) {
    const row = rows.at(-1);
    if (row && baseline(span) - row.y <= 0.0026) row.spans.push(span);
    else rows.push({ y: baseline(span), spans: [span] });
  }
  return rows;
}

function cluster(values: number[], tolerance: number) {
  const groups: { at: number; count: number }[] = [];
  for (const value of [...values].sort((a, b) => a - b)) {
    const group = groups.at(-1);
    if (group && value - group.at <= tolerance) {
      group.at = (group.at * group.count + value) / ++group.count;
    } else groups.push({ at: value, count: 1 });
  }
  return groups;
}

function makeCell(
  spans: PaperTextSpan[],
  options: Partial<PaperTableCell> = {},
): PaperTableCell | null {
  if (!spans.length) return null;
  const lines = groupByBaseline(spans).map(({ spans: line }) => {
    let text = "";
    let end = 0;
    for (const span of line.sort((a, b) => a.x - b.x)) {
      const space =
        text &&
        (span.x - end > 0.0015 || /\s$/.test(text) || /^\s/.test(span.text));
      text = text.trimEnd() + (space ? " " : "") + span.text.trimStart();
      end = span.x + span.w;
    }
    return text.trim();
  });
  return {
    text: lines.join(" "),
    rects: spans.map(({ x, y, w, h }) => ({ x, y, w, h })),
    ...options,
  };
}

function buildGrid(
  spans: PaperTextSpan[],
  horizontals: number[],
  divisions: number[],
) {
  const byRow = groupByBaseline(spans);
  const numericRows = byRow.filter(
    (row) => row.spans.filter((span) => number.test(span.text)).length >= 2,
  );
  if (numericRows.length < 2) return null;
  // Rules separate the major column groups. Repeated numeric centers split
  // each group into subcolumns without assuming that values are left-aligned.
  const columns = divisions.slice(1).flatMap((right, group) => {
    const left = divisions[group];
    const centers = cluster(
      numericRows.flatMap((row) =>
        row.spans
          .filter(
            (span) =>
              number.test(span.text) &&
              centerX(span) > left &&
              centerX(span) < right,
          )
          .map(centerX),
      ),
      0.01,
    )
      .filter(({ count }) => count >= 2)
      .map(({ at }) => at);
    return [
      left,
      ...centers.slice(1).map((x, index) => (centers[index] + x) / 2),
    ].map((x) => ({ x, group }));
  });
  const total = columns.length;
  if (total < 3 || total > 40) return null;
  const columnAt = (x: number) =>
    columns.findLastIndex((column) => x >= column.x);
  const cellRow = (items: PaperTextSpan[]) =>
    columns.map((_, index) =>
      makeCell(items.filter((span) => columnAt(centerX(span)) === index)),
    );
  const rows: (PaperTableCell | null)[][] = [];
  let headerRows = 0;
  for (const [index, bottom] of horizontals.slice(1).entries()) {
    const top = horizontals[index];
    const items = spans.filter(
      (span) => centerY(span) >= top && centerY(span) < bottom,
    );
    if (!items.length) continue;
    const data = numericRows.filter((row) => row.y > top && row.y <= bottom);
    if (data.length) {
      const rowCells = data.map(() =>
        columns.map<PaperTableCell | null>(() => null),
      );
      for (const [column] of columns.entries()) {
        const parts = items.filter(
          (span) => columnAt(centerX(span)) === column,
        );
        const midpoint = (data[0].y + data.at(-1)!.y) / 2;
        // Merged indicator cells are centered over the data rows within a
        // ruled band. Keep the source glyph instead of trusting its PDF code.
        if (
          data.length > 1 &&
          parts.length === 1 &&
          /^[!%✓✔✗✘×]$/.test(parts[0].text.trim()) &&
          Math.abs(baseline(parts[0]) - midpoint) < 0.002
        ) {
          rowCells[0][column] = makeCell(parts, { rowSpan: data.length });
          continue;
        }
        const assigned: PaperTextSpan[][] = data.map(() => []);
        for (const part of parts) {
          const target = data.reduce(
            (closest, row, i) =>
              Math.abs(row.y - baseline(part)) <
              Math.abs(data[closest].y - baseline(part))
                ? i
                : closest,
            0,
          );
          assigned[target].push(part);
        }
        assigned.forEach((part, i) => {
          rowCells[i][column] = makeCell(part);
        });
      }
      rows.push(...rowCells);
      continue;
    }

    if (rows.length) {
      // A single centered label between rules is a section across all columns.
      const [row, extra] = groupByBaseline(items);
      const textCenter =
        (Math.min(...items.map((s) => s.x)) +
          Math.max(...items.map((s) => s.x + s.w))) /
        2;
      if (
        extra ||
        Math.abs(textCenter - (divisions[0] + divisions.at(-1)!) / 2) > 0.04
      )
        return null;
      rows.push([
        makeCell(row.spans, { colSpan: total, groupLabel: true }),
        ...columns.slice(1).map(() => null),
      ]);
      continue;
    }

    const lowerY = Math.max(...items.map(baseline));
    const upper = items.filter(
      (span) => lowerY - baseline(span) > span.h * 0.75,
    );
    const lower = cellRow(items.filter((span) => !upper.includes(span)));
    if (lower.filter(Boolean).length < total / 2) return null;
    if (upper.length) {
      const upperRow = columns.map<PaperTableCell | null>(() => null);
      for (const [group, right] of divisions.slice(1).entries()) {
        const left = divisions[group];
        const first = columns.findIndex((column) => column.group === group);
        const length = columns.filter(
          (column) => column.group === group,
        ).length;
        const labels = upper.filter(
          (span) => centerX(span) >= left && centerX(span) < right,
        );
        if (labels.length) {
          upperRow[first] = makeCell(labels, {
            colSpan: length,
            groupLabel: true,
          });
        } else if (length === 1 && lower[first]) {
          upperRow[first] = { ...lower[first], rowSpan: 2 };
          lower[first] = null;
        } else return null;
      }
      rows.push(upperRow);
    }
    rows.push(lower);
    headerRows = rows.length;
  }
  if (!headerRows || rows.length - headerRows < 2) return null;
  return { rows, headerRows };
}

/** Recover a ruled numeric table near a caption. Text-only tables use the
 * existing repeated-column detector when the rules do not establish a grid. */
export function ruledPaperTable(
  spans: PaperTextSpan[],
  rules: PaperRule[],
  caption: PaperRect,
  otherCaptions: PaperRect[],
) {
  const horizontal = rules.filter(
    (rule) => rule.axis === "horizontal" && rule.end - rule.start >= 0.12,
  );
  const distance = (rule: PaperRule) =>
    Math.max(caption.y - rule.at, rule.at - baseline(caption), 0);
  const nearby = horizontal
    .filter(
      (rule) =>
        centerX(caption) > rule.start &&
        centerX(caption) < rule.end &&
        caption.w <= (rule.end - rule.start) * 1.12 &&
        distance(rule) <= 0.045 &&
        (rule.at < caption.y || rule.at > baseline(caption)),
    )
    .sort((a, b) => distance(a) - distance(b));
  for (const anchor of nearby) {
    const above = anchor.at < caption.y;
    const crossesCaption = (y: number) =>
      otherCaptions.some(
        (box) =>
          centerX(box) > anchor.start &&
          centerX(box) < anchor.end &&
          centerY(box) > Math.min(y, anchor.at) &&
          centerY(box) < Math.max(y, anchor.at),
      );
    const heights = cluster(
      horizontal
        .filter(
          (rule) =>
            sameEdge(rule, anchor) &&
            !crossesCaption(rule.at) &&
            (above ? rule.at < caption.y : rule.at > baseline(caption)),
        )
        .map((rule) => rule.at),
      0.0026,
    ).map(({ at }) => at);
    if (heights.length < 2) continue;
    const top = heights[0],
      bottom = heights.at(-1)!;
    const vertical = cluster(
      rules
        .filter(
          (rule) =>
            rule.axis === "vertical" &&
            rule.at > anchor.start + 0.005 &&
            rule.at < anchor.end - 0.005 &&
            Math.min(rule.end, bottom) - Math.max(rule.start, top) > 0.012,
        )
        .map((rule) => rule.at),
      0.003,
    ).map(({ at }) => at);
    if (!vertical.length) continue;
    const included = spans.filter(
      (span) =>
        centerX(span) > anchor.start &&
        centerX(span) < anchor.end &&
        centerY(span) >= top &&
        centerY(span) < bottom,
    );
    const grid = buildGrid(included, heights, [
      anchor.start,
      ...vertical,
      anchor.end,
    ]);
    if (grid)
      return {
        ...grid,
        included,
        box: {
          x: anchor.start,
          y: top,
          w: anchor.end - anchor.start,
          h: bottom - top,
        },
      };
  }
  return null;
}
