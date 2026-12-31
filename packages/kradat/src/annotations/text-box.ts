/** Text boxes of which the file does not say how they look (ISO 32000-1, 12.5.6.6). */

import type { DocumentContext } from "../document/context";
import { ExistingFont } from "../fonts/existing-font";
import type { Font } from "../fonts/font";
import type { Canvas } from "../graphics/canvas";
import { type Color, colorFrom, toRgb } from "../graphics/color";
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
  const { font, ...said } = readDefaultAppearance(dict.string("DA"));
  // What people saw counts more, as in Firefox
  const { size = said.size, color = said.color } = before ?? {};
  const fill = colorFrom(dict.numbers("C"));
  const stroke = before?.stroke ?? color;
  // Without a width in the file, it would be 1 (12.5.4), but many programs mean that there is no line
  const hasLine = ["BS", "Border"].some(key => dict.has(key)) || before?.hasLine !== false;
  const line = strokeWidth > 0 && hasLine ? { stroke, strokeWidth, dash } : undefined;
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
      "A text box has another font now, because the font in the file does not have all letters of the new text",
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
  /** Those of the text, if all of it has the same */
  readonly size?: number;
  readonly color?: Color;
  /** Whether there is a line around it */
  readonly hasLine: boolean;
  /** The color of that line, if it is a plain one */
  readonly stroke?: Color;
  /** Whether some of its words look different from others */
  readonly hasLooks: boolean;
}

/** What counts at one place of a drawing */
interface State {
  readonly font?: Font;
  readonly size: number;
  /** How much larger everything is */
  readonly scale: number;
  /** The numbers of the color */
  readonly fill: readonly number[];
  /** Whether that is gray, RGB or CMYK */
  readonly isPlain: boolean;
  readonly line?: Color;
}

/** What was drawn here, by its place in the file. The drawing itself is only written when the document is saved */
const drawn = new WeakMap<PdfRef, Shown>();

/** What a matrix does to the size of a text, also if it turns it. */
const scaleBy = ([a = 1, b = 0, c = 0, d = 1]: readonly number[] = []): number =>
  Math.sqrt(Math.abs(a * d - b * c));

const areaOf = ([left = 0, bottom = 0, right = 0, top = 0]: readonly number[] = []): number =>
  Math.abs((right - left) * (top - bottom));

/** How a text box looks. `/DA` has no color for the line, and often another font, size or color than what is drawn. */
function shownIn(dict: PdfDict, context: DocumentContext): Shown {
  const look = dict.dict("AP")?.stream("N");
  const text = dict.text("Contents") ?? "";
  const fonts = new Set<Font>();
  const looks = new Map<string, { size: number; color?: Color }>();
  // Damaged files can have drawings that contain themselves, and nothing new is in the second one
  const seen = new Set<PdfStream>();
  let hasLine = false;
  let stroke: Color | undefined;

  const read = (drawing: PdfStream, scale: number): void => {
    seen.add(drawing);

    let state: State = { size: 0, scale, fill: [0], isPlain: true, line: "#000" };
    let textScale = 1;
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

        state = { ...state, font, size: numbers[0] ?? 0 };
      } else if (operator === "cm") {
        state = { ...state, scale: state.scale * scaleBy(numbers) };
      } else if (operator === "BT") {
        textScale = 1;
      } else if (operator === "Tm") {
        textScale = scaleBy(numbers);
      } else if (["Tj", "TJ", "'", '"'].includes(operator)) {
        const { fill, isPlain } = state;
        const size = Math.abs(state.size) * textScale * state.scale;
        const parts = isPlain ? toRgb(fill) : fill;

        // Programs round the sizes, and can write a color in several ways
        looks.set([size.toFixed(1), ...parts.map(part => part.toFixed(2))].join(), {
          size: Number(size.toFixed(3)),
          color: isPlain ? colorFrom(fill) : undefined,
        });

        if (state.font) {
          fonts.add(state.font);
        }
      } else if (["g", "rg", "k"].includes(operator)) {
        state = { ...state, fill: numbers, isPlain: true };
      } else if (operator === "cs") {
        // The numbers of the others mean something else, such as how much there is of a special ink
        const isPlain = first instanceof PdfName && /^Device(?:Gray|RGB|CMYK)$/.test(first.text);

        state = { ...state, fill: [0], isPlain };
      } else if (["sc", "scn"].includes(operator)) {
        state = { ...state, fill: numbers };
      } else if (["G", "RG", "K"].includes(operator)) {
        state = { ...state, line: colorFrom(numbers) };
      } else if (["CS", "SC", "SCN"].includes(operator)) {
        // Such as a gradient
        state = { ...state, line: undefined };
      } else if (["S", "s", "B", "B*", "b", "b*"].includes(operator)) {
        // Later ones can be below words
        if (looks.size === 0) {
          hasLine = true;
          stroke ??= state.line;
        }
      } else if (operator === "Do" && first instanceof PdfName) {
        const inner = drawing.dict.dict("Resources")?.dict("XObject")?.stream(first.text);

        if (inner?.dict.name("Subtype") === "Form" && !seen.has(inner)) {
          read(inner, state.scale * scaleBy(inner.dict.numbers("Matrix")));
        }
      }
    });
  };

  if (look) {
    const [shown, own] = [areaOf(dict.numbers("Rect")), areaOf(look.dict.numbers("BBox"))];

    // Viewers make it as large as the box (Algorithm 8.1)
    read(look, own > 0 && shown > 0 ? Math.sqrt(shown / own) : 1);
  }

  const all = [...fonts];
  const isChosen = all.some((_, i) => i > 0 && !isNeeded(all.slice(0, i), text));

  const [first] = looks.values();

  return {
    fonts: isChosen ? all.slice(0, 1) : all,
    hasLine,
    stroke,
    hasLooks: isChosen || looks.size > 1,
    ...(looks.size === 1 && first.size > 0 && first),
  };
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
  tell(context, "A text box is too small for its text, so viewers do not show the end of the text");

export const tellOneLook = (context: DocumentContext): void =>
  tell(
    context,
    "All words of a text box have the same look now, because Kradat cannot know which words had another look",
  );

/** Draw a text box with another text, in the look that the file says. */
export function redrawTextBox({ page, dict, opacity, box }: PdfAnnotation, text: string): void {
  const { context, matrix } = page;
  const toLook = matrix.inverse?.andThen(Matrix.translate(-box.x, -box.y));
  const changed = dict.clone().set("Contents", PdfString.ofText(text));
  const look = dict.dict("AP");
  const ref = look?.raw("N");
  const before = (ref instanceof PdfRef ? drawn.get(ref) : undefined) ?? shownIn(dict, context);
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
