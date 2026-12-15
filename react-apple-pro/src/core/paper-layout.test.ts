import { describe, expect, it } from "vitest";
import {
  layoutPaperText,
  overlapsPaperFigure,
  pagePassages,
  translationRequests,
  translationsOnPage,
  type PaperTextSpan,
} from "./paper-layout";
import type { PaperTranslation } from "../contracts/paper";
import type { PaperRule } from "./paper-page-geometry";

const span = (text: string, x: number, y: number, w = 0.36): PaperTextSpan => ({
  text,
  x,
  y,
  w,
  h: 0.02,
});

describe("paper reading order", () => {
  it("clips source rectangles to the page and excludes invisible text", () => {
    const blocks = pagePassages(
      [span("Visible edge", -0.01, 0.1), span("Outside page", 1.1, 0.2)],
      1,
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0].quote).toBe("Visible edge");
    expect(blocks[0].rects[0].x).toBe(0);
    expect(
      blocks[0].rects.every(
        (r) => r.x >= 0 && r.y >= 0 && r.x + r.w <= 1 && r.y + r.h <= 1,
      ),
    ).toBe(true);
  });
  it("reads both columns in full between full-width titles and captions", () => {
    const spans = [span("Full width heading", 0.1, 0.05, 0.8)];
    for (let i = 0; i < 4; i++)
      spans.push(
        span(`Left ${i}`, 0.1, 0.15 + i * 0.025),
        span(`Right ${i}`, 0.55, 0.15 + i * 0.025),
      );
    spans.push(span("Figure caption across columns", 0.1, 0.4, 0.8));
    for (let i = 0; i < 4; i++)
      spans.push(
        span(`Lower left ${i}`, 0.1, 0.55 + i * 0.025),
        span(`Lower right ${i}`, 0.55, 0.55 + i * 0.025),
      );
    const blocks = pagePassages(spans, 2);
    expect(blocks.map((b) => b.quote)).toEqual([
      "Full width heading",
      "Left 0 Left 1 Left 2 Left 3",
      "Right 0 Right 1 Right 2 Right 3",
      "Figure caption across columns",
      "Lower left 0 Lower left 1 Lower left 2 Lower left 3",
      "Lower right 0 Lower right 1 Lower right 2 Lower right 3",
    ]);
    expect(blocks.every((b) => b.page === 2 && b.rects.length > 0)).toBe(true);
  });
  it("joins hyphenated line breaks without changing technical terms and retains long passages", () => {
    expect(
      pagePassages(
        [span("semi-", 0.1, 0.1), span("supervised learning", 0.1, 0.125)],
        1,
      )[0].quote,
    ).toBe("semi-supervised learning");
    const text = "Academic text ".repeat(500).trim();
    const blocks = pagePassages([span(text, 0.1, 0.1, 0.8)], 1);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].quote).toBe(text);
    const requests = translationRequests(blocks[0], 1800);
    expect(requests.every((b) => b.quote.length <= 1800)).toBe(true);
    expect(requests.map((b) => b.quote).join(" ")).toBe(text);
  });
  it("keeps a two-line left-aligned small-caps title with a wide post-colon gap as one block", () => {
    const blocks = pagePassages(
      [
        { text: "Published as a conference paper at ICLR 2024", x: 0.14, y: 0.08, w: 0.25, h: 0.011 },
        { text: "REASONING ON GRAPHS:", x: 0.14, y: 0.13, w: 0.22, h: 0.019 },
        { text: "FAITHFUL AND INTER-", x: 0.395, y: 0.13, w: 0.23, h: 0.019 },
        { text: "PRETABLE LARGE LANGUAGE MODEL REASONING", x: 0.14, y: 0.158, w: 0.44, h: 0.019 },
        { text: "Linhao Luo, Yuan-Fang Li", x: 0.14, y: 0.21, w: 0.2, h: 0.011 },
        { text: "Monash University", x: 0.14, y: 0.224, w: 0.14, h: 0.011 },
      ],
      1,
    );
    expect(blocks.some((b) =>
      b.quote.includes("REASONING ON GRAPHS:") &&
      b.quote.includes("FAITHFUL AND INTER-PRETABLE LARGE LANGUAGE MODEL REASONING"),
    )).toBe(true);
  });
  it("does not join same-baseline columns across a narrow gutter", () => {
    const spans = Array.from({ length: 5 }, (_, i) => [
      span(`Left column line ${i}`, 0.09, 0.12 + i * 0.025, 0.386),
      span(`Right column line ${i}`, 0.502, 0.12 + i * 0.025, 0.383),
    ]).flat();
    const blocks = pagePassages(spans, 2);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].quote).toMatch(/^Left column line 0.*Left column line 4$/);
    expect(blocks[0].quote).not.toContain("Right");
    expect(blocks[1].quote).toMatch(
      /^Right column line 0.*Right column line 4$/,
    );
  });
  it.each([
    { figureSide: "left", captionRows: 1 },
    { figureSide: "right", captionRows: 1 },
    { figureSide: "right", captionRows: 2 },
  ])(
    "reads prose around a $figureSide-aligned figure with a $captionRows-line caption",
    ({ figureSide, captionRows }) => {
      const proseX = figureSide === "left" ? 0.75 : 0.51;
      const chartX = figureSide === "left" ? 0.52 : 0.68;
      const multiLine = captionRows === 2;
      const fullWidthY = multiLine ? 0.244 : 0.22;
      const blocks = pagePassages(
        [
          ...Array.from({ length: 8 }, (_, i) =>
            span(`Adjacent column line ${i}`, 0.09, 0.1 + i * 0.024, 0.387),
          ),
          span(
            "This paragraph introduces structure partitioning",
            0.51,
            0.1,
            0.389,
          ),
          span("For", proseX, 0.124, 0.024),
          span("example,", proseX + 0.065, 0.124, 0.075),
          span("the graph becomes", proseX, 0.148, 0.144),
          span("less connected for GNNs.", proseX, 0.172, 0.142),
          span("This is illustrated in", proseX, 0.196, 0.144),
          ...(multiLine
            ? [
                span("the next figure,", proseX, 0.22, 0.144),
                { ...span("in Cora-ML", chartX, 0.216, 0.11), h: 0.018 },
              ]
            : []),
          span(
            "Fig. 3, where the average degree falls.",
            0.51,
            fullWidthY,
            0.387,
          ),
          span(
            "A different paragraph begins here.",
            0.51,
            fullWidthY + 0.038,
            0.31,
          ),
          { ...span("Average Degree", chartX + 0.02, 0.129, 0.09), h: 0.013 },
          { ...span("200", chartX + 0.16, 0.164, 0.02), h: 0.013 },
          {
            ...span("Number of Partitions", chartX + 0.035, 0.18, 0.13),
            h: 0.013,
          },
          { ...span("Figure 3.", chartX, 0.192, 0.055), h: 0.018 },
          {
            ...span("Structure sparsity", chartX + 0.06, 0.192, 0.13),
            h: 0.018,
          },
        ],
        4,
      );
      expect(blocks.map((block) => block.quote)).toEqual([
        "Adjacent column line 0 Adjacent column line 1 Adjacent column line 2 Adjacent column line 3 Adjacent column line 4 Adjacent column line 5 Adjacent column line 6 Adjacent column line 7",
        "This paragraph introduces structure partitioning For example, the graph becomes less connected for GNNs. This is illustrated in " +
          (multiLine ? "the next figure, " : "") +
          "Fig. 3, where the average degree falls.",
        multiLine
          ? "Figure 3. Structure sparsity in Cora-ML"
          : "Figure 3. Structure sparsity",
        "A different paragraph begins here.",
      ]);
      expect(blocks[1].rects).toHaveLength(5 + captionRows);
      expect(blocks[2].rects).toHaveLength(captionRows);
    },
  );
  it("uses a page's normal leading to separate paragraphs at the same font size", () => {
    const blocks = pagePassages(
      [
        span("First paragraph starts here", 0.17, 0.1, 0.65),
        span("and continues on this line.", 0.17, 0.125, 0.49),
        span("Second paragraph begins here", 0.17, 0.161, 0.65),
        span("and ends on the next line.", 0.17, 0.186, 0.49),
      ],
      5,
    );
    expect(blocks.map((block) => block.quote)).toEqual([
      "First paragraph starts here and continues on this line.",
      "Second paragraph begins here and ends on the next line.",
    ]);
  });
  it("leaves labels in a captioned PDF drawing, while retaining the caption and both body columns", () => {
    const label = {
      ...span("Fine-tuning Data Preparation", 0.39, 0.12, 0.19),
      h: 0.009,
    };
    const lowerLabel = {
      ...span("Refined Translation", 0.74, 0.293, 0.11),
      h: 0.009,
    };
    const caption = {
      ...span("Figure 2: Illustration of our approach.", 0.36, 0.354, 0.28),
      h: 0.016,
    };
    const body = Array.from({ length: 6 }, (_, i) => [
      span(`Left body line ${i}`, 0.09, 0.407 + i * 0.025, 0.39),
      span(`Right body line ${i}`, 0.52, 0.407 + i * 0.025, 0.39),
    ]).flat();
    const graphic = { x: 0.12, y: 0.084, w: 0.76, h: 0.26 };
    const { paragraphs, figureRegions } = layoutPaperText(
      [label, lowerLabel, caption, ...body],
      3,
      {
        rules: [],
        graphics: [{ x: 0.62, y: 0.263, w: 0.25, h: 0.078 }, graphic],
      },
    );
    expect(figureRegions).toEqual([graphic]);
    expect(paragraphs.map(({ quote }) => quote)).toEqual([
      caption.text,
      "Left body line 0 Left body line 1 Left body line 2 Left body line 3 Left body line 4 Left body line 5",
      "Right body line 0 Right body line 1 Right body line 2 Right body line 3 Right body line 4 Right body line 5",
    ]);
    expect(overlapsPaperFigure(label, figureRegions)).toBe(true);
    expect(overlapsPaperFigure(caption, figureRegions)).toBe(false);
  });
  it("joins a paragraph across columns while separating a boxed example, caption, and footnotes", () => {
    const text = (
      value: string,
      x: number,
      y: number,
      w: number,
      h = 0.013,
    ) => ({ text: value, x, y, w, h });
    const spans = [
      ...Array.from({ length: 10 }, (_, i) =>
        text(`Earlier paragraph line ${i}`, 0.12, 0.65 + i * 0.016, 0.366),
      ),
      text(
        "Unlike earlier work, we refine whole documents,",
        0.137,
        0.84,
        0.35,
      ),
      text("processing their sentences together,", 0.12, 0.856, 0.368),
      ...Array.from({ length: 24 }, (_, i) =>
        text(
          i === 0
            ? "so the resulting translation remains coherent."
            : `right column line ${i}`,
          0.515,
          0.54 + i * 0.016,
          0.368,
        ),
      ),
      ...Array.from({ length: 100 }, (_, i) =>
        text(
          "X",
          0.53 + (i % 20) * 0.016,
          0.279 + Math.floor(i / 20) * 0.031,
          0.008,
          0.008,
        ),
      ),
      text("Figure 1:", 0.515, 0.47, 0.057, 0.0118),
      text("An example of document translation", 0.584, 0.47, 0.285, 0.0118),
      text("with two intermediate translations.", 0.515, 0.484, 0.23, 0.0118),
      text("*Corresponding author: Junhui Li", 0.14, 0.885, 0.21, 0.0106),
      text(
        "1 Code is available at https://example.org/",
        0.14,
        0.899,
        0.33,
        0.0106,
      ),
      text("paper/code/.", 0.12, 0.913, 0.1, 0.0106),
    ];
    const rules: PaperRule[] = [
      { axis: "horizontal", at: 0.34, start: 0.515, end: 0.883 },
      { axis: "horizontal", at: 0.46, start: 0.515, end: 0.883 },
      { axis: "horizontal", at: 0.27, start: 0.515, end: 0.883 },
      { axis: "vertical", at: 0.515, start: 0.27, end: 0.46 },
      { axis: "vertical", at: 0.883, start: 0.27, end: 0.46 },
      { axis: "horizontal", at: 0.883, start: 0.12, end: 0.222 },
    ];
    const { paragraphs, footnotes, gutter } = layoutPaperText(spans, 1, {
      rules,
      graphics: [],
    });
    expect(paragraphs).toHaveLength(5);
    expect(paragraphs[1].quote).toContain(
      "together, so the resulting translation",
    );
    expect(paragraphs[1].rects).toHaveLength(26);
    expect(paragraphs[2].quote).toBe(
      "Figure 1: An example of document translation with two intermediate translations.",
    );
    expect(paragraphs[2].rects).toHaveLength(2);
    expect(footnotes.size).toBe(2);
    expect(paragraphs.slice(3).map(({ quote }) => quote)).toEqual([
      "*Corresponding author: Junhui Li",
      "1 Code is available at https://example.org/paper/code/.",
    ]);
    expect(translationsOnPage(paragraphs, 1, gutter, footnotes)).toEqual(
      paragraphs,
    );
  });
  it("shows only the current page in reading order without mutating stored data", () => {
    const translation = (
      id: string,
      page: number,
      x: number,
      y: number,
      w = 0.36,
    ) =>
      ({
        id,
        page,
        rects: [{ x, y, w, h: 0.02 }],
        quote: id,
        text: id,
      }) as PaperTranslation;
    const records = [
      translation("right2", 2, 0.55, 0.3),
      translation("left1", 2, 0.1, 0.2),
      translation("other page", 1, 0.1, 0.1),
      translation("right1", 2, 0.55, 0.2),
      translation("left2", 2, 0.1, 0.3),
      translation("title", 2, 0.1, 0.1, 0.8),
    ];
    expect(translationsOnPage(records, 2).map((t) => t.id)).toEqual([
      "title",
      "left1",
      "left2",
      "right1",
      "right2",
    ]);
    expect(records[0].id).toBe("right2");
    expect(translationsOnPage(records, 3)).toEqual([]);
  });
});
