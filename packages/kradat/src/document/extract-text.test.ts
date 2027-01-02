import { bytesOf, makeTrueType } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { loadFont } from "../fonts/font";
import { drawText, layoutText } from "../graphics/draw-text";
import type { Point } from "../graphics/matrix";
import { type DictEntries, PdfDict, PdfName, PdfStream, type PdfValue } from "../syntax/values";
import { extractText, findText } from "../text/extract-text";
import { extractTextIn } from "../text/page-text";
import { createPdf } from "./create";
import { addLayer, updateLayer } from "./layers";
import { loadPdf } from "./load";
import type { PdfPage } from "./page";
import { addPage } from "./pages";
import { redact } from "./redact";
import { savePdf } from "./save";
import { updatePage } from "./update-page";

const name = (text: string): PdfName => PdfName.of(text);
const dict = (entries: DictEntries): PdfDict => new PdfDict(entries);
const stream = (content: string, entries: DictEntries = {}): PdfStream =>
  new PdfStream(dict(entries), bytesOf(content));

/** A font whose glyphs are all half as wide as high. The codes of its characters begin at 33 */
const fontOf = (chars: string, entries: DictEntries = {}): PdfDict =>
  dict({
    Subtype: name("Type1"),
    BaseFont: name("Half"),
    FirstChar: 33,
    Widths: Array.from(chars, () => 500),
    Encoding: dict({
      Differences: [
        33,
        ...Array.from(chars, char =>
          name(`uni${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`),
        ),
      ],
    }),
    ...entries,
  });

const LETTERS = "abcdefghijklmnopqrstuvwxyz ABCDEFGHIJKLMNOPQRSTUVWXYZ-.0123456789";

/** An operator that shows text in the font for some characters */
const show = (text: string, chars = LETTERS): string =>
  `<${Array.from(text, char => (33 + chars.indexOf(char)).toString(16)).join("")}> Tj`;

/** Text at a place, with letters that are 5 wide and lines that are 10 high */
const at = (x: number, y: number, text: string, chars = LETTERS): string =>
  `1 0 0 1 ${x} ${y} Tm ${show(text, chars)}`;

interface PageOptions {
  font?: PdfDict;
  resources?: DictEntries;
  size?: { width: number; height: number };
}

/** A page of 300 by 200 with some text operators. Their y goes up from the bottom */
function pageOf(content: string, options: PageOptions = {}): PdfPage {
  const { font = fontOf(LETTERS), resources, size = { width: 300, height: 200 } } = options;
  const page = addPage(createPdf(), { size });

  page.dict.set("Resources", dict({ Font: dict({ F: font }), ...resources }));
  page.dict.set("Contents", stream(content));

  return page;
}

const textOf = (content: string, options?: PageOptions): string =>
  extractText(pageOf(`BT /F 10 Tf ${content} ET`, options)).text;

const rounded = (points: readonly Point[]): number[][] =>
  points.map(({ x, y }) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);

describe("words", () => {
  it("are apart if there is a gap between them", () => {
    expect(textOf(`${at(10, 100, "one")} ${at(27.5, 100, "two")}`)).toBe("one two");
    expect(textOf(`${at(10, 100, "one")} ${at(26, 100, "two")}`)).toBe("onetwo");
  });

  it("stay whole with small steps between their letters", () => {
    expect(textOf("1 0 0 1 10 100 Tm [<21> 60 <22> -50 <23>] TJ")).toBe("abc");
    expect(textOf("1 0 0 1 10 100 Tm [<21> 60 <22> -250 <23>] TJ")).toBe("ab c");
  });

  it("stay whole in titles with wide letters", () => {
    expect(textOf(`3 Tc ${at(10, 100, "notes on this")}`)).toBe("notes on this");
    expect(textOf(`3 Tc ${at(10, 100, "notes")} 6 0 Td ${show("x")}`)).not.toBe("n o t e s");
    // Without any space on the page, all could be words of one letter
    expect(textOf(`3 Tc ${at(10, 100, "no")}`)).toBe("n o");
  });

  // All gaps but one are the same here, so the words were taken for a title: "AorB"
  it("are apart if only some letters have a gap between them", () => {
    const page = (words: string[]) =>
      `${at(10, 130, "text with a few spaces")} 1 0 0 1 10 100 Tm [${words
        .map(word => show(word).replace(" Tj", ""))
        .join(" -300 ")}] TJ`;
    const read = (...words: string[]) => textOf(page(words)).split("\n")[1];

    expect(read("A", "or", "B")).toBe("A or B");
    expect(read("5", "x", "10")).toBe("5 x 10");
    expect(read("T", "I", "T", "L", "E")).toBe("TITLE");
  });

  // Their larger gaps counted as if they showed that these are no titles: "T O D O"
  it("stay whole in titles with wide letters and short words", () => {
    const page = (title: string) =>
      `${at(10, 130, "text with a few spaces")} 3 Tc 1 0 0 1 10 100 Tm [${title
        .split(" ")
        .map(word => show(word).replace(" Tj", ""))
        .join(" -400 ")}] TJ`;

    for (const title of ["DAY 1", "TO DO", "HOW TO DO IT", "TABLE OF CONTENTS"]) {
      expect(textOf(page(title)).split("\n")[1]).toBe(title);
    }
  });

  // Fonts put some letters closer to each other. One such gap counted as if it showed that all others are spaces:
  // "To t a l". So findText() found nothing, and redact() left the word in the file
  it("stay whole in titles with wide letters and kerning", () => {
    const page = (title: string) =>
      `${at(10, 130, "text with a few spaces")} 2.1 Tc 1 0 0 1 10 100 Tm [${title
        .split("|")
        .map(part => show(part).replace(" Tj", ""))
        .join(" 111 ")}] TJ`;

    for (const title of ["T|otal", "T|oday", "V|ALUE", "W|A|TER BILL"]) {
      expect(textOf(page(title)).split("\n")[1]).toBe(title.replaceAll("|", ""));
    }
  });

  it("move on by the space for words only at a space", () => {
    const page = pageOf("BT /F 10 Tf 20 Tw 1 0 0 1 10 100 Tm (a b) Tj ET", {
      font: dict({ Subtype: name("Type1"), BaseFont: name("Courier") }),
    });
    const [{ text, spans }] = extractText(page).lines;

    expect(text).toBe("a b");
    expect(rounded(spans[0].quad)[1][0]).toBe(10 + 3 * 6 + 20);
  });

  it("are read once if they are drawn twice", () => {
    // To make them bold: each letter, or all of them
    expect(textOf(`${at(10, 100, "a")} ${at(10.3, 100, "a")} ${at(15, 100, "b")}`)).toBe("ab");
    expect(textOf(`${at(10, 100, "word")} ${at(10.4, 100.4, "word")}`)).toBe("word");
    expect(textOf(at(10, 100, "aa"))).toBe("aa");
  });

  it("are read once wherever they are, and however large", () => {
    const twice = (scale: number, y: number, up: number, right = 0) =>
      textOf(
        `${scale} 0 0 ${scale} 20 ${y} Tm ${show("ab")}
        ${scale} 0 0 ${scale} ${20 + right} ${y + up} Tm ${show("ab")}`,
      );

    for (let y = 100; y < 112; y += 0.5) {
      expect(twice(1, y, 1.4)).toBe("ab");
      expect(twice(1, y, -1.4, -1.4)).toBe("ab");
      expect(twice(8, y, 11, -11)).toBe("ab");
    }

    expect(twice(1, 100, 20)).toBe("ab\nab");
    // Here, the squares that the page is divided into have numbers that cannot be counted up
    expect(twice(1, 1e30, 0)).toBe("ab");
  });

  it("keep double letters that are squeezed together", () => {
    expect(textOf(`1 Tz -0.02 Tc ${at(10, 100, "common")}`)).toBe("common");
  });

  it("are read in order if their letters are placed from the last one to the first", () => {
    const letters = Array.from("word", (char, i) => at(100 - i * 5, 100, char)).join(" ");

    expect(textOf(letters)).toBe("word");
  });

  it("get letters that are drawn later", () => {
    const gaps = `1 0 0 1 10 100 Tm [<26> -500 <2e29> -500 <28>] TJ`;

    expect(textOf(gaps)).toBe("f ni h");
    expect(textOf(`${gaps} ${at(15, 100, "i")} ${at(30, 100, "s")}`)).toBe("finish");
    expect(textOf(`${at(10, 100, "sh")} ${at(25, 100, "w")} ${at(20, 100, "o")}`)).toBe("show");
  });

  it("can follow a curve", () => {
    const letters = Array.from("around", (char, i) => {
      const [angle, radius] = [(i * 8 * Math.PI) / 180, 36];
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];

      return `${cos} ${-sin} ${sin} ${cos} ${100 + radius * sin} ${100 + radius * cos} Tm ${show(char)}`;
    });

    expect(textOf(letters.join(" "))).toBe("around");
  });
});

