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

const isSpace = (char: string): boolean =>
  /[\t \u1680\u2000-\u2006\u2008-\u200a\u200b\u205f]/.test(char);

const isLetter = (char: string): boolean => /\p{L}/u.test(char);

function canBreak(beforeLast: string, last: string, next: string): boolean {
  // The sign for repetition in Thai has a space before it, but stays with its word
  if (isSpace(next) || next === "ๆ") {
    return false;
  }

  if (isSpace(last)) {
    return true;
  }

  if (NOT_FIRST.test(next) || NOT_LAST.test(last)) {
    return false;
  }

  if (last === "\u00ad" || last === "\u2014") {
    return true;
  }

  // "well-known" and "and/or", but not "-5", "2-3" or "1/2"
  if (/[-\u2010\u2013/]/.test(last)) {
    return isLetter(beforeLast) && isLetter(next);
  }

  return BREAKS_ANYWHERE.test(last) || BREAKS_ANYWHERE.test(next);
}

/** Pieces by the rules above, for text that needs no dictionary */
function byRules(text: string): string[] {
  const pieces: string[] = [];
  let piece = "";
  let [beforeLast, last] = ["", ""];

  for (const char of text) {
    if (last && canBreak(beforeLast, last, char)) {
      pieces.push(piece);
      piece = "";
    }

    piece += char;
    [beforeLast, last] = [last, char];
  }

  return piece ? [...pieces, piece] : pieces;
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
function runsOf(text: string, plugins: PluginSet | undefined): Array<ScriptRun<WordFinder>> {
  const finders = [...(plugins?.wordFinders ?? []), BUILT_IN];
  const runs: Array<ScriptRun<WordFinder>> = [];

  for (const char of text) {
    const last = runs.at(-1);
    // Marks belong to the letter before them
    const owner =
      last?.owner && /\p{M}/u.test(char)
        ? last.owner
        : isLetter(char) || NEEDS_DICTIONARY.test(char)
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
      const [last, beforeLast] = Array.from(before.slice(-4)).reverse();
      const [next] = piece;
      const bothWords = isDivided || (NEEDS_DICTIONARY.test(last) && NEEDS_DICTIONARY.test(next));

      if (
        isSpace(next) ||
        next === "ๆ" ||
        (!isSpace(last) &&
          (bothWords
            ? NOT_FIRST.test(next) || isPartOfSyllable(previous, piece)
            : NOT_FIRST.test(next) ||
              NOT_LAST.test(last) ||
              !canChange(beforeLast ?? "", last, next)))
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
const canChange = (beforeLast: string, last: string, next: string): boolean =>
  canBreak(beforeLast, last, next) ||
  (isLetter(last) && NEEDS_DICTIONARY.test(next)) ||
  (NEEDS_DICTIONARY.test(last) && isLetter(next));

/**
 * Divide a paragraph into the pieces that have to stay on one line. A space belongs to the
 * piece before it.
 */
export function breakLines(text: string, plugins?: PluginSet): string[] {
  return joinPieces(
    runsOf(text, plugins).map(({ text, owner }) => ({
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
    if (last && (/^\p{M}/u.test(segment) || (isLetter(segment) && JOINS_LETTERS.test(last)))) {
      characters[characters.length - 1] += segment;
    } else {
      characters.push(segment);
    }
  }

  return characters;
}
