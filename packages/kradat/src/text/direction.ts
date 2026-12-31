/**
 * Text that goes from right to left. On the page, everything is in the order that it is seen,
 * and has to be turned around where it is read the other way.
 */

import { directionOf, levelsOf, mirrorOf, type TextDirection, visualOrder } from "../fonts/bidi";
import { clustersOf, isBlank, isMark, joinText } from "./letters";
import { type PlacedGlyph, sizeOf } from "./read-glyphs";
import { type GlyphLine, LARGE_GAP, type LineGlyph } from "./text-lines";

/** Where the writing systems from right to left are. This finds out quickly that there are none */
const RIGHT_TO_LEFT =
  /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

/** Whether a glyph is of a writing system that goes from right to left */
export const isTurned = (text: string): boolean =>
  RIGHT_TO_LEFT.test(text) && directionOf(text) === "rtl";

/**
 * The direction that most letters of a page have: from -1, all to the right or none at all, to 1,
 * all to the left
 */
export function balanceOf(glyphs: ReadonlyArray<{ text: string }>): number {
  const counts = new Map<string, number>();

  for (const { text } of glyphs) {
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }

  let [turned, all] = [0, 0];

  for (const [text, count] of counts) {
    if (isTurned(text)) {
      turned += count;
      all += count;
    } else if (/\p{L}/u.test(text)) {
      all += count;
    }
  }

  return all === 0 ? -1 : (2 * turned) / all - 1;
}

/**
 * Put the signs of letters behind them. In text from right to left, most programs write them
 * before their letter, because they write from left to right.
 */
export function signsBehindLetters(glyphs: readonly PlacedGlyph[]): readonly PlacedGlyph[] {
  if (!glyphs.some(({ text }) => isMark(text) && RIGHT_TO_LEFT.test(text))) {
    return glyphs;
  }

  /** Signs that follow each other, and the letters around them */
  const groups: Array<{ start: number; end: number }> = [];

  for (let start = 0; start < glyphs.length; start++) {
    let end = start;

    while (end < glyphs.length && isMark(glyphs[end].text)) {
      end++;
    }

    if (
      end > start &&
      !glyphs[start].isInOrder &&
      [glyphs[start - 1], glyphs[end]].some(next => next && isTurned(next.text))
    ) {
      groups.push({ start, end });
    }

    start = end;
  }

  // By how far away they are. All signs of a font together tell more than one alone
  const differences = new Map<PlacedGlyph["font"], number[]>();

  for (const { start, end } of groups) {
    for (const sign of glyphs.slice(start, end)) {
      const list = differences.get(sign.font) ?? [];

      list.push(distanceTo(sign, glyphs[start - 1]) - distanceTo(sign, glyphs[end]));
      differences.set(sign.font, list);
    }
  }

  const result = [...glyphs];

  for (const { start, end } of groups) {
    const list = differences.get(glyphs[start].font)!;
    const usual = list.reduce((sum, difference) => sum + difference, 0) / list.length;

    // Where a sign starts can be the place between two letters
    if (usual > -0.05 && end < glyphs.length) {
      result.splice(start, end - start + 1, ...glyphs.slice(start, end + 1).reverse());
    }
  }

  return result;
}

/** From the middle of a sign to a letter, in font sizes. At most 1, also if there is no letter */
function distanceTo(sign: PlacedGlyph, letter: PlacedGlyph | undefined): number {
  if (!letter || !isTurned(letter.text)) {
    return 1;
  }

  const { alongX, alongY } = letter;
  const [x, y] = [sign.x + sign.dx / 2 - letter.x, sign.y + sign.dy / 2 - letter.y];
  const along = x * alongX + y * alongY;
  const size = sizeOf(letter) || 1;
  const width = letter.dx * alongX + letter.dy * alongY;

  return Math.abs(x * alongY - y * alongX) > size
    ? 1
    : Math.min(1, Math.max(0, -along, along - width) / size);
}

/**
 * Put the glyphs of a line in the order that they are read.
 *
 * @param balance That of the page
 */
export function toReadingOrder(line: GlyphLine, balance: number): GlyphLine {
  // Without letters that go to the left on the page, nothing is turned
  if (balance === -1) {
    return line;
  }

  const hasLetters = RIGHT_TO_LEFT.test(joinText(line.glyphs));
  // Columns and cells are texts of their own
  const cells: LineGlyph[][] = [[]];

  for (const glyph of line.glyphs) {
    if (!glyph.glyph && glyph.end - glyph.start > line.size * LARGE_GAP) {
      cells.push([glyph], []);
    } else {
      cells.at(-1)!.push(glyph);
    }
  }

  const ordered = cells.map(cell => cellInOrder(cell, balance));

  return { ...line, glyphs: (hasLetters && balance > 0 ? ordered.reverse() : ordered).flat() };
}

