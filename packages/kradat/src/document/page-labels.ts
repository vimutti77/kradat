/** The numbers that viewers show for pages, such as "iv" or "A-3" (ISO 32000-1, 12.4.2). */

import { PdfError } from "../syntax/errors";
import { visitNumberTree, writeNumberTree } from "../syntax/number-tree";
import { PdfDict, PdfName, PdfString, toDict } from "../syntax/values";

/** The same names as for the numbers of lists. After "z" comes "aa" here, and then "bb". */
export type PageLabelStyle =
  "Decimal" | "LowerRoman" | "UpperRoman" | "LowerAlpha" | "UpperAlpha" | "None";

/** How pages are numbered, from one of them until the next one that has another way. */
export interface PageLabels {
  /** The first of the pages, counted from 0 */
  from: number;
  /** Defaults to `Decimal` */
  style?: PageLabelStyle;
  /** A text in front of each number */
  prefix?: string;
  /** The number of the first page. Defaults to 1 */
  start?: number;
}

type Labels = Required<PageLabels>;

/** The number of a single page */
type PageNumber = Omit<Labels, "from" | "start"> & { number: number };

const NAMES = new Map<PageLabelStyle, string | undefined>([
  ["Decimal", "D"],
  ["LowerRoman", "r"],
  ["UpperRoman", "R"],
  ["LowerAlpha", "a"],
  ["UpperAlpha", "A"],
  ["None", undefined],
]);
const STYLES = new Map([...NAMES].map(([style, name]) => [name, style] as const));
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
  /** For pages that do not exist yet, in order. A file can only have those of its pages */
  private planned: Labels[] = [];
  /** What was written last, where more can come behind the others */
  private written: PdfDict | undefined;

  constructor(
    private readonly catalog: PdfDict,
    /** How many pages there are */
    private readonly count: () => number,
  ) {}

  /** All of them, in order. Empty if there is nothing to say about it. */
  get all(): Labels[] {
    return withFirst([...this.existing(), ...this.planned.map(labels => ({ ...labels }))]);
  }

  set all(value: readonly PageLabels[]) {
    const known = new Set<number>();

    for (const { from, style = "Decimal", start = 1 } of value) {
      if (!Number.isInteger(from) || from < 0) {
        throw new PdfError("invalid-use", `There can be no page ${from} to number from`);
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

    const labels = value.map(({ from, style = "Decimal", prefix = "", start = 1 }) => ({
      ...{ from, style, prefix, start },
    }));

    this.write(
      labels.toSorted((a, b) => a.from - b.from),
      this.count(),
    );
  }

  /**
   * A page is about to come to this place. It is numbered like the one that was there, or with
   * `continues` like the one in front of it.
   */
  add(at: number, continues = false): void {
    const count = this.count();
    // There is nothing in it that pages have to be kept from
    const isOwn = this.catalog.raw("PageLabels") === this.written;

    if (at < count) {
      const last = lastInFront(at, continues);

      this.change(count + 1, from => (from > last ? from + 1 : from));
    } else if (this.planned[0]?.from !== count) {
      if (!isOwn) {
        this.change(count + 1, from => from, true);
      }
    } else if (this.written && isOwn) {
      // Thousands of pages can have one each, so this does not write all others again
      const [next] = this.planned.splice(0, 1);

      this.written.array("Nums")?.push(next.from, dictOf(next));
    } else {
      this.write([...this.existing(), ...this.planned], count + 1);
    }
  }

  /** A page is about to be removed. */
  remove(index: number): void {
    this.change(this.count() - 1, from => (from > index ? from - 1 : from));
  }

  /** A page is about to be moved. It is numbered like the one that was there before. */
  move(index: number, to: number): void {
    if (index === to) {
      return;
    }

    // Behind the place that it leaves, the page that was there comes in front of it
    const last = to > index ? to - 1 : to;

    this.change(this.count(), from => {
      const place = from > index ? from - 1 : from;

      return place > last ? place + 1 : place;
    });
  }

  /**
   * How all are numbered after some pages of another document came to a place. They keep their
   * numbers, and so do those of this document. If both only count from 1, or with `continues`, they
   * are numbered like pages that are added. What was planned for new pages comes first.
   */
  with(source: PageNumbers, numbers: readonly number[], at: number, continues = false): Labels[] {
    const last = lastInFront(at, continues);
    const shift = (labels: Labels[]): Labels[] =>
      labels.map(own => (own.from > last ? { ...own, from: own.from + numbers.length } : own));
    const planned = at < this.count() ? shift(this.planned) : this.planned;
    const labels =
      continues || (source.isPlain() && this.isPlain())
        ? shift(this.existing())
        : labelsOf(this.ofPages().toSpliced(at, 0, ...pick(source.ofPages(), numbers)));
    const end = planned[0]?.from ?? Infinity;

    return [...labels.filter(({ from }) => from < end), ...planned];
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

  /** Many files say what viewers do anyway. */
  private isPlain(): boolean {
    return this.existing().every(
      ({ from, style, prefix, start }) =>
        from === 0 && style === "Decimal" && prefix === "" && start === 1,
    );
  }

  /** The number of each page. */
  private ofPages(): PageNumber[] {
    const labels = this.existing();
    let current = plain();
    let next = 0;

    return Array.from({ length: this.count() }, (_, i) => {
      if (i === labels[next]?.from) {
        current = labels[next++];
      }

      const { from, style, prefix, start } = current;

      return { style, prefix, number: start + i - from };
    });
  }

  /**
   * Let each start at another page.
   *
   * @param after How many pages there will be
   * @param isAtEnd Whether a page comes behind all others, where nothing was planned
   */
  private change(after: number, placeOf: (from: number) => number, isAtEnd = false): void {
    const end = Math.min(this.count(), after);
    let isChanged = !isAtEnd && this.planned.length > 0;

    // Damaged files also number pages that they do not have, and a new page would be one of these
    visitLabels(this.catalog, from => (isChanged ||= from >= end || placeOf(from) !== from));

    if (!isChanged) {
      return;
    }

    const labels = new Map<number, Labels>();

    for (const own of [...this.existing(), ...this.planned]) {
      const from = placeOf(own.from);

      // If nothing is left of what one is for, the next one takes its place
      labels.set(from, { ...own, from });
    }

    const isLeft = ({ from }: Labels): boolean => from < after || this.planned.length > 0;

    this.write([...labels.values()].filter(isLeft), after);
  }

  /** Write those of pages that exist, and keep the others. They have to be in order. */
  private write(labels: readonly Labels[], count: number): void {
    const entries = withFirst(labels.filter(({ from }) => from < count)).map(
      own => [own.from, dictOf(own)] as const,
    );

    this.written = entries.length > 0 ? writeNumberTree(entries) : undefined;
    this.catalog.set("PageLabels", this.written);
    this.planned = labels.filter(({ from }) => from >= count);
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
  const name = NAMES.get(style);

  return new PdfDict({
    S: name ? PdfName.of(name) : undefined,
    P: prefix ? PdfString.ofText(prefix) : undefined,
    St: start === 1 ? undefined : start,
  });
}

/** The last place where a part can begin that does not have to move for a new page. */
const lastInFront = (at: number, continues: boolean): number => (continues && at > 0 ? at - 1 : at);

/** The first page needs an entry as well. */
const withFirst = (labels: Labels[]): Labels[] =>
  labels.length > 0 && labels[0].from > 0 ? [plain(), ...labels] : labels;

const pick = <T>(items: readonly T[], numbers: readonly number[]): T[] =>
  numbers.map(number => items[number]);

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
