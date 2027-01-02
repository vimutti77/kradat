import type { PdfPage } from "../document/page";
import type { Drawable, PictureOptions } from "../graphics/canvas";
import { type Color, componentsOf } from "../graphics/color";
import { drawGroup } from "../graphics/draw-group";
import { drawObject, type PlacedStamp, sizeFor } from "../graphics/draw-image";
import { drawPath, drawRectangle } from "../graphics/draw-shapes";
import { drawText, type PlacedText } from "../graphics/draw-text";
import { firstColor } from "../graphics/gradient";
import {
  type Box,
  boxAround,
  boxFromArray,
  boxToArray,
  type Point,
  toPoint,
} from "../graphics/matrix";
import type { PdfStamp } from "../graphics/stamp";
import {
  contentFrom,
  layOut,
  type TextContent,
  type TextLayout,
  type TextOptions,
} from "../graphics/text-layout";
import { checkPlace, strokeOf } from "../graphics/values";
import { PdfError } from "../syntax/errors";
import { nameFrom, needKind, optionsOf, textFrom } from "../syntax/options";
import { PdfDict, PdfName, type PdfRef, toDict } from "../syntax/values";
import { type Area, checkArea, quadsOf } from "../text/page-text";
import {
  addAnnotation,
  addComment,
  type AnnotationOptions,
  assign,
  commentEntries,
  quadPoints,
} from "./add-annotation";
import { annotationOf, PdfAnnotation, PdfTextMarkup } from "./annotation";
import { newAppearance } from "./appearance";
import { type AddAttachmentOptions, type NamedFile, newFile } from "./attached-file";
import { writeDefaultAppearance } from "./default-appearance";
import { drawMarkup, markupColor, type MarkupStyle, markupStyleOf } from "./markup";
import { usualNameOf } from "./named-fonts";
import { scaleOf } from "./shapes";
import { tellOneLook, tellTooSmall } from "./text-box";

export interface AddMarkupOptions extends AnnotationOptions {
  /** How to mark the text. Defaults to `Highlight` */
  style?: MarkupStyle;
  /** The color of the mark. Defaults to yellow for highlights, and to red for lines */
  color?: Color;
}

/** The text of a note, and where to put its icon */
export interface PlacedNote extends Point {
  /** The text that viewers show for the note */
  contents: string;
}

export interface AddNoteOptions extends Omit<AnnotationOptions, "contents"> {
  /** The color of the icon. Defaults to yellow */
  color?: Color;
}

export interface AddTextBoxAnnotationOptions
  extends Omit<AnnotationOptions, "contents">, TextOptions {
  /**
   * The width in points. Defaults to what the text needs, even if you change the `contents` before
   * you save the document
   */
  width?: number;
  /** The height in points. Defaults to what the text needs, as for `width` */
  height?: number;
  /** The space between the text and the border, in points. Defaults to 4 */
  padding?: number;
  /** The color of the area. Without it, the area is transparent */
  fill?: Color;
  /** The color of the border. Without it, there is no border */
  stroke?: Color;
  /** The width of the border, in points. Defaults to 1 */
  strokeWidth?: number;
}

/** A file, and where to put its icon */
export interface PlacedFile extends NamedFile, Point {}

export interface AddFileAnnotationOptions extends AnnotationOptions, AddAttachmentOptions {
  /**
   * The text that viewers show for the file. Defaults to the `description`, or the name of the file
   */
  contents?: string;
  /** The color of the paper clip. Defaults to dark gray */
  color?: Color;
}

export interface AddReplyOptions {
  /** The author of the reply. Without it, there is no name */
  author?: string;
}

export interface AddStampAnnotationOptions
  extends AnnotationOptions, Omit<PictureOptions, "blend" | "rotate" | "opacity" | "tag" | "alt"> {}

/** Notes have the same size in all viewers */
const NOTE_SIZE = 20;
const CLIP =
  "M 14 6 V 13.5 A 4 4 0 0 1 6 13.5 V 5 A 2.75 2.75 0 0 1 11.5 5 V 13 A 1.25 1.25 0 0 1 9 13 V 6.5";

/**
 * Highlight, underline or cross out text.
 *
 * @param area A match of `findText()`, or a box
 */
export function addMarkup(
  page: PdfPage,
  area: Area,
  options: AddMarkupOptions = {},
): PdfTextMarkup {
  options = optionsOf(options, page.context);

  checkArea(page, area);

  const { context } = page;
  const style = markupStyleOf(options.style, context);
  const { color = markupColor(style) } = options;
  const quads = quadsOf(area, page);
  const box = boxAround(quads.flat());

  return addComment(
    page,
    PdfTextMarkup,
    style,
    box,
    options,
    () => ({ C: [...componentsOf(color, context)], QuadPoints: quadPoints(page, quads) }),
    (look, { annotation, opacity }) =>
      drawMarkup(
        look,
        quads.map(([a, b, c, d]) => [
          within(box, a),
          within(box, b),
          within(box, c),
          within(box, d),
        ]),
        { style, color: annotation.color, opacity },
      ),
  );
}

