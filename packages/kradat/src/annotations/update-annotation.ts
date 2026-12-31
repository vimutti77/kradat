import { reportValue } from "../syntax/errors";
import { type ChangeKind, changesOf, needKind, type OnlyFor } from "../syntax/options";
import { PdfString } from "../syntax/values";
import { annotationOf, type AnnotationType, type PdfAnnotation } from "./annotation";
import { HIDDEN, NO_VIEW } from "./appearance";
import { type LinkTarget, prepareTarget, urlOf } from "./target";
import { redrawTextBox } from "./text-box";

/** The changes to a link or a comment. Properties that you leave out stay as they are. */
export interface AnnotationChanges<T extends AnnotationType = AnnotationType> {
  /**
   * The text of a comment, or a description of any other annotation. A text box shows it on the
   * page. `null` removes it
   */
  contents?: string | null | undefined;
  /** The author. `null` removes the name */
  author?: string | null | undefined;
  /** Whether viewers show it */
  visible?: boolean | undefined;
  /**
   * What a link opens: a web address as `{ url }`, or a place with its `page`. Only links have it
   */
  target?: OnlyFor<"Link", T, LinkTarget> | undefined;
}

const AS_BEFORE = ". Kradat keeps the old value";

const KINDS: { readonly [name in keyof AnnotationChanges]-?: ChangeKind } = {
  contents: "text or nothing",
  author: "text or nothing",
  visible: "no text",
  target: "any",
};

/**
 * Change a link or a comment. Properties that you leave out stay as they are, and `null` removes a
 * value.
 *
 * @param annotation An annotation, such as from `getAnnotations()` or `addNote()`
 * @example
 * k.updateAnnotation(link, { target: { url: "https://example.com" } });
 */
export function updateAnnotation<T extends AnnotationType>(
  annotation: PdfAnnotation<T>,
  changes: AnnotationChanges<T>,
): void {
  needKind(annotation, "object", "annotation");

  const { dict, page, type } = annotation;
  const { context } = page;
  const { contents, author, visible, target } = changesOf(
    changes as AnnotationChanges<"Link">,
    KINDS,
    `a ${type}`,
    context,
  );
  const setTarget = target === undefined ? undefined : prepareLink(annotation, target);

  if ([contents, author, visible, setTarget].every(change => change === undefined)) {
    return;
  }

  checkThere(annotation);

  let isTouched = false;

  // What was read can be written back, also if that is a text box that no font here can write
  if (contents !== undefined && (contents ?? undefined) !== annotation.contents) {
    // Its text is on the page as well. This is first, so that nothing changes if there is an error
    if (type === "FreeText") {
      (annotation.redraw ?? redrawTextBox)(annotation, contents ?? "");
    }

    dict.set("Contents", contents === null ? undefined : PdfString.ofText(contents));
    // The same text with its formatting, which viewers would go on to show
    dict.delete("RC");
    isTouched = true;
  }

  if (author !== undefined && (author ?? undefined) !== annotation.author) {
    dict.set("T", author === null ? undefined : PdfString.ofText(author));
    isTouched = true;
  }

  if (visible !== undefined && visible !== annotation.visible) {
    const flags = dict.number("F") ?? 0;

    dict.set("F", visible ? flags & ~(HIDDEN | NO_VIEW) : flags | HIDDEN);
  }

  if (setTarget) {
    const before = urlOf(dict);

    setTarget(dict);

    // It says the address to screen readers, as `addLink()` writes it
    if (
      contents === undefined &&
      (annotation.contents === undefined ? context.tags : annotation.contents === before)
    ) {
      const url = urlOf(dict);

      dict.set("Contents", url === undefined ? undefined : PdfString.ofText(url));
    }
  }

  if (isTouched) {
    dict.set("M", PdfString.ofDate(new Date()));
  }
}

/** Get what lets a link lead to somewhere else. Undefined for what is no link, or no place. */
function prepareLink({ type, page }: PdfAnnotation, target: LinkTarget) {
  if (type === "Link") {
    return prepareTarget(target, page.context, AS_BEFORE);
  }

  reportValue(page.context, `Only a link can have a target, not a ${type}`, AS_BEFORE);

  return undefined;
}

/** Tell that nobody will see a change, because the annotation or its page was removed. */
function checkThere({ dict, page, type }: PdfAnnotation): void {
  if (page.isRemoved || !annotationOf(page, dict)) {
    reportValue(
      page.context,
      `The ${type} is not on a page of the document`,
      ". Nobody will see the change",
    );
  }
}
