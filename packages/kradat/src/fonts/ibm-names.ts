/**
 * The names that IBM gives characters, such as "LA010000" for an "a". Bills and statements that
 * were made for the printers of a data center have them.
 */

import { readRuns } from "./runs";

/** The signs on letters, by the number of the small letter. The capital has the next number */
const SIGNS = new Map([
  [1, ""],
  [11, "\u0301"],
  [13, "\u0300"],
  [15, "\u0302"],
  [17, "\u0308"],
  [19, "\u0303"],
  [21, "\u030c"],
  [23, "\u0306"],
  [25, "\u030b"],
  [27, "\u030a"],
  [29, "\u0307"],
  [31, "\u0304"],
  [41, "\u0327"],
  [43, "\u0328"],
]);

/** Everything else, by the letters of the name and from a number on */
const OTHERS = {
  LA: [[51, "æÆ"]],
  LD: [[61, "đĐðÐ"]],
  LI: [[61, "ı"]],
  LL: [[61, "łŁ"]],
  LO: [
    [51, "œŒ"],
    [61, "øØ"],
  ],
  LS: [[61, "ß"]],
  LT: [[63, "þÞ"]],
  ND: [[1, "1234567890"]],
  NF: [
    [1, "½"],
    [4, "¼¾"],
  ],
  SA: [[1, "+±<=>÷×"]],
  SC: [
    [1, "¤£$¢¥"],
    [7, "ƒ"],
    [20, "€"],
  ],
  SD: [
    [11, "´ ` ^ ¨ ~"],
    [41, "¸"],
    [63, "·"],
  ],
  SM: [
    [1, "#%&*@[\\]  { |}¯ µ °ºª  §¶"],
    [34, "†‡"],
    [52, "©®™ ‰•"],
    [65, "¦¬"],
    [90, "—"],
  ],
  SP: [
    [1, [" "]],
    [2, "!¡\"'(),_-./:;?¿«»‘’“”„  ‚‹›"],
    [30, ["\u00a0"]],
    [32, ["\u00ad"]],
  ],
  SS: [[68, "–"]],
  SV: [[52, "…"]],
} as const;

const isGroup = (letters: string): letters is keyof typeof OTHERS => Object.hasOwn(OTHERS, letters);

/** The text that such a name stands for, or undefined if it is none. */
export function textOfIbmName(name: string): string | undefined {
  const [, letters, digits, isRaised] = /^([A-Z]{2})(\d\d)([01])000$/.exec(name) ?? [];
  const number = Number(digits);

  if (!letters) {
    return undefined;
  }

  if (isRaised === "1") {
    return letters === "ND" ? { 1: "¹", 2: "²", 3: "³" }[number] : undefined;
  }

  const other = isGroup(letters) ? readRuns(OTHERS[letters]).get(number) : undefined;

  if (other !== undefined || !letters.startsWith("L")) {
    return other;
  }

  const isCapital = number % 2 === 0;
  const sign = SIGNS.get(isCapital ? number - 1 : number);

  return sign === undefined
    ? undefined
    : ((isCapital ? letters[1] : letters[1].toLowerCase()) + sign).normalize("NFC");
}
