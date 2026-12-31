import { makeTrueType } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { drawn } from "../../fixtures/svg/drawn";
import { type Font, loadFont } from "../fonts/font";
import type { DrawSvgOptions } from "./draw-svg";

/** The parts of a text and where they are, such as `10 20 Hello`. Those in another direction have it first */
function placesIn(inside: string, options?: DrawSvgOptions): string[] {
  const places: string[] = [];
  let place = "";
  let turned = "";

  for (const line of drawn(inside, options)) {
    if (line.endsWith(" cm")) {
      turned = `(${line.slice(0, -3)}) `;
    } else if (line.endsWith(" Tm")) {
      place = line.split(" ").slice(4, 6).join(" ");
    } else if (/T[jJ]$/.test(line)) {
      places.push(`${turned}${place} ${line.replace(/^\[|^\(|\) Tj$|\] TJ$/g, "")}`);
      turned = "";
    }
  }

  return places;
}

/** The fonts of a text, with their sizes */
const fontsIn = (inside: string, options?: DrawSvgOptions): string[] =>
  drawn(inside, options).filter(line => /^[^( ]+ [\d.]+$/.test(line));

// The letters "a" and "b" are 8.896 pixels wide in Helvetica with a size of 16, and "c" is 8

describe("Texts", () => {
  it("stand on their line", () => {
    expect(
      drawn('<text x="10" y="20">Hello <tspan font-weight="bold" fill="red">World</tspan></text>'),
    ).toEqual([
      ...["0 0 0 rg", "1 0 0 -1 10 20 Tm", "Helvetica 16", "(Hello ) Tj"],
      ...["1 0 0 rg", "1 0 0 -1 50.896 20 Tm", "Helvetica-Bold 16", "(World) Tj"],
    ]);
  });

  it("have their start, middle or end at their place", () => {
    const at = (attributes: string): string[] => placesIn(`<text x="50" ${attributes}>ab</text>`);

    expect(at("")).toEqual(["50 0 ab"]);
    expect(at('text-anchor="middle"')).toEqual(["41.104 0 ab"]);
    expect(at('text-anchor="end"')).toEqual(["32.208 0 ab"]);
    // From right to left, the start is on the right
    expect(at('direction="rtl"')).toEqual(["32.208 0 ab"]);
    expect(at('direction="rtl" text-anchor="end"')).toEqual(["50 0 ab"]);
    expect(at('dx="5"')).toEqual(["55 0 ab"]);
    expect(at('dx="5" text-anchor="end"')).toEqual(["37.208 0 ab"]);
  });

  it("can have places for each letter", () => {
    expect(placesIn('<text x="10 20 30" y="20" dy="1 2">abcd</text>')).toEqual([
      ...["10 21 a", "20 23 b", "30 23 cd"],
    ]);
    expect(
      placesIn('<text x="10">a<tspan x="30" y="30">b</tspan><tspan dx="5">c</tspan></text>'),
    ).toEqual(["10 0 a", "30 30 b", "43.896 30 c"]);
    // The outer element goes on where the inner one has nothing to say
    expect(placesIn('<text x="1 20 40">a<tspan x="30">bc</tspan></text>')).toEqual([
      ...["1 0 a", "30 0 b", "40 0 c"],
    ]);
  });

  it("can have an own middle for each part", () => {
    expect(
      placesIn(
        '<text text-anchor="middle"><tspan x="50">ab</tspan><tspan x="50" y="9">a</tspan></text>',
      ),
    ).toEqual(["41.104 0 ab", "45.552 9 a"]);
  });

  it("can have letters that are turned", () => {
    expect(placesIn('<text rotate="90 0">abc</text>')).toEqual([
      ...["(0 1 -1 0 0 0) 0 0 a", "8.896 0 bc"],
    ]);
    expect(
      placesIn('<text rotate="90">a<tspan>b</tspan><tspan rotate="0">c</tspan></text>'),
    ).toEqual([...["(0 1 -1 0 0 0) 0 0 a", "(0 1 -1 0 8.896 -8.896) 8.896 0 b", "17.792 0 c"]]);
  });

  it("can have more space between letters and words", () => {
    expect(placesIn('<text letter-spacing="2" word-spacing="5">a bc</text>')).toEqual([
      ...["0 0 (a)-125( )", "22.344 0 (b)-125(c)"],
    ]);
    expect(placesIn('<text letter-spacing=".1em">ab</text>')).toEqual(["0 0 (a)-100(b)"]);
  });

  it("can be as long as in the program that made them", () => {
    expect(placesIn('<text textLength="60">ab</text>')).toEqual(["0 0 (a)-2638(b)"]);
    expect(placesIn('<text textLength="60">ab </text>')).toEqual(["0 0 (a)-2638(b)"]);
    // There is nothing between one letter
    expect(placesIn('<text textLength="60">a</text>')).toEqual(["0 0 a"]);
    expect(placesIn('<text textLength="35.584" lengthAdjust="spacingAndGlyphs">ab</text>')).toEqual(
      ["(2 0 0 1 0 0) 0 0 ab"],
    );
    // Only for a part of it
    expect(placesIn('<text><tspan textLength="60">ab</tspan>c</text>')).toEqual([
      ...["0 0 (a)-2638(b)", "60 0 c"],
    ]);
    expect(
      placesIn(
        `<text><tspan textLength="35.584" lengthAdjust="spacingAndGlyphs">ab</tspan>c</text>`,
      ),
    ).toEqual(["(2 0 0 1 0 0) 0 0 ab", "35.584 0 c"]);
    // There was space after the last letter as well, so the middle was somewhere else
    expect(placesIn('<text textLength="60" x="50" text-anchor="middle">ab</text>')).toEqual([
      "20 0 (a)-2638(b)",
    ]);
  });

  it("have one space where the file has several", () => {
    expect(placesIn("<text>  a \n\t b <tspan> c </tspan>  </text>")).toEqual([
      ...["0 0 a b ", "26.688 0 c"],
    ]);
    expect(placesIn('<text xml:space="preserve">  a  </text>')).toEqual(["0 0   a  "]);
    expect(
      placesIn(
        '<g xml:space="preserve"><text>  a<tspan xml:space="default">  b </tspan></text></g>',
      ),
    ).toEqual(["0 0   a", "17.792 0  b"]);
    expect(placesIn('<text style="white-space: pre">  a</text>')).toEqual(["0 0   a"]);
  });

  it("have a size also if the last part of it is a space", () => {
    expect(placesIn("<text>a <tspan>b</tspan></text>")).toEqual(["0 0 a ", "13.344 0 b"]);
  });

  it("are lifted from their line", () => {
    const line = (attributes: string): string =>
      placesIn(`<text>a<tspan ${attributes}>b</tspan></text>`)[1];

    expect(line('baseline-shift="super"')).toBe("8.896 -6.4 b");
    expect(line('baseline-shift="sub"')).toBe("8.896 3.2 b");
    expect(line('baseline-shift="-10"')).toBe("8.896 10 b");
    expect(line('baseline-shift="50%"')).toBe("8.896 -8 b");
    expect(line('alignment-baseline="middle"')).toBe("8.896 4.16 b");
    expect(placesIn('<text dominant-baseline="hanging">a</text>')).toEqual(["0 12 a"]);
    expect(placesIn('<text dominant-baseline="text-before-edge">a</text>')).toEqual(["0 13.288 a"]);
  });

  it("have lines under them and through them", () => {
    const lines = drawn(
      '<text text-decoration="underline">a<tspan text-decoration="line-through">b</tspan></text>',
    ).filter(line => line.endsWith("f"));

    expect(lines).toEqual([
      ...["[0 1.6 8.896 2.56] f", "[8.896 1.6 17.792 2.56] f", "[8.896 -4.48 17.792 -3.52] f"],
    ]);
  });

  // It counted only for the whole text
  it("can have parts that can be seen through", () => {
    const faded = (inside: string) =>
      drawn(`<text>${inside}</text>`).filter(line => /Tj$|opacity|^\)$/.test(line));

    expect(faded('a<tspan opacity=".5">b<a>c</a></tspan>a')).toEqual([
      ...["(a) Tj", "opacity 0.5", "(b) Tj", "(c) Tj", ")", "(a) Tj"],
    ]);
    expect(faded('<a opacity=".5">b<tspan opacity=".4">c</tspan></a>')).toEqual([
      ...["opacity 0.5", "(b) Tj", "opacity 0.4", "(c) Tj", ")", ")"],
    ]);
    expect(faded('a<tspan opacity="0">b</tspan>')).toEqual(["(a) Tj"]);
  });

  it("can have capitals", () => {
    const as = (transform: string): string[] =>
      placesIn(`<text text-transform="${transform}">it's öl 3d</text>`).map(text => text.slice(4));

    expect(as("uppercase")).toEqual(["IT'S ÖL 3D"]);
    expect(as("capitalize")).toEqual(["It's Öl 3d"]);
    expect(placesIn('<text text-transform="lowercase">AB</text>')).toEqual(["0 0 ab"]);
  });

  it("are only what can be seen, but others take their place", () => {
    expect(
      placesIn('<text visibility="hidden">a<tspan visibility="visible">b</tspan></text>'),
    ).toEqual(["8.896 0 b"]);
    expect(
      placesIn(`<text>a<title>no</title><tspan display="none">c</tspan><a>b</a><tspan
        systemLanguage="th">c</tspan></text>`),
    ).toEqual(["0 0 a", "8.896 0 b"]);
    expect(placesIn("<text/><text> </text><text font-size='0'>a</text>").slice(0, -1)).toEqual([]);
  });
});

