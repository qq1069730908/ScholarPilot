import { describe, expect, it } from "vitest";
import type { PaperTextSpan } from "./paper-layout";
import type { PaperRule } from "./paper-page-geometry";
import {
  extractPaperTables,
  tableContains,
  tableTranslationBlocks,
} from "./paper-tables";

const span = (
  text: string,
  x: number,
  y: number,
  w = 0.07,
  h = 0.009,
): PaperTextSpan => ({ text, x, y, w, h });

const rules = (ys: number[], xs: number[]): PaperRule[] => [
  ...ys.map((at): PaperRule => ({
    axis: "horizontal",
    at,
    start: 0.1,
    end: 0.9,
  })),
  ...xs.map((at): PaperRule => ({
    axis: "vertical",
    at,
    start: ys[0],
    end: ys.at(-1)!,
  })),
];

describe("PDF table translation", () => {
  it("restores a split header and blank cells, while keeping the caption and prose separate", () => {
    const prose = span(
      "The next paragraph starts below the caption.",
      0.17,
      0.22,
      0.5,
      0.013,
    );
    const { tables, prose: remaining } = extractPaperTables(
      [
        span("Prediction", 0.4, 0.09),
        span("Algorithm", 0.19, 0.1),
        span("augmentation", 0.4, 0.1),
        span("Notes", 0.62, 0.1),
        span("Model A", 0.19, 0.116),
        span("Weak", 0.4, 0.116),
        span("Model B", 0.19, 0.126),
        span("Weak", 0.4, 0.126),
        span("Uses EMA", 0.62, 0.126),
        span("Model C", 0.19, 0.136),
        span("Strong", 0.4, 0.136),
        span("95% CI", 0.62, 0.136),
        span("Table 1: A comparison of approaches.", 0.17, 0.16, 0.64, 0.013),
        prose,
      ],
      5,
    );
    expect(tables).toHaveLength(1);
    const [table] = tables;
    expect(
      table.rows.map((row) => row.map((cell) => cell?.text ?? "")),
    ).toEqual([
      ["Algorithm", "Prediction augmentation", "Notes"],
      ["Model A", "Weak", ""],
      ["Model B", "Weak", "Uses EMA"],
      ["Model C", "Strong", "95% CI"],
    ]);
    expect(remaining).toEqual([prose]);
    expect(tableContains(table, table.caption.rects[0])).toBe(true);
    expect(tableContains(table, prose)).toBe(false);
    const requests = tableTranslationBlocks(table).map(({ quote }) => quote);
    expect(requests.filter((quote) => quote === "Weak")).toHaveLength(1);
    expect(requests).not.toContain("Model B");
    expect(requests.at(-1)).toBe("Table 1: A comparison of approaches.");
  });

  it("keeps an ordinary two-column passage with a table reference in the text pipeline", () => {
    const spans = Array.from({ length: 4 }, (_, index) => [
      span(
        index === 0
          ? "Table 1 shows that the experiment succeeded."
          : "The following lines are ordinary body text.",
        0.1,
        0.1 + index * 0.014,
        0.36,
      ),
      span(
        "These are consecutive lines in the right column.",
        0.53,
        0.1 + index * 0.014,
        0.36,
      ),
    ]).flat();
    expect(extractPaperTables(spans, 1)).toEqual({ tables: [], prose: spans });
  });

  it("recovers grouped headers and fourteen columns of scores from a ruled table", () => {
    const centers = [
      0.277, 0.321, 0.365, 0.409, 0.453, 0.497, 0.553, 0.597, 0.641, 0.697,
      0.741, 0.785, 0.829,
    ];
    const body = [0.15, 0.163].flatMap((y, row) => [
      span(`Model ${row + 1}`, 0.11, y, 0.105),
      ...centers.map((x, column) =>
        span(`${row + column + 10}.0`, x - 0.011, y, 0.022),
      ),
    ]);
    const prose = span("The next section begins here.", 0.1, 0.239, 0.36);
    const result = extractPaperTables(
      [
        span("Model", 0.11, 0.113),
        span("Dataset-A", 0.345, 0.102, 0.08),
        span("Dataset-B", 0.56, 0.102, 0.08),
        span("Dataset-C", 0.732, 0.102, 0.08),
        ...centers.map((x, index) =>
          span(index === 11 ? "subj." : "AVG", x - 0.012, 0.119, 0.024),
        ),
        span("Classic-RAG", 0.45, 0.134, 0.1),
        ...body,
        span("Table 2: Test results by model and dataset.", 0.21, 0.194, 0.61),
        prose,
      ],
      6,
      rules([0.1, 0.132, 0.146, 0.18], [0.25, 0.525, 0.67]),
    );
    const [table] = result.tables;
    expect(result.prose).toEqual([prose]);
    expect(table.headerRows).toBe(2);
    expect(
      table.rows[0]
        .filter(Boolean)
        .map((cell) => [cell?.text, cell?.rowSpan, cell?.colSpan]),
    ).toEqual([
      ["Model", 2, undefined],
      ["Dataset-A", undefined, 6],
      ["Dataset-B", undefined, 3],
      ["Dataset-C", undefined, 4],
    ]);
    expect(table.rows[2][0]).toMatchObject({
      text: "Classic-RAG",
      colSpan: 14,
    });
    expect(table.rows[3]).toHaveLength(14);
    expect(table.rows[1][12]?.text).toBe("subj.");
    expect(table.rows[4][13]?.text).toBe("23.0");
    expect(tableTranslationBlocks(table).map(({ quote }) => quote)).toEqual([
      "Model",
      "AVG",
      "Table 2: Test results by model and dataset.",
    ]);
  });

  it("keeps row-spanning symbols and inequalities in their original columns", () => {
    const data = [0.134, 0.149, 0.164].flatMap((y, row) => [
      span(`Method ${row + 1}`, 0.11, y, 0.12),
      ...(row
        ? [span("≥", 0.464, y, 0.012), span("2", 0.48, y, 0.01)]
        : [span("1", 0.471, y, 0.01)]),
      span("4.1", 0.59, y, 0.02),
      span("9.2", 0.75, y, 0.02),
    ]);
    const glyph = span("!", 0.345, 0.149, 0.012);
    const {
      tables: [table],
    } = extractPaperTables(
      [
        span("Method", 0.11, 0.108),
        span("Neural", 0.32, 0.108),
        span("Interactions", 0.44, 0.108, 0.09),
        span("Recall", 0.57, 0.108),
        span("AVG", 0.74, 0.108),
        ...data,
        glyph,
        span("Table 3: Results of different methods.", 0.17, 0.192, 0.64),
      ],
      6,
      rules([0.1, 0.124, 0.18], [0.29, 0.41, 0.55, 0.69]),
      () => "source-glyph",
    );
    expect(table.rows[1][1]).toMatchObject({
      rowSpan: 3,
      sourceGlyph: "source-glyph",
    });
    expect(table.rows[2][1]).toBeNull();
    expect(table.rows[2].map((cell) => cell?.text ?? "")).toEqual([
      "Method 2",
      "",
      "≥ 2",
      "4.1",
      "9.2",
    ]);
  });
});
