/** Puts the glyphs of a page together to words and lines, in the order that people read them. */

import { balanceOf, isTurned, signsBehindLetters, toReadingOrder } from "./direction";
import { clustersOf, isBlank, isJoined, isMark, joinText } from "./letters";
import { type PlacedGlyph, sizeOf } from "./read-glyphs";

/** A glyph in its line: `start` and `end` go along the line, whatever its angle is */
export interface LineGlyph {
  text: string;
  start: number;
  end: number;
  /** The one on the page. A space that is only a gap between words has none */
  glyph?: PlacedGlyph;
}

/** Glyphs that follow each other closely. Also one of the lines in the end */
export interface GlyphLine {
  glyphs: LineGlyph[];
  start: number;
  end: number;
  /** Where the letters stand: the distance from the origin, across the direction of the text */
  baseline: number;
  size: number;
  /** Which one it is in the content of the page */
  order: number;
}

/** The parts of a line with more space between them are columns or cells. In font sizes */
export const LARGE_GAP = 1;
/** A smaller gap is no space between words. The usual one is about 0.25 */
const SPACE = 0.17;
/** Fonts can put two letters closer to each other by this much, such as "T" and "A" */
const KERNING = 0.16;

export interface LinesOptions {
  /** Without it, all text at the same height is one line */
  detectColumns: boolean;
  /** Hears that there was too much to do to look for columns everywhere */
  onLimit(this: void): void;
}

/** Put glyphs together to lines. */
export function linesOf(glyphs: readonly PlacedGlyph[], options: LinesOptions): GlyphLine[] {
  // Text of different angles has nothing to do with each other
  const angles = new Map<number, GlyphLine[]>();

  for (const fragment of withoutCopies(fragmentsOf(signsBehindLetters(glyphs)))) {
    const { alongX, alongY } = fragment.glyphs[0].glyph!;
    const angle = Math.round((Math.atan2(alongY, alongX) * 90) / Math.PI);
    const group = angles.get(angle);

    if (group) {
      group.push(fragment);
    } else {
      angles.set(angle, [fragment]);
    }
  }

  const hasSpaces = glyphs.filter(({ text }) => isBlank(text)).length > glyphs.length * 0.04;
  const balance = balanceOf(glyphs);
  const lengthOf = (group: readonly GlyphLine[]) =>
    group.reduce((sum, fragment) => sum + fragment.glyphs.length, 0);

  return [...angles.values()]
    .sort((a, b) => lengthOf(b) - lengthOf(a))
    .flatMap(group => inReadingOrder(group, options))
    .map(row => toReadingOrder(joinRow(row, hasSpaces), balance));
}

/** Text can follow a curve, with a small turn at each letter: 20 degrees at most */
const MIN_COSINE = 0.94;
/** Fewer letters that go backwards are just next to each other */
const MIN_BACKWARDS = 4;

/** A glyph with its place seen from another one, in the direction of that. */
interface Step {
  along: number;
  up: number;
}

const stepBetween = (from: PlacedGlyph, to: PlacedGlyph): Step => {
  const [x, y] = [to.x - from.x, to.y - from.y];

  return { along: x * from.alongX + y * from.alongY, up: x * from.alongY - y * from.alongX };
};