/** How a text can be read */
interface Reading {
  /** For each place in the text, which cluster of the page is there */
  order: number[];
  texts: string[];
  /** How many things are not as people write them */
  doubts: number;
}

function cellInOrder(glyphs: readonly LineGlyph[], balance: number): LineGlyph[] {
  const clusters = clustersOf(glyphs);
  const texts = clusters.map(joinText);

  const reading = texts.some(isTurned) ? findReading(texts, balance) : turnedAround(texts, balance);

  if (!reading) {
    return [...glyphs];
  }

  const { order, texts: read } = reading;

  return percentBehind(
    order.map((at, i) => {
      const cluster = clusters[at];

      // Only the character is another one, and it is alone
      return read[i] === texts[at] ? cluster : [{ ...cluster[0], text: read[i] }];
    }),
  ).flat();
}

/**
 * How to read a cell without letters from right to left, such as "(12)" in a table in Hebrew. Files that name the
 * character of a bracket, and not what it looks like, have ")12(" there. Undefined if it is read
 * from the left.
 */
function turnedAround(texts: readonly string[], balance: number): Reading | undefined {
  if (!texts.some(isMirrored) || hasPairs(texts)) {
    return undefined;
  }

  const isInBrackets = CLOSING.includes(texts[0]) && OPENING.includes(texts.at(-1)!);
  const isFromLeft = balance <= 0 || texts.some(text => /\p{L}/u.test(text));

  // Lines of a text from the left can be "12) and the second part (13"
  if (isFromLeft && !isInBrackets) {
    return undefined;
  }

  const reading = settle(texts, "rtl", false, levelsIn(texts, "rtl"));

  return hasPairs(reading.texts) ? reading : undefined;
}

const isMirrored = (text: string): boolean =>
  text.length === 1 && mirrorOf(text.charCodeAt(0)) !== undefined;

/** The levels can change what they are made from, but settle down soon. More rounds find no more */
const MAX_ROUNDS = 2;
/** For so many numbers in a line, both is tried: that they belong to the word before, or not */
const MAX_NUMBERS = 3;
const RIGHT_TO_LEFT_MARK = "\u200f";
/** A line that goes against the page counts as half a doubt: one sign at a strange place is worse */
const UNUSUAL = 0.5;

/**
 * Find the text that looks like what is on the page. The rules of Unicode only tell how to get
 * from the text to its look, so this tries what it could be until both are the same.
 *
 * @param texts From left to right
 */
function findReading(texts: readonly string[], balance: number): Reading {
  const isUsual = balance > 0 || !texts.some(text => /\p{L}/u.test(text) && !isTurned(text));
  const directions: TextDirection[] = isUsual ? ["rtl", "ltr"] : ["ltr", "rtl"];
  // Some files name the character of a bracket, and others what it looks like. Then it is tried
  // whether brackets belong to the letters beside them
  const looks: Array<[isLook: boolean, isInside: boolean]> = texts.some(isMirrored)
    ? [
        [true, false],
        [false, false],
        [true, true],
        [false, true],
      ]
    : [[false, false]];
  const numbers = texts.flatMap((_, i) => (startsNumber(texts, i) ? [i] : [])).slice(-MAX_NUMBERS);
  let best: Reading | undefined;

  for (let choice = 0; choice < 1 << numbers.length; choice++) {
    const apart = new Set(numbers.filter((_, i) => choice & (1 << i)));

    for (const direction of directions) {
      const extra = direction === directions[0] ? 0 : UNUSUAL;

      for (const [isLook, isInside] of looks) {
        // Nothing is better than no doubts, and this comes first for most lines
        if (!best || best.doubts > extra) {
          const levels = levelsIn(texts, direction, apart);
          const start = isInside ? withBrackets(texts, levels) : levels;
          const { doubts, ...reading } = settle(texts, direction, isLook, start);

          if (!best || doubts + extra < best.doubts) {
            best = { ...reading, doubts: doubts + extra };
          }
        }
      }
    }
  }

  return best!;
}

/**
 * The levels with the brackets beside letters that go to the left as a part of these. The one on
 * the left of "(אב)" is behind them, but it looks as if it were before them.
 */
const withBrackets = (texts: readonly string[], levels: readonly number[]): number[] =>
  levels.map((level, i) =>
    isMirrored(texts[i]) && level % 2 === 0
      ? (levels.slice(Math.max(0, i - 1), i + 2).find(near => near % 2) ?? level)
      : level,
  );