describe("lines", () => {
  it("are read from the top, wherever they are in the content", () => {
    expect(textOf(`${at(10, 50, "last")} ${at(10, 100, "first")} ${at(10, 75, "second")}`)).toBe(
      "first\nsecond\nlast",
    );
  });

  it("include raised and lowered text", () => {
    const raised = `/F 6 Tf ${at(35, 104, "2")} /F 10 Tf ${at(38, 100, " more")}`;

    expect(textOf(`${at(10, 100, "metre")} ${raised}`)).toBe("metre2 more");
  });

  it("include text above and below", () => {
    const content = `${at(10, 100, "x")} /F 6 Tf ${at(15, 104, "2")} ${at(15, 97, "0")} /F 10 Tf ${at(20, 100, "yz")}`;

    expect(textOf(content).split("\n")).toHaveLength(1);
  });

  it("are not mixed up beside a large letter", () => {
    const lines = [100, 90, 80].map((y, i) => at(60, y, `line ${i}`)).join(" ");

    expect(
      textOf(`${lines} /F 40 Tf ${at(10, 82, "9")}`)
        .split("\n")
        .toSorted(),
    ).toEqual(["9 line 2", "line 0", "line 1"]);
  });

  it("have the cells of a table side by side, with a span for each", () => {
    const rows = [
      ["Rice", "2", "50.00"],
      ["Noodles", "10", "400.00"],
      ["Water", "1", "7.00"],
      ["Total", "13", "457.00"],
    ];
    const content = rows.map(([a, b, c], i) =>
      [at(10, 100 - i * 12, a), at(120, 100 - i * 12, b), at(200, 100 - i * 12, c)].join(" "),
    );
    const { lines } = extractText(pageOf(`BT /F 10 Tf ${content.join(" ")} ET`));

    expect(lines.map(({ text }) => text)).toEqual(rows.map(row => row.join(" ")));
    expect(lines[1].spans.map(({ text }) => text)).toEqual(rows[1]);
  });

  it("are read column by column", () => {
    const left = ["the text on this side", "goes on and on until", "it is at the bottom"];
    const right = ["and then it starts at", "the top of the other", "side to go on there"];
    const lines = left.flatMap((text, i) => [
      at(10, 100 - i * 12, text),
      at(150, 100 - i * 12, right[i]),
    ]);

    expect(textOf(`${at(100, 130, "Title")} ${lines.join(" ")}`).split("\n")).toEqual([
      "Title",
      ...left,
      ...right,
    ]);
  });

  // The wide spaces looked like those between the cells of a table
  it("are read column by column if their words are far apart", () => {
    const left = ["words  that fill all", "of the  line and go", "on  below in the next"];
    const right = ["side  that goes on too", "with  some more words", "until the  end of it"];
    const wide = (x: number, y: number, text: string) => {
      const [first, second] = text.split("  ");

      return `${at(x, y, first)} ${at(x + first.length * 5 + 14, y, second)}`;
    };
    const content = [left, right].flatMap((lines, column) =>
      lines.map((text, i) => wide(10 + column * 150, 100 - i * 12, text)),
    );

    expect(textOf(content.join(" ")).split("\n")).toEqual(
      [...left, ...right].map(text => text.replace("  ", " ")),
    );
  });

  // Two of the columns together were taken for one with justified lines, because it was written before the others
  it("are read row by row in a table that was written column by column", () => {
    const rows = [
      ["report south", "name delivery", "report delivery", "report order"],
      ["price river", "reading open", "terms open", "paid price"],
      ["open invoice", "terms month", "bill number", "water office"],
      ["country water", "office name", "price month", "road street"],
      ["office open", "report number", "account due", "order meter"],
    ];
    const content = [0, 1, 2, 3].flatMap(column =>
      rows.map((row, i) => at(10 + column * 105, 150 - i * 18, row[column])),
    );
    const { text } = extractText(
      pageOf(`BT /F 10 Tf ${content.join(" ")} ET`, { size: { width: 450, height: 200 } }),
    );

    expect(text.split("\n")).toEqual(rows.map(row => row.join(" ")));
  });

  // Text that fills its cell leaves no wide gap, and rows can end with empty cells. Half of the columns were read first
  it("are read row by row in a table that was written column by column with full and empty cells", () => {
    const rows = [
      ["report department month", "address", "paid report street numb", "city telephone"],
      ["name", "bill country address re", "number country meter", "order north telephone p"],
      [
        "reading department",
        "delivery paid bill addr",
        "bill month street",
        "account country paid",
      ],
      [
        "invoice terms open cont",
        "river number address",
        "account terms",
        "north country open mete",
      ],
      ["paid office", "account department pric", "month due paid number", ""],
    ];
    const content = [0, 1, 2, 3].flatMap(column =>
      rows.map((row, i) => at(10 + column * 123, 150 - i * 15, row[column])),
    );
    const { text } = extractText(
      pageOf(`BT /F 10 Tf ${content.join(" ")} ET`, { size: { width: 520, height: 200 } }),
    );

    expect(text.split("\n")).toEqual(rows.map(row => row.join(" ").trim()));
  });

  it("are read column by column if they are short, but not beside each other", () => {
    const left = ["Office", "02 111", "Bangkok", "Home"].map((text, i) =>
      at(10, 100 - i * 12, text),
    );
    const right = ["Shop", "02 222", "Phuket", "None"].map((text, i) => at(150, 94 - i * 12, text));

    expect(textOf([...left, ...right].join(" "))).toBe(
      "Office\n02 111\nBangkok\nHome\nShop\n02 222\nPhuket\nNone",
    );
  });

  describe("in three columns", () => {
    const columns = [
      ["the text on this side", "goes on and on until", "it is at the bottom"],
      ["and then it starts at", "the top of the other", "side to go on there"],
      ["until this one is full", "and there is no more", "of it on this page"],
    ];
    const rows = [0, 1, 2].map(i => columns.map(lines => lines[i]));
    const content = rows.flatMap((row, i) =>
      row.map((text, column) => at(10 + column * 140, 100 - i * 12, text)),
    );
    const page = pageOf(`BT /F 10 Tf ${content.join(" ")} ET`, {
      size: { width: 450, height: 200 },
    });
    const byColumn = columns.flat().join("\n");
    const byRow = rows.map(row => row.join(" ")).join("\n");

    it("are read row by row if nobody wants columns", () => {
      expect(extractText(page).text).toBe(byColumn);
      expect(extractText(page, { detectColumns: true }).text).toBe(byColumn);
      expect(extractText(page, { detectColumns: false }).text).toBe(byRow);
    });
  });

  it("end without spaces", () => {
    const [line] = extractText(pageOf(`BT /F 10 Tf ${at(10, 100, "  word  ")} ET`)).lines;

    expect(line.text).toBe("word");
    expect(rounded(line.quad)[0][0]).toBe(20);
    expect(rounded(line.quad)[1][0]).toBe(40);
  });
});