/** Follow the order of the content as long as each glyph is next to the one before it. */
function fragmentsOf(glyphs: readonly PlacedGlyph[]): GlyphLine[] {
  const fragments: GlyphLine[] = [];
  let current: GlyphLine & { isBackwards?: boolean } = {
    glyphs: [],
    start: 0,
    end: 0,
    baseline: 0,
    size: 0,
    order: 0,
  };
  /** The last letter, and where it ends together with its signs */
  let last: { glyph: PlacedGlyph; start: number; end: number } | undefined;

  const finish = () => {
    fragments.push(...(current.isBackwards ? turnAround(current) : [current]));
  };

  for (const glyph of glyphs) {
    const { text, x, y, dx, dy, alongX, alongY } = glyph;
    const size = sizeOf(glyph);
    const length = dx * alongX + dy * alongY;

    if (last) {
      const { along, up } = stepBetween(last.glyph, glyph);
      const em = Math.max(size, current.size);
      const start = last.start + along;
      const end = start + length;
      const gap = start - last.end;
      const isSign = isMark(text) || isJoined(current.glyphs.at(-1)?.text);
      const isAlongside =
        alongX * last.glyph.alongX + alongY * last.glyph.alongY > MIN_COSINE &&
        Math.abs(up) < em * (isSign ? 1.2 : 0.5);

      // Bold text can be made by drawing each letter twice
      if (
        text === last.glyph.text &&
        Math.abs(along) < Math.min(length * 0.25, em * 0.1) &&
        Math.abs(up) < em * 0.1 &&
        !isBlank(text)
      ) {
        continue;
      }

      if (isAlongside && isSign && !current.isBackwards && gap > -em * 1.5 && gap < em * 0.5) {
        // Signs can be anywhere around their letter
        current.glyphs.push({ text, start, end, glyph });
        last.end = Math.max(last.end, end);
        current.start = Math.min(current.start, start);
        current.end = Math.max(current.end, end);
        continue;
      }

      // Some programs place the letters from the last one to the first, but write them in order
      const isBackwards =
        !(gap > -em * 0.4) &&
        end - last.start > -em * 1.2 &&
        end - last.start < em * 0.1 &&
        (current.isBackwards || current.glyphs.length === 1) &&
        !isTurned(text) &&
        !isTurned(last.glyph.text);

      if (
        isAlongside &&
        (isBackwards || (gap > -em * 0.4 && gap < em * LARGE_GAP && !current.isBackwards))
      ) {
        current.glyphs.push({ text, start, end, glyph });
        current.start = Math.min(current.start, start);
        current.end = Math.max(current.end, end);
        current.isBackwards = isBackwards;

        if (size > current.size && !isBlank(text)) {
          // What came before was raised or lowered
          current.size = size;
          current.baseline = y * alongX - x * alongY;
        }

        last = { glyph, start, end };
        continue;
      }

      finish();
    }

    const start = x * alongX + y * alongY;
    const end = start + length;

    current = {
      glyphs: [{ text, start, end, glyph }],
      start,
      end,
      baseline: y * alongX - x * alongY,
      size,
      order: fragments.length,
    };
    last = { glyph, start, end };
  }

  if (last) {
    finish();
  }

  return fragments.filter(fragment => fragment.glyphs.some(({ text }) => !isBlank(text)));
}

/** Text that goes backwards on the page, as if it went forwards. */
function turnAround(fragment: GlyphLine): GlyphLine[] {
  const { glyphs, start, end } = fragment;
  // Spaces and signs are written that way in Arabic and Hebrew, and have no direction themselves
  const isText = glyphs.some(({ text }) => /[\p{L}\p{N}]/u.test(text));

  return glyphs.length < MIN_BACKWARDS || !isText
    ? glyphs.map(glyph => ({ ...fragment, start: glyph.start, end: glyph.end, glyphs: [glyph] }))
    : [
        {
          ...fragment,
          glyphs: glyphs.map(glyph => ({
            ...glyph,
            start: start + end - glyph.end,
            end: start + end - glyph.start,
          })),
        },
      ];
}

/** The size of the squares that a page is divided into, in points */
const SQUARE = 10;

