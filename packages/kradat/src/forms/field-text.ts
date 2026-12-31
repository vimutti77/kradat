/** Puts text into form fields, so that it looks as in the programs that people fill them with. */

import { directionOf, levelsOf, type TextDirection, visualOrder } from "../fonts/bidi";
import type { Font } from "../fonts/font";
import type { Canvas } from "../graphics/canvas";
import type { Color } from "../graphics/color";
import type { DrawingContext } from "../graphics/context";
import { drawLine, drawRectangle } from "../graphics/draw-shapes";
import { drawText } from "../graphics/draw-text";
import { charactersOf } from "../graphics/line-break";
import { layOut, type TextLayout } from "../graphics/text-layout";
import { edgeOf, type Frame, innerBox, visibleBox } from "./frame";

/** The alignment of the text in a field */
export type FieldAlign = "left" | "center" | "right";

export interface FieldTextLook {
  /** The first one that has a letter writes it */
  fonts: readonly Font[];
  /** 0 to choose the size so that the text fits */
  size: number;
  color: Color;
  align: FieldAlign;
}

/**
 * Where text begins and ends, from the sides of the field. It has to be the same as in Acrobat:
 * with less room, texts that were written there would go on in another line here.
 */
const sideOf = (frame: Frame): number => 2 * Math.max(1, edgeOf(frame));

/** How high a field has to be for a text of size 1. Acrobat leaves some space above and below */
export const ROOM = 1.35;
const SMALLEST = 4;
/**
 * The largest size that is chosen for several lines, and for buttons. This and the space at the sides count in units
 * of the page, as for viewers, which choose it again when somebody writes something.
 */
export const USUAL = 12;
const LARGEST = 144;
/** What viewers show behind the chosen lines of a list */
const CHOSEN: Color = { rgb: [0.6, 0.757, 0.855] };

/** Something that is ready to be drawn. Whatever can go wrong did so before */
export type Drawing = (canvas: Canvas) => void;

/** A text without line breaks. Spaces first: the other way takes minutes for many of them. */
export const oneLine = (text: string): string =>
  text.replace(/\s+/g, gap => (/[\r\n]/.test(gap) ? " " : gap));

/** One line of text, in the middle between the top and the bottom. */
export function fitLine(
  text: string,
  frame: Frame,
  look: FieldTextLook,
  context: DrawingContext,
  most = LARGEST,
): Drawing {
  const { fonts, color, align } = look;
  const side = sideOf(frame);
  const width = frame.width - 2 * side;
  const line = oneLine(text);
  const lay = (size: number) => layOut(line, { font: fonts, fontSize: size, color }, context);
  let { size } = look;

  if (size === 0) {
    const sample = lay(USUAL);

    size = largest(
      most,
      sizeForHeight(frame, sample),
      sample.width > 0 ? (USUAL * width) / sample.width : Infinity,
    );
  }

  const layout = lay(size);
  const x = side + startOf(text, width - layout.width, align);

  context.accept(layout);

  return canvas => {
    drawText(
      canvas,
      { layout, x, y: baselineOf(layout, frame, fonts[0], size) },
      { baseline: true },
    );
  };
}

/** The size with which a text of the usual size would be as high as possible. */
const sizeForHeight = (frame: Frame, sample: TextLayout): number =>
  innerBox(frame).height / Math.max(ROOM, sample.height / USUAL);

/** Several lines of text, from the top on. */
export function fitLines(
  text: string,
  frame: Frame,
  look: FieldTextLook,
  context: DrawingContext,
): Drawing {
  const { fonts, color, align } = look;
  const side = sideOf(frame);
  const lay = (size: number) =>
    layOut(
      text,
      { font: fonts, fontSize: size, color, align, width: Math.max(1, frame.width - 2 * side) },
      context,
    );
  let layout = lay(look.size || USUAL);

  if (look.size === 0) {
    for (let size = USUAL; size > SMALLEST && layout.height > frame.height - 2 * side;) {
      size -= 0.5;
      layout = lay(size);
    }
  }

  context.accept(layout);

  // The first line stands where it does in other programs: one line below the side, if there is
  // enough room. Some forms have printed lines below the text
  const [{ height, baseline }] = layout.lines;
  const free = Math.max(0, frame.height - 2 * side - layout.height);
  const y = side + Math.min(free, height - baseline);

  return canvas => drawText(canvas, { layout, x: side, y });
}

