/**
 * Text that goes from right to left, and what goes the other way inside of it: numbers, words of
 * other languages, brackets. Follows the Unicode Bidirectional Algorithm (UAX #9), and names its
 * rules, such as W1.
 */

import { BIDI_CLASSES, BRACKETS, CLASS_RANGES, OTHER_MIRRORS } from "./bidi-data.generated";

/** From left to right, or from right to left */
export type TextDirection = "ltr" | "rtl";

type BidiClass = (typeof BIDI_CLASSES)[number];

/** Embeddings in each other. More are ignored (BD2) */
const MAX_DEPTH = 125;
/** Brackets that wait for the one that closes them. With more, none of them count (BD16) */
const MAX_OPEN = 63;

/** The first character of each range, and the classes of the ranges */
let ranges: { starts: Uint32Array; classes: BidiClass[] } | undefined;

function readRanges(): { starts: Uint32Array; classes: BidiClass[] } {
  const starts: number[] = [];
  const classes: BidiClass[] = [];
  let start = 0;

  for (const [, length, letter] of CLASS_RANGES.matchAll(/([\da-z]+)([A-Z])/g)) {
    starts.push(start);
    classes.push(BIDI_CLASSES[letter.charCodeAt(0) - 65]);
    start += Number.parseInt(length, 36);
  }

  return { starts: Uint32Array.from(starts), classes };
}

function classOf(codePoint: number): BidiClass {
  const { starts, classes } = (ranges ??= readRanges());
  let [low, high] = [0, starts.length - 1];

  while (low < high) {
    const middle = (low + high + 1) >> 1;

    if (starts[middle] <= codePoint) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }

  return classes[low];
}

function readPairs(data: string): Array<[number, number]> {
  let first = 0;

  return data.split(" ").map(item => {
    const [, distance, by = "1"] = /^([\da-z]+?)([+-]\d+)?$/.exec(item)!;

    first += Number.parseInt(distance, 36);

    return [first, first + Number(by)];
  });
}

interface Bracket {
  other: number;
  opens: boolean;
}

let brackets: Map<number, Bracket> | undefined;
let mirrors: Map<number, number> | undefined;

function bracketAt(codePoint: number): Bracket | undefined {
  brackets ??= new Map(
    readPairs(BRACKETS).flatMap(([open, close]): Array<[number, Bracket]> => [
      [open, { other: close, opens: true }],
      [close, { other: open, opens: false }],
    ]),
  );

  return brackets.get(codePoint);
}

/** The character that looks like the mirror image of another one, which text to the left shows */
export function mirrorOf(codePoint: number): number | undefined {
  mirrors ??= new Map(
    [...readPairs(BRACKETS), ...readPairs(OTHER_MIRRORS)].flatMap(([a, b]) => [
      [a, b],
      [b, a],
    ]),
  );

  return mirrors.get(codePoint);
}

/** What can make a text go to the left: letters, numbers of Arabic, and signs that say so */
const RIGHT_TO_LEFT: ReadonlySet<BidiClass> = new Set([
  "R",
  "AL",
  "AN",
  "RLE",
  "RLO",
  "RLI",
  "FSI",
]);

/** For every 256 characters, whether one of them is such a one. This runs for each line, so it has to be quick */
let blocks: Uint8Array | undefined;

function readBlocks(): Uint8Array {
  const { starts, classes } = (ranges ??= readRanges());
  const found = new Uint8Array(0x1100);

  classes.forEach((type, i) => {
    if (RIGHT_TO_LEFT.has(type)) {
      found.fill(1, starts[i] >> 8, (((starts[i + 1] ?? 0x110000) - 1) >> 8) + 1);
    }
  });

  return found;
}

/** Whether nothing goes to the left, as in most texts. Then the levels make no difference */
const isPlain = (text: string): boolean => {
  for (let i = 0; i < text.length; i++) {
    // Before Hebrew, no character does
    if (text.charCodeAt(i) >= 0x590) {
      const codePoint = text.codePointAt(i)!;

      blocks ??= readBlocks();

      if (blocks[codePoint >> 8] && RIGHT_TO_LEFT.has(classOf(codePoint))) {
        return false;
      }
    }
  }

  return true;
};

const isIsolate = (type: BidiClass): boolean => type === "LRI" || type === "RLI" || type === "FSI";

