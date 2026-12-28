/**
 * Where a line of text can end. Follows the ideas of Unicode Standard Annex #14, with only
 * the rules that make a difference in practice.
 */

import type { PluginSet } from "../plugins/plugins";

/** Writing systems without spaces between words: a dictionary is needed to find them */
const NEEDS_DICTIONARY = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const DICTIONARY_RUNS =
  /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+|[^\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+/gu;

/** Writing systems where a line can end behind nearly every character, and emoji */
const BREAKS_ANYWHERE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Yi}\p{Extended_Pictographic}\u3000-\u303f\uff01-\uff60]/u;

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

/** Pieces that are words, as the runtime finds them */
function byDictionary(text: string): string[] {
  // Missing in runtimes without the data of all languages
  if (typeof Intl.Segmenter !== "function") {
    return [text];
  }

  words ??= new Intl.Segmenter("th", { granularity: "word" });

  return Array.from(words.segment(text), ({ segment }) => segment);
}

const byDefault = (text: string): string[] =>
  NEEDS_DICTIONARY.test(text)
    ? (text.match(DICTIONARY_RUNS) ?? []).flatMap(run =>
        NEEDS_DICTIONARY.test(run) ? byDictionary(run) : byRules(run),
      )
    : byRules(text);

/**
 * Put pieces together where the rules allow no break.
 *
 * @param runs The pieces of a plugin come together. It knows where words can be divided
 */
function joinPieces(runs: ReadonlyArray<{ pieces: string[]; isPlugin: boolean }>): string[] {
  const joined: string[] = [];
  const all = runs.flatMap(({ pieces, isPlugin }) =>
    pieces.map((piece, index) => ({ piece, isDivided: isPlugin && index > 0 })),
  );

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
            ? NOT_FIRST.test(next)
            : NOT_FIRST.test(next) ||
              NOT_LAST.test(last) ||
              !canChange(beforeLast ?? "", last, next)))
      ) {
        joined[joined.length - 1] = before + piece;
        continue;
      }
    }

    joined.push(piece);
  }

  return joined;
}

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
  const runs = plugins?.lineBreakers(text) ?? [{ text, owner: undefined }];

  return joinPieces(
    runs.map(({ text, owner }) => ({
      pieces: owner ? owner.breakLines(text) : byDefault(text),
      isPlugin: owner !== undefined,
    })),
  );
}

let graphemes: Intl.Segmenter | undefined;

/** Divide text into what readers see as one character. */
export function charactersOf(text: string): string[] {
  if (typeof Intl.Segmenter !== "function") {
    return text.match(/\P{M}\p{M}*|^\p{M}+/gu) ?? [];
  }

  graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });

  return Array.from(graphemes.segment(text), ({ segment }) => segment);
}