/** Every letter in a cell of its own, for forms with a box for each. */
export function fitCells(
  text: string,
  cells: number,
  frame: Frame,
  look: FieldTextLook,
  context: DrawingContext,
): Drawing {
  const { fonts, color, align } = look;
  const letters = inDrawnOrder(text);
  const cell = frame.width / cells;
  const lay = (size: number) =>
    letters.map(({ letter, direction }) =>
      layOut(letter, { font: fonts, fontSize: size, color, direction }, context),
    );
  let { size } = look;

  if (size === 0) {
    const samples = lay(USUAL);

    size = largest(
      LARGEST,
      ...samples.map(sample => sizeForHeight(frame, sample)),
      ...samples.map(({ width }) => (width > 0 ? (USUAL * cell) / width : Infinity)),
    );
  }

  const layouts = lay(size);
  const empty = Math.max(0, cells - letters.length);
  const first = { left: 0, center: Math.floor(empty / 2), right: empty }[align];

  layouts.forEach(layout => context.accept(layout));

  return canvas => {
    if (frame.stroke && frame.strokeWidth > 0) {
      for (let i = 1; i < cells; i++) {
        drawLine(
          canvas,
          { from: { x: i * cell, y: 0 }, to: { x: i * cell, y: frame.height } },
          { stroke: frame.stroke, strokeWidth: frame.strokeWidth, dash: frame.dash },
        );
      }
    }

    for (const [i, layout] of layouts.entries()) {
      drawText(
        canvas,
        {
          layout,
          x: (first + i + 0.5) * cell - layout.width / 2,
          y: baselineOf(layout, frame, fonts[0], size),
        },
        { baseline: true },
      );
    }
  };
}

/** Letters with their vowels and tone marks, from left to right. */
function inDrawnOrder(text: string): Array<{ letter: string; direction: TextDirection }> {
  const levels = levelsOf(text, directionOf(text) ?? "ltr");
  let at = 0;
  const letters = charactersOf(text).map(letter => {
    const level = levels?.[at] ?? 0;

    at += letter.length;

    return { letter, level };
  });

  return visualOrder(letters.map(({ level }) => level)).map(place => ({
    letter: letters[place].letter,
    direction: letters[place].level % 2 ? "rtl" : "ltr",
  }));
}

/** The lines of a list, from one of them on, with the chosen ones on a colored background. */
export function fitList(
  options: ReadonlyArray<{ label: string; isChosen: boolean }>,
  top: number,
  frame: Frame,
  look: FieldTextLook,
  context: DrawingContext,
): Drawing {
  const { fonts, color, align } = look;
  const { x, width, ...inner } = innerBox(frame);
  const side = sideOf(frame);
  const size = look.size || USUAL;
  const lines: Array<{ layout: TextLayout; x: number; y: number; isChosen: boolean }> = [];
  let { y } = inner;

  for (const { label, isChosen } of options.slice(top)) {
    if (y >= inner.y + inner.height) {
      break;
    }

    const layout = layOut(label || " ", { font: fonts, fontSize: size, color }, context);

    context.accept(layout);

    const start = startOf(label, frame.width - 2 * side - layout.width, align);

    lines.push({ layout, x: side + start, y, isChosen });
    y += layout.height;
  }

  // Acrobat has all of the space between two lines above the letters
  const below = (-fonts[0].metrics.descent * size) / 1000;

  return canvas => {
    for (const { layout, x: start, y: at, isChosen } of lines) {
      const [{ height, baseline }] = layout.lines;

      if (isChosen) {
        drawRectangle(canvas, { x, y: at, width, height }, { fill: CHOSEN });
      }

      drawText(canvas, { layout, x: start, y: at + Math.max(0, height - baseline - below) });
    }
  };
}

/**
 * Where a line starts on the left. What does not fit is cut at its end, and not at its start.
 *
 * @param room How much is free beside the text. Less than 0 if it is too long
 */
function startOf(text: string, room: number, align: FieldAlign): number {
  if (room < 0) {
    return directionOf(text) === "rtl" ? room : 0;
  }

  return { left: 0, center: room / 2, right: room }[align];
}

/** The largest size that all of the limits allow. */
const largest = (...limits: number[]): number =>
  // Rounded down, so that it is certain to fit
  Math.max(SMALLEST, Math.floor(Math.min(...limits) * 10) / 10);

/**
 * Where letters stand: capital letters are in the middle between the top and the bottom, unless
 * there is only enough room for all of the text at another height.
 */
function baselineOf(layout: TextLayout, frame: Frame, font: Font, size: number): number {
  const { y: top, height } = visibleBox(frame);
  const bottom = top + height;
  const capitals = (font.metrics.capHeight * size) / 1000;
  const middle = (frame.height + capitals) / 2;
  let [above, below] = [0, 0];

  for (const { font: used, style } of layout.lines[0]?.fragments ?? []) {
    above = Math.max(above, (used.metrics.ascent * style.fontSize) / 1000);
    below = Math.max(below, (-used.metrics.descent * style.fontSize) / 1000);
  }

  if (above + below > height) {
    // Then rather vowels and tone marks are cut than letters
    above = Math.min(middle - top, capitals);
  }

  return Math.max(Math.min(middle, bottom - below), top + above);
}
