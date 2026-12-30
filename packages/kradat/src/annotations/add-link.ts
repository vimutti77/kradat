import type { PdfPage } from "../document/page";
import { boxAround } from "../graphics/matrix";
import type { PdfTag } from "../graphics/tags";
import { optionsOf } from "../syntax/options";
import { PdfString } from "../syntax/values";
import { type Area, quadsOf } from "../text/page-text";
import { addAnnotation, assign, quadPoints } from "./add-annotation";
import { PdfLink } from "./annotation";
import { type LinkTarget, setTarget, urlOf } from "./target";

/** What a link is made of. */
export interface LinkOnPage {
  /** A box, or what `findText()` gives, to make a link of text */
  area: Area;
  /** A web address as `{ url }`, or a place in the document, such as `{ page }` */
  target: LinkTarget;
}

export interface AddLinkOptions {
  /** Where it leads to, in words. In documents with tags, it is the web address by default */
  contents?: string;
  /** The tag of the text of the link, or the one to put the link in */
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
  const quads = quadsOf(area);

  return addAnnotation(page, PdfLink, "Link", boxAround(quads.flat()), tag, ({ dict }) => {
    setTarget(dict, target, context);

    const words = contents ?? (context.tags && urlOf(dict));

    assign(dict, {
      // Without it, viewers draw a frame
      Border: [0, 0, 0],
      QuadPoints: "quads" in area ? quadPoints(page, quads) : undefined,
      Contents: words === undefined ? undefined : PdfString.ofText(words),
    });
  });
}

/**
 * Let a link lead to somewhere else.
 *
 * @param target A web address as `{ url }`, or a place in the document, such as `{ page }`
 */
export function setLinkTarget(link: PdfLink, target: LinkTarget): void {
  setTarget(link.dict, target, link.page.context);
}