/** Add a note to a page: an icon that shows a text when people point to it. */
export function addNote(
  page: PdfPage,
  note: PlacedNote,
  options: AddNoteOptions = {},
): PdfAnnotation<"Text"> {
  options = optionsOf(options, page.context);

  const { author, color = "#ffe100", opacity, tag } = options;
  const contents = textFrom(note.contents, "contents of a note", page.context);
  const { x, y } = toPoint(note);

  return addComment(
    page,
    PdfAnnotation<"Text">,
    "Text",
    { x, y, width: NOTE_SIZE, height: NOTE_SIZE },
    { author, contents, opacity, tag },
    () => ({ C: [...componentsOf(color, page.context)], Name: PdfName.of("Note") }),
    (look, { annotation, opacity }) =>
      drawGroup(look, { opacity }, () => {
        drawPath(look, "M 2 2 H 18 V 13 L 13 18 H 2 Z", {
          fill: annotation.color,
          stroke: "#333",
          join: "round",
        });
        drawPath(look, "M 18 13 H 13 V 18", { stroke: "#333", join: "round" });
        drawPath(look, "M 5 6 H 15 M 5 9 H 15 M 5 12 H 10", { stroke: "#333" });
      }),
  );
}

/** Add a text box to a page. People can move and change it, unlike the text of `drawText()`. */
export function addTextBoxAnnotation(
  page: PdfPage,
  text: PlacedText,
  options: AddTextBoxAnnotationOptions = {},
): PdfAnnotation<"FreeText"> {
  options = optionsOf(options, page.context);

  checkPlace(page, text);

  const { x, y } = toPoint(text);
  const { padding = 4, fill, stroke, author, opacity, tag, ...style } = options;
  const { context, matrix } = page;
  const content = contentFrom(text.text, context);
  const { strokeWidth = 1 } = strokeOf({ strokeWidth: options.strokeWidth }, context);
  const inner = (size: number | undefined) => size && Math.max(0, size - 2 * padding);
  const boxFor = (text: TextContent): { layout: TextLayout; width: number; height: number } => {
    const layout = layOut(
      text,
      // Nothing in it can have a link, so nothing should look like one
      { ...style, width: inner(options.width), height: inner(options.height), linkStyle: false },
      context,
    );

    if (layout.rest !== undefined) {
      tellTooSmall(context);
    }

    return {
      layout,
      width: options.width ?? layout.width + 2 * padding,
      height: options.height ?? layout.height + 2 * padding,
    };
  };
  const { layout, width, height } = boxFor(content);
  const line = stroke ? strokeWidth : 0;
  const { fontSize: size = 12 } = style;
  const font = layout.lines[0]?.fragments[0]?.font;
  const contents =
    typeof content === "string"
      ? content
      : content.map(run => (typeof run === "string" ? run : run.text)).join("");
  const draw = (look: PdfStamp, layout: TextLayout, opacity: number | undefined) =>
    drawGroup(look, { opacity }, () => {
      const box = {
        x: line / 2,
        y: line / 2,
        width: look.width - line,
        height: look.height - line,
      };
      // A text without a width is aligned to its position, and can be to the left of it
      const left = Math.min(0, ...layout.lines.map(({ x }) => x));

      if (fill || stroke) {
        drawRectangle(look, box, { fill, stroke, strokeWidth: line });
      }

      drawText(look, { layout, x: padding - left, y: padding });
    });

  const annotation = addComment(
    page,
    PdfAnnotation<"FreeText">,
    "FreeText",
    { x, y, width, height },
    { contents, author, opacity, tag },
    () => ({
      // Which font it is written with again when someone changes it (12.5.6.6)
      DA: writeDefaultAppearance(
        {
          font: font && usualNameOf(font),
          size: (typeof size === "number" && size > 0 ? size : 12) * scaleOf(matrix),
          // That cannot be a gradient
          color: firstColor(style.color) ?? "#000",
        },
        // Whoever has to know that the color is none hears of it when the text is drawn
        { report: () => {} },
      ),
      Q: ["left", "center", "right"].indexOf(style.align ?? "left") || undefined,
      C: fill ? [...componentsOf(fill, context)] : undefined,
      BS: new PdfDict({ W: line * scaleOf(matrix) }),
      // Not in the standard, but programs that draw it again look for it (see `frameOf()`)
      Rotate: page.rotation || undefined,
    }),
    (look, comment) => draw(look, layout, comment.opacity),
  );

  // Words that have a look of their own
  let others =
    typeof content === "string"
      ? []
      : content.filter(run => typeof run !== "string" && Object.keys(run).length > 1);

  // The file does not say all of how it looks, such as the font
  annotation.redraw = ({ box, dict, opacity }, words) => {
    const { layout, ...size } = boxFor(words);

    if (others.length > 0) {
      tellOneLook(context);
      others = [];
    }

    // Somebody can have turned the page since then, with everything that is on it
    const look = newAppearance(context, size, matrix);
    const rect = boxFromArray(dict.numbers("Rect"));
    const { x, y } = (rect && matrix.inverse?.applyToBox(rect)) ?? box;

    draw(look, layout, opacity);
    dict.set("AP", new PdfDict({ N: look.ref }));
    dict.set("Rect", boxToArray(matrix.applyToBox({ x, y, ...size })));
  };

  return annotation;
}

