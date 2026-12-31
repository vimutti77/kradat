/** Writes what form fields look like (ISO 32000-1, 12.7.3.3). */

import type { DocumentContext } from "../document/context";
import type { Canvas, Drawable } from "../graphics/canvas";
import { drawGroup } from "../graphics/draw-group";
import { drawObject, drawStamp } from "../graphics/draw-image";
import { type Box, boxFromArray, Matrix } from "../graphics/matrix";
import { readContent } from "../graphics/read-content";
import { PdfStamp } from "../graphics/stamp";
import { ByteBuffer } from "../syntax/bytes";
import { decodeStream } from "../syntax/filters";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, type PdfRef, PdfStream } from "../syntax/values";
import type { Drawing } from "./field-text";
import { drawFrame, type Frame, readFrame, visibleBox } from "./frame";

/** Make a drawing for a field. */
export function drawWidget(
  context: DocumentContext,
  frame: Frame,
  draw: (stamp: PdfStamp) => void,
): PdfRef {
  const stamp = new PdfStamp(context, frame.width, frame.height, true);

  if (frame.turn.a !== 1) {
    stamp.dict.set("Matrix", frame.turn.toArray());
  }

  draw(stamp);
  // Not only when the document is saved: the next change reads it, to keep the background
  stamp.write();

  return stamp.ref;
}

/** Show a drawing in a field, as large as the field is. Gives how it looks then. */
export function setLook(
  context: DocumentContext,
  widget: PdfDict,
  drawing: PdfStamp,
  background?: (canvas: Canvas, frame: Frame) => void,
): PdfRef | undefined {
  const frame = readFrame(widget);
  const { width, height } = frame;

  if (width <= 0 || height <= 0) {
    return undefined;
  }

  const look = drawWidget(context, frame, stamp => {
    background?.(stamp, frame);
    drawStamp(stamp, { stamp: drawing, x: 0, y: 0 }, { width, height });
  });

  widget.set("AP", new PdfDict({ N: look }));

  return look;
}

/** Show the picture of a field in another place, as large as that is. */
export function copyPicture(
  context: DocumentContext,
  widget: PdfDict,
  picture: PdfStream,
): PdfRef | undefined {
  const frame = readFrame(widget);
  const drawing = pictureAt(context, frame, picture);

  return drawing && drawWidget(context, frame, stamp => drawObject(stamp, drawing, { x: 0, y: 0 }));
}

/** The picture of a field, as large as this one or another one is. Undefined if nobody could see it. */
export function pictureAt(
  context: DocumentContext,
  { width, height }: Frame,
  picture: PdfStream,
): Drawable | undefined {
  const box = boxFromArray(picture.dict.numbers("BBox"));
  // The page of the other one can be turned in another way
  const upright = (Matrix.from(picture.dict.numbers("Matrix")) ?? Matrix.identity).inverse;

  return box && box.width > 0 && box.height > 0 && upright && width > 0 && height > 0
    ? {
        ref: formRef(picture, context.objects),
        ...{ width, height },
        toUnit: upright.andThen(toUnitOf(box)),
      }
    : undefined;
}

/** The reference to a drawing, for what draws it. */
export function formRef(drawing: PdfStream, objects: ObjectStore): PdfRef {
  // Annotations do not need them, but other objects do
  if (!drawing.dict.has("Subtype")) {
    drawing.dict.set("Type", PdfName.of("XObject")).set("Subtype", PdfName.of("Form"));
  }

  return objects.refOf(drawing) ?? objects.add(drawing);
}

/** From the units of a drawing to a square with the size 1, for which the way down is y. */
export const toUnitOf = ({ x, y, width, height }: Box): Matrix =>
  Matrix.translate(-x, -y)
    .andThen(Matrix.scale(1 / width, -1 / height))
    .andThen(Matrix.translate(0, 1));

/**
 * Show other content in a field.
 *
 * @param keepsBackground Whether to leave everything else as it is. Otherwise it is drawn anew
 */
export function setContent(
  context: DocumentContext,
  widget: PdfDict,
  frame: Frame,
  content: Drawing,
  keepsBackground: boolean,
): void {
  if (frame.width <= 0 || frame.height <= 0) {
    // Some fields are only there to keep a value
    widget.delete("AP");

    return;
  }

  const background = keepsBackground ? backgroundOf(context, widget, frame) : undefined;
  const look = drawWidget(context, frame, stamp => {
    if (background) {
      drawObject(stamp, background, { x: 0, y: 0 });
    } else {
      drawFrame(stamp, frame);
    }

    markContent(stamp, () => drawGroup(stamp, { clip: visibleBox(frame) }, content));
  });

  widget.set("AP", new PdfDict({ N: look }));
}

/**
 * The box around the sign of a check box, from how it looks when it is checked. Files do not have to say its colors, and
 * some have no other drawing with it. Undefined if there is nothing that tells the two apart.
 */
export function boxAround(
  context: DocumentContext,
  frame: Frame,
  picture: PdfStream,
): Drawable | undefined {
  const box = boxFromArray(picture.dict.numbers("BBox"));
  const drawing = box && withoutContent(picture, box, true);

  return drawing && pictureAt(context, frame, drawing);
}

