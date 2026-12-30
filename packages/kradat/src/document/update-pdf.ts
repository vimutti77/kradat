import type { TextDirection } from "../fonts/bidi";
import { reportValue, whatIs, wordOf, type Words } from "../syntax/errors";
import { type ChangeKind, changesOf, madeOf, optionsOf } from "../syntax/options";
import { PdfDict, PdfName, PdfString } from "../syntax/values";
import type { PdfDocument } from "./document";
import { LABEL_STYLES, type Labels, type PageLabels } from "./page-labels";

/**
 * The changes to a document. Properties that you leave out stay as they are. For the title and
 * other information, use `updateInfo()`.
 */
export interface PdfChanges {
  /**
   * The language of the text, such as `th` or `en-US`. Screen readers need it to pronounce the
   * text. `null` removes it
   */
  language?: string | null | undefined;
  /**
   * `rtl` if most of the text runs from right to left, and `ltr` otherwise. Viewers use it to show
   * pages side by side. `null` removes it, and viewers then use `ltr`
   */
  direction?: TextDirection | null | undefined;
  /**
   * The page labels: a list of where each kind of page number begins. It replaces the old list.
   * With `null` or an empty list, the numbers start at 1
   */
  pageLabels?: readonly PageLabels[] | null | undefined;
}

const AS_BEFORE = ". It stays as it was";

const KINDS: { readonly [name in keyof PdfChanges]-?: ChangeKind } = {
  language: "text or nothing",
  direction: "text or nothing",
  pageLabels: "any or nothing",
};

/** What files have for them (Table 150) */
const DIRECTIONS = { ltr: "L2R", rtl: "R2L" } satisfies Words<TextDirection>;

/**
 * Change the settings of a whole document. Properties that you leave out stay as they are, and
 * `null` removes one.
 *
 * @example
 * k.updatePdf(pdf, { language: "en" });
 */
export function updatePdf(pdf: PdfDocument, changes: PdfChanges): void {
  const { catalog, context, list } = pdf;
  const { language, direction, pageLabels } = changesOf(changes, KINDS, "a document", context);
  // Everything that can be wrong comes first, so that nothing changes then
  const side =
    typeof direction === "string"
      ? wordOf(DIRECTIONS, direction, "direction of a document", context, AS_BEFORE)
      : undefined;
  const labels = madeOf(pageLabels, given => labelsFrom(pdf, given));

  if (language !== undefined) {
    catalog.set("Lang", language === null ? undefined : PdfString.ofText(language));
  }

  if (side || direction === null) {
    const preferences = catalog.dict("ViewerPreferences") ?? new PdfDict();

    preferences.set("Direction", side ? PdfName.of(DIRECTIONS[side]) : undefined);

    if (side && !catalog.dict("ViewerPreferences")) {
      catalog.set("ViewerPreferences", preferences);
    }
  }

  if (labels !== undefined) {
    list.numbers.write(labels ?? []);
  }
}

/** All that can be used of them, in their order. Undefined if they are no list. */
function labelsFrom({ context, list }: PdfDocument, given: readonly PageLabels[]) {
  if (!Array.isArray(given)) {
    reportValue(
      context,
      `The numbers of pages are a list, and cannot be ${whatIs(given)}`,
      ". They stay as they were",
    );

    return undefined;
  }

  const labels = new Map<number, Labels>();

  for (const item of given) {
    const { from, style, prefix = "", start = 1 } = optionsOf(item, context);

    if (!Number.isInteger(from) || from < 0 || from >= list.pages.length) {
      reportValue(
        context,
        `There is no page ${from} to number from. Add the pages before you number them`,
        ". The others have their numbers",
      );
      continue;
    }

    if (labels.has(from)) {
      reportValue(context, `Page ${from} can only be numbered in one way`, ". It is the first one");
      continue;
    }

    const isPrefix = typeof prefix === "string";
    const isStart = Number.isInteger(start) && start >= 1;

    if (!isPrefix) {
      reportValue(
        context,
        `What is in front of the number of a page is a text, and cannot be ${whatIs(prefix)}`,
        ". There is nothing in front of it",
      );
    }

    if (!isStart) {
      reportValue(
        context,
        `Numbers of pages start at 1 or later, not at ${start}`,
        ". They start at 1",
      );
    }

    labels.set(from, {
      ...{ from, prefix: isPrefix ? prefix : "", start: isStart ? start : 1 },
      style: wordOf(LABEL_STYLES, style, "style of page numbers", context) ?? "Decimal",
    });
  }

  return [...labels.values()].toSorted((a, b) => a.from - b.from);
}
