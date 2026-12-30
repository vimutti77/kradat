/** The numbers that viewers show for pages, such as "iv" or "A-3" (ISO 32000-1, 12.4.2). */

import { type Reporter, reportValue, whatIs, wordOf, type Words } from "../syntax/errors";
import { firstIndex } from "../syntax/name-tree";
import { visitNumberTree, writeNumberTree } from "../syntax/number-tree";
import { optionsOf } from "../syntax/options";
import { PdfDict, PdfName, PdfString, toDict } from "../syntax/values";

/** The same names as for the numbers of lists. After "z" comes "aa" here, and then "bb". */
export type PageLabelStyle =
  "Decimal" | "LowerRoman" | "UpperRoman" | "LowerAlpha" | "UpperAlpha" | "None";

/** How pages are numbered, from one of them until the next one that has another way. */
export interface PageLabels {
  /** The first of the pages, counted from 0 */
  from: number;
  /** How the numbers are written. Defaults to `Decimal` */
  style?: PageLabelStyle;
  /** A text in front of each number, such as `A-`. Without it, there is none */
  prefix?: string;
  /** The number of the first page. Defaults to 1 */
  start?: number;
}

type Labels = Required<PageLabels>;

/** The number of a single page */
type PageNumber = Omit<Labels, "from" | "start"> & { number: number };

const NAMES = {
  Decimal: "D",
  LowerRoman: "r",
  UpperRoman: "R",
  LowerAlpha: "a",
  UpperAlpha: "A",
  None: undefined,
} satisfies Words<PageLabelStyle>;
const isStyle = (style: string): style is PageLabelStyle => Object.hasOwn(NAMES, style);
const STYLES = new Map(
  Object.entries(NAMES).flatMap(([style, name]) =>
    isStyle(style) ? [[name, style] as const] : [],
  ),
);
const ROMAN = Object.entries({
  ...{ m: 1000, cm: 900, d: 500, cd: 400, c: 100, xc: 90 },
  ...{ l: 50, xl: 40, x: 10, ix: 9, v: 5, iv: 4, i: 1 },
});
/** What viewers do on their own. A new one each time, because callers can change what they get */
const plain = (): Labels => ({ from: 0, style: "Decimal", prefix: "", start: 1 });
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

/** Keeps the numbers of a document right while its pages change. */
export class PageNumbers {
  constructor(
    private readonly catalog: PdfDict,
    /** How many pages there are */
    private readonly count: () => number,
    private readonly reporter: Reporter,
  ) {}

  /** All of them, in order. Empty if there is nothing to say about it. */
  get all(): Labels[] {
    return withFirst(this.existing());
  }

  set all(value: readonly PageLabels[]) {
    if (!Array.isArray(value)) {
      reportValue(
        this.reporter,
        `The numbers of pages are a list, and cannot be ${whatIs(value)}`,
        ". They stay as they were",
      );

      return;
    }

    const labels = new Map<number, Labels>();
    const report = (message: string, outcome: string) =>
      reportValue(this.reporter, message, outcome);

    for (const item of value) {
      const { from, style, prefix = "", start = 1 } = optionsOf(item, this.reporter);

      if (!Number.isInteger(from) || from < 0 || from >= this.count()) {
        report(
          `There is no page ${from} to number from. Add the pages before you number them`,
          ". The others have their numbers",
        );
        continue;
      }

      if (labels.has(from)) {
        report(`Page ${from} can only be numbered in one way`, ". It is the first one");
        continue;
      }

      const own: Labels = {
        ...{ from, prefix, start },
        style: wordOf(NAMES, style, "style of page numbers", this.reporter) ?? "Decimal",
      };

      if (!Number.isInteger(start) || start < 1) {
        report(`Numbers of pages start at 1 or later, not at ${start}`, ". They start at 1");
        own.start = 1;
      }

      labels.set(from, own);
    }

    this.write([...labels.values()].toSorted((a, b) => a.from - b.from));
  }

  /**
   * A page is about to come to this place. All others keep their numbers, which can be printed on
   * them, and its own goes on from the page in front of it. If the pages are only counted, all behind
   * it get another number, and so they do with `shifts`: it takes the number of the page that was there.
   */
  add(at: number, shifts = false): void {
    // Behind the last page, there is nothing to keep, and no reason to read all parts for each new page
    if (shifts || at === this.count() || this.isPlain()) {
      this.change(this.count() + 1, from => (from > at ? from + 1 : from));

      return;
    }

    const part = this.partOf(at);
    // What is behind it in the same part begins again with the number that it had
    const rest =
      part.from < at && part.style !== "None"
        ? { ...part, from: at + 1, start: part.start + at - part.from }
        : undefined;

    this.change(this.count() + 1, from => (from >= at ? from + 1 : from), rest);
  }

  /** A page is about to be removed. */
  remove(index: number): void {
    this.change(this.count() - 1, from => (from > index ? from - 1 : from));
  }

