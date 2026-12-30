/**
 * Where a line of text can end. Follows the ideas of Unicode Standard Annex #14, with only
 * the rules that make a difference in practice.
 */

import type { PluginSet, ScriptRun, WordFinder } from "../plugins/plugins";

/** Writing systems without spaces between words: a dictionary is needed to find them */
const NEEDS_DICTIONARY = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const BREAKS_ANYWHERE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Yi}\p{Extended_Pictographic}\u3000-\u303f\uff01-\uff60]/u;

/** One consonant is no syllable in Thai, but these two are words */
const LONE_LETTER = /^(?![ณธ])[ก-ฮ]$/;

/** A line does not start with these */
const NOT_FIRST =
  /\p{M}|\p{Emoji_Modifier}|\u200d|[\p{Pe}\p{Pf}!%,.:;?\u2060\u00a0\u202f\u2011\u2026\u3001\u3002\u3005\u303b\u3041\u3043\u3045\u3047\u3049\u3063\u3083\u3085\u3087\u308e\u3095\u3096\u309b-\u309e\u30a1\u30a3\u30a5\u30a7\u30a9\u30c3\u30e3\u30e5\u30e7\u30ee\u30f5\u30f6\u30fb-\u30fe\uff01\uff05\uff0c\uff0e\uff1a\uff1b\uff1f\u0e2f\u0e46]/u;

/** A line does not end with these */
const NOT_LAST = /\u200d|[\p{Ps}\p{Pi}\u2060\u00a0\u202f\u2011¿¡$£¥฿€]/u;

const SPACE = /[\t \u1680\u2000-\u2006\u2008-\u200a\u200b\u205f]/;
const HYPHEN = /[-\u2010\u2013/]/;

/** What the rules have to know about a character */
interface Kind {
  isSpace: boolean;
  isLetter: boolean;
  isMark: boolean;
  isHyphen: boolean;
  /** Belongs to the sign or the word before it, also behind a space */
  staysWithSpace: boolean;
  notFirst: boolean;
  notLast: boolean;
  breaksAfter: boolean;
  breaksAnywhere: boolean;
  needsDictionary: boolean;
}

/** Texts have few different characters, and asking all of these questions again and again is slow */
const kinds = new Map<string, Kind>();

function kindOf(char: string): Kind {
  let kind = kinds.get(char);

  if (!kind) {
    const isSpace = SPACE.test(char);

    kind = {
      isSpace,
      isLetter: /\p{L}/u.test(char),
      isMark: /\p{M}/u.test(char),
      isHyphen: HYPHEN.test(char),
      // The sign for repetition in Thai has a space before it, but stays with its word
      staysWithSpace: isSpace || char === "ๆ",
      notFirst: NOT_FIRST.test(char),
      notLast: NOT_LAST.test(char),
      breaksAfter: char === "\u00ad" || char === "\u2014",
      breaksAnywhere: BREAKS_ANYWHERE.test(char),
      needsDictionary: NEEDS_DICTIONARY.test(char),
    };
    kinds.set(char, kind);
  }

  return kind;
}

/** What comes before the first character */
const NOTHING = kindOf("");

function canBreak(beforeLast: Kind, last: Kind, next: Kind): boolean {
  if (next.staysWithSpace) {
    return false;
  }

  if (last.isSpace) {
    return true;
  }

  if (next.notFirst || last.notLast) {
    return false;
  }

  if (last.breaksAfter) {
    return true;
  }

  // "well-known" and "and/or", but not "-5", "2-3" or "1/2"
  if (last.isHyphen) {
    return beforeLast.isLetter && next.isLetter;
  }

  return last.breaksAnywhere || next.breaksAnywhere;
}

/** Pieces by the rules above, for text that needs no dictionary */
function byRules(text: string): string[] {
  const pieces: string[] = [];
  let [beforeLast, last] = [NOTHING, NOTHING];
  let [start, at] = [0, 0];

  for (const char of text) {
    const next = kindOf(char);

    if (at > 0 && canBreak(beforeLast, last, next)) {
      pieces.push(text.slice(start, at));
      start = at;
    }

    at += char.length;
    [beforeLast, last] = [last, next];
  }

  if (start < at) {
    pieces.push(text.slice(start));
  }

  return pieces;
}

let words: Intl.Segmenter | undefined;

/** Words as the runtime finds them */
function findWords(text: string): string[] {
  // Missing in runtimes without the data of all languages
  if (typeof Intl.Segmenter !== "function") {
    return [text];
  }

  words ??= new Intl.Segmenter("th", { granularity: "word" });

  return Array.from(words.segment(text), ({ segment }) => segment);
}

const BUILT_IN: WordFinder = { script: NEEDS_DICTIONARY, findWords };

/** Runs of letters with what divides them into words, and between them what the rules are for */
function runsOf(text: string, finders: readonly WordFinder[]): Array<ScriptRun<WordFinder>> {
  const runs: Array<ScriptRun<WordFinder>> = [];

  for (const char of text) {
    const last = runs.at(-1);
    const { isMark, isLetter, needsDictionary } = kindOf(char);
    // Marks belong to the letter before them
    const owner =
      last?.owner && isMark
        ? last.owner
        : isLetter || needsDictionary
          ? finders.find(({ script }) => script.test(char))
          : undefined;

    if (last && last.owner === owner) {
      last.text += char;
    } else {
      runs.push({ text: char, owner });
    }
  }

  return runs;
}

