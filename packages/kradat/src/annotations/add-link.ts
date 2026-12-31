import type { PdfPage } from "../document/page";
import { boxAround } from "../graphics/matrix";
import type { PdfTag } from "../graphics/tags";
import { reportValue } from "../syntax/errors";
import { optionsOf } from "../syntax/options";
import { PdfString } from "../syntax/values";
import { type Area, checkArea, quadsOf } from "../text/page-text";
import { addAnnotation, assign, quadPoints } from "./add-annotation";
import { PdfLink } from "./annotation";
import { type LinkTarget, prepareTarget, urlOf } from "./target";

/** The area of a link, and what it opens */
export interface LinkOnPage {
  /** A box, or a match of `findText()` to turn text into a link */
  area: Area;
  /** A web address as `{ url }`, or a place in the document, such as `{ page }` */
  target: LinkTarget;
}

export interface AddLinkOptions {
  /**
   * A description of what the link opens. Defaults to the web address in documents with tags, and
   * to nothing in others
   */
  contents?: string;
  /**
   * The tag for screen readers: the tag of the link's text, or the tag that the link belongs to.
   * Only documents with tags have this option. Without it, screen readers read the link after
   * everything that is already in `pdf.tags`
   */
  tag?: PdfTag;
}

/**
 * Turn an area of a page into a link to a web address, or to a place in the document.
 *
 * @example
 * k.addLink(page, { area: match, target: { url: "https://example.com" } });
 */
export function addLink(page: PdfPage, link: LinkOnPage, options: AddLinkOptions = {}): PdfLink {
  const { context } = page;
  const { contents, tag } = optionsOf(options, context);
  const { area, target } = link;

  checkArea(page, area);

  const quads = quadsOf(area, page);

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