describe("positions", () => {
  it("count from the top left corner, with the height of the font", () => {
    const font = fontOf(LETTERS, { FontDescriptor: dict({ Ascent: 900, Descent: -300 }) });
    const [line] = extractText(pageOf(`BT /F 10 Tf ${at(10, 100, "word")} ET`, { font })).lines;

    expect(rounded(line.quad)).toEqual([
      [10, 91],
      [30, 91],
      [30, 103],
      [10, 103],
    ]);
    expect(line.box).toEqual({ x: 10, y: 91, width: 20, height: 12 });
    expect(line.spans).toHaveLength(1);
    expect(line.spans[0].fontName).toBe("Half");
    expect(line.spans[0].fontSize).toBe(10);
    expect(line.spans[0].text).toBe("word");
  });

  it("have what was drawn a moment ago", () => {
    const pdf = createPdf();
    const page = addPage(pdf);

    drawText(page, { text: "one", x: 10, y: 10 });
    expect(extractText(page).text).toBe("one");
    drawText(page, { text: "two", x: 10, y: 40 });
    expect(extractText(page).text).toBe("one\ntwo");
  });

  it("follow the text at any angle", () => {
    const page = pageOf(`BT /F 10 Tf 0 1 -1 0 50 20 Tm ${show("up")} ET`);
    const [{ text, quad }] = extractText(page).lines;

    expect(text).toBe("up");
    // The top left corner of the text is at the bottom left on the page
    expect(rounded(quad)[0][1]).toBe(180);
    expect(rounded(quad)[1][1]).toBe(170);
    expect(quad[0].x).toBeLessThan(50);
    expect(quad[3].x).toBeGreaterThan(50);
  });

  it("follow the rotation and the cropping of the page", () => {
    const page = pageOf(`BT /F 10 Tf ${at(10, 100, "word")} ${at(10, 180, "outside")} ET`);

    updatePage(page, { cropBox: { x: 5, y: 50, width: 200, height: 100 } });
    expect(extractText(page).text).toBe("word");
    expect(extractText(page).lines[0].box.x).toBe(5);
    updatePage(page, { rotation: 90 });
    expect(rounded([extractText(page).lines[0].quad[0]])[0][1]).toBe(5);
  });

  it("divide a line where the font or the size changes", () => {
    const content = `BT /F 10 Tf ${at(10, 100, "one ")} /F 12 Tf ${show("two")} ET`;
    const [{ text, spans }] = extractText(pageOf(content)).lines;

    expect(text).toBe("one two");
    expect(spans.map(span => [span.text, span.fontSize])).toEqual([
      ["one ", 10],
      ["two", 12],
    ]);
  });

  it("know vertical text", () => {
    const chars = "日本語";
    const font = dict({
      Subtype: name("Type0"),
      Encoding: name("UniJIS-UTF16-V"),
      DescendantFonts: [dict({ Subtype: name("CIDFontType0"), BaseFont: name("Mincho") })],
    });
    const hex = Array.from(chars, char => char.charCodeAt(0).toString(16)).join("");
    const content = `BT /F 10 Tf 1 0 0 1 100 150 Tm <${hex}> Tj 1 0 0 1 80 150 Tm <${hex}> Tj ET`;
    const [first, second] = extractText(pageOf(content, { font })).lines;

    // The first column is the one on the right
    expect([first.text, second.text]).toEqual([chars, chars]);
    expect(first.box).toEqual({ x: 95, y: 50, width: 10, height: 30 });
    expect(second.box.x).toBe(75);
  });
});

