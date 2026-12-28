import { makeTrueType } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { Font } from "../fonts/font";
import { PluginSet } from "../plugins/plugins";
import { breakLines, charactersOf } from "./line-break";
import { layoutText, type TextContent, type TextOptions } from "./text-layout";

/** Every letter is as wide as the size, and a space is half of it */
const font = Font.load(
  makeTrueType([
    { name: ".notdef", width: 1000 },
    { name: "space", chars: " ", width: 500 },
    { name: "letter", chars: "abcdefghijklmnopqrstuvwxyz-…", width: 1000 },
  ]),
);
/** Has only capital letters */
const capitals = Font.load(
  makeTrueType([
    { name: ".notdef", width: 1000 },
    { name: "letter", chars: "ABCDEF", width: 2000 },
  ]),
);

const layout = (content: TextContent, options: TextOptions = {}) =>
  layoutText(content, { font, size: 10, ...options });
const linesOf = (content: TextContent, options: TextOptions = {}): string[] =>
  layout(content, options).lines.map(({ text }) => text);

describe("breakLines", () => {
  it("keeps spaces with the word before them", () => {
    expect(breakLines("one two  three")).toEqual(["one ", "two  ", "three"]);
  });

  it("knows where signs belong", () => {
    expect(breakLines("“Yes,” she said (well-known).")).toEqual([
      "“Yes,” ",
      "she ",
      "said ",
      "(well-",
      "known).",
    ]);
    expect(breakLines("Счёт за воду")).toEqual(["Счёт ", "за ", "воду"]);
    expect(breakLines("1,234.50 -5 a\u00a0b")).toEqual(["1,234.50 ", "-5 ", "a\u00a0b"]);
  });

  it("breaks Chinese, Japanese and Korean anywhere, but not in front of signs that close", () => {
    expect(breakLines("日本語、です。")).toEqual(["日", "本", "語、", "で", "す。"]);
    expect(breakLines("支付，请（电话）。")).toEqual(["支", "付，", "请", "（电", "话）。"]);
    expect(breakLines("수도 요금.")).toEqual(["수", "도 ", "요", "금."]);
  });

  it("finds the words of Thai", () => {
    expect(breakLines("ภาษาไทยง่ายมาก")).toEqual(["ภาษา", "ไทย", "ง่าย", "มาก"]);
  });

  // The dictionary of the runtime does not know these words, and began lines with "ต์" and "กส์"
  it("keeps the syllables of Thai words whole that no dictionary knows", () => {
    const joined = (...pieces: string[]) => {
      const finder = { name: "test", script: /\p{Script=Thai}/u, findWords: () => pieces };

      return breakLines(pieces.join(""), new PluginSet([finder]));
    };

    // Letters that are not spoken
    expect(joined("ครัว", "ซอง", "ต์")).toEqual(["ครัว", "ซองต์"]);
    expect(joined("โล", "จิ", "สติ", "กส์")).toEqual(["โล", "จิ", "สติกส์"]);
    // A vowel behind its letter, and one in front of it
    expect(joined("ลา", "ซาด้", "า")).toEqual(["ลา", "ซาด้า"]);
    expect(joined("ไป", "เ", "ที่ยว")).toEqual(["ไป", "เที่ยว"]);
    // One letter alone, unless it is a word
    expect(joined("แพ็ก", "เก", "จ")).toEqual(["แพ็ก", "เกจ"]);
    expect(joined("ส", "เต๊ก")).toEqual(["สเต๊ก"]);
    expect(joined("ณ", "ตรัง")).toEqual(["ณ", "ตรัง"]);
    // These are words that begin in a similar way
    expect(joined("ของ", "องค์", "กร", "สตรี")).toEqual(["ของ", "องค์", "กร", "สตรี"]);
  });

  it("ends lines where the author says", () => {
    // A space without a width, and a sign that keeps two words together
    expect(breakLines("แบรนด์\u200bไทย รัตน\u2060กาญจนา")).toEqual([
      "แบรนด์\u200b",
      "ไทย ",
      "รัตน\u2060กาญจนา",
    ]);
  });

  // The dictionary of the runtime took Latin letters in the middle of Thai along with it
  it("divides Thai next to other letters", () => {
    expect(breakLines("ภาษาPDFไทย")).toEqual(["ภาษา", "PDF", "ไทย"]);
  });

  it("does not start a line with the Thai sign for repeating", () => {
    expect(breakLines("เร็วๆ นี้")).toEqual(["เร็วๆ ", "นี้"]);
  });

  it("asks a plugin for its writing system", () => {
    const plugins = new PluginSet([
      { name: "syllables", script: /[a-z]/, findWords: text => text.match(/.{1,2}/g) ?? [] },
    ]);

    // It gets only letters. What belongs to signs and spaces is the same for all
    expect(breakLines("(abcd) ไทย x-1", plugins)).toEqual(["(ab", "cd) ", "ไทย ", "x-1"]);
  });
});

