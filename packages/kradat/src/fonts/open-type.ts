/** Turns text into the glyphs of an OpenType font, by the rules that are in the font. */

import { PdfError } from "../syntax/errors";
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

/** Names of writing systems in fonts. Others share what is for all of them */
const SCRIPTS: ReadonlyArray<readonly [tag: string, letters: RegExp]> = [
  ["latn", /\p{Script=Latin}/u],
  ["thai", /\p{Script=Thai}/u],
  ["lao ", /\p{Script=Lao}/u],
  ["cyrl", /\p{Script=Cyrillic}/u],
  ["grek", /\p{Script=Greek}/u],
  ["hani", /\p{Script=Han}/u],
  ["kana", /\p{Script=Hiragana}|\p{Script=Katakana}/u],
  ["hang", /\p{Script=Hangul}/u],
  ["armn", /\p{Script=Armenian}/u],
  ["geor", /\p{Script=Georgian}/u],
  ["ethi", /\p{Script=Ethiopic}/u],
  ["cher", /\p{Script=Cherokee}/u],
];

/** Writing systems with rules that no font can tell, or that go from right to left */
const NEEDS_PLUGIN =
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}\p{Script=Mongolian}\p{Script=Javanese}\p{Script=Balinese}]/u;

const ZERO_WIDTH_NON_JOINER = 0x200c;
const ZERO_WIDTH_JOINER = 0x200d;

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
  private lazyKerning?: ReadonlyMap<number, number>;

  constructor(private readonly font: TrueTypeFont) {
    const { tables } = font;
    const [gsub, gpos] = [tables.get("GSUB"), tables.get("GPOS")];

    this.kinds = new GlyphKinds(tables.get("GDEF"));
    this.substitution = gsub && new Substitution(gsub, this.kinds);
    this.positioning = gpos && new Positioning(gpos, this.kinds);
    this.usesOldForms = !this.substitution?.knows("thai") && hasOldForms(font);
  }

  shape(text: string, features: FontFeatures = {}): ShapedGlyph[] {
    const names = [
      ...DEFAULT_FEATURES.filter(name => features[name] !== false),
      ...Object.keys(features).filter(name => features[name] && !DEFAULT_FEATURES.includes(name)),
    ];

    return runsOf(text).flatMap(({ start, end, script }) =>
      this.shapeRun(text, start, end, script, names),
    );
  }

  private shapeRun(
    text: string,
    start: number,
    end: number,
    script: string,
    features: readonly string[],
  ): ShapedGlyph[] {
    const letters = this.lettersOf(text, start, end);

    if (script === "thai" && this.usesOldForms) {
      useOldForms(this.font, letters);
    }

    const slots = letters.map(letter => this.slotOf(letter));

    this.substitution?.apply(slots, script, features);

    // It has done its work, and must not be seen
    const joiner = this.font.glyphOf(ZERO_WIDTH_JOINER);
    const shown = joiner ? slots.filter(({ glyph }) => glyph !== joiner) : slots;

    for (const slot of shown) {
      slot.advance = this.font.advance(slot.glyph);
    }

    this.positioning?.apply(shown, script, features);

    if (features.includes("kern") && !this.positioning?.has(script, "kern")) {
      this.kern(shown);
    }

    this.placeMarks(shown);

    const scale = 1000 / this.font.unitsPerEm;

    return shown.map(slot => ({
      glyph: slot.glyph,
      text: text.slice(slot.start, slot.end),
      advance: slot.advance * scale,
      ...(slot.x !== 0 && { x: slot.x * scale }),
      ...(slot.y !== 0 && { y: slot.y * scale }),
    }));
  }

  private slotOf({ codePoint, start, end }: Letter): Slot {
    const glyph = glyphFor(this.font, codePoint);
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
      attached: 0,
    };
  }

  /** The characters to look for in the font, in the order that they are drawn. */
  private lettersOf(text: string, start: number, end: number): Letter[] {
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

  /** Move letters closer together, as old fonts tell it. */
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

  private placeMarks(slots: readonly Slot[]): void {
    for (const [index, slot] of slots.entries()) {
      if (slot.kind === GlyphKind.Mark) {
        // Without a table to place it, a mark that takes space goes back over the letter
        slot.x -= this.positioning ? 0 : slot.advance;
        slot.advance = 0;
      }

      if (slot.attached) {
        // The mark that it sits on was placed before it
        const target = index - slot.attached;

        slot.x += slots[target].x;
        slot.y += slots[target].y;

        for (let i = target; i < index; i++) {
          slot.x -= slots[i].advance;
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

/** A character, or the letter and the accents it is made of if the font has only those. */
export function partsOf(font: TrueTypeFont, char: string): number[] {
  const codePoint = char.codePointAt(0)!;

  if (!glyphFor(font, codePoint) && !/\p{Script=Hangul}/u.test(char)) {
    const parts = Array.from(char.normalize("NFD"), part => part.codePointAt(0)!);

    if (parts.length > 1 && parts.every(part => glyphFor(font, part))) {
      return parts;
    }
  }

  return [codePoint];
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

    if (NEEDS_PLUGIN.test(char)) {
      throw new PdfError(
        "unsupported",
        `The writing system of ${char} needs a plugin that shapes text, such as HarfBuzz`,
      );
    }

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