describe("from right to left", () => {
  const ARABIC = "\u0628\u064a\u062a \u0648\u0627\u062d\u062f(-)AB12%\u064b";

  /** Text as it is seen on the page, from left to right */
  const read = (...parts: Array<[x: number, text: string]>): string =>
    textOf(parts.map(([x, text]) => at(x, 100, text, ARABIC)).join(" "), { font: fontOf(ARABIC) });

  it("is turned around", () => {
    expect(read([10, "\u062a\u064a\u0628"])).toBe("\u0628\u064a\u062a");
    expect(read([10, "\u062f\u062d \u062a\u064a\u0628"])).toBe("\u0628\u064a\u062a \u062d\u062f");
  });

  it("keeps numbers and other text in it", () => {
    expect(read([10, "12% \u062a\u064a\u0628"])).toBe("\u0628\u064a\u062a 12%");
    expect(read([10, "\u062f\u062d AB \u062a\u064a\u0628"])).toBe(
      "\u0628\u064a\u062a AB \u062d\u062f",
    );
    expect(read([10, "AAAA \u062a\u064a\u0628 BB"])).toBe("AAAA \u0628\u064a\u062a BB");
  });

  it("has signs behind their letter", () => {
    expect(read([10, "\u062a\u0628\u064b"])).toBe("\u0628\u064b\u062a");
  });

  it("has brackets that open before they close", () => {
    // By what they look like, and by what they are
    expect(read([10, "(\u062a\u064a\u0628)"])).toBe("(\u0628\u064a\u062a)");
    expect(read([10, ")\u062a\u064a\u0628("])).toBe("(\u0628\u064a\u062a)");
  });

  it("has its own order in each cell of a table", () => {
    expect(read([10, "AAAA"], [100, "12 \u062a\u064a\u0628"])).toBe("AAAA \u0628\u064a\u062a 12");
  });

  // Brackets were turned around without a look at the numbers next to them, and signs in the
  // middle of numbers divided them
  it("keeps numbers and the words that they belong to", () => {
    const chars = "אבגדה INV-0123456789/.,:()%";
    const words = (seen: string) => textOf(at(10, 100, seen, chars), { font: fontOf(chars) });

    expect(words("28/12/2026 בא INV-001 דג")).toBe("גד INV-001 אב 28/12/2026");
    expect(words("בא (INV גד) 1,250.50 :הה")).toBe("הה: 1,250.50 (דג INV) אב");
    expect(words(")12( ,3.5 בא")).toBe("אב 3.5, (12)");
  });

  it("has decimal signs and dates of Arabic where they belong", () => {
    const chars = "\u0628\u062a \u0661\u0662\u0663\u066b-0123456789%,.";
    const words = (seen: string) => textOf(at(10, 100, seen, chars), { font: fontOf(chars) });

    expect(words("\u0661\u0662\u066b\u0663 \u062a\u0628")).toBe(
      "\u0628\u062a \u0661\u0662\u066b\u0663",
    );
    // Hyphens divide the numbers, so the day comes first
    expect(words("2017-12-25 \u062a\u0628")).toBe("\u0628\u062a 25-12-2017");
    // By the rules, and as other programs do it
    expect(words("%12 \u062a\u0628")).toBe("\u0628\u062a 12%");
    expect(words("1,250.5% \u062a\u0628")).toBe("\u0628\u062a 1,250.5%");
    expect(words("12% \u062a\u0628")).toBe("\u0628\u062a 12%");
  });

  // Lines on a page with more Hebrew were always read from the right
  it("has the direction in which its signs make sense", () => {
    const chars = "אבגדהוABCabc !,.";
    const words = (seen: string) => textOf(at(10, 100, seen, chars), { font: fontOf(chars) });

    expect(words("Abc דגבא, abc והדג!")).toBe("Abc אבגד, abc גדהו!");
    expect(words("!Abc דגבא ,abc והדג")).toBe("גדהו abc, אבגד Abc!");
  });

  // Each of them was read as a text that looks different
  it("is what looks like the line, with all brackets and numbers", () => {
    const chars = "אבגדabcd 0123456789.,:()%";
    const words = (seen: string) => textOf(at(10, 100, seen, chars), { font: fontOf(chars) });

    // The only bracket closes something, though nothing is open. It has its own character here
    expect(words("דג בא )2")).toBe("2) אב גד");
    // Other files have the character that the bracket looks like
    expect(words("דג בא (2")).toBe("2) אב גד");
    expect(words("a(b) (גבא)")).toBe("(אבג) a(b)");
    // The number belongs to the Hebrew before it
    expect(words("ab 12 cd 17% :בא")).toBe("ab 12 cd אב: 17%");
    // How deep the brackets are depends on what they are around
    expect(words("ab (cd) )ab( :בא")).toBe("אב: (ab) ab (cd)");
  });

  // They were read as ")12(", as if it was text from left to right
  it("has numbers in brackets that are a line or a cell of their own", () => {
    const chars = "אבגדAB 012,.()[]";
    const lines = (...texts: string[]) =>
      textOf(texts.map((text, i) => at(10, 100 - i * 12, text, chars)).join(" "), {
        font: fontOf(chars),
      }).split("\n");

    expect(lines("דג בא", ")12.00(")).toEqual(["אב גד", "(12.00)"]);
    expect(lines("דג בא", "(12.00)")).toEqual(["אב גד", "(12.00)"]);
    expect(lines("דג בא", ")AB(")).toEqual(["אב גד", "(AB)"]);
    // A bracket without its other one can be right
    expect(lines("דג בא", "1)")).toEqual(["אב גד", "1)"]);
    // Intervals of numbers are written like that where nothing goes to the left
    expect(lines("AB AB", "]0,1[")).toEqual(["AB AB", "]0,1["]);
  });

  // One Hebrew word on the page was enough to turn them around: "AB (20 )10"
  it("does not have lines from left to right with a bracket of the line before", () => {
    const chars = "אבגדAB 012,.()[]-";
    const lines = ["AB AB AB (0,", "10) AB AB (20", "10) - (2", "אב"];
    const content = lines.map((text, i) =>
      at(10, 100 - i * 12, i < 3 ? text : Array.from(text).reverse().join(""), chars),
    );

    expect(textOf(content.join(" "), { font: fontOf(chars) }).split("\n")).toEqual(lines);
  });

  // The bracket on the left looked as if it stood behind "(AB)", and not at the end of the Hebrew
  it("has brackets around its last word in text from left to right", () => {
    const chars = "אבגדAB ()";
    const words = (seen: string) => textOf(at(10, 100, seen, chars), { font: fontOf(chars) });

    expect(words("(AB) )דג( בא AB AB")).toBe("(AB) אב (גד) AB AB");
  });

  it("goes the way of the page if both make sense", () => {
    const chars = "אבגדabcd ,";
    const read = (...lines: string[]) =>
      textOf(lines.map((line, i) => at(10, 100 - i * 12, line, chars)).join(" "), {
        font: fontOf(chars),
      }).split("\n")[0];

    expect(read("ab בא", "abcd abcd")).toBe("ab אב");
    expect(read("ab בא", "דגבא דגבא")).toBe("אב ab");
    // The comma would be in front of a word the other way
    expect(read("ab דג, cd בא", "דגבא דגבא")).toBe("ab גד, cd אב");
  });

  it("has its first column on the right", () => {
    const chars = "אבגד ab";
    const row = `${at(10, 100, "דג", chars)} ${at(80, 100, "בא", chars)}`;
    const read = (more: string) =>
      textOf(`${row} ${at(10, 88, more, chars)}`, { font: fontOf(chars) }).replace(/\s+/g, " ");

    expect(read("אב אב אב אב אב")).toBe("אב גד בא בא בא בא בא");
    expect(read("ab ab ab ab ab ab")).toBe("גד אב ab ab ab ab ab ab");
  });

  // They went to the letter on the other side, because most programs write from left to right
  it("has signs that are written before their letter", () => {
    const chars = "אבגד \u05b0\u05b8";
    const widths = Array.from(chars, char => (/\p{M}/u.test(char) ? 0 : 500));
    const font = fontOf(chars, { Widths: widths });
    /** Letters with their signs, from left to right. The signs begin in the middle of the letter */
    const before = "\u05b0ב\u05b8א ד";
    const moved = Array.from(before, char =>
      /\p{M}/u.test(char)
        ? `-250 ${show(char, chars).slice(0, -3)} 250`
        : show(char, chars).slice(0, -3),
    ).join(" ");

    expect(textOf(`1 0 0 1 10 100 Tm [${moved}] TJ`, { font })).toBe("ד א\u05b8ב\u05b0");
  });

  it("finds out from all signs of a font on which side their letters are", () => {
    const chars = "אבגד\u05b0\u05b8";
    const widths = Array.from(chars, char => (/\p{M}/u.test(char) ? 0 : 500));
    const font = fontOf(chars, { Widths: widths });

    // They start where one letter ends and the next one begins
    expect(textOf(at(10, 100, "ג\u05b0ב\u05b8א", chars), { font })).toBe("א\u05b8ב\u05b0ג");
    // Behind the last one, there is none
    expect(textOf(at(10, 100, "ג\u05b0ב\u05b8א\u05b0", chars), { font })).toBe(
      "א\u05b0ב\u05b8ג\u05b0",
    );
  });

  // They made spaces inside words
  it("has signs that take space, or that end in the middle of their letter", () => {
    const chars = "אבגד\u05b0\u05b8";
    const wide = fontOf(chars, { Widths: Array.from(chars, c => (/\p{M}/u.test(c) ? 300 : 500)) });
    const narrow = fontOf(chars, { Widths: Array.from(chars, c => (/\p{M}/u.test(c) ? 0 : 500)) });
    const codeOf = (text: string) => show(text, chars).slice(0, -3);

    expect(textOf(at(10, 100, "ב\u05b0א", chars), { font: wide })).toBe("א\u05b0ב");
    // Also between parts that are drawn one by one
    expect(
      textOf(`${at(15, 100, "\u05b0א", chars)} ${at(10, 100, "ב", chars)}`, { font: wide }),
    ).toBe("א\u05b0ב");
    expect(
      textOf(
        `${at(15, 100, "א", chars)} 1 0 0 1 10 100 Tm [${codeOf("ב")} 250 ${codeOf("\u05b0")}] TJ`,
        { font: narrow },
      ),
    ).toBe("אב\u05b0");
  });

  // They looked like a word that is written backwards
  it("has signs between its words that are placed one by one", () => {
    const chars = "אבגד $()";
    const glyphs = Array.from("(דג) $ (בא)").reverse();

    expect(
      textOf(glyphs.map((char, i) => at(100 - i * 5, 100, char, chars)).join(" "), {
        font: fontOf(chars),
      }),
    ).toBe("(אב) $ (גד)");
  });

  describe("with a text that the file has for it", () => {
    const chars = "אבגד \u05b0\u05b8ab";
    const widths = Array.from(chars, char => (/\p{M}/u.test(char) ? 0 : 500));
    const font = fontOf(chars, { Widths: widths });
    const marked = (text: string, content: string) => {
      const hex = Array.from(text, char => char.charCodeAt(0).toString(16).padStart(4, "0"));

      return `/Span <</ActualText <feff${hex.join("")}>>> BDC ${content} EMC`;
    };

    // It was turned around once more
    it("has the letters in the order of that text", () => {
      expect(textOf(`1 0 0 1 10 100 Tm ${marked("אבג", show("aba", chars))}`, { font })).toBe(
        "אבג",
      );
      expect(textOf(`1 0 0 1 10 100 Tm ${marked("אבג ab", show("abaabb", chars))}`, { font })).toBe(
        "אבג ab",
      );
    });

    it("has the places of the letters", () => {
      const uneven = fontOf(chars, { Widths: Array.from(chars, c => (c === "א" ? 1000 : 500)) });
      const page = pageOf(`BT /F 10 Tf 1 0 0 1 10 100 Tm ${marked("אב", show("בא", chars))} ET`, {
        font: uneven,
      });
      const [{ quads }] = findText(page, "א");

      expect(rounded(quads[0]).map(([x]) => x)).toEqual([15, 25, 25, 15]);
    });

    // Its place is not needed to find out what it belongs to
    it("has signs on the letter that this text says", () => {
      // At the edge between two letters, and it is the last one of the word
      const glyphs = `1 0 0 1 15 100 Tm ${show("\u05b0", chars)} ${at(10, 100, "ב", chars)} ${at(15, 100, "א", chars)}`;

      expect(textOf(marked("אב\u05b0", glyphs), { font })).toBe("אב\u05b0");
      // Here, the glyphs say something else
      expect(textOf(`1 0 0 1 10 100 Tm ${marked("א\u05b0ב", show("ab", chars))}`, { font })).toBe(
        "א\u05b0ב",
      );
    });

    // Chrome writes a letter with its signs like this, and the signs first
    it("keeps signs with their letter, without spaces around them", () => {
      const letter = (text: string, sign: string, x: number) =>
        `1 0 0 1 ${x + 2} 103 Tm ${marked(text + sign, `${show(sign, chars)} 1 0 0 1 ${x} 100 Tm ${show(text, chars)}`)}`;

      expect(
        textOf(
          [letter("ג", "\u05b8", 10), at(15, 100, "ב", chars), letter("א", "\u05b0", 20)].join(" "),
          { font },
        ),
      ).toBe("א\u05b0בג\u05b8");
      // Where the glyphs say something else
      expect(
        textOf(
          [
            `1 0 0 1 14 103 Tm ${marked("ג\u05b8", `${show("\u05b0", chars)} 1 0 0 1 10 100 Tm ${show("a", chars)}`)}`,
            at(15, 100, "בא", chars),
          ].join(" "),
          { font },
        ),
      ).toBe("אבג\u05b8");
    });
  });

  it("is one word if there is space between all letters, also with signs on them", () => {
    const chars = "אבגד \u05b0";
    const widths = Array.from(chars, char => (char === "\u05b0" ? 0 : 500));
    const font = fontOf(chars, { Widths: widths });

    expect(textOf(`3 Tc ${at(10, 100, "ד\u05b0ג\u05b0ב\u05b0א א", chars)}`, { font })).toBe(
      "א א\u05b0ב\u05b0ג\u05b0ד",
    );
  });

  it("has the letters that people type", () => {
    // Isolated beh, and lam with alef in one glyph
    const forms = "\ufe8f\ufefb";

    expect(textOf(at(10, 100, "\ufefb\ufe8f", forms), { font: fontOf(forms) })).toBe(
      "\u0628\u0644\u0627",
    );
  });
});

