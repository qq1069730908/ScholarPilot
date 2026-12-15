import { describe, expect, it } from "vitest";
import {
  dominantPaperFont,
  paperBlockFonts,
  paperFontRatio,
  paperFontSize,
} from "./paper-font-scale";

describe("original paper font scale", () => {
  it("uses dominant source text rather than scripts or a neighboring column", () => {
    const title = { rects: [{ x: 0.1, y: 0.1, w: 0.8, h: 0.025 }] };
    const body = { rects: [{ x: 0.1, y: 0.2, w: 0.35, h: 0.018 }] };
    const spans = [
      { ...title.rects[0], text: "An original paper title", fontSize: 14.3 },
      {
        ...body.rects[0],
        text: "This ordinary paragraph includes its full original sentence.",
        fontSize: 10,
      },
      { x: 0.12, y: 0.204, w: 0.01, h: 0.009, text: "1", fontSize: 6 },
      {
        x: 0.55,
        y: 0.2,
        w: 0.35,
        h: 0.018,
        text: "A heading on the same line in the other column",
        fontSize: 12,
      },
    ];
    const fonts = paperBlockFonts(spans, [title, body]);
    expect(fonts.get(title.rects)).toBe(14.3);
    expect(fonts.get(body.rects)).toBe(10);
    expect(dominantPaperFont(spans)).toBe(10);
    expect(paperFontSize([0, 10, -10, 0, 0, 0])).toBe(10);
  });

  it("maps each paper's measured sizes to steps around the same reader body size", () => {
    expect(
      [14.3, 12, 10, 9].map((size) => paperFontRatio(size, 10)! * 18),
    ).toEqual([26, 22, 18, 16]);
    expect(paperFontRatio(17.2, 10)! * 18).toBe(31);
    expect(paperFontRatio(18, 15)).toBe(paperFontRatio(12, 10));
    expect(paperFontRatio(undefined, 10)).toBeUndefined();
  });
});
