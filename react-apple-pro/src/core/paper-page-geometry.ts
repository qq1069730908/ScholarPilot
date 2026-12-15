import { OPS, Util, type PDFPageProxy } from "pdfjs-dist";
import type { PaperRect } from "../contracts/paper";

export type PaperRule = {
  axis: "horizontal" | "vertical";
  at: number;
  start: number;
  end: number;
};

type Matrix = [number, number, number, number, number, number];

export type PaperPageGeometry = {
  rules: PaperRule[];
  graphics: PaperRect[];
};

/** Read PDF drawing rules and embedded graphics in normalized page coordinates. */
export async function paperPageGeometry(
  page: PDFPageProxy,
): Promise<PaperPageGeometry> {
  const viewport = page.getViewport({ scale: 1 });
  const { fnArray, argsArray } = await page.getOperatorList();
  const rules: PaperRule[] = [];
  const graphics: PaperRect[] = [];
  const stack: Matrix[] = [];
  let matrix: Matrix = [1, 0, 0, 1, 0, 0];
  const point = (x: number, y: number) => {
    const [px, py] = viewport.convertToViewportPoint(
      matrix[0] * x + matrix[2] * y + matrix[4],
      matrix[1] * x + matrix[3] * y + matrix[5],
    );
    return [px / viewport.width, py / viewport.height];
  };
  const addGraphic = (bounds: ArrayLike<number>) => {
    const [x0, y0, x1, y1] = [bounds[0], bounds[1], bounds[2], bounds[3]];
    const corners = [
      point(x0, y0),
      point(x0, y1),
      point(x1, y0),
      point(x1, y1),
    ];
    const xs = corners.map(([x]) => x);
    const ys = corners.map(([, y]) => y);
    const x = Math.max(0, Math.min(...xs));
    const y = Math.max(0, Math.min(...ys));
    const w = Math.min(1, Math.max(...xs)) - x;
    const h = Math.min(1, Math.max(...ys)) - y;
    // A page can itself be wrapped in a form, which is not a figure.
    if (w >= 0.08 && h >= 0.025 && w * h < 0.85) graphics.push({ x, y, w, h });
  };
  fnArray.forEach((op, index) => {
    const args = argsArray[index];
    if (op === OPS.save || op === OPS.paintFormXObjectBegin) stack.push(matrix);
    if (op === OPS.restore || op === OPS.paintFormXObjectEnd)
      matrix = stack.pop() ?? matrix;
    const transform =
      op === OPS.transform
        ? args
        : op === OPS.paintFormXObjectBegin
          ? args[0]
          : null;
    if (transform) matrix = Util.transform(matrix, transform) as Matrix;
    if (op === OPS.paintFormXObjectBegin && args[1]) addGraphic(args[1]);
    if (op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject)
      addGraphic([0, 0, 1, 1]);
    if (op !== OPS.constructPath || !args?.[2]) return;
    const [x0, y0, x1, y1] = args[2] as ArrayLike<number> & Iterable<number>;
    const [a, b] = point(x0, y0);
    const [c, d] = point(x1, y1);
    const width = Math.abs(c - a);
    const height = Math.abs(d - b);
    if (width >= 0.075 && height <= 0.0015)
      rules.push({
        axis: "horizontal",
        at: (b + d) / 2,
        start: Math.min(a, c),
        end: Math.max(a, c),
      });
    if (height >= 0.012 && width <= 0.0015)
      rules.push({
        axis: "vertical",
        at: (a + c) / 2,
        start: Math.min(b, d),
        end: Math.max(b, d),
      });
  });
  return { rules, graphics };
}