describe("signs that are drawn over others", () => {
  const CHARS = "abcReEijnxı©´¨ˆ¸ `\u0338=∈↦↪↩→←";
  const read = (...parts: Array<[x: number, text: string, y?: number]>) =>
    textOf(parts.map(([x, text, y = 100]) => at(x, y, text, CHARS)).join(" "), {
      font: fontOf(CHARS, {
        Widths: Array.from(CHARS, char => (char === "\u0338" || char === "↦" ? 0 : 500)),
      }),
    });

  // TeX does this. "Naïve" was read as "na¨ıve"
  it("are accents of letters", () => {
    expect(read([10, "na"], [20.3, "¨"], [20, "ıce"])).toBe("naïce");
    // Higher on a capital letter
    expect(read([10, "E"], [10.5, "´", 102], [15, "xce"])).toBe("Éxce");
    // The letter can come first
    expect(read([10, "c"], [10, "¸"], [15, "a"])).toBe("ça");
    // Not every letter has a character with its accent
    expect(read([10, "ˆ"], [10, "x"], [15, "a"])).toBe("x\u0302a");
    expect(read([10, "ˆ"], [10, "j"], [15, "a"])).toBe("ĵa");
  });

  it("are circles around a letter", () => {
    // "Copyright c© 2009" is at the beginning of many papers
    expect(read([10, "a "], [20, "c"], [19.5, "©"], [25, " b"])).toBe("a © b");
    expect(read([10, "R"], [10, "©"])).toBe("®");
    expect(read([10, "c©"])).toBe("c©");
  });

  it("are signs of their own beside a letter", () => {
    expect(read([10, "`ab`c"])).toBe("`ab`c");
    expect(read([10, "a¨b"])).toBe("a¨b");
    expect(read([10, "´"], [10, "a", 90])).toBe("´\na");
    expect(read([10, "´"], [10, "="])).toBe("´=");
  });

  it("are strokes and parts of arrows", () => {
    expect(read([10, "a"], [20, "\u0338"], [20, "="], [30, "b"])).toBe("a ≠ b");
    expect(read([10, "a"], [20, "\u0338"], [20, "∈"], [30, "b"])).toBe("a ∉ b");
    expect(read([10, "a"], [20, "↦"], [20, "→"], [30, "b"])).toBe("a ↦ b");
    expect(read([10, "a"], [20, "↪→"], [35, "b"])).toBe("a ↪ b");
    expect(read([10, "a"], [20, "←↩"], [35, "b"])).toBe("a ↩ b");
    expect(read([10, "a"], [20, "←→"], [35, "b"])).toBe("a ←→ b");
  });
});

describe("Thai", () => {
  const THAI = "กขปผนำาํู้่ ";

  it("has the vowel am in one part, and its tone mark before it", () => {
    for (const text of ["\u0e19\u0e4d\u0e49\u0e32", "\u0e19\u0e49\u0e4d\u0e32", "น้ำ"]) {
      expect(textOf(at(10, 100, text, THAI), { font: fontOf(THAI) })).toBe("น้ำ");
    }
  });

  // Office says that the ring is a space, because its glyph has no character. "สำ" was read as "ส า"
  it("has the vowel am if its ring is said to be a space", () => {
    const chars = "นสา้ ";
    const read = (space: number) =>
      textOf(at(10, 100, "น ้าส าสา", chars), {
        font: fontOf(chars, { Widths: [500, 500, 400, 0, space] }),
      });

    expect(read(0)).toBe("น้ำสำสา");
    expect(read(250)).toBe("น ้าส าสา");
  });

  it("has the usual characters for the signs of old fonts", () => {
    const forms = "ป\uf70a\uf712";

    expect(textOf(at(10, 100, "ป\uf70a", forms), { font: fontOf(forms) })).toBe("ป่");
  });

  it("stays whole with signs that take no space, or go back", () => {
    const font = fontOf(THAI, {
      Widths: Array.from(THAI, char => (/\p{M}/u.test(char) ? 0 : 500)),
    });

    expect(textOf(at(10, 100, "ผู้ ปู่ ขำ", THAI), { font })).toBe("ผู้ ปู่ ขำ");
    // Each sign on its own, up and to the left
    expect(
      textOf(
        [
          at(10, 100, "ผ", THAI),
          at(13, 98, "ู", THAI),
          at(12, 103, "้", THAI),
          at(15, 100, "ก", THAI),
        ].join(" "),
        { font },
      ),
    ).toBe("ผู้ก");
  });

  it("is read as it was drawn", () => {
    const text = "ปั๊มน้ำมัน ผู้ซื้อ";
    const chars = [...new Set(text)].filter(char => char !== " ");
    const font = loadFont(
      makeTrueType([
        { name: ".notdef", width: 500 },
        { name: "space", chars: " ", width: 250 },
        ...chars.map(char => ({
          name: `uni0${char.charCodeAt(0).toString(16).toUpperCase()}`,
          chars: char,
          width: /\p{M}/u.test(char) ? 0 : 600,
        })),
        // What the vowel am is made of
        { name: "nikhahit", chars: "\u0e4d", width: 0 },
        { name: "aa", chars: "\u0e32", width: 400 },
      ]),
    );
    const page = addPage(createPdf());

    drawText(page, { text, x: 20, y: 20 }, { font });
    expect(extractText(page).text).toBe(text);
    // What is drawn later is there as well, with the letters that the font has now
    drawText(page, { text: "ซื้อปั๊ม", x: 20, y: 60 }, { font });
    expect(extractText(page).text).toBe(`${text}\nซื้อปั๊ม`);
  });
});

