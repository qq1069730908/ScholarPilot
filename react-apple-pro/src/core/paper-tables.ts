import type {
  PaperRect,
  PaperSelection,
  PaperTranslation,
} from "../contracts/paper";
import type { PaperTextSpan } from "./paper-layout";
import type { PaperRule } from "./paper-page-geometry";
import { ruledPaperTable } from "./paper-ruled-tables";

export type PaperTableCell = {
  text: string;
  rects: PaperRect[];
  rowSpan?: number;
  colSpan?: number;
  groupLabel?: boolean;
  sourceGlyph?: string;
};
type Row = {
  top: number;
  height: number;
  spans: PaperTextSpan[];
  cells: PaperTextSpan[];
};

export type PaperTable = {
  id: string;
  page: number;
  rects: PaperRect[];
  rows: (PaperTableCell | null)[][];
  headerRows?: number;
  caption: PaperSelection;
};

const captionStart =
  /^(?:table\s+[a-z]?\d+(?:[.-]\d+)*|table\s+[ivxlcdm]+|表\s*\d+)\s*(?:[:：.]|$)/i;
export const isPaperTableCaption = (text: string) =>
  captionStart.test(text.trim());
export const translationKey = (text: string) =>
  text.trim().replace(/\s+/g, " ");

function bounds(rects: PaperRect[]): PaperRect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    w: Math.max(...rects.map((r) => r.x + r.w)) - x,
    h: Math.max(...rects.map((r) => r.y + r.h)) - y,
  };
}

function within(span: PaperRect, box: PaperRect) {
  return (
    span.x >= box.x - 0.002 &&
    span.x + span.w <= box.x + box.w + 0.002 &&
    span.y >= box.y - 0.002 &&
    span.y + span.h <= box.y + box.h + 0.002
  );
}

function joinText(before: string, after: string, space = true) {
  return `${before.trimEnd()}${space && !/^[,.;:)-]/.test(after.trimStart()) ? " " : ""}${after.trimStart()}`;
}

function collectRows(spans: PaperTextSpan[]): Row[] {
  const rows: Row[] = [];
  for (const span of [...spans].sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1);
    if (row && span.y - row.top < Math.min(row.height, span.h) * 0.48) {
      row.spans.push(span);
    } else {
      rows.push({ top: span.y, height: span.h, spans: [span], cells: [] });
    }
  }
  for (const row of rows) {
    row.spans.sort((a, b) => a.x - b.x);
    for (const span of row.spans) {
      const previous = row.cells.at(-1);
      const gap = previous ? span.x - previous.x - previous.w : Infinity;
      if (previous && gap < 0.008) {
        Object.assign(previous, bounds([previous, span]), {
          text: joinText(
            previous.text,
            span.text,
            gap > 0.0015 || /\s$/.test(previous.text) || /^\s/.test(span.text),
          ),
        });
      } else row.cells.push({ ...span });
    }
  }
  return rows;
}

function columnStarts(rows: PaperTextSpan[][]) {
  const starts: { x: number; count: number }[] = [];
  for (const row of rows) {
    for (const cell of row) {
      const start = starts.find((entry) => Math.abs(entry.x - cell.x) < 0.012);
      if (start) start.count++;
      else starts.push({ x: cell.x, count: 1 });
    }
  }
  return starts
    .filter(({ count }) => count >= 2)
    .map(({ x }) => x)
    .sort((a, b) => a - b);
}

/** Detect captioned tables whose text layer exposes a repeated column grid.
 * If the geometry is ambiguous, leave the spans in the prose pipeline. */
