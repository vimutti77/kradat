/** Takes parts of a page out of the document for good. */

import { removeAll } from "../annotations/annotation";
import type { Color } from "../graphics/color";
import { boxFromArray, Matrix, type Point } from "../graphics/matrix";
import { Region } from "../graphics/region";
import { PdfDict, PdfStream, toDict } from "../syntax/values";
import { type Area, quadsOf } from "../text/page-text";
import { type AreaChanges, AreaEditor } from "./edit-area";
import type { PdfPage } from "./page";
import { pageContent, pageResources } from "./page-content";
import { drawnBy } from "./used-resources";

export interface RedactOptions {
  /** The color that covers the area. Defaults to black */
  fill?: Color;
}

/** Entries of a page that can have a picture of it, or its text once more */
const COPIES = ["Thumb", "PieceInfo", "Metadata"];
/** How much of a comment or a link has to be free on each side, because their boxes have some room */
const MARGIN = 0.15;

export function redact(page: PdfPage, areas: readonly Area[], options: RedactOptions): void {
  const { context, dict, entry } = page;
  const quads = areas.flatMap(quadsOf);

  if (quads.length === 0) {
    return;
  }

  context.settle();

  const region = new Region(quads);
  const changes: AreaChanges = { replaced: new Map(), words: new Set(), parts: [] };
  const resources = pageResources(entry);
  const editor = new AreaEditor({
    resources,
    region,
    changes,
    ...{ width: page.width, height: page.height, matrix: Matrix.identity },
    fonts: context.fontCache,
    objects: context.objects,
  });
  // This can fail, so nothing is changed before it
  const left = editor.apply(pageContent(dict), page.matrix.inverse ?? Matrix.identity, dict);

  removeAnnotations(page, region);

  if (left) {
    dict
      .set("Contents", context.objects.add(new PdfStream(new PdfDict(), left.content)))
      .set("Resources", left.resources);
    page.restart();
    changeTags(page, changes);
    [...changes.replaced.keys(), ...changes.words].forEach(object => context.gone.add(object));
  }

  COPIES.forEach(key => dict.delete(key));

  context.revision++;
  context.isCleaned = true;

  for (const [a, b, c, d] of quads) {
    const path = [a, b, c, d].map(({ x, y }) => `${x} ${y}`).join(" L ");

    page.drawPath(`M ${path} Z`, {
      fill: options.fill ?? "#000",
      ...(context.tags && { tag: "Artifact" as const }),
    });
  }
}

/** Comments, links and form fields can say what was there. */
function removeAnnotations(page: PdfPage, region: Region): void {
  const { annotations, context, dict, matrix } = page;
  const toPage = matrix.inverse ?? Matrix.identity;
  const isGone = (annotation: PdfDict): boolean => {
    const box = boxFromArray(annotation.numbers("Rect"));

    if (!box) {
      return false;
    }

    const at = (x: number, y: number): Point =>
      toPage.apply({ x: box.x + box.width * x, y: box.y + box.height * y });
    const far = 1 - MARGIN;

    return region.touches([at(MARGIN, MARGIN), at(far, MARGIN), at(far, far), at(MARGIN, far)]);
  };

  // With the answers to them
  removeAll(
    page,
    [...annotations].filter(({ dict: comment }) => isGone(comment)),
  );

  const items = dict.array("Annots") ?? [];
  const widgets = new Set(
    items
      .map(toDict)
      .filter(item => item !== undefined)
      .filter(item => item.name("Subtype") === "Widget" && isGone(item)),
  );

  if (widgets.size > 0) {
    // All places of a field show the same value, so they all go
    context.form.removeAt(widgets);

    // Damaged files can have some that do not belong to a field
    const left = (dict.array("Annots") ?? []).filter(item => !widgets.has(toDict(item)!));

    dict.set("Annots", left.length > 0 ? left : undefined);
  }
}

/** Let the tags know what is gone, and what is in the place of it. */
function changeTags({ context, dict }: PdfPage, { replaced, parts }: AreaChanges): void {
  const { tags } = context;

  if (!tags) {
    return;
  }

  const shown = drawnBy([dict]);

  for (const { owner, cut, lost } of parts) {
    tags.forgetWords(owner, [...cut, ...lost]);
  }

  for (const [object, heir] of replaced) {
    // It can be on the page more than once
    if (!shown.has(object)) {
      tags.replaceObject(object, dict, heir);
    }
  }

  for (const { owner, lost } of parts) {
    const heir = replaced.get(owner);

    if (lost.size > 0) {
      tags.lose(toDict(heir) ?? owner, lost);
    }
  }
}