describe("content", () => {
  const form = (content: string, entries: DictEntries = {}): PdfStream =>
    stream(content, { Subtype: name("Form"), ...entries });

  it("can be in forms, which can use the fonts of the page", () => {
    const inner = form(`BT /F 10 Tf ${at(0, 0, "inner")} ET`, { Matrix: [1, 0, 0, 1, 20, 50] });
    const page = pageOf(`q 2 0 0 2 0 0 cm /X Do Q BT /F 10 Tf ${at(10, 20, "outer")} ET`, {
      resources: { XObject: dict({ X: inner }) },
    });
    const { lines } = extractText(page);

    expect(lines.map(({ text }) => text)).toEqual(["inner", "outer"]);
    expect(lines[0].spans[0].fontSize).toBe(20);
    expect(lines[0].box.x).toBe(40);
  });

  it("does not end in forms that contain themselves", () => {
    const loop = form(`BT /F 10 Tf ${at(10, 100, "a")} ET /X Do`);
    const XObject = dict({ X: loop });

    loop.dict.set("Resources", dict({ XObject, Font: dict({ F: fontOf(LETTERS) }) }));
    expect(extractText(pageOf("/X Do", { resources: { XObject } })).text).toBe("a");
  });

  it("comes to an end if forms use each other again and again", () => {
    let next = form(`BT /F 10 Tf ${at(10, 100, "a")} ET`);
    let count = 0;
    const { dict: inner } = next;
    const numbers = inner.numbers.bind(inner);

    // Counted, and not timed, because a busy computer can take any time
    inner.numbers = key => {
      count++;

      return numbers(key);
    };

    // Each one twice, so that the first one would be drawn more than a million times
    for (let i = 0; i < 20; i++) {
      next = form("/X Do /X Do", { Resources: dict({ XObject: dict({ X: next }) }) });
    }

    const page = pageOf(`/X Do BT /F 10 Tf ${at(10, 50, "end")} ET`, {
      resources: { XObject: dict({ X: next }) },
    });

    expect(extractText(page).text).toContain("end");
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(100_000);
  });

  it("goes on after a form as if there was none", () => {
    const content = `BT /F 10 Tf ${at(10, 100, "ab")} /X Do ${show("cd")} ET`;
    // It ends what it did not begin
    const XObject = dict({ X: form("EMC Q Q ET BT 1 0 0 1 50 50 Tm 20 Tc /F 3 Tf") });

    expect(extractText(pageOf(content, { resources: { XObject } })).text).toBe("abcd");
  });

  it("is left out in hidden layers", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const [on, off] = [addLayer(pdf, "On"), addLayer(pdf, "Off", { visible: false })];
    const rule = (P: string) => dict({ Type: name("OCMD"), OCGs: [on.ref, off.ref], P: name(P) });
    const word = (y: number, text: string) => `BT /F 10 Tf ${at(10, y, text)} ET`;

    page.dict.set(
      "Resources",
      dict({
        Font: dict({ F: fontOf(LETTERS) }),
        Properties: dict({ On: on.ref, Off: off.ref, Any: rule("AnyOn"), All: rule("AllOn") }),
        XObject: dict({ X: form(word(100, "form"), { OC: off.ref }) }),
      }),
    );
    page.dict.set(
      "Contents",
      stream(`
        /OC /On BDC ${word(700, "on")} EMC
        /OC /Off BDC /Span BMC ${word(680, "off")} EMC ${word(670, "off")} EMC
        /OC /Any BDC ${word(660, "any")} EMC
        /OC /All BDC ${word(640, "all")} EMC
        /X Do ${word(620, "end")}
      `),
    );

    expect(extractText(page).text).toBe("on\nany\nend");
    updateLayer(off, { visible: true });
    expect(extractText(page).text).toBe("on\noff\noff\nany\nall\nend\nform");
  });

  it("is left out where a rule about layers hides it", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const [on, off] = [addLayer(pdf, "On"), addLayer(pdf, "Off", { visible: false })];
    const [and, or, not] = ["And", "Or", "Not"].map(name);
    const endless: PdfValue[] = [not];
    // Rules that have the same ones ten times. Each level took ten times as long
    const large = Array.from({ length: 9 }).reduce<PdfValue[]>(
      rule => [and, ...Array.from({ length: 10 }, () => rule)],
      [and, on.ref],
    );
    const rules: Record<string, PdfValue[]> = {
      both: [and, on.ref, off.ref],
      one: [or, on.ref, off.ref],
      none: [not, [or, on.ref, off.ref]],
      only: [and, on.ref, [not, off.ref]],
      unknown: [name("Xor"), off.ref],
      endless,
      large,
      hidden: [and, off.ref, large],
    };
    const words = Object.keys(rules).map(
      (word, i) => `/OC /${word} BDC BT /F 10 Tf ${at(10, 700 - i * 20, word)} ET EMC`,
    );

    endless.push(endless);
    page.dict.set(
      "Resources",
      dict({
        Font: dict({ F: fontOf(LETTERS) }),
        Properties: dict(
          Object.fromEntries(
            Object.entries(rules).map(([word, VE]) => [
              word,
              // The older kind of rule for the same is for programs that do not know the new one
              dict({ Type: name("OCMD"), OCGs: off.ref, VE }),
            ]),
          ),
        ),
      }),
    );
    page.dict.set("Contents", stream(words.join(" ")));

    expect(extractText(page).text).toBe("one\nonly\nunknown\nendless\nlarge");
  });

  it("stands for what the file says", () => {
    const marked = (text: string) =>
      `BT /F 10 Tf 1 0 0 1 10 100 Tm /Span << /ActualText (${text}) >> BDC ${show("ab")} EMC ${show("c")} ET`;

    expect(extractText(pageOf(marked("XYZ"))).text).toBe("XYZc");
    expect(rounded(extractText(pageOf(marked("XYZ"))).lines[0].quad)[1][0]).toBe(25);
    expect(extractText(pageOf(marked(""))).text).toBe("c");
  });

  // A part of a letter without a text of its own left a gap, such as in Telugu. That was read as a space, and nobody
  // found the word
  it("has no other spaces where the file says what it is", () => {
    const gap = `[${show("ab").replace("Tj", "-400")}${show("c").replace("Tj", "] TJ")}`;
    const line = (content: string) => `BT /F 10 Tf 1 0 0 1 10 100 Tm ${content} ET`;
    const marked = (text: string, content: string) =>
      `/Span << /ActualText (${text}) >> BDC ${content} EMC`;

    expect(extractText(pageOf(line(gap))).text).toBe("ab c");
    expect(extractText(pageOf(line(marked("abc", gap)))).text).toBe("abc");
    expect(extractText(pageOf(line(marked("ab c", gap)))).text).toBe("ab c");
    // Words that are next to each other have their own
    expect(
      extractText(pageOf(line(`${marked("ab", show("ab"))} 15 0 Td ${marked("c", show("c"))}`)))
        .text,
    ).toBe("ab c");
  });

  it("can ask for a font that the page does not have", () => {
    expect(extractText(pageOf("BT /None 10 Tf 10 100 Td (Hello) Tj ET")).text).toBe("Hello");
  });

  // Programs that convert from printers have fonts of 60 units at a size of 0.24, and each small
  // gap was a space
  it("can have fonts whose size is in their glyphs", () => {
    const font = dict({
      Subtype: name("Type3"),
      FontMatrix: [1, 0, 0, 1, 0, 0],
      FirstChar: 97,
      Widths: [30, 30, 30],
      Encoding: dict({ Differences: [97, name("a"), name("b"), name("c")] }),
    });
    const content = "BT /F 0.2 Tf 1 0 0 1 10 100 Tm (a) Tj 1 0 0 1 16.8 100 Tm (bc) Tj ET";
    const page = addPage(createPdf(), { size: { width: 300, height: 200 } });

    page.dict.set("Resources", dict({ Font: dict({ F: font }) }));
    page.dict.set("Contents", stream(content));

    const [line] = extractText(page).lines;

    expect(line.text).toBe("abc");
    expect(line.spans[0].fontSize).toBeGreaterThan(9);
    expect(line.spans[0].fontSize).toBeLessThan(13);
  });

  it("has the usual characters for small capitals and old figures", () => {
    const forms = "H\uf765\uf76c\uf76f \uf731\uf739\uf8eb";

    expect(
      textOf(at(10, 100, "H\uf765\uf76c\uf76c\uf76f \uf731\uf739\uf8eb", forms), {
        font: fontOf(forms),
      }),
    ).toBe("Hello 19⎛");
  });

  it("shows where a letter is that nobody knows", () => {
    const font = dict({
      Subtype: name("Type3"),
      FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
      FirstChar: 97,
      Widths: [500, 500],
      Encoding: dict({ Differences: [97, name("blob"), name("a")] }),
    });

    expect(textOf("1 0 0 1 10 100 Tm (abc) Tj", { font })).toBe("\ufffda");
  });
});