/** The character in front of a place, which can take two units. Empty at the start of the text. */
const charBefore = (text: string, end: number): string =>
  text.slice(end - ((text.codePointAt(end - 2) ?? 0) > 0xffff ? 2 : 1), end);

/**
 * Put pieces together where the rules allow no break.
 *
 * @param runs Pieces that are words come together. A line can end between them
 */
function joinPieces(runs: ReadonlyArray<{ pieces: string[]; areWords: boolean }>): string[] {
  const joined: string[] = [];
  const all = runs.flatMap(({ pieces, areWords }) =>
    pieces.map((piece, index) => ({ piece, isDivided: areWords && index > 0 })),
  );
  let previous = "";

  for (const { piece, isDivided } of all) {
    const before = joined.at(-1);

    if (before !== undefined) {
      const lastChar = charBefore(before, before.length);
      const last = kindOf(lastChar);
      const beforeLast = kindOf(charBefore(before, before.length - lastChar.length));
      const next = kindOf(String.fromCodePoint(piece.codePointAt(0) ?? 0));
      const bothWords = isDivided || (last.needsDictionary && next.needsDictionary);

      if (
        next.staysWithSpace ||
        (!last.isSpace &&
          (next.notFirst ||
            (bothWords
              ? isPartOfSyllable(previous, piece)
              : last.notLast || !canChange(beforeLast, last, next))))
      ) {
        joined[joined.length - 1] = before + piece;
        previous = piece;
        continue;
      }
    }

    joined.push(piece);
    previous = piece;
  }

  return joined;
}

/**
 * Whether a word begins or ends in the middle of a syllable. Dictionaries cannot know all words,
 * and leave parts of the others that nobody could read at the end of a line.
 */
const isPartOfSyllable = (before: string, next: string): boolean =>
  // Thai and Lao write some vowels before their consonant, and others behind it
  /\p{Logical_Order_Exception}$/u.test(before) ||
  /^[\u0e30\u0e32\u0e33\u0e45\u0eb0\u0eb2\u0eb3]/.test(next) ||
  // Letters that are not spoken end a syllable, as in ครัวซองต์
  /^[ก-ฮ]{1,2}[\u0e34\u0e38]?\u0e4c/.test(next) ||
  LONE_LETTER.test(before) ||
  LONE_LETTER.test(next);

/** Whether a line can end between a word of these languages and something else */
const canChange = (beforeLast: Kind, last: Kind, next: Kind): boolean =>
  canBreak(beforeLast, last, next) ||
  (last.isLetter && next.needsDictionary) ||
  (last.needsDictionary && next.isLetter);

/**
 * Divide a paragraph into the pieces that have to stay on one line. A space belongs to the
 * piece before it.
 */
export function breakLines(text: string, plugins?: PluginSet): string[] {
  const finders = [...(plugins?.wordFinders ?? []), BUILT_IN];

  // Most languages have spaces between words. Pieces without letters can still belong to others,
  // such as a hyphen between two languages
  if (!BREAKS_ANYWHERE.test(text) && !finders.some(({ script }) => script.test(text))) {
    return byRules(text);
  }

  return joinPieces(
    runsOf(text, finders).map(({ text, owner }) => ({
      pieces: owner ? owner.findWords(text) : byRules(text),
      areWords: owner !== undefined,
    })),
  );
}

/** So much of a paragraph is divided at a time */
const PART_SIZE = 2000;

/** The same as `breakLines`, for long paragraphs of which only the start may be needed. */
export function* breakLinesInParts(text: string, plugins?: PluginSet): Generator<string> {
  // A line can always end here, and what comes before does not change what comes after
  const between = / (?=[\p{L}\p{N}])(?!ๆ)/gu;

  for (let start = 0; start < text.length;) {
    between.lastIndex = start + PART_SIZE;

    const end = between.test(text) ? between.lastIndex : text.length;

    yield* breakLines(text.slice(start, end), plugins);
    start = end;
  }
}

let graphemes: Intl.Segmenter | undefined;

/**
 * Signs that bring the next letter below the one before, or make one picture of both. Runtimes
 * know this only for some of the writing systems, and older ones for none
 */
const JOINS_LETTERS =
  /[\u094d\u09cd\u0a4d\u0acd\u0b4d\u0c4d\u0ccd\u0d4d\u1039\u17d2\u1a60\u1b44\u1bab\ua9c0]\u200d?$|\u0dca\u200d$/;

/** Divide text into what readers see as one character. */
export function charactersOf(text: string): string[] {
  let segments: string[] = text.match(/\P{M}[\p{M}\u200c\u200d]*|^\p{M}+/gu) ?? [];

  if (typeof Intl.Segmenter === "function") {
    graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
    segments = Array.from(graphemes.segment(text), ({ segment }) => segment);
  }

  const characters: string[] = [];

  for (const segment of segments) {
    const last = characters.at(-1);

    // Some signs behind letters count as characters of their own, such as U+1038 of Burmese
    if (last && (/^\p{M}/u.test(segment) || (/\p{L}/u.test(segment) && JOINS_LETTERS.test(last)))) {
      characters[characters.length - 1] += segment;
    } else {
      characters.push(segment);
    }
  }

  return characters;
}
