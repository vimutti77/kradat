/** Text boxes of which the file does not say how they look (ISO 32000-1, 12.5.6.6). */

import type { DocumentContext } from "../document/context";
import { ExistingFont } from "../fonts/existing-font";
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
import { PdfDict, PdfName, PdfRef, type PdfStream, PdfString } from "../syntax/values";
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
 * @param before How it looked before somebody gave it this text. Then it is drawn in any case, and what is not as it
 *   should be is told, as for all texts that somebody writes
 */
export function textBoxOf(
  dict: PdfDict,
  toPage: Matrix,
  context: DocumentContext,
  before?: Shown,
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
  const stroke = before?.stroke ?? color;
  const line = strokeWidth > 0 ? { stroke, strokeWidth, dash } : undefined;
  const text = (dict.text("Contents") ?? "").replace(/\r\n?/g, "\n");
  // As in form fields, where Acrobat has it like that
  const side = 2 * Math.max(1, strokeWidth);
  const form = context.objects.trailer.dict("Root")?.dict("AcroForm");
  const named = fontNamed(font, [form?.dict("DR")], context);
  const own = before && canWrite(before.fonts, text) ? before.fonts : named ? [named] : [];
  const lay = () =>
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
    );
  const layout = before ? lay() : tryToLayOut(lay);

  if (before && before.fonts.length > 0 && own !== before.fonts && layout?.missing.length === 0) {
    tell(
      context,
      "A text box has another font now, because the one in the file does not have all letters for it",
    );
  }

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

        if (isCut && before) {
          tellTooSmall(context);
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
  /** Whether some of its words look different from others */
  readonly hasLooks: boolean;
}

/** What was drawn here, by its place in the file. The drawing itself is only written when the document is saved */
const drawn = new WeakMap<PdfRef, Shown>();

/** What else than `/DA` a text box needs to look as before: `/DA` has no color for the line, and often another font. */
function shownIn(look: PdfStream | undefined, text: string, context: DocumentContext): Shown {
  const fonts = new Set<Font>();
  const looks = new Set<string>();
  // Damaged files can have drawings that contain themselves, and nothing new is in the second one
  const seen = new Set<PdfStream>();
  let stroke: Color | undefined;

  const read = (drawing: PdfStream): void => {
    seen.add(drawing);

    let state: { font?: Font; size: string; fill: string; line?: Color } = {
      ...{ size: "", fill: "0,0,0", line: "#000" },
    };
    const outer: Array<typeof state> = [];

    readContent(decodeStream(drawing).data, (operator, operands) => {
      const [first] = operands;
      const numbers = operands.filter(operand => typeof operand === "number");

      if (operator === "q") {
        outer.push(state);
      } else if (operator === "Q") {
        state = outer.pop() ?? state;
      } else if (operator === "Tf" && first instanceof PdfName) {
        const font = fontNamed(first.text, [drawing.dict], context);

        state = { ...state, font, size: numbers.join() };
      } else if (["Tj", "TJ", "'", '"'].includes(operator)) {
        looks.add(`${state.size} ${state.fill}`);

        if (state.font) {
          fonts.add(state.font);
        }
      } else if (operator === "g") {
        // The same as with three numbers
        state = { ...state, fill: [...numbers, ...numbers, ...numbers].join() };
      } else if (["rg", "k", "sc", "scn"].includes(operator)) {
        state = { ...state, fill: numbers.join() };
      } else if (["G", "RG", "K"].includes(operator)) {
        state = { ...state, line: colorFrom(numbers) };
      } else if (["CS", "SC", "SCN"].includes(operator)) {
        // Such as a gradient
        state = { ...state, line: undefined };
      } else if (["S", "s", "B", "B*", "b", "b*"].includes(operator)) {
        // Later ones can be below words
        stroke ??= looks.size === 0 ? state.line : undefined;
      } else if (operator === "Do" && first instanceof PdfName) {
        const inner = drawing.dict.dict("Resources")?.dict("XObject")?.stream(first.text);

        if (inner?.dict.name("Subtype") === "Form" && !seen.has(inner)) {
          read(inner);
        }
      }
    });
  };

  if (look) {
    read(look);
  }

  const all = [...fonts];
  const isChosen = all.some((_, i) => i > 0 && !isNeeded(all.slice(0, i), text));

  return { fonts: isChosen ? all.slice(0, 1) : all, stroke, hasLooks: isChosen || looks.size > 1 };
}

/**
 * Whether a text needs one more font, because those before it do not have all of its letters. Nobody can say that of
 * fonts of which the file has only a part.
 */
const isNeeded = (before: readonly Font[], text: string): boolean =>
  !before.some(({ file }) => file instanceof ExistingFont && file.isSubset) &&
  !canWrite(before, text);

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

/** Draw a text box with another text, in the look that the file says. */
export function redrawTextBox({ page, dict, opacity, box }: PdfAnnotation, text: string): void {
  const { context, matrix } = page;
  const toLook = matrix.inverse?.andThen(Matrix.translate(-box.x, -box.y));
  const changed = dict.clone().set("Contents", PdfString.ofText(text));
  const look = dict.dict("AP");
  const ref = look?.raw("N");
  const before =
    (ref instanceof PdfRef ? drawn.get(ref) : undefined) ??
    shownIn(look?.stream("N"), dict.text("Contents") ?? "", context);
  const draw = toLook && textBoxOf(changed, toLook, context, before);

  if (!draw) {
    // Nobody can see anything on a page like that
    return;
  }

  const next = newAppearance(context, box, matrix);

  drawGroup(next, { opacity }, draw);
  dict.set("AP", new PdfDict({ N: next.ref }));
  drawn.set(next.ref, { ...before, hasLooks: false });

  if (before.hasLooks) {
    tellOneLook(context);
  }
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
