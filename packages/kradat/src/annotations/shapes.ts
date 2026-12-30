/** Lines and shapes of which the file does not say how they look (ISO 32000-1, 12.5.6.7 to 12.5.6.9). */

import type { Canvas, StrokeOptions } from "../graphics/canvas";
import { type Color, colorFrom } from "../graphics/color";
import { drawGroup } from "../graphics/draw-group";
import { drawPath } from "../graphics/draw-shapes";
import { boxFromArray, type Matrix, type Point } from "../graphics/matrix";
import type { Words } from "../syntax/errors";
import { deref, type PdfDict, PdfName, type PdfValue, toNumbers } from "../syntax/values";
import type { LineEnd } from "./add-shapes";
import { pathOf } from "./markup";

interface End {
  path: string;
  /** How much of the line it covers */
  length?: number;
}

/** What can be at the end of a line (table 176), for one that is 1 wide and comes from the left */
export const LINE_ENDS: Words<LineEnd> & Readonly<Record<LineEnd, End>> = {
  Square: { path: "M -3 -3 H 3 V 3 H -3 Z", length: 3 },
  Circle: { path: "M -3 0 A 3 3 0 0 1 3 0 A 3 3 0 0 1 -3 0 Z", length: 3 },
  Diamond: { path: "M -4 0 L 0 -4 L 4 0 L 0 4 Z", length: 4 },
  OpenArrow: { path: "M -8 -4.6 L 0 0 L -8 4.6" },
  ClosedArrow: { path: "M -8 -4.6 L 0 0 L -8 4.6 Z", length: 8 },
  ROpenArrow: { path: "M 8 -4.6 L 0 0 L 8 4.6" },
  RClosedArrow: { path: "M 8 -4.6 L 0 0 L 8 4.6 Z" },
  Butt: { path: "M 0 -4 V 4" },
  Slash: { path: "M 2 -3.5 L -2 3.5" },
};

const isLineEnd = (name: string): name is LineEnd => Object.hasOwn(LINE_ENDS, name);

/** What a file has at the end of a line, which can be any name */
const endOf = (name: PdfValue | undefined): End | undefined =>
  name instanceof PdfName && isLineEnd(name.text) ? LINE_ENDS[name.text] : undefined;

interface Look {
  stroke: Color | undefined;
  strokeWidth: number;
  dash: readonly number[] | undefined;
  fill: Color | undefined;
}

/**
 * Get what draws a line or a shape as viewers do it. Undefined for other annotations, and for
 * lines with more to them, such as the measure of a drawing.
 */
export function shapeOf(dict: PdfDict, toPage: Matrix): ((canvas: Canvas) => void) | undefined {
  const look = lookOf(dict, scaleOf(toPage));
  const points = (numbers: readonly number[] | undefined): Point[] =>
    Array.from({ length: Math.floor((numbers?.length ?? 0) / 2) }, (_, i) =>
      toPage.apply({ x: numbers?.[i * 2] ?? 0, y: numbers?.[i * 2 + 1] ?? 0 }),
    );

  switch (dict.name("Subtype")) {
    case "Square":
    case "Circle":
      return canvas => drawBox(canvas, dict, toPage, look);
    case "Polygon":
      return canvas => draw(canvas, `${pathOf(points(dict.numbers("Vertices")))} Z`, look);
    case "PolyLine":
      return canvas => drawLine(canvas, points(dict.numbers("Vertices")), dict, look);
    case "Line":
      return dict.number("LL") || dict.get("Cap") === true
        ? undefined
        : canvas => drawLine(canvas, points(dict.numbers("L")?.slice(0, 4)), dict, look);
    case "Ink":
      return canvas => {
        for (const line of dict.array("InkList") ?? []) {
          const [first, ...others] = points(toNumbers(deref(line)));
          // A dot is a line that is too short to see. Some viewers leave out one without a length
          const dot = first && { ...first, x: first.x + 0.01 };
          const path = dot ? pathOf([first, ...(others.length > 0 ? others : [dot])]) : "";

          draw(canvas, path, { ...look, fill: undefined }, { cap: "round", join: "round" });
        }
      };
    default:
      return undefined;
  }
}

