import type { PdfPage } from "../document/page";
import { boxAround } from "../graphics/matrix";
import type { PdfTag } from "../graphics/tags";
import { reportValue } from "../syntax/errors";
import { optionsOf } from "../syntax/options";
import { PdfString } from "../syntax/values";
import { type Area, checkArea, quadsOf } from "../text/page-text";
import { addAnnotation, assign, quadPoints } from "./add-annotation";
import { type PdfAnnotation, PdfLink } from "./annotation";
import { type LinkTarget, prepareTarget, urlOf } from "./target";

/** What a link is made of. */
export interface LinkOnPage {
  /** A box, or what `findText()` gives, to make a link of text */
  area: Area;
  /** A web address as `{ url }`, or a place in the document, such as `{ page }` */
  target: LinkTarget;
}

export interface AddLinkOptions {
  /** Where it leads to, in words. Defaults to the web address in documents with tags, and to nothing in others */
  contents?: string;
  /**
   * The tag of the text of the link, or the one to put the link in, for screen readers. Without it, it comes behind
   * everything that is in `pdf.tags` by then. Only documents with tags have that
   */
  tag?: PdfTag;
}

/**
 * Let an area of a page lead to a web address, or to a place in the document.
 *
 * @example
 * k.addLink(page, { area: match, target: { url: "https://example.com" } });
 */
export function addLink(page: PdfPage, link: LinkOnPage, options: AddLinkOptions = {}): PdfLink {
  const { context } = page;
  const { contents, tag } = optionsOf(options, context);
  const { area, target } = link;

  checkArea(page, area);

  const quads = quadsOf(area);

  return addAnnotation(page, PdfLink, "Link", boxAround(quads.flat()), tag, ({ dict }) => {
    prepareTarget(target, context)?.(dict);

    const words = contents ?? (context.tags && urlOf(dict));

    assign(dict, {
      // Without it, viewers draw a frame
      Border: [0, 0, 0],
      QuadPoints: "quads" in area ? quadPoints(page, quads) : undefined,
      Contents: words === undefined ? undefined : PdfString.ofText(words),
    });
  });
}