/** Whether a number starts there that is not a part of a word */
const startsNumber = (texts: readonly string[], i: number): boolean =>
  i > 0 &&
  isDigit(texts[i]) &&
  !/[\p{L}\p{Nd}]/u.test(texts[i - 1]) &&
  !(/^[.,:/]$/.test(texts[i - 1]) && isDigit(texts[i - 2]));

/** @param apart Numbers that do not belong to what is before them */
function levelsIn(
  texts: readonly string[],
  direction: TextDirection,
  apart?: ReadonlySet<number>,
): number[] {
  const parts = texts.map((text, i) => (apart?.has(i) ? RIGHT_TO_LEFT_MARK : "") + text);
  const levels = levelsOf(parts.join(""), direction);
  let at = 0;

  return parts.map(part => {
    at += part.length;

    return levels?.[at - 1] ?? (direction === "rtl" ? 1 : 0);
  });
}

function settle(
  texts: readonly string[],
  direction: TextDirection,
  isLook: boolean,
  start: readonly number[],
): Reading {
  let levels = [...start];
  let result: Reading | undefined;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    // Turning around is its own reverse
    const order = visualOrder(levels);
    const read = order.map(at =>
      isLook && levels[at] % 2 && isMirrored(texts[at])
        ? String.fromCharCode(mirrorOf(texts[at].charCodeAt(0))!)
        : texts[at],
    );
    const found = levelsIn(read, direction);
    const isSame = visualOrder(found).every((place, i) => order[place] === i);

    if (isSame || !result) {
      // Most often, the first letter decides about the direction
      const isUsual = directionOf(read.join("")) === direction;

      result = {
        order,
        texts: read,
        doubts: doubtsAbout(read) + (isUsual ? 0 : 1) + (isSame ? 0 : 2),
      };
    }

    if (isSame) {
      break;
    }

    levels = [...levels];

    for (const [i, at] of order.entries()) {
      levels[at] = found[i];
    }
  }

  return result!;
}

const OPENING = "([{«‹";
const CLOSING = ")]}»›";

/** Whether each bracket has its other one */
function hasPairs(texts: readonly string[]): boolean {
  const open: string[] = [];

  return (
    texts.every(text => {
      if (text.length === 1 && OPENING.includes(text)) {
        open.push(CLOSING[OPENING.indexOf(text)]);
      }

      return !(text.length === 1 && CLOSING.includes(text)) || open.pop() === text;
    }) && open.length === 0
  );
}

/** Count the signs that stand where nobody writes them. */
function doubtsAbout(texts: readonly string[]): number {
  const open: string[] = [];
  let doubts = 0;

  for (const [i, text] of texts.entries()) {
    const isAfterSpace = i === 0 || isBlank(texts[i - 1]);
    const isBeforeSpace = i === texts.length - 1 || isBlank(texts[i + 1]);

    if (text.length !== 1) {
      continue;
    }

    if (OPENING.includes(text)) {
      open.push(CLOSING[OPENING.indexOf(text)]);
      doubts += isBeforeSpace && !isAfterSpace ? 1 : 0;
    } else if (CLOSING.includes(text)) {
      if (open.at(-1) === text) {
        open.pop();
      } else {
        doubts++;
      }

      doubts += isAfterSpace && !isBeforeSpace ? 1 : 0;
    } else if (/[.,:;!?…\u060c\u061b\u061f\u06d4]/.test(text)) {
      doubts += isAfterSpace && !isBeforeSpace && /\p{L}/u.test(texts[i + 1]) ? 1 : 0;
      doubts += i === 0 && isBeforeSpace && texts.length > 1 ? 1 : 0;
    }
  }

  return doubts + open.length;
}

const isDigit = (text: string | undefined): boolean => /^\p{Nd}/u.test(text ?? "");

/**
 * The rules put a percent sign on the other side of Arabic numbers, and many programs do not. It
 * is read behind the number either way.
 */
function percentBehind(clusters: LineGlyph[][]): LineGlyph[][] {
  const textAt = (i: number): string | undefined => clusters[i]?.[0].text;

  for (let i = 0; i < clusters.length; i++) {
    const before = textAt(i - 1);

    if (
      /^[%‰٪]$/.test(textAt(i)!) &&
      isDigit(textAt(i + 1)) &&
      (before === undefined || isBlank(before) || isTurned(before))
    ) {
      let end = i + 1;

      while (
        isDigit(textAt(end)) ||
        (/^[.,\u066b\u066c]$/.test(textAt(end) ?? "") && isDigit(textAt(end + 1)))
      ) {
        end++;
      }

      clusters.splice(end - 1, 0, ...clusters.splice(i, 1));
      i = end - 1;
    }
  }

  return clusters;
}