describe("find()", () => {
  const read = (content: string, chars = LETTERS) =>
    extractText(pageOf(`BT /F 10 Tf ${content} ET`, { font: fontOf(chars) }));

  it("gives the places of a text", () => {
    const matches = findText(read(`${at(10, 100, "One and one")} ${at(10, 80, "alone")}`), "one");

    expect(matches.map(({ text }) => text)).toEqual(["One", "one", "one"]);
    expect(matches.map(({ box }) => [box.x, box.width])).toEqual([
      [10, 15],
      [50, 15],
      [20, 15],
    ]);
  });

  it("can tell capital letters and words apart", () => {
    const text = read(`${at(10, 100, "One and one")} ${at(10, 80, "alone")}`);

    expect(findText(text, "one", { matchCase: true })).toHaveLength(2);
    expect(findText(text, "one", { wholeWords: true })).toHaveLength(2);
    expect(findText(text, "one", { matchCase: true, wholeWords: true })).toHaveLength(1);
  });

  it("goes on in the next line", () => {
    const text = read(
      `${at(10, 100, "the United")} ${at(10, 88, "States of Ameri-")} ${at(10, 76, "ca")}`,
    );
    const [match] = findText(text, "united  states");

    expect(match.text).toBe("United\nStates");
    expect(match.quads).toHaveLength(2);
    expect(match.quads.map(([corner]) => corner.x)).toEqual([30, 10]);
    expect(findText(text, "America")).toHaveLength(1);
    // Nobody can see if that hyphen is there only because the line ends
    expect(findText(text, "Ameri-")).toHaveLength(1);
  });

  // They were not found, and nobody can see that: a name that has to go stayed in the document
  describe("in words that go on in the next line", () => {
    const linesOf = (...lines: string[]) => {
      const chars = [...new Set(lines.join(""))].join("");

      return read(lines.map((line, i) => at(10, 100 - 12 * i, line, chars)).join(" "), chars);
    };
    const countIn = (lines: readonly string[], ...queries: string[]) =>
      queries.map(query => findText(linesOf(...lines), query).length);

    it("finds them with and without the hyphen", () => {
      expect(countIn(["a well-", "known fact"], "well-known", "wellknown", "well")).toEqual([
        1, 1, 1,
      ]);
      expect(countIn(["a well\u00ad", "known fact"], "wellknown")).toEqual([1]);
      expect(countIn(["for Jean-", "Paul in 2025-", "2026"], "Jean-Paul", "2025-2026")).toEqual([
        1, 1,
      ]);
      // An uppercase letter begins a word, and numbers have no hyphen
      expect(countIn(["for Jean-", "Paul in 2025-", "2026"], "JeanPaul", "20252026")).toEqual([
        0, 0,
      ]);
      expect(findText(linesOf("a well-", "known fact"), "wellknown")[0].text).toBe("well-\nknown");
    });

    it("finds them in writing systems that have no hyphen", () => {
      expect(countIn(["ไป กรุง", "เทพ นะ"], "กรุงเทพ", "กรุง เทพ")).toEqual([1, 1]);
      expect(countIn(["在 東京都千", "代田区 丸"], "千代田区")).toEqual([1]);
      expect(countIn(["중구 서울특", "별시 종로"], "서울특별시")).toEqual([1]);
    });

    it("finds addresses that go on behind a sign", () => {
      expect(countIn(["see example.com/a/", "very/long"], "example.com/a/very/long")).toEqual([1]);
    });

    it("does not make one word of two", () => {
      expect(countIn(["in the", "rapist"], "therapist", "the rapist")).toEqual([0, 1]);
      expect(countIn(["a well-", "known fact"], "known", "well known")).toEqual([1, 0]);
      expect(countIn(["Costs 3.", "50 came"], "3.50", "3. 50")).toEqual([0, 1]);
      // Such as the numbers beside a chart, and the cells of a table
      expect(
        countIn(["20", "0", "Off", "Ice", "at 10:", "30 men"], "200", "office", "10:30"),
      ).toEqual([0, 0, 0]);
    });

    // It cannot say that itself, so `redact()` left what the text for it would have taken out
    it("finds them with a regular expression, too", () => {
      const found = (lines: readonly string[], query: RegExp) =>
        findText(linesOf(...lines), query).map(({ text }) => text);
      const lines = ["Her id is 123-45-", "6789 or 987-65-4321, by", "Anna Muster-", "frau."];

      expect(found(lines, /\d{3}-\d{2}-\d{4}/)).toEqual(["123-45-\n6789", "987-65-4321"]);
      expect(found(lines, /anna musterfrau/i)).toEqual(["Anna Muster-\nfrau"]);
      expect(found(["ไป กรุง", "เทพ นะ"], /กรุงเทพ/)).toEqual(["กรุง\nเทพ"]);
    });

    // Only the end of the line was found, or only what is behind it, and `redact()` left the other part
    it("finds all of what a regular expression matches there", () => {
      const found = (lines: readonly string[], query: RegExp) =>
        findText(linesOf(...lines), query).map(({ text }) => text);

      for (const [lines, query] of [
        [["to anna@exam-", "ple.com"], /\S+@\S+/],
        [["to anna.mus-", "terfrau@example.com"], /\S+@\S+/],
        [["by Max Muster-", "mann"], /Max \w+/],
        [["to DE12-3456-", "7890-12"], /[A-Z]{2}\d\d(-\d+)+/],
        [["card 1234-", "5678-", "9012-3456"], /(?:\d{4}-?){2,4}/],
        [["at 55-", "0199-123"], /[\d-]{4,}/],
      ] as const) {
        expect(found(lines, query)).toEqual([lines.join("\n").replace(/^\w+ /, "")]);
      }

      expect(found(["no INV-", "0012"], /(?<=INV-)\d+/)).toEqual(["0012"]);
      // All of it is found, so nothing is found twice
      expect(found(["one two-", "three four"], /\S+/)).toEqual(["one", "two-", "three", "four"]);
      // Two that begin in one another, each in its own way to read the hyphen
      expect(found(["a-b-", "cd-e"], /a-b-c|bcd-e/)).toEqual(["a-b-\nc", "b-\ncd-e"]);
    });

    // An expression took the hyphen out of numbers and names, and only an expression found Thai words with one
    it("finds the same with a text and with a regular expression", () => {
      const both = (lines: readonly string[], query: string) => [
        ...countIn(lines, query),
        findText(linesOf(...lines), new RegExp(query)).length,
      ];

      expect(both(["10-", "20"], "1020")).toEqual([0, 0]);
      expect(both(["10-", "20"], "10-20")).toEqual([1, 1]);
      expect(both(["for Jean-", "Paul"], "JeanPaul")).toEqual([0, 0]);
      expect(both(["ไปประ-", "เทศไทย"], "ประเทศ")).toEqual([1, 1]);
      // It has no lowercase letters, but hyphens
      expect(both(["एक विद्या-", "लय है"], "विद्यालय")).toEqual([1, 1]);
    });

    it("finds the same as before with an expression that has found something there", () => {
      const found = (lines: readonly string[], query: RegExp) =>
        findText(linesOf(...lines), query).map(({ text }) => text);

      expect(found(["a well-", "known fact"], /\w+/)).toEqual(["a", "well", "known", "fact"]);
      expect(found(["a well-", "known fact"], /-$/m)).toEqual(["-"]);
      expect(found(["a well-", "known fact"], /-\n/)).toHaveLength(1);
      // Two lines of a form in Thai are not one word
      expect(found(["ชื่อ มะลิ", "ที่อยู่ ตรัง"], /[ก-๙]+/)).toEqual([
        "ชื่อ",
        "มะลิ",
        "ที่อยู่",
        "ตรัง",
      ]);
      expect(found(["20", "0"], /\d+/)).toEqual(["20", "0"]);
    });

    it("can be a very long text", () => {
      const words = "lorem ipsum ".repeat(1000).trim();
      const pdf = createPdf();

      drawText(
        addPage(pdf, { size: { width: 600, height: 3000 } }),
        { text: words, x: 0, y: 0 },
        { width: 600 },
      );
      // A regular expression of it was too large for Node.js
      expect(findText(pdf, words)).toHaveLength(1);
    });

    it("leaves nothing of them in the document", () => {
      const pdf = createPdf();

      drawText(addPage(pdf), { text: "signed by Anna-\nLena Mus-\nterfrau today", x: 10, y: 20 });
      redact(pdf, findText(pdf, "Anna-Lena Musterfrau"));
      expect(extractText(loadPdf(savePdf(pdf)).pages[0]).text).toBe("signed by\ntoday");
    });
  });

  it("does not care about how a character is written", () => {
    const chars = "\u201cit\u2019s\u201d \u2013\ufb01\u03a3\u03c2\u2206\u2126";

    for (const query of ['"it\'s"', 's" -', "fi", "\u03c3\u03a3", "\u03c2\u03c2", "\u0394\u03a9"]) {
      expect(findText(read(at(10, 100, chars, chars), chars), query)).toHaveLength(1);
    }

    // Half of a glyph is found as all of it
    expect(findText(read(at(10, 100, chars, chars), chars), "i\u03c3")[0].box.width).toBe(10);
  });

  it("takes regular expressions, which see the lines", () => {
    const text = read(`${at(10, 100, "INV-001")} ${at(10, 80, "INV-002 paid")}`);
    const pattern = /INV-(\d+)/y;

    pattern.lastIndex = 5;
    expect(findText(text, pattern).map(match => match.text)).toEqual(["INV-001", "INV-002"]);
    expect(pattern.lastIndex).toBe(5);
    expect(findText(text, /^INV-002/m)).toHaveLength(1);
    expect(findText(text, /001\nINV/)[0].quads).toHaveLength(2);
    expect(findText(text, /inv/)).toHaveLength(0);
    expect(findText(text, /x*/)).toHaveLength(0);
  });

  it("finds nothing for nothing", () => {
    expect(findText(read(at(10, 100, "a b")), "")).toEqual([]);
    expect(findText(read(at(10, 100, "a b")), " ")).toEqual([]);
    expect(findText(extractText(pageOf("")), "a")).toEqual([]);
    expect(extractText(pageOf("")).text).toBe("");
  });

  // A number of an app was "another page", and JSON.stringify() came to the page, which contains itself
  it("gives data that apps can use as theirs", () => {
    const page = pageOf(`BT /F 10 Tf ${at(10, 100, "one two")} ET`);
    const text = extractText(page);
    const [match] = findText(page, "two");
    const area = { ...match.box, page: 1 };
    const elsewhere = { ...match.box, page: pageOf("") };

    expect(extractTextIn(text, area)).toBe("two");
    expect(extractTextIn(text, match)).toBe("two");
    expect(() => extractTextIn(text, elsewhere)).toThrow("another page");
    expect(JSON.stringify(text)).toContain("glyphLines");
  });

  it("goes through all pages of a document", () => {
    const pdf = createPdf();

    for (const text of ["first page", "second", "last page"]) {
      drawText(addPage(pdf), { text, x: 10, y: 10 });
    }

    expect(findText(pdf, "PAGE").map(({ page }) => pdf.pages.indexOf(page))).toEqual([0, 2]);
  });
});