/** The direction of the first letter, outside of what is isolated (P2, P3) */
function firstDirection(
  classes: readonly BidiClass[],
  ends: ReadonlyMap<number, number>,
  from = 0,
  to = classes.length,
): TextDirection | undefined {
  for (let i = from; i < to; i++) {
    const type = classes[i];

    if (type === "L") {
      return "ltr";
    }

    if (type === "R" || type === "AL") {
      return "rtl";
    }

    if (isIsolate(type)) {
      i = ends.get(i) ?? to;
    }
  }

  return undefined;
}

/** Where each isolated part ends (BD9) */
function endsOfIsolates(classes: readonly BidiClass[]): Map<number, number> {
  const ends = new Map<number, number>();
  const open: number[] = [];

  for (const [i, type] of classes.entries()) {
    if (isIsolate(type)) {
      open.push(i);
    } else if (type === "PDI" && open.length > 0) {
      ends.set(open.pop()!, i);
    }
  }

  return ends;
}

const classesOf = (text: string): BidiClass[] =>
  Array.from(text, char => classOf(char.codePointAt(0)!));

/** Whether a text has letters that go to the left. Programs turn what they read around only then */
export function hasLettersToLeft(text: string): boolean {
  if (!isPlain(text)) {
    for (const char of text) {
      const type = classOf(char.codePointAt(0)!);

      if ((type === "R" || type === "AL") && /[\p{L}\p{M}]/u.test(char)) {
        return true;
      }
    }
  }

  return false;
}

/** The direction of a paragraph: that of its first letter. Undefined if it has none. */
export function directionOf(text: string): TextDirection | undefined {
  if (isPlain(text)) {
    return /\p{L}/u.test(text) ? "ltr" : undefined;
  }

  const classes = classesOf(text);

  return firstDirection(classes, endsOfIsolates(classes));
}

/**
 * How deep each character of a paragraph is in parts of the other direction: even numbers go to
 * the right, and odd ones to the left. By places in the string. Undefined if all of it goes to
 * the right.
 */
export function levelsOf(text: string, direction: TextDirection): Uint8Array | undefined {
  if (direction === "ltr" && isPlain(text)) {
    return undefined;
  }

  const chars = Array.from(text);
  const byChar = resolveLevels(chars, direction === "rtl" ? 1 : 0);

  if (chars.length === text.length) {
    return byChar;
  }

  const levels = new Uint8Array(text.length);
  let at = 0;

  for (const [i, char] of chars.entries()) {
    levels.fill(byChar[i], at, at + char.length);
    at += char.length;
  }

  return levels;
}

/** A character that takes part in the rules, without those that rule X9 removes */
interface Item {
  type: BidiClass;
  readonly original: BidiClass;
  readonly codePoint: number;
  readonly index: number;
  level: number;
}

function resolveLevels(chars: readonly string[], base: number): Uint8Array {
  const codePoints = chars.map(char => char.codePointAt(0)!);
  const classes = codePoints.map(classOf);
  const ends = endsOfIsolates(classes);
  const levels = findEmbeddings(classes, ends, base);
  const items: Item[] = [];

  for (const [i, { level, override }] of levels.entries()) {
    const original = classes[i];

    if (!/^(?:LRE|RLE|LRO|RLO|PDF|BN)$/.test(original)) {
      items.push({
        type: override ?? original,
        original,
        codePoint: codePoints[i],
        index: i,
        level,
      });
    }
  }

  for (const { sequence, start, end } of sequencesOf(items, ends, base)) {
    const direction = sequence[0].level % 2 ? "R" : "L";

    resolveWeak(sequence, start);
    resolveBrackets(sequence, start, direction);
    resolveNeutral(sequence, start, end, direction);

    for (const item of sequence) {
      // I1, I2
      item.level +=
        direction === "L"
          ? item.type === "R"
            ? 1
            : item.type === "L"
              ? 0
              : 2
          : item.type === "R"
            ? 0
            : 1;
    }
  }

  const result = new Uint8Array(chars.length);
  let [next, last] = [0, base];

  for (let i = 0; i < chars.length; i++) {
    if (items[next]?.index === i) {
      last = items[next++].level;
    }

    // What was removed stays with what is before it
    result[i] = last;
  }

  return result;
}

