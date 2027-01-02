/** Turns text into the glyphs of an OpenType font, by the rules that are in the font. */

import type { TextDirection } from "./bidi";
import type { Binary } from "./binary";
import { GlyphKind, GlyphKinds, type Slot } from "./layout-table";
import { hasOldForms, useOldForms } from "./old-thai";
import { Positioning } from "./positioning";
import { type FontFeatures, glyphFor, isInvisible, type ShapedGlyph } from "./shaping";
import { Substitution } from "./substitution";
import type { TrueTypeFont } from "./truetype";

/** Features that fonts expect to be on */
const DEFAULT_FEATURES = [
  ...["ccmp", "locl", "rlig", "liga", "clig", "calt", "rclt"],
  ...["kern", "dist", "mark", "mkmk", "abvm", "blwm"],
];

/** What a look of a variable font needs */
const VARIATIONS = ["rvrn"];
const KERNING = ["kern"];

/** Names of writing systems in fonts. Others share what is for all of them */
const SCRIPTS: ReadonlyArray<readonly [tag: string, letters: RegExp]> = [
  ["latn", /\p{Script=Latin}/u],
  ["thai", /\p{Script=Thai}/u],
  ["lao ", /\p{Script=Lao}/u],
  ["cyrl", /\p{Script=Cyrillic}/u],
  ["grek", /\p{Script=Greek}/u],
  ["hebr", /\p{Script=Hebrew}/u],
  ["hani", /\p{Script=Han}/u],
  ["kana", /\p{Script=Hiragana}|\p{Script=Katakana}/u],
  ["hang", /\p{Script=Hangul}/u],
  ["armn", /\p{Script=Armenian}/u],
  ["geor", /\p{Script=Georgian}/u],
  ["ethi", /\p{Script=Ethiopic}/u],
  ["cher", /\p{Script=Cherokee}/u],
];

const ZERO_WIDTH_NON_JOINER = 0x200c;
const ZERO_WIDTH_JOINER = 0x200d;
/** Emoji, and the colors of skin after them */
const PICTURE = /[\p{Extended_Pictographic}\p{Emoji_Modifier}]/u;

/**
 * The vowel "am" of Thai and Lao: a ring above the letter, and the vowel "aa" behind it
 * https://learn.microsoft.com/typography/script-development/thai
 */
const VOWEL_AM: Readonly<Record<string, readonly [ring: number, aa: number] | undefined>> = {
  "\u0e33": [0x0e4d, 0x0e32],
  "\u0eb3": [0x0ecd, 0x0eb2],
};

/** Signs of Thai and Lao above a letter, which go above the ring */
const ABOVE_LETTER = /[\u0e31\u0e34-\u0e37\u0e47-\u0e4e\u0eb1\u0eb4-\u0eb7\u0ebb\u0ec8-\u0ece]/;

/**
 * The points of Hebrew that belong to the letter itself. Fonts expect them right behind it, before
 * the vowels, which is not the order of Unicode (SBL Hebrew Font User Manual, appendix B)
 */
const POINTS_OF_LETTER = [0x05c1, 0x05c2, 0x05bc, 0x05bf, 0x05b9, 0x05ba];

/** A character, and the part of the text it stands for */
interface Letter {
  codePoint: number;
  start: number;
  end: number;
}

/** One for each font: it keeps what it has read of the tables. */
export class OpenTypeShaper {
  private readonly kinds: GlyphKinds;
  private readonly substitution?: Substitution;
  private readonly positioning?: Positioning;
  private readonly usesOldForms: boolean;
  /** The lists of features that texts had, by their names. The tables keep something for each list */
  private readonly featureLists = new Map<string, readonly string[]>();
  private lazyKerning?: ReadonlyMap<number, number>;

  constructor(private readonly font: TrueTypeFont) {
    const { tables } = font;
    const [gsub, gpos] = [tables.get("GSUB"), tables.get("GPOS")];

    this.kinds = new GlyphKinds(tables.get("GDEF"));
    this.substitution = gsub && new Substitution(gsub, this.kinds);
    this.positioning = gpos && new Positioning(gpos, this.kinds);
    this.usesOldForms = !this.substitution?.knows("thai") && hasOldForms(font);
  }

