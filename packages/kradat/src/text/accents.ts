/** Signs that are drawn on a letter or over another sign, and that Unicode has as one with it. */

import { type PlacedGlyph, sizeOf } from "./read-glyphs";

/** Accents that stand on their own, and what they are on a letter */
const ACCENTS = new Map([
  ["`", "\u0300"],
  ["´", "\u0301"],
  ["ˆ", "\u0302"],
  ["˜", "\u0303"],
  ["¯", "\u0304"],
  ["ˉ", "\u0304"],
  ["˘", "\u0306"],
  ["˙", "\u0307"],
  ["¨", "\u0308"],
  ["˚", "\u030a"],
  ["˝", "\u030b"],
  ["ˇ", "\u030c"],
  ["\u20d7", "\u20d7"],
  ["¸", "\u0327"],
  ["˛", "\u0328"],
]);

const STROKE = "\u0338";

/** Letters in a circle. TeX has a glyph for the circle, whose name says that it is all of "©" */
const CIRCLE = "©";
const IN_CIRCLE = new Map([
  ["c", "©"],
  ["r", "®"],
]);

/** Arrows that TeX draws in two parts */
const ARROWS = new Map([
  ["↦→", "↦"],
  ["↪→", "↪"],
  ["←↩", "↩"],
]);
const ARROW_PARTS = new Set(["↦", "↪", "↩"]);

/** How far a point of a glyph is from one of another glyph, in font sizes */
function distance(
  from: PlacedGlyph,
  fromPart: number,
  to: PlacedGlyph,
  toPart: number,
): { along: number; up: number } {
  const size = sizeOf(from) || 1;
  const x = to.x + to.dx * toPart - from.x - from.dx * fromPart;
  const y = to.y + to.dy * toPart - from.y - from.dy * fromPart;

  return {
    along: Math.abs(x * from.alongX + y * from.alongY) / size,
    up: Math.abs(x * from.alongY - y * from.alongX) / size,
  };
}

/** Whether an accent is over the middle of a letter. */
function isOn(accent: PlacedGlyph, letter: PlacedGlyph | undefined): letter is PlacedGlyph {
  if (!letter || !/^\p{L}\p{M}*$/u.test(letter.text)) {
    return false;
  }

  const { along, up } = distance(accent, 0.5, letter, 0.5);

  // On capital letters, accents are higher
  return along < 0.2 && up < 0.6;
}

/** Whether a glyph starts where the one before it ends. */
function isNext(glyph: PlacedGlyph, next: PlacedGlyph | undefined): next is PlacedGlyph {
  if (!next) {
    return false;
  }

  const { along, up } = distance(glyph, 1, next, 0);

  return along < 0.2 && up < 0.1;
}

/** The letters without their dot, which programs use below accents */
const withDot = (letter: string): string => (letter === "ı" ? "i" : letter === "ȷ" ? "j" : letter);

/**
 * Give letters the accents that are drawn over them. TeX does that with its older fonts, where
 * "é" is an accent and an "e". A stroke through a sign, as in "≠", is a glyph of its own, too.
 */
export function joinAccents(glyphs: PlacedGlyph[]): PlacedGlyph[] {
  const joined = new Set<PlacedGlyph>();

  for (const [i, glyph] of glyphs.entries()) {
    const { text } = glyph;
    const next = glyphs[i + 1];
    const accent = ACCENTS.get(text);

    if (accent !== undefined) {
      const letter = [next, glyphs[i - 1]].find(other => isOn(glyph, other));

      if (letter) {
        letter.text = (withDot(letter.text) + accent).normalize("NFC");
        joined.add(glyph);
      }
    } else if (text === CIRCLE) {
      const letter = [glyphs[i - 1], next].find(other => isOn(glyph, other));
      const whole = letter && IN_CIRCLE.get(letter.text.toLowerCase());

      if (whole) {
        glyph.text = whole;
        joined.add(letter);
      }
    } else if (text === STROKE) {
      if (isNext(glyph, next) && next.text.trim() !== "") {
        next.text = (next.text + STROKE).normalize("NFC");
        joined.add(glyph);
      }
    } else if (ARROW_PARTS.has(text)) {
      const last = glyphs[i - 1];
      const before = last && isNext(last, glyph) && ARROWS.get(last.text + text);
      const whole = isNext(glyph, next) && ARROWS.get(text + next.text);

      if (before) {
        last.text = before;
        joined.add(glyph);
      } else if (whole) {
        next.text = whole;
        joined.add(glyph);
      }
    }
  }

  return joined.size === 0 ? glyphs : glyphs.filter(glyph => !joined.has(glyph));
}
