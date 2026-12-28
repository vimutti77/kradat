/** Finds the words of Thai with the dictionary of thai-break. */

import type { PdfPlugin } from "kradat";
// The main file of the package needs `fs`, which browsers do not have
import { Tokenizer } from "thai-break/dist/tokenizer.js";
import { ThaiTrie } from "thai-break/dist/trie.js";

import { WORDS } from "./words.generated";

export interface ThaiBreakOptions {
  /** More words to keep whole, such as names of people, places and products */
  words?: Iterable<string>;
}

/**
 * Let lines end between the words that thai-break knows, instead of those of the platform.
 *
 * @example
 * const pdf = PdfDocument.create({ plugins: [thaiBreak({ words: ["บางน้ำเปรี้ยว"] })] });
 */
export function thaiBreak({ words = [] }: ThaiBreakOptions = {}): PdfPlugin {
  const more = [...words];
  let tokenizer: Tokenizer | undefined;

  return {
    name: "thai-break",
    script: /\p{Script=Thai}/u,
    findWords(text) {
      // Only when there is Thai to write
      tokenizer ??= new Tokenizer(readWords(more));

      const ends = tokenizer.boundaries(text);

      return ends.slice(1).map((end, i) => text.slice(ends[i], end));
    },
  };
}

function readWords(more: readonly string[]): ThaiTrie {
  const trie = ThaiTrie.fromBinary(Uint8Array.from(atob(WORDS), char => char.charCodeAt(0)));

  for (const word of more) {
    // As frequent as all others
    trie.add(word, 1);
  }

  return trie;
}
