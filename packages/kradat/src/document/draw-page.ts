import type { Canvas, PictureOptions, Place } from "../graphics/canvas";
import { drawObject } from "../graphics/draw-image";
import { type Box, boxToArray, Matrix } from "../graphics/matrix";
import { needKind } from "../syntax/options";
import { PdfDict, PdfName, type PdfRef, PdfStream, type PdfValue } from "../syntax/values";
import type { DocumentContext } from "./context";
import { copyLayers } from "./layers";
import type { PdfPage } from "./page";
import {
  ownResources,
  pageContent,
  pageResources,
  withoutMarks,
  withoutMarksInside,
} from "./page-content";

/** A page, and where to draw it. */
export interface PlacedPage extends Place {
  /** A page of this document, or of another one */
  page: PdfPage;
}

/**
 * Draw a page of this document or of another one, as it looks now. Links, form fields and other
 * annotations do not come along. Without a size, it is as large as it is itself. Gives the box that it
 * takes.
 *
 * @example
 * k.drawPage(cover, { page: other.pages[0], x: 40, y: 40 }, { width: 200 });
 */
export function drawPage(canvas: Canvas, page: PlacedPage, options: PictureOptions = {}): Box {
  const { page: source } = page;

  needKind(source, "object", "page");

  const { width, height, matrix } = source;

  return drawObject(
    canvas,
    {
      ref: formIn(canvas.context, source),
      width,
      height,
      toUnit: (matrix.inverse ?? Matrix.identity).andThen(Matrix.scale(1 / width, 1 / height)),
    },
    page,
    options,
  );
}

/** The page as a form XObject of a document (8.10). */
function formIn(target: DocumentContext, page: PdfPage): PdfRef {
  const { context, entry, forms } = page;

  context.settle();

  const known = forms.get(target);
  // In the same document, changes of fonts and images need no new copy of the page
  const revision = target === context ? (page.content?.revision ?? 0) : context.revision;

  if (known?.revision === revision) {
    return known.ref;
  }

  const copy =
    target === context
      ? <T extends PdfValue>(value: T) => value
      : <T extends PdfValue>(value: T) => target.copierFrom(context).copy(value);
  const from = pageResources(entry);
  const resources = copy(target === context ? ownResources(entry) : from);
  const content = pageContent(entry.dict);
  const dict = new PdfDict({
    Type: PdfName.of("XObject"),
    Subtype: PdfName.of("Form"),
    BBox: boxToArray(page.cropBox),
    // The page can get this object among its own resources
    Resources: target.tags ? withoutMarksInside(resources, from, target.objects) : resources,
    Group: copy(entry.dict.get("Group") ?? null),
  });
  const ref = target.objects.add(
    new PdfStream(dict, target.tags ? withoutMarks(content, from) : content),
  );

  // The document says which ones are hidden, and not the content
  if (target !== context) {
    copyLayers(context, target, target.copierFrom(context));
  }

  forms.set(target, { ref, revision });

  return ref;
}
