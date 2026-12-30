/** Lets Kradat write the writing systems that need more than a font says, with HarfBuzz. */

import type { PdfPlugin, ShapedGlyph, TextShaper } from "kradat";

import { HarfBuzz } from "./engine";

/** Kradat writes these by itself. Signs and marks of all writing systems go along with letters */
const BUILT_IN = [
  ...["Latin", "Greek", "Cyrillic", "Armenian", "Georgian", "Cherokee", "Ethiopic", "Hebrew"],
  ...["Thai", "Lao", "Han", "Hiragana", "Katakana", "Bopomofo", "Hangul", "Yi"],
  ...["Common", "Inherited"],
];

/** Those that people write today and that need HarfBuzz. A text can have several of them */
const SCRIPTS = [
  ...["Arabic", "Syriac", "Thaana", "Nko", "Adlam", "Hanifi_Rohingya", "Mandaic", "Samaritan"],
  ...["Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada"],
  ...["Malayalam", "Sinhala", "Meetei_Mayek", "Lepcha", "Limbu", "Saurashtra", "Syloti_Nagri"],
  ...["Chakma", "Ol_Chiki", "Tibetan", "Mongolian", "Phags_Pa", "Khmer", "Myanmar", "Tai_Tham"],
  ...["New_Tai_Lue", "Tai_Le", "Tai_Viet", "Kayah_Li", "Cham", "Javanese", "Balinese"],
  ...["Sundanese", "Buginese", "Batak", "Rejang", "Tagalog", "Tifinagh", "Canadian_Aboriginal"],
].map(name => new RegExp(`\\p{Script=${name}}`, "u"));

/**
 * Characters that only change others. HarfBuzz gives them a space that takes no place. Those that
 * keep letters apart or join them stay, because words are spelled with them.
 */
const WITHOUT_LOOK = /^(?![\u200c\u200d])\p{Default_Ignorable_Code_Point}+$/u;

let engine: Promise<HarfBuzz> | undefined;

/**
 * Create a plugin that adds Arabic, Khmer, Burmese, the scripts of India and all others that Kradat
 * does not support by itself. HarfBuzz is included in the package, and starts when you call this
 * function.
 *
 * @example
 * const pdf = k.createPdf({ plugins: [await harfbuzz()] });
 */
export async function harfbuzz(): Promise<PdfPlugin> {
  engine ??= HarfBuzz.start();

  const started = await engine;

  return {
    name: "harfbuzz",
    script: new RegExp(`[^${BUILT_IN.map(name => `\\p{Script=${name}}`).join("")}]`, "u"),
    createShaper: font => createShaper(started, font),
  };
}

function createShaper(engine: HarfBuzz, font: Uint8Array): TextShaper {
  const scale = 1000 / engine.unitsPerEm(font);

  return {
    shape(text, features, direction, { before, after }) {
      const runs = divideByScript(text);
      const shaped = runs.map((run, i) => {
        const glyphs = engine.shape(font, run, direction, features, {
          before: i === 0 ? before : "",
          after: i === runs.length - 1 ? after : "",
        });
        const texts = textsOf(
          run,
          glyphs.map(({ cluster }) => cluster),
          direction === "rtl",
        );

        return glyphs
          .map(({ glyph, advance, x, y }, i): ShapedGlyph => ({
            glyph,
            text: texts[i],
            advance: advance * scale,
            ...(x !== 0 && { x: x * scale }),
            ...(y !== 0 && { y: y * scale }),
          }))
          .filter(({ text }) => !WITHOUT_LOOK.test(text));
      });

      return (direction === "rtl" ? shaped.reverse() : shaped).flat();
    },
  };
}

/** HarfBuzz takes text of one writing system at a time. */
function divideByScript(text: string): string[] {
  const runs: string[] = [];
  let script: number | undefined;

  for (const char of text) {
    const found = SCRIPTS.findIndex(pattern => pattern.test(char));

    if (runs.length === 0 || (found >= 0 && script !== undefined && found !== script)) {
      runs.push(char);
    } else {
      runs[runs.length - 1] += char;
    }

    script = found >= 0 ? found : script;
  }

  return runs;
}

/**
 * The text of each glyph. Several glyphs can stand for the same characters together: then the
 * first one that is read has all of them.
 */
function textsOf(text: string, clusters: readonly number[], isTurned: boolean): string[] {
  const starts = [...new Set(clusters)].sort((a, b) => a - b);
  const ends = new Map(starts.map((start, i) => [start, starts[i + 1] ?? text.length]));

  return clusters.map((cluster, i) =>
    clusters[isTurned ? i + 1 : i - 1] === cluster ? "" : text.slice(cluster, ends.get(cluster)),
  );
}
