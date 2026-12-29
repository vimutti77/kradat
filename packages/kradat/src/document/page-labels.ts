/** The numbers that viewers show for pages, such as "iv" or "A-3" (ISO 32000-1, 12.4.2). */

import { PdfError } from "../syntax/errors";
import { visitNumberTree, writeNumberTree } from "../syntax/number-tree";
import { PdfDict, PdfName, PdfString, toDict } from "../syntax/values";

/** The names are those of `list-style-type` in CSS. After "z" comes "aa" here, and then "bb". */
export type PageLabelStyle =
  "decimal" | "lower-roman" | "upper-roman" | "lower-alpha" | "upper-alpha" | "none";

/** How pages are numbered, from one of them until the next one that has another way. */
export interface PageLabels {
  /** The first of the pages, counted from 0 */
  from: number;
  /** Defaults to `decimal` */
  style?: PageLabelStyle;
  /** A text in front of each number */
  prefix?: string;
  /** The number of the first page. Defaults to 1 */
  start?: number;
}

/** The number of a single page */
interface PageNumber {
  style: PageLabelStyle;
  prefix: string;
  number: number;
}

/** A document, for what is done here */
export interface Numbered {
  catalog: PdfDict;
  /** How many pages it has */
  count: number;
}

const NAMES = new Map<PageLabelStyle, string | undefined>([
  ["decimal", "D"],
  ["lower-roman", "r"],
  ["upper-roman", "R"],
  ["lower-alpha", "a"],
  ["upper-alpha", "A"],
  ["none", undefined],
]);
const STYLES = new Map([...NAMES].map(([style, name]) => [name, style] as const));
const ROMAN = Object.entries({
  ...{ m: 1000, cm: 900, d: 500, cd: 400, c: 100, xc: 90 },
  ...{ l: 50, xl: 40, x: 10, ix: 9, v: 5, iv: 4, i: 1 },
});
/** What viewers do on their own. A new one each time, because callers can change what they get */
const plain = (): Required<PageLabels> => ({ from: 0, style: "decimal", prefix: "", start: 1 });
/** Letters get longer with the number. Only damaged files have larger ones */
const MAX_LETTERS = 100_000;

/** What viewers show for a page. */
export function labelAt(catalog: PdfDict | undefined, index: number): string {
  let from = -1;
  let found: PdfDict | undefined;

  visitLabels(catalog, (number, dict) => {
    if (number <= index && number > from) {
      from = number;
      found = dict;
    }
  });

  if (index < 0) {
    return "";
  }

  if (!found) {
    return String(index + 1);
  }

  const { style, prefix, start } = labelsFrom(from, found);

  return prefix + format(style, start + index - from);
}

/** All of them, in order. Empty if the document does not say anything about it. */
export function readLabels({ catalog, count }: Numbered): Array<Required<PageLabels>> {
  const dicts = new Map<number, PdfDict>();

  visitLabels(catalog, (from, dict) => {
    if (from < count && !dicts.has(from)) {
      dicts.set(from, dict);
    }
  });

  const labels = [...dicts]
    .map(([from, dict]) => labelsFrom(from, dict))
    .toSorted((a, b) => a.from - b.from);

  return withFirst(labels);
}

export function writeLabels({ catalog, count }: Numbered, labels: readonly PageLabels[]): void {
  const known = new Set<number>();

  for (const { from, style = "decimal", start = 1 } of labels) {
    if (!Number.isInteger(from) || from < 0 || from >= count) {
      throw new PdfError(
        "invalid-use",
        `There is no page ${from} to number from. Add the pages before you number them`,
      );
    }

    if (known.has(from)) {
      throw new PdfError("invalid-use", `Page ${from} can only be numbered in one way`);
    }

    if (!NAMES.has(style)) {
      throw new PdfError("invalid-use", `There is no style "${style}" for numbers of pages`);
    }

    if (!Number.isInteger(start) || start < 1) {
      throw new PdfError("invalid-use", `Numbers of pages start at 1 or later, not at ${start}`);
    }

    known.add(from);
  }

  const entries = withFirst(labels.toSorted((a, b) => a.from - b.from)).map(
    ({ from, style = "decimal", prefix, start = 1 }) => {
      const name = NAMES.get(style);
      const dict = new PdfDict({
        S: name ? PdfName.of(name) : undefined,
        P: prefix ? PdfString.ofText(prefix) : undefined,
        St: start === 1 ? undefined : start,
      });

      return [from, dict] as const;
    },
  );

  catalog.set("PageLabels", entries.length > 0 ? writeNumberTree(entries) : undefined);
}

