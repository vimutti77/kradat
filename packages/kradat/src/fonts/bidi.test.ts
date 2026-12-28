import { describe, expect, it } from "bun:test";

import { directionOf, levelsOf, mirrorOf, type TextDirection, visualOrder } from "./bidi";

const SIGNS: Record<string, string> = {
  LRM: "\u200e",
  RLM: "\u200f",
  LRE: "\u202a",
  RLE: "\u202b",
  PDF: "\u202c",
  LRO: "\u202d",
  RLO: "\u202e",
  LRI: "\u2066",
  RLI: "\u2067",
  FSI: "\u2068",
  PDI: "\u2069",
};

/** Hebrew or Arabic for capital letters, so that the order on the screen is the one in the code */
const letters = (text: string, first = 0x05d0): string =>
  text
    .replace(/<(\w+)>/g, (_, name: string) => SIGNS[name])
    .replace(/[A-Z]/g, letter => String.fromCharCode(first + letter.charCodeAt(0) - 65));

const ARABIC = 0x0628;

/** What a text looks like, from left to right. Signs without a look are left out */
function look(source: string, direction: TextDirection = "ltr", first?: number): string {
  const chars = source.match(/<\w+>|[^]/gu) ?? [];
  const text = chars.map(char => letters(char, first));
  const levels = levelsOf(text.join(""), direction);

  if (!levels) {
    return source;
  }

  let at = 0;
  const own = text.map(char => levels[(at += char.length) - char.length]);

  return visualOrder(own)
    .filter(place => chars[place].length < 3)
    .map(place => {
      const mirrored = own[place] % 2 ? mirrorOf(chars[place].codePointAt(0)!) : undefined;

      return mirrored === undefined ? chars[place] : String.fromCodePoint(mirrored);
    })
    .join("");
}

describe("Text in two directions", () => {
  it("has the examples of the standard", () => {
    expect(look("car means CAR.")).toBe("car means RAC.");
    expect(look("<RLI>car MEANS CAR.<PDI>")).toBe(".RAC SNAEM car");
    expect(look("he said “<RLI>car MEANS CAR<PDI>.” “<RLI>IT DOES<PDI>,” she agreed.")).toBe(
      "he said “RAC SNAEM car.” “SEOD TI,” she agreed.",
    );
    expect(look("DID YOU SAY ’<LRI>he said “<RLI>car MEANS CAR<PDI>”<PDI>‘?", "rtl")).toBe(
      "?‘he said “RAC SNAEM car”’ YAS UOY DID",
    );
  });

  it("goes the way of the paragraph where nothing else decides", () => {
    expect(look("one, TWO! three")).toBe("one, OWT! three");
    expect(look("one, TWO!", "ltr")).toBe("one, OWT!");
    expect(look("one, TWO!", "rtl")).toBe("!OWT ,one");
    expect(look("ONE two, three FOUR", "rtl")).toBe("RUOF two, three ENO");
  });

  it("does not need the rules if all of it goes to the right", () => {
    expect(levelsOf("Hello ไทย 日本 (1)", "ltr")).toBeUndefined();
    expect(levelsOf("", "rtl")).toEqual(new Uint8Array(0));
  });

  it("counts places in the string, also for characters that need two", () => {
    // A letter of Adlam, which goes to the left
    expect([...levelsOf("a\u{1e900}b", "ltr")!]).toEqual([0, 1, 1, 0]);
  });
});

describe("Numbers", () => {
  it("go to the right, with the signs that belong to them", () => {
    expect(look("PRICE 1,250.50 NOW", "rtl")).toBe("WON 1,250.50 ECIRP");
    expect(look("ON 28/12/2026, 10:30", "rtl")).toBe("10:30 ,28/12/2026 NO");
    expect(look("FROM 5-7 $20 15%", "rtl")).toBe("15% $20 5-7 MORF");
    // A space ends them
    expect(look("A 12 34", "rtl")).toBe("34 12 A");
  });

  it("have their percent sign and hyphens on the other side in Arabic", () => {
    expect(look("A 15%", "rtl", ARABIC)).toBe("%15 A");
    expect(look("A 5-7", "rtl", ARABIC)).toBe("7-5 A");
    expect(look("A 28/12/2026", "rtl", ARABIC)).toBe("28/12/2026 A");
    // Digits of Arabic, wherever they are
    expect(look("A \u0661\u066b\u0662", "rtl")).toBe("\u0661\u066b\u0662 A");
  });

  it("belong to a word before them", () => {
    expect(look("A inv-001 B", "rtl")).toBe("B inv-001 A");
    expect(look("A, 1 b", "rtl")).toBe("b 1 ,A");
  });
});

