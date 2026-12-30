/** Finds text on a page. */

import { cleanText, clustersOf, isBlank, joinText } from "./letters";
import type { GlyphLine, LineGlyph } from "./text-lines";

export interface FindTextOptions {
  /** Whether capital and small letters are different. Defaults to false */
  matchCase?: boolean;
  /**
   * Whether it may not be a part of a longer word. This is for languages that have spaces between
   * their words. Defaults to false
   */
  wholeWords?: boolean;
}

/** Text with the letter that each of its characters is from. A line break is from none */
interface Source {
  text: string;
  letters: Array<LineGlyph[] | undefined>;
  /** The line of each character */
  lines: number[];
}

/** For each place where the text is: the glyphs, by lines. */
export function findInLines(
  lines: readonly GlyphLine[],
  query: string | RegExp,
  { matchCase = false, wholeWords = false }: FindTextOptions,
): LineGlyph[][][] {
  const isText = typeof query === "string";
  const source = isText
    ? foldedSource(lines, text => foldText(text, matchCase))
    : plainSource(lines);
  const places = isText
    ? placesOf(source.text, foldText(query, matchCase).replace(/\s+/g, " ").trim())
    : placesOfPattern(source.text, query);

  return [...places]
    .filter(([start, end]) => !wholeWords || isWord(source.text, start, end))
    .map(([start, end]) => glyphsBetween(source, start, end))
    .filter(parts => parts.length > 0);
}

type Place = [start: number, end: number];

/** The end of a line in `foldedSource()`. After the second one, the word before it can go on */
const END = "\n";
const WORD_END = "\r";

/** Letters of writing systems whose lines can end within a word, and without a sign for it */
const WITHOUT_HYPHEN =
  /[\p{scx=Thai}\p{scx=Laoo}\p{scx=Khmr}\p{scx=Mymr}\p{scx=Tibt}\p{scx=Hani}\p{scx=Hira}\p{scx=Kana}\p{scx=Bopo}\p{scx=Hang}\p{scx=Yiii}]/u;

/** Two signs next to each other in a number or a time */
const IN_NUMBER = /^(?:\p{Nd}[.,:]|[.,:]\p{Nd})$/u;

/**
 * Get what finds a text that can go on in another line. The page does not say if the end of a line is a space, or
 * nothing: `well-` and `known` can be "wellknown" and "well-known". So each of them is found, because nobody would
 * know what was not, such as a name that has to go.
 *
 * Two lines are only one word without a hyphen if there is a reason for it. Otherwise, "therapist" would be in "the
 * rapist".
 */
function patternOf(query: string): RegExp {
  const chars = Array.from(query);
  let pattern = "";

  for (const [i, char] of chars.entries()) {
    const next = chars[i + 1] ?? " ";

    if (char === " ") {
      pattern += `[ ${END}${WORD_END}]+`;
      continue;
    }

    pattern += `\\u{${char.codePointAt(0)!.toString(16)}}`;

    if (next === " ") {
      continue;
    }

    const isWord =
      isLetter(char) && isLetter(next) && !WITHOUT_HYPHEN.test(char) && !WITHOUT_HYPHEN.test(next);

    if (isWord) {
      pattern += `(?:-?${WORD_END})?`;
    } else {
      // Addresses go on after a sign such as `/`, but "It costs 3." and "50 people" are not 3.50
      pattern += IN_NUMBER.test(char + next) ? `${WORD_END}?` : `[${END}${WORD_END}]?`;
    }
  }

  return new RegExp(pattern, "gu");
}

function* placesOf(text: string, query: string): Generator<Place> {
  if (query === "") {
    return;
  }

  for (const match of text.matchAll(patternOf(query))) {
    yield [match.index, match.index + match[0].length];
  }
}

function* placesOfPattern(text: string, query: RegExp): Generator<Place> {
  const flags = query.flags.replace(/[gy]/g, "");

  // A copy, because the search is remembered in the expression itself
  for (const match of text.matchAll(new RegExp(query.source, `${flags}g`))) {
    yield [match.index, match.index + match[0].length];
  }
}

const isLetter = (char: string | undefined): boolean => /[\p{L}\p{M}\p{N}_]/u.test(char ?? "");

const isWord = (text: string, start: number, end: number): boolean =>
  !(isLetter(text[start - 1]) && isLetter(text[start])) &&
  !(isLetter(text[end]) && isLetter(text[end - 1]));

/** Leave out differences that nobody thinks of when typing what to look for. */
function foldText(text: string, matchCase: boolean): string {
  const folded = cleanText(text)
    .normalize("NFKC")
    .replace(/\u00ad/g, "")
    .replace(/[\u2018\u2019\u201a\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    // The mathematical sign looks the same as the Greek letter
    .replace(/\u2206/g, "\u0394");

  // Greek has another small s at the end of words
  return matchCase ? folded : folded.toLowerCase().replace(/\u03c2/g, "\u03c3");
}

function add(source: Source, text: string, letter: LineGlyph[] | undefined, line: number): void {
  source.text += text;

  for (let i = 0; i < text.length; i++) {
    source.letters.push(letter);
    source.lines.push(line);
  }
}

/** The text as `PageText` gives it. */
function plainSource(lines: readonly GlyphLine[]): Source {
  const source: Source = { text: "", letters: [], lines: [] };

  for (const [index, { glyphs }] of lines.entries()) {
    if (index > 0) {
      add(source, "\n", undefined, index);
    }

    for (const letter of clustersOf(glyphs)) {
      add(source, cleanText(letter.map(({ text }) => text).join("")), letter, index);
    }
  }

  return source;
}

/**
 * Whether a word can go on in the next line: behind a hyphen, or if it is longer than the line, such as an address. Then
 * nothing else is in that line. An uppercase letter after a small one begins another word
 */
function isDivided(before: readonly LineGlyph[], after: readonly LineGlyph[]): boolean {
  if (!before.some(({ text }) => isBlank(text))) {
    return true;
  }

  const [, last] = /(\p{L})\p{M}*[-\u2010\u00ad]\s*$/u.exec(joinText(before.slice(-5))) ?? [];

  return (
    last !== undefined && (/\p{Lu}/u.test(last) ? /^\p{L}/u : /^\p{Ll}/u).test(after[0]?.text ?? "")
  );
}

/** The text without differences that do not matter, and with other signs for the ends of lines. */
function foldedSource(lines: readonly GlyphLine[], fold: (text: string) => string): Source {
  const source: Source = { text: "", letters: [], lines: [] };
  // A page has the same few letters again and again
  const known = new Map<string, string>();

  for (const [index, { glyphs }] of lines.entries()) {
    if (index > 0) {
      add(source, isDivided(lines[index - 1].glyphs, glyphs) ? WORD_END : END, undefined, index);
    }

    for (const letter of clustersOf(glyphs)) {
      const original = joinText(letter);
      let text = known.get(original);

      if (text === undefined) {
        text = fold(original).replace(/\s+/g, " ");
        known.set(original, text);
      }

      if (text !== " " || !/\s$/.test(source.text)) {
        add(source, text, letter, index);
      }
    }
  }

  return source;
}

function glyphsBetween(source: Source, start: number, end: number): LineGlyph[][] {
  const lines = new Map<number, Set<LineGlyph>>();

  for (let i = start; i < end; i++) {
    const line = lines.get(source.lines[i]) ?? new Set();

    for (const glyph of source.letters[i] ?? []) {
      line.add(glyph);
    }

    lines.set(source.lines[i], line);
  }

  return [...lines.values()]
    .map(line => [...line])
    .filter(line => line.some(({ glyph }) => glyph !== undefined));
}
