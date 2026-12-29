/** Removes what a page does not draw anymore from the resources of the others (ISO 32000-1, 7.8.3). */

import { decodeStream } from "../syntax/filters";
import { deref, PdfDict, PdfStream, toDict } from "../syntax/values";
import type { PdfPage } from "./page";
import { pageContent, pageResources } from "./page-content";
import type { PageTree } from "./page-tree";
import { usedResources } from "./used-resources";

/**
 * Programs often list everything for all pages and objects. What was only drawn in one place, and is not anymore,
 * must not stay in the file because of that.
 */
export function forgetObjects(
  gone: ReadonlySet<PdfDict>,
  pages: readonly PdfPage[],
  tree: PageTree,
): void {
  const seen = new Set<PdfDict>();
  const isGone = (value: unknown): boolean => value instanceof PdfDict && gone.has(value);
  const listsGone = (resources: PdfDict): boolean =>
    ["XObject", "Pattern", "ExtGState"].some(kind =>
      resources
        .dict(kind)
        ?.entries()
        .map(([, value]) => toDict(value))
        // A graphics state can have a shape that makes things transparent
        .some(entry => isGone(entry) || isGone(toDict(entry?.dict("SMask")?.get("G") ?? null))),
    );
  const tidy = (owner: PdfDict, resources: PdfDict, content: () => Uint8Array): void => {
    let left = resources;

    if (listsGone(resources)) {
      left = usedResources(content(), resources);
      owner.set("Resources", left);
    }

    for (const [, value] of left.dict("XObject")?.entries() ?? []) {
      const form = deref(value);
      const own = form instanceof PdfStream ? form.dict.dict("Resources") : undefined;

      if (form instanceof PdfStream && own && !seen.has(form.dict)) {
        seen.add(form.dict);
        tidy(form.dict, own, () => decodeStream(form).data);
      }
    }
  };

  tree.divideResources();

  for (const { dict, entry } of pages) {
    tidy(dict, pageResources(entry), () => pageContent(dict));
  }
}