describe("Brackets", () => {
  it("open to the other side", () => {
    expect(look("ONE (TWO) [THREE]", "rtl")).toBe("[EERHT] (OWT) ENO");
    expect(mirrorOf(0x28)).toBe(0x29);
    expect(mirrorOf(0xab)).toBe(0xbb);
    expect(mirrorOf(0x2264)).toBe(0x2265);
    expect(mirrorOf(0x61)).toBeUndefined();
  });

  it("go the way of the paragraph if some of what is in them does", () => {
    expect(look("a (B c) D")).toBe("a (B c) D");
    expect(look("A (b C) d", "rtl")).toBe("d (C b) A");
  });

  it("go the way of what is in them only if it is so before them", () => {
    expect(look("A (B) c")).toBe("(B) A c");
    expect(look("a (B) C")).toBe("a (B) C");
    expect(look("a (b) C", "rtl")).toBe("C a (b)");
  });

  it("count only as pairs", () => {
    expect(look("A) B", "rtl")).toBe("B (A");
    expect(look("a (B] C")).toBe("a (C [B");
  });
});

describe("Marks and signs", () => {
  it("go along with their letter", () => {
    expect([...levelsOf(letters("aB\u05b0\u05bcc"), "ltr")!]).toEqual([0, 1, 1, 1, 0]);
  });

  it("change the direction of what is around them", () => {
    expect(look("A c++ B", "rtl")).toBe("B ++c A");
    expect(look("A c++<LRM> B", "rtl")).toBe("B c++ A");
    expect(look("a B! c")).toBe("a B! c");
    expect(look("a B!<RLM> c")).toBe("a !B c");
  });

  it("put text into other text", () => {
    expect(look("a <RLE>B, c<PDF> d")).toBe("a c ,B d");
    expect(look("a <RLO>bcd<PDF> e")).toBe("a dcb e");
    expect(look("A <LRO>BCD<PDF> E", "rtl")).toBe("E BCD A");
    // What is isolated finds its own direction, and does not change what is around it
    expect(look("a <FSI>B, c<PDI> d")).toBe("a c ,B d");
    expect(look("a <FSI>b, C<PDI> d")).toBe("a b, C d");
    expect(look("A <LRI>b<PDI>: 1", "rtl")).toBe("1 :b A");
  });

  it("are ignored where they are wrong or too many", () => {
    expect(look("a<PDF> <PDI>B c")).toBe("a B c");
    expect(look(`a ${"<RLE>".repeat(200)}B 1${"<PDF>".repeat(200)} c`)).toBe("a 1 B c");
    expect(look(`a ${"<LRI>".repeat(200)}B 1${"<PDI>".repeat(200)} c`)).toBe("a 1 B c");
  });
});

describe("The direction of a paragraph", () => {
  it("is that of its first letter", () => {
    expect(directionOf("12. Hello")).toBe("ltr");
    expect(directionOf(letters("12. HELLO hello"))).toBe("rtl");
    expect(directionOf(letters("hello HELLO"))).toBe("ltr");
    expect(directionOf("สวัสดี")).toBe("ltr");
    expect(directionOf("\u200f12")).toBe("rtl");
    expect(directionOf("12 (3)")).toBeUndefined();
    expect(directionOf("\u0661\u0662")).toBeUndefined();
  });

  it("does not depend on what is isolated", () => {
    expect(directionOf(letters("<LRI>abc<PDI> DEF"))).toBe("rtl");
    expect(directionOf(letters("<RLI>ABC<PDI> def"))).toBe("ltr");
    expect(directionOf(letters("<RLI>ABC def"))).toBeUndefined();
  });
});
