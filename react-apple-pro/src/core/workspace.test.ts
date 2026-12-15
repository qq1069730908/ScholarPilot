import { describe, expect, it } from "vitest";
import { isProjectScope, sameWorkspace, type Scope } from "./types";
import { annotationPayload, normalizeRects } from "./paper-selection";

describe("default workspace and research context", () => {
  const defaultScope: Scope = {
    project_path: "D:/research/default",
    access_mode: "restricted",
  };
  it("labels a default-bound session as free conversation", () => {
    expect(
      isProjectScope(
        { ...defaultScope, project_path: "D:\\research\\default\\" },
        defaultScope,
      ),
    ).toBe(false);
  });
  it("retains explicitly selected project context", () => {
    expect(
      isProjectScope(
        {
          project_path: "D:/research/projects/选题",
          access_mode: "restricted",
        },
        defaultScope,
      ),
    ).toBe(true);
  });
  it("respects Windows case rules without conflating Linux folders", () => {
    expect(sameWorkspace("D:/Research", "d:/research/")).toBe(true);
    expect(sameWorkspace("/data/Paper", "/data/paper")).toBe(false);
  });
});
describe("PDF page-relative selection", () => {
  it("converts a text selection into an annotation record without forwarding the selection kind", () => {
    const payload = annotationPayload(
      {
        kind: "text",
        page: 2,
        quote: "Original evidence",
        prefix: "",
        suffix: "",
        rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.04 }],
      },
      "研究笔记",
    );
    expect(payload.kind).toBe("annotation");
    expect(payload.page).toBe(2);
    expect(payload.quote).toBe("Original evidence");
  });
  it("stores the same normalized selection when the page is zoomed", () => {
    const normal = normalizeRects(
      [{ left: 120, top: 240, right: 300, bottom: 260 }],
      { left: 100, top: 200, width: 400, height: 600 },
    );
    const zoomed = normalizeRects(
      [{ left: 140, top: 280, right: 500, bottom: 320 }],
      { left: 100, top: 200, width: 800, height: 1200 },
    );
    expect(zoomed).toEqual(normal);
    expect(normal[0].x).toBeCloseTo(0.05);
    expect(normal[0].w).toBeCloseTo(0.45);
  });
  it("clips a selection to the actual page and ignores line-end zero-width rectangles", () => {
    const result = normalizeRects(
      [
        { left: 90, top: 190, right: 130, bottom: 220 },
        { left: 140, top: 230, right: 140, bottom: 250 },
      ],
      { left: 100, top: 200, width: 400, height: 600 },
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ x: 0, y: 0, w: 0.075 });
  });
});
