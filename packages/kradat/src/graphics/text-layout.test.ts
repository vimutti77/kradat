import { makeTrueType } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { getStandardFont, loadFont } from "../fonts/font";
import type { FontFeatures } from "../fonts/shaping";
import { PluginSet } from "../plugins/plugins";
import { breakLines, breakLinesInParts, charactersOf } from "./line-break";
import {
  layOut,
  type TextContent,
  type TextContext,
  type TextOptions,
  type TextRun,
} from "./text-layout";

/** Every letter is as wide as the size, and a space is half of it */
const font = loadFont(
  makeTrueType([
    { name: ".notdef", width: 1000 },
    { name: "space", chars: " ", width: 500 },
    { name: "letter", chars: "abcdefghijklmnopqrstuvwxyz-…", width: 1000 },
  ]),
);
/** Has only capital letters */
const capitals = loadFont(
  makeTrueType([
    { name: ".notdef", width: 1000 },
    { name: "letter", chars: "ABCDEF", width: 2000 },
  ]),
);

const layout = (content: TextContent, options: TextOptions = {}, context?: TextContext) =>
  layOut(content, { font, fontSize: 10, ...options }, context);
const linesOf = (content: TextContent, options: TextOptions = {}): string[] =>
  layout(content, options).lines.map(({ text }) => text);