describe("Letters", () => {
  it("have an area and a line", () => {
    const look = (attributes: string): string[] =>
      drawn(`<text ${attributes}>a</text>`).filter(line => !/^Helv|Tm$|M$/.test(line));

    expect(look('fill="red" stroke="blue" stroke-width="2"')).toEqual([
      ...["0 0 1 RG", "2 w", "2 Tr", "1 0 0 rg", "(a) Tj"],
    ]);
    expect(look('fill="none" stroke="blue"').slice(0, 2)).toEqual(["0 0 1 RG", "1 Tr"]);
    expect(look('fill="red" stroke="blue" paint-order="stroke"')).toEqual([
      ...["0 0 1 RG", "1 Tr", "0 0 0 rg", "(a) Tj", "1 0 0 rg", "(a) Tj"],
    ]);
    expect(look('fill="none"')).toEqual([]);
    expect(look('stroke="red" stroke-dasharray="2"')).toContain("[2] 0 d");
    expect(look('fill-opacity=".5"')[0]).toBe("opacity 0.5");
  });

  it("can be full of a gradient", () => {
    expect(
      drawn(`<linearGradient id="a"><stop stop-color="red"/><stop offset="1" stop-color="blue"/>
        </linearGradient><text fill="url(#a)">a</text>`),
    ).toEqual([
      ...["mask (", "1 1 1 rg", "1 0 0 -1 0 0 Tm", "Helvetica 16", "(a) Tj", ")", "group ("],
      // As large as the text
      ...["8.896 0 0 20.8 0 -16 cm", "[0 -1 1 2] W", "1 0 0 1 0 0.5 cm"],
      ...["linear: 1 0 0 | 0 0 1", ")"],
    ]);
  });
});