/** Put a mark around the content of a field, so that programs can find and replace it. */
export function markContent(stamp: PdfStamp, draw: () => void): void {
  stamp.target().out.value(PdfName.of("Tx")).op("BMC");
  draw();
  stamp.target().out.op("EMC");
}

const TEXT = new Set(["Tj", "TJ", "'", '"']);
const PAINT = new Set(["f", "F", "f*", "B", "B*", "b", "b*", "S", "s", "sh", "Do", "BI"]);

/**
 * What a field shows apart from its content, which has a mark around it. Files can have more
 * there than the colors that they name for the field.
 */
function backgroundOf(
  context: DocumentContext,
  widget: PdfDict,
  frame: Frame,
): Drawable | undefined {
  const old = widget.dict("AP")?.get("N");
  const box = old instanceof PdfStream ? boxFromArray(old.dict.numbers("BBox")) : undefined;

  if (!(old instanceof PdfStream) || !box) {
    return undefined;
  }

  const turn = Matrix.from(old.dict.numbers("Matrix")) ?? Matrix.identity;
  const isSame =
    Math.abs(box.width - frame.width) < 0.5 &&
    Math.abs(box.height - frame.height) < 0.5 &&
    turn.a === frame.turn.a &&
    turn.b === frame.turn.b;

  const drawing = isSame ? withoutContent(old, box, false) : undefined;

  return drawing && pictureAt(context, frame, drawing);
}

/**
 * What a drawing has apart from the content with a mark around it, or undefined if that is nothing.
 *
 * @param isSign Whether the content is only a sign. Without a mark, it is what the drawing has as text
 */
function withoutContent(old: PdfStream, box: Box, isSign: boolean): PdfStream | undefined {
  const bytes = decodeStream(old).data;
  const rest = new ByteBuffer();
  let [depth, hasMark, hasPaint, hasText] = [0, false, false, false];

  readContent(bytes, (operator, operands, start, end) => {
    if (operator === "BMC" || operator === "BDC") {
      const [tag] = operands;

      if (depth > 0) {
        depth++;
      } else if (!hasMark && tag instanceof PdfName && tag.text === "Tx") {
        [hasMark, depth] = [true, 1];
      }
    }

    if (depth === 0) {
      hasPaint ||= PAINT.has(operator);
      hasText ||= TEXT.has(operator);

      if (!isSign || !TEXT.has(operator)) {
        rest.append(bytes.subarray(start, end));
      }
    } else if (operator === "EMC") {
      depth--;
    }
  });

  if (!hasPaint || (isSign ? !hasMark && !hasText : !hasMark || hasText)) {
    return undefined;
  }

  const dict = new PdfDict({
    Type: PdfName.of("XObject"),
    Subtype: PdfName.of("Form"),
    BBox: [box.x, box.y, box.x + box.width, box.y + box.height],
    Resources: old.dict.raw("Resources"),
  });
  let drawing = new PdfStream(dict, rest.finish());
  const seen = new Set<PdfStream>();

  // From the second change on, it is the drawing that this function made before. One more around it each time would be too
  // many for viewers
  for (
    let inner = onlyDrawingIn(drawing);
    inner && !seen.has(inner);
    inner = onlyDrawingIn(inner)
  ) {
    seen.add(inner);
    drawing = inner;
  }

  return drawing;
}

/** The drawing in another one that has nothing else, and is as large. */
function onlyDrawingIn({ dict, data }: PdfStream): PdfStream | undefined {
  const [names, others]: [PdfName[], string[]] = [[], []];
  let place = Matrix.identity;

  if (["Matrix", "Group", "OC"].some(key => dict.has(key))) {
    return undefined;
  }

  readContent(decodeStream(new PdfStream(dict, data)).data, (operator, operands) => {
    const [first] = operands;

    if (operator === "Do" && first instanceof PdfName) {
      names.push(first);
    } else if (operator === "cm") {
      place = (Matrix.from(operands.filter(value => typeof value === "number")) ?? place).andThen(
        place,
      );
    } else if (operator !== "q" && operator !== "Q") {
      others.push(operator);
    }
  });

  const outer = boxFromArray(dict.numbers("BBox"));
  const inner = dict
    .dict("Resources")
    ?.dict("XObject")
    ?.stream(names[0]?.text ?? "");
  const box = inner && boxFromArray(inner.dict.numbers("BBox"));

  if (names.length !== 1 || others.length > 0 || !outer || !box || inner.dict.has("Matrix")) {
    return undefined;
  }

  const [from, to] = [
    place.apply({ x: box.x, y: box.y }),
    place.apply({ x: box.x + box.width, y: box.y + box.height }),
  ];
  const isSame = [
    from.x - outer.x,
    from.y - outer.y,
    to.x - outer.x - outer.width,
    to.y - outer.y - outer.height,
  ].every(distance => Math.abs(distance) < 0.5);

  return isSame ? inner : undefined;
}