  shape(
    text: string,
    features: FontFeatures = {},
    direction: TextDirection = "ltr",
  ): ShapedGlyph[] {
    const names = this.featuresFrom(features);
    const runs = runsOf(text);

    return (direction === "rtl" ? runs.reverse() : runs).flatMap(run =>
      this.shapeRun(text, run, names, direction),
    );
  }

  /** The names of all features that are on. The same list for the same ones. */
  private featuresFrom(features: FontFeatures): readonly string[] {
    const own = Object.keys(features);

    if (own.length === 0) {
      return DEFAULT_FEATURES;
    }

    const names = [
      ...DEFAULT_FEATURES.filter(name => features[name] !== false),
      ...own.filter(name => features[name] && !DEFAULT_FEATURES.includes(name)),
    ];
    const key = JSON.stringify(names);
    const known = this.featureLists.get(key);

    if (!known) {
      this.featureLists.set(key, names);
    }

    return known ?? names;
  }

  private shapeRun(
    text: string,
    { start, end, script }: Run,
    features: readonly string[],
    direction: TextDirection,
  ): ShapedGlyph[] {
    const isTurned = direction === "rtl";
    const letters = this.lettersOf(text, { start, end }, direction);

    if (script === "thai" && this.usesOldForms) {
      useOldForms(this.font, letters);
    }

    if (script === "hebr") {
      orderPoints(letters);
    }

    const slots = letters.map(letter => this.slotOf(letter, direction));

    // What a look of a variable font needs comes before everything else. Files with only that look keep it
    this.substitution?.apply(slots, script, VARIATIONS);
    this.substitution?.apply(slots, script, features);

    // It has done its work, and must not be seen. Fonts can have the same glyph for a letter or a space
    const joiner = this.font.glyphOf(ZERO_WIDTH_JOINER);
    const shown = joiner
      ? slots.filter(({ glyph, start, end }) => glyph !== joiner || start !== end)
      : slots;

    for (const slot of shown) {
      slot.advance = this.font.advance(slot.glyph);
    }

    this.positioning?.apply(shown, script, features);

    if (features.includes("kern") && !this.positioning?.has(script, KERNING)) {
      this.kern(isTurned ? shown.toReversed() : shown);
    }

    this.placeMarks(shown, isTurned);

    const scale = 1000 / this.font.unitsPerEm;

    // The rules of fonts are for the order in which people read
    return (isTurned ? shown.reverse() : shown).map(slot => ({
      glyph: slot.glyph,
      text: text.slice(slot.start, slot.end),
      advance: slot.advance * scale,
      ...(slot.x !== 0 && { x: slot.x * scale }),
      ...(slot.y !== 0 && { y: slot.y * scale }),
    }));
  }

  private slotOf({ codePoint, start, end }: Letter, direction: TextDirection): Slot {
    const glyph = glyphFor(this.font, codePoint, direction);
    const isMark = /[\p{Mn}\p{Me}]/u.test(String.fromCodePoint(codePoint));

    return {
      glyph,
      kind: this.kinds.of(glyph, isMark ? GlyphKind.Mark : GlyphKind.Base),
      start,
      end,
      advance: 0,
      x: 0,
      y: 0,
      ligature: 0,
      component: 0,
      part: 0,
      attached: 0,
    };
  }