/** Leave out text that is drawn again nearly at the same place, for a shadow or to make it bold. */
function withoutCopies(fragments: GlyphLine[]): GlyphLine[] {
  // By the square of the page and the text. Maps can have the same text at thousands of places
  const squares = new Map<string, GlyphLine[]>();
  const squareOf = (position: number) => Math.floor(position / SQUARE);

  return fragments.filter(fragment => {
    const text = joinText(fragment.glyphs);
    const { start, baseline, size } = fragment;
    const reach = Math.min(size * 0.15, SQUARE * 5);

    const near = (position: number) => {
      const first = squareOf(position - reach);

      return Array.from({ length: squareOf(position + reach) - first + 1 }, (_, i) => first + i);
    };

    const isCopy = near(start).some(x =>
      near(baseline).some(y =>
        squares
          .get(`${x} ${y} ${text}`)
          ?.some(
            other =>
              Math.abs(other.start - start) < reach && Math.abs(other.baseline - baseline) < reach,
          ),
      ),
    );

    if (isCopy) {
      return false;
    }

    const key = `${squareOf(start)} ${squareOf(baseline)} ${text}`;
    const others = squares.get(key);

    if (others) {
      others.push(fragment);
    } else {
      squares.set(key, [fragment]);
    }

    return true;
  });
}

type Row = GlyphLine[];

function inReadingOrder(fragments: GlyphLine[], options: LinesOptions): Row[] {
  const rows = rowsOf(fragments);
  const columns = options.detectColumns
    ? findColumns(rows, new ColumnSearch(options.onLimit))
    : undefined;

  if (!columns) {
    return rows;
  }

  const { from, to, middle } = columns;
  const inside = rows.slice(from, to).flat();

  return [
    ...rows.slice(0, from),
    ...inReadingOrder(
      inside.filter(({ start }) => start < middle),
      options,
    ),
    ...inReadingOrder(
      inside.filter(({ start }) => start >= middle),
      options,
    ),
    ...inReadingOrder(rows.slice(to).flat(), options),
  ];
}

/** Fragments at the same height, from left to right. */
function rowsOf(fragments: readonly GlyphLine[]): Row[] {
  const usual = usualSize(fragments);
  const unlike = ({ size }: GlyphLine) => Math.max(size / usual, usual / size);
  const rows: Row[] = [];

  // The usual text makes the lines, and then the rest finds the one that it belongs to
  for (const fragment of fragments.toSorted(
    (a, b) => Math.round(unlike(a) * 4) - Math.round(unlike(b) * 4) || a.baseline - b.baseline,
  )) {
    let nearest: Row | undefined;
    let distance = Infinity;

    for (const row of rows) {
      const away = Math.abs(row[0].baseline - fragment.baseline);

      if (away < distance && isBeside(row[0], fragment)) {
        nearest = row;
        distance = away;
      }
    }

    if (nearest) {
      nearest.push(fragment);
    } else {
      rows.push([fragment]);
    }
  }

  return rows
    .sort(([x], [y]) => x.baseline - y.baseline)
    .map(row => row.sort((x, y) => x.start - y.start));
}

/** The size that most of the text has. */
function usualSize(fragments: readonly GlyphLine[]): number {
  const counts = new Map<number, number>();

  for (const { size, glyphs } of fragments) {
    counts.set(size, (counts.get(size) ?? 0) + glyphs.length);
  }

  return [...counts].reduce((best, next) => (next[1] > best[1] ? next : best), [1, 0])[0];
}

/** Whether two fragments are in the same line. Raised numbers are, but not all beside a large one */
function isBeside(a: GlyphLine, b: GlyphLine): boolean {
  const small = Math.min(a.size, b.size);

  if (Math.max(a.size, b.size) < small * 1.3) {
    return Math.abs(a.baseline - b.baseline) < small * 0.4;
  }

  const top = Math.max(a.baseline - a.size * 0.8, b.baseline - b.size * 0.8);
  const bottom = Math.min(a.baseline + a.size * 0.2, b.baseline + b.size * 0.2);

  return bottom - top > small * 0.6;
}

/** Columns have at least so many lines next to each other */
const MIN_COLUMN_LINES = 3;
/** Shorter lines are the cells of a table, which belong together */
const MIN_COLUMN_TEXT = 18;

interface Columns {
  from: number;
  to: number;
  middle: number;
}

interface Gap {
  left: number;
  right: number;
}

/**
 * How many fragments to go through for columns that have columns themselves. A very large table can have so many ways to
 * divide it that all of them would take minutes. It is no time, so that slow and fast computers read the same.
 */