describe("Texts along a line", () => {
  const path = '<path id="p" d="M0 50H100" fill="none"/>';

  it("follow the outline of a shape", () => {
    expect(
      placesIn(`${path}<text><textPath href="#p" startOffset="50%">ab</textPath></text>`),
    ).toEqual(["50 50 a", "58.896 50 b"]);
    expect(placesIn('<text><textPath path="M10 0V50">a</textPath></text>')).toEqual([
      "(0 1 -1 0 10 -10) 10 0 a",
    ]);
    expect(placesIn('<text rotate="90"><textPath path="M10 0H50">a</textPath></text>')[0]).toMatch(
      /^\(0 1 -1 0 /,
    );
    // With what moves that shape
    expect(
      placesIn(`<defs><path id="q" d="M0 0H50" transform="translate(5 9)"/></defs>
        <text><textPath href="#q">a</textPath></text>`),
    ).toEqual(["5 9 a"]);
  });

  it("can have their middle or their end on it", () => {
    const at = (attributes: string): string[] =>
      placesIn(
        `${path}<text ${attributes}><textPath href="#p" startOffset="50">a</textPath></text>`,
      );

    expect(at('text-anchor="middle"')).toEqual(["45.552 50 a"]);
    expect(at('text-anchor="end"')).toEqual(["41.104 50 a"]);
    expect(at('dy="-5"')).toEqual(["50 45 a"]);
  });

  it("can have more space between letters", () => {
    expect(
      placesIn(`<text letter-spacing="3"><textPath path="M0 0H100">ab<tspan dy="2"
        baseline-shift="1">c</tspan></textPath></text>`),
    ).toEqual(["0 0 a", "11.896 0 b", "23.792 1 c"]);
    expect(
      placesIn('<text textLength="60"><textPath path="M0 0H100">ab</textPath></text>'),
    ).toEqual(["0 0 a", "51.104 0 b"]);
  });

  it("end where the line ends, and go on after it", () => {
    expect(
      placesIn('<text><textPath path="M0 0H10">abc</textPath> <tspan>c</tspan></text>'),
    ).toEqual(["0 0 a", "10 0  ", "14.448 0 c"]);
    expect(placesIn('<text><textPath href="#none">abc</textPath></text>')).toEqual([]);
  });

  it("count in the units of the shape", () => {
    expect(
      placesIn(`<path id="q" d="M0 0H50" pathLength="5"/>
        <text><textPath href="#q" startOffset="2">a</textPath></text>`),
    ).toEqual(["20 0 a"]);
  });
});

describe("Texts from the top to the bottom", () => {
  it("lie on their side", () => {
    expect(placesIn('<text writing-mode="tb" x="50" y="10">ab</text>')).toEqual([
      // Turned around their start, with their middle on the line
      "(0 1 -1 0 54.4 -34.4) 44.4 10 ab",
    ]);
    expect(
      placesIn(`<text writing-mode="tb" x="50" y="50" text-anchor="end">a<tspan
        baseline-shift="5">a</tspan></text>`).map(place => place.replace(/^.*\) /, "")),
    ).toEqual(["44.4 32.208 a", "49.4 41.104 a"]);
  });

  it("stand upright in Chinese, Japanese and Korean", () => {
    const font = loadFont(
      makeTrueType([
        { name: ".notdef", width: 1000 },
        { name: "one", chars: "一", width: 1000 },
        { name: "stop", chars: "。", width: 1000 },
      ]),
    );

    expect(
      placesIn('<text style="writing-mode: vertical-rl" x="50" font-size="10">一。</text>', {
        font,
      }).map(text => text.split(" ").slice(0, 2).join(" ")),
    ).toEqual(["45 8.8", "51 12.8"]);
  });
});