/** The levels that signs in the text ask for (X1 to X8) */
function findEmbeddings(
  classes: readonly BidiClass[],
  ends: ReadonlyMap<number, number>,
  base: number,
): Array<{ level: number; override?: "L" | "R" }> {
  interface Entry {
    level: number;
    override?: "L" | "R";
    isIsolate: boolean;
  }

  const stack: Entry[] = [{ level: base, isIsolate: false }];
  let [ignoredIsolates, ignoredEmbeddings, isolates] = [0, 0, 0];

  return classes.map((type, i) => {
    const { level, override } = stack.at(-1)!;

    if (/^[LR](?:RE|LE|RO|LO|RI|LI)$|^FSI$/.test(type)) {
      const goesLeft =
        type === "FSI"
          ? firstDirection(classes, ends, i + 1, ends.get(i)) === "rtl"
          : type.startsWith("R");
      // The next odd number, or the next even one
      const next = goesLeft ? (level + 1) | 1 : (level + 2) & ~1;
      const isFree = next <= MAX_DEPTH && ignoredIsolates === 0 && ignoredEmbeddings === 0;

      if (isFree) {
        isolates += isIsolate(type) ? 1 : 0;
        stack.push({
          level: next,
          override: type.endsWith("O") ? (goesLeft ? "R" : "L") : undefined,
          isIsolate: isIsolate(type),
        });
      } else if (isIsolate(type)) {
        ignoredIsolates++;
      } else if (ignoredIsolates === 0) {
        ignoredEmbeddings++;
      }

      return { level, override };
    }

    if (type === "PDI") {
      if (ignoredIsolates > 0) {
        ignoredIsolates--;
      } else if (isolates > 0) {
        ignoredEmbeddings = 0;

        while (!stack.at(-1)!.isIsolate) {
          stack.pop();
        }

        stack.pop();
        isolates--;
      }

      const { level, override } = stack.at(-1)!;

      return { level, override };
    }

    if (type === "PDF") {
      if (ignoredIsolates === 0) {
        if (ignoredEmbeddings > 0) {
          ignoredEmbeddings--;
        } else if (!stack.at(-1)!.isIsolate && stack.length > 1) {
          stack.pop();
        }
      }
    } else if (type === "B") {
      return { level: base };
    }

    return { level, override };
  });
}

/** Characters of one level that follow each other, but for what is isolated in between (BD13) */
interface Sequence {
  sequence: Item[];
  /** The directions of what is around it */
  start: BidiClass;
  end: BidiClass;
}

/** X10 */
function sequencesOf(
  items: readonly Item[],
  ends: ReadonlyMap<number, number>,
  base: number,
): Sequence[] {
  const runs: Item[][] = [];

  for (const item of items) {
    if (runs.at(-1)?.[0].level === item.level) {
      runs.at(-1)!.push(item);
    } else {
      runs.push([item]);
    }
  }

  const places = new Map(items.map((item, i) => [item.index, i]));
  const startingAt = new Map(runs.map(run => [run[0].index, run]));
  const isEnd = new Set(ends.values());
  const edge = (a: number, b: number): BidiClass => (Math.max(a, b) % 2 ? "R" : "L");

  return runs
    .filter(([first]) => !(first.original === "PDI" && isEnd.has(first.index)))
    .map(run => {
      const sequence = [...run];

      for (;;) {
        const last = sequence.at(-1)!;
        const next = isIsolate(last.original)
          ? startingAt.get(ends.get(last.index) ?? -1)
          : undefined;

        if (!next) {
          break;
        }

        sequence.push(...next);
      }

      const [first, last] = [sequence[0], sequence.at(-1)!];
      const before = items[places.get(first.index)! - 1]?.level ?? base;
      const after = isIsolate(last.original)
        ? base
        : (items[places.get(last.index)! + 1]?.level ?? base);

      return {
        sequence,
        start: edge(first.level, before),
        end: edge(last.level, after),
      };
    });
}