/**
 * Keep the numbers right when a page is removed, added, or both to move it. A page that comes to a
 * place is numbered like the one that was there. The pages are counted before the change.
 */
export function changeLabels(
  { catalog, count }: Numbered,
  { removed = Infinity, added = Infinity }: { removed?: number; added?: number },
): void {
  if (removed === added) {
    return;
  }

  // Behind the place that it leaves, the page that was there comes in front of the new one
  const last = added > removed ? added - 1 : added;
  const placeOf = (from: number): number => {
    const place = from > removed ? from - 1 : from;

    return place > last ? place + 1 : place;
  };
  const pages = count - (removed < count ? 1 : 0) + (added <= count ? 1 : 0);
  const end = Math.min(count, pages);
  let isChanged = false;

  // Damaged files also number pages that they do not have, and a new page would be one of these
  visitLabels(catalog, from => (isChanged ||= from >= end || placeOf(from) !== from));

  if (!isChanged) {
    return;
  }

  const labels = new Map<number, PageLabels>();

  for (const own of readLabels({ catalog, count })) {
    const from = placeOf(own.from);

    // If nothing is left of what one is for, the next one takes its place
    if (from < pages) {
      labels.set(from, { ...own, from });
    }
  }

  writeLabels({ catalog, count: pages }, [...labels.values()]);
}

/**
 * How pages are numbered after some of another document came to a place. They keep their numbers,
 * and so do those of this document. If both only count from 1, they go on doing that together, and
 * the file does not have to say anything.
 */
export function mergeLabels(
  source: Numbered,
  target: Numbered,
  numbers: readonly number[],
  at: number,
): PageLabels[] {
  if (isPlain(source) && isPlain(target)) {
    return [];
  }

  const from = pageNumbers(source);
  const to = pageNumbers(target);
  const pages = [...to.slice(0, at), ...numbers.map(number => from[number]), ...to.slice(at)];
  const labels: PageLabels[] = [];
  let last: PageNumber | undefined;

  for (const [i, page] of pages.entries()) {
    const { style, prefix, number } = page;

    if (
      !last ||
      last.style !== style ||
      last.prefix !== prefix ||
      (style !== "none" && last.number + 1 !== number)
    ) {
      labels.push({ from: i, style, prefix, start: number });
    }

    last = page;
  }

  return labels;
}

/** Go through what the file says. What is not a dictionary does not say anything. */
function visitLabels(
  catalog: PdfDict | undefined,
  visit: (from: number, dict: PdfDict) => void,
): void {
  visitNumberTree(catalog?.dict("PageLabels"), (from, value) => {
    const dict = toDict(value);

    if (dict && from >= 0) {
      visit(from, dict);
    }
  });
}

const labelsFrom = (from: number, dict: PdfDict): Required<PageLabels> => ({
  from,
  style: STYLES.get(dict.name("S")) ?? "none",
  prefix: dict.text("P") ?? "",
  start: Math.max(1, Math.floor(dict.number("St") ?? 1)),
});

/** The first page needs an entry as well. */
const withFirst = <T extends PageLabels>(labels: T[]): Array<T | Required<PageLabels>> =>
  labels.length > 0 && labels[0].from > 0 ? [plain(), ...labels] : labels;

/** Many files say what viewers do anyway */
const isPlain = (document: Numbered): boolean =>
  readLabels(document).every(
    ({ from, style, prefix, start }) =>
      from === 0 && style === "decimal" && prefix === "" && start === 1,
  );

/** The number of each page. */
function pageNumbers(document: Numbered): PageNumber[] {
  const labels = readLabels(document);
  let current = plain();
  let next = 0;

  return Array.from({ length: document.count }, (_, i) => {
    if (i === labels[next]?.from) {
      current = labels[next++];
    }

    const { from, style, prefix, start } = current;

    return { style, prefix, number: start + i - from };
  });
}

function format(style: PageLabelStyle, number: number): string {
  if (style === "none") {
    return "";
  }

  if (style === "decimal" || number > MAX_LETTERS) {
    return String(number);
  }

  const letters = style.endsWith("roman") ? roman(number) : alphabetic(number);

  return style.startsWith("upper") ? letters.toUpperCase() : letters;
}

function roman(number: number): string {
  let rest = number;
  let text = "";

  for (const [letters, value] of ROMAN) {
    text += letters.repeat(Math.floor(rest / value));
    rest %= value;
  }

  return text;
}

/** From "a" to "z", then from "aa" to "zz", and so on. */
const alphabetic = (number: number): string =>
  String.fromCharCode(97 + ((number - 1) % 26)).repeat(Math.ceil(number / 26));
