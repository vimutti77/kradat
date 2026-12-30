/** Text boxes of which the file does not say how they look (ISO 32000-1, 12.5.6.6). */

import type { DocumentContext } from "../document/context";
import type { Canvas } from "../graphics/canvas";
import { colorFrom } from "../graphics/color";
import { drawGroup } from "../graphics/draw-group";
import { drawRectangle } from "../graphics/draw-shapes";
import { drawText } from "../graphics/draw-text";
import { type Box, Matrix } from "../graphics/matrix";
import { layOut, type TextLayout } from "../graphics/text-layout";
import { PdfError } from "../syntax/errors";
import { PdfDict, PdfString } from "../syntax/values";
import type { PdfAnnotation } from "./annotation";
import { newAppearance } from "./appearance";
import { readDefaultAppearance } from "./default-appearance";
import { chooseFonts, fontNamed } from "./named-fonts";
import { drawLine, innerBoxOf, lookOf, pointsOf, scaleOf } from "./shapes";

/** If the file leaves the size to the viewer, as for fields with several lines */
const USUAL_SIZE = 12;

/**
 * Get what draws a text box as viewers do it: the text in one look, also if the file has another
 * one for some words of it. Undefined if its text needs letters that no font here has.
 *
 * @param tellCut Called if viewers cut off the end of the text
 */
export function textBoxOf(
  dict: PdfDict,
  toPage: Matrix,
  context: DocumentContext,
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
  const line = strokeWidth > 0 ? { stroke: color, strokeWidth, dash } : undefined;
  const text = (dict.text("Contents") ?? "").replace(/\r\n?/g, "\n");
  // As in form fields, where Acrobat has it like that
  const side = 2 * Math.max(1, strokeWidth);
  const form = context.objects.trailer.dict("Root")?.dict("AcroForm");
  const own = fontNamed(font, [form?.dict("DR")], context);
  const layout = tryToLayOut(() =>
    layOut(
      text,
      {
        font: chooseFonts(text, own ? [own] : [], []),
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
        stroke: color,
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

/** The whole text is in the file, and people can make the box larger. So it is no error. */
export function tellTooSmall(context: DocumentContext): void {
  const message = "A text box is too small for its text, so that viewers do not show the end";

  context.warn(new PdfError("invalid-use", message), [message]);
}

/** Draw a text box with another text, in the look that the file says. False if it needs letters that no font here has. */
export function redrawTextBox({ page, dict, opacity, box }: PdfAnnotation, text: string): boolean {
  const { context, matrix } = page;
  const toLook = matrix.inverse?.andThen(Matrix.translate(-box.x, -box.y));
  const changed = dict.clone().set("Contents", PdfString.ofText(text));
  const draw = toLook && textBoxOf(changed, toLook, context, () => tellTooSmall(context));

  if (!draw) {
    return false;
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
