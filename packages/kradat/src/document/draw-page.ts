import { appearanceOf, HIDDEN, NO_VIEW } from "../annotations/appearance";
import type { Canvas, PictureOptions, Place } from "../graphics/canvas";
import { drawObject } from "../graphics/draw-image";
import { type Box, boxFromArray, boxToArray, Matrix } from "../graphics/matrix";
import { PdfError } from "../syntax/errors";
import { needKind } from "../syntax/options";
import { deref, PdfDict, PdfName, type PdfRef, PdfStream, type PdfValue } from "../syntax/values";
import type { DocumentContext } from "./context";
import { copierFor, copyLayers } from "./layers";
import type { PdfPage } from "./page";
import {
  ownResources,
  pageContent,
  pageResources,
  withoutMarks,
  withoutMarksInside,
} from "./page-content";
import { resourcesOn, withUsedResources } from "./used-resources";

/** A page, and where to draw it */
export interface PlacedPage extends Place {
  /** A page of this document, or of another one */
  page: PdfPage;
}

/**
 * Draw a page of this document or of another one, as it looks now. Links, form fields and comments
 * lie on top of a page, and are left out. To include what people see of them, call `flattenPdf()`
 * first. Without a size, the page keeps its own size. Returns the box that it takes, before any
 * `rotate`.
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
  // If something has changed in another document, there is a new one. In the same document, changes of fonts and images
  // need no new copy of the page
  const copier = target === context ? undefined : copierFor(context, target);
  const revision = copier ? 0 : (page.content?.revision ?? 0);
  const { cropBox } = page;
  // Somebody can have added some since the last time
  const told = warnOfFieldsOn(page, target, known?.told ?? new Set());

  // The box is no part of the content, so that it can change without it
  if (
    known?.copier === copier &&
    known?.revision === revision &&
    isSameBox(known.cropBox, cropBox)
  ) {
    return known.ref;
  }

  const copy = <T extends PdfValue>(value: T): T => (copier ? copier.copy(value) : value);
  const from = pageResources(entry);

  if (copier) {
    // Nothing of the other pages may come along
    copier.prepare = withUsedResources;
  }

  const resources = copy(copier ? resourcesOn(entry.dict, from) : ownResources(entry));
  const content = pageContent(entry.dict);
  const dict = new PdfDict({
    Type: PdfName.of("XObject"),
    Subtype: PdfName.of("Form"),
    BBox: boxToArray(cropBox),
    // The page can get this object among its own resources
    Resources: target.tags ? withoutMarksInside(resources, from, target.objects) : resources,
    Group: copy(entry.dict.get("Group") ?? null),
  });
  const ref = target.objects.add(
    new PdfStream(dict, target.tags ? withoutMarks(content, from) : content),
  );

  // The document says which ones are hidden, and not the content
  if (copier) {
    copyLayers(context, target, copier);
  }

  forms.set(target, { ref, copier, revision, cropBox, told });

  return ref;
}

const isSameBox = (a: Box, b: Box): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/**
 * People see them on the page, or click on them, and so would miss them.
 *
 * @param told What was told before of this page
 */
function warnOfFieldsOn(page: PdfPage, target: DocumentContext, told: Set<string>): Set<string> {
  const kinds = (page.dict.array("Annots") ?? []).flatMap(item => {
    const dict = deref(item);

    if (!(dict instanceof PdfDict) || ((dict.number("F") ?? 0) & (HIDDEN | NO_VIEW)) !== 0) {
      return [];
    }

    const box = boxFromArray(dict.numbers("Rect"));

    return box && box.width > 0 && box.height > 0 && appearanceOf(dict) !== null
      ? [dict.name("Subtype")]
      : [];
  });

  const messages = [
    // The last one is only the window that shows the text of a comment
    kinds.some(kind => kind !== undefined && kind !== "Link" && kind !== "Popup") &&
      "drawPage() draws a page without its form fields and comments. To draw them too, call flattenPdf() first. It turns them into page content, except for attached files",
    kinds.includes("Link") &&
      "drawPage() draws a page without its links, so nothing happens when somebody clicks on them. To add them again, use addLink()",
  ];

  for (const message of messages) {
    if (message !== false && !told.has(message)) {
      told.add(message);
      target.warn(new PdfError("invalid-use", message), [message]);
    }
  }

  return told;
}
