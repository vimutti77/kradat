/** The area and the edge of a form field (ISO 32000-1, 12.5.6.19 and 12.5.4). */

import type { Canvas } from "../graphics/canvas";
import { type Color, colorFrom } from "../graphics/color";
import { drawEllipse, drawLine, drawPath, drawRectangle } from "../graphics/draw-shapes";
import { type Box, boxFromArray, Matrix } from "../graphics/matrix";
import { deref, PdfDict, type PdfValue } from "../syntax/values";

type EdgeStyle = "solid" | "dashed" | "beveled" | "inset" | "underline";

export interface Frame {
  /** The size for someone who reads the text in it */
  width: number;
  height: number;
  /** How the field is turned on the sheet */
  turn: Matrix;
  fill: Color | undefined;
  /** The color of the edge. Without it, only the space for the edge is there */
  stroke: Color | undefined;
  strokeWidth: number;
  style: EdgeStyle;
  dash: readonly number[] | undefined;
}

const STYLES: Record<string, EdgeStyle> = {
  D: "dashed",
  B: "beveled",
  I: "inset",
  U: "underline",
};

export function readFrame(widget: PdfDict): Frame {
  const { width, height } = boxFromArray(widget.numbers("Rect")) ?? { width: 0, height: 0 };
  const look = widget.dict("MK");
  const edge = widget.dict("BS");
  // Counterclockwise, and the way up is y here
  const turn = Matrix.rotate(Math.round((look?.number("R") ?? 0) / 90) * 90);
  const isUpright = turn.b === 0;
  const oldWidth = deref(widget.array("Border")?.[2]);

  return {
    width: isUpright ? width : height,
    height: isUpright ? height : width,
    turn,
    fill: colorFrom(look?.numbers("BG")),
    stroke: colorFrom(look?.numbers("BC")),
    strokeWidth: Math.max(0, edge?.number("W") ?? (typeof oldWidth === "number" ? oldWidth : 1)),
    style: STYLES[edge?.name("S") ?? ""] ?? "solid",
    dash: edge?.name("S") === "D" ? (edge.numbers("D") ?? [3]) : undefined,
  };
}

/** Make the edge of a field wider or thinner, with its gaps. */
export function scaleEdge(widget: PdfDict, by: number): void {
  const edge = widget.dict("BS");
  const border = widget.array("Border")?.map(deref);
  const scaled = (value: PdfValue | undefined): PdfValue | undefined =>
    typeof value === "number"
      ? value * by
      : Array.isArray(value)
        ? value.map(item => scaled(deref(item)) ?? null)
        : value;

  if (border) {
    widget.set("Border", scaled(border));
  }

  if (edge || !border) {
    const own = edge?.clone() ?? new PdfDict();

    // It is 1 if nobody says something else (Table 166)
    widget.set("BS", own.set("W", (own.number("W") ?? 1) * by).set("D", scaled(own.get("D"))));
  }
}

/** How far the edge reaches into the field. */
export const edgeOf = ({ strokeWidth, style }: Frame): number =>
  style === "beveled" || style === "inset" ? strokeWidth * 2 : strokeWidth;

/** The part of the field that content can use. */
export function innerBox(frame: Frame): Box {
  const edge = Math.min(edgeOf(frame), frame.width / 2, frame.height / 2);

  return {
    x: edge,
    y: edge,
    width: frame.width - 2 * edge,
    height: frame.height - 2 * edge,
  };
}

/** The part of the field where content can be seen. */
export const visibleBox = (frame: Frame): Box =>
  frame.stroke ? innerBox(frame) : { x: 0, y: 0, width: frame.width, height: frame.height };

export function drawFrame(canvas: Canvas, frame: Frame, isRound = false): void {
  const { width, height, fill, stroke, strokeWidth, style, dash } = frame;
  const half = strokeWidth / 2;

  if (isRound) {
    const middle = { x: width / 2, y: height / 2 };
    const radius = Math.max(0, Math.min(width, height) / 2 - half);

    if (fill || (stroke && strokeWidth > 0)) {
      drawEllipse(
        canvas,
        { ...middle, radius },
        { fill, ...(strokeWidth > 0 && { stroke, strokeWidth, dash }) },
      );
    }

    return;
  }

  if (fill) {
    drawRectangle(canvas, { x: 0, y: 0, width, height }, { fill });
  }

  if (style === "beveled" || style === "inset") {
    drawRelief(canvas, frame);
  }

  if (!stroke || strokeWidth === 0) {
    return;
  }

  if (style === "underline") {
    const y = height - half;

    drawLine(canvas, { from: { x: 0, y }, to: { x: width, y } }, { stroke, strokeWidth });
  } else {
    drawRectangle(
      canvas,
      { x: half, y: half, width: width - strokeWidth, height: height - strokeWidth },
      { stroke, strokeWidth, dash },
    );
  }
}

/** Light and shadow inside of the edge, so that the field seems to be higher or deeper. */
function drawRelief(canvas: Canvas, { width, height, strokeWidth: w, style }: Frame): void {
  const [light, dark]: Color[] =
    style === "beveled" ? [{ gray: 1 }, { gray: 0.6 }] : [{ gray: 0.5 }, { gray: 0.75 }];
  const [right, bottom] = [width - w, height - w];

  drawPath(
    canvas,
    `M ${w} ${bottom} V ${w} H ${right} L ${right - w} ${2 * w} H ${2 * w} V ${bottom - w} Z`,
    { fill: light },
  );
  drawPath(
    canvas,
    `M ${right} ${w} V ${bottom} H ${w} L ${2 * w} ${bottom - w} H ${right - w} V ${2 * w} Z`,
    { fill: dark },
  );
}
