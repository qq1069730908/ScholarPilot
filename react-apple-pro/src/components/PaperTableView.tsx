import type { PaperRect } from "../contracts/paper";
import { cellTranslationKey, type PaperTable } from "../core/paper-tables";

export function PaperTableView({
  table,
  values,
  locatedRects,
  onLocate,
}: {
  table: PaperTable;
  values: ReadonlyMap<string, string>;
  locatedRects?: PaperRect[];
  onLocate: (item: { page: number; rects: PaperRect[] }) => void;
}) {
  const headerRows = table.headerRows ?? 1;
  const covered = table.rows.map(() => new Set<number>());
  table.rows.forEach((row, rowIndex) =>
    row.forEach((cell, column) => {
      if (!cell) return;
      for (let y = rowIndex; y < rowIndex + (cell.rowSpan ?? 1); y++) {
        for (let x = column; x < column + (cell.colSpan ?? 1); x++) {
          if (y !== rowIndex || x !== column) covered[y].add(x);
        }
      }
    }),
  );
  const renderRow = (rowIndex: number) => (
    <tr key={rowIndex}>
      {table.rows[rowIndex].map((cell, column) => {
        if (covered[rowIndex].has(column)) return null;
        const key = cellTranslationKey(table, rowIndex, column);
        const value = (key && values.get(key)) || cell?.text;
        const isHeader = rowIndex < headerRows;
        const Cell = isHeader || cell?.groupLabel ? "th" : "td";
        return (
          <Cell
            key={column}
            scope={
              isHeader
                ? (cell?.colSpan ?? 1) > 1
                  ? "colgroup"
                  : "col"
                : undefined
            }
            rowSpan={cell?.rowSpan}
            colSpan={cell?.colSpan}
            className={
              cell && locatedRects === cell.rects ? "is-located" : undefined
            }
            data-first-column={column === 0 || undefined}
            data-column-group={
              (column > 0 && table.rows[0][column]?.groupLabel) || undefined
            }
            data-table-symbol={cell?.sourceGlyph ? true : undefined}
            onMouseUp={(event) => {
              if (cell && event.button === 0)
                onLocate({ page: table.page, rects: cell.rects });
            }}
          >
            {cell?.sourceGlyph ? (
              <img src={cell.sourceGlyph} alt="原文符号" />
            ) : (
              value
            )}
          </Cell>
        );
      })}
    </tr>
  );
  return (
    <div className="reader-table-scroll" tabIndex={0} aria-label="论文表格">
      <table
        className="reader-translation-table"
        data-dense={table.rows[0].length >= 8 || undefined}
      >
        <thead>
          {table.rows.slice(0, headerRows).map((_, index) => renderRow(index))}
        </thead>
        <tbody>
          {table.rows
            .slice(headerRows)
            .map((_, index) => renderRow(index + headerRows))}
        </tbody>
      </table>
    </div>
  );
}
