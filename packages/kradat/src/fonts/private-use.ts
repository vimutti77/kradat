/**
 * Characters for private use that fonts had before Unicode or OpenType could say the same. Nobody
 * types them, so text from a page gets the usual ones.
 */

import { USUAL_THAI } from "./old-thai";
import { readRuns, type Runs } from "./runs";

/**
 * From the glyph list of Adobe: old style figures, small capitals, and letters above or below the
 * line, which are ordinary letters today, and the parts of large brackets.
 */
const ADOBE: Runs = [
  [0xf6be, "ȷ"],
  [0xf6c9, "´ˇ¨΅῭`˝¯˘"],
  [0xf6d4, "˘"],
  [0xf6d7, "΅῭©®™1"],
  [0xf6de, "—¢¢,,$$--..abdeilmorst˘ˇˆ˙˝łœ˛˚š˜ž"],
  [0xf721, "!"],
  [0xf724, "$"],
  [0xf726, "&"],
  [0xf730, "0123456789"],
  [0xf73f, "?"],
  [0xf760, "`abcdefghijklmnopqrstuvwxyz"],
  [0xf7a1, "¡¢"],
  [0xf7a8, "¨"],
  [0xf7af, "¯"],
  [0xf7b4, "´"],
  [0xf7b8, "¸"],
  [0xf7bf, "¿"],
  [0xf7e0, "àáâãäåæçèéêëìíîïðñòóôõö"],
  [0xf7f8, "øùúûüýþÿ"],
  [0xf8e5, "‾⏐⎯®©™⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪⎮⎞⎟⎠⎤⎥⎦⎫⎬⎭"],
];

const [FIRST, LAST] = [0xf6be, 0xf8fe];
const PRIVATE_USE = /[\uf6be-\uf8fe]/g;

const USUAL = new Map([
  ...USUAL_THAI,
  ...Array.from(readRuns(ADOBE), ([code, text]) => [String.fromCodePoint(code), text] as const),
]);

export function usualText(text: string): string {
  // Nearly no text has any, and this is asked for each glyph of a page
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);

    if (code >= FIRST && code <= LAST) {
      return text.replace(PRIVATE_USE, char => USUAL.get(char) ?? char);
    }
  }

  return text;
}