describe("breakLines", () => {
  it("gives the same for a long text when it is divided in parts", () => {
    const text =
      "One (two) “three” 4 5,000 - ประเทศไทย รวมเลือด ๆ เนื้อ 日本語、 です。 e\u0301 ".repeat(300);

    expect([...breakLinesInParts(text)]).toEqual(breakLines(text));
    expect([...breakLinesInParts("")]).toEqual([]);
    expect([...breakLinesInParts("x".repeat(5000))]).toHaveLength(1);
  });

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

  it("divides Thai next to letters that take two units", () => {
    // Between a letter of Chinese or an emoji and one of Thai, a line can end on both sides
    expect(breakLines("𠮷ไทย𠮷𠮷ไทย🙂ไทย")).toEqual(["𠮷", "ไทย", "𠮷", "𠮷", "ไทย", "🙂", "ไทย"]);
    // But not behind a bracket that opens, whatever is in front of it
    expect(breakLines("𠮷(ไทย) 🙂“ไทย”")).toEqual(["𠮷", "(ไทย) ", "🙂", "“ไทย”"]);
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

describe("charactersOf letters that are written as one", () => {
  // Runtimes divide them, and then a line could begin with the lower half
  it("keeps them together", () => {
    expect(charactersOf("ក្មេង")).toEqual(["ក្មេ", "ង"]);
    expect(charactersOf("क्षत्रिय")).toEqual(["क्ष", "त्रि", "य"]);
    expect(charactersOf("မန္တလေး")).toEqual(["မ", "န္တ", "လေး"]);
    expect(charactersOf("ශ්\u200dරී")).toEqual(["ශ්\u200dරී"]);
  });

  it("divides them where a sign says so", () => {
    expect(charactersOf("क्\u200cष")).toEqual(["क्\u200c", "ष"]);
    expect(charactersOf("ක්ෂ")).toEqual(["ක්", "ෂ"]);
  });
});

describe("layOut", () => {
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

  // The fonts had another name than the option, so the text was in Helvetica
  it("has a style that can be used again", () => {
    const [{ fragments }] = layout("AB", { font: capitals, fontSize: 9, rise: 2 }).lines;
    const [{ style }] = layOut("AB", fragments[0].style).lines[0].fragments;

    expect(style).toEqual(fragments[0].style);
    expect(style.font).toEqual([capitals]);
  });

  it("puts words with the same look together", () => {
    const { lines } = layout(["aa bb ", { text: "cc", fontSize: 20 }, " dd"]);

    expect(lines[0].fragments.map(({ text, x, width }) => [text, x, width])).toEqual([
      ["aa bb ", 0, 50],
      ["cc", 50, 40],
      [" dd", 90, 25],
    ]);
    // As high as its largest letters need
    expect(lines[0].height).toBeCloseTo(20 * 1.09);
  });

  it("gives back what did not fit", () => {
    const content = ["aa ", { text: "bb cc", fontSize: 20 }];
    const { lines, rest } = layout(content, { width: 45, maxLines: 1 });

    expect(lines.map(({ text }) => text)).toEqual(["aa "]);
    expect(rest).toEqual([{ text: "bb cc", fontSize: 20 }]);
    expect(layout(content, { width: 45 }).rest).toBeUndefined();
    expect(linesOf(rest!, { width: 45 })).toEqual(["bb ", "cc"]);
  });

  it("goes on with what a caller makes of the rest", () => {
    const parts: TextContent = [
      "aa ",
      { text: "bb ", fontSize: 20 },
      { text: "cc ", color: "#c00" },
      "dd",
    ];
    const options = { width: 45, maxLines: 1 };
    const changes: Array<(rest: TextRun[]) => unknown> = [
      // The tab becomes spaces, as in every text
      rest => (rest[0].text = "b\tb\r\nc"),
      rest => (rest[1].fontSize = 30),
      rest => (rest[2].color = "#0c0"),
      rest => rest.reverse(),
      rest => rest.splice(1, 1, { text: "new" }),
      rest => rest.pop(),
    ];

    for (const change of changes) {
      const rest = layout(parts, options).rest as TextRun[];

      change(rest);

      // Nobody has seen these objects before
      const other = rest.map(part => ({ ...part }));

      expect(layout(rest, { width: 45 })).toEqual(layout(other, { width: 45 }));
    }
  });

  // Not for each page before that, on which nothing of it is
  it("tells what is wrong with the rest where that is drawn", () => {
    const errors: string[] = [];
    const context = { report: ({ message }: Error) => errors.push(message) };
    const options = { width: 45, maxLines: 1 };
    const parts: TextContent = ["aa\nbb\n", "bb\nbb\n", { text: "cc", fontSize: 20 }];
    const changed = layout(parts, options).rest as TextRun[];

    (changed[2] as { color: string }).color = "nope";

    const { rest } = layout(changed, options, context);

    expect(errors).toEqual([]);
    layout(rest!, { width: 45 }, context);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("nope");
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

  // It began with the line break, so that there was an empty line at the top of the next page
  it("gives back the next line if the dots stand behind a whole one", () => {
    const options = { width: 45, maxLines: 1, ellipsis: true };

    for (const text of ["aa\nbb cc", "aa \nbb cc", "aa\r\nbb cc"]) {
      const { lines, rest } = layout(text, options);

      expect(lines[0].text.replace(" ", "")).toBe("aa…");
      expect(rest?.map(({ text }) => text).join("")).toBe("bb cc");
    }
  });

  it("shows a hyphen where a word is broken", () => {
    const { lines } = layout("abc\u00addef", { width: 45 });

    expect(lines.map(({ text }) => text)).toEqual(["abc\u00ad", "def"]);
    expect(lines[0].width).toBe(40);
    // Nothing is to be seen of it in other places
    expect(layout("abc\u00addef").width).toBe(60);
  });

  // The hyphen was not a part of what had to fit
  it("breaks a word only where its hyphen fits too", () => {
    const parts = (width: number): Array<[text: string, width: number]> =>
      layout("ab\u00adcd\u00adef", { width }).lines.map(({ text, width }) => [text, width]);

    expect(parts(50)).toEqual([
      ["ab\u00adcd\u00ad", 50],
      ["ef", 20],
    ]);
    expect(parts(45)).toEqual([
      ["ab\u00ad", 30],
      ["cd\u00adef", 40],
    ]);
    // It fits nowhere, so the word is broken as if there was no place for it
    expect(parts(25)).toEqual([
      ["ab\u00ad", 20],
      ["cd\u00ad", 20],
      ["ef", 20],
    ]);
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

  it("goes on with a line at least if there was no space on the page before", () => {
    // Whoever added pages until nothing was left never came to an end
    const lay = (content: TextContent, options: TextOptions) => {
      const errors: string[] = [];
      const pages: string[][] = [];
      let rest: TextContent | undefined = content;

      while (rest && pages.length < 20) {
        const page = layout(
          rest,
          { lineHeight: 1, ...options },
          { report: ({ message }) => errors.push(message) },
        );

        pages.push(page.lines.map(({ text }) => text));
        ({ rest } = page);
      }

      return { pages, errors };
    };
    const large: TextContent = ["a\nb\n", { text: "c\n", fontSize: 30 }, "d\ne\nf"];

    // One page can be low, because it is the end of one that has something else
    expect(lay("a\nb", { height: 5 })).toEqual({
      pages: [[], ["a"], ["b"]],
      errors: ["A height of 5 has no space for a line of the text"],
    });
    // No page is empty, because it is known before that the third line has no space on the next one
    expect(lay(large, { height: 24 })).toEqual({
      pages: [["a", "b"], ["c"], ["d", "e"], ["f"]],
      errors: ["A height of 24 has no space for a line of the text"],
    });
    expect(lay("a\nb", { maxLines: 0 })).toEqual({
      pages: [[], ["a"], ["b"]],
      errors: ["The maxLines of text cannot be 0"],
    });
    expect(lay([""], { height: 5 }).pages).toEqual([[], [""]]);
    // Nothing is wrong with these
    expect(lay("a\nb\nc", { height: 24 })).toEqual({ pages: [["a", "b"], ["c"]], errors: [] });
  });

  it("waits for the next page if only the end of this one is too low", () => {
    const { rest } = layout("a\nb", { height: 5 });

    expect(linesOf(rest!, { height: 50 })).toEqual(["a", "b"]);

    // This one had space for a line, which others have taken
    const next = layout("a\nb", { height: 15 });

    expect(linesOf(next.rest!, { height: 5 })).toEqual([]);
  });

  it("does not let missing letters pass", () => {
    expect(() => layout("abc ก ข ก", {}, { stopsAtMissing: true })).toThrow(
      "TestFont has no glyph for ก (U+0E01), ข (U+0E02). Add a font that has them",
    );
    expect(layout("ก", {}, { stopsAtMissing: false }).lines[0].fragments[0].glyphs[0].glyph).toBe(
      0,
    );
  });

  it("takes letters and accents that are apart together, as fonts have them", () => {
    const accents = getStandardFont("Helvetica");

    expect(layout("e\u0301", { font: accents }).lines[0].text).toBe("é");
  });

  it("adds space between letters, but not to accents on top of them", () => {
    expect(layout("abc", { letterSpacing: 2 }).width).toBe(36);

    const accents = loadFont(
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

    layOut("a", { font }, { plugins });
    layOut("a", { font, letterSpacing: 1, features: { tnum: true } }, { plugins });
    expect(seen).toEqual([undefined, undefined, false, true]);
  });

  it("gives an empty text the height of a line", () => {
    const { lines, height } = layout("", { lineHeight: 1.2 });

    expect(lines).toHaveLength(1);
    expect(height).toBeCloseTo(12);
  });

  it("refuses sizes that make no sense", () => {
    expect(() => layout("a", { fontSize: 0 })).toThrow("more than 0");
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
    const { width, lines } = layOut("ffi", { font, fontSize: 10 }, { plugins });

    expect(width).toBe(7);
    expect(lines[0].fragments[0].glyphs).toEqual([{ glyph: 2, text: "ffi", advance: 700 }]);
  });
});

describe("Text from right to left", () => {
  const CHARS = "אבגדהוabcdef()12.-… \u05b0";
  const twoWays = loadFont(
    makeTrueType([
      { name: ".notdef", width: 1000 },
      ...Array.from(CHARS, char => ({
        name: "glyph",
        chars: char,
        width: char === " " ? 500 : char === "\u05b0" ? 0 : 1000,
      })),
    ]),
  );
  const lay = (content: TextContent, options: TextOptions = {}) =>
    layOut(content, { font: twoWays, fontSize: 10, ...options });
  /** The glyphs of each line, from left to right */
  const seen = (content: TextContent, options: TextOptions = {}): string[] =>
    lay(content, options).lines.map(({ fragments }) =>
      fragments
        .flatMap(({ glyphs }) => glyphs)
        .map(({ glyph }) => CHARS[glyph - 1])
        .join(""),
    );

  it("is drawn from the last letter to the first", () => {
    expect(seen("אב גד")).toEqual(["דג בא"]);
    expect(lay("אב גד").lines[0].text).toBe("אב גד");
    // Words of other languages and numbers keep their direction
    expect(seen("אב cd 12 גד")).toEqual(["דג cd 12 בא"]);
    expect(seen("ab גד הו cd")).toEqual(["ab וה דג cd"]);
  });

  it("has brackets that open to the other side", () => {
    expect(seen("א (ב)")).toEqual(["(ב) א"]);
    expect(lay("א (ב)").lines[0].fragments[0].glyphs.map(({ text }) => text)).toEqual([
      ...[")", "ב", "(", " ", "א"],
    ]);
  });

  it("gets its direction from the first letter of each paragraph, or from the caller", () => {
    expect(seen("א.\na.\n1.")).toEqual([".א", "a.", "1."]);
    expect(seen("א.\na.\n1.", { direction: "rtl" })).toEqual([".א", ".a", ".1"]);
    expect(seen("א.\na.\n1.", { direction: "ltr" })).toEqual(["א.", "a.", "1."]);
  });

  it("begins on the right if it has a width", () => {
    const placesOf = (options: TextOptions) => lay("אב\nab", options).lines.map(({ x }) => x);

    expect(placesOf({ width: 100 })).toEqual([80, 0]);
    expect(placesOf({ width: 100, align: "left" })).toEqual([0, 0]);
    expect(placesOf({ width: 100, align: "center" })).toEqual([40, 40]);
    // Without a width, there is no right side
    expect(placesOf({})).toEqual([0, 0]);
  });

  it("wraps in the order that it is read", () => {
    const { lines } = lay("אב גד הו", { width: 50 });

    expect(lines.map(({ text }) => text.trim())).toEqual(["אב גד", "הו"]);
    expect(lines[0].fragments.map(({ text }) => text)).toEqual(["אב גד "]);
    expect(lines.map(({ x, width }) => [x, width])).toEqual([
      [5, 45],
      [30, 20],
    ]);
    // The space at the end is outside of the line, on the left
    expect(lines[0].fragments[0].x).toBe(-5);
    // In a text from left to right, it stays on the right
    expect(seen("ab אב גד", { width: 45 })).toEqual(["ab בא ", "דג"]);
  });

  it("has the hyphen of a divided word on the left", () => {
    expect(seen("אבג\u00adדהו", { width: 45 })).toEqual(["-גבא", "והד"]);
  });

  it("is justified", () => {
    const [line, last] = lay("אב גד הו", { width: 50, align: "justify" }).lines;

    expect([line.x, line.width]).toEqual([0, 50]);
    expect([last.x, last.width]).toEqual([30, 20]);
  });

  it("puts parts with their own look where they belong", () => {
    const [{ fragments }] = lay([
      "אב ",
      { text: "גד", color: "#f00" },
      " ",
      { text: "ab", underline: true },
    ]).lines;

    expect(fragments.map(({ text, x, direction }) => [text, x, direction])).toEqual([
      ["ab", 0, "ltr"],
      [" ", 20, "rtl"],
      ["גד", 25, "rtl"],
      ["אב ", 45, "rtl"],
    ]);
  });

  it("ends with dots on the left", () => {
    expect(seen("אב גד הו", { width: 50, maxLines: 1, ellipsis: true })).toEqual(["…ג בא"]);
    expect(seen("אב cd ef", { width: 50, maxLines: 1, ellipsis: true })).toEqual(["…c בא"]);
  });

  it("keeps its direction in what did not fit", () => {
    // Without the first word, it would go to the right
    const { rest } = lay("אב cd.", { width: 30, maxLines: 1 });

    expect(rest).toEqual([{ text: "\u200fcd." }]);
    expect(seen(rest!, { width: 30 })).toEqual([".cd"]);
    expect(lay("אב cd.", { width: 30, maxLines: 1, direction: "rtl" }).rest).toEqual([
      { text: "cd." },
    ]);
    expect(lay("ab גד.", { width: 30, maxLines: 1 }).rest).toEqual([{ text: "\u200eגד." }]);
    expect(lay("אב גד.", { width: 30, maxLines: 1 }).rest).toEqual([{ text: "גד." }]);
  });

  it("has the space between letters on their left, also with marks on them", () => {
    const [{ fragments, width }] = lay("א\u05b0ב", { letterSpacing: 2 }).lines;

    expect(width).toBe(24);
    expect(fragments[0].glyphs.map(({ text, x = 0, advance }) => [text, x, advance])).toEqual([
      ["ב", 200, 1200],
      ["\u05b0", 200, 0],
      ["א", 200, 1200],
    ]);
  });

  describe("with letters that are joined", () => {
    /** Tells what it was asked for, and has one glyph for each letter */
    const asked: string[] = [];
    let used: FontFeatures = {};
    const plugins = new PluginSet([
      {
        name: "test",
        script: /\p{Script=Arabic}/u,
        createShaper: () => ({
          shape(text, features, direction, { before, after }) {
            asked.push([before, text, after].join("|"));
            used = features;

            // A letter is narrow in the middle of a word
            const glyphs = Array.from(text, (char, i) => ({
              glyph: 1,
              text: char,
              advance: (i > 0 || before) && char !== " " ? 500 : 1000,
            }));

            return direction === "rtl" ? glyphs.reverse() : glyphs;
          },
        }),
      },
    ]);
    const join = (content: TextContent, options: TextOptions = {}) => {
      asked.length = 0;

      return layOut(content, { font: twoWays, fontSize: 10, ...options }, { plugins }).lines;
    };

    it("tells the plugin what is around a part of a word", () => {
      join([{ text: "سل", color: "#f00" }, "ام"]);
      expect(asked).toEqual(["|سل|ام", "سل|ام|"]);

      // Spaces keep words apart
      join(["سل ", "ام"]);
      expect(asked).toEqual(["|سل |", "|ام|"]);
    });

    it("measures a long word as it is seen", () => {
      // The first letter is 10 wide, and the others are 5
      expect(join("سلامسلام", { width: 25 }).map(({ text }) => text)).toEqual(["سلام", "سلام"]);
      expect(asked).toContain("سلام|سلام|");
    });

    it("does not put space between them", () => {
      expect(join("سلام", { letterSpacing: 3 })[0].width).toBe(25);
      // Pictures of several letters are only bad if there is space between the others
      expect(used).toEqual({});
    });

    it("can stand next to letters that need no plugin", () => {
      const [{ glyphs }] = join("سאב")[0].fragments;

      expect(glyphs.map(({ text }) => text)).toEqual(["ב", "א", "س"]);
    });
  });
});