/** Numbers, and the signs that go with them (W1 to W7) */
function resolveWeak(sequence: readonly Item[], start: BidiClass): void {
  let previous = start;

  for (const item of sequence) {
    if (item.type === "NSM") {
      item.type = isIsolate(previous) || previous === "PDI" ? "ON" : previous;
    }

    previous = item.type;
  }

  let strong = start;

  for (const item of sequence) {
    if (item.type === "EN" && strong === "AL") {
      item.type = "AN";
    } else if (item.type === "L" || item.type === "R" || item.type === "AL") {
      strong = item.type;
    }
  }

  for (const item of sequence) {
    if (item.type === "AL") {
      item.type = "R";
    }
  }

  for (let i = 1; i < sequence.length - 1; i++) {
    const [before, { type }, after] = [sequence[i - 1].type, sequence[i], sequence[i + 1].type];

    if (
      before === after &&
      ((before === "EN" && (type === "ES" || type === "CS")) || (before === "AN" && type === "CS"))
    ) {
      sequence[i].type = before;
    }
  }

  for (let i = 0; i < sequence.length; i++) {
    if (sequence[i].type === "ET") {
      let end = i;

      while (sequence[end]?.type === "ET") {
        end++;
      }

      const isNumber = sequence[i - 1]?.type === "EN" || sequence[end]?.type === "EN";

      for (; i < end; i++) {
        sequence[i].type = isNumber ? "EN" : "ON";
      }

      i--;
    } else if (sequence[i].type === "ES" || sequence[i].type === "CS") {
      sequence[i].type = "ON";
    }
  }

  strong = start;

  for (const item of sequence) {
    if (item.type === "EN" && strong === "L") {
      item.type = "L";
    } else if (item.type === "L" || item.type === "R") {
      strong = item.type;
    }
  }
}

/** Numbers count as if they went to the left, for what is around them */
const strongOf = (type: BidiClass | undefined): "L" | "R" | undefined =>
  type === "L" ? "L" : type === "R" || type === "EN" || type === "AN" ? "R" : undefined;

/** Two of the brackets can be written in two ways, which mean the same */
const sameBracket = (codePoint: number): number =>
  codePoint === 0x2329 ? 0x3008 : codePoint === 0x232a ? 0x3009 : codePoint;

/** Brackets go the way of what is in them (N0) */
function resolveBrackets(sequence: readonly Item[], start: BidiClass, direction: "L" | "R"): void {
  const open: Array<{ closing: number; at: number }> = [];
  const pairs: Array<[number, number]> = [];

  for (const [i, { type, codePoint }] of sequence.entries()) {
    const bracket = type === "ON" ? bracketAt(codePoint) : undefined;

    if (bracket?.opens) {
      if (open.length === MAX_OPEN) {
        return;
      }

      open.push({ closing: sameBracket(bracket.other), at: i });
    } else if (bracket) {
      const match = open.findLastIndex(({ closing }) => closing === sameBracket(codePoint));

      if (match >= 0) {
        pairs.push([open[match].at, i]);
        open.length = match;
      }
    }
  }

  for (const [first, last] of pairs.sort(([a], [b]) => a - b)) {
    const inside = new Set(sequence.slice(first + 1, last).map(({ type }) => strongOf(type)));
    let found: "L" | "R" | undefined;

    if (inside.has(direction)) {
      found = direction;
    } else if (inside.has(direction === "L" ? "R" : "L")) {
      const before =
        sequence
          .slice(0, first)
          .map(({ type }) => strongOf(type))
          .findLast(type => type !== undefined) ?? strongOf(start);

      found = before === direction ? direction : direction === "L" ? "R" : "L";
    }

    if (found) {
      for (const at of [first, last]) {
        sequence[at].type = found;

        // Signs on a bracket go along with it
        for (let i = at + 1; sequence[i]?.original === "NSM"; i++) {
          sequence[i].type = found;
        }
      }
    }
  }
}

/** Spaces and signs go the way of what is around them (N1, N2) */
function resolveNeutral(
  sequence: readonly Item[],
  start: BidiClass,
  end: BidiClass,
  direction: "L" | "R",
): void {
  for (let i = 0; i < sequence.length; i++) {
    if (strongOf(sequence[i].type)) {
      continue;
    }

    let after = i;

    while (after < sequence.length && !strongOf(sequence[after].type)) {
      after++;
    }

    const left = strongOf(i > 0 ? sequence[i - 1].type : start);
    const right = strongOf(after < sequence.length ? sequence[after].type : end);

    for (; i < after; i++) {
      sequence[i].type = left === right ? left! : direction;
    }

    i--;
  }
}

/**
 * The order in which parts of a line are seen, from left to right (L2).
 *
 * @returns The places of the parts in the text
 */
export function visualOrder(levels: readonly number[]): number[] {
  const order = levels.map((_, i) => i);

  for (let level = Math.max(0, ...levels); level > 0; level--) {
    for (let start = 0; start < order.length; start++) {
      if (levels[order[start]] >= level) {
        let end = start;

        while (end < order.length && levels[order[end]] >= level) {
          end++;
        }

        order.splice(start, end - start, ...order.slice(start, end).reverse());
        start = end;
      }
    }
  }

  return order;
}