  /** The characters to look for in the font, in the order that they are drawn. */
  private lettersOf(
    text: string,
    { start, end }: Pick<Run, "start" | "end">,
    direction: TextDirection,
  ): Letter[] {
    const { font } = this;
    const letters: Letter[] = [];
    let at = start;

    for (const char of text.slice(start, end)) {
      const codePoint = char.codePointAt(0)!;
      const next = at + char.length;
      const am = VOWEL_AM[char];

      if (am?.every(part => font.glyphOf(part))) {
        addVowelAm(letters, am, at, next);
      } else if (codePoint === ZERO_WIDTH_JOINER) {
        const last = letters.at(-1);

        // Without it, people would copy several pictures instead of one. In text from right to left,
        // the first picture is drawn last, and would be joined to the wrong one
        if (last && direction === "ltr" && PICTURE.test(String.fromCodePoint(last.codePoint))) {
          last.end = next;
        }

        // It makes one picture of several, if the font has a glyph for it
        if (font.glyphOf(codePoint)) {
          letters.push({ codePoint, start: next, end: next });
        }
      } else if (!isInvisible(char)) {
        for (const [i, part] of partsOf(font, char).entries()) {
          // The first part stands for the text
          letters.push({ codePoint: part, start: i === 0 ? at : next, end: next });
        }
      }

      at = next;
    }

    return letters;
  }

  /** Move letters closer together, as old fonts tell it for glyphs from left to right. */
  private kern(slots: readonly Slot[]): void {
    const kerning = (this.lazyKerning ??= readKerning(this.font.table("kern")));

    if (kerning.size === 0) {
      return;
    }

    let last: Slot | undefined;

    for (const slot of slots) {
      if (slot.kind !== GlyphKind.Mark) {
        if (last) {
          last.advance += kerning.get(last.glyph * 0x10000 + slot.glyph) ?? 0;
        }

        last = slot;
      }
    }
  }

  private placeMarks(slots: readonly Slot[], isTurned: boolean): void {
    for (const [index, slot] of slots.entries()) {
      if (slot.kind === GlyphKind.Mark) {
        // Without a table to place it, a mark that takes space goes back over the letter. From
        // right to left, the letter comes after it
        slot.x -= this.positioning || isTurned ? 0 : slot.advance;
        slot.advance = 0;
      }

      if (slot.attached) {
        // The mark that it sits on was placed before it
        const target = index - slot.attached;

        slot.x += slots[target].x;
        slot.y += slots[target].y;

        if (isTurned) {
          for (let i = target + 1; i <= index; i++) {
            slot.x += slots[i].advance;
          }
        } else {
          for (let i = target; i < index; i++) {
            slot.x -= slots[i].advance;
          }
        }
      }
    }
  }
}

/** The ring goes next to the letter, below the tone mark that comes before it in the text. */
function addVowelAm(
  letters: Letter[],
  [ring, aa]: readonly [number, number],
  start: number,
  end: number,
): void {
  let place = letters.length;

  while (place > 0 && ABOVE_LETTER.test(String.fromCodePoint(letters[place - 1].codePoint))) {
    place--;
  }

  const signs = letters.splice(place);

  letters.push(
    // The first glyph stands for all of the text that is in another order now
    { codePoint: ring, start: signs[0]?.start ?? start, end },
    ...signs.map(({ codePoint }) => ({ codePoint, start: end, end })),
    { codePoint: aa, start: end, end },
  );
}

/** Bring the points on each letter in the order that fonts of Hebrew expect. */
function orderPoints(letters: Letter[]): void {
  const rank = ({ codePoint }: Letter) => {
    const place = POINTS_OF_LETTER.indexOf(codePoint);

    return place < 0 ? POINTS_OF_LETTER.length : place;
  };

  for (let i = 0; i < letters.length; i++) {
    let end = i + 1;

    while (end < letters.length && /\p{M}/u.test(String.fromCodePoint(letters[end].codePoint))) {
      end++;
    }

    const points = letters.slice(i + 1, end);
    const ordered = points.toSorted((a, b) => rank(a) - rank(b));

    if (ordered.some((point, place) => point !== points[place])) {
      const all = letters[end - 1].end;

      // The letter stands for all of the text that is in another order now
      letters[i] = { ...letters[i], end: all };
      letters.splice(
        i + 1,
        points.length,
        ...ordered.map(({ codePoint }) => ({ codePoint, start: all, end: all })),
      );
    }

    i = end - 1;
  }
}

