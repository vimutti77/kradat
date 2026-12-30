import type { PdfDocument } from "../document/document";
import type { Canvas, DrawLayoutOptions, Place } from "./canvas";
import type { Color } from "./color";
import { drawLayout, gradientBoxes, linksOf, partsOf, type TextLink } from "./draw-layout";
import { type Gradient, isGradient, type PlacedGradient } from "./gradient";
import type { Point } from "./matrix";
import { checkObject, paint, placeLink, tagFor } from "./paint";
import { setColor, setStroke } from "./stroke";
import { addTag, PdfTag } from "./tags";
import { layOut, type TextContent, type TextLayout, type TextOptions } from "./text-layout";
import { checkPlace } from "./values";

/** A text, and where to draw it. */
export interface PlacedText extends Place {
  /** A text, or a list of texts that look different */
  text: TextContent;
}

/** A text that is laid out already, and where to draw it. */
export interface PlacedLayout extends Place {
  /** What `layoutText()` has given */
  layout: TextLayout;
}

export interface DrawTextOptions extends DrawLayoutOptions, TextOptions {}

/** The gradients of a text, with what each goes over. Undefined for those without colors */
type TextGradients = Map<Gradient, PlacedGradient | undefined>;

/**
 * Divide text into lines without drawing it, to know how much space it needs. Give the result to
 * `drawText()`.
 *
 * @param pdf The document that the text is for, or what to draw it on
 */
export function layoutText(
  pdf: PdfDocument | Canvas,
  content: TextContent,
  options?: TextOptions,
): TextLayout {
  return layOut(content, options, pdf.context);
}

/**
 * Draw text. Lines end at line breaks, and where they are wider than `width`, if that is given.
 * What does not fit into `height` is in `rest` of the result.
 *
 * @example
 * drawText(page, { text: "Hello", x: 40, y: 40 }, { size: 24, width: 300 });
 */
export function drawText(canvas: Canvas, text: PlacedText, options?: DrawTextOptions): TextLayout;
/** Draw text that is laid out already. It has a size and fonts, so these are no options here. */
export function drawText(
  canvas: Canvas,
  layout: PlacedLayout,
  options?: DrawLayoutOptions,
): TextLayout;
export function drawText(
  canvas: Canvas,
  placed: PlacedText | PlacedLayout,
  given: DrawTextOptions = {},
): TextLayout {
  checkPlace(canvas, placed);

  const { context } = canvas;
  const { x, y } = placed;
  const layout = "layout" in placed ? placed.layout : layOut(placed.text, given, context);
  const top = given.baseline ? y - (layout.lines[0]?.baseline ?? 0) : y;
  const options = { ...given, x, y };

  context.accept(layout);
  context.changed(context.fonts);

  const links = linksOf(layout, x, top);

  // Before anything is drawn, so that nothing is left of it if there is an error
  checkLinks(canvas, links);

  const { current } = canvas;
  const gradients: TextGradients = new Map();

  gradientBoxes(layout, x, top)?.forEach((box, gradient) =>
    gradients.set(gradient, context.gradients.place(gradient, box)),
  );

  if (current.marks && links.length > 0) {
    // Parts with a link have a tag of their own, inside of that of the text (14.8.4.4.2)
    const tag = tagFor(canvas, "text", current, options);

    for (const { link, layout: part } of partsOf(layout)) {
      const inside = link && tag && tag.name !== "Link" ? addTag(tag, "Link") : tag;

      paintText(
        canvas,
        part,
        { ...options, alt: undefined, tag: inside ?? "Artifact" },
        top,
        gradients,
      );
    }
  } else {
    paintText(canvas, layout, options, top, gradients);
  }

  return layout;
}

/** Make sure that a text can be drawn, and tell about its missing letters. */
export function acceptText(canvas: Canvas, layout: TextLayout): void {
  checkLinks(canvas, linksOf(layout, 0, 0));
  canvas.context.accept(layout);
}

function checkLinks(canvas: Canvas, links: readonly TextLink[]): void {
  for (const { link } of links) {
    if ("page" in link) {
      checkObject(canvas, link.page.ref);
    }
  }
}

function paintText(
  canvas: Canvas,
  layout: TextLayout,
  options: DrawLayoutOptions & Point,
  top: number,
  gradients: TextGradients,
): void {
  const { x, tag } = options;
  const { context } = canvas;

  // Without colors, it can still be read
  const placed = (color: Color | Gradient = "#000") =>
    (isGradient(color) ? gradients.get(color) : color) ?? "#000";

  const matrix = paint(canvas, "text", options, target => {
    drawLayout(target, context.fonts, layout, x, top, {
      color: color => setColor(target, context, placed(color), "fill"),
      outline: line => setStroke(target, context, line, placed(line.stroke)),
    });

    const left = Math.min(0, ...layout.lines.map(line => line.x));

    return { x: x + left, y: top, width: layout.width, height: layout.height };
  });

  if (!matrix) {
    return;
  }

  for (const link of linksOf(layout, x, top)) {
    placeLink(canvas, {
      ...link,
      matrix,
      layers: canvas.group?.layers ?? [],
      tag: tag instanceof PdfTag ? tag : undefined,
    });
  }
}