  /**
   * A page is about to be moved. In the part that it is in, the pages are counted as before. If it comes
   * to another part, its number goes on from the page in front of it. All parts still begin with the
   * same page, if that one is not moved away.
   */
  move(index: number, to: number): void {
    if (this.partOf(index).from === this.partOf(to).from) {
      return;
    }

    this.change(this.count(), from => {
      const place = from > index ? from - 1 : from;

      return place >= to ? place + 1 : place;
    });
  }

  /**
   * How all are numbered after some pages of another document came to a place. They keep their
   * numbers, and so do those of this document. If both only count from 1, or with `continues`, they
   * are numbered like pages that are added.
   */
  with(source: PageNumbers, numbers: readonly number[], at: number, continues = false): Labels[] {
    if (!continues && !(source.isPlain() && this.isPlain())) {
      const own = Array.from({ length: this.count() }, (_, i) => i);

      return labelsOf(this.numbersOf(own).toSpliced(at, 0, ...source.numbersOf(numbers)));
    }

    const last = continues && at > 0 ? at - 1 : at;

    return this.existing().map(own =>
      own.from > last ? { ...own, from: own.from + numbers.length } : own,
    );
  }

  /** Those that the file has, for pages that it has. */
  private existing(): Labels[] {
    const count = this.count();
    const labels = new Map<number, Labels>();

    visitLabels(this.catalog, (from, dict) => {
      if (from < count && !labels.has(from)) {
        labels.set(from, labelsFrom(from, dict));
      }
    });

    return [...labels.values()].toSorted((a, b) => a.from - b.from);
  }

  /** The part that a page is in. Without one, viewers count from 1. */
  private partOf(index: number): Labels {
    return this.existing().findLast(({ from }) => from <= index) ?? plain();
  }

  /** Many files say what viewers do anyway. */
  private isPlain(): boolean {
    return this.existing().every(
      ({ from, style, prefix, start }) =>
        from === 0 && style === "Decimal" && prefix === "" && start === 1,
    );
  }

  /** The numbers of some pages. Not of all, because a book can be divided into its pages one by one. */
  private numbersOf(pages: readonly number[]): PageNumber[] {
    const labels = this.existing();

    return pages.map(page => {
      const next = firstIndex(labels.length, i => labels[i].from > page);
      const { from, style, prefix, start } = labels[next - 1] ?? plain();

      return { style, prefix, number: start + page - from };
    });
  }

  /**
   * Let each start at another page.
   *
   * @param after How many pages there will be
   * @param added One that begins at another place then
   */
  private change(after: number, placeOf: (from: number) => number, added?: Labels): void {
    const end = Math.min(this.count(), after);
    let isChanged = added !== undefined;

    // Damaged files also number pages that they do not have, and a new page would be one of these
    visitLabels(this.catalog, from => (isChanged ||= from >= end || placeOf(from) !== from));

    if (!isChanged) {
      return;
    }

    const labels = new Map<number, Labels>();

    for (const own of this.existing()) {
      const from = placeOf(own.from);

      // If nothing is left of what one is for, the next one takes its place
      if (from < after) {
        labels.set(from, { ...own, from });
      }
    }

    if (added) {
      labels.set(added.from, added);
    }

    this.write([...labels.values()].toSorted((a, b) => a.from - b.from));
  }

  /** They have to be in order. */
  private write(labels: Labels[]): void {
    const entries = withFirst(labels).map(own => [own.from, dictOf(own)] as const);

    this.catalog.set("PageLabels", entries.length > 0 ? writeNumberTree(entries) : undefined);
  }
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

const labelsFrom = (from: number, dict: PdfDict): Labels => ({
  from,
  style: STYLES.get(dict.name("S")) ?? "None",
  prefix: dict.text("P") ?? "",
  start: Math.max(1, Math.floor(dict.number("St") ?? 1)),
});

function dictOf({ style, prefix, start }: Labels): PdfDict {
  const name = NAMES[style];

  return new PdfDict({
    S: name ? PdfName.of(name) : undefined,
    P: prefix ? PdfString.ofText(prefix) : undefined,
    St: start === 1 ? undefined : start,
  });
}

/** The first page needs an entry as well. */
const withFirst = (labels: Labels[]): Labels[] =>
  labels.length > 0 && labels[0].from > 0 ? [plain(), ...labels] : labels;

/** The least that gives each page its number. */
function labelsOf(pages: readonly PageNumber[]): Labels[] {
  const labels: Labels[] = [];
  let last: PageNumber | undefined;

  for (const [from, page] of pages.entries()) {
    const { style, prefix, number } = page;

    if (
      !last ||
      last.style !== style ||
      last.prefix !== prefix ||
      (style !== "None" && last.number + 1 !== number)
    ) {
      labels.push({ from, style, prefix, start: number });
    }

    last = page;
  }

  return labels;
}

function format(style: PageLabelStyle, number: number): string {
  if (style === "None") {
    return "";
  }

  if (style === "Decimal" || number > MAX_LETTERS) {
    return String(number);
  }

  const letters = style.endsWith("Roman") ? roman(number) : alphabetic(number);

  return style.startsWith("Upper") ? letters.toUpperCase() : letters;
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