/** A character, or the letter and the accents it is made of if the font has only those. */
export function partsOf(font: TrueTypeFont, char: string): number[] {
  const codePoint = char.codePointAt(0)!;
  const isKnown = font.glyphOf(codePoint) || /\p{Script=Hangul}/u.test(char);

  return (isKnown ? undefined : takeApart(font, char)) ?? [codePoint];
}

/**
 * Take the accents off a letter one by one, until the font has what is left: "Ǻ" can be "Å" with an
 * acute. Undefined if it does not have all parts.
 */
function takeApart(font: TrueTypeFont, letter: string): number[] | undefined {
  const whole = letter.normalize("NFC");
  const [codePoint, ...others] = Array.from(whole, char => char.codePointAt(0)!);

  if (others.length === 0 && font.glyphOf(codePoint)) {
    return [codePoint];
  }

  const parts = Array.from(letter.normalize("NFD"));

  for (let i = parts.length - 1; i > 0; i--) {
    const accent = parts[i];
    const rest = parts.toSpliced(i, 1).join("");
    // Accents on the same side of the letter have to stay in their order
    const accentGlyph =
      (rest + accent).normalize("NFC") === whole && font.glyphOf(accent.codePointAt(0)!);
    const restParts = accentGlyph ? takeApart(font, rest) : undefined;

    if (restParts) {
      return [...restParts, accent.codePointAt(0)!];
    }
  }

  return undefined;
}

interface Run {
  start: number;
  end: number;
  script: string;
}

const knownScripts = new Map<number, string | undefined>();

/** The writing system of a letter. Undefined for signs that all of them share */
function scriptOf(codePoint: number): string | undefined {
  if (!knownScripts.has(codePoint)) {
    const char = String.fromCodePoint(codePoint);

    knownScripts.set(
      codePoint,
      SCRIPTS.find(([, letters]) => letters.test(char))?.[0] ??
        (/\p{L}/u.test(char) ? "DFLT" : undefined),
    );
  }

  return knownScripts.get(codePoint);
}

/** Divide text where the writing system changes. */
function runsOf(text: string): Run[] {
  const runs: Run[] = [];
  let run: Run = { start: 0, end: 0, script: "" };
  let at = 0;

  const finish = () => {
    if (run.end > run.start) {
      runs.push(run);
    }
  };

  for (const char of text) {
    const codePoint = char.codePointAt(0)!;
    const script = scriptOf(codePoint);

    if (codePoint === ZERO_WIDTH_NON_JOINER || (script && run.script && script !== run.script)) {
      finish();
      run = { start: at, end: at, script: run.script };
    }

    at += char.length;
    run.end = at;
    run.script = script ?? run.script;
  }

  finish();

  return runs;
}

/**
 * The table "kern": pairs of glyphs, and how much closer they go. Apple has another header for
 * it. https://learn.microsoft.com/typography/opentype/spec/kern
 */
function readKerning(table: Binary): Map<number, number> {
  const kerning = new Map<number, number>();
  const isApple = table.u16(0) === 1;
  const count = isApple ? table.u32(4) : table.u16(2);
  let at = isApple ? 8 : 4;

  for (let i = 0; i < count && at < table.length; i++) {
    const coverage = table.u16(at + 4);
    // Horizontal, not across, and a list of pairs
    const isUsable = isApple
      ? (coverage & 0xe0ff) === 0
      : (coverage & 0x07) === 1 && coverage >> 8 === 0;
    const pairs = at + (isApple ? 8 : 6);
    const pairCount = table.u16(pairs);

    for (let pair = 0; isUsable && pair < pairCount; pair++) {
      const entry = pairs + 8 + pair * 6;
      const key = table.u32(entry);

      kerning.set(key, (kerning.get(key) ?? 0) + table.i16(entry + 4));
    }

    // The size can be too small for large tables, because it has only 16 bits
    at += Math.max(isApple ? table.u32(at) : table.u16(at + 2), 6);
  }

  return kerning;
}