describe("Fonts", () => {
  const make = (chars: string): Font =>
    loadFont(
      makeTrueType([
        { name: ".notdef", width: 500 },
        ...Array.from(chars, char => ({ name: `letter${char}`, chars: char, width: 500 })),
      ]),
    );

  it("are those of every PDF viewer, which are like the ones of the file", () => {
    expect(fontsIn("<text>a</text>")).toEqual(["Helvetica 16"]);
    expect(fontsIn('<text font-family="Arial, serif">a</text>')).toEqual(["Helvetica 16"]);
    expect(fontsIn(`<text font-family="'Times New Roman'" font-style="italic">a</text>`)).toEqual([
      "Times-Italic 16",
    ]);
    expect(fontsIn('<text font-family="Fira Code, monospace" font-weight="700">a</text>')).toEqual([
      "Courier-Bold 16",
    ]);
    expect(fontsIn('<text font-family="Unknown" font-weight="500">a</text>')).toEqual([
      "Helvetica 16",
    ]);
    expect(fontsIn('<text font-weight="600" font-style="oblique">a</text>')).toEqual([
      "Helvetica-BoldOblique 16",
    ]);
  });

  it("can be given for all texts", () => {
    const text = '<text font-family="Arial, serif" font-weight="bold">a</text>';

    expect(fontsIn(text, { font: "Courier" })).toEqual(["Courier 16"]);
    expect(fontsIn(text, { font: ["Courier", "Helvetica"] })).toEqual(["Courier 16"]);
  });

  it("can be given by their names", () => {
    const fonts = { Inter: "Courier", "inter bold": "Courier-Bold", Other: "Times-Roman" } as const;
    const font = (attributes: string): string[] =>
      fontsIn(`<text ${attributes}>a</text>`, { fonts, font: "Helvetica" });

    expect(font('font-family="Inter"')).toEqual(["Courier 16"]);
    expect(font(`font-family="'INTER', serif" font-weight="bold"`)).toEqual(["Courier-Bold 16"]);
    // The nearest one
    expect(font('font-family="Inter" font-weight="bold" font-style="italic"')).toEqual([
      "Courier-Bold 16",
    ]);
    expect(font('font-family="Inter" font-style="italic"')).toEqual(["Courier 16"]);
    expect(font('font-family="Unknown, Other"')).toEqual(["Times-Roman 16"]);
    expect(font('font-family="serif"')).toEqual(["Helvetica 16"]);

    // "script" is also a name of an option, which cannot be a text. So there was an error for a font that is fine
    for (const name of ["script", "size", "Fields"]) {
      expect(
        fontsIn(`<text font-family="${name}">a</text>`, { fonts: { [name]: "Courier" } }),
      ).toEqual(["Courier 16"]);
    }
  });

  it("stand in for each other, letter by letter", () => {
    expect(
      fontsIn("<text>一二三</text>", { font: make("一"), fonts: { other: make("二三") } }),
    ).toHaveLength(2);
    expect(() => fontsIn("<text>一</text>")).toThrow("font");
  });
});