describe("text that was drawn", () => {
  it("is read back with its lines", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const layout = layoutText(
      pdf,
      "Text with several words, “quotes” and an AVATAR – to see that it stays the same. ".repeat(3),
      { width: 200, align: "justify" },
    );

    drawText(page, { layout, x: 30, y: 40 });

    const text = extractText(loadPdf(savePdf(pdf)).pages[0]);

    expect(text.lines.map(line => line.text)).toEqual(layout.lines.map(line => line.text.trim()));
    expect(text.lines[0].box.x).toBeCloseTo(30, 1);
    expect(text.lines[0].spans[0].fontName).toBe("Helvetica");
  });

  // Fonts without one picture for all of them put several on top of each other
  it("has pictures that are made of several ones", () => {
    const family = ["👨\u200d", "👩\u200d", "👧"];
    const font = loadFont(
      makeTrueType([
        { name: ".notdef", width: 1000 },
        { name: "picture", chars: "👨👩👧", width: 1000 },
        { name: "letter", chars: "ab ", width: 500 },
      ]),
    );
    const page = addPage(createPdf());

    drawText(page, { text: `a ${family.join("")} b`, x: 10, y: 10 }, { font });

    for (const [i, x] of [14, 10, 12].entries()) {
      drawText(page, { text: family[i], x, y: 50 }, { font });
    }

    expect(extractText(page).lines.map(({ text }) => text)).toEqual([
      `a ${family.join("")} b`,
      family.join(""),
    ]);
  });

  // Brackets had the character that they have in the text, but programs read it from the left
  it("has numbers in brackets from right to left", () => {
    const font = loadFont(
      makeTrueType([
        { name: ".notdef", width: 1000 },
        ...Array.from("()12אב ", char => ({ name: `g${char}`, chars: char, width: 500 })),
      ]),
    );
    const read = (text: string) => {
      const page = addPage(createPdf());

      drawText(page, { text, x: 10, y: 10 }, { font, width: 200, direction: "rtl" });

      return extractText(page).text;
    };

    expect(read("(12)")).toBe("(12)");
    expect(read("אב (12)")).toBe("אב (12)");
  });
});