export function extractPaperTables(
  spans: PaperTextSpan[],
  page: number,
  rules: PaperRule[] = [],
  captureGlyph?: (rect: PaperRect) => string | undefined,
) {
  const rows = collectRows(
    spans.filter((s) => s.text.trim() && s.h > 0 && s.w > 0),
  );
  const consumed = new Set<PaperTextSpan>();
  const tables: PaperTable[] = [];
  const captionAnchors = rows.flatMap((row) =>
    row.cells.filter((cell) => isPaperTableCaption(cell.text)),
  );
  for (const [index, row] of rows.entries()) {
    const first = row.cells.find((cell) => captionStart.test(cell.text.trim()));
    if (!first) continue;
    const captionLines = [first];
    let after = index + 1;
    while (after < rows.length) {
      const next = rows[after].cells.find(
        (cell) => Math.abs(cell.x - first.x) < 0.018,
      );
      const previous = captionLines.at(-1)!;
      if (
        !next ||
        next.y - previous.y > first.h * 1.6 ||
        Math.abs(next.h - first.h) > first.h * 0.3 ||
        next.w < first.w * 0.55 ||
        captionStart.test(next.text)
      )
        break;
      captionLines.push(next);
      after++;
    }
    const captionBox = bounds(captionLines);
    const caption = {
      page,
      rects: captionLines.map((line) => bounds([line])),
      quote: captionLines.map((line) => line.text.trim()).join(" "),
      prefix: "",
      suffix: "",
    };
    const ruled =
      rules.length > 0 &&
      ruledPaperTable(
        spans,
        rules,
        captionBox,
        captionAnchors.filter((anchor) => anchor !== first),
      );
    if (ruled && !ruled.included.some((span) => consumed.has(span))) {
      for (const span of ruled.included) consumed.add(span);
      for (const span of spans)
        if (captionLines.some((line) => within(span, line))) consumed.add(span);
      if (captureGlyph) {
        for (const cell of ruled.rows.flat()) {
          if (cell && cell.rects.length === 1 && /^[!%]$/.test(cell.text))
            cell.sourceGlyph = captureGlyph(cell.rects[0]);
        }
      }
      tables.push({
        id: `table-${page}-${index}`,
        page,
        rects: [ruled.box],
        rows: ruled.rows,
        headerRows: ruled.headerRows,
        caption,
      });
      continue;
    }
    // A narrow caption may belong to a table in one column of a two-column paper.
    const left = captionBox.w < 0.43 && first.x > 0.48 ? 0.48 : first.x - 0.035;
    const right =
      captionBox.w < 0.43 && first.x < 0.35
        ? 0.53
        : Math.max(0.9, captionBox.x + captionBox.w + 0.035);
    const scan = (start: number, direction: -1 | 1, edge: number) => {
      const band: { row: Row; cells: PaperTextSpan[] }[] = [];
      for (let i = start; i >= 0 && i < rows.length; i += direction) {
        const candidate = rows[i];
        const cells = candidate.cells.filter(
          (cell) => cell.x >= left && cell.x + cell.w <= right,
        );
        const gap =
          direction === -1
            ? edge - candidate.top - candidate.height
            : candidate.top - edge;
        const following = rows[i + 1];
        const headerFragment =
          cells.length === 1 &&
          (direction === -1 ? band.length >= 3 : band.length === 0) &&
          following &&
          following.top - candidate.top <= candidate.height * 1.4 &&
          following.cells.some((cell) => Math.abs(cell.x - cells[0].x) < 0.012);
        if (
          (cells.length < 2 && !headerFragment) ||
          gap > (band.length ? candidate.height * 1.6 : 0.04) ||
          cells.some((cell) => captionStart.test(cell.text))
        )
          break;
        band.push({ row: candidate, cells });
        edge =
          direction === -1 ? candidate.top : candidate.top + candidate.height;
        if (headerFragment && direction === -1) break;
      }
      return band.sort((a, b) => a.row.top - b.row.top);
    };
    const candidates = [
      scan(index - 1, -1, first.y),
      scan(after, 1, captionBox.y + captionBox.h),
    ].filter((band) => band.length >= 3);
    const band = candidates.sort((a, b) => b.length - a.length)[0];
    if (!band) continue;
    const columns = columnStarts(band.map((entry) => entry.cells));
    if (columns.length < 2 || columns.length > 12) continue;
    if (
      columns.length === 2 &&
      !band.some(({ cells }) => cells.every((cell) => cell.text.length < 36))
    )
      continue;
    const grid: (PaperTableCell | null)[][] = [];
    for (const { cells } of band) {
      const values: (PaperTableCell | null)[] = columns.map(() => null);
      for (const cell of cells) {
        const column = columns.findIndex((x) => Math.abs(cell.x - x) < 0.012);
        if (column < 0 || values[column]) break;
        values[column] = { text: cell.text.trim(), rects: [bounds([cell])] };
      }
      // Keep irregular blocks as prose if a cell could not be assigned safely.
      if (values.filter(Boolean).length !== cells.length) break;
      grid.push(values);
    }
    if (grid.length !== band.length) continue;
    const tableBox = bounds(band.flatMap(({ cells }) => cells));
    const tableSpans = spans.filter(
      (span) => within(span, tableBox) || within(span, captionBox),
    );
    if (tableSpans.some((span) => consumed.has(span))) continue;
    for (const span of tableSpans) consumed.add(span);
    // A split header starts with the upper halves of only some column labels.
    const headerLineGap = band[1].row.top - band[0].row.top;
    if (
      grid[0].some((cell) => !cell) &&
      grid[1].every(Boolean) &&
      headerLineGap <= band[0].row.height * 1.4 &&
      band[2].row.top - band[1].row.top > headerLineGap * 1.35
    ) {
      const upper = grid.shift()!;
      grid[0] = grid[0].map((cell, col) => {
        const prefix = upper[col];
        return prefix && cell
          ? {
              text: joinText(prefix.text, cell.text),
              rects: [...prefix.rects, ...cell.rects],
            }
          : cell;
      });
    }
    tables.push({
      id: `table-${page}-${index}`,
      page,
      rects: [tableBox],
      rows: grid,
      caption,
    });
  }
  return { tables, prose: spans.filter((span) => !consumed.has(span)) };
}