const EFFORT_LIMIT = 50_000;

/**
 * How many steps each fragment gives back, so that a table does not use up what the text below it
 * needs. The time for a page still only grows with what is on it.
 */
const STEPS_PER_FRAGMENT = 200;

/**
 * What is known while looking for columns. The sides of a gap can have columns themselves, and so on
 * in these, which are often the same ones again. Without this, each column of a table would double the
 * work, because it is one more place to divide the others.
 */
class ColumnSearch {
  private readonly ids = new Map<GlyphLine, number>();
  private readonly results = new Map<string, boolean>();
  private left = EFFORT_LIMIT;

  constructor(private readonly onLimit: LinesOptions["onLimit"]) {}

  /** Go on with the next row of the page. */
  refill(row: Row): void {
    const steps = Math.max(this.left, 0) + row.length * STEPS_PER_FRAGMENT;

    this.left = Math.min(steps, EFFORT_LIMIT);
  }

  /** Count the steps of going through some rows. */
  count(rows: readonly Row[]): void {
    this.left -= rows.reduce((sum, row) => sum + row.length, 0);
  }

  /**
   * Whether rows are columns themselves. In a table where cells are empty, there are too many
   * different rows to look at all of them. What takes too long is a table.
   */
  areColumns(rows: readonly Row[], find: () => boolean): boolean {
    // They are parts of the rows of the page, so that this says which ones
    const key = rows.map(row => `${this.idOf(row[0])} ${row.length}`).join();
    const known = this.results.get(key);

    if (known !== undefined) {
      return known;
    }

    if (this.left <= 0) {
      this.onLimit();

      return false;
    }

    const result = find();

    if (this.left > 0) {
      this.results.set(key, result);
    }

    return result;
  }

  private idOf(fragment: GlyphLine): number {
    const id = this.ids.get(fragment) ?? this.ids.size;

    this.ids.set(fragment, id);

    return id;
  }
}

/**
 * A vertical strip without text, with running text on both sides.
 *
 * @param isInside Whether the rows are a side of another strip
 */
function findColumns(
  rows: readonly Row[],
  search: ColumnSearch,
  isInside = false,
): Columns | undefined {
  let best: Columns | undefined;
  let open: Array<Gap & { from: number }> = [];

  const finish = ({ left, right, from }: Gap & { from: number }, to: number) => {
    const middle = (left + right) / 2;
    const region = rows.slice(from, to);

    if (region.length > (best ? best.to - best.from : 0) && areColumns(region, middle, search)) {
      best = { from, to, middle };
    }
  };

  for (const [index, row] of rows.entries()) {
    if (!isInside) {
      search.refill(row);
    }

    const em = Math.min(...row.map(({ size }) => size));
    const [first] = row;
    const gaps: Gap[] = [
      { left: -Infinity, right: first.start },
      ...row.slice(1).map((fragment, i) => ({ left: row[i].end, right: fragment.start })),
      { left: Math.max(...row.map(({ end }) => end)), right: Infinity },
    ];
    const next: typeof open = [];

    for (const gap of open) {
      const narrowed = gaps
        .map(({ left, right }) => ({
          left: Math.max(left, gap.left),
          right: Math.min(right, gap.right),
        }))
        .find(({ left, right }) => right - left > em * LARGE_GAP * 0.7);

      if (narrowed) {
        next.push({ ...narrowed, from: gap.from });
      } else {
        finish(gap, index);
      }
    }

    // The lines of two columns can be at different heights
    const before = rows[index - 1];
    const isNear = before && row[0].baseline - before[0].baseline < em * 0.9;
    const band = isNear ? [...before, ...row].sort((a, b) => a.start - b.start) : row;
    let end = -Infinity;

    for (const fragment of band) {
      const gap = { left: end, right: fragment.start };

      if (
        end > -Infinity &&
        gap.right - gap.left > em * LARGE_GAP * 0.7 &&
        !next.some(({ left, right }) => left < gap.right && right > gap.left)
      ) {
        next.push({ ...gap, from: isNear ? index - 1 : index });
      }

      end = Math.max(end, fragment.end);
    }

    open = next;
  }

  for (const gap of open) {
    finish(gap, rows.length);
  }

  return best && extend(rows, best);
}