/** By how much a matrix makes lengths longer, if it does the same in all directions */
export const scaleOf = ({ a, b }: Matrix): number => Math.hypot(a, b);

function lookOf(dict: PdfDict, scale: number): Look {
  const color = dict.numbers("C");
  const style = dict.dict("BS");
  const border = dict.array("Border")?.map(deref);
  const width = style?.number("W") ?? border?.[2];
  const dash = style
    ? style.name("S") === "D"
      ? (style.numbers("D") ?? [3])
      : undefined
    : toNumbers(border?.[3]);

  return {
    // An empty list says that there is no line
    stroke: color ? colorFrom(color) : "#000",
    strokeWidth: (typeof width === "number" ? width : 1) * scale,
    // Others mean nothing, and viewers draw a line without gaps
    dash:
      dash?.some(length => length > 0) && dash.every(length => length >= 0)
        ? dash.map(length => length * scale)
        : undefined,
    fill: colorFrom(dict.numbers("IC")),
  };
}

function draw(canvas: Canvas, path: string, look: Look, options: StrokeOptions = {}): void {
  const { fill, stroke, strokeWidth, dash } = look;
  const line = stroke && strokeWidth > 0 ? { stroke, strokeWidth, dash, ...options } : undefined;

  if (path.startsWith("M") && (fill || line)) {
    drawPath(canvas, path, { fill, ...line });
  }
}

function drawBox(canvas: Canvas, dict: PdfDict, toPage: Matrix, look: Look): void {
  const rect = boxFromArray(dict.numbers("Rect"));

  if (!rect) {
    return;
  }

  const half = Math.max(0, look.strokeWidth) / scaleOf(toPage) / 2;
  const [left = 0, top = 0, right = 0, bottom = 0] = dict.numbers("RD") ?? [];
  const width = rect.width - left - right - 2 * half;
  const height = rect.height - bottom - top - 2 * half;

  if (width <= 0 || height <= 0) {
    return;
  }

  const box = { x: rect.x + left + half, y: rect.y + bottom + half, width, height };
  const { x, y, width: w, height: h } = toPage.applyToBox(box);
  const path =
    dict.name("Subtype") === "Square"
      ? `M ${x} ${y} h ${w} v ${h} h ${-w} Z`
      : `M ${x} ${y + h / 2} a ${w / 2} ${h / 2} 0 0 1 ${w} 0 a ${w / 2} ${h / 2} 0 0 1 ${-w} 0 Z`;

  draw(canvas, path, look);
}

/** Draw a line with what it has at its ends. */
function drawLine(canvas: Canvas, points: Point[], dict: PdfDict, look: Look): void {
  const { strokeWidth } = look;

  if (points.length < 2 || strokeWidth <= 0) {
    return;
  }

  const names = dict.array("LE")?.map(deref) ?? [];
  const last = points.length - 1;
  const line = [...points];

  const ends = [
    { at: 0, from: 1, name: names[0] },
    { at: last, from: last - 1, name: names[1] },
  ].map(({ at, from, name }) => {
    const end = endOf(name);
    const [tip, before] = [points[at], points[from]];
    const [dx, dy] = [tip.x - before.x, tip.y - before.y];
    // The line would be seen in an arrow that is not filled, and beside its tip
    const part = Math.min(0.5, ((end?.length ?? 0) * strokeWidth) / Math.hypot(dx, dy) || 0);

    line[at] = { x: tip.x - dx * part, y: tip.y - dy * part };

    return { end, tip, rotate: (Math.atan2(dy, dx) * 180) / Math.PI };
  });

  draw(canvas, pathOf(line), { ...look, fill: undefined });

  for (const { end, tip, rotate } of ends) {
    if (end) {
      drawGroup(canvas, { ...tip, rotate, scale: strokeWidth }, group => {
        const fill = end.path.endsWith("Z") ? look.fill : undefined;

        draw(group, end.path, { ...look, strokeWidth: 1, dash: undefined, fill });
      });
    }
  }
}