export function tableTranslationBlocks(table: PaperTable): PaperSelection[] {
  const cells = new Map<string, PaperSelection>();
  table.rows.forEach((row, rowIndex) =>
    row.forEach((cell, column) => {
      const quote = cellTranslationKey(table, rowIndex, column);
      if (cell && quote && !cells.has(quote)) {
        cells.set(quote, {
          page: table.page,
          rects: cell.rects,
          quote,
          prefix: "",
          suffix: "",
        });
      }
    }),
  );
  return [...cells.values(), table.caption];
}

export function cellTranslationKey(
  table: PaperTable,
  row: number,
  column: number,
) {
  const cell = table.rows[row][column];
  if (!cell || cell.groupLabel || !/[a-z]{2}/i.test(cell.text))
    return undefined;
  // Keep short metric abbreviations where the table does not expand them.
  if (row < (table.headerRows ?? 1) && /^[a-z]{2,5}\.$/i.test(cell.text))
    return undefined;
  // Labels used to identify methods and datasets should stay searchable by name.
  if (
    row >= (table.headerRows ?? 1) &&
    column === 0 &&
    /^(?:algorithm|method|model|dataset)s?$/i.test(table.rows[0][0]?.text || "")
  ) {
    return undefined;
  }
  return translationKey(cell.text);
}

export function tableContains(table: PaperTable, rect: PaperRect) {
  return [...table.rects, ...table.caption.rects].some((region) => {
    const x = rect.x + rect.w / 2;
    const y = rect.y + rect.h / 2;
    return (
      x >= region.x - 0.01 &&
      x <= region.x + region.w + 0.01 &&
      y >= region.y - 0.007 &&
      y <= region.y + region.h + 0.007
    );
  });
}

export function tableTranslations(records: PaperTranslation[]) {
  return new Map(
    records
      .filter(({ target_language }) =>
        ["zh-CN", "zh-Hans", "简体中文", "中文"].includes(target_language),
      )
      .filter(({ quote, text }) => {
        const numbers = (value: string) =>
          value.match(/[-+]?\d+(?:\.\d+)?/g)?.join(" ") || "";
        return numbers(quote) === numbers(text);
      })
      .map(({ quote, text }) => [translationKey(quote), text]),
  );
}