/** Add the lines above and below that belong to the text of only one of the columns. */
function extend(rows: readonly Row[], { from, to, middle }: Columns): Columns {
  const isNext = (index: number, step: number) => {
    const [row, other] = [rows[index], rows[index + step]];

    return (
      row !== undefined &&
      new Set(row.map(({ start }) => start < middle)).size === 1 &&
      row.every(({ start, end }) => start >= middle || end <= middle) &&
      other.some(
        ({ start, end, size, baseline }) =>
          start < row.at(-1)!.end &&
          end > row[0].start &&
          Math.abs(size - row[0].size) < size * 0.1 &&
          Math.abs(baseline - row[0].baseline) < size * 1.8,
      )
    );
  };
  let [first, end] = [from, to];

  while (isNext(first - 1, 1)) {
    first--;
  }

  while (isNext(end, -1)) {
    end++;
  }

  return { from: first, to: end, middle };
}

/** Whether the two sides of a gap are columns, and not the cells of a table. */
function areColumns(rows: readonly Row[], middle: number, search: ColumnSearch): boolean {
  search.count(rows);

  const sides = [
    rows.map(row => row.filter(({ start }) => start < middle)),
    rows.map(row => row.filter(({ start }) => start >= middle)),
  ] as const;
  const [left, right] = sides.map(side => side.filter(row => row.length > 0));

  if (Math.min(left.length, right.length) < MIN_COLUMN_LINES) {
    return false;
  }

  // Most programs write one column after the other, but tables row by row. It takes the longest to
  // find out, and the rest is often enough
  let apart: boolean | undefined;
  const isApart = () => {
    if (apart === undefined) {
      const inOrder = rows.flat().toSorted((x, y) => x.order - y.order);
      const changes = inOrder.filter(
        ({ start }, i) => i > 0 && start < middle !== inOrder[i - 1].start < middle,
      );

      apart = changes.length <= Math.max(2, rows.length * 0.1);
    }

    return apart;
  };
  const isShared = rows.map((_, i) => sides[0][i].length > 0 && sides[1][i].length > 0);

  if (
    sides.every(side =>
      isRunningText(
        side.filter((_, i) => isShared[i]),
        isApart,
        search,
      ),
    )
  ) {
    return true;
  }

  // The lines of columns are not always at the same height, but the cells of a table are
  const aligned = rows.filter(
    (row, i) =>
      isShared[i] &&
      Math.abs(sides[0][i][0].baseline - sides[1][i][0].baseline) < row[0].size * 0.15,
  );

  return aligned.length <= Math.min(left.length, right.length) * 0.7 && isApart();
}

/**
 * Whether the lines have gaps at the same place, as between the cells of a table: most of them a wide one, or half of
 * them any and the others no text there. Text that fills its cell leaves a narrow gap, and the last cells can be empty.
 */
function hasCells(rows: readonly Row[]): boolean {
  const sides: Array<{ at: number; step: number; wide: number; inside: number }> = [];
  const addGap = (from: number, to: number, isInside: boolean, isWide: boolean): void => {
    const [inside, wide] = [Number(isInside), Number(isWide)];

    if (to > from) {
      sides.push(
        { at: from, step: 1, inside, wide },
        { at: to, step: -1, inside: -inside, wide: -wide },
      );
    }
  };

  for (const row of rows) {
    addGap(-Infinity, row[0].start, false, false);
    row.forEach(({ start, size }, i) => {
      if (i > 0) {
        const { end } = row[i - 1];

        addGap(end, start, true, start - end > size * LARGE_GAP);
      }
    });
    addGap(row.at(-1)!.end, Infinity, false, false);
  }

  const open = { any: 0, inside: 0, wide: 0 };

  return sides
    .sort((a, b) => a.at - b.at || a.step - b.step)
    .some(({ step, inside, wide }) => {
      open.any += step;
      open.inside += inside;
      open.wide += wide;

      return (
        open.wide > rows.length * 0.7 ||
        (open.any === rows.length && open.inside >= rows.length * 0.5)
      );
    });
}

