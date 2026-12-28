/** The numbers that viewers show for pages, such as "iv" or "A-3" (ISO 32000-1, 12.4.2). */

import { PdfError } from "../syntax/errors";
import { visitNumberTree, writeNumberTree } from "../syntax/number-tree";
import { PdfDict, PdfName, PdfString, type PdfValue, toDict } from "../syntax/values";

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
interface Numbered {
  catalog: PdfDict | undefined;
  pages: readonly unknown[];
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
/** What viewers do on their own */
const PLAIN: Required<PageLabels> = { from: 0, style: "decimal", prefix: "", start: 1 };
/** Letters get longer with the number. Only damaged files have larger ones */
const MAX_LETTERS = 100_000;

/** What viewers show for a page. */
export function labelAt({ catalog, pages }: Numbered, page: unknown): string {
  const index = pages.indexOf(page);
  let from = -1;
  let found: PdfValue | undefined;

  visitNumberTree(catalog?.dict("PageLabels"), (number, value) => {
    if (number <= index && number > from) {
      from = number;
      found = value;
    }
  });

  if (index < 0) {
    return "";
  }

  if (from < 0) {
    return String(index + 1);
  }

  const { style, prefix, start } = labelsFrom(from, found);

  return prefix + format(style, start + index - from);
}

/** All of them, in order. Empty if the document does not say anything about it. */
export function readLabels({ catalog, pages }: Numbered): Array<Required<PageLabels>> {
  const values = new Map<number, PdfValue>();

  visitNumberTree(catalog?.dict("PageLabels"), (from, value) => {
    if (from >= 0 && from < pages.length && !values.has(from)) {
      values.set(from, value);
    }
  });

  const labels = [...values]
    .map(([from, value]) => labelsFrom(from, value))
    .toSorted((a, b) => a.from - b.from);

  return withFirst(labels);
}

export function writeLabels({ catalog, pages }: Numbered, labels: readonly PageLabels[]): void {
  const known = new Set<number>();

  for (const { from, style = "decimal", start = 1 } of labels) {
    if (!Number.isInteger(from) || from < 0 || from >= pages.length) {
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

  catalog?.set("PageLabels", entries.length > 0 ? writeNumberTree(entries) : undefined);
}

/**
 * Keep the numbers right when pages are added, moved or removed. `change` does the same to a
 * list with what each page is numbered by. A page that comes to a place is numbered like the one
 * that was there.
 */
export function changeLabels(document: Numbered, change: (pages: PageLabels[]) => void): void {
  if (readLabels(document).length === 0) {
    return;
  }

  const pages: PageLabels[] = labelsOfPages(document);

  change(pages);

  const first = new Map<PageLabels, number>();

  pages.forEach((own, i) => first.has(own) || first.set(own, i));
  writeLabels(
    { catalog: document.catalog, pages },
    [...first].map(([own, from]) => ({ ...own, from })),
  );
}

/**
 * Let pages of another document keep their numbers, and those of this one theirs. If both only
 * count from 1, they go on doing that together.
 */
export function mergeLabels(
  source: Numbered,
  target: Numbered,
  numbers: readonly number[],
  at: number,
): void {
  if (isPlain(source) && isPlain(target)) {
    return;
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

  writeLabels({ catalog: target.catalog, pages }, labels);
}

function labelsFrom(from: number, value: PdfValue | undefined): Required<PageLabels> {
  const dict = toDict(value);

  return {
    from,
    style: STYLES.get(dict?.name("S")) ?? "none",
    prefix: dict?.text("P") ?? "",
    start: Math.max(1, Math.floor(dict?.number("St") ?? 1)),
  };
}

/** The first page needs an entry as well. */
const withFirst = <T extends PageLabels>(labels: T[]): Array<T | Required<PageLabels>> =>
  labels.length > 0 && labels[0].from > 0 ? [PLAIN, ...labels] : labels;

/** Many files say what viewers do anyway */
const isPlain = (document: Numbered): boolean =>
  readLabels(document).every(
    ({ from, style, prefix, start }) =>
      from === 0 && style === "decimal" && prefix === "" && start === 1,
  );

/** What each of the pages is numbered by. */
function labelsOfPages(document: Numbered): Array<Required<PageLabels>> {
  const labels = readLabels(document);
  let current = PLAIN;
  let next = 0;

  return document.pages.map((_, i) => {
    if (i === labels[next]?.from) {
      current = labels[next++];
    }

    return current;
  });
}

const pageNumbers = (document: Numbered): PageNumber[] =>
  labelsOfPages(document).map(({ from, style, prefix, start }, i) => ({
    style,
    prefix,
    number: start + i - from,
  }));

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
