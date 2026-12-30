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
  /** What was added last. To look for it in a long text that grows takes the time of copying it */
  last: string;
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

/** The ends of lines in `foldedSource()`. The second one is within a word, behind a hyphen */
const END = "\n";
const WORD_END = "\r";

/** Letters of writing systems whose lines can end within a word, and without a sign for it */
const WITHOUT_HYPHEN =
  /[\p{scx=Thai}\p{scx=Laoo}\p{scx=Khmr}\p{scx=Mymr}\p{scx=Tibt}\p{scx=Hani}\p{scx=Hira}\p{scx=Kana}\p{scx=Bopo}\p{scx=Hang}\p{scx=Yiii}]/u;

/** Two signs next to each other in a number or a time */
const IN_NUMBER = /^(?:\p{Nd}[.,:]|[.,:]\p{Nd})$/u;

/**
 * Where a line ends behind a hyphen that can be there only for that. An uppercase letter after a small one begins another
 * word, and numbers are not divided like this
 */
const DIVIDED = new RegExp(
  ["\\p{Lu}\\p{M}*H\\n(?=\\p{L})", "\\p{L}\\p{M}*H\\n(?=(?!\\p{Lu})\\p{L})"]
    .join("|")
    .replaceAll("H", "[-\\u2010\\u00ad]"),
  "gu",
);

/**
 * Whether two characters of a text that somebody looks for can have the end of a line between them. The page does not say
 * if that is a space, or nothing: `well-` and `known` can be "wellknown" and "well-known". So each of them is found,
 * because nobody would know what was not, such as a name that has to go.
 *
 * Without a hyphen, two lines are never one word or one number: the numbers of a chart are below each other as well.
 */
function canEndBetween(char: string, next: string): boolean {
  if (WITHOUT_HYPHEN.test(char) || WITHOUT_HYPHEN.test(next)) {
    return true;
  }

  // Addresses go on after a sign such as `/`, but "It costs 3." and "50 people" are not 3.50
  return !(isLetter(char) && isLetter(next)) && !IN_NUMBER.test(char + next);
}

const isEnd = (char: string | undefined): boolean => char === END || char === WORD_END;

/** Not a regular expression: they cannot be as long as a text can. */
function* placesOf(text: string, query: string): Generator<Place> {
  const chars = Array.from(query);
  const isInWord = chars.map((char, i) => isLetter(char) && isLetter(chars[i + 1]));
  const canEnd = chars.map((char, i) => {
    const next = chars[i + 1] ?? " ";

    return char !== " " && next !== " " && canEndBetween(char, next);
  });

  /** Where the text ends that begins at a place. Undefined if another one is there */
  const endOf = (start: number): number | undefined => {
    let at = start;

    for (const [i, char] of chars.entries()) {
      if (char === " ") {
        const first = at;

        while (text[at] === " " || isEnd(text[at])) {
          at++;
        }

        if (at === first) {
          return undefined;
        }

        continue;
      }

      if (!text.startsWith(char, at)) {
        return undefined;
      }

      at += char.length;

      if (isInWord[i] && text.startsWith(`-${WORD_END}`, at)) {
        at += 2;
      } else if ((canEnd[i] && isEnd(text[at])) || (isInWord[i] && text[at] === WORD_END)) {
        // A soft hyphen is not in the text anymore
        at++;
      }
    }

    return at;
  };

  let start = query === "" ? -1 : text.indexOf(chars[0]);

  while (start >= 0) {
    const end = endOf(start);

    if (end !== undefined) {
      yield [start, end];
    }

    start = text.indexOf(chars[0], end ?? start + 1);
  }
}

/** A text with words that are whole again, which were in two lines */
interface Joined {
  text: string;
  /** Where each character was before */
  from: number[];
}

/** Where a line ends behind a hyphen that belongs to the word, or to the number */
const HYPHEN = /[\p{L}\p{M}\p{N}][-\u2010\u00ad]\n(?=[\p{L}\p{N}])/gu;
const WITHIN_WORD = new RegExp(
  `(?<=${WITHOUT_HYPHEN.source}\\p{M}*)\\n(?=${WITHOUT_HYPHEN.source})`,
  "gu",
);

/** Take the line breaks out of a text that match, and maybe the hyphens in front of them. */
function join(text: string, breaks: RegExp, withoutHyphen: boolean): Joined | undefined {
  const joined: Joined = { text: "", from: [] };
  let last = 0;

  const take = (start: number, end: number) => {
    joined.text += text.slice(start, end);

    for (let i = start; i < end; i++) {
      joined.from.push(i);
    }
  };

  for (const { index, 0: found } of text.matchAll(breaks)) {
    const end = index + found.length;

    take(last, end - (withoutHyphen ? 2 : 1));
    last = end;
  }

  if (last === 0) {
    return undefined;
  }

  take(last, text.length);

  return joined;
}

/**
 * Where an expression matches, also in words that go on in the next line. An expression cannot say that itself, and
 * nobody would know what was not found, such as a number that has to go. So the text is searched as it is, and once more
 * for each way to read the ends of its lines. All that is in a match then is in one of these places.
 *
 * The hyphens of a text are all left out, or none of them. To try all combinations takes twice as long for each.
 */
function placesOfPattern(text: string, query: RegExp): Place[] {
  // A copy, because the search is remembered in the expression itself
  const pattern = new RegExp(query.source, `${query.flags.replace(/[gy]/g, "")}g`);
  const matchesIn = (where: string): Place[] =>
    [...where.matchAll(pattern)].map(({ index, 0: found }) => [index, index + found.length]);

  const places = matchesIn(text);
  const isFound = new Uint8Array(text.length);

  places.forEach(([start, end]) => isFound.fill(1, start, end));

  for (const [breaks, withoutHyphen] of [
    [HYPHEN, false],
    [DIVIDED, true],
    [WITHIN_WORD, false],
  ] as const) {
    const joined = join(text, breaks, withoutHyphen);

    for (const [first, end] of joined ? matchesIn(joined.text) : []) {
      const chars = joined!.from.slice(first, end);

      // Otherwise it is only another way to divide what was found
      if (chars.some(char => !isFound[char] && isLetter(text[char]))) {
        const place: Place = [chars[0], chars.at(-1)! + 1];

        places.push(place);
        isFound.fill(1, ...place);
      }
    }
  }

  return outermost(places);
}

/** Leave out the places that are a part of another one. */
function outermost(places: readonly Place[]): Place[] {
  let last = -1;

  return places
    .toSorted(([a, x], [b, y]) => a - b || y - x)
    .filter(([, end]) => {
      const isInside = end <= last;

      last = Math.max(last, end);

      return !isInside;
    });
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
  source.last = text || source.last;

  for (let i = 0; i < text.length; i++) {
    source.letters.push(letter);
    source.lines.push(line);
  }
}

/** The text as `PageText` gives it. */
function plainSource(lines: readonly GlyphLine[]): Source {
  const source: Source = { text: "", letters: [], lines: [], last: "." };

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

/** Whether a word goes on in the next line, behind a hyphen. */
const isDivided = (before: readonly LineGlyph[], after: readonly LineGlyph[]): boolean =>
  `${joinText(before.slice(-5)).trimEnd()}\n${joinText(after.slice(0, 2)).trimStart()}`.search(
    DIVIDED,
  ) >= 0;

/** The text without differences that do not matter, and with other signs for the ends of lines. */
function foldedSource(lines: readonly GlyphLine[], fold: (text: string) => string): Source {
  const source: Source = { text: "", letters: [], lines: [], last: "." };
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

      if (text !== " " || !isBlank(source.last)) {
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