/** Whether lines are long enough for sentences, and more than numbers. */
function hasLongLines(rows: readonly Row[]): boolean {
  const all = rows
    .flat()
    .map(({ glyphs }) => joinText(glyphs))
    .join("");
  const letters = all.match(/[\p{L}\p{M}]/gu)?.length ?? 0;

  return all.length >= rows.length * MIN_COLUMN_TEXT && letters >= all.length * 0.55;
}

/**
 * Whether lines are sentences that go on in the next one.
 *
 * @param isApart Finds out whether they are written one after the other
 * @param search For columns in columns
 */
function isRunningText(
  rows: readonly Row[],
  isApart: () => boolean,
  search: ColumnSearch,
): boolean {
  if (rows.length < MIN_COLUMN_LINES) {
    return false;
  }

  const withCells = rows.filter(row =>
    row.some(({ start, size }, i) => i > 0 && start - row[i - 1].end > size * LARGE_GAP),
  );

  if (withCells.length > rows.length * 0.3) {
    return (
      search.areColumns(rows, () => {
        const inner = hasLongLines(rows) ? findColumns(rows, search, true) : undefined;

        return inner !== undefined && inner.to - inner.from > rows.length * 0.7;
      }) ||
      // Narrow columns that are justified have wide gaps as well, at another place in each line
      (hasLongLines(rows) && !hasCells(withCells) && isApart())
    );
  }

  if (!hasLongLines(rows)) {
    return false;
  }

  if (isApart()) {
    return true;
  }

  // Lines go on until there is no more space, while cells are as short as their text
  const widths = rows.map(row => row.at(-1)!.end - row[0].start).sort((x, y) => x - y);
  const usual = widths[Math.floor(widths.length * 0.9)];

  return widths.filter(width => width > usual * 0.75).length > widths.length * 0.5;
}

/**
 * Put fragments into the gaps of others. Some files draw a word without one of its letters, and
 * add that later.
 */
function fillGaps(row: Row): Row {
  const result: Row = [];

  for (const fragment of row) {
    const { start, end, baseline, size } = fragment;
    const at = result.findIndex(
      other =>
        start >= other.start &&
        end <= other.end &&
        Math.abs(baseline - other.baseline) < size * 0.1 &&
        Math.abs(size - other.size) < size * 0.1 &&
        fragment.glyphs.every(glyph => !other.glyphs.some(next => overlaps(glyph, next))),
    );

    if (at < 0) {
      result.push(fragment);
      continue;
    }

    const letters = clustersOf([...result[at].glyphs, ...fragment.glyphs]);

    letters.sort(([a], [b]) => a.start - b.start);
    result[at] = { ...result[at], glyphs: letters.flat() };
  }

  return result;
}

/** Whether two glyphs are at the same place, by more than what is usual between letters. */
function overlaps(a: LineGlyph, b: LineGlyph): boolean {
  const width = Math.min(a.end - a.start, b.end - b.start);

  return (
    !isBlank(a.text) &&
    !isBlank(b.text) &&
    Math.min(a.end, b.end) - Math.max(a.start, b.start) > Math.max(width, 0) * 0.3
  );
}

