/** Puts the picture and the text of a button next to each other (ISO 32000-1, Table 189). */

import type { Drawable } from "../graphics/canvas";
import type { DrawingContext } from "../graphics/context";
import { drawObject } from "../graphics/draw-image";
import { drawText } from "../graphics/draw-text";
import { type Box, boxFromArray, Matrix, type Point } from "../graphics/matrix";
import { layOut } from "../graphics/text-layout";
import type { PdfDict, PdfStream } from "../syntax/values";
import { type Drawing, type FieldTextLook, oneLine, ROOM, USUAL } from "./field-text";
import { type Frame, innerBox } from "./frame";
import { formRef, toUnitOf } from "./widget-look";

/** What `/TP` says: whether there is only the picture, or where the text is, seen from it */
const [ONLY_PICTURE, BELOW, ABOVE, RIGHT, LEFT, ON_PICTURE] = [1, 2, 3, 4, 5, 6];

/** The picture of a button. Undefined if the button shows only its text. */
export function iconOf(widget: PdfDict): PdfStream | undefined {
  const look = widget.dict("MK");
  const place = look?.number("TP") ?? 0;

  return place >= ONLY_PICTURE && place <= ON_PICTURE ? look?.stream("I") : undefined;
}

/** The picture of a button with its text. */
export function fitWithIcon(
  icon: PdfStream,
  text: string,
  frame: Frame,
  widget: PdfDict,
  { fonts, size, color }: FieldTextLook,
  context: DrawingContext,
): Drawing {
  const look = widget.dict("MK");
  const place = look?.number("TP");
  const area = innerBox(frame);
  const layout = layOut(
    place === ONLY_PICTURE ? "" : oneLine(text),
    { font: fonts, fontSize: size || Math.min(USUAL, area.height / 2 / ROOM), color },
    context,
  );
  // The text takes as much as it needs, and the picture gets the rest
  const [words, rest] = [{ ...area }, { ...area }];

  if (place === BELOW || place === ABOVE) {
    words.height = Math.min(layout.height, area.height);
    rest.height -= words.height;
    (place === BELOW ? words : rest).y += place === BELOW ? rest.height : words.height;
  } else if (place === RIGHT || place === LEFT) {
    words.width = Math.min(layout.width, area.width);
    rest.width -= words.width;
    (place === RIGHT ? words : rest).x += place === RIGHT ? rest.width : words.width;
  }

  const picture = fitPicture(icon, rest, look?.dict("IF"), context);

  context.accept(layout);

  return canvas => {
    if (picture) {
      drawObject(canvas, picture.drawing, picture.at);
    }

    drawText(canvas, {
      layout,
      x: words.x + (words.width - layout.width) / 2,
      y: words.y + (words.height - layout.height) / 2,
    });
  };
}

/** A picture in a box, as large as the file wants it there (Table 247). Undefined if nobody could see it. */
function fitPicture(
  icon: PdfStream,
  space: Box,
  fit: PdfDict | undefined,
  { objects }: DrawingContext,
): { drawing: Drawable; at: Point } | undefined {
  const box = boxFromArray(icon.dict.numbers("BBox"));
  const matrix = Matrix.from(icon.dict.numbers("Matrix")) ?? Matrix.identity;
  const own = box && matrix.applyToBox(box);

  if (!own || !(own.width > 0 && own.height > 0 && space.width > 0 && space.height > 0)) {
    return undefined;
  }

  const [across, down] = [space.width / own.width, space.height / own.height];
  const both = Math.min(across, down);
  const when = fit?.name("SW");
  const stays = when === "N" || (when === "B" && both >= 1) || (when === "S" && both <= 1);
  const isStretched = fit?.name("S") === "A";
  const width = own.width * (stays ? 1 : isStretched ? across : both);
  const height = own.height * (stays ? 1 : isStretched ? down : both);
  // How much of the free space is at the left and at the bottom
  const [left = 0.5, bottom = 0.5] = fit?.numbers("A") ?? [];

  return {
    drawing: { ref: formRef(icon, objects), width, height, toUnit: toUnitOf(own) },
    at: {
      x: space.x + (space.width - width) * left,
      y: space.y + (space.height - height) * (1 - bottom),
    },
  };
}