describe("charactersOf", () => {
  it("keeps accents with their letter", () => {
    expect(charactersOf("ก้aé👨‍👩‍👧")).toEqual(["ก้", "a", "é", "👨‍👩‍👧"]);
  });
});

describe("layoutText", () => {
  it("measures text", () => {
    const { width, height, lines } = layout("ab c", { lineHeight: 1.5 });

    expect(width).toBe(35);
    expect(height).toBe(15);
    expect(lines).toHaveLength(1);
    // Ascent 800 and descent -200, with half of the rest of the line above
    expect(lines[0].baseline).toBeCloseTo(8 + 2.5);
  });

  it("ends lines at line breaks of all kinds", () => {
    expect(linesOf("a\nb\r\nc\u2028\nd")).toEqual(["a", "b", "c", "", "d"]);
  });

  it("wraps words", () => {
    // The space at the end of a line needs no place
    expect(linesOf("aa bb cc", { width: 45 })).toEqual(["aa bb ", "cc"]);
    expect(linesOf("aa bb cc", { width: 44 })).toEqual(["aa ", "bb ", "cc"]);
  });

  it("breaks a word that is too long for any line", () => {
    expect(linesOf("a bcdefg", { width: 30 })).toEqual(["a ", "bcd", "efg"]);
  });

  it("aligns lines", () => {
    const places = (options: TextOptions) => layout("aa\nb", options).lines.map(line => line.x);

    expect(places({ width: 50 })).toEqual([0, 0]);
    expect(places({ width: 50, align: "right" })).toEqual([30, 40]);
    expect(places({ width: 50, align: "center" })).toEqual([15, 20]);
    // Without a width, it is aligned to its position
    expect(places({ align: "right" })).toEqual([-20, -10]);
    expect(places({ align: "center" })).toEqual([-10, -5]);
  });

  it("justifies all lines but the last one of a paragraph", () => {
    const { lines } = layout("a b c d e", { width: 50, align: "justify" });

    expect(lines.map(({ width }) => width)).toEqual([50, 25]);

    const spaces = lines[0].fragments[0].glyphs.filter(({ text }) => text === " ");

    // 30 points of letters leave 10 for each of the two spaces between them
    expect(spaces.map(({ advance }) => advance)).toEqual([1000, 1000, 500]);
  });

  it("puts words with the same look together", () => {
    const { lines } = layout(["aa bb ", { text: "cc", size: 20 }, " dd"]);

    expect(lines[0].fragments.map(({ text, x, width }) => [text, x, width])).toEqual([
      ["aa bb ", 0, 50],
      ["cc", 50, 40],
      [" dd", 90, 25],
    ]);
    // As high as its largest letters need
    expect(lines[0].height).toBeCloseTo(20 * 1.09);
  });

  it("gives back what did not fit", () => {
    const content = ["aa ", { text: "bb cc", size: 20 }];
    const { lines, rest } = layout(content, { width: 45, maxLines: 1 });

    expect(lines.map(({ text }) => text)).toEqual(["aa "]);
    expect(rest).toEqual([{ text: "bb cc", size: 20 }]);
    expect(layout(content, { width: 45 }).rest).toBeUndefined();
    expect(linesOf(rest!, { width: 45 })).toEqual(["bb ", "cc"]);
  });

  it("stops at the height", () => {
    const { lines, rest } = layout("a\nb\nc", { height: 25, lineHeight: 1.2 });

    expect(lines).toHaveLength(2);
    expect(rest).toEqual([{ text: "c" }]);
  });

  it("ends with dots if something is left out", () => {
    const { lines, rest } = layout("aa bb cc", { width: 45, maxLines: 1, ellipsis: true });

    // "aa bb" would leave no space for the dots
    expect(lines[0].text).toBe("aa b…");
    expect(lines[0].width).toBe(45);
    expect(rest?.map(({ text }) => text).join("")).toBe("b cc");
    expect(linesOf("aa", { width: 45, maxLines: 1, ellipsis: true })).toEqual(["aa"]);
  });

  it("shows a hyphen where a word is broken", () => {
    const { lines } = layout("abc\u00addef", { width: 45 });

    expect(lines.map(({ text }) => text)).toEqual(["abc\u00ad", "def"]);
    expect(lines[0].width).toBe(40);
    // Nothing is to be seen of it in other places
    expect(layout("abc\u00addef").width).toBe(60);
  });

  it("takes letters from the first font that has them", () => {
    const { lines } = layout("ab AB c", { font: [font, capitals] });

    expect(lines[0].fragments.map(fragment => [fragment.text, fragment.font === capitals])).toEqual(
      [
        ["ab ", false],
        ["AB", true],
        [" c", false],
      ],
    );
  });

  it("does not let missing letters pass", () => {
    expect(() => layout("abc ก ข ก")).toThrow(
      "TestFont has no glyph for ก (U+0E01), ข (U+0E02). Add a font with them",
    );
    expect(layout("ก", { missing: "box" }).lines[0].fragments[0].glyphs[0].glyph).toBe(0);
  });

  it("takes letters and accents that are apart together, as fonts have them", () => {
    const accents = Font.standard("Helvetica");

    expect(layout("e\u0301", { font: accents }).lines[0].text).toBe("é");
  });

  it("adds space between letters, but not to accents on top of them", () => {
    expect(layout("abc", { letterSpacing: 2 }).width).toBe(36);

    const accents = Font.load(
      makeTrueType([
        { name: ".notdef", width: 0 },
        { name: "x", chars: "x", width: 500 },
        { name: "acute", chars: "\u0301", width: 0 },
      ]),
    );
    const { glyphs } = layout("x\u0301x", { font: accents, letterSpacing: 2 }).lines[0]
      .fragments[0];

    // The space went between the letter and its accent
    expect(glyphs.map(({ advance }) => advance)).toEqual([500, 200, 700]);
  });

  it("does not join letters that have space between them", () => {
    const seen: unknown[] = [];
    const plugins = new PluginSet([
      {
        name: "spy",
        createShaper: () => ({
          shape(text, features) {
            seen.push(features.liga, features.tnum);

            return [{ glyph: 1, text, advance: 0 }];
          },
        }),
      },
    ]);

    layoutText("a", { font }, plugins);
    layoutText("a", { font, letterSpacing: 1, features: { tnum: true } }, plugins);
    expect(seen).toEqual([undefined, undefined, false, true]);
  });

  it("gives an empty text the height of a line", () => {
    const { lines, height } = layout("", { lineHeight: 1.2 });

    expect(lines).toHaveLength(1);
    expect(height).toBeCloseTo(12);
  });

  it("refuses sizes that make no sense", () => {
    expect(() => layout("a", { size: 0 })).toThrow("more than 0");
    expect(() => layout("a", { width: Number.NaN })).toThrow("more than 0");
    expect(() => layout("a", { font: [] })).toThrow("empty");
  });

  it("asks a plugin for the glyphs of its writing system", () => {
    const plugins = new PluginSet([
      {
        name: "ligature",
        script: /[a-z]/,
        createShaper: () => ({ shape: text => [{ glyph: 2, text, advance: 700 }] }),
      },
    ]);
    const { width, lines } = layoutText("ffi", { font, size: 10 }, plugins);

    expect(width).toBe(7);
    expect(lines[0].fragments[0].glyphs).toEqual([{ glyph: 2, text: "ffi", advance: 700 }]);
  });
});
