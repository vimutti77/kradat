/** Text boxes of which the file does not say how they look (ISO 32000-1, 12.5.6.6). */

import type { DocumentContext } from "../document/context";
import type { Font } from "../fonts/font";
import type { Canvas } from "../graphics/canvas";
import { type Color, colorFrom } from "../graphics/color";
import { drawGroup } from "../graphics/draw-group";
import { drawRectangle } from "../graphics/draw-shapes";
import { drawText } from "../graphics/draw-text";
import { type Box, Matrix } from "../graphics/matrix";
import { readContent } from "../graphics/read-content";
import { layOut, type TextLayout } from "../graphics/text-layout";
import { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { PdfDict, PdfName, type PdfStream, PdfString } from "../syntax/values";
import type { PdfAnnotation } from "./annotation";
import { newAppearance } from "./appearance";
import { readDefaultAppearance } from "./default-appearance";
import { canWrite, chooseFonts, fontNamed } from "./named-fonts";
import { drawLine, innerBoxOf, lookOf, pointsOf, scaleOf } from "./shapes";

/** If the file leaves the size to the viewer, as for fields with several lines */
const USUAL_SIZE = 12;

/**
 * Get what draws a text box as viewers do it: the text in one look, also if the file has another
 * one for some words of it. Undefined if its text needs letters that no font here has.
 *
 * @param before How it looked with another text, if that says more than the rest of the file
 * @param tellCut Called if viewers cut off the end of the text
 */
export function textBoxOf(
  dict: PdfDict,
  toPage: Matrix,
  context: DocumentContext,
  before: Shown = NOTHING_SHOWN,
  tellCut?: () => void,
): ((canvas: Canvas) => void) | undefined {
  const box = innerBoxOf(dict);

  if (!box) {
    // Nobody can see it
    return () => {};
  }

  const { width, height, transform } = frameOf(box, dict.number("Rotate") ?? 0);
  // The line around it has the color of the text
  const { strokeWidth, dash } = lookOf(dict, 1);
  const { font, size, color } = readDefaultAppearance(dict.string("DA"));
  const fill = colorFrom(dict.numbers("C"));
  const stroke = before.stroke ?? color;
  const line = strokeWidth > 0 ? { stroke, strokeWidth, dash } : undefined;
  const text = (dict.text("Contents") ?? "").replace(/\r\n?/g, "\n");
  // As in form fields, where Acrobat has it like that
  const side = 2 * Math.max(1, strokeWidth);
  const form = context.objects.trailer.dict("Root")?.dict("AcroForm");
  const named = fontNamed(font, [form?.dict("DR")], context);
  const own = canWrite(before.fonts, text) ? before.fonts : named ? [named] : [];
  const layout = tryToLayOut(() =>
    layOut(
      text,
      {
        font: chooseFonts(text, own, []),
        fontSize: size || USUAL_SIZE,
        color,
        align: (["left", "center", "right"] as const)[dict.number("Q") ?? 0],
        width: Math.max(1, width - 2 * side),
      },
      context,
    ),
  );

  return (
    layout &&
    (canvas => {
      // From the text to what it is about
      drawLine(canvas, pointsOf(dict.numbers("CL"), toPage), [dict.get("LE")], {
        ...lookOf(dict, scaleOf(toPage)),
        stroke,
        fill,
      });

      drawGroup(canvas, { transform: transform.andThen(toPage) }, group => {
        if (fill || line) {
          drawRectangle(
            group,
            {
              x: strokeWidth / 2,
              y: strokeWidth / 2,
              width: Math.max(0, width - strokeWidth),
              height: Math.max(0, height - strokeWidth),
            },
            { fill, ...line },
          );
        }

        const clip = { x: 0, y: 0, width, height };
        const isCut = layout.height > height - 2 * side;

        if (isCut) {
          tellCut?.();
        }

        // Viewers cut off what has no place
        drawGroup(group, isCut ? { clip } : {}, inner => {
          drawText(inner, { layout, x: side, y: side });
        });
      });
    })
  );
}

/** How a text box looks, as far as only its drawing says it. */
interface Shown {
  readonly fonts: readonly Font[];
  /** Of the line around it */
  readonly stroke?: Color;
  /** How many different looks its words have */
  readonly looks: number;
}

const NOTHING_SHOWN: Shown = { fonts: [], looks: 0 };

/** Drawings can be in each other, and in damaged files also in themselves */
const MAX_DEPTH = 5;

/** What else than `/DA` a text box needs to look as before: `/DA` has no color for the line, and often another font. */
function shownIn(look: PdfStream | undefined, context: DocumentContext): Shown {
  const fonts = new Set<Font>();
  const looks = new Set<string>();
  let stroke: Color | undefined;

  const read = (drawing: PdfStream, depth: number): void => {
    let [font, fill] = ["", ""];
    let line: Color | undefined = "#000";

    readContent(decodeStream(drawing).data, (operator, operands) => {
      const [first] = operands;
      const numbers = operands.filter(operand => typeof operand === "number");

      if (operator === "Tf" && first instanceof PdfName) {
        const found = fontNamed(first.text, [drawing.dict], context);

        font = `${first.text} ${numbers.join()}`;

        if (found) {
          fonts.add(found);
        }
      } else if (["Tj", "TJ", "'", '"'].includes(operator)) {
        looks.add(`${font} ${fill}`);
      } else if (["g", "rg", "k", "sc", "scn"].includes(operator)) {
        fill = numbers.join();
      } else if (["G", "RG", "K"].includes(operator)) {
        line = colorFrom(numbers);
      } else if (["CS", "SC", "SCN"].includes(operator)) {
        // Such as a gradient
        line = undefined;
      } else if (["S", "s", "B", "B*", "b", "b*"].includes(operator)) {
        // Later ones can be below words
        stroke ??= looks.size === 0 ? line : undefined;
      } else if (operator === "Do" && first instanceof PdfName && depth < MAX_DEPTH) {
        const inner = drawing.dict.dict("Resources")?.dict("XObject")?.stream(first.text);

        if (inner?.dict.name("Subtype") === "Form") {
          read(inner, depth + 1);
        }
      }
    });
  };

  if (look) {
    read(look, 0);
  }

  return { fonts: [...fonts], stroke, looks: looks.size };
}

const tell = (context: DocumentContext, message: string): void =>
  context.warn(new PdfError("invalid-use", message), [message]);

/** The whole text is in the file, and people can make the box larger. So it is no error. */
export const tellTooSmall = (context: DocumentContext): void =>
  tell(context, "A text box is too small for its text, so that viewers do not show the end");

export const tellOneLook = (context: DocumentContext): void =>
  tell(
    context,
    "All words of a text box have the same look now, because nobody can say which of the new ones had another one",
  );

/** Draw a text box with another text, in the look that the file says. False if it needs letters that no font here has. */
export function redrawTextBox({ page, dict, opacity, box }: PdfAnnotation, text: string): boolean {
  const { context, matrix } = page;
  const toLook = matrix.inverse?.andThen(Matrix.translate(-box.x, -box.y));
  const changed = dict.clone().set("Contents", PdfString.ofText(text));
  const before = shownIn(dict.dict("AP")?.stream("N"), context);
  const draw = toLook && textBoxOf(changed, toLook, context, before, () => tellTooSmall(context));

  if (!draw) {
    return false;
  }

  if (before.looks > 1) {
    tellOneLook(context);
  } else if (before.fonts.length > 0 && !canWrite(before.fonts, text)) {
    tell(
      context,
      "A text box has another font now, because the one in the file does not have all letters for it",
    );
  }

  const look = newAppearance(context, box, matrix);

  drawGroup(look, { opacity }, draw);
  dict.set("AP", new PdfDict({ N: look.ref }));

  return true;
}

/** Lay out a text, if there are fonts for all of its letters. */
function tryToLayOut(lay: () => TextLayout): TextLayout | undefined {
  try {
    const layout = lay();

    return layout.missing.length === 0 ? layout : undefined;
  } catch (error) {
    if (error instanceof PdfError) {
      return undefined;
    }

    throw error;
  }
}

/**
 * The box as people see it who read the text, which can be turned to the left by quarters. `/Rotate` is
 * not in the standard, but Acrobat writes it, and Firefox and MuPDF read it.
 */
function frameOf(
  { x, y, width, height }: Box,
  degrees: number,
): { width: number; height: number; transform: Matrix } {
  const [right, top] = [x + width, y + height];

  // From its top left corner on, with y going down
  switch (((degrees % 360) + 360) % 360) {
    case 90:
      return { width: height, height: width, transform: new Matrix(0, 1, 1, 0, x, y) };
    case 180:
      return { width, height, transform: new Matrix(-1, 0, 0, 1, right, y) };
    case 270:
      return { width: height, height: width, transform: new Matrix(0, -1, -1, 0, right, top) };
    default:
      return { width, height, transform: new Matrix(1, 0, 0, -1, x, top) };
  }
}