/** Make one line of all that is at the same height. */
function joinRow(fragments: Row, hasSpaces: boolean): GlyphLine {
  const row = fillGaps(fragments);
  const [first] = row;
  const largest = row.reduce((a, b) => (b.size > a.size ? b : a), first);
  const glyphs: LineGlyph[] = [];

  for (const [i, fragment] of row.entries()) {
    const last = glyphs.at(-1);

    if (last && !isBlank(last.text) && !isBlank(fragment.glyphs[0].text)) {
      // The last glyph can be a sign in the middle of its letter
      const end = Math.max(last.end, row[i - 1].end);

      if (fragment.start - end > Math.min(fragment.size, largest.size) * SPACE) {
        glyphs.push({ text: " ", start: end, end: fragment.start });
      }
    }

    glyphs.push(...withSpaces(fragment, hasSpaces));
  }

  const isText = ({ text }: LineGlyph) => !isBlank(text);

  return {
    // Many programs end their lines with a space
    glyphs: glyphs.slice(glyphs.findIndex(isText), glyphs.findLastIndex(isText) + 1),
    start: first.start,
    end: Math.max(...row.map(({ end }) => end)),
    baseline: largest.baseline,
    size: largest.size,
    order: first.order,
  };
}

/** Add spaces where there is a gap between two glyphs. */
function withSpaces({ glyphs, size }: GlyphLine, hasSpaces: boolean): LineGlyph[] {
  const result: LineGlyph[] = [];
  const limit = size * SPACE + spacingOf(glyphs, size, hasSpaces);
  const starts = glyphs.map(({ start }) => start);
  let end = -Infinity;

  // Signs can take space in front of their letter, in text from right to left
  for (let i = glyphs.length - 2; i >= 0; i--) {
    if (isMark(glyphs[i + 1].text)) {
      starts[i] = Math.min(starts[i], starts[i + 1]);
    }
  }

  for (const [i, glyph] of glyphs.entries()) {
    const last = result.at(-1);
    const start = starts[i];

    if (
      last &&
      start - end > limit &&
      !isBlank(last.text) &&
      !isBlank(glyph.text) &&
      !isMark(glyph.text) &&
      !isJoined(last.text) &&
      // The file says all of the text there, also where a part of a letter has no text of its own
      !(glyph.glyph?.marked && glyph.glyph.marked === last.glyph?.marked)
    ) {
      result.push({ text: " ", start: end, end: start });
    }

    result.push(glyph);
    end = Math.max(isMark(glyph.text) ? end : -Infinity, glyph.end);
  }

  return result;
}

/**
 * The space that is added between all letters, such as in a title. 0 for most text.
 *
 * @param hasSpaces Whether there are spaces on the page, so that words do not need a gap
 */
function spacingOf(glyphs: readonly LineGlyph[], size: number, hasSpaces: boolean): number {
  const between: number[] = [];
  let hasBlank = false;
  let widest = -Infinity;
  let before: LineGlyph[] | undefined;

  for (const letter of clustersOf(glyphs)) {
    const [{ text, start }] = letter;

    if (before) {
      // Signs can be anywhere around their letter
      const gap = start - before.reduce((end, glyph) => Math.max(end, glyph.end), -Infinity);

      widest = Math.max(widest, gap);

      if (isBlank(text)) {
        hasBlank = true;
      } else if (!isBlank(before[0].text)) {
        between.push(gap);
      }
    }

    before = letter;
  }

  const least = size * SPACE * 0.5;

  // In most text, the gap in the middle is as small as that. Counting tells without sorting them
  if (
    between.length < (hasSpaces ? 2 : 3) ||
    between.filter(gap => gap < least).length > between.length >> 1
  ) {
    return 0;
  }

  const middle = between.sort((a, b) => a - b)[between.length >> 1];
  const kerned = middle - size * KERNING;
  const isLike = (gap: number) => gap > kerned && gap < middle + size * 0.1;
  // In words such as "A or B", the letters without a gap show that the others are spaces. In a title such as "TOTAL",
  // the gap of "TA" is only smaller. Larger gaps can be spaces in a title such as "T O  D O"
  const isNone = (gap: number) => gap < Math.min(least, kerned);
  const isEven =
    between.filter(isLike).length > between.length * 0.6 &&
    between.filter(isNone).length < between.length * 0.1;
  // If all gaps are the same, they are the spaces between short words
  const hasWords = hasSpaces || hasBlank || widest > middle + size * SPACE;

  return isEven && hasWords ? middle : 0;
}