/** Add a stamp to a page. People can move and remove it, unlike a stamp of `drawStamp()`. */
export function addStampAnnotation(
  page: PdfPage,
  stamp: PlacedStamp,
  options: AddStampAnnotationOptions = {},
): PdfAnnotation<"Stamp"> {
  options = optionsOf(options, page.context);

  checkPlace(page, stamp);

  const { stamp: drawing } = stamp;
  const { x, y } = toPoint(stamp);

  needKind(drawing, "object", "stamp");

  const { fit } = options;
  const size = sizeFor(drawing, options);

  return addComment(
    page,
    PdfAnnotation<"Stamp">,
    "Stamp",
    { x, y, ...size },
    options,
    () => ({}),
    (look, { opacity }) => drawObject(look, drawing, { x: 0, y: 0 }, { ...size, fit, opacity }),
  );
}

/** Add a file to a page. It appears as a paper clip, and people can open and save the file. */
export function addFileAnnotation(
  page: PdfPage,
  file: PlacedFile,
  options: AddFileAnnotationOptions = {},
): PdfAnnotation<"FileAttachment"> {
  options = optionsOf(options, page.context);

  const { author, color = "#333", opacity, tag } = options;
  const { context } = page;
  const { x, y } = toPoint(file);
  const name = nameFrom(file.name, "name of a file", context);
  const { contents = options.description ?? name } = options;

  return addComment(
    page,
    PdfAnnotation<"FileAttachment">,
    "FileAttachment",
    { x, y, width: NOTE_SIZE, height: NOTE_SIZE },
    { author, contents, opacity, tag },
    () => ({
      C: [...componentsOf(color, context)],
      Name: PdfName.of("Paperclip"),
      FS: context.objects.add(newFile({ name, data: file.data }, options, context)),
    }),
    (look, { annotation, opacity }) =>
      drawPath(look, CLIP, { stroke: annotation.color, strokeWidth: 1.5, opacity, cap: "round" }),
  );
}

/**
 * Reply to a comment. Viewers list the replies with the comment, and show nothing on the page. If
 * the comment belongs to another one, the reply can go to that one, because viewers look there. An
 * example is a line through a text that belongs to the new text.
 *
 * @param contents The text of the reply
 */
export function addReply(
  comment: PdfAnnotation,
  contents: string,
  options: AddReplyOptions = {},
): PdfAnnotation<"Text"> {
  const { page, type, box } = comment;
  const { author } = optionsOf(options, page.context);

  contents = textFrom(contents, "contents of a reply", page.context);

  const { context, matrix } = page;
  const items = page.dict.array("Annots") ?? [];
  // Viewers look for the answers to a group at its first comment (12.5.6.2)
  const first = comment.dict.name("RT") === "Group" ? comment.dict.dict("IRT") : undefined;
  const dict = first && annotationOf(page, first) ? first : comment.dict;
  const problem =
    type === "Link"
      ? "A link cannot have replies"
      : items.some(item => toDict(item) === dict)
        ? undefined
        : "The comment was removed from its page, so it cannot have replies";

  return addAnnotation(
    page,
    PdfAnnotation<"Text">,
    "Text",
    problem
      ? new PdfError("invalid-use", problem)
      : { x: box.x + box.width / 2, y: box.y + box.height / 2, width: 0, height: 0 },
    undefined,
    (reply, place) =>
      assign(reply.dict, {
        ...commentEntries({ contents, author }),
        Name: PdfName.of("Comment"),
        IRT: refTo(page, dict),
        RT: PdfName.of("R"),
        // Without a look, Chrome and Firefox would draw a sign over the comment, although it has no size
        AP: new PdfDict({ N: newAppearance(context, place, matrix).ref }),
      }),
    endOf(page, dict),
  );
}

/** The last answer to a comment, or to its last answer. The comment if there is none. */
function endOf(page: PdfPage, comment: PdfDict): PdfDict {
  const seen = new Set([comment]);
  let last = comment;

  for (;;) {
    const next = annotationOf(page, last)?.replies.at(-1)?.dict;

    // Damaged files can have comments that answer each other
    if (!next || seen.has(next)) {
      return last;
    }

    seen.add(next);
    last = next;
  }
}

/** The reference to an annotation, which some files have themselves in the list of the page */
function refTo({ context, dict }: PdfPage, annotation: PdfDict): PdfRef {
  const known = context.objects.refOf(annotation);

  if (known) {
    return known;
  }

  const ref = context.objects.add(annotation);

  dict.set(
    "Annots",
    dict.array("Annots")?.map(item => (item === annotation ? ref : item)),
  );

  return ref;
}

const within = (box: Box, { x, y }: Point): Point => ({ x: x - box.x, y: y - box.y });
